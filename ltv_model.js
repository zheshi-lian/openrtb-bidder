'use strict';
// ltv_model.js —— pLTV 预估模块（BP §5.6「两步走」的第一步）
// ──────────────────────────────────────────────────────────────────────────
// 背景：游戏是混合变现（IAP + 广告），买量经济性由 LTV 决定；平台当前只有
//       CTR/CVR 双塔，没有 LTV 塔，所以 oROAS 类计划长期"能花钱、不能承诺"。
//
// 两步走（与 BP §5.6 完全一致，改一处必须改另一处）：
//   第一步【本文件，已落地】规则版 LTV 代理：LTV ≈ ARPDAU × ∫retention
//        · 有 D1/D7 留存 + 会话次数 + 广告观看次数 → 用衰减积分算；
//        · 没有任何留存信号 → 回落行业先验（confidence=low，明确标注）；
//        · 用途：仅"预估与 pacing"，【不用于赔付】（赔付需第二步的塔 + ≥20 转化）。
//   第二步【规划】用平台自有游戏第一方回流日志训 LTV 塔，shadow→canary→active；
//        provenance 必须 real-db-reallog，否则引擎守卫拒载（与 finetune.js 同纪律）。
//
// 为什么不用公开集：用户级 LTV 的公开游戏样本集基本不存在；Criteo/阿里妈妈/腾讯
//   只能作 pGMV / 跨域先验（电商/社交域），不能替代游戏 LTV。

// 行业先验（无留存信号时的兜底）：ARPDAU（元/日活）+ 平均生命周期（天）。
// 口径说明：这是"同类游戏公开经验的量级先验"，不是平台自有数据，
// 因此凡走这条路径的结果一律 confidence='low'，且必须对外显式标注。
const INDUSTRY_PRIOR = {
  game:         { arpdau: 0.42, lifetime_days: 120, note: '综合游戏先验' },
  casual_game:  { arpdau: 0.18, lifetime_days: 45,  note: '休闲/超休闲：广告为主、生命周期短' },
  puzzle_game:  { arpdau: 0.26, lifetime_days: 70,  note: '益智：IAP+广告混合' },
  hybrid_game:  { arpdau: 0.55, lifetime_days: 150, note: '混合变现：三者中最高' },
  ai_assistant: { arpdau: 0.22, lifetime_days: 90,  note: 'AI 助手：订阅型，先验偏低' },
  tools:        { arpdau: 0.12, lifetime_days: 60,  note: '工具：广告为主' },
  education:    { arpdau: 0.16, lifetime_days: 80,  note: '教育：长决策链' },
  ecommerce:    { arpdau: 0.30, lifetime_days: 100, note: '电商先验' },
};
const DEFAULT_PRIOR = { arpdau: 0.20, lifetime_days: 80, note: '未知品类默认先验（confidence=low）' };

const HORIZON_DAYS = 180;          // LTV 积分 horizon（天）
const num = (v, d = 0) => { const n = Number(v); return Number.isFinite(n) ? n : d; };
const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));

// 留存曲线积分：给定 d1/d7 留存，用幂律衰减 r(t) = D1 * t^(-a)，由 D7 反解 a。
// ∫0..H r(t) dt ≈ 平均活跃天数（广告 + IAP 都能在这个天数上变现）。
function retentionIntegral(d1, d7, horizon = HORIZON_DAYS) {
  const D1 = clamp(num(d1, 0), 0, 1), D7 = clamp(num(d7, 0), 0, 1);
  if (D1 <= 0 || horizon <= 1) return 0;
  if (D7 <= 0 || D7 >= D1) return D1 * horizon;                    // 无衰减信息：按常数留存
  const A = Math.max(0.05, Math.log(D1 / D7) / Math.log(7));       // r(7)=D7 → a = ln(D1/D7)/ln7
  if (A < 1) return D1 * Math.pow(horizon, 1 - A) / (1 - A);
  return D1 * (1 + (Math.pow(horizon, 1 - A) - 1) / (1 - A));      // A≥1：1..H 段
}

