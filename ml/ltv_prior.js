// ml/ltv_prior.js —— 价值塔的【冷启动分布先验】加载与查询（默认关闭）
//
// 背景（2026-11-08）：价值塔 `pLTV = w·x` 只用「转化且有金额」的样本训练，
// 冷启动时 `forward()` 恒回 ¥30 常数；ROAS 闸把它标成 prior_not_model 是对的，
// 但「所有品类/所有国家出同一个价值」本身就是结构性错误——
// 同一份 ¥ 常数在 iOS/US 与 Android/IN 之间差一到两个数量级。
//
// 本模块消费 ml-pipeline 蒸馏出的【标量先验】（tools/ltv_prior.py 产物）：
//   · k        = 终身价值 / 头 7 天观测收入（广告主只回传短期金额时的外推倍数）
//   · 分层水位 = 各平台/国家的人均终身价值
//   · 零膨胀率 = 付费者比例（决定用中位数还是均值口径）
// 产物 `spec.carries_weights=false`：**不含任何 gm_* 权重**，不参与任何塔的训练。
// 特征空间不同的权重在物理上无法迁移（见 ml-pipeline/README.md 的 transferable=false）。
//
// 三道闸，缺一不可：
//   ① 环境变量 LTV_PRIOR = off(默认) | shadow | apply —— 不设即完全不影响线上；
//   ② 来源闸：只有 provenance=real-db-reallog（自有可信回传）的产物才允许 apply，
//      竞赛/公开集产物一律只能 shadow（只算、只标注、绝不改出价）；
//   ③ 样本闸：价值塔已有真实标签（n.val>0）时先验不生效，真实数据永远优先。

const fs = require('fs');
const path = require('path');

// 2026-11-08 架构收口：先验是【标量产物，不含权重】，可以安全 vendor 进 bidder
// （权重仍物理隔离在训练仓库，绝不拷进在线仓库）。单仓库部署时优先读仓库内副本，
// 缺位再回落训练仓库的离线工具布局。
const LOCAL_PRIOR = path.resolve(__dirname, '../models/ltv_prior.game.json');
const TRAIN_PRIOR = path.resolve(__dirname, '../../ml-pipeline/models/ltv_prior.game.json');
const DEFAULT_FILE = fs.existsSync(LOCAL_PRIOR) ? LOCAL_PRIOR : TRAIN_PRIOR;
const ALLOWED_PROVENANCE = new Set(['real-db-reallog', 'real-public', 'competition-restricted']);
const APPLIABLE_PROVENANCE = new Set(['real-db-reallog']);
// ── 单位闸（2026-11-08）────────────────────────────────────────────
// `pred.pltv_micros` 的语义是【一次转化的期望金额】——价值塔只在 conv 样本上回归
// conv_log.amount，于是 ROAS 出价 = pCTCVR × E[amount|conv] / targetROAS。
// 而游戏先验给的是【一个玩家的 180 天终身价值】（mean_total_usd，均值 $20 → ¥144）。
// 二者量纲不同：拿 per-player LTV 顶替 per-conversion 价值，会把单次转化价值抬高
// 十几倍（实测本平台每次付费转化 ¥12.5 / 每次转化 ¥4.95），ROAS 出价随之放大十几倍。
// 所以单位不是注释，是硬闸：只有显式声明 cny_per_conversion 的先验才允许 apply。
const UNIT_VALUE_PER_CONVERSION = 'cny_per_conversion';
const UNIT_PLAYER_LTV_USD = 'usd_per_player';
const UNITS = new Set([UNIT_VALUE_PER_CONVERSION, UNIT_PLAYER_LTV_USD]);
const MIN_CNY = 1;              // 价值先验下限（防 0 / 负值把出价打没）
const MAX_CNY = 1000;           // 上限：约 $139，覆盖 iOS 均值($68)的 2 倍，异常产物在此被截断
const MIN_K = 1;                // 外推倍数不得小于 1（观测值本身就是终身价值的下界）
const MAX_K = 8;                // 聚合 k=3.82；超过 8 视为不可用，避免单点重尾把出价放大十几倍
const DEFAULT_FX = 7.2;         // CNY per USD，与产物 spec.fx_cny_per_usd 同源

let _cache = null;              // { file, mtimeMs, prior, err }

function mode() {
  const v = String(process.env.LTV_PRIOR || '').trim().toLowerCase();
  if (v === '1' || v === 'shadow' || v === 'on') return 'shadow';   // 1/on 一律按最安全的 shadow
  if (v === 'apply') return 'apply';
  return 'off';
}
function enabled() { return mode() !== 'off'; }
function fileOf() { return process.env.LTV_PRIOR_JSON || DEFAULT_FILE; }
function fxOf(prior) {
  const fromEnv = Number(process.env.LTV_PRIOR_FX);
  if (Number.isFinite(fromEnv) && fromEnv > 0) return fromEnv;
  const fromArtifact = Number(prior && prior.spec && prior.spec.fx_cny_per_usd);
  return Number.isFinite(fromArtifact) && fromArtifact > 0 ? fromArtifact : DEFAULT_FX;
}

