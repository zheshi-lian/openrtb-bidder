/* hot_cache.js — 成交路径热表保活（2026-12-20 立，2026-12-27 定稿）
 *
 * 问题：成交要往 adv_ledger / bid_win_log 等小表写入并维护它们的多个索引，其中唯一索引 uk_imp_req(imp_id, req_id)
 *   的键是随机的——每笔成交落到不同的页，插入前必须把那一页读进内存做唯一性检查。页若不在 InnoDB 缓冲池里，
 *   就要回数据目录所在的 USB 机械盘上随机读一次（实测单次 10–110ms，一笔成交 1–4 次，集中在「写账本行」一步）。
 *   这些页平时都在内存里，但一次大批量查询/临时表把缓冲池冲过一遍、或数据库重启之后，它们就被挤出去了
 *   （2026-12-27 实测：灌入 108–122MB 临时数据后，冲过之后 3 笔成交全部在读盘，耗时 120/115/15ms；机器重启后
 *   头 6 笔里 3 笔在读盘）。靠真实成交回温极慢——每笔只碰到两三个页；流量越稀疏越慢。
 *   2026-12-20 实测：冲过之后 15 分钟、48 笔成交，中位仍是 69ms（页在内存时是 15–17ms）。
 *
 * 范围：成交请求会写的 8 张表（WIN_TABLES）+ 会读的 29 张表（PATH_TABLES：按代码里成交请求路径引用到的表名列出，
 *   routes_ssp / billing_chain / identity_graph / anticheat / pacing / brand_safety；2026-12-27 另用对照实验核对过
 *   ——冲缓冲池后只回温写表、发 3 笔成交、逐表看谁被碰过，测到的表都在这份清单里）。共约 1100 页（18MB）。
 *   为什么不扫全库：这台机器的数据库缓冲池只有 128MB 且长期是满的（后台任务每秒约 7700 次页访问），
 *   全库的页加上后台任务自己的热页超过了 LRU 热区的容量，整库回温不收敛（实测连续多轮每轮都读回 1800+ 页）；
 *   而成交清单的页回温后在同样的压力下 5 分钟内零读盘（scripts/_probe_warm_survival.js）。
 *   库若涨大：单表超过 HOT_CACHE_MAX_MB 的不扫；读表合计超过 HOT_CACHE_MAX_TOTAL_MB 的部分按从小到大先纳入，超出的不扫
 *   （写表始终纳入）。
 *
 * 做法：每一轮把这些表的每个索引顺序扫一遍（SELECT COUNT(*) FORCE INDEX，覆盖索引扫描，不回表、不写、不加锁），
 *   隔 HOT_CACHE_PROMOTE_WAIT_MS（须大于 innodb_old_blocks_time 的 1 秒）再扫一遍：第一遍把不在内存里的页读进来
 *   （落在 LRU 冷区），第二遍让它们升到「热」区、排到最前，最后才被挤出。写的 8 张表排在最后扫。
 *   默认每 60 秒一轮，页都在内存时一轮两三秒（其中 1.2 秒是刻意等待）。
 *   每轮末尾再做 64 个「空跑」事务：照成交的样子往三张写表各插一行测试行，然后回滚——把真实写事务才会碰到的内部页
 *   （撤销日志页等）也带进内存。不提交，所以不留数据、不写二进制日志；测试行的键带 hc 前缀。
 *   2026-12-27 实测：强冲刷后只回温表页，随后 3 笔成交读盘 17 次（第一笔 194ms）；加上空跑，降到 6 次（第一笔 48ms）。
 *   减少但不消除——真实成交还会更新计划/余额行、写留痕表，空跑没覆盖；冲刷过后的头一两笔成交仍可能读几页。
 *
 * 不解决：一次 COMMIT 本身偶发 15–80ms（数据库空闲时也会出现，机器刚重启/内存紧张时更频繁）——与页是否在内存无关。
 *   也不解决别的连接大量写库时的排队。
 *
 * 可观测：每轮结束写 logs/hot_cache_status.json（上一轮时刻、耗时、索引数、从盘读回的页数、累计轮数与失败数）；
 *   一轮里确实从盘读了页，才在服务日志打一行「[hot_cache] 成交热表回温：…」。
 * 开关：HOT_CACHE=0 关闭；HOT_CACHE_TABLES=a,b 改范围；HOT_CACHE_INTERVAL_MS 改间隔；HOT_CACHE_DRYRUN=0 关掉空跑。
 * 手动跑一轮：node hot_cache.js        验证：node scripts/_verify_hot_cache.js
 */
