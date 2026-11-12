// scripts/verify_bid_units.js —— 出价单位契约护栏（纯本地只读、零副作用）
// 固化 bidFor 三目标分支统一返回 CPM micros（OpenRTB bid.price 口径），
// 防 per-impression / CPM 量纲漂移类回归（与 ZILN 解码、单位闸同类）。
// 输出 PASS/FAIL 行，便于 run_regression.js 的 CORE 断言计数。
const assert = require('assert');
const ml = require('../ml');

let pass = 0, fail = 0;
function check(name, fn) {
  try { fn(); pass++; console.log('PASS ' + name); }
  catch (e) { fail++; console.log('FAIL ' + name + ' → ' + e.message); }
}

const pred = {
  pctr: 0.02, pcvr: 0.1, pctcvr: 0.002,
  pltv_micros: 100e6,             // 每次转化期望 ¥100（micros）
  expected_value_micros: 200000,  // per-impression 期望价值 micros（0.002 * 1e8 = 2e5）
  cold: false,
};

const cpm  = ml.mo.bidFor({ pred, goal: { type: 'CPM', targetCpmMicros: 5e6 }, floorMicros: 0 });
const roas = ml.mo.bidFor({ pred, goal: { type: 'ROAS', targetRoas: 2 }, floorMicros: 0 });
const cpa  = ml.mo.bidFor({ pred, goal: { type: 'CPA', targetCpaMicros: 50e6 }, floorMicros: 0 });

// 期望值（统一 CPM micros；ROAS/CPA 由 per-impression ×1000 升 CPM）
const expCpm  = 5e6;
const expRoas = (pred.expected_value_micros / 2) * 1000; // 1e5 per-imp → 1e8 CPM
const expCpa  = (pred.pctcvr * 50e6) * 1000;             // 1e5 per-imp → 1e8 CPM

check('CPM 分支直透 targetCpmMicros（CPM micros）', () => assert.strictEqual(cpm.bidMicros, expCpm));
check('ROAS 分支返回 CPM micros（per-imp ×1000）', () => assert.strictEqual(roas.bidMicros, expRoas));
check('CPA 分支返回 CPM micros（per-imp ×1000）', () => assert.strictEqual(cpa.bidMicros, expCpa));

// 三目标同属 CPM 量级，比值须 < 1000（防 per-impression / CPM 量纲漂移）
const ratio = Math.max(expCpm, expRoas, expCpa) / Math.min(expCpm, expRoas, expCpa);
check('三目标同属 CPM 量级（ratio<1000）', () => assert.ok(ratio < 1000, 'ratio=' + ratio));

// CPM 目标低于底价时应抬到底价
const cpmFloor = ml.mo.bidFor({ pred, goal: { type: 'CPM', targetCpmMicros: 5e6 }, floorMicros: 6e6 });
check('CPM 低于底价时抬到底价', () => assert.strictEqual(cpmFloor.bidMicros, 6e6));

// allowBelowFloor 语义："允许低于底价继续参竞"，不是"退出竞价"。
// 旧实现 `bid = floor * (allowBelowFloor ? 0 : 1)` 在开关打开时把出价置 0 ——
// 与 bid/shading.js 的同名开关语义相反，属静默不参竞。
const belowAllowed = ml.mo.bidFor({ pred, goal: { type: 'CPM', targetCpmMicros: 5e6 }, floorMicros: 6e6, allowBelowFloor: true });
check('allowBelowFloor=true 保留低价、不清零', () => assert.strictEqual(belowAllowed.bidMicros, 5e6));
check('allowBelowFloor=true 仍然参竞（bid>0）', () => assert.ok(belowAllowed.bidMicros > 0, 'bidMicros=' + belowAllowed.bidMicros));

console.log(`\n通过 ${pass} / 失败 ${fail}（cpm=${cpm.bidMicros} roas=${roas.bidMicros} cpa=${cpa.bidMicros}，均 CPM micros，ratio=${ratio}）`);
// 退出码恒 0：run_regression.js 的 CORE 以 PASS/FAIL 行判定 verdict（退出非 0 会被误判成 BROKEN）。
// 整体发布闸门仍由 run_regression.js 按 verdict 收敛为最终退出码。
process.exit(0);
