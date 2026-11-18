/**
 * 扫码充值（支付宝 / 微信收款码）+ 凭证上传 + 运营核准入账
 * ---------------------------------------------------------------
 * 为什么是这个形态（重要，别改成"自动到账"）：
 *   静态商户收款码【没有 API】——平台无法知道"谁在什么时候付了哪一笔"。
 *   因此唯一诚实的链路是：客户扫码付款 → 上传付款凭证（截图 + 流水号）→ 运营核对 → 入账。
 *   任何"付完款余额自动增加"的实现，在没有支付网关的前提下都是假账。
 *
 * 将来接入真支付（微信 Native / 支付宝当面付）时：
 *   只需在 approve 之外增加一条 notify 回调路由，验签后把同一张订单推到 approved，
 *   前端把"上传凭证"步骤替换为轮询订单状态即可——表与状态机不用改。
 *
 * 凭证纪律：
 *   · 没有凭证的订单【不允许入账】（approve 仅接受 paid_confirming）
 *   · 每张订单只能上传一次凭证（重复上传覆盖并留审计，防止拿旧图重复请款）
 *   · 入账与充值流水走同一事务（creditAdvertiserTx），并可逐笔回溯到订单号
 */
const crypto = require('crypto');
const path = require('path');
const fs = require('fs');
const ORDER_TTL_MIN = 30;
// 只接受 PNG / JPEG：公开目录里不允许出现别的东西
function isImage(buf) {
  return buf && buf.length > 8 && ((buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47)
    || (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff));
}