'use strict';

const fs = require('fs');
const path = require('path');

const INTERVAL_MS = Number(process.env.HOT_CACHE_INTERVAL_MS || 60 * 1000);
const START_DELAY_MS = Number(process.env.HOT_CACHE_START_DELAY_MS || 15 * 1000);
const PROMOTE_WAIT_MS = Number(process.env.HOT_CACHE_PROMOTE_WAIT_MS || 1200);
const CHUNK_PAGES = Number(process.env.HOT_CACHE_CHUNK_PAGES || 1000);
const MAX_TABLE_MB = Number(process.env.HOT_CACHE_MAX_MB || 16);
const MAX_TOTAL_MB = Number(process.env.HOT_CACHE_MAX_TOTAL_MB || 24);   // 读表合计上限（写表不计入）
const DRYRUN_N = Number(process.env.HOT_CACHE_DRYRUN || 64);             // 每轮末尾「写一行再回滚」的空跑事务数；0 关闭
const QUERY_TIMEOUT_MS = 15000;
const STATUS_FILE = path.join(__dirname, 'logs', 'hot_cache_status.json');
// 成交请求里会被写入的表（占位、胜出行、账本、扣预算/余额/日花费、两条响应后的留痕）
const WIN_TABLES = ['adv_ledger', 'bid_win_log', 'auction_claim', 'daily_spend', 'adv_balance', 'adv_campaign', 'bid_bid_log', 'net_bid_request'];
// 成交请求会读的表（请求主流程、扣费核心、身份图谱、反作弊、投放节奏、品牌安全）
const PATH_TABLES = ['system_config', 'publishers', 'ad_units', 'waterfall_rules', 'ab_experiments', 'ab_exposure', 'bs_blacklist', 'brand_safety_policy', 'brand_safety_event',
  'advertiser_settings', 'advertiser_profile', 'auto_bid_config', 'accounts', 'billing_account', 'adv_recharge', 'adv_recharge_request', 'adv_funnel_event', 'dsp_settlement',
  'campaign_delivery', 'creatives', 'campaign_creative', 'rw_token', 'anticheat_config', 'anticheat_blacklist', 'anticheat_event',
  'identity_node', 'identity_edge', 'identity_app_seen', 'audience_signal'];
const DEFAULT_TABLES = PATH_TABLES.concat(WIN_TABLES);      // 读的在前、写的在后：最后扫的页最不容易被挤出
const IDENT = /^[A-Za-z0-9_]+$/;   // 表名、索引名只允许安全字符（它们来自 information_schema，不来自请求）

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function physicalReads(pool) {
  const [rows] = await pool.query("SHOW GLOBAL STATUS LIKE 'Innodb_buffer_pool_reads'");
  return Number(rows[0] && rows[0].Value) || 0;
}

// 这一轮要扫的 (表, 索引) 清单。库里不存在的表、超过 HOT_CACHE_MAX_MB 的表、全文/空间索引都不扫。
async function buildPlan(pool, tables) {
  const [sizes] = await pool.query('SELECT TABLE_NAME t, DATA_LENGTH d, INDEX_LENGTH x FROM information_schema.TABLES WHERE TABLE_SCHEMA=DATABASE() AND TABLE_TYPE=\'BASE TABLE\' AND ENGINE=\'InnoDB\' AND TABLE_NAME IN (?)', [tables]);
  const sizeOf = new Map(sizes.map((r) => [r.t, Number(r.d) + Number(r.x)]));
  // 按清单顺序纳入（读表由小到大在前、写表在后）：库里没有的跳过；单表过大的跳过；读表合计超过上限的部分跳过，写表始终纳入
  const cap = MAX_TABLE_MB * 1048576, capTotal = MAX_TOTAL_MB * 1048576, use = [], skipped = [];
  let readBytes = 0;
  for (const t of tables) {
    const sz = sizeOf.get(t);
    if (!IDENT.test(t) || sz === undefined) continue;
    if (sz > cap) { skipped.push(t); continue; }
    if (!WIN_TABLES.includes(t)) { if (readBytes + sz > capTotal) { skipped.push(t); continue; } readBytes += sz; }
    use.push(t);
  }
  if (!use.length) return { plan: [], tables: 0, skipped };
  const [ix] = await pool.query('SELECT TABLE_NAME t, INDEX_NAME i, MAX(INDEX_TYPE) ty FROM information_schema.STATISTICS WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME IN (?) GROUP BY TABLE_NAME, INDEX_NAME ORDER BY TABLE_NAME, INDEX_NAME', [use]);
  const plan = [], nIx = {};
  for (const r of ix) {
    if (r.ty === 'FULLTEXT' || r.ty === 'SPATIAL' || !IDENT.test(r.i)) continue;
    plan.push({ table: r.t, index: r.i }); nIx[r.t] = (nIx[r.t] || 0) + 1;
  }
  plan.sort((a, b) => use.indexOf(a.table) - use.indexOf(b.table));     // 按清单顺序扫（写的表在最后）
  // 每个索引大约多少页（按表大小 / 索引数均摊），只用来分块
  for (const p of plan) p.pages = Math.max(1, Math.ceil(sizeOf.get(p.table) / 16384 / nIx[p.table]));
  return { plan, tables: use.length, skipped };
}

