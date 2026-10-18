/**
 * 模块 D 合规实时意图 + 授权式 OneID + 模块 E AI 交互特征 —— HTTP 路由
 * ---------------------------------------------------------------
 * 背景：intent_privacy.js（实时意图推理 / OneID 授权 / 定向审计）与 ai_interaction.js
 *   （AI 交互信号字典 / 阶段判定）逻辑早已实现，但 HTTP 路由从未挂载：
 *   · /api/intent-rt/* 、/api/oneid/* 、/api/ai-interaction/* 全 404；
 *   · intent-privacy.html / ai-native-demo.html / media-demo.html 调这些端点全部失败。
 * 这里补上路由（与 routes_growth 等同模式，避免再往 server.js 插路由被吞）。
 *
 * 挂载（server.js）：require('./routes_intent')({ app, pool, security, intentPrivacy, aiInteraction });
 *
 * 权限口径（隐私敏感，分级）：
 *   · 请求时推理（infer/edge/resolve/redlines/signals/analyze/demo）＝公开：
 *     SDK 与演示页在竞价/加载时免令牌调用，模块内部有【红线卫生闸】（检测到原文整包拒绝），
 *     与 mmp-postback / skan-postback 同属"外部回调免令牌、凭内容校验"。
 *   · 身份与审计（oneid/consent|resolve|revoke、clean-room、intent-rt/audit）＝需登录：
 *     触及授权与定向流水，admin + advertiser + publisher。
 */
