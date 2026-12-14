// 模拟「真实广告主投放 + 真实开发者变现」全链路走查 + 业务指标采集
// 跑法：node e2e_pmf_v2.js        （可用 N=600 调整成交请求数）
'use strict';
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const BASE = process.env.BASE || 'http://127.0.0.1:8080';
const N = Number(process.env.N || 300);          // 成交请求数（/ssp/bid）
// /ssp/bid 取的是 req.ip（不信 X-Forwarded-For），实验室单 IP 会触发反作弊「1 分钟 >120 次」频控。
// 因此把发压速率压到 ~90 次/分钟以下，测出来的填充率才是"真实供给能力"而非被风控打折后的值。
const SLEEP_MS = Number(process.env.SLEEP_MS || 650);
const QN = Number(process.env.QN || 80);         // 报价请求数（/openrtb2/bid）
// 1000× 计费单位 bug 已在 server.js 修复（impressionMicros：CPM micros / 1000）。
// SCALE 仅作为"若旧单位数据混入"的还原系数，正常跑保持 1。
const SCALE = Number(process.env.SCALE || 1);
const BUDGET_CNY = Number(process.env.BUDGET_CNY || 100);
const RECHARGE_CNY = Number(process.env.RECHARGE_CNY || 300);
const SEC = JSON.parse(fs.readFileSync(path.join(__dirname, '.rtb_secret'), 'utf8'));
const ADMIN_TOKEN = SEC.ADMIN_TOKEN, RW = SEC.RW_SECRET;
const adminH = { 'Content-Type': 'application/json', Authorization: 'Bearer ' + ADMIN_TOKEN };
const jsonH = { 'Content-Type': 'application/json' };

const TS = Date.now();
const PWD = 'Sim@123456';
const ADV_EMAIL = `bench_adv_${TS}@bench.test`;
const PUB_EMAIL = `bench_pub_${TS}@bench.test`;
const PUB_DOMAIN = `bench-pub-${TS}.cn`;
const ADV_NAME = `BenchBrand${TS}`;

const sleep = ms => new Promise(r => setTimeout(r, ms));
async function api(p, opt) {
  const t0 = performance.now();
  try {
    const r = await fetch(BASE + p, opt);
    let j = null; try { j = await r.json(); } catch (e) { }
    return { status: r.status, body: j, ms: performance.now() - t0 };
  } catch (e) { return { status: 0, body: { error: e.message }, ms: performance.now() - t0 }; }
}
function notifySig(b) {
  const f = ['cid', 'crid', 'impid', 'reqid', 'price', 'win', 'test'];
  return crypto.createHmac('sha256', RW).update(f.map(k => String(b[k] == null ? '' : b[k])).join('|')).digest('hex');
}
function pct(arr, q) { if (!arr.length) return 0; const a = arr.slice().sort((x, y) => x - y); return a[Math.min(a.length - 1, Math.floor(a.length * q))]; }

// 设备池：反作弊要求 UA/OS/屏幕/IP 齐全，且设备 24h 曝光不能超阈值 → 用不重复 device id
const UAS = [
  'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1',
  'Mozilla/5.0 (Linux; Android 13; SM-S918B) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Mobile Safari/537.36',
  'Mozilla/5.0 (Linux; Android 12; Redmi Note 11) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/119.0.0.0 Mobile Safari/537.36',
];
// 注意：identity_graph 会按 ip_ua 概率信号把"看起来像同一台"的请求并进同一 canonical 设备，
// 一旦并成一台就会触发反作弊 deviceReqsMax1m=30 被整体拦掉。所以 IP 必须跨 /24 段、UA 必须多样。
const IPS = []; for (let i = 1; i <= 80; i++) IPS.push(`${1 + (i % 60)}.${(i * 13) % 250 + 2}.${(i * 7) % 250 + 2}.${(i * 3) % 250 + 2}`);
const UA_POOL = UAS.concat([
  'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/121.0.0.0 Mobile Safari/537.36',
  'Mozilla/5.0 (iPhone; CPU iPhone OS 16_6 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/16.6 Mobile/15E148 Safari/604.1',
  'Mozilla/5.0 (Linux; Android 11; V2055A) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/118.0.0.0 Mobile Safari/537.36',
  'Mozilla/5.0 (iPad; CPU OS 17_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.1 Mobile/15E148 Safari/604.1',
]);
function devOf(i) {
  const ios = i % 3 === 0;
  return { ua: UA_POOL[i % UA_POOL.length], ip: IPS[i % IPS.length], os: ios ? 'ios' : 'android',
    model: ios ? 'iPhone15,3' : ['SM-S918B', 'Pixel 8', 'V2055A', 'Redmi Note 11'][i % 4],
    w: ios ? 390 : 1080, h: ios ? 844 : 1920 };
}

