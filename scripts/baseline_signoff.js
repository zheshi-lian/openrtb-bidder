#!/usr/bin/env node
'use strict';
/**
 * baseline_signoff.js —— 基线签收 / 演进 / 回滚（需求 R5，见 docs/release-gates-requirements-2026-11-08.md）
 * ---------------------------------------------------------------------------
 * 两条硬纪律：
 *  · 签收凭据是【基线源码里的 capabilities[].state === 'active'】，不是日志、不是口头、不是 env。
 *    源码没改就写审计 = 假签收，canRecord() 会拒绝。
 *  · 回滚不改源码：写 config/release_gate.override.json 把该 gate 置 false，5s 内运行时收紧。
 *    override 只允许收紧，写 true 一律忽略（放行只能改基线）。
 *
 * 既可 CLI 运行，也可被 scripts/verify_release_gates.js require 做纯函数验收。
 */
const fs = require('fs');
const path = require('path');
const ROOT = path.join(__dirname, '..');
const LOG = path.join(ROOT, 'docs', 'baseline_signoff.log');
const gate = require('../release_gate');
const modelGate = require('../ml/model_gate');
const significance = require('../ml/significance');
const dataProv = require('../ml/data_provenance');
const trainingGates = require('../ml/training_gates');   // 最后口径：canary 增量验收的唯一判定入口
const OVERRIDE_FILE = gate.OVERRIDE_FILE;
const { BASELINE, checks } = require('../model_baseline');

const GATE_CAP = Object.freeze({
  neural_bidding: 'neural_v2_weight',
  ecpm_prime: 'ecpm_prime',
  cat_affinity: 'cat_affinity',
  pltv: 'pltv',
});

function capOf(name) { return BASELINE.capabilities.find(c => c.key === GATE_CAP[name]); }
function isSignedInCode(name) { const c = capOf(name); return !!(c && c.state === 'active'); }

/**
 * 候选权重门禁（R4）：形状 / 来源 / 离线评估全部对齐才 ACCEPT。
 * 判定逻辑已下沉到 ml/model_gate.js —— 运行期准入闸门与 CI 候选门禁必须是同一套口径，
 * 否则会出现「CI 说可以上、运行期却拒绝」或反过来的漂移，而两边的断言都还是绿的。
 * 这里只做 verdict 映射，拒绝码沿用原有字符串（NO_WEIGHT_FILE / SHAPE_MISMATCH_* …）。
 */
function checkCandidate(weightPath, evalPath) {
  const r = modelGate.admit(weightPath, { evalPath });
  return r.ok
    ? { verdict: 'ACCEPT', reason: 'shape / provenance / eval all aligned', detail: r.detail }
    : { verdict: 'REJECT', reason: r.code, detail: r.detail };
}

function readJsonSafe(p) {
  try { return JSON.parse(fs.readFileSync(p, 'utf8')); } catch (e) { return null; }
}

/** 与 retrain_orchestrator 同源：优先「当前权重 + 当前代码」的可比基线。 */
function baselineEvalOf() {
  const comparable = readJsonSafe(path.join(ROOT, 'models', 'baseline_current.eval.json'));
  return {
    eval: comparable || readJsonSafe(path.join(ROOT, 'models', 'production.eval.json')),
    source: comparable ? 'models/baseline_current.eval.json' : 'models/production.eval.json',
  };
}

/** CLI 层读 --canary-result（runtimeCtx 是模块级函数，不能依赖 main 里的 argv 局部变量）。 */
function cliOpt(key) {
  const i = process.argv.indexOf(key);
  return (i >= 0 && process.argv[i + 1] && !process.argv[i + 1].startsWith('--'))
    ? process.argv[i + 1] : '';
}

/**
 * 对【指定 eval 产物】做离线显著性判定。promote_candidate.js 入栏时要判的是「这份候选」，
 * 不是候选池里的最佳者，所以不能复用 significanceOfBestCandidate() 的选择逻辑。
 */
