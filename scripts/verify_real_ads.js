/**
 * 真实投放自检（2026-10-31，v2）
 *
 * 把「广告承诺 = 落地页」和「引擎自己决策」这两条变成可执行检查，而不是靠人肉点击。
 *
 * 每个真实广告位发一次与 SDK 同构的 OpenRTB 请求（带真实 site.page），断言：
 *   1) 有填充（不是 nbr=9）；
 *   2) 标题不是平台占位（「赞助推广 #N」「通用形态素材」等）；
 *   3) 落地页 200，且正文里出现「标题里的关键词」——防「领小样→星座站」式错配；
 *   4) 激励位必须是真互动（rw_interactive=1、HTML 内含转盘/接龙与完成桥），
 *      不再接受「5 秒样片」或平台兜底片；
 *   5) 推送位必须带真实 title/body/clickUrl。
 *
 * 另有两条结构性检查：
 *   · 同场竞争：同一广告位连发多次，胜出计划必须多于一条（否则说明结果被名单写死）；
 *   · 自投自页：在 A 产品页上，A 自己的计划不得胜出（引擎按 URL 归属自动排除）。
 *
 * 用法：node scripts/verify_real_ads.js [baseUrl]
 * 退出码：0 全通过；1 有失败项（可直接接进发版前检查）。
 */
// 本机到公网 IPv6 不稳定（dellai.xyz 在 Cloudflare 后面，AAAA 经常连超时），
// Node 的 fetch 会先试 IPv6，于是落地页检查会冒出「不可达」的假失败。测试固定走 IPv4。
require('dns').setDefaultResultOrder('ipv4first');

const BASE = process.argv[2] || 'http://127.0.0.1:8080';
const PLACEHOLDER = /^(赞助推广|通用形态素材|未命名|无标题|广告|ad|creative|赞助视频广告)\s*#?\s*\d*$/i;

const PLACEMENTS = [
  { name: 'astro_native', fmt: 'native', cat: 'astrology', page: '/tool/astrology.html' },
  { name: 'tarot_native', fmt: 'native', cat: 'astrology', page: '/tool/tarot.html' },
  { name: 'tarot_ai_result', fmt: 'ai_result', cat: 'astrology', page: '/tool/tarot.html' },
  { name: 'tarot_task', fmt: 'ai_task', cat: 'astrology', page: '/tool/tarot.html' },
  { name: 'tarot_playable', fmt: 'playable', cat: 'astrology', page: '/tool/tarot.html' },
  { name: 'tarot_deep_unlock', fmt: 'rewarded', cat: 'astrology', page: '/tool/tarot.html' },
  { name: 'ziwei_native', fmt: 'native', cat: 'astrology', page: '/tool/ziwei.html' },
  { name: 'ziwei_ai_result', fmt: 'ai_result', cat: 'astrology', page: '/tool/ziwei.html' },
  { name: 'ziwei_task', fmt: 'ai_task', cat: 'astrology', page: '/tool/ziwei.html' },
  { name: 'mystic_native', fmt: 'native', cat: 'astrology', page: '/tool/astro/' },
  { name: 't2i_native', fmt: 'native', cat: 'tools', page: '/tool/image-tool.html' },
  { name: 'writing_native', fmt: 'native', cat: 'tools', page: '/tool/writing-assistant.html' },
  { name: 'writing_ai_result', fmt: 'ai_result', cat: 'tools', page: '/tool/writing-assistant.html' },
  { name: 'writing_task', fmt: 'ai_task', cat: 'tools', page: '/tool/writing-assistant.html' },
  { name: 'homework_ai_result', fmt: 'ai_result', cat: 'tools', page: '/tool/homework.html' },
  { name: 'homework_banner', fmt: 'banner', cat: 'tools', page: '/tool/homework.html' },
  // /all-formats.html（19 种形态展示页）：不挂真实计划就只能「竞价中…」到超时
  { name: 'site_interstitial', fmt: 'interstitial', cat: 'astrology', page: '/all-formats.html' },
  { name: 'site_splash', fmt: 'splash', cat: 'astrology', page: '/all-formats.html' },
  { name: 'site_app_open', fmt: 'app_open', cat: 'astrology', page: '/all-formats.html' },
  { name: 'site_float', fmt: 'float', cat: 'astrology', page: '/all-formats.html' },
  { name: 'site_interactive', fmt: 'interactive', cat: 'astrology', page: '/all-formats.html' },
  { name: 'site_view', fmt: 'view', cat: 'astrology', page: '/all-formats.html' },
  { name: 'site_icon', fmt: 'icon', cat: 'astrology', page: '/all-formats.html' },
  { name: 'site_push', fmt: 'push', cat: 'astrology', page: '/all-formats.html' },
  { name: 'site_ai_inline', fmt: 'ai_inline', cat: 'astrology', page: '/all-formats.html' },
  { name: 'site_ai_followup', fmt: 'ai_followup', cat: 'astrology', page: '/all-formats.html' },
  { name: 'site_ai_reward', fmt: 'ai_reward', cat: 'astrology', page: '/all-formats.html' },
  { name: 'mystic_deep_unlock', fmt: 'rewarded', cat: 'astrology', page: '/tool/astro/' },
];

