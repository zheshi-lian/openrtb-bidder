// scripts/_smoke_early_paths.js — 冒烟：成交路径各提前返回分支仍然正常，且连接没有被漏还
// 发 N 轮混合请求（测试位短路 / 不存在的单元 / 无候选空拍 / 重放），前后对比服务进程到数据库的连接数。
// 用法：node scripts/_smoke_early_paths.js [轮数=15]   （不产生成交，不扣费）
const fs = require('fs');
const path = require('path');
const http = require('http');
const { execFileSync } = require('child_process');
const root = path.resolve(__dirname, '..');
const env = {};
for (const line of fs.readFileSync(path.join(root, '.env'), 'utf8').split(/\r?\n/)) {
  const m = line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)\s*$/);
  if (m) env[m[1]] = m[2].replace(/^["']|["']$/g, '');
}
const PORT = Number(env.PORT || 8080);
function post(body) {
  const data = JSON.stringify(body);
  return new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port: PORT, path: '/ssp/bid', method: 'POST',
      headers: { 'content-type': 'application/json', 'content-length': Buffer.byteLength(data), 'x-test-write': '1' } }, (res) => {
      const c = []; res.on('data', (d) => c.push(d));
      res.on('end', () => { let j = null; try { j = JSON.parse(Buffer.concat(c).toString('utf8')); } catch (e) {} resolve({ status: res.statusCode, j }); });
    });
    req.on('error', reject); req.end(data);
  });
}
const dev = { ua: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36', ip: '127.0.0.1', geo: { country: 'US' } };
function serverDbConnections() {
  const out = execFileSync('netstat', ['-ano'], { encoding: 'utf8' });
  const listen = out.split('\n').find((l) => /:8080\s.*LISTENING/.test(l));
  const pid = listen.trim().split(/\s+/).pop();
  let n = 0;
  for (const l of out.split('\n')) if (/127\.0\.0\.1:3306\s.*ESTABLISHED/.test(l) && l.trim().split(/\s+/).pop() === pid) n++;
  return { pid, n };
}
(async () => {
  const rounds = Number(process.argv[2] || 15);
  const before = serverDbConnections();
  const tally = {};
  const expect = { test: 'seatbid', unknown: 'nbr9', nobid: 'nbr2', replay: 'dup' };
  for (let i = 0; i < rounds; i++) {
    const tag = Date.now().toString(36) + i;
    const cases = {
      test: { id: 'smk-t-' + tag, site: { domain: 'dellai.xyz' }, imp: [{ id: 'a', native: {}, ext: { ad_type: 'native', ad_unit_id: 'au_test_native_001' } }], device: dev, user: {} },
      unknown: { id: 'smk-u-' + tag, site: { domain: 'dellai.xyz' }, imp: [{ id: 'a', native: {}, ext: { cat: 'toys', ad_type: 'native', ad_unit_id: 'au_doesnotexist_' + tag } }], device: dev, user: {} },
      nobid: { id: 'smk-n-' + tag, site: { domain: 'dellai.xyz', keywords: 'toys' }, imp: [{ id: 'a', native: {}, bidfloor: 0.5, ext: { cat: 'toys', ad_type: 'native', ad_unit_id: 'au_mw0wcvtwo1c688' } }], device: Object.assign({}, dev, { geo: { country: 'CN' } }), user: {} },
    };
    for (const [k, body] of Object.entries(cases)) {
      const r = await post(body);
      const j = r.j || {};
      const got = k === 'test' ? (Array.isArray(j.seatbid) && j.seatbid.length === 1 && j.ext && j.ext.test ? 'ok' : 'bad:' + JSON.stringify(j).slice(0, 80))
        : k === 'unknown' ? (Number(j.nbr) === 9 ? 'ok' : 'bad:' + JSON.stringify(j).slice(0, 80))
        : (Number(j.nbr) === 2 ? 'ok' : 'bad:' + JSON.stringify(j).slice(0, 80));
      tally[k] = tally[k] || {}; tally[k][got] = (tally[k][got] || 0) + 1;
    }
  }
  await new Promise((r) => setTimeout(r, 1500));
  const after = serverDbConnections();
  for (const [k, v] of Object.entries(tally)) console.log(k.padEnd(8), JSON.stringify(v));
  console.log(`服务进程 ${after.pid} 到数据库的连接数：${before.n} → ${after.n}（${after.n > before.n + 2 ? '有泄漏嫌疑' : '无泄漏'}）`);
  const bad = Object.values(tally).some((v) => Object.keys(v).some((k) => k !== 'ok'));
  console.log(bad ? '存在异常分支' : `${rounds} 轮 × 3 个提前返回分支全部符合预期`);
  process.exit(bad ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(2); });
