/**
 * 真实投放自检（2026-10-31）
 *
 * 目的：把「广告承诺 = 落地页」这条规则变成可执行的检查，而不是靠人肉点击。
 * 对每个在运营免费产品的真实广告位发一次 OpenRTB 请求，断言：
 *   1) 有填充（不是 nbr=9）；
 *   2) 标题不是平台占位（「赞助推广 #N」「通用形态素材」等）；
 *   3) 落地页 200，且落地页正文里确实出现「标题里的关键词」——防「领小样→星座站」式错配；
 *   4) 激励位必须有广告主自己的视频源（rw_media_source != platform_fallback）。
 *
 * 用法：node scripts/verify_real_ads.js [baseUrl]
 * 退出码：0 全通过；1 有失败项（可直接接进发版前检查）。
 */
const BASE = process.argv[2] || 'http://127.0.0.1:8080';
const PLACEHOLDER = /^(赞助推广|通用形态素材|未命名|无标题|广告|ad|creative|赞助视频广告)\s*#?\s*\d*$/i;

const PLACEMENTS = [
  ['astro_native', 'native', 'astrology'],
  ['tarot_native', 'native', 'astrology'],
  ['tarot_ai_result', 'ai_result', 'astrology'],
  ['tarot_task', 'ai_task', 'astrology'],
  ['tarot_playable', 'playable', 'astrology'],
  ['tarot_deep_unlock', 'rewarded', 'astrology'],
  ['ziwei_native', 'native', 'astrology'],
  ['ziwei_ai_result', 'ai_result', 'astrology'],
  ['ziwei_task', 'ai_task', 'astrology'],
  ['mystic_native', 'native', 'astrology'],
  ['t2i_native', 'native', 'tools'],
  ['writing_native', 'native', 'tools'],
  ['writing_ai_result', 'ai_result', 'tools'],
  ['writing_task', 'ai_task', 'tools'],
  ['homework_ai_result', 'ai_result', 'tools'],
  ['homework_banner', 'banner', 'tools'],
  // /all-formats.html（19 种形态展示页）的每一个位：不挂真实计划就只能“竞价中…”到超时
  ['site_interstitial', 'interstitial', 'astrology'],
  ['site_splash', 'splash', 'astrology'],
  ['site_app_open', 'app_open', 'astrology'],
  ['site_float', 'float', 'astrology'],
  ['site_interactive', 'interactive', 'astrology'],
  ['site_view', 'view', 'astrology'],
  ['site_icon', 'icon', 'astrology'],
  ['site_push', 'push', 'astrology'],
  ['site_ai_inline', 'ai_inline', 'astrology'],
  ['site_ai_followup', 'ai_followup', 'astrology'],
  ['site_ai_reward', 'ai_reward', 'astrology'],
  ['mystic_deep_unlock', 'rewarded', 'astrology'],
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
  if (fmt === 'native') {
    try { const j = JSON.parse(b.adm); return [j.title, j.body].filter(Boolean).join(' '); } catch (e) {}
  }
  return visibleText(b.adm);
}

(async () => {
  const names = PLACEMENTS.map(p => p[0]);
  const fetchRetry = async (url, tries) => {
    let last;
    for (let i = 0; i < (tries || 3); i++) {
      try { return await fetch(url); } catch (e) { last = e; await new Promise(r => setTimeout(r, 600)); }
    }
    throw last;
  };
  const bootRes = await fetch(BASE + '/api/publisher/boot?domain=dellai.xyz&placements=' + names.join(','));
  const boot = await bootRes.json();
  const placements = boot.placements || {};

  let failed = 0;
  for (const [name, fmt, cat] of PLACEMENTS) {
    const p = placements[name];
    if (!p || !p.ad_unit_id) { console.log('SKIP', name, '（该域名下没有此广告位）'); continue; }
    const br = {
      id: 'v-' + Math.random().toString(36).slice(2),
      at: 2, tmax: 800,
      imp: [impFor(fmt, p.ad_unit_id, cat, name)],
      site: { domain: 'dellai.xyz', page: 'https://dellai.xyz/tool/tarot.html' },
      device: {
        ua: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/120', os: 'Windows',
        w: 1440, h: 900, language: 'zh-CN', js: 1, devicetype: 2,
        geo: { country: 'CN' }, ext: { fp: 'verify_' + name },
      },
      user: {}, regs: {}, source: { fd: 1, tid: 'v-' + Math.random().toString(36).slice(2) },
    };
    let j;
    try {
      j = await (await fetch(BASE + '/ssp/bid', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(br),
      })).json();
    } catch (e) {
      console.log('FAIL', name, '请求失败', e.message); failed++; continue;
    }
    const b = j.seatbid && j.seatbid[0] && j.seatbid[0].bid && j.seatbid[0].bid[0];
    if (!b) { console.log('FAIL', name, '无填充 nbr=' + (j.nbr || '?'), (j.ext && j.ext.code) || ''); failed++; continue; }

    const ext = b.ext || {};
    const text = adCopy(b, fmt);
    const title = text;
    const landing = String(ext.landing || (ext.push && ext.push.clickUrl) || '');
    const landingIsClickTracker = fmt === 'push';
    const problems = [];

    if (title && PLACEHOLDER.test(title)) problems.push('占位标题：' + title);
    if (!landing) problems.push('没有落地页');
    if (fmt === 'rewarded' && ext.rw_media_source === 'platform_fallback') problems.push('激励位用了平台兜底样片');
    if (fmt === 'push' && !(ext.push && ext.push.title && ext.push.clickUrl)) problems.push('推送载荷为空（成交了却没内容）');

    if (landing && !landingIsClickTracker) {
      try {
        const r = await fetchRetry(landing);
        const body = await r.text();
        if (!r.ok) problems.push('落地页 ' + r.status);
        else {
          // ① 主题必须对得上：说塔罗就要落到塔罗页，说作业就要落到作业页
          const topic = TOPICS.find(t => t[0].test(text));
          if (topic && !topic[1].test(body)) problems.push('落地页不是同一主题（文案讲「' + text.match(topic[0])[0] + '」）');
          // ② 文案关键词至少命中一段。
          //    ai_task 的题干是互动题、ai_* 的文案是“此刻的一句邀请”，都不是对落地页内容的逐字承诺，
          //    它们只受上一条「主题要对应」约束（塔罗邀请→塔罗页，而不是→星座页）。
          if (fmt !== 'ai_task' && fmt.indexOf('ai_') !== 0) {
            const keys = String(text).split(/[，。！？、：:,.!?\s\-—|/（）()]+/).filter(s => s.length >= 3).slice(0, 4);
            if (keys.length && !keys.some(k => body.indexOf(k) >= 0)) problems.push('落地页与文案不对应（未出现「' + keys[0] + '」）');
          }
        }
      } catch (e) { problems.push('落地页不可达：' + e.message); }
    }

    if (problems.length) { failed++; console.log('FAIL', name, '|', problems.join('；'), '|', landing); }
    else console.log('OK  ', name, '|', text.slice(0, 28), '->', landing.replace('https://dellai.xyz', ''));
  }
  console.log(failed ? ('\n' + failed + ' 项未通过') : '\n全部通过');
  process.exit(failed ? 1 : 0);
})().catch(e => { console.error('FATAL', e.message); process.exit(1); });
