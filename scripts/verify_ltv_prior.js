#!/usr/bin/env node
// scripts/verify_ltv_prior.js —— 价值塔冷启动先验的回归（门禁 / 默认关闭 / shadow 不改出价）
//
// 这套断言守的是「先验可以接，但接错了会把全站出价打歪」的几个点：
//   A. 产物校验：带权重、可迁移、来源不明、活体标注 —— 一律拒绝加载；
//   B. 默认关闭：LTV_PRIOR 不设时，predict 的 pLTV 必须仍等于 ¥30 常数；
//   C. shadow：竞赛集产物只能留痕，pltv_micros 一个字节不许变；
//   D. apply：竞赛集产物必须被来源闸拒绝；只有 real-db-reallog 才允许替换；
//   E. 样本闸：价值塔已有真实标签时，先验无条件让路；
//   F. 边界：极端产物的水位被 MIN/MAX 截断，k 被 [1,8] 截断。
'use strict';

const fs = require('fs');
const path = require('path');
const ltvPrior = require('../ml/ltv_prior');
const mo = require('../ml/multi_objective');
const featureStore = require('../ml/feature_store');
// 2026-11-08 放行闸门（需求 R2）：apply 除 provenance/量纲两道闸外，还要求基线签收 pltv。
// 本文件测的是 ltvPrior 自身的产物/来源/单位/样本闸，因此把签收态 stub 为已签收，
// 保证 D/E 段仍在验证「签收之后原三道闸是否按预期拒绝」；
// 「未签收时 apply 必须降级为 shadow」由 scripts/verify_release_gates.js 的 A7 真跑覆盖。
const releaseGate = require('../release_gate');
const _origAllow = releaseGate.allow;
releaseGate.allow = name => (name === 'pltv' ? true : _origAllow(name));

// 2026-11-08：CORE 必须能在 bidder 单仓库跑通，优先读仓库内 vendor 的标量先验副本。
const LOCAL_ARTIFACT = path.resolve(__dirname, '../models/ltv_prior.game.json');
const ARTIFACT = fs.existsSync(LOCAL_ARTIFACT)
  ? LOCAL_ARTIFACT
  : path.resolve(__dirname, '../../ml-pipeline/models/ltv_prior.game.json');
const TMP_REALLOG = path.resolve(__dirname, '../_tmp_ltv_prior_reallog.json');

let pass = 0, fail = 0;
const failures = [];
function ok(name, cond, detail) {
  if (cond) { pass++; console.log('  PASS  ' + name + (detail ? '  — ' + detail : '')); }
  else { fail++; failures.push(name); console.log('  FAIL  ' + name + (detail ? '  — ' + detail : '')); }
}
function eq(name, got, want) { ok(name, got === want, 'got=' + JSON.stringify(got) + ' want=' + JSON.stringify(want)); }

function envReset() {
  delete process.env.LTV_PRIOR;
  delete process.env.LTV_PRIOR_JSON;
  delete process.env.LTV_PRIOR_FX;
  ltvPrior._reset();
}
function freshPred(extra) {
  return Object.assign({
    pctr: 0.01, pcvr: 0.05, pctcvr: 0.0005,
    pltv_micros: Math.round(mo.DEFAULT_PLTV_CNY * 1e6),
    expected_value_micros: Math.round(0.0005 * mo.DEFAULT_PLTV_CNY * 1e6),
    cold: true, n: { ctr: 0, cvr: 0, val: 0 },
  }, extra || {});
}

