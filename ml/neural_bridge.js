'use strict';
// ml/neural_bridge.js —— 把 ml-pipeline「离线真实公开集预训练」的 ESMM 权重接入在线出价热路径。
//
// 角色：作为 per-campaign LR 的「冷启动先验」覆盖 pCTR/pCVR，使离线训练成果(含阿里妈妈 CVR 头)在线生效。
// 安全闸门（2026-11-08 两态语义）：
//   · traceable：模型文件存在且可加载 → 无论 NEURAL_ENGINE 是否开启，都计算 raw 分并留痕（shadow_only）。
//   · enabled  ：仅当 NEURAL_ENGINE==='1' 且模型健康且校准器可用，才允许用神经概率覆盖 LR 出价。
//   · neural_cvr.load 内置 provenance 白名单：仅 real-public / real-db-reallog 可加载，
//     synthetic / undefined 一律抛错 → 此处捕获后回落 LR（绝不静默用错模型）。
//   · 「能加载」≠「可信」：provenance 白名单 + 特征契约只回答文件能不能算，不回答这段权重是不是
//     在这套特征空间上训的、留出段上是否还达标。所以 tryInit 里还有第二道闸门 ml/model_gate.js：
//     spec 必须与生产基线逐项一致、必须配套 *.eval.json 且 pass=true / AUC 不低于基线 / 同一留出段。
//     任一条不满足即【拒绝采用并回落 LR】，拒绝码写进 lastReason 与 /api/ml/snapshot，绝不静默降级。
//     实测反例：把 ml-pipeline 的 finetune 产物当升级包挂上 NEURAL_MODEL → AUC(CTR)=0.5065（随机）、
//     LogLoss 1.6166、ECE 0.3908，而它是 real-db-reallog，白名单会痛快放行。这就是第二道闸门的由来。
// 校准：神经输出与 LR 共用同一 calibration 单例（calibration.load 从 DB 加载后共享），
//       predict/scoreRow 出栈即过 calibration.apply('neural:ctr'/'neural:cvr')；
//       没有【可用】（单调不减且有分辨力）的曲线时 pctr/pcvr 恒为 null（回落 LR），
//       但 raw_* 仍回传给落库链路 —— 校准器必须先有样本才可能被拟合出来。

const path = require('path');
const fs = require('fs');
let neuralCvr = null;
try {
  // 2026-11-08 架构收口：在线运行时只 require 仓库内模块。
  // 旧实现跨两个独立 git 仓库 require（marketing-agent/neural_cvr → ml-pipeline/core/ml），
  // 单独部署 bidder 时会静默回落 LR。现在 esmm_core.js 是那份内核的逐字 vendor 快照，
  // feature_contract.js 是特征归一的单一真源（同时修掉旧 normDense 只认三列的 skew）。
  neuralCvr = require('./neural_runtime');
} catch (e) {
  console.warn('[neural_bridge] 无法加载 neural_runtime，回落 LR: ' + (e && e.message));
  neuralCvr = null;
}
// 与 LR 共用同一校准单例：calibration.load() 从 DB 加载后，两套预估共享同一组校准器
const calibration = require('./calibration');
const dmp = require('./dmp');   // 自建人群标签（真实流量在线查画像）
const hs = require('./hist_stats'); // 历史表现特征（campaign/creative/publisher CTR）
const modelGate = require('./model_gate'); // 准入闸门：形状 / 来源 / 留出评估，任一不符即拒绝采用

