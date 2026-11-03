// ml/feature_store.js —— 特征平台（离线/在线一致性 + 版本化 + 点时间正确性 + 漂移监控）
//
// v1 的问题：特征在 bid_model.js:24 现场手算、只有 8 维、且离线（ml-pipeline）与在线各自实现一套。
// 这类"训练/serving 特征不一致"（training-serving skew）是线上模型效果崩塌的头号原因：
// 离线 AUC 0.78 上线变 0.62，往往不是模型不行，而是某个特征两边算法不同。
//
// 本模块把特征定义收敛为唯一真源：
//   · 注册表即为特征定义（名字/类型/变换函数/版本），在线与离线共用 compute()
//   · 每次在线打分可落库特征向量（ml_feature_log），离线训练直接读它 → 天然无 skew
//   · 特征版本化：改特征必须升 FEATURE_VERSION，旧模型拒绝加载（防止静默降级）
//   · PSI 监控：线上特征分布 vs 训练期分布漂移超阈值即告警

const crypto = require('crypto');

// v4（2026-10-27）：设备行为特征三列（sdk_event 派生，见 event_dict.deviceBehaviorOf）。
// 只扩注册表不动管线；v3 权重短维度默认 0，不会破坏线上打分。
// ⚠版本轴勿混（2026-11-01）：本常量是【特征向量 schema 版】（v4 在线 29 维 / v5 双写 35 维），
// 与【模型权重版本】（models/*.esmm.json，现产 v6，BP 曾误称 v7）是两套独立编号——
// v5 特征训出的下一代模型在模型轴上才是 v7。勿在 BP/报表里把两个轴的数字互串。
const FEATURE_VERSION = 'v4';
const HASH_BUCKETS = 64;

let pool = null;
function attachPool(p) { pool = p; }
async function initTables() {
  if (!pool) return;
  await pool.query(`CREATE TABLE IF NOT EXISTS ml_feature_log (
    id BIGINT AUTO_INCREMENT PRIMARY KEY, entity_type VARCHAR(24), entity_id VARCHAR(64),
    imp_id VARCHAR(64) DEFAULT '', feature_version VARCHAR(16), features JSON,
    label_click TINYINT NULL, label_conv TINYINT NULL, label_value_micros BIGINT NULL,
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP, INDEX idx_imp (imp_id), INDEX idx_ts (created_at)
  )`).catch(() => {});
  await pool.query(`CREATE TABLE IF NOT EXISTS ml_feature_ref (
    feature_version VARCHAR(16) PRIMARY KEY, stats TEXT, samples INT DEFAULT 0,
    updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP)`).catch(() => {});
  // 数据溯源（2026-11-01，尽调三问动作 6）：real=线上真实流量 / shadow=影子回放 / synthetic=合成样本。
  // 竞价路径天然只写 real（testMode 行不落特征、shadow_traffic 不走特征写入）——此列是给未来
  // 合成数据导入/离线评测的契约：训练与评测 SQL 一律 WHERE provenance='real'，杜绝合成数据自评。
  await pool.query("ALTER TABLE ml_feature_log ADD COLUMN provenance VARCHAR(16) NOT NULL DEFAULT 'real'").catch(() => {});
  await pool.query("ALTER TABLE ml_feature_log ADD INDEX idx_provenance (provenance, feature_version)").catch(() => {});
}

// ───────── 基础变换 ─────────
function h(str, buckets = HASH_BUCKETS) {
  const d = crypto.createHash('md5').update(String(str == null ? '' : str)).digest();
  return d.readUInt32BE(0) % buckets;
}
function clamp01(x) { return Math.max(0, Math.min(1, Number(x) || 0)); }
// 平滑率：小样本时向先验收缩（贝叶斯平滑），避免 1/2 曝光算出 50% CTR 这种噪声特征
function smoothRate(succ, total, prior = 0.02, k = 100) {
  return (Number(succ || 0) + prior * k) / (Number(total || 0) + k);
}
const TIER1 = new Set(['US', 'GB', 'CA', 'AU', 'DE', 'FR', 'JP', 'KR', 'SG']);
const TIER2 = new Set(['CN', 'BR', 'IN', 'RU', 'MX', 'ID', 'TH', 'VN', 'TR', 'IT', 'ES']);

