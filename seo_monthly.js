/* seo_monthly.js — 生成 12 个星座页的「本月运势」静态正文（2026-12-04）
 *
 * 为什么做：/tool/astro/* 的运势全是运行时 JS 调接口生成的，爬虫抓页面只有标题、
 *   性格介绍和 FAQ，正文一片空白 —— 26 个页面等于没有可索引内容。
 *   把「本月」这一档写成静态 HTML，是给这 12 页补正文最便宜的方式；
 *   而且月度内容天然有更新节奏，比一次性写完的静态页更耐看。
 *
 * 设计约束：
 *   · 同 URL 更新，不新建 URL（新 URL 会稀释权重、制造重复内容）；
 *   · 幂等：内容包在 <!--MONTHLY:START …--> / <!--MONTHLY:END--> 之间，重跑只替换这一段；
 *   · 失败不破坏页面：某个星座生成失败就保留上一版（首次失败则整段不插入）；
 *   · 生成结果落在 data/seo_monthly/<YYYY-MM>.json，重跑直接复用，不重复花钱；
 *   · 中途可将 --force 传进来强制重写当月缓存。
 *
 * 用法：node seo_monthly.js            当月缺内容就补齐（已有则复用缓存，只重写页面）
 *       node seo_monthly.js --if-stale 当月缓存完整时立即退出（自动刷新用这个，避免重启就跑一遍）
 *       node seo_monthly.js --force    忽略缓存重新生成 12 个星座（会花钱，仅在内容写坏时用）
 *   定时：不用 cron——monthly_refresh.js 在服务进程内调度（启动 45s 后 + 每 6 小时），
 *         start_stack.ps1 的 3.5 步开机再拉一次；两者靠 .lock 互斥。
 */
'use strict';
try { require('dotenv').config(); } catch (e) { /* 没装 dotenv 时用环境变量 */ }

const fs = require('fs');
const path = require('path');
const llm = require('./llm');

const FORCE = process.argv.indexOf('--force') >= 0;
// --if-stale：只在「当月缓存还不完整」时才生成。自动刷新（服务内定时 / 启动脚本）一律带它，
//   否则每次重启都会白跑一遍 12 个星座（约 90s + 真金白银的 token）。
const IF_STALE = process.argv.indexOf('--if-stale') >= 0;
const PUB = path.join(__dirname, 'public', 'tool', 'astro');
const CACHE_DIR = path.join(__dirname, 'data', 'seo_monthly');

const SIGNS = [
  { key: 'aries', name: '白羊座', en: 'Aries', dates: '3.21 – 4.19', element: '火象' },
  { key: 'taurus', name: '金牛座', en: 'Taurus', dates: '4.20 – 5.20', element: '土象' },
  { key: 'gemini', name: '双子座', en: 'Gemini', dates: '5.21 – 6.21', element: '风象' },
  { key: 'cancer', name: '巨蟹座', en: 'Cancer', dates: '6.22 – 7.22', element: '水象' },
  { key: 'leo', name: '狮子座', en: 'Leo', dates: '7.23 – 8.22', element: '火象' },
  { key: 'virgo', name: '处女座', en: 'Virgo', dates: '8.23 – 9.22', element: '土象' },
  { key: 'libra', name: '天秤座', en: 'Libra', dates: '9.23 – 10.23', element: '风象' },
  { key: 'scorpio', name: '天蝎座', en: 'Scorpio', dates: '10.24 – 11.22', element: '水象' },
  { key: 'sagittarius', name: '射手座', en: 'Sagittarius', dates: '11.23 – 12.21', element: '火象' },
  { key: 'capricorn', name: '摩羯座', en: 'Capricorn', dates: '12.22 – 1.19', element: '土象' },
  { key: 'aquarius', name: '水瓶座', en: 'Aquarius', dates: '1.20 – 2.18', element: '风象' },
  { key: 'pisces', name: '双鱼座', en: 'Pisces', dates: '2.19 – 3.20', element: '水象' }
];

const NOW = new Date();
const YM = NOW.getFullYear() + '-' + String(NOW.getMonth() + 1).padStart(2, '0');
const YM_CN = NOW.getFullYear() + ' 年 ' + (NOW.getMonth() + 1) + ' 月';
const SECTIONS = ['整体节奏', '事业学业', '感情人际', '财运与提醒'];
const LOCK_FILE = path.join(__dirname, 'data', 'seo_monthly', '.lock');
const LOCK_STALE_MS = 30 * 60 * 1000;   // 一轮串行 12 个约 90s；超过 30 分钟的锁视为上次进程被杀后残留

// 当月缓存是否「完整」：文件存在且 12 个星座都有正文。
//   不只看文件存在 —— 首次跑可能只成功部分（供应商限流），那种半套缓存必须允许下次重跑补齐。
function isFreshCache(ym, dir) {
  try {
    const f = path.join(dir || CACHE_DIR, ym + '.json');
    if (!fs.existsSync(f)) return false;
    const c = JSON.parse(fs.readFileSync(f, 'utf8'));
    return SIGNS.every(s => c[s.key] && typeof c[s.key].text === 'string' && c[s.key].text.length > 200);
  } catch (e) { return false; }
}

