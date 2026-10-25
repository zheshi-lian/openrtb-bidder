const mysql = require('mysql2/promise');
const rows = r => (Array.isArray(r) ? r[0] : r) || [];
(async () => {
  const p = await mysql.createPool({ host: '127.0.0.1', port: 3306, user: 'test', password: 'test@fftime', database: 'zhuque', connectionLimit: 2 });
  const cols = rows(await p.query('SHOW COLUMNS FROM adv_ledger')).map(x => x.Field);
  console.log('adv_ledger 列:', cols.join(','));
  const sel = ['charge_micros', 'billable', 'insufficient', 'campaign_id', 'imp_id', 'created_at'].filter(c => cols.includes(c));
  console.log('最近3条:', JSON.stringify(rows(await p.query(`SELECT ${sel.join(',')} FROM adv_ledger ORDER BY id DESC LIMIT 3`))));
  console.log('dellai.xyz 胜出累计:', JSON.stringify(rows(await p.query(`SELECT COUNT(*) n, COALESCE(SUM(price_micros),0) s FROM bid_win_log WHERE publisher='dellai.xyz' AND billable=1`))[0]));
  console.log('计划7 今日胜出:', JSON.stringify(rows(await p.query(`SELECT COUNT(*) n, COALESCE(SUM(price_micros),0) s FROM bid_win_log WHERE campaign_id=7 AND billable=1`))[0]));
  console.log('ad_units(dellai.xyz):', JSON.stringify(rows(await p.query(`SELECT ad_unit_id,name,format,floor_cny,app_id,review_status FROM ad_units WHERE publisher='dellai.xyz'`))));
  await p.end();
})().catch(e => { console.error('ERR', e.message); process.exit(1); });
