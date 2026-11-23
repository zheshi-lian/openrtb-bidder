// delivery_engine.js —— 模块 C：eCPM' 交付引擎（从"比价格"到"比交付"）
//
// eCPM' = Bid × pCTR × pCVR × 1000 × Q × D × C − UX_cost
//
//   Bid×pCTR×pCVR×1000   CPM/CPC/oCPI/oCPA 统一折算到千次展示价值（复用 ml.mo 三塔 pCTR×pCVR×pLTV）
//   Q   质量度          素材质量 / 落地页体验 / 服务可信度（复用 ecpm_engine.qualityScore）
//   D   交付系数        预算消耗进度(pacing)、成本达标概率、归因回传完整度
//   C   合规系数        品牌安全 GARM 分层 + 授权状态（ads.txt / app-ads.txt / sellers.json）
//   UX_cost 体验成本    频次、打扰度、对媒体留存的负面影响，从最终排序分里扣减
//
// 为什么不全 multiplicative 而留一个减法项：Q/D/C 是"相对优势"，适合做系数；
// 而 UX_cost 是"对社会/媒体的实际伤害"，必须作为绝对成本从收益里扣除，否则高打扰广告可以靠高出价抵消。
//
// 安全：全部因子定义为"围绕 1 的微调 + 显式 clamp"，且任何计算异常都回落到中性值（1 / 0），
// 绝不让新因子把出价推到离谱区间（这也是历史上 bidAdjust 各系数连乘把出价抬到目标 CPM 6 倍的教训：系数必须先 clamp 再乘）。

const cache = require('./cache');
const ecpm = require('./ecpm_engine');   // 复用既有「质量度 × 折算出价」内核，保证全站只有一个 eCPM' 口径

let pool = null;
function attachPool(p) { pool = p; }

// 开关：默认全启用；出问题可单个关掉而不动代码（对齐平台 env-driven 惯例）
// ⚠ rank 默认【关闭】：本模块是排序策略层，不是既有打分内核的替代品。
//   默认只算不算选（shadow 双跑）：真实赢家仍由既有规则产生，同时记录"若按 eCPM' 排序赢家会是谁"，
//   运营在 /metrics 看 ecpm_prime_shadow_diff / same 的比例，确认收益后再按垂类灰度开启。
//   直接默认开启等于拿全站流量做无对照实验 —— 这是本模块最容易犯的错。
// 放行闸门（需求 R2）：env 只表达「想切正赛」，基线签收才表达「授权」。
// 未签收时即使 ECPM_PRIME_RANK=1 也仍然只算不选，避免改个环境变量就绕开评估流程。
const releaseGate = require('./release_gate');
const ON = {
  d: process.env.ECPM_DELIVERY !== '0',       // 交付系数 D
  c: process.env.ECPM_COMPLIANCE !== '0',     // 合规系数 C
  ux: process.env.ECPM_UX !== '0',            // 体验成本 UX_cost
  rank: process.env.ECPM_PRIME_RANK === '1' && releaseGate.allow('ecpm_prime'),  // 默认 0 = 只算不选，双跑对照
  log: process.env.ECPM_FACTOR_LOG === '1',   // 因子明细落库（默认关，避免写入放大）
};