/**
 * 产物校验：任何一条不满足就整份拒绝（返回 reason，调用方回落 ¥30 常数）。
 * 这里刻意不做「宽容加载」——先验是可选增益，加载失败必须静默退化，不能带病出价。
 */
function validate(p) {
  if (!p || typeof p !== 'object') return { ok: false, reason: 'NOT_OBJECT' };
  const s = p.spec || {};
  if (s.task !== 'ltv_prior') return { ok: false, reason: 'NOT_LTV_PRIOR' };
  if (s.carries_weights === true) return { ok: false, reason: 'CARRIES_WEIGHTS' };
  if (s.transferable_weights === true) return { ok: false, reason: 'TRANSFERABLE_WEIGHTS' };
  if (!ALLOWED_PROVENANCE.has(String(s.provenance || ''))) return { ok: false, reason: 'PROVENANCE_UNKNOWN' };
  if (s.live === true && s.provenance !== 'real-db-reallog') return { ok: false, reason: 'LIVE_WITHOUT_TRUSTED_PROVENANCE' };
  const unit = unitOf(p);
  if (!UNITS.has(unit)) return { ok: false, reason: 'UNIT_UNKNOWN' };
  const g = p.global;
  // per-player 先验看 mean_total_usd；per-conversion 先验直接是人民币，不看汇率也不看外推倍数
  const lvl = unit === UNIT_VALUE_PER_CONVERSION
    ? Number(g && (g.mean_cny != null ? g.mean_cny : g.mean_total_cny))
    : Number(g && g.mean_total_usd);
  if (!g || !Number.isFinite(lvl) || lvl <= 0) {
    return { ok: false, reason: 'GLOBAL_LEVEL_MISSING' };
  }
  return { ok: true, reason: null };
}

function unitOf(p) { return String((p && p.spec && p.spec.unit) || UNIT_PLAYER_LTV_USD); }