// 空跑：照成交的样子，在一个事务里往三张写表各插一行测试行，然后回滚。目的：把真实写事务才会碰到的内部页
// （撤销日志页等）带进内存——表页回温之后紧接着的成交仍会读几次盘，读的就是这些页。
// 2026-12-27 实测（冲 110MB+ 后）：只回温表页，随后 3 笔成交读盘 17 次（第一笔 16 次、194ms）；先空跑 64 次再成交，降到 6 次。
// 减少但不消除：真实成交还会更新计划/余额行、写留痕表，这些空跑没覆盖。
// 不提交 ⇒ 不留数据、不写二进制日志；测试行的键带 hc 前缀，不会与真实行冲突；回滚后不留行。
async function dryRun(pool, n) {
  const r0 = await physicalReads(pool);
  let done = 0;
  for (let i = 0; i < n; i++) {
    const k = 'hc|' + Date.now().toString(36) + '|' + Math.random().toString(36).slice(2, 8);
    const c = await pool.getConnection();
    try {
      await c.beginTransaction();
      await c.query('INSERT INTO auction_claim (akey,publisher,req_id,imp_id,campaign_id) VALUES (?,?,?,?,0)', [k, '', k, '']);
      await c.query('INSERT INTO adv_ledger (campaign_id,imp_id,req_id,charge_micros,insufficient,billable) VALUES (0,?,?,0,0,0)', ['hc' + k, 'hcr' + k]);
      await c.query('INSERT INTO bid_win_log (campaign_id,creative_id,imp_id,price_micros,req_id,billable,is_test,label_source) VALUES (0,0,?,0,?,0,1,?)', ['hc' + k, 'hcr' + k, '']);
      await c.rollback();
      done++;
    } catch (e) {
      await c.rollback().catch(() => {});
      c.release();
      return { done, reads: await physicalReads(pool) - r0, error: (e && e.message) || String(e) };
    }
    c.release();
  }
  return { done, reads: await physicalReads(pool) - r0 };
}

// 跑一轮回温；返回这一轮从盘读回的页数（其余时间页都在内存里）
async function runOnce(pool, tables) {
  const t0 = Date.now();
  const { plan, tables: nTables, skipped } = await buildPlan(pool, tables || DEFAULT_TABLES);
  const scan = async (part) => { for (const p of part) await pool.query({ sql: 'SELECT COUNT(*) AS n FROM `' + p.table + '` FORCE INDEX (`' + p.index + '`)', timeout: QUERY_TIMEOUT_MS }); };
  // 分块（每块不超过 CHUNK_PAGES 页）：新读进来的页先落在缓冲池的「冷」区，冷区只有缓冲池的 3/8（约 3000 页）；
  // 一块超过它，最早读入的页还没来得及升到热区就被挤出去了。默认范围约 1100 页，分两三块。
  const parts = []; let part = [], partPages = 0;
  for (const p of plan) {
    if (partPages + p.pages > CHUNK_PAGES && part.length) { parts.push(part); part = []; partPages = 0; }
    part.push(p); partPages += p.pages;
  }
  if (part.length) parts.push(part);
  let reads = 0;
  for (const p of parts) {
    const r0 = await physicalReads(pool);
    await scan(p);                                      // 第一遍：不在缓冲池里的页被读进来
    reads += await physicalReads(pool) - r0;
    await sleep(PROMOTE_WAIT_MS);
    await scan(p);                                      // 第二遍：隔了 1 秒多再访问，这些页升到热区（已经在热区的原样留着）
  }
  const dry = DRYRUN_N > 0 ? await dryRun(pool, DRYRUN_N) : { done: 0, reads: 0 };    // 放在表页回温之后：页都在内存，每个空跑只有一两毫秒，不会让真实成交等锁
  return { at: new Date().toISOString(), ms: Date.now() - t0, tables: nTables, indexes: plan.length, pagesRead: reads + dry.reads, dryRuns: dry.done, dryError: dry.error,
    skipped: skipped.length ? skipped : undefined };
}

