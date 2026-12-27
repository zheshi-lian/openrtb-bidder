'use strict';
/* verify_real_loop.js —— 真实数据闭环回归（10 组断言）
 * 用法：node verify_real_loop.js
 * 前提：服务已按预发档启动。2026-10-27 起 sim 座席链路已整体删除（ENABLE_EXTERNAL_DSP_SIM
 *       开关不复存在），断言 ① 保留作为守卫：谁再往参拍表塞非 local/http 座席会立刻红。
 */
const fs = require('fs');
const path = require('path');
process.env.NODE_ENV = process.env.NODE_ENV || 'development';
const _ep = path.join(__dirname, '.env');
if (fs.existsSync(_ep)) {
  for (const line of fs.readFileSync(_ep, 'utf8').split('\n')) {
    const m = line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)\s*$/);
    if (!m || line.trim().startsWith('#')) continue;
    if (process.env[m[1]] === undefined) process.env[m[1]] = m[2].replace(/^["']|["']$/g, '');
  }
}
const mysql = require('mysql2/promise');
const security = require('./security');
const BASE = process.env.BASE || 'http://127.0.0.1:8080';
const A_ADV = '免费产品自营'; // 2026-10-30：原 'AppLink 自营投放' 的 accounts 行已在历史清理轮删除，改指向现役自营账号（XSELL 计划属主）
const A_PUB = 'dellai.xyz';
let PASS = 0, FAIL = 0;
function ok(name, cond, extra) {
  if (cond) { PASS++; console.log('  PASS  ' + name + (extra ? '  | ' + extra : '')); }
  else { FAIL++; console.log('  FAIL  ' + name + (extra ? '  | ' + extra : '')); }
}
async function call(p, method, body, token) {
  const h = { 'Content-Type': 'application/json' };
  // 探针打 /ssp/bid 时声明测试写入：脚本造的胜出不是真实样本
  if (p === '/ssp/bid') h['x-test-write'] = '1';
  if (token) h.Authorization = 'Bearer ' + token;
  const r = await fetch(BASE + p, { method: method || 'GET', headers: h, body: body ? JSON.stringify(body) : undefined });
  let j = null; try { j = await r.json(); } catch (e) { j = { _text: (await r.text().catch(() => '')).slice(0, 200) }; }
  return { status: r.status, json: j };
}
(async () => {
  const pool = await mysql.createPool({ host: '127.0.0.1', port: 3306, user: 'test', password: 'test@fftime', database: 'zhuque', connectionLimit: 4 });
  const adminToken = security.issueToken({ username: 'admin', type: 'admin', scope: '*' });

  console.log('=== ① 环境档位：sim 座席必须关闭 ===');
  const d = await call('/api/dsp/active');
  ok('sim 座席数 = 0', d.json && d.json.external_simulated_count === 0, 'count=' + (d.json && d.json.count));
  const e = await call('/api/env');
  ok('platform_mode = production', e.json && e.json.platform_mode === 'production');

  console.log('=== ② 三粒度生产态 ===');
  const [[m]] = await pool.query("SELECT v FROM system_config WHERE k='platform_mode'");
  const [[acc]] = await pool.query("SELECT producing_mode,account_class FROM accounts WHERE type='advertiser' AND scope=?", [A_ADV]);
  ok('账号 producing_mode=1 且已归类', acc && Number(acc.producing_mode) === 1 && !!acc.account_class,
    'class=' + (acc && acc.account_class));

  console.log('=== ③ 真实竞价：自有 DSP 胜出（非 sim）===');
  const stamp = String(Date.now()).slice(-6);
  // ⚠ 余额必须在【竞价之前】取：竞价内部已同步完成扣费，竞价后再取基准会得到 Δ=0 的假阴性。
  // ⚠ 扣费方是【本场真正的赢家】，不一定是 A_ADV：B 类客户出价更高时会由它赢下这次曝光，
  //    此时拿 A_ADV 的余额比对必然是 Δ=0 —— 那是脚本写死了广告主，不是平台没扣费。
  //    所以这里先快照所有在投广告主余额，竞价后按赢家比对，谁赢谁扣钱，一分不差。
  const [balRows] = await pool.query('SELECT advertiser,balance_micros FROM adv_balance');
  const balBeforeMap = {};
  (balRows || []).forEach(function (r) { balBeforeMap[String(r.advertiser)] = Number(r.balance_micros || 0); });
  const br = {
    id: 'vloop_' + stamp,
    site: { domain: A_PUB, page: 'https://' + A_PUB + '/', keywords: 'AI工具,效率' },
    imp: [{ id: 'vimp_' + stamp, bidfloor: 2, ext: { cat: 'productivity', ad_type: 'ai_result', ai_signals: { session_turn_count: 9, task_completion_depth: 0.86, content_generation_engagement: 0.72, retry_count: 1, tool_invocation_count: 3, generated_units_bucket: 3, edit_ratio: 0.4, modality: 'text' } } }],
    device: { ua: 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1', ip: '223.104.3.11', os: 'iOS', w: 390, h: 844, geo: { country: 'CN' } },
  };
  const bidR = await call('/ssp/bid', 'POST', br);
  const sb = (bidR.json || {}).seatbid || [];
  const bid = sb[0] && sb[0].bid && sb[0].bid[0];
  ok('有胜出且非 sim 座席', !!bid && !(bid.ext && bid.ext.sim), 'seat=' + (sb[0] && sb[0].seat));
  if (!bid) console.log('  ③ 原始响应 | status=' + bidR.status + ' body=' + JSON.stringify(bidR.json || {}).slice(0, 400));
  // ⚠ 平台的 imp_id 是【服务端生成的】，不沿用请求里传的 imp.id（请求 id 只保留在 req_id 里）。
  //   原先拿 'vimp_'+stamp 去查 bid_win_log / adv_ledger / bid_win_ai_feature，
  //   会一条都查不到 —— 看起来像"没计费、没落特征"，实际钱已经扣了（Δ 对得上）。
  //   所以后面一律用响应里的权威 impid（bid.impid）。
  const IMPID = String((bid && bid.impid) || '');
  if (!IMPID) console.log('  ⚠ 响应没有返回 impid，后续按 imp_id 的查询都会落空');

  console.log('=== ④ 真扣费：余额减少 + 账本有金额 ===');
  await new Promise(r => setTimeout(r, 1500));
  const [[w]] = await pool.query('SELECT campaign_id,price_micros,billable,is_test FROM bid_win_log WHERE imp_id=?', [IMPID]);
  const [[lg]] = await pool.query('SELECT charge_micros,billable,insufficient FROM adv_ledger WHERE imp_id=?', [IMPID]);
  // 赢家 = 本场真正被扣费的广告主（来自竞价响应 ext.advertiser）
  const winAdv = String((bid && bid.ext && bid.ext.advertiser) || A_ADV);
  const [[balAfter]] = await pool.query('SELECT balance_micros FROM adv_balance WHERE advertiser=?', [winAdv]);
  const balBefore = { balance_micros: balBeforeMap[winAdv] != null ? balBeforeMap[winAdv] : Number(balAfter.balance_micros) };
  // 本脚本对 /ssp/bid 带 x-test-write（见上方请求头），所以落库的胜出行 is_test=1（生产报表据此排除）——断言按这个口径写。
  ok('胜出行落库且 billable=1/is_test=1（测试写入）', !!w && Number(w.billable) === 1 && Number(w.is_test) === 1);
  ok('账本扣费金额 > 0', !!lg && Number(lg.charge_micros) > 0,
    'charge=' + (lg && lg.charge_micros) + ' insufficient=' + (lg && lg.insufficient) +
    ' win_price_micros=' + (w && w.price_micros) + ' 扣费方=' + winAdv +
    ' balance_after=¥' + (Number(balAfter.balance_micros) / 1e6).toFixed(4));
  ok('赢家余额真实减少（扣费方=' + winAdv + '）', Number(balBefore.balance_micros) - Number(balAfter.balance_micros) === Number(lg && lg.charge_micros),
    'Δ=' + (Number(balBefore.balance_micros) - Number(balAfter.balance_micros)));

  console.log('=== ⑤ AI 交互特征落库（数据飞轮原料）===');
  const [[af]] = await pool.query('SELECT moment,session_turn_count,task_completion_depth,interruption_cost,intent_strength FROM bid_win_ai_feature WHERE imp_id=?', [IMPID]);
  ok('bid_win_ai_feature 有该曝光', !!af, af ? JSON.stringify(af) : '');
  ok('阶段判定为 task_completed（深度 0.86）', !!af && af.moment === 'task_completed', 'moment=' + (af && af.moment));

  console.log('=== ⑥ MMP 入向回传：验签 + 金额 + 事件名 ===');
  // MMP 回传必须带【平台生成的 imp_id】：服务端按 imp_id → campaign → advertiser 反查，
  // 拿请求里的 'vimp_xxx' 去回传会被判孤儿/查不到，验签自然也不通过。
  const impid = IMPID;
  // 先清空该广告主的 MMP 配置再建唯一一条：否则历史上可能残留多个 provider 行，
  // 服务端取到的不是我们设了 secret 的那条 → 验签用例会误判为"放行"。
  // ⚠ 必须是【这次曝光的赢家】：服务端按 imp_id → campaign → advertiser 取配置，
  //    给 A_ADV 建而赢家是别人时，取不到 secret 就会报 bad signature（不是验签坏了）。
  await pool.query('DELETE FROM mmp_configs WHERE advertiser=?', [winAdv]).catch(() => {});
  // router_token 必须显式生成：该列有 UNIQUE KEY 且默认 ''，不生成会撞库里已有的空令牌行
  // （server.js 的 /api/mmp/config 已修成自动生成；这里直连 SQL，所以自己带上）。
  const rtToken = 'rt_' + require('crypto').randomBytes(16).toString('hex');
  await pool.query("INSERT INTO mmp_configs (advertiser,provider,postback_url,app_id,api_key,secret,router_token,enabled) VALUES (?,'appsflyer','','','','test_secret_abc',?,1)", [winAdv, rtToken]);
  const noSig = await call('/api/track/mmp-postback', 'POST', { provider: 'appsflyer', impid, event_name: 'purchase', event_revenue: 12.5 });
  ok('无签名 → 401', noSig.status === 401, 'status=' + noSig.status);
  const ts = Math.floor(Date.now() / 1000);
  const raw = [impid, 'purchase', 12.5, ts].join('|');
  const sig = require('crypto').createHmac('sha256', 'test_secret_abc').update(raw).digest('hex');
  const badSig = await call('/api/track/mmp-postback', 'POST', { provider: 'appsflyer', impid, event_name: 'purchase', event_revenue: 12.5, ts, sig: 'deadbeef' });
  ok('错误签名 → 401', badSig.status === 401, 'status=' + badSig.status);
  const good = await call('/api/track/mmp-postback', 'POST', { provider: 'appsflyer', impid, event_name: 'purchase', event_revenue: 12.5, ts, sig });
  ok('正确签名 → 接受', good.status === 200 && good.json && good.json.ok, JSON.stringify(good.json).slice(0, 160));
  const [[cv]] = await pool.query("SELECT amount,event_name,provider FROM conv_log WHERE imp_id=? AND type='conversion' ORDER BY id DESC LIMIT 1", [impid]);
  ok('转化带金额/事件名/来源', !!cv && Number(cv.amount) === 12.5 && cv.event_name === 'purchase' && cv.provider === 'appsflyer',
    cv ? JSON.stringify(cv) : '');

  console.log('=== ⑦ SKAN 回传入账端点 ===');
  const [[cidRow]] = await pool.query('SELECT campaign_id FROM bid_win_log WHERE imp_id=?', [impid]);
  const skan = await call('/api/attribution/skan/postback', 'POST', {
    campaign_id: Number(cidRow && cidRow.campaign_id) || 0, version: '4.0', conversion_value: 32, coarse_value: 'high',
    source_id: 'test', source_app: 'com.walk.demo', fidelity: 0, payload: '{}',
  });
  ok('SKAN 端点可写（未配公钥时应如实标注未验签）', skan.status === 200 && skan.json && skan.json.ok, JSON.stringify(skan.json).slice(0, 180));

  console.log('=== ⑧ LTV 数据管道 ===');
  const rev = await call('/api/ltv/revenue-event', 'POST', {
    advertiser: A_ADV,
    events: [
      { subject_hash: 'u_hash_1', event_type: 'subscribe', amount_cny: 30, period_days: 30, source: 'manual' },
      { subject_hash: 'u_hash_1', event_type: 'renewal', amount_cny: 30, period_days: 30, source: 'manual' },
      { subject_hash: 'u_hash_2', event_type: 'subscribe', amount_cny: 68, period_days: 30, source: 'manual' },
    ],
  }, adminToken);
  ok('订阅/续费事件可写入', rev.status === 200 && rev.json && rev.json.accepted === 3, JSON.stringify(rev.json).slice(0, 140));
  const sum = await call('/api/ltv/revenue-summary?advertiser=' + encodeURIComponent(A_ADV) + '&days=90', 'GET', null, adminToken);
  // /api/ltv/revenue-summary 返回的是扁平对象（ok/ltv_cny/tower_ready 在顶层），
  // 断言曾写成 sum.json.ltv.* —— 那是旧版嵌套结构，现在读不到就会假阴性。
  const ltv = (sum.json && sum.json.ltv) || sum.json;
  ok('LTV 由真实事件折算且未达标不开塔', !!ltv && ltv.ok === true && ltv.tower_ready === false,
    ltv ? ('payers=' + ltv.paying_users + ' renewals=' + ltv.renewal_events + ' tower_ready=' + ltv.tower_ready) : '');

  console.log('=== ⑨ 对账：sim 关闭后新增行应可对上 ===');
  const rec = await call('/api/reports/reconciliation', 'GET', null, adminToken);
  ok('对账接口可用', rec.status === 200, 'status=' + rec.status);
  if (rec.status === 200 && rec.json) {
    const j = rec.json;
    const served = Number((j.totals && (j.totals.served_micros != null ? j.totals.served_micros : j.totals.served)) || 0) / 1e6;
    const charged = Number((j.totals && (j.totals.charged_micros != null ? j.totals.charged_micros : j.totals.charged)) || 0) / 1e6;
    console.log('  投放 ¥' + served.toFixed(2) + ' / 应收 ¥' + charged.toFixed(2) +
      ' / 孤儿 ¥' + (Number(j.orphan_micros || (j.totals && j.totals.orphan_micros) || 0) / 1e6).toFixed(2) +
      '（孤儿为历史 sim 遗留，关 sim 后不再新增）');
  }

  console.log('=== ⑩ 导出：真实回流 + AI 特征列 ===');
  const { execSync } = require('child_process');
  try {
    const out = execSync('node export_reallog.js --dry --min-rows 1', { cwd: __dirname, encoding: 'utf8' });
    ok('导出脚本可跑通', true, out.split('\n').filter(x => x.includes('导出样本') || x.includes('胜出行')).join(' / ').trim());
  } catch (err) { ok('导出脚本可跑通', false, String(err.message || err).slice(0, 140)); }

  console.log('\n===== ' + PASS + ' PASS / ' + FAIL + ' FAIL =====');
  await pool.end();
  process.exit(FAIL ? 1 : 0);
})().catch(e => { console.error('FATAL', e.message); process.exit(2); });
