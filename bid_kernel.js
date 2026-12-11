/**
 * bid_kernel.js —— 竞价引擎内核（scoreOwnDemand）
 * ---------------------------------------------------------------------------
 * 2026-10-25 从 server.js 拆出（原 ~736 行）。函数体逐字搬运，行为不变。
 *
 * 这是平台最热的路径：候选召回 → 定向/品牌安全/预算闸门 → 相关性 → 模型打分 →
 * 出价 → 二价清算 → 胜出通知。改动这里的任何一行都会立刻反映到全站填充率上。
 *
 * 依赖注入（见 scripts/split_bid_kernel.py）：
 *   · 绝大多数依赖按值解构（server.js 顶层 const，定义点之前已声明）；
 *   · __K.DEMAND_PARTNERS / __K.autoBid 走【惰性】访问：
 *       DEMAND_PARTNERS 是 let 且会被整体重赋值（删需求方），取快照会导致已删的仍在参拍；
 *       autoBid 声明在文件很靠后的位置，按值解构会在启动期撞 TDZ。
 *   · 新增依赖时务必同步 server.js 里的 makeKernel({...}) 传参，漏一个 =
 *     热路径 ReferenceError = 整站 no-bid（表现与"没库存"完全一致，极难定位）。
 */
'use strict';

const catTax = require('./category_taxonomy');
const noBid = require('./no_bid_reasons');   // 原因码单一真源（竞价响应 / 运营报表 / 空拍 note 共用）
const roasGate = require('./roas_gate');     // ROAS 出价闸：pLTV 未训练前显式标注 prior_not_model
const nnTrace = require('./ml/nn_trace');    // 神经 raw 分数值闸门：NULL 不落 0
const releaseGate = require('./release_gate'); // 放行闸门：校准器可用 ≠ 允许用神经分出价
const geoQualityGate = require('./geo_quality_gate'); // GEO 健康分真实排序的受控灰度（不绕过全站签收）

