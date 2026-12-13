// scripts/_verify_notify_intxn.js — 验证脚本：扣费核心在「调用方事务里」(inTxn) 的各分支行为
// 全程在一个最终回滚的事务里进行：库里的真实数据不会被改动（结束后用另一条连接复核余额/预算未变）。
// 覆盖：正常扣费 / 账本去重 / 测试链路零金额 / CPA 延迟计费 / 计划不存在 / 余额不足 / 预算不足。
// 另有一条硬约束：inTxn 模式下扣费核心只能用调用方给的连接，不得借用连接池——这里传的连接池是替身，
// 一被借用就报错（不是挂起）。脚本带 45 秒看门狗：到点强制回滚退出，不会长时间占着余额行锁。
// 用法：node scripts/_verify_notify_intxn.js [campaignId=238]
'use strict';
const fs = require('fs');
const path = require('path');
const root = path.resolve(__dirname, '..');
for (const line of fs.readFileSync(path.join(root, '.env'), 'utf8').split(/\r?\n/)) {
  const m = line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)\s*$/);
  if (m && process.env[m[1]] === undefined) process.env[m[1]] = m[2].replace(/^["']|["']$/g, '');
}
const mysql = require('mysql2/promise');
const security = require('../security');
const cache = require('../cache');
const metrics = require('../metrics');
const billing = require('../billing_chain');

const CID = Number(process.argv[2] || 238);
const PRICE = 8000000;                       // CPM micros → 单次曝光 8000 micros
const UNIT = 8000;
let pass = 0, fail = 0;
const check = (name, ok, detail) => { if (ok) pass++; else fail++; console.log((ok ? '  ✓ ' : '  ✗ ') + name + (detail ? '  — ' + detail : '')); };
const sink = () => ({ _r: {}, _s: 200, status(n) { this._s = n; return this; }, json(o) { this._r = o; return this; } });

(async () => {
  const cfg = { host: process.env.DB_HOST || '127.0.0.1', port: Number(process.env.DB_PORT || 3306),
    user: process.env.DB_USER, password: process.env.DB_PASSWORD, database: process.env.DB_NAME || 'zhuque' };
  const conn = await mysql.createConnection(cfg);     // 调用方事务所在连接
  const other = await mysql.createConnection(cfg);    // 独立的另一条连接：验证「未提交的对别人不可见」
  let borrowed = 0;
  const fakePool = {
    getConnection() { borrowed++; return Promise.reject(new Error('inTxn 模式不应借用池连接')); },
    query() { borrowed++; return Promise.reject(new Error('inTxn 模式不应直接用池')); },
  };
  let tier = { test: false };
  billing.attach({ pool: fakePool, cache, metrics, security,
    resolveEffectiveTestMode: () => tier,                 // 测试替身：由各用例决定是否测试链路
    impressionMicros: (p) => Math.round(Number(p) / 1000), bustPace: () => {} });
  let done = false;
  setTimeout(() => {
    if (done) return;
    console.error('看门狗：脚本 45 秒未结束，强制回滚并退出');
    conn.rollback().catch(() => {}).finally(() => process.exit(3));
  }, 45000);

  const [[camp]] = await conn.query('SELECT advertiser,budget_micros FROM adv_campaign WHERE id=?', [CID]);
  const bal = async (c) => Number((await c.query('SELECT balance_micros FROM adv_balance WHERE advertiser=?', [camp.advertiser]))[0][0].balance_micros);
  const budget = async (c) => Number((await c.query('SELECT budget_micros FROM adv_campaign WHERE id=?', [CID]))[0][0].budget_micros);
  const ledger = async (c, imp, req) => (await c.query('SELECT charge_micros,insufficient,billable,billing_mode FROM adv_ledger WHERE imp_id=? AND req_id=?', [imp, req]))[0][0];
  const call = (imp, req, extra) => {
    const body = Object.assign({ cid: String(CID), crid: 2645, impid: imp, reqid: req, price: PRICE, win: true, test: 0 }, extra || {});
    body.sig = security.notifySignature(body);
    const s = sink();
    return billing.notifyCore(body, s, { winJustLogged: true, conn, inTxn: true }).then(() => Object.assign({ _status: s._s }, s._r));
  };
  const tag = Date.now().toString(36);
  const committedBefore = await bal(other);
  let rolledBackOk = false, leftRows = -1;

  try {
    await conn.beginTransaction();

    console.log('A. 正常扣费（生产链路）');
    let r = await call('itxn-a-' + tag, 'itxn-a-' + tag);
    check('返回 counted 且已扣款', r._status === 200 && r.counted === true && r.charged === UNIT && r.insufficient === false, JSON.stringify(r));
    check('事务内：账本行金额=单次曝光金额', Number((await ledger(conn, 'itxn-a-' + tag, 'itxn-a-' + tag)).charge_micros) === UNIT);
    check('事务内：余额已减少（尚未提交，供调用方决定提交/回滚）', (await bal(conn)) - committedBefore === -UNIT, `${committedBefore} → ${await bal(conn)}`);
    check('事务内：计划预算已减少', (await budget(conn)) - Number(camp.budget_micros) === -UNIT);
    check('扣费核心没有自行提交：同一连接看得到未提交的账本行，别的连接看不到', !!(await ledger(conn, 'itxn-a-' + tag, 'itxn-a-' + tag)) && !(await ledger(other, 'itxn-a-' + tag, 'itxn-a-' + tag)));

    console.log('B. 账本去重：同一 (imp_id, req_id) 再来一次');
    r = await call('itxn-a-' + tag, 'itxn-a-' + tag);
    check('返回 dup=true 且不再扣款', r.counted === true && r.dup === true && Number(r.charged) === UNIT, JSON.stringify(r));
    check('去重分支没有回滚调用方的事务（未提交的账本行仍在，余额仍是只扣一次）', !!(await ledger(conn, 'itxn-a-' + tag, 'itxn-a-' + tag)) && (await bal(conn)) - committedBefore === -UNIT);

    console.log('C. 测试链路：零金额记账');
    tier = { test: true, reason: 'stub' };
    r = await call('itxn-c-' + tag, 'itxn-c-' + tag, { test: 1 });
    tier = { test: false };
    check('返回 counted、charged=0、test=true', r.counted === true && r.charged === 0 && r.test === true, JSON.stringify(r));
    const lc = await ledger(conn, 'itxn-c-' + tag, 'itxn-c-' + tag);
    check('账本行存在且金额为 0', !!lc && Number(lc.charge_micros) === 0);
    check('余额与预算没有变化（仍只有 A 的那一次）', (await bal(conn)) - committedBefore === -UNIT && (await budget(conn)) - Number(camp.budget_micros) === -UNIT);

    console.log('D. AI 形态 CPA 计划：胜出暂不扣费');
    const [[g0]] = await conn.query('SELECT goal_type,ad_formats FROM adv_campaign WHERE id=?', [CID]);
    await conn.query("UPDATE adv_campaign SET goal_type='CPA', ad_formats='ai_result' WHERE id=?", [CID]);   // 仅本事务内生效
    r = await call('itxn-d-' + tag, 'itxn-d-' + tag);
    await conn.query('UPDATE adv_campaign SET goal_type=?, ad_formats=? WHERE id=?', [g0.goal_type, g0.ad_formats, CID]);
    check('返回 counted、charged=0、billing_mode=cpa_pending', r.counted === true && r.charged === 0 && r.billing_mode === 'cpa_pending', JSON.stringify(r));
    const ld = await ledger(conn, 'itxn-d-' + tag, 'itxn-d-' + tag);
    check('账本行 billing_mode=cpa_pending 且金额为 0', !!ld && ld.billing_mode === 'cpa_pending' && Number(ld.charge_micros) === 0);
    check('余额与预算没有变化', (await bal(conn)) - committedBefore === -UNIT && (await budget(conn)) - Number(camp.budget_micros) === -UNIT);

    console.log('E. 计划不存在');
    const badBody = { cid: '99999999', crid: 1, impid: 'itxn-e-' + tag, reqid: 'itxn-e-' + tag, price: PRICE, win: true, test: 0 };
    badBody.sig = security.notifySignature(badBody);
    const s4 = sink();
    await billing.notifyCore(badBody, s4, { winJustLogged: true, conn, inTxn: true });
    check('返回 404', s4._s === 404, 'status=' + s4._s);
    check('出错后调用方的事务仍然打开（未提交的 A 账本行仍在，由调用方统一回滚）', !!(await ledger(conn, 'itxn-a-' + tag, 'itxn-a-' + tag)));

    console.log('F. 余额不足');
    const bal0 = await bal(conn);
    await conn.query('UPDATE adv_balance SET balance_micros=0 WHERE advertiser=?', [camp.advertiser]);   // 仅在本事务内生效
    r = await call('itxn-f-' + tag, 'itxn-f-' + tag);
    check('返回 counted 且 insufficient=true、charged=0', r.counted === true && r.insufficient === true && r.charged === 0, JSON.stringify(r));
    const le = await ledger(conn, 'itxn-f-' + tag, 'itxn-f-' + tag);
    check('账本行标记 insufficient=1 且金额为 0（应收口径不虚增）', !!le && Number(le.insufficient) === 1 && Number(le.charge_micros) === 0);
    check('余额仍为 0（没有被扣成负数）', (await bal(conn)) === 0);
    await conn.query('UPDATE adv_balance SET balance_micros=? WHERE advertiser=?', [bal0, camp.advertiser]);

    console.log('G. 计划预算不足（余额够、预算不够）');
    const bud0 = await budget(conn);
    await conn.query('UPDATE adv_campaign SET budget_micros=0 WHERE id=?', [CID]);
    r = await call('itxn-g-' + tag, 'itxn-g-' + tag);
    check('返回 insufficient=true、charged=0', r.counted === true && r.insufficient === true && r.charged === 0, JSON.stringify(r));
    check('余额没有变化', (await bal(conn)) - committedBefore === -UNIT);
    await conn.query('UPDATE adv_campaign SET budget_micros=? WHERE id=?', [bud0, CID]);
    check('扣费核心全程没有借用连接池（只用调用方给的连接）', borrowed === 0, '借用次数=' + borrowed);
  } finally {
    await conn.rollback().catch(() => {});
    done = true;
    await new Promise((res) => setTimeout(res, 300));
    const after = await bal(other), budAfter = Number((await other.query('SELECT budget_micros FROM adv_campaign WHERE id=?', [CID]))[0][0].budget_micros);
    rolledBackOk = after === committedBefore && budAfter === Number(camp.budget_micros);
    console.log(`\n回滚复核（另一条连接读）：余额 ${committedBefore} → ${after}，计划预算 ${camp.budget_micros} → ${budAfter}（${rolledBackOk ? '库内数据未改动' : '异常：数据被改动'}）`);
    const [left] = await other.query('SELECT COUNT(*) n FROM adv_ledger WHERE req_id LIKE ?', ['itxn-%-' + tag]);
    leftRows = Number(left[0].n);
    console.log(`库内残留的测试账本行：${leftRows}（应为 0）`);
    await conn.end(); await other.end();
  }
  check('整体回滚后库内数据未改动', rolledBackOk);
  check('库内没有残留测试账本行', leftRows === 0);
  console.log(`\n结果：${pass} 项通过，${fail} 项失败`);
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error('验证脚本异常:', e && e.message); process.exit(2); });
