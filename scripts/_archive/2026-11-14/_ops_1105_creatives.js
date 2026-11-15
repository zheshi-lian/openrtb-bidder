// _ops_1105_creatives.js —— 真实账户「星座」优质素材生产轮（2026-11-05）
// 打法依据（起量公式）：品类严格 astrology；名义价 ≥ 老计划×1.4；只声明有素材的形态。
// 素材纪律：整卡可点 <a>（CTA_NOT_CLICKABLE 防线）、真实落地页、内联样式自包含、体积<10KB、
// 文案禁绝对化（最/必/稳赚），数字均为产品真实能力（3秒/三条/免注册）。
const BASE = 'http://127.0.0.1:8080';

const BOX = (inner) =>
  '<a href="https://dellai.xyz{LP}" target="_blank" rel="noopener" style="text-decoration:none;color:inherit;display:block">{WRAP}</a>';

function card(lp, inner) {
  return '<a href="https://dellai.xyz' + lp + '" target="_blank" rel="noopener" style="text-decoration:none;color:inherit;display:block">' + inner + '</a>';
}

const FONT = 'font-family:Montserrat,system-ui,-apple-system,\'PingFang SC\',\'Microsoft YaHei\',sans-serif;';

const creatives = [
  // ── 1. native · 紫微感情宫（差异化于既有「引擎数据版/星图引擎版」）────────
  {
    format: 'native', width: 300, height: 250,
    title: '紫微命盘：把感情宫拆成三条建议',
    landing_url: 'https://dellai.xyz/tool/ziwei.html',
    content: card('/tool/ziwei.html',
      '<div style="width:300px;height:250px;overflow:hidden;background:#0c0d12;' + FONT + 'color:#eceef2">' +
      '<div style="padding:14px 16px 0"><div style="font-size:10px;letter-spacing:2px;color:#8b5cf6;font-weight:700">ZIWEI · 感情宫</div>' +
      '<div style="font-size:18px;font-weight:800;margin-top:6px;line-height:1.35">想问感情？<br>先看你的感情宫</div></div>' +
      '<div style="display:flex;gap:8px;padding:12px 16px 0">' +
      ['态度', '节奏', '沟通'].map((k, i) => '<div style="flex:1;background:#15171f;border:1px solid #262a35;border-radius:8px;padding:8px 6px;text-align:center"><div style="font-size:16px">' + ['💬', '⏳', '🔑'][i] + '</div><div style="font-size:11px;color:#c9cdd6;margin-top:2px">' + k + '</div></div>').join('') +
      '</div><div style="padding:12px 16px 0"><div style="font-size:12px;color:#9aa0ad;line-height:1.5">AI 排盘把感情宫拆成 3 条可执行建议——免费，不用注册。</div>' +
      '<div style="margin-top:10px;display:inline-block;background:#8b5cf6;color:#fff;font-size:13px;font-weight:700;padding:8px 18px;border-radius:999px">排我的命盘 →</div></div></div>')
  },
  // ── 2. native · 塔罗决策钩子 ────────────────────────────────────────
  {
    format: 'native', width: 300, height: 250,
    title: '塔罗一抽：问一个具体的问题',
    landing_url: 'https://dellai.xyz/tool/tarot.html',
    content: card('/tool/tarot.html',
      '<div style="width:300px;height:250px;overflow:hidden;background:linear-gradient(160deg,#0c0d12 60%,#1a1030);' + FONT + 'color:#eceef2">' +
      '<div style="padding:14px 16px 0"><div style="font-size:10px;letter-spacing:2px;color:#8b5cf6;font-weight:700">TAROT · 今日一抽</div>' +
      '<div style="font-size:18px;font-weight:800;margin-top:6px;line-height:1.35">别问「他喜不喜欢我」<br>问一个具体的问题</div></div>' +
      '<div style="padding:10px 16px 0"><div style="font-size:12px;color:#9aa0ad;line-height:1.55">牌面给的是视角，不是答案。抽一张，3 秒出解读：现状 / 阻碍 / 下一步。</div>' +
      '<div style="margin-top:12px;display:inline-block;background:#8b5cf6;color:#fff;font-size:13px;font-weight:700;padding:8px 18px;border-radius:999px">抽今日一牌 →</div></div></div>')
  },
  // ── 3. banner 300×250 · 今日提醒 ───────────────────────────────────
  {
    format: 'banner', width: 300, height: 250,
    title: '今日该防什么？星盘提醒',
    landing_url: 'https://dellai.xyz/tool/astro.html',
    content: card('/tool/astro.html',
      '<div style="width:300px;height:250px;overflow:hidden;background:#0c0d12;' + FONT + 'color:#eceef2;position:relative">' +
      '<div style="position:absolute;top:-30px;right:-30px;width:110px;height:110px;border-radius:50%;background:radial-gradient(circle,#8b5cf633,transparent 70%)"></div>' +
      '<div style="padding:18px 16px 0"><div style="font-size:10px;letter-spacing:2px;color:#8b5cf6;font-weight:700">ASTRO · DAILY</div>' +
      '<div style="font-size:22px;font-weight:800;margin-top:8px;line-height:1.3">今天<br>该防什么？</div>' +
      '<div style="font-size:12px;color:#9aa0ad;margin-top:8px">按当天星盘相位给三条提醒：该冲 / 该稳 / 该防。</div>' +
      '<div style="margin-top:14px;display:inline-block;background:#8b5cf6;color:#fff;font-size:13px;font-weight:700;padding:8px 20px;border-radius:999px">免费查 3 秒 →</div></div></div>')
  },
  // ── 4. banner 320×50 · 紧凑单行 ────────────────────────────────────
  {
    format: 'banner', width: 320, height: 50,
    title: '查今日星座提醒 · 免费3秒',
    landing_url: 'https://dellai.xyz/tool/astro.html',
    content: card('/tool/astro.html',
      '<div style="width:320px;height:50px;overflow:hidden;background:#0c0d12;' + FONT + 'color:#eceef2;display:flex;align-items:center;gap:10px;padding:0 12px;box-sizing:border-box">' +
      '<div style="width:26px;height:26px;border-radius:50%;background:radial-gradient(circle at 35% 35%,#a78bfa,#6d28d9);flex:none"></div>' +
      '<div style="font-size:13px;font-weight:700;white-space:nowrap">查今日星座提醒</div>' +
      '<div style="font-size:11px;color:#9aa0ad;white-space:nowrap">免费 · 3 秒</div>' +
      '<div style="margin-left:auto;background:#8b5cf6;color:#fff;font-size:12px;font-weight:700;padding:5px 12px;border-radius:999px;white-space:nowrap">查看 →</div></div>')
  },
  // ── 5. mrec 300×250 · 塔罗月相视觉 ─────────────────────────────────
  {
    format: 'mrec', width: 300, height: 250,
    title: '一抽定今日基调',
    landing_url: 'https://dellai.xyz/tool/tarot.html',
    content: card('/tool/tarot.html',
      '<div style="width:300px;height:250px;overflow:hidden;background:#0c0d12;' + FONT + 'color:#eceef2;text-align:center">' +
      '<div style="width:74px;height:74px;margin:22px auto 0;border-radius:50%;background:radial-gradient(circle at 32% 32%,#e9e2ff,#8b5cf6 55%,#2e1065);box-shadow:0 0 34px #8b5cf666"></div>' +
      '<div style="font-size:19px;font-weight:800;margin-top:16px">一抽，定今日基调</div>' +
      '<div style="font-size:12px;color:#9aa0ad;margin-top:6px">塔罗今日一抽 · 3 秒解读 · 免注册</div>' +
      '<div style="margin-top:16px;display:inline-block;background:#8b5cf6;color:#fff;font-size:13px;font-weight:700;padding:8px 22px;border-radius:999px">开始抽牌 →</div></div>')
  },
  // ── 6. ai_result · 感情问题赞助（纯文本，AI 位模板渲染）─────────────
  {
    format: 'ai_result', width: 0, height: 0,
    title: '想问感情？先看你的感情宫',
    landing_url: 'https://dellai.xyz/tool/ziwei.html',
    content: '紫微 AI 命盘把你的感情宫拆成 3 条可执行建议（态度/节奏/沟通），免费排盘，不用注册。'
  },
  // ── 7. ai_result · 今日决策赞助 ────────────────────────────────────
  {
    format: 'ai_result', width: 0, height: 0,
    title: '今天适合做决定吗？',
    landing_url: 'https://dellai.xyz/tool/astro.html',
    content: '星盘相位页按当天天象给三条行动提醒：该冲 / 该稳 / 该防。3 秒查完，免费。'
  },
];