module.exports = function register(ctx) {
  const { app, pool, security, intentPrivacy, aiInteraction } = ctx || {};
  if (!app || !pool || !security) throw new Error('[routes_intent] missing ctx: app/pool/security');
  const IP = intentPrivacy, AI = aiInteraction;
  const aiNative = require('./ai_native');   // AI 原生位渲染（纯函数，无需 pool）
  const AUTH = security.requireAuth('admin', 'advertiser', 'publisher');

  // ───────── 模块 D：合规实时意图 ─────────
  // 透明度声明（公开可出示）：红线 / 允许与禁止的信号 / 身份口径
  app.get('/api/intent-rt/redlines', (req, res) => {
    res.json(IP.transparency ? IP.transparency() : { red_lines: IP.RED_LINES || [] });
  });
  // 实时意图推理：只收数值/分档信号，检测到原文字段 → INPUT_RED_LINE 整包拒绝
  app.post('/api/intent-rt/infer', async (req, res) => {
    try {
      const b = req.body || {};
      res.json(await IP.infer({
        publisher: b.publisher, appBundle: b.app_bundle || b.appBundle,
        subjectHash: b.subject_hash || b.subjectHash || '',
        signals: b.signals || {}, ttlSec: b.ttl_sec != null ? b.ttl_sec : b.ttlSec,
      }));
    } catch (e) { res.status(500).json({ error: e.message }); }
  });
  // 端侧标签上报：只收标签、不收原文（超长标签按疑似原文拒绝）
  app.post('/api/intent-rt/edge', async (req, res) => {
    try {
      const b = req.body || {};
      res.json(await IP.edgeReport({
        publisher: b.publisher, appBundle: b.app_bundle || b.appBundle,
        subjectHash: b.subject_hash || '', tags: b.tags || [], topic: b.topic || '',
        ttlSec: b.ttl_sec != null ? b.ttl_sec : b.ttlSec,
      }));
    } catch (e) { res.status(500).json({ error: e.message }); }
  });
  // 取意图：过期/不存在 → 明确失效（不留存）
  app.get('/api/intent-rt/resolve', async (req, res) => {
    try {
      const r = await IP.resolveToken(String(req.query.token || ''));
      if (!r) return res.json({ ok: false, reason: 'EXPIRED_OR_NOT_FOUND' });
      res.json({ ok: true, ...r });
    } catch (e) { res.status(500).json({ error: e.message }); }
  });
  // 解释某次定向（按 req_id 查审计流水；若传的是 token 则直接解析意图）
  app.get('/api/intent-rt/explain/:id', async (req, res) => {
    try {
      const id = String(req.params.id || '');
      if (id.indexOf('it_') === 0) { const t = await IP.resolveToken(id); if (t) return res.json({ ok: true, kind: 'intent', ...t }); }
      res.json({ ok: true, kind: 'audit', rows: await IP.auditOf(id) });
    } catch (e) { res.status(500).json({ error: e.message }); }
  });
  // 定向审计流水（可出示给广告主/媒体/监管）
  app.get('/api/intent-rt/audit', AUTH, async (req, res) => {
    try { res.json(await IP.auditList({ publisher: req.query.publisher, limit: Number(req.query.limit) || 50 })); }
    catch (e) { res.status(500).json({ error: e.message }); }
  });

  // ───────── 模块 D：授权式 OneID ─────────
  app.post('/api/oneid/consent', AUTH, async (req, res) => {
    try {
      const b = req.body || {};
      res.json(await IP.grantConsent({
        loginId: b.login_id || b.loginId, party: b.party, appBundle: b.app_bundle || b.appBundle,
        scopes: b.scopes, consentText: b.consent_text || b.consentText, days: b.days,
      }));
    } catch (e) { res.status(500).json({ error: e.message }); }
  });
  app.post('/api/oneid/resolve', AUTH, async (req, res) => {
    try {
      const b = req.body || {};
      res.json(await IP.resolveOneId({
        loginId: b.login_id || b.loginId, publisher: b.publisher,
        pubUserId: b.pub_user_id || b.pubUserId, appBundle: b.app_bundle || b.appBundle,
      }));
    } catch (e) { res.status(500).json({ error: e.message }); }
  });
  app.post('/api/oneid/revoke', AUTH, async (req, res) => {
    try {
      const b = req.body || {};
      res.json(await IP.revokeConsent({ loginId: b.login_id || b.loginId, party: b.party, appBundle: b.app_bundle || b.appBundle }));
    } catch (e) { res.status(500).json({ error: e.message }); }
  });
  // 跨主体只在数据净室内聚合输出（未开启净室 → 明确拒绝，不给出可反推的明细）
  app.post('/api/oneid/clean-room/aggregate', AUTH, async (req, res) => {
    try {
      const b = req.body || {};
      res.json(await IP.cleanRoomAggregate({ industry: b.industry }));
    } catch (e) { res.status(500).json({ error: e.message }); }
  });

  // ───────── 模块 E：AI 应用专属交互特征 ─────────
  if (AI) {
    // 信号/阶段字典（SDK 接入文档、演示页、合规页共用同一份真源）
    app.get('/api/ai-interaction/signals', (req, res) => {
      res.json({ ok: true, signals: AI.SIGNALS, moments: AI.MOMENTS, banned_fields: AI.BANNED });
    });
    // 阶段判定：交互信号 → moment / slot / should_serve / interruption_cost
    app.post('/api/ai-interaction/analyze', (req, res) => {
      try { res.json(AI.analyze((req.body || {}).signals || {})); }
      catch (e) { res.status(500).json({ error: e.message }); }
    });
    // 演示用例（每个任务阶段一批，直接看"同一批广告在不同交互阶段的命运"）
    // 每个用例附 eCPM′ 对比：同出价同素材，仅把 AI 打断成本计入 UX_cost，证明"深进度被打扰更贵"。
    app.get('/api/ai-interaction/demo', (req, res) => {
      try {
        const DE = require('./delivery_engine');
        const sku = { bidMicros: 20e6, bidType: 'CPM', pctr: 0.02, pcvr: 0.05, quality: 1 };
        const base = { format: 'native', freq24h: 1, budgetMicros: 100e6, spentMicros: 50e6, elapsedFrac: 0.5, targetCpaMicros: 18e6, actualCpaMicros: 16e6, hasMmp: true, attribRate: 0.8, garmTier: 4, authStatus: 'authorized' };
        const cases = (AI.demo ? AI.demo() : []).map(c => {
          const ic = (c.analysis && c.analysis.interruption_cost) || 0;
          const withAi = DE.ecpmPrime(sku, {}, Object.assign({}, base, { interruptionCost: ic }));
          const withoutAi = DE.ecpmPrime(sku, {}, Object.assign({}, base, { interruptionCost: 0 }));
          return Object.assign({}, c, { ux_cost_micros: withAi.ux_micros, ecpm_with_ai_micros: withAi.ecpm_prime_micros, ecpm_without_ai_micros: withoutAi.ecpm_prime_micros });
        });
        res.json({ ok: true, cases });
      } catch (e) { res.status(500).json({ error: e.message }); }
    });
    // AI 原生位演示素材：不竞价不计费，只按模板渲染可关闭的 demo 广告（媒体演示平台用）
    app.post('/api/ai-native/demo-ad', (req, res) => {
      try {
        const b = req.body || {};
        const adm = aiNative.render(b.slot, { title: b.title, cta: b.cta, body: b.body, advertiser: b.advertiser, icon: b.icon, clickUrl: b.click_url });
        if (!adm) return res.json({ ok: false, error: 'unknown slot: ' + String(b.slot || '') });
        res.json({ ok: true, demo: true, slot: String(b.slot || ''), adm });
      } catch (e) { res.status(500).json({ error: e.message }); }
    });
  }

  return {
    routes: ['/api/intent-rt/redlines', '/api/intent-rt/infer', '/api/intent-rt/edge', '/api/intent-rt/resolve',
      '/api/intent-rt/explain/:id', '/api/intent-rt/audit',
      '/api/oneid/consent', '/api/oneid/resolve', '/api/oneid/revoke', '/api/oneid/clean-room/aggregate',
      '/api/ai-interaction/signals', '/api/ai-interaction/analyze', '/api/ai-interaction/demo'],
  };
};
