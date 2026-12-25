#!/usr/bin/env node
/**
 * 搜索收录提交（可重复执行）
 *
 * 已自动化：IndexNow（Bing / Yandex / Seznam 等）
 * 需手动：Google Search Console、Bing Webmaster、百度搜索资源平台
 * 百度普通收录 API：设置 BAIDU_TOKEN 后本脚本会自动推送
 *
 * 用法：
 *   node scripts/submit_search.js                 # 全部 sitemap URL
 *   node scripts/submit_search.js --only=fortune  # 只推每日运势页+SEO 长尾页
 *   node scripts/submit_search.js --dry-run       # 只列数量/样例，不提交
 *   $env:BAIDU_TOKEN="在百度搜索资源平台复制的 token"; node scripts/submit_search.js
 *
 * 说明：
 *  - IndexNow key 必须可通过 https://dellai.xyz/<key>.txt 访问。
 *  - 百度 token 不要写进仓库，只放环境变量。
 *  - Google 没有面向普通网页的公开即时提交 API；必须用 Search Console。
 */
'use strict';

const fs = require('fs');
const path = require('path');
// 2026-11-28：轻量读 .env（仓库无 dotenv 依赖）——BAIDU_TOKEN 配进 .env 即自动生效
try {
  const envTxt = fs.readFileSync(path.resolve(__dirname, '..', '.env'), 'utf8');
  envTxt.split(/\r?\n/).forEach((line) => {
    const m = line.match(/^([A-Z0-9_]+)=(.*)$/);
    if (m && process.env[m[1]] === undefined) process.env[m[1]] = m[2].trim();
  });
} catch (e) {}

const SITE = 'https://dellai.xyz';
const HOST = 'dellai.xyz';
const INDEXNOW_KEY = '18cc7714426ceed049aff467f82db344';
const root = path.resolve(__dirname, '..');

function readSitemapUrls() {
  const files = ['public/sitemap.xml', 'public/tool/astro/sitemap.xml', 'public/en/horoscope/sitemap.xml', 'public/sitemap-guides.xml', 'public/sitemap-insights.xml'];
  const urls = new Set();
  for (const rel of files) {
    const file = path.join(root, rel);
    if (!fs.existsSync(file)) {
      console.warn('[skip] missing', rel);
      continue;
    }
    const xml = fs.readFileSync(file, 'utf8');
    for (const m of xml.matchAll(/<loc>([^<]+)<\/loc>/g)) {
      const u = m[1].trim();
      if (u.startsWith(SITE)) urls.add(u);
    }
  }
  return [...urls];
}

async function submitIndexNow(urls) {
  const keyLocation = `${SITE}/${INDEXNOW_KEY}.txt`;
  const keyRes = await fetch(keyLocation, { cache: 'no-store' });
  const keyText = (await keyRes.text()).trim();
  if (!keyRes.ok || keyText !== INDEXNOW_KEY) {
    throw new Error(`IndexNow key not reachable at ${keyLocation} (status ${keyRes.status})`);
  }

  const res = await fetch('https://api.indexnow.org/indexnow', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json; charset=utf-8' },
    body: JSON.stringify({
      host: HOST,
      key: INDEXNOW_KEY,
      keyLocation,
      urlList: urls
    })
  });
  const body = (await res.text()).slice(0, 500);
  console.log(`[IndexNow] ${res.status} ${res.statusText} urls=${urls.length}${body ? ' ' + body : ''}`);
  if (!res.ok) throw new Error('IndexNow submission failed');
}

async function submitBaidu(urls) {
  const token = process.env.BAIDU_TOKEN;
  if (!token) {
    console.log('[Baidu] skipped: BAIDU_TOKEN not set');
    return;
  }
  const site = process.env.BAIDU_SITE || HOST;
  const endpoint = `http://data.zz.baidu.com/urls?site=${encodeURIComponent(site)}&token=${encodeURIComponent(token)}`;
  const res = await fetch(endpoint, {
    method: 'POST',
    headers: { 'Content-Type': 'text/plain' },
    body: urls.join('\n')
  });
  const body = (await res.text()).slice(0, 800);
  console.log(`[Baidu] ${res.status} ${res.statusText} ${body}`);
  // 2026-11-28 走查：over quota 持续出现 ≠ 当日配额用完——百度对未验证站点/低权重新站
  // 直接回 over quota（配额可为 0）。排查顺序：①ziyuan.baidu.com 站点是否已验证
  // ②面板「普通收录」日配额显示值 ③site 参数与验证域名是否一致（BAIDU_SITE 可覆盖）。
  if (/over quota/.test(body)) {
    console.log('[Baidu] 提示：若多日持续 over quota，先在 ziyuan.baidu.com 确认站点验证状态与「普通收录」日配额（未验证站点配额为 0）');
  }
  if (!res.ok) throw new Error('Baidu submission failed');
}

(async () => {
  let urls = readSitemapUrls();
  const onlyArg = process.argv.find((a) => a.startsWith('--only='));
  if (onlyArg) {
    const kw = onlyArg.slice('--only='.length);
    urls = urls.filter((u) => u.includes(kw));
    console.log(`[filter] --only=${kw} → ${urls.length} URLs`);
  }
  if (!urls.length) throw new Error('No URLs found in sitemaps');
  console.log(`[sitemap] ${urls.length} URLs`);
  if (process.argv.includes('--dry-run')) {
    urls.slice(0, 5).forEach((u) => console.log('  ' + u));
    console.log('[dry-run] 未提交');
    return;
  }
  await submitIndexNow(urls);
  await submitBaidu(urls);
  console.log('[Google/Bing] 仍需在 Search Console / Webmaster Tools 后台提交 sitemap（见 docs/SEARCH-CONSOLE-SUBMISSION.md）');
})().catch((err) => {
  console.error('[error]', err.message);
  process.exit(1);
});
