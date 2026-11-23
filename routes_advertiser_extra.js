/**
 * routes_advertiser_extra.js —— 广告主域补充路由（从 server.js 外置）
 * ---------------------------------------------------------------------------
 * 挂载方式（server.js，一行）：
 *   require('./routes_advertiser_extra')({ app, pool, security, resolveAdvScope, retarget, sampleCreativesMod });
 *
 * 为什么外置：server.js 已 490KB / 6900+ 行，历史上出过"往里插路由插崩服务"的事故
 * （gen-ab 路由处理器未闭合，把顶层启动代码吞进 handler）。纪律是新增与存量路由都外置。
 *
 * 依赖纪律：本文件【不复制】server.js 的辅助函数，一律通过 ctx 注入引用
 * （resolveAdvScope / retarget / sampleCreativesMod），避免两份实现漂移。
 * 只有真正属于本域私有的常量与函数（ADV_SETTINGS_DEF / _parseJsonCol / newAdvKey）才随迁。
 *
 * 覆盖：
 *   POST /api/advertiser/producing/apply   410 迁移桩
 *   GET|PUT  /api/advertiser/compliance    合规与告警配置
 *   GET      /api/advertiser/payment/status
 *   GET|PUT  /api/advertiser/settings
 *   POST     /api/advertiser/auto-starter
 *   GET      /api/advertiser/retarget-pool
 *   GET      /api/advertiser/audience
 *   GET      /api/advertiser/key
 *   POST     /api/advertiser/key/rotate
 */
const crypto = require('crypto');