// ── 垂类参数：D/C/UX 的"容忍度"在不同垂类里根本不同，不能一套参数打天下 ──
//   例：工具类/AI 应用最怕打扰（用户是来干活的）→ UX 权重高；
//       游戏最看成本达标（买量 ROI 直接决定生死）→ cost 权重高；
//       金融/内容对品牌安全最敏感 → GARM 分级步长更陡。
//   所以模块 C 的正确定位是「垂类可参考的策略层」：给出每个垂类的参考参数，
//   并可被平台/广告主覆盖，而不是一个写死的全局公式。
const VERTICALS = {
  default:   { label: '通用',      dw: { pacing: 0.40, cost: 0.40, attrib: 0.20 }, garmStep: 0.13, uxWeight: 1.0, dFloor: 0.6, dCeil: 1.2 },
  gaming:    { label: '游戏',      dw: { pacing: 0.30, cost: 0.50, attrib: 0.20 }, garmStep: 0.10, uxWeight: 1.2, dFloor: 0.5, dCeil: 1.3 },
  ecommerce: { label: '电商',      dw: { pacing: 0.35, cost: 0.45, attrib: 0.20 }, garmStep: 0.12, uxWeight: 1.0, dFloor: 0.6, dCeil: 1.25 },
  utility:   { label: '工具类',    dw: { pacing: 0.45, cost: 0.30, attrib: 0.25 }, garmStep: 0.13, uxWeight: 1.3, dFloor: 0.6, dCeil: 1.2 },
  ai_app:    { label: 'AI 应用',   dw: { pacing: 0.40, cost: 0.35, attrib: 0.25 }, garmStep: 0.15, uxWeight: 1.3, dFloor: 0.6, dCeil: 1.2 },
  content:   { label: '内容/资讯', dw: { pacing: 0.40, cost: 0.30, attrib: 0.30 }, garmStep: 0.20, uxWeight: 1.4, dFloor: 0.6, dCeil: 1.2 },
  finance:   { label: '金融',      dw: { pacing: 0.30, cost: 0.40, attrib: 0.30 }, garmStep: 0.22, uxWeight: 1.5, dFloor: 0.6, dCeil: 1.2 },
};
const CAT_TO_VERTICAL = {
  game: 'gaming', gaming: 'gaming', puzzle: 'gaming', rpg: 'gaming',
  ecom: 'ecommerce', retail: 'ecommerce', shopping: 'ecommerce',
  utilities: 'utility', productivity: 'utility', business: 'utility', developer: 'utility',
  writing: 'ai_app', translation: 'ai_app', chat: 'ai_app', 'graphics-design': 'ai_app', photo: 'ai_app',
  news: 'content', entertainment: 'content', 'social-networking': 'content', music: 'content', video: 'content',
  finance: 'finance',
};
// 垂类判定：campaign 品类 → 垂类 key；命中不了走 default（不猜、不硬套）
function verticalOf(v) {
  if (v && VERTICALS[v]) return v;
  const k = String(v || '').toLowerCase().replace(/[\s_&]+/g, '-');
  if (CAT_TO_VERTICAL[k]) return CAT_TO_VERTICAL[k];
  for (const c of Object.keys(CAT_TO_VERTICAL)) if (k && (k.includes(c) || c.includes(k))) return CAT_TO_VERTICAL[c];
  return 'default';
}
function verticalParams(v) { return { key: verticalOf(v), ...VERTICALS[verticalOf(v)] }; }
const MIN_CONVERSIONS = 20;   // 赔付保障生效的最低转化量
const OVERAGE_THRESHOLD = 1.2; // 成本超出目标 20% 以上部分才赔付

const clamp = (x, lo, hi) => Math.min(hi, Math.max(lo, x));
const num = (v, d = 0) => { const n = Number(v); return Number.isFinite(n) ? n : d; };

// ── 建表 ────────────────────────────────────────────────────────────────
async function initTables() {
  if (!pool) return;
  const ddl = [
    `CREATE TABLE IF NOT EXISTS delivery_guarantee (
      id BIGINT AUTO_INCREMENT PRIMARY KEY,
      campaign_id INT NOT NULL, advertiser VARCHAR(128) DEFAULT '', goal VARCHAR(8) DEFAULT 'CPI',
      target_micros BIGINT DEFAULT 0, threshold DECIMAL(4,2) DEFAULT 1.20, min_conversions INT DEFAULT 20,
      conversions INT DEFAULT 0, spend_micros BIGINT DEFAULT 0, actual_cpa_micros BIGINT DEFAULT 0,
      overage_cpa_micros BIGINT DEFAULT 0, compensation_micros BIGINT DEFAULT 0,
      status VARCHAR(16) DEFAULT 'tracking', claimed_at DATETIME NULL, note VARCHAR(255) DEFAULT '',
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      UNIQUE KEY uk_dg_campaign (campaign_id), INDEX idx_dg_adv (advertiser), INDEX idx_dg_st (status))`,
    `CREATE TABLE IF NOT EXISTS delivery_factor_log (
      id BIGINT AUTO_INCREMENT PRIMARY KEY,
      campaign_id INT DEFAULT 0, req_id VARCHAR(64) DEFAULT '',
      q DECIMAL(6,4) DEFAULT 1, d DECIMAL(6,4) DEFAULT 1, c DECIMAL(6,4) DEFAULT 1,
      ux_micros BIGINT DEFAULT 0, ecpm_prime_micros BIGINT DEFAULT 0,
      parts_json TEXT, created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      INDEX idx_dfl_camp (campaign_id), INDEX idx_dfl_ct (created_at))`,
  ];
  for (const s of ddl) { try { await pool.query(s); } catch (e) { console.error('[delivery] 建表失败:', e.message); } }
}
async function init() {}
function snapshot() {
  return {
    on: ON, mode: ON.rank ? 'active（真正按 eCPM′ 排序）' : 'shadow（只算不选，与既有规则双跑对照）',
    min_conversions: MIN_CONVERSIONS, overage_threshold: OVERAGE_THRESHOLD, has_pool: !!pool,
    verticals: Object.keys(VERTICALS).map(k => ({ key: k, label: VERTICALS[k].label, dw: VERTICALS[k].dw, garmStep: VERTICALS[k].garmStep, uxWeight: VERTICALS[k].uxWeight })),
  };
}