const BIDDER_ROOT = path.resolve(__dirname, '..');
// 模型路径不再依赖每个启动脚本都注入 NEURAL_MODEL：缺省取仓库内 production.esmm.json，
// 相对路径按 bidder 根目录解析（从别的 cwd 拉起也能找到；provenance 仍由 neural_cvr 白名单把关）。
const MODEL = path.resolve(BIDDER_ROOT, process.env.NEURAL_MODEL || 'models/production.esmm.json');
// ★ 2026-11-08 死锁根除：把【出价开关】与【留痕能力】拆成两个概念。
// 旧实现让 NEURAL_ENGINE 同时决定「是否用神经分出价」和「是否落 raw 分」：
// 关掉出价 → feat_nn 永不落库 → neural:* 校准器永远拟合不出来 → 更不敢启用，形成闭环死锁。
// 正确语义：只要模型文件存在且可加载就尽量算 raw 并留痕（shadow_only，绝不参与出价）；
// 只有 NEURAL_ENGINE=1 且模型健康且校准器可用时，才允许覆盖 LR 预估值。
const traceable = !!neuralCvr && fs.existsSync(MODEL);
const enabled = process.env.NEURAL_ENGINE === '1' && traceable;
let initialized = false, healthy = false;
let traceFailUntil = 0;   // 模型不可解析时冷却 60s，避免热路径每次请求都抛异常
let lastReason = null;    // 最近一次回落原因，供 /api/ml/snapshot 观测
let admitted = null;      // null=未判定 / true=通过准入闸门 / false=被拒绝（拒绝后既不出价也不留痕）
let gateState = null;     // 最近一次准入判定明细（code/detail/schema/baseline），供快照与启动日志

