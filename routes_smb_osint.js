/**
 * 模块 F SMB 同业基准（k 匿名净室）+ 区域商业情报 OSINT —— HTTP 路由
 * ---------------------------------------------------------------
 * 背景：smb_benchmark.js 与 osint_radar.js 逻辑早已实现，但 HTTP 路由从未挂载，
 *   smb-growth.html 调的 /api/smb/* 、/api/osint/* 全 404。这里补上路由。
 *
 * 挂载（server.js）：require('./routes_smb_osint')({ app, pool, security, smbBenchmark, osintRadar });
 */
module.exports = function register(ctx) {
  const { app, pool, security, smbBenchmark, osintRadar } = ctx || {};
  if (!app || !pool || !security) throw new Error('[routes_smb_osint] missing ctx: app/pool/security');
  const ROLE_AUTH = security.requireAuth('admin', 'advertiser', 'publisher');
  // 权限矩阵（2026-11-18）：本模块是访客可见的免费产品/演示模块。
  //  GET 全部匿名可读；POST 分两类：
  //   · DEMO_WRITE：只写演示域（demo 样本/门店档案/工单/demo 信号），不碰真实账本 → 匿名可写；
  //   · AUTH：真实外部抓取 osint/fetch（发起外网请求、有合规/频率闸门）→ 需登录；
  // 护栏不变：channel-desk 的 platform_keep_cny 仍只对 admin 可见（见下方路由）。
  const AUTH = (req, res, next) => (req.method === 'GET' ? next() : ROLE_AUTH(req, res, next));
  const DEMO_WRITE = (req, res, next) => next();
  const SB = smbBenchmark, OS = osintRadar;
  const wrap = (fn) => async (req, res) => { try { res.json(await fn(req)); } catch (e) { res.status(500).json({ error: e.message }); } };

  // ───────── 模块 F：SMB 同业基准（k 匿名，未过门槛只给方向不给分位）─────────
  if (SB) {
    app.get('/api/smb/benchmark/status', AUTH, (req, res) => { try { res.json(Object.assign({ ok: true }, SB.snapshot())); } catch (e) { res.status(500).json({ error: e.message }); } });
    app.post('/api/smb/metrics/ingest', DEMO_WRITE, wrap(async (req) => {
      const b = req.body || {};
      return await SB.ingestMetrics({ customer: b.customer, city: b.city, industry: b.industry, period: b.period, channel: b.channel, metrics: b.metrics, renewed: b.renewed });
    }));
    app.get('/api/smb/peer', AUTH, wrap(async (req) => await SB.peer({ city: req.query.city, industry: req.query.industry, period: req.query.period })));
    app.post('/api/smb/report/generate', DEMO_WRITE, wrap(async (req) => { const b = req.body || {}; return await SB.generateReport({ customer: b.customer, city: b.city, industry: b.industry, period: b.period, metrics: b.metrics }); }));
    app.get('/api/smb/report', AUTH, wrap(async (req) => await SB.getReport(req.query.customer, req.query.period)));
    // 渠道商服务分 / 渠道台 / 连锁排名 / 工单 / 门店档案（前端 smb-growth.html 契约）
    const smbPeriod = (req) => req.query.period || new Date().toISOString().slice(0, 7);
    app.get('/api/smb/channel-score', AUTH, wrap(async (req) => await SB.scoreChannel(req.query.channel, smbPeriod(req))));
    // 平台留存（platform_keep_cny）只对平台管理员可见；访客/渠道商一律只看渠道视角
    app.get('/api/smb/channel-desk', AUTH, wrap(async (req) => {
      const view = (req.account && req.account.t === 'admin') ? (req.query.view || 'channel') : 'channel';
      return await SB.channelDesk({ channel: req.query.channel, period: smbPeriod(req), view });
    }));
    app.get('/api/smb/chain-rank', AUTH, wrap(async (req) => await SB.chainRank({ tenant: req.query.tenant, period: smbPeriod(req) })));
    app.get('/api/smb/work-orders', AUTH, wrap(async (req) => await SB.listWorkOrders({ tenant: req.query.tenant, period: smbPeriod(req), status: req.query.status })));
    app.post('/api/smb/work-orders', DEMO_WRITE, wrap(async (req) => await SB.createWorkOrders(req.body || {})));
    app.post('/api/smb/store-profile', DEMO_WRITE, wrap(async (req) => await SB.upsertStoreProfile(req.body || {})));
    app.get('/api/smb/store-profile', AUTH, wrap(async (req) => await SB.getStoreProfile(req.query.customer)));
  }

  // ───────── 区域商业情报 OSINT（分层取数：公开优先 / 授权次之 / 受限低频 / 用户行为禁止）─────────
  if (OS) {
    app.get('/api/osint/status', AUTH, (req, res) => { try { res.json(Object.assign({ ok: true }, OS.snapshot())); } catch (e) { res.status(500).json({ error: e.message }); } });
    // 数据源面板：按 tier 分层 + 频率闸门 + 法律依据（可对外出示）
    app.get('/api/osint/sources', AUTH, (req, res) => { try { res.json(OS.sourcePanel()); } catch (e) { res.status(500).json({ error: e.message }); } });
    // 信号录入：禁止源（如平台用户行为）→ SOURCE_FORBIDDEN 明确拒绝
    app.post('/api/osint/signal', DEMO_WRITE, wrap(async (req) => { const b = req.body || {}; return await OS.ingestSignal({ source_id: b.source_id, city: b.city, title: b.title, industry: b.industry, signal_type: b.signal_type, url: b.url, published_at: b.published_at, demo: b.demo }); }));
    app.post('/api/osint/seed-demo', DEMO_WRITE, wrap(async () => await OS.seedDemo()));
    app.get('/api/osint/zone-brief', AUTH, wrap(async (req) => await OS.zoneBrief(req.query.city, req.query.period || OS.currentPeriod())));
    // 商机列表：默认过滤演示信号，显式 demo=1 才返回（契约：返回数组）
    app.get('/api/osint/opportunities', AUTH, wrap(async (req) => await OS.opportunities({ city: req.query.city, industry: req.query.industry, urgency: req.query.urgency, includeDemo: req.query.demo === '1', limit: Number(req.query.limit) || 50 })));
    // 真实抓取（tier0 公开源无需 key；禁止源代码层硬拒绝；频率闸门限流）
    // 2026-11-18：公开数据抓取对访客开放（用户定调"演示我的账号但不用登录"）。
    // 合规闸门不在鉴权层而在 osintSources.run() 内部：robots.txt 预检 + 同 host ≥10s 间隔 +
    // host 日限 60/全局 400 + 401/403/429 放弃 + PII 条目丢弃 + osint_fetch_log 全程留痕。
    // 鉴权只是"谁能点按钮"，合规才是"能不能抓"——开放前者不削弱后者。
    app.post('/api/osint/fetch', DEMO_WRITE, wrap(async (req) => { const b = req.body || {}; return await OS.fetchReal(b.source_id, { limit: b.limit, preview: b.preview, url: b.url }); }));
    // 抓取溯源日志（URL / HTTP 状态 / robots 判定 / 丢弃数）。
    // 此前 OS.fetchLog 已导出但从未挂路由 → 回归 H 段调 /api/osint/fetch-log 全 404，
    // 脚本把 404 的 HTML 当数组 .slice() 而抛错，导致后面所有用例都跑不到。契约：返回数组。
    app.get('/api/osint/fetch-log', AUTH, wrap(async (req) => await OS.fetchLog(Number(req.query.limit) || 50)));
    // 受限通道准入自检（白名单 + robots + 频率闸门，三项全绿才允许抓取）。
    // listenCheck 实现在 osint_sources.js，经 osint_radar 的 osintSources 导出暴露
    // （OS 本身就是 osint_radar 对象，并无 listenCheck 平铺方法）。ratePeek 只判断不占配额，故匿名可用。
    app.post('/api/osint/listen-check', DEMO_WRITE, wrap(async (req) =>
      await (OS.osintSources && OS.osintSources.listenCheck)(((req.body || {}).url))));
  }

  // ───────── 模块 F：行业指数（可订阅情报：环比 + 城市排行）─────────
  // industryIndex 在 smb_benchmark.js 已实现并导出，但全库搜不到对应路由 → 回归 J 段 404。
  // 这里按模块接口补齐：period 为路径/查询参数，metric 走 opts。
  if (SB) {
    app.get('/api/smb/industry-index', AUTH, wrap(async (req) => await SB.industryIndex(
      req.query.period || undefined,
      { metric: req.query.metric, city: req.query.city, industry: req.query.industry }
    )));
  }

  return {
    routes: ['/api/smb/benchmark/status', '/api/smb/metrics/ingest', '/api/smb/peer', '/api/smb/report/generate', '/api/smb/report',
      '/api/osint/status', '/api/osint/sources', '/api/osint/signal', '/api/osint/seed-demo', '/api/osint/zone-brief', '/api/osint/opportunities'],
  };
};