// ── ① D 交付系数 ────────────────────────────────────────────────────────
// parts:
//   pacing   预算消耗进度：该花的花没花出去 = 交付能力弱；提前花超 = 后期断供，两种都降权
//   costHit  成本达标概率：历史实测 CPA 相对目标的距离 → logistic 映射到 (0,1)
//   attrib   归因回传完整度：没有可靠归因就无法"按效果交付"，只能按曝光收费
function deliveryFactor(ctx = {}) {
  const v = verticalParams(ctx.vertical);
  const parts = { pacing: 1, costHit: 0.75, costHit_mode: 'default', attrib: 0.7 };
  try {
    const budget = num(ctx.budgetMicros, 0);
    const spent = num(ctx.spentMicros, 0);
    const elapsed = clamp(num(ctx.elapsedFrac, 0), 0, 1);
    if (budget > 0 && elapsed > 0.02) {
      const ideal = budget * elapsed;
      const behind = (ideal - spent) / budget;          // 落后比例
      const over = (spent - ideal * 1.5) / budget;      // 超支比例
      let pace = 1;
      if (behind > 0.2) pace = Math.exp(-(behind - 0.2) * 2.0);   // 落后 50% → ~0.55
      if (over > 0) pace *= Math.exp(-over * 1.5);
      parts.pacing = clamp(pace, 0.3, 1.15);
    }
    const target = num(ctx.targetCpaMicros, 0);
    const actual = num(ctx.actualCpaMicros, 0);
    // tROAS 目标（对齐 AppLovin/Mintegral 的 ROAS 出价目标）：与 CPA 分支同构的 logistic。
    //   ratio = target/actual：=1 → 0.5（持平）；0.70（actual=1.43×target，超额完成）→ 0.72；
    //   1.43（actual=0.70×target，明显不达标）→ 0.20。目标与实际都 >0 才启用，避免误伤 CPM/CPA 计划。
    const tRoas = num(ctx.targetRoas, 0);
    const aRoas = num(ctx.actualRoas, 0);
    if (tRoas > 0 && aRoas > 0) {
      parts.costHit = clamp(1 / (1 + Math.exp((tRoas / aRoas - 1) * 3.2)), 0.05, 0.98);
      parts.costHit_mode = 'roas';
    } else if (target > 0 && actual > 0) {
      // logistic：actual=target → 0.5；actual=0.7×target → 0.65；actual=1.5×target → 0.31
      parts.costHit = clamp(1 / (1 + Math.exp((actual / target - 1) * 3.2)), 0.05, 0.98);
      parts.costHit_mode = 'cpa';
    } else if (num(ctx.conversions, 0) === 0 && num(ctx.impressions, 0) > 0) {
      parts.costHit = 0.6;                               // 有量无转化 = 交付未验证
      parts.costHit_mode = 'unverified';
    }
    const imps = num(ctx.impressions, 0);
    if (ctx.hasMmp) parts.attrib = clamp(num(ctx.attribRate, 0.6), 0.3, 1);
    else if (imps > 0) parts.attrib = 0.55;              // 无归因回传 → 交付无法验证
    else parts.attrib = 0.7;                             // 冷启动中性
  } catch (e) { cache.incr && cache.incr('delivery_factor_error'); }
  // 三项权重按垂类取（游戏更看成本达标、工具类更看消耗进度、内容更看归因完整度）
  const d = clamp(parts.pacing * v.dw.pacing + parts.costHit * v.dw.cost + parts.attrib * v.dw.attrib, v.dFloor, v.dCeil);
  return { d: +d.toFixed(4), vertical: v.key,
    parts: { pacing: +parts.pacing.toFixed(4), costHit: +parts.costHit.toFixed(4), costHit_mode: parts.costHit_mode, attrib: +parts.attrib.toFixed(4) } };
}