// ───────── 特征注册表：唯一真源 ─────────
// 每项：{name, dim, fn(ctx)}
// ctx 约定：{ campaign, creative, publisher, device, geo, format, floorMicros, hour, relScore, stats }
const FEATURES = [
  { name: 'bias', dim: 1, fn: () => 1 },
  { name: 'cat_equal', dim: 1, fn: c => (c.cat && c.ctxCat && c.cat === c.ctxCat) ? 1 : 0 },
  { name: 'cat_absent', dim: 1, fn: c => (!c.cat || c.cat === 'all') ? 1 : 0 },
  { name: 'cat_mismatch', dim: 1, fn: c => (c.cat && c.ctxCat && c.cat !== c.ctxCat) ? 1 : 0 },
  { name: 'rel_score', dim: 1, fn: c => clamp01(c.relScore) },
  { name: 'kw_overlap', dim: 1, fn: c => clamp01(c.kwOverlap) },
  { name: 'hour_sin', dim: 1, fn: c => Math.sin((c.hour / 24) * 2 * Math.PI) },
  { name: 'hour_cos', dim: 1, fn: c => Math.cos((c.hour / 24) * 2 * Math.PI) },
  { name: 'dow_sin', dim: 1, fn: c => Math.sin((c.dow / 7) * 2 * Math.PI) },
  { name: 'is_weekend', dim: 1, fn: c => (c.dow === 0 || c.dow === 6) ? 1 : 0 },
  { name: 'is_video', dim: 1, fn: c => ['rewarded', 'interstitial', 'splash'].includes(String(c.format || '')) ? 1 : 0 },
  { name: 'is_native', dim: 1, fn: c => String(c.format || '') === 'native' ? 1 : 0 },
  { name: 'device_mobile', dim: 1, fn: c => Number(c.deviceType) === 1 ? 1 : 0 },
  { name: 'geo_tier', dim: 1, fn: c => (TIER1.has(c.geo) ? 1 : TIER2.has(c.geo) ? 0.5 : 0) },
  // 价格类特征：出价与市场的关系决定胜率，是 shading 与出价模型的关键输入
  { name: 'floor_norm', dim: 1, fn: c => clamp01(Number(c.floorMicros || 0) / Math.max(1, Number(c.targetCpm || 5000000))) },
  { name: 'bid_to_market', dim: 1, fn: c => clamp01(Number(c.bidMicros || 0) / Math.max(1, Number(c.marketMedianMicros || 5000000)) / 2) },
  // 历史表现（平滑）：让模型知道"这个 campaign / 素材历史上行不行"
  { name: 'campaign_ctr', dim: 1, fn: c => smoothRate(c.stats && c.stats.cClicks, c.stats && c.stats.cImps, 0.01, 200) },
  { name: 'campaign_cvr', dim: 1, fn: c => smoothRate(c.stats && c.stats.cConv, c.stats && c.stats.cClicks, 0.05, 100) },
  { name: 'creative_ctr', dim: 1, fn: c => smoothRate(c.stats && c.stats.crClicks, c.stats && c.stats.crImps, 0.01, 200) },
  { name: 'publisher_cvr', dim: 1, fn: c => smoothRate(c.stats && c.stats.pConv, c.stats && c.stats.pImps, 0.02, 300) },
  { name: 'campaign_age_log', dim: 1, fn: c => Math.log1p(Number(c.stats && c.stats.ageDays || 0)) },
  // 频次：第 N 次曝光给同一用户的边际效果递减（也是频控的模型侧表达）
  { name: 'freq_norm', dim: 1, fn: c => clamp01(Number(c.freq || 0) / 10) },
  // 隐私：无个性化同意时只能用上下文，模型需要知道这条样本"信息量更低"
  { name: 'no_personalization', dim: 1, fn: c => c.noPersonalization ? 1 : 0 },
  // ── v4 行为特征（sdk_event 派生；ctx.behavior 缺失时全 0，冷启动中性）──
  { name: 'dev_ev7d_norm', dim: 1, fn: c => clamp01(Math.log1p(Number((c.behavior && c.behavior.ev7d) || 0)) / 5) },
  { name: 'dev_days_active', dim: 1, fn: c => clamp01(Number((c.behavior && c.behavior.days_active) || 0) / 7) },
  { name: 'dev_pi_recent', dim: 1, fn: c => ((c.behavior && c.behavior.pi_recent) || 0) ? 1 : 0 },
  // 类目哈希（hashing trick）：避免维护巨大 one-hot 词表
  { name: 'cat_hash', dim: 1, fn: c => h(c.cat || 'unknown', 32) / 32 },
  { name: 'pub_hash', dim: 1, fn: c => h(c.publisher || 'unknown', 64) / 64 },
  { name: 'creative_hash', dim: 1, fn: c => h(c.creativeId || '0', 32) / 32 },
];