function significanceOfEvalFile(file) {
  const ev = readJsonSafe(file);
  const b = baselineEvalOf();
  if (!ev) return { ok: false, code: 'NO_EVAL_ARTIFACT', detail: '读不到候选 eval 产物: ' + file,
    gates: [], baseline_source: b.source };
  if (!b.eval) return { ok: false, code: 'NO_BASELINE_EVAL', detail: '读不到生产评估产物',
    gates: [], baseline_source: b.source };
  const dp = ev.data_provenance;
  if (dp && dp !== dataProv.REAL) {
    return { ok: false, code: 'CANDIDATE_NOT_REAL_DATA',
      detail: 'data_provenance=' + dp + '，合成数据上的提升是生成器天花板，不得作为上线依据',
      gates: [], baseline_source: b.source };
  }
  return Object.assign({ baseline_source: b.source }, significance.checkSignificance(ev, b.eval));
}

/** canary 证据只允许来自 incrementality.analyze 的落盘产物，不许在 CLI 里手填结论。 */
function canaryResultOf(file) {
  if (!file) return null;
  const p = path.resolve(file);
  return fs.existsSync(p) ? readJsonSafe(p) : null;
}

/**
 * 最后口径：离线过闸（significance）只是入栏资格，上线验收必须 canary 跑赢对照。
 * 判定只走 trainingGates.canaryGate → significance.promotionVerdict，签收 / promote / 编排器共用。
 */
function canaryVerdictOf(file) {
  const cr = canaryResultOf(file);
  const g = trainingGates.canaryGate(significanceOfBestCandidate(), cr || {});
  return Object.assign({ canary_result_path: file || null, canary_result_present: !!cr,
    canary_note: '证据须为 incrementality.analyze 产物（power.enough / test.significant / iroas|lift）' },
  g.verdict);
}

/**
 * 候选的统计显著性（2026-11-12）：只对已过形状/来源/留出段门禁的候选判定。
 * 只用本地 eval 产物，不打服务、不查库；缺 bootstrap CI 一律 NO_SIGNIFICANCE_EVIDENCE。
 * 与 model_gate.admit 分开：admit 是「能不能用」（运行期每轮都跑），
 * 显著性是「值不值得签收」（只在候选→生产这条路上跑一次），不会把生产基线自己踢下线。
 */
function significanceOfBestCandidate() {
  const dir = path.join(ROOT, 'models', 'candidates');
  // 优先「同尺子」可比基线：models/production.eval.json 是 2026-10-12 的冻结声明，
  // 与当前 production.esmm.json 重算出的 AUC 不可复现（0.7629/0.6174 vs 0.7641/0.6312）。
  // 拿它的 CI 去比候选的 CI 等于两把尺子量一次；可比基线由 backfill_auc_ci.js --apply 生成。
  // 缺可比基线时退回冻结产物，其缺 CI 会让签到门 fail-closed（不会误放行）。
  const b = baselineEvalOf();
  const baseEval = b.eval, baselineSource = b.source;
  if (!baseEval) return { ok: false, code: 'NO_BASELINE_EVAL', detail: '读不到生产评估产物', candidate: null, baseline_source: baselineSource };
  const accepted = listCandidates().filter(c => c.verdict === 'ACCEPT');
  // 所有返回（含 fail-closed 早退）都必须带 baseline_source：签收结论要能说清用的是哪把尺子。
  if (!accepted.length) return { ok: false, code: 'NO_ACCEPTED_CANDIDATE',
    detail: '没有通过形状门的候选', candidate: null, baseline_source: baselineSource };
  const out = [];
  for (const c of accepted) {
    const ev = readJsonSafe(path.join(dir, c.file.replace(/\.json$/, '') + '.eval.json'));
    if (!ev) continue;
    // 候选的留出集必须是真实回流：合成/未验证数据上的"提升"是生成器天花板，不得签收。
    // 这条比 CI 重叠更先决 —— 标 synthetic-ceiling-bound 的候选只保留在 candidates，不 promote。
    const dp = ev.data_provenance;
    if (dp && dp !== dataProv.REAL) {
      out.push({ candidate: c.file, ok: false, code: 'CANDIDATE_NOT_REAL_DATA',
        detail: 'data_provenance=' + dp + '，候选在生成器天花板上，标 synthetic-ceiling-bound 保留，不 promote',
        gates: [], baseline_source: baselineSource });
      continue;
    }
    const r = significance.checkSignificance(ev, baseEval);
    out.push({ candidate: c.file, ok: r.ok, code: r.code, detail: r.detail,
      gates: r.gates, baseline_source: baselineSource });
  }
  const best = out.find(x => x.ok) || out[0];
  return best || { ok: false, code: 'NO_EVAL_ARTIFACT', detail: '候选缺配套 eval 产物',
    candidate: null, baseline_source: baselineSource };
}

