/**
 * 账号安全路由：备用恢复码 / 会话与设备管理 / 子账号（成员）
 * 外置原因与 server.js 的其它 routes_* 一致：不往主文件继续堆路由。
 *
 * 这里每一条都是真实能力，没有"敬请期待"：
 *   · 备用码：真生成、真校验、用一次废一次，只有生成那一次能看见明文
 *   · 会话：真落库、真吊销（吊销后立即失效，不等令牌自然过期）
 *   · 子账号：真在 accounts 建记录、真能登录、真有角色，不做假邀请
 */
const crypto = require('crypto');
const cache = require('./cache');   // 2FA 登录第二步的 challenge 存在这里（带 TTL，一次性）

// 广告主/媒体侧的子账号角色。与后台管理员角色（security.INVITABLE_ROLES）分开，
// 因为两者约束的对象不同：后台角色管平台，这里管"某个客户主体内部谁可以做什么"。
const MEMBER_ROLES = {
  admin:    { name: '管理员', can: ['投放操作', '资金充值申请', '成员管理', 'API 密钥'], desc: '等同主账号，除不能删除主账号本身' },
  operator: { name: '投放操作员', can: ['投放操作'], desc: '可建/改计划与素材，不能充值、不能动成员与密钥' },
  finance:  { name: '财务', can: ['查看账单与流水', '资金充值申请'], desc: '管钱不碰投放' },
  analyst:  { name: '分析师', can: ['查看报表'], desc: '只读数据统计' },
  readonly: { name: '只读', can: ['查看'], desc: '最小权限，用于审计与外部协作' },
};
function canMember(role, action) {
  const r = MEMBER_ROLES[role] || MEMBER_ROLES.readonly;
  return (r.can || []).indexOf(action) >= 0;
}

