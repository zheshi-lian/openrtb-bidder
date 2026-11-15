// _audit_openapi.js —— openapi.yaml 机器契约审计（REQ-G5）
// 三层检查：
//   ① YAML 结构完整性：tab 缩进 / 顶层键 / 重复路径 / 方法缩进 / 裸标量含 ': ' 的解析风险
//   ② 契约↔实现对账：yaml 每条 path+method 必须能在 server.js/routes_*.js/mcp/server.js 中找到真实注册
//      （大小写不敏感；路径参数 :id 与 {id} 归一为 {} 再比对）
//   ③ 单一事实源：mcp/server.js 的 tools/list 是否携带 spec 指针
// 可复跑（进 _audit_all 家族纪律）。退出码：有 ERROR 即 1。
'use strict';
const fs = require('fs');
const path = require('path');

const YAML_FILE = path.join(__dirname, 'public', 'openapi.yaml');
const CODE_FILES = ['server.js', 'mcp/server.js']
  .concat(fs.readdirSync(__dirname).filter(f => /^routes_.*\.js$/.test(f)))
  .map(f => path.join(__dirname, f));

let errors = 0, warns = 0;
const err = (m) => { errors++; console.log('  ERROR ' + m); };
const warn = (m) => { warns++; console.log('  warn  ' + m); };

const yaml = fs.readFileSync(YAML_FILE, 'utf8');

console.log('[1] YAML 结构检查');
if (/^\t/m.test(yaml)) err('发现 tab 缩进（YAML 禁止）');
const lines = yaml.split('\n');
// 路径与方法提取 + 重复检测
const yamlRoutes = [];
const seenPath = new Map();
let blockKeyIndent = -1, curPath = null, curMethod = null;
for (let i = 0; i < lines.length; i++) {
  const line = lines[i];
  if (!line.trim() || /^\s*#/.test(line)) continue;
  const indent = line.length - line.trimStart().length;
  if (blockKeyIndent >= 0 && indent <= blockKeyIndent) blockKeyIndent = -1; // block scalar 结束
  let m;
  if ((m = line.match(/^  (\/[^\s:]+):\s*$/))) {          // 顶层 path 键（2 空格）
    const p = m[1];
    if (seenPath.has(p)) err(`重复路径: ${p}（第 ${seenPath.get(p) + 1} 与 ${i + 1} 行）`);
    seenPath.set(p, i); curPath = p; curMethod = null;
    continue;
  }
  if (curPath && (m = line.match(/^    (get|post|put|delete|patch):\s*$/))) {  // 方法键（4 空格）
    curMethod = m[1].toUpperCase();
    yamlRoutes.push(curMethod + ' ' + curPath);
    continue;
  }
  if (indent <= blockKeyIndent) continue;                  // block scalar 内容行
  // block scalar 开启
  if (/:\s*\|\s*$/.test(line)) { blockKeyIndent = indent; continue; }
  // 裸标量风险：值里有 ': ' 且不以 { [ 引号开头（flow 集合与引号串安全）
  if ((m = line.match(/^(\s*)(['"]?[\w.\/'"-]+['"]?):\s(.+)$/))) {
    const val = m[3];
    if (val.includes(': ') && !/^['"{\[]/.test(val) && !/^\d{3}:/.test(val)) {
      warn(`第 ${i + 1} 行裸标量含 ": "（建议引号或块标量）: ${line.trim().slice(0, 80)}`);
    }
  }
}
console.log(`  yaml 路径 ${seenPath.size} 个，操作 ${yamlRoutes.length} 条`);

console.log('[2] 契约↔实现对账');
const norm = (p) => String(p).toUpperCase().replace(/\/:[A-Za-z0-9_]+/g, '').replace(/\/\{[^}]+\}/g, '');
const codeRoutes = new Set();
for (const f of CODE_FILES) {
  if (!fs.existsSync(f)) continue;
  const src = fs.readFileSync(f, 'utf8');
  const re = /app\.(get|post|put|delete|patch|all)\s*\(\s*['"]([^'"]+)['"]/g;
  let m;
  while ((m = re.exec(src))) {
    // app.all = 任意方法通配（如 /api/track/mmp-postback 同时收 GET/POST 的 MMP 回传）
    codeRoutes.add((m[1] === 'all' ? 'ANY' : m[1].toUpperCase()) + ' ' + norm(m[2]));
  }
}
for (const r of yamlRoutes) {
  const [meth, p] = [norm(r).split(' ')[0], norm(r).split(' ')[1]];
  if (!codeRoutes.has(meth + ' ' + p) && !codeRoutes.has('ANY ' + p)) {
    // 宽容：路径存在但方法不同也提示（多半是方法记错）
    const alt = [...codeRoutes].filter(x => x.endsWith(' ' + p));
    err(`契约路径无实现: ${r}${alt.length ? '（存在: ' + alt.join(', ') + '）' : ''}`);
  }
}
// 静态文件（/openapi.yaml 本身由 express.static 提供）
if (!fs.existsSync(YAML_FILE)) err('openapi.yaml 文件缺失');
console.log(`  实现注册 ${codeRoutes.size} 条；契约 ${yamlRoutes.length} 条已比对`);

console.log('[3] 单一事实源（MCP spec 指针）');
{
  const mcpSrc = fs.readFileSync(path.join(__dirname, 'mcp', 'server.js'), 'utf8');
  if (!mcpSrc.includes('/openapi.yaml')) warn('mcp/server.js 未携带 /openapi.yaml 指针（tools/list spec 或 serverInfo.docs）');
  else console.log('  mcp/server.js spec 指针在位');
}

console.log(`\n${errors} error, ${warns} warn`);
process.exit(errors ? 1 : 0);