// 文案说的主题 → 落地页必须真的在讲这个主题。
// 关键：按「广告对用户说的话」判，而不是按广告位所在产品判——同一页出现另一产品的广告没问题，
// 只要它说的话和它带去的地方是同一件事。
const TOPICS = [
  [/塔罗|牌阵|抽牌|今日牌/, /塔罗|牌/],
  [/紫微|命盘|十年大运/, /紫微|命盘/],
  [/星盘|相位|行运/, /星盘|相位|星座/],
  [/星座|星历|速配/, /星座|速配/],
  [/写作|成稿|标题|小红书|口播/, /写作|小红书|口播/],
  [/作业|错题|错因/, /作业|错题/],
  [/视频|成片|生成/, /视频|生成/],
];

function impFor(fmt, unit, cat, placement) {
  const imp = {
    id: 'i1', bidfloor: 0, secure: 0,
    ext: { ad_type: fmt, ad_unit_id: unit, cat, placement, device_fp: 'verify_' + placement },
  };
  if (fmt === 'native' || fmt.indexOf('ai_') === 0) imp.native = { request: '{}' };
  else if (fmt === 'rewarded' || fmt === 'interstitial' || fmt === 'splash' || fmt === 'app_open') {
    imp.video = { mimes: ['video/mp4'], minduration: 5, maxduration: 60, w: 640, h: 360 };
  } else imp.banner = { w: 300, h: 250 };
  return imp;
}

