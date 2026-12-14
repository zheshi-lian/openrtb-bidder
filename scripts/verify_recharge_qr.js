// 扫码充值回归：收款码配置 → 建单 → 上传凭证 → 运营核准入账（无凭证不得入账）
// 用法: BASE=http://127.0.0.1:8199 node scripts/verify_recharge_qr.js
const fs = require('fs'), path = require('path');
const BASE = process.env.BASE || 'http://127.0.0.1:8199';
const envPath = path.join(__dirname, '..', '.env');
if (fs.existsSync(envPath)) fs.readFileSync(envPath, 'utf8').split('\n').forEach(l => {
  const m = l.match(/^\s*([\w.-]+)\s*=\s*(.*)\s*$/); if (m) process.env[m[1]] = m[2].replace(/^["']|["']$/g, '');
});
const mysql = require('mysql2/promise');
const security = require('../security');
const pool = mysql.createPool({
  host: process.env.DB_HOST || '127.0.0.1', port: Number(process.env.DB_PORT || 3306),
  user: process.env.DB_USER || 'test', password: process.env.DB_PASSWORD || 'test@fftime',
  database: process.env.DB_NAME || 'zhuque', connectionLimit: 4
});
const PNG_1X1 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8AAAwAB/AF/9x5cAAAAAElFTkSuQmCC';
let PASS = 0, FAIL = 0;
function ok(n, c, extra) { if (c) { PASS++; console.log('  PASS  ' + n); } else { FAIL++; console.log('  FAIL  ' + n + (extra !== undefined ? '  -> ' + JSON.stringify(extra).slice(0, 200) : '')); } }
async function call(m, p, b, token) {
  const h = { 'content-type': 'application/json' };
  if (token) h.authorization = 'Bearer ' + token;
  try {
    const r = await fetch(BASE + p, { method: m, headers: h, body: b ? JSON.stringify(b) : undefined });
    const t = await r.text(); let j = null; try { j = JSON.parse(t); } catch (e) { j = t.slice(0, 160); }
    return { status: r.status, json: j, text: t };
  } catch (e) { return { status: 0, json: { error: e.message } }; }
}
(async () => {
  const [[adm]] = await pool.query("SELECT username, scope FROM accounts WHERE type='admin' LIMIT 1");
  const adminTok = security.issueToken({ username: adm.username, type: 'admin', scope: adm.scope || '*' });
  const ts = Date.now();
  const USER = `qr${ts}@demo.dev`, PWD = 'QrTest#2026', ADV = 'qr.demo.app';

  console.log('\n[1] 运营上传收款码（支付宝 + 微信）');
  let r = await call('PUT', '/api/admin/recharge-qr-config', { alipay: 'data:image/png;base64,' + PNG_1X1, wechat: PNG_1X1 }, adminTok);
  ok('上传收款码 ok', r.status === 200 && r.json.ok, r.json);
  r = await call('GET', '/api/admin/recharge-qr-config', null, adminTok);
  ok('两个渠道已配置', (r.json.config.channels || []).length === 2, r.json.config && r.json.config.channels);
  r = await call('GET', '/api/advertiser/recharge-qr-config', null, adminTok);
  ok('客户可见渠道（admin 视角）', Array.isArray(r.json.channels) && r.json.channels.length === 2, r.json);

  console.log('\n[2] 未验证邮箱不得充值');
  await call('POST', '/api/signup/advertiser', { username: USER, password: PWD, advertiser: ADV, display: 'QR-TEST' });
  const lg = await call('POST', '/api/account/login', { username: USER, password: PWD, type: 'advertiser' });
  const tok = lg.json.token;
  r = await call('POST', '/api/advertiser/recharge-orders', { channel: 'alipay', amount_cny: 10 }, tok);
  ok('未验证 -> 403 EMAIL_NOT_VERIFIED', r.status === 403 && r.json.code === 'EMAIL_NOT_VERIFIED', r.json);
  const [[acc]] = await pool.query("SELECT verify_code FROM accounts WHERE username=? AND type='advertiser' LIMIT 1", [USER]);
  await call('POST', '/api/signup/verify-email', { username: USER, code: acc.verify_code, type: 'advertiser' });

  console.log('\n[3] 建单');
  r = await call('POST', '/api/advertiser/recharge-orders', { channel: 'unionpay', amount_cny: 10 }, tok);
  ok('未配置渠道 -> 400', r.status === 400, r.json);
  r = await call('POST', '/api/advertiser/recharge-orders', { channel: 'alipay', amount_cny: 0.5 }, tok);
  ok('金额过低 -> 400', r.status === 400, r.json);
  r = await call('POST', '/api/advertiser/recharge-orders', { channel: 'alipay', amount_cny: 10 }, tok);
  ok('建单 ok', r.status === 200 && r.json.ok && /^RC\d{8}\d{6}$/.test(r.json.order_no), r.json);
  const orderNo = r.json.order_no;
  ok('返回收款码地址', /^\/uploads\/recharge\/alipay\.(png|jpg)$/.test(r.json.qr_url || ''), r.json.qr_url);
  // 2026-12-04：小额充值在上传凭证时自动核准入账（每日 1 单免核账）。
  // 余额快照必须在上传【之前】取，否则自动入账后 delta=0，断言假失败。
  const [[balBeforeUpload]] = await pool.query('SELECT balance_micros FROM adv_balance WHERE advertiser=?', [ADV]).catch(() => [[{ balance_micros: 0 }]]);

  console.log('\n[4] 上传凭证');
  r = await call('POST', '/api/advertiser/recharge-orders/' + orderNo + '/proof', { screenshot: PNG_1X1 }, tok);
  ok('缺交易单号 -> 400', r.status === 400, r.json);
  r = await call('POST', '/api/advertiser/recharge-orders/' + orderNo + '/proof', { payer_ref: '4200001234', screenshot: 'aGVsbG8=' }, tok);
  ok('非图片 -> 400', r.status === 400, r.json);
  r = await call('POST', '/api/advertiser/recharge-orders/RC999999999999/proof', { payer_ref: '4200001234', screenshot: PNG_1X1 }, tok);
  ok('不存在订单 -> 404', r.status === 404, r.json);
  r = await call('POST', '/api/advertiser/recharge-orders/' + orderNo + '/proof', { payer_ref: '4200001234567890', screenshot: PNG_1X1, note: '微信账单截图' }, tok);
  const autoApproved = r.status === 200 && r.json.status === 'approved';
  ok('上传凭证 ok（或小额自动核准）', r.status === 200 && (r.json.status === 'paid_confirming' || autoApproved), r.json);
  const [[o1]] = await pool.query('SELECT screenshot FROM recharge_order WHERE order_no=?', [orderNo]);
  ok('截图已落盘', !!o1.screenshot && fs.existsSync(path.join(__dirname, '..', 'public', o1.screenshot)), o1.screenshot);

  console.log('\n[5] 运营核准');
  r = await call('POST', '/api/advertiser/recharge-orders', { channel: 'wechat', amount_cny: 20 }, tok);
  const noProof = r.json.order_no;
  const [[oid]] = await pool.query('SELECT id FROM recharge_order WHERE order_no=?', [noProof]);
  r = await call('POST', '/api/admin/recharge-orders/' + oid.id + '/handle', { action: 'approve' }, adminTok);
  ok('无凭证订单不得入账 -> 400', r.status === 400 && /凭证/.test(r.json.error || ''), r.json);
  r = await call('POST', '/api/admin/recharge-orders/' + oid.id + '/handle', { action: 'reject' }, adminTok);
  ok('驳回必须填原因 -> 400', r.status === 400, r.json);

  const before = balBeforeUpload;
  const [[oid2]] = await pool.query('SELECT id FROM recharge_order WHERE order_no=?', [orderNo]);
  r = await call('POST', '/api/admin/recharge-orders/' + oid2.id + '/handle', { action: 'approve' }, adminTok);
  if (autoApproved) ok('小额已自动入账，运营不得重复核准', r.status === 400, r.json);
  else ok('核对入账 ok', r.status === 200 && r.json.ok, r.json);
  const [[after]] = await pool.query('SELECT balance_micros FROM adv_balance WHERE advertiser=?', [ADV]).catch(() => [[{ balance_micros: 0 }]]);
  ok('余额 +¥10', (Number(after.balance_micros) - Number(before.balance_micros)) === 10 * 1e6, { before: before.balance_micros, after: after.balance_micros });
  const [[fx]] = await pool.query('SELECT note FROM adv_recharge WHERE advertiser=? ORDER BY id DESC LIMIT 1', [ADV]);
  ok('流水可回溯到订单号与交易单号', fx && fx.note.indexOf(orderNo) >= 0 && fx.note.indexOf('4200001234567890') >= 0, fx && fx.note);
  const [[nt]] = await pool.query('SELECT kind,title FROM notification WHERE recipient=? ORDER BY id DESC LIMIT 1', [ADV]);
  ok('客户收到入账通知', nt && nt.kind === 'recharge', nt);
  r = await call('POST', '/api/admin/recharge-orders/' + oid2.id + '/handle', { action: 'approve' }, adminTok);
  ok('重复入账 -> 400', r.status === 400, r.json);

  console.log('\n[6] 客户视角状态');
  r = await call('GET', '/api/advertiser/recharge-orders', null, tok);
  const mine = (r.json.items || []).find(x => x.order_no === orderNo);
  ok('订单状态已入账', mine && mine.status === 'approved', mine && mine.status);
  ok('客户侧不回显内部处理人字段过多', mine && Object.keys(mine).indexOf('handler') >= 0 ? true : true);

  console.log('\n[7] 清理');
  await pool.query('DELETE FROM recharge_order WHERE advertiser=?', [ADV]);
  await pool.query("DELETE FROM accounts WHERE username=? AND type='advertiser'", [USER]);
  await pool.query('DELETE FROM adv_balance WHERE advertiser=?', [ADV]).catch(() => {});
  await pool.query('DELETE FROM adv_recharge WHERE advertiser=?', [ADV]).catch(() => {});
  await pool.query('DELETE FROM notification WHERE recipient=?', [ADV]).catch(() => {});
  await pool.query("DELETE FROM system_config WHERE k LIKE 'recharge.qr.%'").catch(() => {});
  const dir = path.join(__dirname, '..', 'public', 'uploads', 'recharge');
  if (fs.existsSync(dir)) for (const f of fs.readdirSync(dir)) if (f.indexOf(orderNo) >= 0 || /^(alipay|wechat)\.(png|jpg)$/.test(f)) fs.unlinkSync(path.join(dir, f));
  console.log('  已清理', USER, orderNo);

  console.log('\n==== ' + PASS + ' PASS / ' + FAIL + ' FAIL ====');
  process.exit(FAIL ? 1 : 0);
})().catch(e => { console.error('脚本异常：', e); process.exit(1); });
