// 验证身份图谱不再把"共享出口 IP 的不同设备"并成一台（CGNAT 误伤回归测试）
'use strict';
const fs = require('fs'), path = require('path');
const BASE = 'http://127.0.0.1:8080';
const SEC = JSON.parse(fs.readFileSync(path.join(__dirname, '.rtb_secret'), 'utf8'));
const H = { 'Content-Type': 'application/json', Authorization: 'Bearer ' + SEC.ADMIN_TOKEN };
async function resolve(ids, signals) {
  const r = await fetch(BASE + '/api/identity/resolve', { method: 'POST', headers: H, body: JSON.stringify({ ids, signals }) });
  return r.json();
}
(async () => {
  // ① 强 ID 不同、但共享出口 IP / UA / 屏幕（CGNAT 典型场景）→ 必须是 5 台不同设备
  const ids = [];
  for (let i = 0; i < 5; i++) {
    const r = await resolve({ ifa: `IDFA-000${i}-AAAA` }, {
      ip: '10.20.30.' + (i + 1), ua: 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0) Safari/604.1',
      screen: '390x844', lang: 'zh', tz: 'Asia/Shanghai', device_fp: '', bundle: 'com.cgnat.test',
    });
    ids.push(r.canonicalId);
  }
  const uniq = new Set(ids);
  console.log('① 强ID不同 + 同出口IP/UA/屏幕（CGNAT）');
  ids.forEach((x, i) => console.log('   设备' + i + ' → ' + x));
  console.log('   去重后 = ' + uniq.size + ' 台  ' + (uniq.size === 5 ? '✅ 未误合并' : '❌ 仍被合并'));

  // ② 无强 ID、环境信号完全相同（同一台无 ID 浏览器的重复请求）→ 应该归并为 1 台
  const ids2 = [];
  for (let i = 0; i < 3; i++) {
    const r = await resolve({}, {
      ip: '172.16.9.9', ua: 'Mozilla/5.0 (Linux; Android 13; SM-S918B) Chrome/120',
      screen: '1080x1920', device_fp: 'same-fp-001', bundle: 'com.noid.test',
    });
    ids2.push(r.canonicalId);
  }
  const uniq2 = new Set(ids2);
  console.log('\n② 无强ID + 环境信号全同（同一台无ID设备重复请求）');
  ids2.forEach((x, i) => console.log('   请求' + i + ' → ' + x));
  console.log('   去重后 = ' + uniq2.size + ' 台  ' + (uniq2.size === 1 ? '✅ 正确归并为 1 台' : '❌ 概率关联失效'));

  // ③ 无强 ID 但指纹不同（同 NAT 下两台不同无ID设备）→ 不应被合并
  const a = await resolve({}, { ip: '172.16.9.9', ua: 'Mozilla/5.0 (Linux; Android 13; SM-S918B) Chrome/120', screen: '1080x1920', device_fp: 'fp-A' });
  const b = await resolve({}, { ip: '172.16.9.9', ua: 'Mozilla/5.0 (Linux; Android 13; SM-S918B) Chrome/120', screen: '1080x1920', device_fp: 'fp-B' });
  console.log('\n③ 无强ID + 指纹不同（同NAT两台设备）');
  console.log('   A = ' + a.canonicalId + '\n   B = ' + b.canonicalId);
  console.log('   ' + (a.canonicalId !== b.canonicalId ? '✅ 未误合并' : '❌ 被误合并'));

  const ok = uniq.size === 5 && uniq2.size === 1 && a.canonicalId !== b.canonicalId;
  console.log('\n结论: ' + (ok ? 'PASS' : 'FAIL'));
  process.exit(ok ? 0 : 1);
})();
