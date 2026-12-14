/**
 * 账号安全补齐件：备用码 / 会话（设备）管理 / 登录限流双计数 / 子账号
 * ---------------------------------------------------------------
 * 2FA 本体（TOTP 绑定、启用、登录第二步）已由 server.js 实现且可用，本文件不重复造轮子，
 * 只补它缺的三件事——否则"开了 2FA 就等于把账号锁死在手机上"：
 *   ① 备用恢复码：手机丢失/换机时的唯一自救通道，只存哈希，用后即废
 *   ② 会话管理：能看见"谁在哪台设备登录过"，并能逐条吊销（对标 AppLovin / 汇量的登录设备管理）
 *   ③ 登录限流不仅按 IP，同时按账号计数：只按 IP 时，攻击者伪造 X-Forwarded-For 即绕过
 * 子账号：用 accounts 表自身表达（scope 继承父账号），role 决定"能做什么"，不改"能看什么"。
 */
const crypto = require('crypto');

// 备用码/密钥落库用的派生密钥：生产建议注入 ACCOUNT_ENC_KEY。
// 未注入时从 RW_SECRET 派生，保证重启后仍能解密（否则用户会锁死在门外，这比泄露更糟）。
function deriveKey() {
  const raw = process.env.ACCOUNT_ENC_KEY || process.env.RW_SECRET || 'applink-account-enc-key';
  return crypto.createHash('sha256').update(String(raw)).digest();
}
function encrypt(plain) {
  const iv = crypto.randomBytes(12);
  const c = crypto.createCipheriv('aes-256-gcm', deriveKey(), iv);
  const body = Buffer.concat([c.update(String(plain), 'utf8'), c.final()]);
  return iv.toString('base64') + '.' + c.getAuthTag().toString('base64') + '.' + body.toString('base64');
}
function decrypt(packed) {
  try {
    const [ivB, tagB, bodyB] = String(packed || '').split('.');
    const d = crypto.createDecipheriv('aes-256-gcm', deriveKey(), Buffer.from(ivB, 'base64'));
    d.setAuthTag(Buffer.from(tagB, 'base64'));
    return Buffer.concat([d.update(Buffer.from(bodyB, 'base64')), d.final()]).toString('utf8');
  } catch (e) { return ''; }
}
function codeHash(c) { return crypto.createHash('sha256').update(String(c || '').trim().toUpperCase()).digest('hex').slice(0, 32); }
function tokenFingerprint(t) { return crypto.createHash('sha256').update(String(t || '')).digest('hex').slice(0, 32); }
function clientIp(req) { return String(req.headers['x-forwarded-for'] || '').split(',')[0].trim() || String(req.ip || ''); }