// ── ② C 合规系数 ────────────────────────────────────────────────────────
// GARM 分层（现有 brand_safety 已上线）+ 授权状态（trust 层：ads.txt / sellers.json）
function complianceFactor(ctx = {}) {
  const v = verticalParams(ctx.vertical);
  const garm = Number(ctx.garmTier || 4);                        // 4=最低风险
  const garmF = clamp(1 - (4 - clamp(garm, 1, 4)) * v.garmStep, 0.6, 1); // 步长按垂类（金融/内容更陡）
  let authF = 0.85;                                              // 未知 = 中性偏保守
  const auth = String(ctx.authStatus || '').toLowerCase();
  if (auth === 'authorized') authF = 1.0;
  else if (auth === 'partial') authF = 0.9;
  else if (auth === 'unauthorized' || auth === 'not_in_sellers_json') authF = 0.5;
  if (ctx.bsBlocked) authF = 0;                                  // pre-bid 已判定屏蔽 → 不参竞
  const c = clamp(garmF * authF, 0, 1);
  return { c: +c.toFixed(4), vertical: v.key,
    parts: { garm: garm, garm_f: +garmF.toFixed(4), auth_status: auth, auth_f: authF } };
}

// ── ③ UX_cost 体验成本（千次曝光口径，micros）──────────────────────────
// 依据：① 频次（同设备 24h 内同计划已看几次）② 打扰度（插屏/非激励视频 > 原生/banner）③ 重复时长
function uxCost(ctx = {}) {
  const v = verticalParams(ctx.vertical);
  const format = String(ctx.format || 'banner').toLowerCase();
  const interruptive = /interstitial|inter|fullscreen|popup/.test(format) ? 0.22
    : /video|rewarded/.test(format) ? (/rewarded/.test(format) ? 0.04 : 0.12)
      : /native/.test(format) ? 0.02 : 0.05;
  const freq = Math.max(0, num(ctx.freq24h, 0) - 2);             // 24h 内 3 次以上开始计费
  const freqCost = clamp(freq * 0.06, 0, 0.3);
  const fatigue = clamp(num(ctx.fatigue, 0), 0, 1) * 0.1;        // 素材疲劳度（creative_ab 已算）
  // AI 应用专属：任务深度 / 内容生成参与度决定的"打断成本"（ai_interaction 算出，0–1）。
  // 通用广告只有"形态打扰度"这一个维度，分不出"刚开始问"和"改到第 3 版"的差别 —— 这一项就是补差别的。
  const interruption = clamp(num(ctx.interruptionCost, 0), 0, 1) * 0.30;
  // 体验成本按垂类放大：工具类/AI 应用的用户是来干活的，同样一次插屏打扰代价更高
  const ratio = clamp((interruptive + freqCost + fatigue + interruption) * v.uxWeight, 0, 0.55);
  const basis = Math.abs(num(ctx.basisMicros, 0));               // 千次曝光价值基准
  const micros = Math.round(basis * ratio);
  return { micros, ratio: +ratio.toFixed(4), vertical: v.key,
    parts: { interruptive: +interruptive.toFixed(3), freq: +freqCost.toFixed(3), fatigue: +fatigue.toFixed(3),
      ai_interruption: +interruption.toFixed(3), ux_weight: v.uxWeight } };
}

