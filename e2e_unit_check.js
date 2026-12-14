// 计费单位取证：单次曝光，比对「竞价响应的 price」与「广告主实际被扣金额」
'use strict';
const fs = require('fs'), path = require('path');
const BASE = 'http://127.0.0.1:8080';
const SEC = JSON.parse(fs.readFileSync(path.join(__dirname, '.rtb_secret'), 'utf8'));
const adminH = { 'Content-Type': 'application/json', Authorization: 'Bearer ' + SEC.ADMIN_TOKEN };
const jsonH = { 'Content-Type': 'application/json' };
const sleep = ms => new Promise(r => setTimeout(r, ms));
async function api(p, o) { const r = await fetch(BASE + p, o); let j = null; try { j = await r.json(); } catch (e) { } return { status: r.status, body: j }; }

(async () => {
  const TS = Date.now();
  const PWD = 'Unit@123456';
  const ADV_EMAIL = `unit_adv_${TS}@unit.test`;
  const PUB_DOMAIN = `unit-pub-${TS}.cn`;
  const PUB_EMAIL = `unit_pub_${TS}@unit.test`;
  const TARGET_CPM = 999;  // 广告主设定：目标 CPM = ¥999（拉满，确保本次确定性由本计划中标）

  await api('/api/platform/mode', { method: 'POST', headers: adminH, body: JSON.stringify({ mode: 'production', password: 'admin123' }) });

  const pub = await api('/api/publisher', { method: 'POST', headers: jsonH, body: JSON.stringify({ domain: PUB_DOMAIN, email: PUB_EMAIL, password: PWD, name: 'UnitMedia', cat: 'unitcat', geo: 'CN' }) });
  const adv = await api('/api/signup/advertiser', { method: 'POST', headers: jsonH, body: JSON.stringify({ username: ADV_EMAIL, password: PWD, advertiser: 'UnitBrand' + TS, display: 'UnitBrand' }) });
  const ADV_SCOPE = adv.body.scope;
  const advLogin = await api('/api/account/login', { method: 'POST', headers: jsonH, body: JSON.stringify({ username: ADV_EMAIL, password: PWD, type: 'advertiser' }) });
  const advH = { 'Content-Type': 'application/json', Authorization: 'Bearer ' + advLogin.body.token };
  const accs = await api('/api/accounts', { headers: adminH });
  const acc = (accs.body || []).find(a => a.type === 'advertiser' && a.scope === ADV_SCOPE);
  await api('/api/account/producing/' + acc.id, { method: 'POST', headers: adminH, body: JSON.stringify({ producing: 1, note: 'unit check' }) });
  const rr = await api('/api/advertiser/recharge-request', { method: 'POST', headers: advH, body: JSON.stringify({ amount_cny: 100, note: 'UNIT-' + TS }) });
  await api('/api/admin/recharge-requests/' + rr.body.id + '/handle', { method: 'POST', headers: adminH, body: JSON.stringify({ action: 'approved' }) });
  const b0 = await api('/api/advertiser/balance', { headers: advH });

  const c = await api('/api/campaign', { method: 'POST', headers: advH, body: JSON.stringify({
    name: 'UNIT-CPM10', advertiser: ADV_SCOPE, budget_cny: 100, country: 'CN', app_category: 'unitcat',
    goal_type: 'CPM', target_cpm_cny: TARGET_CPM, bid_strategy: 'TARGET_CPM', bid_value: TARGET_CPM,
    creative_html: '<div>unit</div>', landing_url: 'https://example.com/u', is_test: 0, sandbox: 0 }) });
  const CID = c.body.id;
  await api('/api/campaign/' + CID + '/approve', { method: 'PUT', headers: adminH, body: JSON.stringify({}) });
  await api('/api/campaign/' + CID + '/resume', { method: 'POST', headers: advH, body: JSON.stringify({}) });
  await api('/api/campaign/' + CID, { method: 'PUT', headers: advH, body: JSON.stringify({ is_test: 0 }) });
  await sleep(4500);

  const impId = 'uimp-' + TS, reqId = 'ureq-' + TS;
  const body = { id: reqId, at: 2, tmax: 3000,
    site: { domain: PUB_DOMAIN, page: 'https://' + PUB_DOMAIN + '/x', keywords: 'unitcat', name: 'UnitMedia' },
    device: { ua: 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1', ip: '223.104.3.91', geo: { country: 'CN' }, devicetype: 1, os: 'ios', model: 'iPhone15,3', osv: '17.0', w: 390, h: 844, ifa: 'udev-' + TS, ext: { fp: 'udev-' + TS } },
    imp: [{ id: impId, bidfloor: 0.5, banner: { w: 320, h: 50 }, ext: { ad_type: 'banner', cat: 'unitcat', publisher: PUB_DOMAIN } }],
    app: { bundle: 'com.unit.check', name: 'UnitApp' } };
  // 自检竞价带 x-test-write：这是脚本造的成交，落 is_test=1
  const r = await api('/ssp/bid', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Forwarded-For': '223.104.3.91', 'x-test-write': '1' }, body: JSON.stringify(body) });
  const bid = r.body && r.body.seatbid && r.body.seatbid[0] && r.body.seatbid[0].bid && r.body.seatbid[0].bid[0];
  await sleep(1200);
  const b1 = await api('/api/advertiser/balance', { headers: advH });

  const camps = await api('/api/campaigns', { headers: advH });
  const mine = (camps.body || []).find(x => x.id === CID);
  console.log('广告主设定 target_cpm_cny = ¥' + TARGET_CPM + '（计划 #' + CID + '）');
  console.log('竞价响应 price(micros) =', bid && bid.price, ' → price/1e6 = ¥' + (bid ? (bid.price / 1e6).toFixed(4) : 'n/a'),
    '| 中标 cid =', (bid && (bid.cid || (bid.ext && bid.ext.cid))), bid && (bid.cid || (bid.ext && bid.ext.cid)) === CID ? '(本计划 ✓)' : '(非本计划 ✗)');
  console.log('计划预算 ¥' + (mine && mine.budget_cny));
  console.log('余额 ¥' + b0.body.balance_cny + ' → ¥' + b1.body.balance_cny);
  const charged = Number(b0.body.balance_cny) - Number(b1.body.balance_cny);
  console.log('单次曝光实际被扣 = ¥' + charged.toFixed(6));
  console.log('');
  console.log('若 price 是 CPM（OpenRTB 标准 & 首页 UI 口径 "CPM ¥x.xx"），1 次曝光应扣 ¥' + (bid ? (bid.price / 1e6 / 1000).toFixed(6) : 'n/a'));
  console.log('实际扣款 / 应扣款 = ' + (bid && charged ? (charged / (bid.price / 1e6 / 1000)).toFixed(1) + ' 倍' : 'n/a'));
  console.log('等效 eCPM = ¥' + (charged * 1000).toFixed(2) + '（广告主设定的是 ¥' + TARGET_CPM + '）');
})();
