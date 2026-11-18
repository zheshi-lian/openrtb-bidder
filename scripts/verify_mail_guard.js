// 发信护栏回归：模拟邮箱（@demo.dev 等）绝不走真实 SMTP，改为本地回显验证码。
// 用法: BASE=http://localhost:8080 node scripts/verify_mail_guard.js
// 背景：真实 SMTP 已配置，回归脚本用 @demo.dev 注册 → 验证码邮件硬退信到运营真实邮箱。
const fs = require('fs'), path = require('path');
const BASE = process.env.BASE || 'http://localhost:8080';
const envPath = path.join(__dirname, '..', '.env');
if (fs.existsSync(envPath)) fs.readFileSync(envPath, 'utf8').split('\n').forEach(l => {
  const m = l.match(/^\s*([\w.-]+)\s*=\s*(.*)\s*$/); if (m) process.env[m[1]] = m[2].replace(/^["']|["']$/g, '');
});
const mysql = require('mysql2/promise');
let PASS = 0, FAIL = 0;
function ok(n, c, x) { if (c) { PASS++; console.log('  PASS  ' + n); } else { FAIL++; console.log('  FAIL  ' + n + '  -> ' + JSON.stringify(x)); } }
async function post(p, b) {
  const r = await fetch(BASE + p, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(b) });
  return { status: r.status, json: await r.json().catch(() => ({})) };
}
(async () => {
  const g = require('../mail_guard');
  console.log('\n[0] 纯函数护栏');
  ok('@demo.dev 识别为模拟邮箱', g.isMockEmail('ph1@demo.dev'));
  ok('@test.com 识别为模拟邮箱', g.isMockEmail('e2e@test.com'));
  ok('真实邮箱不误判', !g.isMockEmail('lihuan_3920@163.com') && !g.isMockEmail('a@b.cn'));
  ok('模拟邮箱不可真实发信', !g.canSendRealMail('x@demo.dev'));

  const ts = Date.now();
  const mock = 'mg' + ts + '@demo.dev';
  const scope = 'mg' + ts + '.demo.app';

  console.log('\n[1] 模拟邮箱注册：验证码回显、不真实发信');
  let r = await post('/api/signup/advertiser', { username: mock, password: 'MailGuard#2026', advertiser: scope, phone: '' });
  ok('注册成功', r.status === 200 && r.json.ok, r.json);
  const ev = (r.json || {}).email_verification || {};
  ok('sent_via=mock-echo（未走 SMTP）', ev.sent_via === 'mock-echo', ev);
  ok('sent_to 为空（未谎称已发送）', !ev.sent_to, ev);
  ok('验证码本地回显', /^\d{6}$/.test(String(ev.code || '')), ev);

  console.log('\n[2] 模拟邮箱重发验证码：同样回显、不真发');
  r = await post('/api/signup/resend-verify', { username: mock, type: 'advertiser' });
  ok('sent_via=mock-echo', r.json && r.json.sent_via === 'mock-echo', r.json);

  console.log('\n[2b] 回显验证码可完成验证（用重发后的最新码）');
  const latestCode = (r.json || {}).code || ev.code;
  if (latestCode) {
    r = await post('/api/signup/verify-email', { username: mock, code: latestCode, type: 'advertiser' });
    ok('回显验证码可完成验证', r.status === 200 && r.json.ok !== false, r.json);
  }

  console.log('\n[3] 模拟邮箱订阅类接口：拒绝（不会硬退信）');
  r = await post('/api/astro/subscribe', { email: mock, product: 'astro', sign: 'aries' });
  ok('订阅被拒', r.status === 400, r.json);

  console.log('\n[4] 清理');
  const pool = mysql.createPool({ host: process.env.DB_HOST || '127.0.0.1', port: Number(process.env.DB_PORT || 3306),
    user: process.env.DB_USER || 'test', password: process.env.DB_PASSWORD || 'test@fftime', database: process.env.DB_NAME || 'zhuque' });
  await pool.query('DELETE FROM accounts WHERE username=? AND type="advertiser"', [mock]).catch(() => {});
  await pool.query('DELETE FROM adv_balance WHERE advertiser=?', [scope]).catch(() => {});
  await pool.end();
  console.log('  已清理测试账号');

  console.log('\n==== ' + PASS + ' PASS / ' + FAIL + ' FAIL ====');
  process.exit(FAIL ? 1 : 0);
})().catch(e => { console.error('脚本异常：', e); process.exit(1); });
