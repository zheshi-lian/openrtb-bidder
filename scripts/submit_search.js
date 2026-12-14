#!/usr/bin/env node
/**
 * 搜索收录提交（可重复执行）
 *
 * 已自动化：IndexNow（Bing / Yandex / Seznam 等）
 * 需手动：Google Search Console、Bing Webmaster、百度搜索资源平台
 * 百度普通收录 API：设置 BAIDU_TOKEN 后本脚本会自动推送（按日配额分批）
 *
 * 用法：
 *   node scripts/submit_search.js                 # IndexNow 全量 + 百度（配额内的未推 URL）
 *   node scripts/submit_search.js --baidu-only    # 只推百度（每日计划任务用；IndexNow 只在内容变更时手动跑）
 *   node scripts/submit_search.js --dry-run       # 只打印将推送的清单，不发请求、不写报警
 *   node scripts/submit_search.js --baidu-reset   # 清空「已推送」记录，下次从头重推
 *   node scripts/install_baidu_push_task.js       # 安装/重装每日计划任务（每天 00:20）
 *   $env:BAIDU_TOKEN="在百度搜索资源平台复制的 token"; node scripts/submit_search.js
 *
 * 说明：
 *  - IndexNow key 必须可通过 https://dellai.xyz/<key>.txt 访问。
 *  - 百度 token 不要写进仓库，只放环境变量（.env 里的 BAIDU_TOKEN 也会被读取）。
 *  - 百度推送结果写进控制台「报警」页（alerts 表，kind=baidu_push）：成功每天一行 info，失败每天最多一条 warn。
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

const argv = process.argv.slice(2);
const DRY_RUN = argv.includes('--dry-run');
const ONLY_BAIDU = argv.includes('--baidu-only');

// 2026-12-06：站点主显统一到 www（sitemap/canonical 均为 www），默认站点随之改为 www，
// 仍可用 PUBLIC_BASE 覆盖。
const SITE = process.env.PUBLIC_BASE || 'https://www.dellai.xyz';
const HOST = new URL(SITE).host;
const INDEXNOW_KEY = '18cc7714426ceed049aff467f82db344';
const root = path.resolve(__dirname, '..');

// 2026-12-14：百度推送的实现（配额分批、整批被拒后探针补推、共用已推记录）只在
// scripts/baidu_push_core.js 里，手动入口 scripts/baidu_push.js 调的是同一份。
const { submitBaidu: submitBaiduCore, clearState: clearBaiduState } = require('./baidu_push_core');

// 运行留痕：计划任务没有控制台，结果追加到 logs/submit_search.log（logs/ 已被 .gitignore 忽略）
const LOG_FILE = path.join(root, 'logs', 'submit_search.log');
function log(...parts) {
  const line = parts.join(' ');
  console.log(line);
  try {
    fs.mkdirSync(path.dirname(LOG_FILE), { recursive: true });
    fs.appendFileSync(LOG_FILE, `[${new Date().toISOString()}] ${line}\n`);
  } catch (e) {}
}

// 结果上报到控制台「报警」页（alerts 表，写入字段同 server.js 里的各处 INSERT）。
// 2026-11-28~12-11 推送连续两周被百度整批拒收却无人发现，根因是结果只打印在没人看的控制台。
// 同一天同级别只写一条；写库失败只记日志，不影响推送本身。
async function reportAlert(level, msg, metric) {
  try {
    const mysql = require('mysql2/promise');
    const conn = await mysql.createConnection({
      host: process.env.DB_HOST || '127.0.0.1',
      port: Number(process.env.DB_PORT || 3306),
      user: process.env.DB_USER || 'test',
      password: process.env.DB_PASSWORD || '',
      database: process.env.DB_NAME || 'zhuque',
      charset: 'utf8mb4'
    });
    const [dup] = await conn.query(
      "SELECT COUNT(*) c FROM alerts WHERE kind='baidu_push' AND level=? AND created_at >= CURDATE()", [level]);
    if (dup[0].c === 0) {
      await conn.query("INSERT INTO alerts (level,kind,msg,metric) VALUES (?,?,?,?)",
        [level, 'baidu_push', String(msg).slice(0, 240), JSON.stringify(metric || {})]);
    }
    await conn.end();
  } catch (e) {
    log('[alert] 上报失败（不影响推送）: ' + e.message);
  }
}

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
  log(`[IndexNow] ${res.status} ${res.statusText} urls=${urls.length}${body ? ' ' + body : ''}`);
  if (!res.ok) throw new Error('IndexNow submission failed');
}

async function reportPushed(r) {
  const left = r.total - r.pushedTotal;
  log(`[Baidu] 已推成功累计 ${r.pushedTotal}/${r.total}，剩余 ${left} 条`);
  await reportAlert('info',
    `百度推送成功 ${r.okCount} 条（累计 ${r.pushedTotal}/${r.total}，剩余 ${left} 条）`,
    { pushed_today: r.okCount, done: r.pushedTotal, total: r.total });
}

async function submitBaidu(allUrls) {
  if (!process.env.BAIDU_TOKEN) {
    log('[Baidu] skipped: BAIDU_TOKEN not set');
    return;
  }
  const r = await submitBaiduCore({ urls: allUrls, dryRun: DRY_RUN, site: process.env.BAIDU_SITE || HOST, log });
  if (r.done) {
    log(`[Baidu] 已全部推送过（${r.pushedTotal} 条），本次无新增；改版需重推用 --baidu-reset`);
    return;
  }
  if (r.dry) return;
  if (r.overQuotaNoSuccess) {
    // 这正是 11-28~12-11 的失败形态：每次都「配额被拒」且当天没有任何成功记录
    log('[Baidu] 今天没有一条推送成功 → 上报到控制台报警页');
    await reportAlert('warn',
      '百度推送：今天没有任何一条推送成功（接口返回 over quota，且当天无成功记录）。连续出现说明配额为 0 或被整批拒收，见 logs/submit_search.log',
      { reason: 'over_quota_no_success', pending: r.pending });
    return;
  }
  if (r.alreadyOkToday) {
    log('[Baidu] 今天早些时候已推送成功，配额已用完，属正常');
    return;
  }
  if (r.okCount > 0) await reportPushed(r);
}

(async () => {
  if (argv.includes('--baidu-reset')) {
    clearBaiduState();
    log('[Baidu] 已清空「已推送」记录');
  }
  const urls = readSitemapUrls();
  if (!urls.length) throw new Error('No URLs found in sitemaps');
  log(`[sitemap] ${urls.length} URLs${argv.length ? ` args=${argv.join(' ')}` : ''}`);
  if (!ONLY_BAIDU) {
    if (DRY_RUN) log(`[IndexNow] dry-run：跳过（${urls.length} 条）`);
    else await submitIndexNow(urls);
  }
  await submitBaidu(urls);
  if (!ONLY_BAIDU) log('[Google/Bing] 仍需在 Search Console / Webmaster Tools 后台提交 sitemap（见 docs/SEARCH-CONSOLE-SUBMISSION.md）');
})().catch(async (err) => {
  console.error('[error]', err.message);
  log('[error] ' + err.message);
  // 每日任务模式下，任何异常都要在报警页留痕——静默失败是 11-28 那次事故的根因
  if (ONLY_BAIDU && !DRY_RUN) {
    await reportAlert('warn', `百度推送任务异常：${err.message}`.slice(0, 240), { reason: 'exception' });
  }
  process.exit(1);
});
