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
const releaseGate = require('../release_gate');    // 放行闸门：bidding 真值必须包含基线签收
const autoRollback = require('./auto_rollback');   // 30 分钟窗口退化告警 + 紧急收紧（默认关）

const FLUSH_MS = Number(process.env.ML_FLUSH_MS || 30000);
let _pool = null;

function attachPool(pool) {
  _pool = pool;
  fs.attachPool(pool); mo.attachPool(pool); cal.attachPool(pool); bandit.attachPool(pool); registry.attachPool(pool);
}
async function init() {
  await fs.initTables();
  await mo.initTables();
  await cal.initTables();
  await bandit.initTables();
  await registry.initTables();
  await Promise.all([mo.load(), cal.load(), bandit.load(), registry.load()]);
  // 内置模型登记：ml_model 此前恒 0 行（只有手动 register 过才有），健康度面板看不见在服务的模型。
  try { await registry.ensureDefaults(); } catch (e) {}
  // 启动即完成神经塔自检：tryInit 原本是惰性的（首次竞价才跑），导致启动后 /api/ml/snapshot
  // 的 healthy 假报 false（模型其实可用），运维无法区分“模型坏了”和“还没被调用过”。
  try { neuralBridge.init(); } catch (e) {}
}
function startWorkers() {
  const t1 = setInterval(() => { mo.flush().catch(() => {}); bandit.flush().catch(() => {}); }, FLUSH_MS);
  // 每 30 分钟：先闭合负样本窗口，再重拟合校准器。
  // 顺序不能反：没有新负样本，trainingSet 永远是上一次回填的快照（飞轮空转）。
  // 同一节拍把影子评估窗口落库（ml_eval_log）：否则 AUC 没有历史，上线回归比对无据可依。
  const t2 = setInterval(() => {
    fs.labelMature().then(() => refitCalibration()).catch(() => {});
    registry.flushWindows().catch(() => {});
    // 2026-11-12：窗口落库后立刻判退化。默认完全关闭（env 未设），
    // 开启后也只有显式 AUTO_ROLLBACK_APPLY=1 才写 override，绝不替换权重。
    // 放在工作节拍而非竞价热路径：退化判定要查 ml_eval_log，不能进 /openrtb2/bid。
    if (process.env.AUTO_ROLLBACK === '1') {
      autoRollback.run(_pool, { apply: process.env.AUTO_ROLLBACK_APPLY === '1' })
        .then(r => {
          if (r.evaluation && r.evaluation.alert) {
            console.warn('[auto-rollback] ' + r.evaluation.reasons.join(',')
              + ' action=' + JSON.stringify(r.action));
          }
        }).catch(() => {});
    }
  }, 30 * 60 * 1000);
  // 每 6 小时刷新特征参考分布（漂移基线）
  const t3 = setInterval(() => { fs.saveRef().catch(() => {}); }, 6 * 60 * 60 * 1000);
  // 启动自愈：库里的校准器可能来自旧代码（实测存在 A<0 的非单调曲线，加载后被 has() 忽略）。
  // 若不立刻重拟合，新计划会在“无可用校准器”状态下用未校准概率出价（实测 pCTR 0.94 vs 真实 3.5%，
  // 虚高 27 倍）直到下一个 30 分钟节拍。启动后 45 秒（等首批曝光落库）先重拟合一次。
  const t0 = setTimeout(() => { fs.labelMature().then(() => refitCalibration()).catch(() => {}); }, 45 * 1000);
  [t0, t1, t2, t3].forEach(t => t.unref && t.unref());
  return { bootCalib: t0, flushTimer: t1, calibTimer: t2, refTimer: t3 };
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
  const m = registry.active('pCVR') || { model_id: 'pCVR:lr-tower' };
  registry.logPrediction(m.model_id, mo.predict(cid, x).pcvr, sample && sample.conv ? 1 : 0);
}
// 从落库特征行学习：点击/转化发生时请求上下文已不在现场，学习只能用落库向量——
// 这正是"落库向量必须=决策向量"（feat_ml / logVec）的原因。
async function learnFromLog(impId, sample) {
  const row = await fs.rowForImp(impId);
  if (!row) return false;
  const cid = Number(row.entityId) || 0;
  mo.learn(cid, row.x, sample);
  const m = registry.active('pCVR') || { model_id: 'pCVR:lr-tower' };
  try { registry.logPrediction(m.model_id, mo.predict(cid, row.x).pcvr, sample && sample.conv ? 1 : 0); } catch (e) {}
  return true;
}
// 曝光胜出即学负样本（bid_kernel 决策向量经 bid.ext.feat_ml 原样回传，不落库、不采样）
async function onWin(cid, x) {
  if (!Array.isArray(x) || x.length !== fs.DIM) return false;
  const c = Number(cid) || 0;
  mo.learn(c, x, { click: 0, conv: 0 });
  // 曝光 = CVR 的负样本：影子评估必须同时看到正负例，否则 AUC 无从计算（此前只记点击/转化，
  // 缓冲区里永无负例 → evaluate() 恒返回 AUC=null，ml_eval_log 实际没落过一条有效记录）。
  try { registry.logPrediction('pCVR:lr-tower', mo.predict(c, x).pcvr, 0); } catch (e) {}
  return true;
}
async function onImpression(impId, cid, ctx) {
  const x = fs.compute(ctx);
  return fs.log('campaign', cid, ctx, impId) || x;
}
// 落"决策用的那个向量"（feat_ml 回传路径），v5 双写按请求侧 ai_signals 补算
// nn：本次决策时神经网输出的原始分 {ctr, cvr}（bid_kernel 经 bid.ext.feat_nn 回传）——
// 随曝光落库后，refitCalibration 才能用"真正服务过的"分数拟合 neural:* 校准器。
async function onImpressionVec(impId, cid, x, ctx5, nn) {
  return fs.logVec('campaign', cid, impId, x, { ctx5, nn });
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
  // 神经校准的样本源与 LR 塔【独立】（2026-11-07）：它读胜出行（100% 覆盖），不读 ml_feature_log 抽样。
  // 两者样本门槛不同，LR 样本不足时不能连带把神经校准也拦住（否则神经塔永远停在禁用）。
  let neuralStat = { pairs: 0, fitted: 0 };
  const neuralOut = [];
  // ★ 死锁根除：拟合只看【能否留痕】，不看【是否用神经分出价】。
  // 旧实现用 isEnabled() 把 neuralPairs() 也挡在门外：NEURAL_ENGINE=0 → 不取样本 → 永远拟合不出曲线 → 更不敢开。
  if (neuralBridge.isTraceable()) {
    const np = await fs.neuralPairs();
    const nctr = Array.isArray(np && np.ctr) ? np.ctr : [];
    const ncvr = Array.isArray(np && np.cvr) ? np.cvr : [];
    neuralStat.pairs = nctr.length;
    if (nctr.length >= 200) { const rc = await cal.fit('neural:ctr', nctr); if (rc.ok) { neuralOut.push(Object.assign({ model: 'neural:ctr' }, rc)); neuralStat.fitted++; } }
    if (ncvr.length >= 200) { const rv = await cal.fit('neural:cvr', ncvr); if (rv.ok) { neuralOut.push(Object.assign({ model: 'neural:cvr' }, rv)); neuralStat.fitted++; } }
  }
  if (rows.length < 200) return { ok: false, reason: 'INSUFFICIENT_SAMPLES', n: rows.length, models: neuralOut.length, neural: neuralStat };
  const byCid = new Map();
  for (const r of rows) {
    const cid = Number(r.entityId) || 0;
    if (!byCid.has(cid)) byCid.set(cid, []);
    byCid.get(cid).push(r);
  }
  const out = neuralOut.slice();
  // 计划级校准器的最小样本量（2026-11-06）：从 100 提到 300。
  // 100~300 这个区间拟合出的曲线在真实数据上表现为“把档位压成一团”——
  // 实测 ctr:1（136 行）校准后输出缩到 0.0013~0.0014（真实计划 CTR 量级远超此），
  // 等于把该计划的 pCTR 抹成常数且水位偏低。样本不足时【主动丢弃】计划级校准器，
  // 让它回退到 2049 行拟合出的全局曲线，比套一条噪声曲线安全得多。
  const MIN_CAMPAIGN_SAMPLES = 300;
  for (const [cid, list] of byCid) {
    if (list.length < MIN_CAMPAIGN_SAMPLES) {
      if (cid !== 0) {
        await cal.drop(`ctr:${cid}`).catch(() => {});
        await cal.drop(`cvr:${cid}`).catch(() => {});
      }
      continue;
    }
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
  // 神经引擎(cold-start 先验)校准：已在函数开头按胜出行直读拟合并计入 neuralStat（见上）。
  // 历史注释保留：此前用 neuralBridge.scoreFeatures(r.x) 事后重算——神经网输入是
  //   industry/goal/channel/adunit/os/ctag 这类字符串，不可能从 29 维 v4 向量反推。
  //   旧实现把 x[0..6]（bias=1 / 品类命中标志 / 小时正弦）当字符串用，于是所有样本都落在
  //   同一组哈希桶上，神经分几乎并列在 0.52~0.55，拟合出的曲线无斜率（实测 A=-0.41 与 A=-0.024），
  //   等于用一个常数替代了 pCVR、把 pCTR 排序反着用。
  //   现在只用落库的真实分（nn_ctr_raw/nn_cvr_raw）；没有就跳过，绝不拿伪造样本凑数。
  // 样本源 = 胜出行直读（见函数开头 neuralPairs）：100% 覆盖，不依赖 20% 抽样与"已打标"闸门。
  const g = await cal.fit('cvr:0', globals);
  return { ok: true, models: out.length, global: g, neural: neuralStat };
}

function snapshot() {
  // 生产基线口径随快照一起返回：一套融合口径 + 两个打分通道（LR 出价 / 神经影子）。
  // v3/v4/v5/v6 都不是「可切换的模型版本」，详见 model_baseline.js 的 channels / capabilities。
  let baseline = null;
  try { baseline = require('../model_baseline').checks(); } catch (e) { baseline = { ok: false, error: e.message }; }
  return {
    feature_version: fs.FEATURE_VERSION, dim: fs.DIM,
    baseline,
    release_gate: releaseGate.state(),
    // 历史评估产物的来源豁免状态（唯一真源 ml/data_provenance.js，可过期）：
    // 运维看这里就知道「当前基线是不是在豁免态、还剩几天、到期后该换成哪份」，不必翻源码。
    provenance_waiver: require('./data_provenance').waiverStatus(),
    towers: mo.snapshot(), calibration: cal.snapshot(),
    bandit: bandit.snapshot(), registry: registry.list(),
    // bidding 与 enabled 必须分开看：enabled=true 只说明"模型加载好了"；
    // 真正参与出价还需要两条校准曲线可用 + 基线签收（三道闸缺一不可）。
    neural: { enabled: neuralBridge.isEnabled(), traceable: neuralBridge.isTraceable(), healthy: neuralBridge.isHealthy(),
      // 准入闸门（ml/model_gate.js）：healthy 只说明"能算"，admitted 才说明"可信"。
      // 被拒时 model_gate.code 直接给出拒绝理由（形状/来源/评估），last_reason 同步为 GATE_<code>。
      admitted: neuralBridge.isAdmitted(), model_gate: neuralBridge.gate(),
      bidding: !!(neuralBridge.isEnabled() && cal.has('neural:ctr') && cal.has('neural:cvr') && releaseGate.allow('neural_bidding')),
      bidding_gate: { engine_enabled: neuralBridge.isEnabled(),
        cal_neural_ctr: cal.has('neural:ctr'), cal_neural_cvr: cal.has('neural:cvr'),
        baseline_signoff: releaseGate.allow('neural_bidding') },
      last_reason_note: 'last_reason 只是最近一次自检/预测的诊断码（启动自检会写成 OK），不能据此判断是否出价；是否参与出价只看 bidding。',
      model: neuralBridge.model, last_reason: neuralBridge.lastReason(), cooldown_until: neuralBridge.cooldownUntil() },
  };
}

module.exports = {
  attachPool, init, startWorkers, score, bid, learn, learnFromLog, onWin,
  onImpression, onImpressionVec, onClick, onConversion, refitCalibration, snapshot,
  fs, mo, cal, bandit, registry, neuralBridge,
};
