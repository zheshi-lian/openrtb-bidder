/* baidu_push.js —— 把 sitemap 里的 URL 主动推给百度（普通收录 API）
 *
 * 为什么要有它：站点未办 ICP 备案 + 源站在境外，百度自然抓取极慢。
 *   「普通收录-API 主动推送」不依赖备案，走已交付的 token 即可提交（有独立日配额）。
 *
 * 用法：
 *   node scripts/baidu_push.js            # 推送全部 sitemap 里的 URL（自动去重，跳过 7 天内推过的）
 *   node scripts/baidu_push.js --limit 7  # 只推 7 条（日配额只有 10 条，按优先级取）
 *   node scripts/baidu_push.js --dry-run  # 只打印将推送的 URL，不发请求
 *
 * 依赖：.env 里的 BAIDU_TOKEN（16 位）；site 固定 https://www.dellai.xyz
 * 已推记录：与每日计划任务（scripts/submit_search.js）共用 logs/baidu_push_state.json，
 *   推过的 URL 不再重复推，两个入口不会互相抢配额。
 *   旧的 scripts/.baidu_pushed.json 会在首次运行时合并进来并删除。
 */
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const PUBLIC = path.join(ROOT, 'public');
const SITE = 'https://www.dellai.xyz';
// site 参数【不能】URL 编码：编码后百度返回 {"error":400,"message":"site init fail"}（实测）。
const API = 'http://data.zz.baidu.com/urls?site=' + SITE + '&token=';
// 2026-12-14：与 submit_search.js 共用同一份记录（logs/ 已被 .gitignore 忽略）。
// 以前各写各的，手动跑本脚本会重复推计划任务推过的 URL，白耗每天 10 条配额。
const STATE = path.join(ROOT, 'logs', 'baidu_push_state.json');
const LEGACY_STATE = path.join(__dirname, '.baidu_pushed.json');

// 日配额只有 10 条：先推最能带自然流量的入口，其余按 sitemap 顺序慢慢补。
const PRIORITY = [
  'https://www.dellai.xyz/',
  'https://www.dellai.xyz/free-tools.html',
  'https://www.dellai.xyz/tool/tarot.html',
  'https://www.dellai.xyz/tool/astro/',
  'https://www.dellai.xyz/tool/star-cal.html',
  'https://www.dellai.xyz/tool/ziwei.html',
  'https://www.dellai.xyz/guide/tarot/index.html',
  'https://www.dellai.xyz/guide/ai-tarot.html',
  'https://www.dellai.xyz/guide/ai-astrology.html',
  'https://www.dellai.xyz/guide/ai-ziwei.html',
];

function today() {
  const d = new Date();
  return [d.getFullYear(), String(d.getMonth() + 1).padStart(2, '0'), String(d.getDate()).padStart(2, '0')].join('-');
}
function loadState() {
  try {
    const s = JSON.parse(fs.readFileSync(STATE, 'utf8'));
    return {
      pushed: Array.isArray(s.pushed) ? Array.from(new Set(s.pushed)) : [],
      lastOk: typeof s.lastOk === 'string' ? s.lastOk : '',
    };
  } catch (e) { return { pushed: [], lastOk: '' }; }
}
function saveState(s) {
  try {
    fs.mkdirSync(path.dirname(STATE), { recursive: true });
    fs.writeFileSync(STATE, JSON.stringify({ pushed: s.pushed, lastOk: s.lastOk }));
  } catch (e) {}
}

// 一次性迁移：旧记录是 { url: ISO时间 }（或 { url: { at } }），合并进共用记录后删掉旧文件。
function migrateLegacy(state) {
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
  saveState(state);
  try { fs.unlinkSync(LEGACY_STATE); } catch (e) {}
  console.log('已合并旧记录 scripts/.baidu_pushed.json：新增 ' + added + ' 条，记录文件改为 logs/baidu_push_state.json');
  return true;
}

// .env 轻量加载（与 server.js 同口径，不覆盖已注入的环境变量）
(function loadEnv() {
  const ep = path.join(ROOT, '.env');
  if (!fs.existsSync(ep)) return;
  for (const line of fs.readFileSync(ep, 'utf8').split('\n')) {
    const m = line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)\s*$/);
    if (!m || line.trim().startsWith('#') || !line.trim()) continue;
    if (process.env[m[1]] === undefined) process.env[m[1]] = m[2].replace(/^["']|["']$/g, '');
  }
})();

