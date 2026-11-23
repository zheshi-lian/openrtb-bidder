/**
 * AI 增长 SOP · 自投工作台（2026-11-05）—— HTTP 路由
 * ---------------------------------------------------------------
 * 上一轮对话把「AI 增长确定性 SOP」定为对外叙事，本路由是其第一次端到端实证：
 * dellai 用自己的广告系统给自己的开发者注册页投流（真实扣费、¥50 日帽）。
 *
 * 边界纪律：
 *  · 编排层，不碰竞价/计费内核：计划创建走既有 POST /api/campaign（前端直调，
 *    合规预检/ownKeyOf/start_date 默认全部复用）；本文件只做状态机与漏斗只读聚合。
 *  · 归因不新建口径（密度轮曝光双计教训）：曝光/花费=bid_win_log(billable=1)、
 *    点击=conv_log(type='click')、注册=accounts.reg_utm_*（reg_attrib first-touch）、
 *    aha(MCP 首次调用)=agent_tool_log.caller（= req.account.u，可与注册账号 join）。
 *  · state 用 TEXT 列存 JSON（不用 JSON 列，规避 safeJson 双重解析坑），自行 parse。
 *
 * 挂载（server.js）：require('./routes_growth_sop')({ app, pool, security });
 */
const llm = require('./llm');

const UTM_SOURCE = 'dellai-sop';
const UTM_MEDIUM = 'self';
const UTM_CAMPAIGN = 'sop_smb';
// AI 引荐正则：与 routes_monitor.js:140 的 AI_REF_RE 保持同一口径（勿另立）
const AI_REF_RE = /chatgpt|openai|perplexity|copilot|gemini\.google|claude\.ai|poe\.com|you\.com/i;

const DEFAULT_CONFIG = {
  target_cpa_cny: 30,      // 单店开通成本阈值：超过即出「建议暂停/提价」
  budget_cny: 50,          // 总预算（元）
  daily_cap_cny: 50,       // 日帽（元）——真实扣费护栏，对齐 MCP 护栏口径
  target_cpm_cny: 15,      // 建议名义价：起量公式口径（≥ 同场老计划 × 1.4）
  cpm_max_cny: 40,         // 提价动作上限（防手滑把 CPM 抬上天）
  // 触点源准入（确定性口径）：utm 源走白名单；ai-referral（referrer 命中 AI 正则）与
  // brand-search（无 utm 且首次落地=引子页）为内置源不占白名单——AI 引用页时不带 utm，
  // 品牌搜索承接（「搜龙虾主机」）也不带链接，这两层靠 reg_ref / reg_landing 识别。
  source_whitelist: ['dellai-sop', 'content', 'interlink'],
};

// LLM 不可用时的启发式兜底文案（受众=SMB 门店主/渠道商，禁邮箱/联系方式；口径对齐引子页②段：
// 信号免费流失 → AI 能看懂能处置 → 卖经营结果不卖录像）
const FALLBACK_VARIANTS = [
  { title: '夜里门店出事，AI 先知道', subtitle: '龙虾主机场景包：告警自动判定 + 取证 + 日报，7 天验收整改闭环。', cta: '预约开通' },
  { title: '收银区脱岗 17 分钟，谁告诉你？', subtitle: '越界/脱岗/烟火告警自动复核，值守 Agent 全天在岗，处置有据可查。', cta: '开通值守' },
  { title: '别再为没人看的录像付费', subtitle: '事件库一条记录 + 30 秒片段，存储成本降一个量级，AI 增值按条分成。', cta: '了解事件库' },
];

