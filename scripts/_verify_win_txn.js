// scripts/_verify_win_txn.js — 验证脚本：成交关键段（占位 + 胜出行 + 扣费 单事务）的账务正确性
// 做三件事（全部用库里的实际行核对，不看接口自述）：
//   ① 正常成交一次：占位 1 行、胜出行 1 行(billable=1)、账本 1 行，余额与计划预算各恰好扣「单次曝光金额」；
//   ② 用同一个请求 id 重放：仍返回广告，但 ext.dup_auction=true，账本不新增、余额不再减少，胜出行多一条 billable=0 的审计行；
//   ③ 一致性扫描：最近 N 分钟内本脚本前缀的每一笔账本行都能找到同 (imp_id, req_id) 的胜出行，反之亦然。
// 用法：node scripts/_verify_win_txn.js [campaignId=238]   （会真实成交 1 次，约 ¥0.008）
const fs = require('fs');
const path = require('path');
const http = require('http');
const mysql = require('mysql2/promise');

const root = path.resolve(__dirname, '..');
const env = {};
for (const line of fs.readFileSync(path.join(root, '.env'), 'utf8').split(/\r?\n/)) {
  const m = line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)\s*$/);
  if (m) env[m[1]] = m[2].replace(/^["']|["']$/g, '');
}
const CID = Number(process.argv[2] || 238);
const PREFIX = 'vtx-' + Date.now().toString(36) + '-';
let pass = 0, fail = 0;
const check = (name, ok, detail) => { if (ok) pass++; else fail++; console.log((ok ? '  ✓ ' : '  ✗ ') + name + (detail ? '  — ' + detail : '')); };

function bid(reqId, impId) {
  const body = JSON.stringify({
    id: reqId, site: { domain: 'dellai.xyz', keywords: 'toys' },
    imp: [{ id: impId, native: {}, bidfloor: 0.5, ext: { cat: 'toys', ad_unit_id: 'au_mw0wcvtwo1c688', ad_type: 'native' } }],
    device: { ua: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36', ip: '127.0.0.1', geo: { country: 'US' } },
    user: {},
  });
  return new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port: Number(env.PORT || 8080), path: '/ssp/bid', method: 'POST',
      headers: { 'content-type': 'application/json', 'content-length': Buffer.byteLength(body), 'x-test-write': '1' } }, (res) => {
      const c = []; res.on('data', (d) => c.push(d));
      res.on('end', () => {
        let j = null; try { j = JSON.parse(Buffer.concat(c).toString('utf8')); } catch (e) {}
        if (j && j.ext && j.ext.anticheat) return reject(new Error('请求被反作弊限流（nbr=3），没走到成交路径 —— 与被测代码无关'));
        resolve(j);
      });
    });
    req.on('error', reject); req.end(body);
  });
}