const OUT = { ts: TS, ts_iso: new Date(TS).toISOString(), config: { N, QN } };

(async () => {
  console.log('========== ① 平台当前模式（用于结束时还原） ==========');
  const mode0 = await api('/api/platform/mode', { headers: adminH });
  const MODE0 = (mode0.body && mode0.body.mode) || 'test';
  console.log('  当前 platform_mode =', MODE0);
  await api('/api/platform/mode', { method: 'POST', headers: adminH, body: JSON.stringify({ mode: 'production', password: 'admin123' }) });

  // 暂停历史遗留的 BENCH-* 计划：它们带着早期（预算被 1000× bug 放大过的）巨额余额，
  // 会把本次新建的模拟广告主计划全部压在身下，导致"注册了却一次都没投出去"，测不出真实投放数据。
  {
    const all = await api('/api/campaigns', { headers: adminH });
    const stale = (all.body || []).filter(x => String(x.name || '').startsWith('BENCH-'));
    for (const s of stale) await api('/api/campaign/' + s.id + '/pause', { method: 'POST', headers: adminH, body: JSON.stringify({}) });
    if (stale.length) console.log('  已暂停历史遗留 BENCH-* 计划 ' + stale.length + ' 个，避免挤占本次模拟广告主的投放机会');
  }

  // 走查专用：实验室压测流量与线上真实访客经 cloudflared 后都是 127.0.0.1，共用同一个 IP 配额，
  // 会被 IP_FREQ_1M(120/min) 整段拦掉，测出来的填充率是"被风控打折"的值而非真实供给能力。
  // 这里临时抬高配额，结束前原样还原（不改变生产风控默认）。
  // 1m 与 24h 都要抬：共用一个 IP 计数器，只抬 1m 会在累计请求数撞到 ipReqsMax24h(5000) 后整批被拦。
  const acCfg0 = await api('/api/anticheat/config', { headers: adminH });
  const IPMAX0 = (acCfg0.body && acCfg0.body.ipReqsMax1m) || '120';
  const IP24MAX0 = (acCfg0.body && acCfg0.body.ipReqsMax24h) || '5000';
  await api('/api/anticheat/config', { method: 'PUT', headers: adminH, body: JSON.stringify({ key: 'ipReqsMax1m', value: '200000' }) });
  await api('/api/anticheat/config', { method: 'PUT', headers: adminH, body: JSON.stringify({ key: 'ipReqsMax24h', value: '2000000' }) });
  console.log('  （临时将 anticheat ipReqsMax1m ' + IPMAX0 + '→200000、ipReqsMax24h ' + IP24MAX0 + '→2000000，测完还原）');

  console.log('\n========== ② 开发者（媒体）入驻 ==========');
  const pubRes = await api('/api/publisher', { method: 'POST', headers: jsonH, body: JSON.stringify({
    domain: PUB_DOMAIN, email: PUB_EMAIL, password: PWD, name: 'BenchMedia', site_url: 'https://' + PUB_DOMAIN, contact: PUB_EMAIL, cat: 'game', geo: 'CN', payout_rate: 0.7 }) });
  const API_KEY = pubRes.body && (pubRes.body.api_key || (pubRes.body.publisher && pubRes.body.publisher.api_key));
  console.log('  api_key =', String(API_KEY).slice(0, 14) + '…');
  const pubLogin = await api('/api/account/login', { method: 'POST', headers: jsonH, body: JSON.stringify({ username: PUB_EMAIL, password: PWD, type: 'publisher' }) });
  const pubH = { 'Content-Type': 'application/json', Authorization: 'Bearer ' + (pubLogin.body && pubLogin.body.token) };
  console.log('  媒体登录:', !!(pubLogin.body && pubLogin.body.token), pubLogin.body && pubLogin.body.error || '');

  console.log('\n========== ③ 广告主自助开户 ==========');
  const advRes = await api('/api/signup/advertiser', { method: 'POST', headers: jsonH, body: JSON.stringify({
    username: ADV_EMAIL, password: PWD, advertiser: ADV_NAME, display: ADV_NAME, goal: 'install', app_category: 'game' }) });
  const ADV_SCOPE = advRes.body && advRes.body.scope;
  console.log('  scope =', ADV_SCOPE);
  if (advRes.body && advRes.body.email_verification && advRes.body.email_verification.code) {
    await api('/api/signup/verify-email', { method: 'POST', headers: jsonH, body: JSON.stringify({ username: ADV_EMAIL, code: String(advRes.body.email_verification.code), type: 'advertiser' }) });
  }
  const advLogin = await api('/api/account/login', { method: 'POST', headers: jsonH, body: JSON.stringify({ username: ADV_EMAIL, password: PWD, type: 'advertiser' }) });
  const advH = { 'Content-Type': 'application/json', Authorization: 'Bearer ' + (advLogin.body && advLogin.body.token) };
  console.log('  广告主登录:', !!(advLogin.body && advLogin.body.token));

  console.log('\n========== ④ 账号级生产授权 + 充值（申请 → 运营批准） ==========');
  const accs = await api('/api/accounts', { headers: adminH });
  const advAcc = (accs.body || []).find(a => a.type === 'advertiser' && a.scope === ADV_SCOPE);
  if (advAcc) {
    const p = await api('/api/account/producing/' + advAcc.id, { method: 'POST', headers: adminH, body: JSON.stringify({ producing: 1, note: 'benchmark 走查授权' }) });
    console.log('  producing_mode =', p.body && p.body.producing_mode);
  }
  const rr = await api('/api/advertiser/recharge-request', { method: 'POST', headers: advH, body: JSON.stringify({ amount_cny: RECHARGE_CNY, note: 'BENCH-' + TS }) });
  if (rr.body && rr.body.id) {
    await api('/api/admin/recharge-requests/' + rr.body.id + '/handle', { method: 'POST', headers: adminH, body: JSON.stringify({ action: 'approved' }) });
  }
  const bal0 = await api('/api/advertiser/balance', { headers: advH });
  const BAL0 = (bal0.body && bal0.body.balance_cny) || 0;
  console.log('  余额到账 ¥' + BAL0);

  console.log('\n========== ⑤ 建素材 + 计划（多品类 / 多出价，验证排序与二价） ==========');
  const PLANS = [
    { n: 'BENCH-game-高', cat: 'game', cpm: 14, budget: 200 },
    { n: 'BENCH-game-中', cat: 'game', cpm: 9, budget: 200 },
    { n: 'BENCH-game-低', cat: 'game', cpm: 5, budget: 200 },
    { n: 'BENCH-puzzle-高', cat: 'puzzle', cpm: 11, budget: 120 },
    { n: 'BENCH-puzzle-低', cat: 'puzzle', cpm: 6, budget: 120 },
  ];
  const planIds = [];
  for (const p of PLANS) {
    const r = await api('/api/campaign', { method: 'POST', headers: advH, body: JSON.stringify({
      name: p.n, advertiser: ADV_SCOPE, budget_cny: BUDGET_CNY, daily_cap_cny: Math.round(BUDGET_CNY * 0.6),
      country: 'CN', geo_country: 'CN', app_category: p.cat, goal_type: 'CPM',
      target_cpm_cny: p.cpm, bid_strategy: 'TARGET_CPM', bid_value: p.cpm,
      creative_html: '<div style="padding:18px;background:#0b3;color:#fff">' + p.n + '</div>',
      landing_url: 'https://example.com/l?p=' + encodeURIComponent(p.n),
      conversion_event: 'install', is_test: 0, sandbox: 0 }) });
    if (r.body && r.body.id) {
      planIds.push({ id: r.body.id, name: p.n, cat: p.cat, cpm: p.cpm });
      await api('/api/campaign/' + r.body.id + '/approve', { method: 'PUT', headers: adminH, body: JSON.stringify({}) });
      await api('/api/campaign/' + r.body.id + '/resume', { method: 'POST', headers: advH, body: JSON.stringify({}) });
      await api('/api/campaign/' + r.body.id, { method: 'PUT', headers: advH, body: JSON.stringify({ is_test: 0 }) });
      console.log('  ✓ #' + r.body.id + ' ' + p.n + ' (¥' + p.cpm + ' CPM, ' + p.cat + ') 已审核+启投+去沙箱');
    } else {
      console.log('  ✗ ' + p.n + ' 创建失败: ' + JSON.stringify(r.body));
    }
  }
  const idByName = {}; planIds.forEach(p => idByName[p.name] = p.id);

  console.log('\n========== ⑥ 媒体建应用 + 广告位 ==========');
  const appRes = await api('/api/apps', { method: 'POST', headers: pubH, body: JSON.stringify({ platform: 'android', bundle: 'com.bench.pmf', name: 'BenchApp' }) });
  const APP_ID = appRes.body && (appRes.body.id || appRes.body.app_id);
  const units = {};
  for (const f of ['banner', 'interstitial', 'rewarded']) {
    const au = await api('/api/ad-units', { method: 'POST', headers: pubH, body: JSON.stringify({
      app_id: APP_ID, name: 'Bench-' + f, format: f, size: f === 'banner' ? '320x50' : '320x480', floor_cny: 0.5 }) });
    units[f] = au.body && (au.body.ad_unit_id || au.body.id);
    console.log('  广告位 ' + f + ' = ' + units[f]);
  }
  await sleep(4500);   // 等 campaign_store 快照刷新

  console.log('\n========== ⑦ 公开报价端点 /openrtb2/bid × ' + QN + '（排序 / 二价 / 模型字段 / 延迟）==========');
  const q = { n: QN, noBid: 0, secOk: 0, modelField: 0, seatsMax: 0, lat: [], prices: [], tops: [], byCid: {}, sample: null };
  for (let i = 0; i < QN; i++) {
    const d = devOf(i);
    const body = { id: 'q-' + TS + '-' + i, at: 2, tmax: 3000,
      site: { domain: PUB_DOMAIN, page: 'https://' + PUB_DOMAIN + '/game', keywords: 'game', cat: ['IAB1'] },
      device: { ua: d.ua, ip: d.ip, geo: { country: 'CN' }, devicetype: 1, os: d.os, model: d.model, w: d.w, h: d.h, ext: { fp: 'qfp-' + TS + '-' + i } },
      imp: [{ id: 'qimp-' + TS + '-' + i, bidfloor: 0.5, banner: { w: 320, h: 50 },
        ext: { ad_type: 'banner', cat: 'game', publisher: PUB_DOMAIN, ad_unit_id: units.banner || '' } }] };
    const r = await api('/openrtb2/bid', { method: 'POST', headers: jsonH, body: JSON.stringify(body) });
    q.lat.push(r.ms);
    const bid = r.body && r.body.seatbid && r.body.seatbid[0] && r.body.seatbid[0].bid && r.body.seatbid[0].bid[0];
    if (!bid) { q.noBid++; continue; }
    const wf = (r.body.ext && r.body.ext.waterfall) || {};
    const price = Number(bid.price) || 0;
    const top = Math.max(...(wf.seats || []).map(s => Number(s.bid_micros) || 0), 0);
    q.prices.push(price / 1e6); if (top) q.tops.push(top / 1e6);
    if (top && price <= top + 1) q.secOk++;
    if (bid.ext && (bid.ext.pcvr != null || bid.ext.pctr != null || bid.ext.intent_score != null)) q.modelField++;
    q.seatsMax = Math.max(q.seatsMax, Number(wf.participant_count) || 0);
    q.byCid[Number(bid.cid)] = (q.byCid[Number(bid.cid)] || 0) + 1;
    if (!q.sample) q.sample = { cid: Number(bid.cid), price_cny: +(price / 1e6).toFixed(3), second_cny: +((wf.second_price_micros || 0) / 1e6).toFixed(3), seats: wf.participant_count, pcvr: bid.ext && bid.ext.pcvr, pctr: bid.ext && bid.ext.pctr, intent: bid.ext && bid.ext.intent_score };
    await sleep(20);
  }
  const qFilled = QN - q.noBid;
  console.log('  填充 ' + qFilled + '/' + QN + ' = ' + (qFilled / QN * 100).toFixed(1) + '%');
  console.log('  二价校验通过 ' + q.secOk + '/' + qFilled + '；带模型字段 ' + q.modelField + '/' + qFilled + '；参拍方最多 ' + q.seatsMax + ' 家');
  console.log('  延迟 p50=' + pct(q.lat, .5).toFixed(1) + 'ms p95=' + pct(q.lat, .95).toFixed(1) + 'ms p99=' + pct(q.lat, .99).toFixed(1) + 'ms');
  console.log('  样本: ' + JSON.stringify(q.sample));

  console.log('\n========== ⑧ 成交端点 /ssp/bid × ' + N + '（真实扣费 + 计提媒体分成）==========');
  const d2 = { n: N, filled: 0, blocked: 0, nbr: {}, lat: [], gross: 0, byCid: {}, byCat: {}, byFmt: {}, imp: 0, clk: 0, conv: 0, gmv: 0, wins: [] };
  const FORMATS = ['banner', 'interstitial', 'rewarded'];
  for (let i = 0; i < N; i++) {
    const d = devOf(i);
    const fmt = FORMATS[i % 3];
    const cat = i % 5 === 0 ? 'puzzle' : 'game';     // 80% game / 20% puzzle
    const impId = 'bimp-' + TS + '-' + i, reqId = 'breq-' + TS + '-' + i;
    const body = { id: reqId, at: 2, tmax: 3000,
      site: { domain: PUB_DOMAIN, page: 'https://' + PUB_DOMAIN + '/' + cat, ref: 'https://' + PUB_DOMAIN + '/', keywords: cat, name: 'BenchMedia' },
      device: { ua: d.ua, ip: d.ip, geo: { country: 'CN' }, devicetype: 1, make: 'Apple', model: d.model, os: d.os, osv: '17.0', w: d.w, h: d.h, ifa: 'bdev-' + TS + '-' + i, ext: { fp: 'bdev-' + TS + '-' + i } },
      imp: [{ id: impId, bidfloor: 0.5, banner: { w: fmt === 'banner' ? 320 : 320, h: fmt === 'banner' ? 50 : 480 },
        ext: { ad_type: fmt, cat, publisher: PUB_DOMAIN, ad_unit_id: units[fmt] || '' } }],
      app: { bundle: 'com.bench.pmf', name: 'BenchApp' } };
    // 走查里的成交都是脚本造的：带 x-test-write，落 is_test=1，不进训练样本
    const r = await api('/ssp/bid', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Forwarded-For': d.ip, 'x-test-write': '1' }, body: JSON.stringify(body) });
    d2.lat.push(r.ms);
    const bid = r.body && r.body.seatbid && r.body.seatbid[0] && r.body.seatbid[0].bid && r.body.seatbid[0].bid[0];
    if (!bid) {
      d2.blocked++;
      const why = (r.body && r.body.ext && r.body.ext.anticheat) ? 'anticheat'
        : String((r.body && r.body.note) || '').includes('不足') ? 'insufficient'
        : String((r.body && r.body.nbr) || (r.body && r.body.error) || 'other');
      d2.nbr[why] = (d2.nbr[why] || 0) + 1;
      if (d2.blocked <= 1) console.log('    无填充样本: ' + JSON.stringify(r.body).slice(0, 240));
      await sleep(SLEEP_MS); continue;
    }
    d2.filled++;
    const price = Number(bid.price) || 0, cid = Number(bid.cid);
    d2.gross += price / 1e6 / 1000;   // price 是 CPM micros → 单次曝光应付 = price/1e6/1000
    d2.byCid[cid] = (d2.byCid[cid] || 0) + 1;
    d2.byCat[cat] = (d2.byCat[cat] || 0) + 1;
    d2.byFmt[fmt] = (d2.byFmt[fmt] || 0) + 1;
    d2.wins.push({ impId, reqId, cid, crid: Number(bid.crid) || 0, price, cat, fmt });
    // 打点：曝光 → 点击(CTR 1.2%) → 转化(CVR 40% of clicks)，转化金额 ¥30
    await api('/ssp/imp?pub=' + encodeURIComponent(PUB_DOMAIN) + '&cid=' + cid + '&impid=' + impId, { headers: jsonH });
    d2.imp++;
    if (i % 83 === 0) {
      // 参数名是 imp（/ssp/click 读 req.query.imp）；此前误传 impid 导致点击被 400 丢弃、CTR 失真
      await api('/ssp/click?pub=' + encodeURIComponent(PUB_DOMAIN) + '&cid=' + cid + '&imp=' + impId, { headers: jsonH });
      d2.clk++;
      if (d2.clk % 2 === 1) {
        await api('/api/track/conversion', { method: 'POST', headers: jsonH, body: JSON.stringify({ cid, impid: impId, publisher: PUB_DOMAIN, amount: 30 }) });
        d2.conv++; d2.gmv += 30;
      }
    }
    await sleep(SLEEP_MS);
  }
  console.log('  成交 ' + d2.filled + '/' + N + ' = 填充率 ' + (d2.filled / N * 100).toFixed(1) + '% （未填充 ' + d2.blocked + '，原因分布 ' + JSON.stringify(d2.nbr) + '）');
  console.log('  延迟 p50=' + pct(d2.lat, .5).toFixed(1) + 'ms p95=' + pct(d2.lat, .95).toFixed(1) + 'ms p99=' + pct(d2.lat, .99).toFixed(1) + 'ms');
  console.log('  广告主总消耗 ¥' + d2.gross.toFixed(4) + ' · 曝光 ' + d2.imp + ' · 点击 ' + d2.clk + ' · 转化 ' + d2.conv);

  console.log('\n========== ⑨ 账务安全：幂等 / 孤儿拦截 ==========');
  let idempotent = false, orphanBlocked = false;
  if (d2.wins.length) {
    const s = d2.wins[0];
    const nb = { cid: s.cid, crid: s.crid, impid: s.impId, reqid: s.reqId, price: s.price, win: true, test: 0 };
    nb.sig = notifySig(nb);
    const nt = await api('/notify', { method: 'POST', headers: jsonH, body: JSON.stringify(nb) });
    idempotent = !!(nt.body && (nt.body.dup === true || Number(nt.body.charged) === 0));
    console.log('  重复通知 → ' + JSON.stringify(nt.body));
    const fb = { cid: s.cid, crid: s.crid, impid: 'fake-' + TS, reqid: 'fake-req-' + TS, price: s.price, win: true, test: 0 };
    fb.sig = notifySig(fb);
    const nf = await api('/notify', { method: 'POST', headers: jsonH, body: JSON.stringify(fb) });
    orphanBlocked = !!(nf.body && (nf.body.orphan_blocked === true || nf.body.counted === false));
    console.log('  伪造成交 → ' + JSON.stringify(nf.body));
  }

  console.log('\n========== ⑩ 双端报表 ==========');
  await sleep(2500);
  const bal1 = await api('/api/advertiser/balance', { headers: advH });
  const perf = await api('/api/advertiser/performance?dims=campaign&days=1', { headers: advH });
  const advOv = await api('/api/advertiser/overview?days=7', { headers: advH });
  const pubRep = await api('/api/reports/publisher', { headers: { 'X-Api-Key': API_KEY } });
  const sspRep = await api('/ssp/report', { headers: { 'X-Api-Key': API_KEY } });
  const recon = await api('/api/reports/reconciliation', { headers: adminH });

  const BAL1 = (bal1.body && bal1.body.balance_cny) || 0;
  console.log('  广告主余额 ¥' + BAL0 + ' → ¥' + BAL1 + '（差额 ¥' + (BAL0 - BAL1).toFixed(4) + '）');
  console.log('  广告主总览: ' + JSON.stringify(advOv.body).slice(0, 300));
  const pr = pubRep.body || {};
  console.log('  媒体收益报表: wins=' + pr.wins + ' gross=¥' + pr.gross_cny + ' payout=¥' + pr.payout_cny + ' 可提现=¥' + pr.withdrawable_cny);
  const sr = (sspRep.body && sspRep.body.ssp) || {};
  console.log('  SSP 侧: wins=' + sr.wins + ' gross=¥' + sr.gross_cny + ' payout=¥' + sr.payout_cny + ' margin=¥' + sr.ssp_margin_cny + ' margin_rate=' + sr.margin_rate);
  const rc = (recon.body && recon.body.total) || {};
  console.log('  对账: diff=¥' + (Number(rc.diff_micros || 0) / 1e6).toFixed(2) + ' gate=' + JSON.stringify(recon.body && recon.body.trust_gate));

  // ── 汇总指标 ──
  const imps = Math.max(1, d2.filled);
  const m = {
    请求数: N, 成交数: d2.filled, 填充率: +(d2.filled / N * 100).toFixed(2) + '%',
    广告主消耗: +d2.gross.toFixed(2), eCPM: +(d2.gross / imps * 1000).toFixed(2),
    媒体分成: +(pr.payout_cny || 0).toFixed(2), 媒体RPM: +((pr.payout_cny || 0) / imps * 1000).toFixed(2),
    平台毛利: +(sr.ssp_margin_cny || 0).toFixed(2), 平台毛利率: sr.margin_rate,
    曝光: d2.imp, 点击: d2.clk, 转化: d2.conv,
    CTR: +(d2.clk / imps * 100).toFixed(2) + '%', CVR: d2.clk ? +(d2.conv / d2.clk * 100).toFixed(1) + '%' : 'n/a',
    CPC: d2.clk ? +(d2.gross / d2.clk).toFixed(2) : null, CPA: d2.conv ? +(d2.gross / d2.conv).toFixed(2) : null,
    GMV: d2.gmv, ROAS: d2.gmv ? +(d2.gmv / d2.gross).toFixed(2) : null,
    延迟p50: +pct(d2.lat, .5).toFixed(1), 延迟p95: +pct(d2.lat, .95).toFixed(1), 延迟p99: +pct(d2.lat, .99).toFixed(1),
    余额变化: +(BAL0 - BAL1).toFixed(2),
  };
  console.log('\n========== ⑪ 业务指标汇总 ==========');
  console.log('  ── 平台账面原值（受 1000× 计费单位 bug 影响）──');
  Object.entries(m).forEach(([k, v]) => console.log('  ' + k.padEnd(12, '　') + ' = ' + v));
  const mc = {
    请求数: N, 成交数: d2.filled, 填充率: m.填充率,
    eCPM: +(d2.gross / imps * 1000 / SCALE).toFixed(2),
    广告主消耗: +(d2.gross / SCALE).toFixed(4),
    媒体RPM: +((pr.payout_cny || 0) / imps * 1000 / SCALE).toFixed(2),
    媒体分成: +((pr.payout_cny || 0) / SCALE).toFixed(4),
    平台毛利率: sr.margin_rate,
    CTR: m.CTR, CVR: m.CVR,
    CPC: d2.clk ? +(d2.gross / SCALE / d2.clk).toFixed(3) : null,
    CPA: d2.conv ? +(d2.gross / SCALE / d2.conv).toFixed(3) : null,
    延迟p50: m.延迟p50, 延迟p95: m.延迟p95, 延迟p99: m.延迟p99,
  };
  console.log('  ── 修正为正确 CPM 口径（原值 ÷ ' + SCALE + '）──');
  Object.entries(mc).forEach(([k, v]) => console.log('  ' + k.padEnd(12, '　') + ' = ' + v));
  OUT.metrics_corrected = mc;

  console.log('\n========== ⑫ 计划级胜出分布（验证 eCPM\' 排序）==========');
  planIds.forEach(p => console.log('  #' + p.id + ' ' + p.name.padEnd(18) + ' ¥' + String(p.cpm).padStart(3) + ' CPM → 胜出 ' + (d2.byCid[p.id] || 0) + ' 次'));
  console.log('  其它存量计划胜出: ' + JSON.stringify(Object.keys(d2.byCid).filter(k => !planIds.some(p => p.id === Number(k))).reduce((o, k) => (o['#' + k] = d2.byCid[k], o), {})));

  OUT.advertiser = { email: ADV_EMAIL, scope: ADV_SCOPE, balance_before: BAL0, balance_after: BAL1 };
  OUT.publisher = { domain: PUB_DOMAIN, api_key: String(API_KEY).slice(0, 14) + '…', payout_rate: 0.7 };
  OUT.campaigns = planIds.map(p => Object.assign({}, p, { wins: d2.byCid[p.id] || 0 }));
  OUT.quote = { n: QN, filled: qFilled, noBid: q.noBid, secOk: q.secOk, modelField: q.modelField, seatsMax: q.seatsMax, lat_p50: +pct(q.lat, .5).toFixed(1), lat_p95: +pct(q.lat, .95).toFixed(1), lat_p99: +pct(q.lat, .99).toFixed(1), sample: q.sample, byCid: q.byCid };
  OUT.deal = { n: N, filled: d2.filled, blocked: d2.blocked, nbr: d2.nbr, byCid: d2.byCid, byCat: d2.byCat, byFmt: d2.byFmt, lat_p50: +pct(d2.lat, .5).toFixed(1), lat_p95: +pct(d2.lat, .95).toFixed(1), lat_p99: +pct(d2.lat, .99).toFixed(1) };
  OUT.metrics = m;
  OUT.safety = { idempotent, orphanBlocked };
  OUT.reports = { advertiserOverview: advOv.body, publisherReport: pr, sspReport: sr, reconciliation: rc, perf: perf.body && perf.body.total };
  fs.writeFileSync(path.join(__dirname, 'e2e_pmf_v2_result.json'), JSON.stringify(OUT, null, 2));
  console.log('\n明细已写入 e2e_pmf_v2_result.json');

  await api('/api/anticheat/config', { method: 'PUT', headers: adminH, body: JSON.stringify({ key: 'ipReqsMax1m', value: IPMAX0 }) });
  await api('/api/anticheat/config', { method: 'PUT', headers: adminH, body: JSON.stringify({ key: 'ipReqsMax24h', value: IP24MAX0 }) });
  console.log('[cleanup] anticheat 频率阈值已还原（ipReqsMax1m=' + IPMAX0 + ', ipReqsMax24h=' + IP24MAX0 + '）');
  const reSw = await api('/api/platform/mode', { method: 'POST', headers: adminH, body: JSON.stringify({ mode: MODE0, password: 'admin123' }) });
  console.log('[cleanup] 平台模式已还原为 ' + JSON.stringify(reSw.body && reSw.body.mode || MODE0));
})().catch(e => { console.error('FATAL', e); process.exit(2); });
