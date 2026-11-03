'use strict';
// _e2e_flywheel.js —— 数据飞轮端到端验证（2026-11-04）
//
// 走【真实链路】把传动轴的每一环跑一遍，每步给出前后对照证据：
//   ② 真实竞价胜出（/ssp/bid，astrology×rewarded 上下文）
//   ③ 曝光负样本：bid_win_log.feat_ml 落库 + 全局 CTR 塔 n 增长（onWin，纯内存）
//   ④ 点击回流：/ssp/click → conv_log click 行 + ml_feature_log label_click=1（采样行更新或 feat_ml 回填）+ 塔正样本
//   ⑤ 转化回流：MMP 签名回传（¥6.6 purchase）→ conv_log + label_conv=1 + 价值塔 n +1
//   ⑥ 落库持久化：等 32s flush → ml_tower_weights DB 侧 n 增长
//   ⑦ stats 真实化：特征行 campaign_ctr(index 16) == 按库内 7 天真实计数算出的 smoothRate
//
// 用法：node _e2e_flywheel.js   （会花一次真实扣费，≈¥0.012，与 verify_real_loop 同口径）

const fs = require('fs'), path = require('path');
for (const line of fs.readFileSync(path.join(__dirname, '.env'), 'utf8').split(/\r?\n/)) {
  const m = line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)\s*$/);
  if (m && process.env[m[1]] === undefined) process.env[m[1]] = m[2];
}
const mysql = require('mysql2/promise');
const crypto = require('crypto');

const BASE = process.env.E2E_BASE || 'http://127.0.0.1:8080';
// 管理令牌：优先 .env 静态 ADMIN_TOKEN（长效）；_admintoken.txt.secret 是登录签发的会话令牌，
// 会过期（2026-11-04 实测过期致 snapshot 401 → 全部塔读数假 0），只作回退。
const ADMIN_TOKEN = (process.env.ADMIN_TOKEN || '').trim()
  || fs.readFileSync(path.join(__dirname, '../_admintoken.txt.secret'), 'utf8').trim();
const CONV_VALUE = 6.6;   // 测试转化金额（元）——金额 >0 才会进价值塔

let pass = 0, fail = 0;
function ok(name, cond, detail) {
  if (cond) { pass++; console.log('  PASS ' + name + (detail ? '  | ' + detail : '')); }
  else { fail++; console.log('  FAIL ' + name + (detail ? '  | ' + detail : '')); }
}
async function call(p, method, body, headers) {
  const t0 = Date.now();
  const r = await fetch(BASE + p, {
    method: method || 'GET',
    redirect: 'manual',   // /ssp/click 对导航型请求会 302 到落地页（外网），绝不能跟随（本机直连外网超时）
    headers: Object.assign({ 'Content-Type': 'application/json' }, headers || {}),
    body: body ? JSON.stringify(body) : undefined,
  });
  let json = null;
  try { json = await r.json(); } catch (e) {}
  return { status: r.status, json, ms: Date.now() - t0 };
}
async function towerSnap() {
  const r = await call('/api/ml/snapshot', 'GET', null, { Authorization: 'Bearer ' + ADMIN_TOKEN });
  const t = (r.json && r.json.towers && r.json.towers.towers) || {};
  return { map: t, g: { ctr: (t['0:ctr'] || {}).n || 0, cvr: (t['0:cvr'] || {}).n || 0, val: (t['0:val'] || {}).n || 0 } };
}

