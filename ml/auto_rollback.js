'use strict';
/**
 * ml/auto_rollback.js —— 线上退化自动告警 + 紧急收紧（P2-9）
 * ============================================================================
 * 背景（2026-11-12 复核）：
 *   ml_eval_log 已有 30 分钟窗口（registry.flushWindows 写 auc / psi），
 *   feature_store.driftReport 已有 PSI 分档（>0.25 显著漂移），但【没有任何自动动作】：
 *   窗口落库后没人看，退化只能靠人工偶然发现。
 *
 * 规则（阈值集中在这里，不许散落到调用方）：
 *   · 连续 3 个窗口 AUC < 基线 AUC − 0.02  → REGRESSION
 *   · 单窗口 PSI > 0.25                    → FEATURE_DRIFT
 *   · 两者都成立时都报；窗口样本数 < 100 的那条不计入「连续」（噪声窗不算数）。
 *
 * 动作口径（重要）：
 *   不删权重、不替换 production.esmm.json、不动 model_baseline.js —— 换权重属于人工决策，
 *   脚本没有签收授权。自动动作只有两件：① 告警；② 写 config/release_gate.override.json
 *   把相关 gate 收紧为 false（release_gate 每 5s 刷新、热路径纯内存，秒级生效且只能收紧）。
 *   这与 docs/release-gates-requirements 的「override 只准写 false」完全一致。
 *
 * 默认 DRY RUN：只有显式 apply 才落盘。misconfigured 时宁可不动作也不误收紧。
 */
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const OVERRIDE_FILE = path.join(ROOT, 'config', 'release_gate.override.json');
const LOG_FILE = path.join(ROOT, 'docs', 'auto_rollback.log');

const THRESHOLDS = Object.freeze({
  auc_drop: 0.02,
  psi_max: 0.25,
  consecutive_windows: 3,
  min_samples: 100,
});
// 退化时收紧哪些 gate。与 release_gate.CAP_OF 的 key 对齐，写错 key 会被 parseOverride 拒掉。
const TIGHTEN_GATES = Object.freeze(['neural_bidding', 'ecpm_prime']);

