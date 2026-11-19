/* routes_payout.js —— 媒体收款与提现 API（③ 收款信息 upsert · 概览 · 可提余额 · 提现申请/审批 · 广告收益明细）
 * 2026-10-25 从 server.js 拆出。行为不变：块体逐字节搬运，原位置 mount（Express 注册顺序不变）。 */
'use strict';
const billing = require('./billing');
const security = require('./security');
const trust = require('./trust');
let app, pool, rate, publisherOrApiKey, requireSecretKey;
function mount(c) {
  app = c.app; pool = c.pool; rate = c.rate; publisherOrApiKey = c.publisherOrApiKey; requireSecretKey = c.requireSecretKey;
app.get('/api/publisher/payment', publisherOrApiKey, requireSecretKey, async (req, res) => {
  try {
    const dom = (req.account.t === 'publisher') ? req.account.s : String(req.query.domain || '').trim();
    if (!dom) return res.status(400).json({ error: 'domain 必填' });
    const [[p]] = await pool.query('SELECT domain,name,payee_name,payee_type,payee_account,invoice_title,tax_no,tax_form_type,tax_form_url,currency,bank_name,swift_iban FROM publishers WHERE domain=?', [dom]);
    if (!p) return res.status(404).json({ error: 'publisher not found' });
    res.json(p);
  } catch (e) { res.status(500).json({ error: e.message }); }
});
async function upsertPublisherPayment(req, res) {
  const b = req.body || {};
  const dom = (req.account.t === 'publisher') ? req.account.s : String(b.domain || '').trim();
  if (!dom) return res.status(400).json({ error: 'domain 必填' });
  try {
    if (req.account.t === 'publisher' && dom !== req.account.s) return res.status(403).json({ error: '无权修改他人收款信息' });
    await pool.query('UPDATE publishers SET payee_name=?,payee_type=?,payee_account=?,invoice_title=?,tax_no=?,tax_form_type=?,tax_form_url=?,currency=?,bank_name=?,swift_iban=? WHERE domain=?',
      [String(b.payee_name || '').trim(), String(b.payee_type || '').trim(), String(b.payee_account || '').trim(),
       String(b.invoice_title || '').trim(), String(b.tax_no || '').trim(),
       String(b.tax_form_type || '').trim().slice(0, 32), String(b.tax_form_url || '').trim().slice(0, 512),
       String(b.currency || 'CNY').trim().toUpperCase().slice(0, 8),
       String(b.bank_name || '').trim().slice(0, 128), String(b.swift_iban || '').trim().slice(0, 64), dom]);
    await security.logAudit(req, 'publisher:payment', dom, '');
    res.json({ ok: true });
  } catch (e) { res.status(500).json({ error: e.message }); }
}
app.put('/api/publisher/payment', publisherOrApiKey, requireSecretKey, upsertPublisherPayment);
app.post('/api/publisher/payment', publisherOrApiKey, requireSecretKey, upsertPublisherPayment);

// ===== P2 媒体自助出款（提现）：媒体发起 → 平台审批/出款，全程留痕 =====
// 此前媒体只能在报表里"看到赚了多少"，出款全靠线下找运营；现在余额、在途、申请、审批状态全在链路上。
// ── 提现规则（P1-NEW-01：此前只存在于人的记忆里，代码与页面都没定义）──
//   ① 最低提现额 ¥100：低于该额度的出款单人工核对成本高于金额本身；
//   ② 结算节奏：每月 15 日统一出款上月已审批（approved）的出款单；
//   ③ 前置门禁（SSP-04）：收款信息已填 + 绑定账号邮箱已验证——与广告主侧
//      producing/apply 的邮箱门禁同一安全级别（资金出口两侧对齐）。
const PAYOUT_MIN_CNY = Number(process.env.PAYOUT_MIN_CNY || 100);
const PAYOUT_SETTLE_DAY = 15;   // 每月几号批量出款（人工触发，这里只做口径透出）
function payoutRules() {
  return { payout_min_cny: PAYOUT_MIN_CNY, settlement_day_of_month: PAYOUT_SETTLE_DAY,
    settlement_note: '每月 ' + PAYOUT_SETTLE_DAY + ' 日统一出款上月的已审批出款单；单笔最低 ¥' + PAYOUT_MIN_CNY };
}
async function publisherEmailVerified(dom) {
  // 返回：1=已验证 0=未验证 null=无绑定账号（管理员代建/纯 api_key 的存量媒体，不强拦）
  try {
    const [[a]] = await pool.query("SELECT email_verified FROM accounts WHERE type='publisher' AND scope=? LIMIT 1", [dom]);
    return a ? (Number(a.email_verified) === 1 ? 1 : 0) : null;
  } catch (e) { return null; }
}
async function publisherWithdrawable(domain) {
  const acc = await billing.getAccount('publisher', domain).catch(() => null);
  const accrued = Number((acc && (acc.balance_micros !== undefined ? acc.balance_micros : acc.balance)) || 0);
  const [[pend]] = await pool.query("SELECT COALESCE(SUM(amount_micros),0) amt FROM payout_request WHERE publisher=? AND status IN ('pending','approved')", [domain]).catch(() => [[{ amt: 0 }]]);
  return { accruedMicros: accrued, pendingMicros: Number((pend && pend.amt) || 0), availableMicros: Math.max(0, accrued - Number((pend && pend.amt) || 0)) };
}
// ===== 媒体侧：结算/审核状态聚合视图（前端 pub-review.html loadReview() 调用）=====
// 对齐 AppLovin MAX 的 publisher policies 页：一个端点拿全 review_status / review_note / 收款 / 供给链授权链。
app.get('/api/publisher/overview', publisherOrApiKey, async (req, res) => {
  const dom = (req.account.t === 'publisher') ? req.account.s : String(req.query.publisher || '').trim();
  if (!dom) return res.status(400).json({ error: 'publisher required' });
  if (req.account.t !== 'publisher' && req.account.t !== 'admin') return res.status(403).json({ error: '无权查看' });
  try {
    const [[row]] = await pool.query('SELECT name, review_status, review_note, reviewed_at, payee_type, payee_account FROM publishers WHERE domain=?', [dom]);
    if (!row) return res.status(404).json({ error: 'publisher not found' });
    const payeeReady = !!(row.payee_type && row.payee_account);
    const review_status = row.review_status || 'pending';
    res.json({
      domain: dom,
      name: row.name,
      review_status,
      review_note: row.review_note || '',
      reviewed_at: row.reviewed_at ? new Date(Number(row.reviewed_at)).toISOString().slice(0, 19).replace('T', ' ') : '',
      payment_status: payeeReady ? 'active' : 'inactive',
      payee_type: row.payee_type,
      authorized: null,  // 前端另有 /api/trust/status 查授权链
    });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

app.get('/api/publisher/payout/balance', publisherOrApiKey, requireSecretKey, async (req, res) => {

  const dom = (req.account.t === 'publisher') ? req.account.s : String(req.query.publisher || '').trim();
  if (!dom) return res.status(400).json({ error: 'publisher 必填' });
  if (req.account.t === 'publisher' && dom !== req.account.s) return res.status(403).json({ error: '无权查看他人余额' });
  try {
    const w = await publisherWithdrawable(dom);
    const [[pay]] = await pool.query('SELECT payee_name,payee_account,bank_name,currency FROM publishers WHERE domain=?', [dom]).catch(() => [[{}]]);
    // D1（需求 v1）：未填收款信息时"有余额但提不出"是最容易激怒开发者的形态。
    // 保留 available_cny 原义（账面可提，不动既有字段语义），新增 withdrawable_cny（实际可提）
    // 与 block_reason：前端只要读 withdrawable_cny，就不会再显示一个点了必失败的提现按钮。
    const payeeReady = !!(pay && pay.payee_account);
    const emailOk = await publisherEmailVerified(dom);          // 1/0/null（null=无绑定账号，不强拦）
    const overMin = w.availableMicros >= PAYOUT_MIN_CNY * 1e6;  // 低于最低提现额时按钮置灰而非点了报错
    res.json(Object.assign({
      publisher: dom, accrued_cny: w.accruedMicros / 1e6, pending_cny: w.pendingMicros / 1e6,
      available_cny: w.availableMicros / 1e6,
      withdrawable_cny: (payeeReady && overMin) ? w.availableMicros / 1e6 : 0,
      payee_ready: payeeReady,
      email_verified: emailOk,
      over_payout_min: overMin,
      block_reason: !payeeReady ? 'PAYEE_NOT_READY' : (emailOk === 0 ? 'EMAIL_NOT_VERIFIED' : (!overMin ? 'BELOW_PAYOUT_MIN' : '')),
      block_hint: !payeeReady ? '请先填写收款信息（结算页 → 收款账户），否则出款单不会受理'
        : (emailOk === 0 ? '请先完成账号邮箱验证（账号设置 → 邮箱验证），再发起提现'
        : (!overMin ? '可提余额未达最低提现额 ¥' + PAYOUT_MIN_CNY : '')),
      cta: payeeReady ? null : { label: '去填写收款信息', href: '/publisher.html#payout' },
      payee: pay || {} }, payoutRules()));
  } catch (e) { res.status(500).json({ error: e.message }); }
});
app.post('/api/publisher/payout-request', publisherOrApiKey, requireSecretKey, async (req, res) => {
  const dom = (req.account.t === 'publisher') ? req.account.s : String((req.body || {}).publisher || '').trim();
  if (!dom) return res.status(400).json({ error: 'publisher 必填' });
  if (req.account.t === 'publisher' && dom !== req.account.s) return res.status(403).json({ error: '无权代他人发起出款' });
  const amount = Math.round(Number((req.body || {}).amount_cny) * 1e6);
  if (!(amount > 0)) return res.status(400).json({ error: 'amount_cny 必须大于 0' });
  if (amount < PAYOUT_MIN_CNY * 1e6) {
    return res.status(400).json({ error: '单笔提现最低 ¥' + PAYOUT_MIN_CNY + '（当前规则见 /api/publisher/payout/balance 的 payout_min_cny）', code: 'BELOW_PAYOUT_MIN' });
  }
  try {
    const w = await publisherWithdrawable(dom);
    if (amount > w.availableMicros) {
      return res.status(400).json({ error: '可提余额不足（当前可提 ' + (w.availableMicros / 1e6).toFixed(2) + ' 元）' });
    }
    const [[pay]] = await pool.query('SELECT payee_account FROM publishers WHERE domain=?', [dom]).catch(() => [[{}]]);
    if (!pay || !pay.payee_account) return res.status(400).json({ error: '请先完善收款信息（结算页 → 收款账户）' });
    // SSP-04：绑定账号邮箱未验证时拦截（无绑定账号的存量媒体 api_key 链路不强拦）
    const emailOk = await publisherEmailVerified(dom);
    if (emailOk === 0) {
      return res.status(400).json({ error: '请先完成账号邮箱验证，再发起提现（账号设置 → 邮箱验证）', code: 'EMAIL_NOT_VERIFIED' });
    }
    const [r] = await pool.query('INSERT INTO payout_request (publisher,amount_micros,status,payee_account,note) VALUES (?,?,?,?,?)',
      [dom, amount, 'pending', String(pay.payee_account), String((req.body || {}).note || '').slice(0, 255)]);
    res.json(Object.assign({ ok: true, id: r.insertId, amount_cny: amount / 1e6, status: 'pending' }, payoutRules()));
  } catch (e) { res.status(500).json({ error: e.message }); }
});
app.get('/api/publisher/payout-requests', publisherOrApiKey, requireSecretKey, async (req, res) => {
  const dom = (req.account.t === 'publisher') ? req.account.s : String(req.query.publisher || '').trim();
  if (!dom) return res.status(400).json({ error: 'publisher 必填' });
  if (req.account.t === 'publisher' && dom !== req.account.s) return res.status(403).json({ error: '无权查看他人出款单' });
  try {
    const [rows] = await pool.query('SELECT id,amount_micros,status,payee_account,note,admin_note,created_at,updated_at FROM payout_request WHERE publisher=? ORDER BY id DESC LIMIT 100', [dom]);
    res.json({ publisher: dom, items: rows.map(x => Object.assign({}, x, { amount_cny: Number(x.amount_micros) / 1e6 })) });
  } catch (e) { res.status(500).json({ error: e.message }); }
});
// R3 月结单（媒体侧）：按自然月聚合分成计提流水（billing_txn ACCRUE，与余额流水同源）。
// 口径=计提≠到账：出款按「单笔 ¥100 起 + 每月 15 日出上月已审批单」节奏，见 pub-account 结算概览。
app.get('/api/publisher/statement', publisherOrApiKey, async (req, res) => {
  const dom = (req.account.t === 'publisher') ? req.account.s : String(req.query.publisher || '').trim();
  if (!dom) return res.status(400).json({ error: 'publisher 必填' });
  if (req.account.t === 'publisher' && dom !== req.account.s) return res.status(403).json({ error: '无权查看他人月结单' });
  const _m = String(req.query.month || '').trim();
  const days = Math.min(365, Math.max(1, Number(req.query.days) || 30));
  let from, to, month = null;
  if (/^\d{4}-\d{2}$/.test(_m)) {
    const [yy, mm] = _m.split('-').map(Number);
    from = new Date(Date.UTC(yy, mm - 1, 1));
    to = new Date(Date.UTC(yy, mm, 1));
    month = _m;
  } else {
    from = new Date(Date.now() - days * 86400000);
    to = new Date(Date.now() + 86400000);
  }
  try {
    const [rows] = await pool.query(
      `SELECT DATE(created_at) d, COALESCE(SUM(amount_micros),0) micros, COUNT(*) n
         FROM billing_txn
        WHERE party_type='publisher' AND party=? AND kind='ACCRUE' AND created_at >= ? AND created_at < ?
        GROUP BY DATE(created_at) ORDER BY d DESC LIMIT 400`, [dom, from, to]);
    const [[prow]] = await pool.query('SELECT payout_rate, review_status FROM publishers WHERE domain=?', [dom]).catch(() => [[]]);
    const [[bal]] = await pool.query(
      `SELECT COALESCE(SUM(amount_micros),0) micros FROM billing_txn
        WHERE party_type='publisher' AND party=? AND kind='ACCRUE' AND created_at >= ? AND created_at < ?`, [dom, from, to]).catch(() => [[]]);
    const totalMicros = Number(bal && bal.micros) || 0;
    res.json({
      ok: true, publisher: dom, month,
      payout_rate: Number(prow && prow.payout_rate) || 0,
      review_status: (prow && prow.review_status) || '',
      period: { from: from.toISOString().slice(0, 10), to: to.toISOString().slice(0, 10) },
      total_accrual_cny: +(totalMicros / 1e6).toFixed(4),
      by_day: rows.map(r => ({ d: r.d, accrual_cny: +((Number(r.micros) || 0) / 1e6).toFixed(4), entries: Number(r.n) })),
      caliber_note: '口径：分成实时计提（billing_txn ACCRUE，与账户余额流水同源）；计提 ≠ 到账，出款按单笔 ¥100 起、每月 15 日出上月已审批单。',
    });
  } catch (e) { res.status(500).json({ error: e.message }); }
});
// 管理员：出款单审批与出款（批准=冻结额度；出款=实际冲减媒体应付）
app.get('/api/admin/payout-requests', security.requireAdmin('payout'), async (req, res) => {
  try {
    const st = String(req.query.status || '').trim();
    const [rows] = await pool.query('SELECT * FROM payout_request' + (st ? ' WHERE status=?' : '') + ' ORDER BY id DESC LIMIT 200', st ? [st] : []);
    res.json({ items: rows.map(x => Object.assign({}, x, { amount_cny: Number(x.amount_micros) / 1e6 })) });
  } catch (e) { res.status(500).json({ error: e.message }); }
});
app.put('/api/admin/payout-request/:id', security.requireAdmin('payout'), async (req, res) => {
  const id = Number(req.params.id) || 0;
  const act = String((req.body || {}).action || '').toLowerCase();
  const note = String((req.body || {}).note || '').slice(0, 255);
  if (['approve', 'reject', 'paid'].indexOf(act) < 0) return res.status(400).json({ error: 'action 必填：approve / reject / paid' });
  try {
    const [[row]] = await pool.query('SELECT publisher,amount_micros,status FROM payout_request WHERE id=?', [id]);
    if (!row) return res.status(404).json({ error: 'not found' });
    // 状态机闸门（2026-10-27，防重复打款）：pending→approve/reject；approved→paid；paid/rejected 终态。
    // 此前无校验：同一单重复点 paid 会多次 accruePublisher 负计提（真金白银重复冲减），
    // 且 paid 之后还能改回 rejected 而已冲减的应付不回滚。
    const expected = act === 'paid' ? 'approved' : 'pending';
    const next = act === 'approve' ? 'approved' : (act === 'reject' ? 'rejected' : 'paid');
    if (row.status !== expected) {
      return res.status(409).json({ ok: false, error: '状态已变更（当前 ' + row.status + '）', current: row.status,
        hint: act === 'paid' ? '必须先 approve 再标记 paid；paid/rejected 是终态不可再改' : '该单已处理，请刷新列表' });
    }
    // 条件更新（WHERE status=expected）兜底并发双击：两个请求只有一个能改成功
    const [u] = await pool.query('UPDATE payout_request SET status=?, admin_note=? WHERE id=? AND status=?', [next, note, id, expected]);
    if (!Number(u.affectedRows)) return res.status(409).json({ ok: false, error: '状态已变更，请刷新' });
    // 出款完成 → 冲减媒体应付（负值计提 = 减少应付）。失败不再静默：写入响应与审计，人工补账有据可查。
    let accrueWarn = '';
    if (act === 'paid') {
      try {
        const acc = await billing.accruePublisher(row.publisher, -Number(row.amount_micros), 'PAYOUT:' + id);
        if (!acc || !acc.ok) accrueWarn = '（警告：应付冲减未确认，请人工核对 billing_account）';
      } catch (e2) { accrueWarn = '（警告：应付冲减失败 ' + e2.message + '，请人工核对）'; }
    }
    await security.logAudit(req, 'payout:' + act, 'payout#' + id, row.publisher + ' ' + (Number(row.amount_micros) / 1e6).toFixed(2) + '元' + (note ? ' | ' + note : ''));
    res.json({ ok: true, id, status: next, warn: accrueWarn || undefined });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// ===== P2 用户级收入回传（对齐 AppLovin Ad Revenue API：impression-level revenue）=====
// 媒体把自己的广告收入按用户/曝光粒度回传给归因平台或自建数仓，必须能查到"每一次曝光我赚了多少"。
app.post('/api/publisher/ad-revenue', publisherOrApiKey, async (req, res) => {
  const dom = (req.account.t === 'publisher') ? req.account.s : String((req.body || {}).publisher || '').trim();
  if (!dom) return res.status(400).json({ error: 'publisher 必填' });
  if (req.account.t === 'publisher' && dom !== req.account.s) return res.status(403).json({ error: '无权查询他人收入明细' });
  const impIds = (((req.body || {}).imp_ids) || []).map(String).filter(Boolean).slice(0, 500);
  if (!impIds.length) return res.status(400).json({ error: 'imp_ids 必填（最多 500 条）' });
  try {
    const [[p]] = await pool.query('SELECT payout_rate FROM publishers WHERE domain=?', [dom]);
    const rate = Number(p && p.payout_rate) || 0.7;
    const [rows] = await pool.query(
      'SELECT imp_id,req_id,campaign_id,ad_unit_id,price_micros,created_at FROM bid_win_log WHERE publisher=? AND billable=1 AND (is_test=0 OR is_test IS NULL) AND imp_id IN (' + impIds.map(() => '?').join(',') + ')',
      [dom].concat(impIds));
    res.json({
      publisher: dom, payout_rate: rate, currency: 'CNY',
      items: rows.map(r => ({
        imp_id: r.imp_id, req_id: r.req_id, campaign_id: r.campaign_id, ad_unit_id: r.ad_unit_id,
        gross_micros: Number(r.price_micros) || 0,
        revenue_micros: Math.round((Number(r.price_micros) || 0) * rate),   // 媒体实收
        revenue_cny: +(((Number(r.price_micros) || 0) * rate) / 1e6).toFixed(6),
        created_at: r.created_at,
      })),
    });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

}
module.exports = { mount };
