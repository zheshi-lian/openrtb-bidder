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

function today() {
  const d = new Date();
  return [d.getFullYear(), String(d.getMonth() + 1).padStart(2, '0'), String(d.getDate()).padStart(2, '0')].join('-');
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

// 2026-12-13 实测更正（推翻 11-28 写下的「over quota = 站点未验证」判断）：
// 百度普通收录按日配额放行（本站 10 条/天），且单次提交条数超过剩余配额时整批被拒——
// remain=9 时推 13 条 → over quota；推 9 条 → success 9。旧实现一次推全部 URL，所以每次都被拒，
// 11-28 至 12-13 之间百度实际只收到 1 条。现在每次只推配额内的未推 URL，推成功的记入
// logs/baidu_push_state.json，下次接着推新的；全部推过后只有 sitemap 新增的 URL 会被推。
// 2026-12-14：scripts/baidu_push.js（手动入口）原先另存一份已推记录，两边互不相通，
// 手动跑会把计划任务推过的 URL 再推一遍，白耗每天 10 条。现在两个入口共用本文件的
// logs/baidu_push_state.json，旧记录由 baidu_push.js 首次运行时合并并删除。
const BAIDU_STATE = path.join(root, 'logs', 'baidu_push_state.json');
const BAIDU_QUOTA = parseInt(process.env.BAIDU_QUOTA || '10', 10);

// 推送优先级：首页 → 指南/内容页（搜索长尾的落点）→ 免费工具 → 其余（控制台/演示页）
// /home.html 是 sitemap 里的首页条目（canonical 指向根路径），与首页同级
function baiduRank(url) {
  const p = new URL(url).pathname;
  if (p === '/' || p === '/index.html' || p === '/home.html') return 0;
  if (p.startsWith('/guide/')) return 1;
  if (p.startsWith('/tool/') || p === '/free-tools.html' || p.startsWith('/en/horoscope/')) return 2;
  return 3;
}

function readBaiduState() {
  try {
    const s = JSON.parse(fs.readFileSync(BAIDU_STATE, 'utf8'));
    // 去重：旧记录里有同一 URL 写两次的，计数按去重后算
    return { pushed: Array.isArray(s.pushed) ? [...new Set(s.pushed)] : [], lastOk: typeof s.lastOk === 'string' ? s.lastOk : '' };
  } catch (e) {
    return { pushed: [], lastOk: '' };
  }
}

function saveBaiduState(state) {
  fs.mkdirSync(path.dirname(BAIDU_STATE), { recursive: true });
  fs.writeFileSync(BAIDU_STATE, JSON.stringify({ pushed: state.pushed, lastOk: state.lastOk }));
}

async function postBaidu(site, token, list) {
  const endpoint = `http://data.zz.baidu.com/urls?site=${encodeURIComponent(site)}&token=${encodeURIComponent(token)}`;
  const res = await fetch(endpoint, {
    method: 'POST',
    headers: { 'Content-Type': 'text/plain' },
    body: list.join('\n')
  });
  return { ok: res.ok, report: `${res.status} ${res.statusText} ${(await res.text()).slice(0, 800)}` };
}

function countIn(report, key) {
  const n = parseInt((report.match(new RegExp(`"${key}"\\s*:\\s*(\\d+)`)) || [])[1], 10);
  return Number.isFinite(n) ? n : null;
}

async function reportPushed(state, pushedToday, allUrls) {
  const left = allUrls.length - state.pushed.length;
  log(`[Baidu] 已推成功累计 ${state.pushed.length}/${allUrls.length}，剩余 ${left} 条`);
  await reportAlert('info',
    `百度推送成功 ${pushedToday} 条（累计 ${state.pushed.length}/${allUrls.length}，剩余 ${left} 条）`,
    { pushed_today: pushedToday, done: state.pushed.length, total: allUrls.length });
}

async function submitBaidu(allUrls) {
  const token = process.env.BAIDU_TOKEN;
  if (!token) {
    log('[Baidu] skipped: BAIDU_TOKEN not set');
    return;
  }
  const state = readBaiduState();
  const pending = allUrls
    .filter((u) => !state.pushed.includes(u))
    .sort((a, b) => baiduRank(a) - baiduRank(b) || allUrls.indexOf(a) - allUrls.indexOf(b));
  if (!pending.length) {
    log(`[Baidu] 已全部推送过（${state.pushed.length} 条），本次无新增；改版需重推用 --baidu-reset`);
    return;
  }
  const batch = pending.slice(0, BAIDU_QUOTA);
  log(`[Baidu] 累计已推 ${state.pushed.length}/${allUrls.length}，待推 ${pending.length}，本次提交 ${batch.length} 条：`);
  batch.forEach((u) => log('  ' + u));
  if (DRY_RUN) return;

  const site = process.env.BAIDU_SITE || HOST;
  let r = await postBaidu(site, token, batch);
  // 当日剩余配额比默认批量小的日子：整批被拒后先用 1 条探出剩余配额，再按探到的数量补推
  if (!r.ok && /over quota/.test(r.report) && batch.length > 1) {
    const probe = await postBaidu(site, token, batch.slice(0, 1));
    if (probe.ok) {
      const remain = countIn(probe.report, 'remain') || 0;
      const rest = batch.slice(1, 1 + remain);
      state.pushed.push(batch[0]);
      log(`[Baidu] 默认批量被拒，改用 1 条探得剩余配额，可再推 ${rest.length} 条`);
      let restOk = 0;
      if (rest.length) {
        const more = await postBaidu(site, token, rest);
        log(`[Baidu] 补推 ${rest.length} 条 ${more.report}`);
        if (more.ok) {
          restOk = countIn(more.report, 'success') ?? rest.length;
          state.pushed.push(...rest.slice(0, restOk));
        }
      }
      state.lastOk = today();
      saveBaiduState(state);
      await reportPushed(state, 1 + restOk, allUrls);
      return;
    }
    r = probe;
  }
  log(`[Baidu] ${r.report}`);
  if (/over quota/.test(r.report)) {
    if (state.lastOk === today()) {
      log('[Baidu] 今天早些时候已推送成功，配额已用完，属正常');
    } else {
      // 这正是 11-28~12-11 的失败形态：每次都「配额被拒」且当天没有任何成功记录
      log('[Baidu] 今天没有一条推送成功 → 上报到控制台报警页');
      await reportAlert('warn',
        '百度推送：今天没有任何一条推送成功（接口返回 over quota，且当天无成功记录）。连续出现说明配额为 0 或被整批拒收，见 logs/submit_search.log',
        { reason: 'over_quota_no_success', pending: pending.length });
    }
    return;
  }
  if (!r.ok) throw new Error('Baidu submission failed: ' + r.report.slice(0, 200));
  const okCount = countIn(r.report, 'success') ?? batch.length;
  state.pushed.push(...batch.slice(0, okCount));
  state.lastOk = today();
  saveBaiduState(state);
  await reportPushed(state, okCount, allUrls);
}

(async () => {
  if (argv.includes('--baidu-reset')) {
    try { fs.unlinkSync(BAIDU_STATE); } catch (e) {}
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
