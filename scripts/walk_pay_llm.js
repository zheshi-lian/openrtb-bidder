// 线上走查：充值链路 + 大模型配置入口（只读 / 仅创建一个显式标记的测试账号）
// 用法: BASE=https://dellai.xyz node scripts/walk_pay_llm.js
const BASE = process.env.BASE || 'https://dellai.xyz';
const ts = Date.now();
const USER = `walkpay${ts}@demo.dev`;
const PWD = 'WalkTest#2026';

async function call(method, path, body, token) {
  const t0 = Date.now();
  const headers = { 'content-type': 'application/json' };
  if (token) headers.authorization = 'Bearer ' + token;
  let r;
  try {
    r = await fetch(BASE + path, { method, headers, body: body ? JSON.stringify(body) : undefined });
  } catch (e) { return { _err: e.message, ms: Date.now() - t0 }; }
  const txt = await r.text();
  let json = null; try { json = JSON.parse(txt); } catch (e) { json = txt.slice(0, 200); }
  return { status: r.status, ms: Date.now() - t0, json };
}
function line(k, v) { console.log(String(k).padEnd(34), typeof v === 'object' ? JSON.stringify(v) : v); }

(async () => {
  console.log('=== BASE', BASE, '===');

  // 1) 注册广告主（线上）
  const sign = await call('POST', '/api/signup/advertiser', {
    username: USER, password: PWD, advertiser: 'walkpay.demo.app', display: 'WALK-TEST 走查账号',
    app_category: 'productivity', target_cpm_cny: 8, landing_url: 'https://example.com', goal: 'install'
  });
  line('signup status', sign.status);
  const token = sign.json && sign.json.token;
  line('signup token?', !!token);
  line('email_verify_required', sign.json && (sign.json.email_verification || sign.json.verify_required || sign.json.note));

  // 2) 登录
  const login = await call('POST', '/api/account/login', { username: USER, password: PWD, type: 'advertiser' });
  line('login status', login.status);
  const tk = (login.json && login.json.token) || token;
  line('login token?', !!tk);

  // 3) 余额与设置
  line('balance', (await call('GET', '/api/advertiser/balance', null, tk)).json);
  const st = await call('GET', '/api/advertiser/settings', null, tk);
  line('settings status', st.status);
  if (st.json && typeof st.json === 'object') {
    line('  balance_cny', st.json.balance_cny);
    line('  auto_recharge', st.json.auto_recharge);
    line('  payment_methods', JSON.stringify(st.json.payment_methods));
    line('  payment_provider', st.json.payment_provider);
  }

  // 4) 自助即时充值（生产应 403）
  const self = await call('POST', '/api/advertiser/self-recharge', { amount_cny: 100 }, tk);
  line('self-recharge status', self.status);
  line('self-recharge body', self.json);

  // 5) 充值申请单（应 ok + pending）
  const req1 = await call('POST', '/api/advertiser/recharge-request', { amount_cny: 100, note: 'walktest' }, tk);
  line('recharge-request status', req1.status);
  line('recharge-request body', req1.json);
  line('recharge-requests list', (await call('GET', '/api/advertiser/recharge-requests', null, tk)).json);

  // 6) 绑卡（前端允许填卡号尾号 -> 检查服务端是否真存、有无校验）
  const bind = await call('PUT', '/api/advertiser/settings', { payment_methods: [{ type: 'Visa', last4: '4242' }], auto_recharge: 1 }, tk);
  line('bind payment status', bind.status);
  const st2 = await call('GET', '/api/advertiser/settings', null, tk);
  line('  payment_methods after', JSON.stringify(st2.json && st2.json.payment_methods));
  line('  auto_recharge after', st2.json && st2.json.auto_recharge);

  // 7) 支付/结算类公开端点是否存在（命名探测，401=存在但需登录，404=不存在）
  const probe = ['/api/payment/methods', '/api/payment/create', '/api/advertiser/payment-methods', '/api/billing/invoices',
    '/api/invoices', '/api/advertiser/invoices', '/api/llm/status', '/api/admin/llm', '/api/ai/settings',
    '/api/creative-auto/suggest', '/api/creative-auto/config'];
  for (const p of probe) {
    const r = await call('GET', p, null, tk);
    line('probe ' + p, r.status + (r._err ? ' ERR:' + r._err : ''));
  }

  // 8) 无登录访问充值端点（越权检查）
  line('anon self-recharge', (await call('POST', '/api/advertiser/self-recharge', { amount_cny: 100 })).status);
  line('anon admin-recharge', (await call('POST', '/api/advertiser/recharge', { advertiser: 'x.demo.app', amount_cny: 100 })).status);

  console.log('\n=== 测试账号（如需清理请 SQL 删除）:', USER, '===');
})();
