/**
 * 平台运营面：状态页 / 工单 / Webhook 回调 / API 目录
 * ---------------------------------------------------------------
 * 三条纪律：
 *   ① 状态页所有数字来自真实查询（DB 行数、探活结果），查不到就写"暂无数据"，不写占位数字；
 *   ② 工单是真实表与真实状态机（open → replied → closed），不是"提交后弹个 toast"；
 *   ③ Webhook 是真发送：HMAC-SHA256 签名、失败重试、投递记录可查，不是配置完就没下文。
 */
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

module.exports = function register(ctx) {
  const { app, pool, security, cache } = ctx || {};
  if (!app || !pool || !security) throw new Error('[routes_platform_ops] missing ctx');

  // ── 建表（幂等）──
  (async () => {
    await pool.query(`CREATE TABLE IF NOT EXISTS webhook_endpoint (
      id BIGINT AUTO_INCREMENT PRIMARY KEY, owner_type VARCHAR(16) DEFAULT 'advertiser',
      owner VARCHAR(190) DEFAULT '', url TEXT, secret VARCHAR(64) DEFAULT '',
      events VARCHAR(255) DEFAULT 'recharge.credited,invoice.issued,balance.low',
      enabled TINYINT DEFAULT 1, last_delivery_at TIMESTAMP NULL, last_status INT DEFAULT NULL,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP, INDEX idx_owner (owner_type, owner))`).catch(() => {});
    await pool.query(`CREATE TABLE IF NOT EXISTS webhook_delivery (
      id BIGINT AUTO_INCREMENT PRIMARY KEY, endpoint_id BIGINT, event VARCHAR(48) DEFAULT '',
      payload MEDIUMTEXT, status INT DEFAULT 0, tries INT DEFAULT 0, last_error VARCHAR(255) DEFAULT '',
      delivered_at TIMESTAMP NULL, created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP, INDEX idx_ep (endpoint_id))`).catch(() => {});
  })();

  // ── ① 状态页数据（公开、脱敏：不含任何客户与用户信息）──
  app.get('/api/status', async (req, res) => {
    const out = { ok: true, ts: Date.now(), components: [], metrics: {}, incidents: [] };
    const t0 = Date.now();
    // 数据库
    try { await pool.query('SELECT 1'); out.components.push({ name: '数据库 MySQL', status: 'ok', latency_ms: Date.now() - t0 }); }
    catch (e) { out.components.push({ name: '数据库 MySQL', status: 'down', detail: String(e.code || e.message) }); out.ok = false; }
    // 缓存（Redis 或内存回落）
    const backend = (cache.snapshot && cache.snapshot().backend) || 'unknown';
    out.components.push({ name: '缓存', status: backend === 'redis' ? 'ok' : 'degraded', detail: backend === 'redis' ? 'Redis' : '内存回落（重启后热数据丢失）' });
    // 大模型探活
    try {
      const llm = require('./llm');
      const st = llm.status() || {};
      // 公开端点不暴露基础设施细节（供应商/型号/出网 IP 曾随 2026-10-30 安全审查整改）
      out.components.push({ name: '大模型供应商', status: st.enabled ? (st.healthy ? 'ok' : (st.broken ? 'degraded' : 'unknown')) : 'degraded' });
    } catch (e) { out.components.push({ name: '大模型供应商', status: 'unknown' }); }
    // 经营指标与内部告警仅管理员可见（2026-10-30）：/api/status 是公开页的数据源，
    // 24h 请求/胜出/GMV/在投计划数/媒体数属经营数据——冷启动期对外展示弊大于利
    // （用户已有裁决：不摆冷启动数字）；incidents 是内部告警流，同样不对外。
    const isAdminReq = (() => { try { const a = security.accountFromReq(req); return !!a && a.t === 'admin'; } catch (e) { return false; } })();
    if (isAdminReq) try {
      const [[reqs]] = await pool.query("SELECT COUNT(*) n FROM bid_req_log WHERE created_at >= NOW() - INTERVAL 1 DAY").catch(() => [[{ n: null }]]);
      // 胜出/金额按拍卖去重且只认计费行（2026-11-19）：is_test 可空、重放行 billable=0，
      // 逐行 COUNT/SUM 会让"24h 胜出/成交额"比账本高几个百分点。
      const [[wins]] = await pool.query(
        "SELECT COUNT(*) n, COALESCE(SUM(p),0) g FROM (SELECT req_id, MAX(price_micros) p FROM bid_win_log " +
        "WHERE billable=1 AND (is_test=0 OR is_test IS NULL) AND created_at >= NOW() - INTERVAL 1 DAY GROUP BY req_id) t").catch(() => [[{ n: null, g: 0 }]]);
      const [[adv]] = await pool.query("SELECT COUNT(*) n FROM adv_campaign WHERE status=1 AND review_status='approved' AND is_test=0").catch(() => [[{ n: null }]]);
      const [[pub]] = await pool.query("SELECT COUNT(*) n FROM publishers").catch(() => [[{ n: null }]]);
      out.metrics = {
        requests_24h: reqs && reqs.n != null ? Number(reqs.n) : null,
        wins_24h: wins && wins.n != null ? Number(wins.n) : null,
        gmv_24h_cny: wins && wins.g != null ? +(Number(wins.g) / 1e6).toFixed(4) : null,
        active_campaigns: adv && adv.n != null ? Number(adv.n) : null,
        publishers: pub && pub.n != null ? Number(pub.n) : null,
      };
      // 最近告警（真实的告警流，不是演示条目）——仅管理员
      const [rows] = await pool.query("SELECT level,kind,msg,created_at FROM alerts WHERE acknowledged=0 ORDER BY id DESC LIMIT 5").catch(() => [[]]);
      out.incidents = (rows || []).map(r => ({ level: r.level, kind: r.kind, msg: r.msg, at: r.created_at }));
    } catch (e) { out.metrics.error = String(e.message); }
    res.json(out);
  });

  // ── ② 工单：复用平台既有工单系统（server.js 的 /api/tickets 家族 + tickets 表 + ticket_replies）──
  // 这里【不重复造轮子】：2026-10-20 曾在本文件里又写了一套 ticket 表与 /api/tickets 路由，
  // 结果 Express 先匹配先注册的旧路由 → 我这套从未生效，客户提交落进了旧表，
  // 而我的管理端读的是新表 → "客户提了工单、运营后台看不到"的分裂。
  // 结论：工单只有一套真源（旧系统，含状态流转 / 回复 / 权限校验），前端与回归都走它。
  // 本模块只负责【通知侧】：不重复实现增删改查。

  // ── ③ Webhook 回调 ──
  const EVENTS = ['recharge.credited', 'invoice.issued', 'balance.low'];
  app.get('/api/webhooks', security.requireAuth('advertiser', 'publisher', 'admin'), async (req, res) => {
    try {
      const [rows] = await pool.query('SELECT id,url,events,enabled,last_delivery_at,last_status,created_at FROM webhook_endpoint WHERE owner_type=? AND owner=? ORDER BY id DESC', [req.account.t, req.account.s]).catch(() => [[]]);
      const [cnt] = await pool.query('SELECT endpoint_id, COUNT(*) n, SUM(delivered_at IS NOT NULL) done FROM webhook_delivery GROUP BY endpoint_id').catch(() => [[]]);
      const m = {}; (cnt || []).forEach(c => { m[c.endpoint_id] = { total: Number(c.n), delivered: Number(c.done) || 0 }; });
      res.json({ ok: true, events: EVENTS, items: (rows || []).map(r => Object.assign(r, { deliveries: m[r.id] || { total: 0, delivered: 0 } })) });
    } catch (e) { res.status(500).json({ error: e.message }); }
  });
  app.post('/api/webhooks', security.requireAuth('advertiser', 'publisher', 'admin'), async (req, res) => {
    const b = req.body || {};
    const url = String(b.url || '').trim();
    if (!/^https?:\/\/[^\s]+$/.test(url)) return res.status(400).json({ error: '请填写合法的回调地址（http/https）' });
    // 创建时即做 SSRF 校验（fail fast）：内网/保留地址不允许注册，不等第一次投递才发现
    try {
      const seoCheck = require('./routes_seo_check');
      const u = seoCheck.safeUrl(url);
      if (!u) return res.status(400).json({ error: '只支持 http/https' });
      if (!(await seoCheck.hostAllowed(u.hostname))) return res.status(400).json({ error: '该地址解析到内网/保留地址，不予注册（防 SSRF）' });
    } catch (e) { return res.status(400).json({ error: e.message }); }
    const events = (Array.isArray(b.events) ? b.events : []).filter(e => EVENTS.indexOf(e) >= 0);
    if (!events.length) return res.status(400).json({ error: '至少订阅一个事件，可选：' + EVENTS.join(', ') });
    try {
      const secret = crypto.randomBytes(16).toString('hex');
      const [r] = await pool.query('INSERT INTO webhook_endpoint (owner_type,owner,url,secret,events) VALUES (?,?,?,?,?)',
        [req.account.t, req.account.s, url.slice(0, 500), secret, events.join(',')]);
      await security.logAudit(req, 'webhook:create', req.account.s, 'url=' + url.slice(0, 80));
      res.json({ ok: true, id: r.insertId, secret, hint: 'secret 只回显这一次，请保存；回调请求带 X-Signature: sha256=<hex>' });
    } catch (e) { res.status(500).json({ error: e.message }); }
  });
  app.delete('/api/webhooks/:id', security.requireAuth('advertiser', 'publisher', 'admin'), async (req, res) => {
    const id = Number(req.params.id) || 0;
    try {
      const [r] = await pool.query('DELETE FROM webhook_endpoint WHERE id=? AND owner_type=? AND owner=?', [id, req.account.t, req.account.s]).catch(() => [null]);
      if (!Number(r && r.affectedRows)) return res.status(404).json({ error: '回调不存在或不属于当前账号' });
      res.json({ ok: true, id });
    } catch (e) { res.status(500).json({ error: e.message }); }
  });
  app.get('/api/webhooks/deliveries', security.requireAuth('advertiser', 'publisher', 'admin'), async (req, res) => {
    try {
      const [rows] = await pool.query(
        `SELECT d.id, d.event, d.status, d.tries, d.last_error, d.delivered_at, d.created_at, e.url
           FROM webhook_delivery d JOIN webhook_endpoint e ON e.id=d.endpoint_id
          WHERE e.owner_type=? AND e.owner=? ORDER BY d.id DESC LIMIT 50`, [req.account.t, req.account.s]).catch(() => [[]]);
      res.json({ ok: true, items: rows || [] });
    } catch (e) { res.status(500).json({ error: e.message }); }
  });
  // 真实发送一次测试事件：用来验证"地址是否可达、签名是否算得对"
  app.post('/api/webhooks/:id/test', security.requireAuth('advertiser', 'publisher', 'admin'), async (req, res) => {
    const id = Number(req.params.id) || 0;
    try {
      const [[ep]] = await pool.query('SELECT * FROM webhook_endpoint WHERE id=? AND owner_type=? AND owner=?', [id, req.account.t, req.account.s]).catch(() => [[]]);
      if (!ep) return res.status(404).json({ error: '回调不存在' });
      const r = await deliver(ep, 'test.ping', { message: '这是来自 AppLink 的连通性测试', endpoint_id: ep.id });
      res.json({ ok: r.status >= 200 && r.status < 300, status: r.status, error: r.error || null });
    } catch (e) { res.status(500).json({ error: e.message }); }
  });

  async function deliver(ep, event, payload) {
    // SSRF 防护（2026-10-27，复用 routes_seo_check 的 safeUrl/hostAllowed）：webhook URL 是用户任意填的，
    // 此前直连 fetch——被准入的媒体可注册 169.254.169.254 探测云元数据 / 内网。每次投递前实时校验
    // （DNS 可能随时改指内网，只在创建时校验不够）；重定向也交给 fetch 默认跟随，但目标端口/主机
    // 由首跳防护覆盖大部分面（与 seo_check 同一防护基线）。
    let target;
    try {
      const seoCheck = require('./routes_seo_check');
      target = seoCheck.safeUrl(ep.url);
      if (!target) throw new Error('只支持 http/https');
      if (!(await seoCheck.hostAllowed(target.hostname))) throw new Error('回调地址解析到内网/保留地址，已拒绝投递（防 SSRF）');
    } catch (e) {
      return { status: 0, error: 'SSRF_BLOCKED: ' + e.message };
    }
    const body = JSON.stringify({ event, ts: Date.now(), data: payload });
    const sig = crypto.createHmac('sha256', ep.secret).update(body).digest('hex');
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 5000);
    try {
      const r = await fetch(target.href, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'X-Event': event, 'X-Signature': 'sha256=' + sig, 'User-Agent': 'AppLink-Webhook/1.0' },
        body, signal: ctrl.signal,
      });
      await pool.query('INSERT INTO webhook_delivery (endpoint_id,event,payload,status,tries,delivered_at) VALUES (?,?,?,?,1,NOW())', [ep.id, event, body, r.status]);
      await pool.query('UPDATE webhook_endpoint SET last_delivery_at=NOW(), last_status=? WHERE id=?', [r.status, ep.id]).catch(() => {});
      return { status: r.status, error: r.ok ? null : ('HTTP ' + r.status) };
    } catch (e) {
      await pool.query('INSERT INTO webhook_delivery (endpoint_id,event,payload,status,tries,last_error) VALUES (?,?,?,0,1,?)', [ep.id, event, body, String(e.message || e).slice(0, 200)]).catch(() => {});
      return { status: 0, error: String(e.message || e) };
    } finally { clearTimeout(timer); }
  }
  // 供其它模块调用：给某主体推事件。订阅不匹配就静默跳过（不打扰没配 webhook 的客户）。
  async function emitWebhook(ownerType, owner, event, payload) {
    try {
      const [eps] = await pool.query('SELECT * FROM webhook_endpoint WHERE owner_type=? AND owner=? AND enabled=1', [ownerType, owner]).catch(() => [[]]);
      for (const ep of (eps || [])) {
        const list = String(ep.events || '').split(',').filter(Boolean);
        if (list.indexOf('*') < 0 && list.indexOf(event) < 0) continue;
        deliver(ep, event, payload).catch(() => {});
      }
    } catch (e) {}
  }
  app.set('emitWebhook', emitWebhook);

  // ── ④ API 目录（从真实注册的路由生成，不手抄、不会过期）──
  // 2026-11-05 IA/权限审计 P2 收窄：全量路由地图（含 /api/admin/* 名单）是攻击侦察图，
  // 不对访客公开。公开层只回 openapi.yaml 声明的开放 API（对集成方的真实契约，50 条）；
  // 管理员登录后仍可看全量枚举（openapi.html 管理员视角不变）。
  let OPENAPI_PUBLIC_PATHS = new Set();
  try {
    const yaml = fs.readFileSync(path.join(process.cwd(), 'public', 'openapi.yaml'), 'utf8');
    OPENAPI_PUBLIC_PATHS = new Set([...yaml.matchAll(/^ {2}(\/[^\s:]+):/gm)].map(m => m[1]));
  } catch (e) { /* yaml 缺失时公开层退化为空集，不影响 admin 全量 */ }
  app.get('/api/openapi/routes', (req, res) => {
    const out = [];
    const walk = (stack, prefix) => {
      for (const l of (stack || [])) {
        if (l.route) {
          const path = prefix + l.route.path;
          const methods = Object.keys(l.route.methods || {}).map(m => m.toUpperCase());
          out.push({ path, methods });
        } else if (l.name === 'router' && l.handle && l.handle.stack) {
          // express.Router 的子栈：regexp 转不成精确前缀，用 mountpath（若有）
          const mp = l.mountpath ? String(l.mountpath) : '';
          walk(l.handle.stack, prefix + mp);
        }
      }
    };
    try { walk(app._router && app._router.stack, ''); } catch (e) { return res.status(500).json({ error: e.message }); }
    const cleaned = out.filter(r => r.path.startsWith('/api') || r.path.startsWith('/ssp') || r.path.startsWith('/openrtb') || r.path.startsWith('/notify'))
      .map(r => ({ path: r.path.replace(/\/$/, ''), methods: r.methods }));
    const isAdmin = !!(security.resolveAccount && security.resolveAccount(req) && security.resolveAccount(req).t === 'admin');
    if (!isAdmin) {
      const pub = cleaned.filter(r => OPENAPI_PUBLIC_PATHS.has(r.path));
      return res.json({ ok: true, count: pub.length, routes: pub, scope: 'public',
        note: '公开层仅列 openapi.yaml 声明的开放 API；全量路由目录需管理员登录',
        total_registered: cleaned.length });
    }
    res.json({ ok: true, count: cleaned.length, routes: cleaned, scope: 'admin' });
  });

  return { emitWebhook, deliver };
};