function listCandidates() {
  const dir = path.join(ROOT, 'models', 'candidates');
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir).filter(f => f.endsWith('.json') && !f.endsWith('.eval.json'))
    .map(f => Object.assign({ file: f },
      checkCandidate(path.join(dir, f), path.join(dir, f.replace(/\.json$/, '') + '.eval.json'))));
}

/**
 * 签收前全量校验。ctx 由调用方提供（CLI 从 /api/ml/snapshot 取），
 * 拿不到运行时快照一律 fail-closed，绝不因为「查不到」就放行。
 */
function checkGate(name, ctx) {
  const c = ctx || {};
  const failures = [], passed = [];
  const check = (cond, okMsg, failMsg) => (cond ? passed : failures).push(cond ? okMsg : failMsg);
  if (!GATE_CAP[name]) return { ok: false, failures: ['UNKNOWN_GATE'], passed: [] };
  check(c.gates_ok === true, '五个数据门槛全部达标',
    '五个数据门槛未全部达标（gates_ok=false 或读不到运行时快照，fail-closed）');
  check(c.baseline_ok === true, '基线护栏全绿', '基线护栏 verify_model_baseline 未全绿');
  check(c.drift_ok === true, '无通道漂移', '存在通道漂移（运行时出价通道与基线声明不一致）');
  if (name === 'neural_bidding') {
    check(c.candidate_ok === true, '候选权重门禁通过', '候选权重未通过形状/来源/AUC 门禁（R4）');
    // 2026-11-12：点估计 0.7640 vs 0.7629 落在 n=6000 的噪声里，形式通过 ≠ 真实提升。
    // 签收前必须有 bootstrap CI 且不重叠，否则一波波候选过闸、线上不动。
    check(c.significance_ok === true, '候选 AUC 统计显著性通过',
      '候选缺 bootstrap CI 或 CI 重叠：点估计形式通过 ≠ 真实提升（见 ml/significance.js）');
    // 最后口径：AUC 是离线代理指标，不是业务目标函数。没有 canary 增量证据就不许签收投产，
    // 防止「离线一波波过闸、线上 ROAS 一动不动」。
    check(c.canary_ok === true, 'canary 增量验收跑赢对照（CANARY_WON）',
      '缺 canary 增量证据或未跑赢对照：AUC 过闸只是入栏资格，不是上线验收（签收需带 --canary-result）');
  }
  check(isSignedInCode(name), '基线源码已签收该能力',
    '基线源码里该能力未签收（capabilities.state 仍不是 active）——请先按 --plan 改 model_baseline.js');
  return { ok: failures.length === 0, failures, passed, gate: name, capability: GATE_CAP[name] };
}

function plan(name) {
  if (!GATE_CAP[name]) return ['未知 gate: ' + name];
  return [
    `1) model_baseline.js: capabilities 里 key='${GATE_CAP[name]}' 的 state 改成 'active'`,
    `2) blockers 删掉与该项对应的那条（当前共 ${BASELINE.blockers.length} 条）`,
    '3) 仅当 blockers 全部清空才把 production_ready 改成 true',
    `4) id 递增（当前 ${BASELINE.id}）、supersedes 指向当前 id、history 追加 verdict='active' 记录`,
    '5) models/production.eval.json 的 baseline_id 同步',
    '6) node scripts/verify_model_baseline.js && node scripts/verify_release_gates.js',
    '7) 按端口 PID 重启 start_stack.ps1，复核 /api/ml/snapshot 的 bidding / channel_drift / release_gate',
    `8) node scripts/baseline_signoff.js --record ${name} --by <姓名> --evidence <证据>`,
    '回滚：node scripts/baseline_signoff.js --rollback ' + name + ' --apply（不改源码，5s 生效）',
    // 2026-11-12 追加：签收门槛从「点估计过闸」升级为「区间过闸 + 线上增量验收」。
    '9) 候选与基线 eval 产物都要有 bootstrap AUC CI：node scripts/backfill_auc_ci.js（或新版 eval_harness 重跑）',
    '10) 离线过闸 ≠ 上线验收：另跑 attribution/incrementality.js 的 canary 5% + D7 iROAS/uplift 并把 analyze() 产物存成 JSON；--record / promote active 必须带 --canary-result <json>，promotionVerdict=CANARY_WON 才放行',
  ];
}

