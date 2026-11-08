'use strict';
/* 线上走查（2026-10-16）：对 https://dellai.xyz 模拟「广告主 + 开发者」注册 + 验证 + 竞价压测
 * 用法：node walk_online_live.js [N] [CONC]
 * 输出：控制台 + tmp_walk_20261016.json
 */
const fs = require('fs');
const BASE = 'https://dellai.xyz';
const LOCAL = 'http://127.0.0.1:8080';
const OUT = require('path').join(__dirname, 'tmp_walk_20261016.json');
const N = Number(process.argv[2] || 100), CONC = Number(process.argv[3] || 10);
const STAMP = Date.now().toString().slice(-6);
const R = { ts: new Date().toISOString(), base: BASE, steps: [], latency: {}, notes: [] };

async function call(base, p, method, body, token) {
  const t0 = process.hrtime.bigint();
  const h = { 'Content-Type': 'application/json', 'User-Agent': 'AppLink-Walkthrough/2.0' };
  if (token) h.Authorization = 'Bearer ' + token;
  let r;
  try {
    r = await fetch(base + p, { method: method || 'GET', headers: h, body: body ? JSON.stringify(body) : undefined });
  } catch (e) {
    return { status: 0, ms: +((Number(process.hrtime.bigint() - t0) / 1e6).toFixed(1)), json: { error: e.message } };
  }
  const ms = +((Number(process.hrtime.bigint() - t0) / 1e6).toFixed(1));
  let j = null;
  try { j = await r.json(); } catch (e) { j = { _text: (await r.text().catch(() => '')).slice(0, 300) }; }
  return { status: r.status, ms, json: j };
}
function log(t, r, n) {
  console.log(`[${t}] ${r.status} ${r.ms}ms ` + JSON.stringify(r.json).slice(0, n || 400));
  R.steps.push({ step: t, status: r.status, ms: r.ms, resp: r.json });
  return r;
}
async function bench(base, label, N, CONC) {
  const lat = []; let fill = 0, simWin = 0, ownWin = 0, err = 0, seats = 0;
  for (let b = 0; b < N; b += CONC) {
    const batch = [];
    for (let i = b; i < Math.min(b + CONC, N); i++) {
      batch.push(call(base, '/openrtb2/bid', 'POST', {
        id: 'walk_' + STAMP + '_' + i,
        site: { domain: 'dellai.xyz', keywords: 'AI工具,效率' },
        imp: [{ id: 'i' + i, bidfloor: 2, ext: { cat: 'productivity', ad_type: 'ai_result' } }],
        device: { ua: 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148', os: 'iOS', w: 390, h: 844, geo: { country: 'CN' } },
      }));
    }
    for (const r of await Promise.all(batch)) {
      lat.push(r.ms);
      const sb = (r.json || {}).seatbid || [];
      const bid = sb[0] && sb[0].bid && sb[0].bid[0];
      if (bid) { fill++; if (bid.ext && bid.ext.sim) simWin++; else ownWin++; }
      else err++;
      const wf = ((r.json || {}).ext || {}).waterfall;
      if (wf) seats = Math.max(seats, (wf.seats || []).filter(s => !s.simulated).length || 0);
    }
  }
  if (!lat.length) { console.log(`${label}: 全部失败`); return; }
  lat.sort((a, b) => a - b);
  const q = (p) => lat[Math.min(lat.length - 1, Math.floor(lat.length * p))];
  const o = { n: lat.length, conc: CONC, p50: +q(0.5).toFixed(1), p95: +q(0.95).toFixed(1), p99: +q(0.99).toFixed(1), max: lat[lat.length - 1], fill, ownWin, simWin, noBid: err, realSeats: seats };
  R.latency[label] = o;
  console.log(`${label}: n=${o.n} 并发=${CONC} | p50=${o.p50}ms p95=${o.p95}ms p99=${o.p99}ms max=${o.max}ms | 填充 ${fill}/${lat.length} (自有DSP ${ownWin} / sim ${simWin}) | 无bid ${err} | 非模拟座席峰值 ${seats}`);
}

(async () => {
  // REUSE=1：复用上一轮已注册账号（避免反复灌测试账号进生产库）
  let OLD = null;
  if (process.env.REUSE && fs.existsSync(OUT)) {
    try { OLD = JSON.parse(fs.readFileSync(OUT, 'utf8')).accounts; } catch (e) { OLD = null; }
  }
  console.log('########## 1. 线上可用性 / 平台开关 ##########');
  log('GET /health', await call(BASE, '/health', 'GET'));
  log('GET /api/env', await call(BASE, '/api/env', 'GET'), 300);
  log('GET /api/platform/mode', await call(BASE, '/api/platform/mode', 'GET'), 300);

  console.log('\n########## 2. 广告主注册（含邮箱验证）##########');
  const advUser = (OLD && OLD.advertiser && OLD.advertiser.username) || ('walk_adv_' + STAMP + '@gmail.com');
  const advPass = (OLD && OLD.advertiser && OLD.advertiser.password) || ('Walk@' + STAMP);
  let adv, advToken = null;
  if (OLD && OLD.advertiser) { adv = { status: 200, ms: 0, json: { ok: true, reused: true, username: advUser } }; log('复用已注册广告主', adv, 200); advToken = OLD.advertiser.token; }
  else {
    adv = await call(BASE, '/api/signup/advertiser', 'POST', {
      username: advUser, password: advPass, advertiser: '走查广告主-' + STAMP, display: '走查广告主-' + STAMP,
      app_category: 'productivity', target_cpm_cny: 6, landing_url: 'https://dellai.xyz', goal: 'install',
    });
    log('POST /api/signup/advertiser', adv, 700);
    advToken = adv.json && adv.json.token;
    let code = (adv.json && (adv.json.email_verification || {}).code) || null;
    if (!code) {
      const raw = JSON.stringify(adv.json || {});
      const m = raw.match(/"(?:code|verify_code)"\s*:\s*"([^"]+)"/);
      code = m ? m[1] : null;
    }
    if (code) log('POST /api/signup/verify-email', await call(BASE, '/api/signup/verify-email', 'POST', { username: advUser, code, type: 'advertiser' }), 300);
    else R.notes.push('注册响应未返回验证码，跳过邮箱验证');
  }

  console.log('\n########## 3. 开发者（媒体）入驻 ##########');
  const pubDomain = (OLD && OLD.publisher && OLD.publisher.domain) || ('walk-pub-' + STAMP + '.com');
  const pubMail = (OLD && OLD.publisher && OLD.publisher.email) || ('walk_pub_' + STAMP + '@gmail.com');
  let pub, pubKey = (OLD && OLD.publisher && OLD.publisher.api_key) || null;
  if (OLD && OLD.publisher) { pub = { status: 200, ms: 0, json: { ok: true, reused: true, domain: pubDomain } }; log('复用已注册媒体', pub, 200); }
  else {
    pub = await call(BASE, '/api/publisher', 'POST', {
      domain: pubDomain, name: '走查媒体-' + STAMP, email: pubMail, password: 'Walk@' + STAMP,
      cat: 'productivity', geo: 'CN', keywords: 'AI工具,效率', site_url: 'https://' + pubDomain,
    });
    log('POST /api/publisher', pub, 700);
    pubKey = pub.json && (pub.json.api_key || (pub.json.publisher || {}).api_key);
  }

  console.log('\n########## 4. 双端登录与基础读接口 ##########');
  const lgAdv = log('POST /api/account/login (广告主)', await call(BASE, '/api/account/login', 'POST', { username: advUser, password: advPass, type: 'advertiser' }), 400);
  const pubPass = (OLD && OLD.publisher && OLD.publisher.password) || ('Walk@' + STAMP);
  const lgPub = log('POST /api/account/login (开发者)', await call(BASE, '/api/account/login', 'POST', { username: pubMail, password: pubPass, type: 'publisher' }), 400);
  const tAdv = (lgAdv.json && lgAdv.json.token) || advToken;
  const tPub = (lgPub.json && lgPub.json.token);
  if (tAdv) {
    log('GET /api/account/me', await call(BASE, '/api/account/me', 'GET', null, tAdv), 500);
    log('POST /api/campaign (建计划)', await call(BASE, '/api/campaign', 'POST', {
      name: '走查计划-' + STAMP, bid_value: 8, budget_micros: 50000000, app_category: 'productivity',
      target_cpm_micros: 6000000, creative: { title: '走查', desc: '走查', img: '', click_url: 'https://dellai.xyz' },
    }, tAdv), 500);
    log('GET /api/campaigns', await call(BASE, '/api/campaigns', 'GET', null, tAdv), 400);
  }
  if (tPub) {
    log('GET /api/apps (Bearer)', await call(BASE, '/api/apps', 'GET', null, tPub), 400);
    if (pubKey) log('GET /api/apps (api_key)', await call(BASE, '/api/apps', 'GET', null, pubKey), 400);
    log('POST /api/apps (申报 App)', await call(BASE, '/api/apps', 'POST', {
      bundle: 'com.walk.demo' + STAMP, name: '走查App-' + STAMP, platform: 'iOS', cat: 'productivity', store_url: 'https://apps.apple.com/app/id000' + STAMP,
    }, tPub), 400);
  }
  log('GET /api/dsp/active', await call(BASE, '/api/dsp/active', 'GET'), 600);

  console.log('\n########## 5. 竞价压测（线上端到端）##########');
  await bench(BASE, 'PROD /openrtb2/bid', N, CONC);

  console.log('\n########## 6. 竞价压测（本地，剔除公网 RTT）##########');
  const lh = await call(LOCAL, '/health', 'GET');
  if (lh.status === 200) await bench(LOCAL, 'LOCAL /openrtb2/bid', N, CONC);
  else console.log('本地 8080 未启动，跳过');

  R.accounts = { advertiser: { username: advUser, password: advPass, token: tAdv }, publisher: { domain: pubDomain, email: pubMail, password: pubPass, api_key: pubKey, token: tPub } };
  fs.writeFileSync(OUT, JSON.stringify(R, null, 2), 'utf8');
  console.log('\n结果已写入 ' + OUT);
})();
