/**
 * routes_attrib.js —— 归因基建路由（UTM 规范 / 事件字典 / 服务端埋点 / 双通道对账）
 * ---------------------------------------------------------------
 * 挂载方式（server.js，一行）：
 *   require('./routes_attrib')({ app, pool, security, hub: growthAttrib, deps: { metrics, ml, bidModel, creativeAb } });
 *
 * 公开端点（无鉴权，供跳转与像素直埋）：
 *   GET  /click   点击登记（生成 click_id）+ 302 跳落地页（并把 al_click 带进目标 URL）
 *   GET  /imp     曝光像素（1×1 GIF），写 landing_view
 *      这两个端点此前【根本没注册】—— adv-attribution.html 生成的测试链接一直是 404，
 *      等于页面在教用户打一个不存在的端点。这里补齐，并把 UTM/click_id 一起接上。
 *
 * 需登录端点（admin / advertiser）：
 *   GET  /api/attrib/spec            UTM 规范 + 事件字典 + 宏（一次拿全）
 *   POST /api/attrib/utm/build       生成投放链接（默认经 /click 包装）
 *   POST /api/attrib/utm/lint        校验已有链接/参数（治理存量：历史链接往往不合规范）
 *   GET  /api/attrib/event-dict      事件字典
 *   GET  /api/attrib/apps            应用与埋点密钥列表（密钥只给前缀预览）
 *   POST /api/attrib/apps            注册/更新应用（返回 track_key 明文一次）
 *   GET  /api/attrib/events          最近埋点事件
 *   GET  /api/attrib/funnel          漏斗（曝光→点击→落地→事件→收入，可按 UTM 分组）
 *   GET  /api/attrib/reconcile       双通道对账（站内 vs MMP）
 *   GET  /api/attrib/plan-usage      MMP 套餐用量（AppsFlyer Zero 免费档先用起来）
 *
 * 服务端埋点：
 *   POST /api/attrib/event
 *   鉴权两选一：① 请求头 X-Track-Key: tk_xxx（推荐，服务端到服务端）
 *                ② Bearer 令牌（admin/advertiser，后台联调用）
 *   埋点端刻意不用系统登录会话：它在广告主的服务器上跑，没有session也不能有。
 */
