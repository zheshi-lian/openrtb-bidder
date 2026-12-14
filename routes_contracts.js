/* routes_contracts.js —— 合同电子签模板 / 合同签署 / 运营工单 API（⑦⑧：模板 CRUD · 签署留痕 · 工单流转回复）
 * 2026-10-25 从 server.js 拆出。行为不变：块体逐字节搬运，原位置 mount（Express 注册顺序不变）。 */
'use strict';
const crypto = require('crypto');
const security = require('./security');
// 2026-12-05：余额可解释性。测试资金与真实资金分开列示，历史差额走调账流水。
const fundsAudit = require('./funds_audit');
let app, pool;
function mount(c) {
  app = c.app; pool = c.pool;
// ===== ⑦ 合同 / 协议电子签模板（广告主服务协议 + 开发者分成协议 + 发票）=====
app.get('/api/admin/contract-templates', security.requireAuth('admin'), async (req, res) => {
  try { const [r] = await pool.query('SELECT * FROM contract_templates ORDER BY id DESC'); res.json(r); }
  catch (e) { res.status(500).json({ error: e.message }); }
});
app.post('/api/admin/contract-templates', security.requireAuth('admin'), async (req, res) => {
  const b = req.body || {}; if (!b.title || !b.content) return res.status(400).json({ error: 'title,content required' });
  try {
    const [r] = await pool.query('INSERT INTO contract_templates (type,title,content,variables) VALUES (?,?,?,?)',
      [b.type || 'advertiser_service', b.title, b.content, JSON.stringify(b.variables || [])]);
    res.json({ ok: true, id: r.insertId });
  } catch (e) { res.status(500).json({ error: e.message }); }
});
app.delete('/api/admin/contract-templates/:id', security.requireAuth('admin'), async (req, res) => {
  try { await pool.query('DELETE FROM contract_templates WHERE id=?', [+req.params.id]); res.json({ ok: true }); }
  catch (e) { res.status(500).json({ error: e.message }); }
});
// 由模板生成合同（填变量），状态置为待签署
app.post('/api/contracts', security.requireAuth('admin', 'advertiser', 'publisher'), async (req, res) => {
  const b = req.body || {}; const tplId = +b.template_id; if (!tplId) return res.status(400).json({ error: 'template_id required' });
  try {
    const [[tpl]] = await pool.query('SELECT * FROM contract_templates WHERE id=?', [tplId]);
    if (!tpl) return res.status(404).json({ error: 'template not found' });
    const scope = req.account.t, scopeId = req.account.s, vars = b.variables || {};
    let rendered = tpl.content;
    Object.keys(vars).forEach(k => { rendered = rendered.split('{{' + k + '}}').join(vars[k]); });
    const [r] = await pool.query('INSERT INTO contracts (scope,scope_id,type,template_id,title,rendered,status) VALUES (?,?,?,?,?,?,?)',
      [scope, scopeId, tpl.type, tpl.id, tpl.title, rendered, 'sent']);
    res.json({ ok: true, id: r.insertId });
  } catch (e) { res.status(500).json({ error: e.message }); }
});
app.get('/api/contracts', security.requireAuth('admin', 'advertiser', 'publisher'), async (req, res) => {
  try {
    const [r] = req.account.t === 'admin'
      ? await pool.query('SELECT * FROM contracts ORDER BY id DESC LIMIT 200')
      : await pool.query('SELECT * FROM contracts WHERE scope=? AND scope_id=? ORDER BY id DESC', [req.account.t, req.account.s]);
    res.json(r);
  } catch (e) { res.status(500).json({ error: e.message }); }
});
app.get('/api/contracts/:id', security.requireAuth('admin', 'advertiser', 'publisher'), async (req, res) => {
  try { const [[c]] = await pool.query('SELECT * FROM contracts WHERE id=?', [+req.params.id]); if (!c) return res.status(404).json({ error: 'not found' }); res.json(c); }
  catch (e) { res.status(500).json({ error: e.message }); }
});
// 电子签：记录签署人与 HMAC 签名（内容 + 签署人 + 时间 可验真），状态置为 signed
app.post('/api/contracts/:id/sign', security.requireAuth('admin', 'advertiser', 'publisher'), async (req, res) => {
  const b = req.body || {}; const id = +req.params.id;
  try {
    const [[c]] = await pool.query('SELECT * FROM contracts WHERE id=?', [id]); if (!c) return res.status(404).json({ error: 'not found' });
    if (c.status === 'signed') return res.status(400).json({ error: '已签署' });
    const name = String(b.signer_name || req.account.s || '').trim();
    const email = String(b.signer_email || '').trim();
    const sig = crypto.createHmac('sha256', process.env.CONTRACT_SECRET || 'applink-contract-secret').update(id + '|' + name + '|' + email + '|' + c.rendered).digest('hex');
    await pool.query("UPDATE contracts SET status='signed', signer_name=?, signer_email=?, signature=?, signed_at=NOW() WHERE id=?", [name, email, sig, id]);
    await security.logAudit(req, 'contract:sign', 'contract#' + id, name);
    res.json({ ok: true, signature: sig });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// ===== ⑧ 运营工单系统（简化版：分类 + 流转 + 关闭 + 回复）=====
app.post('/api/tickets', security.requireAuth('admin', 'advertiser', 'publisher'), async (req, res) => {
  const b = req.body || {}; if (!b.subject) return res.status(400).json({ error: 'subject required' });
  try {
    const [r] = await pool.query('INSERT INTO tickets (scope,scope_id,category,priority,subject,body,created_by) VALUES (?,?,?,?,?,?,?)',
      [req.account.t, req.account.s, b.category || 'other', b.priority || 'normal', b.subject, b.body || '', req.account.s]);
    res.json({ ok: true, id: r.insertId });
  } catch (e) { res.status(500).json({ error: e.message }); }
});
app.get('/api/tickets', security.requireAuth('admin', 'advertiser', 'publisher'), async (req, res) => {
  try {
    const [r] = req.account.t === 'admin'
      ? await pool.query('SELECT * FROM tickets ORDER BY updated_at DESC LIMIT 300')
      : await pool.query('SELECT * FROM tickets WHERE scope=? AND scope_id=? ORDER BY updated_at DESC', [req.account.t, req.account.s]);
    res.json(r);
  } catch (e) { res.status(500).json({ error: e.message }); }
});
// 三角色可改工单状态（客户能自己关单/补充），但只允许动自己的工单：
// 此前是 admin-only，而 tickets.html 对三角色开放 → 客户点"更新状态"必然 403。
app.put('/api/tickets/:id', security.requireAuth('admin', 'advertiser', 'publisher'), async (req, res) => {
  const id = +req.params.id; const b = req.body || {};
  try {
    // 非 admin 只能改自己作用域内的工单（列名是 scope/scope_id，不是 owner_scope），
    // 否则一个客户能改别人的工单
    if (req.account && req.account.t !== 'admin') {
      const [[own]] = await pool.query('SELECT scope, scope_id FROM tickets WHERE id=?', [id]);
      if (!own) return res.status(404).json({ error: '工单不存在' });
      if (String(own.scope || '') !== String(req.account.t || '') ||
          String(own.scope_id || '') !== String(req.account.s || '')) {
        return res.status(403).json({ error: '只能操作自己账号下的工单' });
      }
      // 客户不能给自己指派处理人（assignee 是运营字段）
      if (b.assignee !== undefined) return res.status(403).json({ error: 'assignee 仅运营可改' });
    }
    const set = []; const v = [];
    ['status', 'assignee', 'priority', 'category'].forEach(f => { if (b[f] !== undefined) { set.push(f + '=?'); v.push(b[f]); } });
    if (b.body !== undefined) { set.push('body=?'); v.push(b.body); }
    if (!set.length) return res.json({ ok: true });
    v.push(id);
    await pool.query('UPDATE tickets SET ' + set.join(',') + ' WHERE id=?', v);
    res.json({ ok: true });
  } catch (e) { res.status(500).json({ error: e.message }); }
});
app.post('/api/tickets/:id/reply', security.requireAuth('admin', 'advertiser', 'publisher'), async (req, res) => {
  const id = +req.params.id; const msg = String((req.body || {}).message || '').trim(); if (!msg) return res.status(400).json({ error: 'message required' });
  try {
    await pool.query('INSERT INTO ticket_replies (ticket_id,sender,message) VALUES (?,?,?)', [id, req.account.s, msg]);
    // P1-NEW-04：first_reply_at = 平台侧首次回复时间（回复 SLA 度量基准）。
    // 客户自己的补充回复不计；列缺失时先补（幂等），存量工单该列为 NULL 即"从未回复过"。
    await pool.query('ALTER TABLE tickets ADD COLUMN first_reply_at TIMESTAMP NULL').catch(() => {});
    if (req.account.t === 'admin') {
      await pool.query('UPDATE tickets SET first_reply_at=COALESCE(first_reply_at, NOW()) WHERE id=? AND first_reply_at IS NULL', [id]).catch(() => {});
    }
    await pool.query('UPDATE tickets SET status=?, updated_at=NOW() WHERE id=?', ['pending', id]).catch(() => {});
    res.json({ ok: true });
  } catch (e) { res.status(500).json({ error: e.message }); }
});
app.get('/api/tickets/:id/replies', security.requireAuth('admin', 'advertiser', 'publisher'), async (req, res) => {
  try { const [r] = await pool.query('SELECT * FROM ticket_replies WHERE ticket_id=? ORDER BY id ASC', [+req.params.id]); res.json(r); }
  catch (e) { res.status(500).json({ error: e.message }); }
});

// ===== ② 广告主余额 / 充值（对标 Mintegral「获取账户余额」）=====
app.get('/api/advertiser/balance', security.requireAuth('admin', 'advertiser'), async (req, res) => {
  try {
    const adv = (req.account.t === 'advertiser') ? req.account.s : String(req.query.advertiser || '').trim();
    // 2026-11-20 走查 P2：admin（scope=*）不带 ?advertiser= 时此前 400——campaigns 开投清单
    // 把 400 当 0 处理，渲染出「账户余额 ¥0.00（余额为 0 时计划不参拍）」伪告警（admin 名下
    // 根本没有单一余额主体，计划数却统计得到，前后矛盾）。改为显式 200 + balance_cny:null，
    // 语义="管理员代投放视角，余额按所选广告主主体计，无默认主体"——前端据 null 换提示文案。
    if (!adv) {
      return res.json({ advertiser: null, balance_cny: null, recharges: [],
        note: '管理员视角：余额按「广告主主体名」记账，请带 ?advertiser=主体名 查询指定账户；建计划后参拍扣的是计划所属主体的余额。' });
    }
    const [[b]] = await pool.query('SELECT balance_micros FROM adv_balance WHERE advertiser=?', [adv]);
    const [logs] = await pool.query('SELECT amount_micros,operator,note,created_at FROM adv_recharge WHERE advertiser=? ORDER BY id DESC LIMIT 20', [adv]);
    const funds = await fundsAudit.breakdown(pool, adv).catch(() => null);
    res.json({ advertiser: adv, balance_cny: ((b && Number(b.balance_micros)) || 0) / 1e6,
      funds,
      recharges: logs.map(x => ({ amount_cny: Number(x.amount_micros) / 1e6, operator: x.operator, note: x.note, created_at: x.created_at })) });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// 2026-12-05：登记余额调账（只记录、不改余额）。用于把历史直接写 adv_balance 的差额纳入可解释口径。
// ref 唯一，重复提交幂等；金额可正可负，单位 micros。
app.post('/api/admin/balance-adjustment', security.requireAuth('admin'), async (req, res) => {
  const b = req.body || {};
  try {
    const funds = await fundsAudit.recordAdjustment(pool, {
      advertiser: b.advertiser, amount_micros: b.amount_micros,
      reason: b.reason, ref: b.ref, created_by: (req.account && req.account.u) || 'admin',
    });
    res.json({ ok: true, funds });
  } catch (e) { res.status(400).json({ error: e.message }); }
});
}
module.exports = { mount };
