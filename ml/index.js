// ml/index.js —— ML 平台统一入口：特征 → 多目标预估 → 校准 → 出价 → Bandit → 回流学习 → 监控
//
// 一条完整闭环（也是"平台化"和"单模型"的区别）：
//   竞价时：compute(x) → predict(pCTR/pCVR/pLTV) → calibration → bidFor → shade（竞价层）
//   行为回流：click/conversion → attachLabel → learn（各塔 SGD）→ 周期性 fit calibration
//   素材选择：bandit.choose（上下文感知，而非无上下文 Thompson）
//   监控：feature PSI 漂移 + 模型 AUC/ECE + registry 灰度状态

const fs = require('./feature_store');
const mo = require('./multi_objective');
const cal = require('./calibration');
const bandit = require('./bandit');
const registry = require('./registry');
const neuralBridge = require('./neural_bridge');   // 离线预训练权重(含阿里妈妈 CVR 头)接入在线出价 + 校准

const FLUSH_MS = Number(process.env.ML_FLUSH_MS || 30000);

function attachPool(pool) {
  fs.attachPool(pool); mo.attachPool(pool); cal.attachPool(pool); bandit.attachPool(pool); registry.attachPool(pool);
}
async function init() {
  await fs.initTables();
  await mo.initTables();
  await cal.initTables();
  await bandit.initTables();
  await registry.initTables();
  await Promise.all([mo.load(), cal.load(), bandit.load(), registry.load()]);
}
function startWorkers() {
  const t1 = setInterval(() => { mo.flush().catch(() => {}); bandit.flush().catch(() => {}); }, FLUSH_MS);
  // 每 30 分钟重拟合校准器：模型权重在变，校准参数必须跟着变
  const t2 = setInterval(() => { refitCalibration().catch(() => {}); }, 30 * 60 * 1000);
  // 每 6 小时刷新特征参考分布（漂移基线）
  const t3 = setInterval(() => { fs.saveRef().catch(() => {}); }, 6 * 60 * 60 * 1000);
  [t1, t2, t3].forEach(t => t.unref && t.unref());
  return { flushTimer: t1, calibTimer: t2, refTimer: t3 };
}

// ───────── 竞价热路径 ─────────
function score(cid, ctx) {
  const x = fs.compute(ctx);
  fs.observeOnline(x);
  const pred = mo.predict(cid, x);
  return { x, pred };
}
function bid(cid, ctx, opts = {}) {
  const { x, pred } = score(cid, ctx);
  const b = mo.bidFor({
    pred, goal: opts.goal || { type: 'CPM', targetCpmMicros: opts.targetCpmMicros || 5000000 },
    floorMicros: opts.floorMicros || 0, maxBidMicros: opts.maxBidMicros || 0,
    bidAdjust: opts.bidAdjust || 1, allowBelowFloor: opts.allowBelowFloor,
  });
  return { ...b, x, pred };
}

// ───────── 回流学习 ─────────
// 三事件学习轴（2026-11-04 数据飞轮收口，此前 ml.learn 全仓无生产调用者 → 五张 ML 表恒 0 行）：
//   曝光 → onWin：负样本，纯内存 SGD 无 I/O，每次胜出都学（CTR 塔负例的唯一来源；采样只限【落库】不限【学习】）
//   点击 → onClick：标签回填/落库 + 从落库向量学正样本
//   转化 → onConversion：同上（CVR/价值塔正样本）
// 已知取舍：同一曝光先学负样本、后到点击再学正样本 = 每个点击多一条幻影负例，
// 偏差量级 ≤ 点击率（~1%），方向为系统性低估、可被校准层吸收；换来的是零缓冲的实时学习。
async function learn(cid, ctx, sample) {
  const x = fs.compute(ctx);
  mo.learn(cid, x, sample);
  // 校准与监控用采样：全量记录会把日志表写爆
  const m = registry.active('pCVR') || { model_id: 'pCVR:default' };
  registry.logPrediction(m.model_id, mo.predict(cid, x).pcvr, sample && sample.conv ? 1 : 0);
}
// 从落库特征行学习：点击/转化发生时请求上下文已不在现场，学习只能用落库向量——
// 这正是"落库向量必须=决策向量"（feat_ml / logVec）的原因。
async function learnFromLog(impId, sample) {
  const row = await fs.rowForImp(impId);
  if (!row) return false;
  const cid = Number(row.entityId) || 0;
  mo.learn(cid, row.x, sample);
  const m = registry.active('pCVR') || { model_id: 'pCVR:default' };
  try { registry.logPrediction(m.model_id, mo.predict(cid, row.x).pcvr, sample && sample.conv ? 1 : 0); } catch (e) {}
  return true;
}
// 曝光胜出即学负样本（bid_kernel 决策向量经 bid.ext.feat_ml 原样回传，不落库、不采样）
async function onWin(cid, x) {
  if (!Array.isArray(x) || x.length !== fs.DIM) return false;
  mo.learn(Number(cid) || 0, x, { click: 0, conv: 0 });
  return true;
}
async function onImpression(impId, cid, ctx) {
  const x = fs.compute(ctx);
  return fs.log('campaign', cid, ctx, impId) || x;
}
// 落"决策用的那个向量"（feat_ml 回传路径），v5 双写按请求侧 ai_signals 补算
async function onImpressionVec(impId, cid, x, ctx5) {
  return fs.logVec('campaign', cid, impId, x, { ctx5 });
}
async function onClick(impId) {
  const r = await fs.attachLabel(impId, { click: 1 });
  await learnFromLog(impId, { click: 1, conv: 0 });
  return r;
}
async function onConversion(impId, valueMicros) {
  const r = await fs.attachLabel(impId, { click: 1, conv: 1, valueMicros });
  await learnFromLog(impId, { click: 1, conv: 1, valueMicros });
  return r;
}