console.log('\n=== A. 产物校验（任何一条不满足就整份拒绝）===');
{
  const base = JSON.parse(fs.readFileSync(ARTIFACT, 'utf8'));
  ok('A1 真实产物通过校验', ltvPrior.validate(base).ok);
  const withWeights = JSON.parse(JSON.stringify(base)); withWeights.spec.carries_weights = true;
  eq('A2 带权重 → CARRIES_WEIGHTS', ltvPrior.validate(withWeights).reason, 'CARRIES_WEIGHTS');
  const transfer = JSON.parse(JSON.stringify(base)); transfer.spec.transferable_weights = true;
  eq('A3 宣称可迁移 → TRANSFERABLE_WEIGHTS', ltvPrior.validate(transfer).reason, 'TRANSFERABLE_WEIGHTS');
  const noProv = JSON.parse(JSON.stringify(base)); delete noProv.spec.provenance;
  eq('A4 来源缺失 → PROVENANCE_UNKNOWN', ltvPrior.validate(noProv).reason, 'PROVENANCE_UNKNOWN');
  const liveComp = JSON.parse(JSON.stringify(base)); liveComp.spec.live = true;
  eq('A5 竞赛集标 live → LIVE_WITHOUT_TRUSTED_PROVENANCE', ltvPrior.validate(liveComp).reason, 'LIVE_WITHOUT_TRUSTED_PROVENANCE');
  const wrongTask = JSON.parse(JSON.stringify(base)); wrongTask.spec.task = 'ltv';
  eq('A6 不是先验产物 → NOT_LTV_PRIOR', ltvPrior.validate(wrongTask).reason, 'NOT_LTV_PRIOR');
  const noLevel = JSON.parse(JSON.stringify(base)); noLevel.global.mean_total_usd = 0;
  eq('A7 缺全局水位 → GLOBAL_LEVEL_MISSING', ltvPrior.validate(noLevel).reason, 'GLOBAL_LEVEL_MISSING');
  // 单位闸（2026-11-08）：game 产物没写 unit，默认 usd_per_player；未知单位一律拒载
  eq('A8 game 产物默认单位 = usd_per_player', ltvPrior.unitOf(base), 'usd_per_player');
  const badUnit = JSON.parse(JSON.stringify(base)); badUnit.spec.unit = 'usd_per_click';
  eq('A9 未知单位 → UNIT_UNKNOWN', ltvPrior.validate(badUnit).reason, 'UNIT_UNKNOWN');
  const realUnit = JSON.parse(JSON.stringify(base));
  realUnit.spec.unit = 'cny_per_conversion'; realUnit.global = { n: 35, mean_cny: 4.95, k_aggregate: 1 };
  delete realUnit.segments;
  eq('A10 per-conversion 先验只看水位、不乘汇率也能通过校验', ltvPrior.validate(realUnit).ok, true);
}

console.log('\n=== B. 默认关闭：不设 LTV_PRIOR 时行为必须与改造前逐字节一致 ===');
{
  envReset();
  eq('B0 mode() 默认 off', ltvPrior.mode(), 'off');
  const pred = freshPred();
  const info = mo.applyLtvPrior(pred, { platform: 'ios', country: 'US' });
  eq('B1 applyLtvPrior 返回 null', info, null);
  eq('B2 出价水位不变（¥30）', pred.pltv_micros, 30 * 1e6);
  ok('B3 不留任何先验字段', pred.pltvShadow === undefined && pred.pltvPrior === undefined);

  // 端到端：完全冷启动的计划，走真实 forward()
  const x = new Array(featureStore.DIM).fill(0); x[0] = 1;
  const p = mo.predict(910001, x);
  eq('B4 predict 冷启动 pLTV = ¥30', p.pltv_micros, 30 * 1e6);
}

console.log('\n=== C. shadow：只留痕，不改出价 ===');
{
  envReset();
  process.env.LTV_PRIOR = 'shadow';
  process.env.LTV_PRIOR_JSON = ARTIFACT;
  ltvPrior._reset();
  eq('C0 mode() = shadow', ltvPrior.mode(), 'shadow');

  const st = ltvPrior.status();
  ok('C1 产物已加载', st.loaded, 'provenance=' + st.provenance);
  ok('C2 竞赛集产物不可 apply', st.appliable === false);

  const us = ltvPrior.coldStartValue({ platform: 'ios', country: 'US' });
  const ind = ltvPrior.coldStartValue({ platform: 'android', country: 'IN' });
  ok('C3 US 水位 > 全局', us.cny > 100, 'US=' + us.cny + ' CNY');
  ok('C4 IN 水位 < 全局', ind.cny < 50, 'IN=' + ind.cny + ' CNY');
  ok('C5 选段优先国家', us.basis === 'country' && us.segment === 'US', 'basis=' + us.basis);
  const platOnly = ltvPrior.coldStartValue({ platform: 'ios', country: 'ZZ' });
  eq('C6 国家缺段 → 回退平台', platOnly.basis, 'platform');
  const globalOnly = ltvPrior.coldStartValue({});
  eq('C7 无上下文 → 全局', globalOnly.basis, 'global');
  ok('C8 iOS 水位 > Android（实测 6.4x）', ltvPrior.coldStartValue({ platform: 'ios' }).cny
    > ltvPrior.coldStartValue({ platform: 'android' }).cny);

  const pred = freshPred();
  const info = mo.applyLtvPrior(pred, { platform: 'ios', country: 'US' });
  eq('C9 shadow 下出价水位不变', pred.pltv_micros, 30 * 1e6);
  ok('C10 有 shadow 留痕', !!(pred.pltvShadow && pred.pltvShadow.shadow_micros > 0),
    'shadow=' + (pred.pltvShadow && pred.pltvShadow.shadow_micros));
  ok('C11 留痕标注 applied=false', pred.pltvShadow.applied !== true);
  ok('C12 留痕带 provenance', pred.pltvShadow.provenance === 'competition-restricted');
  eq('C13 未写 pltvPrior（未生效）', pred.pltvPrior, undefined);
}