// ── ④ 主排序分 eCPM'（micros / 千次曝光）────────────────────────────────
// sku: { bidMicros, bidType:'CPM'|'CPC'|'CPA'|'OCPI'|'ROAS', pctr, pcvr, ltvFactor, quality }
// slot: { ctr, leadRate }   ctx: 竞价请求上下文（用于 D/C/UX）
function ecpmPrime(sku = {}, slot = {}, ctx = {}) {
  const pctr = clamp(num(sku.pctr, 0.02), 0, 1);
  const pcvr = clamp(num(sku.pcvr, 0.05), 0, 1);
  const bidType = String(sku.bidType || 'CPM').toUpperCase();
  // 统一折算：CPM 就是千次价；CPC/oCPI/oCPA/ROAS 目标先算每次转化价值再 ×1000
  let basis;
  if (bidType === 'CPM') basis = num(sku.bidMicros, 0);
  else if (bidType === 'CPC') basis = num(sku.bidMicros, 0) * pctr * 1000;
  else basis = num(sku.bidMicros, 0) * pctr * pcvr * 1000;      // CPA/oCPI/oCPA/ROAS
  if (sku.valueMicros != null) basis = num(sku.valueMicros, basis); // 外部直接给折算值
  const Q = clamp(num(sku.quality, 1), 0.5, 1.6);
  const DF = ON.d ? deliveryFactor(ctx) : { d: 1, parts: { disabled: true } };
  const CF = ON.c ? complianceFactor(ctx) : { c: 1, parts: { disabled: true } };
  const UX = ON.ux ? uxCost({ ...ctx, basisMicros: basis }) : { micros: 0, ratio: 0, parts: { disabled: true } };
  const prime = Math.round(basis * Q * DF.d * CF.c - UX.micros);
  return {
    basis_micros: Math.round(basis), q: +Q.toFixed(4),
    d: DF.d, c: CF.c, ux_micros: UX.micros, ux_ratio: UX.ratio,
    ecpm_prime_micros: Math.max(0, prime),
    parts: { delivery: DF.parts, compliance: CF.parts, ux: UX.parts },
  };
}

// 批量排序：返回按 eCPM' 降序的候选（保持原对象不被污染）
function rankByPrime(candidates = [], slot = {}, ctx = {}) {
  const ranked = candidates.map(sku => {
    const e = ecpmPrime(sku, slot, ctx);
    return { ...sku, ...e, sort_score: Math.max(0, e.ecpm_prime_micros) };
  });
  ranked.sort((a, b) => b.sort_score - a.sort_score);
  return ranked;
}

// ── ⑤ 交付承诺：oCPI/oCPA 成本超标赔付保障 ─────────────────────────────
// 规则：达到最低转化量（≥20）后，实际 CPA 超出 target×1.2 的部分 × 转化数 = 赔付额度（以投放额度形式返还）
async function evaluateGuarantee(campaignId) {
  if (!pool) return null;
  const [[c]] = await pool.query('SELECT * FROM adv_campaign WHERE id=?', [Number(campaignId)]);
  if (!c) return null;
  const goal = String(c.goal_type || 'CPM').toUpperCase();
  const target = Number((goal === 'CPI' || goal === 'CPA') ? c.target_cpa_micros : c.target_cpm_micros) || 0;
  if (!(goal === 'CPI' || goal === 'CPA') || target <= 0) return { eligible: false, reason: 'GOAL_NOT_GUARANTEED', goal };
  const [[perf]] = await pool.query(
    `SELECT COALESCE(SUM(price_micros),0) spend, COUNT(*) imps FROM bid_win_log WHERE campaign_id=? AND billable=1 AND is_test=0`,
    [Number(campaignId)]);
  const [[cv]] = await pool.query("SELECT COUNT(*) n FROM conv_log WHERE campaign_id=? AND type='conversion'", [Number(campaignId)]);
  const conversions = Number(cv.n) || 0;
  const spend = Number(perf.spend) || 0;
  const actualCpa = conversions ? Math.round(spend / conversions) : 0;
  const eligible = conversions >= MIN_CONVERSIONS;
  const overageCpa = Math.max(0, actualCpa - Math.round(target * OVERAGE_THRESHOLD));
  const compensation = eligible ? Math.round(overageCpa * conversions) : 0;
  return {
    campaign_id: Number(campaignId), advertiser: c.advertiser, goal, target_micros: target,
    conversions, spend_micros: spend, actual_cpa_micros: actualCpa, eligible,
    overage_cpa_micros: overageCpa, compensation_micros: compensation,
    threshold: OVERAGE_THRESHOLD, min_conversions: MIN_CONVERSIONS,
    reason: eligible ? (compensation > 0 ? 'QUALIFIED' : 'WITHIN_TARGET') : 'NEED_MORE_CONVERSIONS',
  };
}

