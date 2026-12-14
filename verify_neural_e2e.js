'use strict';
// verify_neural_e2e.js —— 神经塔「传动轴」端到端验证（真实 8080 链路，只读+真实竞价）
//
// 验证目标（每一环都要有库内证据，不靠日志自述）：
//   A. 线上实例已启用神经塔（enabled + healthy，模型 provenance 合法）
//   B. /ssp/bid 胜出响应 ext.feat_nn 带【决策时刻未校准原始分】
//   C. bid_win_log 胜出行落 feat_ml(29 维) + nn_ctr_raw/nn_cvr_raw
//   D. 采样命中时 ml_feature_log 行也带 nn_*_raw（logVec 透传）
//   E. 点击回流后该曝光在 ml_feature_log 有 label_click=1（回填路径）
//   F. POST /api/ml/calibrate 后，神经校准样本数如实汇报；样本够则曲线必须可用（A>0/单调）
//
// 用法：node verify_neural_e2e.js
const fs = require('fs'), path = require('path');
const nnTrace = require('./ml/nn_trace');
for (const line of fs.readFileSync(path.join(__dirname, '.env'), 'utf8').split(/\r?\n/)) {
  const m = line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)\s*$/);
  if (m && process.env[m[1]] === undefined) process.env[m[1]] = m[2];
}
const mysql = require('mysql2/promise');
// 本机 server 绑 IPv6，127.0.0.1 可能 ECONNREFUSED；用 localhost 最稳。
const BASE = process.env.E2E_BASE || 'http://localhost:8080';
// 静态 ADMIN_TOKEN 长效；_admintoken.txt.secret 是登录签发的会话令牌，会过期（实测 401 把塔读数全打成 0）。
// 优先级：env/.env → .rtb_secret 静态令牌 → 会话令牌兜底。
const ADMIN_TOKEN = (process.env.ADMIN_TOKEN || '').trim()
  || (() => { try { return (JSON.parse(fs.readFileSync(path.join(__dirname, '.rtb_secret'), 'utf8')) || {}).ADMIN_TOKEN || ''; } catch (e) { return ''; } })()
  || (() => { try { return fs.readFileSync(path.join(__dirname, '../_admintoken.txt.secret'), 'utf8').trim(); } catch (e) { return ''; } })();

let pass = 0, fail = 0, blocked = 0;
const ok = (n, c, d) => { if (c) { pass++; console.log('  PASS ' + n + (d ? '  | ' + d : '')); } else { fail++; console.log('  FAIL ' + n + (d ? '  | ' + d : '')); } };
const note = (n, d) => { blocked++; console.log('  BLOCKED ' + n + (d ? '  | ' + d : '')); };
async function call(p, method, body, headers) {
  const t0 = Date.now();
  const r = await fetch(BASE + p, {
    method: method || 'GET', redirect: 'manual',
    // 探针打 /ssp/bid 时声明测试写入（脚本造的胜出不是真实样本）
    headers: Object.assign({ 'Content-Type': 'application/json' }, p === '/ssp/bid' ? { 'x-test-write': '1' } : {}, headers || {}),
    body: body ? JSON.stringify(body) : undefined,
  });
  let json = null; try { json = await r.json(); } catch (e) {}
  return { status: r.status, json, ms: Date.now() - t0 };
}

