/**
 * growth_lead.js —— 需求⑤「AI 增长工作台」线索引擎
 * ---------------------------------------------------------------
 * 背景：/tool/ 下的免费 app-ads.txt 查询工具（app-report.html）目前只输出一次性快照，
 * 查完即走，价值无法沉淀。本模块把「查询结果」升级为「线索」：
 *   ① estimateUplift：基于公开可见的现状（授权网络数 / 商店评分 / 品类）给出
 *      接入 AppLink 的保守收益区间——这是引导语的钩子，但必须诚实：
 *      输出是一个区间 + 依据明细 + 免责声明，不是承诺。
 *   ② recordGrowthLead：查询者留联系方式 → 落 growth_leads（本模块专用，带漏斗字段），
 *      同时镜像进通用 leads 表（运营只盯一个 inbox，不会漏）。
 *
 * 数字纪律（为什么这么保守）：
 *   - 没有任何一端数据能证明「接入本平台 → 收益 +X%」，所以区间只能来自
 *     行业常识 + 公开信号，且必须把「怎么算的」一起返回（basis），
 *     让查询者自己判断，也给运营在跟进时一致的口径。
 *   - 区间夹在 3%~15%（低） / 5%~25%（高）：低于 3% 不值得引导，高于 25% 是吹牛。
 *   - 商店评分偏低时不抬升、反而给出下行提示（评分低 → 广告主出价意愿低）。
 */
const crypto = require('crypto');

function clamp(n, lo, hi) { return Math.max(lo, Math.min(hi, n)); }
function round1(n) { return Math.round(n * 10) / 10; }

// 品类 → 直投/竞价环境下的相对变现弹性（粗粒度，宁缺毋滥）
// 依据：广告主需求强度（金融/电商预算高）与激励视频适配度（游戏/工具成熟）
const CATEGORY_FACTOR = {
  finance: 1.0, shopping: 1.0, games: 0.8, game: 0.8, social: 0.7, entertainment: 0.6,
  photo: 0.5, video: 0.5, productivity: 0.4, news: 0.3, utilities: 0.1, utility: 0.1,
  education: 0.4, lifestyle: 0.2, travel: 0.3, health: 0.3, music: 0.4, food: 0.3,
};
function categoryFactor(cat) {
  const s = String(cat || '').toLowerCase();
  for (const k of Object.keys(CATEGORY_FACTOR)) {
    if (s.indexOf(k) >= 0) return CATEGORY_FACTOR[k];
  }
  return 0.3; // 未知品类取中位偏保守
}

/**
 * 保守收益区间估算（纯函数，可单测）
 * @param {{network_count?:number, rating?:number|string, category?:string}} input
 * @returns {{pct_low:number, pct_high:number, basis:Array, disclaimer:string}}
 */
