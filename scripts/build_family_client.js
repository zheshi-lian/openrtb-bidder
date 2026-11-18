'use strict';
/* scripts/build_family_client.js —— 第二个 B 类客户「家庭作业本」+ 多主体交叉投放验证
 *
 * 为什么要第二个客户：一个双角色客户只能证明"账务闭环"（钱扣了、日志落了、对账平了），
 * 证明不了"这是个市场"。市场的最小证据是【跨主体投放】：
 *   家庭作业本买的广告，出现在 AI 写作助手的 App 广告位上（双方无关联）。
 * 本脚本用隔离法验证两个方向的交叉：
 *   ① site=aiwriter.demo.app 且暂停"AI 写作助手"自己的计划 → 赢家必须是"家庭作业本"
 *   ② site=familyhw.demo.app 且暂停"家庭作业本"自己的计划 → 赢家必须是"AI 写作助手"
 *
 * 用法：node scripts/build_family_client.js [--apply]
 */
const fs = require('fs');
const path = require('path');
process.env.NODE_ENV = process.env.NODE_ENV || 'development';
const _ep = path.join(__dirname, '..', '.env');
if (fs.existsSync(_ep)) {
  for (const line of fs.readFileSync(_ep, 'utf8').split('\n')) {
    const m = line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)\s*$/);
    if (!m || line.trim().startsWith('#')) continue;
    if (process.env[m[1]] === undefined) process.env[m[1]] = m[2].replace(/^["']|["']$/g, '');
  }
}
const mysql = require('mysql2/promise');
const security = require('../security');

const ROOT = path.join(__dirname, '..');
const BASE = process.env.BASE || 'http://127.0.0.1:8080';
const APPLY = process.argv.includes('--apply');
const OUT = path.join(ROOT, 'tmp_family_client.json');
const RECHARGE_CNY = Number(process.env.C2_RECHARGE_CNY || 100);

// 客户 2：家庭作业本（MCP 对接钉钉班级群 → 家庭日历 → 角色任务）
const C2 = {
  company: '家庭作业本（B 类示例客户）',
  domain: 'familyhw.demo.app',
  bundle: 'com.demo.familyhomework',
  appName: '家庭作业本',
  pubMail: 'client-familyhw-pub@demo.dev',
  advMail: 'client-familyhw-adv@demo.dev',
  pwd: 'Client@' + (process.env.C2_PWD || 'ChangeMe2026'),
};
// 客户 1（已存在）：AI 写作助手
const C1 = { company: 'DemoAI 写作助手（B 类示例客户）', domain: 'aiwriter.demo.app' };

async function call(p, method, body, token) {
  const h = { 'Content-Type': 'application/json' };
  // 脚本造的成交不算真实样本（2026-11-18）：声明测试写入，服务端落 is_test=1 且不标 real-db-reallog。
  if (p === '/ssp/bid') h['x-test-write'] = '1';
  if (token) h.Authorization = 'Bearer ' + token;
  const r = await fetch(BASE + p, { method: method || 'GET', headers: h, body: body ? JSON.stringify(body) : undefined });
  let j = null; try { j = await r.json(); } catch (e) { j = { _text: (await r.text().catch(() => '')).slice(0, 200) }; }
  return { status: r.status, json: j };
}
const say = (s) => console.log(s);

