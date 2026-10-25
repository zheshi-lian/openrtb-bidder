// 本机实测：① 运营侧新页面用的四个接口 + 代客入账 ② 品类「不限(all)」是否真能投出去
'use strict';
const fs = require('fs');
const path = require('path');
// 手动灌 .env（本项目没装 dotenv）：令牌签名密钥要与服务端一致，否则全 401
try {
  const txt = fs.readFileSync(path.join(__dirname, '.env'), 'utf8');
  txt.split(/\r?\n/).forEach(l => { const m = l.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/); if (m && process.env[m[1]] === undefined) process.env[m[1]] = m[2]; });
} catch (e) { console.error('读 .env 失败：' + e.message); }
const mysql = require('mysql2/promise');
const security = require('./security');
const rows = r => (Array.isArray(r) ? r[0] : r) || [];
const BASE = 'http://127.0.0.1:8080';
const sleep = ms => new Promise(r => setTimeout(r, ms));
const UA_PC = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36';

(async () => {
  const db = await mysql.createPool({ host: '127.0.0.1', port: 3306, user: 'test', password: 'test@fftime', database: 'zhuque', connectionLimit: 4 });
  const adm = rows(await db.query(`SELECT id,username,type,scope,role FROM accounts WHERE type='admin' ORDER BY id LIMIT 1`))[0];
  if (!adm) { console.log('没有 admin 账号'); process.exit(1); }
  const H = { 'Content-Type': 'application/json', Authorization: 'Bearer ' + security.issueToken(adm) };
  console.log('管理员账号:', adm.username, '| 令牌已签发\n');

  const get = async (p) => { const r = await fetch(BASE + p, { headers: H }); const t = await r.text(); try { return { code: r.status, j: JSON.parse(t) }; } catch (e) { return { code: r.status, j: t.slice(0, 160) }; } };
  const post = async (p, b) => { const r = await fetch(BASE + p, { method: 'POST', headers: H, body: JSON.stringify(b) }); const t = await r.text(); try { return { code: r.status, j: JSON.parse(t) }; } catch (e) { return { code: r.status, j: t.slice(0, 160) }; } };

  // ① 新页面 /admin-recharge.html 依赖的四个接口
  const acc = await get('/api/accounts');
  const advs = ((acc.j || []).filter(x => x.type === 'advertiser'));
  console.log('①-1 GET /api/accounts            →', acc.code, '广告主可选主体', advs.length, '个；样例：',
    advs.slice(0, 2).map(a => (a.display || a.scope) + '（' + a.scope + '）').join('、'));
  const rq = await get('/api/advertiser/recharge-requests');
  console.log('①-2 GET /recharge-requests      →', rq.code, '申请单', (Array.isArray(rq.j) ? rq.j.length : '—'), '条');
  const qr = await get('/api/admin/recharge-orders?status=paid_confirming');
  console.log('①-3 GET /admin/recharge-orders  →', qr.code, '待核对扫码单', ((qr.j && qr.j.items) || []).length, '条');
  const cfg = await get('/api/admin/recharge-qr-config');
  console.log('①-4 GET /recharge-qr-config     →', cfg.code, '渠道', ((cfg.j.config && cfg.j.config.channels) || []).map(c => c.name).join(','));

  // ② 代客入账（线下合同）—— 用演示主体验证，不污染真实客户账
  const T = 'walktest_adv1@t01';
  const bRow = rows(await db.query(`SELECT balance_micros FROM adv_balance WHERE advertiser=?`, [T]))[0];
  const before = bRow ? bRow.balance_micros : 0;
  const rc = await post('/api/advertiser/recharge', { advertiser: T, amount_cny: 1, payment_ref: 'E2E-20261023-VERIFY', note: '接口实测（运营后台代客入账）' });
  const after = rows(await db.query(`SELECT balance_micros FROM adv_balance WHERE advertiser=?`, [T]))[0].balance_micros;
  console.log('\n② POST /api/advertiser/recharge →', rc.code, JSON.stringify(rc.j).slice(0, 160));
  console.log('   余额 ¥' + (before / 1e6).toFixed(4) + ' → ¥' + (after / 1e6).toFixed(4), (after - before) === 1e6 ? '（+¥1 正确入账）' : '（异常）');
  const rej = await post('/api/advertiser/recharge', { advertiser: T, amount_cny: 1, payment_ref: '12' });
  console.log('   无凭证应被拒：', rej.code, rej.j.error || rej.j);
  const rej2 = await post('/api/advertiser/recharge', { advertiser: '不存在的广告主', amount_cny: 1, payment_ref: 'VERIFY-1' });
  console.log('   不存在主体应被拒：', rej2.code, rej2.j.error || rej2.j);

  // ③ 申请单白名单（外来广告主不能自己批自己）
  const selfTok = security.issueToken({ username: '14363238@qq.com', type: 'advertiser', scope: '星座', role: 'advertiser' });
  const r3 = await fetch(BASE + '/api/advertiser/recharge-requests', { headers: { Authorization: 'Bearer ' + selfTok } });
  console.log('③ 广告主查自己的申请单 →', r3.status, (r3.status === 200 ? '正常' : '异常'));

  // ④ 品类「不限(all)」是否真能投出去：把计划 7 临时改成 all，用"不带品类"的请求打
  const bid = async (cat) => {
    const ip = '116.25.91.' + (Math.floor(Math.random() * 200) + 20);
    const impExt = { ad_type: 'rewarded', ad_unit_id: 'au_mvjk110c7smtxp', publisher: 'dellai.xyz' };
    if (cat) impExt.cat = cat;
    const br = {
      id: 'allc-' + Date.now(), at: 2, tmax: 3000,
      site: { domain: 'dellai.xyz', page: 'https://dellai.xyz/astro/aries.html', name: '星座占卜', keywords: '星座,运势' },
      device: { ua: UA_PC, ip: ip, os: 'Windows', w: 1920, h: 1080, devicetype: 2, geo: { country: 'CN' }, language: 'zh-CN', ext: { fp: 'allfp-' + Date.now() } },
      imp: [{ id: 'allimp-' + Date.now(), bidfloor: 5, secure: 1, ext: impExt }],
    };
    const j = await (await fetch(BASE + '/ssp/bid', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Forwarded-For': ip }, body: JSON.stringify(br) })).json();
    const b = j.seatbid && j.seatbid[0] && j.seatbid[0].bid && j.seatbid[0].bid[0];
    return b ? `FILL cid=${b.cid || (b.ext && b.ext.cid)} ¥${(b.price / 1e6).toFixed(2)}` : ('NO_BID ' + JSON.stringify(j.ext && j.ext.no_bid_reasons));
  };
  console.log('\n④ 品类通配验证');
  console.log('   计划7=astrology，请求不带品类（模拟媒体未登记/未传品类）:', await bid(null));
  await db.query(`UPDATE adv_campaign SET app_category='all' WHERE id=7`);
  await sleep(6000);
  console.log('   计划7=all（不限），请求不带品类                :', await bid(null), '← 表单默认值场景');
  console.log('   计划7=all（不限），请求带品类 tools            :', await bid('tools'), '← 跨品类也能投');
  await db.query(`UPDATE adv_campaign SET app_category='astrology' WHERE id=7`);
  await sleep(6000);
  console.log('   已恢复计划7=astrology；请求带品类 astrology      :', await bid('astrology'));
  await db.end();
})().catch(e => { console.error('ERR', e.message); process.exit(1); });
