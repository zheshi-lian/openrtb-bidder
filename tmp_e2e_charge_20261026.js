'use strict';
// 端到端真实验证（2026-10-26）：运营核验入账 → 广告主自助开通生产授权 → 真实竞价胜出 → nurl 回执 → 真实扣费。
// 说明：本次入账走平台官方「管理员代充（线下到账）」接口，凭证号 CLOSE-LOOP-20261026，
//       属于平台内部验证用额度（非真实银行到账），其余每一步都是线上真实接口与真实账本。
const fs = require('fs'); const path = require('path');
try { const txt = fs.readFileSync(path.join(__dirname, '.env'), 'utf8'); txt.split(/\r?\n/).forEach(l => { const m = l.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/); if (m && process.env[m[1]] === undefined) process.env[m[1]] = m[2]; }); } catch (e) {}
const mysql = require('mysql2/promise');
const security = require('./security');
const BASE = 'http://127.0.0.1:8080';
const ADV = 'GrowthLoop Ops';
const UNIT = 'au_mvldr525uvitnk';      // 写作助手-原生位
const CAMP = 70;

async function api(method, p, body, token) {
  const h = { 'Content-Type': 'application/json' };
  if (token) h.Authorization = 'Bearer ' + token;
  const r = await fetch(BASE + p, { method, headers: h, body: body === undefined ? undefined : JSON.stringify(body) });
  let d; try { d = await r.json(); } catch (e) { d = await r.text(); }
  return { s: r.status, d };
}
const log = (...a) => console.log(...a);

