// 平台运营面回归：状态页 / API 目录 / 工单 / Webhook 真实投递 / 账单 CSV / 开票 / 通知 / LLM 配置
// 用法: BASE=http://127.0.0.1:8199 node scripts/verify_platform_ops.js
const fs = require('fs'), path = require('path'), http = require('http'), crypto = require('crypto');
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
let PASS = 0, FAIL = 0;
function ok(n, c, extra) { if (c) { PASS++; console.log('  PASS  ' + n); } else { FAIL++; console.log('  FAIL  ' + n + (extra !== undefined ? '  -> ' + JSON.stringify(extra).slice(0, 200) : '')); } }
async function call(m, p, body, token) {
  const h = { 'content-type': 'application/json' };
  if (token) h.authorization = 'Bearer ' + token;
  try {
    const r = await fetch(BASE + p, { method: m, headers: h, body: body ? JSON.stringify(body) : undefined });
    const t = await r.text(); let j = null; try { j = JSON.parse(t); } catch (e) { j = t.slice(0, 200); }
    return { status: r.status, headers: r.headers, json: j, text: t };
  } catch (e) { return { status: 0, json: { error: e.message } }; }
}
(async () => {
  const [[adm]] = await pool.query("SELECT username, scope FROM accounts WHERE type='admin' LIMIT 1");
  const adminTok = security.issueToken({ username: adm.username, type: 'admin', scope: adm.scope || '*' });
  const ts = Date.now();
  const USER = `ops${ts}@demo.dev`, PWD = 'OpsTest#2026', ADV = 'ops.demo.app';

  // 本地 webhook 接收端：用来验证"回调真的发出来了、签名真的对"
  const received = [];
  const hookSrv = http.createServer((req, res) => {
    let body = '';
    req.on('data', c => body += c);
    req.on('end', () => {
      received.push({ url: req.url, event: req.headers['x-event'], sig: req.headers['x-signature'], body });
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end('{"ok":true}');
    });
  });
  await new Promise(r => hookSrv.listen(9911, '127.0.0.1', r));

  console.log('\n[1] 状态页与 API 目录（公开）');
  let r = await call('GET', '/api/status');
  ok('status 200', r.status === 200 && r.json.ok, r.json && r.json.error);
  ok('组件列表非空', Array.isArray(r.json.components) && r.json.components.length >= 3, r.json.components && r.json.components.length);
  ok('指标字段存在（无占位）', r.json.metrics && ('requests_24h' in r.json.metrics), Object.keys(r.json.metrics || {}));
  r = await call('GET', '/api/openapi/routes');
  const paths = (r.json.routes || []).map(x => x.path);
  ok('路由目录已生成', r.status === 200 && paths.length > 80, paths.length);
  ok('含新增的 statement 路由', paths.indexOf('/api/advertiser/statement') >= 0);
  ok('含 webhook 路由', paths.indexOf('/api/webhooks') >= 0);

  console.log('\n[2] 准备账号');
  await call('POST', '/api/signup/advertiser', { username: USER, password: PWD, advertiser: ADV, display: 'OPS-TEST' });
  const [[acc]] = await pool.query("SELECT verify_code FROM accounts WHERE username=? AND type='advertiser' LIMIT 1", [USER]);
  if (acc && acc.verify_code) await call('POST', '/api/signup/verify-email', { username: USER, code: acc.verify_code, type: 'advertiser' });
  const lg = await call('POST', '/api/account/login', { username: USER, password: PWD, type: 'advertiser' });
  const tok = lg.json.token;
  ok('可登录', !!tok, lg.json);

  console.log('\n[3] 工单（复用既有工单系统，未登录 401 / 登录可建可查可回复）');
  ok('未登录提交 -> 401', (await call('POST', '/api/tickets', { subject: '测试工单', body: '这是一条用于回归的测试工单内容' })).status === 401);
  ok('缺主题 -> 400', (await call('POST', '/api/tickets', { body: '这是一条用于回归的测试工单内容。' }, tok)).status === 400);
  r = await call('POST', '/api/tickets', { subject: '回归测试工单', body: '用于验证工单链路是否真实可用的测试内容。', priority: 'normal', category: 'other' }, tok);
  ok('提交工单 -> ok', r.status === 200 && r.json.ok, r.json);
  const ticketId = r.json.id;
  r = await call('GET', '/api/tickets', null, tok);
  ok('我的工单可见（数组直返）', Array.isArray(r.json) && r.json.some(t => t.id === ticketId), r.json && r.json.length);
  r = await call('GET', '/api/tickets/' + ticketId + '/replies', null, tok);
  ok('回复列表可读', r.status === 200 && Array.isArray(r.json), r.json);
  r = await call('POST', '/api/tickets/' + ticketId + '/reply', { message: '已收到，正在处理。' }, adminTok);
  ok('运营回复 -> ok', r.status === 200 && r.json.ok, r.json);
  r = await call('GET', '/api/tickets/' + ticketId + '/replies', null, tok);
  ok('回复内容可见', Array.isArray(r.json) && r.json.some(x => /正在处理/.test(x.message || '')), r.json);

  console.log('\n[4] Webhook：真发送 + 真验签');
  r = await call('POST', '/api/webhooks', { url: 'not-a-url' }, tok);
  ok('非法地址 -> 400', r.status === 400, r.json);
  // 一个不可达地址 + 一个本地可达地址：前者验证"失败也是真实的"，后者验证签名与 payload
  r = await call('POST', '/api/webhooks', { url: 'http://127.0.0.1:9912/unreachable', events: ['recharge.credited'] }, tok);
  const deadId = r.json.id;
  ok('不可达地址的连通测试返回真实失败', (await call('POST', '/api/webhooks/' + deadId + '/test', {}, tok)).json.ok === false);
  r = await call('POST', '/api/webhooks', { url: 'http://127.0.0.1:9911/hook', events: ['recharge.credited', 'invoice.issued', 'balance.low'] }, tok);
  ok('注册回调 -> 返回 secret', r.status === 200 && !!r.json.secret, r.json);
  const epId = r.json.id, epSecret = r.json.secret;
  // 管理员充值 → 应触发 recharge.credited 推送到本地接收端
  r = await call('POST', '/api/advertiser/recharge', { advertiser: ADV, amount_cny: 1, payment_ref: 'WH-2026-0001' }, adminTok);
  ok('管理员充值 ¥1 -> ok', r.status === 200 && r.json.ok, r.json);
  let hit = null;
  for (let i = 0; i < 25 && !hit; i++) { hit = received.find(x => x.event === 'recharge.credited'); if (!hit) await new Promise(s => setTimeout(s, 200)); }
  ok('收到 recharge.credited 事件', !!hit, received.map(x => x.event));
  if (hit) {
    const expect = crypto.createHmac('sha256', epSecret).update(hit.body).digest('hex');
    ok('签名匹配（sha256=hex）', hit.sig === 'sha256=' + expect, { got: hit.sig, expect: 'sha256=' + expect });
    const payload = JSON.parse(hit.body);
    ok('payload 金额正确', payload.data && Number(payload.data.amount_cny) === 1, payload.data);
  }
  r = await call('GET', '/api/webhooks/deliveries', null, tok);
  // 事件推送是异步的：客户端已收到不代表服务端投递记录已提交，这里轮询而不是立即断言
  let dls = [];
  for (let i = 0; i < 25 && !(dls || []).some(d => d.event === 'recharge.credited'); i++) {
    await new Promise(s => setTimeout(s, 200));
    dls = ((await call('GET', '/api/webhooks/deliveries', null, tok)).json.items) || [];
  }
  ok('投递记录可查（含失败与成功）', dls.some(d => d.event === 'recharge.credited' && d.status === 200), dls.map(d => d.event + ':' + d.status));

  console.log('\n[5] 账单与导出');
  r = await call('GET', '/api/advertiser/statement?days=90', null, tok);
  ok('statement 200', r.status === 200 && r.json.ok, r.json);
  ok('余额为 ¥1', Math.abs((r.json.balance_cny || 0) - 1) < 0.000001, r.json.balance_cny);
  ok('充值记录含凭证', (r.json.recharges || []).some(x => /WH-2026-0001/.test(x.note || '')), r.json.recharges);
  r = await call('GET', '/api/advertiser/statement.csv?days=90', null, tok);
  ok('CSV 带下载头', /attachment/.test(String(r.headers.get('content-disposition'))), r.headers.get('content-disposition'));
  ok('CSV 含表头', /created_at,campaign_id/.test(r.text || ''), (r.text || '').slice(0, 60));

  console.log('\n[6] 开票与通知');
  r = await call('POST', '/api/advertiser/invoice-requests', { title: '某某科技有限公司', tax_no: '91110000XXXX', amount_cny: 1 }, tok);
  ok('开票申请 -> pending', r.status === 200 && r.json.status === 'pending', r.json);
  const ivId = r.json.id;
  r = await call('POST', '/api/admin/invoice-requests/' + ivId + '/handle', { action: 'issued' }, adminTok);
  ok('缺发票号 -> 400', r.status === 400, r.json);
  r = await call('POST', '/api/admin/invoice-requests/' + ivId + '/handle', { action: 'issued', invoice_no: 'INV-2026-0001' }, adminTok);
  ok('开票 -> issued', r.status === 200 && r.json.ok, r.json);
  let invHit = received.find(x => x.event === 'invoice.issued');
  for (let i = 0; i < 25 && !invHit; i++) { await new Promise(s => setTimeout(s, 200)); invHit = received.find(x => x.event === 'invoice.issued'); }
  ok('收到 invoice.issued 事件', !!invHit, received.map(x => x.event));
  r = await call('GET', '/api/notifications', null, tok);
  ok('站内通知可达（发票已开具）', (r.json.items || []).some(n => n.kind === 'invoice'), (r.json.items || []).map(n => n.kind));

  console.log('\n[7] AI 模型配置（真实读取 + 不回显密钥）');
  r = await call('GET', '/api/admin/llm/config', null, adminTok);
  ok('llm config 200', r.status === 200 && r.json.ok, r.json);
  ok('供应商可选', Array.isArray(r.json.providers) && r.json.providers.length >= 4, r.json.providers && r.json.providers.length);
  ok('密钥不回显（只给掩码）', !(r.json.api_key_masked || '').replace(/^\*+/, '').length || (r.json.api_key_masked || '').indexOf('****') === 0, r.json.api_key_masked);
  ok('配置来源标注', ['db', 'env', 'none'].indexOf(r.json.api_key_source) >= 0, r.json.api_key_source);
  r = await call('POST', '/api/admin/llm/test', {}, adminTok);
  ok('连通测试真实返回', r.status === 200 && typeof r.json.ok === 'boolean' && typeof r.json.ms === 'number', r.json);
  r = await call('GET', '/api/admin/llm/usage?days=30', null, adminTok);
  ok('用量统计可读', r.status === 200 && r.json.summary && typeof r.json.summary.total_calls === 'number', r.json.summary && r.json.summary.total_calls);

  console.log('\n[8] 清理');
  await pool.query("DELETE FROM accounts WHERE username=? AND type='advertiser'", [USER]);
  await pool.query('DELETE FROM ticket WHERE owner=?', [ADV]);
  await pool.query('DELETE FROM webhook_endpoint WHERE owner=?', [ADV]);
  await pool.query('DELETE FROM webhook_delivery WHERE endpoint_id NOT IN (SELECT id FROM webhook_endpoint)');
  await pool.query('DELETE FROM invoice_request WHERE advertiser=?', [ADV]);
  await pool.query('DELETE FROM notification WHERE recipient=?', [ADV]);
  await pool.query('DELETE FROM adv_balance WHERE advertiser=?', [ADV]).catch(() => {});
  await pool.query('DELETE FROM adv_recharge WHERE advertiser=?', [ADV]).catch(() => {});
  await pool.query('DELETE FROM advertiser_profile WHERE advertiser=?', [ADV]).catch(() => {});
  hookSrv.close();
  console.log('  已清理', USER);

  console.log('\n==== ' + PASS + ' PASS / ' + FAIL + ' FAIL ====');
  process.exit(FAIL ? 1 : 0);
})().catch(e => { console.error('脚本异常：', e); process.exit(1); });
