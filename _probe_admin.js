const fs = require('fs');
const h = require('http');
const env = fs.readFileSync('.env', 'utf8').split('\n').reduce((m, l) => {
  const i = l.indexOf('=');
  if (i > 0 && !l.startsWith('#')) m[l.slice(0, i).trim()] = l.slice(i + 1).trim();
  return m;
}, {});
console.log('ADMIN_USER =', env.ADMIN_USER || '(default admin)');
console.log('ADMIN_PASS =', JSON.stringify(env.ADMIN_PASS));
function login(u, p) {
  return new Promise(r => {
    const s = JSON.stringify({ username: u, password: p });
    const rq = h.request({ host: '127.0.0.1', port: 8080, path: '/api/account/login', method: 'POST', headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(s) } }, res => {
      let d = ''; res.on('data', c => d += c);
      res.on('end', () => { try { const j = JSON.parse(d); r({ ok: j.ok, err: j.error }); } catch (e) { r({ ok: false, err: d }); } });
    });
    rq.on('error', e => r({ ok: false, err: e.message }));
    rq.write(s); rq.end();
  });
}
(async () => {
  const u = env.ADMIN_USER || 'admin';
  const cands = [env.ADMIN_PASS, 'admin123', 'Adx!Pr0d#2026$Qk9m'];
  for (const c of cands) {
    const r = await login(u, c);
    console.log('  try', JSON.stringify(c), '->', r.ok ? 'OK' : r.err);
  }
})();
