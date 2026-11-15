#!/usr/bin/env node
'use strict';
/**
 * verify_release_gates.js —— CORE 护栏：放行前置需求 R1–R6 的可执行验收
 * ---------------------------------------------------------------------------
 * 纯本地只读：不写 config、不打 8080、不需要 DB / admin 凭据。
 * 唯一「真跑」是用 mock pool 拦截 ml_readiness.build() 的 SQL 文本，以及用临时文件
 * 构造四种不合格候选权重；都跑完即清理，不碰生产数据。
 * 对应需求与验收编号见 docs/release-gates-requirements-2026-11-08.md。
 */
const fs = require('fs');
const path = require('path');
const os = require('os');
const { spawnSync } = require('child_process');
const ROOT = path.join(__dirname, '..');
let P = 0, F = 0;
function ok(name, cond, detail) {
  if (cond) { P++; console.log('PASS ' + name); }
  else { F++; console.log('FAIL ' + name + (detail ? ' — ' + detail : '')); }
}
const read = rel => fs.readFileSync(path.join(ROOT, rel), 'utf8');

(async () => {
  const gate = require('../release_gate');
  const { BASELINE, checks } = require('../model_baseline');
  const signoff = require('./baseline_signoff');
  const readiness = require('../ml_readiness');

  // ── A1–A4  R1 运行时签收闸门 ───────────────────────────────────────────
  const names = Object.keys(gate.CAP_OF);
  ok('A1_all_gates_closed_before_signoff',
    names.length === 4 && names.every(n => gate.allow(n) === false),
    JSON.stringify(names.map(n => n + '=' + gate.allow(n))));
  const st = gate.state();
  ok('A1_reason_is_not_signed_off', names.every(n => st.gates[n].reason === 'NOT_SIGNED_OFF_IN_BASELINE'));
  ok('A1_state_has_baseline_id', st.baseline_id === BASELINE.id && st.production_ready === false);
  const bk = read('bid_kernel.js');
  ok('A2_gate_at_consumption_point',
    /np\.pctr != null && np\.pcvr != null && releaseGate\.allow\('neural_bidding'\)/.test(bk));
  ok('A2_predict_semantics_unchanged', /if \(!enabled\) return rawTrace\(/.test(read('ml/neural_bridge.js')),
    '闸门必须放在消费点，否则会截断 raw 样本流导致校准死锁');
  const mlIdx = read('ml/index.js');
  ok('A3_snapshot_bidding_includes_gate', /bidding:.*releaseGate\.allow\('neural_bidding'\)/.test(mlIdx));
  ok('A3_snapshot_exposes_gate_state', /release_gate: releaseGate\.state\(\)/.test(mlIdx));
  const parsed = gate.parseOverride({ neural_bidding: true, ecpm_prime: false, nonsense: false });
  ok('A4_override_true_never_widens',
    parsed.tightened.length === 1 && parsed.tightened[0] === 'ecpm_prime'
    && parsed.ignored.length === 1 && parsed.errors.length === 1, JSON.stringify(parsed));

  // A3 关键反证：把两条神经校准器「假装拟合成功」，bidding 仍必须为 false。
  // 这正是「NEURAL_ENGINE=1 + refitCalibration 自动拟合 → 悄悄切正赛」风险的直接验证。
  process.env.NEURAL_ENGINE = '1';
  delete require.cache[require.resolve('../ml/neural_bridge')];
  delete require.cache[require.resolve('../ml')];
  const calibration = require('../ml/calibration');
  const mlLive = require('../ml');
  const _origHas = calibration.has;
  calibration.has = id => (id === 'neural:ctr' || id === 'neural:cvr') ? true : _origHas(id);
  try {
    const snap = mlLive.snapshot();
    ok('A3_no_auto_promotion_even_when_calibrators_ready',
      snap.neural.bidding === false && snap.neural.bidding_gate.cal_neural_ctr === true
      && snap.neural.bidding_gate.cal_neural_cvr === true
      && snap.neural.bidding_gate.baseline_signoff === false,
      JSON.stringify(snap.neural.bidding_gate));
  } finally {
    calibration.has = _origHas;
    delete process.env.NEURAL_ENGINE;
  }

  // ── A5–A8  R2 四项开关联锁 ─────────────────────────────────────────────
  const de = read('delivery_engine.js'), ca = read('category_affinity.js');
  const moSrc = read('ml/multi_objective.js'), ops = read('routes_engine_ops.js');
  const profiles = read('deploy/env_profiles.js');
  ok('A5_ecpm_prime_interlocked', /rank:.*ECPM_PRIME_RANK.*releaseGate\.allow\('ecpm_prime'\)/.test(de));
  ok('A6_cat_affinity_interlocked', /const APPLY = .*CAT_AFFINITY_APPLY.*releaseGate\.allow\('cat_affinity'\)/.test(ca));
  ok('A7_pltv_interlocked', /releaseGate\.allow\('pltv'\)/.test(moSrc) && /const m = \(m0 === 'apply'/.test(moSrc));
  ok('A8_env_profiles_still_shadow',
    (profiles.match(/ECPM_PRIME_RANK: '0'/g) || []).length >= 3 && !/CAT_AFFINITY_APPLY: '1'/.test(profiles));
  ok('A8_snapshot_exposes_drift_and_gates', /channel_drift/.test(ops) && /release_gate: gateState/.test(ops));

  // 真跑：env 明确想开，未签收也必须仍然关闭
  process.env.ECPM_PRIME_RANK = '1';
  process.env.CAT_AFFINITY_APPLY = '1';
  delete require.cache[require.resolve('../delivery_engine')];
  delete require.cache[require.resolve('../category_affinity')];
  const deLive = require('../delivery_engine'), caLive = require('../category_affinity');
  ok('A5_live_rank_false_when_env_1', deLive.ON.rank === false);
  ok('A6_live_apply_false_when_env_1',
    caLive.isApply() === false && caLive.affinityOf(new Set(['short_drama']), 'tools') === 1);
  delete process.env.ECPM_PRIME_RANK;
  delete process.env.CAT_AFFINITY_APPLY;

  // 真跑：强制 LTV_PRIOR=apply 且有可用产物，未签收仍只留 shadow
  const ltvPrior = require('../ml/ltv_prior');
  const mo = require('../ml/multi_objective');
  const oldMode = ltvPrior.mode, oldCold = ltvPrior.coldStartValue;
  ltvPrior.mode = () => 'apply';
  ltvPrior.coldStartValue = () => ({ appliable: true, micros: 1000000, provenance: 'real-db-reallog' });
  const pred = { pctcvr: 0.01, pltv_micros: 0, n: { val: 0 } };
  try { mo.applyLtvPrior(pred, {}); } catch (e) { /* 断言交由下方结果判定 */ }
  ltvPrior.mode = oldMode;
  ltvPrior.coldStartValue = oldCold;
  ok('A7_live_pltv_stays_shadow',
    !pred.pltvPrior && !!pred.pltvShadow && pred.pltvShadow.mode === 'shadow',
    JSON.stringify(pred.pltvShadow || {}));

  // ── A9–A11  R3 可信样本（2026-11-08 数据复核后收紧为单一 SSOT） ──────────
  const rd = read('ml_readiness.js'), fstore = read('ml/feature_store.js');
  const caSrc = read('category_affinity.js');
  const ts = require('../trusted_sample');
  ok('A9_trusted_predicate_ssot_excludes_test_subjects',
    /account_class='test'/.test(ts.WIN_FILTER) && /demo\.%/.test(ts.WIN_FILTER)
    && /127\.0\.0\.1:8080/.test(ts.WIN_FILTER) && ts.EXCLUDES.length >= 6
    && /自营闭环/.test(ts.NOTE));
  ok('A9_no_scattered_predicate',
    !/COALESCE\(w\.is_test,\s*0\)\s*=\s*0/.test(rd + fstore + caSrc)
    && /const TRUSTED_WIN = trustedSample\.WIN_FILTER/.test(rd));
  ok('A9_all_three_sql_consumers_use_ssot',
    (rd.match(/\$\{TRUSTED_WIN\}/g) || []).length === 2
    && /\$\{WIN_FILTER\}/.test(fstore) && /\$\{WIN_FILTER\}/.test(caSrc));
  ok('A9_v5_sql_uses_predicate', /feature_version = 'v5'[\s\S]{0,240}\$\{TRUSTED_WIN\}/.test(rd));
  ok('A9_focus_conv_sql_uses_predicate', /conv_log v[\s\S]{0,340}\$\{TRUSTED_WIN\}/.test(rd));
  ok('A9_neural_pairs_uses_predicate',
    /async function neuralPairs[\s\S]{0,900}\$\{WIN_FILTER\}/.test(fstore)
    && /featureStore\.neuralPairs\(\)/.test(rd));
  ok('A9_cat_affinity_uses_predicate',
    /JOIN bid_req_log r[\s\S]{0,700}\$\{WIN_FILTER\}/.test(caSrc));
  ok('A11_gates_have_source_and_excludes', readiness.GATES.length === 5
    && readiness.GATES.every(g => g.source && g.excludes && g.sample_note === ts.NOTE
      && !/合成样本可用/.test(g.excludes)));

  // mock pool 真跑 build()，拦截 SQL 文本，证明谓词真的进了查询而不只是写在常量里
  const seen = [];
  readiness.attachPool({ query: async sql => { seen.push(String(sql)); return [[{ n: 0 }]]; } });
  try { await readiness.snapshot(true); } catch (e) { /* fail-soft，SQL 已被捕获 */ }
  ok('A10_sql_text_carries_predicate',
    seen.some(s => s.includes("account_class='test'") && s.includes('demo.%'))
    && seen.some(s => s.includes("feature_version = 'v5'") && s.includes('JOIN bid_win_log')),
    'captured ' + seen.length + ' SQL');
  const snapRd = await readiness.snapshot();
  ok('A11_sample_policy_exposed_in_snapshot',
    /sample_policy: \{/.test(rd) && /excludes: trustedSample\.EXCLUDES/.test(rd)
    && !!(snapRd.sample_policy && snapRd.sample_policy.excludes.length >= 6));

  // 真跑 category_affinity.refresh()：只 require 常量而 SQL 没用 = 看着改了其实没改
  delete require.cache[require.resolve('../category_affinity')];
  const caAudit = require('../category_affinity');
  const seenAff = [];
  caAudit.attachPool({ query: async sql => { seenAff.push(String(sql)); return [[]]; } });
  try { await caAudit.refresh(true); } catch (e) { /* fail-soft */ }
  ok('A10_cat_affinity_sql_carries_predicate',
    seenAff.some(s => s.includes("account_class='test'") && s.includes('demo.%')),
    'captured ' + seenAff.length + ' SQL');

  // ── A12–A14  R4 候选模型门禁 ───────────────────────────────────────────
  const prod = JSON.parse(read('models/production.esmm.json'));
  const evalProd = JSON.parse(read('models/production.eval.json'));
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'applink-cand-'));
  const writeJ = (p, o) => { fs.writeFileSync(p, JSON.stringify(o)); return p; };
  // 2026-11-12：model_gate 收紧后，候选的 eval 必须声明 data_provenance（只有生产基线自己
  // 容忍历史产物）。夹具要显式声明为真实回流，否则会被来源闸先拦住，测不到形状/AUC 分支。
  const evalGood = writeJ(path.join(tmp, 'good.eval.json'), {
    data_provenance: 'real-db-reallog',
    pass: true, metrics: {
      auc_ctr: evalProd.metrics.auc_ctr + 0.001, auc_cvr: evalProd.metrics.auc_cvr + 0.001,
      ece_ctr_calibrated: 0.02,
    },
  });
  const shapeBad = writeJ(path.join(tmp, 'a.json'),
    Object.assign({}, prod, { spec: Object.assign({}, prod.spec, { nDense: 19 }) }));
  const synth = writeJ(path.join(tmp, 'd.json'),
    Object.assign({}, prod, { spec: Object.assign({}, prod.spec, { provenance: 'synthetic' }) }));
  const evalBad = writeJ(path.join(tmp, 'bad.eval.json'), {
    pass: true, metrics: { auc_ctr: 0.60, auc_cvr: 0.50, ece_ctr_calibrated: 0.02 },
  });
  ok('A12_shape_mismatch_rejected', signoff.checkCandidate(shapeBad, evalGood).verdict === 'REJECT');
  ok('A12_no_eval_rejected', signoff.checkCandidate(writeJ(path.join(tmp, 'b.json'), prod), path.join(tmp, 'missing.eval.json')).verdict === 'REJECT');
  ok('A12_low_auc_rejected', signoff.checkCandidate(writeJ(path.join(tmp, 'c.json'), prod), evalBad).verdict === 'REJECT');
  ok('A12_synthetic_rejected', signoff.checkCandidate(synth, evalGood).verdict === 'REJECT');
  ok('A12_aligned_candidate_accepted', signoff.checkCandidate(writeJ(path.join(tmp, 'ok.json'), prod), evalGood).verdict === 'ACCEPT');
  ok('A13_no_smoke_or_candidate_in_profiles', !/candidates\/|reallog_v3_smoke/.test(profiles));
  const cands = signoff.listCandidates();
  ok('A14_no_candidate_is_not_a_failure', Array.isArray(cands)
    && (cands.length === 0 || cands.every(c => c.verdict !== 'UNKNOWN')),
    'NO_CANDIDATE 是未就绪，不是错误；当前候选数 ' + cands.length);
  fs.rmSync(tmp, { recursive: true, force: true });

  // ── A18–A21  R4b 运行期准入闸门（ml/model_gate.js）────────────────────────
  // A12–A14 守的是「候选 → 生产」这条路；但 NEURAL_MODEL 可以在启动时直接指向任意文件，
  // 完完全全绕开 models/candidates/。2026-11-09 实测：把 ml-pipeline 的 finetune 产物
  // （3 稠密 + 4 稀疏）挂上 NEURAL_MODEL，provenance 是 real-db-reallog、白名单痛快放行、
  // /api/ml/snapshot 显示 healthy=true，而 AUC(CTR)=0.5065（随机）、LogLoss 1.6166、ECE 0.3908。
  // 闸门就装在 tryInit 里，负责拦住这次绕行。
  const modelGate = require('../ml/model_gate');
  const prodW = path.join(ROOT, 'models/production.esmm.json');
  const prodE = path.join(ROOT, 'models/production.eval.json');
  const prodAdm = modelGate.admit(prodW);
  ok('A18_production_weight_passes_runtime_gate', prodAdm.ok === true,
    prodAdm.code + ' — ' + prodAdm.detail);

  const tmp2 = fs.mkdtempSync(path.join(os.tmpdir(), 'applink-gate-'));
  const finetune = path.join(ROOT, '..', 'ml-pipeline', 'models', 'reallog_finetuned.esmm.json');
  const badWeight = fs.existsSync(finetune) ? finetune
    : writeJ(path.join(tmp2, 'legacy.esmm.json'), Object.assign({}, prod, {
      spec: Object.assign({}, prod.spec, {
        nDense: 3, nSparse: 4, denseCols: ['bid', 'hour', 'crowd'],
        fields: ['industry', 'goal', 'channel', 'creative'],
      }),
    }));
  const badAdm = modelGate.admit(badWeight);
  ok('A19_stale_shape_rejected_by_runtime_gate',
    badAdm.ok === false && badAdm.code === 'SHAPE_MISMATCH_nDense',
    badAdm.code + ' — ' + badAdm.detail + '（来源: ' + (fs.existsSync(finetune) ? '真实 finetune 产物' : '构造的旧形状权重') + '）');
  // 闸门与 CI 门禁同源：同一份权重两边判决必须一致，否则「CI 绿、运行期拒」无从定位。
  ok('A20_gate_and_ci_candidate_agree',
    signoff.checkCandidate(badWeight, null).reason === badAdm.code
    && signoff.checkCandidate(prodW, prodE).verdict === 'ACCEPT',
    'ci=' + signoff.checkCandidate(badWeight, null).reason + ' runtime=' + badAdm.code);
  // 真跑：被拒的权重在运行期【既不出价也不留痕】，且拒绝码可见（不是笼统的 UNHEALTHY）。
  // 子进程隔离，避免把本进程里已 require 的 neural_bridge 缓存搅乱。
  const childSrc = [
    "const nb = require('./ml/neural_bridge');",
    'nb.init();',
    "const p = nb.predict({ app_category: 'gaming', goal_type: 'CPA', target_cpm_micros: 25000000 },",
    "  { base: 25000000, format: 'interstitial', hour: 14 });",
    'process.stdout.write(JSON.stringify({ healthy: nb.isHealthy(), admitted: nb.isAdmitted(),',
    '  pctr: p.pctr, raw: p.raw_ctr, reason: nb.lastReason(), code: (nb.gate() || {}).code }));',
  ].join('\n');
  const child = spawnSync(process.execPath, ['-e', childSrc], {
    cwd: ROOT,
    env: Object.assign({}, process.env, { NEURAL_MODEL: badWeight, NEURAL_ENGINE: '1' }),
    encoding: 'utf8', timeout: 60000, windowsHide: true,
  });
  let childRes = null;
  try { childRes = JSON.parse(String(child.stdout || '').trim() || 'null'); } catch (e) { childRes = null; }
  ok('A21_rejected_model_is_fail_closed_at_runtime',
    !!childRes && childRes.healthy === false && childRes.admitted === false
    && childRes.pctr === null && childRes.raw === null
    && /^GATE_/.test(String(childRes.reason)) && childRes.code === 'SHAPE_MISMATCH_nDense',
    JSON.stringify(childRes || String(child.stderr || '').slice(-160)));
  // 评估产物本身的三条闸：形状/来源都对、只换评估文件，验证不会"一律拒绝"。
  // 权重内容与生产基线完全相同（copy），所以下面三条只会撞上评估相关分支。
  const sameW = path.join(tmp2, 'same.esmm.json');
  fs.copyFileSync(prodW, sameW);
  const sameEp = path.join(tmp2, 'same.eval.json');
  // 2026-11-12：这份夹具是「候选权重」的 eval（sameW 在 tmp），必须声明 data_provenance；
  // 生产基线自己才容忍历史产物。否则 A22~A24 全被来源闸先拦住，测不到原本要测的分支。
  const baseEv = Object.assign({ data_provenance: 'real-db-reallog' },
    JSON.parse(read('models/production.eval.json')));
  // 换了权重却沿用旧评估：指标是上一份模型的，AUC 好看但与这段权重无关。
  writeJ(sameEp, Object.assign({}, baseEv, { model: 'models/production.esmm.json' }));
  ok('A22_stale_eval_artifact_rejected',
    modelGate.admit(sameW).code === 'EVAL_STALE_MODEL', modelGate.admit(sameW).detail);
  // 用训练段自评（offset=0）：留出集混入训练行，AUC 必然虚高，与基线不可比。
  writeJ(sameEp, Object.assign({}, baseEv, { model: sameW, offset: 0 }));
  ok('A23_train_split_self_eval_rejected',
    modelGate.admit(sameW).code === 'EVAL_SPLIT_MISMATCH', modelGate.admit(sameW).detail);
  // 正例对照：上面三条全对时必须放行，否则闸门退化成"一律拒绝"也就没人看拒绝码了。
  writeJ(sameEp, Object.assign({}, baseEv, { model: sameW }));
  ok('A24_aligned_weight_accepted_as_positive_control',
    modelGate.admit(sameW).ok === true, modelGate.admit(sameW).code + ' — ' + modelGate.admit(sameW).detail);
  fs.rmSync(tmp2, { recursive: true, force: true });

  // ── A15–A17  R5 签收 / 演进 / 回滚 ─────────────────────────────────────
  const blocked = signoff.checkGate('neural_bidding',
    { gates_ok: false, baseline_ok: checks(true).ok, candidate_ok: false, drift_ok: true });
  ok('A15_check_fails_when_gates_not_ready', blocked.ok === false && blocked.failures.length > 0,
    JSON.stringify(blocked.failures));
  const allGood = signoff.checkGate('neural_bidding',
    { gates_ok: true, baseline_ok: true, candidate_ok: true, drift_ok: true });
  ok('A15_check_still_fails_before_code_signoff',
    allGood.ok === false && allGood.failures.some(f => /未签收/.test(f)),
    '门槛达标也必须先改基线源码，不能靠数据自动放行');
  ok('A16_rollback_merge_only_tightens',
    signoff.mergeOverride({}, 'neural_bidding', false).neural_bidding === false
    && signoff.mergeOverride({}, 'neural_bidding', true).neural_bidding === undefined);
  ok('A17_record_refuses_when_not_signed', signoff.canRecord('neural_bidding') === false);
  ok('A17_history_has_rejected_baseline', Array.isArray(BASELINE.history)
    && BASELINE.history.some(h => h.verdict === 'rejected') && BASELINE.supersedes === 'applink-prod-0');

  // ── M1–M5  基线被推翻后的五条机制：逐条变成机器可校验断言 ───────────────
  const bc = checks(true).checks;
  ok('M1_history_chain_intact',
    bc.some(c => c.key === 'history_chain_intact' && c.ok)
    && BASELINE.history[BASELINE.history.length - 1].id === BASELINE.id
    && BASELINE.supersedes === 'applink-prod-0');
  const pl = signoff.plan('neural_bidding');
  ok('M2_plan_covers_all_five_governance_steps',
    pl.length >= 8
    && /capabilities/.test(pl[0]) && /blockers/.test(pl[1])
    && /production_ready/.test(pl[2]) && /history/.test(pl[3])
    && /eval\.json/.test(pl[4])
    && /verify_model_baseline\.js/.test(pl[5])
    && /start_stack\.ps1/.test(pl[6]) && /--record/.test(pl[7]),
    JSON.stringify(pl));
  ok('M2_check_fails_closed_without_runtime_snapshot',
    signoff.checkGate('neural_bidding', {}).ok === false
    && signoff.checkGate('neural_bidding', {}).failures.length >= 4);
  ok('M2_record_requires_restarted_runtime_evidence',
    signoff.runtimeEvidenceOk({}) === false
    && signoff.runtimeEvidenceOk({ snapshot_ok: true, runtime_gate_allowed: true,
      baseline_id_matches: true, drift_ok: true }) === true
    && signoff.runtimeEvidenceOk({ snapshot_ok: true, runtime_gate_allowed: false,
      baseline_id_matches: true, drift_ok: true }) === false);
  ok('M2_cli_record_passes_runtime_ctx',
    /record\(name, by, ev, await runtimeCtx\(name\)\)/.test(read('scripts/baseline_signoff.js')));
  ok('M3_only_one_capability_signed_at_a_time',
    Object.values(signoff.GATE_CAP)
      .filter(k => (BASELINE.capabilities.find(c => c.key === k) || {}).state === 'active').length <= 1);
  ok('M3_production_ready_requires_empty_blockers',
    bc.some(c => c.key === 'production_ready_requires_empty_blockers' && c.ok));
  const nonNeural = signoff.checkGate('ecpm_prime',
    { gates_ok: true, baseline_ok: true, candidate_ok: false, drift_ok: true });
  ok('M3_non_neural_gate_does_not_require_candidate',
    nonNeural.ok === false && nonNeural.failures.length === 1 && /未签收/.test(nonNeural.failures[0]),
    JSON.stringify(nonNeural.failures));
  // 机制④：秒级回滚 + 只能收紧；这里反证「删掉 override 后残留旧错误」不会让运维误判还在收紧。
  const fsMod = require('fs');
  const _origRead = fsMod.readFileSync;
  let staleOk = false, errBefore = null, errAfter = 'unset';
  try {
    fsMod.readFileSync = function (p) {
      if (String(p) === gate.OVERRIDE_FILE) { const e = new Error('EACCES stub'); e.code = 'EACCES'; throw e; }
      return _origRead.apply(this, arguments);
    };
    gate.reload(); errBefore = gate.state().last_error;
    fsMod.readFileSync = function (p) {
      if (String(p) === gate.OVERRIDE_FILE) { const e = new Error('ENOENT stub'); e.code = 'ENOENT'; throw e; }
      return _origRead.apply(this, arguments);
    };
    gate.reload(); errAfter = gate.state().last_error;
    staleOk = !!errBefore && errAfter === null;
  } finally { fsMod.readFileSync = _origRead; gate.reload(); }
  ok('M4_stale_override_error_cleared_when_file_removed', staleOk,
    JSON.stringify({ errBefore, errAfter }));
  ok('M4_rollback_only_tightens',
    signoff.mergeOverride({}, 'neural_bidding', false).neural_bidding === false
    && signoff.mergeOverride({}, 'neural_bidding', true).neural_bidding === undefined);
  const reg = read('scripts/run_regression.js');
  ok('M5_release_wording_separates_code_from_production',
    /可以发布代码/.test(reg) && /readiness\.production_ready/.test(reg));
  ok('M5_free_tool_data_not_external_increment',
    /自营闭环/.test(ts.NOTE) && /不等于/.test(ts.NOTE) && /聚焦簇/.test(ts.NOTE));
  ok('M5_cross_product_axis_declared',
    /product_key × advertiser/.test(ts.PRODUCT_NOTE)
    && /publisher 是域名级主体/.test(ts.PRODUCT_NOTE)
    && /product_axis: trustedSample\.PRODUCT_NOTE/.test(rd));
  ok('M5_audit_checks_platform_issued_units',
    /api\/publisher\/boot/.test(read('scripts/audit_free_product_data.js'))
    && /hardcoded/.test(read('scripts/audit_free_product_data.js')));
  ok('M5_sample_policy_visible_in_readiness_snapshot', /sample_policy/.test(rd));

  // ── R6 护栏自洽 ───────────────────────────────────────────────────────
  ok('R6_baseline_checks_green', checks(true).ok);
  // 2026-11-08 第三轮：签收闸门已实现，「没有闸门」这条 blocker 已删除；
  // 剩余 blocker 是真实的能力/门槛缺口，仍必须让 production_ready 保持 false。
  ok('R6_production_ready_false', BASELINE.production_ready === false && BASELINE.blockers.length >= 5);
  ok('R6_no_stale_gate_blocker',
    !BASELINE.blockers.some(x => /没有签收闸门|没有任何闸门/.test(x)));
  ok('R6_exactly_one_bidding_channel', Object.values(BASELINE.channels).filter(c => c.bidding).length === 1);

  // ── R7 非规模接线验收（2026-11-08）─────────────────────────────────────
  // 只断言「代码/脚本是否接好」，不断言数据门槛达标：后者仍由 gates_ok 负责。
  const cch = read('cache.js'), rd2 = read('ml_readiness.js');
  ok('R7_shadow_counter_is_shared',
    /shadowStat/.test(cch) && /shadowStatQuery/.test(cch) && /shadowStatQuery/.test(rd2)
      && !/单 worker 内存计数，评估期别重启/.test(rd2));
  ok('R7_shadow_counter_no_double_count',
    /本进程尚未刷盘的缓冲/.test(cch) && /刻意不读 M\.counters/.test(cch)
      && /scope = 'memory_only'|scope = "memory_only"/.test(cch));
  const producerSrc = read('scripts/promote_candidate.js');
  ok('R7_candidate_producer_guarded',
    /checkCandidate\(wp, ep\)/.test(producerSrc) && /copyFileSync/.test(producerSrc)
      && /DRY RUN/.test(producerSrc) && /候选不得指向当前 production 权重/.test(producerSrc)
      && !/writeFileSync/.test(producerSrc));
  const backfill = read('scripts/backfill_conv_product_key.js');
  ok('R7_product_key_backfill_is_precise_and_idempotent',
    /UPDATE conv_log c JOIN/.test(backfill) && /COALESCE\(c\.product_key,''\) = ''/.test(backfill)
      && /APPLY=1/.test(backfill) && /w\.imp_id = c\.imp_id/.test(backfill));
  ok('R7_reallog_joins_revenue_event_without_double_count',
    /user_revenue_event/.test(read('export_reallog.js'))
      && /if \(revByImp\.has\(r\.imp_id\)\) continue/.test(read('export_reallog.js'))
      && !/只有 subject_hash、没有 imp_id/.test(read('export_reallog.js')));
  ok('R7_sdk_collect_stays_observation_only',
    /conversion_note/.test(read('routes_sdk_collect.js'))
      && !/INSERT INTO conv_log/.test(read('routes_sdk_collect.js')));
  ok('R7_no_stale_unwired_blocker',
    !BASELINE.blockers.some(x => /未进入任何在线模型输入/.test(x))
      && BASELINE.capabilities.some(c => c.key === 'v5_online_wiring' && c.state === 'wired_gated'));
  ok('R7_production_ready_still_false', BASELINE.production_ready === false && checks(true).ok);

  console.log('\n结果: ' + P + ' PASS / ' + F + ' FAIL');
  process.exit(F ? 1 : 0);
})().catch(e => { console.error('FATAL', e); process.exit(1); });