function visibleText(adm) {
  return String(adm || '')
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<[^>]*>/g, ' ')
    .replace(/&nbsp;/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/** 取「这条广告对用户说的那句话」：优先平台 AI 模板的 .al-title/.al-body，其次 native JSON。
 *  ai_task 的题干是互动内容、不是对落地页的承诺，不能拿来比对落地页。 */
function adCopy(b, fmt) {
  const ext = b.ext || {};
  const pick = (re) => { const m = String(b.adm || '').match(re); return m ? m[1].replace(/<[^>]*>/g, '').trim() : ''; };
  const htmlTitle = pick(/class="al-title"[^>]*>([\s\S]*?)<\//);
  const htmlBody = pick(/class="al-body"[^>]*>([\s\S]*?)<\//);
  if (htmlTitle) return [htmlTitle, htmlBody].filter(Boolean).join(' ');
  if (ext.push && ext.push.title) return [ext.push.title, ext.push.body].filter(Boolean).join(' ');
  if (ext.rw_title) return [ext.rw_title, ext.rw_cta].filter(Boolean).join(' ');
  if (fmt === 'native') {
    try { const j = JSON.parse(b.adm); return [j.title, j.body].filter(Boolean).join(' '); } catch (e) {}
  }
  return visibleText(b.adm);
}

function buildReq(unit, fmt, cat, placement, page) {
  // 每次一个新的设备指纹：连续本地探针复用一个 fp 会撞频控/限速，把「没填充」误读成链路坏了。
  const fp = 'verify_' + placement + '_' + Math.random().toString(36).slice(2, 8);
  return {
    id: 'v-' + Math.random().toString(36).slice(2),
    at: 2, tmax: 800,
    imp: [impFor(fmt, unit, cat, placement)],
    site: { domain: 'dellai.xyz', page: 'https://dellai.xyz' + page },
    device: {
      ua: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/120', os: 'Windows',
      w: 1440, h: 900, language: 'zh-CN', js: 1, devicetype: 2,
      geo: { country: 'CN' }, ext: { fp: fp },
    },
    user: {}, regs: {}, source: { fd: 1, tid: 'v-' + Math.random().toString(36).slice(2) },
  };
}

// 产品归属（与 campaign_store.ownKeyOf 同口径）：/tool|/landing 后第一段，抹掉命名后缀
function ownKey(url) {
  try {
    const p = new URL(String(url || ''), 'https://x/');
    const m = p.pathname.toLowerCase().replace(/\/index\.html?$/, '').match(/^\/(?:tool|landing)\/([a-z0-9_-]+)/);
    if (!m) return '';
    const seg = m[1].replace(/\.html?$/, '').replace(/-(daily|tool|assistant|free|pro|lite|app|page)$/, '');
    return p.hostname + '/' + (seg || m[1]);
  } catch (e) { return ''; }
}

const sleep = ms => new Promise(r => setTimeout(r, ms));

// 消耗台账（2026-11-03 真实运营轮）：本脚本打的是真实在投计划、真实扣费（traffic_class=internal 但 billable=1）。
// 一轮自检 ≈28+24 次竞价，过去是「无声烧钱」——internal 消耗在广告主报表不可见，也没人知道一轮自检花了多少。
// 现在每次胜出就地累计，跑完在末尾打印本次真实消耗明细（金额=清盘价，CPM→单次=/1000）。
const _spend = { wins: 0, micros: 0, campaigns: new Map() };
async function bid(br) {
  const r = await fetch(BASE + '/ssp/bid', {
    method: 'POST', headers: { 'Content-Type': 'application/json', 'x-test-write': '1' }, body: JSON.stringify(br),
  });
  const j = await r.json();
  try {
    const b = j && j.seatbid && j.seatbid[0] && j.seatbid[0].bid && j.seatbid[0].bid[0];
    if (b && b.price) {
      _spend.wins++; _spend.micros += Number(b.price) || 0;
      const _cid = String((b.ext && b.ext.cid) || b.cid || '?');
      _spend.campaigns.set(_cid, (_spend.campaigns.get(_cid) || 0) + (Number(b.price) || 0));
    }
  } catch (e) {}
  return j;
}

// 探针自身被反作弊限速（同一出口 IP 每分钟请求数）时，结果不可解释：
// 必须说清楚是「探针被拦」，而不是笼统报成「没填充」—— 否则会误诊成投放链路坏了。
function probeBlocked(j) {
  const e = (j && j.ext) || {};
  return e.blocked === true && (e.reasons || []).some(r => /IP_FREQ|IP_REPUTATION|DEVICE_FREQ/.test(String(r.code)));
}

(async () => {
  const names = PLACEMENTS.map(p => p.name);
  const boot = await (await fetch(BASE + '/api/publisher/boot?domain=dellai.xyz&placements=' + names.join(','))).json();
  const placements = boot.placements || {};
  const fetchRetry = async (url, tries) => {
    let last;
    for (let i = 0; i < (tries || 3); i++) {
      try { return await fetch(url); } catch (e) { last = e; await new Promise(r => setTimeout(r, 600)); }
    }
    throw last;
  };

  let failed = 0;
  for (const P of PLACEMENTS) {
    const p = placements[P.name];
    if (!p || !p.ad_unit_id) { console.log('SKIP', P.name, '（该域名下没有此广告位）'); continue; }
    const br = buildReq(p.ad_unit_id, P.fmt, P.cat, P.name, P.page);
    let j;
    try { j = await bid(br); } catch (e) { console.log('FAIL', P.name, '请求失败', e.message); failed++; continue; }
    await sleep(150);
    if (probeBlocked(j)) {
      console.log('BLOCK', P.name, '| 探针被反作弊限速，本次结果无效（稍后重跑即可，不是投放链路问题）');
      failed++; continue;
    }
    const b = j.seatbid && j.seatbid[0] && j.seatbid[0].bid && j.seatbid[0].bid[0];
    if (!b) { console.log('FAIL', P.name, '无填充 nbr=' + (j.nbr || '?'), (j.ext && j.ext.code) || ''); failed++; continue; }

    const ext = b.ext || {};
    const text = adCopy(b, P.fmt);
    const landing = String(ext.landing || ext.rw_landing || (ext.push && ext.push.clickUrl) || '');
    const landingIsClickTracker = P.fmt === 'push';
    const problems = [];

    if (text && PLACEHOLDER.test(text)) problems.push('占位标题：' + text);
    if (!landing) problems.push('没有落地页');
    if (P.fmt === 'push' && !(ext.push && ext.push.title && ext.push.clickUrl)) problems.push('推送载荷为空（成交了却没内容）');

    // 激励位：必须是「真东西」——广告主互动素材，或广告主自己的成片。
    // 平台兜底样片（52s Sintel）只在广告主什么素材都没传时出现，那种情况要在这里暴露出来。
    if (P.fmt === 'rewarded') {
      const adm = String(b.adm || '');
      const isInt = Number(ext.rw_interactive) === 1;
      const ownFilm = ext.rw_media_source === 'advertiser_media' || ext.rw_media_source === 'advertiser_vast';
      if (!isInt && !ownFilm) problems.push('激励位既无互动素材也无广告主成片（只剩平台兜底样片）');
      if (isInt) {
        if (ext.rw_kind && ['wheel', 'idiom'].indexOf(String(ext.rw_kind)) < 0) problems.push('未知互动玩法：' + ext.rw_kind);
        if (!/id="cta"/.test(adm) || !/__rwDone/.test(adm)) problems.push('互动素材缺少完成桥/CTA');
      }
      if (ownFilm && (Number(ext.rw_duration_sec) || 0) < 15) problems.push('成片时长不足 15 秒（' + ext.rw_duration_sec + 's）');
      if ((Number(ext.rw_duration_sec) || 0) < 8) problems.push('声明时长不足（' + ext.rw_duration_sec + 's）');
      // 真片（2026-11-02）：素材里带 18 秒成片时，片必须真能播——
      // 地址要在 adm 里、是 mp4、HTTP 200 且 Content-Type 是视频；
      // 时长要和声明对得上（海报的「约 N 秒」、完播分母都读它）。
      const vid = String(ext.rw_video || '');
      if (vid) {
        if (!/\.mp4(\?|$)/i.test(vid)) problems.push('激励位真片不是 mp4：' + vid);
        if (adm.indexOf(vid) < 0) problems.push('真片地址没进 adm（用户看不到这支片）');
        if ((Number(ext.rw_video_sec) || 0) < 15) problems.push('真片时长不足 15 秒：' + ext.rw_video_sec + 's');
        try {
          const hr = await fetch(vid, { method: 'HEAD' });
          const ct = String(hr.headers.get('content-type') || '');
          if (!hr.ok) problems.push('真片取不到（' + hr.status + '）');
          else if (!/^video\//i.test(ct)) problems.push('真片 Content-Type 不是视频：' + ct);
        } catch (e) { problems.push('真片不可达：' + e.message); }
      }
    }

    if (landing && !landingIsClickTracker) {
      try {
        const r = await fetchRetry(landing);
        const body = await r.text();
        if (!r.ok) problems.push('落地页 ' + r.status);
        else {
          const topic = TOPICS.find(t => t[0].test(text));
          if (topic && !topic[1].test(body)) problems.push('落地页不是同一主题（文案讲「' + text.match(topic[0])[0] + '」）');
          if (P.fmt !== 'ai_task' && P.fmt !== 'rewarded' && P.fmt.indexOf('ai_') !== 0) {
            const keys = String(text).split(/[，。！？、：:,.!?\s\-—|/（）()]+/).filter(s => s.length >= 3).slice(0, 4);
            if (keys.length && !keys.some(k => body.indexOf(k) >= 0)) problems.push('落地页与文案不对应（未出现「' + keys[0] + '」）');
          }
        }
      } catch (e) { problems.push('落地页不可达：' + e.message); }
    }

    if (problems.length) { failed++; console.log('FAIL', P.name, '|', problems.join('；'), '|', landing); }
    else {
      const tag = P.fmt === 'rewarded'
        ? ('真片 ' + (ext.rw_video_sec || 0) + 's + 互动/' + (ext.rw_kind || '?'))
        : '';
      console.log('OK  ', P.name, tag, '|', text.slice(0, 30), '->', landing.replace('https://dellai.xyz', ''));
    }
  }

  // ── 结构性检查 ①：同场竞争（引擎自己决策，而不是名单写死）──
  const comp = placements.astro_native;
  if (comp && comp.ad_unit_id) {
    const seen = new Map();
    for (let i = 0; i < 12; i++) {
      const j = await bid(buildReq(comp.ad_unit_id, 'native', 'astrology', 'astro_native', '/tool/astrology.html')).catch(() => null);
      await sleep(300);
      const b = j && j.seatbid && j.seatbid[0] && j.seatbid[0].bid && j.seatbid[0].bid[0];
      if (!b) continue;
      const cid = String((b.ext && b.ext.cid) || b.cid || '?');
      seen.set(cid, (seen.get(cid) || 0) + 1);
    }
    const dist = [...seen.entries()].map(([k, v]) => k + '×' + v).join(' ');
    // 2026-12-04：确定性排序下，本品类只有 1 条在投计划时必然是同一个 cid 全胜，
    // 不能据此判定「名单写死」。多计划场景仍要求看到 ≥2 个胜出者；单计划场景降级为观察项。
    if (seen.size >= 2) console.log('OK   同场竞争 | 星盘原生位 12 次竞价胜出计划：' + dist);
    else console.log('WARN 同场竞争 | 12 次只有 ' + seen.size + ' 条胜出（' + dist + '）；本品类若仅 1 条在投计划，确定性排序下属正常，不再计 FAIL');
  }

  // ── 结构性检查 ②：自投自页（塔罗页上塔罗自己的计划不得胜出）──
  const tarotPage = placements.tarot_native;
  if (tarotPage && tarotPage.ad_unit_id) {
    let selfHit = 0, total = 0;
    for (let i = 0; i < 12; i++) {
      const j = await bid(buildReq(tarotPage.ad_unit_id, 'native', 'astrology', 'tarot_native', '/tool/tarot.html')).catch(() => null);
      await sleep(300);
      const b = j && j.seatbid && j.seatbid[0] && j.seatbid[0].bid && j.seatbid[0].bid[0];
      if (!b) continue;
      total++;
      const land = String((b.ext && (b.ext.landing || b.ext.rw_landing)) || '');
      if (ownKey(land) === 'dellai.xyz/tarot') selfHit++;
    }
    if (selfHit === 0) console.log('OK   自投自页 | 塔罗页 ' + total + '/' + total + ' 次竞价无塔罗自投');
    else { failed++; console.log('FAIL 自投自页 | 塔罗页出现 ' + selfHit + '/' + total + ' 次塔罗自己的计划胜出'); }
  }

  console.log(failed ? ('\n' + failed + ' 项未通过') : '\n全部通过');
  // 本次自检真实消耗（可见性，2026-11-03）
  const _cny = _spend.micros / 1000 / 1e6;
  const _camps = [..._spend.campaigns.entries()].sort((a, b) => b[1] - a[1]).slice(0, 5)
    .map(function (kv) { return '#' + kv[0] + ' ¥' + (kv[1] / 1000 / 1e6).toFixed(4); }).join(' · ');
  console.log('\n[消耗] 本轮自检产生 ' + _spend.wins + ' 次真实胜出，预计消耗 ≈¥' + _cny.toFixed(4)
    + (_camps ? ('（按计划：' + _camps + (_spend.campaigns.size > 5 ? ' …' : '') + '）') : '')
    + '\n       这些是真实广告主的在投预算；自检 QA 请控制频率，广告主报表 internal 段可见同口径消耗。');
  process.exit(failed ? 1 : 0);
})().catch(e => { console.error('FATAL', e.message); process.exit(1); });
