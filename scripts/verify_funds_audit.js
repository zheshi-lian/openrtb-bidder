'use strict';
/** 余额可解释性回归（2026-12-05）：测试资金单列、历史差额登记为调账、不存在未解释差额。 */
const mysql = require('mysql2/promise');
const funds = require('../funds_audit');
let pass = 0, fail = 0;
function ok(name, cond, detail) {
  if (cond) { pass++; console.log('OK   ' + name); }
  else { fail++; console.log('FAIL ' + name + (detail ? ' — ' + detail : '')); }
}
(async () => {
  const p = await mysql.createPool({ host: '127.0.0.1', port: 3306, user: 'test', password: 'test@fftime', database: 'zhuque', connectionLimit: 4 });
  const [rows] = await p.query('SELECT advertiser FROM adv_balance ORDER BY advertiser');
  let bad = [];
  for (const r of rows) {
    const b = await funds.breakdown(p, r.advertiser);
    if (!b.reconciled) bad.push(r.advertiser + ':' + b.unexplained_adjustment_cny);
  }
  ok('所有广告主余额均可解释（无未登记差额）', bad.length === 0, bad.join(', '));

  const x = await funds.breakdown(p, '星座');
  ok('测试资金单列（¥2620）', Math.abs(x.test_recharge_cny - 2620) < 0.01, String(x.test_recharge_cny));
  ok('真实资金单列（¥1001）', Math.abs(x.real_recharge_cny - 1001) < 0.01, String(x.real_recharge_cny));
  ok('未解释差额为 0', Math.abs(x.unexplained_adjustment_cny) < 0.001, String(x.unexplained_adjustment_cny));
  ok('已登记调账 ¥66.92', Math.abs(x.documented_adjustment_cny - 66.92) < 0.01, String(x.documented_adjustment_cny));
  ok('余额 = 充值 - 扣费 + 调账', Math.abs(x.balance_cny - (x.recharge_cny - x.charge_cny + x.documented_adjustment_cny)) < 0.01);

  const [adj] = await p.query("SELECT COUNT(*) n FROM adv_balance_adjustment WHERE ref='AUDIT-20261205-BALANCE-GAP'");
  ok('历史差额已登记为可追溯调账流水', Number(adj[0].n) >= 13, String(adj[0].n));
  await p.end();
  console.log('---- ' + pass + ' PASS / ' + fail + ' FAIL ----');
  process.exit(fail ? 1 : 0);
})().catch(e => { console.error('ERR', e.message); process.exit(1); });
