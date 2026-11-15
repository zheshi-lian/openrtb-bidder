/**
 * 模块 K（SMB 龙虾主机事件库）HTTP 路由 —— 补齐缺失挂载
 * ---------------------------------------------------------------
 * 背景：smb_event.js 的事件库逻辑早已实现并导出
 *   （PACKS / EVENT_TYPES / STORAGE / AI_PRICING / packs / ingestEvent /
 *     events / resolveEvent / dailyReport / acceptance / deriveMetrics），
 *   但 server.js 里只挂了 4 个端点：
 *     POST /api/smb-event/acceptance
 *     GET  /api/smb-event/storage
 *     GET  /api/smb-event/ai-usage
 *     POST /api/smb-event/derive-metrics
 *   回归脚本 verify_modules_abcd.js 的 K 段调用的
 *     GET  /api/smb-event/packs
 *     GET  /api/smb-event/types
 *     POST /api/smb-event/ingest
 *     GET  /api/smb-event/events
 *     POST /api/smb-event/daily
 *     POST /api/smb-event/resolve
 *   全部 404 —— 这就是 K 段 "evPacks.map is not a function" 崩溃的真实根因
 *   （拿到的是 404 HTML，不是数组，于是 .map 抛错并中止整个回归）。
 *
 * 这里按 smb_event.js 的模块接口补齐 6 条路由，风格与 routes_network.js /
 * routes_delivery.js 保持一致（ctx 注入 + AUTH 中间件 + wrap 统一异常处理）。
 *
 * 挂载（server.js）：require('./routes_smb_event')({ app, pool, security, smbEvent });
 */
module.exports = function register(ctx) {
  const { app, pool, security, smbEvent } = ctx || {};
  if (!app || !pool || !security) throw new Error('[routes_smb_event] missing ctx: app/pool/security');
  const ROLE_AUTH = security.requireAuth('admin', 'advertiser', 'publisher');
  // 只读 GET 对访客开放；写操作（ingest/daily/resolve/acceptance/derive-metrics 等 POST）仍要求登录。
  const AUTH = (req, res, next) => (req.method === 'GET' ? next() : ROLE_AUTH(req, res, next));
  const EV = smbEvent;
  const wrap = (fn) => async (req, res) => {
    try { res.json(await fn(req)); }
    catch (e) { res.status(500).json({ error: e.message }); }
  };

  if (EV) {
    // 标准场景包（store_basic / kitchen_mingchu / factory_safety / warehouse_guard）
    app.get('/api/smb-event/packs', AUTH, (req, res) => {
      try { res.json(EV.PACKS || EV.packs()); }
      catch (e) { res.status(500).json({ error: e.message }); }
    });
    // 事件类型字典（含 severity / model / pack / sec_per_event）
    app.get('/api/smb-event/types', AUTH, (req, res) => {
      try { res.json(EV.EVENT_TYPES || []); }
      catch (e) { res.status(500).json({ error: e.message }); }
    });
    // 事件录入（AI 事件库写入；未知事件类型应明确拒绝，不静默吞掉）
    app.post('/api/smb-event/ingest', AUTH, wrap(async (req) => await EV.ingestEvent(req.body || {})));
    // 事件列表（默认只看未闭环，unresolved_only / limit 可覆盖）
    // 默认只看未闭环；all=1 或 unresolved_only=0 时返回全部。
    // （回归脚本用的是 ?all=1，两个别名都兼容，避免再来一次"参数名对不上"的 404）
    app.get('/api/smb-event/events', AUTH, wrap(async (req) => await EV.events({
      customer: req.query.customer,
      pack_code: req.query.pack_code,
      unresolved_only: !(req.query.all === '1' || req.query.unresolved_only === '0'),
      limit: Number(req.query.limit) || 50,
    })));
    // 日报生成（按客户 + 日期；含有效率与闭环统计）
    app.post('/api/smb-event/daily', AUTH, wrap(async (req) => {
      const b = req.body || {};
      return await EV.dailyReport({ customer: b.customer, date: b.date });
    }));
    // 事件闭环（整改确认；三次验收不通过会 fallback 为 AI NVR 功能）
    app.post('/api/smb-event/resolve', AUTH, wrap(async (req) => {
      const b = req.body || {};
      return await EV.resolveEvent({ customer: b.customer, event_id: b.event_id, note: b.note });
    }));
    // ── 以下 4 条 2026-11-01 从 server.js 迁入（此前与本文件 6 条各挂一处）────
    // 验收（7 日日报 ≥7 / 有效率 ≥0.7 / 闭环 ≥0.6；不通过则 fallback 为 AI NVR 功能）
    app.post('/api/smb-event/acceptance', AUTH, wrap(async (req) => await EV.acceptance(req.body || {})));
    // 存储账：事件库 vs 全量云录像（纯计算，不读客户数据 → 沿用原来的免鉴权）
    app.get('/api/smb-event/storage', (req, res) => res.json(EV.storageSaving(Number(req.query.stores) || 1)));
    // AI 增值计费：事件库是大模型的理想输入
    app.get('/api/smb-event/ai-usage', AUTH, wrap(async (req) => await EV.aiUsage(req.query)));
    // 事件库 → 脱敏指标 → 同业基准（真数据闭环的入口）
    app.post('/api/smb-event/derive-metrics', AUTH, wrap(async (req) => await EV.deriveMetrics(req.body || {})));
  }

  return {
    routes: ['/api/smb-event/packs', '/api/smb-event/types', '/api/smb-event/ingest',
      '/api/smb-event/events', '/api/smb-event/daily', '/api/smb-event/resolve',
      '/api/smb-event/acceptance', '/api/smb-event/storage', '/api/smb-event/ai-usage',
      '/api/smb-event/derive-metrics'],
  };
};