// null / '' 必须显式判掉：Number(null)===0、Number('')===0，否则「基线读不到」
// 会被当成 AUC 基线 0，退化判定永远不触发（静默失效比崩溃更难发现）。
function num(v) {
  if (v == null || v === '') return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

/**
 * 纯函数：判定最近窗口是否触发回退。
 * @param {Array<object>} windows 按时间升序，每条 { n, auc, psi, window_end }
 * @param {number} baselineAuc 基线 AUC（生产 eval 的 auc_ctr）
 * @param {object} opts 可覆盖 THRESHOLDS
 */
function evaluateWindows(windows, baselineAuc, opts) {
  const o = Object.assign({}, THRESHOLDS, opts || {});
  const base = num(baselineAuc);
  const list = (Array.isArray(windows) ? windows : []).slice()
    .sort((a, b) => Number(a.window_end || 0) - Number(b.window_end || 0));
  const reasons = [];
  const out = {
    ok: true, alert: false, reasons, thresholds: o, baseline_auc: base,
    windows_seen: list.length, windows_used: 0,
    auc_series: [], psi_series: [], skipped_small: 0,
  };
  if (base == null) { out.ok = false; reasons.push('NO_BASELINE_AUC'); return out; }

  const usable = [];
  for (const w of list) {
    const n = num(w.n);
    if (n == null || n < o.min_samples) { out.skipped_small++; continue; }
    usable.push({ n, auc: num(w.auc), psi: num(w.psi), window_end: w.window_end });
  }
  out.windows_used = usable.length;
  out.auc_series = usable.map(w => w.auc);
  out.psi_series = usable.map(w => w.psi);
  if (!usable.length) { reasons.push('INSUFFICIENT_WINDOWS'); return out; }

  // ① AUC：从最近一窗往前数，必须连续 N 窗都低于门槛（中间有一窗恢复就重置）。
  const limit = base - o.auc_drop;
  const need = o.consecutive_windows;
  let streak = 0;
  for (let i = usable.length - 1; i >= 0; i--) {
    const a = usable[i].auc;
    if (a != null && a < limit) streak++;
    else break;
  }
  out.auc_streak = streak;
  out.auc_limit = +limit.toFixed(6);
  if (streak >= need) reasons.push('REGRESSION_AUC_BELOW_BASELINE');

  // ② PSI：漂移是即时的，单窗超阈就报（可用 psi_consecutive 改成连续口径）。
  const psiNeed = Number(o.psi_consecutive || 1);
  let psiStreak = 0;
  for (let i = usable.length - 1; i >= 0; i--) {
    const p = usable[i].psi;
    if (p != null && p > o.psi_max) psiStreak++;
    else break;
  }
  out.psi_streak = psiStreak;
  if (psiStreak >= psiNeed) reasons.push('FEATURE_DRIFT_PSI_TOO_HIGH');

  out.alert = reasons.length > 0;
  out.ok = true;
  return out;
}

/** 只写 false，绝不接受 true —— 与 release_gate.parseOverride 同口径。 */
function buildOverride(current, gates) {
  const next = Object.assign({}, current || {});
  for (const g of (gates || TIGHTEN_GATES)) next[g] = false;
  return next;
}

function readOverride() {
  try { return JSON.parse(fs.readFileSync(OVERRIDE_FILE, 'utf8')); } catch (e) { return {}; }
}

/**
 * 落盘动作。apply=false 时只返回将要写什么，不碰任何文件。
 */
function apply(evaluation, opts) {
  const o = opts || {};
  const res = { applied: false, files: [], override: null, error: null };
  if (!evaluation || !evaluation.alert) return res;
  if (!o.apply) return Object.assign(res, { dry_run: true, override: buildOverride(readOverride()) });
  try {
    const next = buildOverride(readOverride());
    fs.mkdirSync(path.dirname(OVERRIDE_FILE), { recursive: true });
    fs.writeFileSync(OVERRIDE_FILE, JSON.stringify(next, null, 2) + '\n', 'utf8');
    res.files.push(path.relative(ROOT, OVERRIDE_FILE));
    const line = JSON.stringify({
      at: new Date().toISOString(), action: 'EMERGENCY_TIGHTEN',
      reasons: evaluation.reasons, windows_used: evaluation.windows_used,
      auc_streak: evaluation.auc_streak, psi_streak: evaluation.psi_streak,
      thresholds: evaluation.thresholds, gates: Object.keys(next),
      note: '自动收紧，不替换权重；恢复需人工评估后删除 override 中的对应 key',
    });
    fs.mkdirSync(path.dirname(LOG_FILE), { recursive: true });
    fs.appendFileSync(LOG_FILE, line + '\n', 'utf8');
    res.files.push(path.relative(ROOT, LOG_FILE));
    res.override = next;
    res.applied = true;
  } catch (e) { res.error = e.message; }
  return res;
}

/** 从 ml_eval_log 读最近窗口（只读）。表不存在 / DB 不可达时返回空数组，不抛。 */
async function recentWindows(pool, modelId, limit) {
  if (!pool) return [];
  try {
    const [rows] = await pool.query(
      'SELECT window_start, window_end, n, auc, psi FROM ml_eval_log WHERE model_id=? ORDER BY window_end DESC LIMIT ?',
      [modelId || 'pCVR:lr-tower', Number(limit || 12)]);
    return rows || [];
  } catch (e) { return []; }
}

/** 基线 AUC 的唯一来源：生产 eval 产物。读不到返回 null（fail-closed，不动作）。 */
function baselineAucOf() {
  try {
    const ev = JSON.parse(fs.readFileSync(path.join(ROOT, 'models', 'production.eval.json'), 'utf8'));
    return num((ev.metrics || {}).auc_ctr);
  } catch (e) { return null; }
}

async function run(pool, opts) {
  const o = opts || {};
  const windows = o.windows || await recentWindows(pool, o.modelId, o.limit);
  const evaluation = evaluateWindows(windows, o.baselineAuc == null ? baselineAucOf() : o.baselineAuc, o);
  return { evaluation, action: apply(evaluation, o) };
}

module.exports = {
  THRESHOLDS, TIGHTEN_GATES, OVERRIDE_FILE, LOG_FILE,
  evaluateWindows, buildOverride, readOverride, apply,
  recentWindows, baselineAucOf, run,
};
