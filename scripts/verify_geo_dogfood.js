#!/usr/bin/env node
/* verify_geo_dogfood.js —— 自吃狗粮：用自家 /api/seo-check 的 audit() 口径离线复算全站页面
 * 与 0052c60 / af68781 / 9aa27a0 / 7b5601c 三轮整改同一把尺子（本地读 public/*.html，
 * 避免跨洋抓取抖动；评分权重、正文判定全部来自 routes_seo_check.audit，不另写一份）。
 * 用法：node scripts/verify_geo_dogfood.js [--detail] [--all]
 *   --detail 打印每页缺口；--all 连 noindex 功能页一起列出。
 */
'use strict';
const fs = require('fs');
const path = require('path');
const root = path.resolve(__dirname, '..');
const seo = require(path.join(root, 'routes_seo_check'));

const detail = process.argv.includes('--detail');
const showAll = process.argv.includes('--all');
const pub = path.join(root, 'public');
const BASE = 'https://dellai.xyz';

function walk(dir, out = []) {
  for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, ent.name);
    if (ent.isDirectory()) {
      if (/^(node_modules|_|\.)/.test(ent.name)) continue;
      walk(full, out);
    } else if (ent.isFile() && /\.html$/i.test(ent.name)) {
      if (/^_|改前备份|backup|~$|\.bak$/i.test(ent.name)) continue;
      out.push(full);
    }
  }
  return out;
}

const files = walk(pub);
const rows = [];
const utility = []; // 站长验证等纯文本校验文件：本身不是内容页，不进收录/AI 引用分母
for (const f of files) {
  const rel = '/' + path.relative(pub, f).split(path.sep).join('/');
  const body = fs.readFileSync(f, 'utf8');
  if (/^baidu_verify_/i.test(path.basename(rel)) && !/<html/i.test(body)) {
    utility.push(rel);
    continue;
  }
  const r = seo.audit(BASE + rel, { status: 200, ms: 0, body });
  const noindexCheck = r.checks.find((c) => c.name === '未被 noindex 屏蔽');
  const noindex = !!(noindexCheck && !noindexCheck.pass);
  const failed = r.checks.filter((c) => !c.pass).map((c) => c.name);
  rows.push({ rel, score: r.finalScore, noindex, failed, checks: r.checks, quotable: r.quotable });
}
rows.sort((a, b) => a.score - b.score || a.rel.localeCompare(b.rel));

const indexable = rows.filter((r) => !r.noindex);
const full = indexable.filter((r) => r.score === 100);
const pct = (n, d) => (d ? (n / d * 100).toFixed(1) : '0.0');
const avg = (arr) => (arr.length ? (arr.reduce((s, r) => s + r.score, 0) / arr.length).toFixed(1) : '0.0');

console.log('=== dellai.xyz 自吃狗粮 · 自家 audit() 口径全站体检 ===');
console.log('HTML 总数 ' + (rows.length + utility.length) + ' · 可收录页 ' + indexable.length
  + ' · noindex 功能页 ' + (rows.length - indexable.length) + ' · 站长验证等非内容页 ' + utility.length);
console.log('可收录页满分 ' + full.length + '/' + indexable.length + ' = ' + pct(full.length, indexable.length) + '%'
  + '（历史基线 35→43 / 72 ≈ 48.6%→59.7%）');
console.log('可收录页均分 ' + avg(indexable) + ' · 全站均分 ' + avg(rows));

const freq = new Map();
for (const r of indexable) for (const name of r.failed) freq.set(name, (freq.get(name) || 0) + 1);
console.log('\n--- 可收录页缺口分布（按检查项）---');
[...freq.entries()].sort((a, b) => b[1] - a[1]).forEach(([k, v]) =>
  console.log('  ' + String(v).padStart(3) + ' 页  ' + k));

console.log('\n--- 未满分的可收录页 ---');
const notFull = indexable.filter((r) => r.score < 100);
notFull.forEach((r) => console.log('  ' + String(r.score).padStart(3) + '  ' + r.rel + '  [' + r.failed.join('、') + ']'));

if (showAll) {
  console.log('\n--- noindex 功能页（不计收录）---');
  rows.filter((r) => r.noindex).forEach((r) => console.log('  ' + String(r.score).padStart(3) + '  ' + r.rel));
}
if (detail) {
  console.log('\n--- 明细：失败检查项与建议 ---');
  for (const r of notFull) {
    console.log('\n' + r.rel + '  (' + r.score + ')');
    for (const c of r.checks.filter((x) => !x.pass)) console.log('  ✗ ' + c.name + '：' + c.msg);
  }
}
console.log('\n=== 工具页自检 ===');
const tool = rows.find((r) => r.rel === '/tool/seo-check.html');
console.log('  /tool/seo-check.html = ' + (tool ? tool.score : 'NOT FOUND') + '/100'
  + (tool && tool.failed.length ? ' [' + tool.failed.join('、') + ']' : '（各项通过）'));