const _scope = process.env.HOT_CACHE_TABLES === undefined ? DEFAULT_TABLES : String(process.env.HOT_CACHE_TABLES).split(',').map((s) => s.trim()).filter(Boolean);
const state = { enabled: true, tables: _scope, intervalMs: INTERVAL_MS, runs: 0, errors: 0, lastError: null, last: null };

function status() { return Object.assign({}, state); }

function writeStatus() {
  try { fs.writeFile(STATUS_FILE, JSON.stringify(status(), null, 1), () => {}); } catch (e) {}
}

let _timer = null;
// 启动：启动后 START_DELAY_MS 先跑一轮（数据库刚重启过时这一轮最有用），之后每 INTERVAL_MS 一轮；上一轮没结束就跳过本次
function start(opts) {
  const pool = opts && opts.pool;
  if (!pool) throw new Error('hot_cache.start 需要 pool');
  if (String(process.env.HOT_CACHE) === '0') { state.enabled = false; console.log('[hot_cache] 已按 HOT_CACHE=0 关闭'); return; }
  let running = false, runningSince = 0, errCount = 0;
  const tick = async () => {
    if (running) {
      if (Date.now() - runningSince < INTERVAL_MS * 6) return;      // 卡住超过 6 个周期才强制放开（查询自带 15 秒超时，正常到不了这里）
      state.lastError = '上一轮超过 ' + Math.round((Date.now() - runningSince) / 1000) + ' 秒未结束，已放弃等待';
    }
    running = true; runningSince = Date.now();
    try {
      const r = await runOnce(pool, _scope);
      state.runs++; state.last = r;
      if (r.pagesRead > 0) console.log('[hot_cache] 成交热表回温：从盘读回 ' + r.pagesRead + ' 页（' + r.tables + ' 张表 ' + r.indexes + ' 个索引，' + r.ms + 'ms）');
    } catch (e) {
      state.errors++; state.lastError = e && e.message;
      if (errCount++ % 60 === 0) console.warn('[hot_cache] 本轮回温失败: ' + (e && e.message) + (errCount > 1 ? '（已连续失败 ' + errCount + ' 轮，之后每 60 轮提示一次）' : ''));
    } finally { running = false; writeStatus(); }
  };
  _timer = setInterval(tick, INTERVAL_MS);
  setTimeout(tick, START_DELAY_MS);
  console.log('[hot_cache] 成交热表保活已启动：' + _scope.length + ' 张表，每 ' + Math.round(INTERVAL_MS / 1000) + ' 秒一轮；状态见 logs/hot_cache_status.json');
}

function stop() { if (_timer) clearInterval(_timer); _timer = null; }

module.exports = { start, stop, status, runOnce, WIN_TABLES, PATH_TABLES, DEFAULT_TABLES };

// 命令行：node hot_cache.js —— 用独立连接跑一轮，打印结果（手动回温 / 验证用，不依赖服务是否在跑）
if (require.main === module) {
  for (const line of fs.readFileSync(path.join(__dirname, '.env'), 'utf8').split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)\s*$/);
    if (m && process.env[m[1]] === undefined) process.env[m[1]] = m[2].replace(/^["']|["']$/g, '');
  }
  const mysql = require('mysql2/promise');
  const p = mysql.createPool({ host: process.env.DB_HOST || '127.0.0.1', port: Number(process.env.DB_PORT || 3306), user: process.env.DB_USER, password: process.env.DB_PASSWORD,
    database: process.env.DB_NAME || 'zhuque', connectionLimit: 1 });
  runOnce(p, _scope).then((r) => { console.log('一轮回温完成：' + JSON.stringify(r)); return p.end(); }).catch((e) => { console.error('回温失败:', e && e.message); process.exit(1); });
}
