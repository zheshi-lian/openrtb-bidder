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
 * 挂载（server.js）：require('./routes_growth_sop')({ app, pool, security, osintRadar });
 *
 * 2026-12-06 追加「自动驾驶演示」（POST /api/growth-sop/run）：一键顺序跑
 *   抓取（tier0 政府公开源）→ 筛选（商机）→ 拜访清单，每个节点写一行 growth_sop_run 可查。
 *   定位是「给访客的即时体验」，证明平台具备自动驾驶能力，**不是常驻定时任务**：
 *   没有 setInterval、不外发通知、不碰资金与审批（外呼与审批仍由人做）。
 *   抓取复用 osint_radar 的合规闸门（robots 预检 / 频率闸门 / PII 当场丢弃 / osint_fetch_log 留痕）。
 *   地域口径：清单「地域」列分级展示——能落到城市的写城市（城市数只数这一档），只写到省的标「省」（province_only），不冒充城市。
 *   表增长：每次跑批后 pruneRuns() 只留最近 RUN_KEEP(20) 次跑批，访客连点不会把表撑大。
 */
const llm = require('./llm');
const crypto = require('crypto');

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
  // 权限矩阵（演示页口径）——
  //  · 演示态写（config / creative/gen / bind）：只写 growth_sop_state 演示表或回填已有计划 id，
  //    不直接产生真实资金动作 → 对访客开放。素材生成尤其如此：LLM 生成文案变体，
  //    只落 state.variants，不碰账本/资金。
  //  · 只读 GET（status/funnel/brief）：演示页直接展示真实口径 → 对访客开放。
  //  · 真实资金写（action：改真实 adv_campaign 的状态/出价）：仍要求登录（ROLE_AUTH）。
  // 前两类共用一个显式标记：security.allowPublic（语义是“有意公开”，不是漏挂鉴权）。
  const PUBLIC = security.allowPublic;
  // 自动驾驶演示用：tier0 抓取与商机筛选由 osint_radar 提供（未挂载时演示降级为 skipped，不报错）
  const OS = ctx.osintRadar || null;
  // 地域口径：osint_signal.city 可能是「省份级」值（公告只写到省，抓取时按标题回落到省）。
  // 演示清单不能把省当城市报，所以用与抓取同源的词典分级：
  //   city     = 能落到具体城市（清单的「城市」计数只数这一档）
  //   province = 只写到省/自治区（地域列显式标「省」，不冒充城市）
  //   unknown  = 都算不出的不进清单
  const SRC_DICT = (OS && OS.osintSources) || {};
  // 闸门实现挂在 osint_sources 模块上（osint_radar 只在顶层透出 fetchReal），这里取同一份真源
  const GEO_API = (OS && OS.osintSources) || null;
  const CITY_LIST = Array.isArray(SRC_DICT.CITIES) ? SRC_DICT.CITIES : [];
  const PROVINCE_LIST = Array.isArray(SRC_DICT.PROVINCES) ? SRC_DICT.PROVINCES : [];
  const PROVINCE_SET = new Set(PROVINCE_LIST);
  const CITY_SET = new Set(CITY_LIST);
  // 2026-12-07 补全地级行政区之后，城市/省份判定口径不变：先城市、后省份；
  // 「省本级」不进城市计数，展示为「省本级（所在市）」——省本级机关不是市级商机。
  const MUNICIPAL = ['北京', '上海', '天津', '重庆'];
  const barePlace = (s) => {
    let t = String(s || '').replace(/\s+/g, '');
    for (let i = 0; i < 2; i++) {
      const next = t.replace(/(特别行政区|自治区|自治州|自治县|地区|盟|省|市|县|区)$/, '').replace(/[\u4e00-\u9fa5]{1,4}族$/, '');
      if (next === t) break;
      t = next;
    }
    return t;
  };
  function geoOf(row) {
    const s = String((row && row.city) || '');
    if (!CITY_LIST.length) return s ? { level: 'city', value: s } : { level: 'unknown', value: '' };
    if (CITY_SET.has(s)) return { level: 'city', value: s };
    if (PROVINCE_SET.has(s)) return { level: 'province', value: s };
    const t = String((row && row.title) || '');
    for (const c of CITY_LIST) if (t.includes(c)) return { level: 'city', value: c };
    for (const p of PROVINCE_LIST) if (t.includes(p)) return { level: 'province', value: p };
    return { level: 'unknown', value: '' };
  }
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

  // ── 自动驾驶演示：一键跑完整条链（即时执行，无定时器）──────────────────
  // 定位：给访客的「即时体验」，证明平台具备自动驾驶能力——不是真的挂自动任务。
  // 边界：只读外网公开源（tier0）+ 只写本表 run 记录；不碰资金、不碰审批、不外发通知。
  // 可查性：每个节点执行写一行 growth_sop_run（节点 / 入参摘要 / 结果计数 / 耗时 / 失败原因），
  // 访客能自己核对「这一步真跑了、跑了多久、为什么没出数」。
  const AUTO_NODES = [
    { key: 'fetch', label: '抓取', desc: '只接 tier0 政府公开源；robots 预检 + 频率闸门 + 命中个人信息当场丢弃' },
    { key: 'filter', label: '筛选', desc: '真实信号（demo=0）· 30 天内 · 命中商机关键词 · 紧迫度 high/mid · 公告阶段=采购中 · 已知城市' },
    { key: 'geo', label: '地域补全', desc: '清单前 5 条（只到省/省本级）抓详情页，只取「行政区域 / 采购单位地址」推导城市；正文与联系人一律不落库' },
    { key: 'brief', label: '拜访清单', desc: '按地域聚合，每条给出「为什么值得打」与建议动作，附原文链接' },
  ];
  const RUN_MIN_GAP_MS = 15000;   // 同一实例最小间隔：抓取要真访问政府站，按频率闸门口径约束
  const RUN_KEEP = 20;            // 只保留最近 20 次跑批（每次 4 行）：访客随便点也不会无限增长
  let lastRunAt = 0;
  let runReady = null;
  function ensureRunTable() {
    if (!runReady) {
      runReady = pool.query(`CREATE TABLE IF NOT EXISTS growth_sop_run (
        id BIGINT AUTO_INCREMENT PRIMARY KEY,
        run_id VARCHAR(32) NOT NULL,
        node VARCHAR(24) NOT NULL,
        status VARCHAR(16) NOT NULL,
        input VARCHAR(255) NOT NULL DEFAULT '',
        result_count INT NOT NULL DEFAULT 0,
        detail MEDIUMTEXT NULL,
        error VARCHAR(255) NOT NULL DEFAULT '',
        elapsed_ms INT NOT NULL DEFAULT 0,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        KEY idx_growth_sop_run (run_id),
        KEY idx_growth_sop_run_created (created_at)
      )`).catch(e => { runReady = null; throw e; });
    }
    return runReady;
  }
  async function logNode(runId, node, status, input, count, detail, error, ms) {
    try {
      await ensureRunTable();
      await pool.query('INSERT INTO growth_sop_run (run_id,node,status,input,result_count,detail,error,elapsed_ms) VALUES (?,?,?,?,?,?,?,?)',
        [runId, node, status, String(input || '').slice(0, 255), Number(count) || 0,
          detail ? JSON.stringify(detail).slice(0, 60000) : null, String(error || '').slice(0, 255),
          Math.max(0, Math.round(Number(ms) || 0))]);
    } catch (e) { /* 记录失败不阻断演示：链条能跑比记录完备优先 */ }
  }
  // 清理：按跑批（run_id）为单位只留最近 keep 次，同一次的三行不拆散。
  // 抓取/筛选/清单三行是同一批的可核对证据，缺一行就无法对齐。
  async function pruneRuns(keep) {
    try {
      await ensureRunTable();
      const keepN = Math.max(1, Math.min(200, Number(keep) || RUN_KEEP));
      // 取「保留期内最老一批」的首行 id 作水位线，比它早的整批删除
      // （OFFSET 用 keepN-1：从最新一批数到第 keepN 批，恰好是仍要保留的最老一批）
      const rows = await q('SELECT MIN(id) AS first_id FROM growth_sop_run GROUP BY run_id ORDER BY first_id DESC LIMIT 1 OFFSET ?', [Math.max(0, keepN - 1)]);
      const cutoff = rows && rows[0] ? Number(rows[0].first_id) || 0 : 0;
      if (cutoff > 0) await pool.query('DELETE FROM growth_sop_run WHERE id < ?', [cutoff]);
      return keepN;
    } catch (e) { return 0; }   // 清理失败不阻断演示
  }

  // ① 抓取：只枚举 tier0_open 且 status=live 的源。tier1/2 需要合同/白名单，演示不碰。
  async function nodeFetch(runId) {
    const t0 = Date.now();
    const input = 'tier0_open · status=live · limit=40/源';
    const skip = async (reason) => {
      const r = { node: 'fetch', status: 'skipped', result_count: 0, added: 0, sources: [], error: reason,
        elapsed_ms: Date.now() - t0 };
      await logNode(runId, 'fetch', 'skipped', input, 0, r, reason, r.elapsed_ms);
      return r;
    };
    if (!OS || typeof OS.fetchReal !== 'function') return skip('osint_unavailable');
    const srcs = (Array.isArray(OS.REAL_SOURCES) ? OS.REAL_SOURCES : [])
      .filter(s => s && s.tier === 'tier0_open' && s.status === 'live');
    if (!srcs.length) return skip('no_tier0_source');
    let accepted = 0, okCount = 0;
    const per = [];
    for (const s of srcs) {
      let r = { ok: false, reason: 'EXCEPTION' };
      try { r = (await OS.fetchReal(s.id, { limit: 40 })) || r; }
      catch (e) { r = { ok: false, reason: String((e && e.message) || 'EXCEPTION').slice(0, 60) }; }
      const n = Number(r.accepted || 0);
      accepted += n;
      if (r.ok) okCount++;
      per.push({ id: s.id, name: s.name, ok: !!r.ok, fetched: Number(r.fetched || 0), accepted: n,
        reason: String(r.reason || '').slice(0, 60) });
    }
    // 两个 ccgp 源同 host，第二个必然被 同 host ≥10s 闸门挡住——这不是失败，是闸门在生效。
    // 单独计数并写明原因：演示时这比「多抓了 20 条」更能证明合规。
    const gated = per.filter(p => !p.ok && /RATE_|robots/i.test(String(p.reason || ''))).length;
    // 口径：result_count = 真正抓回来的条数（抓到），added = 其中新入库条数。
    // 已入库的公告会被去重，只显示「新增 0」会让人误以为没抓到东西。
    const fetchedTotal = per.reduce((s, p) => s + (Number(p.fetched) || 0), 0);
    const status = okCount ? 'ok' : 'failed';
    const error = okCount ? '' : String((per[0] && per[0].reason) || 'ALL_SOURCES_FAILED').slice(0, 120);
    const note = gated ? (gated + ' 个源被频率/robots 闸门拦住本轮跳过（同 host ≥10s）——闸门照常生效') : '';
    const out = { node: 'fetch', status, result_count: fetchedTotal || accepted, added: accepted,
      fetched_total: fetchedTotal, sources: per, gated, note, error };
    out.elapsed_ms = Date.now() - t0;
    await logNode(runId, 'fetch', status, input, out.result_count, out, error, out.elapsed_ms);
    return out;
  }

  // 公告阶段：ccgp 站点按公告类型分目录（/cggg/dfgg/zbgg/…），目录段就是发布方自己给的标签。
  // 库里 380 条信号全部带目录段，所以只读目录段，不猜标题；读不出段就记「未识别」，不进清单。
  const SEG_STAGE = { gkzb: 'pre', jzxcs: 'pre', jzxtpgg: 'pre', xjgg: 'pre', zbgg: 'award', cjgg: 'award',
    gzgg: 'change', fblbgg: 'closed', dylygg: 'single', qtgg: 'other' };
  const SEG_METHOD = { gkzb: '公开招标', jzxcs: '竞争性磋商', jzxtpgg: '竞争性谈判', xjgg: '询价', dylygg: '单一来源' };
  const STAGE_LABEL = { pre: '采购中', single: '单一来源', award: '已定标', change: '更正',
    closed: '已终止', other: '其他', unknown: '未识别', no_geo: '地域不可解析' };
  function stageOf(url) {
    const seg = (String(url || '').match(/\/cggg\/[a-z]+\/([a-z]+)\//) || [])[1];
    return { stage: SEG_STAGE[seg] || 'unknown', method: SEG_METHOD[seg] || '' };
  }
  // 排除文案：两类分开计数、分开写（阶段不合 ≠ 地域不可解析）。
  // 抽成函数，好用构造计数直接核对文案，不用等真实数据凑巧出现。
  function excludeNote(stageDropped, noGeo, dropped) {
    const bits = Object.keys(dropped || {}).filter(k => k !== 'no_geo' && dropped[k])
      .sort((a, b) => dropped[b] - dropped[a]).map(k => (STAGE_LABEL[k] || k) + ' ' + dropped[k]);
    const parts = [];
    if (stageDropped) parts.push('已排除 ' + stageDropped + ' 条非采购中公告（' + bits.join(' · ') + '）——阶段取自公告目录，不靠标题猜');
    if (noGeo) parts.push('另有 ' + noGeo + ' 条采购中公告地域不可解析，未进清单');
    return parts.join('；');
  }
  // ② 筛选：口径写在 SQL 里，页面上同一句话对外说——确定性、可质疑。
  // LIMIT 放宽到 200：阶段过滤在下面按目录段做，取 60 条可能被已定标的公告占满。
  const FILTER_SQL = `SELECT id, city, industry, title, url, published_at, urgency, opportunity, suggested_action, confidence
    FROM osint_signal
    WHERE demo=0 AND COALESCE(opportunity,'')<>'' AND urgency IN ('high','mid')
      AND COALESCE(city,'')<>'' AND published_at >= DATE_SUB(CURDATE(), INTERVAL 30 DAY)
    ORDER BY FIELD(urgency,'high','mid'), published_at DESC
    LIMIT 200`;
  async function nodeFilter(runId) {
    const t0 = Date.now();
    const input = 'demo=0 · 近 30 天 · 命中商机关键词 · urgency high/mid · 公告阶段=采购中 · 地域可解析（仅到省的标注省份）';
    let rows = [];
    try { const [r] = await pool.query(FILTER_SQL); rows = r || []; }
    catch (e) {
      const error = String((e && e.message) || 'QUERY_FAILED').slice(0, 120);
      const out = { node: 'filter', status: 'failed', result_count: 0, error, rows: [], elapsed_ms: Date.now() - t0 };
      await logNode(runId, 'filter', 'failed', input, 0, { node: 'filter', error }, error, out.elapsed_ms);
      return out;
    }
    // 阶段口径：只留「采购中」。已定标 / 更正 / 已终止 / 单一来源都不进今日外呼清单，
    // 但逐类计数写进 note，让人看得见平台在挡什么（数字可核对，不是嘴上说筛过）。
    // 地域口径落地：城市级写 city，省份级写 region 并计数，两者都不丢（公告确实是真的）。
    const kept = [], dropped = {};
    const drop = (k) => { dropped[k] = (dropped[k] || 0) + 1; };
    rows.forEach(r => {
      const s = stageOf(r.url);
      if (s.stage !== 'pre') return drop(s.stage);
      const g = geoOf(r);
      if (g.level === 'unknown') return drop('no_geo');
      kept.push(Object.assign({}, r, {
        city: g.level === 'city' ? g.value : '',
        region: g.level === 'province' ? g.value : '',
        label: g.level === 'city' ? g.value : (g.value + '（省）'),
        stage: s.stage, stage_label: STAGE_LABEL[s.stage], method: s.method,
      }));
    });
    const noGeo = dropped.no_geo || 0;
    // 只累加非 no_geo 的键：将来新增别的丢弃原因也不会被算成阶段排除。
    const stageDropped = Object.keys(dropped).reduce((s, k) => (k === 'no_geo' ? s : s + dropped[k]), 0);
    const stageNote = excludeNote(stageDropped, noGeo, dropped);
    const provinceOnly = kept.filter(r => !r.city).length;
    const byCity = {}, byIndustry = {};
    kept.forEach(r => {
      if (r.city) byCity[r.city] = (byCity[r.city] || 0) + 1;
      byIndustry[r.industry] = (byIndustry[r.industry] || 0) + 1;
    });
    const out = {
      node: 'filter', status: 'ok', result_count: kept.length, rows: kept,
      city_count: kept.length - provinceOnly, province_only: provinceOnly,
      by_city: Object.keys(byCity).map(k => ({ city: k, n: byCity[k] })).sort((a, b) => b.n - a.n).slice(0, 8),
      by_industry: Object.keys(byIndustry).map(k => ({ industry: k, n: byIndustry[k] })).sort((a, b) => b.n - a.n),
      excluded: dropped, excluded_stage: stageDropped, excluded_geo: noGeo, note: stageNote,
    };
    out.elapsed_ms = Date.now() - t0;
    const logged = Object.assign({}, out); delete logged.rows;
    await logNode(runId, 'filter', 'ok', input, kept.length, logged, '', out.elapsed_ms);
    return out;
  }

  // ④ 地域补全：列表页只有标题，标题里通常没有城市（实测同批公告命中率 0），
  // 但详情页的「行政区域 / 采购单位地址」能落到地级市（实测 10/11）。
  // 合规：只对清单里「只到省/省本级」的前 GEO_TOP_N 条抓详情（已有城市的行不占名额），
  // 走同一条闸门（robots 预检 + 同 host ≥10s + 日配额）；
  // 正文与联系人/电话绝不落库，只在内存里读两个地域字段，命中地级市白名单才写 city。
  const GEO_TOP_N = 5;
  const GEO_SOURCE_ID = 'geo_enrich';
  const sleep = (ms) => new Promise(r => setTimeout(r, ms));
  let geoReady = null;
  function ensureGeoTable() {
    if (!geoReady) {
      geoReady = pool.query(`CREATE TABLE IF NOT EXISTS osint_geo_cache (
        url_hash CHAR(40) PRIMARY KEY,
        url VARCHAR(512) NOT NULL DEFAULT '',
        scope VARCHAR(16) NOT NULL DEFAULT '',
        city VARCHAR(32) NOT NULL DEFAULT '',
        region VARCHAR(32) NOT NULL DEFAULT '',
        label VARCHAR(64) NOT NULL DEFAULT '',
        source VARCHAR(24) NOT NULL DEFAULT '',
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
      )`).catch(e => { geoReady = null; throw e; });
    }
    return geoReady;
  }
  // 从地址推导地级市：先去掉省级前缀（避免「吉林省吉林市」把省名当吉林市），
  // 再取最早出现的地级市名；只认「城市名 + 行政区后缀」或行首，降低把路名当城市。
  function cityFromAddress(addr) {
    const a = String(addr || '');
    if (!a) return '';
    for (const m of MUNICIPAL) if (a.indexOf(m) >= 0) return m + '市';
    let prov = '', rest = a;
    for (const p of PROVINCE_LIST) {
      const i = a.indexOf(p);
      if (i >= 0 && p.length > prov.length) { prov = p; rest = a.slice(i + p.length); }
    }
    let best = '', bestAt = -1;
    for (const c of CITY_LIST) {
      const i = rest.indexOf(c);
      if (i < 0) continue;
      if (bestAt < 0 || i < bestAt || (i === bestAt && c.length > best.length)) { best = c; bestAt = i; }
    }
    if (!best) return '';
    const tail = rest.slice(bestAt + best.length);
    if (/^市/.test(tail)) return best + '市';
    if (bestAt === 0 || /^(地区|盟|自治州)/.test(tail)) return best + '市';
    return '';
  }
  // 详情页地域字段：ccgp 详情页是单引号 class='title' 的表格
  function htmlField(html, label) {
    const re = new RegExp("<td[^>]*class=['\"]title['\"][^>]*>\\s*" + label + "\\s*</td>\\s*<td[^>]*>([\\s\\S]*?)</td>", 'i');
    const m = re.exec(String(html || ''));
    return m ? m[1].replace(/<[^>]*>/g, '').replace(/&nbsp;/g, ' ').replace(/\s+/g, ' ').trim() : '';
  }
  // 口径：
  //  · 行政区域是直辖市     → 城市级
  //  · 行政区域是省/自治区   → 「省本级」：省属单位不是市级商机，展示为「省本级（所在市）」，不进城市数
  //  · 行政区域是地级市     → 城市级
  //  · 行政区域是区/县       → 用采购单位地址上推到地级市
  function resolveGeo(admin, addr) {
    const adminBare = barePlace(admin);
    const addrRaw = cityFromAddress(addr);
    if (MUNICIPAL.includes(adminBare)) return { scope: 'city', city: adminBare, region: '', label: adminBare };
    if (PROVINCE_SET.has(adminBare)) {
      return { scope: 'province_level', city: '', region: adminBare,
        label: addrRaw ? ('省本级（' + addrRaw + '）') : '省本级' };
    }
    if (CITY_SET.has(adminBare)) return { scope: 'city', city: adminBare, region: '', label: adminBare };
    const addrBare = barePlace(addrRaw);
    if (addrBare && CITY_SET.has(addrBare)) return { scope: 'city', city: addrBare, region: '', label: addrBare };
    return null;
  }
  // 单条详情抓取：先 robots 再闸门；撞到最小间隔就等（不绕过），其它拦截直接放弃
  async function fetchDetailGeo(url) {
    let host = '';
    try { host = new URL(url).host; } catch (e) { return { ok: false, reason: 'BAD_URL' }; }
    let rb = { allow: true };
    try { if (GEO_API && typeof GEO_API.robotsCheck === 'function') rb = await GEO_API.robotsCheck(url); } catch (e) {}
    if (rb && rb.allow === false) return { ok: false, reason: rb.reason || 'ROBOTS_DISALLOW' };
    let gate = GEO_API.rateGate(host, GEO_SOURCE_ID);
    if (!gate.allow && gate.reason === 'RATE_MIN_INTERVAL') {
      await sleep(Math.min(Number(gate.wait_ms || 0) + 500, 12500));
      gate = GEO_API.rateGate(host, GEO_SOURCE_ID);
    }
    if (!gate.allow) return { ok: false, reason: gate.reason };
    let r;
    try { r = await GEO_API.httpGet(url, 20000); } catch (e) { return { ok: false, reason: 'EXCEPTION' }; }
    if (!r || !r.ok) return { ok: false, reason: (r && (r.blocked || ('HTTP_' + r.status))) || 'FETCH_FAILED' };
    return { ok: true, geo: resolveGeo(htmlField(r.body, '行政区域'), htmlField(r.body, '采购单位地址')) };
  }
  // onProgress（可选）：每处理完 1 条就回调一次，供后台任务向前端逐条回填地域
  async function nodeGeo(runId, rows, onProgress) {
    const t0 = Date.now();
    // 只挑城市为空的行（即只写到省/省本级），按清单顺序取前 GEO_TOP_N 条：
    // 5 次抓取名额全部花在「可能提升市级占比」的公告上，不被已有城市的行占掉。
    const list = (rows || []).filter(r => r && !r.city).slice(0, GEO_TOP_N);
    const input = '只到省/省本级公告前 ' + list.length + ' 条 · 详情页只取「行政区域/采购单位地址」';
    const out = { node: 'geo', status: 'skipped', result_count: 0, fetched: 0, cached: 0, failed: 0, items: [] };
    if (!GEO_API || typeof GEO_API.httpGet !== 'function' || typeof GEO_API.rateGate !== 'function') {
      out.error = 'osint_unavailable';
      out.elapsed_ms = Date.now() - t0;
      await logNode(runId, 'geo', 'skipped', input, 0, out, out.error, out.elapsed_ms);
      return out;
    }
    try { await ensureGeoTable(); } catch (e) { /* 缓存表不可用就每次都抓，不阻断演示 */ }
    const one = async (r) => {
      if (r.city) return null;                    // 双保险：已有城市不做无谓抓取
      const url = String(r.url || '');
      if (!/^https?:\/\//i.test(url)) return null;
      const hash = crypto.createHash('sha1').update(url).digest('hex');
      let g = null, fromCache = false;
      try {
        const hit = await q('SELECT scope,city,region,label FROM osint_geo_cache WHERE url_hash=? LIMIT 1', [hash]);
        if (hit && hit[0]) { g = hit[0]; fromCache = true; out.cached++; }
      } catch (e) {}
      if (!g) {
        const d = await fetchDetailGeo(url);
        if (!d.ok) {
          out.failed++;
          out.error = String(d.reason || 'FETCH_FAILED').slice(0, 60);
          return null;
        }
        out.fetched++;
        g = d.geo;
        if (!g) { out.failed++; return null; }
        try {
          await pool.query('INSERT INTO osint_geo_cache (url_hash,url,scope,city,region,label,source) VALUES (?,?,?,?,?,?,?) ON DUPLICATE KEY UPDATE created_at=CURRENT_TIMESTAMP',
            [hash, url.slice(0, 500), g.scope, g.city, g.region, g.label, 'ccgp_detail']);
        } catch (e) {}
      }
      if (!g || !g.scope || g.scope === 'unknown') { out.failed++; return null; }
      r.city = g.city || '';
      r.region = g.region || '';
      r.label = g.label || (r.city || (r.region ? r.region + '（省）' : ''));
      const item = { url, city: r.city, region: r.region, label: r.label,
        title: String(r.title || '').slice(0, 50), from_cache: fromCache };
      out.items.push(item);
      return item;
    };
    let processed = 0;
    for (const r of list) {
      const item = await one(r);
      processed++;
      if (typeof onProgress === 'function') {
        try { onProgress({ done: processed, total: list.length, item,
          fetched: out.fetched, cached: out.cached, failed: out.failed }); } catch (e) {}
      }
    }
    out.result_count = out.items.length;          // 本节点实际补全的条目，不是清单里的城市总数
    const settled = out.fetched + out.cached;
    out.status = settled ? 'ok' : 'skipped';
    if (!settled && !out.error) out.error = 'NO_DETAIL_FETCHED';
    out.elapsed_ms = Date.now() - t0;
    await logNode(runId, 'geo', out.status, input, out.result_count, out, out.error || '', out.elapsed_ms);
    return out;
  }

  // ③ 拜访清单：只给「公开信号 → 商机」，不出联系方式，外呼仍由人做。
  // mysql2 把 DATE 列返回成 JS Date（String() 会得到 "Fri Nov 20"），统一落成 YYYY-MM-DD。
  const fmtDay = (v) => {
    if (!v) return '';
    if (v instanceof Date) return isNaN(v.getTime()) ? '' : v.toISOString().slice(0, 10);
    return String(v).slice(0, 10);
  };
  // 商机打分：只用行上已有的字段，公式写死、满分 100，每项加分都回传（rank_why）。
  // 排名不是黑盒：换个口径改这里，数字会跟着变，能被人对着核。
  // 阶段也计分（采购中 +10）：清单本来就只收采购中，留着这一项是为了将来放进别的阶段时不混排到前面。
  function scoreOf(r) {
    const bits = [];
    const add = (label, v) => { if (v) bits.push(label + ' +' + v); return v || 0; };
    let s = 0;
    s += add(r.urgency === 'high' ? '紧迫度高' : '紧迫度中', r.urgency === 'high' ? 40 : (r.urgency === 'mid' ? 20 : 0));
    const conf = Number(r.confidence);
    if (Number.isFinite(conf) && conf > 0) {
      const pts = Math.round(Math.min(1, Math.max(0, conf)) * 20);
      s += add('置信度 ' + Math.min(1, Math.max(0, conf)).toFixed(2), pts);
    }
    s += add('阶段' + (STAGE_LABEL[r.stage] || '未识别'), r.stage === 'pre' ? 10 : 0);
    s += add(r.city ? '城市级地域' : '省份级地域', r.city ? 10 : (r.region ? 6 : 0));
    const day = fmtDay(r.published_at);
    const t = day ? Date.parse(day + 'T00:00:00Z') : NaN;
    const days = Number.isFinite(t) ? Math.floor((Date.now() - t) / 86400000) : 99;
    s += add(days <= 3 ? '近 3 天发布' : days <= 7 ? '近 7 天发布' : days <= 14 ? '近 14 天发布' : '30 天内发布',
      days <= 3 ? 20 : days <= 7 ? 14 : days <= 14 ? 8 : 4);
    return { score: s, rank_why: bits.join(' · ') };
  }
  // 纯函数部分：只根据筛选结果拼清单，不写库——首屏要立刻出单，跟落库解耦
  function buildBrief(rows) {
    const scored = (rows || []).map(r => Object.assign({
      city: r.city || '', region: r.region || '', label: r.label || r.city || (r.region ? r.region + '（省）' : ''), industry: r.industry,
      stage: r.stage || '', stage_label: r.stage_label || '', method: r.method || '',
      title: String(r.title || '').slice(0, 120),
      why: [r.urgency === 'high' ? '紧迫度高' : '紧迫度中', r.opportunity,
        (r.confidence != null ? ('置信度 ' + Number(r.confidence).toFixed(2)) : '')].filter(Boolean).join(' · '),
      action: String(r.suggested_action || '').slice(0, 200),
      published_at: fmtDay(r.published_at),
      url: String(r.url || ''),
    }, scoreOf(r)));
    // 同分按发布时间新的在前，再按 id 定序：顺序可复现，刷新不会跳。
    scored.sort((a, b) => (b.score - a.score) || String(b.published_at).localeCompare(String(a.published_at)));
    const list = scored.slice(0, 8).map((x, i) => Object.assign({}, x, { rank: i + 1 }));
    const cities = Array.from(new Set(list.map(x => x.city).filter(Boolean)));   // 只数城市级，省份不算城市
    const status = list.length ? 'ok' : 'empty';
    const out = { node: 'brief', status, result_count: list.length, call_list: list, cities,
      score_rule: '满分 100：紧迫度 40 / 置信度 20 / 采购中 10 / 城市级地域 10 / 发布新鲜度 20',
      note: '按公开信号打分从高到低排，每条的加分项都写出来；只列公告阶段=采购中的条目；只含公开信号派生商机，不含个人信息；打电话与审批仍由人做' };
    return out;
  }
  async function nodeBrief(runId, rows) {
    const t0 = Date.now();
    const out = buildBrief(rows);
    out.elapsed_ms = Date.now() - t0;
    await logNode(runId, 'brief', out.status, '取筛选结果前 8 条', out.result_count, out, '', out.elapsed_ms);
    return out;
  }

  // ── 端点 ─────────────────────────────────────────────────────────────
  app.get('/api/growth-sop/status', PUBLIC, wrap(async (req) => {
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

  app.post('/api/growth-sop/config', PUBLIC, wrap(async (req) => {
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
  app.post('/api/growth-sop/creative/gen', PUBLIC, wrap(async (req) => {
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
  app.post('/api/growth-sop/bind', PUBLIC, wrap(async (req) => {
    const cid = Number((req.body || {}).campaign_id) || 0;
    const camp = await campaignRow(cid);
    if (!camp) return { ok: false, error: 'campaign_not_found' };
    await saveState({ campaign_id: cid });
    await appendLog(req, 'bind', 'campaign #' + cid + ' ' + camp.name);
    return { ok: true, campaign: camp };
  }));

  // ⑤ 护栏动作：只允许操作绑定的那一条计划；暂停/恢复/提价，全程审计
  app.post('/api/growth-sop/action', ROLE_AUTH, wrap(async (req) => {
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
  app.get('/api/growth-sop/funnel', PUBLIC, wrap(async (req) => {
    const st = await loadState();
    const days = Math.min(90, Math.max(1, Number(req.query.days) || 7));
    if (!st.campaign_id) return { ok: true, bound: false, hint: '先完成第③步：生成素材并创建计划' };
    return { ok: true, bound: true, campaign_id: st.campaign_id, funnel: await computeFunnel(st.campaign_id, days, st.config.source_whitelist) };
  }));

  app.get('/api/growth-sop/brief', PUBLIC, wrap(async (req) => {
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

  // ── 自动驾驶演示端点（访客可点，即时执行）────────────────────────────
  // 2026-12-07 全链路段落化：POST 只登记任务就返回（几毫秒），抓取 → 筛选 → 清单 →
  // 地域补全全部在内存后台任务里顺序跑；前端轮询 /api/growth-sop/run/:runId/state
  // 拿到节点状态、清单和逐条回填的地域。
  // 为什么抓取也要挪进后台：冷启动唯一的瓶颈是政务站自身响应（实测同一步 0.2~8 秒），
  // 堵在 POST 里首屏就只能陪着等；挪进后台后首屏耗时不再受对方站响应影响。
  // 跑批记录仍是同一批 4 行：每个节点跑完立刻写 growth_sop_run（证据不拆散到两批）。
  const runJobs = new Map();          // run_id → 后台任务状态（仅内存，服务重启丢失，前端会降级）
  let fastChain = Promise.resolve();  // 串行：两轮同时抓取会互相抢闸门，排队比互相跳过更好解释
  let geoChain = Promise.resolve();   // 地域补全单独排队（同 host ≥10s 由闸门保证）
  const RUN_JOB_KEEP_MS = 15 * 60000;
  function startRunJob(runId) {
    const job = { run_id: runId, status: 'running', phase: 'fetching', t0: Date.now(),
      nodes: {}, rows: [], geo: null, brief: null,
      call_list: [], city_count: 0, province_only: 0, first_ms: null, total_ms: 0,
      done: 0, total: 0, fetched: 0, cached: 0, failed: 0, items: [], error: '' };
    runJobs.set(runId, job);
    job.timer = setTimeout(() => { if (runJobs.get(runId) === job) runJobs.delete(runId); }, RUN_JOB_KEEP_MS);
    fastChain = fastChain.then(() => runFastPhase(job)).catch(() => {});
    return job;
  }
  // 前半段：抓取 → 筛选 → 立即拼清单（不写 brief 行，等地域补完再写真正那份）
  async function runFastPhase(job) {
    try {
      const fetchN = await nodeFetch(job.run_id);
      job.nodes.fetch = fetchN;
      job.phase = 'filtering';
      const filterN = await nodeFilter(job.run_id);
      const rows = filterN.rows || [];
      const logged = Object.assign({}, filterN); delete logged.rows;
      job.nodes.filter = logged;
      job.rows = rows;
      const briefFast = buildBrief(rows);
      job.call_list = briefFast.call_list || [];
      job.city_count = rows.filter(r => r.city).length;
      job.province_only = rows.length - job.city_count;
      job.total = rows.filter(r => r && !r.city).slice(0, GEO_TOP_N).length;
      job.first_ms = Date.now() - job.t0;   // 首屏口径：从受理到清单可用
      job.phase = 'geo';
      geoChain = geoChain.then(() => runGeoPhase(job)).catch(() => {});
    } catch (e) {
      job.status = 'failed';
      job.phase = 'failed';
      job.error = String((e && e.message) || 'RUN_FAILED').slice(0, 120);
    }
  }
  // 后半段：地域补全（逐条回填）→ 落库版清单 → 清理旧跑批
  async function runGeoPhase(job) {
    if (job.status === 'failed') return;
    try {
      const rows = job.rows || [];
      const geoN = await nodeGeo(job.run_id, rows, (p) => {
        job.done = p.done; job.total = p.total || job.total;
        job.fetched = p.fetched; job.cached = p.cached; job.failed = p.failed;
        if (p.item) job.items.push(p.item);
      });
      job.geo = Object.assign({}, geoN);
      job.total = job.total || (geoN.items || []).length;
      job.done = job.total;
      job.phase = 'brief';
      const briefN = await nodeBrief(job.run_id, rows);
      job.brief = Object.assign({}, briefN);
      job.call_list = briefN.call_list || job.call_list;
      job.city_count = rows.filter(r => r.city).length;
      job.province_only = rows.length - job.city_count;
      job.total_ms = Date.now() - job.t0;
      job.phase = 'done';
      job.status = 'done';
    } catch (e) {
      job.status = 'failed';
      job.phase = 'failed';
      job.error = String((e && e.message) || 'GEO_JOB_FAILED').slice(0, 120);
    }
    try { await pruneRuns(RUN_KEEP); } catch (e) {}
  }
  // 轮询载荷：节点状态用「跑到哪就说到哪」，未开始的节点是 queued 而不是假装 running
  function runJobPayload(job) {
    const phase = job.phase;
    const nodes = ['fetch', 'filter', 'geo', 'brief'].map(k => {
      if (k === 'geo') {
        if (job.geo) return Object.assign({}, job.geo);
        return { node: 'geo', status: (phase === 'geo' || phase === 'brief') ? 'running' : 'queued',
          result_count: job.items.length, fetched: job.fetched, cached: job.cached, failed: job.failed };
      }
      if (k === 'brief') {
        if (job.brief) return Object.assign({}, job.brief);
        return { node: 'brief', status: phase === 'brief' ? 'running' : 'queued' };
      }
      const n = job.nodes[k];
      if (n) return Object.assign({}, n);
      const nowRunning = (k === 'fetch' && phase === 'fetching') || (k === 'filter' && phase === 'filtering');
      return { node: k, status: nowRunning ? 'running' : 'queued' };
    });
    const out = { ok: true, run_id: job.run_id, status: job.status, phase,
      elapsed_ms: Date.now() - job.t0, first_ms: job.first_ms,
      nodes, items: job.items, done: job.done, total: job.total,
      fetched: job.fetched, cached: job.cached, failed: job.failed,
      call_list: job.call_list || [], city_count: job.city_count, province_only: job.province_only,
      error: job.error || '' };
    if (job.geo) out.geo = Object.assign({}, job.geo);
    if (job.brief) out.brief = Object.assign({}, job.brief);
    if (job.status === 'done') out.total_ms = job.total_ms || (Date.now() - job.t0);
    return out;
  }
  // 受理即返回：不等抓取（政务站自身响应慢时不拖着首屏），节点进度靠轮询
  app.post('/api/growth-sop/run', PUBLIC, wrap(async () => {
    const now = Date.now();
    const wait = RUN_MIN_GAP_MS - (now - lastRunAt);
    if (lastRunAt && wait > 0) {
      return { ok: false, error: 'TOO_FREQUENT', wait_ms: wait,
        note: '15 秒内只跑一次：抓取会真的访问政府公开站，受频率闸门约束' };
    }
    lastRunAt = now;
    const runId = 'r' + now.toString(36) + Math.random().toString(36).slice(2, 6);
    const t0 = Date.now();
    startRunJob(runId);
    return { ok: true, run_id: runId, phase: 'queued', accepted_ms: Date.now() - t0,
      auto_nodes: AUTO_NODES,
      note: '已受理：抓取在后台真跑（政务站自身响应可能几秒），清单一出就自动显示，页面不用等；每个节点仍写进 growth_sop_run 可查；外呼与审批仍为人工。' };
  }));

  // 任务进度（前端轮询）：节点状态 + 清单（first_ms 一有就出）+ 逐条回填的地域
  app.get('/api/growth-sop/run/:runId/state', PUBLIC, wrap(async (req) => {
    const runId = String((req.params && req.params.runId) || '').slice(0, 32);
    const job = runId ? runJobs.get(runId) : null;
    if (!job) return { ok: false, error: 'JOB_NOT_FOUND', run_id: runId,
      note: '后台任务只在内存里保留 15 分钟；服务重启或超时后请重新跑一次' };
    return runJobPayload(job);
  }));
  // 旧路径保留：同载荷，避免已打开的页面（旧版轮询 /geo）直接报错
  app.get('/api/growth-sop/run/:runId/geo', PUBLIC, wrap(async (req) => {
    const runId = String((req.params && req.params.runId) || '').slice(0, 32);
    const job = runId ? runJobs.get(runId) : null;
    if (!job) return { ok: false, error: 'JOB_NOT_FOUND', run_id: runId };
    return runJobPayload(job);
  }));

  app.get('/api/growth-sop/runs', PUBLIC, wrap(async (req) => {
    await ensureRunTable();
    const limit = Math.min(200, Math.max(1, Number(req.query.limit) || 30));
    // q() 已解构出 rows，不要再解构一层（否则 items 变成单个对象）。
    const rows = await q('SELECT run_id,node,status,input,result_count,error,elapsed_ms,created_at FROM growth_sop_run ORDER BY id DESC LIMIT ?', [limit]);
    return { ok: true, items: rows || [], auto_nodes: AUTO_NODES, run_keep: RUN_KEEP };
  }));
};
