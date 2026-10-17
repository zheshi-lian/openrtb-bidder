'use strict';
/* 当前 B 类真实客户状态盘点 */
const mysql = require('mysql2/promise');
(async () => {
  const p = await mysql.createPool({ host: '127.0.0.1', port: 3306, user: 'test', password: 'test@fftime', database: 'zhuque', connectionLimit: 2 });
  const [accs] = await p.query("SELECT id,type,username,scope,account_class,producing_mode FROM accounts WHERE account_class='B_external' ORDER BY scope,type");
  console.log('=== B_external 账号（共 ' + accs.length + ' 个）===');
  console.table(accs);
  for (const sc of [...new Set(accs.map(a => a.scope))]) {
    console.log('\n══════ ' + sc + ' ══════');
    const [[bal]] = await p.query('SELECT balance_micros FROM adv_balance WHERE advertiser=?', [sc]);
    const [camps] = await p.query('SELECT id,name,status,review_status,is_test,bid_value,budget_micros,creative_id,target_cpm_micros FROM adv_campaign WHERE advertiser=? ORDER BY id', [sc]);
    console.table(camps.map(c => Object.assign({}, c, {
      预算元: c.budget_micros / 1e6, 目标CPM元: c.target_cpm_micros / 1e6,
    })));
    const [cre] = await p.query('SELECT id,format,title,type,creative_status,impressions,clicks,spend_micros FROM creatives WHERE advertiser=? ORDER BY id', [sc]);
    console.log('素材库（' + cre.length + ' 支）:'); console.table(cre);
    const [[w]] = await p.query('SELECT COUNT(*) n, COALESCE(SUM(price_micros),0) s FROM bid_win_log WHERE publisher=? AND billable=1 AND is_test=0', [sc]);
    const [[sp]] = await p.query("SELECT COUNT(*) n, COALESCE(SUM(charge_micros),0) s FROM adv_ledger WHERE campaign_id IN (SELECT id FROM adv_campaign WHERE advertiser=?)", [sc]);
    const [[er]] = await p.query("SELECT COALESCE(SUM(amount_micros),0) s FROM billing_txn WHERE party_type='publisher' AND party=?", [sc]);
    const [nl] = await p.query("SELECT type, COUNT(*) n, COALESCE(SUM(amount_micros),0) s FROM network_ledger WHERE party=? GROUP BY type", [sc]);
    console.log('  媒体侧：真实计费胜出 ' + w.n + ' 次 / 成交 ¥' + (w.s / 1e6).toFixed(6) + ' / 分成入账 ¥' + (er.s / 1e6).toFixed(6));
    console.log('  广告主侧：扣费 ' + sp.n + ' 笔 / ¥' + (sp.s / 1e6).toFixed(6) + ' / 当前余额 ¥' + (Number((bal && bal.balance_micros) || 0) / 1e6).toFixed(6));
    console.log('  网络流水: ' + JSON.stringify(nl.map(x => ({ type: x.type, n: x.n, 元: +(x.s / 1e6).toFixed(6) }))));
    const [[dual]] = await p.query('SELECT * FROM network_dual WHERE subject=?', [sc]);
    console.log('  双角色登记: ' + JSON.stringify(dual ? { publisher_domain: dual.publisher_domain, advertiser_name: dual.advertiser_name, auto_created: dual.auto_created } : null));
  }
  await p.end();
})().catch(e => { console.error(e.message); process.exit(1); });
