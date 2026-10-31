const B = 'http://127.0.0.1:8080';
async function j(method, path, body) {
  const opt = { method, headers: { 'Content-Type': 'application/json' } };
  if (body) opt.body = JSON.stringify(body);
  const r = await fetch(B + path, opt);
  let data; try { data = await r.json(); } catch (e) { data = {}; }
  return { status: r.status, data, cookie: r.headers.get('set-cookie') };
}
(async () => {
  const ts = Date.now();
  // 1. 管理员账号登录
  let a = await j('POST', '/api/account/login', { username: 'admin', password: 'admin123' });
  console.log('1 admin acct login ->', a.status, a.data.type, 'scope=' + a.data.scope, 'token=' + !!a.data.token);
  // 2. 用账号令牌换 cookie（Edit A 修复点：identify 只认静态令牌导致 401）
  let c = await j('POST', '/api/admin/login', { token: a.data.token });
  console.log('2 admin/login(acct token) ->', c.status, JSON.stringify(c.data), 'cookie=' + c.cookie);
  // 3. 需求方自助开户同步建账号（Edit E 修复点：原只建 campaign）
  let adv = await j('POST', '/api/public/advertiser-open', { name: '链路测试', email: 'linkcheck' + ts + '@t.com', cat: 'game', targetCpm: '6' });
  console.log('3 public/advertiser-open ->', adv.status, 'campaign=' + adv.data.campaign_id, 'account=' + JSON.stringify(adv.data.account || null));
  // 4. 媒体入驻返回账号（Edit D：重复入驻不再清空密码）
  let dom = 'linkcheck' + ts + '.com';
  let p1 = await j('POST', '/api/publisher', { domain: dom, name: 'LCK', contact: 'x@x' });
  let p2 = await j('POST', '/api/publisher', { domain: dom, name: 'LCK', contact: 'x@x' });
  console.log('4a publisher 1st ->', p1.status, 'api_key=' + !!p1.data.api_key, 'acct=' + JSON.stringify(p1.data.account || null));
  console.log('4b publisher 2nd ->', p2.status, 'api_key=' + !!p2.data.api_key, 'acct=' + JSON.stringify(p2.data.account || null));
  // 5. 防爆破：同一新用户名连错 5 次应触发 429 锁定
  let bfu = 'bf_test_' + ts, codes = [];
  for (let i = 0; i < 5; i++) { let r = await j('POST', '/api/account/login', { username: bfu, password: 'wrong' + i }); codes.push(r.status); if (i === 4) console.log('5 lockout codes ->', codes.join(','), 'wait=' + r.data.wait); }
  // 6. 错密码首次应为 401（不是 429）
  let w = await j('POST', '/api/account/login', { username: 'nonexistent_' + ts, password: 'x' });
  console.log('6 wrong pass ->', w.status, w.data.error);
  // 7. 登录页 HTML 已更新
  let h = await fetch(B + '/login.html'); let ht = await h.text();
  console.log('7 login.html ->', h.status, 'hasRemember=' + ht.includes('记住我'), 'hasRoles=' + ht.includes('data-r'), 'hasSafeNext=' + ht.includes('safeNext'), 'hasCapsLock=' + ht.includes('CapsLock'));
  console.log('DONE');
})().catch(e => { console.error('ERR', e.message); process.exit(1); });