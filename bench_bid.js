'use strict';
// 走查第三阶段：①本地(无公网 RTT)引擎耗时 ②投放漏斗(建计划/余额/充值) ③生产模式开关
const fs = require('fs');
const A = JSON.parse(fs.readFileSync(require('path').join(__dirname, 'tmp_walk_accounts.json'), 'utf8'));
const PROD = 'https://dellai.xyz';
const LOCAL = 'http://127.0.0.1:8080';

async function call(base, p, method, body, token) {
  const t0 = process.hrtime.bigint();
  const h = { 'Content-Type': 'application/json', 'User-Agent': 'AppLink-BP-Walkthrough/1.0' };
  if (token) h.Authorization = 'Bearer ' + token;
  const r = await fetch(base + p, { method: method || 'GET', headers: h, body: body ? JSON.stringify(body) : undefined });
  const ms = Number(process.hrtime.bigint() - t0) / 1e6;
  let j = null;
  try { j = await r.json(); } catch (e) { j = { _text: (await r.text().catch(() => '')).slice(0, 200) }; }
  return { status: r.status, ms: +ms.toFixed(1), json: j };
}
const show = (t, r, n) => console.log(`[${t}] ${r.status} ${r.ms}ms ` + JSON.stringify(r.json).slice(0, n || 500));

async function bench(base, label, N, CONC) {
  const lat = []; let fill = 0, simWin = 0, ownWin = 0, realSeats = 0;
  for (let b = 0; b < N; b += CONC) {
    const batch = [];
    for (let i = b; i < Math.min(b + CONC, N); i++) {
      batch.push(call(base, '/openrtb2/bid', 'POST', {
        id: 'bp_' + Date.now() + '_' + i,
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
      const wf = ((r.json || {}).ext || {}).waterfall;
      if (wf) realSeats = Math.max(realSeats, (wf.seats || []).filter(s => !s.simulated).length || 0);
    }
  }
  lat.sort((a, b) => a - b);
  const q = (p) => lat[Math.min(lat.length - 1, Math.floor(lat.length * p))];
  console.log(`${label}: n=${N} 并发=${CONC} | p50=${q(0.5).toFixed(1)}ms p95=${q(0.95).toFixed(1)}ms p99=${q(0.99).toFixed(1)}ms max=${lat[lat.length - 1].toFixed(1)}ms | 填充 ${fill}/${N} | 自有DSP胜 ${ownWin} / sim座席胜 ${simWin} | 非模拟座席峰值 ${realSeats}`);
}

(async () => {
  console.log('########## 1. 本地引擎耗时（排除公网 RTT）##########');
  try {
    const h = await call(LOCAL, '/health', 'GET');
    show('local /health', h, 200);
    await bench(LOCAL, 'LOCAL  /openrtb2/bid', 100, 10);
  } catch (e) { console.log('本地 8080 未启动或不可达: ' + e.message); }

  console.log('\n########## 2. 线上引擎耗时（对照）##########');
  await bench(PROD, 'PROD   /openrtb2/bid', 60, 6);

  console.log('\n########## 3. 投放漏斗：新广告主能否投出去 ##########');
  const pay = await call(PROD, '/api/advertiser/payment/status', 'GET', null, A.advertiser.token);
  show('payment/status', pay, 400);
  const bal = await call(PROD, '/api/account/me', 'GET', null, A.advertiser.token);
  show('account/me', bal, 300);
  const camp = await call(PROD, '/api/campaign', 'POST', {
    name: 'BP走查-首投计划', bid_value: 6, budget_micros: 100000000, app_category: 'productivity',
    target_cpm_micros: 6000000, creative: { title: 'BP走查', desc: '走查', img: '', click_url: 'https://dellai.xyz' },
  }, A.advertiser.token);
  show('创建计划', camp, 600);

  console.log('\n########## 4. 平台模式 / 生产开关 ##########');
  show('platform/mode', await call(PROD, '/api/platform/mode', 'GET'), 300);
  show('env', await call(PROD, '/api/env', 'GET'), 300);

  console.log('\n########## 5. 媒体侧：广告单元与接入 ##########');
  show('publisher apps', await call(PROD, '/api/apps', 'GET', null, A.publisher.token), 400);
  show('ad units', await call(PROD, '/api/adunits', 'GET', null, A.publisher.token), 400);
})();
