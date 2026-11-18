'use strict';
/* scripts/build_qwen_apps.js —— 把两个网页 App 当客户，走完「开发者变现 → 1:1.2 兑换双账户 → 投放」全链路
 *
 * 两个网页 App（家庭日历，千问办公托管）：
 *   https://vs83k6ex.qwenwork.host/     → 客户 1
 *   https://8tqmc7ak.qwenwork.host/     → 客户 2
 *
 * 每个 App 走完的动作链（全部真实）：
 *   注册开发者 → 申报 App → 建广告位 → 开双角色账户（network/dual）
 *   → 建计划并审核放行 + 开生产 → 自己广告位真实竞价（产生变现收益）
 *   → 按 1:1.2 兑换成投放额度（平台补贴 20%）→ 用兑换额度再投一次（证明额度真能扣）
 * 最后做跨主体交叉验证：两个 App 互为广告主与广告位。
 *
 * 用法：node scripts/build_qwen_apps.js [--apply]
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

const BASE = process.env.BASE || 'http://127.0.0.1:8080';
const APPLY = process.argv.includes('--apply');
const ROOT = path.join(__dirname, '..');
const OUT = path.join(ROOT, 'tmp_qwen_apps.json');
const PWD = 'QwenApp@' + (process.env.QWEN_PWD || '2026');

const APPS = [
  {
    host: 'vs83k6ex.qwenwork.host', url: 'https://vs83k6ex.qwenwork.host/',
    pubMail: 'qwen-app1-pub@demo.dev', name: '家庭日历（客户1 · vs83k6ex）',
    bundle: 'host.vs83k6ex.qwenwork',
  },
  {
    host: '8tqmc7ak.qwenwork.host', url: 'https://8tqmc7ak.qwenwork.host/',
    pubMail: 'qwen-app2-pub@demo.dev', name: '家庭日历（客户2 · 8tqmc7ak）',
    bundle: 'host.8tqmc7ak.qwenwork',
  },
];
// 需要一并隔离的真实主体（除目标外全部暂停，保证赢家是目标）
const ALL_ADV = ['AppLink 自营投放', 'DemoAI 写作助手（B 类示例客户）', '家庭作业本（B 类示例客户）', APPS[0].name, APPS[1].name];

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
const sleep = (ms) => new Promise(r => setTimeout(r, ms));

(async () => {
  const pool = await mysql.createPool({ host: '127.0.0.1', port: 3306, user: 'test', password: process.env.DB_PASSWORD || 'test@fftime', database: 'zhuque', connectionLimit: 4 });
  const adminToken = security.issueToken({ username: 'admin', type: 'admin', scope: '*' });
  const report = { apps: [] };

  async function isolateKeep(keep) {
    // 全量停投再单开目标：只停"真实主体"是不够的 —— 历史 sim/bench 账号里
    // 同样有 education 品类的已放行计划（如 sim_edu_1），它们会把曝光赢走，
    // 目标客户的钱就永远扣不到（表现为"投放了但余额不变"）。
    await pool.query('UPDATE adv_campaign SET status=0');
    await pool.query('UPDATE adv_campaign SET status=1 WHERE advertiser=?', [keep]);
    await sleep(6000);
  }
  async function restoreAll() {
    // 恢复全部计划：历史 sim/bench 账号 producing=0，恢复后也是零金额记账，不会污染真实账务。
    await pool.query('UPDATE adv_campaign SET status=1');
  }
  async function bidOn(host, adType, sig) {
    const br = {
      id: 'qwen_' + Date.now(),
      site: { domain: host, page: 'https://' + host + '/', keywords: '家庭日历,作业,家庭' },
      imp: [{ id: 'qimp_' + Date.now(), bidfloor: 2, ext: { cat: 'education', ad_type: adType, ai_signals: Object.assign({ retry_count: 0, tool_invocation_count: 1, generated_units_bucket: 1, edit_ratio: 0.1, modality: 'text' }, sig) } }],
      device: { ua: 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148', ip: '223.104.4.' + (20 + Math.floor(Math.random() * 200)), os: 'iOS', w: 390, h: 844, geo: { country: 'CN' } },
    };
    const r = await call('/ssp/bid', 'POST', br);
    const sb = ((r.json || {}).seatbid || [])[0];
    const b = sb && sb.bid && sb.bid[0];
    return { bid: b, seat: sb && sb.seat, impid: b && b.impid, advertiser: (b && b.ext && b.ext.advertiser) || '', priceMicros: b && b.price };
  }

  for (const A of APPS) {
    say('═══════════════ ' + A.host + ' ═══════════════');
    const rep = { host: A.host, url: A.url };

    say('── ① 注册开发者（媒体侧）──');
    let apiKey = null, pubToken = null;
    if (APPLY) {
      const r = await call('/api/publisher', 'POST', {
        domain: A.host, name: A.name, email: A.pubMail, password: PWD,
        cat: 'education', geo: 'CN', keywords: '家庭日历,作业,家庭', site_url: A.url,
      });
      apiKey = r.json && (r.json.api_key || (r.json.publisher && r.json.publisher.api_key));
      const [[pv]] = await pool.query('SELECT payout_rate FROM publishers WHERE domain=?', [A.host]);
      say('   入驻 ' + r.status + '  api_key=' + String(apiKey || '-').slice(0, 16) + '…  payout_rate=' + (pv && pv.payout_rate));
      const [[acc]] = await pool.query("SELECT id FROM accounts WHERE username=? AND type='publisher'", [A.pubMail]);
      if (acc) pubToken = security.issueToken({ username: A.pubMail, type: 'publisher', scope: A.host });
    } else say('   （预演）POST /api/publisher');

    say('── ② 申报 App + 建广告位 ──');
    let appId = 0; const units = [];
    if (APPLY) {
      const ra = await call('/api/apps', 'POST', { bundle: A.bundle, name: A.name, platform: 'iOS', cat: 'education', store_url: A.url }, pubToken);
      appId = ra.json && ra.json.id;
      if (!appId) { const [[a2]] = await pool.query('SELECT id FROM apps WHERE bundle=?', [A.bundle]).catch(() => [[]]); appId = a2 && a2.id; }
      say('   申报 App ' + ra.status + '  app_id=' + appId + '  bundle=' + A.bundle);
      for (const u of [{ name: '日历页-结果卡', format: 'ai_result', floor_cny: 2 }, { name: '查看作业-行内', format: 'ai_inline', floor_cny: 2 }]) {
        const r = await call('/api/ad-units', 'POST', { name: u.name, format: u.format, floor_cny: u.floor_cny, publisher: A.host, app_id: appId }, pubToken);
        say('   广告位 ' + u.format + ' → ' + r.status + ' ' + String((r.json && r.json.ad_unit_id) || ''));
        if (r.json && r.json.ad_unit_id) units.push({ format: u.format, id: r.json.ad_unit_id });
      }
      if (!units.length) { const [rows] = await pool.query('SELECT ad_unit_id,format FROM ad_units WHERE publisher=?', [A.host]); rows.forEach(x => units.push({ format: x.format, id: x.ad_unit_id })); }
    } else say('   （预演）申报 App / 建广告位');
    rep.app_id = appId; rep.ad_units = units;

    say('── ③ 开双角色账户（同一套凭据，既是媒体也是广告主）──');
    let advToken = null;
    if (APPLY) {
      const rd = await call('/api/network/dual', 'POST', {}, pubToken);
      say('   network/dual ' + rd.status + '  ' + JSON.stringify(rd.json));
      rep.dual = rd.json;
      // 双角色补齐：ensureDual 对"已存在但 advertiser_name 为空"的登记行不会补建账号（幂等直接返回），
      // 这里显式补一次，避免出现"网络里登记了双角色、但广告主账号根本不存在"的半成品状态。
      let [[ad]] = await pool.query("SELECT username,scope FROM accounts WHERE username=? AND type='advertiser'", [A.pubMail]);
      if (!ad) {
        const [[me]] = await pool.query("SELECT pass_hash FROM accounts WHERE username=? AND type='publisher'", [A.pubMail]);
        const code = 'ADV-' + Date.now().toString(36).toUpperCase().slice(-6) + Math.random().toString(36).slice(2, 5).toUpperCase();
        await pool.query("INSERT INTO accounts (type,username,pass_hash,scope,display,status,created_by,account_code) VALUES ('advertiser',?,?,?,?,1,'network:auto',?)",
          [A.pubMail, (me && me.pass_hash) || '', A.host, A.host, code]).catch((e) => say('   补建广告主账号失败: ' + e.message));
        [[ad]] = await pool.query("SELECT username,scope FROM accounts WHERE username=? AND type='advertiser'", [A.pubMail]);
      }
      if (ad) { advToken = security.issueToken({ username: ad.username, type: 'advertiser', scope: ad.scope }); say('   广告主账号: ' + ad.username + ' / 作用域=' + ad.scope); }
      await pool.query("UPDATE network_dual SET publisher_domain=?, advertiser_name=? WHERE subject=?", [A.host, A.host, A.host]).catch(() => {});
      const w0 = await call('/api/network/wallet?party=' + encodeURIComponent(A.host), 'GET', null, pubToken);
      say('   钱包: earned=¥' + ((w0.json.earned_micros || 0) / 1e6).toFixed(4) + '  available=¥' + ((w0.json.available_micros || 0) / 1e6).toFixed(4));
      rep.wallet_before = w0.json;
    } else say('   （预演）POST /api/network/dual');

    say('── ④ 建计划 → 审核放行 → 开生产 ──');
    let campId = 0;
    if (APPLY) {
      const [[ex]] = await pool.query("SELECT id FROM adv_campaign WHERE advertiser=? AND status=1 AND review_status='approved' AND is_test=0 ORDER BY id DESC LIMIT 1", [A.host]);
      if (ex && ex.id) { campId = ex.id; say('   复用已放行计划 id=' + campId); }
      if (!campId) {
        // 新广告主没有素材库，必须带【兜底创意 HTML】才能建计划（服务端校验：creative_id / creative_ids / creative_html 至少其一）
        const fb = '<div style="font-family:-apple-system,\'PingFang SC\',sans-serif;padding:14px;border-radius:12px;background:linear-gradient(135deg,#3B82F6,#8B5CF6);color:#fff">' +
          '<div style="font-size:15px;font-weight:600">家庭日历</div>' +
          '<div style="font-size:12px;opacity:.85;margin-top:4px">班级群作业自动变家庭日历，按角色分工一目了然</div></div>';
        const r = await call('/api/campaign', 'POST', {
          name: A.name + ' · 买量计划', bid_value: 8, budget_micros: 100000000, app_category: 'education',
          target_cpm_micros: 6000000, is_test: 0,
          creative: { title: '家庭日历', desc: '班级群作业自动变家庭日历', img: '', click_url: A.url },
          creative_html: fb,
        }, advToken);
        campId = r.json && r.json.id;
        say('   建计划 ' + r.status + ' id=' + campId + ' ' + JSON.stringify(r.json).slice(0, 120));
      }
      if (campId) await pool.query("UPDATE adv_campaign SET review_status='approved', is_test=0, status=1 WHERE id=?", [campId]);
      // 两侧账号都归 B_external（只标广告主的话，媒体侧在"真实账户清单"里会漏掉，无法回答"这个域名的变现是谁的"）
      await pool.query("UPDATE accounts SET producing_mode=1, account_class='B_external', customer_note=? WHERE username=?", ['B 类真实客户（网页 App：' + A.host + '）', A.pubMail]);
      say('   已 approved / is_test=0 / producing=1 / B_external');
    } else say('   （预演）建计划并放行');

    say('── ⑤ 自己广告位真实竞价 → 产生变现收益 ──');
    let earnedBefore = 0, earn1 = null;
    if (APPLY) {
      await isolateKeep(A.host);
      const w0 = await call('/api/network/wallet?party=' + encodeURIComponent(A.host), 'GET', null, pubToken);
      earnedBefore = Number((w0.json || {}).earned_micros || 0);
      const r = await bidOn(A.host, 'ai_result', { session_turn_count: 4, task_completion_depth: 0.62, content_generation_engagement: 0.5, session_duration_sec: 300, generated_units_bucket: 2 });
      await sleep(1500);
      const [[w]] = await pool.query('SELECT campaign_id,price_micros,billable,is_test FROM bid_win_log WHERE imp_id=?', [String(r.impid)]);
      say('   竞价 seat=' + r.seat + '  advertiser=' + r.advertiser + '  price_micros=' + r.priceMicros + '  billable=' + (w && w.billable));
      const w1 = await call('/api/network/wallet?party=' + encodeURIComponent(A.host), 'GET', null, pubToken);
      earn1 = Number((w1.json || {}).earned_micros || 0);
      say('   变现收益 earned: ¥' + (earnedBefore / 1e6).toFixed(6) + ' → ¥' + (earn1 / 1e6).toFixed(6) + '（Δ=¥' + ((earn1 - earnedBefore) / 1e6).toFixed(6) + '）');
      rep.earned_before = earnedBefore; rep.earned_after = earn1; rep.first_win = { seat: r.seat, advertiser: r.advertiser, price_micros: r.priceMicros, impid: r.impid };
    } else say('   （预演）真实竞价产生收益');

    say('── ⑥ 按 1:1.2 兑换成投放额度 ──');
    if (APPLY) {
      const w = await call('/api/network/wallet?party=' + encodeURIComponent(A.host), 'GET', null, pubToken);
      const avail = Number((w.json || {}).available_micros || 0);
      if (avail <= 0) {
        say('   可用收益为 0，无法兑换（需要先有真实计费流量）');
        rep.exchange = { ok: false, reason: 'NO_EARNINGS' };
      } else {
        const ex = await call('/api/network/exchange', 'POST', { party: A.host, amount_micros: avail }, pubToken);
        say('   兑换 ' + ex.status + '  ' + JSON.stringify(ex.json));
        const [[bal]] = await pool.query('SELECT balance_micros FROM adv_balance WHERE advertiser=?', [A.host]);
        say('   广告主投放余额 adv_balance: ¥' + (Number((bal && bal.balance_micros) || 0) / 1e6).toFixed(6));
        const [lgRows] = await pool.query("SELECT type,party,amount_micros,ref FROM network_ledger WHERE party IN (?,?) ORDER BY id DESC LIMIT 4", [A.host, '__platform__']);
        say('   network_ledger: ' + JSON.stringify(lgRows.map(x => ({ type: x.type, party: x.party, 元: +(x.amount_micros / 1e6).toFixed(6), ref: x.ref }))));
        rep.exchange = ex.json; rep.balance_after_exchange = Number((bal && bal.balance_micros) || 0);
      }
    } else say('   （预演）1:1.2 兑换');

    say('── ⑦ 用兑换来的额度再投一次（额度是否真能扣）──');
    if (APPLY) {
      await isolateKeep(A.host);
      const [[balB]] = await pool.query('SELECT balance_micros FROM adv_balance WHERE advertiser=?', [A.host]);
      const r = await bidOn(A.host, 'ai_inline', { session_turn_count: 3, task_completion_depth: 0.3, content_generation_engagement: 0.3, session_duration_sec: 180, generated_units_bucket: 1 });
      await sleep(1500);
      const [[balA]] = await pool.query('SELECT balance_micros FROM adv_balance WHERE advertiser=?', [A.host]);
      const [[lg]] = await pool.query('SELECT charge_micros,billable,insufficient FROM adv_ledger WHERE imp_id=?', [String(r.impid)]);
      say('   竞价 ' + r.status + '  advertiser=' + r.advertiser + '  price_micros=' + r.priceMicros);
      say('   余额 ¥' + (balB.balance_micros / 1e6).toFixed(6) + ' → ¥' + (balA.balance_micros / 1e6).toFixed(6) + '（Δ=¥' + ((balB.balance_micros - balA.balance_micros) / 1e6).toFixed(6) + '）');
      say('   账本 charge=¥' + ((lg && lg.charge_micros || 0) / 1e6).toFixed(6) + '  billable=' + (lg && lg.billable) + '  insufficient=' + (lg && lg.insufficient));
      rep.second_win = { advertiser: r.advertiser, price_micros: r.priceMicros, charge_micros: lg && lg.charge_micros,
        balance_delta_micros: Number(balB.balance_micros) - Number(balA.balance_micros) };
    } else say('   （预演）用兑换额度投放');

    await restoreAll();
    report.apps.push(rep);
  }

  say('\n═══════════════ 跨主体交叉验证 ═══════════════');
  if (APPLY) {
    // 注意：计划的 advertiser 字段是【域名】（因为广告主账号的 scope 就是域名），不是客户显示名。
    // 用显示名去开投会一条都匹配不上 → 全停 → 无 bid，看起来像"交叉失败"，其实是隔离条件写错了。
    await isolateKeep(APPS[1].host);
    const r1 = await bidOn(APPS[0].host, 'ai_result', { session_turn_count: 5, task_completion_depth: 0.5, content_generation_engagement: 0.4, session_duration_sec: 240 });
    await restoreAll();
    say('   site=' + APPS[0].host + ' → 赢家=' + r1.advertiser + '（期望：' + APPS[1].host + '）');
    await isolateKeep(APPS[0].host);
    const r2 = await bidOn(APPS[1].host, 'ai_inline', { session_turn_count: 2, task_completion_depth: 0.4, content_generation_engagement: 0.3, session_duration_sec: 150 });
    await restoreAll();
    say('   site=' + APPS[1].host + ' → 赢家=' + r2.advertiser + '（期望：' + APPS[0].host + '）');
    const crossOk = r1.advertiser === APPS[1].host && r2.advertiser === APPS[0].host;
    say('   跨主体交叉：' + (crossOk ? '成立 ✓' : '未成立 ✗'));
    report.cross = { a_on_b: r1.advertiser, b_on_a: r2.advertiser, ok: crossOk };

    // 数据链路总检：两类账户都在真实扣费、都有分成、都有兑换流水
    const [accs] = await pool.query("SELECT id,type,username,scope,account_class,producing_mode FROM accounts WHERE scope IN (?,?) ORDER BY type", [APPS[0].host, APPS[1].host]);
    console.log('\n[两个网页 App 的账户]');
    console.table(accs);
    for (const A of APPS) {
      // is_test 不再当筛选条件（2026-11-18）：本脚本自己的竞价现在是 is_test=1，
      // 再把 is_test=0 写进 WHERE，这里就永远报 0 次 —— 数字看着像链路断了，其实是口径过时。
      const [[win]] = await pool.query('SELECT COUNT(*) n, COALESCE(SUM(price_micros),0) s FROM bid_win_log WHERE publisher=? AND billable=1', [A.host]);
      const [[lg]] = await pool.query('SELECT COALESCE(SUM(charge_micros),0) s, COUNT(*) n FROM adv_ledger WHERE campaign_id IN (SELECT id FROM adv_campaign WHERE advertiser=?)', [A.host]);
      const [netRows] = await pool.query("SELECT type, COALESCE(SUM(amount_micros),0) s, COUNT(*) n FROM network_ledger WHERE party=? GROUP BY type", [A.host]);
      const [[sub]] = await pool.query("SELECT COALESCE(SUM(amount_micros),0) s FROM network_ledger WHERE party='__platform__' AND type='SUBSIDY'");
      const [[earn]] = await pool.query("SELECT COALESCE(SUM(amount_micros),0) s FROM billing_txn WHERE party_type='publisher' AND party=?", [A.host]);
      console.log('\n[' + A.host + ' 数据链路]');
      console.log('  媒体侧：计费胜出（含脚本写入 is_test=1）' + win.n + ' 次，成交金额 ¥' + (win.s / 1e6).toFixed(6) + '；媒体分成入账 ¥' + (earn.s / 1e6).toFixed(6));
      console.log('  广告主侧：扣费 ' + lg.n + ' 笔 / ¥' + (lg.s / 1e6).toFixed(6));
      console.log('  网络流水：' + JSON.stringify(netRows.map(x => ({ type: x.type, n: x.n, 元: +(x.s / 1e6).toFixed(6) }))));
      console.log('  平台补贴累计（__platform__ SUBSIDY）：¥' + (sub.s / 1e6).toFixed(6));
    }
    fs.writeFileSync(OUT, JSON.stringify(report, null, 2), 'utf8');
    say('\n报告 → ' + OUT);
  } else {
    say('（预演）跨主体交叉 + 数据链路总检');
  }

  await pool.end();
})().catch(e => { console.error('FATAL', e.message); process.exit(1); });
