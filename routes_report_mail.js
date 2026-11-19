/* routes_report_mail.js —— 开发者收益报表邮件（2026-10-30，roadmap③②）
 * 订阅制：媒体自助开/关（daily / weekly），tick 每 30 分钟跑一次到期检查，
 * 到期即聚合近 7 日收益摘要（胜出/消耗/分成/Top 单元/填充率）发邮件。
 * 纪律：SMTP 未配置时静默跳过（与 routes_monitor 同口径）；一媒体一份订阅（UNIQUE publisher）。 */
'use strict';
const { isMockEmail } = require('./mail_guard');
let app, pool, publisherOrApiKey;

function mailer() {
  if (!process.env.SMTP_HOST || !process.env.SMTP_USER) return null;
  try {
    const nodemailer = require('nodemailer');
    return nodemailer.createTransport({
      host: process.env.SMTP_HOST,
      port: Number(process.env.SMTP_PORT) || 587,
      secure: Number(process.env.SMTP_PORT) === 465,
      auth: { user: process.env.SMTP_USER, pass: process.env.SMTP_PASS },
    });
  } catch (e) { return null; }
}

async function ensureTable(pool) {
  await pool.query(`CREATE TABLE IF NOT EXISTS publisher_report_sub (
    id BIGINT AUTO_INCREMENT PRIMARY KEY,
    publisher VARCHAR(128) NOT NULL,
    email VARCHAR(190) NOT NULL,
    freq VARCHAR(8) NOT NULL DEFAULT 'weekly',
    last_sent_at BIGINT DEFAULT 0,
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    UNIQUE KEY uq_pub (publisher))`).catch(() => {});
}

async function sendDue(pool) {
  await ensureTable(pool);
  const t = mailer();
  if (!t) return { skipped: 'smtp-not-configured' };
  const [subs] = await pool.query('SELECT * FROM publisher_report_sub').catch(() => [[]]);
  let mailed = 0;
  const now = Date.now();
  for (const sub of (subs || [])) {
    const due = sub.freq === 'daily'
      ? (now - Number(sub.last_sent_at || 0) >= 20 * 3600 * 1000)        // daily：距上次 ≥20h
      : (now - Number(sub.last_sent_at || 0) >= 6.9 * 86400 * 1000);     // weekly：≥6.9 天
    if (!due) continue;
    // 模拟邮箱不能收信：每 30 分钟重试只会不断硬退信到运营邮箱。标记时间戳后跳过。
    if (isMockEmail(sub.email)) {
      await pool.query('UPDATE publisher_report_sub SET last_sent_at=? WHERE id=?', [now, sub.id]).catch(() => {});
      continue;
    }
    try {
      const [[pub]] = await pool.query('SELECT name,payout_rate FROM publishers WHERE domain=?', [sub.publisher]).catch(() => [[]]);
      if (!pub) continue;
      // 口径与 /api/publisher/report 对齐（2026-11-19）：按拍卖（req_id）去重且只把 billable=1 计入流水。
      // 旧写法 COUNT(*) 把重放行也算成"成交"，邮件里的金额与报表页/结算单不一致。
      const [[sum]] = await pool.query(
        'SELECT COUNT(*) wins, COALESCE(SUM(billable),0) billable, COALESCE(SUM(g),0) g FROM (' +
        '  SELECT req_id, MAX(billable=1) billable, MAX(CASE WHEN billable=1 THEN price_micros END) g' +
        '    FROM bid_win_log WHERE publisher=? AND (is_test=0 OR is_test IS NULL)' +
        '     AND created_at>=DATE_SUB(NOW(),INTERVAL 7 DAY) GROUP BY req_id) t', [sub.publisher]).catch(() => [[{}]]);
      const [units] = await pool.query(
        "SELECT au, COUNT(*) w, COALESCE(SUM(g),0) g FROM (" +
        "  SELECT COALESCE(NULLIF(ad_unit_id,''),'(未标注)') au, req_id, MAX(price_micros) g" +
        "    FROM bid_win_log WHERE publisher=? AND (is_test=0 OR is_test IS NULL) AND billable=1" +
        "     AND created_at>=DATE_SUB(NOW(),INTERVAL 7 DAY) GROUP BY au, req_id) t " +
        "GROUP BY au ORDER BY g DESC LIMIT 3", [sub.publisher]).catch(() => [[]]);
      const gross = Number((sum && sum.g) || 0) / 1e6;
      const rate = Number(pub.payout_rate) || 0.7;
      const payout = gross * rate;
      const lines = [
        '近 7 日收益摘要 · ' + sub.publisher,
        '成交（胜出）' + Number((sum && sum.wins) || 0) + ' 次 · 计费 ' + Number((sum && sum.billable) || 0) + ' 次',
        '平台结算流水 ¥' + gross.toFixed(4) + ' · 你的分成（' + (rate * 100).toFixed(0) + '%）¥' + payout.toFixed(4),
        '',
        '贡献 Top 单元：',
        ...(units || []).map(u => '· ' + u.au + '：' + Number(u.w) + ' 次，¥' + (Number(u.g) / 1e6).toFixed(4)),
        '',
        '完整明细与维度下钻：https://dellai.xyz/publisher_report.html',
        '（' + (sub.freq === 'daily' ? '每日' : '每周') + '自动发送 · 到 /pub-account.html 或报表页可退订）',
      ];
      await t.sendMail({
        from: process.env.SMTP_FROM || 'no-reply@applink.demo',
        to: sub.email,
        subject: '【AppLink】你的近 7 日收益 · ¥' + payout.toFixed(4) + ' · ' + sub.publisher,
        text: lines.join('\n'),
      });
      await pool.query('UPDATE publisher_report_sub SET last_sent_at=? WHERE id=?', [now, sub.id]);
      mailed++;
    } catch (e) {
      // 关键：失败也必须推进 last_sent_at，否则每 30 分钟重试同一封失败邮件 = 无限退信/骚扰
      await pool.query('UPDATE publisher_report_sub SET last_sent_at=? WHERE id=?', [Date.now(), sub.id]).catch(() => {});
    }
  }
  return { mailed };
}

