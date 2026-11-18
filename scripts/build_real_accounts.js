'use strict';
/* scripts/build_real_accounts.js —— 构建 A/B 两类账户并跑通「最小真实闭环」
 *
 * A 类 = 平台自有真实账户：自己投自己。作用不是赚钱，而是验证账务闭环与数据闭环
 *        （真充值 → 真扣费 → 真分成 → 真对账 → 真训练样本）。
 * B 类 = 外部真实客户：真正意义的客户（AI 创作工具开发者）。产生多方真实数据与订阅续费日志。
 *        本脚本只建「占位模板」并标记 B_external；真实客户到位后用
 *        POST /api/account/class/:id {class:'B_external'} 把已有账户归到 B 类即可。
 *
 * 用法：
 *   node scripts/build_real_accounts.js            # 预演（只读，打印将要做什么）
 *   node scripts/build_real_accounts.js --apply    # 执行（会动生产库：充值/审核/切生产模式）
 *   node scripts/build_real_accounts.js --reset    # 回滚到测试态（平台 test、账号 producing=0、计划 is_test=1）
 */
const fs = require('fs');
const path = require('path');
const mysql = require('mysql2/promise');
process.env.NODE_ENV = process.env.NODE_ENV || 'development';
// ⚠ 必须先加载 .env 再 require('../security')：security 的 ACCOUNT_SECRET / RW_SECRET 由环境变量派生，
//    不加载 .env 的话脚本算出的令牌签名与服务端不一致（表现：所有需要鉴权的接口都 401）。
const _ep = path.join(__dirname, '..', '.env');
if (fs.existsSync(_ep)) {
  for (const line of fs.readFileSync(_ep, 'utf8').split('\n')) {
    const m = line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)\s*$/);
    if (!m || line.trim().startsWith('#') || line.trim() === '') continue;
    if (process.env[m[1]] === undefined) process.env[m[1]] = m[2].replace(/^["']|["']$/g, '');
  }
}
const security = require('../security');

const ROOT = path.join(__dirname, '..');
const BASE = process.env.BASE || 'http://127.0.0.1:8080';
const APPLY = process.argv.includes('--apply');
const RESET = process.argv.includes('--reset');
const STAMP = process.env.STAMP || String(Date.now()).slice(-6);
const OUT = path.join(ROOT, 'tmp_real_accounts.json');

// A 类：平台自有（作用域用固定的名字，重复执行幂等，不会每次新建）
const A_ADV = { username: 'internal-adv@dellai.xyz', password: 'Internal@' + (process.env.A_PWD || 'AppLink2026'), scope: 'AppLink 自营投放' };
const A_PUB = { domain: 'dellai.xyz', email: 'internal-pub@dellai.xyz', password: 'Internal@' + (process.env.A_PWD || 'AppLink2026') };
// B 类：外部客户占位（不充值、不审核 —— 等真实客户）
const B_CLIENTS = [
  { username: 'client-aiwriting@demo.dev', scope: 'AI 写作工具（示例客户）', note: 'B 类占位：等真实客户替换' },
  { username: 'client-ainote@demo.dev', scope: 'AI 笔记工具（示例客户）', note: 'B 类占位：等真实客户替换' },
];
const RECHARGE_CNY = Number(process.env.RECHARGE_CNY || 1000);

