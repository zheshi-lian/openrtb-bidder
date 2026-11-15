'use strict';
/**
 * ml/significance.js —— 离线评估的统计显著性（bootstrap AUC 置信区间）
 * ============================================================================
 * 背景（2026-11-12 复核）：
 *   models/candidates/reallog_v2.eval.json 的 AUC_CTR 0.7640 比生产基线 0.7629 高 0.0011，
 *   AUC_CVR 0.6316 比 0.6174 高 0.0142。n=6000 的留出段上，CTR 那点差落在 ±0.01 的
 *   噪声里 —— 点估计「形式通过」不等于「真实提升」。model_gate.admit 只比点估计，
 *   一波波候选都能过闸，线上却不动。
 *
 * 本模块提供两件事：
 *   ① bootstrapAucCi() —— 给 eval 产物补 auc_*_ci95（百分位 bootstrap，固定 seed 可复现）；
 *   ② checkSignificance() —— 候选签收前用【置信区间】而非点估计判定，缺证据一律拒绝。
 *
 * 口径纪律：
 *   · 不修改 model_gate.admit（那是「能不能用」的形状/来源/留出段闸门，运行期每轮都跑）。
 *     显著性只在【候选 → 签收】这条路上判定，避免给生产权重自检加一道没有历史 CI 的门。
 *   · 默认严格口径 = 候选 AUC 的 CI 下界 ≥ 基线 AUC 的 CI 上界（非重叠）。
 *     这是用户指定的保守口径；n 小时几乎不可能通过，但宁可不下结论也不放噪声上线。
 *   · 同时输出配对差值口径供人工复核：同一留出段上对两个模型的分数做同一次重采样，
 *     差值 CI 下界 > 0 才是统计上更有效的「真提升」证据。严格口径不过但配对为正时
 *     返回 INCONCLUSIVE，要求人工复核，绝不自动放行。
 *   · 离线过闸 ≠ 上线验收。上线验收必须走 incrementality canary（见 promotionVerdict）。
 */
const DEFAULT_BOOT = 400;
const DEFAULT_SEED = 20261112;
const ALPHA = 0.05;