module.exports = function register(ctx) {
  const { app, pool, security, hub, deps } = ctx || {};
  if (!app || !pool || !security || !hub) throw new Error('[routes_attrib] missing ctx: app/pool/security/hub');

  const AUTH = security.requireAuth('admin', 'advertiser');

  function clientIp(req) {
    return String(req.headers['x-forwarded-for'] || req.ip || '').split(',')[0].trim().slice(0, 64);
  }
  function cut(v, n) { return String(v == null ? '' : v).slice(0, n || 255); }

  // advertiser 范围：广告主只能看自己的；admin 用 query 指定
  function scopeOf(req) {
    if (req.account && req.account.t === 'advertiser') return String(req.account.s || '');
    return String((req.query && req.query.advertiser) || (req.body && req.body.advertiser) || '').trim();
  }

  hub.ensureTables(pool).catch(e => console.warn('[growth_attrib] ensureTables:', e.message));

  // ══════════════ 公开：点击登记 + 跳转 ══════════════
  // 为什么点击必须过服务端：落地页里的参数事后无法证明「当时是什么」，
  // 而对账需要的那条链（imp → click → 转化）只有在这一跳落库才成立。
  app.get('/click', async (req, res) => {
    try {
      const target = String(req.query.u || req.query.url || req.query.target || '').trim();
      let impid = cut(req.query.impid || req.query.imp_id || req.query.al_imp || '', 64);
      const cid = Number(req.query.cid || req.query.campaign_id) || 0;
      const pub = cut(req.query.pub || req.query.publisher || '', 128);
      const crid = cut(req.query.crid || req.query.creative_id || '', 48);
      if (!target) {
        return res.status(400).json({
          error: 'u required',
          hint: '用法：/click?u=<落地页URL>&impid=<imp_id>&cid=<计划ID>&pub=<媒体域名>&utm_source=..&utm_campaign=..',
        });
      }
      let tu;
      try { tu = new URL(target); } catch (e) { return res.status(400).json({ error: 'u 不是合法 URL（需含 https://）' }); }
      if (!/^https?:$/.test(tu.protocol)) return res.status(400).json({ error: 'u 只支持 http/https' });

      // 开放重定向防护：配了白名单就按域名放行；未配时禁止跳回本站（防死循环），其余放通
      const allowHosts = String(process.env.ATTRIB_ALLOW_HOSTS || '').split(',').map(s => s.trim().toLowerCase()).filter(Boolean);
      const selfHost = String(req.headers.host || '').toLowerCase();
      if (allowHosts.length && allowHosts.indexOf(tu.hostname.toLowerCase()) < 0) {
        return res.status(403).json({ error: 'host not allowed', host: tu.hostname, hint: '配置 ATTRIB_ALLOW_HOSTS 白名单后才允许跳转到该域名' });
      }
      if (tu.hostname.toLowerCase() === selfHost) {
        return res.status(400).json({ error: 'target should not be this host', hint: '落地页不应再指回广告平台自身（会形成跳转循环并污染点击统计）' });
      }

      const click = await hub.ingestClick(pool, {
        landing_url: target, imp_id: impid, campaign_id: cid, publisher: pub, creative_id: crid,
        raw_query: cut((req.originalUrl || '').slice(0, 1024), 1024),
        ip: clientIp(req), ua: cut(req.headers['user-agent'] || '', 255),
      }, deps);
      if (!click.ok) return res.status(500).json({ error: click.error });

      // click_id 必须带到落地页：否则落地页后续的服务端埋点拿不到连接键
      tu.searchParams.set('al_click', click.click_id);
      if (impid) tu.searchParams.set('al_imp', impid);
      res.set('Cache-Control', 'no-store');
      return res.redirect(302, tu.toString());
    } catch (e) { res.status(500).json({ error: e.message }); }
  });

  // 曝光像素：给第三方落地页 <img> 直埋（不阻塞渲染）；与 /api/public/landing-view 同表
  app.get('/imp', async (req, res) => {
    try {
      const imp = cut(req.query.impid || req.query.imp_id || req.query.imp || '', 64);
      const cid = Number(req.query.cid || req.query.campaign_id) || 0;
      let pub = cut(req.query.pub || req.query.publisher || '', 128);
      const channel = cut(req.query.channel || 'direct', 32);
      if (imp) {
        const [[w]] = await pool.query('SELECT campaign_id, publisher FROM bid_win_log WHERE imp_id=? LIMIT 1', [imp]).catch(() => [[null]]);
        if (w) { pub = pub || String(w.publisher || ''); }
      }
      await pool.query('INSERT INTO landing_view (imp_id,campaign_id,publisher,channel,ip) VALUES (?,?,?,?,?)',
        [imp, cid, pub, channel, clientIp(req)]).catch(() => {});
      res.set('Content-Type', 'image/gif');
      res.set('Cache-Control', 'no-store');
      res.end(Buffer.from('R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7', 'base64'));
    } catch (e) { res.status(204).end(); }
  });

  // ══════════════ 规范与字典 ══════════════
  app.get('/api/attrib/spec', AUTH, (req, res) => {
    try {
      const base = 'https://' + String(req.headers.host || (process.env.INTEL_OUR_DOMAIN || 'dellai.xyz'));
      res.json({
        ok: true, utm: hub.utmSpec(), events: hub.eventDict(), base_url: base,
        endpoints: {
          click: base + '/click?u=<落地页>&impid={AL_IMP}&cid={AL_CID}&al_click=<自动生成>',
          imp: base + '/imp?impid={AL_IMP}&cid={AL_CID}',
          track_event: base + '/api/attrib/event',
        },
      });
    } catch (e) { res.status(500).json({ error: e.message }); }
  });

  app.post('/api/attrib/utm/build', AUTH, (req, res) => {
    try {
      const b = req.body || {};
      const isAdmin = req.account && req.account.t === 'admin';
      const r = hub.utmBuild({
        target_url: b.target_url, source: b.source, medium: b.medium, campaign: b.campaign,
        term: b.term, content: b.content, utm_id: b.utm_id,
        campaign_id: b.campaign_id, publisher: b.publisher, creative_id: b.creative_id,
        wrap: b.wrap !== false, extra: b.extra, passthrough: b.passthrough,
        // base_url 只允许 admin 指定（防普通广告主把点击追踪指到第三方域、把数据搬走）
        base_url: isAdmin ? b.base_url : undefined,
      });
      if (!r.ok) return res.status(400).json(r);
      security.logAudit(req, 'attrib:utm-build', cut(b.campaign || b.target_url || '', 120), '').catch(() => {});
      res.json(r);
    } catch (e) { res.status(500).json({ error: e.message }); }
  });

  app.post('/api/attrib/utm/lint', AUTH, (req, res) => {
    try {
      const b = req.body || {};
      const out = b.url ? hub.utmParseUrl(b.url) : hub.utmLint(b.params || {});
      res.json(out);
    } catch (e) { res.status(500).json({ error: e.message }); }
  });

  app.get('/api/attrib/event-dict', AUTH, (req, res) => {
    try { res.json(hub.eventDict()); }
    catch (e) { res.status(500).json({ error: e.message }); }
  });

  // ══════════════ 应用与埋点密钥 ══════════════
  app.get('/api/attrib/apps', AUTH, async (req, res) => {
    try { res.json({ ok: true, apps: await hub.listApps(pool, scopeOf(req)) }); }
    catch (e) { res.status(500).json({ error: e.message }); }
  });

  // 无代码转化脚本（P1）：落地页贴 <script src="https://host/conv.js?k=tk_xxx" async></script>
  // 即获得 window.AlConv.track(event, value)。点击参数（al_click/al_imp）由 /click 302 自动带在落地页 URL 上，
  // 脚本首次读取后写入 sessionStorage，跨页面（单次访问内）不丢。
  app.get('/conv.js', (req, res) => {
    const key = cut(req.query.k || '', 64);
    if (!/^tk_[A-Za-z0-9_-]{8,64}$/.test(key)) {
      res.set('Content-Type', 'application/javascript; charset=utf-8');
      return res.status(400).send('/* conv.js 用法：/conv.js?k=<track_key>（在「归因/对接」注册应用获取）*/');
    }
    res.set('Content-Type', 'application/javascript; charset=utf-8');
    res.set('Cache-Control', 'no-store');
    res.send(
      '(function(){\n' +
      '  var K=' + JSON.stringify(key) + ';\n' +
      '  try{var q=new URLSearchParams(location.search);\n' +
      '    var ck=q.get("al_click")||sessionStorage.getItem("al_ck")||"";\n' +
      '    var imp=q.get("al_imp")||sessionStorage.getItem("al_imp")||"";\n' +
      '    if(ck)sessionStorage.setItem("al_ck",ck);\n' +
      '    if(imp)sessionStorage.setItem("al_imp",imp);\n' +
      '    window.__alConvCtx={click:ck,imp:imp};\n' +
      '  }catch(e){window.__alConvCtx={click:"",imp:""}}\n' +
      '  window.AlConv={track:function(event,value,extra){\n' +
      '    var body=Object.assign({track_key:K,event:String(event||"conversion"),click_id:window.__alConvCtx.click,imp_id:window.__alConvCtx.imp,value:Number(value)||0},extra||{});\n' +
      '    return fetch("/api/attrib/event",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(body)}).then(function(r){return r.json()});\n' +
      '  }};\n' +
      '})();\n'
    );
  });

  app.post('/api/attrib/apps', AUTH, async (req, res) => {
    try {
      const b = req.body || {};
      const adv = scopeOf(req);
      const r = await hub.upsertApp(pool, {
        advertiser: adv, app_id: b.app_id, bundle: b.bundle, name: b.name,
        platform: b.platform, rotate: b.rotate,
      });
      if (!r.ok) return res.status(400).json(r);
      security.logAudit(req, 'attrib:app-key', adv + ':' + (r.app_id || ''), r.created ? 'create' : (r.rotated ? 'rotate' : 'update')).catch(() => {});
      // 明文只在本次响应里出现一次；列表接口只给前缀预览
      const _host = String(req.headers.host || 'dellai.xyz');
      res.json(Object.assign({}, r, {
        note: '请立即保存 track_key（明文仅返回这一次）；服务端埋点在请求头带 X-Track-Key',
        sample_curl: 'curl -X POST https://' + _host + '/api/attrib/event \\\n' +
          '  -H "Content-Type: application/json" -H "X-Track-Key: ' + r.track_key + '" \\\n' +
          '  -d \'{"event":"purchase","click_id":"ck_xxx","value":9.9,"currency":"USD","event_key":"ord_1001"}\'',
        // 无代码转化（对标 Mintegral 网页 SDK / AppLovin pixel）：落地页贴一行 script，页面调 AlConv.track() 即回传
        conv_js_snippet: '<script src="https://' + _host + '/conv.js?k=' + r.track_key + '" async></script>\n' +
          '<script>AlConv.track("purchase", 9.9);  // 事件名/金额按业务替换；点击参数自动从 URL 带入</script>',
      }));
    } catch (e) { res.status(500).json({ error: e.message }); }
  });

  // ══════════════ 服务端埋点 ══════════════
  app.post('/api/attrib/event', async (req, res, next) => {
    const key = String(req.headers['x-track-key'] || req.headers['track-key'] || (req.body && req.body.track_key) || '').trim();
    if (!key) return AUTH(req, res, next);
    const appRow = await hub.appByTrackKey(pool, key).catch(() => null);
    if (!appRow) return res.status(401).json({ error: 'bad track_key', hint: '在「归因/对接」重新注册应用获取 track_key（轮换后旧 key 立即失效）' });
    req.trackApp = appRow;
    next();
  }, async (req, res) => {
    try {
      const ctx = {
        advertiser: (req.trackApp && req.trackApp.advertiser)
          || (req.account && req.account.t === 'advertiser' ? String(req.account.s || '') : '')
          || String((req.body || {}).advertiser || '').trim(),
        app_id: (req.trackApp && req.trackApp.app_id) || (req.body || {}).app_id || '',
      };
      if (!ctx.advertiser) return res.status(400).json({ error: '无法确定 advertiser：请带 X-Track-Key 或登录态' });
      const b = Object.assign({}, req.body || {});
      delete b.track_key;
      const r = await hub.ingestEvent(pool, b, ctx, deps);
      if (!r.ok) return res.status(r.status || 422).json(r);
      res.json(r);
    } catch (e) { res.status(500).json({ error: e.message }); }
  });

  // 查询时给出 contextual 提示：知情权 > 简单返回空数组
  app.get('/api/attrib/events', AUTH, async (req, res) => {
    try {
      const rows = await hub.listEvents(pool, { advertiser: scopeOf(req), event: req.query.event, limit: req.query.limit });
      res.json({
        ok: true, count: rows.length, rows,
        hint: rows.length ? '' : '站内还没有事件：① 生成带 utm 的点击链接 ② 落地页把 al_click 透传 ③ 服务端 POST /api/attrib/event',
      });
    } catch (e) { res.status(500).json({ error: e.message }); }
  });

  // ══════════════ 漏斗 / 对账 / 套餐用量 ══════════════
  app.get('/api/attrib/funnel', AUTH, async (req, res) => {
    try {
      const r = await hub.funnel(pool, {
        advertiser: scopeOf(req), campaign_id: req.query.campaign_id,
        days: req.query.days, group_by: req.query.group_by,
      });
      res.json(r);
    } catch (e) { res.status(500).json({ error: e.message }); }
  });

  app.get('/api/attrib/reconcile', AUTH, async (req, res) => {
    try {
      const r = await hub.reconcile(pool, {
        advertiser: scopeOf(req), days: req.query.days,
        provider: req.query.provider, limit: req.query.limit,
      });
      res.json(r);
    } catch (e) { res.status(500).json({ error: e.message }); }
  });

  // 套餐/用量：客户视角只给选型参考，运营（admin）才看得到平台自用计数与告警
  // 手动记录一次当日快照（运营点一下；定时任务也会跑，同一天覆盖写入，重复无害）
  app.post('/api/attrib/recon-snapshot', AUTH, async (req, res) => {
    try {
      const r = await hub.snapshotRecon(pool, {
        advertiser: scopeOf(req), provider: String((req.body || {}).provider || '').trim(),
        days: Number((req.body || {}).days) || 1,
      });
      if (!r.ok) return res.status(500).json(r);
      res.json(r);
    } catch (e) { res.status(500).json({ error: e.message }); }
  });

  // 趋势 + 告警：只看当天数字分不清"在变好"还是"刚坏"，必须有序列
  app.get('/api/attrib/recon-trend', AUTH, async (req, res) => {
    try {
      res.json(await hub.reconTrend(pool, {
        advertiser: scopeOf(req), provider: String(req.query.provider || '').trim(),
        days: req.query.days,
      }));
    } catch (e) { res.status(500).json({ error: e.message }); }
  });

  app.get('/api/attrib/plan-usage', AUTH, async (req, res) => {
    try {
      const r = await hub.planUsage(pool, {
        provider: req.query.provider, advertiser: scopeOf(req),
        audience: (req.account && req.account.t === 'admin') ? 'admin' : 'advertiser',
      });
      res.json(r);
    } catch (e) { res.status(500).json({ error: e.message }); }
  });

  // ══════════════ 每日定时快照（03:10）══════════════
  // 为什么必须自动：靠人"记得点一下"，序列一定有洞；有洞就分不清
  // 「那天真的没数据」和「那天没人点」——而后者会被误读成链路正常。
  // 幂等：同一 advertiser+provider+day 覆盖写入，cluster 多 worker 各跑一次也无害。
  if (String(process.env.ATTRIB_RECON_CRON || '1') === '1') {
    const schedule = () => {
      const now = new Date();
      const next = new Date(now);
      next.setHours(3, 10, 0, 0);
      if (next.getTime() <= now.getTime()) next.setDate(next.getDate() + 1);
      setTimeout(async () => {
        try {
          const r = await hub.snapshotRecon(pool, { days: 1 });
          console.log('[attrib/recon] 每日快照 ' + r.day + ' verdict=' + r.verdict + ' alert=' + r.alert);
        } catch (e) { console.warn('[attrib/recon] 定时快照失败：' + e.message); }
        schedule();
      }, Math.max(1000, next.getTime() - now.getTime()));
    };
    schedule();
  }
};
