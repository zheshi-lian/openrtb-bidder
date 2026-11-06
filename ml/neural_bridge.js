'use strict';
// ml/neural_bridge.js —— 把 ml-pipeline「离线真实公开集预训练」的 ESMM 权重接入在线出价热路径。
//
// 角色：作为 per-campaign LR 的「冷启动先验」覆盖 pCTR/pCVR，使离线训练成果(含阿里妈妈 CVR 头)在线生效。
// 安全闸门：
//   - 仅当 NEURAL_ENGINE==='1' 且 NEURAL_MODEL 指向合法模型时启用；默认关闭，完全回落 LR 先验。
//   - neural_cvr.load 内置 provenance 白名单：仅 real-public / real-db-reallog 可加载，
//     synthetic / undefined 一律抛错 → 此处捕获后回落 LR（绝不静默用错模型）。
//   - 离线 reallog 真实回流后，把 NEURAL_MODEL 指向 train_neural.js 产出的 reallog.esmm.json(real-db-reallog) 即可无缝升级。
// 校准：神经输出与 LR 共用同一 calibration 单例（calibration.load 从 DB 加载后共享），
//       predict/scoreFeatures 出栈即过 calibration.apply('neural:ctr'/'neural:cvr')，无拟合时原样返回。

const path = require('path');
let neuralCvr = null;
try {
  // marketing-agent 已内置 ESMM JSON 加载器 + provenance 白名单，直接复用，避免重复实现。
  neuralCvr = require(path.resolve(__dirname, '../../marketing-agent/agent-core/model/neural_cvr'));
} catch (e) {
  console.warn('[neural_bridge] 无法加载 neural_cvr 模块，回落 LR: ' + (e && e.message));
  neuralCvr = null;
}
// 与 LR 共用同一校准单例：calibration.load() 从 DB 加载后，两套预估共享同一组校准器
const calibration = require('./calibration');
const dmp = require('./dmp');   // 自建人群标签（真实流量在线查画像）
const hs = require('./hist_stats'); // 历史表现特征（campaign/creative/publisher CTR）

const MODEL = process.env.NEURAL_MODEL || '';
const enabled = process.env.NEURAL_ENGINE === '1' && !!neuralCvr && !!MODEL;
let initialized = false, healthy = false;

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

function tryInit() {
  if (!enabled) return false;
  try {
    // 触发一次 load（含 provenance 白名单校验），用最小 row 验证可服务
    neuralCvr.predict(MODEL, { industry: 'unknown', goal: 'CPM', channel: 'display', creative: 'banner', bid: 5, hour: 12, crowd: 0 });
    healthy = true;
    console.log('[neural_bridge] 离线预训练权重已接入在线出价: ' + MODEL);
  } catch (e) {
    healthy = false;
    console.warn('[neural_bridge] 模型不可服务，回落 LR 先验: ' + (e && e.message));
  }
  initialized = true;
  return healthy;
}

// 返回 {pctr,pcvr,pctcvr} 或 null（未启用/不可服务时回落 LR）。输出经 calibration.apply 校准，
// 与 LR 共用 'neural:ctr'/'neural:cvr' 校准器（无拟合时原样返回，安全回落）。
function predict(c, ctx) {
  if (!enabled) return null;
  if (!initialized) tryInit();
  if (!healthy) return null;
  try {
    const row = buildRow(c, ctx);
    const p = neuralCvr.predict(MODEL, row);
    const pctr = calibration.apply('neural:ctr', p.ctr);
    const pcvr = calibration.apply('neural:cvr', p.cvr);
    // 饱和防护：即使做了 bid 裁剪，OOD 的 industry/creative（训练集里没有的品类/形态）
    // 仍可能让 sigmoid 顶到 1。概率饱和 = 预估失去区分度，且会把 pCTCVR 与出价顶满，
    // 因此直接判为不可信 → 返回 null 回落 LR，绝不把 1.0 当真实预估用。
    // 阈值取 0.9999 而非 0.995：模型在该分布上本就偏"高点击"，校准后 0.9990~0.9997 是正常输出且 ECE 合格，
    // 按 0.995 拒掉会把相当一部分正常流量打回常量（实测回退率 11%~28%，直接把在线 AUC 拖到 0.55）。
    if (!(pctr > 0) || pctr >= 0.9999 || pcvr >= 0.9999) {
      try { metricsSaturation(); } catch (e) {}
      return null;
    }
    return { pctr, pcvr, pctcvr: pctr * pcvr, ood_bid: !!row._ood_bid };
  } catch (e) { return null; }
}
let _satWarned = 0;
function metricsSaturation() {
  _satWarned++;
  if (_satWarned === 1 || _satWarned % 500 === 0) {
    console.warn('[neural_bridge] 预估饱和(≥0.995)已回落 LR，累计 ' + _satWarned + ' 次；多为训练分布外的品类/形态');
  }
}

// 供校准重拟合(refitCalibration)使用：由 4 维特征向量 x=[industry,goal,channel,creative] 计算并校准神经预估。
// trainingSet 只存 4 维 x，dense(bid/hour/crowd) 用标称值重建——校准是单调变换，标称值不影响拟合质量。
// opts.raw=true：跳过校准，返回神经网原始输出。
// 校准器拟合必须用原始值——用已校准值再拟合一次就是"校准的校准"，每轮 refit 叠一层（与 LR 塔同一坑）。
function scoreFeatures(x, dense, opts) {
  if (!enabled) return null;
  if (!initialized) tryInit();
  if (!healthy) return null;
  try {
    const row = {
      industry: (x && String(x[0])) || 'unknown',
      goal: (x && String(x[1])) || 'CPM',
      channel: (x && String(x[2])) || 'display',
      creative: (x && String(x[3])) || 'banner',
      bid: (dense && dense.bid != null) ? Number(dense.bid) / 1e6 : 5,
      hour: (dense && dense.hour != null) ? Number(dense.hour) : 12,
      crowd: (dense && dense.crowd != null) ? Number(dense.crowd) : 0,
      freq: (dense && dense.freq != null) ? Number(dense.freq) : 0,
      camp_ctr: (dense && dense.camp_ctr != null) ? Number(dense.camp_ctr) : 0.5,
      cre_ctr: (dense && dense.cre_ctr != null) ? Number(dense.cre_ctr) : 0.5,
      pub_ctr: (dense && dense.pub_ctr != null) ? Number(dense.pub_ctr) : 0.5,
      dow: (dense && dense.dow != null) ? Number(dense.dow) : 0,
      pub_adnet: (dense && dense.pub_adnet != null) ? Number(dense.pub_adnet) : 0,
      adunit: (x && String(x[4])) || 'unknown',
      os: (x && String(x[5])) || 'unknown',
      ctag: (x && String(x[6])) || 'unknown',
    };
    const p = neuralCvr.predict(MODEL, row);
    const raw = !!(opts && opts.raw);
    const pctr = raw ? p.ctr : calibration.apply('neural:ctr', p.ctr);
    const pcvr = raw ? p.cvr : calibration.apply('neural:cvr', p.cvr);
    return { pctr, pcvr, pctcvr: pctr * pcvr };
  } catch (e) { return null; }
}

function init() { return tryInit(); }
// 导出 buildRow 供 train/serve 同构自检（ml-pipeline/verify_v3_features.js 会比对字段与归一规则）
module.exports = { init, predict, scoreFeatures, isEnabled: () => enabled, isHealthy: () => healthy, model: MODEL, buildRow };