(async () => {
  const conn = await mysql.createConnection({ host: env.DB_HOST || '127.0.0.1', port: Number(env.DB_PORT || 3306),
    user: env.DB_USER || 'test', password: env.DB_PASSWORD, database: env.DB_NAME || 'zhuque' });
  await require('./_probe_win_e2e_lib.js').waitUnblocked();     // 本机所有测试共用反作弊的每分钟额度，先等它空出来（这一笔会真实成交）
  const money = async () => {
    const [[c]] = await conn.query('SELECT advertiser,budget_micros FROM adv_campaign WHERE id=?', [CID]);
    const [[a]] = await conn.query('SELECT balance_micros FROM adv_balance WHERE advertiser=?', [c.advertiser]);
    return { budget: Number(c.budget_micros), balance: Number(a.balance_micros), advertiser: c.advertiser };
  };
  const rows = async (reqId) => ({
    claim: (await conn.query('SELECT imp_id,campaign_id FROM auction_claim WHERE req_id=?', [reqId]))[0],
    win: (await conn.query('SELECT imp_id,billable,is_test,price_micros FROM bid_win_log WHERE req_id=? ORDER BY id', [reqId]))[0],
    ledger: (await conn.query('SELECT imp_id,charge_micros,insufficient,billable FROM adv_ledger WHERE req_id=? ORDER BY id', [reqId]))[0],
  });

  const before = await money();
  const reqId = PREFIX + 'a', impA = 'vtxa' + Date.now().toString(36).slice(-5);
  const r1 = await bid(reqId, impA);
  const b1 = r1 && r1.seatbid && r1.seatbid[0] && r1.seatbid[0].bid[0];
  console.log(`① 正常成交  req=${reqId}`);
  check('返回了广告', !!b1, b1 ? 'crid=' + b1.crid + ' price=' + b1.price : JSON.stringify(r1).slice(0, 160));
  await new Promise((r) => setTimeout(r, 400));   // 等各模块的异步旁路写完
  const a1 = await rows(reqId), m1 = await money();
  const unit = b1 ? Math.round(Number(b1.price) / 1000) : 0;   // 单次曝光金额 = CPM micros / 1000
  check('拍卖占位恰好 1 行', a1.claim.length === 1, a1.claim.length + ' 行');
  check('胜出行恰好 1 行且 billable=1', a1.win.length === 1 && Number(a1.win[0].billable) === 1, JSON.stringify(a1.win));
  check('账本行恰好 1 行、金额=单次曝光金额、非不足', a1.ledger.length === 1 && Number(a1.ledger[0].charge_micros) === unit && Number(a1.ledger[0].insufficient) === 0, JSON.stringify(a1.ledger));
  check('胜出行与账本行的 imp_id 一致', a1.win.length === 1 && a1.ledger.length === 1 && a1.win[0].imp_id === a1.ledger[0].imp_id);
  check('余额恰好减少单次曝光金额', m1.balance - before.balance === -unit, `${before.balance} → ${m1.balance}（应为 -${unit}）`);
  check('计划预算恰好减少单次曝光金额', m1.budget - before.budget === -unit, `${before.budget} → ${m1.budget}（应为 -${unit}）`);

  console.log(`② 同一请求 id 重放  req=${reqId}`);
  const r2 = await bid(reqId, 'vtxb' + Date.now().toString(36).slice(-5));   // 重放：同一 req_id、不同 imp_id
  const b2 = r2 && r2.seatbid && r2.seatbid[0] && r2.seatbid[0].bid[0];
  await new Promise((r) => setTimeout(r, 400));
  const a2 = await rows(reqId), m2 = await money();
  check('重放仍返回广告', !!b2, b2 ? 'crid=' + b2.crid : JSON.stringify(r2).slice(0, 160));
  check('重放被标记 dup_auction', !!(b2 && b2.ext && b2.ext.dup_auction), b2 && b2.ext ? 'dup_auction=' + b2.ext.dup_auction : '');
  check('重放后账本仍只有 1 行（没有二次扣费）', a2.ledger.length === 1, a2.ledger.length + ' 行');
  check('重放后余额不再变化', m2.balance === m1.balance, `${m1.balance} → ${m2.balance}`);
  check('重放后占位仍只有 1 行', a2.claim.length === 1, a2.claim.length + ' 行');
  check('重放的胜出行为审计留痕：共 2 行、第 2 行 billable=0', a2.win.length === 2 && Number(a2.win[1].billable) === 0 && Number(a2.win[0].billable) === 1, JSON.stringify(a2.win));

  console.log('③ 最近 60 分钟内，本会话探针（tr-/vtx- 前缀）的账本行与胜出行逐笔对照');
  const [lg] = await conn.query("SELECT imp_id,req_id,charge_micros,insufficient,billable FROM adv_ledger WHERE req_id LIKE 'tr-%' OR req_id LIKE 'vtx-%'");
  const [wn] = await conn.query("SELECT imp_id,req_id,billable FROM bid_win_log WHERE req_id LIKE 'tr-%' OR req_id LIKE 'vtx-%'");
  const winKeys = new Set(wn.map((w) => w.imp_id + '|' + w.req_id));
  const ledKeys = new Map(lg.map((l) => [l.imp_id + '|' + l.req_id, l]));
  const orphanLedger = lg.filter((l) => !winKeys.has(l.imp_id + '|' + l.req_id));
  // 胜出行里 billable=1 的都应有账本；billable=0 的是重放/未成交的审计行，可以没有
  const chargedWin = wn.filter((w) => Number(w.billable) === 1);
  const winWithoutLedger = chargedWin.filter((w) => !ledKeys.has(w.imp_id + '|' + w.req_id));
  console.log(`  样本：账本 ${lg.length} 行，胜出行 ${wn.length} 行（其中 billable=1 的 ${chargedWin.length} 行）`);
  check('没有「有账本却没有胜出行」的孤儿账本', orphanLedger.length === 0, orphanLedger.length ? orphanLedger.slice(0, 3).map((l) => l.req_id).join(', ') : `${lg.length} 行全部有对应胜出行`);
  check('每条 billable=1 的胜出行都有账本行', winWithoutLedger.length === 0, winWithoutLedger.length ? winWithoutLedger.slice(0, 3).map((w) => w.req_id + '@' + w.req_id).join(', ') : `${chargedWin.length} 行全部有对应账本`);
  const dupLedger = new Map(); for (const l of lg) { const k = l.imp_id + '|' + l.req_id; dupLedger.set(k, (dupLedger.get(k) || 0) + 1); }
  check('没有重复的 (imp_id, req_id) 账本行', ![...dupLedger.values()].some((n) => n > 1));

  console.log(`\n结果：${pass} 项通过，${fail} 项失败`);
  await conn.end();
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error('验证脚本异常:', e.message); process.exit(2); });