// 落账：写入保障表 + 实际发放投放额度（adv_balance），保证"赔付"是真钱不是口号
async function claimGuarantee(campaignId) {
  const g = await evaluateGuarantee(campaignId);
  if (!g) return { ok: false, reason: 'CAMPAIGN_NOT_FOUND' };
  if (!g.eligible) return { ok: false, reason: 'NEED_MORE_CONVERSIONS', need_conversions: MIN_CONVERSIONS - g.conversions, evaluation: g };
  if (g.compensation_micros <= 0) return { ok: true, claimed: 0, evaluation: g, note: '成本在保障线内，无需赔付' };
  await pool.query(
    `INSERT INTO delivery_guarantee (campaign_id,advertiser,goal,target_micros,threshold,min_conversions,
      conversions,spend_micros,actual_cpa_micros,overage_cpa_micros,compensation_micros,status,claimed_at,note)
     VALUES (?,?,?,?,?,?,?,?,?,?,?, 'claimed', NOW(), 'oCPI/oCPA 交付承诺赔付')
     ON DUPLICATE KEY UPDATE conversions=VALUES(conversions), spend_micros=VALUES(spend_micros),
       actual_cpa_micros=VALUES(actual_cpa_micros), overage_cpa_micros=VALUES(overage_cpa_micros),
       compensation_micros=VALUES(compensation_micros), status='claimed', claimed_at=NOW()`,
    [g.campaign_id, g.advertiser, g.goal, g.target_micros, OVERAGE_THRESHOLD, MIN_CONVERSIONS,
      g.conversions, g.spend_micros, g.actual_cpa_micros, g.overage_cpa_micros, g.compensation_micros]);
  await pool.query('INSERT INTO adv_balance (advertiser,balance_micros) VALUES (?,?) ON DUPLICATE KEY UPDATE balance_micros=balance_micros+?',
    [g.advertiser, g.compensation_micros, g.compensation_micros]).catch(() => {});
  await pool.query('INSERT INTO adv_recharge (advertiser,amount_micros,operator,note,source) VALUES (?,?,?,?,?)',
    [g.advertiser, g.compensation_micros, 'delivery:guarantee', '交付承诺赔付 #' + campaignId, 'compensation']).catch(() => {});
  return { ok: true, claimed_micros: g.compensation_micros, evaluation: g };
}

async function guarantees({ advertiser, limit = 50 } = {}) {
  if (!pool) return [];
  if (advertiser) {
    const [rows] = await pool.query('SELECT * FROM delivery_guarantee WHERE advertiser=? ORDER BY id DESC LIMIT ?', [advertiser, Number(limit) || 50]);
    return rows;
  }
  const [rows] = await pool.query('SELECT * FROM delivery_guarantee ORDER BY id DESC LIMIT ?', [Number(limit) || 50]);
  return rows;
}