async function refitCalibration() {
  const rows = await fs.trainingSet({ sinceDays: 7, limit: 50000 });
  if (rows.length < 200) return { ok: false, reason: 'INSUFFICIENT_SAMPLES', n: rows.length };
  const byCid = new Map();
  for (const r of rows) {
    const cid = Number(r.entityId) || 0;
    if (!byCid.has(cid)) byCid.set(cid, []);
    byCid.get(cid).push(r);
  }
  const out = [];
  for (const [cid, list] of byCid) {
    if (list.length < 100) continue;
    // ⚠必须用未校准输出拟合：predict() 内部会再过一层校准，用它当输入等于"校准的校准"，
    // 每轮 refit 叠一层，且一旦某轮退化成常数就永久抹平排序信号（2026-11-06 实测）。
    const preds = list.map(r => ({ score: mo.predictRaw(cid, r.x).pcvr, label: r.yConv }));
    const res = await cal.fit(`cvr:${cid}`, preds);
    if (res.ok) out.push(res);
    // CTR 塔同样必须校准：实测线上 pCTR 吐 0.9878（真实 CTR ~1~4%），
    // CPA 出价 = pCTR×pCVR×目标CPA，这一项不校准就直接虚高一个数量级。
    const ctrPreds = list.map(r => ({ score: mo.predictRaw(cid, r.x).pctr, label: r.yClick }));
    const rc = await cal.fit(`ctr:${cid}`, ctrPreds);
    if (rc.ok) out.push(rc);
  }
  // 全局校准器（新 campaign 冷启动用）
  const globals = rows.map(r => ({ score: mo.predictRaw(0, r.x).pcvr, label: r.yConv }));
  const globalCtr = rows.map(r => ({ score: mo.predictRaw(0, r.x).pctr, label: r.yClick }));
  const gc = await cal.fit('ctr:0', globalCtr);
  if (gc.ok) out.push(gc);
  // 神经引擎(cold-start 先验)校准：用真实回流标签拟合 neural:ctr / neural:cvr 全局校准器，
  // 修正神经输出过度自信（早期观察到 pctr≈0.98）。需 NEURAL_ENGINE 开启且模型可服务才生效。
  if (neuralBridge.isEnabled()) {
    const ctrPairs = [], cvrPairs = [];
    for (const r of rows) {
      // raw：拿神经网未校准输出拟合，否则每轮 refit 都在已校准值上再叠一层
      const s = neuralBridge.scoreFeatures(r.x, null, { raw: true });
      if (!s) continue;
      ctrPairs.push({ score: s.pctr, label: r.yClick });
      cvrPairs.push({ score: s.pcvr, label: r.yConv });
    }
    if (ctrPairs.length >= 200) { const rc = await cal.fit('neural:ctr', ctrPairs); if (rc.ok) out.push(Object.assign({ model: 'neural:ctr' }, rc)); }
    if (cvrPairs.length >= 200) { const rv = await cal.fit('neural:cvr', cvrPairs); if (rv.ok) out.push(Object.assign({ model: 'neural:cvr' }, rv)); }
  }
  const g = await cal.fit('cvr:0', globals);
  return { ok: true, models: out.length, global: g };
}

function snapshot() {
  return {
    feature_version: fs.FEATURE_VERSION, dim: fs.DIM,
    towers: mo.snapshot(), calibration: cal.snapshot(),
    bandit: bandit.snapshot(), registry: registry.list(),
    neural: { enabled: neuralBridge.isEnabled(), healthy: neuralBridge.isHealthy(), model: neuralBridge.model },
  };
}

module.exports = {
  attachPool, init, startWorkers, score, bid, learn, learnFromLog, onWin,
  onImpression, onImpressionVec, onClick, onConversion, refitCalibration, snapshot,
  fs, mo, cal, bandit, registry, neuralBridge,
};