(async () => {
  // 1) admin 登录
  const lr = await fetch(BASE + '/api/account/login', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username: 'admin', password: '123456789', type: 'admin' }),
  });
  const ld = await lr.json();
  if (!ld.ok && !ld.token) { console.error('admin 登录失败:', JSON.stringify(ld).slice(0, 200)); process.exit(1); }
  const T = ld.token;
  const H = { 'Content-Type': 'application/json', Authorization: 'Bearer ' + T };
  console.log('admin 登录 ok');

  // 2) 逐支创建（pending）→ 审核 approve
  const made = [];
  for (const c of creatives) {
    const payload = {
      advertiser: '星座',           // admin 代操作：adv 列存 scope「星座」
      format: c.format, type: 'html',
      title: c.title, content: c.content,
      landing_url: c.landing_url,
      width: c.width, height: c.height,
      creative_status: 'pending',
      tag: 'ops1105优质',
    };
    const r = await fetch(BASE + '/api/creatives', { method: 'POST', headers: H, body: JSON.stringify(payload) });
    const d = await r.json().catch(() => ({}));
    if (!r.ok || !d.ok) { console.error('✗ 创建失败 [' + c.title + '] HTTP' + r.status, JSON.stringify(d).slice(0, 220)); continue; }
    const id = d.id;
    const ar = await fetch(BASE + '/api/creative/' + id + '/approve', { method: 'PUT', headers: H });
    const ad = await ar.json().catch(() => ({}));
    const ok = ar.ok && ad.ok;
    console.log((ok ? '✓' : '⚠') + ' id=' + id + ' [' + c.format + '] ' + c.title + (ok ? ' 已通过审核' : ' 审核接口: HTTP' + ar.status));
    made.push({ id, title: c.title, format: c.format, approved: ok });
  }
  console.log('--- 产出 ' + made.length + '/' + creatives.length);
  console.log(JSON.stringify(made));
})().catch(e => { console.error('ERR', e.message); process.exit(1); });