async function call(p, method, body, token) {
  const h = { 'Content-Type': 'application/json' };
  // 脚本造的成交不算真实样本（2026-11-18）：声明测试写入，服务端落 is_test=1 且不标 real-db-reallog。
  // 计费/分成照旧（归 x-test-mode 管），改的只是这行会不会进训练。
  if (p === '/ssp/bid') h['x-test-write'] = '1';
  if (token) h.Authorization = 'Bearer ' + token;
  const r = await fetch(BASE + p, { method: method || 'GET', headers: h, body: body ? JSON.stringify(body) : undefined });
  let j = null;
  try { j = await r.json(); } catch (e) { j = { _text: (await r.text().catch(() => '')).slice(0, 200) }; }
  return { status: r.status, json: j };
}
const say = (s) => console.log(s);
async function main() {
  const pool = await mysql.createPool({
    host: process.env.DB_HOST || '127.0.0.1', port: Number(process.env.DB_PORT || 3306),
    user: process.env.DB_USER || 'test', password: process.env.DB_PASSWORD || 'test@fftime',
    database: process.env.DB_NAME || 'zhuque', connectionLimit: 4,
  });

  if (RESET) {
    say('=== 回滚到测试态 ===');
    if (!APPLY) { say('（预演）将执行：platform_mode=test、A/B 账号 producing=0、A 类计划 is_test=1'); await pool.end(); return; }
    await pool.query("UPDATE system_config SET v='test' WHERE k='platform_mode'");
    await pool.query("UPDATE accounts SET producing_mode=0 WHERE account_class IN ('A_internal','B_external')");
    await pool.query("UPDATE adv_campaign SET is_test=1 WHERE advertiser=?", [A_ADV.scope]);
    say('已回滚：platform_mode=test / producing=0 / A 类计划 is_test=1');
    await pool.end(); return;
  }

  say('=== 1. A 类：平台自有广告主（真实注册 + 邮箱验证）===');
  let advToken = null, advCode = null;
  if (APPLY) {
    const r = await call('/api/signup/advertiser', 'POST', {
      username: A_ADV.username, password: A_ADV.password, advertiser: A_ADV.scope, display: A_ADV.scope,
      app_category: 'productivity', target_cpm_cny: 6, landing_url: 'https://dellai.xyz', goal: 'install',
    });
    advToken = r.json && r.json.token; advCode = r.json && r.json.account && r.json.account.account_code;
    say('  注册 ' + r.status + '  账号码=' + advCode + '  邮箱验证=' + (((r.json || {}).email_verification || {}).code || '-'));
    const code = ((r.json || {}).email_verification || {}).code;
    if (code) await call('/api/signup/verify-email', 'POST', { username: A_ADV.username, code, type: 'advertiser' });
  } else { say('（预演）注册 ' + A_ADV.username + ' / 作用域 ' + A_ADV.scope); }

  say('=== 2. A 类：平台自有媒体 ===');
  let pubKey = null;
  if (APPLY) {
    const r = await call('/api/publisher', 'POST', {
      domain: A_PUB.domain, name: 'AppLink 自有媒体', email: A_PUB.email, password: A_PUB.password,
      cat: 'productivity', geo: 'CN', keywords: 'AI工具,效率', site_url: 'https://' + A_PUB.domain,
    });
    pubKey = r.json && r.json.api_key;
    say('  入驻 ' + r.status + '  api_key=' + String(pubKey || '-').slice(0, 20) + '…');
  } else { say('（预演）入驻媒体 ' + A_PUB.domain); }

  say('=== 3. A 类：真实充值 ¥' + RECHARGE_CNY + '（写 adv_recharge + adv_balance，二者缺一不参拍）===');
  if (APPLY) {
    const adminToken = security.issueToken({ username: 'admin', type: 'admin', scope: '*' });
    // payment_ref 是必填的线下凭证号（2026-10 起的资金安全校验）：不传会被 400 拒绝，
    // 于是"充值这一步静默失败 → 余额仍为 0 → 计划建了也投不出去"，且脚本看不出异常。
    // 这里是平台自有账户的记账入账，凭证号显式标注用途，便于日后对账时一眼分辨。
    const r = await call('/api/advertiser/recharge', 'POST', {
      advertiser: A_ADV.scope, amount_cny: RECHARGE_CNY,
      payment_ref: 'INTERNAL-SELF-' + new Date().toISOString().slice(0, 10).replace(/-/g, ''),
      note: 'A 类自有账户记账入账（平台无支付网关，非真实资金）',
    }, adminToken);
    say('  充值 ' + r.status + ' ' + JSON.stringify(r.json).slice(0, 160));
    const [[b]] = await pool.query('SELECT balance_micros FROM adv_balance WHERE advertiser=?', [A_ADV.scope]);
    say('  余额 = ¥' + (Number((b && b.balance_micros) || 0) / 1e6).toFixed(2));
  }

  say('=== 4. A 类：建计划 → 审核通过 → is_test=0（两道闸都必须过）===');
  let campId = 0;
  if (APPLY) {
    // 幂等：已有 approved 的真实计划就不再新建（重复执行不会堆计划）
    const [[ex]] = await pool.query("SELECT id FROM adv_campaign WHERE advertiser=? AND status=1 AND review_status='approved' AND is_test=0 ORDER BY id DESC LIMIT 1", [A_ADV.scope]);
    if (ex && ex.id) { campId = ex.id; say('  复用已审核的真实计划 id=' + campId); }
  }
  if (APPLY && !campId) {
    const r = await call('/api/campaign', 'POST', {
      name: 'A类自营-真实闭环计划-' + STAMP, bid_value: 8, budget_micros: 500000000, app_category: 'productivity',
      target_cpm_micros: 6000000, creative: { title: 'AppLink 自营', desc: '真实闭环验证', img: '', click_url: 'https://dellai.xyz' },
      // 兜底创意 HTML 必填：新广告主没有素材库时，不带这段会被 400 拒（"请在素材库选择创意…"），
      // 于是计划建不出来、第 7 步竞价赢家变成别人的计划，闭环验证等于没验到自营账号。
      creative_html: '<div style="padding:12px;font:14px/1.6 system-ui;color:#e5e7eb">'
        + '<b>AppLink 自营投放</b><br>真实闭环验证素材（记账口径）<br>'
        + '<a href="https://dellai.xyz" style="color:#60a5fa">了解 AppLink</a></div>',
      is_test: 0,
    }, advToken);
    campId = r.json && r.json.id;
    say('  建计划 ' + r.status + ' id=' + campId + ' ' + JSON.stringify(r.json).slice(0, 160));
    if (campId) {
      await pool.query("UPDATE adv_campaign SET review_status='approved', is_test=0, status=1 WHERE id=?", [campId]);
      const [[c]] = await pool.query('SELECT review_status,is_test,status FROM adv_campaign WHERE id=?', [campId]);
      say('  审核=' + c.review_status + ' is_test=' + c.is_test + ' status=' + c.status);
    }
  } else { say('（预演）建 1 个计划并置 approved / is_test=0'); }

  say('=== 5. 账号生产授权 + 平台切 production（三粒度全开）===');
  if (APPLY) {
    await pool.query("UPDATE accounts SET producing_mode=1, account_class='A_internal', customer_note='平台自有账户：验证账务与数据闭环' WHERE username IN (?,?)", [A_ADV.username, A_PUB.email]);
    await pool.query("UPDATE system_config SET v='production' WHERE k='platform_mode'");
    const [[m]] = await pool.query("SELECT v FROM system_config WHERE k='platform_mode'");
    say('  platform_mode=' + m.v + '；A 类账号 producing_mode=1 且标记 A_internal');
  } else { say('（预演）producing=1、platform_mode=production'); }

  say('=== 6. B 类：外部客户占位账户（真实客户到位后改标 B_external 即可）===');
  if (APPLY) {
    for (const c of B_CLIENTS) {
      const r = await call('/api/signup/advertiser', 'POST', {
        username: c.username, password: 'Client@' + (process.env.B_PWD || 'ChangeMe2026'), advertiser: c.scope, display: c.scope,
        app_category: 'productivity', target_cpm_cny: 6, landing_url: 'https://dellai.xyz', goal: 'install',
      });
      await pool.query("UPDATE accounts SET account_class='B_external', customer_note=? WHERE username=? AND type='advertiser'", [c.note, c.username]);
      say('  ' + c.username + ' → ' + r.status + '，已标记 B_external（未充值、未审核：等真实客户）');
    }
  } else { say('（预演）建 ' + B_CLIENTS.length + ' 个 B_external 占位账户'); }

  say('=== 7. 等快照刷新（≤3s）后发一次真实竞价 ===');
  if (APPLY) {
    await new Promise(r => setTimeout(r, 6000));
    const br = {
      id: 'real_' + STAMP,
      site: { domain: A_PUB.domain, page: 'https://' + A_PUB.domain + '/', keywords: 'AI工具,效率' },
      imp: [{ id: 'imp_' + STAMP, bidfloor: 2, ext: { cat: 'productivity', ad_type: 'ai_result', ai_signals: { session_turn_count: 12, task_completion_depth: 0.9, content_generation_engagement: 0.7, modality: 'text' } } }],
      // device.ip 必须给公网 IP：实验室回环地址会被反作弊判 bot（生产正确行为）
      device: { ua: 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1', ip: '223.104.3.10', os: 'iOS', w: 390, h: 844, geo: { country: 'CN' } },
    };
    // 走 /ssp/bid（真实 SSP 链路：写胜出行 → 进程内 notifyInternal 扣费 → 媒体分成），
    // 而不是 /openrtb2/bid：后者只回广告、不落胜出行，随后 /notify 会被孤儿防护判为"无胜出行"而拒绝扣费。
    const r = await call('/ssp/bid', 'POST', br);
    const sb = (r.json || {}).seatbid || [];
    const bid = sb[0] && sb[0].bid && sb[0].bid[0];
    say('  竞价 ' + r.status + '  seat=' + (sb[0] && sb[0].seat) + '  sim=' + !!(bid && bid.ext && bid.ext.sim) +
        '  price=' + (bid && bid.price));
    const report = { stamp: STAMP, bid: bid ? { price: bid.price, impid: bid.impid, sim: !!(bid.ext && bid.ext.sim), crid: bid.crid } : null };
    if (bid) {
      await new Promise(r2 => setTimeout(r2, 1500));   // 等批量日志 flush（200ms 窗口）+ 扣费事务完成
      const [[w]] = await pool.query('SELECT campaign_id,price_micros,billable,is_test FROM bid_win_log WHERE imp_id=?', [String(bid.impid)]);
      const [[bal]] = await pool.query('SELECT balance_micros FROM adv_balance WHERE advertiser=?', [A_ADV.scope]);
      const [[lg]] = await pool.query("SELECT COUNT(*) n, COALESCE(SUM(charge_micros),0) s FROM adv_ledger WHERE imp_id=?", [String(bid.impid)]);
      const [[af]] = await pool.query('SELECT COUNT(*) n FROM bid_win_ai_feature WHERE imp_id=?', [String(bid.impid)]);
      say('  胜出行: cid=' + (w && w.campaign_id) + ' 金额=' + ((w && w.price_micros) / 1e6).toFixed(4) + '元 billable=' + (w && w.billable) + ' is_test=' + (w && w.is_test));
      say('  广告主余额: ¥' + (Number((bal && bal.balance_micros) || 0) / 1e6).toFixed(4) + '（充值 ¥' + RECHARGE_CNY + ' 后应已扣费）');
      say('  账本 adv_ledger: ' + (lg && lg.n) + ' 行 / ¥' + ((lg && lg.s) / 1e6).toFixed(4));
      say('  AI 交互特征落库: ' + (af && af.n) + ' 行（bid_win_ai_feature）');
      Object.assign(report, { win: w, balance_cny: Number((bal && bal.balance_micros) || 0) / 1e6, ledger: lg, ai_feature: af && af.n });
    }
    const ar = await call('/api/accounts/real', 'GET', null, security.issueToken({ username: 'admin', type: 'admin', scope: '*' }));
    say('  真实账户清单: ' + JSON.stringify((ar.json || {}).by_class));
    report.accounts = (ar.json || {}).items;
    fs.writeFileSync(OUT, JSON.stringify(report, null, 2), 'utf8');
    say('  报告已写入 ' + OUT);
  } else { say('（预演）发一次真实竞价 + /notify 计费 + 校验账本与 AI 特征落库'); }

  say('\n=== 提示 ===');
  say('· sim 座席已于 2026-10-27 整体删除；外部需求方仅 type=http 真实询价（EXTERNAL_DSP_HTTP）');
  say('· 真实客户开户后归类：POST /api/account/class/:id {class:"B_external"}');
  say('· 回滚：node scripts/build_real_accounts.js --reset --apply');
  await pool.end();
}
main().catch(e => { console.error('FATAL', e.message); process.exit(1); });