// 单用户 LTV（元）= 广告收益 + IAP 收益
function estimate(row) {
  const r = row || {};
  const hasRetention = [r.d1_retention, r.d7_retention]
    .some(v => v != null && Number.isFinite(Number(v)) && Number(v) > 0);
  const cat = String(r.industry || r.category || '').toLowerCase();
  const prior = INDUSTRY_PRIOR[cat] || DEFAULT_PRIOR;

  let arpdauAds, activeDays, method, confidence, source, note;
  if (hasRetention) {
    activeDays = retentionIntegral(r.d1_retention, r.d7_retention);
    // 有留存信号时，ARPDAU 取上报值；未上报则用会话/广告观看折算的保守值
    arpdauAds = r.arpdau != null
      ? Math.max(0, num(r.arpdau))
      : Math.min(prior.arpdau, 0.05 + 0.012 * num(r.ads_watched_per_dau, 2) + 0.008 * num(r.sessions_per_dau, 2));
    method = 'rule_proxy_retention';
    confidence = activeDays > 0 ? 'high' : 'low';
    source = 'reported_retention';
    note = '由 D1/D7 留存幂律积分得出平均活跃天数';
  } else {
    activeDays = prior.lifetime_days;
    arpdauAds = prior.arpdau;
    method = 'rule_proxy_industry_prior';
    confidence = 'low';
    source = 'industry_prior';
    note = prior.note + '；无留存信号，必须对外标注 confidence=low';
  }

  const ltvAds = arpdauAds * activeDays;
  const ltvIap = Math.max(0, num(r.iap_ltv_cny, 0));
  const ltv = ltvAds + ltvIap;

  // 抽样量越小越不可信：<30 个转化样本时降一档（与 §4.4 的 ≥20 转化门槛同源）
  const n = num(r.conversions, 0);
  if (n > 0 && n < 30 && confidence === 'high') confidence = 'medium';

  return {
    ok: true,
    ltv_cny: +ltv.toFixed(4),
    ltv_ads_cny: +ltvAds.toFixed(4),
    ltv_iap_cny: +ltvIap.toFixed(4),
    arpdau_cny: +arpdauAds.toFixed(4),
    active_days: +activeDays.toFixed(2),
    horizon_days: HORIZON_DAYS,
    industry: cat || null,
    method,
    confidence,
    source,
    note,
    // 边界（与 BP §5.6 / §4.4 一致）：规则版代理【不用于赔付】
    allowed_use: ['estimation', 'pacing', 'budget_reference'],
    forbidden_use: ['billing', 'guarantee', 'make_good'],
    requires_label: confidence !== 'high',
  };
}

// 批量：给运营/沙盒用的批量预估
function estimateBatch(rows) {
  return (Array.isArray(rows) ? rows : []).map(estimate);
}