function canRecord(name) {
  return !!GATE_CAP[name] && isSignedInCode(name) && checks(true).ok;
}

/**
 * 机制②：重启后的运行时快照证据。签收改的是源码，服务没重启时运行时仍是旧基线，
 * 此时写审计等于「纸上签收」。四项全真才允许 --record。
 */
function runtimeEvidenceOk(ctx) {
  const c = ctx || {};
  return c.snapshot_ok === true && c.runtime_gate_allowed === true
    && c.baseline_id_matches === true && c.drift_ok === true;
}

function record(name, by, evidence, ctx) {
  if (!canRecord(name)) {
    return { ok: false, error: 'REFUSED: 源码里该能力未签收或护栏未全绿，拒绝写入审计（禁止假签收）' };
  }
  // 最后口径：neural_bidding 是把权重推上生产的那道门，必须有 canary 增量证据。
  // 与 checkGate 同一份判定（runtimeCtx 里由 trainingGates.canaryGate 合成），不在 record 里另写一套 IF。
  if (GATE_CAP[name] === 'neural_v2_weight' && !(ctx && ctx.canary_ok === true)) {
    return { ok: false, error: 'REFUSED: 缺 canary 增量验收证据（--canary-result 指向 incrementality.analyze 产物，且 promotionVerdict=CANARY_WON）；离线 AUC 过闸只是入栏资格，不是上线验收' };
  }
  if (ctx && !runtimeEvidenceOk(ctx)) {
    return { ok: false, error: 'REFUSED: 缺少重启后的运行时证据（快照可读 / 该 gate 运行时 allowed / baseline_id 一致 / 无通道漂移），请先按 --plan 第 7 步重启复核' };
  }
  const line = {
    at: new Date().toISOString(), baseline_id: BASELINE.id, gate: name,
    capability: GATE_CAP[name], result: 'SIGNED_OFF',
    by: String(by || ''), evidence: String(evidence || ''),
    guards: { baseline_checks: checks(true).ok, production_ready: BASELINE.production_ready,
      canary: ctx ? { ok: ctx.canary_ok === true, verdict: ctx.canary_verdict || null,
        evidence_present: !!ctx.canary_result_present } : null,
      runtime: ctx ? { snapshot_ok: ctx.snapshot_ok, runtime_gate_allowed: ctx.runtime_gate_allowed,
        baseline_id_matches: ctx.baseline_id_matches, drift_ok: ctx.drift_ok } : null },
  };
  fs.mkdirSync(path.dirname(LOG), { recursive: true });
  fs.appendFileSync(LOG, JSON.stringify(line) + '\n', 'utf8');
  return { ok: true, line };
}

/** 纯函数：只写 false，绝不接受 true（运行时文件不许放宽基线）。 */
function mergeOverride(current, name, value) {
  const next = Object.assign({}, current || {});
  if (!GATE_CAP[name]) return next;
  if (value === false) next[name] = false;
  else delete next[name];
  return next;
}
function readOverride() {
  try { return JSON.parse(fs.readFileSync(OVERRIDE_FILE, 'utf8')); } catch (e) { return {}; }
}
function rollback(name, apply, clear) {
  const next = clear
    ? (() => { const o = readOverride(); delete o[name]; return o; })()
    : mergeOverride(readOverride(), name, false);
  if (apply) {
    fs.mkdirSync(path.dirname(OVERRIDE_FILE), { recursive: true });
    fs.writeFileSync(OVERRIDE_FILE, JSON.stringify(next, null, 2) + '\n', 'utf8');
  }
  return { ok: true, applied: !!apply, override: next, note: '5s 内由 release_gate 定时刷新生效；不改源码、不重启' };
}
function history() {
  if (!fs.existsSync(LOG)) return [];
  return fs.readFileSync(LOG, 'utf8').trim().split('\n').filter(Boolean)
    .map(l => { try { return JSON.parse(l); } catch (e) { return { raw: l }; } });
}

