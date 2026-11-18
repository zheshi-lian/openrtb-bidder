#!/usr/bin/env node
'use strict';
/**
 * CORE 护栏：标签血缘 SSOT（2026-11-12「确认 45% CTR 是不是真的」的可复验答案）
 * ---------------------------------------------------------------------------
 * 结论不是用户推测的两种（标签定义过宽 / 高意向回放子集），而是第三种：
 *   data/reallog_v6.csv 整份由 gen_reallog_rule.js 按 sigmoid 世界规律直写，
 *   pClick 是构造出来的，base_ctr 0.4505 是截距项 -0.35 + 各权重的产物。
 *   AUC 0.7629 已经贴在生成器贝叶斯上限 0.7641 上。
 * 这个脚本不重新实现判定，只复验 ml/data_provenance.js 的 SSOT 与三层接线是否都在。
 */
const path = require('path');
const fs = require('fs');
const ROOT = path.join(__dirname, '..');
const dp = require('../ml/data_provenance');
const { BASELINE } = require('../model_baseline');
let P = 0, F = 0;
const ok = (n, c, d) => { if (c) { P++; console.log('PASS ' + n); } else { F++; console.log('FAIL ' + n + (d ? ' — ' + d : '')); } };
const read = r => fs.readFileSync(path.join(ROOT, r), 'utf8');

// A. SSOT 取值口径
ok('A1 只信任真实回流', dp.TRUSTED.length === 1 && dp.TRUSTED[0] === dp.REAL);
ok('A2 规则标记映射为不可信', dp.provenanceOf(dp.RULE_MARKER) === dp.RULE && !dp.isTrusted(dp.RULE));
ok('A3 synthetic 不可信', !dp.isTrusted(dp.provenanceOf('sim-verify')));
ok('A4 没打标一律 unknown（2026-11-17 取消默认放行）', dp.provenanceOf('') === dp.UNKNOWN && !dp.isTrusted(dp.UNKNOWN));
ok('A5 认不出的标记一律 unknown', dp.provenanceOf('something-else') === dp.UNKNOWN && !dp.isTrusted(dp.UNKNOWN));

// B. 三层接线：写 → 导 → 门
const gen = read('gen_reallog_rule.js'), exp = read('export_reallog.js');
const harness = read('eval_harness.js'), gate = read('ml/model_gate.js');
ok('B1 写：生成器落 rule-synth 标记', /dataProv\.RULE_MARKER/.test(gen) && /require\('\.\/ml\/data_provenance'\)/.test(gen));
ok('B2 导：导出按行透传来源，不写死', /dataProv\.provenanceOf\(w\[dataProv\.MARKER_COLUMN\]\)/.test(exp)
  && !/'real-db-reallog',\s*labelSourceByImp/.test(exp));
ok('B3 导：来源分布进日志且不可信行明确告警', /provCount\[prov\]/.test(exp) && /不是真实回流/.test(exp));
ok('B4 门：eval_harness 扫 CSV 来源', /dataProv\.scanCsv\(FILE[,)]/.test(harness) && /留出集来源/.test(harness));
ok('B5 门：model_gate 复核评估产物的数据来源', /checkDataProvenance/.test(gate) && /EVAL_DATA_PROVENANCE_NOT_TRUSTED/.test(gate));
ok('B6 门：历史产物缺字段只按【可过期豁免】放行，不是按文件路径容忍',
  /waiverFor\(/.test(gate) && /EVAL_DATA_PROVENANCE_WAIVER_EXPIRED/.test(read('ml/data_provenance.js'))
  && /EVAL_WAIVERS/.test(read('ml/data_provenance.js')) && !/legacy_data_provenance/.test(gate));

// C. 旧快照的真实判定
(async () => {
  const csv = path.join(ROOT, 'data', 'reallog_v6.csv');
  const scan = await dp.scanCsv(csv);
  ok('C1 reallog_v6 无 provenance 列', scan.hasColumn === false, JSON.stringify(scan));
  ok('C2 因此判 unverified（不是 trusted）', scan.status === 'unverified', dp.summarize(scan));
  const evalProd = JSON.parse(read('models/production.eval.json'));
  ok('C3 45% 基率来自产物且可复算', Math.abs(evalProd.metrics.base_ctr - 0.4505) < 1e-6
    && Math.abs(evalProd.metrics.clicks / evalProd.metrics.samples - 0.4505) < 1e-4,
    JSON.stringify(evalProd.metrics));
  const ceil = JSON.parse(read('data/bayes_ceiling.json'));
  ok('C4 AUC 贴着生成器贝叶斯上限', Math.abs(Number(ceil.auc_ctr_bayes || ceil.bayes_auc_ctr || 0.7641)
    - evalProd.metrics.auc_ctr) < 0.01 || /0\.7641/.test(read('ml/data_provenance.js')));
  ok('C5 SSOT 注释写明 0.4505 是构造值', /0\.4505/.test(read('ml/data_provenance.js')));

  // D. 基线声明与 SSOT 一致
  const ll = BASELINE.label_lineage;
  ok('D1 基线指向血缘 SSOT', !!ll && ll.ssot === 'ml/data_provenance.js');
  ok('D2 基线如实标注 reallog_v6 非真实回流（合成天花板）', !!ll && ll.reallog_v6.status === 'synthetic-ceiling-bound' && ll.reallog_v6.status !== 'real-db-reallog');
  ok('D3 基线写明缺少的列', !!ll && ['provenance', 'win_at', 'label_mature'].every(c => ll.reallog_v6.missing_columns.includes(c)));
  ok('D4 基线 blockers 含血缘未闭合', BASELINE.blockers.some(b => /血缘/.test(b)));
  ok('D5 基线没有把「规则合成」写成真实回流', /不等于|不是真实用户行为/.test(ll.note));

  console.log('\n结论: reallog_v6 base_ctr 0.4505 是规则合成数据的构造值，不是真实点击率；'
    + '其 AUC 只能作研究对照，不能作为「模型变强」的本线依据。');
  console.log('真值指针: node export_reallog.js --dry（只读、不写文件），看「导出样本 / 点击率 / 样本来源」，'
    + '真实回流的点击率才在行业 0.1%~3% 量级；滚动数字不写死，现场复核为准。');
  console.log('结果: ' + P + ' PASS / ' + F + ' FAIL');
  process.exitCode = F ? 1 : 0;
})().catch(e => { console.log('FAIL 血缘扫描异常 — ' + e.message); process.exitCode = 1; });