console.log('\n=== D. apply 模式：来源闸（竞赛集产物不许改出价）===');
{
  envReset();
  process.env.LTV_PRIOR = 'apply';
  process.env.LTV_PRIOR_JSON = ARTIFACT;
  ltvPrior._reset();
  const pred = freshPred();
  const info = mo.applyLtvPrior(pred, { platform: 'ios', country: 'US' });
  eq('D1 被拒', info.applied, false);
  eq('D2 拒绝原因', info.refused, 'PROVENANCE_NOT_APPLIABLE');
  eq('D3 出价水位仍不变', pred.pltv_micros, 30 * 1e6);
  ok('D4 拒绝也留痕', !!pred.pltvShadow);
}

console.log('\n=== E. apply 模式 + 单位闸 + real-db-reallog：只有「每次转化期望金额」可替换 ===');
{
  // E0 单位闸：伪造 provenance，但单位仍是 usd_per_player（$20/player → ¥144）
  // 这正好是 2026-11-08 前的老路：来源可信了，量纲却错了十几倍。必须被拒。
  const forged = JSON.parse(fs.readFileSync(ARTIFACT, 'utf8'));
  forged.spec.provenance = 'real-db-reallog';
  forged.spec.live = false;
  fs.writeFileSync(TMP_REALLOG, JSON.stringify(forged, null, 2), 'utf8');
  envReset();
  process.env.LTV_PRIOR = 'apply';
  process.env.LTV_PRIOR_JSON = TMP_REALLOG;
  ltvPrior._reset();
  const forgedPred = freshPred();
  const forgedInfo = mo.applyLtvPrior(forgedPred, { platform: 'ios', country: 'US' });
  eq('E0a 量纲不符 → 不生效', forgedInfo.applied, false);
  eq('E0b 拒绝原因=单位闸', forgedInfo.refused, 'UNIT_NOT_VALUE_PER_CONVERSION');
  eq('E0c 量纲不符时水位不变', forgedPred.pltv_micros, 30 * 1e6);
  ok('E0d 留痕标注 unit', forgedInfo.unit === 'usd_per_player', 'unit=' + forgedInfo.unit);

  // E1+ 真·每转化价值先验（来自本平台真实金额：¥12.5 工具品 / ¥6.6 星座）
  const real = {
    spec: {
      task: 'ltv_prior', kind: 'ad_value_prior', unit: 'cny_per_conversion',
      domain: 'ad-platform', provenance: 'real-db-reallog', live: false,
      carries_weights: false, transferable_weights: false, source: 'conv_log(trusted)',
    },
    global: { n: 35, mean_cny: 4.95, k_aggregate: 1 },
    segments: {
      industry: { tools: { n: 3, mean_cny: 12.5 }, astrology: { n: 7, mean_cny: 6.6 } },
      country: { US: { n: 20, mean_cny: 9.0 } },
    },
  };
  fs.writeFileSync(TMP_REALLOG, JSON.stringify(real, null, 2), 'utf8');
  envReset();
  process.env.LTV_PRIOR = 'apply';
  process.env.LTV_PRIOR_JSON = TMP_REALLOG;
  ltvPrior._reset();

  const pred = freshPred();
  const info = mo.applyLtvPrior(pred, { industry: 'tools', platform: 'ios', country: 'US' });
  eq('E1 生效', info.applied, true);
  eq('E2 取行业段而非国家段（行业¥12.5 / 国家¥9.0 可区分）', info.basis, 'industry');
  eq('E2c 行业段水位 = ¥12.5', pred.pltv_micros, Math.round(12.5 * 1e6));
  ok('E2b 水位被替换且 != ¥30', pred.pltv_micros !== 30 * 1e6, 'pltv=' + pred.pltv_micros);
  eq('E3 expected_value 同步重算',
    pred.expected_value_micros, Math.round(pred.pctcvr * pred.pltv_micros));
  ok('E4 留痕 before/after', pred.pltvPrior && pred.pltvPrior.before_micros === 30 * 1e6
    && pred.pltvPrior.after_micros === pred.pltv_micros);

  // E5 样本闸：价值塔已有真实标签 → 先验让路
  const trained = freshPred({ n: { ctr: 0, cvr: 0, val: 12 } });
  const before = trained.pltv_micros;
  const info2 = mo.applyLtvPrior(trained, { platform: 'ios', country: 'US' });
  eq('E5 有真实样本 → 返回 null', info2, null);
  eq('E6 有真实样本 → 不改水位', trained.pltv_micros, before);

  // E7 走真实 learn()：标签进入价值塔后先验不得覆盖
  const x = new Array(featureStore.DIM).fill(0); x[0] = 1;
  mo.learn(920001, x, { click: true, conv: true, valueMicros: 5 * 1e6 });
  const pAfter = mo.predict(920001, x);
  ok('E7 learn 后 n.val>0', pAfter.n.val > 0, 'n.val=' + pAfter.n.val);
  const info3 = mo.applyLtvPrior(pAfter, { platform: 'ios', country: 'US' });
  eq('E8 learn 后先验不再介入', info3, null);
}