module.exports = function register(ctx) {
  const { app, pool, security, resolveAdvScope, retarget, sampleCreativesMod, parseJsonCol } = ctx || {};
  if (!app || !pool || !security) throw new Error('[routes_advertiser_extra] missing ctx: app/pool/security');
  if (!parseJsonCol) throw new Error('[routes_advertiser_extra] missing ctx: parseJsonCol');

  const AUTH = security.requireAuth('admin', 'advertiser');

  // ── 生产授权自助申请（旧路径 410 桩）─────────────────────────────────────
  // 旧版 POST /api/advertiser/producing/apply 已下线（2026-10-27 孤儿分诊），
  // 统一走 /api/campaign/authorize（readiness 检查 + 设 producing_mode=1 + 顺带把沙箱计划切回生产）。
  // 保留 410 桩带迁移指引：?v= 静态资源 immutable 缓存一年，旧前端/脚本仍可能打到旧路径，不能静默 404。
  app.post('/api/advertiser/producing/apply', (req, res) => {
    res.status(410).json({
      ok: false, error: 'PRODUCING_APPLY_REMOVED',
      message: '生产授权已统一走 /api/campaign/authorize：含 readiness 检查（余额/风控/邮箱验证为 blocking），通过即开通并把沙箱计划切回生产。',
      see: ['/api/campaign/authorize', '/api/campaign/env'],
    });
  });

  // ── 合规与告警配置 ──────────────────────────────────────────────────────
  app.get('/api/advertiser/compliance', AUTH, async (req, res) => {
    const adv = (req.account.t === 'advertiser') ? req.account.s : String(req.query.advertiser || '').trim();
    if (!adv) return res.status(400).json({ error: 'advertiser 必填' });
    try {
      const [[row]] = await pool.query('SELECT privacy_policy_url,terms_url,dpa_url,coppa_mode,alert_email,alert_over_budget,alert_anomaly,skan_cv_schema FROM advertiser_profile WHERE advertiser=?', [adv]).catch(() => [[]]);
      res.json(row || { privacy_policy_url: '', terms_url: '', dpa_url: '', coppa_mode: 0, alert_email: '', alert_over_budget: 1, alert_anomaly: 1, skan_cv_schema: '' });
    } catch (e) { res.status(500).json({ error: e.message }); }
  });
  app.put('/api/advertiser/compliance', AUTH, async (req, res) => {
    const adv = (req.account.t === 'advertiser') ? req.account.s : String((req.body || {}).advertiser || '').trim();
    if (!adv) return res.status(400).json({ error: 'advertiser 必填' });
    const b = req.body || {};
    const set = [], val = [];
    const p = function (col, v) { if (v !== undefined && v !== null) { set.push(col + '=?'); val.push(v); } };
    p('privacy_policy_url', b.privacy_policy_url != null ? String(b.privacy_policy_url).trim() : null);
    p('terms_url', b.terms_url != null ? String(b.terms_url).trim() : null);
    p('dpa_url', b.dpa_url != null ? String(b.dpa_url).trim() : null);
    p('coppa_mode', b.coppa_mode != null ? (Number(b.coppa_mode) || 0) : null);
    p('alert_email', b.alert_email != null ? String(b.alert_email).trim() : null);
    p('alert_over_budget', b.alert_over_budget != null ? (Number(b.alert_over_budget) ? 1 : 0) : null);
    p('alert_anomaly', b.alert_anomaly != null ? (Number(b.alert_anomaly) ? 1 : 0) : null);
    p('skan_cv_schema', b.skan_cv_schema != null ? String(b.skan_cv_schema) : null);
    if (!set.length) return res.status(400).json({ error: '无可更新字段' });
    try {
      const cols = set.map(function (s) { return s.split('=')[0]; });
      const insCols = ['advertiser'].concat(cols).concat(['updated_at']);
      const insVals = [adv].concat(val).concat([Date.now()]);
      // 用 VALUES(col) 而非 '?'：'?' 需要额外一组绑定值，否则报 SQL 绑定错误
      const upd = cols.map(function (c) { return c + '=VALUES(' + c + ')'; }).concat(['updated_at=VALUES(updated_at)']);
      await pool.query('INSERT INTO advertiser_profile (' + insCols.join(',') + ') VALUES (' +
        insCols.map(function () { return '?'; }).join(',') + ') ON DUPLICATE KEY UPDATE ' + upd.join(','), insVals);
      res.json({ ok: true, message: '合规信息已保存' });
    } catch (e) { res.status(500).json({ error: e.message }); }
  });

  // 创意语料库（Grounded Inputs）路由已拆至 routes_creative_batch.js（creative_ground_input 表持久化）。
  // 此前的进程内 GROUND_STORE 版本曾被误嵌进本 handler 函数体内（死代码 + 重启丢数据），已删除。

  // ── 自助在线支付状态（对标 AppLovin 按日扣卡模式）─────────────────────────
  app.get('/api/advertiser/payment/status', AUTH, async (req, res) => {
    const adv = await resolveAdvScope(req);
    try {
      const [[bal]] = await pool.query('SELECT balance_micros FROM adv_balance WHERE advertiser=?', [adv]).catch(() => [[{ balance_micros: 0 }]]);
      res.json({
        balance_cny: ((bal && bal.balance_micros) || 0) / 1e6,
        payment_methods: [],  // 预留：绑卡列表
        auto_recharge: false, // 预留：自动充值
        low_balance_threshold_cny: 100,
      });
    } catch (e) { res.status(500).json({ error: e.message }); }
  });

  // ── 广告主自助配置 ──────────────────────────────────────────────────────
  // 2026-10-20 下线「自动充值 / 支付方式 / 支付供应商」三项：平台没有支付网关，
  // 这三项过去只是"预留字段"，界面上却显示成可操作的开关（客户会以为绑了卡就能自动扣款）
  // —— 这属于占位假能力，按"不留占位"原则整体移除。列仍留在表里（不 DROP，避免影响历史行），
  // 但不再读写、不再对外返回；将来接真实支付网关时按新实现重做，不复用这套假字段。
  const ADV_SETTINGS_DEF = {
    low_balance_threshold_cny: 100,
    auto_creative: 1,
    notification_prefs: { balance: true, review: true, daily: false, weekly: false }
  };
  // _parseJsonCol 不随迁：server.js 里它被导出给其它模块复用（parseJsonCol: _parseJsonCol），
  // 这里通过 ctx.parseJsonCol 注入同一份实现，避免两份实现漂移。

  app.get('/api/advertiser/settings', AUTH, async (req, res) => {
    const adv = await resolveAdvScope(req);
    try {
      const [[bal]] = await pool.query('SELECT balance_micros FROM adv_balance WHERE advertiser=?', [adv]).catch(() => [[{ balance_micros: 0 }]]);
      const [[row]] = await pool.query('SELECT * FROM advertiser_settings WHERE advertiser=?', [adv]);
      const merged = row ? { ...ADV_SETTINGS_DEF, ...row,
        notification_prefs: parseJsonCol(row.notification_prefs, ADV_SETTINGS_DEF.notification_prefs) } : ADV_SETTINGS_DEF;
      res.json({
        balance_cny: ((bal && bal.balance_micros) || 0) / 1e6,
        low_balance_threshold_cny: merged.low_balance_threshold_cny,
        auto_creative: (merged.auto_creative == null ? 1 : Number(merged.auto_creative)),
        notification_prefs: merged.notification_prefs,
        online_payment: false,        // 明示：没有在线支付，别在别处再暗示有
        recharge_flow: 'offline_contract',
      });
    } catch (e) { res.status(500).json({ error: e.message }); }
  });
  app.put('/api/advertiser/settings', AUTH, async (req, res) => {
    const adv = await resolveAdvScope(req); const b = req.body || {};
    try {
      const fields = {};
      if (b.low_balance_threshold_cny != null) fields.low_balance_threshold_cny = Math.max(0, Math.round(Number(b.low_balance_threshold_cny) || 0));
      if (b.auto_creative != null) fields.auto_creative = (Number(b.auto_creative) ? 1 : 0);
      if (b.notification_prefs != null) fields.notification_prefs = JSON.stringify(b.notification_prefs);
      if (!Object.keys(fields).length) return res.status(400).json({ error: '无可更新字段' });
      const cols = Object.keys(fields), vals = Object.values(fields);
      const insCols = ['advertiser', ...cols], insVals = [adv, ...vals];
      const upd = cols.map(c => c + '=VALUES(' + c + ')').join(',');
      await pool.query('INSERT INTO advertiser_settings (' + insCols.join(',') + ') VALUES (' + insCols.map(() => '?').join(',') + ') ON DUPLICATE KEY UPDATE ' + upd, insVals);
      res.json({ ok: true });
    } catch (e) { res.status(500).json({ error: e.message }); }
  });

  // ── 开投准备：素材库为空时自动生成启动创意（对标 AppLovin onboarding）──────
  // opt-in：advertiser_settings.auto_creative 默认 1；关闭则该接口跳过（保留手动「一键获取示例素材」）。
  // 幂等：已有素材则不重复下发。
  app.post('/api/advertiser/auto-starter', security.requireAuth('advertiser'), async (req, res) => {
    try {
      const adv = req.account.s;
      if (!adv) return res.status(400).json({ error: 'no scope' });
      let auto = 1;
      try {
        const [[s]] = await pool.query('SELECT auto_creative FROM advertiser_settings WHERE advertiser=?', [adv]).catch(() => [[null]]);
        if (s && s.auto_creative != null) auto = Number(s.auto_creative);
      } catch (e) {}
      if (!auto) return res.json({ ok: true, skipped: true, reason: 'auto_creative_off', message: '已关闭自动生成（可在账户设置里开启）' });
      const [[cnt]] = await pool.query('SELECT COUNT(*) c FROM creatives WHERE advertiser=?', [adv]).catch(() => [[{ c: 0 }]]);
      if (Number(cnt && cnt.c) > 0) return res.json({ ok: true, already: true, count: Number(cnt.c) });
      const r = await sampleCreativesMod.issueSampleCreatives(adv);
      await security.logAudit(req, 'advertiser:auto_starter', adv, 'count=' + r.count + ' need_landing=' + (!!r.need_landing)).catch(() => {});
      // need_landing 不再吞成「已自动生成 0 支」（2026-11-05 走查 P3-1）：
      // 以 skipped+reason 诚实返回，前端灰字说明，不再出现绿勾×0 支的自相矛盾
      if (r.need_landing) return res.json({ ok: true, skipped: true, reason: 'need_landing', count: 0,
        message: '示例素材需要一个落地页才能参拍——填好落地页后一键生成（见素材步入口）' });
      res.json({ ok: true, count: r.count, already: r.already,
        message: r.already ? '你已有素材' : ('已自动生成 ' + r.count + ' 支启动创意（横幅 / 激励视频 / 原生），可直接绑定投放；可到素材库查看样式') });
    } catch (e) { res.status(500).json({ error: e.message }); }
  });

  // ── 再营销受众池规模（内存 + 落库）────────────────────────────────────────
  // ?window=N（可选）：回显调用方关心的窗口口径（windowed 恒返回 d1/d3/d7，见 retarget.poolStats）
  app.get('/api/advertiser/retarget-pool', AUTH, async (req, res) => {
    const adv = await resolveAdvScope(req);
    if (!adv) return res.status(400).json({ error: 'advertiser 必填（当前无任何广告主计划）' });
    try { res.json(await retarget.poolStats(adv, { window: req.query.window })); }
    catch (e) { res.status(500).json({ error: e.message }); }
  });

  // ── 广告主级受众分布（来自 bid_win_log 自动落库字段，无需任何前端埋点）──────
  // ⚠ 原名 GET /api/advertiser/audience，与 routes_audience.js 的「受众列表」撞同一个
  //   method+path（两个语义完全不同的资源），Express 先注册者胜 → 历史上内联这条在前，
  //   受众列表接口被永久遮蔽（前端一直拿不到 items）。现改名 audience-distribution：
  //   /api/advertiser/audience = 受众列表（routes_audience.js，与 POST 建受众同源），
  //   /api/advertiser/audience-distribution = 曝光人群分布（本条，growth-insights.html 消费）。
  app.get('/api/advertiser/audience-distribution', AUTH, async (req, res) => {
    const adv = await resolveAdvScope(req);
    if (!adv) return res.status(400).json({ error: 'advertiser 必填（当前无任何广告主计划）' });
    try {
      const dim = async (col) => {
        const [rows] = await pool.query(
          // 限定 w. 前缀：bid_win_log 与 adv_campaign 都有 os/country 列，不限定会报 "Column 'os' ... is ambiguous"
          `SELECT w.${col} k, COUNT(*) n FROM bid_win_log w JOIN adv_campaign a ON a.id=w.campaign_id WHERE a.advertiser LIKE ? AND w.billable=1 AND (w.is_test=0 OR w.is_test IS NULL) AND w.${col}<>'' GROUP BY w.${col} ORDER BY n DESC LIMIT 15`,
          [adv]);
        return rows.map(r => ({ key: r.k, count: Number(r.n) }));
      };
      res.json({ advertiser: adv, os: await dim('os'), model: await dim('device_model'), geo: await dim('country'), device_type: await dim('device_type') });
    } catch (e) { res.status(500).json({ error: e.message }); }
  });

  // ── 广告主 API key（对标 Mintegral 广告主取 API key）───────────────────────
  function newAdvKey() { return 'ak_' + crypto.randomBytes(16).toString('hex'); }
  app.get('/api/advertiser/key', AUTH, async (req, res) => {
    try {
      const adv = (req.account.t === 'advertiser') ? req.account.s : String(req.query.advertiser || '').trim();
      if (!adv) return res.status(400).json({ error: 'advertiser 必填' });
      const [[a]] = await pool.query("SELECT api_key FROM accounts WHERE type='advertiser' AND scope=?", [adv]);
      res.json({ advertiser: adv, api_key: (a && a.api_key) || '' });
    } catch (e) { res.status(500).json({ error: e.message }); }
  });
  app.post('/api/advertiser/key/rotate', AUTH, async (req, res) => {
    try {
      const adv = (req.account.t === 'advertiser') ? req.account.s : String((req.body && req.body.advertiser) || '').trim();
      if (!adv) return res.status(400).json({ error: 'advertiser 必填' });
      const k = newAdvKey();
      await pool.query("UPDATE accounts SET api_key=? WHERE type='advertiser' AND scope=?", [k, adv]);
      await security.logAudit(req, 'advertiser:key:rotate', adv, '');
      res.json({ ok: true, api_key: k });
    } catch (e) { res.status(500).json({ error: e.message }); }
  });
};
