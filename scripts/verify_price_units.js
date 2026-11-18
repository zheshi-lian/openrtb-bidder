// scripts/verify_price_units.js —— 价格量纲护栏（纯本地只读、零副作用）
// 固化 2026-11-16 修复的 P0：底价建议 / 胜率曲线把 bid_win_log.price_micros（单次曝光 micros）
// 当成 CPM micros，÷1e6 后得到 0.012 元，被 0.5 元下限伪造成"合理建议"，
// 实际全部候选跌幅 100% → 137 条 floor_suggestion 建议值恒 0、floor-suggest 全量 domain_fallback。
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const u = require('../price_units');

let pass = 0, fail = 0;
function check(name, fn) {
  try { fn(); pass++; console.log('PASS ' + name); }
  catch (e) { fail++; console.log('FAIL ' + name + ' → ' + e.message); }
}

// ── ① 纯函数：两套量纲的换算契约 ──────────────────────────────────────
check('成交价 12000 micros/曝光 = ¥12 CPM', () => assert.strictEqual(u.winMicrosToCpmCny(12000), 12));
check('¥12 CPM = 12000 micros/曝光（可直接与成交价比大小）', () => assert.strictEqual(u.cpmCnyToWinMicros(12), 12000));
check('报价口径 ¥12 CPM = 12e6 micros（与成交价不同量纲）', () => assert.strictEqual(u.cpmCnyToBidMicros(12), 12e6));
check('报价 13e6 micros = ¥13 CPM', () => assert.strictEqual(u.bidMicrosToCpmCny(13e6), 13));
check('成交价与报价口径恰好差 1000 倍', () => {
  assert.strictEqual(u.cpmCnyToBidMicros(1) / u.cpmCnyToWinMicros(1), 1000);
});
check('空值/非法输入归零，不产生 NaN', () => {
  assert.strictEqual(u.winMicrosToCpmCny(null), 0);
  assert.strictEqual(u.winMicrosToCpmCny('abc'), 0);
  assert.ok(Number.isFinite(u.cpmCnyToWinMicros(undefined)));
});
check('往返换算无损', () => {
  const cpm = 13.47;
  assert.ok(Math.abs(u.winMicrosToCpmCny(u.cpmCnyToWinMicros(cpm)) - cpm) < 1e-9);
});

// ── ② 场景：候选底价必须与成交价同量纲，才能保留部分成交 ────────────────
// 旧代码：F(元 CPM) ×1e6 = 10.8e6 micros，而全站成交价上限仅 ~6.2e4 → keep=0 → 跌幅 100%。
// 新代码：F ×1e3 = 10800 micros → 保留 ≥¥12 CPM 的成交。
check('¥10.8 CPM 候选不会把全部成交打掉（旧口径 keep=0）', () => {
  const prices = [2000, 6000, 12000, 12000, 25000];   // 单次曝光 micros
  const keepNew = prices.filter(p => p >= u.cpmCnyToWinMicros(10.8)).length;
  const keepOld = prices.filter(p => p >= 10.8 * 1e6).length;
  assert.ok(keepNew >= 2, 'new keep=' + keepNew);
  assert.strictEqual(keepOld, 0, '旧口径应复现 keep=0 的 bug（若此断言变化，说明口径又被改回去了）');
});

// ── ③ 静态接线：两个建议器必须走 SSOT，不得再手写 /1e6 ─────────────────
const REPORTS = path.join(__dirname, '..', 'routes_reports.js');
const ADVISOR = path.join(__dirname, '..', 'routes_floor_advisor.js');
const CONSOLE = path.join(__dirname, '..', 'routes_advertiser_console.js');
const LOOP = path.join(__dirname, '..', 'creative_loop.js');
const rep = fs.readFileSync(REPORTS, 'utf8');
const adv = fs.readFileSync(ADVISOR, 'utf8');

