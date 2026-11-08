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

/** 候选权重门禁（R4）：形状 / 来源 / 离线评估全部对齐才 ACCEPT。 */
function checkCandidate(weightPath, evalPath) {
  const reject = reason => ({ verdict: 'REJECT', reason });
  if (!weightPath || !fs.existsSync(weightPath)) return reject('NO_WEIGHT_FILE');
  let w;
  try { w = JSON.parse(fs.readFileSync(weightPath, 'utf8')); }
  catch (e) { return reject('WEIGHT_NOT_JSON'); }
  const prod = JSON.parse(fs.readFileSync(path.join(ROOT, 'models/production.esmm.json'), 'utf8'));
  const ps = prod.spec || {}, cs = w.spec || {};
  for (const k of ['nDense', 'nSparse']) {
    if (Number(cs[k]) !== Number(ps[k])) return reject('SHAPE_MISMATCH_' + k);
  }
  for (const k of ['fields', 'denseCols']) {
    if (JSON.stringify(cs[k] || []) !== JSON.stringify(ps[k] || [])) return reject('SHAPE_MISMATCH_' + k);
  }
  if (String(cs.provenance) !== 'real-db-reallog') return reject('PROVENANCE_NOT_TRUSTED');
  if (!evalPath || !fs.existsSync(evalPath)) return reject('NO_EVAL');
  let ev;
  try { ev = JSON.parse(fs.readFileSync(evalPath, 'utf8')); }
  catch (e) { return reject('EVAL_NOT_JSON'); }
  const base = JSON.parse(fs.readFileSync(path.join(ROOT, 'models/production.eval.json'), 'utf8'));
  const m = ev.metrics || {}, bm = base.metrics || {};
  if (ev.pass !== true) return reject('EVAL_GATES_NOT_PASS');
  if (!(Number(m.auc_ctr) >= Number(bm.auc_ctr))) return reject('AUC_CTR_BELOW_BASELINE');
  if (!(Number(m.auc_cvr) >= Number(bm.auc_cvr))) return reject('AUC_CVR_BELOW_BASELINE');
  if (!(Number(m.ece_ctr_calibrated) <= 0.03)) return reject('ECE_TOO_HIGH');
  return { verdict: 'ACCEPT', reason: 'shape / provenance / eval all aligned' };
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
  if (ctx && !runtimeEvidenceOk(ctx)) {
    return { ok: false, error: 'REFUSED: 缺少重启后的运行时证据（快照可读 / 该 gate 运行时 allowed / baseline_id 一致 / 无通道漂移），请先按 --plan 第 7 步重启复核' };
  }
  const line = {
    at: new Date().toISOString(), baseline_id: BASELINE.id, gate: name,
    capability: GATE_CAP[name], result: 'SIGNED_OFF',
    by: String(by || ''), evidence: String(evidence || ''),
    guards: { baseline_checks: checks(true).ok, production_ready: BASELINE.production_ready,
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
      snapshot_ok: true,
      runtime_gate_allowed: !!(g && g.allowed === true) && (name ? gate.allow(name) === true : false),
      baseline_id_matches: rg.baseline_id === BASELINE.id,
    };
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
    const name = a.find(x => !x.startsWith('--') && x !== by && x !== ev);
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
    console.log('用法: node scripts/baseline_signoff.js --check|--plan|--record|--history <gate> [--by X --evidence Y]');
    console.log('      node scripts/baseline_signoff.js --rollback <gate> --apply|--clear');
    console.log('gate: ' + Object.keys(GATE_CAP).join(', '));
  })();
}

module.exports = {
  GATE_CAP, checkCandidate, listCandidates, checkGate, plan, canRecord, record,
  runtimeEvidenceOk, mergeOverride, rollback, history, runtimeCtx, LOG,
};
