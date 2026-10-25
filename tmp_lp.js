const fs = require('fs');
const T = JSON.parse(fs.readFileSync('.rtb_secret', 'utf8')).ADMIN_TOKEN;
const H = { 'Content-Type': 'application/json', 'Accept': 'application/json', 'x-admin-token': T };
const BASE = 'http://127.0.0.1:8080';
(async () => {
  const get = async p => ({ s: (await fetch(BASE + p, { headers: H })).status, j: await (await fetch(BASE + p, { headers: H })).json().catch(() => null) });
  const post = async (p, b) => { const r = await fetch(BASE + p, { method: 'POST', headers: H, body: JSON.stringify(b || {}) }); return { s: r.status, j: await r.json().catch(() => null) }; };
  const pk = await get('/api/launchpad/packages');
  console.log('packages', pk.s, 'count', (pk.j && pk.j.packages || []).length, 'has VALIDATE_STD', (pk.j && pk.j.packages || []).some(p => p.code === 'VALIDATE_STD' && Number(p.price_cny) === 299));
  const an = await post('/api/launchpad/analyze', { app_url: 'https://apps.apple.com/cn/app/id1234567890', name: 'AI Writer' });
  console.log('analyze', an.s, 'has parsed', an.j && 'parsed' in an.j, 'category', an.j && an.j.category);
  const pl = await post('/api/launchpad/plan', { app_url: 'https://apps.apple.com/cn/app/id1234567890', name: 'AI Writer', budget_cny: 299, markets: 4 });
  const mk = (pl.j && pl.j.plan && pl.j.plan.markets) || [];
  const units = (pl.j && pl.j.creatives && pl.j.creatives.units) || [];
  console.log('plan', pl.s, 'markets', mk.length, 'units', units.length, 'formats', [...new Set(units.map(u => u.format))].join('/'));
  const runs = await get('/api/launchpad/runs');
  console.log('runs', runs.s, 'isArray', Array.isArray(runs.j && runs.j.runs));
  // 归因回传（免令牌，用一个不存在的 run，应返回 ok/inserted=0 而不 500）
  const pb = await post('/api/launchpad/attribution/postback?partner=internal&run=999999', { event: 'd1_retained', campaign_id: 0 });
  console.log('postback', pb.s, JSON.stringify(pb.j));
})().catch(e => { console.error('ERR', e.message); process.exit(1); });
