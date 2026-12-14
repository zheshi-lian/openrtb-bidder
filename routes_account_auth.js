/* routes_account_auth.js —— 账号与认证 API（登录/注册/找回密码/账号 CRUD/邀请码/邮箱验证/生产授权申请）
 * 2026-10-25 从 server.js 拆出。行为不变：块体逐字节搬运，仅 acctSec → acctSecNow() getter
 * （acctSec 是 server.js init().then() 链上才赋值的可变绑定，保持实时取值）。
 * mount 点在 pool 创建之后（TDZ 安全）；会话吊销中间件 app.use('/api') 留在 server.js 原位置。 */
'use strict';
const crypto = require('crypto');
const security = require('./security');
const cache = require('./cache');
const { canSendRealMail, isMockEmail, shouldEchoCode } = require('./mail_guard');
const { genAccountCode, isEmail, isDomain, isPhone, normalizeDomain, inferOsFromUa,
  normalizeDeviceHints, versionLt, ECHO_VERIFY_CODE, ROLE_CN } = require('./account_shared');
const regAttrib = require('./reg_attrib');     // 注册来源归因（自有站点获客，2026-10-30）

let app, pool, clientIp, acctSecNow;

// 广告主 API key 生成：与 server.js 的 /api/advertiser/key/rotate 同一格式（ak_ + 32 hex）。
// 域拆分（2026-10-25）时 signup 从 server.js 搬过来，但 helper 留在了原文件——
// 开户 INSERT 里的 newAdvKey() 变成未定义引用，广告主注册整体 500。
function newAdvKey() { return 'ak_' + crypto.randomBytes(16).toString('hex'); }