(async () => {
  const pool = mysql.createPool({ host: '127.0.0.1', port: 3306, user: 'test', password: 'test@fftime', database: 'zhuque', connectionLimit: 3, charset: 'utf8mb4' });
  const [[adm]] = await pool.query("SELECT id,username,type,scope FROM accounts WHERE type='admin' ORDER BY id LIMIT 1");
  const admTok = security.issueToken({ username: adm.username, type: adm.type, scope: adm.scope || '*' });

  log('\n===== 0. 基线 =====');
  const [[bal0]] = await pool.query('SELECT balance_micros FROM adv_balance WHERE advertiser=?', [ADV]);
  const [[led0]] = await pool.query('SELECT COUNT(*) n, IFNULL(SUM(charge_micros),0) s FROM adv_ledger');
  log('  balance =', bal0 ? bal0.balance_micros : null, ' ledger rows/sum =', led0.n, led0.s);

  log('\n===== 1. 运营核验入账（余额不足时才补 ¥10）=====');
  if (bal0.balance_micros >= 1000000) {
    log('  余额 ¥' + (bal0.balance_micros / 1e6).toFixed(4) + ' 已充足，跳过入账');
  } else {
    const rc = await api('POST', '/api/advertiser/recharge',
      { advertiser: ADV, amount_cny: 10, payment_ref: 'CLOSE-LOOP-20261026', note: '闭环验证：运营核验入账（非真实银行到账）' }, admTok);
    log('  HTTP', rc.s, JSON.stringify(rc.d));
  }
  const [[bal1]] = await pool.query('SELECT balance_micros FROM adv_balance WHERE advertiser=?', [ADV]);
  const startBal = bal1.balance_micros;
  log('  balance before auction =', startBal, '(¥' + (startBal / 1e6).toFixed(4) + ')');

  log('\n===== 2. 广告主登录 + 授权清单 =====');
  const lg = await api('POST', '/api/account/login', { username: 'growthloop.ops2026@gmail.com', password: 'Dellai#2026Ops', type: 'advertiser' });
  const advTok = lg.d && lg.d.token;
  log('  login', lg.s, advTok ? 'token ok' : JSON.stringify(lg.d));
  if (!advTok) throw new Error('login failed');
  const env = await api('GET', '/api/campaign/env', undefined, advTok);
  log('  env', env.s, 'platform=', env.d.platform_mode, 'producing=', env.d.account_producing, 'can_self=', env.d.authorization && env.d.authorization.can_self_authorize);
  log('  note:', env.d.note);

  log('\n===== 3. 一键开通生产授权 =====');
  const au = await api('POST', '/api/campaign/authorize', {}, advTok);
  log('  HTTP', au.s, JSON.stringify(au.d));
  const [[acct]] = await pool.query("SELECT producing_mode FROM accounts WHERE username='growthloop.ops2026@gmail.com'");
  log('  DB producing_mode =', acct.producing_mode);

  log('\n===== 4. 广告主调高出价（让 #70 真实胜出）=====');
  const [[c0]] = await pool.query('SELECT id,name,target_cpm_micros,bid_value,bid_strategy,is_test,review_status,creative_id FROM adv_campaign WHERE id=?', [CAMP]);
  log('  before:', JSON.stringify(c0));
  const up = await api('PUT', '/api/campaign/' + CAMP, { target_cpm_cny: 15, bid_value: 15, bid_strategy: 'CPM' }, advTok);
  log('  PUT', up.s, JSON.stringify(up.d).slice(0, 300));
  const [[c1]] = await pool.query('SELECT id,target_cpm_micros,bid_value,is_test,review_status FROM adv_campaign WHERE id=?', [CAMP]);
  log('  after :', JSON.stringify(c1));

  log('\n===== 5. 真实竞价（写作助手-原生位 / Windows）=====');
  const winUA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36';
  const reqId = 'e2e-' + Date.now();
  const bid = await api('POST', '/ssp/bid', {
    id: reqId,
    imp: [{ id: 'imp1', bidfloor: 0, tagid: UNIT, ext: { ad_unit_id: UNIT, ad_type: 'native', cat: 'tools', placement: 'writing_native' } }],
    site: { domain: 'free.dellai.xyz', page: 'https://dellai.xyz/tool/writing-assistant.html', name: 'AI 写作助手' },
    device: { ua: winUA, os: 'Windows', w: 1440, h: 900, geo: { country: 'CN' } },
    at: 2, tmax: 800,
  });
  const b = bid.d && bid.d.seatbid && bid.d.seatbid[0] && bid.d.seatbid[0].bid && bid.d.seatbid[0].bid[0];
  log('  HTTP', bid.s, 'nbr=', bid.d && bid.d.nbr, 'reasons=', JSON.stringify(bid.d && bid.d.ext && bid.d.ext.no_bid_reasons));
  log('  bid =', JSON.stringify(b));
  if (!b) throw new Error('no bid — 无法继续验证扣费');
  log('  nurl =', b.nurl);

  log('\n===== 6. 回执 nurl（触发真实扣费）=====');
  const nurl = String(b.nurl || '');
  const target = nurl.startsWith('http') ? nurl : (BASE + nurl);
  const nr = await fetch(target);
  log('  nurl GET', nr.status, (await nr.text()).slice(0, 200));

  await new Promise(r => setTimeout(r, 1200));
  log('\n===== 7. 账本 / 余额 / 日消耗 核对 =====');
  const [[led]] = await pool.query('SELECT * FROM adv_ledger ORDER BY id DESC LIMIT 1');
  log('  latest ledger =', JSON.stringify(led));
  const [[bal2]] = await pool.query('SELECT balance_micros FROM adv_balance WHERE advertiser=?', [ADV]);
  log('  balance now =', bal2.balance_micros, ' delta =', (startBal - bal2.balance_micros));
  const [[ds]] = await pool.query('SELECT * FROM daily_spend WHERE campaign_id=? ORDER BY d DESC LIMIT 1', [CAMP]);
  log('  daily_spend #70 =', JSON.stringify(ds));
  const [[wl]] = await pool.query('SELECT * FROM bid_win_log WHERE campaign_id=? ORDER BY id DESC LIMIT 1', [CAMP]);
  log('  latest win #70 =', JSON.stringify(wl));

  log('\n===== 8. 恢复原出价 ¥6 =====');
  const dn = await api('PUT', '/api/campaign/' + CAMP, { target_cpm_cny: 6, bid_value: 6, bid_strategy: 'CPM' }, advTok);
  log('  PUT', dn.s, JSON.stringify(dn.d).slice(0, 200));
  const [[c2]] = await pool.query('SELECT target_cpm_micros,bid_value FROM adv_campaign WHERE id=?', [CAMP]);
  log('  restored:', JSON.stringify(c2));

  await pool.end();
})().catch(e => { console.error('ERR', e.message); process.exit(1); });