// ── v5 AI 交互特征（2026-11-01，R-A：把"采了没喂"的 9 信号中最稳的 6 个喂进特征集）──
// 数据源：imp.ext.ai_signals（pub_sdk 全栈已采集，此前只落 bid_win_ai_feature 供导出，未进模型）。
// 归一化口径与 bid_win_ai_feature 落库一致（深度/参与 0-1 原值，计数 log/clamp）。
// 纪律：v5 只用于【离线训练与 shadow 对比】，在线打分仍走 v4 compute()——切换须 v5 AUC 达标后灰度，
// 见 docs/dev-requirements-2026-11.md R-A 验收门。
const AI_FEATURES = [
  { name: 'ai_turn', dim: 1, fn: c => clamp01(Math.log1p(Number((c.aiSignals && c.aiSignals.session_turn_count) || 0)) / 4) },
  { name: 'ai_depth', dim: 1, fn: c => clamp01((c.aiSignals && c.aiSignals.task_completion_depth) || 0) },
  { name: 'ai_cge', dim: 1, fn: c => clamp01((c.aiSignals && c.aiSignals.content_generation_engagement) || 0) },
  { name: 'ai_dur', dim: 1, fn: c => clamp01(Number((c.aiSignals && c.aiSignals.session_duration_sec) || 0) / 600) },
  { name: 'ai_retry', dim: 1, fn: c => clamp01(Number((c.aiSignals && c.aiSignals.retry_count) || 0) / 5) },
  { name: 'ai_tool', dim: 1, fn: c => clamp01(Number((c.aiSignals && c.aiSignals.tool_invocation_count) || 0) / 10) },
];
const AI_DIM = AI_FEATURES.reduce((s, f) => s + f.dim, 0);
const FEATURE_VERSION_V5 = 'v5';

// v5 = v4 全量特征 + AI 交互特征（前缀保持不变，离线权重可按段对齐做热迁移评估）
// 注意：normalize() 只保留已知字段、会丢掉 aiSignals —— AI 段必须从原始 ctx 取值。
function computeV5(ctx) {
  const c = normalize(ctx);
  const x = compute(c);
  const sig = (ctx && ctx.aiSignals) || null;
  for (const f of AI_FEATURES) {
    const v = f.fn(Object.assign({}, c, { aiSignals: sig }));
    x.push(Number.isFinite(v) ? v : 0);
  }
  return x;
}

const DIM = FEATURES.reduce((s, f) => s + f.dim, 0);
const NAMES = FEATURES.reduce((a, f) => a.concat(f.dim > 1 ? Array.from({ length: f.dim }, (_, i) => f.name + i) : [f.name]), []);

