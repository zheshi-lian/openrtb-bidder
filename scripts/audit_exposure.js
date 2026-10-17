'use strict';
/* 生产态资金敞口审计：谁在真扣费、谁有余额、哪些计划已放行 */
const mysql = require('mysql2/promise');
(async () => {
  const p = await mysql.createPool({ host: '127.0.0.1', port: 3306, user: 'test', password: 'test@fftime', database: 'zhuque', connectionLimit: 2 });
  const [[m]] = await p.query("SELECT v FROM system_config WHERE k='platform_mode'");
  console.log('platform_mode =', m && m.v);
  const [bal] = await p.query('SELECT advertiser, balance_micros FROM adv_balance WHERE balance_micros > 0 ORDER BY balance_micros DESC');
  console.log('\n[有余额的账户]'); console.table(bal.map(r => ({ ...r, 余额元: +(r.balance_micros / 1e6).toFixed(2) })));
  const [prod] = await p.query("SELECT id,type,username,scope,account_class,producing_mode FROM accounts WHERE producing_mode=1");
  console.log('[已开生产的账号]'); console.table(prod);
  const [camp] = await p.query("SELECT id,advertiser,name,status,review_status,is_test,budget_micros FROM adv_campaign WHERE status=1 AND review_status='approved' AND is_test=0 ORDER BY id");
  console.log('[已放行的真实计划（会真扣费）]'); console.table(camp);
  const [rech] = await p.query('SELECT id,advertiser,amount_micros,created_at FROM adv_recharge ORDER BY id DESC LIMIT 8');
  console.log('[最近充值流水]'); console.table(rech.map(r => ({ ...r, 金额元: +(r.amount_micros / 1e6).toFixed(2) })));
  const [[sum]] = await p.query("SELECT COALESCE(SUM(charge_micros),0) s, COUNT(*) n FROM adv_ledger WHERE created_at >= NOW() - INTERVAL 1 DAY");
  console.log('[近 24h 真实扣费] 行数=' + sum.n + ' 金额=¥' + (sum.s / 1e6).toFixed(4));
  await p.end();
})().catch(e => { console.error(e.message); process.exit(1); });
