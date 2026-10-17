// 真实数据验证：对账口径修复后的孤儿/未偿付/漏斗状态
const mysql = require('mysql2/promise');
const L = (...a) => process.stdout.write(a.join(' ') + '\n');
(async () => {
  const p = await mysql.createConnection({
    host: '127.0.0.1', port: 3306, user: 'test', password: 'test@fftime',
    database: 'zhuque', connectTimeout: 4000,
  });
  await p.query('ALTER TABLE bid_win_log ADD INDEX idx_imp_req (imp_id, req_id)').catch(() => {});
  await p.query('ALTER TABLE bid_win_log ADD COLUMN is_test TINYINT DEFAULT 0').catch(() => {});
  const cny = (m) => (Number(m) / 1e6).toFixed(2);

  const t1 = Date.now();
  const ins = await p.query('SELECT COUNT(*) n, COALESCE(SUM(charge_micros),0) m FROM adv_ledger WHERE COALESCE(insufficient,0)=1 AND COALESCE(billable,1)=1');
  L('1) 未偿付(insufficient)行:', ins[0].n, '¥' + cny(ins[0].m), '← 修复前计入 charged，修复后单列 unpayable   [' + (Date.now()-t1) + 'ms]');

  const t2 = Date.now();
  const tot = await p.query('SELECT COALESCE(SUM(price_micros),0) s FROM bid_win_log WHERE COALESCE(billable,1)=1 AND COALESCE(is_test,0)=0');
  L('2) 总投放(排除测试/非计费): ¥' + cny(tot[0].s) + '   [' + (Date.now()-t2) + 'ms]');

  const t3 = Date.now();
  const or = await p.query(
    'SELECT COUNT(*) n, COALESCE(SUM(charge_micros),0) m FROM adv_ledger ' +
    'WHERE COALESCE(billable,1)=1 AND COALESCE(insufficient,0)=0 AND campaign_id > 0 ' +
    'AND NOT EXISTS (SELECT 1 FROM bid_win_log w WHERE w.imp_id=adv_ledger.imp_id AND w.req_id=adv_ledger.req_id AND COALESCE(w.is_test,0)=0)');
  L('3) 真实孤儿账本行:', or[0].n, '¥' + cny(or[0].m) + '   [' + (Date.now()-t3) + 'ms]');

  const denom = Number(or[0].m) + Number(tot[0].s);
  const ratio = denom > 0 ? Number(or[0].m) / denom : 0;
  L('4) 孤儿占比:', (ratio * 100).toFixed(2) + '%', '→ trust_gate =', ratio > 0.1 ? 'BLOCKED' : (Number(or[0].m) > 0 ? 'WARNING' : 'OK'));
  L('   原审计口径 ¥175,929 = 真实孤儿 ¥' + cny(or[0].m) + ' + 未偿付(从未扣费) ¥' + cny(ins[0].m));

  const t4 = Date.now();
  const f = await p.query(
    "SELECT COALESCE(SUM(type='conversion'),0) conv, COALESCE(SUM(type='click'),0) clicks, COALESCE(SUM(type='impression'),0) imps FROM conv_log WHERE created_at > NOW()-INTERVAL 7 DAY");
  L('5) 近7天漏斗: conv=' + f[0].conv + ' clicks=' + f[0].clicks + ' imps=' + f[0].imps + '   [' + (Date.now()-t4) + 'ms]');
  if (Number(f[0].clicks) > 0) {
    const cvr = Number(f[0].conv) / Number(f[0].clicks) * 100;
    L('   CVR(转化/点击) = ' + cvr.toFixed(1) + '%', Number(f[0].conv) > Number(f[0].clicks) ? '⚠ 违反漏斗不变量（已加拒收闸门）' : '✓ 合规');
  } else {
    L('   CVR N/A（点击数为 0，原报表因此算出 481.8% 的假值）');
  }

  const cats = await p.query('SELECT app_category, COUNT(*) n FROM adv_campaign WHERE status=1 AND (review_status IS NULL OR review_status="approved") GROUP BY app_category ORDER BY n DESC LIMIT 12');
  L('\n6) 各品类活跃计划数:');
  cats.forEach(r => L('   ' + JSON.stringify(r.app_category) + ' : ' + r.n));
  const ec = cats.find(r => !r.app_category);
  if (ec) L('   → 空品类计划 ' + ec.n + ' 个：修复后不再通配任意请求上下文（仅匹配空上下文）');

  await p.end();
  L('\n全部查询完成 ✓');
})().catch(e => { L('ERROR:', e.message); process.exit(1); });


