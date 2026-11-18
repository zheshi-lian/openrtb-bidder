// _ops_1118_creatives.js —— #248 A/B 复盘后的补创意轮（2026-11-18）
// 数据结论：悬念/教育型（感情宫/该防什么）CTR 0.79%，被 #214 功能承诺型（速配一键查/
// 本周运势早知道）4.89% 压 6 倍；#248 唯一点击来自最「利益承诺」的 2660。
// 动作：按已验证的「功能承诺 + 低摩擦动词 + 即时收益」模式补 2 支 native，不杀现有组
//（126 曝光未到 500 学习门槛），500 曝光后复审。
const BASE = 'http://127.0.0.1:8080';

function card(lp, inner) {
  return '<a href="https://dellai.xyz' + lp + '" target="_blank" rel="noopener" style="text-decoration:none;color:inherit;display:block">' + inner + '</a>';
}
const FONT = "font-family:-apple-system,'PingFang SC','Microsoft YaHei',Montserrat,sans-serif;";

const creatives = [
  {
    format: 'native', width: 300, height: 250,
    title: '星座速配 & 今日运势，一键查',
    landing_url: 'https://dellai.xyz/tool/astro.html',
    tag: 'ops1118承诺型',
    content: card('/tool/astro.html',
      '<div style="width:300px;height:250px;overflow:hidden;background:#0c0d12;' + FONT + 'color:#eceef2">' +
      '<div style="padding:14px 16px 0"><div style="font-size:10px;letter-spacing:2px;color:#8b5cf6;font-weight:700">ASTRO · 免费测</div>' +
      '<div style="font-size:18px;font-weight:800;margin-top:6px;line-height:1.35">星座速配一键查<br>今日运势 3 秒出</div></div>' +
      '<div style="display:flex;gap:8px;padding:12px 16px 0">' +
      ['速配', '今日运', '本周运'].map(function (k) {
        return '<div style="flex:1;background:#15171f;border:1px solid #262a35;border-radius:8px;padding:10px 4px;text-align:center"><div style="font-size:12px;font-weight:700;color:#a78bfa">' + k + '</div></div>';
      }).join('') + '</div>' +
      '<div style="padding:12px 16px 0"><div style="font-size:12px;color:#9aa0ad">不用注册，打开就测——12 星座页全部免费。</div>' +
      '<div style="margin-top:8px;display:inline-block;background:#8b5cf6;color:#fff;font-size:13px;font-weight:700;padding:8px 18px;border-radius:999px">一键查 →</div></div></div>'),
  },
  {
    format: 'native', width: 300, height: 250,
    title: '排个命盘，看懂你的命宫与感情宫',
    landing_url: 'https://dellai.xyz/tool/ziwei.html',
    tag: 'ops1118承诺型',
    content: card('/tool/ziwei.html',
      '<div style="width:300px;height:250px;overflow:hidden;background:linear-gradient(160deg,#0c0d12 60%,#1a1030);' + FONT + 'color:#eceef2">' +
      '<div style="padding:14px 16px 0"><div style="font-size:10px;letter-spacing:2px;color:#8b5cf6;font-weight:700">ZIWEI · 免费排盘</div>' +
      '<div style="font-size:18px;font-weight:800;margin-top:6px;line-height:1.35">排个命盘<br>命宫 / 感情宫 / 事业宫<br>一次看懂</div></div>' +
      '<div style="padding:10px 16px 0"><div style="font-size:12px;color:#9aa0ad;line-height:1.55">AI 拆成三条可执行建议，不用注册，免费打开。</div>' +
      '<div style="margin-top:10px;display:inline-block;background:#8b5cf6;color:#fff;font-size:13px;font-weight:700;padding:8px 18px;border-radius:999px">排我的命盘 →</div></div></div>'),
  },
];

(async () => {
  const lr = await fetch(BASE + '/api/account/login', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username: 'admin', password: '123456789', type: 'admin' }),
  });
  const ld = await lr.json();
  const T = ld.token;
  const H = { 'Content-Type': 'application/json', Authorization: 'Bearer ' + T };
  console.log('admin 登录 ok');

  const made = [];
  for (const c of creatives) {
    const payload = {
      advertiser: '星座', format: c.format, type: 'html',
      title: c.title, content: c.content, landing_url: c.landing_url,
      width: c.width, height: c.height, creative_status: 'pending', tag: c.tag,
    };
    const r = await fetch(BASE + '/api/creatives', { method: 'POST', headers: H, body: JSON.stringify(payload) });
    const d = await r.json().catch(() => ({}));
    if (!r.ok || !d.ok) { console.error('✗ [' + c.title + '] HTTP' + r.status, JSON.stringify(d).slice(0, 200)); continue; }
    const ar = await fetch(BASE + '/api/creative/' + d.id + '/approve', { method: 'PUT', headers: H });
    const ad = await ar.json().catch(() => ({}));
    const ok = ar.ok && ad.ok;
    // 绑进 #248（关联表 + legacy 列，与 POST /api/campaign/:id/creatives 同语义）
    const br = await fetch(BASE + '/api/campaign/248/creatives', { method: 'POST', headers: H, body: JSON.stringify({ creative_ids: [2660, 2661, 2662, 2663, 2664, 2665, 2666, d.id].filter(function (x, i, arr) { return arr.indexOf(x) === i; }) }) });
    const bd = await br.json().catch(() => ({}));
    console.log((ok ? '✓' : '⚠') + ' id=' + d.id + ' [' + c.format + '] ' + c.title + (ok ? ' 已过审' : '') + ' · 绑定#248: ' + (bd.ok ? 'ok(' + (bd.attached || []).length + '支)' : JSON.stringify(bd).slice(0, 120)));
    made.push({ id: d.id, title: c.title, approved: ok, bound: !!(bd && bd.ok) });
  }
  console.log(JSON.stringify(made));
})().catch(e => { console.error('ERR', e.message); process.exit(1); });