// 由 campaign + 请求上下文构造 reallog 特征空间输入：industry/goal/channel/creative + bid/hour/crowd
// 训练分布支持区间（来自 reallog 留样实测，见 ml-pipeline/preprocess.js 的 normDense）：
//   bid  0.51 ~ 5.5（元）→ 归一化 x/10
//   hour 0~23 → x/24      crowd 0~4 → x/5
// 在线 target_cpm 可以到 ¥999（=99.9 归一化值，训练分布的 200 倍 OOD）→ sigmoid 直接饱和到 1.0，
// 预估失去意义且会把出价顶满。这里按训练支持区间裁剪，并如实标记 ood_bid 供排查。
const BID_MIN_CNY = 0.5, BID_MAX_CNY = 5.5;
const numOr0 = (v) => { const x = Number(v); return Number.isFinite(x) ? x : 0; };
function buildRow(c, ctx) {
  const baseMicros = Number((ctx && ctx.base) || (c && c.target_cpm_micros) || 0);
  let bidCny = baseMicros / 1e6;
  const ood = bidCny > BID_MAX_CNY || bidCny < BID_MIN_CNY;
  bidCny = Math.max(BID_MIN_CNY, Math.min(BID_MAX_CNY, bidCny));
  const hourRaw = (ctx && ctx.hour != null) ? Number(ctx.hour) : new Date().getHours();
  return {
    industry: (c && (c.app_category || c.industry)) || 'unknown',
    // goal/channel 在真实流量里没有对应 OpenRTB 字段，走默认值；但影子流量回放需要逐样本传入，
    // 否则"用默认值预测、用样本真实标签评估"会人为制造 skew（实测在线 AUC 从 0.86 掉到 0.59）。
    goal: (ctx && ctx.goal) || (c && (c.goal_type || c.goal)) || 'CPM',
    channel: (ctx && ctx.channel) || 'display',
    creative: (ctx && ctx.format) || 'banner',
    bid: bidCny,                                         // 已按训练分布裁剪到 [0.5, 5.5] 元
    hour: ((hourRaw % 24) + 24) % 24,
    // 受众/人群列：真实流量尚未接入 DMP，恒 0；影子流量回放可逐样本传入，
    // 否则"预测用 crowd=0、评估用样本真实 crowd"会人为制造 skew（实测单样本 0.9808 vs 0.5884 的天壤之别）。
    // 人群标签：影子流量回放会【逐样本透传】CSV 里的点时间档位（否则"用在线实时值预测、
    // 却用样本历史标签评估"会人为制造 skew）；真实流量取不到透传值，才查自建 DMP 实时画像。
    crowd: (ctx && ctx.crowd != null)
      ? Math.max(0, Math.min(4, Number(ctx.crowd) || 0))
      : dmp.segmentOf(ctx && ctx.deviceId),
    // 历史表现 + 频次：回放透传点时间值；真实流量查 hist_stats 缓存
    freq: (ctx && ctx.freq != null) ? Number(ctx.freq) : hs.freqOf(ctx && ctx.deviceId),
    camp_ctr: (ctx && ctx.camp_ctr != null) ? Number(ctx.camp_ctr) : hs.ctrOf('campaign', c && c.id),
    cre_ctr: (ctx && ctx.cre_ctr != null) ? Number(ctx.cre_ctr) : hs.ctrOf('creative', c && c.creative_id),
    pub_ctr: (ctx && ctx.pub_ctr != null) ? Number(ctx.pub_ctr) : hs.ctrOf('publisher', ctx && ctx.channel),
    dow: (ctx && ctx.dow != null) ? Number(ctx.dow) : (new Date().getDay()) / 7,
    // 供给侧广告网络密度：回放透传；真实流量查 sdk_intel 的媒体画像（无数据回落 0）
    pub_adnet: (ctx && ctx.pub_adnet != null) ? Number(ctx.pub_adnet)
      : (() => { try { const v = require('../sdk_intel').adnetOf(ctx && ctx.channel); return v == null ? 0 : v; } catch (e) { return 0; } })(),
    // v2 新增上下文：广告位与操作系统。真实流量从请求里取，取不到回落 'unknown'
    // ——必须与导出侧同名字段、且同样小写归一，否则哈希落到别的桶，等于喂了模型没见过的取值。
    adunit: String((ctx && ctx.adunit) || 'unknown').trim().toLowerCase(),
    os: String((ctx && ctx.os) || 'unknown').trim().toLowerCase(),
    // 素材内容标签（第 7 个稀疏维度）：回放/调用方可逐样本透传（imp.ext.ctag）；
    // 真实流量取不到透传值时，查 creative_tags 缓存（按 campaign_id），再回落 unknown。
    ctag: String((ctx && ctx.ctag) || (c && c.id != null ? dmp.creativeTagOf(c.id) : '') || 'unknown').trim().toLowerCase(),
    // ── v3：AI 交互特征（在线侧，必须与导出/训练侧同归一规则）──────────────
    // 真实流量：由 /openrtb2/bid 把 imp.ext.ai_signals 经 ai_interaction.analyze() 的结果透传进来；
    // 没有接入 ai_signals 的媒体 → 走中性值（moment='none'/modality='unknown'/其余 0），
    // 与导出侧 LEFT JOIN 缺失时的填充完全一致，杜绝 train/serve 口径漂移。
    ai_moment: String((ctx && ctx.ai && ctx.ai.moment) || 'none').trim().toLowerCase(),
    ai_modality: String((ctx && ctx.ai && (ctx.ai.modality || (ctx.ai.signals && ctx.ai.signals.modality))) || 'unknown').trim().toLowerCase(),
    ai_turn: numOr0(ctx && ctx.ai && ctx.ai.signals && ctx.ai.signals.session_turn_count),
    ai_depth: numOr0(ctx && ctx.ai && ctx.ai.signals && ctx.ai.signals.task_completion_depth),
    ai_cge: numOr0(ctx && ctx.ai && ctx.ai.signals && ctx.ai.signals.content_generation_engagement),
    ai_dur: numOr0(ctx && ctx.ai && ctx.ai.signals && ctx.ai.signals.session_duration_sec),
    ai_retry: numOr0(ctx && ctx.ai && ctx.ai.signals && ctx.ai.signals.retry_count),
    ai_tool: numOr0(ctx && ctx.ai && ctx.ai.signals && ctx.ai.signals.tool_invocation_count),
    ai_units: numOr0(ctx && ctx.ai && ctx.ai.signals && ctx.ai.signals.generated_units_bucket),
    ai_edit: numOr0(ctx && ctx.ai && ctx.ai.signals && ctx.ai.signals.edit_ratio),
    // 打断成本与意图强度是 analyze() 算出来的两个合成量（不是原始信号）：
    // 打断成本越高 → 用户越不该被打扰 → 点击率应当越低；意图强度越高 → 转化概率越高。
    ai_interrupt: numOr0(ctx && ctx.ai && ctx.ai.interruption_cost),
    ai_intent: numOr0(ctx && ctx.ai && ctx.ai.intent_strength),
    _ood_bid: ood,
  };
}

