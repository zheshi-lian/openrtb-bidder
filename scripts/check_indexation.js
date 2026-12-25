#!/usr/bin/env node
/**
 * 索引自检（indexation self-check）· 2026-12-03
 *
 * 做什么：
 *   1. 汇总 sitemap + 发布清单里的 URL
 *   2. 逐条实抓，检查 HTTP 状态 / X-Robots-Tag / meta robots / canonical / title
 *   3. 标出「不在 sitemap」「被 noindex」「异常状态」，输出可推送候选
 *
 * 不做什么（能力边界，别误用）：
 *   - 不查询百度/Bing/Google 的真实收录量。site: 查询没有稳定公开 API 且普遍反爬。
 *   - 真实收录必须在各搜索资源平台后台人工看。本脚本只保证「可被抓取 + 已进 sitemap + 已推送」。
 *
 * 用法：
 *   node scripts/check_indexation.js                 # 全量 sitemap
 *   node scripts/check_indexation.js --extra         # 只查发布清单里的新 URL
 *   node scripts/check_indexation.js --limit 20      # 抽样 20 条
 *   node scripts/check_indexation.js --json          # 机器可读输出
 *
 * 退出码：有 ERROR 级问题（HTTP 非 200 / 非预期 noindex）为 1，否则 0。
 */
'use strict';

const fs = require('fs');
const path = require('path');

// 2026-12-06：主显统一到 www，默认改用 www；仍可用 CHECK_SITE 覆盖。
const SITE = process.env.CHECK_SITE || 'https://www.dellai.xyz';
const HOST = new URL(SITE).host;
const root = path.resolve(__dirname, '..');
const args = process.argv.slice(2);
const ONLY_EXTRA = args.includes('--extra');
const AS_JSON = args.includes('--json');
const LIMIT_ARG = args.indexOf('--limit');
const LIMIT = LIMIT_ARG >= 0 ? parseInt(args[LIMIT_ARG + 1], 10) : 0;

const CONCURRENCY = 5;
const TIMEOUT_MS = 12000;

// 故意不索引的页面（交付凭证页、后台页），命中不算错误
const EXPECTED_NOINDEX = ['/geo-report.html'];

const SITEMAP_FILES = [
  'public/sitemap.xml',
  'public/sitemap-guides.xml',
  'public/sitemap-insights.xml',
  'public/tool/astro/sitemap.xml',
  'public/en/horoscope/sitemap.xml',
  'public/sitemap-fortune.xml'
];

const EXTRA_FILES = [
  'docs/traffic-2026-12-03/published-urls.txt',
  'docs/traffic-2026-11-05/published-urls.txt'
];

function readSitemapUrls() {
  const urls = new Set();
  for (const rel of SITEMAP_FILES) {
    const file = path.join(root, rel);
    if (!fs.existsSync(file)) continue;
    const xml = fs.readFileSync(file, 'utf8');
    for (const m of xml.matchAll(/<loc>([^<]+)<\/loc>/g)) {
      const u = m[1].trim();
      if (u.startsWith(SITE)) urls.add(u);
    }
  }
  return [...urls];
}

function readExtraUrls() {
  const urls = new Set();
  for (const rel of EXTRA_FILES) {
    const file = path.join(root, rel);
    if (!fs.existsSync(file)) continue;
    fs.readFileSync(file, 'utf8').split(/\r?\n/).forEach((line) => {
      const u = line.trim();
      if (!u || u.startsWith('#')) return;
      if (u.startsWith('http')) urls.add(u);
    });
  }
  return [...urls];
}

function keyOf(url) {
  try {
    const u = new URL(url);
    return u.host + u.pathname.replace(/\/$/, '/');
  } catch (e) {
    return url;
  }
}

function isExpectedNoindex(url) {
  try {
    const p = new URL(url).pathname;
    return EXPECTED_NOINDEX.some((x) => p === x || p.startsWith(x + '/'));
  } catch (e) {
    return false;
  }
}