(async () => {
  const pool = mysql.createPool({
    host: process.env.DB_HOST, port: +process.env.DB_PORT || 3306,
    user: process.env.DB_USER, password: process.env.DB_PASSWORD, database: process.env.DB_NAME,
    connectionLimit: 3,
  });
  const q = async (s, p) => (await pool.query(s, p))[0];

  console.log('=== A. 线上实例的神经塔状态 ===');
  const snap = await call('/api/ml/snapshot', 'GET', null, ADMIN_TOKEN ? { Authorization: 'Bearer ' + ADMIN_TOKEN } : {});
  const neural = (snap.json && snap.json.neural) || {};
  ok('GET /api/ml/snapshot 可用', snap.status === 200, 'status=' + snap.status);
  ok('神经塔 enabled', neural.enabled === true, JSON.stringify(neural));
  ok('神经塔 traceable（禁用出价也能留痕）', neural.traceable === true, JSON.stringify(neural));
  ok('神经塔 healthy（模型可服务）', neural.healthy === true, 'model=' + neural.model);

  console.log('=== B/C. 真实竞价 → 胜出行 feat_nn / feat_ml ===');
  const fills = [];
  for (let i = 0; i < 8; i++) {
    const stamp = 'nne2e_' + Date.now() + '_' + i;
    const br = {
      id: stamp,
      site: { domain: 'dellai.xyz', page: 'https://dellai.xyz/', keywords: '星座,运势,塔罗' },
      imp: [{ id: 'ni_' + stamp, bidfloor: 2, ext: { cat: 'astrology', ad_type: 'rewarded' } }],
      device: { ua: 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1', ip: '223.104.5.' + (30 + i), os: 'iOS', w: 390, h: 844, geo: { country: 'CN' } },
      // 每个请求独立的设备指纹，避免频控把后续请求挡掉
      user: { id: 'u_' + stamp },
    };
    const r = await call('/ssp/bid', 'POST', br);
    const bid = (r.json && r.json.seatbid && r.json.seatbid[0] && r.json.seatbid[0].bid && r.json.seatbid[0].bid[0]) || null;
    if (bid && bid.impid) fills.push({ bid, resp: r.json, req: br });
  }
  ok('至少一次胜出（真实链路可达）', fills.length > 0, 'fills=' + fills.length + '/8');
  if (!fills.length) { console.log('\n无 fill，后续无法验证；检查 /ssp/bid 的 no_bid_reasons'); await pool.end(); process.exit(1); }

  let winOk = 0, nnOk = 0, respNnOk = 0, featLenBad = [];
  for (const f of fills) {
    const bidExt = f.bid.ext || {};
    const _respNn = nnTrace.rawPair(bidExt.feat_nn);
    if (nnTrace.hasUsablePair(_respNn)) respNnOk++;
    const [w] = await q('SELECT feat_ml, nn_ctr_raw, nn_cvr_raw FROM bid_win_log WHERE imp_id=? ORDER BY id DESC LIMIT 1', [String(f.bid.impid)]);
    if (!w) continue;
    winOk++;
    if (w.nn_ctr_raw != null && w.nn_cvr_raw != null) nnOk++;
    let len = 0; try { len = JSON.parse(w.feat_ml || '[]').length; } catch (e) {}
    if (len !== 29) featLenBad.push(String(f.bid.impid).slice(0, 12) + ':' + len);
  }
  ok('胜出行可查（结算与竞价同事务落库）', winOk === fills.length, winOk + '/' + fills.length);
  ok('响应 ext.feat_nn 带神经原始分', respNnOk === fills.length, respNnOk + '/' + fills.length);
  ok('bid_win_log.nn_*_raw 已落库（校准样本源）', nnOk === fills.length, nnOk + '/' + fills.length);
  ok('feat_ml 恒为 29 维 v4 向量', featLenBad.length === 0, featLenBad.length ? '异常:' + featLenBad.join(',') : '全部 29 维');

  console.log('=== D. 采样特征行的神经原始分（logVec 透传）===');
  const imps = fills.map(f => String(f.bid.impid));
  const ph = imps.map(() => '?').join(',');
  const sampled = await q(`SELECT imp_id, nn_ctr_raw, nn_cvr_raw FROM ml_feature_log
    WHERE feature_version='v4' AND imp_id IN (${ph})`, imps);
  if (!sampled.length) {
    note('本次未命中特征采样（默认 20%），logVec 的 nn 透传无法在本轮观测', 'bids=' + imps.length);
  } else {
    const withNn = sampled.filter(r => r.nn_ctr_raw != null).length;
    ok('特征采样行带 nn_*_raw', withNn === sampled.length, withNn + '/' + sampled.length);
  }

  console.log('=== E. 点击回流 → 标签 ===');
  const target = fills[0];
  const cid = Number((target.bid.ext && target.bid.ext.cid) || target.bid.ext.cid || 0);
  const clickR = await call('/ssp/click?imp=' + encodeURIComponent(target.bid.impid) + '&cid=' + cid + '&pub=dellai.xyz');
  await new Promise(r => setTimeout(r, 700));
  const [clk] = await q("SELECT id FROM conv_log WHERE type='click' AND imp_id=? ORDER BY id DESC LIMIT 1", [String(target.bid.impid)]);
  ok('点击落 conv_log', !!clk, 'clickStatus=' + clickR.status);
  const [frow] = await q("SELECT label_click, label_conv FROM ml_feature_log WHERE imp_id=? AND feature_version='v4' ORDER BY id DESC LIMIT 1", [String(target.bid.impid)]);
  ok('特征行 label_click=1（采样命中或 feat_ml 回填）', !!(frow && Number(frow.label_click) === 1), frow ? JSON.stringify(frow) : '无特征行');

  console.log('=== F. 校准重拟合 → 神经校准器 ===');
  // 样本数由 refit 自己汇报（fs.neuralPairs 的权威口径），不再在验证脚本里重写一遍 SQL：
  // 两边各写一份，迟早会漂成两个口径。
  const refit = await call('/api/ml/calibrate', 'POST', null, ADMIN_TOKEN ? { Authorization: 'Bearer ' + ADMIN_TOKEN } : {});
  // ok=false 可能只是 LR 训练行 <200；只要端点响应且神经样本数如实上报，就说明传动轴没断。
  ok('POST /api/ml/calibrate 已响应并汇报神经样本', refit.status === 200 && !!(refit.json && refit.json.neural && typeof refit.json.neural.pairs === 'number'), 'ok=' + (refit.json && refit.json.ok) + ' models=' + ((refit.json && refit.json.models) || 0) + ' neural=' + JSON.stringify((refit.json || {}).neural || null));
  ok('refit 如实上报神经样本数（新样本源已上线）', !!(refit.json && refit.json.neural && typeof refit.json.neural.pairs === 'number'));
  const after = await call('/api/ml/snapshot', 'GET', null, ADMIN_TOKEN ? { Authorization: 'Bearer ' + ADMIN_TOKEN } : {});
  const cal = (after.json && after.json.calibration) || {};
  const nctr = cal['neural:ctr'], ncvr = cal['neural:cvr'];
  console.log('  refit 返回：', JSON.stringify(refit.json || {}).slice(0, 300));
  console.log('  neural:ctr =', JSON.stringify(nctr), ' neural:cvr =', JSON.stringify(ncvr));
  const nPairs = Number(((refit.json || {}).neural || {}).pairs) || 0;
  if (nPairs >= 200) {
    ok('样本充足时两条神经校准器都必须可用（单调 + 保留分辨力）',
      !!(nctr && nctr.usable && ncvr && ncvr.usable), 'pairs=' + nPairs);
  } else {
    note('神经校准样本不足（' + nPairs + '/200），拟合被数据量挡住，而不是代码挡住',
      '每胜出一条都在落 nn_raw，需等回流窗口闭合');
  }

  console.log('\n===== 神经传动轴端到端 ' + pass + ' PASS / ' + fail + ' FAIL / ' + blocked + ' BLOCKED =====');
  await pool.end();
  process.exit(fail ? 1 : 0);
})().catch(e => { console.error('FATAL', e); process.exit(1); });
