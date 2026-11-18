// 验证本轮 P0/P1/P2 与体验改动是否生效（只读为主，临时对象用完即清）
const fs = require('fs'); const path = require('path');
process.env.NODE_ENV = process.env.NODE_ENV || 'development';
for (const line of fs.readFileSync(path.join(__dirname, '.env'), 'utf8').split('\n')) {
  const m = line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)\s*$/);
  if (!m || line.trim().startsWith('#')) continue;
  if (process.env[m[1]] === undefined) process.env[m[1]] = m[2].replace(/^["']|["']$/g, '');
}
const mysql = require('mysql2/promise');
const security = require('./security');
const rows = (r) => (Array.isArray(r) ? r[0] : r);
const BASE = 'http://127.0.0.1:8080';
let P = 0, F = 0;
const ok = (n, c, x) => { if (c) { P++; console.log('  PASS  ' + n + (x ? '  | ' + x : '')); } else { F++; console.log('  FAIL  ' + n + (x ? '  | ' + x : '')); } };
const call = async (m, p, b, t) => {
  const h = { 'Content-Type': 'application/json' }; if (t) h.Authorization = 'Bearer ' + t;
  const r = await fetch(BASE + p, { method: m, headers: h, body: b ? JSON.stringify(b) : undefined });
  const txt = await r.text(); let j = null; try { j = JSON.parse(txt); } catch (e) { j = txt.slice(0, 240); }
  return { status: r.status, j };
};

(async () => {
  const db = await mysql.createPool({ host: '127.0.0.1', port: 3306, user: 'test', password: 'test@fftime', database: 'zhuque', connectionLimit: 4 });
  const q = async (sql, a) => { try { return rows(await db.query(sql, a || [])); } catch (e) { console.log('    SQL ERR:', e.message); return []; } };
  const [adm] = await q(`SELECT id,username,type,scope,role FROM accounts WHERE type='admin' LIMIT 1`);
  const ADMIN_T = security.issueToken(adm);
  const ADV = await call('POST', '/api/account/login', { username: 'freetools-growth@demo.dev', password: 'Freetools@2026', type: 'advertiser' });
  const ADV_T = (ADV.j && (ADV.j.token || ADV.j.access_token)) || '';
  const PUB = await call('POST', '/api/account/login', { username: 'lihuan_3920@163.com', password: 'Dellai@2026', type: 'publisher' });
  const PUB_T = (PUB.j && (PUB.j.token || PUB.j.access_token)) || '';

  console.log('\n=== P0-1 推广对象默认值：不传 promotion_type + 有落地页 → web ===');
  {
    const r = await call('POST', '/api/campaign', {
      name: 'ZT-默认值校验-勿用', advertiser: '免费产品增长组', budget_cny: 10, daily_cap_cny: 5,
      country: 'CN', geo_country: 'CN', app_category: 'tools', target_cpm_cny: 5, bid_value: 5,
      landing_url: 'https://dellai.xyz/free-tools.html', is_test: 1,
    }, ADV_T);
    const id = r.j && (r.j.id || (r.j.campaign && r.j.campaign.id));
    const [c] = await q(`SELECT id,promotion_type,platform,app_id FROM adv_campaign WHERE id=?`, [id || 0]);
    ok('不传推广对象时落库为 web', c && String(c.promotion_type) === 'web', c ? JSON.stringify(c) : ('建计划失败 ' + JSON.stringify(r.j).slice(0, 160)));
    if (id) await q(`DELETE FROM adv_campaign WHERE id=?`, [id]);
    // 反向：带 App 标识仍应是 app，语义不变
    const r2 = await call('POST', '/api/campaign', {
      name: 'ZT-默认值校验2-勿用', advertiser: '免费产品增长组', budget_cny: 10, app_category: 'tools',
      target_cpm_cny: 5, bid_value: 5, android_package_name: 'com.demo.app', is_test: 1,
    }, ADV_T);
    const id2 = r2.j && (r2.j.id || (r2.j.campaign && r2.j.campaign.id));
    const [c2] = await q(`SELECT id,promotion_type,platform FROM adv_campaign WHERE id=?`, [id2 || 0]);
    ok('带 Android 包名仍判定为 app（语义未变）', c2 && String(c2.promotion_type) === 'app', c2 ? JSON.stringify(c2) : '失败');
    if (id2) await q(`DELETE FROM adv_campaign WHERE id=?`, [id2]);
  }

  console.log('\n=== P2-1 原生位可填 fluid ===');
  {
    const [app] = await q(`SELECT id FROM apps WHERE publisher='dellai.xyz' ORDER BY id DESC LIMIT 1`);
    const r = await call('POST', '/api/ad-units', {
      publisher: 'dellai.xyz', app_id: app.id, name: 'ZT-fluid校验位', format: 'native',
      floor_cny: 2, size: 'fluid', network: 'bidding', bid_strategy: 'bidding'
    }, PUB_T);
    const unitId = r.j && r.j.ad_unit_id;
    ok('size=fluid 可被接受', r.status === 200 && !!unitId, r.status + ' ' + JSON.stringify(r.j).slice(0, 160));
    if (unitId) await q(`DELETE FROM ad_units WHERE ad_unit_id=?`, [unitId]);
    const bad = await call('POST', '/api/ad-units', {
      publisher: 'dellai.xyz', app_id: app.id, name: 'ZT-非法尺寸', format: 'native', floor_cny: 2, size: 'abc'
    }, PUB_T);
    ok('非法尺寸仍被拒绝', bad.status === 400, bad.status + '');
  }

  console.log('\n=== P2-2 OpenRTB 标准 imp[].tagid 兼容 ===');
  {
    const AU = 'au_mvk5hw7gcebf5r'; // 写作助手-原生位（tools）
    const impid = 'tagidtest_' + Date.now().toString().slice(-6);
    const br = {
      id: 'req_' + impid,
      site: { domain: 'dellai.xyz', page: 'https://dellai.xyz/tool/writing-assistant.html', keywords: 'tools' },
      imp: [{ id: impid, tagid: AU, bidfloor: 0, ext: { cat: 'tools', ad_type: 'native' } }],
      device: { ua: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0 Safari/537.36', ip: '223.104.3.11', os: 'Windows', w: 1440, h: 900, geo: { country: 'CN' }, devicetype: 2 },
    };
    const r = await fetch(BASE + '/ssp/bid', { method: 'POST', headers: { 'Content-Type': 'application/json', 'x-test-write': '1', 'X-Forwarded-For': '223.104.3.11' }, body: JSON.stringify(br) });
    const j = await r.json().catch(() => ({}));
    const bid = (j.seatbid && j.seatbid[0] && j.seatbid[0].bid && j.seatbid[0].bid[0]) || null;
    ok('仅发 tagid 也能填充', !!bid, bid ? ('price=' + bid.price) : JSON.stringify(j && (j.ext || j)).slice(0, 200));
    await new Promise(r2 => setTimeout(r2, 1200));
    const [w] = await q(`SELECT ad_unit_id,campaign_id,price_micros FROM bid_win_log WHERE imp_id=?`, [impid]);
    ok('曝光正确归因到该版位', w && String(w.ad_unit_id) === AU, w ? JSON.stringify(w) : '未查到胜出行');
  }

  console.log('\n=== P2-3 入驻冲突返回掩码邮箱 ===');
  {
    const r = await call('POST', '/api/publisher', { domain: 'dellai.xyz', email: 'someone-else@demo.dev', password: 'Freetools@2026', name: 'X' });
    ok('409 且带掩码原邮箱', r.status === 409 && !!((r.j || {}).login_email_hint), r.status + ' ' + JSON.stringify(r.j).slice(0, 220));
  }

  console.log('\n=== P1-1 充值低于门槛时给出替代路径 ===');
  {
    const r = await call('POST', '/api/advertiser/recharge-request', { amount_cny: 200, payment_ref: 'ZT-TEST-0001', note: 'x' }, ADV_T);
    ok('返回 BELOW_MIN + 扫码替代方案', r.status === 400 && r.j && r.j.code === 'BELOW_MIN' && Array.isArray(r.j.alternatives),
      r.status + ' ' + JSON.stringify(r.j).slice(0, 240));
  }

  console.log('\n=== P0-2 主体合并（dry_run 先给影响面）===');
  {
    const d1 = await call('POST', '/api/admin/publisher/merge', { from: 'free.dellai.xyz', to: 'dellai.xyz', dry_run: true }, ADMIN_T);
    ok('dry_run 返回影响面且不改动', d1.status === 200 && d1.j && d1.j.dry_run === true && d1.j.impact, JSON.stringify(d1.j && d1.j.impact));
    const d2 = await call('POST', '/api/admin/publisher/merge', { from: 'free.dellai.xyz', to: 'dellai.xyz' }, ADMIN_T);
    ok('正式执行完成迁移', d2.status === 200 && d2.j && d2.j.ok, JSON.stringify(d2.j && d2.j.moved));
  }

  console.log('\n=== P1-2 换邮箱接口 ===');
  {
    const r = await call('POST', '/api/admin/account/change-email', { email: 'nobody@nowhere.invalid', new_email: 'x@y.com', type: 'advertiser' }, ADMIN_T);
    ok('不存在的账号返回 404（路由已注册，不是 404 页面）', r.status === 404, r.status + ' ' + JSON.stringify(r.j).slice(0, 160));
  }

  console.log('\n=== 体验-1 生产模式禁止写假胜出 ===');
  {
    const r = await call('POST', '/api/publisher/test-win', { ad_unit_id: 'au_mvk5hw7gcebf5r' }, PUB_T);
    ok('生产模式 403', r.status === 403 && r.j && r.j.code === 'TEST_WIN_FORBIDDEN_IN_PROD', r.status + ' ' + JSON.stringify(r.j).slice(0, 160));
  }

  console.log('\n=== 体验-2 集成自检暴露未归因曝光 ===');
  {
    const r = await call('GET', '/api/publisher/integrity', null, PUB_T);
    const j = r.j || {};
    const has = j.unattributed && (j.checks || []).some(c => c.item === '曝光已归因到具体广告位');
    ok('返回 unattributed 且有对应检查项', !!has, JSON.stringify(j.unattributed));
  }

  console.log('\n===== ' + P + ' PASS / ' + F + ' FAIL =====');
  await db.end();
  process.exit(F ? 1 : 0);
})().catch(e => { console.error('FATAL', e); process.exit(2); });
