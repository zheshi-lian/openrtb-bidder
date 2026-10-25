/* routes_billing_console.js —— 计费闭环控制台（账户/充值/开票/收款/账期/账龄，运营侧 Point 6）
 * 2026-10-25 从 server.js 拆出。行为不变：块体逐字节搬运，原位置 mount（Express 注册顺序不变）。
 * 注意：与 routes_billing_admin.js（充值审批，init 链挂载）不重叠——本模块是 /api/billing/* 结算中心。 */
'use strict';
const billing = require('./billing');
const security = require('./security');

let app;
function mount(c) {
  app = c.app;
// ===== 计费闭环：账户 / 充值 / 开票 / 收款 / 账龄 =====
app.post('/api/billing/account', async (req, res) => {
  const b = req.body || {};
  if (!b.party) return res.status(400).json({ error: 'party required' });
  try { res.json(await billing.ensureAccount(b.partyType || 'advertiser', b.party, b)); }
  catch (e) { res.status(500).json({ error: e.message }); }
});
app.get('/api/billing/accounts', async (req, res) => {
  try { res.json(await billing.listAccounts(req.query.partyType || 'advertiser')); }
  catch (e) { res.status(500).json({ error: e.message }); }
});
app.post('/api/billing/topup', async (req, res) => {
  const b = req.body || {};
  try { res.json(await billing.topUp(b.partyType || 'advertiser', b.party, b.micros || 0, b.ref || '')); }
  catch (e) { res.status(500).json({ error: e.message }); }
});
app.post('/api/billing/invoice', async (req, res) => {
  const b = req.body || {};
  if (!b.party || !b.start || !b.end) return res.status(400).json({ error: 'party,start,end required' });
  try { res.json(await billing.issueInvoice(b.partyType || 'advertiser', b.party, b.start, b.end, b)); }
  catch (e) { res.status(500).json({ error: e.message }); }
});
app.post('/api/billing/close-period', async (req, res) => {
  const b = req.body || {};
  if (!b.start || !b.end) return res.status(400).json({ error: 'start,end required' });
  try { res.json(await billing.closePeriod(b.start, b.end, b)); }
  catch (e) { res.status(500).json({ error: e.message }); }
});
// 账单列表：此前无鉴权且按查询参数任意取 party → 任何人可拉到全平台账单。
// 现在必须登录，且广告主只能看自己这一方（管理员可查任意）。
app.get('/api/billing/invoices', security.requireAuth(), async (req, res) => {
  const t = req.account.t;
  const q = { partyType: req.query.partyType, party: req.query.party, status: req.query.status };
  if (t === 'advertiser') { q.partyType = 'advertiser'; q.party = req.account.s; }
  else if (t === 'publisher') { q.partyType = 'publisher'; q.party = req.account.s; }
  else if (t !== 'admin') return res.status(403).json({ error: 'forbidden' });
  try { res.json(await billing.listInvoices(q)); }
  catch (e) { res.status(500).json({ error: e.message }); }
});
app.get('/api/billing/invoice/:no', async (req, res) => {
  try {
    const inv = await billing.getInvoice(req.params.no);
    if (!inv) return res.status(404).json({ error: 'not found' });
    res.json(inv);
  } catch (e) { res.status(500).json({ error: e.message }); }
});
app.post('/api/billing/pay', async (req, res) => {
  const b = req.body || {};
  try { res.json(await billing.pay(b.invoice_no, b.micros, b.method || 'transfer', b.ref || '')); }
  catch (e) { res.status(500).json({ error: e.message }); }
});
app.get('/api/billing/aging', async (_, res) => {
  try { res.json(await billing.aging()); }
  catch (e) { res.status(500).json({ error: e.message }); }
});

}
module.exports = { mount };
