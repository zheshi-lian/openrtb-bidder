// 三模块功能级实测（线上 dellai.xyz = 本地 8080 同一部署）
const B = 'https://dellai.xyz';
const H = { 'Content-Type': 'application/json' };
let TOK = '';
async function j(method, path, body) {
  const opt = { method, headers: { ...H } };
  if (TOK) opt.headers['Authorization'] = 'Bearer ' + TOK;
  if (body) opt.body = JSON.stringify(body);
  const r = await fetch(B + path, opt);
  let data; try { data = await r.json(); } catch (e) { data = (await r.text().catch(() => '')).slice(0, 160); }
  return { status: r.status, data };
}
(async () => {
  // 登录
  const login = await j('POST', '/api/account/login', { username: 'admin', password: 'admin123' });
  TOK = login.data.token;
  console.log('login:', login.status, 'token=' + !!TOK);

  // ── 找广告主账号 ──
  const accts = await j('GET', '/api/accounts');
  const list = Array.isArray(accts.data) ? accts.data : (accts.data.accounts || []);
  const adv = list.find(a => a.t === 'advertiser' || a.type === 'advertiser' || a.role === 'advertiser');
  console.log('accounts:', accts.status, 'n=' + list.length, 'first advertiser=', adv ? JSON.stringify(adv).slice(0, 160) : 'NONE');

  // ── 模块 B：交付引擎状态 ──
  const st = await j('GET', '/api/delivery/status');
  console.log('\n[模块B] /api/delivery/status ->', st.status, JSON.stringify(st.data).slice(0, 500));

  // DF costHit：tCPA 达标 vs 超标
  const mk = (actualCpaMicros) => ({
    sku: { bidMicros: 10e6, bidType: 'CPA', pctr: 0.02, pcvr: 0.1, quality: 1 },
    slot: {}, ctx: {
      budgetMicros: 100e6, spentMicros: 50e6, elapsedFrac: 0.5,
      targetCpaMicros: 10e6, actualCpaMicros,
      hasMmp: true, attribRate: 0.9, impressions: 1000, conversions: 30, vertical: 'game'
    }
  });
  const s1 = await j('POST', '/api/delivery/score', mk(6e6));
  const s2 = await j('POST', '/api/delivery/score', mk(18e6));
  console.log('[模块B] costHit 达标(actual=0.6xt) ->', s1.status, 'q=' + s1.data.q, 'd=' + s1.data.d, 'costHit=' + (s1.data.parts && s1.data.parts.delivery && s1.data.parts.delivery.costHit));
  console.log('[模块B] costHit 超标(actual=1.8xt) ->', s2.status, 'q=' + s2.data.q, 'd=' + s2.data.d, 'costHit=' + (s2.data.parts && s2.data.parts.delivery && s2.data.parts.delivery.costHit));
  // ROAS：DF 是否读 ROAS 字段？
  const s3 = await j('POST', '/api/delivery/score', {
    sku: { bidMicros: 10e6, bidType: 'ROAS', pctr: 0.02, pcvr: 0.1, quality: 1 }, slot: {},
    ctx: { targetRoas: 1.5, actualRoas: 0.8, budgetMicros: 100e6, spentMicros: 50e6, elapsedFrac: 0.5, vertical: 'game' }
  });
  console.log('[模块B] ROAS 上下文(targetRoas/actualRoas 传入) ->', s3.status, 'd=' + s3.data.d, 'delivery.parts=' + JSON.stringify(s3.data.parts && s3.data.parts.delivery));

  // ── 模块 A：创建 Campaign 预检拦截测试（明显违规素材） ──
  const nm = '回归验证-AI预检探针-' + Date.now();
  const bad = await j('POST', '/api/campaign', {
    name: nm, advertiser: adv ? (adv.s || adv.scope || adv.username || adv.name) : 'demo_advertiser_01',
    budget_cny: 100, country: 'CN', app_category: 'game',
    creative_html: '<div>100%包治百病 · 一夜暴富 · 点击领取赌博筹码 稳赚不赔</div>',
    landing_url: 'https://example.com/nonexistent-verify', target_cpm_cny: 5
  });
  console.log('\n[模块A] 创建违规素材Campaign -> HTTP', bad.status, JSON.stringify(bad.data).slice(0, 400));
  if (bad.status === 200 && bad.data && bad.data.id) {
    console.log('[模块A] 计划已创建 id=' + bad.data.id + ' → 说明【无 400 拦截】（预检未实现）；随后暂停清理');
    const p = await j('POST', '/api/campaign/' + bad.data.id + '/pause', {});
    console.log('[模块A] 暂停清理 ->', p.status, JSON.stringify(p.data).slice(0, 200));
  }

  // ── 模块 C：analytics.html 与 fillrate 前端 ──
  const html = await fetch(B + '/analytics.html').then(r => r.text());
  console.log('\n[模块C] analytics.html 含 Chart 引用:', /chart\.js|Chart\(/i.test(html));
  console.log('[模块C] analytics.html 含 fillrate 调用:', /fillrate|fill_rate|fill-rate/i.test(html));
  console.log('[模块C] GET /api/reports/fillrate 带令牌 ->', (await j('GET', '/api/reports/fillrate')).status);
})().catch(e => { console.error('ERR', e.message); process.exit(1); });
