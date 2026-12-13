// scripts/_chk_bal.js — 只读核对：某个计划的广告主余额与预算、今日花费，以及探针成交的「账本↔胜出行」逐笔一致性
// 用法：node scripts/_chk_bal.js [campaignId=238]
// 说明：探针请求都带 x-test-write（胜出行 is_test=1、真实扣费约 ¥0.008/笔）。平台每 10 分钟的自动隔离任务
//       会把「找不到非测试胜出行」的账本行标 billable=0——探针的账本行因此都会被标，属既有规则，不是孤儿。
'use strict';
const fs = require('fs');
const path = require('path');
const root = path.resolve(__dirname, '..');
for (const line of fs.readFileSync(path.join(root, '.env'), 'utf8').split(/\r?\n/)) {
  const m = line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)\s*$/);
  if (m && process.env[m[1]] === undefined) process.env[m[1]] = m[2].replace(/^["']|["']$/g, '');
}
const mysql = require('mysql2/promise');
const CID = Number(process.argv[2] || 238);
const PROBE = "req_id LIKE 'tr-%' OR req_id LIKE 'vtx-%' OR req_id LIKE 'ins-%' OR req_id LIKE 'ins2-%' OR req_id LIKE 'ka-%'";   // 本组脚本的请求号前缀
(async () => {
  const conn = await mysql.createConnection({ host: process.env.DB_HOST || '127.0.0.1', port: Number(process.env.DB_PORT || 3306),
    user: process.env.DB_USER, password: process.env.DB_PASSWORD, database: process.env.DB_NAME || 'zhuque' });
  const [[c]] = await conn.query('SELECT id,advertiser,status,budget_micros FROM adv_campaign WHERE id=?', [CID]);
  const [[b]] = await conn.query('SELECT balance_micros FROM adv_balance WHERE advertiser=?', [c.advertiser]);
  const [[d]] = await conn.query('SELECT COALESCE(SUM(micros),0) n FROM daily_spend WHERE campaign_id=? AND d=CURDATE()', [CID]);
  console.log(`计划 ${c.id}（广告主 ${c.advertiser}，状态 ${c.status}）：余额 ¥${(Number(b.balance_micros) / 1e6).toFixed(4)}，剩余预算 ¥${(Number(c.budget_micros) / 1e6).toFixed(4)}，今日已花 ¥${(Number(d.n) / 1e6).toFixed(4)}（${Number(d.n) / 8000} 笔探针成交的量）`);
  const [[a]] = await conn.query(`SELECT COUNT(*) n, COALESCE(SUM(charge_micros),0) micros, SUM(insufficient=1) ins, SUM(billable=0) quarantined FROM adv_ledger WHERE campaign_id=? AND (${PROBE})`, [CID]);
  const [[b1]] = await conn.query(`SELECT COUNT(*) n FROM adv_ledger l WHERE l.campaign_id=? AND (${PROBE}) AND NOT EXISTS (SELECT 1 FROM bid_win_log w WHERE w.imp_id=l.imp_id AND w.req_id=l.req_id)`, [CID]);
  const [[b2]] = await conn.query(`SELECT COUNT(*) n FROM (SELECT imp_id,req_id FROM adv_ledger WHERE campaign_id=? AND (${PROBE}) GROUP BY imp_id,req_id HAVING COUNT(*)>1) t`, [CID]);
  const [[b3]] = await conn.query(`SELECT COUNT(*) n FROM bid_win_log w WHERE w.campaign_id=? AND w.billable=1 AND (${PROBE}) AND NOT EXISTS (SELECT 1 FROM adv_ledger l WHERE l.imp_id=w.imp_id AND l.req_id=w.req_id)`, [CID]);
  const [[b4]] = await conn.query(`SELECT COUNT(*) n FROM auction_claim WHERE campaign_id=? AND req_id NOT LIKE 'smk-%' AND NOT EXISTS (SELECT 1 FROM bid_win_log w WHERE w.imp_id=auction_claim.imp_id AND w.req_id=auction_claim.req_id AND w.billable=1)`, [CID]);
  console.log(`探针账本行 ${a.n} 条：实收 ¥${(Number(a.micros) / 1e6).toFixed(4)}，余额不足留痕 ${a.ins || 0} 条，已被自动隔离(billable=0) ${a.quarantined || 0} 条`);
  console.log(`逐笔对账：有账本无胜出行 ${b1.n}（应 0）｜同一(曝光,请求)多账本 ${b2.n}（应 0）｜有计费胜出行无账本 ${b3.n}（应 0）｜有占位无计费胜出行 ${b4.n}（应 0）`);
  await conn.end();
  process.exit((b1.n || b2.n || b3.n || b4.n) ? 1 : 0);
})().catch((e) => { console.error(e && e.message); process.exit(2); });
