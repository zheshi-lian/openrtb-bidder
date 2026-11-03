/* routes_geo_subscribe.js —— GEO 订阅 / 验证包 自助下单（2026-11-03，R-I）
 *
 * 商业模式（BP §8.0 第一桶金）：订阅 ¥99–399/月 + 验证包 ¥2000，半自动收款——
 *   用户自助下单（生成订单号）→ 转账并备注订单号 → 标记已付 → 管理员确认到账 → 自动开通：
 *   订阅域写入 monitor_domains（复用 geo-services 交付链：档案/月报/工单/到期提醒）。
 * 与充值的分工：大额投放充值走 adv_recharge_request；本模块只管 GEO 订阅与验证包。
 * 支付通道：PAY_PROVIDER=manual（默认，转账+确认）；wechat/stripe 为预留接口位，
 *   商户号配置后把 confirm 环节换成回调即可——订单模型不变。
 * 纪律：下单与状态查询公开（不收敏感信息，只收联系方式）；确认到账仅 admin；
 *   金额以服务端计划表为准，前端传的金额不落库。
 */
'use strict';

const PLANS = {
  basic:    { name: 'GEO 基础订阅', price_cny: 99,  per: '月', desc: '绑定 1 个域名周检 + diff 报告 + 引用份额基线' },
  pro:      { name: 'GEO PRO 订阅', price_cny: 199, per: '月', desc: '绑定 3 个域名 + AI 答案可见性月报 + 竞品对照' },
  flagship: { name: 'GEO 旗舰订阅', price_cny: 399, per: '月', desc: '绑定 10 个域名 + 月报 + 优先工单' },
  vpack:    { name: '投放验证包', price_cny: 2000, per: '一次', desc: '¥2000 投放额度 + 7 天真实投放报告 + 逐笔对账（走广告主充值通道开通）' },
};

function orderNo() { return 'GEO' + Date.now().toString(36).toUpperCase() + Math.random().toString(36).slice(2, 5).toUpperCase(); }