console.log('\n=== F. 边界与口径 ===');
{
  envReset();
  process.env.LTV_PRIOR = 'shadow';
  process.env.LTV_PRIOR_JSON = ARTIFACT;
  ltvPrior._reset();

  const k = ltvPrior.coldStartValue({ country: 'IN' }).k;
  ok('F1 k 在 [1,8] 内', k >= 1 && k <= 8, 'k=' + k);

  const ex = ltvPrior.extrapolate(10 * 1e6, { country: 'US' });
  ok('F2 外推倍数 == k', ex && Math.abs(ex.multiple - ex.k) < 1e-6, 'k=' + (ex && ex.k));
  ok('F3 外推不低于观测值', ex.lifetime_micros >= 10 * 1e6);
  eq('F4 零观测不外推', ltvPrior.extrapolate(0, {}), null);

  // 极端产物：水位必须被 MAX_CNY 截断
  const crazy = JSON.parse(fs.readFileSync(ARTIFACT, 'utf8'));
  crazy.global.mean_total_usd = 1e6;
  crazy.segments.country.US.mean_total_usd = 1e6;
  const tmp = path.resolve(__dirname, '../_tmp_ltv_prior_crazy.json');
  fs.writeFileSync(tmp, JSON.stringify(crazy), 'utf8');
  process.env.LTV_PRIOR_JSON = tmp;
  ltvPrior._reset();
  const capped = ltvPrior.coldStartValue({ country: 'US' });
  eq('F5 水位上限截断', capped.cny, ltvPrior.MAX_CNY);
  eq('F6 标注被截断', capped.bounded, 'MAX');

  // 小写国家代码也要命中（ORTRB 传的是 iso2，别假设大小写）
  ltvPrior._reset();
  process.env.LTV_PRIOR_JSON = ARTIFACT;
  ltvPrior._reset();
  eq('F7 小写 geo 命中同一段', ltvPrior.coldStartValue({ country: 'us' }).cny,
    ltvPrior.coldStartValue({ country: 'US' }).cny);

  fs.unlinkSync(tmp);
}

console.log('\n=== G. CPU / 加载失败退化 ===');
{
  envReset();
  process.env.LTV_PRIOR = 'shadow';
  process.env.LTV_PRIOR_JSON = path.resolve(__dirname, '../does-not-exist.json');
  ltvPrior._reset();
  eq('G1 文件缺失 → coldStartValue null', ltvPrior.coldStartValue({ country: 'US' }), null);
  const pred = freshPred();
  eq('G2 加载失败时 applyLtvPrior 静默返回 null', mo.applyLtvPrior(pred, {}), null);
  eq('G3 出价水位不变', pred.pltv_micros, 30 * 1e6);
  const st = ltvPrior.status();
  eq('G4 status 暴露原因', st.reason, 'FILE_MISSING');
}

try { fs.unlinkSync(TMP_REALLOG); } catch (e) {}

console.log('\n' + '='.repeat(56));
console.log(`  ${pass} PASS / ${fail} FAIL`);
if (fail) { console.log('  失败项: ' + failures.join(' | ')); process.exit(1); }
