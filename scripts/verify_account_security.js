// 账号安全回归：2FA / 备用码 / 会话吊销 / 子账号 / 登录限流双计数
// 用法: BASE=http://127.0.0.1:8199 node scripts/verify_account_security.js
const fs = require('fs'), path = require('path'), crypto = require('crypto');
const BASE = process.env.BASE || 'http://127.0.0.1:8199';
const envPath = path.join(__dirname, '..', '.env');
if (fs.existsSync(envPath)) fs.readFileSync(envPath, 'utf8').split('\n').forEach(l => {
  const m = l.match(/^\s*([\w.-]+)\s*=\s*(.*)\s*$/); if (m) process.env[m[1]] = m[2].replace(/^["']|["']$/g, '');
});
const mysql = require('mysql2/promise');
const pool = mysql.createPool({
  host: process.env.DB_HOST || '127.0.0.1', port: Number(process.env.DB_PORT || 3306),
  user: process.env.DB_USER || 'test', password: process.env.DB_PASSWORD || 'test@fftime',
  database: process.env.DB_NAME || 'zhuque', connectionLimit: 4
});
let PASS = 0, FAIL = 0;
function ok(n, c, extra) { if (c) { PASS++; console.log('  PASS  ' + n); } else { FAIL++; console.log('  FAIL  ' + n + (extra !== undefined ? '  -> ' + JSON.stringify(extra) : '')); } }
async function call(m, p, body, token, headers) {
  const h = Object.assign({ 'content-type': 'application/json' }, headers || {});
  if (token) h.authorization = 'Bearer ' + token;
  try {
    const r = await fetch(BASE + p, { method: m, headers: h, body: body ? JSON.stringify(body) : undefined });
    const t = await r.text(); let j = null; try { j = JSON.parse(t); } catch (e) { j = t.slice(0, 160); }
    return { status: r.status, json: j };
  } catch (e) { return { status: 0, json: { error: e.message } }; }
}
// TOTP：与服务端同算法（RFC6238, SHA1, 30s）
const B32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
function b32Decode(s) {
  let bits = 0, v = 0; const out = [];
  for (const ch of String(s || '').toUpperCase()) { const i = B32.indexOf(ch); if (i < 0) continue; v = (v << 5) | i; bits += 5; if (bits >= 8) { out.push((v >>> (bits - 8)) & 255); bits -= 8; } }
  return Buffer.from(out);
}
function totpAt(secret, ms) {
  const c = Math.floor(ms / 1000 / 30);
  const msg = Buffer.alloc(8);
  msg.writeUInt32BE(Math.floor(c / 4294967296), 0); msg.writeUInt32BE(c >>> 0, 4);
  const h = crypto.createHmac('sha1', b32Decode(secret)).update(msg).digest();
  const off = h[h.length - 1] & 15;
  const code = ((h[off] & 127) << 24) | ((h[off + 1] & 255) << 16) | ((h[off + 2] & 255) << 8) | (h[off + 3] & 255);
  return String(code % 1000000).padStart(6, '0');
}
(async () => {
  const ts = Date.now();
  const USER = `sec${ts}@demo.dev`, PWD = 'SecTest#2026', ADV = 'sec.demo.app';
  const MEM = `secmember${ts}@demo.dev`;
  const IP = '198.51.100.7';
  let r, j;

  console.log('\n[1] 准备账号');
  r = await call('POST', '/api/signup/advertiser', { username: USER, password: PWD, advertiser: ADV, display: 'SEC-TEST' });
  const [[acc]] = await pool.query("SELECT verify_code FROM accounts WHERE username=? AND type='advertiser' LIMIT 1", [USER]);
  if (acc && acc.verify_code) await call('POST', '/api/signup/verify-email', { username: USER, code: acc.verify_code, type: 'advertiser' });
  r = await call('POST', '/api/account/login', { username: USER, password: PWD, type: 'advertiser' }, null, { 'x-forwarded-for': IP });
  let tok = r.json.token;
  ok('可登录', !!tok, r.json);

  console.log('\n[2] 安全概览');
  r = await call('GET', '/api/account/security/summary', null, tok);
  ok('summary 200', r.status === 200 && r.json.ok, r.json);
  ok('twofa 默认关闭', r.json.twofa && r.json.twofa.enabled === false, r.json.twofa);

  console.log('\n[3] 绑定两步验证');
  r = await call('POST', '/api/account/2fa/setup', {}, tok);
  const secret = r.json.secret;
  ok('setup 返回 secret', !!secret && /^[A-Z2-7]{16}$/.test(secret), r.json);
  ok('otpauth 格式正确', String(r.json.otpauth || '').startsWith('otpauth://totp/'), r.json.otpauth);
  r = await call('POST', '/api/account/2fa/enable', { code: totpAt(secret, Date.now()) }, tok);
  ok('正确动态码可启用', r.status === 200 && r.json.twofa === true, r.json);

  console.log('\n[4] 开启后：必须先拿 challenge 再过动态码');
  r = await call('POST', '/api/account/login', { username: USER, password: PWD, type: 'advertiser' }, null, { 'x-forwarded-for': IP });
  ok('返回 need2fa 而非 token', r.status === 200 && r.json.need2fa === true && !r.json.token, r.json);
  const chal = r.json.challenge;
  r = await call('POST', '/api/account/login/2fa', { challenge: chal, code: '000000' }, null, { 'x-forwarded-for': IP });
  ok('错动态码 -> 401', r.status === 401, r.json);
  r = await call('POST', '/api/account/login/2fa', { challenge: chal, code: totpAt(secret, Date.now()) }, null, { 'x-forwarded-for': IP });
  ok('正确动态码 -> 拿到 token', r.status === 200 && !!r.json.token, r.json);
  const tok2 = r.json.token;

  console.log('\n[5] 备用恢复码');
  r = await call('POST', '/api/account/2fa/backup-codes', {}, tok2);
  const codes = r.json.codes || [];
  ok('生成 10 个备用码', codes.length === 10, codes.length);
  let lg = await call('POST', '/api/account/login', { username: USER, password: PWD, type: 'advertiser' }, null, { 'x-forwarded-for': IP });
  r = await call('POST', '/api/account/login/2fa', { challenge: lg.json.challenge, code: codes[0] }, null, { 'x-forwarded-for': IP });
  ok('备用码可用于登录', r.status === 200 && !!r.json.token, r.json);
  lg = await call('POST', '/api/account/login', { username: USER, password: PWD, type: 'advertiser' }, null, { 'x-forwarded-for': IP });
  r = await call('POST', '/api/account/login/2fa', { challenge: lg.json.challenge, code: codes[0] }, null, { 'x-forwarded-for': IP });
  ok('同一备用码不可复用 -> 401', r.status === 401, r.json);

  console.log('\n[6] 会话（设备）管理');
  lg = await call('POST', '/api/account/login', { username: USER, password: PWD, type: 'advertiser' }, null, { 'x-forwarded-for': IP });
  const live = await call('POST', '/api/account/login/2fa', { challenge: lg.json.challenge, code: totpAt(secret, Date.now()) }, null, { 'x-forwarded-for': IP });
  const tok3 = live.json.token;
  r = await call('GET', '/api/account/sessions', null, tok3);
  ok('会话列表非空', Array.isArray(r.json.items) && r.json.items.length > 0, r.json.items && r.json.items.length);
  ok('会话记录了 IP', String((r.json.items[0] || {}).ip).indexOf('198.51.100') >= 0, r.json.items && r.json.items[0]);
  const sid = r.json.items[0].id;
  r = await call('DELETE', '/api/account/sessions/' + sid, null, tok3);
  ok('吊销返回 ok', r.status === 200 && r.json.ok, r.json);
  await new Promise(s => setTimeout(s, 300));
  r = await call('GET', '/api/account/security/summary', null, tok3);
  ok('被吊销令牌立即失效 -> 401', r.status === 401 && r.json.error === 'session_revoked', r.json);

  console.log('\n[7] 子账号');
  lg = await call('POST', '/api/account/login', { username: USER, password: PWD, type: 'advertiser' }, null, { 'x-forwarded-for': IP });
  const owner = (await call('POST', '/api/account/login/2fa', { challenge: lg.json.challenge, code: totpAt(secret, Date.now()) }, null, { 'x-forwarded-for': IP })).json.token;
  await pool.query("DELETE FROM accounts WHERE username=? AND type='advertiser'", [MEM]);
  r = await call('POST', '/api/account/members', { email: MEM, role: 'analyst', display: '测试成员' }, owner);
  ok('创建成员返回邀请 token', r.status === 200 && !!r.json.invite_token, r.json);
  const iv = r.json.invite_token;
  r = await call('POST', '/api/account/members/accept', { token: iv, password: 'short' });
  ok('弱密码 -> 400', r.status === 400, r.json);
  r = await call('POST', '/api/account/members/accept', { token: iv, password: 'memberpass123' });
  ok('激活成功', r.status === 200 && r.json.ok, r.json);
  r = await call('POST', '/api/account/members/accept', { token: iv, password: 'memberpass123' });
  ok('邀请链接不可重复使用', r.status === 400, r.json);
  r = await call('POST', '/api/account/login', { username: MEM, password: 'memberpass123', type: 'advertiser' }, null, { 'x-forwarded-for': IP });
  const memTok = r.json.token;
  ok('子账号可登录', !!memTok, r.json);
  ok('子账号 scope 继承父账号', r.json.scope === ADV, r.json);
  r = await call('POST', '/api/account/members', { email: 'another' + ts + '@demo.dev', role: 'analyst' }, memTok);
  ok('子账号不能再建子账号 -> 403', r.status === 403, r.json);
  const [[m2]] = await pool.query("SELECT id FROM accounts WHERE username=? AND type='advertiser' LIMIT 1", [MEM]);
  r = await call('POST', '/api/account/members/' + m2.id + '/status', { status: 'disabled' }, owner);
  ok('停用成员 ok', r.status === 200 && r.json.ok, r.json);
  r = await call('POST', '/api/account/login', { username: MEM, password: 'memberpass123', type: 'advertiser' }, null, { 'x-forwarded-for': IP });
  ok('停用后不可登录 -> 403', r.status === 403, r.json);

  console.log('\n[8] 登录限流：IP 与账号双计数');
  let last = 0, tries = 0;
  for (let i = 0; i < 10; i++) {
    const rr = await call('POST', '/api/account/login', { username: USER, password: 'wrong-pass', type: 'advertiser' }, null, { 'x-forwarded-for': IP });
    last = rr.status; tries++;
    if (rr.status === 429) break;
  }
  ok('连续错密码会被锁 -> 429', last === 429, { last, tries });
  const bypass = await call('POST', '/api/account/login', { username: USER, password: 'wrong-pass', type: 'advertiser' }, null, { 'x-forwarded-for': '203.0.113.99' });
  ok('换 X-Forwarded-For 仍被锁（账号计数）', bypass.status === 429, bypass.json);

  console.log('\n[9] 清理');
  await pool.query("DELETE FROM accounts WHERE username IN (?,?) AND type='advertiser'", [USER, MEM]);
  await pool.query("DELETE FROM account_session WHERE username IN (?,?)", [USER, MEM]);
  await pool.query("DELETE FROM account_2fa_backup WHERE username IN (?,?)", [USER, MEM]);
  await pool.query("DELETE FROM account_login_guard WHERE k LIKE 'lg:%'").catch(() => {});
  await pool.query("DELETE FROM adv_balance WHERE advertiser=?", [ADV]).catch(() => {});
  await pool.query("DELETE FROM advertiser_profile WHERE advertiser=?", [ADV]).catch(() => {});
  console.log('  已清理', USER, MEM);

  console.log('\n==== ' + PASS + ' PASS / ' + FAIL + ' FAIL ====');
  process.exit(FAIL ? 1 : 0);
})();