// 某个计划的实时因子明细（广告主自查"我为什么没量"）
async function explain(campaignId) {
  if (!pool) return null;
  const [[c]] = await pool.query('SELECT * FROM adv_campaign WHERE id=?', [Number(campaignId)]);
  if (!c) return null;
  const [[d]] = await pool.query("SELECT COALESCE(SUM(micros),0) spent FROM daily_spend WHERE campaign_id=? AND d>=DATE_SUB(CURDATE(), INTERVAL 1 DAY)", [Number(campaignId)]).catch(() => [[{ spent: 0 }]]);
  const [[perf]] = await pool.query('SELECT COUNT(*) imps, COALESCE(SUM(price_micros),0) spend FROM bid_win_log WHERE campaign_id=? AND billable=1 AND (is_test=0 OR is_test IS NULL)', [Number(campaignId)]);
  const [[cv]] = await pool.query("SELECT COUNT(*) n FROM conv_log WHERE campaign_id=? AND type='conversion'", [Number(campaignId)]);
  const start = Number(c.start_date) || 0, end = Number(c.end_date) || 0;
  const now = Date.now();
  const elapsedFrac = (start && end && end > start && now > start) ? clamp((now - start) / (end - start), 0.02, 1) : 0.5;
  const [mmp] = await pool.query('SELECT provider FROM mmp_configs WHERE advertiser=? AND enabled=1 LIMIT 1', [c.advertiser]).catch(() => [[]]);
  const _spentMicros = Math.max(Number(d.spent) || 0, Number(perf.spend) || 0);
  // ROAS 目标：实际 ROAS = 转化回传金额 / 消耗（与 campaign_store.goalMultiplier 同口径，供 D 因子成本分支与解释展示）
  const _isRoas = String(c.goal_type || '').toUpperCase() === 'ROAS';
  const [[crv]] = _isRoas
    ? await pool.query("SELECT COALESCE(SUM(amount),0) v FROM conv_log WHERE campaign_id=? AND type='conversion'", [Number(campaignId)]).catch(() => [[{ v: 0 }]])
    : [[{ v: 0 }]];
  const ctx = {
    budgetMicros: Number(c.budget_micros) || 0, spentMicros: _spentMicros,
    elapsedFrac, targetCpaMicros: Number(c.target_cpa_micros) || 0,
    actualCpaMicros: (Number(cv.n) || 0) ? (Number(perf.spend) || 0) / Number(cv.n) : 0,
    // 单位对齐（2026-10-25 全库口径排查）：crv.v 是【元】（conv_log.amount 口径），_spentMicros 是
    // micros——直接相除 ROAS 缩小 100 万倍，D 因子 costHit 的 logistic 比值 (tRoas/aRoas) 被压满惩罚，
    // ROAS 目标计划会被引擎持续误降出价。×1e6 对齐（与 insights/campaign_store 同批修复，勿回退）。
    targetRoas: _isRoas ? (Number(c.target_roas) || 0) : 0,
    actualRoas: (_isRoas && Number(crv.v) > 0 && _spentMicros > 0) ? +((Number(crv.v) * 1000000) / _spentMicros).toFixed(6) : 0,
    impressions: Number(perf.imps) || 0, conversions: Number(cv.n) || 0,
    hasMmp: !!(mmp && mmp.length), attribRate: 0.8,
    garmTier: 4, authStatus: 'authorized', format: 'banner',
  };
  const df = deliveryFactor(ctx), cf = complianceFactor(ctx), ux = uxCost({ ...ctx, basisMicros: Number(c.target_cpm_micros) || 0 });
  return {
    campaign_id: Number(campaignId), budget_micros: Number(c.budget_micros) || 0,
    spend_micros: ctx.spentMicros, impressions: ctx.impressions, conversions: ctx.conversions,
    d: df.d, c: cf.c, ux_micros: ux.micros,
    parts: { delivery: df.parts, compliance: cf.parts, ux: ux.parts },
    guarantee: await evaluateGuarantee(campaignId).catch(() => null),
    hint: explainHint(df, cf, ux),
  };
}
function explainHint(df, cf, ux) {
  const tips = [];
  if (df.parts.pacing < 0.7) tips.push('预算消耗明显落后于时间进度：放宽定向/提高出价或检查 pacing 模式（SMOOTH 会主动放缓）');
  if (df.parts.costHit < 0.5) tips.push((df.parts.costHit_mode === 'roas' ? '实测 ROAS 低于目标' : '实测 CPA 高于目标较多') + '：建议先降目标或优化转化路径，D 系数会随达标率回升');
  if (df.parts.attrib < 0.6) tips.push('归因回传不完整：接入 MMP（AppsFlyer/Adjust）或 SKAN 后 D 系数可提升');
  if (cf.c < 0.9) tips.push('合规系数偏低：检查品牌内容分级与 ads.txt/sellers.json 授权状态');
  if (ux.ratio > 0.25) tips.push('体验成本偏高：降低频次或改用原生/激励视频形态');
  return tips.length ? tips : ['各因子处于健康区间'];
}

