// 三角色真实动态走查：注册 → 登录 → 令牌 → 角色受限接口 → 越权校验 → 清理
// 仅用于演示环境验证，会在数据库中创建带 walk_ 前缀的临时账号并删除。
const BASE = 'http://localhost:8080';
const ts = Date.now();
const PASS = 'WalkTest123';

async function call(method, path, { body, token } = {}) {
  const headers = { 'Content-Type': 'application/json' };
  if (token) headers.Authorization = 'Bearer ' + token;
  const r = await fetch(BASE + path, { method, headers, body: body ? JSON.stringify(body) : undefined });
  let data = null;
  try { data = await r.json(); } catch (e) {}
  return { status: r.status, data };
}
const ok = (c) => (c ? '✅' : '❌');
const line = (label, cond, extra = '') => console.log(`  ${ok(cond)} ${label}${extra ? ' — ' + extra : ''}`);

(async () => {
  if (typeof fetch === 'undefined') { console.error('需要 Node 18+（含全局 fetch）'); process.exit(2); }
  console.log('\n========== 三角色动态走查 / 3-Role Live Walkthrough ==========\n');

  // ---------- 1) 广告主 Advertiser ----------
  console.log('【广告主 · Advertiser — 对标 AppLovin ADVERTISE】');
  const advUser = `walk_adv_${ts}@applink.dev`, advScope = `WalkTestBrand${ts}`;
  const s1 = await call('POST', '/api/signup/advertiser', { body: {
    username: advUser, password: PASS, advertiser: advScope, display: '走查测试广告主',
    landing_url: 'https://walktest.dev', goal: 'install', app_category: 'tools' } });
  const advSignedUp = s1.status === 200 && s1.data && s1.data.ok && !!s1.data.token;
  line('① 自助注册 /api/signup/advertiser 成功并拿到令牌', advSignedUp, `acct=${s1.data && s1.data.account && s1.data.account.account_code}`);

  const l1 = await call('POST', '/api/account/login', { body: { username: advUser, password: PASS, type: 'advertiser' } });
  const advToken = l1.data && l1.data.token;
  line('② 登录 /api/account/login 成功', l1.status === 200 && !!advToken, `type=${l1.data && l1.data.type}`);

  const meA = await call('GET', '/api/account/me', { token: advToken });
  line('③ 身份自省 /api/account/me 角色正确', meA.data && meA.data.type === 'advertiser' && meA.data.scope === advScope,
    `scope=${meA.data && meA.data.scope} / ${meA.data && meA.data.role_name}`);

  const camp = await call('GET', '/api/console/report/campaigns', { token: advToken });
  line('④ 角色受限接口 /api/console/report/campaigns 可访问', camp.status === 200, `status=${camp.status} ${camp.data && camp.data.error ? 'err=' + camp.data.error : ''}`);

  // ---------- 2) 媒体 Publisher ----------
  console.log('\n【媒体 · Publisher — 对标 AppLovin MAX / Mintegral】');
  const pubDomain = `walktest-${ts}.dev`, pubUser = `walk_pub_${ts}@applink.dev`;
  const s2 = await call('POST', '/api/publisher', { body: {
    domain: pubDomain, email: pubUser, password: PASS, name: '走查测试媒体',
    landing_url: 'https://walktest.dev', cat: 'tools', geo: 'CN' } });
  const pubSignedUp = s2.status === 200 && s2.data && s2.data.ok;
  const pubInitPwd = (s2.data && s2.data.account && s2.data.account.password) || PASS;
  line('① 自助入驻 /api/publisher 成功', pubSignedUp, `api_key=${(s2.data && s2.data.api_key || '').slice(0, 12)}… acct=${s2.data && s2.data.account && s2.data.account.account_code} 初始密码=${pubInitPwd}`);

  const l2 = await call('POST', '/api/account/login', { body: { username: pubUser, password: pubInitPwd, type: 'publisher' } });
  const pubToken = l2.data && l2.data.token;
  line('② 媒体登录 /api/account/login 成功', l2.status === 200 && !!pubToken, `type=${l2.data && l2.data.type}`);

  const meP = await call('GET', '/api/account/me', { token: pubToken });
  line('③ 身份自省 scope=媒体域名', meP.data && meP.data.type === 'publisher' && meP.data.scope === pubDomain, `scope=${meP.data && meP.data.scope}`);

  const pubRpt = await call('GET', '/api/reports/publisher', { token: pubToken });
  line('④ 角色受限接口 /api/reports/publisher 可访问', pubRpt.status === 200);

  // ---------- 3) 越权校验（角色隔离）----------
  console.log('\n【越权校验 · 角色作用域隔离】');
  const advHitsPub = await call('GET', '/api/reports/publisher', { token: advToken });
  line('广告主令牌访问媒体报表 → 应被拒(401/403)', advHitsPub.status === 401 || advHitsPub.status === 403, `实际 ${advHitsPub.status}`);
  const pubHitsCamp = await call('GET', '/api/console/report/campaigns', { token: pubToken });
  line('媒体令牌访问广告主报表 → 应被拒(401/403)', pubHitsCamp.status === 401 || pubHitsCamp.status === 403, `实际 ${pubHitsCamp.status}`);

  // ---------- 4) 运营 Operations / Admin ----------
  console.log('\n【运营 · Operations / Admin — 平台运营控制台】');
  let adminToken = null, adminNote = '';
  let la = await call('POST', '/api/account/login', { body: { username: 'admin', password: 'admin123', type: 'admin' } });
  if (la.status === 200 && la.data.token) { adminToken = la.data.token; }
  else {
    const demo = await call('GET', '/api/demo/accounts');
    const a = demo.data && demo.data.items && demo.data.items.find((x) => x.type === 'admin');
    if (a) { const lr = await call('POST', '/api/account/login', { body: { username: a.username, password: a.password, type: 'admin' } }); adminToken = lr.data && lr.data.token; adminNote = '(用 /api/demo/accounts 回显口令)'; }
  }
  line('① 管理员登录 /api/account/login 成功', !!adminToken, adminNote);

  const meO = await call('GET', '/api/account/me', { token: adminToken });
  line('② 身份自省 scope=*', meO.data && meO.data.type === 'admin' && meO.data.scope === '*', `role=${meO.data && meO.data.role}`);

  const accs = await call('GET', '/api/accounts', { token: adminToken });
  line('③ 运营清单 /api/accounts 可见全部账号', accs.status === 200 && Array.isArray(accs.data), `共 ${accs.data && accs.data.length} 个`);
  const campAdmin = await call('GET', '/api/console/report/campaigns', { token: adminToken });
  line('⑤ 管理员访问 /api/console/report/campaigns 正常（证明路由逻辑 OK，仅前缀守卫挡广告主）', campAdmin.status === 200, `status=${campAdmin.status}`);
  const advHitsAccs = await call('GET', '/api/accounts', { token: advToken });
  line('④ 广告主令牌访问运营清单 → 应被拒(401/403)', advHitsAccs.status === 401 || advHitsAccs.status === 403, `实际 ${advHitsAccs.status}`);

  // 运营"邀请码开户"完整链路（模拟运营注册新管理员）
  console.log('\n【运营 · 邀请码开户（模拟注册新管理员）】');
  const inv = await call('POST', '/api/admin/invites', { body: { role: 'admin_viewonly' }, token: adminToken });
  const inviteOk = inv.status === 200 && inv.data && inv.data.code;
  line('① 生成邀请码 /api/admin/invites', inviteOk, `status=${inv.status} ${inv.data && inv.data.error ? 'err=' + inv.data.error : ''} code=${inv.data && inv.data.code}`);
  const opsUser = `walk_ops_${ts}@applink.dev`;
  let newOpsToken = null;
  if (inviteOk) {
    const ra = await call('POST', '/api/account/register-admin', { body: { code: inv.data.code, username: opsUser, password: 'WalkTest1234' } });
    line('② 凭邀请码开通管理员 /api/account/register-admin', ra.status === 200 && ra.data && ra.data.ok, `role=${ra.data && ra.data.role} / ${ra.data && ra.data.role_name}`);
    const lo = await call('POST', '/api/account/login', { body: { username: opsUser, password: 'WalkTest1234', type: 'admin' } });
    newOpsToken = lo.data && lo.data.token;
    line('③ 新管理员登录成功', lo.status === 200 && !!newOpsToken, `type=${lo.data && lo.data.type}`);
  } else {
    console.log('   ⏭️ 邀请码接口受限（scope 不足），跳过');
  }

  // ---------- 5) 清理测试账号 ----------
  console.log('\n【沙盒 / 演示平台 页面可达性】');
  const sandPages = ['/advertiser-demo.html', '/bid-monitor.html', '/competitor-benchmark.html', '/dispute.html', '/adv-attribution.html', '/media-demo.html', '/campaigns.html'];
  for (const p of sandPages) { const r = await call('GET', p); line('页面 ' + p + ' 可达', r.status === 200, 'status=' + r.status); }

  console.log('\n【清理 · 删除走查测试账号】');
  const list = accs.data || [];
  const targets = [advUser, pubUser, opsUser].filter(Boolean);
  let cleaned = 0;
  for (const u of targets) {
    const row = list.find((a) => a.username === u);
    if (!row) { console.log(`   ⏭️ 未找到 ${u}`); continue; }
    const del = await call('DELETE', '/api/accounts/' + row.id, { token: adminToken });
    line(`删除 ${u} (id=${row.id})`, del.status === 200, `status=${del.status}`);
    if (del.status === 200) cleaned++;
  }
  console.log(`\n========== 结果：注册 ${ok(advSignedUp && pubSignedUp)} · 登录 ${ok(!!advToken && !!pubToken && !!adminToken)} · 角色隔离 ${ok((advHitsPub.status === 401 || advHitsPub.status === 403) && (pubHitsCamp.status === 401 || pubHitsCamp.status === 403))} · 运营开户 ${ok(!!newOpsToken)} · 清理 ${cleaned}/${targets.length} ==========\n`);
})().catch((e) => { console.error('脚本异常：', e); process.exit(1); });
