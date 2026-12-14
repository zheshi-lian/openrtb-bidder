/* baidu_push_core.js —— 百度「普通收录-API 主动推送」的唯一实现
 *
 * 为什么要单独抽一层（2026-12-14）：手动入口 scripts/baidu_push.js 和每日计划任务
 *   scripts/submit_search.js 原来是两份实现，配额探针那段只在计划任务里有，
 *   两边跑出两种结果。现在推送逻辑只在这里改，两个入口都调 submitBaidu()。
 *
 * 关键事实（实测）：
 *  - site 参数不能 URL 编码，编码后百度返回 {"error":400,"message":"site init fail"}。
 *  - 日配额 10 条；单次提交条数超过剩余配额时【整批】被拒（over quota）。
 *    所以整批被拒后先用 1 条探出 remain，再按探到的数量补推。
 *  - 已推记录只有一份：logs/baidu_push_state.json（旧 scripts/.baidu_pushed.json 会自动合并）。
 */
'use strict';

const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const PUBLIC = path.join(ROOT, 'public');
const STATE = path.join(ROOT, 'logs', 'baidu_push_state.json');
const LEGACY_STATE = path.join(__dirname, '.baidu_pushed.json');
const SITEMAPS = ['sitemap.xml', 'sitemap-guides.xml', 'sitemap-insights.xml', 'tool/astro/sitemap.xml', 'en/horoscope/sitemap.xml'];
const API = 'http://data.zz.baidu.com/urls?site=';

function defaultQuota() {
  const n = parseInt(process.env.BAIDU_QUOTA || '10', 10);
  return Number.isFinite(n) && n > 0 ? n : 10;
}

function today() {
  const d = new Date();
  return [d.getFullYear(), String(d.getMonth() + 1).padStart(2, '0'), String(d.getDate()).padStart(2, '0')].join('-');
}

