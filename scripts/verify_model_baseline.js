#!/usr/bin/env node
'use strict';
/**
 * verify_model_baseline.js —— CORE 护栏：生产基线（双通道且恰好一个出价）+ 竞价核心去人工先验
 * ---------------------------------------------------------------------------
 * 拦两件事：① 有人把 v3/v4/v5/v6 当成"可切换的模型"再接一套未登记的权重，
 *           或把只留痕的通道写成"已出价"、把恒 false 的投产判定改成自动放行；
 *           ② 有人把没有数据依据的人工乘子重新塞回在线出价/排序。
 * 纯本地只读，不依赖 8080 / DB / 管理员凭据。
 */
const path = require('path');
const fs = require('fs');
const ROOT = path.join(__dirname, '..');
let P = 0, F = 0;
function ok(name, cond, detail) {
  if (cond) { P++; console.log('PASS ' + name); }
  else { F++; console.log('FAIL ' + name + (detail ? ' — ' + detail : '')); }
}
const read = rel => fs.readFileSync(path.join(ROOT, rel), 'utf8');

// ── 1. 双通道基线（不是"一个模型"） ──────────────────────────────────────
const base = require('../model_baseline');
const chk = base.checks(true);
ok('baseline_checks_all_green', chk.ok, JSON.stringify(chk.checks.filter(c => !c.ok)));
const B = base.BASELINE;
ok('baseline_has_two_channels', Object.keys(B.channels).length === 2 && !!B.channels.lr && !!B.channels.neural_v2);
ok('exactly_one_bidding_channel',
  Object.values(B.channels).filter(c => c.bidding).length === 1 && B.channels.lr.bidding === true);
ok('neural_channel_is_shadow_only',
  B.channels.neural_v2.bidding === false && B.channels.neural_v2.spec.nDense === 9);
ok('lr_channel_is_v4_29dim', B.channels.lr.feature_schema === 'v4' && B.channels.lr.dim === 29);
// 2026-11-12 收敛：基线 = 一组轴心（不是六个版本），候选必须三项都对上。
ok('baseline_is_single_id_with_three_axes',
  B.id === 'applink-prod-1' && !!B.axes
  && B.axes.feature_schema && B.axes.neural_spec && B.axes.data_batch);
ok('axes_consistent_with_channels',
  B.axes.feature_schema.version === B.channels.lr.feature_schema
  && B.axes.feature_schema.dim === B.channels.lr.dim
  && B.axes.neural_spec.version === 'v2'
  && B.axes.neural_spec.nDense === B.channels.neural_v2.spec.nDense
  && /不是模型/.test(B.axes.data_batch.role));
ok('v3_is_retired_not_wired', B.capabilities.some(c => c.key === 'v3_train_19dense' && c.state === 'retired'));
ok('v5_acceptance_criterion_defined', B.capabilities.some(c => c.key === 'v5_acceptance_criterion'));
ok('candidate_tagged_ceiling_bound', B.capabilities.some(c => c.key === 'candidate_pipeline' && /synthetic-ceiling-bound/.test(c.detail)));
ok('v6_not_a_model_file', !fs.existsSync(path.join(ROOT, 'models', 'v6.esmm.json')) && /不是模型/.test(B.axes.data_batch.role));
const fsm = require('../ml/feature_store');
ok('lr_feature_matches_runtime',
  fsm.FEATURE_VERSION === B.channels.lr.feature_schema && fsm.DIM === B.channels.lr.dim);
const ev = JSON.parse(read('models/production.eval.json'));
ok('eval_points_to_neural_channel', ev.model === B.channels.neural_v2.model);
ok('baseline_eval_gates_pass', ev.pass === true);
ok('baseline_eval_has_baseline_id', ev.baseline_id === B.id);
// 优势收拢清单必须如实：拦住"把留痕改成生效来冒充就绪"
ok('capabilities_declare_unwired',
  ['not_wired', 'computed_but_ignored', 'shadow_only'].every(s => B.capabilities.some(c => c.state === s)));
