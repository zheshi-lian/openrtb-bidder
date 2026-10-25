'use strict';
const mysql = require('mysql2/promise');
const P = process.argv[2] || '%星座%|%astro%|%astro%';
const like = ['%星座%', '%astro%', '%Astro%', '%占卜%', '%运势%'];

function rows(r) { return (Array.isArray(r) ? r[0] : r) || []; }
function show(title, r) {
  console.log('\n===== ' + title + ' =====');
  const list = rows(r);
  if (!list.length) { console.log('(空)'); return; }
  console.log(JSON.stringify(list, null, 1));
}

(async () => {
  const p = await mysql.createPool({ host: '127.0.0.1', port: 3306, user: 'test', password: 'test@fftime', database: 'zhuque', connectionLimit: 4 });
  const or = (col) => like.map(() => `${col} LIKE ?`).join(' OR ');
  const args = (n) => { const a = []; for (let i = 0; i < n; i++) a.push(...like); return a; };

  show('accounts(星座/astro)', await p.query(`SELECT * FROM accounts WHERE ${or('scope')} ORDER BY id DESC LIMIT 30`, args(1)));
  show('apps', await p.query(`SELECT * FROM apps WHERE ${or('name')} OR ${or('bundle')} ORDER BY id DESC LIMIT 30`, args(2)));
  show('publishers', await p.query(`SELECT * FROM publishers WHERE ${or('domain')} OR ${or('name')} ORDER BY domain DESC LIMIT 20`, args(2)));
  show('ad_units', await p.query(`SELECT * FROM ad_units WHERE ${or('publisher')} OR ${or('name')} OR ${or('ad_unit_id')} ORDER BY id DESC LIMIT 40`, args(3)));
  show('adv_campaign', await p.query(`SELECT * FROM adv_campaign WHERE ${or('advertiser')} OR ${or('name')} OR ${or('app_category')} ORDER BY id DESC LIMIT 40`, args(3)));
  show('adv_balance', await p.query(`SELECT * FROM adv_balance WHERE ${or('advertiser')} ORDER BY balance_micros DESC LIMIT 20`, args(1)));
  show('creatives', await p.query(`SELECT id,advertiser,format,type,title,creative_status,landing_url FROM creatives WHERE ${or('advertiser')} OR ${or('title')} ORDER BY id DESC LIMIT 30`, args(2)));
  show('reward_log', await p.query(`SELECT * FROM reward_log ORDER BY id DESC LIMIT 10`));
  show('在投计划全量(status=1)', await p.query(`SELECT id,advertiser,name,app_category,bid_value,status,review_status,is_test,creative_id,budget_micros FROM adv_campaign WHERE status=1 ORDER BY id DESC LIMIT 40`));
  await p.end();
})().catch(e => { console.error('ERR', e.message); process.exit(1); });