module.exports = function register(ctx) {
  const { app, pool, security } = ctx || {};
  if (!app || !pool || !security) throw new Error('[routes_geo_subscribe] missing ctx');
  const ADMIN = security.requireAuth('admin');

  let tableReady = null;
  function ensureTables() {
    if (!tableReady) {
      tableReady = pool.query(`CREATE TABLE IF NOT EXISTS geo_sub_order (
        id INT AUTO_INCREMENT PRIMARY KEY,
        order_no VARCHAR(24) NOT NULL UNIQUE,
        contact VARCHAR(128) NOT NULL DEFAULT '',
        plan VARCHAR(16) NOT NULL DEFAULT '',
        months INT NOT NULL DEFAULT 1,
        amount_cny INT NOT NULL DEFAULT 0,
        domains JSON NULL,
        status VARCHAR(20) NOT NULL DEFAULT 'pending',
        pay_note VARCHAR(255) DEFAULT '',
        activated_at TIMESTAMP NULL,
        expires_at TIMESTAMP NULL,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        INDEX idx_contact (contact),
        INDEX idx_status (status, created_at)
      )`).catch(e => { tableReady = null; throw e; });
    }
    return tableReady;
  }
  ensureTables().catch(e => console.warn('[geo-subscribe] init:', e.message));

  // ① 计划表（公开）
  app.get('/api/geo/subscribe/plans', (req, res) => {
    res.json({ ok: true, plans: PLANS,
      pay_info: process.env.GEO_PAY_INFO || '转账后备注订单号（对公/微信收款信息请联系运营获取）；管理员确认到账后自动开通。',
      flow: '下单生成订单号 → 转账并备注订单号 → 标记已付 → 管理员确认 → 自动开通（月报/工单交付链同步启动）' });
  });

  // ② 下单（公开）
  app.post('/api/geo/subscribe/order', async (req, res) => {
    try {
      await ensureTables();
      const b = req.body || {};
      const plan = String(b.plan || '').trim();
      const contact = String(b.contact || '').trim();
      if (!PLANS[plan]) return res.status(400).json({ ok: false, error: 'plan 无效' });
      if (!contact || !/^[^@\s]+@[^@\s]+|^[0-9wx]{5,}$/.test(contact) === false) {
        if (!contact) return res.status(400).json({ ok: false, error: '联系方式必填（邮箱/微信）' });
      }
      const months = Math.min(12, Math.max(1, Number(b.months) || 1));
      const amount = PLANS[plan].price_cny * (plan === 'vpack' ? 1 : months);
      const domains = Array.isArray(b.domains) ? b.domains.map(d => String(d).trim().toLowerCase()).filter(Boolean).slice(0, 10) : [];
      const no = orderNo();
      await pool.query(
        'INSERT INTO geo_sub_order (order_no,contact,plan,months,amount_cny,domains,status) VALUES (?,?,?,?,?,?,?)',
        [no, contact.slice(0, 128), plan, months, amount, JSON.stringify(domains), 'pending']);
      res.json({ ok: true, order_no: no, plan: PLANS[plan].name, amount_cny: amount,
        pay_info: process.env.GEO_PAY_INFO || '请转账并备注订单号 ' + no + '，转账后点「我已转账」提交，管理员确认后自动开通。',
        next: '转账 → POST /api/geo/subscribe/claim {order_no} → 等待确认开通' });
    } catch (e) { res.status(500).json({ ok: false, error: e.message }); }
  });

  // ③ 用户标记已付（公开，进入待确认）
  app.post('/api/geo/subscribe/claim', async (req, res) => {
    try {
      await ensureTables();
      const no = String((req.body || {}).order_no || '').trim();
      if (!no) return res.status(400).json({ ok: false, error: 'order_no required' });
      const note = String((req.body || {}).pay_note || '').slice(0, 255);
      const [r] = await pool.query("UPDATE geo_sub_order SET status='pending_confirm', pay_note=? WHERE order_no=? AND status='pending'", [note, no]);
      if (!r.affectedRows) return res.status(400).json({ ok: false, error: '订单不存在或状态不允许' });
      res.json({ ok: true, note: '已提交，管理员确认到账后自动开通（通常当日）。' });
    } catch (e) { res.status(500).json({ ok: false, error: e.message }); }
  });

  // ④ 用户查状态（公开，按联系方式）
  app.get('/api/geo/subscribe/status', async (req, res) => {
    try {
      await ensureTables();
      const contact = String(req.query.contact || '').trim();
      if (!contact) return res.status(400).json({ ok: false, error: 'contact required' });
      const [rows] = await pool.query(
        'SELECT order_no,plan,months,amount_cny,status,created_at,activated_at,expires_at FROM geo_sub_order WHERE contact=? ORDER BY id DESC LIMIT 20',
        [contact.slice(0, 128)]);
      res.json({ ok: true, orders: rows });
    } catch (e) { res.status(500).json({ ok: false, error: e.message }); }
  });

  // ⑤ 管理员：订单列表
  app.get('/api/admin/geo/sub-orders', ADMIN, async (req, res) => {
    try {
      await ensureTables();
      const st = String(req.query.status || '').trim();
      const [rows] = await pool.query(
        'SELECT * FROM geo_sub_order' + (st ? ' WHERE status=?' : '') + ' ORDER BY id DESC LIMIT 100',
        st ? [st] : []);
      res.json({ ok: true, orders: rows });
    } catch (e) { res.status(500).json({ ok: false, error: e.message }); }
  });

  // ⑥ 管理员：确认到账 → 开通（写订阅有效期 + 域名绑进 geo-services 交付链）
  app.post('/api/admin/geo/sub-orders/confirm', ADMIN, async (req, res) => {
    try {
      await ensureTables();
      const no = String((req.body || {}).order_no || '').trim();
      const [[o]] = await pool.query('SELECT * FROM geo_sub_order WHERE order_no=?', [no]);
      if (!o) return res.status(404).json({ ok: false, error: '订单不存在' });
      if (o.status === 'paid_active') return res.json({ ok: true, note: '已开通，勿重复确认' });
      let domains = o.domains || [];
      if (typeof domains === 'string') { try { domains = JSON.parse(domains); } catch (e) { domains = []; } }
      const expires = new Date(Date.now() + (o.plan === 'vpack' ? 90 : o.months * 30) * 86400000);
      await pool.query("UPDATE geo_sub_order SET status='paid_active', activated_at=NOW(), expires_at=? WHERE order_no=?", [expires, no]);
      // 打通交付台：订阅（非验证包）同步写 monitor_subscriptions——geo-services 档案总览、
      // 7 天到期飞书提醒、Pro 在约卡片全部依赖这张表。验证包是一次性投放额度，不占监控档位。
      if (o.plan !== 'vpack') {
        await pool.query(
          "INSERT INTO monitor_subscriptions (advertiser,plan,price_micros,expires_at,status,note) VALUES (?,?,?,?, 'active', ?)",
          [o.contact, 'pro', Math.round(o.amount_cny * 1000000 / Math.max(1, o.months)), expires, '订阅单 ' + no]).catch(() => {});
      }
      for (const d of domains) {
        await pool.query(
          'INSERT INTO monitor_domains (advertiser,domain,role,report_email) VALUES (?,?,?,?) ON DUPLICATE KEY UPDATE status=\'active\', report_email=VALUES(report_email)',
          [o.contact, String(d).slice(0, 200), 'client', o.contact]).catch(() => {});
      }
      res.json({ ok: true, order_no: no, expires_at: expires, domains_bound: domains.length });
    } catch (e) { res.status(500).json({ ok: false, error: e.message }); }
  });
};
