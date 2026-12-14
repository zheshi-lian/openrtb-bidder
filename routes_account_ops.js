/**
 * routes_account_ops.js —— 账号与主体的运营侧处置（外置路由，不在 server.js 里塞）
 *
 * 来源：本次用 8 款免费产品真实运营时踩到的两个"只能干等运营"的死结。
 *
 * 1) POST /api/admin/account/change-email
 *    开发者/广告主换人或邮箱失效时，登录邮箱无法自助变更；入驻冲突也只回一句
 *    "请联系运营"，但运营此前没有可执行接口，只能手工改库。
 *
 * 2) POST /api/admin/publisher/merge
 *    同一个站点被先后建成两个开发者主体（如 dellai.xyz 与 free.dellai.xyz）时：
 *    收益被切成两半、分版位报表失效、用错账号登录后看不到自己的钱。
 *    本次实测：两个主体各占 129 / 106 次胜出，报表分版位只剩"未归因"一行。
 *    这里提供幂等的合并能力（默认 dry_run，先给影响面）。
 *
 * 纪律：两个动作都写审计日志；合并只做归属迁移 + 源主体停用，不删任何历史行。
 */
module.exports = function register(ctx) {
  const { app, pool, security } = ctx || {};
  if (!app || !pool || !security) throw new Error('[routes_account_ops] missing ctx: app/pool/security');

  const ADMIN = security.requireAuth('admin');
  const rows = (r) => (Array.isArray(r) ? r[0] : r);
  const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

  // ── 1) 运营代变更登录邮箱 ────────────────────────────────────────────
  app.post('/api/admin/account/change-email', ADMIN, async (req, res) => {
    const b = req.body || {};
    const oldEmail = String(b.email || b.username || '').trim().toLowerCase();
    const newEmail = String(b.new_email || b.newEmail || '').trim().toLowerCase();
    const type = String(b.type || '').toLowerCase() === 'publisher' ? 'publisher' : 'advertiser';
    if (!oldEmail || !newEmail) return res.status(400).json({ error: 'email, new_email 必填' });
    if (!EMAIL_RE.test(newEmail)) return res.status(400).json({ error: 'new_email 不是合法邮箱' });
    if (oldEmail === newEmail) return res.status(400).json({ error: '新邮箱与当前邮箱相同' });
    try {
      const [[acc]] = await pool.query('SELECT id,username,scope,type FROM accounts WHERE username=? AND type=? LIMIT 1', [oldEmail, type]);
      if (!acc) return res.status(404).json({ error: '账号不存在：' + oldEmail + '（type=' + type + '）' });
      const [[dup]] = await pool.query('SELECT id FROM accounts WHERE username=? LIMIT 1', [newEmail]);
      if (dup) return res.status(409).json({ error: '新邮箱已被占用：' + newEmail });

      const affected = { accounts: 0, publishers: 0 };
      const [ra] = await pool.query('UPDATE accounts SET username=? WHERE id=?', [newEmail, acc.id]);
      affected.accounts = ra.affectedRows || 0;
      // 媒体主体的联系邮箱保持同步，否则找回密码邮件会发到已废弃的旧邮箱
      const [rp] = await pool.query('UPDATE publishers SET contact=? WHERE contact=?', [newEmail, oldEmail]).catch(() => [{ affectedRows: 0 }]);
      affected.publishers = (rp && rp.affectedRows) || 0;

      await security.logAudit(req, 'account:change_email', String(acc.id), oldEmail + ' → ' + newEmail + ' type=' + type).catch(() => {});
      res.json({
        ok: true, account_id: acc.id, type, scope: acc.scope,
        email: newEmail, previous_email: oldEmail, affected,
        note: '登录邮箱已变更；原邮箱立即失效，请通知用户用新邮箱登录（密码不变）。',
      });
    } catch (e) { res.status(500).json({ error: e.message }); }
  });

  // ── 2) 合并同一站点的两个开发者主体 ──────────────────────────────────
  // body: { from: 'free.dellai.xyz', to: 'dellai.xyz', dry_run: true, disable_from: true }
  app.post('/api/admin/publisher/merge', ADMIN, async (req, res) => {
    const b = req.body || {};
    const from = String(b.from || '').trim().toLowerCase();
    const to = String(b.to || '').trim().toLowerCase();
    const dryRun = b.dry_run === true || b.dry_run === 1 || b.dry_run === '1';
    const disableFrom = b.disable_from !== false;
    if (!from || !to) return res.status(400).json({ error: 'from, to 必填（两个媒体域名）' });
    if (from === to) return res.status(400).json({ error: 'from 与 to 不能相同' });
    try {
      const [[src]] = await pool.query('SELECT domain,name FROM publishers WHERE domain=? LIMIT 1', [from]);
      const [[dst]] = await pool.query('SELECT domain,name FROM publishers WHERE domain=? LIMIT 1', [to]);
      if (!src) return res.status(404).json({ error: '源主体不存在：' + from });
      if (!dst) return res.status(404).json({ error: '目标主体不存在：' + to });

      // 影响面：先数清楚，默认 dry_run 让运营看一眼再执行
      const cnt = async (sql, p) => { const [[r]] = await pool.query(sql, p).catch(() => [[{ n: 0 }]]); return Number((r || {}).n) || 0; };
      const impact = {
        apps: await cnt('SELECT COUNT(*) n FROM apps WHERE publisher=?', [from]),
        ad_units: await cnt('SELECT COUNT(*) n FROM ad_units WHERE publisher=?', [from]),
        bid_win_log: await cnt('SELECT COUNT(*) n FROM bid_win_log WHERE publisher=?', [from]),
        billing_txn: await cnt('SELECT COUNT(*) n FROM billing_txn WHERE party=? AND party_type="publisher"', [from]),
      };
      if (dryRun) {
        return res.json({ ok: true, dry_run: true, from, to, impact, note: '未做任何改动；确认无误后带 dry_run=false 再调用一次' });
      }

      const moved = {};
      const run = async (sql, p) => { const [r] = await pool.query(sql, p).catch(() => [{ affectedRows: 0 }]); return (r && r.affectedRows) || 0; };
      moved.apps = await run('UPDATE apps SET publisher=? WHERE publisher=?', [to, from]);
      moved.ad_units = await run('UPDATE ad_units SET publisher=? WHERE publisher=?', [to, from]);
      moved.bid_win_log = await run('UPDATE bid_win_log SET publisher=? WHERE publisher=?', [to, from]);
      moved.billing_txn = await run('UPDATE billing_txn SET party=? WHERE party=? AND party_type="publisher"', [to, from]);

      // 源主体停用而非删除：历史凭证/对账仍可追溯；账号保留，避免有人拿着旧密钥突然 401
      let disabled = 0;
      if (disableFrom) disabled = await run('UPDATE publishers SET status=0 WHERE domain=?', [from]);

      await security.logAudit(req, 'publisher:merge', from, '→ ' + to + ' ' + JSON.stringify(moved)).catch(() => {});
      res.json({
        ok: true, from, to, moved, disabled_from: disabled,
        note: '已把源主体的应用/版位/曝光/分成迁移到目标主体，源主体停用（未删除）。' +
          '请提醒用户改用目标主体的账号与 api_key 登录；版位 ID 不变，页面无需改代码。',
      });
    } catch (e) { res.status(500).json({ error: e.message }); }
    });

    // ── 3) 账号级生产授权（三粒度闸门里的第二粒度）─────────────────────────
    // 2026-11-01 从 server.js 迁入：与上面的运营处置同属"账号/主体的运营侧动作"。
    // 只授权给单个账号，平台级总闸（platform_mode）不在本文件 —— 三粒度缺任一都不真扣费。
    app.get('/api/account/producing/:id', security.requireAdmin('account:producing'), async (req, res) => {
    const id = Number(req.params.id) || 0;
    const [[acc]] = await pool.query('SELECT id,type,username,scope,display,producing_mode FROM accounts WHERE id=?', [id]).catch(() => [[]]);
    if (!acc) return res.status(404).json({ error: 'account not found' });
    res.json({ ok: true, id: acc.id, type: acc.type, username: acc.username, scope: acc.scope, display: acc.display,
     producing_mode: Number(acc.producing_mode) === 1, label: Number(acc.producing_mode) === 1 ? '已授权生产扣费' : '测试模式（未授权）' });
    });
    app.post('/api/account/producing/:id', security.requireAdmin('account:producing'), async (req, res) => {
    const id = Number(req.params.id) || 0;
    const { producing, note } = req.body || {};
    const v = producing ? 1 : 0;
    const [[acc]] = await pool.query('SELECT id,type,username,scope FROM accounts WHERE id=?', [id]).catch(() => [[]]);
    if (!acc) return res.status(404).json({ error: 'account not found' });
    // 2026-12-04 P1：真实扣费授权不再允许「2FA 未开 + 会话长期有效」的默认态。
    // 先开 2FA 再授权；关闭生产授权不受影响（止损路径必须随时可用）。
    if (v === 1) {
      const [[sec]] = await pool.query('SELECT twofa, totp_secret FROM accounts WHERE id=?', [id]).catch(() => [[]]);
      if (!sec || Number(sec.twofa) !== 1 || !sec.totp_secret) {
        return res.status(409).json({ error: 'TWOFA_REQUIRED',
          hint: '真实扣费账号必须先开启双因素认证：登录后在「账户与安全 → 双因素」完成 setup/enable，再授权生产' });
      }
    }
    await pool.query('UPDATE accounts SET producing_mode=? WHERE id=?', [v, id]).catch(() => {});
    await security.logAudit(req, 'account:producing_change', 'account#' + id + ' ' + (acc.scope || acc.username), v === 1 ? '授权生产扣费' : '撤销生产授权' + (note ? '：' + note : ''));
    res.json({ ok: true, id, type: acc.type, producing_mode: v === 1, note: v === 1 ? '该账号已授权真实扣费' : '该账号已切换回测试模式' });
    });

    // ── 4) 账户分类（A 自有 / B 外部真实客户 / demo / test）───────────────
    // 尽调与看数的口径基础：历史 bench/sim 账号曾被标成真实客户，B 类数量一度从 8 涨到 10。
    app.post('/api/account/class/:id', security.requireAdmin('account:class'), async (req, res) => {
    const id = Number(req.params.id) || 0;
    const { class: cls, note } = req.body || {};
    const CLASSES = ['A_internal', 'B_external', 'demo', 'test', ''];
    const c = String(cls || '').trim();
    if (CLASSES.indexOf(c) < 0) return res.status(400).json({ error: 'class 必须是 ' + CLASSES.join(' / ') + ' 之一' });
    try {
     const [[acc]] = await pool.query('SELECT id,type,username,scope FROM accounts WHERE id=?', [id]).catch(() => [[]]);
     if (!acc) return res.status(404).json({ error: 'account not found' });
     await pool.query('UPDATE accounts SET account_class=?, customer_note=? WHERE id=?', [c, String(note || '').slice(0, 255), id]);
     await security.logAudit(req, 'account:class_change', 'account#' + id, c + ' ' + (note || ''));
     res.json({ ok: true, id, account_class: c });
    } catch (e) { res.status(500).json({ error: e.message }); }
    });

    // ── 5) 真实账户清单 + 每个账户的「闭环完成度」────────────────────────
    // 尽调看这一个接口就够：只统计 A_internal / B_external，demo/test 不进清单。
    app.get('/api/accounts/real', security.requireAdmin('account:list'), async (req, res) => {
    try {
     const [rows] = await pool.query(
       `SELECT a.id, a.type, a.username, a.scope, a.account_class, a.customer_note, a.producing_mode,
               COALESCE(b.balance_micros,0) balance_micros,
               (SELECT COUNT(*) FROM adv_campaign c WHERE c.advertiser=a.scope AND c.status=1 AND c.review_status='approved' AND c.is_test=0) real_campaigns,
               (SELECT COUNT(*) FROM bid_win_log w WHERE w.is_test=0 AND w.billable=1
                  AND w.campaign_id IN (SELECT id FROM adv_campaign c2 WHERE c2.advertiser=a.scope)) real_wins
        FROM accounts a LEFT JOIN adv_balance b ON b.advertiser=a.scope
        WHERE a.account_class IN ('A_internal','B_external') ORDER BY a.account_class, a.id`);
     const items = (rows || []).map(r => Object.assign({}, r, {
       balance_cny: Number(r.balance_micros) / 1e6,
       closed_loop: !!(Number(r.balance_micros) > 0 && Number(r.producing_mode) === 1 &&
         (r.type === 'publisher' ? true : Number(r.real_campaigns) > 0) && Number(r.real_wins) >= 0 && Number(r.real_wins) > 0),
     }));
     res.json({ ok: true, count: items.length, by_class: {
       A_internal: items.filter(x => x.account_class === 'A_internal').length,
       B_external: items.filter(x => x.account_class === 'B_external').length,
     }, items });
    } catch (e) { res.status(500).json({ error: e.message }); }
    });
    };
