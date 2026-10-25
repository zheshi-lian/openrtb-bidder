// 线上安全走查：邮箱验证码回显 / 2FA / 限流与 XFF 伪造 / 账号枚举
// 用法: node scripts/walk_security.js
const BASE = process.env.BASE || 'https://dellai.xyz';
const ts = Date.now();
const USER = `walksec${ts}@demo.dev`;
const PWD = 'WalkTest#2026';

async function api(method, path, body, headers) {
  const h = Object.assign({ 'content-type': 'application/json' }, headers || {});
  let r;
  try { r = await fetch(BASE + path, { method, headers: h, body: body ? JSON.stringify(body) : undefined }); }
  catch (e) { return { status: 0, err: e.message }; }
  const t = await r.text();
  let j = null; try { j = JSON.parse(t); } catch (e) { j = t.slice(0, 150); }
  return { status: r.status, json: j };
}
const p = (k, v) => console.log(String(k).padEnd(40), typeof v === 'object' ? JSON.stringify(v).slice(0, 260) : v);

(async () => {
  console.log('=== ', BASE, '===');

  // A. 注册 -> 明文验证码是否在响应里
  const s = await api('POST', '/api/signup/advertiser', {
    username: USER, password: PWD, advertiser: 'walksec.demo.app', display: 'WALK-SEC', app_category: 'productivity'
  });
  p('signup status', s.status);
  const code = s.json && s.json.email_verification && s.json.email_verification.code;
  p('signup 明文验证码回显', code ? '是 -> ' + code : '否');

  // B. 用【错误验证码】调用验证接口，看是否把正确码吐回来
  const bad = await api('POST', '/api/signup/verify-email', { username: USER, code: '000000', type: 'advertiser' });
  p('verify-email(错误码) status', bad.status);
  p('verify-email(错误码) 回显', bad.json);

  // C. 用正确验证码验证
  const ok = await api('POST', '/api/signup/verify-email', { username: USER, code: code || '000000', type: 'advertiser' });
  p('verify-email(正确码)', ok.json && (ok.json.ok + '/' + (ok.json.email_verified || '')));

  // D. 未验证账号能否提交充值申请（门禁是否生效）-> 用另一个未验证账号
  const U2 = `walksec2${ts}@demo.dev`;
  await api('POST', '/api/signup/advertiser', { username: U2, password: PWD, advertiser: 'walksec2.demo.app' });
  const lg = await api('POST', '/api/account/login', { username: U2, password: PWD, type: 'advertiser' });
  const tk2 = lg.json && lg.json.token;
  p('未验证账号可登录', !!tk2);
  p('  email_verified', lg.json && lg.json.email_verified);
  const rr = await api('POST', '/api/advertiser/recharge-request', { amount_cny: 500 }, { authorization: 'Bearer ' + tk2 });
  p('未验证账号提交充值申请', rr.status + ' ' + JSON.stringify(rr.json).slice(0, 120));

  // E. 2FA / 账号安全端点存在性
  for (const x of ['/api/account/2fa/status', '/api/account/2fa/setup', '/api/account/sessions', '/api/account/me']) {
    const r = await api('GET', x, null, { authorization: 'Bearer ' + tk2 });
    p('probe ' + x, r.status);
  }

  // F. 登录限流与 XFF 伪造：连续错误密码 + 每次换 X-Forwarded-For
  let last = null;
  for (let i = 0; i < 8; i++) {
    last = await api('POST', '/api/account/login', { username: U2, password: 'wrong-password' },
      { 'x-forwarded-for': `203.0.113.${100 + i}` });
    if (last.status === 429) break;
  }
  p('连续错密(每次换XFF) 最终状态', last.status + ' ' + JSON.stringify(last.json).slice(0, 140));
  const after = await api('POST', '/api/account/login', { username: U2, password: PWD, type: 'advertiser' });
  p('限流后正确密码仍可登录', after.status);

  // G. 账号枚举：不存在的账号 vs 密码错误，返回是否可区分
  const e1 = await api('POST', '/api/account/login', { username: 'nobody-zzz-' + ts + '@demo.dev', password: 'x' });
  const e2 = await api('POST', '/api/account/login', { username: U2, password: 'x' });
  p('不存在账号响应', e1.status + ' ' + JSON.stringify(e1.json).slice(0, 100));
  p('密码错误响应', e2.status + ' ' + JSON.stringify(e2.json).slice(0, 100));

  console.log('\n测试账号（可 SQL 清理）:', USER, '/', U2);
})();
