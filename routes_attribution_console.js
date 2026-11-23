/**
 * routes_attribution_console.js —— 归因 / SKAN / 增量度量 / 身份图谱控制台域
 * ---------------------------------------------------------------------------
 * 挂载方式（server.js，一行）：
 *   require('./routes_attribution_console').mount({ app, pool, security, attribution, identity,
 *     publisherOrApiKey, ATTR_DEFAULT, ensureAttribCfgTable, getAttribCfg, invalidateAttribCfg });
 *
 * 2026-10-25 从 server.js 拆出（18 条路由）。行为不变：块体逐字搬运，
 * 挂载点保持在原位置，Express 注册顺序不变（/api/attribution 与 /api/identity 都在
 * ROLE_PREFIXES 里挂着管理员守卫，前缀中间件是 app.use 提前注册的，
 * 与本模块在哪个文件里无关 —— 但路由【相互之间】的顺序必须照旧）。
 *
 * 依赖注入说明：
 *   · attribCfgCache 是 server.js 的模块级可变状态，跨文件无法直接赋值。
 *     改配置后必须失效它，故由 server.js 传一个 invalidateAttribCfg() 回调进来
 *     （与 routes_ssp.js 的 DEMAND_PARTNERS / syncDemand 同一个教训：
 *      可变共享状态要么按引用共享，要么给显式同步入口，不能两边各存一份）。
 */
'use strict';
const skanMod = require('./attribution/skan');
const metrics = require('./metrics');

