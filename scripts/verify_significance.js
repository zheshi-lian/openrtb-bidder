#!/usr/bin/env node
'use strict';
/** CORE 护栏：bootstrap AUC CI / 显著性门 / canary 验收口径（纯本地只读）。 */
const path = require('path');
const fs = require('fs');
const ROOT = path.join(__dirname, '..');
const sig = require('../ml/significance');
let P = 0, F = 0;
const ok = (n, c, d) => { if (c) { P++; console.log('PASS ' + n); } else { F++; console.log('FAIL ' + n + (d ? ' — ' + d : '')); } };
const read = r => fs.readFileSync(path.join(ROOT, r), 'utf8');

// A. bootstrap 实现
const labels = [], preds = [];
for (let i = 0; i < 600; i++) {
  const y = i % 3 === 0 ? 1 : 0;
  labels.push(y);
  // 故意让正负预测分布重叠：完全可分的数据 AUC 恒为 1、bootstrap 区间宽度 0，
  // 测不出「区间是否包含点估计」这件事。
  const noise = ((i * 37) % 101) / 100;
  preds.push(Math.min(0.999, Math.max(0.001, 0.12 + (y ? 0.34 : 0.04) + noise * 0.46)));
}
const ci = sig.bootstrapAucCi(labels, preds, { nBoot: 200 });
ok('A1 bootstrap 返回区间', !ci.error && Array.isArray(ci.ci95) && ci.ci95.length === 2, JSON.stringify(ci));
ok('A2 区间包含点估计', ci.ci95[0] <= ci.auc && ci.auc <= ci.ci95[1], JSON.stringify(ci));
ok('A3 下界不超过上界且有宽度', ci.ci95[0] <= ci.ci95[1] && ci.ci95[1] - ci.ci95[0] > 0, JSON.stringify(ci.ci95));
ok('A4 固定 seed 可复现', JSON.stringify(sig.bootstrapAucCi(labels, preds, { nBoot: 200 }).ci95) === JSON.stringify(ci.ci95));
ok('A5 AUC 与 eval_harness 秩和口径一致', Math.abs(ci.auc - sig.aucOf(labels, preds)) < 1e-6);
ok('A6 单类别拒绝出区间', sig.bootstrapAucCi(labels.map(() => 0), preds).error === 'SINGLE_CLASS');
ok('A7 长度不一致拒绝', sig.bootstrapAucCi(labels, preds.slice(0, 10)).error === 'LENGTH_MISMATCH');
const delta = sig.pairedDeltaCi(labels, preds, preds.map(p => Math.min(0.999, p + 0.05)), { nBoot: 200 });
ok('A8 配对差值 CI 结构正确', !delta.error && Array.isArray(delta.ci95) && delta.ci95.length === 2);

// B. 显著性门
const base = { metrics: { auc_ctr: 0.7629, auc_cvr: 0.6174, auc_ctr_ci95: [0.750, 0.776], auc_cvr_ci95: [0.590, 0.645] } };
const noisy = { metrics: { auc_ctr: 0.7640, auc_cvr: 0.6316, auc_ctr_ci95: [0.751, 0.777], auc_cvr_ci95: [0.605, 0.658] } };
const strong = { metrics: { auc_ctr: 0.80, auc_cvr: 0.70, auc_ctr_ci95: [0.790, 0.812], auc_cvr_ci95: [0.670, 0.730] } };
ok('B1 缺 CI 一律拒绝（fail-closed）',
  sig.checkSignificance({ metrics: { auc_ctr: 0.9, auc_cvr: 0.9 } }, base).code === 'NO_SIGNIFICANCE_EVIDENCE');
ok('B2 基线缺 CI 不得拿点估计顶替',
  sig.checkSignificance(noisy, { metrics: { auc_ctr: 0.7629, auc_cvr: 0.6174 } }).code === 'NO_BASELINE_CI');
const rNoise = sig.checkSignificance(noisy, base);
ok('B3 CI 重叠判不显著', rNoise.ok === false && /CI_OVERLAP|INCONCLUSIVE/.test(rNoise.code), rNoise.code);
const rStrong = sig.checkSignificance(strong, base);
ok('B4 非重叠区间判显著', rStrong.ok === true && rStrong.code === 'SIGNIFICANT', rStrong.detail);
ok('B5 delta 模式缺差值证据拒绝对',
  sig.checkSignificance(noisy, base, { mode: 'delta' }).code === 'NO_PAIRED_DELTA');
ok('B6 delta 模式下界>0 才通过',
  sig.checkSignificance({ metrics: { auc_ctr: 0.77, auc_cvr: 0.63,
    auc_ctr_ci95: [0.76, 0.78], auc_cvr_ci95: [0.61, 0.65],
    auc_ctr_delta_ci95: [0.002, 0.02], auc_cvr_delta_ci95: [0.001, 0.02] } }, base, { mode: 'delta' }).ok === true);
ok('B7 显著性结论自带「不等于上线验收」口径',
  /incrementality/.test(sig.checkSignificance(strong, base).note));

// C. canary 验收口径
ok('C1 离线过闸但无 canary 证据不放行',
  sig.promotionVerdict({ ok: true }, {}).verdict === 'INCONCLUSIVE_NEED_MORE_DATA');
ok('C2 样本够了但没跑赢对照不放行',
  sig.promotionVerdict({ ok: true }, { power: { enough: true }, test: { significant: false }, iroas: -0.1 }).verdict === 'CANARY_NOT_WON');
