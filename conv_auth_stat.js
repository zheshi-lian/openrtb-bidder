/**
 * conv_auth_stat.js —— 转化回传凭据类型统计（持久化版）
 * ---------------------------------------------------------------------------
 * 为什么要有这个模块（2026-11-01）：
 *   server.js 的 convAuth() 靠 `cache.incr('conv_auth_' + mode)` 观测"有多少转化回传是匿名的"，
 *   注释里写的切换策略是「先看清存量调用量，再把 CONV_REQUIRE_AUTH 切成 1」。
 *   但 cache.js 的指标采集是【纯内存】的（注释自己写着"重启可丢"），所以那个计数只能反映
 *   【本次进程启动以来】的情况，服务一重启就归零 —— 用它做"能不能切"的决策等于盲切：
 *   一切换，所有没带凭据的存量调用方（已接入的落地页）立刻 401，转化断流。
 *
 *   本模块把计数落到 MySQL（按天 UPSERT 幂等），并限量留存匿名调用的样本（imp/pub/ip），
 *   这样能回答两个问题：①匿名占比多少、够不够低到可以切；②是谁在匿名回传（好去通知他）。
 *
 * 性能纪律：转化回传频率远低于竞价热路径，但仍走【内存聚合 + 30s 批量落库】，
 * record() 永不抛异常、永不 await，任何一个环节出错都不能影响转化入账本身。
 *
 * 生命周期：attachPool → initTables → startFlush（与 CAP_MODULES 既有约定一致）
 */
let pool = null;

const buf = new Map();        // 'YYYY-MM-DD|mode' -> n
const samples = [];           // 匿名调用样本 [day, imp, pub, ip]
let timer = null;

const MAX_SAMPLES_PER_DAY = 200;   // 匿名样本每日上限，防止被刷爆表
let sampleDay = '', sampleCount = 0;

// 必须用【本地日期】：查询侧用 MySQL CURDATE()（服务器本地时区）。若这里按 UTC 切分，
// 本地 00:00–08:00 的记录会被算进前一天，与查询窗口错位（实测已出现该偏移）。
function dayOf() {
  const d = new Date();
  return new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 10);
}

function attachPool(p) { pool = p; }

async function initTables() {
  if (!pool) return;
  await pool.query(`CREATE TABLE IF NOT EXISTS conv_auth_daily (
    day DATE NOT NULL,
    mode VARCHAR(24) NOT NULL,
    n BIGINT NOT NULL DEFAULT 0,
    updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
    PRIMARY KEY (day, mode)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`).catch(() => {});
  await pool.query(`CREATE TABLE IF NOT EXISTS conv_auth_anon_sample (
    id BIGINT AUTO_INCREMENT PRIMARY KEY,
    day DATE NOT NULL,
    imp VARCHAR(64) DEFAULT '',
    pub VARCHAR(128) DEFAULT '',
    ip VARCHAR(64) DEFAULT '',
    created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    INDEX idx_day (day)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`).catch(() => {});
}

/**
 * 记录一次转化回传的凭据类型。必须保持同步、无副作用、不抛异常。
 * @param {string} mode  api_key | track_key | token | anon | bad_api_key | bad_track_key | bad_token | blocked
 * @param {object} ctx   { imp, pub, ip }（仅 anon 需要，用于定位调用方）
 */
function record(mode, ctx) {
  try {
    const d = dayOf();
    const m = String(mode || 'anon').slice(0, 24);
    const k = d + '|' + m;
    buf.set(k, (buf.get(k) || 0) + 1);
    if (m === 'anon' && pool && ctx) {
      if (sampleDay !== d) { sampleDay = d; sampleCount = 0; }
      if (sampleCount < MAX_SAMPLES_PER_DAY) {
        sampleCount++;
        samples.push([d, String(ctx.imp || '').slice(0, 64), String(ctx.pub || '').slice(0, 128), String(ctx.ip || '').slice(0, 64)]);
      }
    }
  } catch (e) { /* 观测绝不能影响转化入账 */ }
}

async function flush() {
  if (!pool) return;
  const batch = new Map(buf); buf.clear();
  const smp = samples.splice(0, samples.length);
  try {
    for (const [k, n] of batch) {
      const i = k.indexOf('|');
      await pool.query(
        'INSERT INTO conv_auth_daily (day, mode, n) VALUES (?,?,?) ON DUPLICATE KEY UPDATE n = n + VALUES(n)',
        [k.slice(0, i), k.slice(i + 1), n]).catch(() => {});
    }
    if (smp.length) {
      await pool.query('INSERT INTO conv_auth_anon_sample (day, imp, pub, ip) VALUES ?', [smp]).catch(() => {});
    }
  } catch (e) { /* 同上 */ }
}

function startFlush() {
  if (!timer) timer = setInterval(() => { flush(); }, 30000).unref();
}

/**
 * 查询分布并给出"现在能不能切 CONV_REQUIRE_AUTH=1"的建议。
 * 判定纪律：样本 < 50 笔不结论（数据太少说什么都是猜）；匿名占比 ≤5% 才建议切。
 */
async function stats(days) {
  const d = Math.min(Math.max(Number(days) || 30, 1), 365);
  if (!pool) return { ok: false, error: 'no pool' };
  const [rows] = await pool.query(
    'SELECT day, mode, n FROM conv_auth_daily WHERE day >= DATE_SUB(CURDATE(), INTERVAL ? DAY) ORDER BY day DESC, n DESC',
    [d]).catch(() => [[]]);
  const [latest] = await pool.query(
    'SELECT day, imp, pub, ip, created_at FROM conv_auth_anon_sample ORDER BY id DESC LIMIT 20').catch(() => [[]]);

  const totals = {};
  (rows || []).forEach(r => { totals[r.mode] = (totals[r.mode] || 0) + Number(r.n); });
  const sum = Object.values(totals).reduce((a, b) => a + b, 0);
  const anon = totals.anon || 0;
  const ratio = sum ? anon / sum : 0;

  let advice, can_switch = false;
  if (sum < 50) {
    advice = '样本不足（近 ' + d + ' 天共 ' + sum + ' 笔）。继续观测，累计 ≥50 笔后再评估是否切换。'
      + '当前 CONV_REQUIRE_AUTH 保持 0（放行但记账），不要盲切。';
  } else if (ratio <= 0.05) {
    can_switch = true;
    advice = '匿名占比 ' + (ratio * 100).toFixed(1) + '% ≤ 5%，可以切 CONV_REQUIRE_AUTH=1。'
      + '切换后建议继续观测 7 天，确认 block 计数没有异常抬升。';
  } else {
    advice = '匿名占比 ' + (ratio * 100).toFixed(1) + '% > 5%，暂时不能切：先用 below 的 recent_anon '
      + '定位匿名调用方（imp/pub/ip），通知其携带 X-ApiKey 或 X-Track-Key 后再切。';
  }

  return {
    ok: true, days: d, total: sum, anonymous: anon,
    anon_ratio: Math.round(ratio * 1000) / 1000,
    by_mode: totals, can_switch, advice,
    points: rows || [], recent_anon: latest || [],
    note: 'mode: api_key=媒体密钥 / track_key=广告主应用密钥 / token=登录令牌 / anon=无凭据 / bad_*=凭据无效 / blocked=被强制鉴权拒绝',
  };
}

module.exports = { attachPool, initTables, record, flush, startFlush, stats };
