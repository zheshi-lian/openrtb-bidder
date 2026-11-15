#!/usr/bin/env node
'use strict';
/**
 * retrain_orchestrator.js —— 每日自动重训的编排器（P2-8）
 * ============================================================================
 * 2026-11-12 复核：链路的每一块都早就存在，缺的是把它们串起来的 orchestrator 和调度。
 *   export_reallog.js → ml-pipeline/finetune.js --pretrained → eval_harness.js（同留出段）
 *   → model_gate.admit → significance.checkSignificance → promote_candidate.js
 * 但 package.json 的 finetune:real 是【跳过门禁的旁路】，直接写候选、不评测、不签收；
 * .github/workflows/*.yml 没有 schedule，Windows 计划任务只有 04:10 影子漂移巡检。
 *
 * 两条硬纪律：
 *   · 默认 DRY RUN：只打印计划与就绪状态，不执行、不写文件、不碰生产权重。
 *   · fail-fast：任一步不达标立即停，后续步骤不得执行。
 *   · 步骤 6（canary 增量验收）与 7（promote）【永不自动执行】：
 *     离线 AUC 过闸只是入栏资格，上线验收必须是 canary 跑赢对照（见 significance.promotionVerdict）。
 *
 * 用法：
 *   node scripts/retrain_orchestrator.js                     # 计划 + 就绪状态（默认）
 *   node scripts/retrain_orchestrator.js --apply            # 真跑 1~5 步，写 docs/retrain_runs.log
 *   node scripts/retrain_orchestrator.js --canary-result <json>  # 附 incrementality.analyze 产物做上线判定
 *   node scripts/retrain_orchestrator.js --schedule-help    # 打印 schtasks 注册示例（不自动注册）
 */
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');

const ROOT = path.join(__dirname, '..');
const ML_PIPELINE = path.resolve(ROOT, '..', 'ml-pipeline');
const A = {};
for (let i = 2; i < process.argv.length; i++) if (process.argv[i].startsWith('--')) A[process.argv[i].slice(2)] = process.argv[i + 1];
const APPLY = 'apply' in A;
const LOG = path.join(ROOT, 'docs', 'retrain_runs.log');
const OUT_CSV = String(A.out || 'data/reallog_real.csv');
const CANDIDATE = String(A.candidate || path.join(ML_PIPELINE, 'models', 'reallog_finetuned.esmm.json'));
const EVAL_OUT = String(A.eval || 'models/candidates/reallog_daily.eval.json');
const OFFSET = Number(A.offset || 54000);
const LIMIT = Number(A.limit || 6000);

const readJson = p => { try { return JSON.parse(fs.readFileSync(p, 'utf8')); } catch (e) { return null; } };
// 与 baseline_signoff 同源：优先「当前权重 + 当前代码」重算的可比基线，
// 退回冻结的历史声明（后者缺 CI，会让显著性门 fail-closed，不会误放行）。
const baselineEval = () => readJson(path.join(ROOT, 'models', 'baseline_current.eval.json'))
  || readJson(path.join(ROOT, 'models', 'production.eval.json'));
const sig = require('../ml/significance');
const modelGate = require('../ml/model_gate');
const trainingGates = require('../ml/training_gates');
const signoff = require('./baseline_signoff');

const STEPS = [
  { n: 1, name: '导出真实回流（只吃成熟样本）',
    cmd: ['export_reallog.js', '--out', OUT_CSV, '--days', '200', '--ltv-horizon', '7', '--mature-only'],
    why: 'win_at / label_mature / provenance 都在这一步进 CSV；没有成熟过滤，近期负例会污染标签' },
  { n: 2, name: 'warm start 微调（1 epoch）',
    cmd: ['finetune.js', '--real', '--pretrained', 'models/reallog_merged.esmm.json', '--epochs', '1'],
    cwd: ML_PIPELINE,
    why: '不从零训练；provenance 必须显式 --real，否则被引擎守卫拒载' },
  { n: 3, name: '同留出段评测 + bootstrap CI',
    cmd: ['eval_harness.js', '--model', CANDIDATE, '--file', OUT_CSV,
      '--offset', String(OFFSET), '--limit', String(LIMIT), '--json', EVAL_OUT, '--boot', '400'],
    why: 'offset 必须锁死与基线一致，否则 AUC 不可比；CI 是签收门的证据' },
  { n: 4, name: '形状/来源/留出段准入', fn: 'model_gate.admit', why: '拦住旧训练产物顶替线上权重的静默降级' },
  { n: 5, name: '统计显著性', fn: 'significance.checkSignificance', why: '点估计差 0.0011 落在噪声里，区间重叠不得签收' },
  { n: 6, name: 'canary 增量验收（不自动执行）', fn: 'incrementality.analyze',
    why: 'AUC 不是目标函数；须 canary 5% + D7 ROAS/uplift 跑赢对照' },
  { n: 7, name: '候选入栏（不自动执行）', cmd: ['scripts/promote_candidate.js', '--weights', CANDIDATE,
    '--eval', EVAL_OUT, '--name', 'reallog_daily'], why: '只入栏 models/candidates/，不改 production、不签收' },
];