// ── 第二步（LTV 塔）的【数据管道】────────────────────────────────────────
// 现实：塔需要"用户级的付费 + 留存回流"，平台此前连一张订阅/续费表都没有，
//       所以"没有真实客户"时塔是训不出来的 —— 这不是工程问题，是数据不存在。
// 但管道必须先建好：等第一批订阅制客户（AI 创作工具）跑起来时，数据要有地方落。
// 本函数把管道里的聚合结果转成规则版可接受的输入：
//   · 续费率 → 留存代理（周期续费率 ≈ r(period)，按幂律反推 d1/d7）
//   · 人均付费 → ARPDAU（按订阅周期摊到每天）
// 口径纪律：这仍是"代理"，不是塔；tower_ready 才会允许升级到赔付场景。
const TOWER_MIN_PAYERS = 50;    // 训练塔的最低付费用户数（低于此，拟合必然过拟合）
const TOWER_MIN_RENEWS = 20;    // 续费事件数（与 §4.4「≥20 转化才可谈赔付」同源）
function fromRevenue(agg) {
  const a = agg || {};
  const payers = Math.max(0, Math.round(num(a.paying_users, 0)));
  const subs = Math.max(0, Math.round(num(a.subscribe_events, 0)));
  const renews = Math.max(0, Math.round(num(a.renewal_events, 0)));
  const gross = Math.max(0, num(a.gross_cny, 0));
  const period = Math.max(1, num(a.period_days, 30));       // 订阅周期（天）
  if (!payers) {
    return {
      ok: false, reason: 'NO_REVENUE_EVENTS', tower_ready: false,
      hint: '尚无订阅/付费事件：先建真实客户（A 类自有账户或 B 类外部客户）并接通回传，管道有数据后此接口才有意义',
      allowed_use: ['estimation'], forbidden_use: ['billing', 'guarantee', 'make_good'],
    };
  }
  const arpu = gross / payers;                              // 人均单周期付费
  const arpdau = arpu / period;
  const renewalRate = subs ? clamp(renews / subs, 0, 1) : 0;
  // 续费率 = r(period)，幂律 r(t)=D1·t^-a：给不出两个点时用温和衰减反推
  const d1 = clamp(Math.pow(Math.max(renewalRate, 1e-3), 1 / 3), 0.02, 0.95);
  const d7 = clamp(renewalRate, 0.01, 0.9);
  const e = estimate({
    industry: a.industry || '', arpdau, d1_retention: d1, d7_retention: d7,
    iap_ltv_cny: arpu, conversions: payers,
  });
  e.method = 'revenue_event_proxy';
  e.source = 'user_revenue_event';
  e.ok = true;
  e.paying_users = payers;
  e.subscribe_events = subs;
  e.renewal_events = renews;
  e.renewal_rate = +renewalRate.toFixed(4);
  e.arpu_cny = +arpu.toFixed(4);
  e.gross_cny = +gross.toFixed(2);
  e.period_days = period;
  // 置信度封顶 medium：留存是【续费率反推】的，不是真实观测到的 D1/D7 ——
  // 拿反推值冒充实测值会让下游误以为可以拿它做承诺，这与两步走的边界纪律冲突。
  if (e.confidence === 'high') { e.confidence = 'medium'; e.requires_label = true; }
  e.note = '由订阅/续费事件折算（续费率→留存代理、人均付费→ARPDAU）；留存为反推值非实测，置信度封顶 medium，仍是代理不是塔';
  // 塔是否具备开训条件：没达标就明确说差多少，不许含糊"快了"
  e.tower_ready = payers >= TOWER_MIN_PAYERS && renews >= TOWER_MIN_RENEWS;
  e.tower_gap = {
    paying_users: { have: payers, need: TOWER_MIN_PAYERS },
    renewal_events: { have: renews, need: TOWER_MIN_RENEWS },
  };
  if (!e.tower_ready) {
    e.forbidden_use = ['billing', 'guarantee', 'make_good', 'tower_training'];
    e.tower_note = '样本不足：未达开训门槛前，LTV 只能用于预估/pacing，不得用于赔付或对外承诺回收';
  }
  return e;
}

// 可承受 CPI = LTV × 目标回收比例（默认 100%，即回本出价）
function affordableCpi(ltvRow, recovery = 1) {
  const e = estimate(ltvRow);
  const rec = clamp(num(recovery, 1), 0.05, 3);
  return +((e.ok ? e.ltv_cny : 0) * rec).toFixed(4);
}

// 模块状态（喂 /api/ltv/status）
function status() {
  return {
    ok: true,
    step: 1,
    step_name: 'rule_proxy',
    formula: 'LTV ≈ ARPDAU × ∫retention（幂律衰减，D1/D7 反解指数）+ IAP',
    horizon_days: HORIZON_DAYS,
    live: true,
    tower: {
      live: false, planned: true, provenance_required: 'real-db-reallog', min_conversions_for_make_good: 20,
      data_pipeline: 'user_revenue_event（订阅/续费/付费事件）已建表；A/B 两类真实账户回传后才有样本',
      training_gate: { min_paying_users: TOWER_MIN_PAYERS, min_renewal_events: TOWER_MIN_RENEWS },
    },
    industry_prior_categories: Object.keys(INDUSTRY_PRIOR),
    allowed_use: ['estimation', 'pacing', 'budget_reference'],
    forbidden_use: ['billing', 'guarantee', 'make_good'],
    bp_ref: '§5.6',
  };
}

module.exports = { estimate, estimateBatch, affordableCpi, retentionIntegral, status, fromRevenue, INDUSTRY_PRIOR, HORIZON_DAYS, TOWER_MIN_PAYERS, TOWER_MIN_RENEWS };