module.exports = function register(ctx) {
  const { app, pool, security } = ctx || {};
  if (!app || !pool || !security) throw new Error('[routes_growth_sop] missing ctx: app/pool/security');
  const ROLE_AUTH = security.requireAuth('admin', 'advertiser');
  // 权限矩阵（2026-11-19）：按「演示场景免登录」定调拆分——
  //  · 演示态写（config / creative/gen / bind）：只写 growth_sop_state 演示表或回填已有计划 id，
  //    不直接产生真实资金动作 → 对访客开放（DEMO_WRITE 透传）。素材生成尤其如此：LLM 生成文案变体，
  //    只落 state.variants，不碰账本/资金。
  //  · 真实资金写（action：改真实 adv_campaign 的状态/出价）：仍要求登录（AUTH 对 POST = ROLE_AUTH）。
  //  · 只读 GET（status/funnel/brief）：对访客开放。
  const DEMO_WRITE = (req, res, next) => next();
  const AUTH = (req, res, next) => (req.method === 'GET' ? next() : ROLE_AUTH(req, res, next));
  const wrap = (fn) => async (req, res) => { try { res.json(await fn(req)); } catch (e) { res.status(500).json({ ok: false, error: e.message }); } };

  // ── state（单行表，TEXT 存 JSON 自行 parse，规避 JSON 列双重解析）─────────
  let ready = null;
  function ensureTable() {
    if (!ready) {
      ready = pool.query(`CREATE TABLE IF NOT EXISTS growth_sop_state (
        id INT PRIMARY KEY,
        config TEXT NULL,
        variants TEXT NULL,
        campaign_id INT DEFAULT 0,
        log MEDIUMTEXT NULL,
        updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
      )`).then(() => pool.query('INSERT IGNORE INTO growth_sop_state (id, config) VALUES (1, ?)', [JSON.stringify(DEFAULT_CONFIG)])).catch(e => { ready = null; throw e; });
    }
    return ready;
  }
  function safeParse(s, fallback) {
    try { const v = typeof s === 'string' ? JSON.parse(s) : s; return (v && typeof v === 'object') ? v : fallback; } catch (e) { return fallback; }
  }
  async function loadState() {
    await ensureTable();
    const [[r]] = await pool.query('SELECT * FROM growth_sop_state WHERE id=1');
    return {
      config: Object.assign({}, DEFAULT_CONFIG, safeParse(r && r.config, {})),
      variants: safeParse(r && r.variants, []),
      campaign_id: Number((r && r.campaign_id) || 0),
      log: safeParse(r && r.log, []),
    };
  }
  async function saveState(patch) {
    const cur = await loadState();
    const next = Object.assign({}, cur, patch);
    await pool.query('UPDATE growth_sop_state SET config=?, variants=?, campaign_id=?, log=? WHERE id=1',
      [JSON.stringify(next.config), JSON.stringify(next.variants), next.campaign_id, JSON.stringify((next.log || []).slice(-50))]);
    return next;
  }
  async function appendLog(req, action, detail) {
    const cur = await loadState();
    const entry = { ts: new Date().toISOString(), by: String((req.account && req.account.u) || ''), action, detail: detail || '' };
    return saveState({ log: (cur.log || []).concat([entry]).slice(-50) });
  }

  // ── 漏斗只读聚合（三层归因全用既有单一事实源）─────────────────────────
  // 每层独立 try/catch：表/列缺失（首日无人调用 MCP 等）降级为 0，不让整条漏斗挂掉。
  async function q(sql, args) { try { const [rows] = await pool.query(sql, args); return rows; } catch (e) { return []; } }

  async function computeFunnel(campaignId, days, srcWl) {
    const since = new Date(Date.now() - days * 86400000);
    const sinceStr = since.toISOString().slice(0, 19).replace('T', ' ');
    const wl = Array.isArray(srcWl) && srcWl.length ? srcWl : [UTM_SOURCE];
    const [win] = await q('SELECT COUNT(*) AS n, COALESCE(SUM(CASE WHEN billable=1 AND (is_test=0 OR is_test IS NULL) THEN price_micros ELSE 0 END),0) AS spend FROM bid_win_log WHERE campaign_id=? AND created_at>=?', [campaignId, sinceStr]);
    const [clk] = await q("SELECT COUNT(*) AS n FROM conv_log WHERE campaign_id=? AND type='click' AND created_at>=?", [campaignId, sinceStr]);
    // 触点源三层准入（确定性口径）：
    //  ① utm 源：reg_utm_campaign=sop_smb 且 reg_utm_source ∈ 白名单（自投/内容渠道/互推）
    //  ② AI 引荐：无 utm，但 reg_ref（首次触点 referrer）命中 AI 引擎正则——AI 引用页时不带
    //     utm 参数，只能靠 referrer 识别；正则与 routes_monitor.js 同一口径
    //  ③ 品牌搜索源：无 utm，但首次落地就是引子页（内容里只给品牌词「搜龙虾主机」的承接路径，
    //     track.js 在落地时记 reg_landing）——品牌搜索不需要链接，限流环境下唯一可规模化的承接
    const regsAll = await q("SELECT COALESCE(reg_utm_content,'') AS v, COALESCE(reg_utm_source,'') AS src, COALESCE(reg_ref,'') AS ref, COALESCE(reg_landing,'') AS landing FROM accounts WHERE created_at>=? AND (reg_utm_campaign=? OR reg_utm_source='' OR reg_utm_campaign='')", [sinceStr, UTM_CAMPAIGN]);
    const regs = [];
    const srcAgg = {};
    for (const r of regsAll) {
      let src = null;
      const u = String(r.src || '');
      if (u) src = wl.includes(u) ? u : null;
      else if (AI_REF_RE.test(String(r.ref || ''))) src = 'ai-referral';
      else if (/second-curve\.html/.test(String(r.landing || ''))) src = 'brand-search';
      if (!src) continue;
      regs.push({ v: String(r.v || ''), src, n: 1 });
      srcAgg[src] = (srcAgg[src] || 0) + 1;
    }
    const regTotal = regs.length;
    // aha = 首次告警订阅（curve2 台账真实入库：capability='subscribe'，¥2/路/月按日摊计费）
    const [aha] = await q("SELECT COUNT(*) AS n FROM curve2_device_call WHERE capability='subscribe' AND created_at>=?", [sinceStr]);
    const spendCny = Number(win.spend || 0) / 1e6;
    const impressions = Number(win.n || 0), clicks = Number(clk.n || 0);
    return {
      window_days: days,
      impressions, clicks, registers: regTotal, aha_calls: Number(aha.n || 0),
      spend_cny: Math.round(spendCny * 1000) / 1000,
      ctr: impressions ? Math.round(clicks / impressions * 10000) / 10000 : 0,
      cpa_register_cny: regTotal ? Math.round(spendCny / regTotal * 100) / 100 : null,
      cpa_aha_cny: Number(aha.n || 0) ? Math.round(spendCny / Number(aha.n) * 100) / 100 : null,
      by_variant: regs.map(r => ({ utm_content: r.v || '(空)', registers: Number(r.n || 0) })),
      by_source: Object.keys(srcAgg).map(k => ({ source: k, registers: srcAgg[k] })).sort((a, b) => b.registers - a.registers),
    };
  }

  async function campaignRow(campaignId) {
    if (!campaignId) return null;
    const [c] = await q('SELECT id,name,advertiser,status,review_status,is_test,budget_micros,daily_cap_micros,target_cpm_micros,landing_url FROM adv_campaign WHERE id=? AND COALESCE(deleted,0)=0', [campaignId]);
    return c || null;
  }

  // ── 端点 ─────────────────────────────────────────────────────────────
  app.get('/api/growth-sop/status', AUTH, wrap(async (req) => {
    const st = await loadState();
    const camp = await campaignRow(st.campaign_id);
    const funnel = camp ? await computeFunnel(st.campaign_id, 1, st.config.source_whitelist) : null; // 当日快照，护栏用
    const steps = {
      s1_goal: true,
      s2_creative: (st.variants || []).length > 0,
      s3_launch: !!camp,
      s4_funnel: !!camp && !!funnel,
      s5_learn: !!(camp && funnel && funnel.impressions > 0),
      s6_brief: !!(camp && funnel && funnel.impressions > 0),
    };
    return {
      ok: true, config: st.config, variants: st.variants, campaign: camp, log: st.log, steps,
      guard: camp && funnel ? {
        spend_today_cny: funnel.spend_cny,
        daily_cap_cny: Number(camp.daily_cap_micros || 0) / 1e6,
        cpa_register_cny: funnel.cpa_register_cny,
        review_status: camp.review_status, delivery_status: Number(camp.status) === 1 ? 'on' : 'paused',
      } : null,
    };
  }));

  app.post('/api/growth-sop/config', DEMO_WRITE, wrap(async (req) => {
    const b = req.body || {};
    const st = await loadState();
    const next = Object.assign({}, st.config);
    for (const k of ['target_cpa_cny', 'budget_cny', 'daily_cap_cny', 'target_cpm_cny', 'cpm_max_cny']) {
      if (b[k] != null) { const v = Number(b[k]); if (Number.isFinite(v) && v >= 0) next[k] = v; }
    }
    // 触点源白名单：字符串或字符串数组均可，逐个清洗
    if (b.source_whitelist != null) {
      const arr = Array.isArray(b.source_whitelist) ? b.source_whitelist : String(b.source_whitelist).split(',');
      const clean = arr.map(s => String(s || '').trim()).filter(Boolean).slice(0, 12);
      if (clean.length) next.source_whitelist = clean;
    }
    await saveState({ config: next });
    await appendLog(req, 'config', JSON.stringify(next));
    return { ok: true, config: next };
  }));

  // ② 素材生成：LLM 批量变体（generateAbVariants 内部已带启发式回落），逐条去联系方式
  // 演示态写：只落 state.variants，不碰账本/资金 → 访客可用（用户明确要求此步不登录）
  app.post('/api/growth-sop/creative/gen', DEMO_WRITE, wrap(async (req) => {
    const b = req.body || {};
    const desc = String(b.product_desc || '龙虾主机 · SMB 场景包（第二增长曲线 / 门店 AI 值守）：面向餐饮/零售/工厂/仓储门店主，把摄像头告警从"手机看一眼"升级成 AI 值守服务——告警自动判定、抓图取证、生成日报、整改闭环，按事件与订阅计费，渠道商装设备就分润。推广目标：让门店主预约开通门店包/明厨亮灶包/工厂安全包/仓储值守包。').trim();
    const n = Math.min(5, Math.max(2, Number(b.n || 3)));
    let ideas = [];
    try { ideas = await llm.generateAbVariants(desc, ['native'], n, { app_category: 'tools', goal: 'signup' }); }
    catch (e) { ideas = []; }
    if (!Array.isArray(ideas)) ideas = [];
    // 质量闸门：启发式回落会产出「整段产品描述当标题 + 通用营销话术」的变体，
    // 演示时不能见人。标题过长/话术撞黑名单/复述产品描述的一律丢弃，不足 2 条则整体用兜底文案。
    const generic = /(效率提升|专业高效|快速抢占|千万用户|共同选择|限时|仅限前)/;
    ideas = ideas.filter(v => v && v.title && String(v.title).length <= 40 && !generic.test(String(v.title) + String(v.subtitle || ''))
      && String(v.title).indexOf('dellai（AppLink）') < 0);
    if (ideas.length < 2) ideas = FALLBACK_VARIANTS.slice(0, n);
    const bad = /(mailto:|[\w.+-]+@[\w-]+\.[a-z]{2,})/i;   // 禁邮箱/联系方式进素材（既有纪律）
    const variants = ideas.filter(Boolean).map((v, i) => ({
      id: 'sopv' + (i + 1),
      title: String(v.title || '').slice(0, 60),
      subtitle: String(v.subtitle || v.body || '').slice(0, 120),
      cta: String(v.cta || '免费接入').slice(0, 16),
    })).filter(v => v.title && !bad.test(v.title + v.subtitle + v.cta));
    if (!variants.length) variants = FALLBACK_VARIANTS.slice(0, n).map((v, i) => Object.assign({ id: 'sopv' + (i + 1) }, v));
    await saveState({ variants });
    await appendLog(req, 'creative_gen', variants.length + ' 个变体');
    return { ok: true, variants };
  }));

  // ③ bind：前端用既有 POST /api/campaign 建好真实计划后回填 id（校验存在且未删）
  // 只回填演示态 campaign_id，不改真实计划本身 → 访客可用；真正建计划走 /api/campaign（自身有鉴权）
  app.post('/api/growth-sop/bind', DEMO_WRITE, wrap(async (req) => {
    const cid = Number((req.body || {}).campaign_id) || 0;
    const camp = await campaignRow(cid);
    if (!camp) return { ok: false, error: 'campaign_not_found' };
    await saveState({ campaign_id: cid });
    await appendLog(req, 'bind', 'campaign #' + cid + ' ' + camp.name);
    return { ok: true, campaign: camp };
  }));

  // ⑤ 护栏动作：只允许操作绑定的那一条计划；暂停/恢复/提价，全程审计
  app.post('/api/growth-sop/action', AUTH, wrap(async (req) => {
    const b = req.body || {};
    const st = await loadState();
    if (!st.campaign_id) return { ok: false, error: 'no_bound_campaign' };
    const type = String(b.type || '');
    if (type === 'pause') {
      await pool.query('UPDATE adv_campaign SET status=0 WHERE id=?', [st.campaign_id]);
    } else if (type === 'resume') {
      await pool.query('UPDATE adv_campaign SET status=1 WHERE id=?', [st.campaign_id]);
    } else if (type === 'raise_price') {
      const camp = await campaignRow(st.campaign_id);
      if (!camp) return { ok: false, error: 'campaign_not_found' };
      const next = Math.min(Number(st.config.cpm_max_cny || 40) * 1e6, Math.round(Number(camp.target_cpm_micros || 0) * 1.2) || Number(st.config.target_cpm_cny || 15) * 1e6);
      await pool.query('UPDATE adv_campaign SET target_cpm_micros=? WHERE id=?', [next, st.campaign_id]);
      await appendLog(req, 'raise_price', 'target_cpm → ' + (next / 1e6) + ' CNY');
      return { ok: true, target_cpm_cny: next / 1e6 };
    } else {
      return { ok: false, error: 'unknown_action' };
    }
    await appendLog(req, type, 'campaign #' + st.campaign_id);
    if (security.logAudit) { try { security.logAudit(req, 'growth-sop:' + type, 'adv_campaign', String(st.campaign_id)); } catch (e) {} }
    return { ok: true };
  }));

  // ④/⑥ 漏斗 + 简报（规则化护栏建议，确定性口径）
  app.get('/api/growth-sop/funnel', AUTH, wrap(async (req) => {
    const st = await loadState();
    const days = Math.min(90, Math.max(1, Number(req.query.days) || 7));
    if (!st.campaign_id) return { ok: true, bound: false, hint: '先完成第③步：生成素材并创建计划' };
    return { ok: true, bound: true, campaign_id: st.campaign_id, funnel: await computeFunnel(st.campaign_id, days, st.config.source_whitelist) };
  }));

  app.get('/api/growth-sop/brief', AUTH, wrap(async (req) => {
    const st = await loadState();
    const cfg = st.config;
    const lines = [];
    const push = (level, text, action) => lines.push({ level, text, action: action || null });
    if (!st.campaign_id) {
      push('warn', '尚未绑定计划：完成②③步（生成素材 → 一键建计划）后本简报才开始出数。', 'launch');
    } else {
      const camp = await campaignRow(st.campaign_id);
      const wl = st.config.source_whitelist;
      const today = await computeFunnel(st.campaign_id, 1, wl);
      const week = await computeFunnel(st.campaign_id, 7, wl);
      push('info', '计划 #' + st.campaign_id + '「' + ((camp && camp.name) || '') + '」今日曝光 ' + today.impressions + ' · 花费 ¥' + today.spend_cny + ' / 日帽 ¥' + cfg.daily_cap_cny);
      if ((today.by_source || []).length) {
        push('info', '触点源：' + today.by_source.map(s => s.source + ' ' + s.registers + ' 店').join(' · ') + '（utm 白名单：' + wl.join('/') + '；ai-referral=referrer 识别 / brand-search=引子页落地识别）');
      } else {
        push('info', '触点源：自投只是源之一——utm 白名单 ' + wl.join('/') + '；AI 引荐靠 referrer 识别；「搜龙虾主机」品牌搜索靠引子页落地识别');
      }
      if (camp && camp.review_status !== 'approved') push('warn', '素材审核状态=' + camp.review_status + '：审核通过前不参拍，请到计划列表完成审核。', null);
      if (camp && Number(camp.status) !== 1) push('warn', '计划处于暂停状态。', 'resume');
      if (camp && Number(camp.is_test) === 1) push('warn', '该计划 is_test=1（合成流量不计费），不是真实扣费口径，请检查创建参数。', null);
      if (today.impressions > 0) {
        if (today.registers > 0) {
          push('info', '今日门店开通 ' + today.registers + ' · 单店成本 ¥' + today.cpa_register_cny + (today.aha_calls ? ' · 首次订阅 ' + today.aha_calls + ' 路（¥2/路/月按日摊入台账）' : '（尚无告警订阅，aha 未点亮——门店包价值主张还没被兑现）'));
        } else if (today.clicks > 500) {
          push('warn', '点击很多但 0 门店开通：检查引子页转化路径与 utm 传递。', null);
        } else if (today.impressions > 500 && today.registers === 0) {
          push('warn', '曝光足量但 0 门店开通：建议提名义价（×1.4 起量公式）或换场景包素材变体。', 'raise_price');
        }
        if (today.registers > 0 && today.cpa_register_cny > cfg.target_cpa_cny) {
          push('warn', '单店开通成本 ¥' + today.cpa_register_cny + ' 超过目标 ¥' + cfg.target_cpa_cny + '：建议暂停观察或降出价。', 'pause');
        }
        if (today.impressions > 500 && today.ctr < 0.005) {
          push('warn', 'CTR ' + (today.ctr * 100).toFixed(2) + '% 低于 0.5% 基线：建议换素材变体（回到②步重新生成）。', 'regen');
        }
        const best = (today.by_variant || []).slice().sort((a, b2) => b2.registers - a.registers)[0];
        if (best && best.registers > 0 && (today.by_variant || []).length > 1) {
          push('info', '变体归因：最优 = ' + best.utm_content + '（' + best.registers + ' 门店），建议预算向其倾斜。');
        }
      } else {
        push('info', '今日尚无曝光：计划刚建或竞价未胜出，属冷启动，观察 24h 再动。');
      }
      if (week.registers > 0) push('info', '近 7 天累计：曝光 ' + week.impressions + ' · 门店开通 ' + week.registers + ' · 订阅 ' + week.aha_calls + ' 路 · 花费 ¥' + week.spend_cny);
    }
    return { ok: true, lines };
  }));
};
