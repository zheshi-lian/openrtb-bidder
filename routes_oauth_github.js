'use strict';
/**
 * GitHub OAuth 快速注册/登录（R6 2026-10-26）—— 零外部依赖，环境变量门控
 *
 * 定位：降低开发者入驻的第一道门槛（注册表单+设密码劝退一部分人）。
 *   · role=advertiser：GitHub 授权 → 按主邮箱自动开户（免密注册，一步进控制台）；
 *   · role=publisher：开发者入驻仍需域名（GitHub 无法替你证明域名归属），
 *     GitHub 在这里做两件事——主邮箱命中已入驻账号 = 一键登录；未命中 = 引导回
 *     register.html#publisher 补域名（邮箱字段已自动带上 GitHub 邮箱）。
 *
 * 环境变量（未配置时全部端点 404，前端按钮隐藏——与 oidc.js 同一套门控哲学）：
 *   GITHUB_CLIENT_ID=...        (必填，GitHub OAuth App)
 *   GITHUB_CLIENT_SECRET=...    (必填)
 *   GITHUB_REDIRECT_URI=https://<域名>/api/auth/github/callback  (可选，默认按 PUBLIC_BASE 拼)
 *   GITHUB_AUTO_PROVISION=1     (默认 1：advertiser 首次授权自动开户；0 = 仅允许已存在账号登录)
 *
 * 安全要点：
 *   · state 防 CSRF（cache 一次性消费，10 分钟 TTL）；
 *   · 回调不回传长效 token，只回 60 秒一次性 code，前端 POST /api/auth/github/exchange 换
 *     security.issueToken 签发的会话令牌——token 不进 URL，不进浏览器历史；
 *   · 只信任 GitHub 主邮箱（verified=true）；邮箱未验证的 GitHub 账号拒绝开户。
 */
const crypto = require('crypto');