function mount(c) {
  const app = c.app, pool = c.pool, security = c.security, attribution = c.attribution,
    identity = c.identity, publisherOrApiKey = c.publisherOrApiKey,
    ATTR_DEFAULT = c.ATTR_DEFAULT, ensureAttribCfgTable = c.ensureAttribCfgTable,
    getAttribCfg = c.getAttribCfg, invalidateAttribCfg = c.invalidateAttribCfg || (() => {});
  if (!app || !pool || !security || !attribution || !identity || !publisherOrApiKey) {
    throw new Error('[routes_attribution_console] missing ctx: app/pool/security/attribution/identity/publisherOrApiKey');
  }

  // ── SKAN 回传入账端点（此前 skan.js 有验签与解码实现，但没有任何接收路由 → 链路是断的）──
  // Apple 把回传 POST 到这里：验签（SKAN_PUBKEY_PEM / SKAN_PUBKEY_FILE）→ 解码 CV → 落 skan_postback → 聚合还原。
  // 未配置公钥时可置 SKAN_SKIP_VERIFY=1 做联调（响应里如实标注 verified=false）。
  // REQ-G2 fail-closed：配置公钥后，验签失败的回传回 400 拒收（SKAN_VERIFY=off 回退旧口径），指标透出 verify_pass/reject。
  app.post('/api/attribution/skan/postback', async (req, res) => {
    const b = req.body || {};
    try {
      const cid = Number(b.campaign_id || (b.payload && b.payload.campaign_id) || 0) || 0;
      const out = await skanMod.ingest(b, {
        campaignId: cid,
        skipVerify: process.env.SKAN_SKIP_VERIFY === '1',
      });
      if (!skanMod.resolvePem()) metrics.incr('skan_verify_unconfigured');
      else if (out.verified) metrics.incr('skan_verify_pass');
      else if (out.rejected) metrics.incr('skan_verify_reject');
      else metrics.incr('skan_verify_unverified');
      // fail-closed：签名无效 → 400 拒收。skan_postback 已落留痕（verified=0），但
      // ①不写 conv_log（不进转化口径）②聚合侧 verified 分列可查。
      if (out.rejected) {
        return res.status(400).json({ ok: false, rejected: true, campaign_id: cid, reason: out.reason || 'BAD_SIGNATURE',
          note: 'SKAN 验签 fail-closed：签名无效的回传不进转化口径。联调置 SKAN_SKIP_VERIFY=1，回退旧口径置 SKAN_VERIFY=off' });
      }
      // 解码出明确事件（如 purchase/subscribe）时才写 conv_log，供报表与出价侧消费；
      // SKAN 是聚合+延迟+带噪数据，只作弱信号，不参与实时扣费。
      // 2026-11-04 收紧：未验证（无钥/验签未过但 off 模式放行）的回传只留痕 skan_postback，
      // 不写 conv_log——G2 初衷是"未验证的转化不进口径"，此前无钥期仍会写，口子封闭。
      // 联调需要旧口径时置 SKAN_SKIP_VERIFY=1。
      const ev = (out.decoded && out.decoded.events && out.decoded.events[0]) || '';
      const amount = Number(out.decoded && out.decoded.estimatedValueMicros || 0) / 1e6;
      const convTrusted = out.verified || process.env.SKAN_SKIP_VERIFY === '1';
      if (convTrusted && cid > 0 && ev && !String(ev).startsWith('coarse_')) {
        await pool.query("INSERT INTO conv_log (type,campaign_id,publisher,imp_id,amount,provider,event_name) VALUES ('conversion',?,'',?,?,?,?)",
          [cid, 'skan:' + (b.source_id || '') + ':' + Date.now(), amount, 'skan', String(ev).slice(0, 64)]).catch(() => {});
      }
      res.json({ ok: true, campaign_id: cid, verified: out.verified, reason: out.reason || '', event: ev, amount_cny: +amount.toFixed(2), decoded: out.decoded });
    } catch (e) { res.status(500).json({ error: e.message }); }
  });

  app.get('/api/attribution/config', security.requireAuth('admin', 'advertiser'), async (req, res) => {
    const adv = (req.account && req.account.t === 'advertiser') ? req.account.s : '*';
    try { res.json({ advertiser: adv, ...(await getAttribCfg(adv)) }); }
    catch (e) { res.status(500).json({ error: e.message }); }
  });
  app.put('/api/attribution/config', security.requireAdmin('admin'), async (req, res) => {
    const { advertiser, window_days, click_window_days, view_window_days, dedup_rule, sync_skan, dedup_window_minutes } = req.body || {};
    const scope = String(advertiser || '*');
    const rule = String(dedup_rule || 'imp');
    if (['imp', 'imp_day', 'none'].indexOf(rule) < 0) return res.status(400).json({ error: 'dedup_rule 需为 imp / imp_day / none' });
    // 兼容单窗口参数：只给 window_days 时同时作为点击窗口；否则各自校验
    let clickWin = Number(click_window_days || window_days);
    let viewWin = Number(view_window_days);
    if (!click_window_days && !view_window_days && window_days != null) viewWin = Number(window_days) > 1 ? 1 : 1; // 单窗默认 view=1
    clickWin = Number.isFinite(clickWin) && clickWin >= 1 && clickWin <= 90 ? clickWin : ATTR_DEFAULT.click_window_days;
    viewWin = Number.isFinite(viewWin) && viewWin >= 1 && viewWin <= 30 ? viewWin : ATTR_DEFAULT.view_window_days;
    try {
      await ensureAttribCfgTable();
      await pool.query(`INSERT INTO attribution_config (advertiser,window_days,click_window_days,view_window_days,dedup_rule,dedup_window_minutes,updated_at) VALUES (?,?,?,?,?,?,?)
        ON DUPLICATE KEY UPDATE window_days=VALUES(window_days), click_window_days=VALUES(click_window_days),
          view_window_days=VALUES(view_window_days), dedup_rule=VALUES(dedup_rule),
          dedup_window_minutes=VALUES(dedup_window_minutes), updated_at=VALUES(updated_at)`,
        [scope, clickWin, clickWin, viewWin, rule, Math.max(0, Math.min(1440, Number(dedup_window_minutes) || 0)), Date.now()]);
      invalidateAttribCfg();   // 立即失效缓存（缓存本体在 server.js，跨文件只能回调）
      // SKAN 对齐：把该广告主的归因窗口同步成一份可用的 SKAN conversion-value schema，
      // 让 App 侧编码与服务器侧窗口一致（避免历史数据口径错乱）。
      let skan = null;
      if (sync_skan) {
        skan = await attribution.skan.defineSchema(scope, {
          version: '4.0',
          events: [
            { name: 'click', value: 1, coarse: 'low', priority: 10, valueMicros: 0 },
            { name: 'install', value: 8, coarse: 'medium', priority: 40, valueMicros: 0 },
            { name: 'purchase', value: 32, coarse: 'high', priority: 100, valueMicros: 0 },
          ],
          coarseThresholds: { low: 0, medium: 1000000, high: 10000000 },
        });
      }
      res.json({ ok: true, advertiser: scope, window_days: clickWin, click_window_days: clickWin, view_window_days: viewWin, dedup_rule: rule, skan: skan ? 'synced' : null });
    } catch (e) { res.status(500).json({ error: e.message }); }
  });

  // SKAN 对齐视图：给定计划，返回与服务器侧归因窗口一致的 SKAN conversion-value schema 建议，
  // 让 App 侧编码(0~63 整数)与服务端窗口严格对齐（避免历史数据口径错乱）。SKAN 4 回传窗为固定的 2/7/35 天。
  app.get('/api/attribution/skan/:campaignId', security.requireAuth('admin', 'advertiser'), async (req, res) => {
    const cid = Number(req.params.campaignId) || 0;
    try {
      const [[c]] = await pool.query('SELECT advertiser,goal_type,target_roas,target_cpa_micros FROM adv_campaign WHERE id=?', [cid]);
      if (!c) return res.status(404).json({ error: 'campaign not found' });
      const cfg = await getAttribCfg(c.advertiser);
      const SKAN_WINDOWS = [2, 7, 35];
      const skanWindow = SKAN_WINDOWS.reduce((a, b) => Math.abs(b - (cfg.click_window_days || 7)) < Math.abs(a - (cfg.click_window_days || 7)) ? b : a, 7);
      const cpa = Math.round((Number(c.target_cpa_micros) || 0));
      res.json({
        campaign_id: cid, version: '4.0',
        click_window_days: cfg.click_window_days, view_window_days: cfg.view_window_days,
        skan_postback_windows_days: SKAN_WINDOWS, aligned_skan_window_days: skanWindow,
        note: 'SKAN 为聚合+延迟+带噪数据，仅作模型弱信号；本平台确定性归因窗口已对齐到最近的 SKAN 回传窗，App 侧 conversion-value 编码需与下方 events 严格一致',
        events: [
          { name: 'click', value: 1, coarse: 'low', priority: 10, valueMicros: 0 },
          { name: 'install', value: 8, coarse: 'medium', priority: 40, valueMicros: 0 },
          { name: 'purchase', value: 32, coarse: 'high', priority: 100, valueMicros: cpa },
        ],
        coarse_thresholds: { low: 0, medium: 1000000, high: 10000000 },
      });
    } catch (e) { res.status(500).json({ error: e.message }); }
  });

  app.get('/api/attribution', async (req, res) => {
    let imp = String(req.query.impid || '');
    const model = String(req.query.model || 'last_touch');
    // 未指定 impid 时回退到最近一次曝光：此前前端「拉取归因样本」无参调用恒定 400，
    // 用户只会看到报错。留空也能看样例，有曝光即可用。
    if (!imp) {
      const [[last]] = await pool.query('SELECT imp_id FROM bid_win_log ORDER BY id DESC LIMIT 1').catch(() => [[]]);
      imp = last ? String(last.imp_id) : '';
      if (!imp) return res.status(400).json({ error: 'impid required（平台暂无曝光记录，请先跑一次竞价演示）' });
    }
    try {
      const [[win]] = await pool.query('SELECT campaign_id, publisher, price_micros, created_at FROM bid_win_log WHERE imp_id=?', [imp]);
      if (!win) return res.status(404).json({ error: 'no impression' });
      const [clicks] = await pool.query("SELECT id, created_at FROM conv_log WHERE type='click' AND imp_id=?", [imp]);
      const [convs] = await pool.query("SELECT id, amount, created_at FROM conv_log WHERE type='conversion' AND imp_id=?", [imp]);
      // 构造触点链：曝光 + 点击按时间排序，转化时间作为归因基准
      const journey = attribution.multiTouch.buildJourney([
        { imp_id: imp, campaign_id: win.campaign_id, publisher: win.publisher, price_micros: win.price_micros, created_at: win.created_at, type: 'impression' },
        ...clicks.map(c => ({ imp_id: imp, campaign_id: win.campaign_id, publisher: win.publisher, created_at: c.created_at, type: 'click' })),
      ]);
      const convTs = convs.length ? new Date(convs[convs.length - 1].created_at).getTime() : undefined;
      const attr = attribution.multiTouch.attribute(journey, model, {
        convTs, vta: { enabled: req.query.vta !== '0', factor: Number(req.query.vta_factor) || undefined },
      });
      if (model === 'compare') {
        return res.json({ impid: imp, campaign_id: win.campaign_id, publisher: win.publisher,
          impression: { price_micros: win.price_micros, at: win.created_at }, clicks, conversions: convs,
          models: attribution.multiTouch.compare(journey, { convTs }) });
      }
      res.json({ impid: imp, campaign_id: win.campaign_id, publisher: win.publisher,
        impression: { price_micros: win.price_micros, at: win.created_at }, clicks, conversions: convs,
        attribution: attr });
    } catch (e) { res.status(500).json({ error: e.message }); }
  });

  // SKAN conversion schema 管理：事件→conversion value 的编码必须版本化，否则历史数据不可比
  // 2026-11-05 IA/权限审计 P3：ROLE_PREFIXES 前缀守卫没盖到 /api/skan/*（邻域 incrementality/
  // identity 都被前缀中间件拦了），schema/aggregate 此前对访客开放（任意 campaign_id 可读）。
  // 补上与邻路由一致的 requireAuth——Apple 回传走 POST /api/skan/postback（ECDSA 验签），不受影响。
  app.post('/api/skan/schema', security.requireAuth('admin', 'advertiser'), async (req, res) => {
    const b = req.body || {};
    if (!b.campaign_id) return res.status(400).json({ error: 'campaign_id required' });
    try { res.json(await attribution.skan.defineSchema(b.campaign_id, b)); }
    catch (e) { res.status(500).json({ error: e.message }); }
  });
  app.get('/api/skan/schema/:cid', security.requireAuth('admin', 'advertiser'), async (req, res) => {
    try { res.json((await attribution.skan.getSchema(Number(req.params.cid), String(req.query.version || '4.0'), String(req.query.app_id || ''))) || { none: true }); }
    catch (e) { res.status(500).json({ error: e.message }); }
  });
  app.get('/api/skan/aggregate', security.requireAuth('admin', 'advertiser'), async (req, res) => {
    try { res.json(await attribution.skan.aggregate({ campaignId: Number(req.query.campaign_id) || 0, days: Number(req.query.days) || 7 })); }
    catch (e) { res.status(500).json({ error: e.message }); }
  });
  // SKAN 回传接收：验签（Apple ECDSA P-256）+ 解码 + 多窗口去重
  app.post('/api/skan/postback', async (req, res) => {
    const b = req.body || {};
    if (!b.dsp_domain && !b.campaign_id) return res.status(400).json({ error: 'dsp_domain/campaign_id required' });
    try {
      const out = await attribution.skan.ingest(b, { campaignId: b.campaign_id, skipVerify: process.env.SKAN_SKIP_VERIFY === '1' });
      if (out.rejected) return res.status(400).json({ ok: false, rejected: true, reason: out.reason || 'BAD_SIGNATURE',
        note: 'SKAN 验签 fail-closed：签名无效的回传不进转化口径（SKAN_VERIFY=off 回退旧口径）' });
      res.json(out);
    } catch (e) { res.status(500).json({ error: e.message }); }
  });

  // ===== 增量度量：holdout / ghost ads / geo-lift =====
  app.post('/api/incrementality/create', async (req, res) => {
    try { res.json(await attribution.incrementality.create(req.body || {})); }
    catch (e) { res.status(500).json({ error: e.message }); }
  });
  app.get('/api/incrementality', async (req, res) => {
    try { res.json(await attribution.incrementality.list()); }
    catch (e) { res.status(500).json({ error: e.message }); }
  });
  app.get('/api/incrementality/:id/analyze', async (req, res) => {
    try { res.json(await attribution.incrementality.analyze(Number(req.params.id))); }
    catch (e) { res.status(500).json({ error: e.message }); }
  });
  app.post('/api/incrementality/:id/record', async (req, res) => {
    const b = req.body || {};
    try {
      await attribution.incrementality.record(Number(req.params.id), String(b.unit_id || ''), String(b.bucket || 'treat'), b);
      res.json({ ok: true });
    } catch (e) { res.status(500).json({ error: e.message }); }
  });
  app.post('/api/incrementality/:id/stop', async (req, res) => {
    try { res.json(await attribution.incrementality.stop(Number(req.params.id), String((req.body || {}).status || 'stopped'))); }
    catch (e) { res.status(500).json({ error: e.message }); }
  });

  // ===== 身份解析图谱 =====
  app.post('/api/identity/resolve', (req, res) => {
    const b = req.body || {};
    try { res.json(identity.resolve(b.ids || {}, b.signals || {}, b)); }
    catch (e) { res.status(500).json({ error: e.message }); }
  });
  app.get('/api/identity/stats', (_, res) => res.json(identity.stats()));
  app.get('/api/identity/:canonical/apps', async (req, res) => {
    try { res.json({ canonical_id: req.params.canonical, apps: await identity.apps(req.params.canonical) }); }
    catch (e) { res.status(500).json({ error: e.message }); }
  });
  // 跨设备身份图谱对媒体开放（P3）：能力本来就在（identity_graph 并查集 + 加盐哈希，竞价侧已在用），
  // 但媒体此前完全看不到 —— 频次(reach/frequency)、跨设备覆盖是媒体谈价的硬指标。
  app.get('/api/publisher/identity/overview', publisherOrApiKey, async (req, res) => {
    const dom = (req.account.t === 'publisher') ? req.account.s : String(req.query.publisher || '').trim();
    if (!dom) return res.status(400).json({ error: 'publisher 必填' });
    if (req.account.t === 'publisher' && dom !== req.account.s) return res.status(403).json({ error: '无权查看他人图谱' });
    try {
      const days = Math.min(30, Math.max(1, Number(req.query.days) || 7));
      // 频次/覆盖只算真实投放（2026-11-19）：billable=0 重放行、测试链路、demo/internal/bot
      // 都不是真实受众——混进来会把"人均曝光"和"收益"同时抬高，媒体据此调频控就是错的。
      const [[agg]] = await pool.query(
        // 空 device_id（未识别设备）不是一个用户，否则会把 reach 多算 1 台、频次压低
        `SELECT COUNT(*) imps, COUNT(DISTINCT CASE WHEN device_id<>'' THEN device_id END) devices, COALESCE(SUM(p),0) gross FROM (
           SELECT req_id, MAX(price_micros) p, MAX(device_id) device_id FROM bid_win_log
            WHERE publisher=? AND billable=1 AND (is_test=0 OR is_test IS NULL)
              AND IFNULL(traffic_class,'') NOT IN ('demo','internal','bot')
              AND created_at > NOW()-INTERVAL ? DAY
            GROUP BY req_id) t`,
        [dom, days]);
      const imps = Number(agg.imps) || 0, devices = Number(agg.devices) || 0;
      let platform = null;
      try { platform = identity.stats(); } catch (e) {}
      res.json({
        publisher: dom, days,
        impressions: imps,
        unique_devices: devices,                                  // canonical 去重设备（加盐哈希，无原始 PII）
        frequency: devices ? +(imps / devices).toFixed(3) : 0,    // 人均曝光次数（频控调优依据）
        gross_cny: +((Number(agg.gross) || 0) / 1e6).toFixed(4),
        platform_graph: platform,                                 // 平台级图谱规模（节点/边/链接阈值）
        // 需求 v1 · E2：图谱是否在干活必须直接可读 —— edges=0 意味着频控/反作弊
        // 在按"每请求一台新设备"空转（走查里 unique_devices:48 / impressions:48 / edges:0 的形态）。
        identity_health: {
          cross_device_merge_rate: platform ? platform.merge_rate : 0,   // 跨端合并率：被归并标识占比
          cross_app_clusters: platform ? platform.crossAppClusters : 0,  // 同一设备出现在 ≥2 个 bundle 的簇数
          edges: platform ? platform.edges : 0,
          healthy: !!(platform && platform.edges > 0),
          hint: (platform && platform.edges > 0) ? '' : 'edges=0：从未合并过任何标识，频控/反作弊在按「每请求一台设备」空转',
        },
        note: 'device_id 为 identity_graph 的 canonical 标识（HMAC-SHA256 加盐哈希），不含 IDFA/GAID 等原始标识。',
      });
    } catch (e) { res.status(500).json({ error: e.message }); }
  });
}

module.exports = { mount };
