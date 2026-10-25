// 控制台页「导航三件套 + 会话真源」体检（只读，不写文件）
//
// 三项检查，缺一项都会表现为"页面能打开但状态不对"：
//   ① #ctop  —— console_top 的挂载点，缺了顶栏不渲染，且 admin.js 会误弹登录条
//   ② admin.js —— window.Auth 与全局 Bearer 的提供者，缺了门禁一律判定未登录
//   ③ admin.js 必须在页面业务脚本之前 —— 否则 fetch 包装还没装上，请求裸奔 → 401
//
// 用法：node scripts/check_console_pages.js
const fs = require('fs');
const path = require('path');

const PUB = path.join(__dirname, '..', 'public');
const files = fs.readdirSync(PUB).filter(f => f.endsWith('.html'));

const rows = [];
for (const f of files) {
  const s = fs.readFileSync(path.join(PUB, f), 'utf8');
  if (!s.includes('console_top.js')) continue;
  const hasCtop = s.includes('id="ctop"');
  const hasAdmin = s.includes('/admin.js');
  // 业务脚本 = 带 src 的站点脚本之外的第一个内联脚本（真正发起请求的地方）
  const inline = s.search(/<script>/);
  const adminAt = hasAdmin ? s.indexOf('/admin.js') : -1;
  const ctopAt = s.indexOf('id="ctop"');
  const dirnavAt = s.indexOf('id="dirnav"');
  rows.push({
    file: f,
    ctop: hasCtop,
    admin: hasAdmin,
    // admin 在 head 或早于首个内联脚本 = 先于业务代码
    early: hasAdmin && (adminAt > 0 && adminAt < s.search(/<body[^>]*>/) ? true : (inline < 0 || adminAt < inline)),
    // #dirnav 必须在 #ctop 之后：反了会让三级目录渲染在顶栏上方，看着像"页面里嵌了一段目录"
    order: dirnavAt < 0 || (ctopAt >= 0 && ctopAt < dirnavAt),
  });
}

// login.html 例外：登录页有自己的会话逻辑（读 applink_admin + role_hint），
// 既不需要 #ctop，也不该被门禁跳回自己。
const WHITELIST = { 'login.html': '登录页自带会话逻辑，无需 #ctop / admin.js' };

let bad = 0;
console.log('页面                            #ctop  admin.js  先于业务  目录在顶栏后');
console.log('─'.repeat(72));
for (const r of rows) {
  const ok = r.ctop && r.admin && r.early && r.order;
  if (!ok && !WHITELIST[r.file]) bad++;
  console.log(
    (r.file + '                              ').slice(0, 30) +
    (r.ctop ? '   √  ' : '   ✗  ') +
    (r.admin ? '    √   ' : '    ✗   ') +
    (r.early ? '     √    ' : '     ✗    ') +
    (r.order ? '     √' : '     ✗') +
    (ok ? '' : (WHITELIST[r.file] ? '   ← ' + WHITELIST[r.file] : '   ← 待修'))
  );
}
console.log('─'.repeat(72));
console.log('共 %d 个控制台页，%d 个不完整', rows.length, bad);
