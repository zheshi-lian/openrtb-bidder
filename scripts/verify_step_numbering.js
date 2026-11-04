#!/usr/bin/env node
/* verify_step_numbering.js —— 页面标题序列一致性检查（QA 第五层·信息架构层，2026-11-05）
 *
 * 背景：11-05 广告主走查用户发现 adv-attribution.html 有三个"步骤 4"（对账/漏斗/事件明细同号）
 * 和两个"步骤 3"——功能走查按页对标没有把"标题序列"当检查维度，漏网。
 * 本脚本把这项检查固化：扫描 public/*.html 的 h3/summary，同一页内同号步骤出现 >1 次
 * 且全部【没有】消歧标记时报警。消歧标记=标题行含以下任一：
 *   - 子编号（步骤 4-1 / 4-2）
 *   - <span class="seg"> 徽标（同一 h3 行内）
 *   - 路径/可选/附件/主步骤/通用 字样
 * 已知白名单（人工复核过、有徽标消歧的共存同号）在此登记，防止误报疲劳。
 * 用法：node scripts/verify_step_numbering.js   → 有新违规 exit 1（接 CI/发布前三脚本）。
 */
const fs = require('fs');
const path = require('path');

const PUB = path.join(__dirname, '..', 'public');
// 人工复核登记：页面 -> 允许同号的标题片段（已带 seg 徽标消歧，见 11-05 修复）
const WHITELIST = {
  'adv-attribution.html': ['步骤 3 · UTM 规范', '步骤 3 · 事件字典'],
};

const DISAMBIGUATOR = /(步骤\s*\d+\s*-\s*\d|class="seg"|路径|可选|附件|主步骤|通用|附录)/;

let bad = 0;
for (const f of fs.readdirSync(PUB).filter(x => x.endsWith('.html'))) {
  const txt = fs.readFileSync(path.join(PUB, f), 'utf8');
  const heads = [];
  // 捕获完整元素（到闭合标签）——消歧徽标是 h3 内的 <span class="seg">，只抓文本会漏判
  const re = /<(h3|summary)[^>]*>\s*((?:步骤|第[一二三四五六七八九十]|Phase)\s*[0-9一二三四五六七八九十][\s\S]{0,200}?)<\/\1>/g;
  let m;
  while ((m = re.exec(txt)) !== null) {
    const full = m[2];
    const text = full.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
    heads.push({ text: text.slice(0, 70), full });
  }
  const byNum = {};
  for (const h of heads) {
    const n = (h.text.match(/(?:步骤|Phase)\s*([0-9一二三四五六七八九十]+)/) || [])[1];
    if (n) (byNum[n] = byNum[n] || []).push(h);
  }
  for (const [n, list] of Object.entries(byNum)) {
    if (list.length < 2) continue;
    const allDisambiguated = list.every(h => DISAMBIGUATOR.test(h.full) || DISAMBIGUATOR.test(h.text));
    const whitelisted = (WHITELIST[f] || []).some(w => list.every(h => h.text.indexOf(w) === 0 || list.some(x => x.text.indexOf(w) === 0)));
    if (!allDisambiguated && !whitelisted) {
      bad++;
      console.log('[DUP-STEP] ' + f + ' 步骤 ' + n + ' ×' + list.length + '（无消歧标记）:');
      list.forEach(h => console.log('    - ' + h.text.slice(0, 60)));
    }
  }
}
if (bad) { console.log('\n✗ ' + bad + ' 页存在未消歧的同号步骤标题——要么加子编号/路径徽标，要么登记白名单并人工复核。'); process.exit(1); }
console.log('✓ 全部页面步骤标题序列一致（同号必有消歧标记或白名单登记）');