// 互斥：服务内定时器与启动脚本可能同时拉起，两轮并发只会互相限流并把写文件搅在一起。
function acquireLock() {
  try {
    if (fs.existsSync(LOCK_FILE)) {
      const st = fs.statSync(LOCK_FILE);
      if (Date.now() - st.mtimeMs < LOCK_STALE_MS) return false;
    }
    fs.mkdirSync(path.dirname(LOCK_FILE), { recursive: true });
    fs.writeFileSync(LOCK_FILE, String(process.pid), 'utf8');
    return true;
  } catch (e) { return true; }   // 锁都写不了就别拦自己（宁可跑一次）
}
function releaseLock() {
  try { if (fs.existsSync(LOCK_FILE)) fs.unlinkSync(LOCK_FILE); } catch (e) {}
}

const SYSTEM =
  '你是中文星座内容编辑。写具体、可执行、口语的运势，不写绝对化预言，不做医疗/投资/情感决策的断言，' +
  '不出现「AI」「模型」「生成」等词，不出现任何占位符。';

function userPrompt(s) {
  return [
    '写 ' + YM_CN + '「' + s.name + '」（' + s.en + '，' + s.dates + '，' + s.element + '）的月度运势，全篇 550–700 个汉字。',
    '严格按四个小标题分段，每段以「## 」开头，标题依次是：' + SECTIONS.join('、') + '。',
    '每段 120–170 字，写具体场景和可执行动作（例如「把周三下午留给需要专注的事」），不要堆「你可能会感到」这类空话。',
    '正文里至少出现一次「' + s.name + '」全称（不要全篇只用「你」）。',
    '只允许在「财运与提醒」段里给一个幸运元素（数字或颜色，二选一），不要罗列清单。',
    '不要写前言、结语、Markdown 代码块，直接从第一个「## 」开始。'
  ].join('\n');
}

function cnCount(t) { return (String(t).match(/[\u4e00-\u9fa5]/g) || []).length; }