// 未健康时对外暴露的回落原因：准入拒绝要如实报 GATE_<code>，不能被笼统的 UNHEALTHY 盖掉
// （否则快照只会说"模型没健康"，运维分不清是文件坏了、还是形状不对被闸门拦下）。
function unhealthyReason() {
  return (admitted === false && gateState && gateState.code) ? 'GATE_' + gateState.code : 'UNHEALTHY';
}

function tryInit() {
  if (!traceable) { initialized = true; healthy = false; lastReason = 'NO_MODEL'; return false; }
  // ★ 第二道闸门：准入。模型被拒绝时【既不计算也不留痕】——
  // 用错特征空间的权重产出的 raw 分是垃圾，落库只会污染 neural:* 校准拟合，
  // 那等于用一个坏模型去教另一条曲线。宁可整条神经通道停摆，回落 LR。
  gateState = modelGate.admit(MODEL);
  if (!gateState.ok) {
    healthy = false;
    admitted = false;
    lastReason = 'GATE_' + gateState.code;
    // 60s 后重试：更换权重文件 / 补评估产物 / 修正 NEURAL_MODEL 都该能自愈，不必重启进程。
    traceFailUntil = Date.now() + 60000;
    console.warn('[neural_bridge] 模型未通过准入闸门，拒绝采用并回落 LR'
      + '\n  code    = ' + gateState.code
      + '\n  detail  = ' + gateState.detail
      + '\n  model   = ' + MODEL
      + (gateState.baseline
        ? '\n  expect  = nDense=' + gateState.baseline.nDense + ' nSparse=' + gateState.baseline.nSparse
          + ' fields=[' + gateState.baseline.fields.join(',') + ']'
          + ' denseCols=[' + gateState.baseline.denseCols.join(',') + ']'
        : '')
      + (gateState.schema
        ? '\n  got     = nDense=' + gateState.schema.nDense + ' nSparse=' + gateState.schema.nSparse
          + ' fields=[' + gateState.schema.fields.join(',') + ']'
          + ' denseCols=[' + gateState.schema.denseCols.join(',') + ']'
        : ''));
    initialized = true;
    return false;
  }
  admitted = true;
  try {
    // 触发一次 load（含 provenance 白名单校验），用最小 row 验证可服务。
    // 这里只判「模型能不能算」，不判「能不能出价」：禁用出价时同样需要它来产出 raw 留痕。
    const p = neuralCvr.predict(MODEL, { industry: 'unknown', goal: 'CPM', channel: 'display', creative: 'banner', bid: 5, hour: 12, crowd: 0 });
    if (!Number.isFinite(p.ctr) || !Number.isFinite(p.cvr)) throw new Error('模型输出非有限值');
    healthy = true;
    lastReason = 'OK';
    traceFailUntil = 0;
    console.log(enabled
      ? '[neural_bridge] 离线预训练权重已接入在线出价: ' + MODEL
      : '[neural_bridge] 仅影子留痕（NEURAL_ENGINE!=1，不参与出价）: ' + MODEL);
  } catch (e) {
    healthy = false;
    lastReason = 'INIT_FAILED';
    // 允许 60s 后自愈：路径临时替换、模型文件重挂、provenance 修正都不该要求重启进程。
    traceFailUntil = Date.now() + 60000;
    console.warn('[neural_bridge] 模型不可服务，回落 LR 先验: ' + (e && e.message));
  }
  initialized = true;
  return healthy;
}