function estimateUplift(input) {
  const i = input || {};
  const networks = clamp(parseInt(i.network_count, 10) || 0, 0, 500);
  const rating = Number(i.rating) || 0; // 0 = 未知
  const cat = String(i.category || '');
  const basis = [];

  // 因子 1：现有授权网络数 —— 尚未接入任何网络（0）时，白色空间最大但最不确定；
  // 已接入多家说明变现体系成熟，增量空间收窄但确定性更高（低端抬高）。
  let low = 3, high = 6;
  if (networks <= 1) { low += 1.0; high += 4.0; basis.push({ factor: '授权网络数', detail: networks + ' 家 → 直投/聚合均为空白，增量空间最大但不确定性也最高' }); }
  else if (networks <= 6) { low += 1.5; high += 2.5; basis.push({ factor: '授权网络数', detail: networks + ' 家 → 已有基础变现体系，接入属增量补强' }); }
  else { low += 2.0; high += 1.5; basis.push({ factor: '授权网络数', detail: networks + ' 家 → 变现体系成熟，增量主要来自竞争压价（有效）与填充补齐' }); }

  // 因子 2：商店评分 —— 留存/口碑代理指标。高分 → 广告主更敢出价（竞胜概率高）。
  if (rating >= 4.5) { low += 1.0; high += 2.0; basis.push({ factor: '商店评分', detail: rating.toFixed(1) + ' → 高分 App 的用户质量代理信号强，等价竞胜概率更高' }); }
  else if (rating >= 4.0) { low += 0.5; high += 1.0; basis.push({ factor: '商店评分', detail: rating.toFixed(1) + ' → 评分良好，按行业中位处理' }); }
  else if (rating > 0 && rating < 3.5) { low -= 0.5; high -= 0.0; basis.push({ factor: '商店评分', detail: rating.toFixed(1) + ' → 评分偏低，需求方出价会打折，实际提升可能低于区间下限' }); }

  // 因子 3：品类弹性
  const cf = categoryFactor(cat);
  const delta = round1(cf * 1.5);
  if (delta !== 0) {
    low += delta * 0.5; high += delta;
    basis.push({ factor: '品类', detail: (cat || '未识别品类') + ' → 品类需求强度弹性 ' + cf.toFixed(2) + '（金融/电商最高，工具类最低）' });
  }

  // 夹取与结构保证：低端 [3,15]，高端 [5,25]，且高端至少比低端高 2 个点（区间要有信息量）
  let pct_low = clamp(low, 3, 15);
  let pct_high = clamp(high, 5, 25);
  if (pct_high < pct_low + 2) pct_high = clamp(pct_low + 2, 5, 25);
  pct_low = Math.min(pct_low, pct_high - 2);

  return {
    pct_low: round1(pct_low), pct_high: round1(pct_high),
    basis,
    disclaimer: '估算基于公开信息的行业区间（授权网络数 / 商店评分 / 品类弹性），不是收益承诺；' +
      '实际提升取决于流量质量、地区结构与需求方竞争，接入后可在报表中看到真实对比。',
  };
}

// ── eCPM′ 打分器：按广告形态的真实胜出价分位 ────────────────────
// 数据源=bid_win_log 真实竞胜记录（is_test=0 且 billable=1），不是编造的"行业基准"。
// 诚实纪律：样本不足（<20 条）如实返回 thin=true，页面不得显示分位对比。
// 单位：price_micros/1e6 = 元/次曝光 → ×1000 = CPM 元/千次曝光（与打分器口径一致）。
const BENCH_WINDOW_DAYS = 90;
const BENCH_CACHE = { at: 0, data: null, inflight: null };
async function formatBenchmark(pool, format) {
  const fmt = String(format || '').toLowerCase().slice(0, 16);
  if (!pool) return { format: fmt, n: 0, thin: true, reason: '数据源不可用' };
  if (BENCH_CACHE.data && Date.now() - BENCH_CACHE.at < 10 * 60 * 1000) {
    return BENCH_CACHE.data[fmt] || { format: fmt, n: 0, thin: true, reason: '该形态近期无真实竞胜记录' };
  }
  if (!BENCH_CACHE.inflight) {
    BENCH_CACHE.inflight = pool.query(
      `SELECT ad_format, price_micros FROM bid_win_log
       WHERE is_test=0 AND billable=1 AND price_micros>0
         AND created_at >= NOW() - INTERVAL ${BENCH_WINDOW_DAYS} DAY`)
      .then(([rows]) => {
        const byFmt = {};
        for (const r of rows || []) {
          const k = String(r.ad_format || '').toLowerCase();
          (byFmt[k] = byFmt[k] || []).push(Number(r.price_micros) / 1000);
        }
        const out = {};
        for (const k of Object.keys(byFmt)) {
          const arr = byFmt[k].sort((a, b) => a - b);
          const q = (p) => arr[Math.min(arr.length - 1, Math.floor(p * (arr.length - 1)))];
          out[k] = { format: k, n: arr.length, p50: +q(0.5).toFixed(3), p75: +q(0.75).toFixed(3),
            thin: arr.length < 20, window_days: BENCH_WINDOW_DAYS, unit: 'CPM 元/千次曝光' };
        }
        BENCH_CACHE.data = out; BENCH_CACHE.at = Date.now();
        return out;
      })
      .catch(() => ({}))
      .finally(() => { BENCH_CACHE.inflight = null; });
  }
  const out = await BENCH_CACHE.inflight;
  return out[fmt] || { format: fmt, n: 0, thin: true, reason: '该形态近期无真实竞胜记录' };
}