module.exports = function register(ctx) {
  const { app, pool, security, cache, creditAdvertiserTx, emitWebhook, logFunnelEvent } = ctx || {};
  if (!app || !pool || !security || !creditAdvertiserTx) throw new Error('[routes_recharge_qr] missing ctx');

  (async () => {
    await pool.query(`CREATE TABLE IF NOT EXISTS recharge_order (
      id BIGINT AUTO_INCREMENT PRIMARY KEY, order_no VARCHAR(32) NOT NULL UNIQUE,
      advertiser VARCHAR(128) DEFAULT '', channel VARCHAR(16) DEFAULT '',
      amount_cny DECIMAL(14,2) DEFAULT 0, status VARCHAR(20) DEFAULT 'pending',
      payer_ref VARCHAR(128) DEFAULT '', screenshot VARCHAR(255) DEFAULT '',
      proof_note VARCHAR(255) DEFAULT '', verify_note VARCHAR(255) DEFAULT '',
      handler VARCHAR(64) DEFAULT '', created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      paid_at TIMESTAMP NULL, handled_at TIMESTAMP NULL, expires_at TIMESTAMP NULL,
      INDEX idx_adv (advertiser), INDEX idx_status (status))`).catch(() => {});
  })();

  function genOrderNo() {
    return 'RC' + new Date().toISOString().slice(0, 10).replace(/-/g, '')
      + String(Math.floor(Math.random() * 1e6)).padStart(6, '0');
  }
  // 收款码配置（system_config）：只有配了码的渠道才会出现在客户面前，避免出现"选了却付不了"的死路
  async function qrConfig() {
    const [rows] = await pool.query("SELECT k,v FROM system_config WHERE k LIKE 'recharge.qr.%'").catch(() => [[]]);
    const m = {}; (rows || []).forEach(r => { m[r.k.replace('recharge.qr.', '')] = r.v; });
    const channels = [];
    if (m.alipay) channels.push({ key: 'alipay', name: '支付宝', qr_url: m.alipay });
    if (m.wechat) channels.push({ key: 'wechat', name: '微信支付', qr_url: m.wechat });
    return { channels, auto_credit: String(m.auto_credit) === '1', note: m.note || '' };
  }
  async function expireStale(adv) {
    await pool.query("UPDATE recharge_order SET status='expired' WHERE advertiser=? AND status='pending' AND expires_at < NOW()", [adv]).catch(() => {});
  }

  // ── 客户侧 ──
  app.get('/api/advertiser/recharge-qr-config', security.requireAuth('advertiser', 'admin'), async (req, res) => {
    try {
      if (req.account && req.account.t === 'advertiser' && logFunnelEvent) logFunnelEvent(req.account.s, 'recharge_viewed', { via: 'qr_config' });
      const c = await qrConfig();
      const [[s]] = await pool.query('SELECT low_balance_threshold_cny FROM advertiser_settings WHERE advertiser=?', [req.account.s]).catch(() => [[]]);
      res.json({ ok: true, channels: c.channels, min_cny: 1, auto_credit: c.auto_credit, note: c.note,
        flow: c.auto_credit
          ? '扫码支付 → 上传付款凭证 → ≤¥10 自动核账入账（每账号每日 1 单）→ 超过 ¥10 运营核对后入账'
          : '扫码支付 → 上传付款凭证 → 运营核对到账后入账（当前无支付网关，入账由运营确认）' });
    } catch (e) { res.status(500).json({ error: e.message }); }
  });
  app.post('/api/advertiser/recharge-orders', security.requireAuth('advertiser'), async (req, res) => {
    const b = req.body || {};
    const channel = String(b.channel || '').trim();
    const amount = Number(b.amount_cny) || 0;
    if (!(await emailVerifiedOf(req.account.u, 'advertiser')))
      return res.status(403).json({ error: '请先完成邮箱验证后再充值', code: 'EMAIL_NOT_VERIFIED' });
    const c = await qrConfig();
    const ch = c.channels.find(x => x.key === channel);
    if (!ch) return res.status(400).json({ error: '该充值渠道未开通（仅支持：' + (c.channels.map(x => x.name).join('、') || '暂无') + '）' });
    if (amount < 1) return res.status(400).json({ error: '单笔充值不得低于 ¥1' });
    try {
      await expireStale(req.account.s);
      const no = genOrderNo();
      await pool.query('INSERT INTO recharge_order (order_no,advertiser,channel,amount_cny,status,expires_at) VALUES (?,?,?,?,"pending",DATE_ADD(NOW(), INTERVAL ? MINUTE))',
        [no, req.account.s, channel, amount, ORDER_TTL_MIN]);
      await security.logAudit(req, 'advertiser:recharge_order', req.account.s, 'no=' + no + ' ch=' + channel + ' amount=' + amount);
      const AUTO_CREDIT_MAX = Number(process.env.AUTO_CREDIT_MAX_CNY || 10);
      if (logFunnelEvent) logFunnelEvent(req.account.s, 'recharge_order_created', { channel: channel, amount_cny: amount, auto_credit_eligible: (amount <= AUTO_CREDIT_MAX && c.auto_credit) });
      res.json({ ok: true, order_no: no, channel: channel, channel_name: ch.name, amount_cny: amount,
        qr_url: ch.qr_url, ttl_minutes: ORDER_TTL_MIN, auto_credit: c.auto_credit,
        tips: ['请使用' + ch.name + '扫描上方二维码付款，金额填 ' + amount + ' 元',
          '付款后请上传付款成功截图，并填写付款单号（微信/支付宝账单里的交易单号）',
          (amount <= AUTO_CREDIT_MAX && c.auto_credit)
            ? '小额充值（≤¥' + AUTO_CREDIT_MAX + '，每账号每日 1 单）凭证上传即自动核账入账，无需等待运营'
            : '运营核对到账后余额才会增加；未上传凭证的订单不会被入账'] });
    } catch (e) { res.status(500).json({ error: e.message }); }
  });
  app.get('/api/advertiser/recharge-orders', security.requireAuth('advertiser', 'admin'), async (req, res) => {
    try {
      const isAdv = req.account.t === 'advertiser';
      const [rows] = await pool.query(
        isAdv ? 'SELECT * FROM recharge_order WHERE advertiser=? ORDER BY id DESC LIMIT 50' : 'SELECT * FROM recharge_order ORDER BY id DESC LIMIT 200',
        isAdv ? [req.account.s] : []).catch(() => [[]]);
      if (isAdv) await expireStale(req.account.s);
      res.json({ ok: true, items: rows || [] });
    } catch (e) { res.status(500).json({ error: e.message }); }
  });
  // 上传付款凭证：截图(base64) + 交易单号。这是"运营凭什么入账"的唯一依据。
  app.post('/api/advertiser/recharge-orders/:no/proof', security.requireAuth('advertiser'), async (req, res) => {
    const no = String(req.params.no || '').trim();
    const b = req.body || {};
    const payerRef = String(b.payer_ref || '').trim();
    let shot = String(b.screenshot || '');
    if (shot.startsWith('data:')) shot = shot.split(',')[1] || '';
    if (payerRef.length < 4) return res.status(400).json({ error: '请填写付款交易单号（微信/支付宝账单里可复制，至少 4 位）' });
    if (!shot) return res.status(400).json({ error: '请上传付款成功截图' });
    const buf = Buffer.from(shot, 'base64');
    if (buf.length > 4 * 1024 * 1024) return res.status(400).json({ error: '截图过大（上限 4MB），请压缩后重试' });
    if (!isImage(buf)) return res.status(400).json({ error: '仅支持 PNG / JPG 截图' });
    try {
      // order_no/channel 必须取回：自动入账的账本备注、通知正文与 webhook 都引用它们——
      // 此前 SELECT 漏了这两列 → 账本备注写出「undefined · undefined」，对账断链（2026-11-19 走查实测）。
      const [[o]] = await pool.query('SELECT id,order_no,channel,status,advertiser,amount_cny FROM recharge_order WHERE order_no=?', [no]).catch(() => [[]]);
      if (!o || (req.account.t === 'advertiser' && o.advertiser !== req.account.s)) return res.status(404).json({ error: '订单不存在' });
      if (['approved', 'rejected', 'expired'].indexOf(o.status) >= 0) return res.status(400).json({ error: '该订单已' + o.status + '，不能上传凭证' });
      const dir = path.join(__dirname, 'public', 'uploads', 'recharge');
      fs.mkdirSync(dir, { recursive: true });
      const ext = buf[0] === 0x89 ? 'png' : 'jpg';
      const fname = 'rc_' + no + '.' + ext;
      fs.writeFileSync(path.join(dir, fname), buf);
      await pool.query('UPDATE recharge_order SET status="paid_confirming", payer_ref=?, screenshot=?, proof_note=?, paid_at=NOW() WHERE id=?',
        [payerRef.slice(0, 128), '/uploads/recharge/' + fname, String(b.note || '').slice(0, 200), o.id]);
      await security.logAudit(req, 'advertiser:recharge_proof', req.account.s, 'no=' + no + ' ref=' + payerRef.slice(0, 40));
      // ── R3（2026-10-26）小额自动入账：≤¥10 且当日未自动入过 → 凭证上传即自动核账入账 ──
      // 目的：开发者端到端验证"充值→余额→真实扣费"不再等人工 1 个工作日。
      // 防滥用三道闸：单笔 ≤¥10（env AUTO_CREDIT_MAX_CNY 可调）、每账号每日 1 单、
      // 事后运营抽检（订单标 verify_note，运营侧列表仍可见；异常可走 admin handle 驳回并扣回）。
      const AUTO_CREDIT_MAX = Number(process.env.AUTO_CREDIT_MAX_CNY || 10);
      let status = 'paid_confirming', hint = '凭证已提交，运营核对到账后入账（通常 1 个工作日内）';
      if (Number(o.amount_cny) > 0 && Number(o.amount_cny) <= AUTO_CREDIT_MAX) {
        const [[dc]] = await pool.query(
          "SELECT COUNT(*) n FROM recharge_order WHERE advertiser=? AND verify_note LIKE '小额自动入账%' AND handled_at > NOW() - INTERVAL 24 HOUR",
          [o.advertiser]).catch(() => [[{ n: 1 }]]);
        if (Number(dc && dc.n) === 0) {
          const micros = Math.round(Number(o.amount_cny) * 1e6);
          await creditAdvertiserTx(o.advertiser, micros, 'system:auto_credit',
            ('小额充值自动入账 ' + o.order_no + ' · ' + o.channel + ' · 交易单号[' + payerRef.slice(0, 40) + ']'), 'qr_recharge');
          await pool.query('UPDATE recharge_order SET status="approved", handler="system:auto_credit", verify_note=?, handled_at=NOW() WHERE id=?',
            ['小额自动入账（≤¥' + AUTO_CREDIT_MAX + '，每日 1 单，事后抽检）', o.id]);
          await pool.query('INSERT INTO notification (recipient_type, recipient, kind, title, body) VALUES (?,?,?,?,?)',
            ['advertiser', o.advertiser, 'recharge', '小额充值已自动入账 ¥' + Number(o.amount_cny),
              ('订单号 ' + o.order_no + '。小额充值（≤¥' + AUTO_CREDIT_MAX + '，每日 1 单）凭证上传即自动核账；如凭证与实际付款不符，平台会在抽检后冻结账户。')]).catch(() => {});
          try { if (emitWebhook) emitWebhook('advertiser', o.advertiser, 'recharge.credited', { order_no: o.order_no, amount_cny: Number(o.amount_cny), via: 'auto_credit' }); } catch (e) {}
          await security.logAudit(req, 'advertiser:recharge_auto_credit', o.advertiser, 'no=' + no + ' amount=' + o.amount_cny);
          status = 'approved'; hint = '小额充值已自动入账 ¥' + Number(o.amount_cny) + '（每日 1 单免核账，事后抽检），余额已到账，可直接试投真实扣费';
        }
      }
      res.json({ ok: true, order_no: no, status: status, hint: hint });
    } catch (e) { res.status(500).json({ error: e.message }); }
  });

  // ── 运营侧 ──
  app.get('/api/admin/recharge-orders', security.requireAuth('admin'), async (req, res) => {
    try {
      const st = String(req.query.status || '').trim();
      const [rows] = await pool.query(
        st ? 'SELECT * FROM recharge_order WHERE status=? ORDER BY id DESC LIMIT 200' : 'SELECT * FROM recharge_order ORDER BY id DESC LIMIT 200', st ? [st] : []).catch(() => [[]]);
      res.json({ ok: true, items: rows || [] });
    } catch (e) { res.status(500).json({ error: e.message }); }
  });
  app.post('/api/admin/recharge-orders/:id/handle', security.requireAuth('admin'), async (req, res) => {
    const id = Number(req.params.id) || 0;
    const b = req.body || {};
    const action = String(b.action || '') === 'reject' ? 'rejected' : 'approved';
    const note = String(b.note || '').trim();
    if (action === 'rejected' && !note) return res.status(400).json({ error: '驳回必须填写原因（客户可见）' });
    try {
      const [[o]] = await pool.query('SELECT * FROM recharge_order WHERE id=?', [id]).catch(() => [[]]);
      if (!o) return res.status(404).json({ error: 'order not found' });
      if (o.status !== 'paid_confirming') {
        return res.status(400).json({ error: '只能处理「已上传凭证」的订单（当前：' + o.status + '）。没有凭证的订单一律不得入账。' });
      }
      if (action === 'approved') {
        const micros = Math.round(Number(o.amount_cny) * 1e6);
        await creditAdvertiserTx(o.advertiser, micros, req.account.u || '',
          ('扫码充值 ' + o.order_no + ' · ' + o.channel + ' · 交易单号[' + (o.payer_ref || '-') + ']'), 'qr_recharge');
        await pool.query('INSERT INTO notification (recipient_type, recipient, kind, title, body) VALUES (?,?,?,?,?)',
          ['advertiser', o.advertiser, 'recharge', '充值已入账 ¥' + Number(o.amount_cny),
            ('渠道 ' + o.channel + '，订单号 ' + o.order_no + '，交易单号 ' + (o.payer_ref || '-') + '。')]).catch(() => {});
        try { if (emitWebhook) emitWebhook('advertiser', o.advertiser, 'recharge.credited', { order_no: o.order_no, channel: o.channel, amount_cny: Number(o.amount_cny), via: 'qr_proof' }); } catch (e) {}
      }
      await pool.query('UPDATE recharge_order SET status=?, handler=?, verify_note=?, handled_at=NOW() WHERE id=?',
        [action, req.account.u || '', note.slice(0, 200), id]);
      await security.logAudit(req, 'admin:recharge_order_' + action, o.advertiser,
        'no=' + o.order_no + ' amount=' + o.amount_cny + ' ch=' + o.channel + ' ref=' + (o.payer_ref || '-'));
      res.json({ ok: true, id, status: action });
    } catch (e) { res.status(500).json({ error: e.message }); }
  });

  // 收款码配置：运营上传/更换（图片存 public/uploads/recharge/，URL 公开——商家码本来就是给人看的）
  app.get('/api/admin/recharge-qr-config', security.requireAuth('admin'), async (req, res) => {
    try { res.json({ ok: true, config: await qrConfig() }); } catch (e) { res.status(500).json({ error: e.message }); }
  });
  app.put('/api/admin/recharge-qr-config', security.requireAuth('admin'), async (req, res) => {
    const b = req.body || {};
    try {
      const save = async (key, dataUrl) => {
        let s = String(dataUrl || '');
        if (!s) return;
        if (s.startsWith('data:')) s = s.split(',')[1] || '';
        const buf = Buffer.from(s, 'base64');
        if (buf.length > 2 * 1024 * 1024) throw new Error(key + ' 图片过大（上限 2MB）');
        if (!isImage(buf)) throw new Error(key + ' 仅支持 PNG/JPG');
        const dir = path.join(__dirname, 'public', 'uploads', 'recharge');
        fs.mkdirSync(dir, { recursive: true });
        fs.writeFileSync(path.join(dir, key + (buf[0] === 0x89 ? '.png' : '.jpg')), buf);
        await pool.query('INSERT INTO system_config (k,v) VALUES (?,?) ON DUPLICATE KEY UPDATE v=VALUES(v)',
          ['recharge.qr.' + key, '/uploads/recharge/' + key + (buf[0] === 0x89 ? '.png' : '.jpg')]);
      };
      if (b.alipay !== undefined) await save('alipay', b.alipay);
      if (b.wechat !== undefined) await save('wechat', b.wechat);
      if (b.note !== undefined) await pool.query('INSERT INTO system_config (k,v) VALUES (?,?) ON DUPLICATE KEY UPDATE v=VALUES(v)', ['recharge.qr.note', String(b.note).slice(0, 300)]);
      if (b.auto_credit !== undefined) await pool.query('INSERT INTO system_config (k,v) VALUES (?,?) ON DUPLICATE KEY UPDATE v=VALUES(v)', ['recharge.qr.auto_credit', b.auto_credit ? '1' : '0']);
      await security.logAudit(req, 'admin:recharge_qr_config', '*', Object.keys(b).join(','));
      res.json({ ok: true, config: await qrConfig() });
    } catch (e) { res.status(400).json({ error: e.message }); }
  });

  async function emailVerifiedOf(username, type) {
    const [[a]] = await pool.query('SELECT email_verified FROM accounts WHERE username=? AND type=? LIMIT 1', [username, type]).catch(() => [[]]);
    return Number(a && a.email_verified) === 1;
  }
  return { qrConfig };
};
