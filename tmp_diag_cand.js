// 直接查竞价快照：计划 7 到底在不在候选里、被哪一层挡了
const mysql = require('mysql2/promise');
const store = require('./campaign_store');
(async () => {
  const pool = await mysql.createPool({ host: '127.0.0.1', port: 3306, user: 'test', password: 'test@fftime', database: 'zhuque', connectionLimit: 4 });
  // 用与 server.js 相同的依赖组合启动快照
  const brandSafety = require('./brand_safety');
  const pacing = require('./pacing');
  store.start({ pool, brandSafety, pacing, todaySpend: async () => 0, perfFactor: async () => 1 });
  await store.refresh();
  const snap = store.snapshot();
  console.log('快照 ok=', snap.ok, ' byId.size=', snap.byId.size);
  console.log('byCat 桶:', JSON.stringify([...snap.byCat.keys()].map(k => k + ':' + snap.byCat.get(k).size)));
  console.log('byGeo 桶:', JSON.stringify([...snap.byGeo.keys()].map(k => k + ':' + snap.byGeo.get(k).size)));
  const c7 = snap.byId.get(7);
  console.log('计划7 在快照里?', !!c7, c7 ? JSON.stringify({ cat: c7.app_category, geo: c7.geo_country, dt: c7.device_type, os: c7.os, budget: c7.budget_micros, status: c7.status, review: c7.review_status, is_test: c7.is_test, spend: snap.spend.get(7), perf: snap.perf.get(7), gm: snap.gm.get(7), cv: !!snap.cv.get(7), del: !!snap.del.get(7) }) : '');
  for (const [label, opts] of [['品类 astrology + 地域 CN', { cats: ['astrology'] }], ['无品类无地域', {}]]) {
    const got = store.getCandidates(label.includes('astrology') ? 'astrology' : '', 'CN', false, opts);
    console.log('候选(' + label + ') →', JSON.stringify(got.map(x => x.id)), '(null=地域不过滤)');
  }
  store.stop();
  await pool.end();
})().catch(e => { console.error('ERR', e.message); process.exit(1); });