const SITEMAPS = ['sitemap.xml', 'sitemap-guides.xml', 'sitemap-insights.xml', 'tool/astro/sitemap.xml', 'en/horoscope/sitemap.xml'];

function urlsFrom(file) {
  const p = path.join(PUBLIC, file);
  if (!fs.existsSync(p)) return [];
  const xml = fs.readFileSync(p, 'utf8');
  const out = [];
  const re = /<loc>\s*([^<\s]+)\s*<\/loc>/gi;
  let m;
  while ((m = re.exec(xml))) out.push(m[1].replace(/&amp;/g, '&'));
  return out;
}

async function main() {
  const dry = process.argv.includes('--dry-run');
  const token = (process.env.BAIDU_TOKEN || '').trim();
  if (!token && !dry) {
    console.error('缺少 BAIDU_TOKEN（.env）。先去百度搜索资源平台复制 token。');
    process.exit(1);
  }

  // 全部 sitemap 合并去重；只保留 www 主机（与 canonical 一致）
  const all = new Set();
  SITEMAPS.forEach((f) => urlsFrom(f).forEach((u) => {
    if (!/^https?:\/\//i.test(u)) return;
    all.add(u.replace(/^http:\/\//i, 'https://').replace(/^https:\/\/(?!www\.)/i, 'https://www.'));
  }));
  // 旧记录只在这里迁移一次：dry-run 也迁移（不花配额、不发请求），方便核对条数。
  const state = loadState();
  migrateLegacy(state);
  const done = new Set(state.pushed);
  const rank = (u) => { const i = PRIORITY.indexOf(u); return i < 0 ? 999 : i; };
  const urls = Array.from(all).filter((u) => !done.has(u)).sort((a, b) => rank(a) - rank(b));
  const lim = Number((process.argv.find((a) => a.startsWith('--limit=')) || '').split('=')[1]
    || (process.argv.includes('--limit') ? process.argv[process.argv.indexOf('--limit') + 1] : 0) || 0);
  const todo = lim > 0 ? urls.slice(0, lim) : urls;
  console.log('sitemap 合并去重后 URL 数：' + all.size + '，已推过 ' + state.pushed.length + ' 条，未推的：' + urls.length + '，本次推：' + todo.length);
  if (!todo.length) return;
  if (dry) { todo.forEach((u) => console.log(u)); return; }

  // 百度单次上限 2000 条，这里按 1000 一批，避免超限
  const BATCH = 1000;
  let ok = 0, remain = null;
  for (let i = 0; i < todo.length; i += BATCH) {
    const chunk = todo.slice(i, i + BATCH);
    const res = await fetch(API + token, {
      method: 'POST',
      headers: { 'Content-Type': 'text/plain' },
      body: chunk.join('\n'),
    });
    const text = await res.text();
    let j = {};
    try { j = JSON.parse(text); } catch (e) {}
    if (res.ok && typeof j.success === 'number') {
      ok += j.success;
      remain = j.remain;
      const okList = chunk.slice(0, j.success);
      okList.forEach((u) => { if (!state.pushed.includes(u)) state.pushed.push(u); });
      if (j.success > 0) state.lastOk = today();
      saveState(state);
      console.log('批次 ' + (i / BATCH + 1) + '：success=' + j.success + ' remain=' + j.remain + ' not_same_site=' + (j.not_same_site || 0) + ' not_valid=' + (j.not_valid || 0));
      if (Array.isArray(j.not_same_site) && j.not_same_site.length) console.log('  不是本站 URL：' + j.not_same_site.slice(0, 5).join(', '));
      if (Array.isArray(j.not_valid) && j.not_valid.length) console.log('  无效 URL：' + j.not_valid.slice(0, 5).join(', '));
    } else {
      console.error('批次 ' + (i / BATCH + 1) + ' 失败：HTTP ' + res.status + ' ' + text.slice(0, 300));
    }
  }
  console.log('\n推送完成：成功 ' + ok + ' 条，今日剩余配额 ' + remain);
}

main().catch((e) => { console.error('推送异常：' + e.message); process.exit(1); });