async function checkOne(url, sitemapKeys) {
  const row = { url, status: null, in_sitemap: sitemapKeys.has(keyOf(url)), issues: [] };
  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), TIMEOUT_MS);
  try {
    const res = await fetch(url, {
      signal: ac.signal,
      redirect: 'follow',
      cache: 'no-store',
      headers: { 'User-Agent': 'AppLink-IndexSelfCheck/1.0 (+https://dellai.xyz)' }
    });
    row.status = res.status;
    const headerRobots = res.headers.get('x-robots-tag') || '';
    const html = (await res.text()).slice(0, 300000);

    if (res.status !== 200) row.issues.push('HTTP_' + res.status);
    if (/noindex/i.test(headerRobots)) row.issues.push('X_ROBOTS_NOINDEX');

    const metaRobots = [...html.matchAll(/<meta\s[^>]*name=["']robots["'][^>]*>/gi)]
      .map((m) => m[0]).join(' ');
    if (/noindex/i.test(metaRobots)) row.issues.push('META_NOINDEX');

    const canonical = (html.match(/<link\s[^>]*rel=["']canonical["'][^>]*href=["']([^"']+)["']/i) || [])[1] || '';
    row.canonical = canonical || null;
    if (!canonical) row.issues.push('NO_CANONICAL');

    const title = (html.match(/<title[^>]*>([\s\S]*?)<\/title>/i) || [])[1] || '';
    row.title = title.trim().slice(0, 80) || null;
    if (!title.trim()) row.issues.push('NO_TITLE');

    if (!row.in_sitemap) row.issues.push('NOT_IN_SITEMAP');

    const unexpectedNoindex = row.issues.some((x) => /NOINDEX/.test(x)) && !isExpectedNoindex(url);
    row.level = row.issues.some((x) => /^HTTP_/.test(x)) || unexpectedNoindex ? 'ERROR' :
      (row.issues.length ? 'WARN' : 'OK');
  } catch (e) {
    row.issues.push('FETCH_FAILED:' + (e.name === 'AbortError' ? 'timeout' : e.message).slice(0, 60));
    row.level = 'ERROR';
  } finally {
    clearTimeout(timer);
  }
  return row;
}

async function mapLimit(items, n, fn) {
  const out = new Array(items.length);
  let i = 0;
  async function worker() {
    while (i < items.length) {
      const idx = i++;
      out[idx] = await fn(items[idx], idx);
    }
  }
  await Promise.all(Array.from({ length: Math.min(n, items.length) }, worker));
  return out;
}

(async () => {
  const sitemap = readSitemapUrls();
  const sitemapKeys = new Set(sitemap.map(keyOf));
  const extra = readExtraUrls();
  let urls = ONLY_EXTRA ? extra : [...new Set([...sitemap, ...extra])];
  if (LIMIT > 0) urls = urls.slice(0, LIMIT);
  if (!urls.length) {
    console.log('没有待检查 URL。发布后请把 URL 写入 docs/traffic-2026-12-03/published-urls.txt');
    return;
  }

  console.error(`[check] ${urls.length} URLs (sitemap=${sitemap.length}, extra=${extra.length}, mode=${ONLY_EXTRA ? 'extra' : 'all'})`);
  const rows = await mapLimit(urls, CONCURRENCY, (u) => checkOne(u, sitemapKeys));

  if (AS_JSON) {
    console.log(JSON.stringify(rows, null, 2));
  } else {
    for (const r of rows) {
      const tag = r.level === 'OK' ? 'OK  ' : r.level === 'WARN' ? 'WARN' : 'ERROR';
      console.log(`${tag} ${r.status || '-'} ${r.url}${r.issues.length ? '  [' + r.issues.join(', ') + ']' : ''}`);
    }
    const ok = rows.filter((r) => r.level === 'OK').length;
    const warn = rows.filter((r) => r.level === 'WARN').length;
    const err = rows.filter((r) => r.level === 'ERROR').length;
    const pushable = rows.filter((r) => r.status === 200 && !r.issues.some((x) => /NOINDEX/.test(x))).map((r) => r.url);
    console.log(`\n汇总：OK=${ok} WARN=${warn} ERROR=${err}`);
    console.log(`可推送候选（200 且非 noindex）：${pushable.length} 条 → 交给 node scripts/submit_search.js`);
    console.log('注意：本脚本不查真实收录量。site: 收录请在百度资源平台 / Bing Webmaster 后台人工核对。');
  }

  if (rows.some((r) => r.level === 'ERROR')) process.exitCode = 1;
})().catch((e) => {
  console.error('[fatal]', e.message);
  process.exit(1);
});
