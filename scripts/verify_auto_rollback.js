#!/usr/bin/env node
'use strict';
/** CORE 护栏：连续窗口退化 / PSI 漂移告警与紧急收紧（纯本地，不落盘）。 */
const fs = require('fs');
const path = require('path');
const ROOT = path.join(__dirname, '..');
const ar = require('../ml/auto_rollback');
let P = 0, F = 0;
const ok = (n, c, d) => { if (c) { P++; console.log('PASS ' + n); } else { F++; console.log('FAIL ' + n + (d ? ' — ' + d : '')); } };
const read = r => fs.readFileSync(path.join(ROOT, r), 'utf8');
const w = (auc, psi, n, t) => ({ auc, psi, n, window_end: t });
const BASE = 0.7629;
const LIMIT = BASE - ar.THRESHOLDS.auc_drop;

// A. 阈值与判定
ok('A1 阈值集中且符合约定', ar.THRESHOLDS.auc_drop === 0.02 && ar.THRESHOLDS.psi_max === 0.25
  && ar.THRESHOLDS.consecutive_windows === 3 && ar.THRESHOLDS.min_samples === 100);
const dropped = [w(0.76, 0.05, 500, 1), w(LIMIT - 0.01, 0.05, 500, 2),
  w(LIMIT - 0.02, 0.05, 500, 3), w(LIMIT - 0.03, 0.05, 500, 4)];
const r1 = ar.evaluateWindows(dropped, BASE);
ok('A2 连续 3 窗低于基线-0.02 触发 REGRESSION',
  r1.alert === true && r1.reasons.includes('REGRESSION_AUC_BELOW_BASELINE') && r1.auc_streak >= 3,
  JSON.stringify(r1));
const recovered = [w(LIMIT - 0.02, 0.05, 500, 1), w(0.80, 0.05, 500, 2),
  w(LIMIT - 0.02, 0.05, 500, 3), w(LIMIT - 0.02, 0.05, 500, 4)];
const r2 = ar.evaluateWindows(recovered, BASE);
ok('A3 中间恢复一窗就重置连续计数', r2.auc_streak === 2 && !r2.reasons.includes('REGRESSION_AUC_BELOW_BASELINE'),
  JSON.stringify(r2));
const drifted = [w(0.80, 0.26, 500, 1)];
ok('A4 单窗 PSI>0.25 触发 FEATURE_DRIFT',
  ar.evaluateWindows(drifted, BASE).reasons.includes('FEATURE_DRIFT_PSI_TOO_HIGH'));
ok('A5 两者同时成立都报',
  ar.evaluateWindows([w(LIMIT - 0.01, 0.30, 500, 1), w(LIMIT - 0.01, 0.30, 500, 2),
    w(LIMIT - 0.01, 0.30, 500, 3)], BASE).reasons.length === 2);
ok('A6 小样本窗不计入连续',
  !ar.evaluateWindows([w(LIMIT - 0.01, 0.05, 10, 1), w(LIMIT - 0.01, 0.05, 10, 2)], BASE).alert);
ok('A7 基线读不到时 fail-closed 不动作',
  ar.evaluateWindows(dropped, null).reasons.includes('NO_BASELINE_AUC'));
ok('A8 全绿不误报', !ar.evaluateWindows([w(0.78, 0.05, 500, 1), w(0.79, 0.06, 500, 2)], BASE).alert);

// B. 动作安全性
const ov = ar.buildOverride({ ecpm_prime: false, foo: true }, ['neural_bidding']);
ok('B1 override 只写 false', ov.neural_bidding === false && ov.ecpm_prime === false && ov.foo === true);
ok('B2 默认收紧两个 gate', ar.TIGHTEN_GATES.includes('neural_bidding') && ar.TIGHTEN_GATES.includes('ecpm_prime'));
const dry = ar.apply(r1, { apply: false });
ok('B3 默认 DRY RUN 不落盘', dry.applied === false && dry.dry_run === true && dry.files.length === 0);
ok('B4 无告警时不产生动作', ar.apply(r2, { apply: true }).applied === false);
ok('B5 基线 AUC 从生产 eval 读取', ar.baselineAucOf() === BASE,
  String(ar.baselineAucOf()));

// C. 接线：默认关闭，不碰热路径
const idx = read('ml/index.js');
ok('C1 30 分钟工作节拍接入（非竞价热路径）', /autoRollback\.run/.test(idx) && /setInterval/.test(idx));
ok('C2 env 开关默认关闭', /AUTO_ROLLBACK\s*===\s*'1'/.test(idx));
ok('C3 apply 需二次显式开关', /AUTO_ROLLBACK_APPLY/.test(idx));
ok('C4 落盘动作只涉及 override 与审计日志',
  /res\.files\.push\(path\.relative\(ROOT, OVERRIDE_FILE\)\)/.test(read('ml/auto_rollback.js'))
  && /res\.files\.push\(path\.relative\(ROOT, LOG_FILE\)\)/.test(read('ml/auto_rollback.js'))
  && !/writeFileSync\([^)]*models\//.test(read('ml/auto_rollback.js')));
ok('C5 override 写入路径与 release_gate 一致',
  /config['"]?,\s*['"]release_gate\.override\.json['"]/.test(read('ml/auto_rollback.js')));

console.log('\n结果: ' + P + ' PASS / ' + F + ' FAIL');
process.exitCode = F ? 1 : 0;