function normalize(ctx = {}) {
  const now = ctx.now ? new Date(ctx.now) : new Date();
  return {
    cat: String((ctx.campaign && ctx.campaign.app_category) || ctx.cat || '').toLowerCase(),
    ctxCat: String((ctx.app_category || ctx.ctxCat || '')).toLowerCase(),
    relScore: ctx.relScore != null ? ctx.relScore : 0,
    kwOverlap: ctx.kwOverlap != null ? ctx.kwOverlap : 0,
    hour: ctx.hour != null ? ctx.hour : now.getHours(),
    dow: ctx.dow != null ? ctx.dow : now.getDay(),
    format: ctx.format || 'banner',
    deviceType: ctx.deviceType != null ? ctx.deviceType : (/Mobi|Android|iPhone/i.test(String(ctx.ua || '')) ? 1 : 2),
    geo: String(ctx.geo || ctx.country || '').toUpperCase(),
    floorMicros: ctx.floorMicros || 0,
    targetCpm: ctx.targetCpm || (ctx.campaign && ctx.campaign.target_cpm_micros) || 5000000,
    bidMicros: ctx.bidMicros || 0,
    marketMedianMicros: ctx.marketMedianMicros || 0,
    stats: ctx.stats || {},
    freq: ctx.freq || 0,
    noPersonalization: !!ctx.noPersonalization,
    publisher: ctx.publisher || '',
    creativeId: ctx.creativeId || '0',
    behavior: ctx.behavior || null,   // v4：设备行为特征（sdk_event 派生）
  };
}
// 在线打分与离线训练共用的唯一实现
function compute(ctx) {
  const c = normalize(ctx);
  const x = new Array(DIM);
  let i = 0;
  for (const f of FEATURES) { const v = f.fn(c); x[i++] = Number.isFinite(v) ? v : 0; }
  return x;
}

