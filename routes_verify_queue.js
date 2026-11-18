/**
 * routes_verify_queue.js —— 需求 v1 · G1「运营待验证队列」
 * ------------------------------------------------------------------------
 * 挂载方式（server.js，一行）：
 *   require('./routes_verify_queue')({ app, pool, security, cache });
 *
 * 需求原文（本版撤销了「邮箱验证死锁」的结论，但保留了这一条）：
 *   「验证码不落库、运营无待验证队列」→ P2 运维需求。
 *
 * 现状核实：验证码【是】落库的（accounts.verify_code / verify_code_expires），
 * 真正缺的是后半句 —— 运营没有任何界面或接口能看到"哪些账号卡在未验证"，
 * 客户说"我没收到验证码"时只能手工翻库，既慢又容易出错。
 *
 * 安全纪律（比功能更重要）：
 *   · 队列【绝不返回验证码本身】。运营能看到验证码 = 任何人拿到后台权限就能
 *     自助验证任意邮箱，邮箱验证形同虚设（与"输错即给答案"同一类漏洞）。
 *   · 只能「重发」（走真实邮件通道）或「人工核验后置为已验证」——
 *     后者必须填原因并落审计，因为它绕过了"证明邮箱属于本人"这一步。
 *   · 未配置 SMTP 时，重发不会发信，接口如实返回 mail_sent=false 并说明原因，
 *     不允许用"已发送"冒充。
 *
 * 端点：
 *   GET  /api/admin/pending-verifications        待验证队列（含过期态）
 *   GET  /api/admin/verify/stats                 概览计数
 *   POST /api/admin/verify/resend                运营代客重发（清除 60s 冷却）
 *   POST /api/admin/verify/force                 人工核验后置为已验证（必填 reason，落审计）
 */
const CODE_TTL_MS = 15 * 60 * 1000;
const { canSendRealMail, isMockEmail } = require('./mail_guard');

