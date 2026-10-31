/**
 * routes_mmp.js —— 需求①「MMP 接入向导」路由
 * ---------------------------------------------------------------
 * 挂载方式（server.js，一行）：
 *   require('./routes_mmp')({ app, pool, security, hub: mmpHub });
 *
 * 端点（前缀 /api/mmp，均需登录：admin 或 advertiser 本人）：
 *   GET  /api/mmp/catalog        厂商目录 + 各家控制台配置步骤（前端向导渲染用）
 *   POST /api/mmp/provision      生成/重生成接入包（router_token + 可粘贴 URL + 自检 URL）
 *   GET  /api/mmp/health         接入健康度（24h/7d 回传量、命中率、勾选清单）
 *   POST /api/mmp/self-test      平台侧自检：本机回环调用回传端点，验证全链路（含 token 校验）
 *   GET  /api/mmp/postback-log   入向回传日志（对账）
 *
 * 权限纪律：广告主只能看到/操作自己的 advertiser 范围；request 里的 advertiser 参数
 * 对 advertiser 角色一律忽略（防越权看别家接入状态）。
 */
module.exports = function register(ctx) {
  const { app, pool, security, hub } = ctx || {};
  if (!app || !pool || !security || !hub) throw new Error('[routes_mmp] missing ctx: app/pool/security/hub');

  const AUTH = security.requireAuth('admin', 'advertiser');
  // advertiser 角色：范围强制为本账号；admin：取 query/body 指定
  function scopeOf(req) {
    if (req.account && req.account.t === 'advertiser') return String(req.account.s || '');
    return String((req.body && req.body.advertiser) || req.query.advertiser || '').trim();
  }

  app.get('/api/mmp/catalog', AUTH, (req, res) => {
    try {
      res.json({
        ok: true,
        providers: hub.providerList().map(p => ({
          key: p.key, label: p.label, skan: p.skan, postback_only: !!p.postback_only,
          macro_imp: p.macro_imp, macro_event: p.macro_event, macro_revenue: p.macro_revenue,
          steps: p.steps, macro_note: p.macro_note,
        })),
        note: '宏名以各 MMP 后台为准（不同版本拼写有差异）；服务端同时识别 impid/imp_id/clickid/click_id 等字段名。',
      });
    } catch (e) { res.status(500).json({ error: e.message }); }
  });

  app.post('/api/mmp/provision', AUTH, async (req, res) => {
    const adv = scopeOf(req);
    if (!adv) return res.status(400).json({ error: 'advertiser 必填（admin 需显式指定）' });
    const b = req.body || {};
    // base_url 只允许 admin 指定（防把回传地址指到第三方域）
    const baseUrl = (req.account && req.account.t === 'admin' && b.base_url) ? String(b.base_url) : undefined;
    const r = await hub.provision(pool, {
      advertiser: adv, provider: b.provider, app_id: b.app_id,
      rotate: b.rotate === 1 || b.rotate === true, base_url: baseUrl,
    });
    if (!r.ok) return res.status(400).json(r);
    try { await security.logAudit(req, 'mmp:provision', adv + ':' + r.provider, 'token=' + r.router_token.slice(0, 7) + '…'); } catch (e) {}
    res.json(r);
  });

  app.get('/api/mmp/health', AUTH, async (req, res) => {
    const adv = scopeOf(req);
    if (!adv) return res.status(400).json({ error: 'advertiser 必填（admin 需显式指定）' });
    try { res.json(await hub.health(pool, adv)); }
    catch (e) { res.status(500).json({ error: e.message }); }
  });

  // 平台侧自检：从本机回环调用真实回传端点（带该配置的 rt token），验证 token 校验 + 入账 + 日志。
  // 为什么不直接写库：绕过 HTTP 层的自检会在"token 配错 / 字段映射错"时给绿灯 —— 那正是要测的东西。
  app.post('/api/mmp/self-test', AUTH, async (req, res) => {
    const adv = scopeOf(req);
    if (!adv) return res.status(400).json({ error: 'advertiser 必填（admin 需显式指定）' });
    const b = req.body || {};
    const provider = String(b.provider || '').trim().toLowerCase();
    try {
      const p = hub.PROVIDERS[provider];
      if (!p) return res.status(400).json({ error: 'provider 无效' });
      const [[cfg]] = await pool.query('SELECT * FROM mmp_configs WHERE advertiser=? AND provider=? ORDER BY id DESC LIMIT 1', [adv, provider]);
      if (!cfg) return res.status(400).json({ error: '尚未生成接入包，请先点「生成 MMP 接入包」' });
      const base = String(b.base_url || hub.DEFAULT_BASE).replace(/\/+$/, '');
      let outbound = '';
      const useLatest = b.use_latest_imp === 1 || b.use_latest_imp === true;
      if (useLatest) {
        // 真实曝光路径：取该广告主最近一条曝光，带真实 imp_id 回传（验证"回传能匹配到曝光"）
        const [[w]] = await pool.query(
          'SELECT w.imp_id FROM bid_win_log w JOIN adv_campaign a ON a.id=w.campaign_id WHERE a.advertiser=? ORDER BY w.id DESC LIMIT 1',
          [adv]).catch(() => [[null]]);
        if (!w || !w.imp_id) return res.status(400).json({ error: '该广告主暂无真实曝光记录：先跑一次真实投放，或用默认自检（合成曝光）' });
        outbound = base + '/api/track/mmp-postback?provider=' + provider + '&rt=' + encodeURIComponent(cfg.router_token || '') +
          '&impid=' + encodeURIComponent(w.imp_id) + '&event_name=self_test&event_revenue=1';
      } else {
        if (p.postback_only) {
          return res.json({ ok: true, mode: 'skan', note: 'SKAN 由苹果直投本平台端点，无需 MMP 配置；此处只做端点存在性检查', endpoint: base + '/api/attribution/skan/postback' });
        }
        outbound = hub.buildSelfTestUrl(provider, cfg.router_token || '', base);
      }
      // 本机回环：无论 base_url 写的是哪台机器，自检都打本进程监听端口（真实验证本实例代码）
      let inner = outbound;
      try {
        const u = new URL(outbound);
        const port = (req.socket && req.socket.localPort) || process.env.PORT || 8080;
        inner = 'http://127.0.0.1:' + port + u.pathname + u.search;
      } catch (e) {}
      let status = 0, body = null, err = '';
      try {
        const r = await fetch(inner, { method: 'GET', signal: AbortSignal.timeout(8000) });
        status = r.status;
        body = await r.text();
        try { body = JSON.parse(body); } catch (e) {}
      } catch (e) { err = e.message; }
      // 查日志验证落库（自检成功的最终证据是 mmp_postback_log 出现这行）
      let logged = null;
      try {
        const [[row]] = await pool.query(
          "SELECT id,ok,inbound,imp_id,event,url,created_at FROM mmp_postback_log WHERE advertiser=? AND inbound=1 ORDER BY id DESC LIMIT 1", [adv]);
        logged = row || null;
      } catch (e) {}
      const okFlag = !err && status >= 200 && status < 300 && !!(body && (body.ok || body.test)) && !!logged;
      res.json({
        ok: okFlag, mode: useLatest ? 'real_imp' : (p.postback_only ? 'skan' : 'synthetic_imp'),
        outbound_url: outbound.replace(/rt=[^&]+/, 'rt=***'), http_status: status, inner_response: body, fetch_error: err || undefined,
        logged_row: logged,
        verdict: okFlag
          ? '链路通：回传端点可达、token 校验通过、入账并落日志。现在在 MMP 后台粘贴接入包 URL 即可接收真实回传。'
          : '链路未通：看 inner_response / fetch_error / logged_row 定位（常见：配置被禁用、token 不匹配、服务未监听本端口）。',
      });
    } catch (e) { res.status(500).json({ error: e.message }); }
  });

  app.get('/api/mmp/postback-log', AUTH, async (req, res) => {
    const adv = scopeOf(req);
    if (!adv) return res.status(400).json({ error: 'advertiser 必填（admin 需显式指定）' });
    try { res.json({ ok: true, rows: await hub.postbackLog(pool, { advertiser: adv, limit: req.query.limit, ok: req.query.ok }) }); }
    catch (e) { res.status(500).json({ error: e.message }); }
  });

  // ── 广告主自服务的 MMP 配置（mmp_configs CRUD + 测试事件）─────────────────
  // 2026-11-01 从 server.js 迁入：此前 /api/mmp 域被切成两半（本文件的接入向导 5 条 +
  // server.js 内联的配置 5 条），改配置要翻另一个文件，且 provider/token 口径容易漂移。
  // 迁移纪律：handler 逐字搬运，只把 mmpHub 换成 ctx 注入的 hub。
  // 兼容 adv-account.html 前端字段名：partner（→provider）、app_id、key（→api_key）、
  // skan_source_id、conversion_window_days、skan_bucket。
  // postback_url 不再是必填：SKAN/AppsFlyer 场景下用 app_id + api_key 即可，
  // postback_url 可选（S2S 回传由平台侧代理）。
  function normMmpConfig(b) {
    const o = Object.assign({}, b);
    if (o.provider == null && o.partner != null) o.provider = String(o.partner).toLowerCase();
    if (o.api_key == null && o.key != null) o.api_key = String(o.key);
    if (o.app_id != null) o.app_id = String(o.app_id).trim().slice(0, 128);
    if (o.api_key != null) o.api_key = String(o.api_key).trim().slice(0, 512);
    if (o.postback_url != null) o.postback_url = String(o.postback_url).trim().slice(0, 512);
    o.skan_source_id = Number(o.skan_source_id) || 1;
    o.conversion_window_days = Number(o.conversion_window_days) || 7;
    o.skan_bucket = Number(o.skan_bucket) || 14;
    // 入向回传安全：secret（HMAC 验签密钥）与 ip_allow（MMP 出口 IP 白名单）
    if (o.secret != null) o.secret = String(o.secret).trim().slice(0, 128);
    if (o.ip_allow != null) o.ip_allow = String(o.ip_allow).trim().slice(0, 255);
    return o;
  }
  app.get('/api/mmp/config', security.requireAuth('admin', 'advertiser'), async (req, res) => {
    try {
      const adv = (req.account.t === 'advertiser') ? req.account.s : String(req.query.advertiser || '').trim();
      if (!adv) return res.status(400).json({ error: 'advertiser 必填' });
      const [rows] = await pool.query('SELECT * FROM mmp_configs WHERE advertiser=? ORDER BY id DESC', [adv]);
      // 前端 adv-account.html 期望单对象；同时兼容数组模式（?all=1 返回全量）
      if (req.query.all === '1') return res.json(rows);
      const r = rows[0] || null;
      if (!r) return res.json(null);
      res.json(Object.assign({}, r, { partner: r.provider || '', key: r.api_key || '' }));
    } catch (e) { res.status(500).json({ error: e.message }); }
  });
  app.post('/api/mmp/config', security.requireAuth('admin', 'advertiser'), async (req, res) => {
    const b = normMmpConfig(req.body || {});
    const adv = (req.account.t === 'advertiser') ? req.account.s : String(b.advertiser || '').trim();
    if (!adv) return res.status(400).json({ error: 'advertiser 必填' });
    if (!String(b.provider || b.partner || '').trim() && !String(b.app_id || '').trim() && !String(b.postback_url || '').trim()) {
      return res.status(400).json({ error: '至少需填写 合作方 / App ID / Postback URL 之一' });
    }
    try {
      const provider = String(b.provider || 'appsflyer').toLowerCase();
      const postback_url = String(b.postback_url || '').trim().slice(0, 512);
      // upsert：同 advertiser + provider 只保留一条（SKAN 场景常用）
      const [[exist]] = await pool.query('SELECT id FROM mmp_configs WHERE advertiser=? AND provider=?', [adv, provider]).catch(() => [[]]);
      if (exist) {
        await pool.query('UPDATE mmp_configs SET postback_url=?, app_id=?, api_key=?, skan_source_id=?, conversion_window_days=?, skan_bucket=?, secret=?, ip_allow=?, enabled=1 WHERE id=?',
          [postback_url, String(b.app_id || '').trim(), String(b.api_key || '').trim(),
           Number(b.skan_source_id) || 1, Number(b.conversion_window_days) || 7, Number(b.skan_bucket) || 14,
           String(b.secret || '').trim(), String(b.ip_allow || '').trim(), exist.id]);
        return res.json({ ok: true, id: exist.id, updated: true });
      }
      // router_token 必须生成后再插入：mmp_configs 上有 UNIQUE KEY uk_router_token，
      // 而该列默认 '' —— 不生成的后果是【第二家客户保存 MMP 配置必然报 Duplicate entry ''】
      // （2026-10-27 实测：库里第一条空令牌行会让之后所有不带令牌的 INSERT 全部失败）。
      const newToken = (b.router_token && String(b.router_token).trim())
        ? String(b.router_token).trim().slice(0, 64)
        : hub.newToken();
      const [r] = await pool.query('INSERT INTO mmp_configs (advertiser,provider,postback_url,app_id,api_key,skan_source_id,conversion_window_days,skan_bucket,secret,ip_allow,router_token,enabled) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)',
        [adv, provider, postback_url, String(b.app_id || '').trim(), String(b.api_key || '').trim(),
         Number(b.skan_source_id) || 1, Number(b.conversion_window_days) || 7, Number(b.skan_bucket) || 14,
         String(b.secret || '').trim(), String(b.ip_allow || '').trim(), newToken, 1]);
      res.json({ ok: true, id: r.insertId });
    } catch (e) { res.status(500).json({ error: e.message }); }
  });
  app.put('/api/mmp/config/:id', security.requireAuth('admin', 'advertiser'), async (req, res) => {
    const id = +req.params.id; const b = normMmpConfig(req.body || {});
    try {
      const [[row]] = await pool.query('SELECT advertiser FROM mmp_configs WHERE id=?', [id]);
      if (!row) return res.status(404).json({ error: 'not found' });
      if (req.account.t === 'advertiser' && row.advertiser !== req.account.s) return res.status(403).json({ error: '无权修改他人配置' });
      const set = [], val = [];
      if (b.provider != null) { set.push('provider=?'); val.push(String(b.provider).toLowerCase()); }
      if (b.postback_url != null) { set.push('postback_url=?'); val.push(String(b.postback_url).trim().slice(0, 512)); }
      if (b.app_id != null) { set.push('app_id=?'); val.push(String(b.app_id).trim().slice(0, 128)); }
      if (b.api_key != null) { set.push('api_key=?'); val.push(String(b.api_key).trim().slice(0, 512)); }
      if (b.skan_source_id != null) { set.push('skan_source_id=?'); val.push(Number(b.skan_source_id) || 1); }
      if (b.conversion_window_days != null) { set.push('conversion_window_days=?'); val.push(Number(b.conversion_window_days) || 7); }
      if (b.skan_bucket != null) { set.push('skan_bucket=?'); val.push(Number(b.skan_bucket) || 14); }
      if (b.secret != null) { set.push('secret=?'); val.push(String(b.secret).trim().slice(0, 128)); }
      if (b.ip_allow != null) { set.push('ip_allow=?'); val.push(String(b.ip_allow).trim().slice(0, 255)); }
      if (b.enabled != null) { set.push('enabled=?'); val.push(Number(b.enabled) ? 1 : 0); }
      if (!set.length) return res.status(400).json({ error: '无可更新字段' });
      val.push(id);
      await pool.query('UPDATE mmp_configs SET ' + set.join(',') + ' WHERE id=?', val);
      res.json({ ok: true });
    } catch (e) { res.status(500).json({ error: e.message }); }
  });
  // 前端 adv-account.html「发送测试事件」按钮调用；SKAN 场景是 dry-run（不打真实第三方），AppsFlyer/Adjust 场景实际 POST 到 postback_url。
  app.post('/api/mmp/test-event', security.requireAuth('admin', 'advertiser'), async (req, res) => {
    try {
      const adv = (req.account.t === 'advertiser') ? req.account.s : String((req.body || {}).advertiser || '').trim();
      const b = req.body || {};
      const [[cfg]] = await pool.query('SELECT * FROM mmp_configs WHERE advertiser=? AND enabled=1 ORDER BY id DESC LIMIT 1', [adv]).catch(() => [[]]);
      if (!cfg) return res.json({ ok: true, dry_run: true, note: '未配置启用的 MMP，已 dry-run（不会真发）' });
      const payload = { event: String(b.event || 'install'), imp_id: String(b.imp_id || 'test_' + Date.now()), ts: Date.now() };
      if (!cfg.postback_url) {
        return res.json({ ok: true, dry_run: true, provider: cfg.provider, note: '未填 postback_url，仅本地校验通过（SKAN 场景常见）', payload });
      }
      try {
        const r = await fetch(cfg.postback_url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload), signal: AbortSignal.timeout(5000) });
        await pool.query('INSERT INTO mmp_postback_log (provider,advertiser,imp_id,event,url,ok) VALUES (?,?,?,?,?,?)',
          [cfg.provider, adv, payload.imp_id, payload.event, cfg.postback_url, r.ok ? 1 : 0]).catch(() => {});
        return res.json({ ok: true, provider: cfg.provider, status: r.status, dry_run: false, payload });
      } catch (ee) {
        return res.json({ ok: true, provider: cfg.provider, dry_run: true, note: '外发失败已忽略：' + ee.message, payload });
      }
    } catch (e) { res.status(500).json({ error: e.message }); }
  });
  app.delete('/api/mmp/config/:id', security.requireAuth('admin', 'advertiser'), async (req, res) => {
    const id = +req.params.id;
    try {
      const [[row]] = await pool.query('SELECT advertiser FROM mmp_configs WHERE id=?', [id]);
      if (!row) return res.status(404).json({ error: 'not found' });
      if (req.account.t === 'advertiser' && row.advertiser !== req.account.s) return res.status(403).json({ error: '无权删除他人配置' });
      await pool.query('DELETE FROM mmp_configs WHERE id=?', [id]);
      res.json({ ok: true });
    } catch (e) { res.status(500).json({ error: e.message }); }
  });
};