function initGithubOauth(deps) {
  const { app, pool, cache, security, genAccountCode } = deps || {};
  if (!app || !pool || !cache || !security || !genAccountCode) throw new Error('[github-oauth] missing deps');

  const CFG = {
    get clientId() { return String(process.env.GITHUB_CLIENT_ID || ''); },
    get clientSecret() { return String(process.env.GITHUB_CLIENT_SECRET || ''); },
    get redirectUri() {
      return String(process.env.GITHUB_REDIRECT_URI ||
        ((process.env.PUBLIC_BASE || 'https://dellai.xyz').replace(/\/+$/, '') + '/api/auth/github/callback'));
    },
    get autoProvision() { return process.env.GITHUB_AUTO_PROVISION !== '0'; },
  };
  const enabled = () => !!(CFG.clientId && CFG.clientSecret);
  const _newKey = () => 'ak_' + crypto.randomBytes(16).toString('hex');

  app.get('/api/auth/github/status', (req, res) => {
    if (!enabled()) return res.status(404).json({ enabled: false });
    res.json({ enabled: true, auto_provision: CFG.autoProvision });
  });

  // 启动授权：302 到 GitHub authorize，state 存 cache
  app.get('/api/auth/github/start', (req, res) => {
    if (!enabled()) return res.status(404).json({ error: 'github oauth 未配置（GITHUB_CLIENT_ID / GITHUB_CLIENT_SECRET）' });
    const role = (String(req.query.role || 'advertiser') === 'publisher') ? 'publisher' : 'advertiser';
    const state = crypto.randomBytes(16).toString('hex');
    cache.set('gh:state:' + state, JSON.stringify({ role, ts: Date.now() }), 600).catch(() => {});
    const u = new URL('https://github.com/login/oauth/authorize');
    u.searchParams.set('client_id', CFG.clientId);
    u.searchParams.set('redirect_uri', CFG.redirectUri);
    u.searchParams.set('scope', 'read:user user:email');
    u.searchParams.set('state', state);
    return res.redirect(302, u.toString());
  });

  // GitHub 回调：换 token → 拉用户与主邮箱 → 匹配/开户 → 发 60s 一次性 code
  app.get('/api/auth/github/callback', async (req, res) => {
    if (!enabled()) return res.status(404).send('github oauth 未配置');
    const code = String(req.query.code || '');
    const state = String(req.query.state || '');
    if (!code || !state) return res.status(400).send('missing code/state');
    const stRaw = await cache.get('gh:state:' + state).catch(() => null);
    if (!stRaw) return res.status(400).send('state 已过期或无效，请重试（防 CSRF）');
    await cache.del('gh:state:' + state).catch(() => {});
    let role = 'advertiser';
    try { role = (JSON.parse(stRaw).role === 'publisher') ? 'publisher' : 'advertiser'; } catch (e) {}
    try {
      const tr = await fetch('https://github.com/login/oauth/access_token', {
        method: 'POST', headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify({ client_id: CFG.clientId, client_secret: CFG.clientSecret, code, redirect_uri: CFG.redirectUri }),
      });
      const tj = await tr.json().catch(() => ({}));
      if (!tj.access_token) return res.status(401).send('GitHub 授权失败：' + (tj.error_description || tj.error || 'no access_token'));
      const ghHeaders = { Authorization: 'Bearer ' + tj.access_token, Accept: 'application/vnd.github+json', 'User-Agent': 'dellai-adx' };
      const [ur, er] = await Promise.all([
        fetch('https://api.github.com/user', { headers: ghHeaders }),
        fetch('https://api.github.com/user/emails', { headers: ghHeaders }),
      ]);
      const uj = await ur.json().catch(() => ({}));
      const ej = await er.json().catch(() => []);
      const primary = (Array.isArray(ej) ? ej : []).find(e => e.primary && e.verified) ||
        (Array.isArray(ej) ? ej : []).find(e => e.verified);
      const email = String((primary && primary.email) || uj.email || '').toLowerCase();
      if (!isEmail(email)) return res.status(401).send('GitHub 账号没有已验证的邮箱，无法用于注册（请先在 GitHub 验证邮箱）');
      // 查已有账号：同邮箱同角色 → 登录；跨角色不打通（与密码注册的角色隔离口径一致）
      const [[acc]] = await pool.query('SELECT username,type,scope FROM accounts WHERE username=? AND type=?', [email, role]);
      let username = acc ? acc.username : email, scope = acc ? acc.scope : '';
      if (!acc) {
        if (role === 'publisher' || !CFG.autoProvision) {
          // 开发者角色必须补域名；或自动开户被关 → 回注册页，邮箱已带上
          return res.redirect(302, '/register.html#' + (role === 'publisher' ? 'publisher' : 'advertiser') +
            '?gh_email=' + encodeURIComponent(email));
        }
        const advCode = genAccountCode('advertiser');
        scope = email;
        await pool.query('INSERT INTO accounts (type,username,pass_hash,scope,display,created_by,api_key,account_code) VALUES (?,?,?,?,?,?,?,?)',
          ['advertiser', email, security.hashPwd(crypto.randomBytes(24).toString('hex')), scope, uj.login || email, 'github-oauth', _newKey(), advCode]);
        await pool.query('INSERT IGNORE INTO adv_balance (advertiser,balance_micros) VALUES (?,0)', [scope]).catch(() => {});
        username = email;
      } else if (acc.type !== role) {
        return res.status(403).send('该邮箱已注册为 ' + acc.type + ' 账号，请用对应角色的 GitHub 登录');
      }
      // 60s 一次性 code，前端 exchange 换正式令牌（token 不进 URL）
      const oneCode = crypto.randomBytes(24).toString('hex');
      await cache.set('gh:code:' + oneCode, JSON.stringify({ username, type: role, scope }), 60).catch(() => {});
      return res.redirect(302, '/login.html?gh_code=' + oneCode);
    } catch (e) {
      return res.status(500).send('GitHub 登录失败：' + (e.message || 'unknown'));
    }
  });

  // 前端用一次性 code 换会话令牌
  app.post('/api/auth/github/exchange', async (req, res) => {
    if (!enabled()) return res.status(404).json({ error: 'github oauth 未配置' });
    const code = String((req.body || {}).code || '').trim();
    if (!code) return res.status(400).json({ error: 'code required' });
    const raw = await cache.get('gh:code:' + code).catch(() => null);
    if (!raw) return res.status(401).json({ error: 'code 已过期或已使用，请重新走 GitHub 登录' });
    await cache.del('gh:code:' + code).catch(() => {});
    try {
      const d = JSON.parse(raw);
      const token = security.issueToken({ username: d.username, type: d.type, scope: d.scope });
      res.json({ ok: true, token, type: d.type, username: d.username, scope: d.scope });
    } catch (e) { res.status(500).json({ error: e.message }); }
  });

  function isEmail(s) { return /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(String(s || '')); }
}

module.exports = { initGithubOauth };