ok('ai_signals_declared_ignored',
  B.capabilities.some(c => c.key === 'ai_signals_buildRow' && c.state === 'computed_but_ignored'));
ok('v6_declared_evaluation_only',
  B.capabilities.some(c => c.key === 'v6_eval' && c.state === 'evaluation_only'));
ok('production_ready_is_false_with_blockers',
  B.production_ready === false && B.blockers.length >= 4);
ok('no_v6_weight_file', !fs.existsSync(path.join(ROOT, 'models/v6.esmm.json')));

// ── 2. 竞价核心：人工先验已移除 ────────────────────────────────────────────
const bk = read('bid_kernel.js');
ok('no_catEdge_in_sorting', !/\bcatEdge\b/.test(bk));
ok('no_055_fallback_in_sorting', !/__K\.CAT_ADJACENT_MIN/.test(bk));
ok('rank_uses_data_driven_affinity', /Number\(x\.catAffinity\) \|\| 1/.test(bk));
ok('no_categoryBoost_realtime_multiplier', !/rel\.score \+ \(_ai \? aiInteraction\.categoryBoost/.test(bk));
ok('ai_interruption_cost_is_shadow_only', /interruptionCost:\s*0\s*,/.test(bk));
ok('no_await_sql_in_shadow_path', !/await mmpAttrib\(/.test(bk) && !/await landingHealth\.pageQualityFor\(/.test(bk));
ok('ai_features_kept_as_shadow_fields', /aiCategoryBoost:\s*_aiBoost/.test(bk) && /aiInterruptionCost:/.test(bk));
const srv = read('server.js');
ok('catAdjacency_returns_boolean', /return w >= CAT_ADJACENT_MIN \? 1 : 0/.test(srv));
ok('server_injects_catAffinity', /catAffinityOf: require\('\.\/category_affinity'\)\.affinityOf/.test(srv));

// ── 3. 数据驱动亲和度：默认中性，样本门槛显式 ─────────────────────────────
const aff = require('../category_affinity');
ok('cat_affinity_default_off', aff.isApply() === false);
ok('cat_affinity_coldstart_neutral', aff.affinityOf(new Set(['short_drama']), 'entertainment') === 1);
ok('cat_affinity_sample_min_explicit', aff.SAMPLE_MIN === 200 && aff.PRIOR === 20);
ok('cat_affinity_snapshot_has_provenance', /bid_req_log\.cats/.test(aff.snapshot().source || '')
  || aff.snapshot().source === 'none');
ok('cat_affinity_uses_req_log_cats', /JOIN bid_req_log r ON r\.req_id = w\.req_id/.test(read('category_affinity.js')));
ok('cat_affinity_hot_path_has_no_sql', !/pool\.query/.test(read('category_affinity.js').split('function pair(')[1] || ''));

// ── 4. 同步 peek 已导出 ────────────────────────────────────────────────────
ok('mmp_attribPeek_exported', typeof require('../mmp_hub').attribPeek === 'function');
ok('landing_pageQualityPeek_exported', typeof require('../landing_health').pageQualityPeek === 'function');

// ── 5. 现在就能做的三项已落地 ─────────────────────────────────────────────
const ga = read('growth_attrib.js');
ok('dict_episode_unlock_converts', /episode_unlock:\s*\{[^}]*conversion:\s*true/.test(ga));
ok('dict_rewarded_complete_converts', /rewarded_complete:\s*\{[^}]*conversion:\s*true/.test(ga));
ok('dict_return_d1_is_ltv_signal', /return_d1:[\s\S]{0,220}ltv_signal:\s*true/.test(ga));
ok('dict_episode_purchase_has_amount_gate', /episode_purchase:\s*\{[^}]*required:\s*\['value',\s*'currency'\]/.test(ga));
const ed = require('../event_dict');
ok('sdk_dict_episode_unlock_known', ed.isKnown && ed.isKnown('episode_unlock'));
ok('sdk_dict_episode_purchase_known', ed.isKnown && ed.isKnown('episode_purchase'));
const gates = require('../ml_readiness').GATES;
ok('readiness_gates_are_explicit', gates.length === 5 && gates.every(g => g.key && g.need > 0 && g.how));
ok('readiness_reuses_neuralPairs', /featureStore\.neuralPairs\(\)/.test(read('ml_readiness.js')));
const ops = read('routes_engine_ops.js');
ok('snapshot_exposes_readiness', /readiness,\s*channel_drift,\s*cat_affinity: catAffinity\.snapshot\(\)/.test(ops));
ok('ops_mount_attaches_pool', /catAffinity\.attachPool\(pool\)/.test(ops) && /mlReadiness\.attachPool\(pool\)/.test(ops));
ok('ml_snapshot_exposes_baseline', /require\('\.\.\/model_baseline'\)\.checks\(\)/.test(read('ml/index.js')));
const dash = read('public/dashboard.html');
ok('dashboard_renders_gates', /function loadGates\(/.test(dash) && /id="gateBoard"/.test(dash));

// ── 6. 运行时真值不得是假真值 / 投产判定不得被改成自动放行 ────────────────
const mlIdx = read('ml/index.js'), nb = read('ml/neural_bridge.js'), rdSrc = read('ml_readiness.js');
ok('neural_bidding_matches_predict_gate',
  /bidding:.*isEnabled\(\).*cal\.has\('neural:ctr'\).*cal\.has\('neural:cvr'\)/.test(mlIdx)
  && /if \(!enabled\) return rawTrace\(/.test(nb)
  && /calibration\.has\('neural:ctr'\) && calibration\.has\('neural:cvr'\)/.test(nb));
ok('readiness_requires_baseline_signoff',
  /production_ready:\s*base\.baseline\.production_ready\s*&&\s*gates\.every\(g => g\.ok\)/.test(rdSrc)
  && /requires_baseline_signoff:\s*!base\.baseline\.production_ready/.test(rdSrc));
ok('no_single_model_wording',
  !/在线只有一条基线|唯一基线 \+ |唯一基线与/.test(mlIdx + read('routes_engine_ops.js') + read('scripts/run_regression.js')));
ok('snapshot_detects_channel_drift',
  /runtime_neural_bidding/.test(ops) && /declaredBidding\.indexOf\('neural_v2'\)/.test(ops));
ok('neural_bidding_gate_explained', /bidding_gate/.test(mlIdx) && /last_reason_note/.test(mlIdx));
// 2026-11-08：签收闸门已落地为 release_gate.js 且默认全关，
// 「没有闸门」不再是不就绪理由；blocker 列表只保留真实缺口，不放过时原则。
ok('signoff_gate_implemented_and_closed',
  B.production_ready === false && !B.blockers.some(x => /没有签收闸门|没有任何闸门/.test(x))
  && ['neural_bidding', 'ecpm_prime', 'cat_affinity', 'pltv']
    .every(k => require('../release_gate').allow(k) === false));
ok('dashboard_shows_channel_drift', /channel_drift/.test(dash));

// ── 7. 放行闸门与基线历史（需求 R1/R2/R5） ────────────────────────────────
const rg = require('../release_gate');
ok('release_gate_closed_before_signoff',
  Object.keys(rg.CAP_OF).length === 4 && Object.keys(rg.CAP_OF).every(n => rg.allow(n) === false));
ok('baseline_has_rejection_history',
  Array.isArray(B.history) && B.history.some(h => h.verdict === 'rejected')
  && B.supersedes === 'applink-prod-0');
ok('snapshot_bidding_requires_signoff', /bidding:.*releaseGate\.allow\('neural_bidding'\)/.test(mlIdx));
ok('four_env_switches_interlocked',
  /rank:.*releaseGate\.allow\('ecpm_prime'\)/.test(read('delivery_engine.js'))
  && /const APPLY = .*releaseGate\.allow\('cat_affinity'\)/.test(read('category_affinity.js'))
  && /releaseGate\.allow\('pltv'\)/.test(read('ml/multi_objective.js'))
  && /np\.pctr != null && np\.pcvr != null && releaseGate\.allow\('neural_bidding'\)/.test(bk));
ok('trusted_sample_predicate_present', /const TRUSTED_WIN = trustedSample\.WIN_FILTER/.test(rdSrc));
const tsSrc = read('trusted_sample.js');
const caSrc2 = read('category_affinity.js'), fsSrc = read('ml/feature_store.js');
ok('trusted_sample_ssot_used_by_all_sql_consumers',
  /\$\{TRUSTED_WIN\}/.test(rdSrc) && /\$\{WIN_FILTER\}/.test(caSrc2)
  && /\$\{WIN_FILTER\}/.test(fsSrc)
  && !/COALESCE\(w\.is_test,\s*0\)\s*=\s*0/.test(rdSrc + caSrc2 + fsSrc));
ok('trusted_sample_excludes_pressure_test_subjects',
  /account_class='test'/.test(tsSrc) && /demo\.%/.test(tsSrc) && /自营闭环/.test(tsSrc));
ok('readiness_exposes_sample_policy', /sample_policy: \{/.test(rdSrc));
ok('release_gate_exposed_in_snapshot', /release_gate: gateState/.test(ops));
ok('baseline_history_chain_intact', chk.checks.some(c => c.key === 'history_chain_intact' && c.ok));
ok('production_ready_requires_empty_blockers',
  chk.checks.some(c => c.key === 'production_ready_requires_empty_blockers' && c.ok));
ok('release_gate_clears_stale_override_error',
  /e\.code === 'ENOENT'\) \? null/.test(read('release_gate.js')));

// ── 8. 非规模接线（2026-11-08）：代码侧已备好，但档位与签收闸门仍关 ───────
const fsrc = read('ml/feature_store.js');
ok('v5_switch_defaults_off',
  /const V5_ONLINE = process\.env\.ML_FEATURE_V5_ONLINE === '1'/.test(fsrc)
    && fsm.V5_ONLINE === false && fsm.FEATURE_VERSION === 'v4' && fsm.DIM === 29);
ok('v5_active_features_dim_consistent',
  !!fsm.ACTIVE_FEATURES && fsm.BASE_DIM === 29 && fsm.AI_DIM === 6
    && fsm.DIM === fsm.ACTIVE_FEATURES.reduce((s, f) => s + f.dim, 0));
ok('v5_computeV5_returns_35_in_both_modes', (() => {
  const x = fsm.computeV5({ aiSignals: { session_turn_count: 6, task_completion_depth: 0.9 } });
  return Array.isArray(x) && x.length === fsm.BASE_DIM + fsm.AI_DIM && x.every(Number.isFinite);
})(), 'v5 档位下不得再拼一段变成 41 维');
ok('mlctx_carries_ai_signals', /const mlCtx = \{[\s\S]{0,1800}?aiSignals:/.test(bk));
const moSrc = read('ml/multi_objective.js');
ok('v5_weight_migration_zero_fill',
  /fs\.BASE_DIM \+ fs\.AI_DIM/.test(moSrc) && /new Array\(fs\.DIM\)\.fill\(0\)/.test(moSrc));
ok('registry_version_follows_switch', /version: fs\.FEATURE_VERSION/.test(read('ml/registry.js')));
ok('wiring_does_not_open_any_gate',
  Object.keys(rg.CAP_OF).every(k => rg.allow(k) === false) && B.production_ready === false,
  '接线完成 ≠ 能力签收：四个 gate 与 production_ready 必须仍关/仍 false');

console.log('\n结果: ' + P + ' PASS / ' + F + ' FAIL');
process.exitCode = F ? 1 : 0;