function makeKernel(__K) {
  const {
    AUCTION,
    _adjacentCatsOf,
    aiInteraction,
    anyHtmlCreativeOf,
    bidEng,
    bidModel,
    blockedAdvertisersOf,
    brandSafety,
    cache,
    campaignStore,
    catAdjacentMatch,
    catStrictMatch,
    catAffinityOf,        // 数据驱动品类亲和度（默认中性 1.0，见 category_affinity.js）
    contextualEstimate,
    creativeAb,
    crypto,
    dayElapsedFrac,
    deliveryEngine,
    deviceTargetMatch,
    ensureClickableAdm,
    eventDict,
    extractTestDeviceHit,
    identity,
    intentPrivacy,
    interestTargetMatch,
    landingHealth,
    landingHealthPeek,    // 同步缓存读，热路径不再 await DB
    isTestAdUnit,
    lrRelevance,
    metrics,
    ml,
    mmpAttrib,
    mmpAttribPeek,        // 同步缓存读，热路径不再 await DB
    neuralBridge,
    osTargetMatch,
    pacing,
    parseUA,
    pool,
    recordAiFeature,
    reqDeviceId,
    reqDeviceType,
    reqOs,
    reqSessionId,
    retarget,
    sdkFpHashOf,
    sdkIntel,
    sdkIntentOf,
    sspMod,
    trust
  } = __K;

  // ── P1-5（2026-10-27 排期）：imp.ext.ai_context → 实时意图 ─────────────
  // 字段：{ task_type, moment, completion_stage, query_intent_hash }
  //   task_type  写作/出图/翻译/代码/摘要…（自由串，归一化后作相关性关键词）
  //   moment     browsing/generating/task_completed/reviewing（对齐 ai_interaction 的时刻枚举）
  //   completion_stage  0~1，任务完成度
  //   query_intent_hash 查询意图哈希（媒体侧已哈希，平台不接触原文）
  // 只影响当下这次竞价的相关性（ctx.keywords），不写长期画像、不落库——意图不留痕。
  function aiContextIntentOf(impArg) {
    const ac = (impArg.ext && impArg.ext.ai_context) || null;
    if (!ac || typeof ac !== 'object') return null;
    const _norm = (v, n) => String(v == null ? '' : v).toLowerCase().replace(/[^a-z0-9_]/g, '').slice(0, n || 24);
    const task = _norm(ac.task_type), moment = _norm(ac.moment);
    if (!task && !moment) return null;
    const tags = [];
    if (task) { tags.push('ai_task:' + task); tags.push(task); }   // 裸词进关键词匹配，前缀便于响应里溯源
    if (moment) tags.push('ai_moment:' + moment);
    if (ac.completion_stage != null && isFinite(Number(ac.completion_stage))) {
      tags.push('ai_stage:' + Math.max(0, Math.min(1, Number(ac.completion_stage))).toFixed(1));
    }
    cache.incr('ai_context_hit');
    return { source: 'ai_context', tags: tags.slice(0, 8) };
  }

async function scoreOwnDemand(brArg, opts = {}) {
  const br = brArg || {};
  // P0 竞价热路径保护：容量节流 + 硬 deadline（对齐 /ssp/bid）。慢隧道/上游堆积时快速 503 失败，避免雪崩拖垮全站。
  // 进程内调用（来自 SSP）时跳过节流：SSP 已在入口统一节流，避免重复计数/误杀。
  if (!opts.internal) {
    const th = bidEng.shouldProcess({ key: 'openrtb', priority: 'high' });
    if (!th.ok) { metrics.incr('throttled'); return { id: br.id, seatbid: [], nbr: 8, retry_after_ms: th.retryAfterMs, _status: 503 }; }
  }
  const deadline = Date.now() + Number(process.env.OPENRTB_DEADLINE_MS || 300);
  const imp = (br.imp && br.imp[0]) || {};
  const floorMicros = Math.round((imp.bidfloor || 1.0) * 1e6);
  // OpenRTB 中 app.cat / imp.ext.cat 是「数组」，需归一化为字符串后再做品类匹配；否则数组.toUpperCase 直接抛错导致 worker 崩溃
  const _appCat = (br.app && br.app.cat) || (imp.ext && imp.ext.cat) || '';
  const appCatStr = Array.isArray(_appCat) ? (_appCat[0] || '') : String(_appCat || '');
  const ctx = {
    app_category: appCatStr,
    country: (br.device && br.device.geo && br.device.geo.country) || '',
    keywords: ((br.site && br.site.keywords) || '').split(',').filter(Boolean),
    test: !!(br.ext && br.ext.test) // 自测沙箱：由 SSP 透传 br.ext.test，自有 DSP 只取 is_test=1 候选
  };
  const ctxCat = (ctx.app_category || '').toLowerCase();
  // 请求侧品类【集合】：支持一个 App 同时属于多个品类（imp.ext.cats / br.app.cats 数组，
  // 或逗号分隔）。家庭日历既是"教育"也是"AI 工具"——单品类标签本来就会把一半本可成交的
  // 库存挡在外面。媒体自身登记的 cat 也并入上下文。
  const ctxCats = new Set();
  // R1（2026-10-26）IAB 2.x taxonomy 映射：标准 OpenRTB 接入方上报的是 IAB 枚举（IAB19-5 这类），
  // 而计划侧品类是内部枚举（tools/game/education…）。此前 IAB 只用于品牌安全 bcat，竞价匹配
  // 不认识它 → 标准接入方全部 cat_mismatch_skip。这里在归一层把 IAB 翻译成内部品类（保留原值），
  // 与 CATEGORY_GRAPH 邻接降级互补：映射管"标准枚举→内部枚举"，图谱管"内部品类之间的邻接"。
  // 2026-10-27：映射迁到 category_taxonomy.js，与 campaigns.html 的 CAT_IAB_HINT 对齐
  // （IAB9-18→game、IAB19-8→photo_video、IAB22-9→virtual_goods）。
  function _pushCat(v) {
    if (v == null) return;
    if (Array.isArray(v)) { v.forEach(_pushCat); return; }
    String(v).toLowerCase().split(',').map(s => s.trim()).filter(Boolean).forEach(s => {
      const canon = catTax.normalizeCat(s);
      const val = (canon && canon !== 'all') ? canon : s;   // 旧枚举（puzzle_game）先归一再入集合
      ctxCats.add(val);
      if (/^iab(\d+)(-\d+)?$/.test(val)) catTax.iabToCats(val).forEach(c => ctxCats.add(c));
    });
  }
  _pushCat(br.app && (br.app.cats || br.app.cat));
  _pushCat(imp.ext && (imp.ext.cats || imp.ext.cat));
  _pushCat(br.site && (br.site.cat || br.site.cats));
  // 媒体在 publishers 表登记的品类也是上下文（媒体自己的定位，比请求更稳定）
  try {
    const _dom = String((br.site && br.site.domain) || '').toLowerCase();
    if (_dom) {
      const [pr] = await sspMod.memoQuery('pubcat:' + _dom, 30000, 'SELECT cat FROM publishers WHERE domain=?', [_dom]);
      if (pr && pr[0] && pr[0].cat) _pushCat(pr[0].cat);
    }
  } catch (e) {}
  if (ctxCat) ctxCats.add(ctxCat);
  const t0 = Date.now();
  // ── 身份解析：一次请求一台设备，解析出 canonical 设备标识供频控/跨App/模型使用 ──
  const idReq = identity.fromOpenRTB(br);
  const idRes = identity.resolve(idReq.ids, idReq.signals, { consented: idReq.consented, bundle: idReq.signals.bundle });
  const unitId = idRes.canonicalId || ((br.device && br.device.ext && br.device.ext.fp) || (br.device && br.device.ip) || '');
  // 受众信号自动采集（服务端，零用户打扰）：OS/机型取自 UA，兴趣取自 app 类目+关键词，仅更新内存累加器（无 I/O、零延迟），由 identity 周期落库
  try {
    const uaInfo = parseUA(br && br.device && br.device.ua);
    identity.observeContext(unitId, { os: uaInfo.os, model: uaInfo.model, app_category: ctxCat, keywords: ctx.keywords, country: ctx.country });
  } catch (e) {}
  // ── 模块 D：实时意图(Intent-as-a-Service) ──
  // 媒体/AI 应用把上一次 /api/intent-rt/infer 拿到的 token 放进 ext.intent_token 参与竞价：
  // token 是一次性不透明句柄，秒级过期，服务端不持有"这个人是谁"，只用"此刻他在做什么"。
  const _intentTok = String((imp.ext && (imp.ext.intent_token || imp.ext.intentToken))
    || (br.ext && br.ext.intent_token) || '').slice(0, 96);
  let rtIntent = null;
  if (_intentTok) {
    try { rtIntent = await intentPrivacy.resolveToken(_intentTok); } catch (e) { rtIntent = null; }
    if (rtIntent && rtIntent.tags && rtIntent.tags.length) {
      cache.incr('intent_rt_hit');
    } else {
      rtIntent = null;
      cache.incr('intent_rt_expired');   // 过期 token：等价于"没有意图"，自然降级为普通上下文竞价
    }
  }
  // 需求 v1 · E3：没有 intent_token（绝大多数媒体并不接意图推断）时，改从
  // SDK 行为事件取意图 —— 详见 sdkIntentOf 的注释。
  // P1-5（2026-10-27 排期）：AI 应用上下文协议 imp.ext.ai_context —— LLM 应用侧
  // 显式声明任务类型/时刻/完成度（只收结构化字段，不收对话原文，"理解不留痕"同一纪律）。
  // 优先级：intent_token（一次性）> ai_context（媒体显式声明）> sdk_event（端侧推断）。
  if (!rtIntent) rtIntent = aiContextIntentOf(imp);
  if (!rtIntent) rtIntent = await sdkIntentOf(br);
  if (rtIntent && rtIntent.tags && rtIntent.tags.length) {
    if (rtIntent.source === 'sdk_event') cache.incr('sdk_intent_hit');
    // 意图标签作为"当下上下文关键词"参与相关性（不写长期画像、不进任何受众持久化）
    ctx.keywords = [...new Set([...ctx.keywords, ...rtIntent.tags])];
  }
  const _sdkFp = sdkFpHashOf(br);
  const _sdkPub = String((br.site && br.site.domain)
    || (br.app && br.app.publisher && br.app.publisher.domain) || '').toLowerCase();
  // P1 补遗（2026-10-27）：设备行为特征（sdk_event 派生）——喂 ml/feature_store v4。
  // 每请求一次（设备级，60s 缓存在 event_dict 内），复用现有特征平台注册表，不新建管线。
  let _beh = null;
  try { _beh = (_sdkFp && eventDict.deviceBehaviorOf) ? await eventDict.deviceBehaviorOf(_sdkFp, _sdkPub) : null; } catch (e) { _beh = null; }
  // ── AI 应用专属交互特征（对话轮次 / 任务完成深度 / 内容生成参与度 …）──
  // 媒体/SDK 把端侧抽取的交互特征放在 imp.ext.ai_signals（或 app.ext.ai_signals）。
  // 只用它们判断"此刻处于任务哪个阶段、打断要付多大代价"，不接触任何对话内容。
  // 曝光 ID 必须在这里就生成（唯一、每次胜出不同），不能等到拼装响应时：
  //   bid_win_ai_feature 是按【胜出行的 imp_id】写入的（flushAiFeature 用 imp_id 取缓冲），
  //   而请求侧的 imp.id 是 SDK 的 slot id（固定值，如 'slot-1'），两者不是一回事。
  //   此前 recordAiFeature 用请求 id 记缓冲、胜出后按生成的 impid 取 → 永远取不到，
  //   表现为"AI 特征在线上算了，库里一行都没有"（2026-10-27 修复）。
  const _impid = 'imp' + crypto.randomBytes(9).toString('hex');
  const _aiRaw = (imp.ext && imp.ext.ai_signals) || (br.app && br.app.ext && br.app.ext.ai_signals)
    || (br.ext && br.ext.ai_signals) || null;
  let _ai = null;
  if (_aiRaw && typeof _aiRaw === 'object') {
    _ai = aiInteraction.analyze(_aiRaw);
    if (_ai && _ai.ok) {
      cache.incr('ai_signal_hit');
      // 打断成本进 eCPM' 的 UX_cost（模块 C）：深度工作中推广告要在排序上付出代价
      aiInteraction.observe((br.app && br.app.bundle) || '', _ai.moment, _ai.should_serve);
      // ★ 数据飞轮：一次曝光级的交互特征落库（随胜出行同批写入 bid_win_ai_feature）。
      //   此前只在 ranking 侧用一次就丢，训练样本里永远没有这一列 —— 线上算了、模型学不到。
      //   键必须用【引擎生成的 _impid】，与胜出行 imp_id 对齐，否则对不上。
      recordAiFeature(_impid, _ai);
    } else { cache.incr('ai_signal_red_line'); _ai = null; }
  }
  // ── 品牌安全 pre-bid（供给侧上下文）：命中 GARM Floor 直接不参竞 ──
  const bsCtx = {
    publisher: (br.site && br.site.domain) || '', domain: (br.site && br.site.domain) || '',
    bundle: (br.app && br.app.bundle) || '', app_category: ctx.app_category, cat: ctxCat,
    keywords: ctx.keywords, title: (br.site && br.site.name) || '', description: (br.site && br.site.keywords) || '',
  };
  // 无填充诊断的版位维度：请求带 ad_unit_id 用之，否则 tagid（与 win 行落库同一取值顺序）
  const _skipUnit = String((imp.ext && (imp.ext.ad_unit_id || imp.ext.adUnitId)) || imp.tagid || '');
  // 统计用 publisher：无 site 时回落 app.bundle（与 routes_ssp.js 成交后埋点、cache.js 文档口径一致）。
  // 不能直接用 bsCtx.publisher —— 它是品牌安全/ML 的媒体字段，无 site 时为空串。
  const _skipPub = String((br.site && br.site.domain) || (br.app && br.app.bundle) || '');
  // 统计用请求形态：报表要回答「哪个版位、缺哪种形态」，只有计数器名不够
  const _skipFmt = String((imp.ext && imp.ext.ad_type) || 'banner').toLowerCase().slice(0, 24);
  const bsSupply = brandSafety.classify(bsCtx);
  try {
    // ① 内存快照 + 倒排索引取候选（按品类/国家预过滤，零 DB / 零逐条 redis）。
    // 余额不足过滤、各 campaign 的品牌安全策略/当日消耗/转化系数/节奏配置/绑定创意均已预计算进快照(≤3s 延迟，RTB 标准做法)。
    if (!campaignStore.ready()) cache.incr('campaign_snapshot_cold');
    let rows = campaignStore.getCandidates(ctxCat, ctx.country, ctx.test, {
      cats: Array.from(ctxCats),
      // 知识图谱邻接品类：把"与请求品类有边"的计划桶也并进候选池。
      // 没有这一步，严格品类匹配无候选时 rows 直接是空数组，后面的邻接降级逻辑根本跑不到
      // （踩过：server 侧写了降级，campaign_store 却只按单个品类桶取候选 → 照样 no-bid）。
      adjacentCats: _adjacentCatsOf(ctxCats),
      // 2026-10-31：计划级单元白名单（target_units）已不再参与候选过滤 —— 哪个计划能赢
      // 必须由相关性/预估/出价同场比出，不能在建单时就被名单写死。所以这里也不再传 unitId。
      // 唯一保留的结构性约束：不在自家落地产品页上竞价，由「请求页面 vs 计划落地页」的
      // URL 推导（ownKeyOf，campaign_store 内判定）。媒体 SDK 随竞价上报 site.page = location.href
      //（pub_sdk），这里透传给 getCandidates 的 o.pageUrl。
      pageUrl: String((br.site && br.site.page) || (br.app && br.app.ext && br.app.ext.page)
        || (imp.ext && (imp.ext.page || imp.ext.page_url)) || ''),
    });
    if (process.env.CAT_DEBUG === '1') console.log('[cat-debug] candidates=' + (rows ? rows.length : 'null') + ' ctxCats=' + JSON.stringify(Array.from(ctxCats)) + ' adjacent=' + JSON.stringify(_adjacentCatsOf(ctxCats)));
    // 媒体屏蔽的广告主：媒体有权拉黑某个广告主，其全部计划不参与本站竞价。
    // 落库在 pub_advertiser_block（原先是 localStorage，客户点完当场丢失）。
    // ⚠ 必须在【本函数内】按 br.site.domain 现取：此前把名单读到了 /ssp/bid 的路由作用域里，
    // 而 /openrtb2/bid 也调用本函数 → 那个作用域里没有这个变量 → ReferenceError → 500 → 全站无广告。
    // 放在候选过滤最前面：被拉黑的广告主连评分都不必算，省掉无效计算。
    let pubBlockedAdvs = [];
    try { pubBlockedAdvs = await blockedAdvertisersOf((br.site && br.site.domain) || ''); }
    catch (e) { if (process.env.PUBBLK_DEBUG === '1') console.error('[pubblk-debug] memo err: ' + e.message); }
    if (process.env.PUBBLK_DEBUG === '1') {
      let _direct = 'n/a';
      try { const [_b] = await pool.query('SELECT advertiser FROM pub_advertiser_block WHERE publisher=?', [String((br.site && br.site.domain) || '').toLowerCase()]); _direct = JSON.stringify(_b); } catch (e) { _direct = 'ERR ' + e.message; }
      console.error('[pubblk-debug] pub=' + JSON.stringify((br.site && br.site.domain) || '') + ' memo=' + JSON.stringify(pubBlockedAdvs) + ' direct=' + _direct + ' advs=' + JSON.stringify((rows || []).map(c => c.advertiser).slice(0, 8)));
    }
    if (pubBlockedAdvs.length) {
      const set = new Set(pubBlockedAdvs);
      rows = rows.filter(c => !set.has(String(c.advertiser || '').toLowerCase()));
    }
    // ── 探索流量保底（2026-10-28）：解新计划冷启动死锁 ─────────────────────
    // 学习期需要 100 条带标签样本，但新计划 perf/goalMult=1 的中性出价永远打不过老计划
    // 的意图模型加成 → 拿不到曝光 → 永远学不出来（实拍：新计划 8 CPM 输老计划 12 CPM）。
    // 解法不是抬价（CPM 目标上限是广告主的预算承诺，不可越），而是【分层探索】：
    // 以 EXPLORE_PROB 概率把本场拍卖变成「探索场」——只有冷启动计划参竞（建单 ≤7 天），
    // 老计划让位。代价是老计划 ~15%×(冷计划数/总候选) 的曝光让渡，换来平台供给多样性。
    // ext.cold_start 标记让胜出响应可解释（bid-insight 同口径）。
    let exploreRound = false;
    {
      const EXPLORE_PROB = Number(process.env.EXPLORE_PROB || 0.15);
      const EXPLORE_MAX_AGE_MS = 7 * 86400000;
      if (rows && rows.length > 1 && Math.random() < EXPLORE_PROB) {
        const _now = Date.now();
        const cold = rows.filter(c => {
          const ms = Number(c.start_date) || 0;   // start_date 为 ms 纪元；0=未设开始时间 → 视为老计划不给探索加权
          return ms > 0 && (_now - ms) <= EXPLORE_MAX_AGE_MS;
        });
        if (cold.length && cold.length < rows.length) { rows = cold; exploreRound = true; }
      }
    }
    let best = null, fallback = null, bestPrime = null;   // best=相关性达标；fallback=相关性不足但其它均合规（保证合法请求都有应答，不空跑库存）；bestPrime=eCPM′ 对照赢家（仅用于 shadow 评估）
    if (process.env.CAT_DEBUG === '1') console.log('[cat-debug] rows=' + rows.length + ' ctxCats=' + JSON.stringify(Array.from(ctxCats)));
    // no-bid 原因收集（2026-10-23）：媒体/广告主只会看到"没有匹配的广告"，无法自助排查。
    // 把每个候选"被哪一条规则挡下"计数后随响应回传（ext.no_bid_reasons），
    // 让「为什么没广告」从玄学变成可读的清单 —— 排障不该靠猜，也不该每次来问平台。
    // 2026-10-24（需求 v1 · A1）补两级：① by_campaign 逐计划原因码（固定词表，前端直接渲染中文）；
    // ② 原实现只有计数器、没有"是谁" —— 用 _curCid 记录当前正在评估的计划即可，零额外查询。
    // 原因码词表统一由 no_bid_reasons.js 提供。此前这里与 data_pipeline.js 各写一份，
    // 且漏了 format_target_skip / creative_format_mismatch / bid_shading_skip / bid_floor_skip
    // 等后加的计数器 —— 同一个 no-bid 在竞价响应里是裸计数器名、在报表里却是中文名，对不上。
    const NO_BID_REASON_CODE = noBid.COUNTER_TO_REASON;
    const _nbr = { candidates: 0, by_campaign: [] };
    // 本场候选里最高的目标 CPM：底价过高时给出「底价 ¥X vs 最高目标 CPM ¥Y」的真实数字，
    // 而不是笼统一句"检查底价"。
    const _maxTargetCpmCny = rows.reduce((mx, r) => Math.max(mx, Number(r.target_cpm_micros) || 0), 0) / 1e6;
    let _curCid = 0;
    const _skip = (k) => {
      cache.incr(k); _nbr[k] = (_nbr[k] || 0) + 1;
      // 无填充诊断维度（cache.skipStat 内存累加、30s 批量刷 Redis，热路径零 I/O）：
      // 媒体台面「未填充诊断」卡的数据源——只有全局计数器时，媒体只知道填充率低，不知道为什么。
      // 第 5 参数 = 计划 ID（2026-12-11）：报表要按计划精确拆 no_fill，不再用等分估算。
      try { cache.skipStat(_skipPub, _skipUnit, k, 1, _curCid, _skipFmt); } catch (e) {}
      // 每计划 skip 计数（2026-11-03）：广告主诊断端点 /api/advertiser/campaign/:id/diagnosis 的
      // 数据源——"我的计划最近为什么没量"从单次响应 ext 走到控制台可视。
      try { campaignStore.noteSkip(_curCid, k); } catch (e) {}
      if (process.env.CAT_DEBUG === '1') console.log('[cat-debug] skip id=' + _curCid + ' reason=' + k);
      // 上限 60 条：响应体不能因为池子大而膨胀（前端按原因分组，不需要全量）
      if (_nbr.by_campaign.length < 60) _nbr.by_campaign.push({ cid: _curCid, reason: noBid.codeOf(k) });
    };
    const _loopT0 = Date.now();
    // 2026-11-08：异步补热的请求级去重。缓存刚冷（重启后首个请求）时，
    // 同一广告主/落地页的多个候选不能把同一条 SQL 打 N 遍。
    const _warmIO = { mmp: new Set(), url: new Set() };
    for (const c of rows) {
      _nbr.candidates++;
      _curCid = Number(c.id) || 0;
      if (Date.now() > deadline) { cache.incr('openrtb_deadline'); if (process.env.CAT_DEBUG === '1') console.log('[cat-debug] deadline-break at id=' + _curCid + ' t=' + (Date.now() - _loopT0) + 'ms'); break; } // 硬 deadline：宁可少算候选，也不超时丢标
      // P0 品类(vertical)隔离：campaign 有明确品类但与上下文品类不符 → 不参与，避免错配(游戏抢教育流量)
      const campCat = (c.app_category || '').toLowerCase();
      // 【品类匹配：严格优先 + 邻接准入】2026-11-08 重构
      // 严苛的"必须完全相等"会把本可成交的库存白白留白：教育品类的流量来了，库里有工具/效率
      // 品类的预算，却因为标签不同直接 no-bid —— 媒体少收钱、广告主少曝光，平台少成交。
      // 现在：① 同品类/多品类交集/'all' 算严格匹配（永远优先）
      //       ② 无严格匹配时，允许【图谱邻接品类】参竞；邻接只决定【能不能进候选池】，
      //          不再决定【谁赢】。人工边权已从排序分里彻底移除（server.js catAdjacency 返回 0|1）。
      //       ③ 排序完全交给引擎（出价 / eCPM′ / 相关性）；只有 CAT_AFFINITY_APPLY=1
      //          且真实样本达标的品类对，才由 category_affinity.js 的经验 lift 参与。
      //       ④ 无边的品类仍然不投（游戏不会跑到金融里去）——这是业务约束，不是权重。
      const campCatsRaw = String(c.app_category || '').toLowerCase().trim();
      const catTier = catStrictMatch(campCatsRaw, ctxCats) ? 'strict'
        : (catAdjacentMatch(campCatsRaw, ctxCats) > 0 ? 'adjacent' : '');
      if (!catTier) { _skip('cat_mismatch_skip'); if (process.env.CAT_DEBUG === '1') console.log('[cat-debug] skip id=' + c.id + ' cat=' + JSON.stringify(c.app_category) + ' adv=' + c.advertiser); continue; }
      const _aff = catTier === 'adjacent' && catAffinityOf ? catAffinityOf(ctxCats, campCatsRaw) : 1;
      const catAffinity = Number(_aff) > 0 && Number.isFinite(Number(_aff)) ? Number(_aff) : 1;
      // 推广对象（Web / App）与库存类型隔离：新计划显式标了 promotion_type 才生效；
      // 老计划该列为空，继续按旧行为参竞，避免升级后存量计划突然不投。
      const cPromo = String(c.promotion_type || '').toLowerCase();
      const reqSurface = br.app && !br.site ? 'app' : (br.site ? 'web' : '');
      if (cPromo === 'web' && reqSurface === 'app') { _skip('promo_web_vs_app'); continue; }
      if (cPromo === 'app' && reqSurface === 'web') { _skip('promo_app_vs_web'); continue; }
      const cPlatform = String(c.platform || '').toLowerCase();
      if (cPromo === 'app' && (cPlatform === 'ios' || cPlatform === 'android')) {
        if (reqOs(br) !== cPlatform) { _skip('promo_platform_mismatch'); continue; }
      }
      // P0 定向国家：campaign 限定国家但与请求国家不符 → 不参竞
      // 国家码两侧都经 normGeo 归一（计划存量写 alpha-2 CN，OpenRTB 标准是 alpha-3 CHN），
      // 与 campaign_store 快照桶同口径 —— 否则标准三位码请求全场 geo_mismatch（实测复现）。
      // 多国定向（2026-10-30）：geo_country 允许逗号串（"CN,US,JP"），任一命中即可参竞；
      // 单值旧数据行为不变（单元素列表）。alpha-3 归一仍走 normGeo。
      const geoList = String(c.geo_country || '').split(',').map(s => campaignStore.normGeo(s.trim().toUpperCase())).filter(Boolean);
      if (geoList.length && ctx.country && !geoList.includes(campaignStore.normGeo(String(ctx.country).toUpperCase()))) { _skip('geo_mismatch'); continue; }
      // 定向设备类型：campaign 限定设备（1=移动/平板, 2=桌面）但与本次请求不符 → 不参竞
      if (!deviceTargetMatch(c.device_type, reqDeviceType(br))) { _skip('device_target_skip'); continue; }
      // 定向 OS（iOS/Android，自动采集）：campaign 限定 OS 但与本次请求不符 → 不参竞
      if (!osTargetMatch(c.os, reqOs(br))) { _skip('os_target_skip'); continue; }
      // P0-3（2026-10-27 排期）：计划级形态定向 ad_formats（逗号分隔，空=不限）。
      // AI 原生位试点：广告主建计划时显式声明投哪些形态（如只投 ai_result/ai_hint）。
      // 请求侧 imp.ext.ad_type 是广告位形态；单素材多形态适配仍由 buildFormatAd 兜底，
      // 这里只拦"广告主明确说不投的形态"。
      if (String(c.ad_formats || '').trim()) {
        const _fmtReq = String((imp.ext && imp.ext.ad_type) || 'banner').toLowerCase();
        const _fmtOk = String(c.ad_formats).toLowerCase().split(',').map(x => x.trim()).filter(Boolean);
        if (!_fmtOk.includes(_fmtReq) && !_fmtOk.includes('any')) { _skip('format_target_skip'); continue; }
      }
      // P1 计费完整性（2026-11-03 真实运营轮）：形态能力预检 —— 计划必须真有该形态的可渲染素材。
      // 背景一：胜出后素材闸（routes_ssp empty_adm / NO_RENDERABLE_CREATIVE / NO_TASK_CREATIVE）
      //   明确跳过 rewarded/push（winFormat!=='rewarded' 分支），实测激励位胜出后无激励素材 →
      //   扣费无展示（#220 声明 rewarded 但只有 native/banner 素材，扣 ¥0.019 后 SDK 空拍，在案）。
      // 背景二：ai_task 需要任务 JSON 素材，占位任务卡点了没反应（胜出后闸同口径，提前拦省一场
      //   白跑的 auction，把胜出机会让给真有任务素材的计划）。
      // 口径：campaign_store.formatsOf 只统计已过审素材（双来源：直绑 + campaign_creative），
      //   与 pickCreative 的取材口径一致；native 家族已有胜出后 copy 闸与跨形态降级，此处不收紧。
      {
        const _fmtReq2 = String((imp.ext && imp.ext.ad_type) || 'banner').toLowerCase();
        const _vidLike = (_fmtReq2 === 'rewarded' || _fmtReq2 === 'video' || _fmtReq2 === 'interstitial' || _fmtReq2 === 'splash' || _fmtReq2 === 'app_open');
        if (_vidLike || _fmtReq2 === 'ai_task' || _fmtReq2 === 'playable') {
          const _cfmt = campaignStore.formatsOf(c.id);
          // rewarded 的取材口径与 routes_ssp 胜出后一致：rw_interactive（互动解锁）> rewarded（视频）> 'any'
          // ai_task 例外（2026-11-11）：成交闸 NO_TASK_CREATIVE 要求 content 必须是
          // {question, options[≥2]} 的任务 JSON，'any' 素材是 HTML/链接，永远满足不了。
          // 旧口径把 any 当万能覆盖 → 只有 any 素材的计划赢下 ai_task，再被成交闸拦掉，
          // 本该让给真有任务素材的计划却整场 no-bid（实测 winner #245 仅 1 条 any 素材）。
          // playable 例外（2026-11-18）：可玩位没有平台兜底素材——'any' 兜底 HTML 在可玩位
          // 是「降级渲染并计费」（实测 #245 兜底赢走试玩位），与激励位 2026-11-03 同款纪律：
          // 占位比无展示更糟，宁可让给真有 playable/互动素材的计划或 no-bid。
          const _covered = _cfmt && (_fmtReq2 === 'rewarded'
            ? (_cfmt.has('rewarded') || _cfmt.has('rw_interactive') || _cfmt.has('any'))
            : (_fmtReq2 === 'ai_task' ? _cfmt.has('ai_task')
              : (_fmtReq2 === 'playable' ? (_cfmt.has('playable') || _cfmt.has('rw_interactive') || _cfmt.has('interactive'))
                : (_cfmt.has(_fmtReq2) || _cfmt.has('any')))));
          if (!_covered) { _skip('no_creative_format'); continue; }
        }
      }
      // 排除受众（2026-10-24 闭环补断）：installed=排除已安装该广告主 App 的设备；
      // converted=排除已转化设备；both=两者。设备集合由转化回传链路实时维护
      // （/api/track/conversion、/api/track/mmp-postback、/api/public/conv → retarget.observeConverted）。
      // 此前该字段只在建/改计划落库、campaign_store 快照不取、热路径不读 → "排除受众"是纯配置项，
      // UI 里配了却拦不住已安装/已转化用户，再营销预算全浪费在已拥有用户上。
      const _exclAud = String(c.exclude_audience || 'none').toLowerCase();
      if (_exclAud && _exclAud !== 'none' && unitId && (await retarget.isExcluded(c.advertiser, unitId, _exclAud))) { _skip('exclude_audience_skip'); continue; }
      // 需求 v1 · E3：事件受众（正向定向）。此前受众只能按平台写死的「已安装/已转化」排除，
      // 广告主自己的业务事件（看到付费墙 / 提交过任务 / 看完激励）用不上。
      // ★ 放行纪律：设备无指纹哈希，或该媒体未接 SDK（拿不到事件）时一律放行 ——
      //   没有数据就不能拦人，否则"选了人群 = 直接 0 曝光"，这正是 exclude_audience 吃过的亏。
      // R7：传 idReq 供 CRM 人群包按设备身份（IDFA/GAID/邮箱哈希→canonical）匹配；
      // 事件受众在 fp 为空时 matchAudience 内部原样放行，行为不变
      if (Number(c.audience_id) > 0 && !(await eventDict.matchAudience(c.audience_id, _sdkFp, _sdkPub, idReq))) { _skip('audience_mismatch'); continue; }
      // 再营销：campaign 开启 retarget 时，只对「近 N 天见过本广告主广告」的设备参竞（设备级受众分群池，跨 worker 共享）
      if (Number(c.retarget) === 1 && !(await retarget.inPool(c.advertiser, unitId, c.retarget_window_days))) { _skip('retarget_skip'); continue; }
      // 兴趣定向：与自动采集的 app 类目/关键词 + 身份图谱设备兴趣画像匹配
      // （2026-10-24 起：含品类图谱邻接命中与无信号兜底，画像读 audience_signal/内存累加器）
      if (!interestTargetMatch(c.interest_target, ctxCat, ctx.keywords,
        await identity.interestProfileOf(unitId, 8).catch(() => []))) { _skip('interest_mismatch'); continue; }
      // Lookalike 相似人群：目标是与「见过本广告主广告的设备」画像相似的新设备。
      // 用 lookalikeMatchShared（mem 种子 + Redis 跨 worker 共享 + 60s 缓存）替代原进程内匹配——
      // 4 worker 集群下原版只有"记录曝光那个 worker"能命中，流量时有时无。
      if (Number(c.lookalike) === 1 && !(await retarget.lookalikeMatchShared(c.advertiser, reqOs(br), ctx.country))) { _skip('lookalike_skip'); continue; }
      // ── A2：空创意在候选阶段就出局（需求 v1）──
      // 此前赢家素材体为空时仍照常成交并记账，SDK 只能 collapse('empty_adm') 且没有原因 ——
      // 账在动、钱在扣、用户什么都没看到，媒体与广告主两边都无法解释这笔钱，最伤信任。
      // 判空口径：计划绑定的过审素材 content，或计划自带的兜底 creative_html；
      // 两者都空时再看跨格式兜底（anyHtmlCreativeOf：banner 创意可服务原生/插屏等 HTML 位）——
      // 三处都空才算"无内容可投"。只毙"真没内容"，不毙"有内容只是格式标签不匹配"的库存。
      // 2026-10-27 修复：视频/可玩类素材的载体是 media_url（mp4）而非 content——
      // 此前判空只看 content，导致"广告主上传了视频素材但无 HTML 文案"的计划
      // 被误判 CREATIVE_EMPTY 踢出全部竞拍（走查实测：激励位 15 条视频素材 0 参战）。
      {
        const _cv0 = campaignStore.creativeOf(c.id);
        if (!String((_cv0 && (_cv0.content || _cv0.media_url)) || c.creative_html || '').trim()) {
          // allowText：原生位只要求真实文案（标题/短正文），不要求 HTML
          const _alt = await anyHtmlCreativeOf(c.id, true);
          if (!(_alt && (_alt.content || _alt.textOnly || _alt.media_url))) { _skip('creative_empty_precheck'); continue; }
        }
      }
      // ── 格式能力预检（2026-10-28，与 routes_ssp 成交预检同口径）──
      // 计划声明的 ad_formats 是"想投什么"，名下过审素材的格式才是"能投什么"：
      // rewarded-only 计划（如 #117，关联表绑 4 条视频）此前能在 ai_result 位一路胜出，
      // 到成交前才被 empty_adm 拒绝——赢家白算、请求 no-bid，成交率与媒体体验双输。
      // push 内容在 ext.push、rewarded 有平台兜底视频，均豁免（与成交预检豁免口径一致）。
      {
        const _fmtCap = String((imp.ext && imp.ext.ad_type) || 'banner').toLowerCase();
        if (_fmtCap !== 'push' && _fmtCap !== 'rewarded') {
          const _fmts = campaignStore.formatsOf(c.id);
          const _hasHtmlFallback = String(c.creative_html || '').trim().length > 30;
          if (!_hasHtmlFallback && !(_fmts && (_fmts.has(_fmtCap) || _fmts.has('any')))) { _skip('creative_format_mismatch'); continue; }
        }
      }
      // 底价过滤前移：低价计划不做无用的相关性/ML 计算（原 SQL 的 budget_micros>=floor 预裁，改为内存等价）
      if (Math.min(Number(c.target_cpm_micros) || 0, Number(c.budget_micros) || 0) < floorMicros) { _skip('below_floor_precheck'); continue; }
      const rel = lrRelevance(c, ctx, campaignStore, floorMicros);   // 同步多特征 LR（无 I/O）
      // 2026-11-08：AI 交互特征不再作为【实时乘子】加进 score。
      // categoryBoost(cge*0.25) 是人工系数，且经 bidAdjust=(1+0.5*score) 真实改出价；
      // 没有标签证明它该多大，又会成为可博弈的坐标。现在 score 只由 LR 相关性决定，
      // boost 与打断成本仅作为影子观测字段留在 cand 上，并随 bid_win_ai_feature 进训练特征。
      const score = rel.score;
      const _aiBoost = _ai ? aiInteraction.categoryBoost(campCat, _ai.signals) : 0;
      // P1 品牌安全：广告主策略（bcat/badv/GARM 分级）未通过 → 不参竞
      const bpol = campaignStore.policyOf(c.id) || { garmMaxTier: 4 };   // 预计算进快照，同步读取
      const bs = brandSafety.preBid(br, bpol, { ...bsCtx, iab: bsSupply.iab });
      if (bs.block) {
        _skip('brand_safety_skip');
        if (bs.reasons.some(r => r.code === 'GARM_FLOOR' || r.code === 'GARM_TIER')) brandSafety.logEvent(c.id, bsCtx.publisher, bs.reasons[0]).catch(() => {});
        continue;
      }
      // P1 Pacing v2：时段(daypart) → 频控(freq cap) → 预算节奏（含按流量曲线的软着陆系数）
      const spent = campaignStore.spendOf(c.id);   // 预计算进快照，同步读取
      // 创意级频控（scope=creative）必须拿到真实创意 id 才有意义：此前硬传 0，
      // key 恒为 "cid:creative:"，等于把"按创意限频"降级成"按计划限频"且永不命中判定分支。
      // 取数优先级：计划锁定素材 creative_id → 该计划已过审创意列表首个（快照内，零 I/O）。
      const _cids = campaignStore.creativeIdsOf(c.id);
      const _crId = Number(c.creative_id) || (_cids.length ? _cids[0] : 0);
      const gate = await pacing.gate(c, spent, { deviceId: unitId, userId: idReq.ids.login_id, creativeId: _crId, sessionId: reqSessionId(br) }, { delivery: campaignStore.deliveryOf(c.id) });
      if (!gate.ok) { _skip(gate.reason === 'FREQ_CAP' ? 'freq_cap_skip' : (gate.reason === 'FREQ_CAP_SESSION' ? 'freq_cap_session_skip' : (gate.reason === 'OUT_OF_DAYPART' ? 'daypart_skip' : 'pacing_skip'))); continue; }
      // Auto-bid（出价侧）：bid = 基础出价 × multiplier(时段×形态×市场×价值档)。
      // 未启用 / 未配置 / 缓存未预热 / 任何异常 → 恒为 1，绝不影响这条热路径。
      const _abMult = __K.autoBid.multSync(c.id, {
        hour: new Date().getHours(),
        format: (imp.ext && imp.ext.ad_type) || 'banner',
        country: ctx.country || '',
        // 价值档：客户端可经 imp.ext.value_tier 显式指定；否则 tierSync（pLTV 档优先，
        // 未学习/不达标时回落规则版近似 valueTierFor —— 2026-10-24 接入 pLTV，见 auto_bid.ltvTierOf）。
        value_tier: (imp.ext && imp.ext.value_tier) || __K.autoBid.tierSync(c.id, { country: ctx.country || '', format: (imp.ext && imp.ext.ad_type) || 'banner' }),
      });
      const base = Math.round(Math.min(c.target_cpm_micros, c.budget_micros) * _abMult);
      if (base < floorMicros) { _skip('bid_below_floor'); continue; }
      // ===== 多目标预估（pCTR / pCVR / pLTV）→ 出价 → 一价拍卖 shading =====
      const mlCtx = {
        campaign: c, cat: campCat, ctxCat, relScore: score,
        kwOverlap: score, format: (imp.ext && imp.ext.ad_type) || 'banner',
        geo: ctx.country, deviceType: (br.device && br.device.devicetype) || 0,
        floorMicros, targetCpm: c.target_cpm_micros, bidMicros: base,
        publisher: bsCtx.publisher, creativeId: 0,
        noPersonalization: !!(br.ext && br.ext.no_personalization),
        // 真实历史表现计数（2026-11-04 数据飞轮）：campaign_store 快照内取近 7 天 曝光/点击/转化。
        // 此前硬编码全 0 → campaign_ctr/campaign_cvr 特征与 pCVR 物理平滑兜底永远等于先验常数。
        stats: campaignStore.statsOf(c.id),
        behavior: _beh,                                   // v4 行为特征（缺失=全 0，冷启动中性）
        // 2026-11-08：AI 交互特征进入在线决策向量（ML_FEATURE_V5_ONLINE=1 时生效）。
        // 必须传原始 imp.ext.ai_signals —— AI_FEATURES 的字段名与它一致；_ai 是阶段判定结果，
        // 字段名不同不能替代。缺失时 6 维全 0（冷启动中性），不编造状态。
        aiSignals: (_aiRaw && typeof _aiRaw === 'object' && !Array.isArray(_aiRaw)) ? _aiRaw : null,
        hour: new Date().getHours(),
      };
      const mx = ml.fs.compute(mlCtx);                    // 本次决策用的 v4 特征向量：随胜出行落 bid_win_log.feat_ml，
      const pred = ml.mo.predict(c.id, mx);               // 点击/转化回流时 attachLabel 用它回填带标签样本（学习也从它来）
      // 价值塔冷启动先验（2026-11-08，默认关闭）：LTV_PRIOR 未设时本调用立即返回，
      // 不读文件、不改 pred。shadow 模式只在 pred 上留痕（出价不变）；apply 仅对
      // provenance=real-db-reallog 的产物生效，因此当前竞赛集产物永远只是 shadow。
      // 位置必须在神经网覆盖之前：神经网会重算 expected_value_micros，顺序反了会把先验算术覆盖掉。
      ml.mo.applyLtvPrior(pred, { platform: reqOs(br), country: ctx.country, industry: campCat });
      // 离线预训练权重接入在线：用真实公开集训(cold-start 先验)的 pCTR/pCVR 覆盖 LR 先验
      // v3：把本次请求的 AI 交互特征透传给神经模型（与导出/训练侧同口径）
      const np = neuralBridge.predict(c, { base, format: (imp.ext && imp.ext.ad_type) || 'banner', hour: mlCtx.hour, ai: _ai });
      if (np) {
        // 神经网【未校准】原始分：随胜出行落库，供 refitCalibration 拟合 neural:* 校准器。
        // 神经输入是字符串稀疏字段，事后无法从 29 维特征向量反推，只能决策时刻留痕。
        // ⚠即使当前没有可用校准器 / 引擎禁用（np.pctr=null，走 LR 出价）也要留痕：
        // 否则永远没有拟合样本 → neural:* 永远拟合不出来，形成死锁。
        // ⚠但 raw 为 NULL 时不要伪造 {ctr:null,cvr:null} 对象：下游会把它当成一次有效决策。
        const nnPair = nnTrace.rawPair({ ctr: np.raw_ctr, cvr: np.raw_cvr });
        if (nnTrace.hasUsablePair(nnPair)) pred.nnRaw = nnPair;
        // 放行闸门（需求 R1）：校准器拟合出来 ≠ 允许用神经分出价。
        // 只有基线把 neural_v2_weight 签收为 active 时才采纳；未签收时 np 照常产出、
        // raw 照常落库（校准样本流不断，死锁不复发），但 pred 一个字节都不改。
        if (np.pctr != null && np.pcvr != null && releaseGate.allow('neural_bidding')) {
          pred.pctr = np.pctr; pred.pcvr = np.pcvr; pred.pctcvr = np.pctr * np.pcvr;
          pred.expected_value_micros = Math.round(np.pctr * np.pcvr * (pred.pltv_micros || 0));
          pred.neural = true;
        }
      }
      // 【P1 模型兜底：pCVR/pCTR 平滑与物理边界】
      // 走查发现平台级 53 转化 / 11 点击 = 481.8% 的物理不可能漏斗，根因之一是模型在样本稀薄时
      // 直接吐 0 或越界值，导致下游 pCVR/pCTCVR 被 0 污染、转化数超过点击数。
      // 现加两道兜底：① Laplace 平滑（行业先验 α=1, β=10，即无样本时先验 CVR=9.1%）
      //   —— 广告业常规先验区间 2%~15%，此处取中位；② 硬性边界裁剪到 (0, 1]，绝不吐 0 或 >1。
      // 这样即使计划 0 样本，出价侧也不会因 pCVR=0 而彻底不参与，或因越界值算出离谱出价。
      const PRIOR_ALPHA = 1, PRIOR_BETA = 10;
      const cImps = Number(mlCtx.stats && mlCtx.stats.cImps) || 0;
      const cConv = Number(mlCtx.stats && mlCtx.stats.cConv) || 0;
      const smoothedCvr = (cConv + PRIOR_ALPHA) / (Math.max(cImps, 0) + PRIOR_ALPHA + PRIOR_BETA);
      const clamp01 = (x) => Math.max(1e-6, Math.min(1, Number(x) || 0));
      pred.pcvr = clamp01((pred.pcvr > 0 && isFinite(pred.pcvr)) ? pred.pcvr : smoothedCvr);
      pred.pctr = clamp01(pred.pctr);
      pred.pctcvr = clamp01((pred.pctcvr > 0 && isFinite(pred.pctcvr)) ? pred.pctcvr : (pred.pctr * pred.pcvr));
      const goalType = String(c.goal_type || 'CPM').toUpperCase();
      const goal = goalType === 'ROAS' ? { type: 'ROAS', targetRoas: Number(c.target_roas) || 1, targetCpmMicros: base }
        : goalType === 'CPA' ? { type: 'CPA', targetCpaMicros: Number(c.target_cpa_micros) || base, targetCpmMicros: base }
          : { type: 'CPM', targetCpmMicros: base };
      // 【P0 兜底：出价上限】原 maxBidMicros = min(target_cpm, budget) * 3，允许出价到目标 CPM 的 3 倍，
      // 叠加 bidAdjust 各系数（相关性 1.5 × perfFactor 1.3 × goalMultiplier 1.3 = 2.535 倍）后，
      // 实际出价可达目标 CPM 的 6~7 倍（走查发现"出价比目标 CPM 高 6 倍"）。
      // 现按出价目标分级设限：
      //   CPM 目标 → 严格不超过 target_cpm（广告主已设定目标，越界即违背预算承诺）
      //   CPA/ROAS 目标 → 允许最高 2 倍 target_cpm（目标导向出价本身需要溢价换转化，但 3 倍以上属失控）
      // IMPRESSIONS 档与 CPM 同限（排期语义，出价按 CPM 基准，不做目标溢价）
      const bidCeiling = base * (goalType === 'CPM' || goalType === 'IMPRESSIONS' ? 1.0 : 2.0);
      const bd = ml.mo.bidFor({
        pred, goal, floorMicros,
        maxBidMicros: Math.min(Math.min(Number(c.target_cpm_micros) || 0, Number(c.budget_micros) || 0) * 2, bidCeiling),
        // 学习化 eCPM：把「近 7 天点击→转化」表现折算成出价系数(0.7~1.3)真正乘进出价，
        // 打通「转化数据 → 出价」闭环。此前 perfFactor 定义了却从未被调用（死代码），
        // 导致"按历史转化自动校准出价"这最关键的一环是断的。
        bidAdjust: (gate.bidAdjust || 1) * (1 + 0.5 * score) * (campaignStore.perfOf(c.id) || 1) * (campaignStore.goalMultOf(c.id) || 1),
      });
      // 一价拍卖（br.at=1）才需要 shading；二价下 shading 只会降低胜率
      const shaded = bidEng.shade({
        valueMicros: bd.bidMicros, floorMicros, ctx: { publisher: bsCtx.publisher, format: mlCtx.format, country: ctx.country },
        auctionType: Number(br.at || 2),
      });
      // 【P0 兜底：出价硬上限】shading 之后再做一次硬裁剪，确保最终出价绝不越过分级上限，
      // 无论 bidFor / shading 内部如何放大。这是预算承诺的最后防线。
      const _shadedBid = shaded.skipped ? 0 : (shaded.bidMicros || bd.bidMicros);
      const bidMicros = Math.min(_shadedBid, bidCeiling);
      if (bidMicros <= 0) { _skip('bid_shading_skip'); continue; }
      // 广告主出价底价（bid_floor_micros，默认 0=不限）：低于底价不参竞，保量并守住 eCPM
      if (Number(c.bid_floor_micros || 0) > 0 && bidMicros < Number(c.bid_floor_micros)) { _skip('bid_floor_skip'); continue; }
      // 旧模型出价仅作灰度/回退对照，不参与决策；且移出热循环，只对最终赢家算一次
      // （原先对全部候选各算一次 featureVector+modelMul，纯属浪费 CPU）
      const cand = {
        c, bidMicros, score, source: rel.source,
        mx,   // 决策向量（与 pred 同一 compute 结果）——胜出后进 bid.ext.feat_ml，数据飞轮标签回填的数据源
        pcvr: pred.pcvr, pctr: pred.pctr, pltv: pred.pltv_micros, pctcvr: pred.pctcvr,
        // ROAS 计划的价值预估算子不是模型，必须在响应里如实标注（见 roas_gate.js）。
        pltvSource: roasGate.pltvSourceOf(String(c.goal_type || '').toUpperCase()),
        neural: !!pred.neural,   // 是否由神经预估驱动（回落 LR 时为 false），用于响应可解释性
        nn: pred.nnRaw || null,  // 神经原始分（未校准），胜出后进 bid.ext.feat_nn → ml_feature_log.nn_*_raw
        // 价值先验留痕：shadow 时出价不变，但可审计「若采用先验会是多少」；apply 时实为已生效值。
        pltvPrior: pred.pltvPrior || null, pltvShadow: pred.pltvShadow || null,
        shade: shaded.shade, pWin: shaded.pWin, basis: bd.basis, bidAdjust: gate.bidAdjust, lowRel: score < __K.MIN_RELEVANCE,
        // 品类分层与数据驱动亲和度（默认 1.0）；AI 两个人工系数只留痕，不参与 score / UX_cost。
        catTier, catAffinity,
        aiCategoryBoost: _aiBoost, aiInterruptionCost: _ai ? _ai.interruption_cost : 0,
      };
      // ===== 模块 C：eCPM' 交付引擎 —— 从"比价格"升级为"比交付" =====
      // D 交付系数：当日预算消耗进度(快照内 spend / daily_cap)、目标达成概率(由 goalMultiplier 反推实测 CPA)、归因回传完整度
      const _dayBudget = Number(c.daily_cap_micros) > 0 ? Number(c.daily_cap_micros) : Number(c.budget_micros) || 0;
      const _gm = Number(campaignStore.goalMultOf(c.id)) || 1;
      const _tgtCpa = Number(c.target_cpa_micros) || 0;
      const _goalUp = String(c.goal_type || '').toUpperCase();
      const _tgtRoas = Number(c.target_roas) || 0;
      const _perf = Number(campaignStore.perfOf(c.id)) || 1;
      // 2026-11-08：影子观测的两次 DB await 从热路径移除。
      // 同步读 5min 缓存；miss 时用中性默认并 fire-and-forget 补热（下次请求命中）。
      // 原本每个候选 await 两次 SQL 是 p50 抖动主因，而这组因子在 ECPM_PRIME_RANK=0 时
      // 只喂影子分数、根本不决定真实赢家。语义最多滞后 5 分钟（与既有缓存 TTL 一致）。
      const _mmpCached = mmpAttribPeek ? mmpAttribPeek(c.advertiser) : null;
      if (!_mmpCached && mmpAttrib && !_warmIO.mmp.has(c.advertiser)) {
        _warmIO.mmp.add(c.advertiser);
        mmpAttrib(pool, c.advertiser).catch(() => {});
      }
      const _mmpQ = _mmpCached || { hasMmp: !!c.attribution_partner, attribRate: c.attribution_partner ? 0.8 : 0.6 };
      const _pq = (landingHealthPeek && c.landing_url) ? landingHealthPeek(c.landing_url) : null;
      if (!_pq && landingHealth && c.landing_url && !_warmIO.url.has(c.landing_url)) {
        _warmIO.url.add(c.landing_url);
        landingHealth.pageQualityFor(pool, c.landing_url).catch(() => {});
      }
      const _primeInput = deliveryEngine.primeScoreOf({ c, bidMicros, score, pctr: pred.pctr, pcvr: pred.pcvr }, {
        pageQuality: _pq ? _pq.pageQuality : undefined,
        budgetMicros: _dayBudget, spentMicros: spent, elapsedFrac: dayElapsedFrac(),
        targetCpaMicros: _tgtCpa,
        actualCpaMicros: (_tgtCpa > 0 && _gm > 0) ? Math.round(_tgtCpa / _gm) : 0,
        // tROAS（P1）：ROAS 计划的「实际 ROAS」= goalMultiplier × 目标。goalMultiplier 在 campaign_store
        // 内用「近 3 天转化回传金额 / 消耗」对目标做过 clamp(0.3~1.3)；gm=1 视为无有效信号 → 传 0
        // 回落中性 0.75，避免把冷启动 ROAS 计划误判成"刚好达标"(0.5) 而系统性降权。
        targetRoas: (_goalUp === 'ROAS' && _tgtRoas > 0) ? _tgtRoas : 0,
        actualRoas: (_goalUp === 'ROAS' && _tgtRoas > 0 && _gm !== 1) ? +(_gm * _tgtRoas).toFixed(4) : 0,
        // P0-1（2026-10-27 排期）：D 因子归因完整度真实化 —— 此前硬编码 0.8/0.6，
        // BP 承诺"回传完整度进排序"未兑现。mmpAttrib(mmp_hub.attribOf) 按广告主算
        // 近 7 天 inbound 回传匹配率（5min 缓存）；异常回落计划级 attribution_partner 旧兜底。
        hasMmp: (_mmpQ.hasMmp || !!c.attribution_partner), attribRate: _mmpQ.attribRate,
        format: (imp.ext && imp.ext.ad_type) || 'banner',
        garmTier: (bpol && bpol.garmMaxTier) || 4, authStatus: 'unknown', bsBlocked: false,
        vertical: c.app_category,                                  // 垂类决定 D/C/UX 的参考参数
        behaviorScore: Math.max(0, Math.min(1, (_perf - 0.7) / 0.6)), // 历史表现系数 → 行为回流分
        // 2026-11-08：AI 打断成本是人工时刻系数（0.15 + depth*0.5 + …）乘 uxCost 的 0.30，
        // 无标签校准的实时乘子已下线为影子特征（cand.aiInterruptionCost）。传 0 = 不再影响 UX_cost；
        // eCPM′ 本身仍在 shadow，切正赛另有 5000 影子样本门槛。
        interruptionCost: 0,
      });
      cand.ecpmPrime = _primeInput.score;
      cand.ecpmPrimeDetail = _primeInput.detail;
      // 相关性达标优先；不足时进入兜底（仍出价并标记 lowRel 便于风控/回收），绝不空跑合法请求
      // 品类分层：strict（同品类/多品类交集/'all'）永远压过 adjacent（邻接准入）；
      // 同一层内只比 eCPM′（或出价）。人工边权已移除，默认不乘任何品类权重。
      // 平局随机（行业标准 tie-break，2026-10-31）：出价与估算完全相同时，不能让排在前面的
      // 候选人永远胜出 —— 那样「优先级」事实上由名单/行序决定，而非引擎判断（实测：7 条同靶价
      // 计划里永远只有第 1 条拿到曝光，其余 6 条一次也没投出去）。
      // 幅度 ±.3%：只影响名次，不影响成交价（二价仍按第二名的真实出价清算）。
      const _tieJitter = () => 1 + (Math.random() - 0.5) * 0.006;
      // GEO 服务灰度：显式列名的媒体域名让 page_quality 真实参与排序（健康分→赢家）。
      // 全站正赛仍需 ecpm_prime 签收 + 5000 影子样本；灰度不绕过门禁，只影响列名域名。
      const _geoGray = geoQualityGate.applies(process.env, bsCtx && bsCtx.publisher);
      // CAT_AFFINITY_APPLY 未开时 catAffinity 恒为 1 → 排序完全由引擎决定；
      // 开启后也只使用样本达标的经验 lift，绝不再用人工边权或 0.55 兜底。
      const _usePrime = deliveryEngine.ON.rank || _geoGray;
      const _rankOf = (x) => (Number(_usePrime ? x.ecpmPrime : x.bidMicros) || 0)
        * (Number(x.catAffinity) || 1) * _tieJitter();
      const _tierRank = (x) => (x && x.catTier === 'strict') ? 1 : 0;
      const _better = (a, b) => !b || (_tierRank(a) !== _tierRank(b) ? _tierRank(a) > _tierRank(b) : _rankOf(a) > _rankOf(b));
      if (score >= __K.MIN_RELEVANCE) {
        if (_better(cand, best)) best = cand;
        // shadow 对照：始终记录"若按 eCPM′ 排序赢家是谁"，用于评估是否值得开启
        if (!bestPrime || cand.ecpmPrime > bestPrime.ecpmPrime) bestPrime = cand;
      } else if (_better(cand, fallback)) fallback = cand;
      if (cand.catTier === 'adjacent') cache.incr('cat_adjacent_fallback');
    }
    metrics.observe('dsp_latency', Date.now() - t0);
    cache.observe('dsp_latency', Date.now() - t0);
    best = best || fallback;   // 兜底：相关性不足的合规库存也能应答，避免 demo/通用请求空跑
    // 模块 C 双跑对照（默认）：真实赢家仍由既有规则产生，只统计"eCPM′ 会选出不同赢家"的比例。
    // 直接改名次是拿全站流量做无对照实验；先跑一段 shadow，看 diff/same 与 eCPM 变化再按垂类灰度。
    const _geoGrayOut = geoQualityGate.applies(process.env, bsCtx && bsCtx.publisher);
    if (best && !(deliveryEngine.ON.rank || _geoGrayOut)) {
      if (bestPrime && bestPrime.c.id !== best.c.id) {
        cache.incr('ecpm_prime_shadow_diff');
        cache.shadowStat('ecpm_prime_shadow_diff');   // 跨 worker / 跨重启汇总（Redis HINCRBY，见 cache.js）
      } else {
        cache.incr('ecpm_prime_shadow_same');
        cache.shadowStat('ecpm_prime_shadow_same');
      }
    }
    if (best && _geoGrayOut) cache.incr('geo_quality_gray_hit');
    // 模块 D：定向可审计 —— 每次使用了实时意图的请求都留下"用了哪些信号 + 授权依据"，
    // 记录里不含任何用户标识，可直接向广告主/媒体/监管出示。
    if (_intentTok) {
      intentPrivacy.logTargeting({
        reqId: String(br.id || ''), publisher: bsCtx.publisher, appBundle: (br.app && br.app.bundle) || '',
        signals: { app_category: ctx.app_category, country: ctx.country, hour: new Date().getHours(), keywords: ctx.keywords },
        consentBasis: rtIntent ? ('intent_token:' + (rtIntent.source || 'server')) : 'context_only',
        intentToken: _intentTok, intentTags: (rtIntent && rtIntent.tags) || [],
        campaignId: best ? best.c.id : 0, served: !!best,
      }).catch(() => {});
    }
    // E3：no-bid 响应也带 intent_rt —— "采了要喂"是采集→消费的闭环，与本次有没有广告胜出无关。
    // 媒体排查"我埋的点你吃到没有"不能依赖恰好有一条能胜出的计划（零余额/审核中/底价过高都会全场 no-bid）。
    if (!best) {
      // 2026-11-06：把「为什么没广告」从一堆计数器折成稳定、真实、可执行的原因清单。
      // 不新增任何判断、不改变决策，只把本次已经观测到的状态说清楚：冷快照、请求未自报品类、
      // 该品类桶里没有库存、底价过高的真实数字，以及每条 _skip 的真实计数。
      // candidates=0 时计数器全是 0，旧响应等于「没有原因」—— 这是排障最大的黑洞。
      let _snapCats = [], _snapCampaigns = -1, _snapReady = null;
      try {
        _snapReady = campaignStore.ready();
        const _snap = campaignStore.snapshot ? campaignStore.snapshot() : null;
        if (_snap && _snap.byId) _snapCampaigns = _snap.byId.size;
        if (_snap && _snap.byCat) _snapCats = Array.from(_snap.byCat.keys());
      } catch (e) {}
      // ⚠ context 会被挂进 _nbr 一起 JSON 序列化，绝不能把 counters 指回 _nbr 自身（循环引用）。
      // summarize 需要计数时由调用方显式传；context 只保留可序列化的观测状态。
      const _diagState = {
        candidates: _nbr.candidates,
        ctxCats: Array.from(ctxCats),
        snapshotReady: _snapReady, snapshotCampaigns: _snapCampaigns, snapshotCats: _snapCats,
        floorCny: floorMicros / 1e6, maxTargetCpmCny: _maxTargetCpmCny,
      };
      const _diag = noBid.summarize(Object.assign({ counters: _nbr }, _diagState));
      _nbr.reasons = _diag.reasons;
      _nbr.primary = _diag.primary;
      _nbr.summary = _diag.summary;
      // context 供 SSP 空拍分支追加库级统计后重算（同一份判定，不在两处各写一套）
      _nbr.context = _diagState;
      return {
        id: br.id, seatbid: [], nbr: 2,
        ext: {
          no_bid_reasons: _nbr,
          intent_rt: rtIntent ? { source: rtIntent.source, tags: rtIntent.tags, topic: rtIntent.topic } : null,
        },
        note: _diag.summary,
      };   // nbr=2 无效竞价请求（无广告可投）
    }
    // 可选（默认关，AI_AD_RESPECT_MOMENT=1 开启）：服务端直接尊重交互阶段判定 ——
    // 深度工作/卡顿时即便有广告也不下发 AI 原生位。默认只"建议、不阻断"，
    // 避免突然改变线上变现行为；由 SDK/媒体拿到 should_serve=false 自行决定不拉。
    if (_ai && !_ai.should_serve && process.env.AI_AD_RESPECT_MOMENT === '1'
      && /^ai_/.test(String((imp.ext && imp.ext.ad_type) || ''))) {
      cache.incr('ai_moment_block');
      return { id: br.id, seatbid: [], nbr: 2, ext: { ai_interaction: _ai, note: 'AI 原生位尊重交互阶段：此刻不建议打扰（deep_work/frustrated）' } };
    }
    // 旧模型对照特征/系数只对赢家算一次（热循环内已对全部候选移除重复计算）
    best.fx = bidModel.featureVector(best.c, { ...ctx, _relScore: best.score });
    best.modelMul = bidModel.modelMul(best.c.id, best.fx);
    // P1 创意引擎：该 campaign 有多个 active 创意时做 A/B 选版（Thompson Sampling 自动优选）
    // 计划↔素材库 强关联：若计划锁定了 creative_id，优先下发该素材库创意（并绑定到本计划）
    let cv = null;
    if (best.c.creative_id) cv = campaignStore.creativeOf(best.c.id);   // 预计算进快照，同步读取（替代原 per-请求 DB 查询）
    if (!cv) cv = await creativeAb.pick(best.c.id, (imp.ext && imp.ext.ad_type) || 'banner').catch(() => null);
    // 跨格式兜底（与候选阶段 anyHtmlCreativeOf 同一助手）：creativeAb 按格式没选到、
    // creative_html 也为空时，用该计划的真实 HTML 创意（banner→原生/插屏等），
    // crid 归因到真实创意 —— 此前这种计划即使过了 precheck，这里 adm 仍为空，到 SSP 层被覆盖成占位模板。
    if (!cv && !String(best.c.creative_html || '').trim()) {
      const _alt = await anyHtmlCreativeOf(best.c.id);
      if (_alt && _alt.content) {
        cv = { id: _alt.id, title: _alt.title, type: _alt.type, format: _alt.format,
          content: _alt.content, landingUrl: _alt.landing_url, crossFormat: true };
        cache.incr('creative_cross_format_pick');
      }
    }
    const adm = cv ? (cv.content || best.c.creative_html) : best.c.creative_html;
    const crid = cv ? String(cv.id) : String(best.c.id);      // crid=创意版本 id → 后续统计可归因
    const landing = (cv && cv.landing_url) || best.c.landing_url;
    // 【2026-10-24 闭环补断】再营销池入池时机已从这里移到「成交之后」：
    // 原先在 scoreOwnDemand 选出胜者时即入池，但此时还没扣费 —— 余额不足被拒（nbr:3）的竞价
    // 也已入池，池子含未成交曝光，再营销与 lookalike 种子都被污染。
    // 现在：① SSP 路径扣费确认后入池（见 /ssp/bid 胜出处理）；② /ssp/click 点击入池。
    // /openrtb2/bid（无计费演示端点）不再入池 —— 未成交曝光不进受众池。
    // B1：裸 <a>（无 href / href="#"）在此补成标准 lurl，保证点击一定跳得走。
    // 2026-10-24 修复：这里此前直接引用了【路由作用域】的 publisher 变量，
    // scoreOwnDemand 内并不存在 → 候选活到胜者拼装阶段即 ReferenceError，
    // 被 catch 吞成无出价（表现为"有库存有预算但全场 no-bid"）。就地取请求侧域名。
    // 曝光 ID 必须每次胜出唯一：此前直接回传请求里的 imp.id（SDK slot id 固定，如 'slot-1'），
    // 所有胜出行共享同一个 imp_id → 点击/转化去重、发奖防重放全部互相误伤，闭环数据被全局去重挡死。
    // 现在引擎生成唯一 impid（SDK/SSP 下游全部以 bid.impid 为准），请求侧原始 id 放 ext.req_imp_id 供 SSP 反查 imp。
    // ⚠ _impid 已在上面（AI 特征落库之前）生成，这里直接用 —— 两处各生成一次会导致
    //   特征缓冲的键与胜出行 imp_id 不一致，特征一行都落不了库。
    // 出价透视：把本次胜出的出价明细快照给计划（内存），/api/campaign/:id/bid-insight 读取
    campaignStore.noteBid(best.c.id, {
      bid_micros: best.bidMicros, basis: best.basis, shade: best.shade, p_win: best.pWin,
      bid_adjust: best.bidAdjust, model_mul: Number(best.modelMul.toFixed(3)),
      pctr: Number(best.pctr.toFixed(4)), pcvr: Number(best.pcvr.toFixed(4)), pctcvr: Number(best.pctcvr.toFixed(6)),
      pltv_micros: best.pltv, rel_score: Number(best.score.toFixed(3)),
      ecpm_prime_micros: best.ecpmPrime != null ? best.ecpmPrime : null,
      ad_unit_id: String((imp.ext && (imp.ext.ad_unit_id || imp.ext.adUnitId)) || imp.tagid || ''),
      ad_format: String((imp.ext && imp.ext.ad_type) || 'banner'), impid: _impid,
    });
    const _rwAdm = ensureClickableAdm(adm, {
      impid: _impid, cid: Number(best.c.id) || 0,
      publisher: _skipPub,
      adUnitId: imp.ext && imp.ext.ad_unit_id ? String(imp.ext.ad_unit_id) : '',
      landingUrl: String(landing || ''),
    });
    if (_rwAdm.rewritten > 0) { try { cache.incr('cta_rewrite_total'); } catch (e) {} }
    return {
      id: br.id,
      seatbid: [{
        seat: 'zhuque',
        bid: [{
          id: 'bid1', impid: _impid, price: best.bidMicros,
          adm: _rwAdm.adm, crid, cid: String(best.c.id),
          ext: {
            req_imp_id: String(imp.id || ''),
            // 探索场标记：本次胜出发生在"只有冷启动计划参竞"的探索场（保底机制可审计）
            ...(exploreRound ? { explore: true, cold_start: true } : {}),
            // B1：本条 adm 里被平台补了几个可点链接（不是广告主自己写的）——可自查，不静默
            ...(_rwAdm.rewritten > 0 ? { cta_rewrite: { count: _rwAdm.rewritten, to: '/win?k=l' } } : {}),
            cid: best.c.id, advertiser: best.c.advertiser || '',
            intent_score: best.score, intent_source: best.source,
            model_mul: Number(best.modelMul.toFixed(3)), pcvr: Number(best.pcvr.toFixed(4)), feat: best.fx, landing,
            // ml 决策向量（29 维 v4）：回流侧 attachLabel/学习的特征源。旧 feat 是旧单模型 8 维向量，
            // 与 ml 特征空间不同维度——此前标签回填按 29 维闸门校验 feat，静默全挂（79% 转化进不了模型）
            feat_ml: Array.isArray(best.mx) ? best.mx : null,
            // 神经网原始分（未校准）：与 feat_ml 同理，落库后作为 neural:* 校准器的拟合样本。
            feat_nn: best.nn || null,
            variant_id: cv ? cv.id : null,
            adm_type: (imp.ext && imp.ext.ad_type) || (cv ? cv.format : 'html'),
            ad_format: cv ? String(cv.format) : (best.c.format || 'html'),
            // 新增：多目标预估与 shading 可解释字段（买方/广告主审计用）
            pctr: best.pctr, pctcvr: best.pctcvr, pltv_micros: best.pltv,
      // ROAS 出价时如实标注「价值预估不是模型」，避免把常数先验当成可承诺的 LTV。
      pltv_source: roasGate.pltvSourceOf(String((best.c && best.c.goal_type) || '').toUpperCase()),
            // 价值先验留痕（仅 LTV_PRIOR 开启时非空）：shadow=未参与出价，apply=已替换冷启动常数。
            // 明示 provenance，买方/审计能看出这个水位是竞赛集蒸馏的标量先验还是自有回传。
            pltv_prior: best.pltvPrior || null,
            pltv_prior_shadow: best.pltvShadow || null,
            neural: !!best.neural,   // 明示本次 pCTR/pCVR 来自神经预估还是 LR 先验（可审计）
            bid_basis: best.basis, shade: best.shade, p_win: best.pWin, bid_adjust: best.bidAdjust,
            canonical_id: idRes.canonicalId, garm_tier: bsSupply.garmTier,
            // 模块 C：eCPM′ 排序分明细（买方/广告主可自查"为什么是它赢"）
            ecpm_prime_micros: best.ecpmPrime != null ? best.ecpmPrime : best.bidMicros,
            ecpm_prime: best.ecpmPrimeDetail || null,
            // 默认 shadow：明示本次 eCPM′ 是否参与决策，以及"若采用会换成谁"，便于灰度前对照
            ecpm_prime_mode: deliveryEngine.ON.rank ? 'active' : 'shadow',
            ecpm_prime_shadow: (bestPrime && bestPrime.c.id !== best.c.id)
              ? { would_win_cid: bestPrime.c.id, would_win_micros: bestPrime.ecpmPrime,
                  actual_winner_cid: best.c.id, actual_winner_bid_micros: best.bidMicros } : null,
            // 模块 D：本次是否使用了实时意图（仅当下上下文，秒级过期）
            intent_rt: rtIntent ? { source: rtIntent.source, tags: rtIntent.tags, topic: rtIntent.topic } : null,
            // AI 应用专属交互特征：本次请求的阶段判定、打断成本与建议形态（SDK 可据此决定要不要拉广告）
            ai_interaction: _ai || null,
          }
        }]
      }]
    };
  } catch (e) { console.error('[own-dsp] score error:', (e && e.stack) || e); return { _error: e.message }; }
}

  return scoreOwnDemand;
}

module.exports = { makeKernel };
