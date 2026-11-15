// _ops_1105_campaign.js —— 真实账户「星座」优质素材实验计划（2026-11-05）
// 起量公式落地：名义价 12→17（×1.4）；品类严格 astrology；只声明有素材的形态 native,banner,mrec,ai_result。
const BASE = 'http://127.0.0.1:8080';

(async () => {
  const lr = await fetch(BASE + '/api/account/login', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username: 'admin', password: '123456789', type: 'admin' }),
  });
  const ld = await lr.json();
  const T = ld.token;
  const H = { 'Content-Type': 'application/json', Authorization: 'Bearer ' + T };

  const body = {
    name: '星座-优质素材A/B-1105',
    advertiser: '星座',
    budget_cny: 100,
    daily_cap_cny: 30,
    target_cpm_cny: 17,
    goal_type: 'CPM',
    app_category: 'astrology',
    landing_url: 'https://dellai.xyz/tool/astro.html',
    ad_formats: 'native,banner,mrec,ai_result',   // 只声明有素材的形态（起量公式第三条）
    creative_ids: [2660, 2661, 2662, 2663, 2664, 2665, 2666],
    creative_html: '<a href="https://dellai.xyz/tool/astro.html" target="_blank" rel="noopener" style="text-decoration:none;color:inherit;display:block"><div style="width:300px;height:250px;overflow:hidden;background:#0c0d12;font-family:Montserrat,system-ui,sans-serif;color:#eceef2"><div style="padding:16px"><div style="font-size:10px;letter-spacing:2px;color:#8b5cf6;font-weight:700">ASTRO · DAILY</div><div style="font-size:20px;font-weight:800;margin-top:8px">今天该防什么？</div><div style="font-size:12px;color:#9aa0ad;margin-top:8px">星盘相位提醒 · 免费 3 秒</div><div style="margin-top:12px;display:inline-block;background:#8b5cf6;color:#fff;font-size:13px;font-weight:700;padding:7px 18px;border-radius:999px">查看 →</div></div></div></a>',
    geo_country: '',
    is_test: 0,
    cta_policy: 'block',
  };

  const r = await fetch(BASE + '/api/campaign', { method: 'POST', headers: H, body: JSON.stringify(body) });
  const d = await r.json().catch(() => ({}));
  console.log('HTTP', r.status, JSON.stringify(d).slice(0, 600));
  if (!d.ok && !d.id) process.exit(1);
  const cid = d.id || d.campaign_id;

  // 复查状态
  const q = await fetch(BASE + '/api/campaign/' + cid, { headers: H });
  const qd = await q.json().catch(() => ({}));
  const c = qd.campaign || qd;
  console.log('复查:', JSON.stringify({ id: c.id, name: c.name, status: c.status, review_status: c.review_status, is_test: c.is_test, tcpm: c.target_cpm_micros / 1e6, dcap: c.daily_cap_micros / 1e6, formats: c.ad_formats, cat: c.app_category }));
})().catch(e => { console.error('ERR', e.message); process.exit(1); });
