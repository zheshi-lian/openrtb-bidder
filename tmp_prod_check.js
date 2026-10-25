// 在投计划的主体是否已开通生产授权（未授权 = 赢了也不扣费，还会抢真实客户曝光）
const mysql = require('mysql2/promise');
const rows = r => (Array.isArray(r) ? r[0] : r) || [];
(async () => {
  const p = await mysql.createPool({ host: '127.0.0.1', port: 3306, user: 'test', password: 'test@fftime', database: 'zhuque', connectionLimit: 2 });
  const sql = `SELECT c.id cid, c.name, c.advertiser, c.app_category, c.is_test, c.status,
    a.account_class, a.producing_mode
    FROM adv_campaign c LEFT JOIN accounts a ON a.type='advertiser' AND a.scope=c.advertiser
    WHERE c.status=1 ORDER BY c.id`;
  console.log(JSON.stringify(rows(await p.query(sql)), null, 1));
  await p.end();
})().catch(e => { console.error('ERR', e.message); process.exit(1); });
