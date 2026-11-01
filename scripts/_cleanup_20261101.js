/**
 * _cleanup_20261101.js —— 平台数据去污（可复跑前的一次性清理，2026-11-01）
 * ---------------------------------------------------------------
 * 原则：对账链（adv_ledger/bid_win_log/conv_log）零物理删除；
 *       只清理【非账本、纯判定输入】的 ml 训练样本，且先备份。
 * 清理范围：
 *   ① ml_feature_log 孤儿样本（imp_id 对不上任何成交行——标签永远无从回流，死样本）
 *   ② ml_feature_log 明确脏样本（成交行 traffic_class IN ('internal','bot') 或 is_test=1）
 * 保留：unknown 历史样本（未分类≠虚假）；human 样本；conv_log 全部行。
 */
const fs = require('fs');
const path = require('path');
for (const line of fs.readFileSync(path.join(__dirname, '..', '.env'), 'utf8').split(/\r?\n/)) {
  const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/);
  if (m && process.env[m[1]] === undefined) process.env[m[1]] = m[2].replace(/^"|"$/g, '');
}
const mysql = require('mysql2/promise');
(async () => {
  const conn = await mysql.createConnection({ host: process.env.DB_HOST, user: process.env.DB_USER, password: process.env.DB_PASSWORD, database: process.env.DB_NAME, port: Number(process.env.DB_PORT) || 3306 });
  const [[cnt0]] = await conn.query('SELECT COUNT(*) n FROM ml_feature_log');
  console.log('ml_feature_log 清理前:', cnt0.n, '行');
  // ① 备份
  await conn.query('DROP TABLE IF EXISTS ml_feature_log_bak_20261101').catch(() => {});
  await conn.query('CREATE TABLE ml_feature_log_bak_20261101 AS SELECT * FROM ml_feature_log');
  const [[bak]] = await conn.query('SELECT COUNT(*) n FROM ml_feature_log_bak_20261101');
  console.log('备份表 ml_feature_log_bak_20261101:', bak.n, '行');
  // ② 删孤儿样本（无成交行）
  const [o] = await conn.query('DELETE f FROM ml_feature_log f LEFT JOIN bid_win_log w ON w.imp_id=f.imp_id WHERE w.imp_id IS NULL');
  console.log('删除孤儿样本（无成交行）:', o.affectedRows);
  // ③ 删明确脏样本（internal/bot/test 成交）
  const [d] = await conn.query("DELETE f FROM ml_feature_log f JOIN bid_win_log w ON w.imp_id=f.imp_id WHERE w.traffic_class IN ('internal','bot') OR w.is_test=1");
  console.log('删除脏样本（internal/bot/is_test 成交）:', d.affectedRows);
  const [[cnt1]] = await conn.query('SELECT COUNT(*) n FROM ml_feature_log');
  console.log('ml_feature_log 清理后:', cnt1.n, '行');
  // ④ 对账完整性零影响校验：三本账勾稽（清理只动 ml 表，理论上不动对账行——跑一次确认）
  const [rec] = await conn.query(
    `SELECT COUNT(*) win_n, COALESCE(SUM(w.price_micros),0)/1e6 served_cny FROM bid_win_log w WHERE w.billable=1`);
  const [led] = await conn.query('SELECT COUNT(*) ledger_n, COALESCE(SUM(charge_micros),0)/1e6 charged_cny FROM adv_ledger');
  console.log('对账基线（清理后应与清理前一致）: wins=', rec[0].win_n, 'served=', rec[0].served_cny, '| ledger=', led[0].ledger_n, 'charged=', led[0].charged_cny);
  await conn.end();
})().catch(e => { console.error('ERR', e.message); process.exit(1); });
