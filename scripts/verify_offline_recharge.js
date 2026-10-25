// 线下合同 · 管理员充值链路回归（生产档位语义 NODE_ENV=production）
// 用法: BASE=http://127.0.0.1:8199 node scripts/verify_offline_recharge.js
const fs = require('fs'), path = require('path');
const BASE = process.env.BASE || 'http://127.0.0.1:8199';
// 必须先读 .env 再 require security，否则令牌签名与服务端不一致（全部 401）
const envPath = path.join(__dirname, '..', '.env');
if (fs.existsSync(envPath)) fs.readFileSync(envPath, 'utf8').split('\n').forEach(l => {
  const m = l.match(/^\s*([\w.-]+)\s*=\s*(.*)\s*$/); if (m) process.env[m[1]] = m[2].replace(/^["']|["']$/g, '');
});
const mysql = require('mysql2/promise');
const security = require('../security');
const pool = mysql.createPool({
  host: process.env.DB_HOST || '127.0.0.1', port: Number(process.env.DB_PORT || 3306),
  user: process.env.DB_USER || 'test', password: process.env.DB_PASSWORD || 'test@fftime',
  database: process.env.DB_NAME || 'zhuque', connectionLimit: 4
});
let PASS = 0, FAIL = 0;
function ok(name, cond, extra) {
  if (cond) { PASS++; console.log('  PASS  ' + name); }
  else { FAIL++; console.log('  FAIL  ' + name + (extra !== undefined ? '  -> ' + JSON.stringify(extra) : '')); }
}
async function call(method, p, body, token) {
  const h = { 'content-type': 'application/json' };
  if (token) h.authorization = 'Bearer ' + token;
  let r; try { r = await fetch(BASE + p, { method, headers: h, body: body ? JSON.stringify(body) : undefined }); }
  catch (e) { return { status: 0, json: { error: e.message } }; }
  const t = await r.text(); let j = null; try { j = JSON.parse(t); } catch (e) { j = t.slice(0, 160); }
  return { status: r.status, json: j };
}
(async () => {
  // 管理员令牌
  const [[adm]] = await pool.query("SELECT username, scope FROM accounts WHERE type='admin' LIMIT 1");
  const adminTok = security.issueToken({ username: adm.username, type: 'admin', scope: adm.scope || '*' });
  console.log('管理员:', adm.username);

  const ts = Date.now();
  const USER = `offline${ts}@demo.dev`, PWD = 'Offline#2026', ADV = 'offline.demo.app';

  console.log('\n[1] 线下收款账户配置（运营侧）');
  let r = await call('PUT', '/api/admin/recharge-info', {
    payee_name: '示例科技有限公司（测试用，验证后会清空）', payee_bank: '招商银行深圳分行',
    payee_account: '6214 8300 0000 0000', payee_swift: 'CMBCCNBS', contract_email: 'ops@example.com',
    min_cny: 1000, eta_note: '核验到账后 1 个工作日内入账', invoice_note: '可开增值税专用发票', method_note: '对公转账'
  }, adminTok);
  ok('PUT recharge-info 200', r.status === 200 && r.json.ok, r.json);
  r = await call('GET', '/api/advertiser/recharge-info', null, adminTok);
  ok('configured=true', r.json && r.json.configured === true, r.json);
  ok('最低金额可读', r.json && r.json.min_cny === 1000, r.json && r.json.min_cny);

  console.log('\n[2] 邮箱验证是不是形同虚设');
  const s = await call('POST', '/api/signup/advertiser', { username: USER, password: PWD, advertiser: ADV, display: 'OFFLINE-TEST' });
  ok('注册响应不再明文回显验证码', !(s.json && s.json.email_verification && s.json.email_verification.code), s.json && s.json.email_verification);
  const bad = await call('POST', '/api/signup/verify-email', { username: USER, code: '000000', type: 'advertiser' });
  ok('错误验证码不回显正确码', bad.status === 400 && bad.json.verify_code === undefined, bad.json);
  const lg = await call('POST', '/api/account/login', { username: USER, password: PWD, type: 'advertiser' });
  const tok = lg.json.token;
  ok('可登录', !!tok);

  console.log('\n[3] 充值申请的门禁');
  r = await call('POST', '/api/advertiser/recharge-request', { amount_cny: 5000, payment_ref: 'HT-2026-001' }, tok);
  ok('未验证邮箱 -> 403 EMAIL_NOT_VERIFIED', r.status === 403 && r.json.code === 'EMAIL_NOT_VERIFIED', r.json);
  const [[acc]] = await pool.query("SELECT verify_code FROM accounts WHERE username=? AND type='advertiser' LIMIT 1", [USER]);
  const v = await call('POST', '/api/signup/verify-email', { username: USER, code: acc.verify_code, type: 'advertiser' });
  ok('用真实验证码可通过', v.status === 200 && v.json.email_verified === true, v.json);
  r = await call('POST', '/api/advertiser/recharge-request', { amount_cny: 500, payment_ref: 'HT-2026-001' }, tok);
  ok('低于最低充值额 -> 400', r.status === 400, r.json);
  r = await call('POST', '/api/advertiser/recharge-request', { amount_cny: 5000 }, tok);
  ok('缺 payment_ref -> 400', r.status === 400, r.json);
  r = await call('POST', '/api/advertiser/recharge-request', { amount_cny: 5000, payment_ref: 'HT-2026-001', invoice_needed: 1 }, tok);
  ok('合规申请 -> 200 pending', r.status === 200 && r.json.status === 'pending', r.json);
  const reqId = r.json.id;

  console.log('\n[4] 运营核验 -> 批准入账');
  const before = await call('GET', '/api/advertiser/balance', null, tok);
  r = await call('POST', '/api/admin/recharge-requests/' + reqId + '/handle', { action: 'approve' }, adminTok);
  ok('批准缺回单号 -> 400', r.status === 400, r.json);
  r = await call('POST', '/api/admin/recharge-requests/' + reqId + '/handle', { action: 'approve', verify_ref: 'BANK-RCPT-778899' }, adminTok);
  ok('带回单号批准 -> 200', r.status === 200 && r.json.ok, r.json);
  const after = await call('GET', '/api/advertiser/balance', null, tok);
  ok('余额增加 ¥5000', Math.abs((after.json.balance_cny || 0) - (before.json.balance_cny || 0) - 5000) < 0.000001,
    { before: before.json.balance_cny, after: after.json.balance_cny });
  const [[fx]] = await pool.query("SELECT note FROM adv_recharge WHERE advertiser=? ORDER BY id DESC LIMIT 1", [ADV]);
  ok('充值流水中留有凭证（客户+回单）', fx && /HT-2026-001/.test(fx.note) && /BANK-RCPT-778899/.test(fx.note), fx && fx.note);
  r = await call('POST', '/api/admin/recharge-requests/' + reqId + '/handle', { action: 'approve', verify_ref: 'BANK-RCPT-778899' }, adminTok);
  ok('重复批准 -> 400', r.status === 400, r.json);

  console.log('\n[5] 管理员直接充值（走同一事务通道）');
  const [lg2] = await pool.query("SELECT username,scope FROM accounts WHERE type='advertiser' AND scope=? LIMIT 1", [ADV]);
  r = await call('POST', '/api/advertiser/recharge', { advertiser: ADV, amount_cny: 100 }, adminTok);
  ok('缺 payment_ref -> 400', r.status === 400, r.json);
  r = await call('POST', '/api/advertiser/recharge', { advertiser: ADV, amount_cny: 100, payment_ref: 'HT-2026-002', note: '年框首笔' }, adminTok);
  ok('凭证齐全 -> 200', r.status === 200 && r.json.ok, r.json);
  const after2 = await call('GET', '/api/advertiser/balance', null, tok);
  ok('余额再增 ¥100', Math.abs((after2.json.balance_cny || 0) - (after.json.balance_cny || 0) - 100) < 0.000001, after2.json);

  console.log('\n[6] 清理：清空示例收款账户 + 删除测试账号');
  await call('PUT', '/api/admin/recharge-info', {
    payee_name: '', payee_bank: '', payee_account: '', payee_swift: '', payee_addr: '',
    contract_email: '14363238@qq.com', min_cny: 1000, eta_note: '', invoice_note: '', method_note: ''
  }, adminTok);
  r = await call('GET', '/api/advertiser/recharge-info', null, adminTok);
  ok('示例账户已清空 configured=false', r.json && r.json.configured === false, r.json);
  await pool.query("DELETE FROM accounts WHERE username=? AND type='advertiser'", [USER]);
  await pool.query("DELETE FROM adv_recharge_request WHERE advertiser=?", [ADV]);
  await pool.query("DELETE FROM adv_balance WHERE advertiser=?", [ADV]);
  await pool.query("DELETE FROM adv_recharge WHERE advertiser=?", [ADV]);
  await pool.query("DELETE FROM advertiser_profile WHERE advertiser=?", [ADV]).catch(() => {});
  await pool.query("DELETE FROM advertiser_settings WHERE advertiser=?", [ADV]).catch(() => {});
  console.log('  已删除测试账号', USER);

  console.log('\n==== ' + PASS + ' PASS / ' + FAIL + ' FAIL ====');
  process.exit(FAIL ? 1 : 0);
})();
