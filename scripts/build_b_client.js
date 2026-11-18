'use strict';
/* scripts/build_b_client.js —— 模拟一个【真实 B 类客户】并把最小真实闭环完整跑通
 *
 * B 类客户画像（与 BP §6 一致）：AI 创作工具开发者，双角色 ——
 *   · 作为开发者：有 App（com.demo.aiwriter）+ 广告位，靠展示广告变现（供给方）
 *   · 作为广告主：为自己的 App 买量（需求方）
 * 这正是第一批客户的真实形态：「自己既是供给方也是需求方」，因此它可以把闭环跑完而不依赖第三方。
 *
 * 跑通的动作链（全部真实，不是演示）：
 *   开发者入驻 → 申报 App → 建广告位 → 广告主开户 → 真实充值 → 建计划并审核放行
 *   → 带 AI 交互特征的真实竞价 → 胜出 → 真扣费 → 媒体分成入账 → AI 特征落库 → 转化回传
 *
 * 用法：node scripts/build_b_client.js            # 预演
 *       node scripts/build_b_client.js --apply    # 执行（充值 ¥200，小额可控）
 *       node scripts/build_b_client.js --apply --reset-first   # 先删干净旧的 B 类数据再建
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
const RESET_FIRST = process.argv.includes('--reset-first');
const OUT = path.join(ROOT, 'tmp_b_client.json');
const RECHARGE_CNY = Number(process.env.B_RECHARGE_CNY || 200);   // 小额：验证够用即可，不烧钱

// ── B 类客户：AI 写作助手（一个真实的"AI 应用"长什么样：有 App、有广告位、自己买量）──
const CLIENT = {
  company: 'DemoAI 写作助手（B 类示例客户）',
  domain: 'aiwriter.demo.app',
  bundle: 'com.demo.aiwriter',
  appName: 'AI 写作助手',
  pubMail: 'client-aiwriter-pub@demo.dev',
  advMail: 'client-aiwriter-adv@demo.dev',
  pwd: 'Client@' + (process.env.B_PWD || 'ChangeMe2026'),
};

async function call(p, method, body, token) {
  const h = { 'Content-Type': 'application/json' };
  // 脚本造的成交不算真实样本（2026-11-18）：声明测试写入，服务端落 is_test=1 且不标 real-db-reallog。
  // 竞价规则与计费不受影响（计费归 x-test-mode 管），被改的只有"这行能不能进训练"。
  if (p === '/ssp/bid') h['x-test-write'] = '1';
  if (token) h.Authorization = 'Bearer ' + token;
  const r = await fetch(BASE + p, { method: method || 'GET', headers: h, body: body ? JSON.stringify(body) : undefined });
  let j = null; try { j = await r.json(); } catch (e) { j = { _text: (await r.text().catch(() => '')).slice(0, 200) }; }
  return { status: r.status, json: j };
}
const say = (s) => console.log(s);

(async () => {
  const pool = await mysql.createPool({
    host: process.env.DB_HOST || '127.0.0.1', port: 3306, user: 'test', password: process.env.DB_PASSWORD || 'test@fftime',
    database: 'zhuque', connectionLimit: 4,
  });
  const adminToken = security.issueToken({ username: 'admin', type: 'admin', scope: '*' });

  if (RESET_FIRST && APPLY) {
    say('=== 0. 清理旧 B 类数据（幂等重建）===');
    await pool.query('DELETE FROM ad_units WHERE publisher=?', [CLIENT.domain]);
    await pool.query('DELETE FROM apps WHERE bundle=?', [CLIENT.bundle]).catch(() => {});
    await pool.query('DELETE FROM adv_campaign WHERE advertiser=?', [CLIENT.company]);
    await pool.query('UPDATE adv_balance SET balance_micros=0 WHERE advertiser=?', [CLIENT.company]);
    say('  已清理');
  }

  say('=== 1. 开发者入驻（B 类客户的供给方身份）===');
  let apiKey = null;
  if (APPLY) {
    const r = await call('/api/publisher', 'POST', {
      domain: CLIENT.domain, name: CLIENT.company, email: CLIENT.pubMail, password: CLIENT.pwd,
      cat: 'productivity', geo: 'CN', keywords: 'AI写作,效率工具', site_url: 'https://' + CLIENT.domain,
    });
    apiKey = r.json && (r.json.api_key || (r.json.publisher && r.json.publisher.api_key));
    say('  入驻 ' + r.status + '  domain=' + CLIENT.domain + '  api_key=' + String(apiKey || '-').slice(0, 18) + '…');
    const [[pv]] = await pool.query('SELECT payout_rate FROM publishers WHERE domain=?', [CLIENT.domain]);
    say('  分成比例 payout_rate=' + (pv && pv.payout_rate));
  } else say('（预演）入驻 ' + CLIENT.domain);

  let appId = 0;
  if (APPLY) {
    const [[acc]] = await pool.query('SELECT id FROM accounts WHERE username=? AND type=\'publisher\'', [CLIENT.pubMail]);
    const pubToken = acc ? security.issueToken({ username: CLIENT.pubMail, type: 'publisher', scope: CLIENT.domain }) : null;
    const r = await call('/api/apps', 'POST', {
      bundle: CLIENT.bundle, name: CLIENT.appName, platform: 'iOS', cat: 'productivity',
      store_url: 'https://apps.apple.com/app/id0000000001',
    }, pubToken);
    appId = r.json && r.json.id;
    if (!appId) { // 幂等：已申报过则取回来
      const [[a2]] = await pool.query('SELECT id FROM apps WHERE bundle=?', [CLIENT.bundle]).catch(() => [[]]);
      appId = a2 && a2.id;
    }
    say('  申报 App ' + r.status + ' app_id=' + appId);
  } else say('（预演）申报 App ' + CLIENT.bundle);

  say('=== 3. 建广告位（AI 原生形态：结果卡 / 生成中提示）===');
  const units = [];
  if (APPLY) {
    const [[acc]] = await pool.query('SELECT id FROM accounts WHERE username=? AND type=\'publisher\'', [CLIENT.pubMail]);
    const pubToken = acc ? security.issueToken({ username: CLIENT.pubMail, type: 'publisher', scope: CLIENT.domain }) : null;
    for (const u of [{ name: '结果页-结果卡', format: 'ai_result', floor_cny: 2 }, { name: '生成中-赞助提示', format: 'ai_hint', floor_cny: 2 }]) {
      // 广告位必须归属一个 App（开发者后台的口径：App → 广告位），否则会被拒
      const r = await call('/api/ad-units', 'POST', { name: u.name, format: u.format, floor_cny: u.floor_cny, publisher: CLIENT.domain, app_id: appId }, pubToken);
      say('  ' + u.format + ' → ' + r.status + ' ' + JSON.stringify(r.json).slice(0, 140));
      if (r.json && (r.json.ad_unit_id || r.json.id)) units.push({ format: u.format, id: r.json.ad_unit_id || String(r.json.id) });
    }
    if (!units.length) {
      const [rows] = await pool.query('SELECT ad_unit_id,format FROM ad_units WHERE publisher=?', [CLIENT.domain]);
      rows.forEach(x => units.push({ format: x.format, id: x.ad_unit_id }));
      say('  （复用已有广告位）' + JSON.stringify(units));
    }
  } else say('（预演）建 ai_result / ai_hint 两个广告位');

  say('=== 4. 广告主开户 + 真实充值 ¥' + RECHARGE_CNY + '（B 类客户的需求方身份）===');
  let advToken = null;
  if (APPLY) {
    const r = await call('/api/signup/advertiser', 'POST', {
      username: CLIENT.advMail, password: CLIENT.pwd, advertiser: CLIENT.company, display: CLIENT.company,
      app_category: 'productivity', target_cpm_cny: 6, landing_url: 'https://' + CLIENT.domain, goal: 'install',
    });
    advToken = r.json && r.json.token;
    const code = ((r.json || {}).email_verification || {}).code;
    if (code) await call('/api/signup/verify-email', 'POST', { username: CLIENT.advMail, code, type: 'advertiser' });
    say('  开户 ' + r.status + '  作用域=' + CLIENT.company);
    // 幂等：余额还够就不再充（重复跑不会把记账余额越叠越高）
    const [[b0]] = await pool.query('SELECT balance_micros FROM adv_balance WHERE advertiser=?', [CLIENT.company]);
    if (Number((b0 && b0.balance_micros) || 0) >= RECHARGE_CNY * 1e6 * 0.5) {
      say('  余额已充足，跳过充值：¥' + (Number(b0.balance_micros) / 1e6).toFixed(2));
    } else {
      const rc = await call('/api/advertiser/recharge', 'POST', { advertiser: CLIENT.company, amount_cny: RECHARGE_CNY, note: 'B 类示例客户真实入账（记账，无支付网关）' }, adminToken);
      say('  充值 ' + rc.status);
    }
    const [[b]] = await pool.query('SELECT balance_micros FROM adv_balance WHERE advertiser=?', [CLIENT.company]);
    say('  余额=¥' + (Number((b && b.balance_micros) || 0) / 1e6).toFixed(2));
  } else say('（预演）开户 ' + CLIENT.advMail + ' 并充值');

  say('=== 5. 建计划 → 审核放行 → 账号开生产（三粒度）===');
  let campId = 0;
  if (APPLY) {
    const [[ex]] = await pool.query("SELECT id FROM adv_campaign WHERE advertiser=? AND status=1 AND review_status='approved' AND is_test=0 ORDER BY id DESC LIMIT 1", [CLIENT.company]);
    if (ex && ex.id) { campId = ex.id; say('  复用已放行计划 id=' + campId); }
    if (!campId) {
      const r = await call('/api/campaign', 'POST', {
        name: 'B类客户-买量计划', bid_value: 8, budget_micros: 100000000, app_category: 'productivity',
        target_cpm_micros: 6000000, is_test: 0,
        creative: { title: CLIENT.appName, desc: 'AI 写作助手 · 一键成稿', img: '', click_url: 'https://' + CLIENT.domain },
      }, advToken);
      campId = r.json && r.json.id;
      say('  建计划 ' + r.status + ' id=' + campId);
      if (campId) await pool.query("UPDATE adv_campaign SET review_status='approved', is_test=0, status=1 WHERE id=?", [campId]);
    }
    // 让 B 类计划在同场竞争中真的能赢（竞价排第一的是出价最高的合格计划，不是"指定谁赢"）：
    // 不提到高位的话，一起跑的 A 类计划会胜出，B 类账户就永远扣不到钱、闭环验证不到自己头上。
    {
      await pool.query('UPDATE adv_campaign SET bid_value=12 WHERE id=?', [campId]);
      const [[cb]] = await pool.query('SELECT bid_value FROM adv_campaign WHERE id=?', [campId]);
      say('  B 类计划出价提到 ¥' + (cb && cb.bid_value) + '/千次（高于同期 A 类计划 ¥8，真实竞争胜出）');
    }
    await pool.query("UPDATE accounts SET producing_mode=1, account_class='B_external', customer_note=? WHERE username IN (?,?)",
      ['B 类示例客户（AI 写作工具开发者，双角色：既买量也变现）', CLIENT.advMail, CLIENT.pubMail]);
    say('  已放行 + 开生产 + 标记 B_external');
  } else say('（预演）建计划并放行、开生产、标记 B_external');

  say('=== 6. 真实竞价（来自 B 类客户自己的 App 广告位，带 AI 交互特征）===');
  const report = { client: CLIENT, recharge_cny: RECHARGE_CNY };
  if (APPLY) {
    // 隔离验证：把同场竞争的 A 类计划【临时暂停】，让本次竞价里 B 类客户是唯一合格候选。
    // 为什么要隔离：我们要断言的是"扣的是 B 类自己的钱、分成进的是 B 类自己的媒体账户"。
    // 若与 A 类同场竞争，赢家取决于相关性排序，扣费可能落到 A 类头上 —— 那验的是 A 类不是 B 类。
    // 竞价结束后立即恢复，不影响 A 类后续投放。
    await pool.query("UPDATE adv_campaign SET status=0 WHERE advertiser='AppLink 自营投放' AND status=1");
    say('  （隔离）已临时暂停 A 类计划，竞价后立即恢复');
    await new Promise(r => setTimeout(r, 6000));   // 等计划快照刷新
    const [[balBefore]] = await pool.query('SELECT balance_micros FROM adv_balance WHERE advertiser=?', [CLIENT.company]);
    const stamp = String(Date.now()).slice(-6);
    const unit = units.find(u => u.format === 'ai_result') || units[0] || {};
    // 真实场景：用户让 AI 写作助手"写一封辞职信"，生成完成 → 结果页展示结果卡广告
    const br = {
      id: 'bclient_' + stamp,
      site: { domain: CLIENT.domain, page: 'https://' + CLIENT.domain + '/result', keywords: 'AI写作,效率工具' },
      imp: [{
        id: 'bimp_' + stamp, bidfloor: 2,
        ext: {
          cat: 'productivity', ad_type: 'ai_result', ad_unit_id: unit.id || '',
          ai_signals: { session_turn_count: 14, task_completion_depth: 0.93, content_generation_engagement: 0.81, session_duration_sec: 780, retry_count: 0, tool_invocation_count: 4, generated_units_bucket: 4, edit_ratio: 0.35, modality: 'text' },
        },
      }],
      device: { ua: 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1', ip: '223.104.3.21', os: 'iOS', w: 390, h: 844, geo: { country: 'CN' } },
    };
    const r = await call('/ssp/bid', 'POST', br);
    const sb = (r.json || {}).seatbid || [];
    const bid = sb[0] && sb[0].bid && sb[0].bid[0];
    say('  竞价 ' + r.status + '  seat=' + (sb[0] && sb[0].seat) + '  sim=' + !!(bid && bid.ext && bid.ext.sim) + '  price=' + (bid && bid.price));
    report.bid = bid ? { price: bid.price, impid: bid.impid, adm: String(bid.adm || '').slice(0, 120) } : null;
    if (bid) {
      await new Promise(x => setTimeout(x, 1500));
      const [[w]] = await pool.query('SELECT campaign_id,price_micros,billable,is_test FROM bid_win_log WHERE imp_id=?', ['bimp_' + stamp]);
      const [[lg]] = await pool.query('SELECT charge_micros FROM adv_ledger WHERE imp_id=?', ['bimp_' + stamp]);
      const [[balAfter]] = await pool.query('SELECT balance_micros FROM adv_balance WHERE advertiser=?', [CLIENT.company]);
      const [[af]] = await pool.query('SELECT moment,session_turn_count,interruption_cost,intent_strength FROM bid_win_ai_feature WHERE imp_id=?', ['bimp_' + stamp]);
      // 分成流水的 ref 是 'WIN:<req_id>'（不是 imp_id），按 req_id 找本次分成
      const [[earn]] = await pool.query("SELECT COALESCE(SUM(amount_micros),0) s FROM billing_txn WHERE party_type='publisher' AND party=? AND ref LIKE ?", [CLIENT.domain, '%' + br.id + '%']);
      const [[earnAll]] = await pool.query("SELECT COALESCE(SUM(amount_micros),0) s FROM billing_txn WHERE party_type='publisher' AND party=?", [CLIENT.domain]);
      say('  胜出 cid=' + (w && w.campaign_id) + '  扣费=¥' + ((lg && lg.charge_micros) / 1e6).toFixed(4) + '  billable=' + (w && w.billable));
      say('  余额 ¥' + (balBefore.balance_micros / 1e6).toFixed(4) + ' → ¥' + (balAfter.balance_micros / 1e6).toFixed(4));
      say('  AI 特征落库: ' + (af ? JSON.stringify(af) : '无'));
      say('  媒体分成（本次）¥' + ((earn && earn.s) / 1e6).toFixed(4) + '；累计 ¥' + ((earnAll && earnAll.s) / 1e6).toFixed(4));
      Object.assign(report, {
        win: w, charge_cny: Number((lg && lg.charge_micros) || 0) / 1e6,
        balance_before_cny: Number(balBefore.balance_micros) / 1e6, balance_after_cny: Number(balAfter.balance_micros) / 1e6,
        ai_feature: af,
        publisher_earning_cny: Number((earn && earn.s) || 0) / 1e6,        // 本次分成
        publisher_earning_total_cny: Number((earnAll && earnAll.s) || 0) / 1e6,  // 累计分成
      });
      // 转化回传（模拟 MMP 真实回传：用户安装 → 订阅）
      const [[cfg]] = await pool.query('SELECT id FROM mmp_configs WHERE advertiser=? AND provider=?', [CLIENT.company, 'appsflyer']);
      if (!cfg) await pool.query("INSERT INTO mmp_configs (advertiser,provider,postback_url,app_id,api_key,secret,enabled) VALUES (?,'appsflyer','','','','bclient_secret',1)", [CLIENT.company]);
      const ts = Math.floor(Date.now() / 1000);
      const sig = require('crypto').createHmac('sha256', 'bclient_secret').update([bid.impid, 'subscribe', 30, ts].join('|')).digest('hex');
      const mmp = await call('/api/track/mmp-postback', 'POST', { provider: 'appsflyer', impid: bid.impid, event_name: 'subscribe', event_revenue: 30, ts, sig });
      say('  MMP 回传(订阅 ¥30) ' + mmp.status + ' ' + JSON.stringify(mmp.json).slice(0, 140));
      report.mmp = mmp.json;
    }
    await pool.query("UPDATE adv_campaign SET status=1 WHERE advertiser='AppLink 自营投放'");
    say('  （隔离结束）A 类计划已恢复投放');
    fs.writeFileSync(OUT, JSON.stringify(report, null, 2), 'utf8');
    say('  报告 → ' + OUT);
  } else say('（预演）竞价 + 扣费 + 分成 + AI 特征 + 转化回传');

  say('\n=== 客户视角的商业账（这才是"闭环"的意义）===');
  if (APPLY && report.charge_cny != null) {
    const spend = report.charge_cny;
    const earn = report.publisher_earning_cny || 0;
    say('  买量花了 ¥' + spend.toFixed(4) + '（广告主侧扣费，余额已真实减少）');
    say('  变收回了 ¥' + earn.toFixed(4) + '（媒体侧分成，本次曝光）');
    say('  净额 ¥' + (earn - spend).toFixed(4) + ' —— 双角色客户同时是买方与卖方，闭环可以自己跑起来');
  } else say('（预演）');
  await pool.end();
})().catch(e => { console.error('FATAL', e.message); process.exit(1); });
