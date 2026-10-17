'use strict';
/* 回收历史压测/基准账号的生产授权，只保留 A/B 两类真实账户
 * 背景：切 production 后，任何 producing_mode=1 且有余额+已放行计划的账号都会真实扣费。
 * 库里 29 个历史 bench/sim/unit/reallog 账号此前也被开过生产授权，若不回收，
 * 它们的消耗会混进"真实数据闭环"的账本与指标里 —— 真实数据被压测流量污染。
 * 用法：node scripts/revoke_stale_producing.js [--apply]
 */
const mysql = require('mysql2/promise');
const APPLY = process.argv.includes('--apply');
(async () => {
  const p = await mysql.createPool({ host: '127.0.0.1', port: 3306, user: 'test', password: 'test@fftime', database: 'zhuque', connectionLimit: 2 });
  const [before] = await p.query('SELECT id,username,scope FROM accounts WHERE producing_mode=1');
  const stale = before.filter(a => !/^(internal-|client-)/.test(String(a.username)));
  console.log('当前 producing=1：' + before.length + ' 个，其中历史压测/基准账号 ' + stale.length + ' 个');
  if (!APPLY) { console.log('（预演）加 --apply 执行回收'); await p.end(); return; }
  const [r] = await p.query(
    "UPDATE accounts SET producing_mode=0 WHERE producing_mode=1 AND account_class NOT IN ('A_internal','B_external')");
  console.log('已回收：' + r.affectedRows + ' 个');
  const [after] = await p.query('SELECT id,type,username,scope,account_class FROM accounts WHERE producing_mode=1');
  console.log('保留生产授权（真实账户）：');
  after.forEach(x => console.log('  #' + x.id + ' ' + x.type + ' ' + x.username + ' | ' + x.scope + ' | ' + x.account_class));
  await p.end();
})().catch(e => { console.error(e.message); process.exit(1); });