(async () => {
  const pool = await mysql.createPool({
    host: '127.0.0.1', port: 3306, user: 'test', password: process.env.DB_PASSWORD || 'test@fftime',
    database: 'zhuque', connectionLimit: 4,
  });
  const adminToken = security.issueToken({ username: 'admin', type: 'admin', scope: '*' });
  const report = { client: C2 };

  say('=== 1. 开发者入驻 + 申报 App + 建广告位 ===');
  let appId = 0; const units = [];
  if (APPLY) {
    const rp = await call('/api/publisher', 'POST', {
      domain: C2.domain, name: C2.company, email: C2.pubMail, password: C2.pwd,
      cat: 'education', geo: 'CN', keywords: '家庭教育,作业,日历', site_url: 'https://' + C2.domain,
    });
    say('  入驻 ' + rp.status + '  domain=' + C2.domain);
    const [[acc]] = await pool.query("SELECT id FROM accounts WHERE username=? AND type='publisher'", [C2.pubMail]);
    const pubToken = acc ? security.issueToken({ username: C2.pubMail, type: 'publisher', scope: C2.domain }) : null;
    const ra = await call('/api/apps', 'POST', { bundle: C2.bundle, name: C2.appName, platform: 'iOS', cat: 'education', store_url: 'https://apps.apple.com/app/id0000000002' }, pubToken);
    appId = ra.json && ra.json.id;
    if (!appId) { const [[a2]] = await pool.query('SELECT id FROM apps WHERE bundle=?', [C2.bundle]).catch(() => [[]]); appId = a2 && a2.id; }
    say('  申报 App ' + ra.status + ' app_id=' + appId);
    for (const u of [{ name: '日历页-结果卡', format: 'ai_result', floor_cny: 2 }, { name: '完成作业-奖励位', format: 'ai_reward', floor_cny: 2 }]) {
      const r = await call('/api/ad-units', 'POST', { name: u.name, format: u.format, floor_cny: u.floor_cny, publisher: C2.domain, app_id: appId }, pubToken);
      say('  ' + u.format + ' → ' + r.status);
      if (r.json && r.json.ad_unit_id) units.push({ format: u.format, id: r.json.ad_unit_id });
    }
    if (!units.length) {
      const [rows] = await pool.query('SELECT ad_unit_id,format FROM ad_units WHERE publisher=?', [C2.domain]);
      rows.forEach(x => units.push({ format: x.format, id: x.ad_unit_id }));
      say('  （复用已有广告位）' + JSON.stringify(units));
    }
  } else say('（预演）入驻 / 申报 App / 建广告位');

  say('=== 2. 广告主开户 + 充值 ¥' + RECHARGE_CNY + ' + 建计划并放行 ===');
  let campId = 0;
  if (APPLY) {
    const r = await call('/api/signup/advertiser', 'POST', {
      username: C2.advMail, password: C2.pwd, advertiser: C2.company, display: C2.company,
      app_category: 'productivity', target_cpm_cny: 6, landing_url: 'https://' + C2.domain, goal: 'install',
    });
    const advToken = r.json && r.json.token;
    const code = ((r.json || {}).email_verification || {}).code;
    if (code) await call('/api/signup/verify-email', 'POST', { username: C2.advMail, code, type: 'advertiser' });
    const [[b0]] = await pool.query('SELECT balance_micros FROM adv_balance WHERE advertiser=?', [C2.company]);
    if (Number((b0 && b0.balance_micros) || 0) >= RECHARGE_CNY * 1e6 * 0.5) say('  余额已充足：¥' + (b0.balance_micros / 1e6).toFixed(2));
    else { const rc = await call('/api/advertiser/recharge', 'POST', { advertiser: C2.company, amount_cny: RECHARGE_CNY, note: '家庭作业本真实入账（记账）' }, adminToken); say('  充值 ' + rc.status); }
    const [[ex]] = await pool.query("SELECT id FROM adv_campaign WHERE advertiser=? AND status=1 AND review_status='approved' AND is_test=0 ORDER BY id DESC LIMIT 1", [C2.company]);
    if (ex && ex.id) { campId = ex.id; say('  复用已放行计划 id=' + campId); }
    if (!campId) {
      const rc2 = await call('/api/campaign', 'POST', {
        name: '家庭作业本-买量计划', bid_value: 8, budget_micros: 100000000, app_category: 'productivity',
        target_cpm_micros: 6000000, is_test: 0,
        creative: { title: C2.appName, desc: '班级群作业自动变家庭日历', img: '', click_url: 'https://' + C2.domain },
      }, advToken);
      campId = rc2.json && rc2.json.id;
      say('  建计划 ' + rc2.status + ' id=' + campId);
    }
    if (campId) await pool.query("UPDATE adv_campaign SET review_status='approved', is_test=0, status=1 WHERE id=?", [campId]);
    await pool.query("UPDATE accounts SET producing_mode=1, account_class='B_external', customer_note=? WHERE username IN (?,?)",
      ['B 类示例客户（家庭教育工具，MCP 对接钉钉班级群）', C2.advMail, C2.pubMail]);
    say('  已放行 + 开生产 + 标记 B_external');
  } else say('（预演）开户 / 充值 / 建计划');

  say('=== 3. 交叉投放验证（跨主体，两个方向各一次）===');
  const cross = [];
  // 隔离：只保留【目标广告主】的计划在投，其余真实主体（含 A 类自营）全部暂停。
  // 不这么做的话，A 类自营计划一直在投，每次赢家都是它 —— 交叉根本验不出来。
  async function isolateKeep(keep) {
    await pool.query("UPDATE adv_campaign SET status=0 WHERE advertiser IN ('AppLink 自营投放',?,?) AND advertiser<>?", [C1.company, C2.company, keep]);
    await new Promise(r => setTimeout(r, 6000));
  }
  async function restoreAll() {
    await pool.query("UPDATE adv_campaign SET status=1 WHERE advertiser IN ('AppLink 自营投放',?,?)", [C1.company, C2.company]);
  }
  if (APPLY) {
    // 方向①：在「AI 写作助手」的 App 广告位上 → 赢家应是「家庭作业本」（跨主体）
    await isolateKeep(C2.company);
    const r1 = await bidOn(C1.domain, 'productivity', 'ai_result', { session_turn_count: 6, task_completion_depth: 0.55, content_generation_engagement: 0.5, session_duration_sec: 240, modality: 'text' });
    await restoreAll();
    say('  ① site=' + C1.domain + ' → 赢家 advertiser=' + r1.advertiser + '（cid=' + r1.cid + '）');
    cross.push({ site: C1.domain, winner: r1.advertiser, expect: C2.company, ok: r1.advertiser === C2.company });

    // 方向②：在「家庭作业本」的 App 广告位上 → 赢家应是「AI 写作助手」（反向跨主体）
    await isolateKeep(C1.company);
    const r2 = await bidOn(C2.domain, 'productivity', 'ai_reward', { session_turn_count: 3, task_completion_depth: 0.95, content_generation_engagement: 0.6, session_duration_sec: 180, generated_units_bucket: 2, modality: 'text' });
    await restoreAll();
    say('  ② site=' + C2.domain + ' → 赢家 advertiser=' + r2.advertiser + '（cid=' + r2.cid + '）');
    cross.push({ site: C2.domain, winner: r2.advertiser, expect: C1.company, ok: r2.advertiser === C1.company });

    const okAll = cross.every(x => x.ok);
    say('  交叉投放（跨主体）：' + (okAll ? '成立 ✓' : '未成立 ✗') +
      ' —— 两个方向的广告主都不是广告位所属主体');
    report.cross = cross; report.cross_ok = okAll;
    fs.writeFileSync(OUT, JSON.stringify(report, null, 2), 'utf8');
    say('  报告 → ' + OUT);
  } else say('（预演）交叉投放验证');

  async function bidOn(domain, cat, adType, sig) {
    const br = {
      id: 'cross_' + Date.now(),
      site: { domain, page: 'https://' + domain + '/', keywords: '效率,家庭,学习' },
      imp: [{ id: 'cimp_' + Date.now(), bidfloor: 2, ext: { cat, ad_type: adType, ai_signals: Object.assign({ retry_count: 0, tool_invocation_count: 1, generated_units_bucket: 1, edit_ratio: 0.2 }, sig) } }],
      device: { ua: 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148', ip: '223.104.3.77', os: 'iOS', w: 390, h: 844, geo: { country: 'CN' } },
    };
    const r = await call('/ssp/bid', 'POST', br);
    const sb = ((r.json || {}).seatbid || [])[0];
    const b = sb && sb.bid && sb.bid[0];
    return { advertiser: (b && b.ext && b.ext.advertiser) || '', cid: (b && b.ext && b.ext.cid) || (b && b.cid) || 0, price: b && b.price };
  }

  await pool.end();
})().catch(e => { console.error('FATAL', e.message); process.exit(1); });
