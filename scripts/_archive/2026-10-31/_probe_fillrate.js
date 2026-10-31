// 探针：/api/reports/fillrate 与 /ssp/bid 计数器 —— 本地 8080 与线上 dellai.xyz 双端
const BASES = process.argv[2] ? [process.argv[2]] : ['http://127.0.0.1:8080', 'https://dellai.xyz'];
const H = { 'Content-Type': 'application/json' };

async function j(base, method, path, body, token) {
  const opt = { method, headers: { ...H } };
  if (token) opt.headers['Authorization'] = 'Bearer ' + token;
  if (body) opt.body = JSON.stringify(body);
  try {
    const r = await fetch(base + path, opt);
    let data; try { data = await r.json(); } catch (e) { data = (await r.text().catch(() => '')).slice(0, 200); }
    return { status: r.status, data };
  } catch (e) { return { status: -1, error: e.message }; }
}

(async () => {
  for (const B of BASES) {
    console.log('\n=== BASE ' + B + ' ===');
    // 1. 管理员登录
    let login = await j(B, 'POST', '/api/account/login', { username: 'admin', password: 'admin123' });
    let tok = login.data && login.data.token;
    console.log('login ->', login.status, 'token=' + !!tok, login.status !== 200 ? JSON.stringify(login.data).slice(0, 200) : '');

    // 2. /api/reports/fillrate（带/不带令牌）
    let f0 = await j(B, 'GET', '/api/reports/fillrate');
    console.log('GET /api/reports/fillrate (无令牌) ->', f0.status);
    if (tok) {
      let f1 = await j(B, 'GET', '/api/reports/fillrate', null, tok);
      console.log('GET /api/reports/fillrate (admin) ->', f1.status, JSON.stringify(f1.data).slice(0, 300));
    }

    // 3. 已有对照端点
    if (tok) {
      for (const p of ['/api/reports/publisher', '/api/metrics', '/api/console/metrics']) {
        let r = await j(B, 'GET', p, null, tok);
        console.log('GET ' + p + ' ->', r.status, JSON.stringify(r.data).slice(0, 160));
      }
    }

    // 4. /ssp/bid 一次真实请求（测试链路）
    let bid = await j(B, 'POST', '/ssp/bid', {
      id: 'probe_' + Date.now(), test: 1, imp: [{ id: '1', banner: { w: 300, h: 250 }, bidfloor: 0.5 }],
      site: { domain: 'dellai.xyz', page: 'https://dellai.xyz/' }, device: { ua: 'probe', ip: '223.104.3.91' },
      ext: { test: 1 }
    });
    console.log('POST /ssp/bid ->', bid.status, JSON.stringify(bid.data).slice(0, 200));
  }
})().catch(e => { console.error('ERR', e.message); process.exit(1); });