function mount(c) {
  app = c.app; pool = c.pool; clientIp = c.clientIp; acctSecNow = c.acctSecNow;
// 管理员登录：交换 httpOnly cookie，使现有 dashboard 页面无需改造即可通过鉴权
// 接受三种凭据：① 旧版静态 ADMIN_TOKEN ② 账号体系签发的作用域令牌 ③（仅 token 换 cookie）
// 修掉原缺陷：identify() 只认静态令牌，账号体系令牌被拒 → 账号密码登录后此处写 cookie 返回 401，
//   导致依赖 adm cookie 的旧 dashboard 页面在「账号密码登录」后仍然 401。现补上 verifyToken() 校验。
app.post('/api/admin/login', (req, res) => {
  const t = String((req.body || {}).token || '');
  const valid = t && (security.identify({ headers: { authorization: 'Bearer ' + t } }) || security.verifyToken(t) !== null);
  if (valid) {
    // Secure 仅在实际 HTTPS 连接下下发：本地 HTTP 演示时若带 Secure，浏览器会拒绝随请求回传该 cookie，导致登录永远失效、管理页全 401
    const isHttps = req.secure || String(req.headers['x-forwarded-proto'] || '').split(',').map(s => s.trim()).includes('https');
    res.setHeader('Set-Cookie', `adm=${encodeURIComponent(t)}; HttpOnly; Path=/; SameSite=Lax; Max-Age=86400` + (isHttps ? '; Secure' : ''));
    return res.json({ ok: true });
  }
  security.logAudit(req, 'LOGIN_FAIL', '', '');
  res.status(401).json({ error: 'bad token' });
});
app.post('/api/admin/logout', (req, res) => {
  res.setHeader('Set-Cookie', 'adm=; HttpOnly; Path=/; Max-Age=0');
  res.json({ ok: true });
});

// ===== 三方账号体系：注册 / 登录 / 作用域令牌（对标 AppLovin 三套独立后台）=====
// 仅管理员可注册租客账号（广告主/媒体/子管理员），用于运营给客户开通与演示
// ── 账号标识规范：登录邮箱 / 业务作用域 / 系统唯一码 三者解耦 ──
// 此前登录名、显示名、作用域三个字段都能填邮箱或域名，口径混乱（"媒体登录到底用邮箱还是网址还是名称"）。

app.post('/api/account/register', security.requireAuth('admin'), async (req, res) => {
  const { type, username, password, scope, display } = req.body || {};
  if (!['admin', 'advertiser', 'publisher'].includes(type)) return res.status(400).json({ error: 'type 必须是 admin/advertiser/publisher' });
  if (!username || !password) return res.status(400).json({ error: 'username,password required' });
  if (String(password).length < 6) return res.status(400).json({ error: 'password 至少 6 位' });
  let sc = (scope || '').toString().trim();
  if (type === 'advertiser' && !sc) return res.status(400).json({ error: 'advertiser 账号需指定 scope=广告主名称（业务作用域）' });
  if (type === 'publisher' && !sc) return res.status(400).json({ error: 'publisher 账号需指定 scope=媒体域名（业务作用域）' });
  // 媒体作用域必须是合法域名：域名是"数据可见范围"，不是登录名（此前把域名当登录名填进 username，导致口径混乱）
  if (type === 'publisher' && !isDomain(sc)) return res.status(400).json({ error: '媒体作用域必须是合法域名（如 dellai.xyz）；域名是数据作用域，登录请用邮箱' });
  if (type === 'admin') sc = '*';
  // 登录账号规范：广告主/媒体用邮箱或手机号（唯一、便于找回）；管理员可用用户名。
  // 手机号是登录标识而非短信通道，"手机号+密码"零成本；短信验证码登录需另接付费网关。
  if (type !== 'admin' && !isEmail(username) && !isPhone(username)) return res.status(400).json({ error: '广告主/媒体的登录账号必须是邮箱或手机号（唯一，便于找回）' });
  try {
    // 唯一性按 (角色, 登录账号)：同一邮箱可分别开广告主与开发者账号
    const [[dup]] = await pool.query('SELECT id FROM accounts WHERE username=? AND type=?', [username, type]);
    if (dup) return res.status(409).json({ error: '该 ' + (ROLE_CN[type] || type) + ' 账号已存在（如需另一角色，可用同一邮箱注册其它角色）' });
    const code = genAccountCode(type);
    await pool.query('INSERT INTO accounts (type,username,pass_hash,scope,display,created_by,account_code) VALUES (?,?,?,?,?,?,?)',
      // display 不再要求填写：未填时自动派生自作用域（广告主=名称 / 媒体=域名），
      // 该字段只作管理员识别用，登录者自己也看不到，没必要让用户多填一项。
      [type, username, security.hashPwd(password), sc, display || sc || username, (req.account && req.account.u) || 'system', code]);
    res.json({ ok: true, type, username, scope: sc, account_code: code });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// ── 登录防爆破（对标 AppLovin/Trade Desk：失败 N 次锁定）──
// 按 (出口IP | 用户名小写) 计数：5 次失败锁定 15 分钟。内存态、不落敏感日志、重启清零；
// 单实例足够演示与中小规模使用，多实例请改为 Redis（现有 redisadx 可直接复用）。
const _loginFails = new Map();
// 阈值与锁定时长：原「5 次失败锁 15 分钟」过于严苛——用户忘记密码连试几次就被锁，
// 锁定期间【正确密码也进不去】，且错误提示不告知剩余次数 → 越试越锁死（实际故障放大器）。
// 放宽为 8 次 / 锁 5 分钟，并在每次失败时告知剩余次数。
const LOGIN_FAIL_LIMIT = 8;
const LOGIN_LOCK_MS = 5 * 60 * 1000;
function _loginKey(ip, username) { return (ip || '?') + '|' + String(username || '').toLowerCase(); }
function _memGuard(ip, username) {
  const k = _loginKey(ip, username), now = Date.now();
  const rec = _loginFails.get(k) || { n: 0, until: 0 };
  if (rec.until > now) return { lock: true, wait: Math.ceil((rec.until - now) / 1000) };
  return { lock: false, tries: rec.n, left: LOGIN_FAIL_LIMIT - rec.n };
}
async function loginGuard(ip, username) {
  if (acctSecNow()) return acctSecNow().loginGuard(ip, username);
  return _memGuard(ip, username);
}
async function loginFail(ip, username) {
  if (acctSecNow()) return acctSecNow().loginFail(ip, username);
  const k = _loginKey(ip, username), now = Date.now();
  const rec = _loginFails.get(k) || { n: 0, until: 0 };
  rec.n += 1;
  if (rec.n >= LOGIN_FAIL_LIMIT) { rec.until = now + LOGIN_LOCK_MS; rec.n = 0; _loginFails.set(k, rec); return { lock: true, left: 0 }; }
  _loginFails.set(k, rec);
  return { lock: false, left: LOGIN_FAIL_LIMIT - rec.n };
}
async function loginReset(ip, username) {
  if (acctSecNow()) return acctSecNow().loginReset(ip, username);
  _loginFails.delete(_loginKey(ip, username));
}
setInterval(() => { const now = Date.now(); for (const [k, v] of _loginFails) if (v.until < now - 30 * 60 * 1000) _loginFails.delete(k); }, 30 * 60 * 1000).unref();


app.post('/api/account/login', async (req, res) => {
  const { username, password } = req.body || {};
  const ip = String(req.headers['x-forwarded-for'] || req.ip || '').split(',')[0].trim();
  if (!username || !password) return res.status(400).json({ error: 'username,password required' });
  const g = await loginGuard(ip, username);
  if (g.lock) {
    security.logAudit(req, 'LOGIN_LOCKED', String(username), '');
    return res.status(429).json({ error: '尝试次数过多，请稍后再试', wait: g.wait });
  }
  try {
    // 登录账号：支持用「邮箱/手机号」或「唯一码」登录。
    // 同一邮箱可同时拥有广告主与开发者账号（各一套唯一码），因此需要明确登录身份：
    //   · 请求带 type -> 按该角色登录
    //   · 不带 type 且命中多个角色 -> 返回 409 + 可选角色，让前端让用户选择（避免随机登错后台）
    const wantType = String((req.body && req.body.type) || '').trim();
    const codeKey = String(username || '').trim().toUpperCase();
    let a = null;
    if (wantType) {
      const [[x]] = await pool.query('SELECT * FROM accounts WHERE (username=? OR phone=? OR account_code=?) AND type=? LIMIT 1',
        [username, username, codeKey, wantType]);
      a = x || null;
      // 用户明确选了角色，但该邮箱没有这个角色的账号：不要回退到其他角色登录。
      // 例如同邮箱只有广告主账号，却在“开发者”tab 登录，必须提示角色不匹配，而不是静默进广告主后台。
      if (!a) {
        const [others] = await pool.query('SELECT type, account_code FROM accounts WHERE username=? OR phone=? OR account_code=?',
          [username, username, codeKey]);
        if (others && others.length) {
          const names = others.map(r => ROLE_CN[r.type] || r.type);
          return res.status(401).json({
            error: '该邮箱没有「' + (ROLE_CN[wantType] || wantType) + '」账号；现有身份：' + names.join('、') + '。请切换登录身份，或先注册该身份。',
            role_mismatch: true,
            requested_type: wantType,
            roles: others.map(r => ({ type: r.type, name: ROLE_CN[r.type] || r.type, account_code: r.account_code })),
          });
        }
      }
    } else {
      // 登录标识支持：邮箱 / 手机号 / 账号唯一码（对标国内竞品：手机号是第一登录方式）
      const [rows] = await pool.query('SELECT * FROM accounts WHERE username=? OR phone=? OR account_code=?', [username, username, codeKey]);
      if (rows && rows.length > 1) {
        return res.status(409).json({
          error: '该账号存在多个角色，请选择登录身份',
          need_role: true,
          roles: rows.map(r => ({ type: r.type, name: ROLE_CN[r.type] || r.type, account_code: r.account_code })),
        });
      }
      a = (rows && rows[0]) || null;
    }
    if (!a || a.status !== 1 || !security.verifyPwd(password, a.pass_hash)) {
      security.logAudit(req, 'LOGIN_FAIL', String(username), '');
      // 失败计数：IP 与账号【两条】都要计。只按 IP 时，换个 X-Forwarded-For 就能继续撞库。
      const f = await loginFail(ip, username);
      const left = (f && typeof f.left === 'number') ? f.left : ((g && typeof g.left === 'number') ? g.left : null);
      const tip = (left != null && left > 0)
        ? ('用户名或密码错误，还可尝试 ' + left + ' 次（超出将锁定 ' + Math.round((acctSecNow() ? acctSecNow().cfg.LOCK_MS : LOGIN_LOCK_MS) / 60000) + ' 分钟）')
        : '用户名或密码错误';
      return res.status(401).json({ error: tip, tries_left: left });
    }
    if (a.invite_status === 'disabled') {
      security.logAudit(req, 'LOGIN_DISABLED', String(username), '');
      return res.status(403).json({ error: '该账号已被停用，请联系主体管理员' });
    }
    if (a.invite_status === 'invited') {
      return res.status(403).json({ error: '该账号尚未激活，请先通过邀请链接设置密码', need_accept: true });
    }
    await loginReset(ip, username);
    // 旧 sha256 口令在登录成功时透明升级为 scrypt（仅触发一次，不阻断存量账号）
    if (a.pass_hash && !a.pass_hash.startsWith('scrypt$')) {
      pool.query('UPDATE accounts SET pass_hash=? WHERE id=?', [security.hashPwd(password), a.id]).catch(() => {});
    }
    // ⑧ 两步验证：密码正确后还需校验 TOTP 动态码（对标 AppLovin 2-Step Verification）。
    // 先发一个 5 分钟有效的 challenge，校验通过才签发真正的令牌——避免"知道密码就能直接拿到令牌"
    if (Number(a.twofa) === 1 && a.totp_secret) {
      const chal = '2fa_' + crypto.randomBytes(12).toString('hex');
      await cache.set('2fa:' + chal, String(a.username), 300).catch(() => {});
      return res.json({ need2fa: true, challenge: chal, hint: '请输入认证器 App 上的 6 位动态码' });
    }
    const token = security.issueToken({ username: a.username, type: a.type, scope: a.scope });
    // 会话（设备）留痕：没有它，"我的账号在哪些地方登录过"就永远答不出来，被盗也没法单独踢掉
    if (acctSecNow()) await acctSecNow().recordSession(a.username, a.type, token, req).catch(() => {});
    // Fix-02：一并返回角色，供后台"账号与权限"页展示与前端按角色裁剪菜单
    const role = a.type === 'admin' ? security.roleOfAccount({ role: a.role, s: a.scope }) : '';
    // P1 邮箱验证：返回当前 email_verified 状态，前端可据此提示"请完成邮箱验证"
    const emailVerified = Number(a.email_verified) === 1 || a.type === 'admin'; // 管理员默认已验证
    res.json({ ok: true, token, type: a.type, scope: a.scope, role, role_name: role ? (security.ROLE_CN[role] || role) : '',
      username: a.username, display: a.display, account_code: a.account_code,
      email_verified: emailVerified,
      email_verification_required: !emailVerified && a.type !== 'admin' });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// ===== 密码找回（P0，2026-10-25 补齐）=====
// 为什么必须有：登录页早就写了「忘记密码」入口，但服务端 /api/account/forgot 一直是 404，
// 前端只能弹一句"请联系管理员重置"——真实广告主一旦忘记密码就永久失去账户（连带历史工单、
// 计划、余额都拿不回来）。这是本次走查里唯一会直接让付费客户流失的缺陷。
// 设计：一次性 token（30 分钟、用后即焚、落库可审计），走 SMTP 真实发信；响应不区分
// "账号存在/不存在"（避免邮箱枚举），但把是否真的发出去了如实放在 sent 字段里。
async function ensurePasswordResetTable() {
  await pool.query(`CREATE TABLE IF NOT EXISTS password_reset (
    token CHAR(64) PRIMARY KEY, username VARCHAR(128) NOT NULL, acct_type VARCHAR(16) NOT NULL,
    expires BIGINT NOT NULL, used TINYINT DEFAULT 0, created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    ip VARCHAR(64) DEFAULT '', INDEX idx_user (username, acct_type)
  )`).catch(() => {});
}
async function sendResetMail(to, token, typeLabel) {
  const host = process.env.SMTP_HOST, user = process.env.SMTP_USER;
  if (!canSendRealMail(to)) return { sent: false, channel: isMockEmail(to) ? 'mock-email-skipped' : 'none' };
  try {
    const nodemailer = require('nodemailer');
    const transporter = nodemailer.createTransport({
      host, port: Number(process.env.SMTP_PORT) || 587,
      secure: Number(process.env.SMTP_PORT) === 465,
      auth: { user, pass: process.env.SMTP_PASS },
    });
    // 指向独立找回页（不是登录页）：login.html 只有登录表单，收到 token 也没有填新密码的地方，
    // 早期把链接指到 /login.html 是"邮件发了但用户还是改不了密码"。旧邮件里的 /login.html?reset_token=
    // 由 login.html 检测后 302 到本页兜底。
    const link = (process.env.PUBLIC_BASE_URL || 'https://dellai.xyz') + '/forgot.html?reset_token=' + token;
    await transporter.sendMail({
      from: process.env.SMTP_FROM || user, to,
      subject: 'AppLink 密码重置（30 分钟内有效）',
      text: '你正在重置 AppLink ' + typeLabel + '账号密码。\n\n'
        + '重置码：' + token + '\n'
        + '或直接打开：' + link + '\n\n'
        + '有效期 30 分钟，只能使用一次。如果不是你本人操作，请忽略本邮件（你的密码不会改变）。',
    });
    return { sent: true, channel: 'mail' };
  } catch (e) {
    console.error('[forgot-password] SMTP failed:', e.message);
    return { sent: false, channel: 'mail_error', error: e.message };
  }
}
app.post('/api/account/forgot', async (req, res) => {
  const username = String((req.body || {}).username || '').trim();
  if (!username) return res.status(400).json({ error: 'username required' });
  const type = String((req.body || {}).type || '').toLowerCase();
  try {
    await ensurePasswordResetTable();
    const codeKey = username.toUpperCase();
    const params = [username, username, codeKey];
    let sql = 'SELECT id,username,type,scope,status FROM accounts WHERE (username=? OR phone=? OR account_code=?)';
    if (type === 'advertiser' || type === 'publisher' || type === 'admin') { sql += ' AND type=?'; params.push(type); }
    const [rows] = await pool.query(sql, params);
    // 同一邮箱可能同时有广告主/开发者身份：都发一封，各自可重置（互不影响）
    const targets = (rows || []).filter(r => Number(r.status) === 1);
    let sentAny = false, lastChannel = 'none';
    for (const a of targets) {
      const token = crypto.randomBytes(32).toString('hex');
      const expires = Date.now() + 30 * 60 * 1000;
      await pool.query('INSERT INTO password_reset (token,username,acct_type,expires,ip) VALUES (?,?,?,?,?)',
        [token, a.username, a.type, expires, clientIp(req)]).catch(() => {});
      const r = await sendResetMail(a.username, token, ROLE_CN[a.type] || a.type);
      if (r.sent) sentAny = true;
      lastChannel = r.channel;
    }
    await security.logAudit(req, 'account:forgot', username, 'targets=' + targets.length + ' sent=' + sentAny).catch(() => {});
    // 不区分账号是否存在（防枚举）；但"是否真的发出去了"必须如实告知，不能假称已发送
    res.json({
      ok: true,
      sent: sentAny,
      channel: lastChannel,
      note: sentAny
        ? '如果该账号存在，重置邮件已发送到注册邮箱（30 分钟内有效）。'
        : (process.env.SMTP_HOST
            ? '如果该账号存在，重置邮件已尝试发送；若未收到，请联系平台运营人工重置。'
            : '平台未配置邮件服务，无法自助发信；请联系平台运营人工重置。'),
    });
  } catch (e) { res.status(500).json({ error: e.message }); }
});
app.post('/api/account/reset', async (req, res) => {
  const b = req.body || {};
  const token = String(b.token || '').trim();
  const password = String(b.password || '');
  if (!token) return res.status(400).json({ error: 'token required' });
  if (password.length < 6) return res.status(400).json({ error: '密码至少 6 位' });
  try {
    await ensurePasswordResetTable();
    const [[row]] = await pool.query('SELECT token,username,acct_type,expires,used FROM password_reset WHERE token=?', [token]);
    if (!row) return res.status(400).json({ error: '重置码无效或已被使用' });
    if (Number(row.used) === 1) return res.status(400).json({ error: '重置码已被使用，请重新申请' });
    if (Number(row.expires) < Date.now()) return res.status(400).json({ error: '重置码已过期，请重新申请', expired: true });
    await pool.query('UPDATE accounts SET pass_hash=? WHERE username=? AND type=?',
      [security.hashPwd(password), row.username, row.acct_type]);
    await pool.query('UPDATE password_reset SET used=1 WHERE token=?', [token]);
    // 重置即吊销该账号全部会话：密码换了，旧令牌必须立刻失效（否则"改密码"形同虚设）
    // 2026-12-04 P1：此前调用不存在的 revokeAllFor（实际导出名是 revokeAll），
    // 密码重置后旧会话一直有效 —— 「改密码」形同虚设。
    try { if (acctSecNow() && acctSecNow().revokeAll) await acctSecNow().revokeAll(row.username, row.acct_type, 'password_reset'); } catch (e) {}
    await security.logAudit(req, 'account:password_reset', row.username, 'type=' + row.acct_type).catch(() => {});
    res.json({ ok: true, username: row.username, type: row.acct_type, note: '密码已重置，请用新密码登录。' });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// 当前登录账号信息
app.get('/api/account/me', security.requireAuth(), async (req, res) => {
  const role = req.account.t === 'admin' ? security.roleOfAccount(req.account) : '';
  // email_verified：前端"邮箱验证 soft gate"的真源（campaigns 横幅 / adv-account ③-A 区块）。
  // 管理员默认已验证（无邮箱验证环节）。查不到按未验证处理（前端只做提示，真闸门在服务端）。
  let emailVerified = req.account.t === 'admin';
  let producingMode = req.account.t === 'admin' ? 1 : 0;   // 管理员不受生产授权约束
  if (!emailVerified || req.account.t === 'advertiser') {
    try {
      const [[a]] = await pool.query('SELECT email_verified, producing_mode FROM accounts WHERE username=? AND type=? LIMIT 1', [req.account.u, req.account.t]).catch(() => [[]]);
      emailVerified = req.account.t === 'admin' || Number(a && a.email_verified) === 1;
      // producing_mode：adv-account「生产授权」面板与 campaigns 页横幅的状态真源
      //（旧库无该列时查询失败按 0，别让 me 接口整体挂掉）。
      if (req.account.t === 'advertiser') producingMode = Number(a && a.producing_mode) === 1 ? 1 : 0;
    } catch (e) {}
  }
  res.json({ username: req.account.u, type: req.account.t, scope: req.account.s, role,
    role_name: role ? (security.ROLE_CN[role] || role) : '',
    email_verified: emailVerified, producing_mode: producingMode });
});

// 当前登录账号自助改密（凭登录态即可改，无需管理员）。
// 此前全站没有任何"改密码"入口：管理员改不了、用户自己也改不了 → 忘记密码只能永久锁死。
app.post('/api/account/password', security.requireAuth(), async (req, res) => {
  const { oldPassword, newPassword } = req.body || {};
  if (!newPassword || String(newPassword).length < 6) return res.status(400).json({ error: '新密码至少 6 位' });
  try {
    const [[a]] = await pool.query('SELECT pass_hash FROM accounts WHERE username=? AND type=?', [req.account.u, req.account.t]);
    if (!a || !security.verifyPwd(oldPassword, a.pass_hash)) return res.status(401).json({ error: '原密码不正确' });
    await pool.query('UPDATE accounts SET pass_hash=? WHERE username=? AND type=?', [security.hashPwd(newPassword), req.account.u, req.account.t]);
    await security.logAudit(req, 'account:change_password', String(req.account.u), '');
    res.json({ ok: true });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// 管理员查看所有账号（租客清单）
app.get('/api/accounts', security.requireAuth('admin'), async (_, res) => {
  try { const [rows] = await pool.query('SELECT id,type,username,scope,display,status,created_by,created_at,account_code,producing_mode FROM accounts ORDER BY id DESC'); res.json(rows); }
  catch (e) { res.status(500).json({ error: e.message }); }
});
// 账号维护（管理员）：改状态/显示名/作用域/角色。停用由 requireAuth 中间件即时生效
app.put('/api/accounts/:id', security.requireAuth('admin'), async (req, res) => {
  const id = +req.params.id; const b = req.body || {};
  try {
    const [[a]] = await pool.query('SELECT id,type,username FROM accounts WHERE id=?', [id]);
    if (!a) return res.status(404).json({ error: 'account not found' });
    const set = [], val = [];
    if (b.status != null) { set.push('status=?'); val.push(Number(b.status) ? 1 : 0); }
    if (b.display != null) { set.push('display=?'); val.push(String(b.display).trim()); }
    if (b.scope != null) { set.push('scope=?'); val.push(String(b.scope).trim()); }
    if (b.type != null) {
      const t = String(b.type);
      if (!['admin','advertiser','publisher'].includes(t)) return res.status(400).json({ error: 'type 必须是 admin/advertiser/publisher' });
      // 不允许改自己的角色（防把自己降权后无法再管理）
      if (a.username === req.account.u && a.type === req.account.t) return res.status(400).json({ error: '不能修改当前登录账号自己的角色（防自锁）' });
      set.push('type=?'); val.push(t);
      if (t === 'admin') set.push("scope='*'");
    }
    if (!set.length) return res.status(400).json({ error: '无可更新字段' });
    val.push(id);
    const [r] = await pool.query('UPDATE accounts SET ' + set.join(',') + ' WHERE id=?', val);
    if (!r.affectedRows) return res.status(404).json({ error: 'account not found' });
    await security.logAudit(req, 'account:update', 'account#' + id, JSON.stringify(b).slice(0, 200));
    res.json({ ok: true });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// 管理员重置任意账号密码 —— 开发者忘记密码时由管理员在此设置新密码。
// 此前全站无任何密码重置能力，导致「忘记密码→找管理员→管理员也改不了」的死锁。
app.post('/api/accounts/:id/password', security.requireAuth('admin'), async (req, res) => {
  const id = +req.params.id; const password = String((req.body || {}).password || '');
  if (password.length < 6) return res.status(400).json({ error: '密码至少 6 位' });
  try {
    const [r] = await pool.query('UPDATE accounts SET pass_hash=? WHERE id=?', [security.hashPwd(password), id]);
    if (!r.affectedRows) return res.status(404).json({ error: 'account not found' });
    await security.logAudit(req, 'account:reset_password', 'account#' + id, '');
    res.json({ ok: true });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// 管理员删除账号（此前只能停用，无法真正删除假/多余账号）
app.delete('/api/accounts/:id', security.requireAuth('admin'), async (req, res) => {
  const id = +req.params.id;
  try {
    const [[a]] = await pool.query('SELECT id,type,username FROM accounts WHERE id=?', [id]);
    if (!a) return res.status(404).json({ error: 'account not found' });
    if (a.username === req.account.u && a.type === req.account.t) return res.status(400).json({ error: '不能删除当前登录的账号' });
    if (a.type === 'admin') {
      const [[c]] = await pool.query("SELECT COUNT(*) n FROM accounts WHERE type='admin' AND status=1 AND id<>?", [id]);
      if (Number(c && c.n) === 0) return res.status(400).json({ error: '不能删除最后一个启用中的管理员' });
    }
    await pool.query('DELETE FROM accounts WHERE id=?', [id]);
    await security.logAudit(req, 'account:delete', 'account#' + id, a.username);
    res.json({ ok: true });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// ===== 运营：审计日志查询 + CSV 导出（#11，管理员）=====
app.get('/api/admin/audit', security.requireAuth('admin'), async (req, res) => {
  try {
    const w = [], v = [];
    if (req.query.actor) { w.push('actor=?'); v.push(String(req.query.actor)); }
    if (req.query.action) { w.push('action LIKE ?'); v.push('%' + String(req.query.action) + '%'); }
    if (req.query.target) { w.push('target LIKE ?'); v.push('%' + String(req.query.target) + '%'); }
    const limit = Math.min(1000, Math.max(1, Number(req.query.limit) || 200));
    const [rows] = await pool.query('SELECT * FROM admin_audit ' + (w.length ? 'WHERE ' + w.join(' AND ') : '') + ' ORDER BY id DESC LIMIT ' + limit, v);
    if (String(req.query.format || '').toLowerCase() === 'csv') {
      const head = 'id,actor,action,target,detail,ip,created_at';
      const esc = (x) => '"' + String(x == null ? '' : x).replace(/"/g, '""') + '"';
      const csv = '﻿' + [head].concat(rows.map(r => [r.id, r.actor, r.action, r.target, r.detail, r.ip, r.created_at].map(esc).join(','))).join('\n');
      res.setHeader('Content-Type', 'text/csv; charset=utf-8');
      res.setHeader('Content-Disposition', `attachment; filename="admin_audit_${Date.now()}.csv"`);
      return res.send(csv);
    }
    res.json({ items: rows, total: rows.length });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// ===== #12 邀请码 / 白名单：受控开通管理员 =====
// 现状问题：管理员只能由现有管理员创建 → 现实中易共用一个 root(admin/admin123)。本模块改为「邀请码」：
// 管理员生成一次性邀请码 → 被邀请人凭码自助开通独立管理员账号（各自强密码 + 各自可开 2FA），全程审计留痕。
// 注意：邀请码不替代根账号强口令——生产仍应由 ADMIN_PASS 注入随机强口令，禁用默认 admin123。
const genInviteCode = () => (crypto.randomBytes(9).toString('base64url').toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 12)) || ('INV' + Date.now().toString(36).toUpperCase());

// 可选角色清单（供后台"账号与权限"页下拉使用）
app.get('/api/admin/roles', security.requireAuth('admin'), (req, res) => {
  res.json({
    roles: Object.keys(security.ROLE_SCOPES).map((r) => ({ role: r, name: security.ROLE_CN[r] || r, scopes: security.roleScopes(r) })),
    invitable: security.INVITABLE_ROLES.slice(),
    default_invite_role: security.DEFAULT_INVITE_ROLE,
    note: 'admin_owner 为超级管理员，不可通过邀请码发放（防无限裂变）',
  });
});
// Fix-02：生成邀请码 = 高权限写操作，仅超级管理员(scope 含 admin:invite:write 或 *)可执行。
// 子管理员角色一律不含该 scope → 无法再生成邀请码，裂变链路在此断开。
app.post('/api/admin/invites', security.requireAuth('admin'), security.requireScope('admin:invite:write'), async (req, res) => {
  const b = req.body || {};
  const note = String(b.note || '').trim().slice(0, 120);
  const days = Math.min(90, Math.max(1, Number(b.expires_days) || 14));
  // 角色白名单校验：admin_owner 不可被发放（否则等价于复制超级管理员）
  const role = String(b.role || security.DEFAULT_INVITE_ROLE).trim();
  if (!security.INVITABLE_ROLES.includes(role)) {
    return res.status(400).json({ error: 'role 不合法或不可发放', allowed: security.INVITABLE_ROLES });
  }
  const code = genInviteCode();
  try {
    await pool.query('INSERT INTO admin_invites (code,created_by,note,role,expires_at) VALUES (?,?,?,?,DATE_ADD(NOW(),INTERVAL ? DAY))',
      [code, String((req.account && req.account.u) || 'admin'), note, role, days]);
    await security.logAudit(req, 'admin:invite_create', code, 'role=' + role + ' ' + note);
    res.json({ ok: true, code, role, scopes: security.roleScopes(role), expires_in_days: days, note });
  } catch (e) { res.status(500).json({ error: e.message }); }
});
app.get('/api/admin/invites', security.requireAuth('admin'), async (req, res) => {
  try {
    const [rows] = await pool.query('SELECT code,created_by,note,role,expires_at,used_by,used_at,created_at FROM admin_invites ORDER BY created_at DESC LIMIT 200');
    res.json({ items: rows });
  } catch (e) { res.status(500).json({ error: e.message }); }
});
// 凭邀请码自助开通管理员（公开端点，但必须持一次性有效邀请码）
// Fix-08：字段名同时接受 code / invite_code，username / email —— 文档与页面 hint 怎么写都能通
app.post('/api/account/register-admin', async (req, res) => {
  const b = req.body || {};
  const code = String(b.code || b.invite_code || '').trim().toUpperCase();
  const username = String(b.username || b.email || '').trim().toLowerCase();
  const password = String(b.password || '');
  if (!code || !username || !password) return res.status(400).json({ error: 'code(或 invite_code), username(或 email), password required' });
  if (password.length < 8) return res.status(400).json({ error: '为安全起见，管理员密码至少 8 位' });
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(username)) return res.status(400).json({ error: 'username 需为邮箱（作为登录名）' });
  try {
    const [[inv]] = await pool.query('SELECT * FROM admin_invites WHERE code=? FOR UPDATE', [code]);
    if (!inv) return res.status(400).json({ error: '邀请码无效' });
    if (inv.used_by) return res.status(400).json({ error: '邀请码已被使用' });
    if (inv.expires_at && new Date(inv.expires_at).getTime() < Date.now()) return res.status(400).json({ error: '邀请码已过期' });
    // 角色隔离查重（2026-10-24 修复）：登录端的设计就是"同一邮箱可同时拥有广告主与开发者
    // （及运营）账号、登录时按 type 消歧"（见 /api/account/login），广告主与开发者的注册查重
    // 也都已带 type 过滤。这里此前是全局查重——用已注册过广告主/开发者的邮箱兑换运营邀请码
    // 会误报"该登录名已被占用"，与注册页"管理员与广告主/开发者链路完全隔离"的承诺相矛盾。
    const [[dup]] = await pool.query("SELECT id FROM accounts WHERE username=? AND type='admin'", [username]);
    if (dup) return res.status(409).json({ error: '该邮箱已注册运营账号；如需另开运营账号请用其它邮箱', code: 'ADMIN_EMAIL_TAKEN' });
    // Fix-02：scope 由邀请码携带的角色推导，永不为 '*'
    const role = security.isValidRole(inv.role) ? inv.role : security.DEFAULT_INVITE_ROLE;
    const scope = (role === 'admin_owner' ? security.DEFAULT_INVITE_ROLE : role);
    const scopes = security.roleScopes(scope);
    const accCode = genAccountCode('admin');
    await pool.query('INSERT INTO accounts (type,username,pass_hash,scope,role,display,account_code,created_by) VALUES (?,?,?,?,?,?,?,?)',
      ['admin', username, security.hashPwd(password), scopes.join(','), scope, String(b.display || '').trim() || username, accCode, 'invite:' + code]);
    await pool.query('UPDATE admin_invites SET used_by=?, used_at=NOW() WHERE code=?', [username, code]);
    await pool.query('INSERT INTO admin_audit (actor,action,target,detail,ip) VALUES (?,?,?,?,?)',
      [username, 'admin:invite_redeem', username, 'code=' + code + ' role=' + scope, String(req.ip || '')]);
    res.json({
      ok: true, username, account_code: accCode, role: scope, role_name: security.ROLE_CN[scope] || scope, scope: scopes.join(','),
      scopes,
      note: '管理员账号已开通（角色：' + (security.ROLE_CN[scope] || scope) + '）；请登录后立即开启两步验证(2FA)，并妥善保管本账号',
    });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// ===== Fix-01 演示账号——已拆至 routes_demo.js（mountAccounts，挂载于演示控制台位置）=====

// 广告主自助开户（公开，对标 AppLovin 自助投放平台）：注册独立账号 + 作用域
// 与媒体入驻同理——注册即开通独立账号，登录后仅看自己作用域
app.post('/api/signup/advertiser', async (req, res) => {
  const { username, password, advertiser, display, company, tax_id, app_category, target_cpm_cny, landing_url, goal, phone } = req.body || {};
  if (!username || !password) return res.status(400).json({ error: 'username,password required' });
  if (String(password).length < 6) return res.status(400).json({ error: 'password 至少 6 位' });
  const scope = (advertiser || username).toString().trim();
  if (!scope) return res.status(400).json({ error: 'advertiser(作用域) 必填' });
  // 手机号：选填但必须合法、且同一角色下唯一（一个手机号 = 一个广告主身份）
  const phoneNorm = String(phone || '').replace(/\s|-/g, '');
  if (phoneNorm && !/^1[3-9]\d{9}$/.test(phoneNorm)) return res.status(400).json({ error: '手机号格式不正确（11 位，1 开头）' });
  try {
    // 查重按 (角色,登录账号)：同一邮箱可再注册开发者角色，互不冲突
    const [[dup]] = await pool.query("SELECT id,account_code,api_key FROM accounts WHERE username=? AND type='advertiser'", [username]);
    if (dup) {
      // 幂等：重复开户返回已有账号（不重置 account_code / api_key），避免"重注册即换新码、已嵌 SDK 失效"
      const token = security.issueToken({ username, type: 'advertiser', scope });
      return res.json({ ok: true, idempotent: true, username, scope, token,
        account: { username, account_code: dup.account_code },
        note: '该邮箱已注册广告主账号，返回已有账号（账号码不变）；忘记密码请联系运营重置' });
    }
    if (phoneNorm) {
      const [[pdup]] = await pool.query("SELECT id FROM accounts WHERE phone=? AND type='advertiser' LIMIT 1", [phoneNorm]).catch(() => [[]]);
      if (pdup) return res.status(409).json({ error: '该手机号已绑定其它广告主账号；如需变更请联系运营', code: 'PHONE_TAKEN' });
    }
    const advCode = genAccountCode('advertiser');
    await pool.query('INSERT INTO accounts (type,username,pass_hash,scope,display,created_by,api_key,account_code,phone) VALUES (?,?,?,?,?,?,?,?,?)',
      ['advertiser', username, security.hashPwd(password), scope, display || scope, 'self-signup', newAdvKey(), advCode, phoneNorm]);
    // 注册来源归因（2026-10-30）：此前 accounts 只写死 created_by='self-signup'，
    // 只能区分"自助 vs 运营创建"，答不了"哪个渠道带来的"。首次触点由 track.js 随请求带上来。
    regAttrib.apply(pool, 'username=? AND type=?', [username, 'advertiser'], regAttrib.pick(req.body || {})).catch(() => {});
    // ②⑥ 开户即建余额账户（初始 0 → 需充值后才参拍）与广告主 API key，避免"开户即可投但账户没钱"
    await pool.query('INSERT IGNORE INTO adv_balance (advertiser,balance_micros) VALUES (?,0)', [scope]).catch(() => {});
    // 开户资料（品类 / 目标CPM / 落地页）落库：建计划时自动回填，避免"开户填一遍、建计划再填一遍"
    await pool.query(`CREATE TABLE IF NOT EXISTS advertiser_profile (
      advertiser VARCHAR(128) PRIMARY KEY,
      company VARCHAR(128) DEFAULT '',
      tax_id VARCHAR(64) DEFAULT '',
      app_category VARCHAR(32) DEFAULT '',
      target_cpm_cny DECIMAL(10,2) DEFAULT 6,
      landing_url VARCHAR(256) DEFAULT '',
      updated_at BIGINT DEFAULT 0)`).catch(() => {});
    await pool.query("ALTER TABLE advertiser_profile ADD COLUMN company VARCHAR(128) DEFAULT ''").catch(() => {});
    await pool.query("ALTER TABLE advertiser_profile ADD COLUMN tax_id VARCHAR(64) DEFAULT ''").catch(() => {});
    // 开户目标（投放目标 install/purchase/retention/brand）+ 账户层合规基线（隐私政策 / DPA / 异常告警）
    await pool.query("ALTER TABLE advertiser_profile ADD COLUMN goal VARCHAR(32) DEFAULT ''").catch(() => {});
    await pool.query("ALTER TABLE advertiser_profile ADD COLUMN privacy_policy_url VARCHAR(512) DEFAULT ''").catch(() => {});
    await pool.query("ALTER TABLE advertiser_profile ADD COLUMN dpa_url VARCHAR(512) DEFAULT ''").catch(() => {});
    await pool.query("ALTER TABLE advertiser_profile ADD COLUMN alert_over_budget TINYINT DEFAULT 1").catch(() => {});
    await pool.query("ALTER TABLE advertiser_profile ADD COLUMN alert_anomaly TINYINT DEFAULT 1").catch(() => {});
    await pool.query("ALTER TABLE advertiser_profile ADD COLUMN alert_email VARCHAR(128) DEFAULT ''").catch(() => {});
    await pool.query("ALTER TABLE advertiser_profile ADD COLUMN terms_url VARCHAR(512) DEFAULT ''").catch(() => {});
    await pool.query("ALTER TABLE advertiser_profile ADD COLUMN coppa_mode TINYINT DEFAULT 0").catch(() => {});
    // SKAN 4.0 转化值建模（conversion value schema）：事件 → coarse/fine 值的映射，供 iOS 侧回填
    await pool.query("ALTER TABLE advertiser_profile ADD COLUMN skan_cv_schema TEXT").catch(() => {});
    await pool.query("ALTER TABLE advertiser_profile ADD COLUMN alert_email VARCHAR(128) DEFAULT ''").catch(() => {});
    await pool.query(`INSERT INTO advertiser_profile (advertiser,company,tax_id,app_category,target_cpm_cny,landing_url,goal,updated_at)
      VALUES (?,?,?,?,?,?,?,?) ON DUPLICATE KEY UPDATE company=VALUES(company), tax_id=VALUES(tax_id),
      app_category=VALUES(app_category), target_cpm_cny=VALUES(target_cpm_cny),
      landing_url=VALUES(landing_url), goal=VALUES(goal), updated_at=VALUES(updated_at)`,
      [scope, String(company || display || scope), String(tax_id || ''), String(app_category || ''), Number(target_cpm_cny) || 6, String(landing_url || ''), String(goal || ''), Date.now()]).catch(() => {});
    // ③ 示例素材不再在注册时自动下发（2026-10-20 迁移）：
    //    原逻辑在开户时隐式 INSERT 一套示例素材，走查反馈把它从注册环节挪到
    //    「广告系列 → 准备投放」引导里，由广告主按需一键获取（POST /api/advertiser/sample-creatives），
    //    注册保持一步、不隐式塞素材。下方开户 / 验证码逻辑保持不变。
    const token = security.issueToken({ username, type: 'advertiser', scope });
    // 【P1 邮箱验证】新账号生成邮箱验证码（默认在响应里明文返回用于演示；
    // 配置 SMTP / SES / SendGrid 后自动切换到真实邮件通道）。
    // 未验证的账号仍可登录（软提示），但 /api/account/me 会返回 email_verified=false；
    // 充值 / S2S 强校验 / 媒体分成等敏感操作会检查该标记并提示。
    let verifyCode = null, verifySent = false, verifyViaMail = false;
    try {
      await pool.query('ALTER TABLE accounts ADD COLUMN email_verified TINYINT DEFAULT 0').catch(() => {});
      await pool.query('ALTER TABLE accounts ADD COLUMN verify_code VARCHAR(16)').catch(() => {});
      await pool.query('ALTER TABLE accounts ADD COLUMN verify_code_expires BIGINT DEFAULT 0').catch(() => {});
      if (!dup) {
        // 首次创建：生成 6 位验证码（15 分钟有效），落库并尝试发送
        const code = String(Math.floor(100000 + Math.random() * 900000));
        const expires = Date.now() + 15 * 60 * 1000;
        await pool.query('UPDATE accounts SET verify_code=?, verify_code_expires=?, email_verified=0 WHERE username=? AND type="advertiser" ORDER BY id DESC LIMIT 1',
          [code, expires, username]).catch(async () => {
          // MySQL UPDATE ... LIMIT 需要 GROUP BY；用 subquery 兜底
          const [[last]] = await pool.query("SELECT id FROM accounts WHERE username=? AND type='advertiser' ORDER BY id DESC LIMIT 1", [username]).catch(() => [[]]);
          if (last) await pool.query('UPDATE accounts SET verify_code=?, verify_code_expires=?, email_verified=0 WHERE id=?',
            [code, expires, last.id]).catch(() => {});
        });
        verifyCode = code;
        verifySent = true;
        verifyViaMail = false;
        // 尝试真实邮件通道（SMTP / SES）：配置了才走，否则明文返回用于演示
        // 模拟邮箱（@demo.dev 等）绝不走真实 SMTP：域名不存在会硬退信到运营真实邮箱。
        // 改成本地回显验证码（shouldEchoCode 已含 isMockEmail），验证码照样能完成验证。
        if (canSendRealMail(username)) {
          try {
            const nodemailer = require('nodemailer');
            const transporter = nodemailer.createTransport({
              host: SMTP_HOST,
              port: Number(process.env.SMTP_PORT) || 587,
              secure: Number(process.env.SMTP_PORT) === 465,   // 465=SSL 直连（QQ 邮箱等）；587=STARTTLS
              auth: { user: process.env.SMTP_USER, pass: process.env.SMTP_PASS },
            });
            await transporter.sendMail({
              from: process.env.SMTP_FROM || 'no-reply@applink.demo',
              to: username,
              subject: 'AppLink 邮箱验证',
              text: '您的 AppLink 广告主账号验证码：' + code + '（15 分钟内有效）\n\n请登录后台，在「账户与服务 → 邮箱验证」中输入验证码完成验证。',
            });
            verifySent = false; // 已发邮件，无需明文
            verifyViaMail = true;
          } catch (mailErr) {
            console.error('[verify-email] SMTP failed, fallback to plaintext:', mailErr.message);
          }
        }
      }
      // 幂等分支：老账号已存在时不重置代码（避免"重注册→新代码→旧 SDK 失效"）
      if (dup) { verifyCode = null; verifySent = false; }
    } catch (e) { console.error('[verify-email]', e.message); }
    res.json({
      ok: true,
      username, scope, token,
      // 不再回显密码明文（2026-10-21 走查反馈）：password 是调用方刚传进来的，回显既无价值又有泄露风险；
      // 平台只保存加盐哈希，忘记密码走登录页「忘记密码」重置。
      account: { username, account_code: advCode, email_verified: false },
      email_verification: {
        required: true,
        code: shouldEchoCode(username) ? verifyCode : undefined,   // 生产真邮箱不回显（走真实邮件）；模拟邮箱回显（无法收信）
        // sent_to 只在【真的发了邮件】时为真：模拟邮箱/未配 SMTP 时不能谎称"已发送至 xxx"
        sent_to: verifyViaMail ? username : null,
        sent_via: verifyViaMail ? 'mail' : (isMockEmail(username) ? 'mock-echo' : 'none'),
        expires_in_seconds: verifyCode ? 900 : 0,
        verify_url: '/api/signup/verify-email',
        note: '新账号默认未验证；未验证也能登录与建计划，充值 / 敏感操作需先完成邮箱验证（后台「账户与服务 → 邮箱验证」）。',
      },
      note: '已开通广告主独立账号，可直接登录广告主后台（campaigns.html）。' +
            '新账号需完成邮箱验证；未验证账号仍可浏览与建计划，但充值/敏感操作会提示。',
    });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// ===== 邮箱验证（P1）：演示模式明文返回代码；配置 SMTP / SES 后自动切换为真实邮件通道 =====
// 设计原则：未验证账号仍可登录与建计划（软提示），但充值 / 敏感操作会检查该标记并提示。
// 对标 AppLovin / Google AdMob 的"新账号验证"流程，但采用更宽容的策略（避免 demo 体验被卡死）。
// 支持 advertiser / publisher 两类账号（type 参数缺省 advertiser，向后兼容）。
app.post('/api/signup/verify-email', async (req, res) => {
  const { username, code, type } = req.body || {};
  if (!username || !code) return res.status(400).json({ error: 'username,code required' });
  const acctType = String(type || 'advertiser').toLowerCase() === 'publisher' ? 'publisher' : 'advertiser';
  const acctLabel = acctType === 'publisher' ? '媒体' : '广告主';
  try {
    await pool.query('ALTER TABLE accounts ADD COLUMN email_verified TINYINT DEFAULT 0').catch(() => {});
    await pool.query('ALTER TABLE accounts ADD COLUMN verify_code VARCHAR(16)').catch(() => {});
    await pool.query('ALTER TABLE accounts ADD COLUMN verify_code_expires BIGINT DEFAULT 0').catch(() => {});
    const [[a]] = await pool.query("SELECT id, verify_code, verify_code_expires, email_verified FROM accounts WHERE username=? AND type=?", [username, acctType]);
    if (!a) return res.status(404).json({ error: '账号不存在或不是' + acctLabel + '账号' });
    if (Number(a.email_verified) === 1) return res.json({ ok: true, already_verified: true });
    if (!a.verify_code) return res.status(400).json({ error: '未找到验证码，请重新注册或调用 /api/signup/resend-verify' });
    if (Number(a.verify_code_expires) < Date.now()) return res.status(400).json({ error: '验证码已过期，请重新获取', expired: true });
    // 严禁回显正确验证码：否则"输错即得到答案"，邮箱验证可被任意人绕过
    if (String(a.verify_code) !== String(code)) return res.status(400).json({ error: '验证码不正确' });
    await pool.query("UPDATE accounts SET email_verified=1, verify_code=NULL, verify_code_expires=0 WHERE id=?", [a.id]);
    await security.logAudit(req, 'account:email_verified', String(username), 'type=' + acctType + ' code-ok').catch(() => {});
    res.json({ ok: true, email_verified: true, type: acctType, note: '邮箱验证完成，已解锁充值与敏感操作。' });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// 重新发送验证码（60s 冷却，防止被刷）
app.post('/api/signup/resend-verify', async (req, res) => {
  const { username, type } = req.body || {};
  if (!username) return res.status(400).json({ error: 'username required' });
  const acctType = String(type || 'advertiser').toLowerCase() === 'publisher' ? 'publisher' : 'advertiser';
  const acctLabel = acctType === 'publisher' ? '媒体' : '广告主';
  try {
    await pool.query('ALTER TABLE accounts ADD COLUMN verify_code VARCHAR(16)').catch(() => {});
    await pool.query('ALTER TABLE accounts ADD COLUMN verify_code_expires BIGINT DEFAULT 0').catch(() => {});
    const [[a]] = await pool.query("SELECT id, verify_code, verify_code_expires, email_verified FROM accounts WHERE username=? AND type=?", [username, acctType]);
    if (!a) return res.status(404).json({ error: '账号不存在或不是' + acctLabel + '账号' });
    if (Number(a.email_verified) === 1) return res.json({ ok: true, already_verified: true, note: '邮箱已验证，无需重新发送' });
    // 60s 冷却（用 cache）
    const cdKey = 'verify_cd:' + acctType + ':' + username;
    const cd = await cache.get(cdKey).catch(() => null);
    if (cd && Number(cd) > 0) {
      const left = Math.max(1, Math.ceil((Number(cd) - Date.now()) / 1000));
      return res.status(429).json({ error: '操作过于频繁，请 ' + left + ' 秒后再试', wait: left });
    }
    const code = String(Math.floor(100000 + Math.random() * 900000));
    const expires = Date.now() + 15 * 60 * 1000;
    await pool.query('UPDATE accounts SET verify_code=?, verify_code_expires=? WHERE id=?', [code, expires, a.id]).catch(() => {});
    await cache.set(cdKey, String(Date.now() + 60 * 1000), 60 * 1000).catch(() => {});
    // 真实邮件通道（SMTP / SES）：配置了才走；模拟邮箱（@demo.dev 等）绝不真发（会硬退信到运营邮箱）
    let sentViaMail = false;
    if (canSendRealMail(username)) {
      try {
        const nodemailer = require('nodemailer');
        const transporter = nodemailer.createTransport({
          host: process.env.SMTP_HOST, port: Number(process.env.SMTP_PORT) || 587,
          secure: Number(process.env.SMTP_PORT) === 465,   // 465=SSL 直连；587=STARTTLS
          auth: { user: process.env.SMTP_USER, pass: process.env.SMTP_PASS },
        });
        await transporter.sendMail({
          from: process.env.SMTP_FROM || 'no-reply@applink.demo', to: username,
          subject: 'AppLink ' + acctLabel + '账号邮箱验证（重新发送）',
          text: '您的 AppLink ' + acctLabel + '账号验证码：' + code + '（15 分钟内有效）',
        });
        sentViaMail = true;
      } catch (mailErr) { console.error('[resend-verify] SMTP failed:', mailErr.message); }
    }
    res.json({
      ok: true,
      type: acctType,
      // 生产一律不回显验证码：这个接口是公开的，回显=任何人都能自助"验证"任意邮箱，
      // 充值/敏感操作的验证闸门形同虚设（2026-10-20 修复：原先未配 SMTP 时无论环境都回显真码）。
      // 本地/演示需要明文时才由 ECHO_VERIFY_CODE 打开；根治做法是配置 SMTP 走真实邮件。
      code: sentViaMail ? null : (shouldEchoCode(username) ? code : undefined),
      sent_to: sentViaMail ? username : null,
      sent_via: sentViaMail ? 'mail' : (isMockEmail(username) ? 'mock-echo' : 'none'),
      expires_in_seconds: 900,
      note: sentViaMail ? ('已发送至 ' + username + '，15 分钟内有效')
        : (isMockEmail(username) ? ('模拟邮箱无法收信，验证码在响应中回显（不真实发送）：' + code)
          : (ECHO_VERIFY_CODE ? ('验证码（演示模式，生产需配置 SMTP）：' + code)
            : '平台邮件发送通道未配置（SMTP），验证码无法发送到邮箱；可继续使用后台，需要充值时请联系运营核实身份后代为验证。')),
    });
  } catch (e) { res.status(500).json({ error: e.message }); }
});
}
module.exports = { mount };