// 全部 sitemap 合并去重，统一成 https + www（与 canonical 一致）
function readSitemapUrls() {
  const all = new Set();
  for (const rel of SITEMAPS) {
    const p = path.join(PUBLIC, rel);
    if (!fs.existsSync(p)) continue;
    const xml = fs.readFileSync(p, 'utf8');
    for (const m of xml.matchAll(/<loc>\s*([^<\s]+)\s*<\/loc>/g)) {
      let u = m[1].replace(/&amp;/g, '&').trim();
      if (!/^https?:\/\//i.test(u)) continue;
      u = u.replace(/^http:\/\//i, 'https://').replace(/^https:\/\/(?!www\.)/i, 'https://www.');
      all.add(u);
    }
  }
  return [...all];
}

function readState() {
  try {
    const s = JSON.parse(fs.readFileSync(STATE, 'utf8'));
    return {
      pushed: Array.isArray(s.pushed) ? Array.from(new Set(s.pushed)) : [],
      lastOk: typeof s.lastOk === 'string' ? s.lastOk : '',
    };
  } catch (e) { return { pushed: [], lastOk: '' }; }
}

function saveState(state) {
  fs.mkdirSync(path.dirname(STATE), { recursive: true });
  fs.writeFileSync(STATE, JSON.stringify({ pushed: state.pushed, lastOk: state.lastOk }));
}

function clearState() {
  try { fs.unlinkSync(STATE); } catch (e) {}
}

// 旧记录是 { url: ISO时间 }（或 { url: { at } }）：合并进共用记录；persist 时才落盘并删旧文件
function migrateLegacy(state, log, persist) {
  let old = null;
  try { old = JSON.parse(fs.readFileSync(LEGACY_STATE, 'utf8')); } catch (e) { return false; }
  if (!old || typeof old !== 'object') return false;
  let added = 0;
  for (const [u, v] of Object.entries(old.pushed || old)) {
    const when = typeof v === 'string' ? v : (v && v.at ? String(v.at) : '');
    if (/^https?:\/\//i.test(u) && !state.pushed.includes(u)) { state.pushed.push(u); added++; }
    const d = when.slice(0, 10);
    if (/^\d{4}-\d{2}-\d{2}$/.test(d) && d > state.lastOk) state.lastOk = d;
  }
  log('已合并旧记录 scripts/.baidu_pushed.json：新增 ' + added + ' 条，记录文件为 logs/baidu_push_state.json');
  if (persist) {
    saveState(state);
    try { fs.unlinkSync(LEGACY_STATE); } catch (e) {}
  }
  return true;
}

// 优先级：首页 → 指南/内容页（搜索长尾的落点）→ 免费工具 → 其余（控制台/演示页）
function rank(url) {
  const p = new URL(url).pathname;
  if (p === '/' || p === '/index.html' || p === '/home.html') return 0;
  if (p.startsWith('/guide/')) return 1;
  if (p.startsWith('/tool/') || p === '/free-tools.html' || p.startsWith('/en/horoscope/')) return 2;
  return 3;
}

async function postBaidu(site, token, list) {
  const res = await fetch(API + site + '&token=' + token, {
    method: 'POST',
    headers: { 'Content-Type': 'text/plain' },
    body: list.join('\n'),
  });
  return { ok: res.ok, report: res.status + ' ' + res.statusText + ' ' + (await res.text()).slice(0, 800) };
}

function countIn(report, key) {
  const n = parseInt((report.match(new RegExp('"' + key + '"\\s*:\\s*(\\d+)')) || [])[1], 10);
  return Number.isFinite(n) ? n : null;
}

// 返回值：
//   { skipped:'no_token' } | { done:true } | { dry:true } |
//   { okCount, remain, pushedTotal, total, overQuotaNoSuccess, alreadyOkToday }
async function submitBaidu(opts) {
  const o = opts || {};
  const log = o.log || console.log;
  const urls = o.urls || [];
  const dry = !!o.dryRun;
  const token = (o.token || process.env.BAIDU_TOKEN || '').trim();
  if (!token && !dry) { log('[Baidu] skipped: BAIDU_TOKEN not set'); return { skipped: 'no_token' }; }
  const site = o.site || process.env.BAIDU_SITE || new URL(process.env.PUBLIC_BASE || 'https://www.dellai.xyz').host;

  const state = readState();
  migrateLegacy(state, log, !dry);

  const pending = urls.filter((u) => !state.pushed.includes(u)).sort((a, b) => rank(a) - rank(b) || urls.indexOf(a) - urls.indexOf(b));
  const base = { total: urls.length, pushedTotal: state.pushed.length };
  if (!pending.length) { log('[Baidu] 已全部推送过（' + state.pushed.length + ' 条），本次无新增'); return Object.assign({ done: true, okCount: 0, remain: null }, base); }

  const quota = Number(o.quota) > 0 ? Number(o.quota) : defaultQuota();
  const batch = pending.slice(0, quota);
  log('[Baidu] 已推 ' + state.pushed.length + '/' + urls.length + '，待推 ' + pending.length + '，本次提交 ' + batch.length + ' 条：');
  batch.forEach((u) => log('  ' + u));
  if (dry) return Object.assign({ dry: true, okCount: 0, remain: null }, base);

  let r = await postBaidu(site, token, batch);
  let okCount = 0;
  let remain = null;

  // 整批被拒 → 用 1 条探出当日剩余配额，再按探到的数量补推
  if (!r.ok && /over quota/.test(r.report) && batch.length > 1) {
    const probe = await postBaidu(site, token, batch.slice(0, 1));
    if (probe.ok) {
      remain = countIn(probe.report, 'remain') || 0;
      okCount = 1;
      state.pushed.push(batch[0]);
      log('[Baidu] 整批被拒，用 1 条探得剩余配额 ' + remain + ' 条');
      const rest = batch.slice(1, 1 + remain);
      if (rest.length) {
        const more = await postBaidu(site, token, rest);
        log('[Baidu] 补推 ' + rest.length + ' 条 ' + more.report);
        if (more.ok) {
          // 成功条数以实际提交的条数为上限，防止接口回包里多算
          const n = Math.min(countIn(more.report, 'success') ?? rest.length, rest.length);
          state.pushed.push(...rest.slice(0, n));
          okCount += n;
        }
      }
      state.lastOk = today();
      saveState(state);
      return Object.assign({ okCount, remain, overQuotaNoSuccess: false }, base, { pushedTotal: state.pushed.length });
    }
    r = probe;
  }

  log('[Baidu] ' + r.report);
  if (/over quota/.test(r.report)) {
    return Object.assign({
      okCount: 0, remain: 0, overQuotaNoSuccess: state.lastOk !== today(), alreadyOkToday: state.lastOk === today(), pending: pending.length,
    }, base);
  }
  if (!r.ok) throw new Error('Baidu submission failed: ' + r.report.slice(0, 200));

  okCount = countIn(r.report, 'success') ?? batch.length;
  state.pushed.push(...batch.slice(0, okCount));
  state.lastOk = today();
  saveState(state);
  return Object.assign({ okCount, remain: countIn(r.report, 'remain'), overQuotaNoSuccess: false }, base, { pushedTotal: state.pushed.length });
}

module.exports = { submitBaidu, readSitemapUrls, readState, saveState, clearState, STATE, defaultQuota };
