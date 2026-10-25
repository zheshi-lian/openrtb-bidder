/* routes_disputes.js —— 客户诉求域（争议申诉 · 运营处理 · 媒体屏蔽广告主）
 * 2026-10-25 从 server.js 拆出。行为不变：块体逐字节搬运，原位置 mount（Express 注册顺序不变）。 */
'use strict';
const security = require('./security');

let app, pool;
function mount(c) {
  app = c.app; pool = c.pool;
// ══════════ 客户诉求链路（此前三条都只写 localStorage / 只 alert，等于"客户说了没人接"）══════════
// 1) 争议申诉：广告主对某条计划/某次扣费有异议。运营在工单里能看到并回复。
app.post('/api/disputes', security.requireAuth('advertiser', 'publisher', 'admin'), async (req, res) => {
  const b = req.body || {};
  if (!b.subject) return res.status(400).json({ error: 'subject required' });
  try {
    const [r] = await pool.query(
      `INSERT INTO disputes (scope,scope_id,subject,body,related_type,related_id,priority,created_by)
       VALUES (?,?,?,?,?,?,?,?)`,
      [req.account.t, req.account.s, String(b.subject).slice(0, 190), String(b.body || '').slice(0, 4000),
        String(b.related_type || ''), String(b.related_id || ''), String(b.priority || 'normal'), req.account.s]);
    // 同步进工单流：运营只盯一个 inbox，不会漏
    const [t] = await pool.query(
      `INSERT INTO tickets (scope,scope_id,category,priority,subject,body,created_by,channel)
       VALUES (?,?,?,?,?,?,?, 'dispute')`,
      [req.account.t, req.account.s, 'dispute', String(b.priority || 'normal'),
        '[申诉] ' + String(b.subject).slice(0, 190), String(b.body || '').slice(0, 4000), req.account.s]);
    res.json({ ok: true, id: r.insertId, ticket_id: t.insertId });
  } catch (e) { res.status(500).json({ error: e.message }); }
});
app.get('/api/disputes', security.requireAuth('advertiser', 'publisher', 'admin'), async (req, res) => {
  try {
    const rows = req.account.t === 'admin'
      ? await pool.query('SELECT * FROM disputes ORDER BY updated_at DESC LIMIT 300')
      : await pool.query('SELECT * FROM disputes WHERE scope=? AND scope_id=? ORDER BY updated_at DESC LIMIT 200', [req.account.t, req.account.s]);
    res.json(rows[0]);
  } catch (e) { res.status(500).json({ error: e.message }); }
});
// 运营处理申诉：改状态 + 写处理结论（客户能在自己的申诉列表看到结论）
app.put('/api/admin/disputes/:id', security.requireAuth('admin'), async (req, res) => {
  const id = +req.params.id; const b = req.body || {};
  try {
    const set = [], v = [];
    ['status', 'priority'].forEach(f => { if (b[f] !== undefined) { set.push(f + '=?'); v.push(b[f]); } });
    if (b.resolution !== undefined) { set.push('resolution=?'); v.push(String(b.resolution).slice(0, 4000)); }
    if (!set.length) return res.json({ ok: true });
    v.push(id);
    await pool.query('UPDATE disputes SET ' + set.join(',') + ' WHERE id=?', v);
    res.json({ ok: true });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// 2) 媒体屏蔽广告主：媒体有权拉黑某个广告主，其创意不再参与本站竞价。
// 此前只写 localStorage 并 alert"运营端没有入口接收它"——客户操作当场丢失。
app.post('/api/publisher/block-advertiser', security.requireAuth('publisher', 'admin'), async (req, res) => {
  const dom = req.account.t === 'admin' ? String((req.body || {}).publisher || '') : req.account.s;
  const adv = String((req.body || {}).advertiser || '').trim();
  if (!dom || !adv) return res.status(400).json({ error: 'publisher,advertiser required' });
  try {
    await pool.query(
      `INSERT INTO pub_advertiser_block (publisher,advertiser,reason,created_by) VALUES (?,?,?,?)
       ON DUPLICATE KEY UPDATE reason=VALUES(reason)`,
      [dom, adv, String((req.body || {}).reason || '').slice(0, 400), req.account.s]);
    res.json({ ok: true, publisher: dom, advertiser: adv });
  } catch (e) { res.status(500).json({ error: e.message }); }
});
app.get('/api/publisher/block-advertiser', security.requireAuth('publisher', 'admin'), async (req, res) => {
  const dom = req.account.t === 'admin' ? String(req.query.publisher || '') : req.account.s;
  try {
    const [rows] = await pool.query('SELECT * FROM pub_advertiser_block WHERE publisher=? ORDER BY id DESC', [dom]);
    res.json({ ok: true, publisher: dom, blocked: rows.map(r => r.advertiser) });
  } catch (e) { res.status(500).json({ error: e.message }); }
});
app.delete('/api/publisher/block-advertiser', security.requireAuth('publisher', 'admin'), async (req, res) => {
  const dom = req.account.t === 'admin' ? String(req.query.publisher || '') : req.account.s;
  const adv = String(req.query.advertiser || '');
  if (!dom || !adv) return res.status(400).json({ error: 'publisher,advertiser required' });
  try {
    await pool.query('DELETE FROM pub_advertiser_block WHERE publisher=? AND advertiser=?', [dom, adv]);
    res.json({ ok: true });
  } catch (e) { res.status(500).json({ error: e.message }); }
});
}
module.exports = { mount };