module.exports = function register(ctx) {
  const { app, pool, security, acctSec, genAccountCode } = ctx || {};
  if (!app || !pool || !security || !acctSec) throw new Error('[routes_account_security] missing ctx');
  const AUTH = security.requireAuth('admin', 'advertiser', 'publisher');

  // ── 概览：一次拿齐"这个账号安不安全"的全部事实 ──
  app.get('/api/account/security/summary', AUTH, async (req, res) => {
    const u = req.account.u, t = req.account.t;
    try {
      const [[a]] = await pool.query('SELECT id,twofa,role,parent_id,invite_status,producing_mode FROM accounts WHERE username=? AND type=? LIMIT 1', [u, t]).catch(() => [[]]);
      const b = await acctSec.backupCodeStat(u, t);
      const sess = await acctSec.listSessions(u, t);
      const [members] = await pool.query('SELECT id,username,role,invite_status,created_at FROM accounts WHERE parent_id=? AND type=? ORDER BY id DESC', [a && a.id || 0, t]).catch(() => [[]]);
      const active = (sess || []).filter(s => !Number(s.revoked) && (!s.expires_at || new Date(s.expires_at).getTime() >= Date.now()));
      const suspectActive = active.filter(s => Number(s.suspect) === 1);
      res.json({
        ok: true, username: u, type: t,
        twofa: { enabled: Number(a && a.twofa) === 1, backup_codes_remaining: b.remaining, backup_codes_total: b.total,
          required_for_production: Number(a && a.producing_mode) === 1 && Number(a && a.twofa) !== 1 },
        sessions: { total: (sess || []).length, active: active.length, suspect_active: suspectActive.length, latest: active[0] || null },
        is_member: !!(a && a.parent_id),
        member_role: (a && a.role) || '',
        members: (members || []).map(m => ({ id: m.id, username: m.username, role: m.role, role_name: (MEMBER_ROLES[m.role] || {}).name || m.role, status: m.invite_status, created_at: m.created_at })),
        member_roles: MEMBER_ROLES,
      });
    } catch (e) { res.status(500).json({ error: e.message }); }
  });

  // ── 备用恢复码：手机丢了也要能进门，所以只存哈希、只能看一次 ──
  app.post('/api/account/2fa/backup-codes', AUTH, async (req, res) => {
    try {
      const codes = await acctSec.issueBackupCodes(req.account.u, req.account.t);
      await security.logAudit(req, 'account:2fa_backup_codes', req.account.u, 'issued ' + codes.length);
      res.json({ ok: true, codes, hint: '每个备用码仅可使用一次，请离线保存；重新生成会使旧码全部作废' });
    } catch (e) { res.status(500).json({ error: e.message }); }
  });

  // ── 会话 / 设备管理 ──
  app.get('/api/account/sessions', AUTH, async (req, res) => {
    try {
      const rows = await acctSec.listSessions(req.account.u, req.account.t);
      const cur = acctSec.tokenFingerprint(String(req.headers.authorization || '').replace(/^Bearer\s+/i, ''));
      res.json({ ok: true, items: rows.map(r => ({
        id: r.id, ip: r.ip, ua: r.ua, suspect: !!Number(r.suspect),
        created_at: r.created_at, last_seen_at: r.last_seen_at,
        revoked: !!Number(r.revoked), expires_at: r.expires_at })),
        note: '当前会话无法在列表中反查令牌原文，故不做 current 标记以避免误判' });
    } catch (e) { res.status(500).json({ error: e.message }); }
  });
  app.delete('/api/account/sessions/:id', AUTH, async (req, res) => {
    const id = Number(req.params.id) || 0;
    try {
      const oked = await acctSec.revokeSession(req.account.u, req.account.t, id, req.account.u);
      if (!oked) return res.status(404).json({ error: '会话不存在或不属于当前账号' });
      await security.logAudit(req, 'account:session_revoke', req.account.u, 'session#' + id);
      res.json({ ok: true, id });
    } catch (e) { res.status(500).json({ error: e.message }); }
  });
  app.post('/api/account/sessions/revoke-all', AUTH, async (req, res) => {
    try {
      const n = await acctSec.revokeAll(req.account.u, req.account.t, req.account.u);
      await security.logAudit(req, 'account:session_revoke_all', req.account.u, 'count=' + n);
      res.json({ ok: true, revoked: n, hint: '已吊销该账号下全部会话；尚未吊销自身令牌的，请重新登录' });
    } catch (e) { res.status(500).json({ error: e.message }); }
  });

  // ── 子账号：主账号视角 ──
  app.get('/api/account/members', AUTH, async (req, res) => {
    try {
      const [[a]] = await pool.query('SELECT id,parent_id FROM accounts WHERE username=? AND type=? LIMIT 1', [req.account.u, req.account.t]).catch(() => [[]]);
      if (!a) return res.status(404).json({ error: '账号不存在' });
      const ownerId = Number(a.parent_id) || Number(a.id);
      const [rows] = await pool.query('SELECT id,username,display,role,parent_id,invite_status,created_at FROM accounts WHERE parent_id=? AND parent_id IS NOT NULL AND type=? ORDER BY id DESC LIMIT 100', [ownerId, req.account.t]).catch(() => [[]]);
      res.json({ ok: true, items: rows.map(m => ({ id: m.id, username: m.username, display: m.display, role: m.role,
        role_name: (MEMBER_ROLES[m.role] || {}).name || m.role, status: m.invite_status, created_at: m.created_at })),
        available_roles: Object.keys(MEMBER_ROLES).map(k => ({ key: k, name: MEMBER_ROLES[k].name, desc: MEMBER_ROLES[k].desc, can: MEMBER_ROLES[k].can })) });
    } catch (e) { res.status(500).json({ error: e.message }); }
  });
  app.post('/api/account/members', AUTH, async (req, res) => {
    const b = req.body || {};
    const email = String(b.email || b.username || '').trim().toLowerCase();
    const role = String(b.role || 'operator').trim();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return res.status(400).json({ error: '请填写有效的成员邮箱' });
    if (!MEMBER_ROLES[role]) return res.status(400).json({ error: '未知角色：' + role });
    try {
      const [[me]] = await pool.query('SELECT id,username,scope,parent_id,role AS myrole FROM accounts WHERE username=? AND type=? LIMIT 1', [req.account.u, req.account.t]);
      if (!me) return res.status(404).json({ error: '账号不存在' });
      // 子账号不能再邀请子账号，避免权限层层嵌套失控
      if (Number(me.parent_id)) return res.status(403).json({ error: '子账号不能创建下级成员' });
      if (me.myrole && me.myrole !== 'admin' && String(me.myrole) !== '') {
        if (!canMember(me.myrole, '成员管理')) return res.status(403).json({ error: '当前角色无成员管理权限' });
      }
      const [[dup]] = await pool.query('SELECT id FROM accounts WHERE username=? AND type=? LIMIT 1', [email, req.account.t]);
      if (dup) return res.status(409).json({ error: '该邮箱已是同角色账号，请更换' });
      const token = 'iv_' + crypto.randomBytes(16).toString('hex');
      const [r] = await pool.query('INSERT INTO accounts (type,username,pass_hash,scope,display,created_by,api_key,account_code,parent_id,invite_token,invite_status,role) VALUES (?,?,?,?,?,?,?,?,?,?,"invited",?)',
        [req.account.t, email, '', me.scope, String(b.display || email).slice(0, 60), me.username, '', (typeof genAccountCode === 'function' ? genAccountCode(req.account.t) : 'MEM' + Date.now().toString(36)), me.id, token, role]);
      await security.logAudit(req, 'account:member_invite', email, 'role=' + role + ' owner=' + me.username);
      // 邀请链接里的 token 是一次性的：接受时即销毁并强制设置密码
      res.json({ ok: true, id: r.insertId, username: email, role, invite_token: token,
        accept_url: '/member-accept.html?token=' + token,
        hint: '把该链接发给成员即可；SMTP 未配置时只能人工发送。成员设置密码后 token 立即失效' });
    } catch (e) { res.status(500).json({ error: e.message }); }
  });
  app.post('/api/account/members/accept', async (req, res) => {
    const b = req.body || {};
    const token = String(b.token || '').trim();
    const pwd = String(b.password || '');
    if (!token) return res.status(400).json({ error: 'token required' });
    if (String(pwd).length < 8) return res.status(400).json({ error: '密码至少 8 位' });
    try {
      const [[a]] = await pool.query("SELECT id,username,type,parent_id FROM accounts WHERE invite_token=? AND invite_status='invited' LIMIT 1", [token]);
      if (!a) return res.status(400).json({ error: '邀请链接无效或已被使用' });
      await pool.query('UPDATE accounts SET pass_hash=?, invite_token=NULL, invite_status="active" WHERE id=?', [security.hashPwd(pwd), a.id]);
      await security.logAudit(req, 'account:member_accept', a.username, 'id=' + a.id);
      res.json({ ok: true, username: a.username, type: a.type, hint: '账号已激活，请用该邮箱与密码登录' });
    } catch (e) { res.status(500).json({ error: e.message }); }
  });
  app.post('/api/account/members/:id/status', AUTH, async (req, res) => {
    const id = Number(req.params.id) || 0;
    const st = String((req.body || {}).status || '') === 'disabled' ? 'disabled' : 'active';
    try {
      const [[me]] = await pool.query('SELECT id,role AS myrole,parent_id FROM accounts WHERE username=? AND type=? LIMIT 1', [req.account.u, req.account.t]);
      if (!me) return res.status(404).json({ error: '账号不存在' });
      if (me.myrole && !canMember(me.myrole, '成员管理') && String(me.myrole) !== '') return res.status(403).json({ error: '无成员管理权限' });
      const ownerId = Number(me.parent_id) || Number(me.id);
      const [r] = await pool.query('UPDATE accounts SET invite_status=? WHERE id=? AND parent_id=? AND type=?', [st, id, ownerId, req.account.t]).catch(() => [null]);
      if (!Number(r && r.affectedRows)) return res.status(404).json({ error: '成员不存在或不属于当前主体' });
      // 停用必须同时吊销其会话，否则"停用"只是改了个字段，人照样在线
      if (st === 'disabled') {
        const [[m]] = await pool.query('SELECT username FROM accounts WHERE id=?', [id]).catch(() => [[]]);
        if (m) await acctSec.revokeAll(m.username, req.account.t, req.account.u);
      }
      await security.logAudit(req, 'account:member_status', 'account#' + id, st);
      res.json({ ok: true, id, status: st });
    } catch (e) { res.status(500).json({ error: e.message }); }
  });
  app.delete('/api/account/members/:id', AUTH, async (req, res) => {
    const id = Number(req.params.id) || 0;
    try {
      const [[me]] = await pool.query('SELECT id,role AS myrole,parent_id FROM accounts WHERE username=? AND type=? LIMIT 1', [req.account.u, req.account.t]);
      if (!me) return res.status(404).json({ error: '账号不存在' });
      if (me.myrole && !canMember(me.myrole, '成员管理') && String(me.myrole) !== '') return res.status(403).json({ error: '无成员管理权限' });
      const ownerId = Number(me.parent_id) || Number(me.id);
      const [[m]] = await pool.query('SELECT username FROM accounts WHERE id=? AND parent_id=? AND type=? LIMIT 1', [id, ownerId, req.account.t]).catch(() => [[]]);
      if (!m) return res.status(404).json({ error: '成员不存在或不属于当前主体' });
      await acctSec.revokeAll(m.username, req.account.t, req.account.u);
      await pool.query('DELETE FROM accounts WHERE id=?', [id]);
      await security.logAudit(req, 'account:member_delete', m.username, 'id=' + id);
      res.json({ ok: true, id });
    } catch (e) { res.status(500).json({ error: e.message }); }
  });

  // ── 两步验证 TOTP（2026-11-01 从 server.js 迁入，含私有 TOTP 工具函数）────
  // 工具函数（B32 / b32Encode / b32Decode / totpAt / totpValid）只被这 4 条路由使用，
  // 全库无其它引用 → 随迁；若将来别处也要校验动态码，应提到 account_shared.js 统一暴露。
  const B32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
  function b32Encode(buf) {
    let bits = 0, value = 0, out = '';
    for (const b of buf) { value = (value << 8) | b; bits += 8; while (bits >= 5) { out += B32[(value >>> (bits - 5)) & 31]; bits -= 5; } }
    if (bits > 0) out += B32[(value << (5 - bits)) & 31];
    return out;
  }
  function b32Decode(s) {
    let bits = 0, value = 0, key = [];
    for (const ch of String(s || '').toUpperCase()) {
      const i = B32.indexOf(ch); if (i < 0) continue;
      value = (value << 5) | i; bits += 5;
      if (bits >= 8) { key.push((value >>> (bits - 8)) & 255); bits -= 8; }
    }
    return Buffer.from(key);
  }
  function totpAt(secret, t) {
    const counter = Math.floor(t / 1000 / 30);
    const msg = Buffer.alloc(8);
    msg.writeUInt32BE(Math.floor(counter / 4294967296), 0);
    msg.writeUInt32BE(counter >>> 0, 4);
    const h = crypto.createHmac('sha1', b32Decode(secret)).update(msg).digest();
    const off = h[h.length - 1] & 15;
    const code = ((h[off] & 127) << 24) | ((h[off + 1] & 255) << 16) | ((h[off + 2] & 255) << 8) | (h[off + 3] & 255);
    return String(code % 1000000).padStart(6, '0');
  }
  // 允许 ±1 个时间窗（30s）漂移，避免手机与服务器轻微时钟差导致永远登不上
  function totpValid(secret, code) {
    const c = String(code || '').trim();
    if (!/^\d{6}$/.test(c)) return false;
    const now = Date.now();
    return totpAt(secret, now - 30000) === c || totpAt(secret, now) === c || totpAt(secret, now + 30000) === c;
  }
  // 绑定：生成密钥（只做一次），返回 otpauth 供认证器扫码
  app.post('/api/account/2fa/setup', AUTH, async (req, res) => {
    try {
      const secret = b32Encode(crypto.randomBytes(10));
      await pool.query('UPDATE accounts SET totp_secret=? WHERE username=? AND type=?', [secret, req.account.u, req.account.t]);
      res.json({ ok: true, secret, otpauth: 'otpauth://totp/AppLink:' + encodeURIComponent(req.account.u) + '?secret=' + secret + '&issuer=AppLink' });
    } catch (e) { res.status(500).json({ error: e.message }); }
  });
  app.post('/api/account/2fa/enable', AUTH, async (req, res) => {
    try {
      const [[a]] = await pool.query('SELECT totp_secret FROM accounts WHERE username=? AND type=?', [req.account.u, req.account.t]);
      if (!a || !a.totp_secret) return res.status(400).json({ error: '请先调用 /api/account/2fa/setup 生成密钥' });
      if (!totpValid(a.totp_secret, (req.body || {}).code)) return res.status(400).json({ error: '动态码不正确或已过期' });
      await pool.query('UPDATE accounts SET twofa=1 WHERE username=? AND type=?', [req.account.u, req.account.t]);
      res.json({ ok: true, twofa: true });
    } catch (e) { res.status(500).json({ error: e.message }); }
  });
  app.post('/api/account/2fa/disable', AUTH, async (req, res) => {
    try {
      const [[a]] = await pool.query('SELECT totp_secret FROM accounts WHERE username=? AND type=?', [req.account.u, req.account.t]);
      if (!a || !a.totp_secret || !totpValid(a.totp_secret, (req.body || {}).code)) return res.status(400).json({ error: '动态码不正确' });
      await pool.query('UPDATE accounts SET twofa=0, totp_secret="" WHERE username=? AND type=?', [req.account.u, req.account.t]);
      res.json({ ok: true, twofa: false });
    } catch (e) { res.status(500).json({ error: e.message }); }
  });
  // 登录第二步：用 challenge + 动态码换真正令牌（此处不能加 AUTH —— 用户还没有令牌）
  app.post('/api/account/login/2fa', async (req, res) => {
    const { challenge, code } = req.body || {};
    if (!challenge || !code) return res.status(400).json({ error: 'challenge,code required' });
    try {
      const u = await cache.get('2fa:' + String(challenge)).catch(() => null);
      if (!u) return res.status(401).json({ error: 'challenge 无效或已过期，请重新登录' });
      const [[a]] = await pool.query('SELECT * FROM accounts WHERE username=?', [String(u)]);
      if (!a || a.status !== 1 || !a.totp_secret) return res.status(401).json({ error: '账号不可用' });
      // 备用恢复码与动态码二选一：手机丢失/换机时，如果只有动态码，账号就永久锁死了
      let passed = totpValid(a.totp_secret, code);
      if (!passed && acctSec) {
        passed = await acctSec.useBackupCode(a.username, a.type, code).catch(() => false);
        if (passed) security.logAudit(req, 'LOGIN_2FA_BACKUP', String(u), 'used backup code');
      }
      if (!passed) {
        security.logAudit(req, 'LOGIN_2FA_FAIL', String(u), '');
        return res.status(401).json({ error: '动态码或备用码不正确（备用码每个仅可用一次）' });
      }
      await cache.set('2fa:' + String(challenge), '', 1).catch(() => {}); // 一次性
      const token = security.issueToken({ username: a.username, type: a.type, scope: a.scope });
      if (acctSec) await acctSec.recordSession(a.username, a.type, token, req).catch(() => {});
      res.json({ ok: true, token, type: a.type, scope: a.scope, username: a.username, display: a.display });
    } catch (e) { res.status(500).json({ error: e.message }); }
  });

  return { MEMBER_ROLES, canMember };
};
