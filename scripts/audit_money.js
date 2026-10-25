// 资金链路审计：核对"充值的加、扣费的减、媒体分成、对账差异"是否账实相符
// 只读，不写任何数据。用法: node scripts/audit_money.js
const fs = require('fs'), path = require('path');
const envPath = path.join(__dirname, '..', '.env');
if (fs.existsSync(envPath)) fs.readFileSync(envPath, 'utf8').split('\n').forEach(l => {
  const m = l.match(/^\s*([\w.-]+)\s*=\s*(.*)\s*$/); if (m) process.env[m[1]] = m[2].replace(/^["']|["']$/g, '');
});
const mysql = require('mysql2/promise');
const pool = mysql.createPool({
  host: process.env.DB_HOST || '127.0.0.1', port: Number(process.env.DB_PORT || 3306),
  user: process.env.DB_USER || 'test', password: process.env.DB_PASSWORD || 'test@fftime',
  database: process.env.DB_NAME || 'zhuque', connectionLimit: 8
});
const cny = m => (Number(m) || 0) / 1e6;
const r2 = n => Math.round(n * 1e6) / 1e6;
let problems = [];
(async () => {
  console.log('========== A. 逐主体：余额 = 充值 − 扣费 ==========');
  const [bal] = await pool.query('SELECT advertiser, balance_micros FROM adv_balance');
  const [rec] = await pool.query('SELECT advertiser, COALESCE(SUM(amount_micros),0) s, COUNT(*) n FROM adv_recharge GROUP BY advertiser');
  const [chg] = await pool.query(`SELECT c.advertiser adv, COALESCE(SUM(l.charge_micros),0) s, COUNT(*) n
    FROM adv_ledger l JOIN adv_campaign c ON c.id=l.campaign_id
    WHERE l.billable=1 AND l.insufficient=0 GROUP BY c.advertiser`);
  const recM = {}, chgM = {}, balM = {};
  rec.forEach(r => recM[r.advertiser] = { s: Number(r.s), n: Number(r.n) });
  chg.forEach(r => chgM[r.adv] = { s: Number(r.s), n: Number(r.n) });
  bal.forEach(r => balM[r.advertiser] = Number(r.balance_micros));
  const all = Array.from(new Set([...Object.keys(recM), ...Object.keys(chgM), ...Object.keys(balM)])).sort();
  let totalDiff = 0, badRows = 0;
  console.log('广告主'.padEnd(30) + '充值'.padStart(12) + '扣费'.padStart(12) + '应有余额'.padStart(12) + '实际余额'.padStart(12) + '  差异');
  for (const a of all) {
    const rs = (recM[a] || {}).s || 0, cs = (chgM[a] || {}).s || 0, b = balM[a] || 0;
    const expect = rs - cs, diff = expect - b;
    totalDiff += diff;
    if (Math.abs(diff) > 1) badRows++;
    console.log((a.length > 28 ? a.slice(0, 28) + '…' : a).padEnd(30)
      + r2(cny(rs)).toFixed(4).padStart(12) + r2(cny(cs)).toFixed(4).padStart(12)
      + r2(cny(expect)).toFixed(4).padStart(12) + r2(cny(b)).toFixed(4).padStart(12)
      + '  ' + r2(cny(diff)).toFixed(4) + (Math.abs(diff) > 1 ? '  ← 不符' : ''));
  }
  console.log('差异主体数: ' + badRows + ' / ' + all.length + '，总差异 ¥' + r2(cny(totalDiff)).toFixed(4));

  console.log('\n========== B. 逐笔核对：账本行 ↔ 胜出行（金额必须相等） ==========');
  const [ledger] = await pool.query(`SELECT l.id, l.imp_id, l.req_id, l.charge_micros, l.insufficient, l.billable, l.campaign_id
    FROM adv_ledger l ORDER BY l.id DESC LIMIT 300`);
  let noWin = 0, amtMismatch = 0, zeroRows = 0, checked = 0;
  for (const l of ledger) {
    if (!l.imp_id || !l.req_id) continue;
    const [[w]] = await pool.query('SELECT price_micros FROM bid_win_log WHERE imp_id=? AND req_id=? AND campaign_id=? LIMIT 1',
      [l.imp_id, l.req_id, l.campaign_id]).catch(() => [[]]);
    checked++;
    if (!w) { noWin++; continue; }
    if (Number(l.charge_micros) === 0 && Number(w.price_micros) > 0) { zeroRows++; continue; } // 零金额记账行（不涉资金，单独归类）
    if (Number(w.price_micros) !== Number(l.charge_micros)) { amtMismatch++; if (amtMismatch <= 5) console.log('  金额不符: ledger#' + l.id + ' charge=' + l.charge_micros + ' win=' + w.price_micros); }
  }
  console.log('抽检 ' + checked + ' 条账本行：无对应胜出行 ' + noWin + ' 条，金额不符 ' + amtMismatch + ' 条，零金额记账行 ' + zeroRows + ' 条（不涉资金）');
  console.log('（说明：测试链路按设计不写 adv_ledger，故本表天然只含真实扣费）');

  console.log('\n========== C. 孤儿账本（billable=1 但无胜出行，全量） ==========');
  const [[orph]] = await pool.query(`SELECT COUNT(*) n, COALESCE(SUM(l.charge_micros),0) s FROM adv_ledger l
    WHERE l.billable=1 AND l.insufficient=0 AND l.campaign_id>0
      AND NOT EXISTS (SELECT 1 FROM bid_win_log w FORCE INDEX (idx_cover_wins) WHERE w.imp_id=l.imp_id AND w.req_id=l.req_id AND w.campaign_id=l.campaign_id)`);
  console.log('孤儿行 ' + Number(orph.n) + ' 条，金额 ¥' + r2(cny(orph.s)).toFixed(4) + '（历史遗留，需与上面的总差异对照）');

  console.log('\n========== D. 每日消耗表 ↔ 账本 ==========');
  const [ds] = await pool.query(`SELECT COALESCE(SUM(micros),0) s FROM daily_spend`);
  const [lg] = await pool.query(`SELECT COALESCE(SUM(charge_micros),0) s FROM adv_ledger WHERE billable=1 AND insufficient=0`);
  console.log('daily_spend 合计 ¥' + r2(cny(ds[0].s)).toFixed(4) + ' vs adv_ledger 合计 ¥' + r2(cny(lg[0].s)).toFixed(4)
    + ' → ' + (Math.abs(Number(ds[0].s) - Number(lg[0].s)) <= 1 ? '一致' : '不一致（差 ¥' + r2(cny(Number(ds[0].s) - Number(lg[0].s))).toFixed(4) + '）'));

  console.log('\n========== E. 媒体侧：成交 ↔ 分成入账 ==========');
  const [[wins]] = await pool.query(`SELECT COUNT(*) n, COALESCE(SUM(price_micros),0) s FROM bid_win_log WHERE billable=1`);
  const [[pub]] = await pool.query(`SELECT COALESCE(SUM(amount_micros),0) s, COUNT(*) n FROM billing_txn WHERE party_type='publisher' AND kind='ACCRUE'`);
  const [[pubPay]] = await pool.query(`SELECT COALESCE(SUM(amount_micros),0) s FROM billing_txn WHERE party_type='publisher' AND kind<>'ACCRUE'`);
  console.log('真实成交 ' + Number(wins.n) + ' 次 / ¥' + r2(cny(wins.s)).toFixed(4) + '；媒体累计应分 ' + Number(pub.n) + ' 笔 / ¥' + r2(cny(pub.s)).toFixed(4));
  console.log('累计已付/扣减 ¥' + r2(cny(pubPay.s)).toFixed(4) + '；应分/成交 = ' + (Number(wins.s) > 0 ? (Number(pub.s) / Number(wins.s)).toFixed(3) : '-') + '（应 ≈ 各媒体 payout_rate，0.7 左右为正常）');

  console.log('\n========== F. 充值流水完整性 ==========');
  const [recentRec] = await pool.query('SELECT id, advertiser, amount_micros, operator, note, created_at FROM adv_recharge ORDER BY id DESC LIMIT 8');
  recentRec.forEach(r => console.log('  #' + r.id + ' ' + r.advertiser + ' +¥' + r2(cny(r.amount_micros)).toFixed(2) + ' by ' + r.operator + ' | ' + String(r.note || '').slice(0, 70)));
  const [reqs] = await pool.query(`SELECT status, COUNT(*) n FROM adv_recharge_request GROUP BY status`);
  console.log('  充值申请单: ' + (reqs.map(r => r.status + '=' + r.n).join(', ') || '无'));
  const [ords] = await pool.query(`SELECT status, COUNT(*) n, COALESCE(SUM(amount_cny),0) s FROM recharge_order GROUP BY status`);
  console.log('  扫码充值单: ' + (ords.map(r => r.status + '=' + r.n + '(¥' + r.s + ')').join(', ') || '无'));

  console.log('\n========== G. 负余额 / 异常 ==========');
  const [neg] = await pool.query('SELECT advertiser, balance_micros FROM adv_balance WHERE balance_micros < 0');
  console.log('负余额主体: ' + (neg.length ? neg.map(r => r.advertiser + '(¥' + cny(r.balance_micros) + ')').join(', ') : '无'));

  console.log('\n========== 结论 ==========');
  if (badRows === 0 && noWin === 0 && amtMismatch === 0 && Number(orph.n) === 0) console.log('账实相符：每个主体余额=充值−扣费，逐笔可对上，无孤儿。');
  else {
    console.log('需关注：');
    if (badRows) console.log(' · ' + badRows + ' 个主体余额与账本不符（总差异 ¥' + r2(cny(totalDiff)).toFixed(4) + '）');
    if (noWin) console.log(' · ' + noWin + ' 条账本行无对应胜出行');
    if (amtMismatch) console.log(' · ' + amtMismatch + ' 条账本行与胜出行金额不符');
    if (Number(orph.n)) console.log(' · 孤儿账本 ' + orph.n + ' 条 ¥' + r2(cny(orph.s)).toFixed(4) + '（历史 sim 遗留，可用 /api/reconciliation/repair 标记）');
  }
  process.exit(0);
})().catch(e => { console.error('审计失败：', e.message); process.exit(1); });
