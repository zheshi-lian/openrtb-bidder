'use strict';
const mysql = require('mysql2/promise');
const rows = r => (Array.isArray(r) ? r[0] : r) || [];
const show = (t, r) => { console.log('\n===== ' + t + ' ====='); const l = rows(r); console.log(l.length ? JSON.stringify(l, null, 1) : '(空)'); };
(async () => {
  const p = await mysql.createPool({ host: '127.0.0.1', port: 3306, user: 'test', password: 'test@fftime', database: 'zhuque', connectionLimit: 4 });
  show('campaigns(advertiser=星座)', await p.query(`SELECT * FROM adv_campaign WHERE advertiser='星座' ORDER BY id DESC LIMIT 10`));
  show('adv_balance(星座)', await p.query(`SELECT * FROM adv_balance WHERE advertiser LIKE '%星座%' LIMIT 10`));
  show('adv_recharge(星座)', await p.query(`SELECT id,advertiser,amount_micros,note,created_at FROM adv_recharge WHERE advertiser LIKE '%星座%' ORDER BY id DESC LIMIT 10`));
  show('publisher(dellai.xyz)', await p.query(`SELECT domain,name,cat,geo,keywords,review_status,api_key,payout_rate,status FROM publishers WHERE domain='dellai.xyz'`));
  const c = await p.query(`SHOW COLUMNS FROM adv_campaign`);
  console.log('\nadv_campaign 列: ' + rows(c).map(x => x.Field).join(','));
  await p.end();
})().catch(e => { console.error('ERR', e.message); process.exit(1); });
