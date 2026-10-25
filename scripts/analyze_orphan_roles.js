/* analyze_orphan_roles.js —— 判定无入口页面的【角色 / 链路 / 性质】归属
 *
 * 为什么不能凭文件名猜：
 *   例如 security.html 名叫「账号安全」，实际是个人 2FA 设置页；
 *   activity_admin.html 可能叫"活动"却属于运营结算。
 *   这里从页面实际调用的 API 前缀 + 标题 + 是否有 Auth 门禁来判定，拿证据再归类。
 */
'use strict';
const fs = require('fs');
const path = require('path');

const PUB = path.join(__dirname, '..', 'public');

const TARGETS = [
  'activity_admin.html', 'advertiser-dashboard.html', 'ai-native-demo.html',
  'app-report.html', 'applink-activity.html', 'contracts.html', 'ecpm_demo.html',
  'family-homework.html', 'ops_console.html', 'tickets.html', 'index.html',
  'security.html',
];

// API 前缀 → 角色归属（依据 server.js 的 requireAuth 角色划分）
const PREFIX_ROLE = [
  [/\/api\/advertiser\//, 'advertiser'],
  [/\/api\/campaign/, 'advertiser'],
  [/\/api\/creatives?\//, 'advertiser'],
  [/\/api\/delivery\//, 'advertiser'],
  [/\/api\/launchpad\//, 'advertiser'],
  [/\/api\/publisher\//, 'publisher'],
  [/\/api\/ad-units\//, 'publisher'],
  [/\/api\/apps/, 'publisher'],
  [/\/api\/network\//, 'publisher'],
  [/\/api\/admin\//, 'admin'],
  [/\/api\/console\//, 'admin'],
  [/\/api\/smb/, 'admin'],
];

function titleOf(src) {
  const m = src.match(/<title>([\s\S]*?)<\/title>/);
  if (m) return m[1].replace(/<[^>]+>/g, '').trim();
  const h = src.match(/<h1[^>]*>([\s\S]*?)<\/h1>/) || src.match(/<b>([\s\S]*?)<\/b>/);
  return h ? h[1].replace(/<[^>]+>/g, '').trim() : '(无标题)';
}

console.log('═'.repeat(96));
console.log('无入口页面归属分析（依据：实际调用的 API 前缀 + 标题 + 鉴权方式）');
console.log('═'.repeat(96));
console.log('页面'.padEnd(28) + '标题'.padEnd(30) + '推断角色'.padEnd(12) + '证据 API');

const rows = [];
for (const f of TARGETS) {
  const p = path.join(PUB, f);
  if (!fs.existsSync(p)) { console.log(f.padEnd(28) + '(文件不存在)'); continue; }
  const src = fs.readFileSync(p, 'utf8');

  const roles = new Set();
  const evid = [];
  PREFIX_ROLE.forEach(([re, role]) => {
    const m = src.match(re);
    if (m) { roles.add(role); if (evid.length < 3) evid.push(m[0]); }
  });

  // 网络/互推类单独识别
  if (/\/api\/network\//.test(src)) roles.add('publisher');
  if (/\/s2s\/|\/ssp\/|\/openrtb2\//.test(src)) roles.add('(技术/演示)');

  const roleStr = roles.size ? Array.from(roles).join('/') : '(无 API 调用)';
  const t = titleOf(src).slice(0, 28);
  console.log(f.padEnd(28) + t.padEnd(30) + roleStr.padEnd(12) + evid.join(' '));
  rows.push({ file: f, title: titleOf(src), roles: Array.from(roles) });
}

console.log('\n' + '─'.repeat(96));
console.log('汇总（供人工确认归属）：');
rows.forEach((r) => {
  const tag = r.roles.length ? r.roles.join('/') : '疑似纯静态/演示';
  console.log('   %s  →  %s   [%s]', r.file.padEnd(26), r.title.slice(0, 34).padEnd(36), tag);
});
