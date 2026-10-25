/* check_inline_js.js —— 校验 public/ 下各 HTML 的【内联 JS】语法
 *
 * 为什么需要它：
 *   HTML 里的 <script> 块没有任何工具会去检查语法。改页面（尤其是搬运大段代码、
 *   或像 split_ops_console.py 那样按片段重组页面）时，花括号/引号/模板串错一处，
 *   表现是"整页功能全没了"——控制台才看得到 SyntaxError，页面本身一片空白或半截。
 *   node --check 只吃 .js 文件，吃不了 HTML，所以自己剥出来再校验。
 *
 * 用法： node scripts/check_inline_js.js [文件名关键字...]
 *        不带参数 = 检查 public/ 下全部 html；带参数 = 只检查名字里含关键字的。
 */
const fs = require('fs');
const path = require('path');

const PUB = path.join(__dirname, '..', 'public');
const filters = process.argv.slice(2);

const files = fs.readdirSync(PUB)
  .filter(f => /\.html$/i.test(f))
  .filter(f => !filters.length || filters.some(k => f.toLowerCase().includes(k.toLowerCase())))
  .sort();

let bad = 0, blocks = 0, skipped = 0;

for (const f of files) {
  const src = fs.readFileSync(path.join(PUB, f), 'utf8');
  // 只取内联块（<script> 不带 src）
  const re = /<script([^>]*)>([\s\S]*?)<\/script>/gi;
  let m, i = 0;
  while ((m = re.exec(src)) !== null) {
    i++;
    const attrs = m[1] || '';
    if (/\ssrc=/i.test(attrs)) continue;              // 外链脚本
    // ⚠ 非 JS 类型的 script 必须跳过：<script type="application/ld+json"> 里是 JSON，
    //   拿去当 JS 编译会在第一个 "key": 处报 Unexpected token ':' —— 假故障，
    //   第一次跑本脚本时 7 个页面全部误报，就是这些 SEO 结构化数据块。
    const type = (attrs.match(/\stype\s*=\s*["']?([^"'\s>]+)/i) || [])[1];
    if (type && !/^(text|application)\/(javascript|ecmascript)$/i.test(type) && !/^module$/i.test(type)) {
      skipped++;
      continue;
    }
    const code = m[2];
    if (!code.trim()) { skipped++; continue; }
    blocks++;
    try {
      new Function(code);   // 只编译，不执行
    } catch (e) {
      bad++;
      const line = src.slice(0, m.index).split('\n').length;
      console.log(`FAIL  ${f}  第 ${i} 个 <script>（约第 ${line} 行）  ${e.message}`);
    }
  }
}

console.log(`\n内联 JS 语法检查：${files.length} 个页面 / ${blocks} 个脚本块${skipped ? `（${skipped} 个空块跳过）` : ''}  →  ${bad ? bad + ' 个 FAIL' : '全部通过'}`);
process.exit(bad ? 1 : 0);