function mount(c) {
  app = c.app; pool = c.pool; publisherOrApiKey = c.publisherOrApiKey;
  ensureTable(pool);

  app.get('/api/publisher/report-subscribe', publisherOrApiKey, async (req, res) => {
    try {
      if (req.account.t !== 'publisher') return res.json({ ok: true, subscribed: false });
      await ensureTable(pool);
      const [[row]] = await pool.query('SELECT email,freq,last_sent_at FROM publisher_report_sub WHERE publisher=?', [req.account.s]).catch(() => [[]]);
      res.json({ ok: true, subscribed: !!row, email: (row && row.email) || '', freq: (row && row.freq) || 'weekly' });
    } catch (e) { res.status(500).json({ error: e.message }); }
  });

  app.post('/api/publisher/report-subscribe', publisherOrApiKey, async (req, res) => {
    try {
      if (req.account.t !== 'publisher') return res.status(403).json({ error: '仅媒体账号可订阅' });
      const email = String((req.body || {}).email || '').trim();
      const freq = ['daily', 'weekly'].includes(String((req.body || {}).freq)) ? String(req.body.freq) : 'weekly';
      if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) return res.status(400).json({ error: '请填写有效邮箱' });
      if (isMockEmail(email)) return res.status(400).json({ error: '测试邮箱域名不支持订阅报表，请使用真实邮箱' });
      await ensureTable(pool);
      await pool.query('INSERT INTO publisher_report_sub (publisher,email,freq) VALUES (?,?,?) ON DUPLICATE KEY UPDATE email=VALUES(email),freq=VALUES(freq),last_sent_at=0',
        [req.account.s, email.slice(0, 190), freq]);
      res.json({ ok: true, email, freq });
    } catch (e) { res.status(500).json({ error: e.message }); }
  });

  app.delete('/api/publisher/report-subscribe', publisherOrApiKey, async (req, res) => {
    try {
      if (req.account.t !== 'publisher') return res.json({ ok: true });
      await ensureTable(pool);
      await pool.query('DELETE FROM publisher_report_sub WHERE publisher=?', [req.account.s]);
      res.json({ ok: true });
    } catch (e) { res.status(500).json({ error: e.message }); }
  });
}

module.exports = { mount, sendDue };