function load(force) {
  const file = fileOf();
  let mtimeMs = 0;
  try { mtimeMs = fs.statSync(file).mtimeMs; } catch (e) {
    _cache = { file, mtimeMs: 0, prior: null, err: 'FILE_MISSING' };
    return { ok: false, reason: 'FILE_MISSING', file, prior: null };
  }
  if (!force && _cache && _cache.file === file && _cache.mtimeMs === mtimeMs) {
    return { ok: !!_cache.prior, reason: _cache.err, file, prior: _cache.prior };
  }
  let prior = null, err = null;
  try {
    prior = JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (e) {
    err = 'JSON_INVALID';
  }
  if (prior) {
    const v = validate(prior);
    if (!v.ok) { err = v.reason; prior = null; }
  }
  _cache = { file, mtimeMs, prior, err };
  return { ok: !!prior, reason: err, file, prior };
}

function _seg(p, group, key) {
  const seg = p && p.segments && p.segments[group] && p.segments[group][key];
  if (!seg || seg.insufficient) return null;
  const usd = Number(seg.mean_total_usd);
  const cny = Number(seg.mean_cny != null ? seg.mean_cny : seg.mean_total_cny);
  if (!(Number.isFinite(usd) && usd > 0) && !(Number.isFinite(cny) && cny > 0)) return null;
  return seg;
}

/**
 * 冷启动价值水位（不是外推，不需要观测金额）。
 * 选段优先级：国家（地理是最强的终身价值驱动，样本内 IN/ID 与 US/IT 差 40 倍以上）
 *            → 平台（iOS 6.4x Android）
 *            → 全局。
 * 返回 micros（CNY）与是否被截断，供响应/日志审计。
 */
function coldStartValue(ctx) {
  if (!enabled()) return null;
  const L = load();
  if (!L.ok) return null;
  const p = L.prior, c = ctx || {};
  const provisional = String(p.spec.provenance || '');
  const unit = unitOf(p);
  const fx = fxOf(p);
  const country = String(c.country || '').trim().toUpperCase();
  const platform = String(c.platform || '').trim().toLowerCase();
  const industry = String(c.industry || '').trim().toLowerCase();
  // 选段优先级：行业（本平台实测同一次转化在 tools ¥12.5 / astrology ¥6.6 差 1.9 倍）
  //            → 国家 → 平台 → 全局。没有该段就跳过，绝不把空段当 0 水位。
  const iseg = industry ? _seg(p, 'industry', industry) : null;
  const cs = country ? _seg(p, 'country', country) : null;
  const ps = platform ? _seg(p, 'platform', platform) : null;

  let cny = null, usd = null, segment = 'global', basis = 'global';
  if (unit === UNIT_VALUE_PER_CONVERSION) {
    // 已经是「每次转化的期望金额（CNY）」：不乘汇率、不乘外推倍数，直接比水位
    const pick = (seg, name, b) => { if (seg) { cny = Number(seg.mean_cny != null ? seg.mean_cny : seg.mean_total_cny); segment = name; basis = b; return true; } return false; };
    if (!pick(iseg, industry, 'industry'))
      if (!pick(cs, country, 'country'))
        if (!pick(ps, platform, 'platform'))
          cny = Number(p.global.mean_cny != null ? p.global.mean_cny : p.global.mean_total_cny);
  } else {
    const seg = iseg || cs || ps;
    usd = seg ? Number(seg.mean_total_usd) : Number(p.global.mean_total_usd);
    if (iseg) { segment = industry; basis = 'industry'; }
    else if (cs) { segment = country; basis = 'country'; }
    else if (ps) { segment = platform; basis = 'platform'; }
    cny = usd * fx;
  }

  if (!Number.isFinite(cny) || cny <= 0) return null;
  let bounded = null;
  if (cny < MIN_CNY) { cny = MIN_CNY; bounded = 'MIN'; }
  if (cny > MAX_CNY) { cny = MAX_CNY; bounded = 'MAX'; }

  const kRaw = Number((cs && cs.k_aggregate) || (ps && ps.k_aggregate) || p.global.k_aggregate);
  const k = Number.isFinite(kRaw) ? Math.max(MIN_K, Math.min(MAX_K, kRaw)) : null;

  const unitMismatch = unit !== UNIT_VALUE_PER_CONVERSION;
  return {
    micros: Math.round(cny * 1e6),
    cny: +cny.toFixed(4), usd: usd == null ? null : +usd.toFixed(4), fx,
    k, k_raw: Number.isFinite(kRaw) ? kRaw : null,
    segment, basis, bounded, unit,
    // 单位不符时即使来源可信也不许 apply：per-player LTV 顶替 per-conversion 价值会把出价放大十几倍
    unit_mismatch: unitMismatch,
    provenance: provisional,
    appliable: APPLIABLE_PROVENANCE.has(provisional) && !unitMismatch,
    dataset: (p.spec && p.spec.source) || 'unknown',
  };
}

/**
 * 外推：把「头 N 天观测金额」换成终身价值估算。当前不参与出价（出价路径拿不到未来金额），
 * 供离线标签构造 / 报表 / 广告主诊断使用；同样受 k 的上下界约束。
 */
function extrapolate(observedMicros, ctx) {
  const v = coldStartValue(ctx);
  if (!v) return null;
  const obs = Number(observedMicros) || 0;
  if (obs <= 0) return null;
  const k = v.k == null ? 1 : v.k;
  const total = Math.max(obs, Math.min(obs * MAX_K, obs * k));
  return {
    observed_micros: Math.round(obs), lifetime_micros: Math.round(total),
    k: +k.toFixed(4), multiple: +(total / obs).toFixed(4),
    segment: v.segment, provenance: v.provenance, appliable: v.appliable,
  };
}

function status() {
  const m = mode(), L = load();
  return {
    mode: m,
    enabled: m !== 'off',
    file: L.file,
    loaded: !!L.ok,
    reason: L.reason || null,
    provenance: L.prior ? L.prior.spec.provenance : null,
    unit: L.prior ? unitOf(L.prior) : null,
    unit_mismatch: L.prior ? unitOf(L.prior) !== UNIT_VALUE_PER_CONVERSION : null,
    appliable: L.prior ? (APPLIABLE_PROVENANCE.has(L.prior.spec.provenance)
      && unitOf(L.prior) === UNIT_VALUE_PER_CONVERSION) : false,
    global_mean_cny: L.prior && L.prior.global ? L.prior.global.mean_total_cny : null,
    k: L.prior && L.prior.global ? L.prior.global.k_aggregate : null,
    bounds: { min_cny: MIN_CNY, max_cny: MAX_CNY, min_k: MIN_K, max_k: MAX_K },
  };
}

module.exports = {
  mode, enabled, load, validate, coldStartValue, extrapolate, status, unitOf,
  DEFAULT_FILE, ALLOWED_PROVENANCE, APPLIABLE_PROVENANCE,
  UNIT_VALUE_PER_CONVERSION, UNIT_PLAYER_LTV_USD, UNITS,
  MIN_CNY, MAX_CNY, MIN_K, MAX_K,
  _reset() { _cache = null; },
};
