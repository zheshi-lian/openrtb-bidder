/**
 * 增长套件路由（BP §4.10 / §6.9 的 P1 交付）
 * ---------------------------------------------------------------
 * 收敛在这里的原因与 routes_creative_auto.js 相同：不再往 755KB 的 server.js
 * 里插路由（之前插出过"路由处理器未闭合 → 顶层代码被吞"的事故）。
 *
 * 挂载方式（server.js）：
 *   require('./routes_growth')({ app, pool, security, resolveAdvScope, insights, autoBid, growthTemplate });
 *
 * 覆盖：
 *   ① AI 增长看板洞察层   GET  /api/advertiser/insights
 *   ② 垂直增长模板        GET  /api/growth-templates | /:key | POST /apply
 *   ③ 多 Network eCPM 对比 GET /api/network/ecpm-compare
 *   ④ Auto-bid 出价侧     GET/PUT /api/auto-bid/config | POST /learn | GET /preview
 */
const crypto = require('crypto');

module.exports = function register(ctx) {
  const { app, pool, security, resolveAdvScope, insights, autoBid, growthTemplate, breakerState,
    publisherOrApiKey, pubMetaCache, budgetTuner, diagnose } = ctx || {};
  if (!app || !pool || !security) throw new Error('[routes_growth] missing ctx: app/pool/security');

  const ADV = security.requireAuth('admin', 'advertiser');
  // 2026-12-04 P0：广告主自助端点只认会话作用域。resolveAdvScope 对非 advertiser
  // 会回退到 ?advertiser= 或「最近一条计划的广告主」，admin/伪造参数可借此扫到
  // 别人的计划（走查实测 14 条账号被检查 19 条）。运营能力保留在 /api/admin/*。
  function selfAdvOf(req) {
    return (req.account && req.account.t === 'advertiser') ? String(req.account.s || '').trim() : '';
  }

  // ── ⑤ 媒体自助完善站点资料（品类 / 地域 / 关键词 / 商店链接）─────────────────────
  // 背景：publishers.cat / geo / keywords 直接进竞价上下文（品类匹配 + 地域定向），
  // 但此前【只有运营能写】（POST /api/publisher/:domain/crawl 需 pubcrawl 权限），
  // 开发者自己识别了品类却无处可填 → 匹配只能靠运营补，eCPM 上不去。
  // 纪律：媒体【只能改自己的域名】（作用域来自令牌 / api_key，不接受 body 里的 domain），
  // 且不改 payout_rate / api_key / review_status（那是结算与准入字段，必须运营改）。
  app.put('/api/publisher/self-profile', publisherOrApiKey || security.requireAuth('publisher'), async (req, res) => {
    const b = req.body || {};
    const dom = (req.account && req.account.t === 'publisher')
      ? String(req.account.s || req.account.scope || '').trim()
      : String(req.query.domain || '').trim();
    if (!dom) return res.status(400).json({ error: 'publisher scope required' });
    if (req.account && req.account.t === 'publisher' && String(req.account.s || '') !== dom) {
      return res.status(403).json({ error: '只能修改自己站点的资料' });
    }
    const set = [], val = [];
    const put = (col, v) => { if (v != null) { set.push(col + '=?'); val.push(String(v).trim().slice(0, 512)); } };
    put('cat', b.cat); put('geo', b.geo); put('keywords', b.keywords); put('store_url', b.store_url); put('site_url', b.site_url);
    if (!set.length) return res.status(400).json({ error: '无可更新字段（cat / geo / keywords / store_url / site_url）' });
    try {
      val.push(dom);
      await pool.query('UPDATE publishers SET ' + set.join(',') + ' WHERE domain=?', val);
      // 内存快取必须与库同步，否则改完要等 TTL 过期才生效（热路径读 pubMetaCache）
      if (pubMetaCache && typeof pubMetaCache.get === 'function') {
        const prev = pubMetaCache.get(dom) || {};
        pubMetaCache.set(dom, {
          rate: prev.rate != null ? prev.rate : 0.70,
          cat: b.cat != null ? String(b.cat).trim() : (prev.cat || ''),
          geo: b.geo != null ? String(b.geo).trim() : (prev.geo || ''),
          keywords: b.keywords != null ? String(b.keywords).split(',').map(s => s.trim()).filter(Boolean)
            : (prev.keywords || []),
        });
      }
      res.json({ ok: true, domain: dom, updated: set.map(s => s.replace('=?', '')) });
    } catch (e) { res.status(500).json({ error: e.message }); }
  });

  // ── ⑥ 媒体接入密钥轮换（运营找回 / 泄露处置）─────────────────────────────
  // 背景：此前只有 GET /api/publisher/:domain/key?rotate=1 —— 接口在，但全站【没有任何前端入口】，
  //       媒体页和运营页都写着"联系运营在「账号与权限」操作"，运营进来却找不到地方点（走查反馈）。
  // 为什么新增 POST 而不是复用 GET：security.requireAdmin 只对【非 GET】写审计日志，
  //       轮换密钥会让旧 key 立即失效、属于生产事故级操作，必须有"谁在什么时候换了谁的 key"的留痕。
  // 纪律：媒体自己不能轮换（只能读），避免误操作把自己站点打空。
  app.post('/api/publisher/:domain/key/rotate', security.requireAdmin('pubkey'), async (req, res) => {
    const d = String(req.params.domain || '').trim();
    if (!d) return res.status(400).json({ error: 'domain required' });
    try {
      const [rows] = await pool.query('SELECT domain FROM publishers WHERE domain=?', [d]);
      if (!rows || !rows.length) return res.status(404).json({ error: 'publisher not found: ' + d });
      const k = 'pub_' + crypto.randomBytes(16).toString('hex');   // 与 server.js 生成口径一致
      await pool.query('UPDATE publishers SET api_key=? WHERE domain=?', [k, d]);
      res.json({ ok: true, domain: d, api_key: k, rotated: true,
        note: '旧密钥已立即失效：该媒体的 SDK / 服务端配置必须同步更新，否则竞价请求会被拒。请把新 key 交给对方并确认改完。' });
    } catch (e) { res.status(500).json({ error: e.message }); }
  });

  // ── ① AI 增长看板 · 洞察层 ────────────────────────────────
  app.get('/api/advertiser/insights', ADV, async (req, res) => {
    try {
      const adv = await resolveAdvScope(req);
      if (!adv) return res.status(400).json({ error: 'advertiser 必填（当前无任何广告主计划）' });
      const r = await insights.build({
        advertiser: adv, days: req.query.days, campaign_id: req.query.campaign_id,
      });
      res.json(r);
    } catch (e) { res.status(500).json({ error: 'Internal server error', message: e.message }); }
  });

  // ── ①b 洞察 → 执行 写回路（2026-10-24 五刀·①）────────────────────────
  // 断点：洞察建议此前只有深链（linkOf → campaigns.html?edit=），"一键执行"实为"一键跳转"，
  //   广告主还得自己在表单里找字段。这里补最后一步：白名单动作 + 默认 dry_run + 全量审计。
  // 纪律（与 insights.js linkOf 同款）：平台不代替广告主自动改投放配置——
  //   ① 默认 dry_run 只预览；实跑必须前端二次确认后显式带 dry_run=false；
  //   ② 动作白名单首版只有 3 个（budget_tune / auto_bid_enable / auto_bid_disable），宁少勿多，
  //     也是后续 Copilot 写操作的唯一合法通道（护栏先于自动化）；
  //   ③ 每次调用（含 dry_run）都写 insight_apply_log；budget_tune 实跑另落 budget_tune_log。
  //   ④ 作用域：广告主令牌只能作用于【自己】的计划（resolveAdvScope + 归属校验），admin 全域。
  const APPLY_ALLOWED = ['budget_tune', 'auto_bid_enable', 'auto_bid_disable'];
  let _applyTableReady = false;
  async function ensureApplyTable() {
    if (_applyTableReady) return;
    await pool.query(`CREATE TABLE IF NOT EXISTS insight_apply_log (
      id BIGINT AUTO_INCREMENT PRIMARY KEY,
      advertiser VARCHAR(128) NOT NULL,
      action VARCHAR(32) NOT NULL,
      campaign_id INT DEFAULT 0,
      dry_run TINYINT DEFAULT 1,
      ok TINYINT DEFAULT 1,
      account VARCHAR(128) DEFAULT '',
      before_json TEXT, after_json TEXT, result_json TEXT,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP)`);
    _applyTableReady = true;
  }
  app.post('/api/advertiser/insights/apply', ADV, async (req, res) => {
    try {
      const adv = await resolveAdvScope(req);
      if (!adv) return res.status(400).json({ error: 'advertiser 必填（当前无任何广告主计划）' });
      const b = req.body || {};
      const action = String(b.action || '');
      if (!APPLY_ALLOWED.includes(action)) {
        return res.status(400).json({ error: 'unknown_action', allowed: APPLY_ALLOWED,
          hint: '白名单外动作一律拒绝：写通路宁少勿多，防误改也防自动化越权' });
      }
      const dryRun = b.dry_run != null ? !!b.dry_run : true;   // 默认预览，安全
      const account = (req.account && (req.account.u || req.account.s || req.account.username)) || '';
      let result = null, before = null, after = null;

      if (action === 'budget_tune') {
        if (!budgetTuner) return res.status(503).json({ error: 'budget tuner unavailable' });
        // 2026-11-06：写通路必须「预览 → 显式确认」。Copilot / 洞察卡的执行按钮
        // 以前只发 dry_run:false，服务端无从判断客户是否真的看过建议；现在缺 confirm
        // 直接 409 并附上这次的预览结果（改动仍为零）。
        const confirmed = b.confirm === true || String(b.confirm) === '1';
        if (!dryRun && !confirmed) {
          const preview = await budgetTuner.run({ dryRun: true, advertiser: adv });
          return res.status(409).json({ ok: false, error: 'CONFIRM_REQUIRED', code: 'CONFIRM_REQUIRED',
            preview, hint: '先预览建议，再由本人显式确认（confirm=true）才会修改预算' });
        }
        result = await budgetTuner.run({ dryRun, confirm: confirmed, advertiser: adv });
      } else {
        // auto_bid_enable / auto_bid_disable：作用于单条计划，必须校验归属
        const cid = Number(b.campaign_id || 0);
        if (!cid) return res.status(400).json({ error: 'campaign_id required' });
        const [[camp]] = await pool.query('SELECT advertiser FROM adv_campaign WHERE id=?', [cid]);
        if (!camp) return res.status(404).json({ error: 'campaign not found: ' + cid });
        if (req.account && req.account.t === 'advertiser' && String(camp.advertiser) !== String(req.account.s)) {
          return res.status(403).json({ error: 'forbidden：只能操作本广告主的计划' });
        }
        const cfg = await autoBid.getConfig(cid);
        before = cfg.config || null;
        const targetEnabled = action === 'auto_bid_enable' ? 1 : 0;
        if (dryRun) {
          // dry_run 契约：绝不写库——只返回"将会发生什么"（现状 → 目标态）
          result = { ok: true, campaign_id: cid, prospective: true,
            enabled_before: before ? Number(before.enabled) : null,
            enabled_after: targetEnabled,
            changed: before ? (Number(before.enabled) !== targetEnabled ? 1 : 0) : 1 };
        } else {
          // 只翻 enabled，其余参数原样回写，避免把已有目标值清零
          const keep = before || {};
          result = await autoBid.setConfig(cid, {
            campaign_id: cid,
            enabled: targetEnabled,
            mode: keep.mode || 'cpi',
            target_cpa_cny: Number(keep.target_cpa_cny) || 0,
            target_roas: Number(keep.target_roas) || 0,
            base_mult: Number(keep.base_mult) || 1,
            min_mult: Number(keep.min_mult) || undefined,
            max_mult: Number(keep.max_mult) || undefined,
          });
          const c2 = await autoBid.getConfig(cid); after = c2.config || null;
        }
      }

      await ensureApplyTable();
      const [ins] = await pool.query(
        'INSERT INTO insight_apply_log (advertiser, action, campaign_id, dry_run, ok, account, before_json, after_json, result_json) VALUES (?,?,?,?,1,?,?,?,?)',
        [adv, action, Number(b.campaign_id || 0) || null, dryRun ? 1 : 0, String(account).slice(0, 120),
          before ? JSON.stringify(before).slice(0, 4000) : null,
          after ? JSON.stringify(after).slice(0, 4000) : null,
          JSON.stringify(result).slice(0, 8000)]);
      res.json({ ok: true, action, dry_run: dryRun, result, audit_id: Number(ins.insertId),
        note: dryRun ? '预览模式：未做任何修改。确认后带 dry_run=false 再执行（每次都会留审计）。'
          : '已执行：本次调整已写入 insight_apply_log 审计' + (action === 'budget_tune' ? '，预算变化明细见 budget_tune_log（工作台 C 区可回看）' : '') + '。' });
    } catch (e) { res.status(500).json({ error: 'Internal server error', message: e.message }); }
  });
  app.get('/api/advertiser/insights/apply/log', ADV, async (req, res) => {
    try {
      const adv = await resolveAdvScope(req);
      if (!adv) return res.status(400).json({ error: 'advertiser 必填（当前无任何广告主计划）' });
      await ensureApplyTable();
      const limit = Math.min(100, Math.max(1, Number(req.query.limit || 30)));
      const [rows] = await pool.query(
        'SELECT id, advertiser, action, campaign_id, dry_run, ok, account, created_at FROM insight_apply_log WHERE advertiser=? ORDER BY id DESC LIMIT ?', [adv, limit]);
      res.json({ ok: true, advertiser: adv, rows: rows || [] });
    } catch (e) { res.status(500).json({ error: 'Internal server error', message: e.message }); }
  });

  // ── ② 垂直增长模板 ───────────────────────────────────────
  app.get('/api/growth-templates', security.requireAuth('admin', 'advertiser', 'publisher'), (req, res) => {
    res.json({ ok: true, templates: growthTemplate.list() });
  });
  app.get('/api/growth-templates/:key', security.requireAuth('admin', 'advertiser', 'publisher'), (req, res) => {
    const t = growthTemplate.get(req.params.key);
    if (!t) return res.status(404).json({ error: 'unknown template' });
    res.json({ ok: true, template: t });
  });
  // 一键应用：为该媒体按模板创建广告位组合（幂等）
  app.post('/api/growth-templates/apply', security.requireAuth('admin', 'publisher'), async (req, res) => {
    const b = req.body || {};
    // 媒体只能给自己应用；管理员可指定 publisher
    const publisher = (req.account && req.account.t === 'publisher')
      ? (req.account.s || req.account.scope) : String(b.publisher || '').trim();
    if (!publisher) return res.status(400).json({ error: 'publisher required' });
    try {
      const r = await growthTemplate.apply({ publisher, template_key: b.template_key || b.template });
      res.json(r);
    } catch (e) { res.status(500).json({ error: 'Internal server error', message: e.message }); }
  });

  // ── ③ 多 Network eCPM 对比（Waterfall vs Bidding 的眼睛）────
  // 数据源 bid_bid_log（每个需求方的真实报价与是否胜出），不是估算。
  app.get('/api/network/ecpm-compare', security.requireAuth('admin', 'publisher', 'advertiser'), async (req, res) => {
    const days = Math.max(1, Math.min(90, Number(req.query.days || 7)));
    try {
      let rows = [];
      try {
        const [r] = await pool.query(
          `SELECT partner, COUNT(*) AS bids, COALESCE(SUM(won),0) AS wins,
                  ROUND(AVG(price_micros)/1e6,4) AS avg_cpm_cny,
                  ROUND(MAX(price_micros)/1e6,4) AS max_cpm_cny,
                  ROUND(COALESCE(SUM(CASE WHEN won THEN price_micros ELSE 0 END),0)/1e6,4) AS spend_cny
             FROM bid_bid_log
            WHERE created_at >= NOW() - INTERVAL ? DAY
            GROUP BY partner ORDER BY avg_cpm_cny DESC`, [days]);
        rows = r || [];
      } catch (e) {
        // 老库可能没有 created_at → 退化为全量聚合（仍可用，只是不带时间过滤）
        const [r] = await pool.query(
          `SELECT partner, COUNT(*) AS bids, COALESCE(SUM(won),0) AS wins,
                  ROUND(AVG(price_micros)/1e6,4) AS avg_cpm_cny,
                  ROUND(MAX(price_micros)/1e6,4) AS max_cpm_cny,
                  ROUND(COALESCE(SUM(CASE WHEN won THEN price_micros ELSE 0 END),0)/1e6,4) AS spend_cny
             FROM bid_bid_log GROUP BY partner ORDER BY avg_cpm_cny DESC`);
        rows = r || [];
      }
      // 填充率 / 延迟：来自 net_bid_request 埋点（发过几次询价、平均响应耗时）。
      // 埋点表未建/为空 → 置 null（不编造）：没有询价埋点就诚实说"暂无"，与 0% 区分开。
      const reqBy = {};
      try {
        const [nr] = await pool.query(
          `SELECT partner, COUNT(*) AS requests, COALESCE(SUM(got_bid),0) AS fills, ROUND(AVG(latency_ms),0) AS avg_latency_ms
             FROM net_bid_request
            WHERE created_at >= NOW() - INTERVAL ? DAY
            GROUP BY partner`, [days]);
        (nr || []).forEach(x => { reqBy[String(x.partner)] = { requests: Number(x.requests) || 0, fills: Number(x.fills) || 0, avg_latency_ms: x.avg_latency_ms == null ? null : Number(x.avg_latency_ms) }; });
      } catch (e) { /* 埋点表未建 → requests 全为 null */ }
      const total = rows.reduce((s, x) => s + Number(x.bids || 0), 0);
      // 熔断可视（P1，2026-10-19）：该 partner 的进程内熔断器当前是否跳闸（跳闸 = 60s 内不再向它询价）
      const bs = (typeof breakerState === 'function') ? (breakerState() || {}) : null;
      const breakerOf = (name) => {
        if (!bs) return null;
        const hit = (m) => (m && typeof m.get === 'function') ? (m.get(String(name)) || null) : null;
        const st = hit(bs.partner) || hit(bs.local);
        if (!st) return { open: false, until_ms: 0, fails: 0 };
        return { open: !!(st.until && st.until > Date.now()), until_ms: Number(st.until) || 0, fails: Number(st.fails) || 0 };
      };
      const data = rows.map(x => {
        const rq = reqBy[String(x.partner)] || null;
        const requests = rq ? rq.requests : null;
        const brk = breakerOf(x.partner);
        return Object.assign({}, x, {
          breaker: brk ? brk.open : null,
          breaker_until_ms: brk ? brk.until_ms : null,
          win_rate: Number(x.bids) ? +((Number(x.wins) / Number(x.bids)) * 100).toFixed(2) : 0,
          bid_share: total ? +((Number(x.bids) / total) * 100).toFixed(2) : 0,
          requests,
          // 填充率/延迟只用埋点表自身口径（fills/requests），恒 ≤100%；埋点未覆盖的周期显示 null，不拿 bid 历史凑数
          fill_rate: (rq && requests > 0) ? +((rq.fills / requests) * 100).toFixed(2) : null,
          avg_latency_ms: rq ? rq.avg_latency_ms : null,
        });
      });
      res.json({
        ok: true, days, rows: data,
        note: data.length ? '' : '暂无多 Network 报价数据（bid_bid_log 为空）：接入外部 Network 或开启并行竞价后这里才有数',
        readme: 'avg_cpm_cny=平均报价(元/千次)；win_rate=胜出率；bid_share=参拍占比；fill_rate=填充率(埋点 got_bid/询价)；avg_latency_ms=平均响应耗时(ms)；breaker=该需求方进程内熔断器是否跳闸（true=60s 内不再询价，持续跳闸说明对方不稳定或超时）。询价次数/填充率/延迟仅覆盖"询价埋点上线至今"的周期（net_bid_request），与 bid_bid_log 的历史报价不完全同窗；用于判断"谁在给高价 / 谁常填充 / 谁响应慢 / 谁被熔断"',
      });
    } catch (e) { res.status(500).json({ error: 'Internal server error', message: e.message }); }
  });

  // ── ④ Auto-bid 出价侧 ────────────────────────────────────
  app.get('/api/auto-bid/config', ADV, async (req, res) => {
    const cid = Number(req.query.campaign_id || 0);
    if (!cid) return res.status(400).json({ error: 'campaign_id required' });
    try { res.json(await autoBid.getConfig(cid)); }
    catch (e) { res.status(500).json({ error: e.message }); }
  });
  app.put('/api/auto-bid/config', ADV, async (req, res) => {
    const cid = Number((req.body && req.body.campaign_id) || req.query.campaign_id || 0);
    if (!cid) return res.status(400).json({ error: 'campaign_id required' });
    try { res.json(await autoBid.setConfig(cid, req.body || {})); }
    catch (e) { res.status(500).json({ error: e.message }); }
  });
  app.post('/api/auto-bid/learn', ADV, async (req, res) => {
    const cid = Number((req.body && req.body.campaign_id) || 0);
    if (!cid) return res.status(400).json({ error: 'campaign_id required' });
    try { res.json(await autoBid.learn(cid, req.body || {})); }
    catch (e) { res.status(500).json({ error: e.message }); }
  });
  app.get('/api/auto-bid/preview', ADV, async (req, res) => {
    const cid = Number(req.query.campaign_id || 0);
    if (!cid) return res.status(400).json({ error: 'campaign_id required' });
    try {
      res.json(await autoBid.preview(cid, {
        hour: req.query.hour != null ? Number(req.query.hour) : null,
        format: req.query.format || '',
        country: req.query.country || '',
        value_tier: req.query.value_tier || '',
      }));
    } catch (e) { res.status(500).json({ error: e.message }); }
  });
  // 价值档调试端点（P2 占位）：给定 country/format 看规则版近似档位与来源，明确 not-for-billing。
  app.get('/api/auto-bid/value-tier', ADV, (req, res) => {
    try {
      const t = autoBid.valueTierFor({
        country: req.query.country || '', format: req.query.format || '', advertiser: req.query.advertiser || '',
      });
      res.json(Object.assign({ ok: true, note: '规则版近似，非 LTV 塔；仅作可学习分段维度，不参与计费/赔付/结算' }, t));
    } catch (e) { res.status(500).json({ error: e.message }); }
  });
  // ── AI 任务完成深度 → 广告转化率 相关性（BP §6.9.2① 模块3）──
  app.get('/api/advertiser/correlation', ADV, async (req, res) => {
    try {
      const adv = await resolveAdvScope(req);
      if (!adv) return res.status(400).json({ error: 'advertiser 必填（当前无任何广告主计划）' });
      res.json(await insights.correlation(adv, req.query.days));
    } catch (e) { res.status(500).json({ error: 'Internal server error', message: e.message }); }
  });

  // ── ⑤ 广告主自助 · 预算自动调优（2026-10-24 闭环补断）────────────────────
  // 断点：budget_tuner 此前只有 admin 路由（/api/admin/budget-tune/*）——"收益→预算"的
  //   无人值守闭环对广告主不可见、不可触发：目标进得去（计划层），优化出不来（广告主侧）。
  // 接法：开广告主自助入口，默认 dry_run 只预览；实跑写 budget_tune_log 审计，
  //   且服务端按令牌作用域强制只调【自己】的计划（body 里传别人的 advertiser 无效）。
  // 与洞察层的配合：growth-insights.html 的建议卡可直接调 dry_run 预览，
  //   "看到建议 → 看到预览 → 确认执行"形成洞察→执行的写回路（执行仍需本人确认）。
  if (budgetTuner) {
    app.post('/api/advertiser/budget-tune/run', ADV, async (req, res) => {
      try {
        const adv = selfAdvOf(req);
        if (!adv) return res.status(403).json({ error: 'advertiser_self_only', hint: '广告主自助端点只认本人作用域；运营请用 /api/admin/budget-tune/*' });
        const b = req.body || {};
        const dryRun = b.dry_run != null ? !!b.dry_run : true;   // 默认预览，安全
        const confirmed = b.confirm === true || String(b.confirm) === '1';
        const onlyCampaigns = Array.isArray(b.campaign_ids) ? b.campaign_ids : null;
        // 只调「预览里勾选过的那几条」：此前确认按钮不带清单，服务端会把全部建议都执行，
        // 客户勾 2 条却改了 5 条 —— 预览与执行不是同一件事。
        if (!dryRun && !confirmed) {
          const preview = await budgetTuner.run({ dryRun: true, advertiser: adv, onlyCampaigns });
          return res.status(409).json({ ok: false, error: 'CONFIRM_REQUIRED', code: 'CONFIRM_REQUIRED',
            preview, hint: '先预览建议，再由本人显式确认（confirm=true）才会修改预算' });
        }
        const r = await budgetTuner.run({ dryRun, confirm: confirmed, advertiser: adv, onlyCampaigns });
        res.json(Object.assign({}, r, {
          note: dryRun ? '预览模式：未修改任何预算。确认后带 dry_run=false + confirm=true 再执行（每次调整都会留审计）。'
            : '已执行：每次调整都记入 budget_tune_log（含 before/after/ROAS/依据），可在「投放监控」回看。',
        }));
      } catch (e) { res.status(500).json({ error: 'Internal server error', message: e.message }); }
    });
    app.get('/api/advertiser/budget-tune/log', ADV, async (req, res) => {
      try {
        const adv = selfAdvOf(req);
        if (!adv) return res.status(403).json({ error: 'advertiser_self_only', hint: '广告主自助端点只认本人作用域；运营请用 /api/admin/budget-tune/*' });
        const limit = Math.min(100, Math.max(1, Number(req.query.limit || 30)));
        const [rows] = await pool.query(
          'SELECT * FROM budget_tune_log WHERE advertiser=? ORDER BY id DESC LIMIT ?', [adv, limit]);
        res.json({ ok: true, advertiser: adv, rows: rows || [] });
      } catch (e) { res.status(500).json({ error: 'Internal server error', message: e.message }); }
    });
  }

  // ── ⑦ Copilot（2026-10-25 五刀·⑤ / M3）──────────────────────────────
  // 读优先 + 反幻觉 + 无写权限：编排见 copilot.js 头注释（R5 护栏先于自动化）。
  // 灰度：先内部（admin）账号可见，广告主白名单走 env COPILOT_ADV_GRAYLIST；
  // status 与 chat 都必须过后端灰度判定——前端隐藏入口 ≠ 后端放行。
  const copilot = require('./copilot');
  app.get('/api/copilot/status', ADV, (req, res) => {
    try { res.json(copilot.status(req)); }
    catch (e) { res.status(500).json({ error: e.message }); }
  });
  app.post('/api/copilot/chat', ADV, async (req, res) => {
    try {
      const st = copilot.status(req);
      if (!st.gray) return res.status(403).json({
        error: 'copilot 灰度中',
        hint: '先对内部账号开放，全面放开前正在验证回答质量（20 问实测：数字可溯源、无数据不编造）' });
      const adv = await resolveAdvScope(req);
      if (!adv) return res.status(400).json({ error: 'advertiser 必填（当前无任何广告主计划）' });
      const message = String((req.body || {}).message || '').trim().slice(0, 500);
      if (!message) return res.status(400).json({ error: 'message required' });
      const r = await copilot.chat({ pool, insights, budgetTuner, autoBid, diagnose }, { req, advertiser: adv, message });
      if (r && r.ok === false) return res.status(429).json(r);
      // T2：agent 对话留痕（谁问了什么、回答来源、提案数）——agent_action_log 由 routes_agent 建表
      try { await pool.query('INSERT INTO agent_action_log (agent,account,action,summary,detail) VALUES (?,?,?,?,?)',
        ['copilot', String(adv).slice(0, 128), 'chat', message.slice(0, 200),
         JSON.stringify({ source: r && r.source, proposals: (r && r.proposals || []).length })]); } catch (e) {}
      res.json(r);
    } catch (e) { res.status(500).json({ error: 'Internal server error', message: e.message }); }
  });

  // ── ⑧ 投放体检 · TCPL 决策树（2026-10-25 对标 ads 技能 meta-decision-system）──
  // 每条在投计划给一个 KILL/KEEP/SCALE/WAIT 判决 + 依据数字 + 深链，算法在 campaign_doctor.js。
  // 纪律：只读不写——判决不直接改配置，扩/止损仍走 budget-tune（阶梯护栏+审计）。
  const CampaignDoctor = require('./campaign_doctor');
  const doctor = new CampaignDoctor(pool);
  app.get('/api/advertiser/campaign-doctor', ADV, async (req, res) => {
    try {
      const adv = await resolveAdvScope(req);
      if (!adv) return res.status(400).json({ error: 'advertiser 必填（当前无任何广告主计划）' });
      res.json(await doctor.run(adv));
    } catch (e) { res.status(500).json({ error: 'Internal server error', message: e.message }); }
  });

  // ── ⑧-B 诊断→一键采纳（R5，需求定义 v1）：判决与执行此前断裂——doctor 只读，客户拿着
  // 结论回计划页手改。现在：服务端【重跑诊断取当前判决】（绝不信任客户端传的动作参数），
  // 只接受白名单判决→确定性动作（预算 +20% / CPM +15% / 暂停），两段式（先 preview 后 confirm），
  // 执行后 security.logAudit 留痕。学习期 gate 已在判决逻辑里（SCALE_READY 限 +20% 小步）。
  app.post('/api/advertiser/campaign-doctor/apply', ADV, async (req, res) => {
    try {
      const adv = await resolveAdvScope(req);
      const cid = Number(req.body && req.body.campaign_id) || 0;
      const confirm = String((req.body && req.body.confirm) || '') === 'yes';
      if (!adv || !cid) return res.status(400).json({ error: 'campaign_id 必填' });
      const [[c]] = await pool.query(
        `SELECT c.id, c.name, c.advertiser, c.budget_micros, c.daily_cap_micros, c.status, c.target_cpm_micros, c.target_roas,
                (SELECT COUNT(*) FROM creatives cr WHERE cr.campaign_id=c.id AND cr.creative_status='approved') AS active_creatives
           FROM adv_campaign c WHERE c.id=?`, [cid]);
      if (!c) return res.status(404).json({ error: 'campaign not found' });
      if (c.advertiser !== adv) return res.status(403).json({ error: '无权操作他人计划' });
      const d = await doctor.diagnose(c);
      if (!d || d.error) return res.status(500).json({ error: (d && d.error) || '诊断失败' });
      const v = String(d.verdict || '');
      const ACTIONS = {
        SCALE_READY: { kind: 'budget_up', pct: 20, label: '预算 +20%（学习期小步扩，每 5 天一档）' },
        SCALE:       { kind: 'budget_up', pct: 20, label: '预算 +20%（单次 ≤+20%，绝不 +30%+）' },
        LOW_DELIVERY:{ kind: 'cpm_up',   pct: 15, label: '目标 CPM +15%（提出价换送达）' },
        KILL:        { kind: 'pause',             label: '暂停计划（结构性差，预算挪给达标计划）' },
        STOP_LOSS:   { kind: 'pause',             label: '暂停计划（ROAS 止损）' },
      };
      const act = ACTIONS[v];
      if (!act) {
        return res.json({ ok: false, verdict: v, advice: d.action || '',
          error: '当前判决「' + v + '」没有可自动执行的动作——' + (d.action || '按建议人工处理') });
      }
      let before = null, after = null, sql = null, params = null;
      if (act.kind === 'budget_up') {
        const b0 = Number(c.budget_micros) || 0;
        const d0 = Number(c.daily_cap_micros) || 0;
        const b1 = Math.max(1, Math.round(b0 * (1 + act.pct / 100)));
        const d1 = d0 > 0 ? Math.min(b1, Math.round(d0 * (1 + act.pct / 100))) : 0;
        before = { budget_cny: +(b0 / 1e6).toFixed(2), daily_cap_cny: d0 ? +(d0 / 1e6).toFixed(2) : null };
        after = { budget_cny: +(b1 / 1e6).toFixed(2), daily_cap_cny: d1 ? +(d1 / 1e6).toFixed(2) : null };
        sql = 'UPDATE adv_campaign SET budget_micros=?, daily_cap_micros=? WHERE id=?';
        params = [b1, d1, cid];
      } else if (act.kind === 'cpm_up') {
        const m0 = Number(c.target_cpm_micros) || 0;
        const m1 = Math.max(1, Math.round(m0 * (1 + act.pct / 100)));
        before = { target_cpm_cny: +(m0 / 1e6).toFixed(2) };
        after = { target_cpm_cny: +(m1 / 1e6).toFixed(2) };
        // bid_value 与 target_* 保持同源（与编辑接口的一致性块同口径），引擎读 target_cpm_micros
        sql = 'UPDATE adv_campaign SET target_cpm_micros=?, bid_value=? WHERE id=?';
        params = [m1, +(m1 / 1e6).toFixed(2), cid];
      } else if (act.kind === 'pause') {
        before = { status: Number(c.status) };
        after = { status: 0 };
        sql = 'UPDATE adv_campaign SET status=0 WHERE id=?';
        params = [cid];
      }
      if (!confirm) {
        return res.json({ ok: true, preview: true, verdict: v, action: act, before, after,
          note: '确认执行请带 confirm=yes 重发；判决以刚重跑的诊断为准' });
      }
      await pool.query(sql, params);
      security.logAudit(req, 'campaign:doctor_apply', 'campaign#' + cid,
        JSON.stringify({ verdict: v, kind: act.kind, before, after, reason: (d.reason || '').slice(0, 200) }));
      res.json({ ok: true, verdict: v, applied: act, before, after,
        note: '已执行并留痕（审计：campaign:doctor_apply）；' + v + ' 判决的后续节奏见诊断建议' });
    } catch (e) { res.status(500).json({ error: 'Internal server error', message: e.message }); }
  });

  // ── ⑨ 实验假设库 · ICE 优先级（2026-10-25 对标 ab-testing 技能 experiment program）──
  // 断点：实验纪律此前只活在前端文案里（别提前停/单变量/结论归档），假设与结论没有落库，
  //   "实验程序"（backlog → ICE 排序 → 跑 → 归档 → 攒打法库）无从谈起。
  // 表：growth_experiment，广告主作用域隔离；ICE 分服务端算（前端传 1-10 三维，防伪造分数）。
  let _expTableReady = false;
  async function ensureExpTable() {
    if (_expTableReady) return;
    await pool.query(`CREATE TABLE IF NOT EXISTS growth_experiment (
      id BIGINT AUTO_INCREMENT PRIMARY KEY,
      advertiser VARCHAR(128) NOT NULL,
      campaign_id INT DEFAULT 0,
      title VARCHAR(190) NOT NULL,
      hypothesis VARCHAR(512) DEFAULT '',
      change_desc VARCHAR(512) DEFAULT '',
      metric_primary VARCHAR(24) DEFAULT 'ecpm',
      min_impr INT DEFAULT 200,
      impact TINYINT DEFAULT 5,
      confidence TINYINT DEFAULT 5,
      ease TINYINT DEFAULT 5,
      ice_score DECIMAL(4,2) DEFAULT 5,
      status VARCHAR(16) DEFAULT 'backlog',
      result VARCHAR(16) DEFAULT '',
      result_note VARCHAR(512) DEFAULT '',
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      decided_at DATETIME NULL,
      INDEX idx_ge_adv (advertiser, status))`);
    _expTableReady = true;
  }
  const EXP_STATUS = ['backlog', 'running', 'done', 'archived'];
  const EXP_RESULT = ['winner', 'loser', 'inconclusive'];
  const EXP_METRICS = ['ecpm', 'ctr', 'cvr', 'roas', 'cpa'];
  function iceScore(i, c, e) { return +(((i + c + e) / 3)).toFixed(2); }
  function clamp10(v, d) { const n = Number(v); return Number.isFinite(n) ? Math.max(1, Math.min(10, Math.round(n))) : d; }

  app.get('/api/advertiser/experiments', ADV, async (req, res) => {
    try {
      const adv = await resolveAdvScope(req);
      if (!adv) return res.status(400).json({ error: 'advertiser 必填（当前无任何广告主计划）' });
      await ensureExpTable();
      const [rows] = await pool.query(
        `SELECT * FROM growth_experiment WHERE advertiser=?
          ORDER BY FIELD(status,'running','backlog','done','archived'), ice_score DESC, id DESC LIMIT 100`, [adv]);
      const list = rows || [];
      res.json({ ok: true, advertiser: adv, rows: list,
        summary: {
          backlog: list.filter(r => r.status === 'backlog').length,
          running: list.filter(r => r.status === 'running').length,
          done: list.filter(r => r.status === 'done').length,
          win_rate: (() => { const d = list.filter(r => r.status === 'done' && r.result); const w = d.filter(r => r.result === 'winner').length; return d.length ? +(w / d.length).toFixed(2) : null; })(),
        },
        hint: 'backlog 建议 ≥20 条排队（技能口径：浅 backlog 会让人随手挑而不是按 ICE 挑）；win rate 20-30% 属正常，过高说明假设太保守' });
    } catch (e) { res.status(500).json({ error: 'Internal server error', message: e.message }); }
  });

  app.post('/api/advertiser/experiments', ADV, async (req, res) => {
    try {
      const adv = await resolveAdvScope(req);
      if (!adv) return res.status(400).json({ error: 'advertiser 必填（当前无任何广告主计划）' });
      await ensureExpTable();
      const b = req.body || {};
      const title = String(b.title || '').trim().slice(0, 190);
      if (!title) return res.status(400).json({ error: 'title 必填（一句话说清要测什么）' });
      const i = clamp10(b.impact, 5), c = clamp10(b.confidence, 5), e2 = clamp10(b.ease, 5);
      const [r] = await pool.query(
        `INSERT INTO growth_experiment
           (advertiser, campaign_id, title, hypothesis, change_desc, metric_primary, min_impr, impact, confidence, ease, ice_score, status)
         VALUES (?,?,?,?,?,?,?,?,?,?,?,'backlog')`,
        [adv, Number(b.campaign_id) || 0, title,
          String(b.hypothesis || '').trim().slice(0, 500),
          String(b.change_desc || '').trim().slice(0, 500),
          EXP_METRICS.includes(b.metric_primary) ? b.metric_primary : 'ecpm',
          Math.max(50, Math.min(10000, Number(b.min_impr) || 200)),
          i, c, e2, iceScore(i, c, e2)]);
      res.json({ ok: true, id: r.insertId, ice_score: iceScore(i, c, e2),
        hint: '假设句式：因为[观察]，我们相信[改动]会使[受众]的[指标]提升，当[指标]达到[X]时成立' });
    } catch (e) { res.status(500).json({ error: 'Internal server error', message: e.message }); }
  });

  app.put('/api/advertiser/experiments/:id', ADV, async (req, res) => {
    try {
      const adv = await resolveAdvScope(req);
      if (!adv) return res.status(400).json({ error: 'advertiser 必填（当前无任何广告主计划）' });
      await ensureExpTable();
      const b = req.body || {};
      const [[row]] = await pool.query('SELECT * FROM growth_experiment WHERE id=? AND advertiser=?', [req.params.id, adv]);
      if (!row) return res.status(404).json({ error: 'experiment not found' });
      const sets = [], vals = [];
      if (b.impact != null || b.confidence != null || b.ease != null) {
        const i = clamp10(b.impact != null ? b.impact : row.impact, row.impact);
        const c = clamp10(b.confidence != null ? b.confidence : row.confidence, row.confidence);
        const e2 = clamp10(b.ease != null ? b.ease : row.ease, row.ease);
        sets.push('impact=?', 'confidence=?', 'ease=?', 'ice_score=?');
        vals.push(i, c, e2, iceScore(i, c, e2));
      }
      if (b.status != null) {
        if (!EXP_STATUS.includes(b.status)) return res.status(400).json({ error: 'bad status', allowed: EXP_STATUS });
        if (b.status === 'running') {
          // 单变量纪律：同一计划同时只允许一条 running——第二条要开跑先归档旧的（409 明说原因）
          const [[dup]] = await pool.query(
            "SELECT id FROM growth_experiment WHERE advertiser=? AND status='running' AND campaign_id=? AND id<>?",
            [adv, Number(row.campaign_id) || 0, row.id]);
          if (dup && (Number(row.campaign_id) || 0) > 0) {
            return res.status(409).json({ error: '该计划已有进行中的实验（#' + dup.id + '）——单变量纪律：一次测一件事，先归档再开新' });
          }
        }
        sets.push('status=?'); vals.push(b.status);
        if (b.status === 'done') { sets.push('decided_at=NOW()'); }
      }
      if (b.result != null) {
        if (!EXP_RESULT.includes(b.result)) return res.status(400).json({ error: 'bad result', allowed: EXP_RESULT });
        sets.push('result=?'); vals.push(b.result);
      }
      if (b.result_note != null) { sets.push('result_note=?'); vals.push(String(b.result_note).trim().slice(0, 500)); }
      if (!sets.length) return res.status(400).json({ error: '无可更新字段' });
      vals.push(row.id, adv);
      await pool.query('UPDATE growth_experiment SET ' + sets.join(',') + ' WHERE id=? AND advertiser=?', vals);
      const [[after]] = await pool.query('SELECT * FROM growth_experiment WHERE id=?', [row.id]);
      res.json({ ok: true, row: after });
    } catch (e) { res.status(500).json({ error: 'Internal server error', message: e.message }); }
  });

  return {
    routes: ['/api/advertiser/insights', '/api/advertiser/insights/apply', '/api/advertiser/insights/apply/log',
      '/api/growth-templates', '/api/growth-templates/:key',
      '/api/growth-templates/apply', '/api/network/ecpm-compare',
      '/api/auto-bid/config', '/api/auto-bid/learn', '/api/auto-bid/preview', '/api/auto-bid/value-tier',
      '/api/publisher/waterfall', '/api/publisher/self-profile', '/api/advertiser/correlation',
      '/api/advertiser/budget-tune/run', '/api/advertiser/budget-tune/log',
      '/api/copilot/status', '/api/copilot/chat',
      '/api/advertiser/campaign-doctor',
      '/api/advertiser/experiments'],
  };
};