function rngOf(seed) {
  let s = (Number(seed) || DEFAULT_SEED) >>> 0;
  return function () {
    s = (s + 0x6D2B79F5) >>> 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** 与 eval_harness.js:77 的秩和公式逐字同构（同分取平均秩）。 */
function aucOf(labels, preds) {
  const n = labels.length;
  if (!n) return 0.5;
  const idx = preds.map((p, i) => i).sort((a, b) => preds[a] - preds[b]);
  let i = 0, pos = 0, sum = 0;
  const ranks = new Array(n);
  while (i < n) {
    let j = i;
    while (j + 1 < n && preds[idx[j + 1]] === preds[idx[i]]) j++;
    const r = (i + j) / 2 + 1;
    for (let k = i; k <= j; k++) ranks[idx[k]] = r;
    i = j + 1;
  }
  for (let k = 0; k < n; k++) if (labels[k] === 1) { pos++; sum += ranks[k]; }
  const neg = n - pos;
  if (!pos || !neg) return 0.5;
  return (sum - pos * (pos + 1) / 2) / (pos * neg);
}

function percentile(sorted, q) {
  if (!sorted.length) return null;
  const at = (sorted.length - 1) * q;
  const lo = Math.floor(at), hi = Math.ceil(at);
  return lo === hi ? sorted[lo] : sorted[lo] + (sorted[hi] - sorted[lo]) * (at - lo);
}

/**
 * 百分位 bootstrap 的 AUC 95% 置信区间。
 * 用「多重性计数 + 预排序索引」代替每次重排 6000 条：一次 bootstrap 是 O(n) 而非 O(n log n)，
 * 400 次 × 6000 行在 Node 里是毫秒级，放进 eval_harness/CI 不会拖慢门禁。
 * @returns {{auc:number, ci95:[number,number], sd:number, n_boot:number, seed:number, alpha:number, method:string}|{error:string}}
 */
function bootstrapAucCi(labels, preds, opts) {
  const o = opts || {};
  const n = labels.length;
  if (!n || n !== preds.length) return { error: 'LENGTH_MISMATCH' };
  let pos = 0;
  for (let i = 0; i < n; i++) if (labels[i] === 1) pos++;
  if (!pos || pos === n) return { error: 'SINGLE_CLASS' };
  const B = Math.max(50, Number(o.nBoot || o.boot || DEFAULT_BOOT) | 0);
  const seed = Number(o.seed == null ? DEFAULT_SEED : o.seed);
  const alpha = Number(o.alpha == null ? ALPHA : o.alpha);
  const rand = rngOf(seed);
  const order = preds.map((_, i) => i).sort((a, b) => preds[a] - preds[b]);
  const counts = new Uint16Array(n);
  const aucs = new Array(B);
  for (let b = 0; b < B; b++) {
    counts.fill(0);
    for (let i = 0; i < n; i++) counts[(rand() * n) | 0]++;
    let cum = 0, sumPosRank = 0, p = 0, q = 0;
    for (let k = 0; k < n; k++) {
      const j = order[k], c = counts[j];
      if (!c) continue;
      const r = cum + (c + 1) / 2;
      if (labels[j] === 1) { sumPosRank += c * r; p += c; } else q += c;
      cum += c;
    }
    aucs[b] = (!p || !q) ? 0.5 : (sumPosRank - p * (p + 1) / 2) / (p * q);
  }
  aucs.sort((a, b) => a - b);
  const mean = aucs.reduce((s, v) => s + v, 0) / B;
  const sd = Math.sqrt(aucs.reduce((s, v) => s + (v - mean) * (v - mean), 0) / B);
  const round = v => +(v).toFixed(6);
  return {
    auc: round(aucOf(labels, preds)),
    ci95: [round(percentile(aucs, alpha / 2)), round(percentile(aucs, 1 - alpha / 2))],
    sd: round(sd), n_boot: B, seed, alpha,
    method: 'percentile_bootstrap',
  };
}

/**
 * 配对 bootstrap：同一留出段、同一次重采样，同时算两个模型的 AUC 差值。
 * 比「两个独立 CI 是否重叠」更有统计效率，因为它消掉了样本本身的方差。
 */
function pairedDeltaCi(labels, basePreds, candPreds, opts) {
  const o = opts || {};
  const n = labels.length;
  if (!n || n !== basePreds.length || n !== candPreds.length) return { error: 'LENGTH_MISMATCH' };
  const B = Math.max(50, Number(o.nBoot || DEFAULT_BOOT) | 0);
  const seed = Number(o.seed == null ? DEFAULT_SEED : o.seed);
  const alpha = Number(o.alpha == null ? ALPHA : o.alpha);
  const rand = rngOf(seed);
  const ob = basePreds.map((_, i) => i).sort((a, b) => basePreds[a] - basePreds[b]);
  const oc = candPreds.map((_, i) => i).sort((a, b) => candPreds[a] - candPreds[b]);
  const cb = new Uint16Array(n), cc = new Uint16Array(n);
  const deltas = new Array(B);
  const oneAuc = (order, counts) => {
    let cum = 0, sum = 0, p = 0, q = 0;
    for (let k = 0; k < n; k++) {
      const j = order[k], c = counts[j];
      if (!c) continue;
      const r = cum + (c + 1) / 2;
      if (labels[j] === 1) { sum += c * r; p += c; } else q += c;
      cum += c;
    }
    return (!p || !q) ? 0.5 : (sum - p * (p + 1) / 2) / (p * q);
  };
  for (let b = 0; b < B; b++) {
    cb.fill(0); cc.fill(0);
    for (let i = 0; i < n; i++) { const pickIdx = (rand() * n) | 0; cb[pickIdx]++; cc[pickIdx]++; }
    deltas[b] = oneAuc(oc, cc) - oneAuc(ob, cb);
  }
  deltas.sort((a, b) => a - b);
  const round = v => +(v).toFixed(6);
  return {
    delta: round(aucOf(labels, candPreds) - aucOf(labels, basePreds)),
    ci95: [round(percentile(deltas, alpha / 2)), round(percentile(deltas, 1 - alpha / 2))],
    n_boot: B, seed, alpha, method: 'paired_percentile_bootstrap',
  };
}

function ciOf(ev, key) {
  const m = (ev && ev.metrics) || {};
  const legacy = m[key + '_ci95'];
  if (Array.isArray(legacy) && legacy.length === 2
    && Number.isFinite(Number(legacy[0])) && Number.isFinite(Number(legacy[1]))) {
    return [Number(legacy[0]), Number(legacy[1])];
  }
  const nested = m.ci95 && m.ci95[key];
  if (Array.isArray(nested) && nested.length === 2
    && Number.isFinite(Number(nested[0])) && Number.isFinite(Number(nested[1]))) {
    return [Number(nested[0]), Number(nested[1])];
  }
  return null;
}

/**
 * 候选显著性判定。默认严格口径（用户 2026-11-12 指定）：
 *   候选 CI 下界 ≥ 基线 CI 上界 —— CTR 与 CVR 两个头都必须成立。
 * 基线没有 CI 时不得用点估计冒充上界（否则等于没加护栏），直接 NO_BASELINE_CI。
 * @returns {{ok:boolean, code:string, detail:string, mode:string, gates:Array, note:string}}
 */
function checkSignificance(candEval, baseEval, opts) {
  const o = opts || {};
  const mode = o.mode || 'nonoverlap';
  const gates = [];
  const fail = (code, detail) => ({ ok: false, code, detail, mode, gates, note: NOT_ONLINE_ACCEPTANCE });
  for (const key of ['auc_ctr', 'auc_cvr']) {
    const cc = ciOf(candEval, key), bc = ciOf(baseEval, key);
    if (!cc) return fail('NO_SIGNIFICANCE_EVIDENCE',
      key + ' 缺 bootstrap CI：候选 eval 产物必须用新版 eval_harness.js 重跑，点估计不足以签收');
    if (!bc) return fail('NO_BASELINE_CI',
      key + ' 缺基线 bootstrap CI：不能用基线点估计当上界，否则护栏形同虚设');
    gates.push({ key, candidate_ci95: cc, baseline_ci95: bc,
      candidate_point: ((candEval.metrics || {})[key]), baseline_point: ((baseEval.metrics || {})[key]) });
  }
  if (mode === 'delta') {
    for (const key of ['auc_ctr', 'auc_cvr']) {
      const d = ciOf(candEval, key + '_delta');
      if (!d) return fail('NO_PAIRED_DELTA', key + ' 缺配对 bootstrap 差值 CI（--paired 重跑）');
      if (!(d[0] > 0)) return fail('DELTA_NOT_POSITIVE', key + ' 差值 CI 下界 ' + d[0] + ' ≤ 0，无法排除噪声');
    }
  } else {
    for (const g of gates) {
      if (!(g.candidate_ci95[0] >= g.baseline_ci95[1])) {
        const delta = ciOf(candEval, g.key + '_delta');
        const positivePaired = delta && delta[0] > 0;
        return Object.assign(fail(
          positivePaired ? 'INCONCLUSIVE_STRICT_BUT_POSITIVE_DELTA' : 'CI_OVERLAP_NOT_SIGNIFICANT',
          g.key + ' 候选下界 ' + g.candidate_ci95[0] + ' < 基线上界 ' + g.baseline_ci95[1]
          + (positivePaired ? '；配对差值下界 > 0，统计上更有效但需人工复核，不自动放行' : '；CI 重叠，形式通过不等于真实提升')),
        { gates });
      }
    }
  }
  return { ok: true, code: 'SIGNIFICANT', mode, gates,
    detail: 'AUC(CTR/CVR) 置信区间判定通过（离线口径）', note: NOT_ONLINE_ACCEPTANCE };
}

const NOT_ONLINE_ACCEPTANCE = '离线显著性只证明「这份权重在这段留出数据上更好」，不证明上线 ROI；'
  + '投产验收必须走 incrementality canary（对照组 + D7 ROAS/uplift），见 attribution/incrementality.js。';

/**
 * 上线验收口径：离线过闸只是入栏资格，不是放行。
 * 这里显式把两件事分开，防止把 AUC 当目标函数。
 */
function promotionVerdict(offline, online) {
  const e = online || {};
  const enough = e.power && e.power.enough === true;
  const significant = e.test && e.test.significant === true;
  const positive = Number(e.iroas) > 0 || Number(e.lift) > 0;
  const accepted = !!(offline && offline.ok) && enough && significant && positive;
  return {
    ok: accepted,
    offline_pass: !!(offline && offline.ok),
    canary: { enough_power: !!enough, significant: !!significant, positive_effect: !!positive,
      iroas: e.iroas == null ? null : e.iroas, lift: e.lift == null ? null : e.lift },
    verdict: accepted ? 'CANARY_WON' : (!offline || !offline.ok ? 'OFFLINE_NOT_QUALIFIED'
      : !enough ? 'INCONCLUSIVE_NEED_MORE_DATA' : 'CANARY_NOT_WON'),
    note: NOT_ONLINE_ACCEPTANCE,
  };
}

module.exports = {
  DEFAULT_BOOT, DEFAULT_SEED, ALPHA, NOT_ONLINE_ACCEPTANCE,
  rngOf, aucOf, percentile, bootstrapAucCi, pairedDeltaCi, ciOf,
  checkSignificance, promotionVerdict,
};