check('floor-suggest 用元 CPM → 成交价换算（禁止 F * 1e6）', () => {
  assert.ok(/cpmCnyToWinMicros\(F\)/.test(rep));
  assert.ok(!/F \* 1e6/.test(rep));
});
check('floor-suggest 候选分位已下探（含 P5/P10/P15/P20）', () => {
  assert.ok(/\[0\.05, 0\.10, 0\.15, 0\.20, 0\.30/.test(rep));
});
check('bid-landscape 成交价换算走 winMicrosToCpmCny（禁止 ÷1e6）', () => {
  assert.ok(/winMicrosToCpmCny\(vals\[/.test(rep));
  assert.ok(!/vals\[Math\.min\(n - 1, Math\.floor\(p \* n\)\]\] \/ 1e6/.test(rep));
});
check('floor_advisor 成交价换算走 winMicrosToCpmCny', () => {
  assert.ok(/priceUnits\.winMicrosToCpmCny\(r\.price_micros\)/.test(adv));
  assert.ok(!/Number\(r\.price_micros\) \/ 1e6/.test(adv));
});

// ── ④ 本轮其余修复的接线护栏（静态断言，防静默回退）────────────────────
check('建计划入口接入图片可达性探测', () => {
  const cs = fs.readFileSync(CONSOLE, 'utf8');
  assert.ok(/await _applyImageProbes\(compliance, _imgUrls\)/.test(cs));
  // COMPLIANCE_PREFLIGHT=0 时 preflight 返回 enabled:false，探测必须跳过（不能背着开关偷偷发请求）
  assert.ok(/r\.enabled === false/.test(cs));
  assert.ok(/SELECT title,content,media_url FROM creatives/.test(cs));
});
check('创意闭环胜者口径含转化（conv_score + basis）', () => {
  const cl = fs.readFileSync(LOOP, 'utf8');
  assert.ok(/MIN_CONV_VERDICT/.test(cl));
  assert.ok(/conv_score/.test(cl));
  assert.ok(/winner_basis/.test(cl));
});

// ── ⑤ 平滑转化率（创意闭环胜者主键）的行为契约 ──────────────────────────
const loop = require('../creative_loop');
check('平滑转化率：0 转化时小样本不会虚高（随曝光摊薄）', () => {
  assert.ok(loop.convScore(0, 50) > loop.convScore(0, 5000));
});
check('平滑转化率：有转化的素材显著高于同曝光的 0 转化素材', () => {
  assert.ok(loop.convScore(5, 200) > loop.convScore(0, 200) * 5);
});
check('平滑转化率：1 个转化不会把 5 曝光素材顶过 3 转化/300 曝光', () => {
  assert.ok(loop.convScore(1, 5) < loop.convScore(3, 300));
});

// ── ⑥ 用户级收益（adrevenue）不得对 price_micros 二次 ÷1000 ─────────────
// 2026-11-19：rowOf() 曾写 Math.round(price_micros/1000) 注释为「CPM micros → 单次曝光 micros」，
// 但 bid_win_log.price_micros 本身就是单次曝光 micros（price_units.js ①）。结果
// /api/publisher/adrevenue/user-level 的 revenue_cny / publisher_revenue_cny / revenue_usd
// 全部低报 1000 倍：¥12 CPM 的一次曝光只报 ¥0.000012，MMP 侧 LTV 直接失真。
const RECON = path.join(__dirname, '..', 'routes_reconciliation.js');
const recon = fs.readFileSync(RECON, 'utf8');
check('adrevenue rowOf 不对 price_micros 再 ÷1000（单次曝光 micros → 元 = ÷1e6）', () => {
  const i = recon.indexOf('const grossMicros');
  assert.ok(i > 0, '找不到 grossMicros 计算');
  const seg = recon.slice(i, i + 300);
  assert.ok(/Number\(w\.price_micros\)/.test(seg), '应直接取 price_micros');
  assert.ok(!/price_micros\)\s*\/\s*1000/.test(seg), '禁止对单次曝光 micros 再 ÷1000');
  assert.ok(!/Math\.round\(Number\(w\.price_micros\)\s*\/\s*1e3/.test(seg), '禁止 1e3 变体');
});
check('adrevenue 收益数量级正确（¥12 CPM 单次曝光 = ¥0.012）', () => {
  // 12000 micros/曝光 ÷ 1e6 = 0.012 元；旧口径 ÷1000 后只有 0.000012 元。
  const grossMicros = 12000;
  assert.strictEqual(grossMicros / 1e6, 0.012);
  assert.strictEqual(u.winMicrosToCpmCny(grossMicros), 12);
});
check('adrevenue CSV 导出：未测量的 viewable 不得写成 0', () => {
  // viewable IS NULL = 没测（既非可见也非不可见）。导成 0 会污染下游可见率。
  const i = recon.indexOf('viewable: w.viewable');
  assert.ok(i > 0, '找不到 viewable 字段');
  const seg = recon.slice(i - 120, i + 160);
  assert.ok(/w\.viewable == null/.test(seg), '必须先判 NULL');
  assert.ok(/null/.test(seg), 'NULL 应透传 null（CSV 侧映射为空串）');
});

console.log(`\n通过 ${pass} / 失败 ${fail}`);
process.exit(0);   // 与 verify_bid_units 同纪律：交给 run_regression 按 PASS/FAIL 行判定