/**
 * 「禁用但仍留痕」：只要模型可加载，就计算未校准的 raw 分并回传，
 * 但 pctr/pcvr 一律为 null（调用方绝不拿它出价），并带 reason 便于排查。
 * 这是打破死锁的唯一合法手段 —— 绝不伪造分数（旧 scoreFeatures/x[0..6] 的教训），
 * 模型真的不可解析时只返回结构化状态，落库侧会写成 NULL 而不是 0。
 */
function rawTrace(c, ctx, reason) {
  lastReason = reason;
  const empty = { pctr: null, pcvr: null, pctcvr: null, raw_ctr: null, raw_cvr: null,
    uncalibrated: true, shadow_only: true, reason };
  if (!traceable || !healthy || Date.now() < traceFailUntil) return empty;
  try {
    const row = buildRow(c, ctx);
    const p = neuralCvr.predict(MODEL, row);
    if (!Number.isFinite(p.ctr) || !Number.isFinite(p.cvr)) {
      traceFailUntil = Date.now() + 60000;
      lastReason = 'NON_FINITE_RAW';
      return Object.assign({}, empty, { reason: 'NON_FINITE_RAW' });
    }
    return Object.assign({}, empty, { raw_ctr: p.ctr, raw_cvr: p.cvr, ood_bid: !!row._ood_bid });
  } catch (e) {
    traceFailUntil = Date.now() + 60000;
    lastReason = 'MODEL_UNAVAILABLE';
    return Object.assign({}, empty, { reason: 'MODEL_UNAVAILABLE' });
  }
}

// 返回结构（恒非 null）：pctr/pcvr 仅在【可安全出价】时非 null。
// raw_* 在引擎禁用 / 无校准器 / 饱和 / 预测异常时都尽量保留，
// 保证 feat_nn 持续落库 → neural:* 校准器能积累样本 → 有机会从禁用变成可用。
function predict(c, ctx) {
  if (!traceable) {
    lastReason = 'NO_MODEL';
    return { pctr: null, pcvr: null, pctcvr: null, raw_ctr: null, raw_cvr: null,
      uncalibrated: true, shadow_only: true, reason: 'NO_MODEL' };
  }
  // 冷却结束后允许重试一次 init：避免一次瞬时加载失败让模型永久停在 unhealthy。
  if (!initialized || (!healthy && Date.now() >= traceFailUntil)) tryInit();
  if (!healthy) return rawTrace(c, ctx, unhealthyReason());
  if (!enabled) return rawTrace(c, ctx, 'ENGINE_DISABLED');
  try {
    const row = buildRow(c, ctx);
    const p = neuralCvr.predict(MODEL, row);
    if (!Number.isFinite(p.ctr) || !Number.isFinite(p.cvr)) {
      traceFailUntil = Date.now() + 60000;
      lastReason = 'NON_FINITE_RAW';
      return Object.assign({ pctr: null, pcvr: null, pctcvr: null,
        uncalibrated: true, shadow_only: true, reason: 'NON_FINITE_RAW' },
      { raw_ctr: null, raw_cvr: null, ood_bid: !!row._ood_bid });
    }
    const base = { raw_ctr: p.ctr, raw_cvr: p.cvr, ood_bid: !!row._ood_bid };
    // 校准闸门：神经塔是「冷启动先验」，输出必须过一条可用的、单调不减的曲线才能当概率用。
    // 实测 neural:ctr 曾出现 A=-0.41，把「更可能点击」估成更低 pCTR，CPA 出价往反方向抬。
    const usableCal = calibration.has('neural:ctr') && calibration.has('neural:cvr');
    if (!usableCal) {
      lastReason = 'NO_CALIBRATION';
      return Object.assign({ pctr: null, pcvr: null, pctcvr: null,
        uncalibrated: true, shadow_only: true, reason: 'NO_CALIBRATION' }, base);
    }
    const pctr = calibration.apply('neural:ctr', p.ctr);
    const pcvr = calibration.apply('neural:cvr', p.cvr);
    // 饱和防护：OOD 品类/形态会让 sigmoid 顶到 1，pCTCVR 与出价被顶满。
    // 阈值 0.9999：按 0.995 拒掉会把正常流量打回常量（实测回退率 11%~28%，在线 AUC 掉到 0.55）。
    // ⚠即使拒绝出价也必须保留 raw（旧实现 return null 会切断样本流）。
    if (!(pctr > 0) || pctr >= 0.9999 || pcvr >= 0.9999) {
      try { metricsSaturation(); } catch (e) {}
      lastReason = 'SATURATED';
      return Object.assign({ pctr: null, pcvr: null, pctcvr: null,
        uncalibrated: true, shadow_only: true, reason: 'SATURATED' }, base);
    }
    lastReason = 'OK';
    // raw_* 是决策时刻的真实分，调用方原样落库，refit 用它拟合而不是事后重算。
    return Object.assign({ pctr, pcvr, pctcvr: pctr * pcvr,
      uncalibrated: false, shadow_only: false }, base);
  } catch (e) { return rawTrace(c, ctx, 'PREDICT_ERROR'); }
}
let _satWarned = 0;
function metricsSaturation() {
  _satWarned++;
  if (_satWarned === 1 || _satWarned % 500 === 0) {
    console.warn('[neural_bridge] 预估饱和(≥0.9999)已回落 LR，累计 ' + _satWarned + ' 次；多为训练分布外的品类/形态');
  }
}