// ── 竞价热路径免打扰封装：任何异常都回落到"只按价格排序" ──────────────
// 【口径统一】这里是「质量度 × 折算出价」的【扩展】，不是另一套公式：
//   eCPM' = (质量度 Q × 折算出价) × D × C − UX_cost
//   其中「质量度 × 折算出价」直接调用 ecpm_engine.qualityScore / unifiedEcpm —— 与 BP_v7 §2.6 及
//   平台既有内核完全同源，避免"演示里一套、主链路又一套"的双口径。
//   Q 质量度 = 效果预测(贝叶斯融合) × 价值预测 × 服务可信度（ecpm_engine）
//   折算出价 = CPM / CPC / oCPI / oCPA 统一折算到每次曝光期望收入（ecpm_engine），此处 ×1000 转千次口径
// 排序分 ≠ 结算价：本拍卖是二价清算，成交价由对手出价决定，排序分只决定"谁赢"，
// 所以排序分用折算价值不会让广告主多付钱（这点与 Google Ad Rank 同构）。
// 是否【采用】这个排序由 ON.rank 决定：默认只算不选（shadow），对照稳定后再按垂类开。
function primeScoreOf(cand, ctx = {}) {
  const bid = Math.max(0, num(cand.bidMicros, 0));
  const fallback = { score: bid, detail: null, degraded: true, vertical: 'default' };
  try {
    const c = cand.c || {};
    const goalType = String(c.goal_type || 'CPM').toUpperCase();
    const pctr = clamp(num(cand.pctr, 0.02), 0, 1);
    const pcvr = clamp(num(cand.pcvr, 0.05), 0, 1);
    const v = verticalParams(ctx.vertical || c.app_category);
    // CPM 目标：出价本身就是千次价；oCPI/oCPA/CPA/ROAS：以目标转化成本作为"每次转化出价"再折算
    const bidYuan = (goalType === 'CPM' ? bid : (Number(c.target_cpa_micros) || bid)) / 1e6;
    const sku = {
      bidType: goalType === 'ROAS' ? 'CPA' : goalType,
      bid: bidYuan,
      objective: goalType === 'CPM' ? 'brand' : 'performance',
      industry: v.key,
      evalScore: clamp(num(ctx.evalScore, 0.5), 0, 1),                    // 冷启动先验（三层评测分）
      behaviorScore: clamp(num(ctx.behaviorScore, 0.5), 0, 1),            // 行为回流（历史表现系数）
      nSamples: num(ctx.nSamples, 0),
      svcFactor: clamp(num(ctx.svcFactor, 1.0), 0.9, 1.1),
      ltvFactor: clamp(num(ctx.ltvFactor, 1.0), 0.5, 2.0),
      gmvFactor: clamp(num(ctx.gmvFactor, 1.0), 0.5, 2.0),
      // R1 落地页健康：体检分映射的微调因子（landing_health.pageQualityOf），缺省 undefined=中性 1.0
      pageQuality: (typeof ctx.pageQuality === 'number') ? ctx.pageQuality : undefined,
    };
    const slot = { ctr: pctr, leadRate: pcvr };
    const qBase = ecpm.qualityScore(sku, slot);                    // 质量度（沿用既有内核）
    const perImpYuan = ecpm.unifiedEcpm(sku, slot);                // 折算出价（元 / 次曝光）
    // 相关性微调：上下文相关性高的计划本就该更匹配（沿用既有"相关性进排序"的口径）
    const relMul = clamp(0.85 + 0.3 * num(cand.score, 0), 0.7, 1.15);
    const Q = clamp(qBase * relMul, 0.2, 2.0);
    const basisMicros = Math.round(perImpYuan * 1000 * 1e6);        // 千次口径（元 → micros）
    const DF = ON.d ? deliveryFactor({ ...ctx, vertical: v.key }) : { d: 1, parts: { disabled: true } };
    const CF = ON.c ? complianceFactor({ ...ctx, vertical: v.key }) : { c: 1, parts: { disabled: true } };
    const UX = ON.ux ? uxCost({ ...ctx, vertical: v.key, basisMicros }) : { micros: 0, ratio: 0, parts: { disabled: true } };
    const score = Math.max(0, Math.round(basisMicros * Q * DF.d * CF.c - UX.micros));
    return {
      score, degraded: false, vertical: v.key,
      detail: {
        quality: +Q.toFixed(4), quality_base: +qBase.toFixed(4), rel_mul: +relMul.toFixed(3),
        page_quality: (typeof ctx.pageQuality === 'number') ? +ctx.pageQuality.toFixed(3) : 1.0,
        unified_per_impression_yuan: +perImpYuan.toFixed(6), basis_micros: basisMicros,
        d: DF.d, c: CF.c, ux_micros: UX.micros, ux_ratio: +UX.ratio.toFixed(4),
        ecpm_prime_micros: score, vertical: v.key, vertical_label: v.label,
        parts: { delivery: DF.parts, compliance: CF.parts, ux: UX.parts },
      },
    };
  } catch (e) { return fallback; }
}

async function logFactors(campaignId, reqId, res) {
  if (!pool || !ON.log) return;
  await pool.query(
    `INSERT INTO delivery_factor_log (campaign_id,req_id,q,d,c,ux_micros,ecpm_prime_micros,parts_json)
     VALUES (?,?,?,?,?,?,?,?)`,
    [Number(campaignId) || 0, String(reqId || '').slice(0, 64), res.q, res.d, res.c, res.ux_micros, res.ecpm_prime_micros,
      JSON.stringify(res.parts || {}).slice(0, 4000)]).catch(() => {});
}

module.exports = {
  attachPool, initTables, init, snapshot, ON,
  MIN_CONVERSIONS, OVERAGE_THRESHOLD,
  deliveryFactor, complianceFactor, uxCost, ecpmPrime, rankByPrime,
  VERTICALS, verticalOf, verticalParams,
  evaluateGuarantee, claimGuarantee, guarantees, explain, primeScoreOf, logFactors,
};