function parseSections(text) {
  const parts = String(text || '').split(/\r?\n(?=##\s*)/);
  const out = [];
  for (const raw of parts) {
    const m = raw.match(/^##\s*([^\n]{2,20})\s*\r?\n([\s\S]+)$/);
    if (!m) continue;
    out.push({ title: m[1].replace(/[：:].*$/, '').trim(), body: m[2].replace(/\s+$/g, '').trim() });
  }
  return out;
}

// 校验：宁可不写，也不把半截/跑题/带占位符的稿子写进静态页
function validate(s, text) {
  const errs = [];
  const cn = cnCount(text);
  if (cn < 380) errs.push('汉字数 ' + cn + ' < 380');
  // 2026-12-04 实测：模型常写「金牛」不写「金牛座」，按全称卡会误杀 5/12 篇切题稿。
  //   判定放宽为「全称 / 去掉座字的简称 / 英文名」任一命中；页面标题本身就带星座名，
  //   所以这里的用途只是挡住「写成了别的星座」。
  const shortName = s.name.replace(/座$/, '');
  if (String(text).indexOf(s.name) < 0 && String(text).indexOf(shortName) < 0 && String(text).indexOf(s.en) < 0) {
    errs.push('正文没有出现星座名');
  }
  if (/[\{\}]|XX|xx|占位|TODO/.test(text)) errs.push('含占位符');
  if (/作为(一个)?(AI|人工智能)|语言模型/.test(text)) errs.push('提到模型身份');
  const secs = parseSections(text);
  if (secs.length < 4) errs.push('分段数 ' + secs.length + ' < 4');
  for (const t of SECTIONS) {
    if (!secs.some(x => x.title.indexOf(t) >= 0)) errs.push('缺少段落「' + t + '」');
  }
  return { ok: errs.length === 0, errs, secs, cn };
}

function esc(s) {
  return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

function buildBlock(s, secs) {
  const body = secs.map(x =>
    '    <h3>' + esc(x.title) + '</h3>\n    <p>' + esc(x.body) + '</p>'
  ).join('\n');
  return [
    '<!--MONTHLY:START ' + YM + '-->',
    // data-ym 给 /month-guard.js 用：浏览器里对不上当月就隐藏，避免跨月后显示过期运势。
    '  <section class="panel" id="month-static" data-ym="' + YM + '">',
    '    <h2>' + YM_CN.replace(/ /g, '') + s.name + '运势（本月）</h2>',
    body,
    '    <p class="fine" style="color:#7f88a8;font-size:12.5px">本月运势由 AI 生成，每月更新；仅供娱乐与自我觉察，不构成任何决策建议。</p>',
    '  </section>',
    '  <!--MONTHLY:END ' + YM + '-->'
  ].join('\n');
}

function patchPage(file, block) {
  let html = fs.readFileSync(file, 'utf8');
  const re = /<!--MONTHLY:START[\s\S]*?<!--MONTHLY:END[^>]*-->/;
  if (re.test(html)) {
    fs.writeFileSync(file, html.replace(re, block), 'utf8');
    return 'replaced';
  }
  // 首次插入：放在 FAQ 之前（锚点固定存在；找不到就跳过，不用模糊正则硬塞）
  const anchor = '<section class="panel" id="faq">';
  const i = html.indexOf(anchor);
  if (i < 0) return 'no-anchor';
  html = html.slice(0, i) + block + '\n\n  ' + html.slice(i);
  fs.writeFileSync(file, html, 'utf8');
  return 'inserted';
}

async function genOne(s) {
  // 注意 chat(system, user, jsonMode, opts)：第三位是 jsonMode，这里要纯文本正文
  const trace = typeof llm.createTrace === 'function' ? llm.createTrace() : {};
  const text = await llm.chat(SYSTEM, userPrompt(s), false, {
    maxTokens: 1400, temperature: 0.7, timeoutMs: 90000,
    thinking: { type: 'disabled' }, trace
  });
  return { text, fail: trace && trace.lastFailure ? trace.lastFailure : null };
}

async function main() {
  if (!fs.existsSync(CACHE_DIR)) fs.mkdirSync(CACHE_DIR, { recursive: true });
  const cacheFile = path.join(CACHE_DIR, YM + '.json');
  if (IF_STALE && isFreshCache(YM)) {
    console.log('[monthly] ' + YM + ' 当月缓存已完整，跳过（--if-stale）');
    process.exit(0);
  }
  if (!acquireLock()) {
    console.log('[monthly] 已有一轮在跑（.lock < 30min），本次跳过');
    process.exit(0);
  }
  const cache = (!FORCE && fs.existsSync(cacheFile)) ? JSON.parse(fs.readFileSync(cacheFile, 'utf8')) : {};

  const results = [];
  // 2026-12-04 实测：并发 3 时只有前 3 个拿到结果，其余全是供应商限流；串行 12 个约 90s，
  //   月度任务一个月跑一次，串行换稳定性完全值得。
  const CONC = 1;
  let idx = 0;
  async function worker() {
    while (idx < SIGNS.length) {
      const s = SIGNS[idx++];
      const file = path.join(PUB, s.key + '.html');
      if (!fs.existsSync(file)) { results.push({ sign: s.key, status: 'no-page' }); continue; }
      let entry = cache[s.key];
      if (!entry || FORCE) {
        let text = null;
        let why = '';
        for (let attempt = 0; attempt < 2 && !text; attempt++) {
          let r = null;
          try { r = await genOne(s); } catch (e) { why = 'throw:' + (e && e.message); }
          const cand = r && r.text;
          if (cand) {
            const v = validate(s, cand);
            if (v.ok) text = cand;
            else why = 'invalid:' + v.errs.join(';');
          } else if (r && r.fail) {
            why = 'model:' + (r.fail.kind || '') + ':' + (r.fail.message || '');
          }
          if (!text) await new Promise(rr => setTimeout(rr, 2500));   // 供应商限流窗口内重试，间隔放大
        }
        if (!text) { console.warn('  × ' + s.key + ' 未写入 (' + why + ')'); results.push({ sign: s.key, status: 'gen-failed', why }); continue; }
        entry = { text, at: Date.now() };
        cache[s.key] = entry;
        fs.writeFileSync(cacheFile, JSON.stringify(cache, null, 2), 'utf8');
      }
      const v = validate(s, entry.text);
      if (!v.ok) { results.push({ sign: s.key, status: 'invalid:' + v.errs.join(';') }); continue; }
      const how = patchPage(file, buildBlock(s, v.secs));
      results.push({ sign: s.key, status: how, cn: v.cn, secs: v.secs.length });
      console.log('  ✓ ' + s.key + '  ' + how + '  ' + v.cn + ' 汉字 / ' + v.secs.length + ' 段');
    }
  }
  await Promise.all(Array.from({ length: CONC }, worker));

  const ok = results.filter(r => r.status === 'inserted' || r.status === 'replaced').length;
  console.log('\n[monthly] ' + YM + '  ' + ok + '/' + SIGNS.length + ' 页已写入');
  const bad = results.filter(r => !(r.status === 'inserted' || r.status === 'replaced'));
  if (bad.length) console.log('[monthly] 未写入: ' + JSON.stringify(bad));
  // 先释放锁再退出：process.exit 不会执行 finally，锁留着会让下一轮（乃至下个月的定时刷新）
  //   在 30 分钟窗口内被自己误判为「已有一轮在跑」而跳过。
  releaseLock();
  process.exit(ok === SIGNS.length ? 0 : 1);
}

if (require.main === module) {
  main().catch(e => { releaseLock(); console.error('[monthly] FATAL', e && e.message); process.exit(1); });
}

// 只导出外部真正使用的：monthly_refresh 用它判定「当月内容是否就绪」。
module.exports = { isFreshCache };