(async () => {
  const pool = mysql.createPool({
    host: process.env.DB_HOST, port: +process.env.DB_PORT || 3306,
    user: process.env.DB_USER, password: process.env.DB_PASSWORD, database: process.env.DB_NAME,
    connectionLimit: 3,
  });
  const q = (s, p) => pool.query(s, p).then(r => r[0]);

  console.log('=== ① 基线：塔权重快照 + DB 落库基线 ===');
  const base = await towerSnap();
  const dbBaseRows = await q('SELECT campaign_id, objective, n FROM ml_tower_weights');
  const dbBase = new Map(dbBaseRows.map(r => [r.campaign_id + ':' + r.objective, Number(r.n) || 0]));
  ok('塔已加载（全局 ctr n>0）', base.g.ctr > 0, '全局 ctr n=' + base.g.ctr + ' cvr n=' + base.g.cvr + ' val n=' + base.g.val);

  console.log('=== ② 真实竞价：astrology × rewarded ===');
  let IMPID = '', CID = 0, bidResp = null;
  for (let i = 0; i < 3 && !IMPID; i++) {
    const stamp = String(Date.now()).slice(-7) + '_' + i;
    const br = {
      id: 'eflw_' + stamp,
      site: { domain: 'dellai.xyz', page: 'https://dellai.xyz/', keywords: '星座,运势,塔罗' },
      imp: [{ id: 'eimp_' + stamp, bidfloor: 2, ext: { cat: 'astrology', ad_type: 'rewarded' } }],
      device: { ua: 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1', ip: '223.104.3.' + (20 + i), os: 'iOS', w: 390, h: 844, geo: { country: 'CN' } },
    };
    const r = await call('/ssp/bid', 'POST', br);
    const bid = (r.json && r.json.seatbid && r.json.seatbid[0] && r.json.seatbid[0].bid && r.json.seatbid[0].bid[0]) || null;
    if (bid && bid.impid) { IMPID = String(bid.impid); CID = Number((bid.ext && bid.ext.cid) || 0); bidResp = r; }
    else console.log('  (第' + (i + 1) + '次 no-fill: ' + JSON.stringify((r.json && r.json.ext && r.json.ext.no_bid_reasons) || r.json).slice(0, 160) + ')');
  }
  ok('竞价胜出且拿到权威 impid', !!IMPID, 'imp=' + IMPID + ' campaign=' + CID + ' (' + (bidResp && bidResp.ms) + 'ms)');

  console.log('=== ③ 曝光环节：feat_ml 落库 + 负样本学习 ===');
  const afterBid = await towerSnap();
  const [winRow] = await q('SELECT campaign_id, creative_id, ad_format, ad_unit_id, feat_ml, billable FROM bid_win_log WHERE imp_id=?', [IMPID]);
  ok('胜出行带 ml 决策向量 feat_ml', !!(winRow && winRow.feat_ml), 'len=' + ((winRow && winRow.feat_ml) || '').length);
  const featLen = winRow && winRow.feat_ml ? JSON.parse(winRow.feat_ml).length : 0;
  ok('feat_ml 是 29 维 v4 向量', featLen === 29, 'dim=' + featLen);
  ok('曝光负样本已学（全局 ctr n +1）', afterBid.g.ctr >= base.g.ctr + 1, 'n: ' + base.g.ctr + ' → ' + afterBid.g.ctr);
  ok('负样本已学（全局 cvr n +1）', afterBid.g.cvr >= base.g.cvr + 1, 'n: ' + base.g.cvr + ' → ' + afterBid.g.cvr);
  const CID2 = winRow ? Number(winRow.campaign_id) : CID;

  console.log('=== ④ 点击环节：/ssp/click → label_click=1 + 正样本学习 ===');
  await call('/ssp/click?imp=' + encodeURIComponent(IMPID) + '&cid=' + CID2 + '&pub=dellai.xyz');
  await new Promise(r => setTimeout(r, 800));
  const [clk] = await q("SELECT id FROM conv_log WHERE type='click' AND imp_id=? ORDER BY id DESC LIMIT 1", [IMPID]);
  ok('conv_log 落 click 行', !!clk);
  const [frow] = await q("SELECT id, label_click, label_conv, feature_version FROM ml_feature_log WHERE imp_id=? AND feature_version='v4' ORDER BY id DESC LIMIT 1", [IMPID]);
  ok('特征行存在且 label_click=1（采样更新或 feat_ml 回填）', !!(frow && Number(frow.label_click) === 1),
    frow ? ('来源=' + (frow.label_click === 1 ? '已打标' : '未打标')) : '无行');
  const afterClick = await towerSnap();
  ok('点击正样本已学（全局 ctr n 再 +1）', afterClick.g.ctr >= afterBid.g.ctr + 1, 'n: ' + afterBid.g.ctr + ' → ' + afterClick.g.ctr);

  console.log('=== ⑤ 转化环节：MMP 签名回传 ¥' + CONV_VALUE + ' → label_conv=1 + 价值塔 ===');
  const [wr2] = await q('SELECT advertiser FROM adv_campaign WHERE id=?', [CID2]);
  const winAdv = (wr2 && wr2.advertiser) || 'e2e_flywheel_adv';
  await pool.query("INSERT INTO mmp_configs (advertiser,provider,postback_url,app_id,api_key,secret,router_token,enabled) VALUES (?,'appsflyer','','','','test_secret_abc',?,1)",
    [winAdv, 'rt_' + crypto.randomBytes(16).toString('hex')]);
  const ts = Math.floor(Date.now() / 1000);
  const sig = crypto.createHmac('sha256', 'test_secret_abc').update([IMPID, 'purchase', CONV_VALUE, ts].join('|')).digest('hex');
  const convR = await call('/api/track/mmp-postback', 'POST', { provider: 'appsflyer', impid: IMPID, event_name: 'purchase', event_revenue: CONV_VALUE, ts, sig });
  ok('MMP 回传被接受', convR.status === 200 && convR.json && convR.json.ok, JSON.stringify(convR.json || {}).slice(0, 140));
  await new Promise(r => setTimeout(r, 800));
  const [cvr] = await q("SELECT amount, event_name FROM conv_log WHERE type='conversion' AND imp_id=? ORDER BY id DESC LIMIT 1", [IMPID]);
  ok('conv_log 落转化行（金额/事件名）', !!cvr && Number(cvr.amount) === CONV_VALUE && cvr.event_name === 'purchase', cvr ? ('¥' + cvr.amount + ' ' + cvr.event_name) : '无行');
  const [frow2] = await q("SELECT label_click, label_conv, label_value_micros FROM ml_feature_log WHERE imp_id=? AND feature_version='v4' ORDER BY id DESC LIMIT 1", [IMPID]);
  ok('label_conv=1 且价值=¥' + CONV_VALUE, !!(frow2 && Number(frow2.label_conv) === 1 && Number(frow2.label_value_micros) === Math.round(CONV_VALUE * 1e6)),
    frow2 ? ('conv=' + frow2.label_conv + ' value=' + frow2.label_value_micros) : '无行');
  const afterConv = await towerSnap();
  ok('转化正样本已学（全局 ctr n 再 +1）', afterConv.g.ctr >= afterClick.g.ctr + 1, 'n: ' + afterClick.g.ctr + ' → ' + afterConv.g.ctr);
  ok('价值塔已学（全局 val n +1）', afterConv.g.val >= afterConv.g.val && afterConv.g.val >= base.g.val + 1, 'val n: ' + base.g.val + ' → ' + afterConv.g.val);

  console.log('=== ⑥ 持久化：等 32s flush → DB 塔权重增长 ===');
  console.log('  (等待 ml flush 周期 32s...)');
  await new Promise(r => setTimeout(r, 32000));
  const dbAfterRows = await q('SELECT campaign_id, objective, n FROM ml_tower_weights');
  const dbAfter = new Map(dbAfterRows.map(r => [r.campaign_id + ':' + r.objective, Number(r.n) || 0]));
  const dG = (o) => (dbAfter.get('0:' + o) || 0) - (dbBase.get('0:' + o) || 0);
  const dC = (o) => (dbAfter.get(CID2 + ':' + o) || 0) - (dbBase.get(CID2 + ':' + o) || 0);
  ok('全局 CTR 塔落库增长 ≥3（负+点击+转化）', dG('ctr') >= 3, 'Δn=' + dG('ctr'));
  ok('全局 CVR 塔落库增长 ≥3', dG('cvr') >= 3, 'Δn=' + dG('cvr'));
  ok('全局价值塔落库增长 ≥1（金额>0 才学）', dG('val') >= 1, 'Δn=' + dG('val'));
  ok('胜出计划塔同步增长 ≥3', dC('ctr') >= 3, 'campaign ' + CID2 + ' Δn=' + dC('ctr'));

  console.log('=== ⑦ stats 真实化：特征 campaign_ctr == 库内 7 天真实计数 ===');
  const [cnt] = await q("SELECT (SELECT COUNT(*) FROM bid_win_log WHERE campaign_id=? AND created_at > NOW() - INTERVAL 7 DAY) imps, (SELECT COUNT(*) FROM conv_log WHERE campaign_id=? AND type='click' AND created_at > NOW() - INTERVAL 7 DAY) clicks", [CID2, CID2]);
  const expectedCtr = (Number(cnt.clicks) + 0.01 * 200) / (Number(cnt.imps) + 200);
  const [f3] = await q("SELECT features FROM ml_feature_log WHERE imp_id=? AND feature_version='v4' ORDER BY id DESC LIMIT 1", [IMPID]);
  // features 是 JSON 列：mysql2 可能已自动解析成数组，也可能仍是字符串（驱动版本差异），两态都接
  const rawFeat = f3 && f3.features;
  const feat = Array.isArray(rawFeat) ? rawFeat : (rawFeat ? (() => { try { return JSON.parse(rawFeat); } catch (e) { return null; } })() : null);
  ok('特征行 campaign_ctr(16) 与真实计数一致（±0.005）', !!feat && Math.abs(Number(feat[16]) - expectedCtr) <= 0.005,
    feat ? ('feat=' + Number(feat[16]).toFixed(4) + ' vs 期望=' + expectedCtr.toFixed(4) + ' (imps=' + cnt.imps + ' clicks=' + cnt.clicks + ')') : '无特征行');

  console.log('\n===== 端到端 ' + pass + ' PASS / ' + fail + ' FAIL =====');
  await pool.end();
  process.exit(fail ? 1 : 0);
})().catch(e => { console.error('FATAL', e); process.exit(1); });
