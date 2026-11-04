/* routes_agent_tools.js —— Agent 广告协议（2026-11-01 RFC 第一阶段 → 2026-11-04 升级 ② 只读真实库存）
 *
 * docs/agent-ad-protocol-rfc.md 的阶段推进：把广告位定义成 agent 可调用的工具。
 * 纪律：
 *   · ② 只读真实库存——discover_offers 候选来自 is_test=0 的真实在投计划（approved）+ 其 approved 素材；
 *     discover/report 仍零计费（不做真竞价、不写账），真实计费要等 ③ 半自动出价（另立项，须过 AUC 门与限额）；
 *   · 所有 offer 强制 ad_label（明示广告）+ disclosure（排序依据摘要）；
 *   · offer 秒级过期（expires_at），discover 不落库、report 落审计表 agent_tool_log；
 *   · 不做外部 agent 注册（③ 阶段另立项）。
 * 端点：
 *   GET  /api/agent/tools/mcp            MCP tools/list 兼容描述（本两工具的 schema）
 *   POST /api/agent/tools/discover_offers  意图 → 结构化候选集（真实在投库存，只读）
 *   POST /api/agent/tools/report_outcome   agent 回传展示/点击/转化意图 → 回执
 */
'use strict';

module.exports = function register(ctx) {
  const { app, pool, security } = ctx || {};
  if (!app || !pool || !security) throw new Error('[routes_agent_tools] missing ctx');
  const AUTH = security.requireAuth('admin', 'advertiser');

  let tableReady = null;
  function ensureTable() {
    if (!tableReady) {
      tableReady = pool.query(`CREATE TABLE IF NOT EXISTS agent_tool_log (
        id BIGINT AUTO_INCREMENT PRIMARY KEY,
        tool VARCHAR(48) NOT NULL DEFAULT '',
        caller VARCHAR(128) NOT NULL DEFAULT '',
        req JSON NULL,
        resp JSON NULL,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        INDEX idx_tool_ts (tool, created_at)
      )`).catch(e => { tableReady = null; throw e; });
    }
    return tableReady;
  }
  ensureTable().catch(e => console.warn('[agent-tools] init table:', e.message));

  const OFFER_TTL_MS = 30 * 1000;   // 秒级过期：防转售/防缓存，与实时意图同纪律

  // MCP tools/list 兼容描述：外部 agent 据此发现工具面（② 只读真实库存，零计费）。
  // 匿名可读（2026-11-05 走查 P2-4）：工具面 schema 无敏感数据——Agent 和人一样先"逛店"再开户，
  // 开户前机读不到工具面=入口等于不存在；discover/report 两个调用端点仍需鉴权（护栏不变）。
  app.get('/api/agent/tools/mcp', (req, res) => {
    res.json({
      ok: true,
      protocol: 'applink.ads-as-tools/readonly-real',
      stage: '② 只读真实库存（discover 出真实在投计划 · 零计费 · ③ 半自动出价另立项）',
      tools: [
        {
          name: 'discover_offers',
          description: '按用户意图返回结构化广告候选集（真实在投库存）。每个 offer 带 ad_label 与 disclosure；agent 展示时必须保留明示广告标识。',
          inputSchema: {
            type: 'object',
            properties: {
              intent: { type: 'string', description: '用户当前意图的自然语言摘要' },
              category: { type: 'string', description: '可选：品类过滤（ai_writing/ai_image/tools/...）' },
              region: { type: 'string', description: '可选：国家/地区 ISO 码' },
              max_offers: { type: 'integer', description: '可选：最多返回条数，默认 3，上限 5' },
            },
            required: ['intent'],
          },
        },
        {
          name: 'report_outcome',
          description: '回传一次 offer 的结果（shown/clicked/converted）。回执进平台审计账本；converted 须附 value_hint（可选）。',
          inputSchema: {
            type: 'object',
            properties: {
              req_id: { type: 'string', description: 'discover_offers 返回的 auction_meta.req_id' },
              offer_id: { type: 'string' },
              outcome: { type: 'string', enum: ['shown', 'clicked', 'converted'] },
              value_hint: { type: 'number', description: 'converted 时的粗略价值提示（可选）' },
            },
            required: ['req_id', 'offer_id', 'outcome'],
          },
        },
      ],
      disclosure_policy: '排序依据摘要 + 明示广告标签强制；混排（自然结果与广告不加区分）禁止。',
    });
  });

  // ── discover_offers：意图 → 真实在投候选集（② 只读，零计费）────────────────
  app.post('/api/agent/tools/discover_offers', AUTH, async (req, res) => {
    try {
      const b = req.body || {};
      const intent = String(b.intent || '').trim();
      if (!intent) return res.status(400).json({ ok: false, error: 'intent required' });
      const category = String(b.category || '').trim().toLowerCase();
      const region = String(b.region || '').trim().toUpperCase();
      const max = Math.min(5, Math.max(1, Number(b.max_offers) || 3));
      // ② 只读真实库存（2026-11-04 用户拍板切换）：is_test=0 的真实在投计划 + 其 approved 素材。
      // 仍零计费：discover 只是"看货"，不竞价不写账；agent 真实采购=③ 半自动出价（另立项）。
      const [rows] = await pool.query(
        `SELECT c.id campaign_id, c.name campaign, c.app_category, c.landing_url,
                cr.id offer_id, cr.title, cr.format
           FROM adv_campaign c JOIN creatives cr ON cr.campaign_id=c.id
          WHERE c.is_test=0 AND c.status=1 AND c.review_status='approved' AND c.deleted=0
            AND cr.creative_status='approved'
            AND (c.app_category=? OR ?='all')
          ORDER BY RAND() LIMIT ?`, [category || 'all', category || 'all', max]);
      const reqId = 'agts_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 8);
      const offers = rows.map(r => ({
        offer_id: 'off_' + r.offer_id,
        campaign_id: r.campaign_id,
        title: r.title || '(未命名素材)',
        landing: r.landing_url || '',
        format: r.format,
        category: r.app_category,
        ad_label: 'sponsored',                        // 强制：明示广告
        disclosure: '真实在投库存候选：按类目匹配随机抽样（非竞价排序，不占竞价名额）；展示必须带 ad_label。',
      }));
      const resp = {
        ok: true, offers,
        auction_meta: { req_id: reqId, expires_at: new Date(Date.now() + OFFER_TTL_MS).toISOString(), sandbox: false, inventory: 'real_readonly' },
        disclosure: '只读阶段不参与真实竞价：候选来自真实在投计划（is_test=0），展示必须带 ad_label；计费将在 ③ 半自动出价阶段按真实竞价接账。',
      };
      pool.query('INSERT INTO agent_tool_log (tool,caller,req,resp) VALUES (?,?,?,?)',
        ['discover_offers', String((req.account && req.account.u) || ''), JSON.stringify(b || {}), JSON.stringify(resp)]).catch(() => {});
      res.json(resp);
    } catch (e) { res.status(500).json({ ok: false, error: e.message }); }
  });

  // ── report_outcome：agent 回传结果 → 回执（审计留痕）────────────────────
  app.post('/api/agent/tools/report_outcome', AUTH, async (req, res) => {
    try {
      const b = req.body || {};
      const reqId = String(b.req_id || '').trim();
      const outcome = String(b.outcome || '').trim();
      if (!reqId || !b.offer_id) return res.status(400).json({ ok: false, error: 'req_id & offer_id required' });
      if (['shown', 'clicked', 'converted'].indexOf(outcome) < 0) {
        return res.status(400).json({ ok: false, error: 'outcome must be shown|clicked|converted' });
      }
      const receiptId = 'rcp_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 8);
      const resp = { ok: true, receipt_id: receiptId, accepted: outcome,
        note: '只读阶段回执仅进审计账本（agent_tool_log），不触发任何计费；计费接入=③ 半自动出价阶段。' };
      pool.query('INSERT INTO agent_tool_log (tool,caller,req,resp) VALUES (?,?,?,?)',
        ['report_outcome', String((req.account && req.account.u) || ''), JSON.stringify(b || {}), JSON.stringify(resp)]).catch(() => {});
      res.json(resp);
    } catch (e) { res.status(500).json({ ok: false, error: e.message }); }
  });
};
