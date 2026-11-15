#!/usr/bin/env node
'use strict';
/** CORE 护栏：重训编排器覆盖全部积木 / 默认 DRY RUN / fail-fast / canary 门禁（纯静态只读）。 */
const fs = require('fs');
const path = require('path');
const ROOT = path.join(__dirname, '..');
let P = 0, F = 0;
const ok = (n, c, d) => { if (c) { P++; console.log('PASS ' + n); } else { F++; console.log('FAIL ' + n + (d ? ' — ' + d : '')); } };
const read = r => fs.readFileSync(path.join(ROOT, r), 'utf8');
const src = read('scripts/retrain_orchestrator.js');

ok('A1 第 1 步 export 带 --mature-only', /export_reallog\.js[\s\S]{0,300}--mature-only/.test(src));
ok('A2 第 2 步 warm start 且显式 --real', /finetune\.js',\s*'--real',\s*'--pretrained'/.test(src));
ok('A3 第 3 步 eval_harness 锁死留出段', /--offset', String\(OFFSET\)/.test(src) && /OFFSET = Number\(A\.offset \|\| 54000\)/.test(src));
ok('A4 第 3 步带 bootstrap CI', /--boot', '400'/.test(src));
ok('A5 第 4 步接 model_gate.admit', /modelGate\.admit\(/.test(src));
ok('A6 第 5 步接统计显著性', /sig\.checkSignificance\(/.test(src));
ok('A7 第 6 步是 incrementality canary', /incrementality\.analyze/.test(src) && /canary/.test(src));
ok('A8 第 7 步只入栏不签收', /promote_candidate\.js/.test(src) && /不改 production/.test(src));

ok('B1 默认 DRY RUN（不加 --apply 不执行）', /const APPLY = 'apply' in A/.test(src) && /if \(APPLY\) process\.exitCode = runApply/.test(src));
ok('B2 步骤 6/7 永不自动执行', /STEPS\.slice\(0, 5\)/.test(src) && /步骤 6\/7 未执行/.test(src));
ok('B3 fail-fast 每步非零退出即停', /if \(rr\.status !== 0\)[\s\S]{0,200}return 1/.test(src));
ok('B4 门禁失败即停', /if \(!g\.ok\)[\s\S]{0,200}return 1/.test(src));
ok('B5 上线判定与签收门共用 canaryGate（内部走 promotionVerdict）',
  /trainingGates\.canaryGate\(/.test(src) && /sig\.promotionVerdict\(/.test(read('ml/training_gates.js')));
ok('B6 不写生产权重', !/NEURAL_MODEL|production\.esmm\.json'\]/.test(src));
ok('B7 调度只给示例不自动注册', /printScheduleHelp/.test(src) && !/schtasks \/Create[\s\S]{0,100}spawnSync/.test(src));
ok('B8 日志落 docs/retrain_runs.log', /retrain_runs\.log/.test(src));

const reg = read('scripts/run_regression.js');
ok('C1 编排器不进 CORE（产出型脚本）', /retrain_orchestrator/.test(reg) === false);
ok('C2 本护栏已登记 CORE', /verify_retrain_pipeline\.js/.test(reg));

// D 段：P0-1 / P1-5 / P1-6 / P2-7 的门槛必须真的接进编排器，
// 而不是只写一份「等数据」的说明放在文档里。
const tg = read('ml/training_gates.js');
ok('D1 编排器引入训练门槛 SSOT', /require\('\.\.\/ml\/training_gates'\)/.test(src));
ok('D2 readiness 输出 training_gates（blocking / not_ready）',
  /training_gates:\s*gates/.test(src) && /ok:\s*tg\.ok/.test(src) && /not_ready:\s*tg\.not_ready\.map/.test(src));
ok('D3 --apply 第 1 步导出后重新判定并 fail-fast',
  src.indexOf('function runApply') < src.indexOf('if (s.n === 1)')
  && src.indexOf('if (s.n === 1)') < src.indexOf('TRAINING_GATES_BLOCKED')
  && /trainingGates\.evaluate\(path\.join\(ROOT, OUT_CSV\)\)/.test(src)
  && /return 1/.test(src));
ok('D4 门槛分 blocking 与 capability 两类，不混用',
  /const blocking = \[lineageGate\(scan\), maturityGate\(scan\)\]/.test(tg) && /const capabilities/.test(tg));
ok('D5 六道门槛齐全（血缘/成熟度/pLTV/选择偏差/容量/canary）',
  ['lineage', 'maturity', 'ltv_tower', 'selection_bias', 'capacity', 'canary']
    .every(k => tg.includes("'" + k + "'")));
ok('D6 血缘门槛只认受信任来源', /dp\.isTrusted\(/.test(tg) && /UNTRUSTED_ROWS/.test(tg));
ok('D7 计划输出展开门槛的「怎么办」', /怎么办/.test(src) && /NOT_READY/.test(src));

// E 段：最后口径 —— canary 增量验收必须真的接进签收与入栏，不能只停在 plan 文案里。
const soSrc = read('scripts/baseline_signoff.js');
const pcSrc = read('scripts/promote_candidate.js');
ok('E1 签收门 neural_bidding 要求 canary_ok', /canary_ok === true/.test(soSrc));
ok('E2 --record 缺 canary 证据拒绝写审计', /缺 canary 增量验收证据/.test(soSrc));
ok('E3 运行时上下文从 --canary-result 合成判定',
  /--canary-result/.test(soSrc) && /canaryVerdictOf\(/.test(soSrc));
ok('E4 入栏脚本支持 --canary-result 且仍只入栏',
  /--canary-result/.test(pcSrc) && /trainingGates\.canaryGate\(/.test(pcSrc)
  && !/signoff\.record\(/.test(pcSrc) && !/baseline_signoff\.log/.test(pcSrc));
ok('E5 编排器 / 签收 / 入栏三处共用同一 canary 判定',
  /trainingGates\.canaryGate\(/.test(src) && /trainingGates\.canaryGate\(/.test(soSrc)
  && /trainingGates\.canaryGate\(/.test(pcSrc));

console.log('\n结果: ' + P + ' PASS / ' + F + ' FAIL');
process.exitCode = F ? 1 : 0;
