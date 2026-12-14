// scripts/_verify_insufficient_http.js — 验证：账户余额不足时，/ssp/bid 成交路径的整体表现（真实 HTTP）
// 做法：把指定计划所属广告主的余额临时改成 1 微元（真实提交，仍大于 0 以便通过竞价快照的余额筛选）
//       → 发 1 次平时能成交的请求 → 立刻把余额写回原值。
// 核对：不返回广告、不扣钱、不留拍卖占位、胜出行标 billable=0、账本行留痕 insufficient=1；
//       恢复余额后发一个新的请求能正常成交并扣款。
// 留痕：库里会多 1 条 charge_micros=0 / insufficient=1 的账本行和 1 条 billable=0 的胜出行（与真实余额不足时一致）。
// 用法：node scripts/_verify_insufficient_http.js [campaignId=238]
'use strict';
const fs = require('fs');
const path = require('path');
const http = require('http');
const root = path.resolve(__dirname, '..');
const env = {};
for (const line of fs.readFileSync(path.join(root, '.env'), 'utf8').split(/\r?\n/)) {
  const m = line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)\s*$/);
  if (m) env[m[1]] = m[2].replace(/^["']|["']$/g, '');
}
const mysql = require('mysql2/promise');
const CID = Number(process.argv[2] || 238);
let pass = 0, fail = 0;
const check = (name, ok, detail) => { if (ok) pass++; else fail++; console.log((ok ? '  ✓ ' : '  ✗ ') + name + (detail ? '  — ' + detail : '')); };

function post(body) {
  const data = JSON.stringify(body);
  return new Promise((resolve, reject) => {
    const t0 = Number(process.hrtime.bigint() / 1000n) / 1000;
    const req = http.request({ host: '127.0.0.1', port: Number(env.PORT || 8080), path: '/ssp/bid', method: 'POST',
      headers: { 'content-type': 'application/json', 'content-length': Buffer.byteLength(data), 'x-test-write': '1' } }, (res) => {
      const c = []; res.on('data', (d) => c.push(d));
      res.on('end', () => {
        const ms = Number(process.hrtime.bigint() / 1000n) / 1000 - t0;
        let j = null; try { j = JSON.parse(Buffer.concat(c).toString('utf8')); } catch (e) {}
        resolve({ ms, status: res.statusCode, j, blocked: !!(j && j.ext && j.ext.anticheat) });
      });
    });
    req.setTimeout(65000, () => req.destroy(new Error('请求 65 秒未返回')));
    req.on('error', reject); req.end(data);
  });
}
const winBody = (id, impId) => ({
  id, site: { domain: 'dellai.xyz', keywords: 'toys' },
  imp: [{ id: impId, native: {}, bidfloor: 0.5, ext: { cat: 'toys', ad_unit_id: 'au_mw0wcvtwo1c688', ad_type: 'native' } }],
  device: { ua: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36', ip: '127.0.0.1', geo: { country: 'US' } },
  user: {},
});

(async () => {
  const db = await mysql.createConnection({ host: env.DB_HOST || '127.0.0.1', port: Number(env.DB_PORT || 3306),
    user: env.DB_USER, password: env.DB_PASSWORD, database: env.DB_NAME || 'zhuque' });
  if (process.argv[3] !== 'recheck') await require('./_probe_win_e2e_lib.js').waitUnblocked();   // 本机所有测试共用反作弊的每分钟额度，先等它空出来（这一笔会真实成交）
  const [[camp]] = await db.query('SELECT advertiser,status,budget_micros FROM adv_campaign WHERE id=?', [CID]);
  const bal = async () => Number((await db.query('SELECT balance_micros FROM adv_balance WHERE advertiser=?', [camp.advertiser]))[0][0].balance_micros);
  const budget = async () => Number((await db.query('SELECT budget_micros FROM adv_campaign WHERE id=?', [CID]))[0][0].budget_micros);
  const day = async () => Number((await db.query('SELECT COALESCE(SUM(micros),0) n FROM daily_spend WHERE campaign_id=? AND d=CURDATE()', [CID]))[0][0].n);
  // 胜出行/账本行用的是引擎回传的唯一曝光号（不是请求里的 imp.id），所以一律按请求号查
  const ledger = async (imp, req) => (await db.query('SELECT charge_micros,insufficient,billable FROM adv_ledger WHERE req_id=?', [req]))[0][0];
  const winRow = async (imp, req) => (await db.query('SELECT billable,is_test FROM bid_win_log WHERE req_id=?', [req]))[0];
  const claim = async (req) => Number((await db.query('SELECT COUNT(*) n FROM auction_claim WHERE req_id=?', [req]))[0][0].n);
  if (process.argv[3] === 'recheck') {     // 只读复核：node scripts/_verify_insufficient_http.js 238 recheck <上次输出的标签>
    for (const req of ['ins-' + process.argv[4], 'ins2-' + process.argv[4]]) {
      console.log(req, '账本行', JSON.stringify(await ledger('', req)), '胜出行', JSON.stringify(await winRow('', req)), '占位数', await claim(req));
    }
    await db.end(); return;
  }
  const B0 = await bal(), U0 = await budget(), D0 = await day();
  console.log(`计划 ${CID}（广告主 ${camp.advertiser}，状态 ${camp.status}）：余额 ${B0}，预算 ${U0}，今日已花 ${D0}（微元）`);
  const tag = Date.now().toString(36);
  console.log('本次标签', tag, '（事后可用 recheck 模式只读复核）');
  const reqId = 'ins-' + tag, impId = 'ins' + tag;
  let r = null, winMs = 0, restored = false;
  // 保险丝：20 秒后若还没写回（脚本卡住），用「加回差额」的方式再写一次并退出
  const deltaBack = () => db.query('UPDATE adv_balance SET balance_micros=balance_micros+? WHERE advertiser=?', [B0 - 1, camp.advertiser]);
  const safety = setTimeout(() => { if (!restored) deltaBack().catch(() => {}).finally(() => process.exit(4)); }, 20000);
  const tSet = Date.now();
  // 改余额与写回都用「加减差额」而不是写绝对值：窗口期内若有真实充值/扣费，不会被覆盖
  await db.query('UPDATE adv_balance SET balance_micros=balance_micros-? WHERE advertiser=?', [B0 - 1, camp.advertiser]);
  try {
    check('余额已临时改为 1 微元', (await bal()) === 1);
    r = await post(winBody(reqId, impId));
  } finally {
    // 无论请求成功、失败还是抛错，都先把余额写回
    await deltaBack();
    restored = true; clearTimeout(safety);
    winMs = Date.now() - tSet;
  }
  const j = r.j || {};
  if (r.blocked) { console.log('第一笔就被反作弊限流（nbr=3），没走到成交路径 —— 与被测代码无关；余额已原值写回。稍后重跑'); process.exit(3); }
  console.log(`\n余额不足时的那次请求：${r.ms.toFixed(1)}ms status=${r.status} nbr=${j.nbr} seats=${j.seatbid ? j.seatbid.length : '-'}（余额处于临时值的时长 ${winMs}ms）`);
  check('已恢复原余额', (await bal()) === B0, `${await bal()}（应为 ${B0}）`);
  check('不返回广告（nbr=3）', r.status === 200 && Number(j.nbr) === 3 && Array.isArray(j.seatbid) && j.seatbid.length === 0, JSON.stringify(j).slice(0, 160));
  const le = await ledger(impId, reqId);
  check('账本行留痕：insufficient=1、金额 0', !!le && Number(le.insufficient) === 1 && Number(le.charge_micros) === 0, JSON.stringify(le || null));
  const wr = await winRow(impId, reqId);
  check('胜出行存在且 billable=0（没下发广告，不算一次胜出）', wr.length === 1 && Number(wr[0].billable) === 0, JSON.stringify(wr));
  check('没有残留拍卖占位', (await claim(reqId)) === 0);
  check('计划预算未扣', (await budget()) === U0, `${U0} → ${await budget()}`);
  check('今日花费未增加', (await day()) === D0, `${D0} → ${await day()}`);
  check('计划状态未变', Number((await db.query('SELECT status FROM adv_campaign WHERE id=?', [CID]))[0][0].status) === Number(camp.status));

  await new Promise((res) => setTimeout(res, 4000));      // 按真实节奏隔 4 秒再做恢复检查
  const reqId2 = 'ins2-' + tag, impId2 = 'ins2' + tag;
  const r2 = await post(winBody(reqId2, impId2));
  const j2 = r2.j || {};
  console.log(`\n恢复余额后的新请求：${r2.ms.toFixed(1)}ms status=${r2.status} nbr=${j2.nbr || '-'} seats=${j2.seatbid ? j2.seatbid.length : '-'}`);
  check('正常返回广告', r2.status === 200 && Array.isArray(j2.seatbid) && j2.seatbid.length === 1, JSON.stringify(j2).slice(0, 160));
  const le2 = await ledger(impId2, reqId2);
  check('正常扣款：账本行金额 = 余额减少量', !!le2 && Number(le2.insufficient) === 0 && B0 - (await bal()) === Number(le2.charge_micros), `余额 ${B0} → ${await bal()}，账本 ${le2 && le2.charge_micros}`);
  check('胜出行存在且 billable=1', (await winRow(impId2, reqId2)).length === 1 && Number((await winRow(impId2, reqId2))[0].billable) === 1);
  check('拍卖占位保留（这场拍卖已成交）', (await claim(reqId2)) === 1);
  console.log(`\n结果：${pass} 项通过，${fail} 项失败`);
  await db.end();
  process.exit(fail ? 1 : 0);
})().catch(async (e) => { console.error('验证脚本异常:', e && e.message, '—— 若发生在「余额已临时改为 1 微元」之后，请核对广告主余额是否已写回'); process.exit(2); });