async function runtimeCtx(name) {
  const fail = error => ({
    gates_ok: false, baseline_ok: checks(true).ok, drift_ok: false, candidate_ok: false,
    snapshot_ok: false, runtime_gate_allowed: false, baseline_id_matches: false,
    canary_ok: false, canary_verdict: 'NO_CANARY_EVIDENCE', canary_result_present: false,
    runtime_ok: false, error,
  });
  try {
    const sec = JSON.parse(fs.readFileSync(path.join(ROOT, '.rtb_secret'), 'utf8'));
    const r = await fetch('http://localhost:8080/api/ml/snapshot',
      { headers: { Authorization: 'Bearer ' + sec.ADMIN_TOKEN } });
    if (!r.ok) return fail('snapshot HTTP ' + r.status);
    const d = await r.json();
    const rg = d.release_gate || {};
    const g = rg.gates && name ? rg.gates[name] : null;
    // 服务端进程（重启后加载的新基线）+ 本 CLI 进程（读当前源码）都同意放行，
    // 且 baseline_id 与无漂移一致，才算「代码声明与运行时一致」。
    const ctx = {
      gates_ok: !!(d.readiness && d.readiness.gates_ok),
      baseline_ok: !!(d.baseline && d.baseline.ok),
      drift_ok: !!(d.channel_drift && d.channel_drift.ok),
      candidate_ok: listCandidates().some(c => c.verdict === 'ACCEPT'),
      significance_ok: significanceOfBestCandidate().ok,
      snapshot_ok: true,
      runtime_gate_allowed: !!(g && g.allowed === true) && (name ? gate.allow(name) === true : false),
      baseline_id_matches: rg.baseline_id === BASELINE.id,
    };
    // canary 证据从 CLI 的 --canary-result 读取（incrementality.analyze 的落盘产物）。
    // 没有证据 / 没跑赢对照 → canary_ok=false，checkGate 与 record 都会 fail-closed。
    const cv = canaryVerdictOf(cliOpt('--canary-result'));
    ctx.canary_ok = cv.ok === true && cv.verdict === 'CANARY_WON';
    ctx.canary_verdict = cv.verdict;
    ctx.canary_result_present = cv.canary_result_present;
    ctx.runtime_ok = runtimeEvidenceOk(ctx);
    return ctx;
  } catch (e) {
    return fail(e.message);
  }
}

if (require.main === module) {
  (async () => {
    const a = process.argv.slice(2);
    const get = (k, d) => { const i = a.indexOf(k); return i >= 0 ? a[i + 1] : d; };
    const cmd = a.find(x => x.startsWith('--'));
    const by = get('--by', ''), ev = get('--evidence', '');
    const canaryFile = get('--canary-result', '');
    // --canary-result 的值也是位置参数，必须排除，否则会被误当成 gate 名。
    const name = a.find(x => !x.startsWith('--') && x !== by && x !== ev && x !== canaryFile);
    if (cmd === '--history') { console.log(JSON.stringify(history(), null, 2)); return; }
    if (cmd === '--plan') { console.log(plan(name).join('\n')); return; }
    if (cmd === '--check') {
      const r = checkGate(name, await runtimeCtx(name));
      console.log(JSON.stringify(r, null, 2)); process.exitCode = r.ok ? 0 : 1; return;
    }
    if (cmd === '--record') {
      const r = record(name, by, ev, await runtimeCtx(name));
      console.log(JSON.stringify(r, null, 2)); process.exitCode = r.ok ? 0 : 1; return;
    }
    if (cmd === '--rollback') {
      console.log(JSON.stringify(rollback(name, a.includes('--apply'), a.includes('--clear')), null, 2)); return;
    }
    console.log('用法: node scripts/baseline_signoff.js --check|--plan|--record|--history <gate> [--by X --evidence Y] [--canary-result <incrementality.analyze 产物.json>]');
    console.log('      node scripts/baseline_signoff.js --rollback <gate> --apply|--clear');
    console.log('gate: ' + Object.keys(GATE_CAP).join(', '));
  })();
}

module.exports = {
  GATE_CAP, checkCandidate, listCandidates, significanceOfBestCandidate,
  baselineEvalOf, significanceOfEvalFile, canaryResultOf, canaryVerdictOf, cliOpt,
  checkGate, plan, canRecord, record,
  runtimeEvidenceOk, mergeOverride, rollback, history, runtimeCtx, LOG,
};