function readiness() {
  const baseEval = baselineEval();
  const candEval = readJson(path.join(ROOT, EVAL_OUT));
  // 2026-11-12：把 P0-1/P1-5/P1-6/P2-7 从「等数据」变成机器可判的开关。
  // 只读 CSV，不连库；门槛不过不阻断打印，但 --apply 会 fail-fast。
  const tg = trainingGates.evaluate(path.join(ROOT, OUT_CSV));
  const gates = {
    ok: tg.ok,
    blocking: tg.blocking,
    capabilities: tg.capabilities.map(g => ({ key: g.key, ok: g.ok, code: g.code, how: g.how })),
    ready_capabilities: tg.ready_capabilities,
    not_ready: tg.not_ready.map(g => g.code),
  };
  const out = {
    training_gates: gates,
    baseline_eval: !!baseEval,
    baseline_has_ci: !!(baseEval && baseEval.metrics && baseEval.metrics.auc_ctr_ci95),
    candidate_weight: fs.existsSync(CANDIDATE),
    candidate_eval: !!candEval,
    candidate_has_ci: !!(candEval && candEval.metrics && candEval.metrics.auc_ctr_ci95),
    ml_pipeline_present: fs.existsSync(ML_PIPELINE),
    csv_present: fs.existsSync(path.join(ROOT, OUT_CSV)),
    significance_gate: null,
    canary: null,
  };
  if (candEval && baseEval) out.significance_gate = sig.checkSignificance(candEval, baseEval);
  if (A['canary-result']) {
    const cr = readJson(path.resolve(A['canary-result']));
    // 与签收门 / promote 共用同一判定（training_gates.canaryGate → significance.promotionVerdict），
    // 不允许三个入口各自写一份「能不能上线」的 IF。
    out.canary = trainingGates.canaryGate(out.significance_gate, cr || {}).verdict;
  }
  return out;
}

function printPlan(r) {
  console.log('=== AppLink 每日重训编排器（默认 DRY RUN，不执行、不写文件）===');
  console.log('基线留出段: offset=' + OFFSET + ' limit=' + LIMIT + '（与 model_gate 一致，禁止改）');
  for (const s of STEPS) {
    const manual = s.n >= 6;
    console.log('\n[' + s.n + '] ' + s.name + (manual ? '  [人工/外部证据，orchestrator 不执行]' : ''));
    console.log('    ' + (s.cmd ? (s.cwd ? '(cwd ml-pipeline) ' : '') + 'node ' + s.cmd.join(' ') : s.fn));
    console.log('    为什么: ' + s.why);
  }
  console.log('\n=== 当前就绪状态 ===');
  for (const [k, v] of Object.entries(r)) {
    if (k === 'training_gates') continue; // 下面单独展开，别糊成一坨 JSON
    if (v && typeof v === 'object') console.log('  ' + k + ' = ' + JSON.stringify(v));
    else console.log('  ' + k + ' = ' + v);
  }
  const g = r.training_gates || {};
  console.log('\n=== 训练门槛（P0-1 / P1-5 / P1-6 / P2-7，fail-closed）===');
  console.log('  训练前置 blocking: ' + (g.ok ? 'PASS（允许训练）' : 'BLOCKED（--apply 会在第 1 步后停）'));
  for (const b of g.blocking || []) {
    console.log('    [' + (b.ok ? 'PASS' : 'BLOCK') + '] ' + b.key + ' ' + b.code + ' — ' + b.detail);
    if (!b.ok) console.log('           怎么办: ' + b.how);
  }
  console.log('  能力开关 ready: ' + ((g.ready_capabilities || []).join(', ') || 'none'));
  for (const c of g.capabilities || []) {
    if (!c.ok) console.log('    NOT_READY ' + c.key + ' (' + c.code + ')：' + c.how);
  }
  console.log('\n下一步:');
  if (!g.ok) console.log('  · 先按上面的「怎么办」修训练前置门槛，否则训练出来的只能标 synthetic-ceiling-bound');
  if (!r.baseline_has_ci || !r.candidate_has_ci) console.log('  · 先跑 node scripts/backfill_auc_ci.js --apply 给 eval 产物补 CI');
  console.log('  · --apply 只跑 1~5 步；步骤 6 需另跑 incrementality.analyze 并用 --canary-result 传入');
  console.log('  · 步骤 7 只有在 promotionVerdict=CANARY_WON 时才允许人工执行');
}