// ───────── 特征落库（供离线训练，天然保证一致性）─────────
// provenance（2026-11-01）：数据溯源标记（real/shadow/synthetic/test），训练与评测只认 'real'。
// 竞价路径默认 real；影子回放/合成数据导入时须显式传非 real 值——这是契约不是装饰。
// v5 双写（2026-11-01，R-A）：ctx.aiSignals 存在时同时落一行 v5（v4+AI 特征），供离线对比训练；
// 在线打分继续用 v4 compute()，v5 升级须走 R-A 验收门（AUC 对比达标后灰度）。
async function log(entityType, entityId, ctx, impId = '', provenance = 'real') {
  if (!pool) return;
  const x = compute(ctx);
  const prov = provenance === 'real' ? 'real' : String(provenance).slice(0, 16);
  await pool.query(
    `INSERT INTO ml_feature_log (entity_type,entity_id,imp_id,feature_version,features,provenance) VALUES (?,?,?,?,?,?)`,
    [entityType, String(entityId), String(impId), FEATURE_VERSION, JSON.stringify(x), prov]).catch(() => {});
  if (ctx && ctx.aiSignals) {
    await pool.query(
      `INSERT INTO ml_feature_log (entity_type,entity_id,imp_id,feature_version,features,provenance) VALUES (?,?,?,?,?,?)`,
      [entityType, String(entityId), String(impId), FEATURE_VERSION_V5, JSON.stringify(computeV5(ctx)), prov]).catch(() => {});
  }
  return x;
}
// 直接落"已算好的向量"（2026-11-04 数据飞轮）：竞价决策时 bid_kernel 已算出本次用的 v4 向量，
// 随胜出行落 bid_win_log.feat_ml 后回流侧原样回传——落库行与决策行严格同一向量，零 skew。
// ctx5 仅用于 v5 双写（请求侧 ai_signals 段），不影响 v4 行本身。
async function logVec(entityType, entityId, impId, x, opts = {}) {
  if (!pool) return null;
  const v = (Array.isArray(x) && x.length === DIM) ? x : null;
  if (!v) return null;
  const prov = (!opts.provenance || opts.provenance === 'real') ? 'real' : String(opts.provenance).slice(0, 16);
  await pool.query(
    `INSERT INTO ml_feature_log (entity_type,entity_id,imp_id,feature_version,features,provenance) VALUES (?,?,?,?,?,?)`,
    [entityType, String(entityId), String(impId), FEATURE_VERSION, JSON.stringify(v), prov]).catch(() => {});
  if (opts.ctx5 && opts.ctx5.aiSignals) {
    await pool.query(
      `INSERT INTO ml_feature_log (entity_type,entity_id,imp_id,feature_version,features,provenance) VALUES (?,?,?,?,?,?)`,
      [entityType, String(entityId), String(impId), FEATURE_VERSION_V5, JSON.stringify(computeV5(opts.ctx5)), prov]).catch(() => {});
  }
  return v;
}
// 取某次曝光已落库的 v4 特征行（标签回流后喂塔学：点击/转化事件发生时 ctx 已不在现场，
// 学习只能从落库向量来——这也是"落库向量必须=决策向量"的原因）。
async function rowForImp(impId) {
  if (!pool || !impId) return null;
  const [rows] = await pool.query(
    `SELECT entity_id, features FROM ml_feature_log WHERE imp_id=? AND feature_version=? AND label_click IS NOT NULL ORDER BY id DESC LIMIT 1`,
    [String(impId), FEATURE_VERSION]).catch(() => [[]]);
  const r = rows && rows[0];
  if (!r) return null;
  const x = safeJson(r.features);
  if (!Array.isArray(x) || x.length !== DIM) return null;
  return { entityId: r.entity_id, x };
}
// 标签回流：点时间正确——标签只能来自"该曝光之后"的行为
// 返回 {matched, backfilled} 供上层判断（matched=已有特征行被打上标签；backfilled=从胜出行补了一条带标签样本）
async function attachLabel(impId, { click, conv, valueMicros }) {
  if (!pool || !impId) return { matched: false, backfilled: false };
  const [r] = await pool.query(
    `UPDATE ml_feature_log SET label_click=?, label_conv=?, label_value_micros=? WHERE imp_id=?`,
    [click == null ? null : (click ? 1 : 0), conv == null ? null : (conv ? 1 : 0), conv ? (valueMicros || 0) : 0, String(impId)]).catch(() => [{}]);
  // 闭环补漏：曝光特征按采样率落库（默认 20%），未采中的曝光被点击/转化时 UPDATE 匹配不到行，
  // 标签就此丢失（约 80% 的正样本进不了训练集）。bid_win_log.feat_ml 保存了胜出决策用的同一套
  // v4 向量（bid_kernel compute() 写入，零 skew），这里用它回填一条带标签的完整样本。
  // ⚠2026-11-04 修复：此前读的是 feat（旧单模型 8 维向量），长度 ≠ DIM(29) 闸门永假 →
  //   回填静默全挂，70 条转化只有 15 条进了特征表（其余 55 条全靠采样命中）。
  let backfilled = false;
  if (r && r.affectedRows === 0) {
    try {
      const [[w]] = await pool.query('SELECT campaign_id, feat_ml FROM bid_win_log WHERE imp_id=? LIMIT 1', [String(impId)]);
      const vec = w ? safeJson(w.feat_ml) : null;
      if (Array.isArray(vec) && vec.length === DIM) {
        await pool.query(
          `INSERT INTO ml_feature_log (entity_type,entity_id,imp_id,feature_version,features,label_click,label_conv,label_value_micros) VALUES ('campaign',?,?,?,?,?,?,?)`,
          [String(w.campaign_id || 0), String(impId), FEATURE_VERSION, JSON.stringify(vec),
           click == null ? null : (click ? 1 : 0), conv == null ? null : (conv ? 1 : 0), conv ? (valueMicros || 0) : 0]).catch(() => {});
        backfilled = true;
      }
    } catch (e) { /* 回填失败不影响主链路 */ }
  }
  return { matched: !!(r && r.affectedRows > 0), backfilled };
}
async function trainingSet({ sinceDays = 7, limit = 50000, objective = 'conv' } = {}) {
  if (!pool) return [];
  const [rows] = await pool.query(
    `SELECT imp_id, entity_id, features, label_click, label_conv, label_value_micros FROM ml_feature_log
     WHERE feature_version=? AND label_conv IS NOT NULL AND created_at > NOW() - INTERVAL ? DAY LIMIT ?`,
    [FEATURE_VERSION, Number(sinceDays), Number(limit)]);
  return rows.map(r => ({
    impId: r.imp_id, entityId: r.entity_id,
    x: safeJson(r.features) || [],
    yClick: r.label_click == null ? 0 : Number(r.label_click),
    yConv: Number(r.label_conv) || 0,
    valueMicros: Number(r.label_value_micros) || 0,
  })).filter(r => Array.isArray(r.x) && r.x.length === DIM);
}
// JSON 列兼容解析（2026-11-04 修复）：mysql2 会把 JSON 类型列自动解析成 JS 对象/数组，
// 此前对它再 JSON.parse(String(arr)) 必然抛错 → 返回 null → rowForImp/trainingSet/saveRef
// 全部静默空转（点击/转化的 learnFromLog 学不到向量，校准与 PSI 也永远拿不到训练集）。
// MEDIUMTEXT 列（如 bid_win_log.feat_ml）仍是字符串，走正常 parse。
function safeJson(s) {
  if (s == null) return null;
  if (Array.isArray(s) || typeof s === 'object') return s;
  try { return JSON.parse(s); } catch (e) { return null; }
}

