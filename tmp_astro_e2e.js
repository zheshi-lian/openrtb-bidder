// astro 星座站激励广告全链路实测：竞价 → 完播登记 → 同源中继 HMAC → 服务端裁决 → 账务
const mysql = require('mysql2/promise');
const BASE = 'http://127.0.0.1:8080';
const PUB = 'dellai.xyz';
const UNIT = 'au_mvjk110c7smtxp';
const UA_PC = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36';
const IP = '223.104.3.' + (Math.floor(Math.random() * 200) + 20);
const sleep = ms => new Promise(r => setTimeout(r, ms));
const rows = r => (Array.isArray(r) ? r[0] : r) || [];

(async () => {
  const db = await mysql.createPool({ host: '127.0.0.1', port: 3306, user: 'test', password: 'test@fftime', database: 'zhuque', connectionLimit: 2 });
  const balBefore = rows(await db.query(`SELECT balance_micros FROM adv_balance WHERE advertiser='星座'`))[0];

  // ① 竞价（与 astro/app.js 修复后的请求完全一致：带 cat=astrology / geo=CN）
  const br = {
    id: 'e2e-' + Date.now(), at: 2, tmax: 3000,
    site: { domain: PUB, page: 'https://dellai.xyz/astro/aries.html', name: '星座占卜', keywords: '星座,运势' },
    device: { ua: UA_PC, ip: IP, os: 'Windows', w: 1920, h: 1080, devicetype: 2, language: 'zh-CN', geo: { country: 'CN' }, ext: { fp: 'e2efp-' + Date.now() } },
    imp: [{ id: 'e2eimp-' + Date.now(), bidfloor: 5, secure: 1, ext: { ad_type: 'rewarded', ad_unit_id: UNIT, publisher: PUB, placement: 'astro_deep_parse', cat: 'astrology' } }],
  };
  const r1 = await (await fetch(BASE + '/ssp/bid', {
    method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Forwarded-For': IP }, body: JSON.stringify(br),
  })).json();
  const bid = r1.seatbid && r1.seatbid[0] && r1.seatbid[0].bid && r1.seatbid[0].bid[0];
  console.log('① 竞价:', bid ? `FILL cid=${bid.cid || (bid.ext && bid.ext.cid)} price=${bid.price}(¥${(bid.price / 1e6).toFixed(2)} CPM) impid=${bid.impid}` : 'NO_BID ' + JSON.stringify(r1).slice(0, 200));
  if (!bid) { await db.end(); return; }
  const impid = bid.impid, cid = Number(bid.cid || (bid.ext && bid.ext.cid) || 0), rw = bid.ext && bid.ext.rw;
  console.log('   rw令牌:', rw ? '有' : '【缺失】');

  // ② 客户端信号（带令牌，只登记）
  const watchedMs = 30000, durationMs = 30000;
  const r2 = await (await fetch(BASE + '/ssp/reward', {
    method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Forwarded-For': IP },
    body: JSON.stringify({ impid, cid, publisher: PUB, rw, watchedMs, durationMs, device_fp: (rw && rw.fp) || 'e2efp' }),
  })).json();
  console.log('② 客户端信号:', JSON.stringify(r2).slice(0, 200));

  // ③ 同源中继（服务端持 api_key 做 HMAC → /s2s/reward）
  const r3 = await (await fetch(BASE + '/api/astro/reward', {
    method: 'POST', headers: { 'Content-Type': 'application/json', 'x-forwarded-host': PUB, 'X-Forwarded-For': IP },
    body: JSON.stringify({ impid, cid, publisher: PUB, watchedMs, durationMs, device_fp: (rw && rw.fp) || 'e2efp' }),
  })).json();
  console.log('③ 服务端裁决:', JSON.stringify(r3).slice(0, 200));

  await sleep(800);
  // ④ 账务核对
  const rl = rows(await db.query(`SELECT imp_id,campaign_id,publisher,status,ratio,watched_ms FROM reward_log WHERE imp_id=?`, [impid]));
  const win = rows(await db.query(`SELECT imp_id,campaign_id,price_micros,billable,is_test FROM bid_win_log WHERE imp_id=?`, [impid]));
  const balAfter = rows(await db.query(`SELECT balance_micros FROM adv_balance WHERE advertiser='星座'`))[0];
  console.log('④ reward_log:', JSON.stringify(rl));
  console.log('   胜出行:', JSON.stringify(win));
  console.log('   广告主余额: ¥' + (balBefore.balance_micros / 1e6).toFixed(4) + ' → ¥' + (balAfter.balance_micros / 1e6).toFixed(4) +
    '（Δ=' + ((balAfter.balance_micros - balBefore.balance_micros) / 1e6).toFixed(6) + '）');
  const led = rows(await db.query(`SELECT advertiser,charge_micros,billable,insufficient FROM adv_ledger ORDER BY id DESC LIMIT 3`));
  console.log('   最近账本:', JSON.stringify(led));
  await db.end();
})().catch(e => { console.error('ERR', e.message); process.exit(1); });