module.exports = function register(ctx) {
  const { app, pool, security, cache } = ctx || {};
  if (!app || !pool || !security || !cache) throw new Error('[routes_verify_queue] missing ctx: app/pool/security/cache');

  const ADMIN = security.requireAuth('admin');

  async function ensureCols() {
    await pool.query('ALTER TABLE accounts ADD COLUMN email_verified TINYINT DEFAULT 0').catch(() => {});
    await pool.query('ALTER TABLE accounts ADD COLUMN verify_code VARCHAR(16)').catch(() => {});
    await pool.query('ALTER TABLE accounts ADD COLUMN verify_code_expires BIGINT DEFAULT 0').catch(() => {});
  }

  // accounts 是否有 created_at 视建表版本而定：先带它查，失败再降级。
  // 报表接口必须比业务接口更耐操 —— 少一列不该让整个队列白掉。
  async function listRows(type) {
    const args = type ? [type] : [];
    const where = type ? 'WHERE type=?' : '';
    try {
      const [rows] = await pool.query(
        'SELECT id,username,type,scope,email_verified,verify_code,verify_code_expires,created_at FROM accounts ' +
        where + ' ORDER BY id DESC LIMIT 500', args);
      return rows || [];
    } catch (e) {
      const [rows] = await pool.query(
        'SELECT id,username,type,scope,email_verified,verify_code,verify_code_expires FROM accounts ' +
        where + ' ORDER BY id DESC LIMIT 500', args);
      return (rows || []).map(r => ({ ...r, created_at: null }));
    }
  }

  function shape(r) {
    const exp = Number(r.verify_code_expires) || 0;
    const has = !!String(r.verify_code || '');
    const expired = has && exp > 0 && exp < Date.now();
    return {
      id: Number(r.id), username: String(r.username || ''), type: String(r.type || ''),
      scope: String(r.scope || ''),
      email_verified: Number(r.email_verified) === 1,
      // 只暴露"有没有码 / 码是否过期"，绝不暴露码本身
      has_code: has, code_expired: expired,
      code_expires_at: exp || null,
      age_hours: r.created_at ? +(((Date.now() - new Date(r.created_at).getTime()) / 3600000).toFixed(1)) : null,
      state: Number(r.email_verified) === 1 ? 'verified' : (!has ? 'no_code' : (expired ? 'expired' : 'pending')),
    };
  }

  app.get('/api/admin/pending-verifications', ADMIN, async (req, res) => {
    try {
      await ensureCols();
      const type = String(req.query.type || '').trim();
      // 默认 'all'：存量账号里大量是「从未生成过码」的 no_code 态，
      // 若默认只看 pending，运营打开队列会看到一片空白，以为没有待验证的人。
      // 要看细分用 ?state=pending|expired|no_code。
      const state = String(req.query.state || 'all').trim();
      const rows = (await listRows(type)).map(shape);
      const pending = rows.filter(r => !r.email_verified);
      const items = (state === 'all' ? pending : pending.filter(r => r.state === state));
      res.json({
        ok: true, state, type: type || '(all)',
        counts: {
          total_accounts: rows.length, verified: rows.filter(r => r.email_verified).length,
          unverified: pending.length,
          pending: pending.filter(r => r.state === 'pending').length,
          expired: pending.filter(r => r.state === 'expired').length,
          no_code: pending.filter(r => r.state === 'no_code').length,
        },
        items,
        mail_channel: (process.env.SMTP_HOST && process.env.SMTP_USER) ? 'smtp' : 'none',
        note: '本队列不返回验证码（返回验证码等同于任何人都能自助验证任意邮箱）。' +
          (process.env.SMTP_HOST && process.env.SMTP_USER
            ? '可用「重发」走真实邮件。'
            : '未配置 SMTP：重发只会刷新库里的码，不会真的发信；需人工核验后用「置为已验证」（必填原因）。'),
      });
    } catch (e) { res.status(500).json({ error: e.message }); }
  });

  app.get('/api/admin/verify/stats', ADMIN, async (req, res) => {
    try {
      await ensureCols();
      const rows = (await listRows('')).map(shape);
      const by = t => {
        const s = rows.filter(r => r.type === t);
        return { total: s.length, verified: s.filter(r => r.email_verified).length,
          unverified: s.filter(r => !r.email_verified).length };
      };
      res.json({ ok: true, advertiser: by('advertiser'), publisher: by('publisher'),
        mail_channel: (process.env.SMTP_HOST && process.env.SMTP_USER) ? 'smtp' : 'none' });
    } catch (e) { res.status(500).json({ error: e.message }); }
  });

  app.post('/api/admin/verify/resend', ADMIN, async (req, res) => {
    try {
      await ensureCols();
      const id = Number((req.body || {}).id) || 0;
      if (!id) return res.status(400).json({ error: 'id 必填' });
      const [[a]] = await pool.query('SELECT id,username,type,email_verified FROM accounts WHERE id=?', [id]);
      if (!a) return res.status(404).json({ error: '账号不存在' });
      if (Number(a.email_verified) === 1) return res.json({ ok: true, already_verified: true });
      const code = String(Math.floor(100000 + Math.random() * 900000));
      const expires = Date.now() + CODE_TTL_MS;
      await pool.query('UPDATE accounts SET verify_code=?, verify_code_expires=? WHERE id=?', [code, expires, id]);
      // 运营代客重发要清掉 60s 冷却，否则客户刚自己点过一次，运营这边就被冷却挡住。
      await cache.del('verify_cd:' + a.type + ':' + a.username).catch(() => {});
      let mailSent = false, mailError = '';
      if (canSendRealMail(a.username)) {
        try {
          const nodemailer = require('nodemailer');
          const t = nodemailer.createTransport({
            host: process.env.SMTP_HOST, port: Number(process.env.SMTP_PORT) || 587,
            secure: Number(process.env.SMTP_PORT) === 465,
            auth: { user: process.env.SMTP_USER, pass: process.env.SMTP_PASS },
          });
          await t.sendMail({
            from: process.env.SMTP_FROM || 'no-reply@applink.demo', to: a.username,
            subject: 'AppLink 邮箱验证',
            text: '您的 AppLink 账号验证码：' + code + '（15 分钟内有效）',
          });
          mailSent = true;
        } catch (e) { mailError = String(e.message || e).slice(0, 200); }
      }
      if (security.logAudit) {
        security.logAudit(req, 'admin:verify-resend', String(a.username),
          'type=' + a.type + ' mail_sent=' + mailSent).catch(() => {});
      }
      res.json({ ok: true, id, username: a.username, type: a.type,
        code_expires_at: expires, mail_sent: mailSent, mail_error: mailError,
        note: mailSent ? '已发送邮件' : (isMockEmail(a.username)
          ? '模拟邮箱（' + a.username + '）不会真实发信（避免硬退信）；库里验证码已刷新，可让调用方从注册响应回显获取'
          : '未配置/发送失败：库里验证码已刷新，但邮件没发出去，需人工告知客户或走「置为已验证」') });
    } catch (e) { res.status(500).json({ error: e.message }); }
  });

  app.post('/api/admin/verify/force', ADMIN, async (req, res) => {
    try {
      await ensureCols();
      const id = Number((req.body || {}).id) || 0;
      const reason = String((req.body || {}).reason || '').trim().slice(0, 255);
      if (!id) return res.status(400).json({ error: 'id 必填' });
      // 必填原因：这一步绕过了"证明邮箱属于本人"，没有原因就无法事后追责。
      if (!reason) return res.status(400).json({ error: 'reason 必填', code: 'REASON_REQUIRED',
        hint: '人工置为已验证会跳过邮箱归属证明，必须写明核验依据（如：客户已提供工牌照/已回信确认）' });
      const [[a]] = await pool.query('SELECT id,username,type,email_verified FROM accounts WHERE id=?', [id]);
      if (!a) return res.status(404).json({ error: '账号不存在' });
      if (Number(a.email_verified) === 1) return res.json({ ok: true, already_verified: true });
      await pool.query("UPDATE accounts SET email_verified=1, verify_code=NULL, verify_code_expires=0 WHERE id=?", [id]);
      if (security.logAudit) {
        security.logAudit(req, 'admin:verify-force', String(a.username), 'type=' + a.type + ' reason=' + reason).catch(() => {});
      }
      res.json({ ok: true, id, username: a.username, type: a.type, email_verified: true, reason });
    } catch (e) { res.status(500).json({ error: e.message }); }
  });
};
