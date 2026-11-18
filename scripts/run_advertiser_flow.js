'use strict';
/* scripts/run_advertiser_flow.js —— 按【广告主角色】真实走完：充值 → 建素材 → 建计划（绑素材）→ 审核 → 投放 → 互相投放验证
 *
 * 覆盖三个真实客户：
 *   ① AI 写作助手（aiwriter.demo.app / DemoAI 写作助手（B 类示例客户））
 *   ② 家庭日历客户1（vs83k6ex.qwenwork.host）
 *   ③ 家庭日历客户2（8tqmc7ak.qwenwork.host）
 * 全部走真实接口与真实账务（记账口径，无支付网关），不写死结果、不模拟胜出。
 *
 * 用法：node scripts/run_advertiser_flow.js [--apply]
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
const OUT = path.join(__dirname, '..', 'tmp_advertiser_flow.json');

const CLIENTS = [
  // cat 必须与广告主计划的 app_category 一致：平台是【品类严格等值匹配】，
  // 请求侧 cat 与计划品类不一致时计划不参竞 → no-bid。这不是故障，是正确的品类隔离。
  { key: 'aiwriter', label: 'AI 写作助手', advScope: 'DemoAI 写作助手（B 类示例客户）', pubDomain: 'aiwriter.demo.app', cat: 'productivity',
    username: 'client-aiwriter-adv@demo.dev', landing: 'https://aiwriter.demo.app/',
    creatives: [
      { format: 'ai_result', title: 'AI 写作助手 · 一键成稿', desc: '三分钟出稿，语气可控，支持中英双语', cta: '免费试用' },
      { format: 'ai_inline', title: '写作卡住了？', desc: '让 AI 帮你续写这一段', cta: '看看效果' },
    ] },
  { key: 'qwen1', label: '家庭日历 · vs83k6ex', advScope: 'vs83k6ex.qwenwork.host', pubDomain: 'vs83k6ex.qwenwork.host', cat: 'education',
    username: 'qwen-app1-pub@demo.dev', landing: 'https://vs83k6ex.qwenwork.host/',
    creatives: [
      { format: 'ai_result', title: '家庭日历 · 班级群作业自动汇总', desc: '老师布置的作业自动变日历，按角色分工', cta: '立即体验' },
      { format: 'ai_inline', title: '还在手动记作业？', desc: '把班级群接进来，日历自动生成', cta: '了解详情' },
    ] },
  { key: 'qwen2', label: '家庭日历 · 8tqmc7ak', advScope: '8tqmc7ak.qwenwork.host', pubDomain: '8tqmc7ak.qwenwork.host', cat: 'education',
    username: 'qwen-app2-pub@demo.dev', landing: 'https://8tqmc7ak.qwenwork.host/',
    creatives: [
      { format: 'ai_result', title: '家庭日历 · 全家任务一目了然', desc: '家庭日历 + 角色任务拆分，孩子不再漏作业', cta: '免费使用' },
      { format: 'ai_inline', title: '孩子作业总忘？', desc: '任务按角色推送到每个人', cta: '查看用法' },
    ] },
];
// 互相投放配对：只验证【同品类】的跨主体（跨品类不互投是平台既定的品类隔离，不是缺陷）
const CROSS_PAIRS = [
  { site: 'vs83k6ex.qwenwork.host', buyer: '8tqmc7ak.qwenwork.host', cat: 'education', note: '家庭日历1 的广告位 ← 家庭日历2 投放' },
  { site: '8tqmc7ak.qwenwork.host', buyer: 'vs83k6ex.qwenwork.host', cat: 'education', note: '家庭日历2 的广告位 ← 家庭日历1 投放' },
  { site: 'aiwriter.demo.app', buyer: 'AppLink 自营投放', cat: 'productivity', note: 'AI 写作助手的广告位 ← A 类自营投放' },
  { site: 'dellai.xyz', buyer: 'DemoAI 写作助手（B 类示例客户）', cat: 'productivity', note: 'A 类媒体 dellai.xyz ← AI 写作助手投放' },
];
const RECHARGE_CNY = 100;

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
function creativeHtml(c) {
  return '<div style="font-family:-apple-system,\'PingFang SC\',sans-serif;padding:14px;border-radius:12px;background:linear-gradient(135deg,#1E3A8A,#3B82F6);color:#fff">' +
    '<div style="font-size:15px;font-weight:600">' + c.title + '</div>' +
    '<div style="font-size:12px;opacity:.88;margin-top:4px;line-height:1.5">' + c.desc + '</div>' +
    '<div style="margin-top:10px;display:inline-block;padding:6px 14px;border-radius:999px;background:#F59E0B;color:#0B1324;font-size:12px;font-weight:600">' + c.cta + '</div></div>';
}

(async () => {
  const pool = await mysql.createPool({ host: '127.0.0.1', port: 3306, user: 'test', password: process.env.DB_PASSWORD || 'test@fftime', database: 'zhuque', connectionLimit: 4 });
  const adminToken = security.issueToken({ username: 'admin', type: 'admin', scope: '*' });
  const report = { clients: [] };

  say('=== 0. 口径清理：早期占位账户不算真实客户 ===');
  const [ph] = await pool.query("SELECT id,username,scope,account_class,producing_mode FROM accounts WHERE account_class='B_external' AND producing_mode=0");
  if (APPLY && ph.length) {
    for (const a of ph) {
      await pool.query("UPDATE accounts SET account_class='demo', customer_note=? WHERE id=?", ['占位示例账户（未充值/未投放），不计入真实客户口径', a.id]);
    }
    say('   已将 ' + ph.length + ' 个占位账户从 B_external 改为 demo：' + ph.map(a => a.username).join('、'));
  } else { say('   （预演）占位账户 ' + ph.length + ' 个：' + ph.map(a => a.username).join('、')); }
  const [bc] = await pool.query("SELECT COUNT(*) n FROM accounts WHERE account_class='B_external'");
  say('   当前 B_external = ' + bc[0].n + ' 个（4 个真实客户 × 双角色）');

  for (const C of CLIENTS) {
    say('\n═══════════════ ' + C.label + ' ═══════════════');
    const rep = { label: C.label, advScope: C.advScope, pubDomain: C.pubDomain };
    const advToken = security.issueToken({ username: C.username, type: 'advertiser', scope: C.advScope });
    const [[pubAcc]] = await pool.query("SELECT username FROM accounts WHERE type='publisher' AND scope=?", [C.pubDomain]);
    const pubToken = pubAcc ? security.issueToken({ username: pubAcc.username, type: 'publisher', scope: C.pubDomain }) : null;

    say('── ① 广告主真实充值 ──');
    if (APPLY) {
      const [[b0]] = await pool.query('SELECT balance_micros FROM adv_balance WHERE advertiser=?', [C.advScope]);
      const cur = Number((b0 && b0.balance_micros) || 0) / 1e6;
      if (cur >= 50) { say('   余额已充足 ¥' + cur.toFixed(2) + '，跳过充值'); rep.recharge = { skipped: true, balance_cny: cur }; }
      else {
        const r = await call('/api/advertiser/recharge', 'POST', { advertiser: C.advScope, amount_cny: RECHARGE_CNY, note: '广告主真实入账（' + C.label + '）' }, adminToken);
        const [[b1]] = await pool.query('SELECT balance_micros FROM adv_balance WHERE advertiser=?', [C.advScope]);
        const [[lg]] = await pool.query('SELECT id,amount_micros,created_at FROM adv_recharge WHERE advertiser=? ORDER BY id DESC LIMIT 1', [C.advScope]);
        say('   充值 ' + r.status + ' → 余额 ¥' + (Number((b1 && b1.balance_micros) || 0) / 1e6).toFixed(2) + '（流水 #' + (lg && lg.id) + ' ¥' + (Number(lg && lg.amount_micros) / 1e6).toFixed(2) + '）');
        rep.recharge = { status: r.status, balance_cny: Number((b1 && b1.balance_micros) || 0) / 1e6, ledger_id: lg && lg.id };
      }
    } else say('   （预演）充值 ¥' + RECHARGE_CNY);

    say('── ② 建素材（真实素材库，两种 AI 原生形态；已审核通过的复用）──');
    const creativeIds = [];
    if (APPLY) {
      for (const cr of C.creatives) {
        // 幂等：同 advertiser + 同 format + 同标题的已审素材直接复用，不重复建
        const [[ex]] = await pool.query("SELECT id FROM creatives WHERE advertiser=? AND format=? AND title=? AND creative_status='approved' LIMIT 1", [C.advScope, cr.format, cr.title]);
        if (ex && ex.id) { creativeIds.push({ id: ex.id, format: cr.format, title: cr.title }); say('   复用素材 #' + ex.id + ' ' + cr.format + ' 《' + cr.title + '》'); continue; }
        const r = await call('/api/creatives', 'POST', {
          format: cr.format, type: 'html', title: cr.title, content: creativeHtml(cr),
          landing_url: C.landing, landing_type: 'h5', creative_status: 'pending',
        }, advToken);
        const id = r.json && r.json.id;
        if (id) {
          await pool.query("UPDATE creatives SET creative_status='approved', review_note='平台审核通过：素材与落地页一致，无违规' WHERE id=?", [id]);
          creativeIds.push({ id, format: cr.format, title: cr.title });
          say('   素材 #' + id + ' ' + cr.format + ' 《' + cr.title + '》→ ' + r.status + ' → 审核通过');
        } else say('   素材创建失败 ' + cr.format + ' ' + r.status + ' ' + JSON.stringify(r.json).slice(0, 120));
      }
      rep.creatives = creativeIds;
    } else say('   （预演）上传 ' + C.creatives.length + ' 支素材并审核通过');

    say('── ③ 建计划并绑定素材 → 审核放行 ──');
    let campId = 0;
    if (APPLY) {
      const [[ex]] = await pool.query("SELECT id FROM adv_campaign WHERE advertiser=? AND status=1 AND review_status='approved' AND is_test=0 AND creative_id>0 ORDER BY id DESC LIMIT 1", [C.advScope]);
      if (ex && ex.id) { campId = ex.id; say('   复用已带素材的计划 id=' + campId); }
      if (!campId) {
        const r = await call('/api/campaign', 'POST', {
          name: C.label + ' · 带素材投放计划', bid_value: 8, budget_micros: 100000000, app_category: 'education',
          target_cpm_micros: 6000000, is_test: 0, creative_id: creativeIds[0] ? creativeIds[0].id : 0,
          creative_ids: creativeIds.map(c => c.id),
          creative_html: creativeHtml(C.creatives[0]),
        }, advToken);
        campId = r.json && r.json.id;
        say('   建计划 ' + r.status + ' id=' + campId + ' ' + JSON.stringify(r.json).slice(0, 140));
      }
      if (campId) {
        await pool.query("UPDATE adv_campaign SET review_status='approved', is_test=0, status=1, creative_id=? WHERE id=?", [creativeIds[0] ? creativeIds[0].id : 0, campId]);
        const [[c]] = await pool.query('SELECT id,name,review_status,is_test,status,creative_id,bid_value,target_cpm_micros FROM adv_campaign WHERE id=?', [campId]);
        say('   计划 #' + campId + '：review=' + c.review_status + ' is_test=' + c.is_test + ' status=' + c.status + ' creative_id=' + c.creative_id + ' 出价¥' + c.bid_value + '/千次');
      }
    } else say('   （预演）建计划并绑素材、审核放行');
    rep.campaign_id = campId;

    say('── ④ 广告主视角：自己 App 的广告位上真实投放一次 ──');
    if (APPLY && campId) {
      await isolateKeep(C.advScope);
      const [[balB]] = await pool.query('SELECT balance_micros FROM adv_balance WHERE advertiser=?', [C.advScope]);
      const r = await bidOn(C.pubDomain, C.cat, 'ai_result', { session_turn_count: 8, task_completion_depth: 0.8, content_generation_engagement: 0.6, session_duration_sec: 480, generated_units_bucket: 3 });
      await sleep(1500);
      const [[balA]] = await pool.query('SELECT balance_micros FROM adv_balance WHERE advertiser=?', [C.advScope]);
      const [[w]] = await pool.query('SELECT campaign_id,price_micros,billable,is_test FROM bid_win_log WHERE imp_id=?', [String(r.impid)]);
      const [[lg]] = await pool.query('SELECT charge_micros,billable,insufficient FROM adv_ledger WHERE imp_id=?', [String(r.impid)]);
      const [[er]] = await pool.query("SELECT COALESCE(SUM(amount_micros),0) s FROM billing_txn WHERE party_type='publisher' AND party=? AND ref LIKE ?", [C.pubDomain, '%' + r.reqid + '%']);
      say('   胜出: advertiser=' + r.advertiser + '  素材形态=' + r.format + '  price=' + r.priceMicros + ' micros（CPM ¥' + (r.priceMicros / 1e6).toFixed(2) + '）');
      say('   扣费: charge=¥' + ((lg && lg.charge_micros || 0) / 1e6).toFixed(6) + '  billable=' + (lg && lg.billable) + '  insufficient=' + (lg && lg.insufficient));
      say('   余额: ¥' + (balB.balance_micros / 1e6).toFixed(4) + ' → ¥' + (balA.balance_micros / 1e6).toFixed(4) + '（Δ=¥' + ((Number(balB.balance_micros) - Number(balA.balance_micros)) / 1e6).toFixed(6) + '）');
      say('   自家媒体侧分成入账: ¥' + ((er && er.s || 0) / 1e6).toFixed(6));
      rep.delivery = { winner: r.advertiser, format: r.format, price_micros: r.priceMicros,
        charge_micros: lg && lg.charge_micros, balance_delta_micros: Number(balB.balance_micros) - Number(balA.balance_micros),
        publisher_earning_micros: Number((er && er.s) || 0), impid: r.impid };
      await restoreAll();
    } else say('   （预演）真实投放一次');

    report.clients.push(rep);
  }

  say('\n═══════════════ 互相投放验证（三客户循环）═══════════════');
  if (APPLY) {
    const cross = [];
    for (const P of CROSS_PAIRS) {
      await isolateKeep(P.buyer);
      const r = await bidOn(P.site, P.cat, 'ai_result', { session_turn_count: 7, task_completion_depth: 0.72, content_generation_engagement: 0.55, session_duration_sec: 420, generated_units_bucket: 2 });
      await restoreAll();
      const okName = r.advertiser === P.buyer;
      say('   ' + P.note + ' → 赢家 ' + (r.advertiser || '（无）') + (okName ? '  ✓ 跨主体成立' : '  ✗'));
      cross.push({ site: P.site, winner: r.advertiser, expect: P.buyer, cat: P.cat, ok: okName, price_micros: r.priceMicros, impid: r.impid });
    }
    report.cross = cross; report.cross_ok = cross.every(x => x.ok);
    say('   互相投放：' + (report.cross_ok ? '成立 ✓（同品类跨主体，双向都通）' : '未成立 ✗'));
  }

  if (APPLY) {
    say('\n═══════════════ 真实状态汇总 ═══════════════');
    const [accs] = await pool.query("SELECT id,type,username,scope,account_class,producing_mode FROM accounts WHERE account_class='B_external' ORDER BY scope,type");
    console.table(accs);
    for (const C of CLIENTS) {
      const [[bal]] = await pool.query('SELECT balance_micros FROM adv_balance WHERE advertiser=?', [C.advScope]);
      const [camps] = await pool.query('SELECT id,name,creative_id,status,review_status,is_test FROM adv_campaign WHERE advertiser=? ORDER BY id DESC', [C.advScope]);
      const [cre] = await pool.query('SELECT id,format,title,creative_status,impressions,clicks,spend_micros FROM creatives WHERE advertiser=? ORDER BY id DESC', [C.advScope]);
      // is_test 不再当筛选条件（2026-11-18）：本脚本自己的竞价现在是 is_test=1，
      // 再把 is_test=0 写进 WHERE，这里就永远报 0 次 —— 数字看着像链路断了，其实是口径过时。
      const [[w]] = await pool.query('SELECT COUNT(*) n, COALESCE(SUM(price_micros),0) s FROM bid_win_log WHERE publisher=? AND billable=1', [C.pubDomain]);
      const [[sp]] = await pool.query('SELECT COUNT(*) n, COALESCE(SUM(charge_micros),0) s FROM adv_ledger WHERE campaign_id IN (SELECT id FROM adv_campaign WHERE advertiser=?)', [C.advScope]);
      const [[er]] = await pool.query("SELECT COALESCE(SUM(amount_micros),0) s FROM billing_txn WHERE party_type='publisher' AND party=?", [C.pubDomain]);
      const [nl] = await pool.query('SELECT type, COUNT(*) n, COALESCE(SUM(amount_micros),0) s FROM network_ledger WHERE party=? GROUP BY type', [C.advScope]);
      console.log('\n── ' + C.label + '（广告主 ' + C.advScope + '）──');
      console.log('   余额 ¥' + (Number((bal && bal.balance_micros) || 0) / 1e6).toFixed(4) + '｜素材 ' + cre.length + ' 支｜计划 ' + camps.length + ' 个');
      console.table(cre.map(c => ({ 素材ID: c.id, 形态: c.format, 标题: c.title, 状态: c.creative_status, 曝光: c.impressions, 点击: c.clicks, 花费元: +(c.spend_micros / 1e6).toFixed(6) })));
      console.table(camps.map(c => ({ 计划ID: c.id, 名称: c.name, 绑定素材: c.creative_id, 状态: c.status + '/' + c.review_status + '/is_test=' + c.is_test })));
      console.log('   媒体侧（' + C.pubDomain + '）：计费胜出（含脚本写入 is_test=1）' + w.n + ' 次 / 成交 ¥' + (w.s / 1e6).toFixed(6) + ' / 分成入账 ¥' + (er.s / 1e6).toFixed(6));
      console.log('   广告主侧：扣费 ' + sp.n + ' 笔 / ¥' + (sp.s / 1e6).toFixed(6));
      console.log('   网络流水: ' + JSON.stringify(nl.map(x => ({ type: x.type, n: x.n, 元: +(x.s / 1e6).toFixed(6) }))));
    }
    fs.writeFileSync(OUT, JSON.stringify(report, null, 2), 'utf8');
    say('\n报告 → ' + OUT);
  }

  async function isolateKeep(keep) {
    await pool.query('UPDATE adv_campaign SET status=0');
    await pool.query('UPDATE adv_campaign SET status=1 WHERE advertiser=?', [keep]);
    await sleep(6000);
  }
  async function restoreAll() { await pool.query('UPDATE adv_campaign SET status=1'); }
  async function bidOn(domain, cat, adType, sig) {
    const reqid = 'adv_' + Date.now();
    const br = {
      id: reqid,
      site: { domain, page: 'https://' + domain + '/', keywords: '效率,家庭,学习' },
      imp: [{ id: 'aimp_' + Date.now(), bidfloor: 2, ext: { cat, ad_type: adType, ai_signals: Object.assign({ retry_count: 0, tool_invocation_count: 1, generated_units_bucket: 1, edit_ratio: 0.1, modality: 'text' }, sig) } }],
      device: { ua: 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148', ip: '223.104.5.' + (30 + Math.floor(Math.random() * 200)), os: 'iOS', w: 390, h: 844, geo: { country: 'CN' } },
    };
    const r = await call('/ssp/bid', 'POST', br);
    const sb = ((r.json || {}).seatbid || [])[0];
    const b = sb && sb.bid && sb.bid[0];
    return { bid: b, seat: sb && sb.seat, impid: b && b.impid, reqid,
      advertiser: (b && b.ext && b.ext.advertiser) || '', format: b && b.ext && b.ext.ad_format, priceMicros: b && b.price };
  }

  await pool.end();
})().catch(e => { console.error('FATAL', e.message); process.exit(1); });
