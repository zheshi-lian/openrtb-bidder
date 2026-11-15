#!/usr/bin/env node
'use strict';
/** CORE 护栏：win_at 时间滚动切分 / 成熟样本过滤 / 导出接线（纯本地只读）。 */
const path = require('path');
const fs = require('fs');
const ROOT = path.join(__dirname, '..');
const ts = require('../ml/time_split');
let P = 0, F = 0;
const ok = (n, c, d) => { if (c) { P++; console.log('PASS ' + n); } else { F++; console.log('FAIL ' + n + (d ? ' — ' + d : '')); } };
const read = r => fs.readFileSync(path.join(ROOT, r), 'utf8');

const DAY = 86400;
const now = 1762900000;   // 固定时刻，避免测试随时间漂移
const rows = [];
for (let i = 0; i < 100; i++) {
  rows.push({
    // 每条间隔 6 小时，跨度 25 天：这样「归因窗 7 天」能真的切出成熟/未成熟两批。
    win_at: String(now - (100 - i) * 6 * 3600),
    // 同组在时间上相邻（真实设备曝光是聚集的），不是轮转分布。
    group_key: 'g' + Math.floor(i / 10),
    ltv_censored: i >= 95 ? '1' : '0',    // 最近 5 条 LTV 窗口未成熟
    label_mature: i >= 98 ? '0' : '1',     // 最近 2 条转化归因窗未成熟
  });
}

// A. 时间切分
const sp = ts.splitByTime(rows, { trainFrac: 0.9, groupBy: true });
ok('A1 mode=time', sp.mode === 'time');
ok('A2 训练+留出=全部', sp.train.length + sp.holdout.length === 100);
ok('A3 切分按时间单调（不泄漏）', sp.report.leakage_free === true
  && sp.report.cut_win_at >= sp.report.min_win_at && sp.report.max_win_at >= sp.report.cut_win_at,
  JSON.stringify(sp.report));
const trainTimes = sp.train.map(i => Number(rows[i].win_at));
const holdTimes = sp.holdout.map(i => Number(rows[i].win_at));
ok('A4 训练全部早于留出', Math.max.apply(null, trainTimes) <= Math.min.apply(null, holdTimes));
const crossGroups = new Set(sp.train.map(i => rows[i].group_key));
ok('A5 同组不跨切分边界', sp.holdout.every(i => !crossGroups.has(rows[i].group_key)));
ok('A6 报告含时间跨度与回退组数', Number.isFinite(sp.report.min_win_at)
  && Number.isFinite(sp.report.cut_win_at) && typeof sp.report.boundary_groups_pulled_back === 'number');

// B. 成熟样本
const sm = ts.splitByTime(rows, { trainFrac: 0.9, matureOnly: true, nowMs: now * 1000, ltvHorizonDays: 7 });
ok('B1 未成熟样本被排除', sm.report.maturity.excluded >= 5, JSON.stringify(sm.report.maturity));
ok('B2 排除的都是近期样本', sm.train.concat(sm.holdout).every(i => Number(rows[i].ltv_censored) !== 1));
ok('B3 成熟判定区分转化窗与 LTV 窗',
  ts.isMature({ win_at: String(now - 3 * DAY), ltv_censored: '0', label_mature: '0' }, now * 1000, { ltvHorizonDays: 7 }) === false
  && ts.isMature({ win_at: String(now - 10 * DAY), ltv_censored: '1', label_mature: '1' }, now * 1000, { ltvHorizonDays: 7 }) === false);
ok('B4 成熟样本判 true',
  ts.isMature({ win_at: String(now - 10 * DAY), ltv_censored: '0', label_mature: '1' }, now * 1000, { ltvHorizonDays: 7 }) === true);
ok('B5 无时间列不冒充成熟', ts.isMature({ ltv_censored: '0', label_mature: '1' }, now * 1000) === null);
const noMature = ts.splitByTime(rows.slice(-5), { matureOnly: true, nowMs: now * 1000, ltvHorizonDays: 7 });
ok('B6 全未成熟时明确拒绝而非崩溃',
  noMature.mode === 'refused' && noMature.report.error === 'NO_MATURE_SAMPLES', JSON.stringify(noMature.report));

// C. 无 win_at 时 fail-closed
const noTime = [{ clicked: '1' }, { clicked: '0' }];
const refused = ts.splitByTime(noTime, { matureOnly: true });
ok('C1 无 win_at 拒绝假装按时间切', refused.mode === 'refused' && refused.report.error === 'NO_WIN_AT');
const fallback = ts.splitByTime(noTime, { allowRowFallback: true });
ok('C2 显式允许才退回行号并明确标注', fallback.mode === 'row_fallback' && /不可用于按时间滚动/.test(fallback.report.warning));
ok('C3 缺时间列的行数被如实计数', ts.splitByTime(rows.concat([{ clicked: '1' }]), {}).report.missing_win_at === 1);

// D. CSV 解析与导出接线
const csv = 'win_at,label_mature,group_key,clicked\n' + rows.slice(0, 3).map(r =>
  [r.win_at, r.label_mature, r.group_key, '1'].join(',')).join('\n');
ok('D1 按列名解析 CSV', ts.rowsOfCsv(csv).length === 3 && ts.rowsOfCsv(csv)[0].win_at === rows[0].win_at);
const exp = read('export_reallog.js');
ok('D2 导出表头含 win_at / label_mature', /group_key,'\s*\+\s*'win_at,label_mature'/.test(exp) || /win_at,label_mature/.test(exp));
ok('D3 导出行写入 winAtSec / labelMature', /groupKeyOf\(w\), winAtSec, labelMature/.test(exp));
ok('D4 --mature-only 开关已接线', /MATURE_ONLY\s*=\s*'mature-only' in A/.test(exp) && /if \(MATURE_ONLY && immature\) continue/.test(exp));
ok('D5 日志输出时间跨度与裁剪统计', /时间跨度/.test(exp) && /出价裁剪/.test(exp));
ok('D6 eval_harness 时间报告不改变留出段', /--time-report|TIME_REPORT/.test(read('eval_harness.js'))
  && /不得交给 model_gate\.admit/.test(read('eval_harness.js')));
ok('D7 基线如实声明旧快照缺 win_at', /win_at/.test(read('model_baseline.js')) && /label_lineage/.test(read('model_baseline.js')));

console.log('\n结果: ' + P + ' PASS / ' + F + ' FAIL');
process.exitCode = F ? 1 : 0;
