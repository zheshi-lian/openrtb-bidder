// campaign_doctor 决策树分支测试（mock 数据层，不走真库）——验证每个门的判定与 ROAS 叠加。
const CampaignDoctor = require('D:/训练数据/AI广告/openrtb-bidder/campaign_doctor');

function makeDoctor(stub) {
  const d = new CampaignDoctor({});
  d.lifetime = async () => stub.lt;
  d.metricsByDays = async (cid, days) => (days === 7 ? stub.w7 : stub.w14);
  d.resolveAnchor = async () => stub.anchor;
  return d;
}
const base = {
  lt: { spend_cny: 1000, age_days: 30 },
  w14: { impressions: 50000, clicks: 800, conversions: 60, spend_cny: 600, revenue_cny: 900, conv_with_amount: 60 },
  w7: { impressions: 25000, clicks: 400, conversions: 60, spend_cny: 300, revenue_cny: 450, conv_with_amount: 30 },
  anchor: { value: 10, method: 'history', note: '近30天 CPA ¥12.50 × 0.8' },
};
const camp = (o) => Object.assign({ id: 1, name: '测试计划', status: 1, budget_micros: 100e6, target_roas: 0, active_creatives: 4 }, o);

(async () => {
  const cases = [];
  const run = async (name, stub, c) => {
    const out = await makeDoctor(stub).diagnose(camp(c || {}));
    cases.push([name, out.verdict, (out.reason || '').slice(0, 46)]);
  };

  await run('锚点缺失→WAIT', Object.assign({}, base, { anchor: { value: 0, method: 'unanchored', note: '' } }));
  await run('终身<3×→WAIT(数据门)', Object.assign({}, base, { lt: { spend_cny: 25, age_days: 5 } }));
  await run('14天花≥3×且零转化→KILL', Object.assign({}, base, { w14: Object.assign({}, base.w14, { conversions: 0 }), w7: Object.assign({}, base.w7, { conversions: 0 }) }));
  await run('CPA达标+周转化≥50→SCALE', base);
  await run('CPA达标+周转化<50→SCALE_READY', Object.assign({}, base, { w7: Object.assign({}, base.w7, { conversions: 30 }) }));
  await run('CPA 1–1.5×→KEEP', Object.assign({}, base, { w14: Object.assign({}, base.w14, { conversions: 50, spend_cny: 600 }) }));
  await run('CPA>1.5×→KILL(成本)', Object.assign({}, base, { w14: Object.assign({}, base.w14, { conversions: 20, spend_cny: 600 }) }));
  await run('窗口零转化未达门→WATCH', Object.assign({}, base, { w14: Object.assign({}, base.w14, { conversions: 0, spend_cny: 20 }) }));
  await run('送达受阻→LOW_DELIVERY', Object.assign({}, base, { w7: Object.assign({}, base.w7, { spend_cny: 30 }) }));

  // flags：疲劳 CTR/CPM + 素材密度 + ROAS 叠加
  const d1 = await makeDoctor(Object.assign({}, base, {
    w14: Object.assign({}, base.w14, { impressions: 100000, clicks: 1000, revenue_cny: 2000, spend_cny: 600 }),
    w7: Object.assign({}, base.w7, { impressions: 50000, clicks: 400 }),
  })).diagnose(camp({ target_roas: 2, active_creatives: 80 }));
  console.log('flags 场景 verdict=', d1.verdict, 'flags=', d1.flags.map(f => f.key).join(','), 'roas=', d1.roas);

  let fail = 0;
  const expect = [
    ['锚点缺失→WAIT(数据门)', 'WAIT'], ['终身<3×→WAIT(数据门)', 'WAIT'], ['14天花≥3×且零转化→KILL', 'KILL'],
    ['CPA达标+周转化≥50→SCALE', 'SCALE'], ['CPA达标+周转化<50→SCALE_READY', 'SCALE_READY'],
    ['CPA 1–1.5×→KEEP', 'KEEP'], ['CPA>1.5×→KILL(成本)', 'KILL'], ['窗口零转化未达门→WATCH', 'WATCH'],
    ['送达受阻→LOW_DELIVERY', 'LOW_DELIVERY'],
  ];
  // 注意：按代码门序，LOW_DELIVERY 判在 COST 之前——送达场景里 CPA 也达标，仍应先判 LOW_DELIVERY
  cases.forEach(([name, verdict]) => {
    const want = expect.find(e => e[0] === name);
    const ok = !want || want[1] === verdict;
    if (want && want[1] !== verdict) fail++;
    console.log((ok ? '✓' : '✗') + ' ' + name.padEnd(24) + '→ ' + verdict);
  });
  if (!d1.flags.includes(undefined) && d1.flags.map(f => f.key).join(',').indexOf('TEST_STARVED') < 0) { console.log('✗ 密度上限 flag 未触发'); fail++; } else { console.log('✓ TEST_STARVED flag 触发（30 条素材 > 上限）'); }
  if (d1.roas !== 3.333 && !(d1.roas >= 3.3 && d1.roas <= 3.34)) { console.log('✗ ROAS 口径异常'); fail++; } else if (!d1.flags.map(f => f.key).includes('ROAS_SCALE')) { console.log('✗ ROAS_SCALE 未触发'); fail++; } else { console.log('✓ ROAS 叠加 SCALE 触发（roas 3.33 ≥ 2×1.2）'); }
  process.exit(fail ? 1 : 0);
})();
