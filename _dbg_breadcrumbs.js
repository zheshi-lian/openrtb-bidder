const fs = require('fs');
const p = 'routes_advertiser_console.js';
let s = fs.readFileSync(p, 'utf8');
let n = 0;
function rep(a, b) {
  if (!s.includes(a)) { console.error('MISS:', JSON.stringify(a.slice(0, 60))); process.exit(1); }
  s = s.replace(a, b); n++;
}
rep(`  if (!name) return res.status(400).json({ error: 'name required' });`,
    `  if (!name) return res.status(400).json({ error: 'name required' });
  console.error('[R1DBG] enter:', name);`);
rep(`  await ensureAdvCampaignPromoColumns();`,
    `  console.error('[R1DBG] pre-ensure');
  await ensureAdvCampaignPromoColumns();
  console.error('[R1DBG] post-ensure');`);
rep(`  const [r] = await pool.query('INSERT INTO adv_campaign`,
    `  console.error('[R1DBG] pre-insert');
  const [r] = await pool.query('INSERT INTO adv_campaign`);
fs.writeFileSync(p, s);
console.log('breadcrumbs in:', n);
