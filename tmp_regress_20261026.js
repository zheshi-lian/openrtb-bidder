'use strict';
// 一次性回归脚本（2026-10-26）：验证本轮修复在**重启后的真实进程**上生效。
// 覆盖：① OS 归一化（Windows / desktop / 无 os）② 生产授权清单与阻塞 ③ 批量自动过审
//       ④ 忘记密码 404→200 ⑤ 数据库侧计划/账号/余额真实状态
const fs = require('fs'); const path = require('path');
try { const txt = fs.readFileSync(path.join(__dirname, '.env'), 'utf8'); txt.split(/\r?\n/).forEach(l => { const m = l.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/); if (m && process.env[m[1]] === undefined) process.env[m[1]] = m[2]; }); } catch (e) {}
const mysql = require('mysql2/promise');
const security = require('./security');
const BASE = 'http://127.0.0.1:8080';

async function post(p, body, token) {
  const h = { 'Content-Type': 'application/json' };
  if (token) h.Authorization = 'Bearer ' + token;
  const r = await fetch(BASE + p, { method: 'POST', headers: h, body: JSON.stringify(body || {}) });
  let d; try { d = await r.json(); } catch (e) { d = await r.text(); }
  return { s: r.status, d };
}
async function get(p, token) {
  const h = {}; if (token) h.Authorization = 'Bearer ' + token;
  const r = await fetch(BASE + p, { headers: h });
  let d; try { d = await r.json(); } catch (e) { d = await r.text(); }
  return { s: r.status, d };
}
const line = (t) => console.log('\n===== ' + t + ' =====');

(async () => {
  const pool = mysql.createPool({ host: '127.0.0.1', port: 3306, user: 'test', password: 'test@fftime', database: 'zhuque', connectionLimit: 3, charset: 'utf8mb4' });
  const [[adm]] = await pool.query("SELECT id,username,type FROM accounts WHERE type='admin' ORDER BY id LIMIT 1");
  const admTok = security.issueToken({ username: adm.username, type: adm.type, scope: adm.scope || '*' });
  console.log('admin =', adm.username);

  line('① OS 归一化：同一广告位三种 os 取值');
  const winUA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36';
  for (const [tag, os] of [['Windows', 'Windows'], ['desktop(旧 bug 值)', 'desktop'], ['缺失 os', '']]) {
    const r = await post('/ssp/bid', {
      id: 'reg-os-' + tag.replace(/\W/g, '') + '-' + Date.now(),
      imp: [{ id: 'imp1', bidfloor: 0, tagid: 'au_mvotvuu6kl8m', ext: { ad_unit_id: 'au_mvotvuu6kl8m', ad_type: 'rewarded', cat: 'tools', placement: 'homework_tutor_unlock' } }],
      site: { domain: 'free.dellai.xyz', page: 'https://dellai.xyz/tool/homework.html', name: '家庭作业本' },
      device: { ua: winUA, os: os || undefined, w: 1440, h: 900, geo: { country: 'CN' } },
      at: 2, tmax: 800,
    });
    const b = r.d && r.d.seatbid && r.d.seatbid[0] && r.d.seatbid[0].bid && r.d.seatbid[0].bid[0];
    console.log(('  ' + tag).padEnd(24), JSON.stringify({ http: r.s, nbr: r.d && r.d.nbr, reasons: r.d && r.d.ext && r.d.ext.no_bid_reasons, price: b && b.price, cid: b && b.cid }));
  }

  line('② 生产授权清单（广告主 ADV-LLVR3M）');
  const lg = await post('/api/account/login', { username: 'growthloop.ops2026@gmail.com', password: 'Dellai#2026Ops', type: 'advertiser' });
  console.log('  login HTTP', lg.s, lg.d && (lg.d.ok ? ('ok scope=' + lg.d.scope) : lg.d.error));
  const advTok = lg.d && lg.d.token;
  if (advTok) {
    const env = await get('/api/campaign/env', advTok);
    console.log('  env HTTP', env.s);
    console.log('  platform_mode=', env.d.platform_mode, ' account_producing=', env.d.account_producing, ' can_production=', env.d.can_production);
    console.log('  note=', env.d.note);
    for (const c of ((env.d.authorization || {}).checks || [])) console.log('   -', (c.ok ? '[OK]  ' : (c.blocking ? '[BLOCK]' : '[WARN] ')), c.label, c.value_cny != null ? ('¥' + c.value_cny) : '');
    console.log('  can_self_authorize=', (env.d.authorization || {}).can_self_authorize, ' blocking=', JSON.stringify((env.d.authorization || {}).blocking_failed));
    const au = await post('/api/campaign/authorize', {}, advTok);
    console.log('  authorize HTTP', au.s, JSON.stringify(au.d).slice(0, 400));
  }

  line('③ 批量自动过审（admin 兜底）');
  const ar = await post('/api/admin/campaigns/auto-review', { limit: 200 }, admTok);
  console.log('  HTTP', ar.s, JSON.stringify({ scanned: ar.d.scanned, approved: ar.d.approved, kept: ar.d.kept }));
  const pend = await get('/api/campaigns/review?status=pending', admTok);
  console.log('  剩余 pending =', Array.isArray(pend.d) ? pend.d.length : pend.d);
  const [[c70]] = await pool.query('SELECT id,name,advertiser,is_test,review_status,review_note,creative_id FROM adv_campaign WHERE id=70');
  console.log('  #70 =', JSON.stringify(c70));

  line('④ 忘记密码：存在的账号 / 不存在的账号');
  for (const u of ['growthloop.ops2026@gmail.com', 'no-such-user-' + Date.now() + '@example.com']) {
    const f = await post('/api/account/forgot', { username: u, type: 'advertiser' });
    console.log('  ', u.padEnd(46), 'HTTP', f.s, JSON.stringify(f.d).slice(0, 260));
  }

  line('⑤ 数据库真实状态');
  const q = async (label, sql, args) => { const [r] = await pool.query(sql, args || []); console.log('  ' + label + ':', JSON.stringify(r).slice(0, 700)); };
  await q('accounts(ADV-LLVR3M)', "SELECT id,username,type,scope,status,producing_mode,email_verified,customer_note FROM accounts WHERE scope='ADV-LLVR3M'");
  await q('adv_balance(ADV-LLVR3M)', "SELECT advertiser,balance_micros,ROUND(balance_micros/1e6,4) cny FROM adv_balance WHERE advertiser='ADV-LLVR3M'");
  await q('计划总数/在投/待审', "SELECT COUNT(*) total, SUM(status=1) active, SUM(review_status='pending') pending, SUM(is_test=0) prod FROM adv_campaign");
  await q('free 单元数', "SELECT COUNT(*) units, SUM(status=1) on_sale, SUM(review_status='approved') approved FROM ad_units WHERE publisher='free.dellai.xyz'");
  await q('账本总量', "SELECT COUNT(*) rows_, SUM(charge_micros) micros, ROUND(SUM(charge_micros)/1e6,4) cny FROM adv_ledger");
  await q('password_reset 表', "SELECT COUNT(*) rows_, SUM(used=0 AND expires>NOW()) active FROM password_reset");

  await pool.end();
})().catch(e => { console.error('ERR', e); process.exit(1); });
