// 手机号注册/登录回归：注册带手机号 → 手机号登录 → 重复手机号拒绝 → 短信能力探测
// 用法: BASE=http://127.0.0.1:8199 node scripts/verify_phone_auth.js
const fs = require('fs'), path = require('path');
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
function ok(n, c, extra) { if (c) { PASS++; console.log('  PASS  ' + n); } else { FAIL++; console.log('  FAIL  ' + n + (extra !== undefined ? '  -> ' + JSON.stringify(extra).slice(0, 200) : '')); } }
async function call(m, p, b) {
  const h = { 'content-type': 'application/json' };
  try {
    const r = await fetch(BASE + p, { method: m, headers: h, body: b ? JSON.stringify(b) : undefined });
    const t = await r.text(); let j = null; try { j = JSON.parse(t); } catch (e) { j = t.slice(0, 160); }
    return { status: r.status, json: j };
  } catch (e) { return { status: 0, json: { error: e.message } }; }
}
(async () => {
  const ts = Date.now();
  const U1 = 'ph' + ts + '@demo.dev', U2 = 'ph2' + ts + '@demo.dev';
  const P = 'Phone#2026', PH1 = '139' + String(ts).slice(-8), PH2 = '138' + String(ts).slice(-8);

  console.log('\n[1] 短信能力探测（未配置时必须如实返回 false）');
  const st = await call('GET', '/api/sms/status');
  ok('status ok', st.status === 200 && typeof st.json.configured === 'boolean', st.json);
  const smsOn = !!st.json.configured;
  ok('provider 字段与 configured 一致', (st.json.provider === '') === !smsOn, st.json);
  const send = await call('POST', '/api/sms/send', { phone: PH1, purpose: 'login' });
  ok(smsOn ? '已配置 → 真实发送' : '未配置 → 503 SMS_NOT_CONFIGURED（不假装能发）',
    smsOn ? send.status === 200 : (send.status === 503 && send.json.code === 'SMS_NOT_CONFIGURED'), send.json);

  console.log('\n[2] 注册带手机号');
  let r = await call('POST', '/api/signup/advertiser', { username: U1, password: P, advertiser: 'phone.demo.app', phone: '12345' });
  ok('非法手机号 -> 400', r.status === 400, r.json);
  r = await call('POST', '/api/signup/advertiser', { username: U1, password: P, advertiser: 'phone.demo.app', phone: PH1 });
  ok('注册 ok', r.status === 200 && r.json.ok, r.json);
  const [[a1]] = await pool.query("SELECT phone FROM accounts WHERE username=? AND type='advertiser' LIMIT 1", [U1]);
  ok('手机号已落库', a1 && a1.phone === PH1, a1);
  r = await call('POST', '/api/signup/advertiser', { username: U2, password: P, advertiser: 'phone2.demo.app', phone: PH1 });
  ok('手机号重复 -> 409 PHONE_TAKEN', r.status === 409 && r.json.code === 'PHONE_TAKEN', r.json);
  r = await call('POST', '/api/signup/advertiser', { username: U2, password: P, advertiser: 'phone2.demo.app', phone: PH2 });
  ok('另一手机号可注册', r.status === 200 && r.json.ok, r.json);

  console.log('\n[3] 用手机号登录（密码方式，零外部依赖）');
  r = await call('POST', '/api/account/login', { username: PH1, password: P, type: 'advertiser' });
  ok('手机号 + 密码 -> 拿到 token', r.status === 200 && !!r.json.token, r.json);
  ok('登录返回正确 scope', r.json.scope === 'phone.demo.app', r.json);
  r = await call('POST', '/api/account/login', { username: PH2, password: 'wrong-pass', type: 'advertiser' });
  ok('错误密码 -> 401', r.status === 401, r.json);
  r = await call('POST', '/api/account/login', { username: '18800000000', password: P, type: 'advertiser' });
  ok('未注册手机号 -> 401', r.status === 401, r.json);

  console.log('\n[4] 同一手机号可拥有两个角色（与邮箱语义一致），但登录必须选身份');
  r = await call('POST', '/api/publisher', { domain: 'ph' + ts + '.demo.app', email: 'pub' + ts + '@demo.dev', password: P, name: 'PH-PUB', phone: PH2 });
  ok('同一手机号可再入驻开发者（双角色，与邮箱同语义）', r.status === 200 && (r.json.api_key || r.json.ok), r.json);
  r = await call('POST', '/api/account/login', { username: PH2, password: P });
  ok('不带 type 登录 -> 409 要求选择角色', r.status === 409 && r.json.need_role === true, r.json);
  r = await call('POST', '/api/account/login', { username: PH2, password: P, type: 'publisher' });
  ok('带 type=publisher 可登录', r.status === 200 && !!r.json.token && r.json.type === 'publisher', r.json);

  console.log('\n[4b] 短信验证码登录全链路（演示模式：demo_code 回显，不真实发短信）');
  if (smsOn) {
    r = await call('POST', '/api/sms/send', { phone: PH2, purpose: 'login' });
    const demoCode = r.json && r.json.demo_code;
    ok('send 返回 demo_code（演示模式）', r.status === 200 && /^\d{6}$/.test(demoCode || ''), r.json);
    if (demoCode) {
      r = await call('POST', '/api/sms/verify', { phone: PH2, code: demoCode, purpose: 'login' });
      ok('正确验证码 -> verify_token', r.status === 200 && !!r.json.verify_token, r.json);
      const vt = r.json && r.json.verify_token;
      if (vt) {
        r = await call('POST', '/api/account/login/sms', { phone: PH2, verify_token: vt, type: 'advertiser' });
        ok('验证码登录 -> 拿到 token', r.status === 200 && !!r.json.token && r.json.type === 'advertiser', r.json);
        r = await call('POST', '/api/account/login/sms', { phone: PH2, verify_token: vt, type: 'advertiser' });
        ok('令牌一次性 -> 重放 401', r.status === 401, r.json);
      }
    }
  } else {
    console.log('  未配置短信服务商，跳过（[1] 已验证明确拒绝，不放假链路）');
  }

  console.log('\n[5] 短信登录端点（未配置服务商时必须明确拒绝，不放假链路）');
  r = await call('POST', '/api/sms/verify', { phone: PH1, code: '123456', purpose: 'login' });
  ok('未发过验证码 -> 400', r.status === 400, r.json);
  r = await call('POST', '/api/account/login/sms', { phone: PH1, verify_token: 'pvt_fake', type: 'advertiser' });
  ok('伪造令牌 -> 401', r.status === 401, r.json);

  console.log('\n[6] 清理');
  await pool.query("DELETE FROM accounts WHERE username IN (?,?) AND type='advertiser'", [U1, U2]);
  await pool.query("DELETE FROM publishers WHERE domain LIKE 'ph%.demo.app'").catch(() => {});
  await pool.query('DELETE FROM adv_balance WHERE advertiser LIKE ?', ['phone%']).catch(() => {});
  await pool.query('DELETE FROM advertiser_profile WHERE advertiser LIKE ?', ['phone%']).catch(() => {});
  await pool.query("DELETE FROM accounts WHERE username=? AND type='publisher'", ['pub' + ts + '@demo.dev']).catch(() => {});
  console.log('  已清理');

  console.log('\n==== ' + PASS + ' PASS / ' + FAIL + ' FAIL ====');
  process.exit(FAIL ? 1 : 0);
})().catch(e => { console.error('脚本异常：', e); process.exit(1); });