// 神经网的输入是 7 个稀疏字段（industry/goal/channel/creative/adunit/os/ctag）+ 9 个稠密列。
// 它们【不可】从 29 维 v4 特征向量反推：x[0] 是 bias=1、x[1..3] 是品类命中标志、x[26] 只是
// 类目哈希取模值 —— 早期版本按 x[0..6] 拼神经输入，等于把所有流量都喂成 industry="1"、
// goal="0"、channel="1"，神经输出自然在 0.52~0.55 之间几乎不动，再拿去拟合校准器只能得到
// 一条无斜率（甚至负斜率）的废曲线。
// 正确做法（现在采用）：决策时刻用同一个 buildRow 算出的行 + 原始分数随曝光落库，
// 拟合时直接用落库值 —— 与特征向量"落库即决策"是同一条纪律。
// 此函数保留为唯一能显式构造输入行的入口：必须传真实 campaign + 请求上下文。
function scoreRow(c, ctx, opts) {
  if (!traceable) return null;
  if (!initialized || (!healthy && Date.now() >= traceFailUntil)) tryInit();
  if (!healthy) return null;
  if (!c || typeof c !== 'object' || Array.isArray(c)) return null;   // 拒绝旧的 x 数组误用
  try {
    const p = neuralCvr.predict(MODEL, buildRow(c, ctx));
    if (!Number.isFinite(p.ctr) || !Number.isFinite(p.cvr)) return null;
    const raw = !!(opts && opts.raw);
    // 禁用出价时仍允许 raw 回放/自检，但绝不返回可参与出价的校准概率。
    const ok = enabled && calibration.has('neural:ctr') && calibration.has('neural:cvr');
    if (!raw && !ok) return null;
    const pctr = raw ? p.ctr : calibration.apply('neural:ctr', p.ctr);
    const pcvr = raw ? p.cvr : calibration.apply('neural:cvr', p.cvr);
    return { pctr, pcvr, pctcvr: pctr * pcvr, raw_ctr: p.ctr, raw_cvr: p.cvr };
  } catch (e) { return null; }
}

function init() { return tryInit(); }
// 导出 buildRow 供 train/serve 同构自检（ml-pipeline/verify_v3_features.js 会比对字段与归一规则）
module.exports = {
  init, predict, scoreRow, buildRow,
  isEnabled: () => enabled,
  isTraceable: () => traceable,
  isHealthy: () => healthy,
  // 准入状态与明细：/api/ml/snapshot 用它替代"healthy=false 但不知道为什么"
  isAdmitted: () => admitted === true,
  gate: () => gateState,
  lastReason: () => lastReason,
  cooldownUntil: () => traceFailUntil,
  model: MODEL,
};