function printScheduleHelp() {
  console.log('Windows 计划任务示例（不自动注册，中文路径必须传相对路径）：');
  console.log('  schtasks /Create /TN "ADX_DailyRetrain" /SC DAILY /ST 03:40 /TR "cmd /c cd /d <bidder根目录> && node scripts/retrain_orchestrator.js --apply"');
  console.log('注意：');
  console.log('  1) 顺序排在 04:10 影子漂移巡检之前；');
  console.log('  2) 先确认 NODE_ENV / DB 凭据可用，导出脚本会读 .env；');
  console.log('  3) 默认不开 --promote：入栏与签收必须人工复核，编排器没有授权。');
  console.log('  4) 第 1 步导出后会重跑 ml/training_gates.js：数据血缘/标签成熟度不过即 fail-fast，绝不带着合成数据训练。');
}

function runApply(r) {
  const log = line => {
    fs.mkdirSync(path.dirname(LOG), { recursive: true });
    fs.appendFileSync(LOG, JSON.stringify(Object.assign({ at: new Date().toISOString() }, line)) + '\n', 'utf8');
  };
  for (const s of STEPS.slice(0, 5)) {
    console.log('\n[RUN ' + s.n + '] ' + s.name);
    if (s.fn === 'model_gate.admit') {
      const g = modelGate.admit(CANDIDATE, { evalPath: path.join(ROOT, EVAL_OUT) });
      log({ step: s.n, kind: 'gate', ok: g.ok, code: g.code, detail: g.detail });
      if (!g.ok) { console.log('  STOP: ' + g.code + ' — ' + g.detail); return 1; }
      console.log('  OK ' + g.detail);
      continue;
    }
    if (s.fn === 'significance.checkSignificance') {
      const base = baselineEval();
      const cand = readJson(path.join(ROOT, EVAL_OUT));
      const g = sig.checkSignificance(cand, base);
      log({ step: s.n, kind: 'significance', ok: g.ok, code: g.code, detail: g.detail });
      if (!g.ok) { console.log('  STOP: ' + g.code + ' — ' + g.detail); return 1; }
      console.log('  OK ' + g.detail);
      continue;
    }
    const rr = spawnSync(process.execPath, s.cmd, {
      cwd: s.cwd || ROOT, encoding: 'utf8', timeout: 600000, windowsHide: true,
    });
    const tail = String((rr.stdout || '') + (rr.stderr || '')).split('\n').slice(-6).join(' | ').slice(0, 500);
    log({ step: s.n, kind: 'cmd', cmd: s.cmd.join(' '), status: rr.status, tail });
    if (rr.status !== 0) { console.log('  STOP: 步骤 ' + s.n + ' 退出码 ' + rr.status + ' — ' + tail); return 1; }
    console.log('  OK  ' + tail);
    // P0-1 / P1-5 / P1-6 / P2-7：导出刚落盘，必须【重新】判定，不能用 readiness() 里的旧快照。
    // blocking（数据血缘 + 标签成熟度）不过就停在第 1 步，绝不让合成/未成熟样本进 warm start。
    if (s.n === 1) {
      const tg = trainingGates.evaluate(path.join(ROOT, OUT_CSV));
      const failed = tg.blocking.filter(g => !g.ok);
      log({ step: 1, kind: 'training_gates', ok: tg.ok,
        blocking: tg.blocking.map(g => ({ key: g.key, ok: g.ok, code: g.code })),
        not_ready: tg.not_ready.map(g => g.code) });
      if (!tg.ok) {
        console.log('  STOP: TRAINING_GATES_BLOCKED — ' + failed.map(g => g.code + '（' + g.how + '）').join(' | '));
        return 1;
      }
      console.log('  训练前置门槛全过；能力开关 ready=[' + (tg.ready_capabilities.join(',') || 'none') + ']'
        + ' not_ready=[' + (tg.not_ready.map(g => g.key).join(',') || 'none') + ']（不达标的能力保持关闭，不偷偷降档）');
    }
  }
  const sg = signoff.significanceOfBestCandidate();
  console.log('\n[签收检查] ' + JSON.stringify(sg));
  console.log('步骤 6/7 未执行：需要 canary 增量证据（--canary-result）与人工复核。');
  return 0;
}

if ('schedule-help' in A) printScheduleHelp();
else {
  const r = readiness();
  printPlan(r);
  if (r.canary) console.log('\n[上线判定] ' + JSON.stringify(r.canary));
  if (APPLY) process.exitCode = runApply(r);
}
