#!/usr/bin/env node
/* sync_tarot_deck.js —— 把全牌库数据（scripts/tarot/deck.json，78 张）写进每日运势引擎 public/fortune_daily.js
 *
 * 为什么要有这一步（2026-12-27）：免费产品合并成「每日运势」后，仪式里的三牌阵是塔罗唯一的抽牌入口。
 * 牌库从 22 张扩到 78 张，同时每张牌带上 slug，翻开的牌才能链到牌义页。牌库是数据，不该靠手改 JS。
 *
 * 做什么：
 *   1. 校验 deck.json：78 张（22 大 + 56 小）、slug / 牌名唯一、大牌的 slug 与牌名必须和牌义库（tarot/base.js）一致；
 *   2. 给每张牌标 page=1 / 省略——只对已经生成了牌义页（public/guide/tarot/<slug>.html）的牌给链接，绝不产生死链；
 *   3. 用生成的数组替换 fortune_daily.js 里 @tarot-deck-begin … @tarot-deck-end 之间的内容。
 *
 * 运行：node scripts/sync_tarot_deck.js            写入（内容没变则不写）
 *       node scripts/sync_tarot_deck.js --check    只比对；不一致时退出码 1
 * 改了 deck.json 或新增了牌义页之后都要跑；之后跑 scripts/build_fortune_pages.js 刷新 182 个页面上 fortune_daily.js 的版本号。
 */
'use strict';
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const PUB = path.join(ROOT, 'public');
const CHECK = process.argv.includes('--check');
const ENGINE = path.join(PUB, 'fortune_daily.js');
const BASE = require('./tarot/base');            // 22 张大牌的牌义库数据（slug 与牌名的真源）

const deck = JSON.parse(fs.readFileSync(path.join(__dirname, 'tarot', 'deck.json'), 'utf8'));
const problems = [];
const majors = deck.filter(c => c.arcana === 'major');
const minors = deck.filter(c => c.arcana === 'minor');
if (deck.length !== 78) problems.push(`牌库应为 78 张，实际 ${deck.length}`);
if (majors.length !== 22 || minors.length !== 56) problems.push(`应为 22 大 + 56 小，实际 ${majors.length} 大 + ${minors.length} 小`);
if (new Set(deck.map(c => c.slug)).size !== deck.length) problems.push('slug 有重复');
if (new Set(deck.map(c => c.name)).size !== deck.length) problems.push('牌名有重复');
for (const b of BASE) {
  const d = majors.find(c => c.slug === b.slug);
  if (!d) problems.push(`大牌里缺少 ${b.name}（${b.slug}）`);
  else if (d.name !== b.name) problems.push(`牌名与牌义库不一致：deck=${d.name} / base=${b.name}`);
}
for (const c of deck) {
  for (const k of ['slug', 'name', 'up', 'rev']) if (!c[k]) problems.push(`${c.slug || '(无 slug)'} 缺少 ${k}`);
  if (!/^[a-z0-9-]+$/.test(c.slug || '')) problems.push(`slug 只能用小写字母数字和连字符：${c.slug}`);
  if (c.up && (c.up.length < 3 || c.up.length > 9)) problems.push(`「${c.name}」正位短语应为 3–9 字：${c.up}`);
  if (c.rev && (c.rev.length < 3 || c.rev.length > 9)) problems.push(`「${c.name}」逆位短语应为 3–9 字：${c.rev}`);
  if (c.arcana === 'minor' && !c.suit) problems.push(`${c.name} 缺少花色`);
}
if (problems.length) { console.error('deck.json 校验失败：'); problems.forEach(p => console.error('  - ' + p)); process.exit(2); }

const hasPage = (slug) => fs.existsSync(path.join(PUB, 'guide', 'tarot', slug + '.html'));
const lines = deck.map(c => {
  const bits = [`n: '${c.name}'`, `up: '${c.up}'`, `rev: '${c.rev}'`, `slug: '${c.slug}'`];
  if (hasPage(c.slug)) bits.push('page: 1');
  return '    { ' + bits.join(', ') + ' }';
});
// The engine file's own line-ending style is kept (this checkout mixes CRLF and LF files).
const src = fs.readFileSync(ENGINE, 'utf8');
const EOL = src.includes('\r\n') ? '\r\n' : '\n';
// inner sits between the markers (replaced on every run); header explains the block once, above the markers.
const inner = [
  '  // @tarot-deck-begin',
  '  var TAROT = [',
  lines.join(',' + EOL),
  '  ];',
  '  // @tarot-deck-end',
].join(EOL);
const header = [
  '  // 78 张全牌库（22 大阿卡纳 + 56 小阿卡纳）：三牌阵（过去 / 现在 / 建议）确定性抽取，含正逆位。',
  '  // 由 scripts/sync_tarot_deck.js 按 scripts/tarot/deck.json 生成，勿手改。',
  '  // page=1 表示这张牌已有牌义页（/guide/tarot/<slug>.html）——只有带它的牌，翻开时才给出「牌义详解」链接。',
].join(EOL) + EOL;
const block = header + inner;

const begin = src.indexOf('// @tarot-deck-begin');
let next;
if (begin >= 0) {
  const end = src.indexOf('// @tarot-deck-end', begin);
  if (end < 0) { console.error('fortune_daily.js 有 begin 标记但没有 end 标记'); process.exit(2); }
  // replace from the start of the begin marker's line to the end of the end marker's line
  const lineStart = src.lastIndexOf('\n', begin) + 1;
  const lineEnd = src.indexOf('\n', end);
  // the end marker's line ending is re-emitted in the file's own style (never leaves a bare LF in a CRLF file)
  next = src.slice(0, lineStart) + inner + (lineEnd < 0 ? '' : EOL + src.slice(lineEnd + 1));
} else {
  // first run: the hand-written 22-card block (its comment line + the array)
  const re = /  \/\/ 22 张大阿卡纳[^\n]*\r?\n  var TAROT = \[[\s\S]*?\r?\n  \];\r?\n/;
  if (!re.test(src)) { console.error('fortune_daily.js 里找不到旧的 22 张牌库段落，也没有 @tarot-deck 标记'); process.exit(2); }
  next = src.replace(re, () => block + EOL);
}

const withPages = deck.filter(c => hasPage(c.slug)).length;
if (next === src) { console.log(`fortune_daily.js 的牌库已是最新（${deck.length} 张，其中 ${withPages} 张带牌义页链接）`); process.exit(0); }
if (CHECK) { console.log(`STALE：fortune_daily.js 的牌库与 deck.json / 现有牌义页不一致（应为 ${deck.length} 张，${withPages} 张带链接）`); process.exit(1); }
fs.writeFileSync(ENGINE, next);
console.log(`已更新 fortune_daily.js 的牌库：${deck.length} 张（${majors.length} 大 + ${minors.length} 小），${withPages} 张带牌义页链接`);
console.log('next: node scripts/build_fortune_pages.js  刷新 182 个页面上 fortune_daily.js 的版本号');