// ── 线索入库 ──────────────────────────────────────────────────────
async function ensureTables(pool) {
  await pool.query(`CREATE TABLE IF NOT EXISTS growth_leads (
    id BIGINT AUTO_INCREMENT PRIMARY KEY,
    contact VARCHAR(128) NOT NULL,
    bundle VARCHAR(128) DEFAULT '',
    app_name VARCHAR(128) DEFAULT '',
    domain VARCHAR(128) DEFAULT '',
    source VARCHAR(32) DEFAULT 'app-report',
    uplift_low DECIMAL(5,1) DEFAULT 0,
    uplift_high DECIMAL(5,1) DEFAULT 0,
    network_count INT DEFAULT 0,
    rating DECIMAL(3,1) DEFAULT 0,
    category VARCHAR(64) DEFAULT '',
    note VARCHAR(512) DEFAULT '',
    status VARCHAR(16) DEFAULT 'new',
    ip VARCHAR(64) DEFAULT '',
    ua VARCHAR(255) DEFAULT '',
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
    INDEX idx_contact (contact),
    INDEX idx_bundle (bundle),
    INDEX idx_created (created_at)
  )`).catch(e => { if (!/already exists/i.test(e.message)) throw e; });
  // 运营跟进状态：new → contacted → registered → converted（或 dismissed）
  await pool.query("ALTER TABLE growth_leads ADD COLUMN contacted_at DATETIME NULL").catch(() => {});
}

function validContact(c) {
  const s = String(c || '').trim();
  if (!s || s.length > 128) return '';
  const isEmail = /^[^\s@]+@[^\s@]+\.[a-z]{2,}$/i.test(s);
  const isPhone = /^\+?[0-9][0-9\-\s]{5,20}$/.test(s);
  const isWechat = /^[a-zA-Z][a-zA-Z0-9_\-]{4,19}$/.test(s); // 微信号近似：字母开头 5-20 位
  if (!isEmail && !isPhone && !isWechat) return '';
  return s;
}

/**
 * 记录一条增长线索（含 7 天柔性去重：同 contact+bundle 更新而不是刷屏）
 * @returns {{ok:boolean, id:number, updated?:boolean, error?:string}}
 */