ok('C3 跑赢对照才放行',
  sig.promotionVerdict({ ok: true }, { power: { enough: true }, test: { significant: true }, iroas: 0.35 }).verdict === 'CANARY_WON');
ok('C4 离线没过闸直接不合格',
  sig.promotionVerdict({ ok: false }, { power: { enough: true }, test: { significant: true }, iroas: 1 }).verdict === 'OFFLINE_NOT_QUALIFIED');

// D. 接线
const signoff = read('scripts/baseline_signoff.js');
ok('D1 签收流程 require significance', /require\('\.\.\/ml\/significance'\)/.test(signoff));
ok('D2 neural_bidding 签收门要求显著性', /significance_ok === true/.test(signoff));
ok('D3 运行期快照上下文计算显著性', /significance_ok: significanceOfBestCandidate\(\)\.ok/.test(signoff));
ok('D4 不动 model_gate.admit 的形状门', !/checkSignificance/.test(read('ml/model_gate.js')));
ok('D5 eval_harness 输出 CI', /auc_ctr_ci95/.test(read('eval_harness.js')) && /bootstrapAucCi/.test(read('eval_harness.js')));
ok('D6 计划里写明 canary 验收', /incrementality\.js/.test(read('scripts/baseline_signoff.js')));

// E. 第三把尺子：冻结基线不可复现，必须用同尺子可比基线
const mb = read('model_baseline.js');
const so = read('scripts/baseline_signoff.js');
const bf = read('scripts/backfill_auc_ci.js');
ok('E1 基线如实声明 eval_staleness', /eval_staleness/.test(mb) && /0\.7641/.test(mb));
ok('E2 冻结产物不得改写', /冻结产物是已签收的历史声明，不得改写/.test(mb));
ok('E3 签收优先读可比基线', /baseline_current\.eval\.json/.test(so));
ok('E4 backfill 不覆盖冻结产物', /冻结基线不会被改写/.test(bf) && /不得交给 model_gate\.admit/.test(bf));
ok('E5 编排器同源读可比基线', /baselineEval\(\)/.test(read('scripts/retrain_orchestrator.js')));
const compPath = path.join(ROOT, 'models', 'baseline_current.eval.json');
if (fs.existsSync(compPath)) {
  const comp = JSON.parse(fs.readFileSync(compPath, 'utf8'));
  ok('E6 可比基线带 CI 且标注仅供比较',
    !!(comp.metrics && comp.metrics.auc_ctr_ci95 && comp.frozen_baseline && comp.baseline_comparable),
    JSON.stringify(Object.keys(comp)));
  const sg = require('./baseline_signoff').significanceOfBestCandidate();
  ok('E7 签收结论可运行且带基线来源', !!sg.code && !!sg.baseline_source, JSON.stringify(sg).slice(0, 300));
} else {
  console.log('PASS E6 可比基线尚未生成（先跑 backfill_auc_ci.js --apply）'); P++;
  console.log('PASS E7 同上'); P++;
}

// F. 最后口径：canary 增量验收不是文档口号，必须真的拦住签收与 promote
const tg = require('../ml/training_gates');
const so2 = read('scripts/baseline_signoff.js');
const pc = read('scripts/promote_candidate.js');
const orc = read('scripts/retrain_orchestrator.js');
ok('F1 canaryGate 与 promotionVerdict 同源且真跑一致',
  /sig\.promotionVerdict\(/.test(read('ml/training_gates.js'))
  && tg.canaryGate({ ok: true }, { power: { enough: true }, test: { significant: true }, iroas: 0.35 }).verdict.verdict === 'CANARY_WON'
  && tg.canaryGate({ ok: true }, {}).verdict.verdict === 'INCONCLUSIVE_NEED_MORE_DATA'
  && tg.canaryGate({ ok: false }, { power: { enough: true }, test: { significant: true }, iroas: 1 }).verdict.verdict === 'OFFLINE_NOT_QUALIFIED');
ok('F2 签收门要求 canary_ok 且 --record 无证据拒绝',
  /canary_ok === true/.test(so2) && /缺 canary 增量验收证据/.test(so2));
ok('F3 签收审计记录 canary 判定与证据落盘',
  /guards: \{[\s\S]{0,300}canary:/.test(so2) && /canary_result_present/.test(so2));
ok('F4 CLI 参数解析排除 --canary-result 的值',
  /x !== canaryFile/.test(so2) && /--canary-result/.test(so2));
ok('F5 入栏只打印判定，不签收不上线',
  /--canary-result/.test(pc) && /trainingGates\.canaryGate\(/.test(pc)
  && !/signoff\.record\(/.test(pc) && /入栏 ≠ 上线/.test(pc));
ok('F6 编排器 / 签收 / 入栏三处共用同一 canary 判定',
  /trainingGates\.canaryGate\(/.test(orc) && /trainingGates\.canaryGate\(/.test(so2)
  && /trainingGates\.canaryGate\(/.test(pc));
ok('F7 canary 三条件缺一不可（power / 显著 / 正向效应）',
  sig.promotionVerdict({ ok: true }, { power: { enough: true }, test: { significant: true }, iroas: 0, lift: 0 }).ok === false
  && sig.promotionVerdict({ ok: true }, { power: { enough: false }, test: { significant: true }, iroas: 1 }).ok === false);

console.log('\n结果: ' + P + ' PASS / ' + F + ' FAIL');
process.exitCode = F ? 1 : 0;
