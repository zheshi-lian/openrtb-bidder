// 带登录态探测线上路由是否存在（401=前缀中间件拦截/需更高权限，404=路由不存在）
const BASE = process.env.BASE || 'https://dellai.xyz';
const USER = process.env.WALK_USER || 'walkpay1792422578867@demo.dev';
const PWD = process.env.WALK_PWD || 'WalkTest#2026';
const PATHS = (process.env.PATHS || '').split(',').filter(Boolean);

(async () => {
  const lr = await fetch(BASE + '/api/account/login', {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ username: USER, password: PWD, type: 'advertiser' })
  });
  const lj = await lr.json();
  const tk = lj.token;
  if (!tk) { console.log('LOGIN FAIL', lr.status, JSON.stringify(lj).slice(0, 300)); return; }
  console.log('login ok, type=advertiser');
  for (const p of PATHS) {
    let out;
    const [m, path] = p.includes(':') && /^(GET|POST|PUT):/.test(p) ? p.split(/:(.+)/) : ['GET', p];
    try {
      const r = await fetch(BASE + path, {
        method: m, headers: { authorization: 'Bearer ' + tk, 'content-type': 'application/json' },
        body: m === 'GET' ? undefined : '{}'
      });
      const t = await r.text();
      out = m + ' ' + r.status + ' ' + t.slice(0, 120).replace(/\s+/g, ' ');
    } catch (e) { out = m + ' ERR ' + e.message; }
    console.log(String(path).padEnd(38), out);
  }
})();
