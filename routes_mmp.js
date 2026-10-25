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
};