module.exports = async function init({ pool, cache, security }) {
  await pool.query(`CREATE TABLE IF NOT EXISTS account_2fa_backup (
    id BIGINT AUTO_INCREMENT PRIMARY KEY,
    username VARCHAR(190) NOT NULL, type VARCHAR(16) NOT NULL DEFAULT 'advertiser',
    code_hash VARCHAR(64) NOT NULL, used TINYINT DEFAULT 0, used_at DATETIME NULL, created_at DATETIME NOT NULL,
    INDEX idx_user (username, type), INDEX idx_hash (username, type, code_hash))`).catch(() => {});
  // 历史建表（未带主键）补齐：没有自增主键就没法按行作废，备用码会变成"永不失效"。
  await pool.query(`ALTER TABLE account_2fa_backup ADD COLUMN id BIGINT AUTO_INCREMENT PRIMARY KEY FIRST`).catch(() => {});
  await pool.query(`CREATE TABLE IF NOT EXISTS account_session (
    id BIGINT AUTO_INCREMENT PRIMARY KEY, username VARCHAR(190) NOT NULL, type VARCHAR(16) NOT NULL DEFAULT 'advertiser',
    token_fp VARCHAR(64) NOT NULL, ip VARCHAR(64) DEFAULT '', ua VARCHAR(255) DEFAULT '',
    created_at DATETIME NOT NULL, last_seen_at DATETIME NULL, revoked TINYINT DEFAULT 0, revoked_by VARCHAR(190) DEFAULT '',
    expires_at DATETIME NULL, INDEX idx_user (username, type), INDEX idx_fp (token_fp))`).catch(() => {});
  // 2026-12-04 P1：脚本型/回环会话单独标记，短 TTL。不改账务令牌（X-Api-Key/HMAC 不走 here）。
  await pool.query('ALTER TABLE account_session ADD COLUMN suspect TINYINT DEFAULT 0').catch(() => {});
  await pool.query(`CREATE TABLE IF NOT EXISTS account_login_guard (
    k VARCHAR(190) NOT NULL PRIMARY KEY, tries INT DEFAULT 0, locked_until BIGINT DEFAULT 0, updated_at BIGINT DEFAULT 0)`).catch(() => {});
  await pool.query(`ALTER TABLE accounts ADD COLUMN parent_id INT DEFAULT NULL`).catch(() => {});
  await pool.query(`ALTER TABLE accounts ADD COLUMN invite_token VARCHAR(64) DEFAULT NULL`).catch(() => {});
  await pool.query(`ALTER TABLE accounts ADD COLUMN invite_status VARCHAR(16) DEFAULT 'active'`).catch(() => {});

  const G = {
    MAX: Number(process.env.LOGIN_FAIL_LIMIT || 8),
    LOCK_MS: Number(process.env.LOGIN_LOCK_MS || 5 * 60 * 1000),
  };
  async function row(k) {
    const [[r]] = await pool.query('SELECT tries, locked_until FROM account_login_guard WHERE k=?', [k]).catch(() => [[]]);
    return r || null;
  }
  async function check(kind, key) {
    const r = await row('lg:' + kind + ':' + (key || 'unknown'));
    const now = Date.now();
    if (r && Number(r.locked_until) > now) return { lock: true, wait: Math.ceil((Number(r.locked_until) - now) / 1000) };
    return { lock: false, tries: Number(r && r.tries) || 0, kind, key };
  }
  async function bump(g) {
    const tries = g.tries + 1;
    const k = 'lg:' + g.kind + ':' + (g.key || 'unknown');
    if (tries >= G.MAX) {
      await pool.query('INSERT INTO account_login_guard (k,tries,locked_until,updated_at) VALUES (?,?,?,?) ON DUPLICATE KEY UPDATE tries=VALUES(tries),locked_until=VALUES(locked_until),updated_at=VALUES(updated_at)', [k, tries, Date.now() + G.LOCK_MS, Date.now()]).catch(() => {});
      return { lock: true, wait: Math.round(G.LOCK_MS / 1000), tries: 0 };
    }
    await pool.query('INSERT INTO account_login_guard (k,tries,locked_until,updated_at) VALUES (?,?,0,?) ON DUPLICATE KEY UPDATE tries=VALUES(tries),updated_at=VALUES(updated_at)', [k, tries, Date.now()]).catch(() => {});
    return { lock: false, tries, left: G.MAX - tries };
  }
  // IP 与账号任一被锁即拒绝：这是"换 XFF 就能继续撞库"的根治办法
  async function loginGuard(ip, username) {
    const a = await check('ip', ip); if (a.lock) return a;
    const b = await check('user', username); if (b.lock) return b;
    return { lock: false, left: G.MAX - Math.max(a.tries, b.tries), _ip: a, _user: b };
  }
  async function loginFail(ip, username) {
    const a = await check('ip', ip); const ra = await bump(a);
    const b = await check('user', username); const rb = await bump(b);
    return { wait: Math.max(ra.wait || 0, rb.wait || 0), left: Math.min(ra.lock ? 0 : ra.left, rb.lock ? 0 : rb.left), lock: !!(ra.lock || rb.lock) };
  }
  async function loginReset(ip, username) {
    await pool.query('DELETE FROM account_login_guard WHERE k IN (?,?)', ['lg:ip:' + (ip || 'unknown'), 'lg:user:' + (username || 'unknown')]).catch(() => {});
  }

  async function recordSession(username, type, token, req) {
    const ip = clientIp(req).slice(0, 64);
    const ua = String(req.headers['user-agent'] || '').slice(0, 255);
    const suspect = /^curl\//i.test(ua) || /^(127\.|::1$|10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(ip) ? 1 : 0;
    // 可疑会话（脚本 curl / 回环地址）不再给 7 天长期有效期，压到 12 小时。
    await pool.query('INSERT INTO account_session (username,type,token_fp,ip,ua,suspect,created_at,last_seen_at,expires_at) VALUES (?,?,?,?,?,?,NOW(),NOW(),DATE_ADD(NOW(), INTERVAL ? HOUR))',
      [username, type, tokenFingerprint(token), ip, ua, suspect, suspect ? 12 : 168]).catch(() => {});
  }
  async function isRevoked(token) {
    const fp = tokenFingerprint(token);
    try {
      if (await cache.get('revoked:' + fp)) return true;
      // 2026-12-04 P1：expires_at 此前从未参与判定，7 天令牌事实上永久有效。
      const [[r]] = await pool.query('SELECT revoked, expires_at FROM account_session WHERE token_fp=? LIMIT 1', [fp]);
      const dead = !!r && (Number(r.revoked) === 1 || !!(r.expires_at && new Date(r.expires_at).getTime() < Date.now()));
      if (dead) { await cache.set('revoked:' + fp, 1, 30000); return true; }
    } catch (e) {}
    return false;
  }
  async function listSessions(username, type) {
    const [rows] = await pool.query('SELECT id,ip,ua,suspect,created_at,last_seen_at,revoked,expires_at FROM account_session WHERE username=? AND type=? ORDER BY id DESC LIMIT 50', [username, type]).catch(() => [[]]);
    return rows || [];
  }
  async function revokeSession(username, type, id, by) {
    const [r] = await pool.query('UPDATE account_session SET revoked=1, revoked_by=? WHERE id=? AND username=? AND type=?', [by || '', id, username, type]).catch(() => [null]);
    return Number(r && r.affectedRows) > 0;
  }
  async function revokeAll(username, type, by) {
    const [r] = await pool.query('UPDATE account_session SET revoked=1, revoked_by=? WHERE username=? AND type=? AND revoked=0', [by || '', username, type]).catch(() => [null]);
    return Number(r && r.affectedRows) || 0;
  }
  async function touchSession(token) {
    const fp = tokenFingerprint(token);
    // 每个 API 请求都 UPDATE 会打爆会话表；60 秒内只落一次 last_seen_at。
    if (await cache.get('seen:' + fp)) return;
    await cache.set('seen:' + fp, 1, 60000);
    await pool.query('UPDATE account_session SET last_seen_at=NOW() WHERE token_fp=? AND revoked=0 LIMIT 1', [fp]).catch(() => {});
  }

  async function issueBackupCodes(username, type) {
    const codes = [];
    for (let i = 0; i < 10; i++) codes.push(crypto.randomBytes(5).toString('hex').toUpperCase());
    await pool.query('DELETE FROM account_2fa_backup WHERE username=? AND type=?', [username, type]).catch(() => {});
    for (const h of codes.map(codeHash)) {
      await pool.query('INSERT INTO account_2fa_backup (username,type,code_hash,used,created_at) VALUES (?,?,?,0,NOW())', [username, type, h]).catch(() => {});
    }
    return codes;
  }
  async function useBackupCode(username, type, code) {
    const h = codeHash(code);
    // 不依赖自增主键作废（历史表结构没有 id 列，按主键更新会直接 SQL 报错），
    // 按 (user,type,code_hash) 作废并以 affectedRows 判定，避免"查到了却没更新成功"也算通过。
    const [r] = await pool.query('UPDATE account_2fa_backup SET used=1, used_at=NOW() WHERE username=? AND type=? AND code_hash=? AND used=0 LIMIT 1',
      [username, type, h]).catch(() => [null]);
    return Number(r && r.affectedRows) > 0;
  }
  async function backupCodeStat(username, type) {
    const [[r]] = await pool.query('SELECT COUNT(*) total, SUM(used=1) used FROM account_2fa_backup WHERE username=? AND type=?', [username, type]).catch(() => [[]]);
    return { total: Number(r && r.total) || 0, remaining: (Number(r && r.total) || 0) - (Number(r && r.used) || 0) };
  }

  return {
    encrypt, decrypt, codeHash, tokenFingerprint, clientIp,
    loginGuard, loginFail, loginReset,
    recordSession, isRevoked, listSessions, revokeSession, revokeAll, touchSession,
    issueBackupCodes, useBackupCode, backupCodeStat,
    cfg: G,
  };
};