// ───────── 漂移监控：PSI（Population Stability Index）─────────
// 经验阈值：<0.1 稳定；0.1~0.25 需关注；>0.25 显著漂移（该重训了）
function psi(expected, actual, bins = 10) {
  if (!expected.length || !actual.length) return null;
  const all = expected.concat(actual);
  const lo = Math.min(...all), hi = Math.max(...all);
  if (hi === lo) return 0;
  const w = (hi - lo) / bins;
  const bucket = (arr) => {
    const c = new Array(bins).fill(0);
    arr.forEach(v => { let i = Math.floor((v - lo) / w); if (i >= bins) i = bins - 1; if (i < 0) i = 0; c[i]++; });
    return c.map(x => Math.max(x / arr.length, 1e-6));
  };
  const e = bucket(expected), a = bucket(actual);
  let s = 0;
  for (let i = 0; i < bins; i++) s += (a[i] - e[i]) * Math.log(a[i] / e[i]);
  return +s.toFixed(4);
}
// 线上实时特征分布（滚动窗口）与训练期参考分布对比
const onlineWindow = new Map(); // featureIndex -> array
const WINDOW_MAX = 2000;
function observeOnline(x) {
  for (let i = 0; i < x.length; i++) {
    let a = onlineWindow.get(i);
    if (!a) { a = []; onlineWindow.set(i, a); }
    a.push(x[i]);
    if (a.length > WINDOW_MAX) a.shift();
  }
}
async function saveRef(samples = 5000) {
  if (!pool) return null;
  const [rows] = await pool.query('SELECT features FROM ml_feature_log WHERE feature_version=? ORDER BY id DESC LIMIT ?', [FEATURE_VERSION, Number(samples)]);
  const cols = Array.from({ length: DIM }, () => []);
  rows.forEach(r => { const x = safeJson(r.features); if (Array.isArray(x)) x.forEach((v, i) => { if (cols[i]) cols[i].push(v); }); });
  await pool.query(`INSERT INTO ml_feature_ref (feature_version,stats,samples) VALUES (?,?,?)
    ON DUPLICATE KEY UPDATE stats=VALUES(stats), samples=VALUES(samples)`,
    [FEATURE_VERSION, JSON.stringify(cols), rows.length]).catch(() => {});
  return { version: FEATURE_VERSION, samples: rows.length };
}
async function driftReport(threshold = 0.25) {
  let ref = null;
  if (pool) {
    try {
      const [[r]] = await pool.query('SELECT stats FROM ml_feature_ref WHERE feature_version=?', [FEATURE_VERSION]);
      if (r && r.stats) ref = safeJson(r.stats);
    } catch (e) {}
  }
  if (!ref) return { ok: false, reason: 'NO_REFERENCE' };
  const items = [];
  for (let i = 0; i < DIM; i++) {
    const online = onlineWindow.get(i);
    if (!online || online.length < 50) continue;
    const v = psi(ref[i] || [], online);
    if (v != null && v > threshold) items.push({ feature: NAMES[i], psi: v });
  }
  items.sort((a, b) => b.psi - a.psi);
  return { ok: true, version: FEATURE_VERSION, threshold, drifted: items.slice(0, 20), worst: items[0] || null, alert: items.length > 0 };
}

module.exports = {
  FEATURE_VERSION, DIM, NAMES, FEATURES,
  FEATURE_VERSION_V5, AI_FEATURES, AI_DIM, computeV5,
  attachPool, initTables, compute, normalize, log, logVec, rowForImp, attachLabel, trainingSet,
  psi, observeOnline, saveRef, driftReport, smoothRate, clamp01, h,
};
