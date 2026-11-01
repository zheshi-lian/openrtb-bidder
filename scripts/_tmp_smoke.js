const http = require('http');
const g = (p, m, b) => new Promise(r => {
  const q = http.request({ host: 'localhost', port: 8080, path: p, method: m || 'GET',
    headers: { 'Content-Type': 'application/json' }, timeout: 8000 }, s => {
    let d = ''; s.on('data', c => d += c);
    s.on('end', () => r((m || 'GET') + ' ' + p + ' -> ' + s.statusCode + ' ' + d.slice(0, 60).replace(/\s+/g, ' ')));
  });
  q.on('error', e => r((m || 'GET') + ' ' + p + ' ERR ' + e.code));
  if (b) q.write(b);
  q.end();
});
(async () => {
  const cases = [
    ['/api/ecpm/catalog'], ['/api/ecpm/evals'],
    ['/api/ecpm/eval', 'POST', JSON.stringify({ skuId: 't1' })],
    ['/api/ecpm/feedback', 'POST', JSON.stringify({ skuId: 't1' })],
    ['/api/ecpm/reset', 'POST', JSON.stringify({ skuId: 't1' })],
    ['/api/ecpm/rank', 'POST', JSON.stringify({ candidates: [] })],
    ['/api/bs/blacklist'], ['/api/bs/blacklist', 'POST', JSON.stringify({ kind: 'x' })],
    ['/api/bs/blacklist/1', 'DELETE'],
  ];
  for (const [p, m, b] of cases) console.log(await g(p, m, b));
})();
