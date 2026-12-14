/* routes_engine_ops.js —— 引擎运维 API（品牌安全策略 · 反作弊统计/黑名单/配置 · ML 快照/校准/漂移/模型注册）
 * 2026-10-25 从 server.js 拆出。行为不变：块体逐字节搬运，原位置 mount（Express 注册顺序不变）。
 * _lastShadowDrift 是 server.js 的可变 let（引擎巡检写入），此处经 lastShadowDrift() getter 实时读取。 */
'use strict';

// 2026-10-27 补鉴权：本模块全部是引擎运维面（改策略/黑名单/模型），读开放、写必须 admin。
// 此前 POST /api/ml/model、/api/ml/calibrate 等裸注册可匿名变更模型状态（孤儿端点分诊发现）。
const security = require('./security');
const llm = require('./llm'); // /api/config/llm 引擎状态（批F 并入）
const catAffinity = require('./category_affinity');   // 数据驱动品类亲和度（替代人工边权）
const mlReadiness = require('./ml_readiness');        // 模型/数据门槛看板

let app, pool, brandSafety, anticheat, ml, runShadowDrift, lastShadowDrift;
function mount(c) {
  app = c.app; pool = c.pool; brandSafety = c.brandSafety; anticheat = c.anticheat; ml = c.ml;
  runShadowDrift = c.runShadowDrift; lastShadowDrift = c.lastShadowDrift;
  // 亲和度与门槛看板共用同一个 pool；只在这里 attach，不在热路径查库。
  catAffinity.attachPool(pool);
  mlReadiness.attachPool(pool);
  catAffinity.refresh().catch(() => {});
  const _t = setInterval(() => catAffinity.refresh().catch(() => {}), 5 * 60 * 1000);
  if (_t.unref) _t.unref();
// ===== 品牌安全策略 =====
app.get('/api/brand-safety/:cid', async (req, res) => {
  try { res.json(await brandSafety.policy(Number(req.params.cid))); }
  catch (e) { res.status(500).json({ error: e.message }); }
});
app.put('/api/brand-safety/:cid', security.requireAuth('admin'), async (req, res) => {
  try { res.json(await brandSafety.savePolicy(Number(req.params.cid), req.body || {})); }
  catch (e) { res.status(500).json({ error: e.message }); }
});
app.get('/api/brand-safety/report', async (_, res) => {
  try { res.json(await brandSafety.report()); }
  catch (e) { res.status(500).json({ error: e.message }); }
});
app.post('/api/brand-safety/classify', (req, res) => {
  const b = req.body || {};
  try { res.json(brandSafety.classify(b)); } catch (e) { res.status(500).json({ error: e.message }); }
});

// ===== 反作弊：统计 / 事件 / 黑名单 / 配置 =====
// 2026-11-05 收紧为 admin-only：此前"读开放"会把全平台拦截事件流（任意媒体 device_id/IP）
// 和阈值配置全文（=作弊校准说明书）泄露给任意登录广告主/媒体（11-05 广告主走查 P0 实证：
// 广告主令牌 200 / 匿名 401）。写接口本就是 admin，此处读对齐。
app.get('/api/anticheat/stats', security.requireAuth('admin'), async (_, res) => {
  try { res.json(await anticheat.stats()); } catch (e) { res.status(500).json({ error: e.message }); }
});
app.get('/api/anticheat/events', security.requireAuth('admin'), async (req, res) => {
  const page = parseInt(req.query.page) || 1;
  const pageSize = parseInt(req.query.pageSize) || 50;
  const filter = {};
  if (req.query.action) filter.action = req.query.action;
  if (req.query.reason) filter.reason = req.query.reason;
  if (req.query.device_id) filter.device_id = req.query.device_id;
  if (req.query.ip) filter.ip = req.query.ip;
  try { res.json(await anticheat.eventList(page, pageSize, filter)); } catch (e) { res.status(500).json({ error: e.message, items: [] }); }
});
app.get('/api/anticheat/blacklist', security.requireAuth('admin'), async (_, res) => {
  try { res.json(await anticheat.blacklistList()); } catch (e) { res.status(500).json({ error: e.message, items: [] }); }
});
app.post('/api/anticheat/blacklist', security.requireAuth('admin'), async (req, res) => {
  const b = req.body || {};
  const createdBy = (req.account && req.account.u) || 'api';
  try { res.json(await anticheat.blacklistAdd(b.kind, b.value, b.reason, b.auto === true, createdBy)); }
  catch (e) { res.status(500).json({ error: e.message }); }
});
app.delete('/api/anticheat/blacklist', security.requireAuth('admin'), async (req, res) => {
  const b = req.body || {};
  try { res.json(await anticheat.blacklistRemove(b.kind, b.value)); }
  catch (e) { res.status(500).json({ error: e.message }); }
});
app.get('/api/anticheat/config', security.requireAuth('admin'), async (_, res) => {
  try { res.json(await anticheat.getConfig()); } catch (e) { res.status(500).json({ error: e.message }); }
});
app.put('/api/anticheat/config', security.requireAuth('admin'), async (req, res) => {
  const b = req.body || {};
  try {
    if (b.key) {
      res.json(await anticheat.setConfig(b.key, b.value));
    } else {
      // 批量更新
      const results = {};
      for (const [k, v] of Object.entries(b)) {
        results[k] = (await anticheat.setConfig(k, v)).ok;
      }
      res.json({ ok: true, results });
    }
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// ===== ML 平台：快照 / 校准 / 漂移 / 健康度 / 模型注册 =====
// 2026-11-08：快照扩展为「生产基线（双通道）+ 门槛进度 + 数据驱动亲和度」三合一看板。
// 不新增端点（不触碰 route_baseline），所有附加查询都是 fail-soft 且带缓存。
app.get('/api/ml/snapshot', async (_, res) => {
  const base = ml.snapshot();
  // 通道漂移观测（2026-11-08）：NEURAL_ENGINE=1 时，refitCalibration 一旦把 neural:*
  // 校准器拟合出来，神经分就会自动覆盖 LR 出价，而基线可能仍声明 neural_v2.bidding=false。
  // 这里只观测、不改热路径；不一致时必须先评估并更新 model_baseline.js 才允许投产。
  const declared = (((base.baseline || {}).baseline || {}).channels) || {};
  const declaredBidding = Object.keys(declared).filter(k => declared[k] && declared[k].bidding);
  const runtimeNeural = !!(base.neural && base.neural.bidding);
  const gateState = require('./release_gate').state();
  const channel_drift = (runtimeNeural && declaredBidding.indexOf('neural_v2') < 0)
    ? { ok: false, runtime_neural_bidding: true, declared_bidding: declaredBidding,
        note: '运行时神经分已参与出价，但生产基线未签收 neural_v2.bidding；请先评估在线 AUC/校准并更新 model_baseline.js，不要带漂移投产。' }
    : { ok: true, runtime_neural_bidding: runtimeNeural, declared_bidding: declaredBidding,
        neural_gate: gateState.gates.neural_bidding.reason };
  const readiness = await mlReadiness.snapshot().catch(() => null);
  res.json(Object.assign({}, base, { readiness, channel_drift, cat_affinity: catAffinity.snapshot(), release_gate: gateState }));
});
app.post('/api/ml/calibrate', security.requireAuth('admin'), async (_, res) => { try { res.json(await ml.refitCalibration()); } catch (e) { res.status(500).json({ error: e.message }); } });
// 模型漂移巡检（影子流量回放）：机器人/控制台可手动触发与查看最近一次结果
app.get('/api/ml/shadow-drift', (_, res) => res.json({
  enabled: process.env.SHADOW_DRIFT === '1',
  schedule: '每日 04:10（SHADOW_DRIFT=1 时）',
  config: { file: process.env.SHADOW_FILE || '(默认 reallog 留出集)', offset: Number(process.env.SHADOW_OFFSET || 20000),
    limit: Number(process.env.SHADOW_LIMIT || 500), gate_auc: Number(process.env.SHADOW_GATE_AUC || 0.60) },
  last: lastShadowDrift(),
}));
app.post('/api/ml/shadow-drift', security.requireAuth('admin'), async (req, res) => {
  try {
    const b = req.body || {};
    res.json(await runShadowDrift({ offset: b.offset, limit: b.limit, gate: b.gate, file: b.file }));
  } catch (e) { res.status(500).json({ error: e.message }); }
});
app.get('/api/ml/drift', async (_, res) => { try { res.json(await ml.fs.driftReport()); } catch (e) { res.status(500).json({ error: e.message }); } });
app.get('/api/ml/health', async (_, res) => { try { res.json(await ml.registry.health()); } catch (e) { res.status(500).json({ error: e.message }); } });
app.post('/api/ml/model', security.requireAuth('admin'), async (req, res) => {
  const b = req.body || {};
  try {
    if (b.action === 'promote') return res.json(await ml.registry.promote(b.modelId, b.status, b.trafficPct));
    return res.json(await ml.registry.register(b));
  } catch (e) { res.status(500).json({ error: e.message }); }
});
app.get('/api/ml/models', (_, res) => res.json(ml.registry.list()));

// ===== 品牌安全黑名单（domain / keyword / bundle）=====
// 2026-11-01 从 server.js 并入：与上面的品牌安全策略同属"品牌安全"域，
// 此前挂在主文件里，改黑名单要跨文件找。策略是「按计划配置」，黑名单是「平台级清单」，两者互补。
app.get('/api/bs/blacklist', security.requireAuth('admin'), async (req, res) => {
  try {
    const [rows] = await pool.query('SELECT * FROM bs_blacklist ORDER BY id DESC');
    res.json(rows);
  } catch (e) { res.status(500).json({ error: e.message }); }
});
app.post('/api/bs/blacklist', security.requireAuth('admin'), async (req, res) => {
  const b = req.body || {};
  if (!['domain', 'keyword', 'bundle'].includes(b.kind)) return res.status(400).json({ error: 'kind 必须是 domain / keyword / bundle' });
  if (!String(b.value || '').trim()) return res.status(400).json({ error: 'value 必填' });
  try {
    const [r] = await pool.query('INSERT INTO bs_blacklist (kind,value,scope,enabled) VALUES (?,?,?,1)',
      [b.kind, String(b.value).trim().slice(0, 190), String(b.scope || '*').trim()]);
    res.json({ ok: true, id: r.insertId });
  } catch (e) { res.status(500).json({ error: e.message }); }
});
app.delete('/api/bs/blacklist/:id', security.requireAuth('admin'), async (req, res) => {
  try { await pool.query('DELETE FROM bs_blacklist WHERE id=?', [+req.params.id]); res.json({ ok: true }); }
  catch (e) { res.status(500).json({ error: e.message }); }
});

// ===== ⑥ LLM 意图引擎状态（首页要显示真实接入状态，不能嘴上说 LLM 实际是 heuristic）=====
// 2026-12-06 鉴权收口：引擎内部状态（LLM 是否进热路径）对匿名公开等于把"能力未生效"告诉对手；
// 前端全站 0 个消费方（已 grep 确认），改为仅管理员可读。
app.get('/api/config/llm', security.requireAdmin('config:llm'), async (req, res) => {
  const hot = String(process.env.LLM_HOT_PATH || '0') !== '0';
  res.json({ llm_enabled: !!llm.ENABLED, provider: llm.ENABLED ? 'configured' : 'none', hot_path: hot,
    note: hot ? 'LLM 已接入竞价热路径' : 'LLM 已配置但未进热路径（默认回落启发式，避免 p99 抖动）' });
});


}
module.exports = { mount };