async function recordGrowthLead(pool, lead) {
  const contact = validContact(lead.contact);
  if (!contact) return { ok: false, error: '请填有效联系方式（邮箱 / 手机号 / 微信号）' };
  const bundle = String(lead.bundle || '').trim().slice(0, 128);
  try {
    await ensureTables(pool);
    // 柔性去重：7 天内同 contact + 同 bundle → 更新（提升区间可能变了）
    const [[dup]] = await pool.query(
      'SELECT id FROM growth_leads WHERE contact=? AND bundle=? AND created_at >= NOW() - INTERVAL 7 DAY ORDER BY id DESC LIMIT 1',
      [contact, bundle]).catch(() => [[null]]);
    if (dup && dup.id) {
      await pool.query(
        'UPDATE growth_leads SET uplift_low=?, uplift_high=?, network_count=?, rating=?, category=?, note=?, ip=?, ua=? WHERE id=?',
        [Number(lead.uplift_low) || 0, Number(lead.uplift_high) || 0, Number(lead.network_count) || 0,
         Number(lead.rating) || 0, String(lead.category || '').slice(0, 64), String(lead.note || '').slice(0, 512),
         String(lead.ip || '').slice(0, 64), String(lead.ua || '').slice(0, 255), dup.id]);
      return { ok: true, id: dup.id, updated: true };
    }
    const [r] = await pool.query(
      `INSERT INTO growth_leads (contact,bundle,app_name,domain,source,uplift_low,uplift_high,network_count,rating,category,note,ip,ua)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      [contact, bundle, String(lead.app_name || '').slice(0, 128), String(lead.domain || '').slice(0, 128),
       String(lead.source || 'app-report').slice(0, 32), Number(lead.uplift_low) || 0, Number(lead.uplift_high) || 0,
       Number(lead.network_count) || 0, Number(lead.rating) || 0, String(lead.category || '').slice(0, 64),
       String(lead.note || '').slice(0, 512), String(lead.ip || '').slice(0, 64), String(lead.ua || '').slice(0, 255)]);
    // 镜像进通用 leads（运营统一 inbox）：project 标记来源便于拆漏斗
    await pool.query('INSERT INTO leads (project,contact,imp_id,campaign_id,publisher,amount,ip) VALUES (?,?,?,?,?,?,?)',
      ['growth-applink', contact, '', 0, bundle || String(lead.domain || ''), 0, String(lead.ip || '').slice(0, 64)]).catch(() => {});
    return { ok: true, id: r.insertId };
  } catch (e) { return { ok: false, error: e.message }; }
}

/** 线索列表（管理员）：days 窗口 + 关键词过滤 */
async function leadsList(pool, opts) {
  const o = opts || {};
  const days = clamp(Number(o.days) || 30, 1, 365);
  const limit = clamp(Number(o.limit) || 200, 1, 2000);
  const args = [days];
  let where = 'created_at >= NOW() - INTERVAL ? DAY';
  const kw = String(o.q || '').trim().slice(0, 64);
  if (kw) { where += ' AND (contact LIKE ? OR bundle LIKE ? OR app_name LIKE ?)'; args.push('%' + kw + '%', '%' + kw + '%', '%' + kw + '%'); }
  if (o.status) { where += ' AND status=?'; args.push(String(o.status).slice(0, 16)); }
  args.push(limit);
  const [rows] = await pool.query(`SELECT * FROM growth_leads WHERE ${where} ORDER BY id DESC LIMIT ?`, args);
  return rows || [];
}

/** 线索漏斗统计 */
async function leadStats(pool) {
  const out = { total: 0, today: 0, d7: 0, by_status: {}, by_source: {}, top_bundles: [] };
  try {
    const [[t]] = await pool.query('SELECT COUNT(*) n FROM growth_leads');
    const [[d1]] = await pool.query('SELECT COUNT(*) n FROM growth_leads WHERE created_at >= CURDATE()');
    const [[d7]] = await pool.query('SELECT COUNT(*) n FROM growth_leads WHERE created_at >= NOW() - INTERVAL 7 DAY');
    out.total = Number(t.n) || 0; out.today = Number(d1.n) || 0; out.d7 = Number(d7.n) || 0;
    const [st] = await pool.query('SELECT status, COUNT(*) n FROM growth_leads GROUP BY status');
    for (const r of st) out.by_status[r.status] = Number(r.n) || 0;
    const [sr] = await pool.query('SELECT source, COUNT(*) n FROM growth_leads GROUP BY source ORDER BY n DESC LIMIT 10');
    for (const r of sr) out.by_source[r.source] = Number(r.n) || 0;
    const [tb] = await pool.query("SELECT bundle, COUNT(*) n FROM growth_leads WHERE bundle<>'' GROUP BY bundle ORDER BY n DESC LIMIT 10");
    out.top_bundles = tb.map(r => ({ bundle: r.bundle, n: Number(r.n) || 0 }));
  } catch (e) { out.error = e.message; }
  return out;
}

/** 更新线索状态（运营跟进：contacted / registered / converted / dismissed） */
async function updateLeadStatus(pool, id, status, note) {
  const ST = ['new', 'contacted', 'registered', 'converted', 'dismissed'];
  const st = String(status || '').trim();
  if (ST.indexOf(st) < 0) return { ok: false, error: 'status 需为 ' + ST.join('/') };
  try {
    const set = ['status=?'], args = [st];
    if (note != null) { set.push('note=?'); args.push(String(note).slice(0, 512)); }
    if (st === 'contacted') set.push('contacted_at=NOW()');
    args.push(Number(id) || 0);
    await pool.query('UPDATE growth_leads SET ' + set.join(',') + ' WHERE id=?', args);
    return { ok: true };
  } catch (e) { return { ok: false, error: e.message }; }
}

/** CSV 导出、Excel 友好（BOM + CRLF） */
function toCsv(rows) {
  const esc = (v) => {
    const s = String(v == null ? '' : v);
    return /[",\r\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
  };
  const head = ['id', 'contact', 'bundle', 'app_name', 'domain', 'source', 'uplift_low', 'uplift_high',
    'network_count', 'rating', 'category', 'status', 'note', 'ip', 'created_at'];
  const lines = [head.join(',')];
  for (const r of rows) lines.push(head.map(k => esc(r[k])).join(','));
  return '\ufeff' + lines.join('\r\n');
}

module.exports = { estimateUplift, ensureTables, recordGrowthLead, leadsList, leadStats, updateLeadStatus, toCsv, validContact, categoryFactor, formatBenchmark };
