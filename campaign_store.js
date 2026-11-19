// campaign_store.js — 竞价热路径内存快照 + 倒排索引（去 DB / 去逐条 redis，冲 <10ms）
//
// 原 /openrtb2/bid 循环对每个候选 campaign 串行做 5 处异步 I/O（relevanceFor redis /
// brandSafety.policy DB / todaySpend DB / pacing.gate DB+redis / perfFactor DB）+ 胜者创意 DB，
// 单次 MySQL ~130ms，冷 miss 在并发下排队 → p99 爆到秒级。
// 这里把「活跃 campaign 集 + 各 campaign 的品牌安全策略 / 当日消耗 / 转化系数 / 节奏配置 / 绑定创意」
// 一次性批量预计算进内存（默认每 3s 刷新），并提供按 品类 / 国家 的倒排索引取候选。
// 热路径只做同步读取，零 await、零逐条查库（RTB 标准的内存拍卖架构）。
const MIN_RELEVANCE = 0.05;

let _snap = {
  byId: new Map(), byCat: new Map(), byGeo: new Map(),
  pol: new Map(), spend: new Map(), perf: new Map(), del: new Map(), cv: new Map(), gm: new Map(), cids: new Map(), cfmt: new Map(),
  st: new Map(),   // ml 特征 stats（近 7 天 曝光/点击/转化 + 计划年龄；首刷前为空 → statsOf 回落全 0）
  ts: 0, ok: false,
};
let _timer = null, _opts = null;

function _add(map, k, id) { if (!map.has(k)) map.set(k, new Set()); map.get(k).add(id); }

// 产品键 = 「产品名」（不含域名）。同产品可能经不同入口访问（dellai.xyz / www.dellai.xyz /
// 本地回环预览），域名不同不等于不同产品；而不同产品在 /tool、/landing 下一定不同名。
// 用于唯一一条结构性约束：计划落地页与请求页面属于同一个产品 = 自己买自己的曝光，
// 曝光与点击都不代表真实需求，直接不参竞（不靠任何人工白名单/排除名单）。
// 只取 /tool|/landing 后的第一段做产品名，再抹掉命名后缀（-daily / -tool / -assistant / -free …），
// 使同一产品的多个入口（/landing/tarot-daily/ 与 /tool/tarot.html）被认成同一件东西：
//   'dellai.xyz/tool/tarot.html'      → 'dellai.xyz/tarot'
//   'dellai.xyz/landing/tarot-daily/' → 'dellai.xyz/tarot'
//   'dellai.xyz/tool/astro/aries.html'→ 'dellai.xyz/astro'（12 星座站的分站页）
// 不在 /tool|/landing 下的页面（首页、/all-formats.html 等）返回 ''，即不参与此判定。
// 纯字符串函数、同步、不抛异常（热路径每次 refresh × 每个计划、每次候选过滤各调一次）。
function ownKeyOf(url) {
  const u = String(url || '').trim().toLowerCase();
  if (!u) return '';
  try {
    const p = new URL(u, 'https://invalid.local');
    if (p.protocol !== 'https:' && p.protocol !== 'http:') return '';
    const m = p.pathname.replace(/\/index\.html?$/, '').match(/^\/(?:tool|landing)\/([a-z0-9_-]+)/);
    if (!m) return '';
    const seg = m[1].replace(/\.html?$/, '')
      .replace(/-(daily|tool|assistant|free|pro|lite|app|page)$/, '');
    return seg || m[1];
  } catch (e) { return ''; }
}

// 目标反馈闭环（对标 AppLovin 的「目标达成即自动调价」）：把「实际 CPA/ROAS vs 目标」
// 换算成一个出价系数乘进出价，让 CPA/ROAS 目标不只是写进库，而是真正参与每次竞价决策。
//   CPA 目标：实际CPA > 目标 → 降价（系数<1）；实际CPA < 目标 → 涨价（系数>1，上限 1.3）。
//   ROAS 目标：实际ROAS < 目标 → 降价；高于目标 → 涨价。
//   CPM 目标 / 无转化数据 → 返回 1（不干预，避免冷启动被误伤）。
async function goalMultiplier(c) {
  const goal = String(c.goal_type || 'CPM').toUpperCase();
  if (goal !== 'CPA' && goal !== 'ROAS') return 1;
  if (!_opts || !_opts.pool) return 1;
  try {
    // 两条独立聚合，不能同层 JOIN（2026-11-19 修复扇出乘法）：
    //   旧写法把 conv 子查询（一计划一行）与 bid_win_log（一计划 N 行）JOIN，
    //   SUM(cv.amount)/SUM(cv.n) 被胜出行数放大 N 倍——实测某计划 322 次胜出，
    //   ROAS 被抬 322 倍，出价系数直接顶到 1.3 上限，等于对"看起来超高收益"的计划持续加价。
    // 同时花费只认 billable=1：重放行（billable=0）不计费，也不能算成消耗。
    const [[sp]] = await _opts.pool.query(
      `SELECT COALESCE(SUM(price_micros),0) spend FROM bid_win_log
        WHERE campaign_id=? AND billable=1 AND (is_test=0 OR is_test IS NULL)
          AND created_at > NOW() - INTERVAL 3 DAY`, [c.id]);
    const [[cv]] = await _opts.pool.query(
      `SELECT COALESCE(SUM(type='conversion'),0) conv,
              COALESCE(SUM(CASE WHEN type='conversion' THEN amount ELSE 0 END),0) value
         FROM conv_log WHERE campaign_id=? AND created_at > NOW() - INTERVAL 3 DAY`, [c.id]);
    const spend = Number(sp && sp.spend) || 0;
    const value = Number(cv && cv.value) || 0;
    const conv = Number(cv && cv.conv) || 0;
    const clamp = (x) => +Math.min(1.3, Math.max(0.3, x)).toFixed(3);
    if (goal === 'CPA') {
      const target = Number(c.target_cpa_micros) || 0;
      if (target <= 0) return 1;
      if (conv <= 0) return spend > 0 ? 0.8 : 1;      // 有消耗无转化 → 降价
      return clamp(target / (spend / conv));
    }
    const target = Number(c.target_roas) || 0;         // ROAS
    if (target <= 0 || spend <= 0) return 1;
    // conv_log.amount 口径是【元】，spend 是 price_micros——×1e6 对齐再算 ROAS
    // （此前 value/spend 被缩小 1e6，预算调优会把达标计划误判成止损，2026-10-25 修复）
    return clamp(((value * 1000000) / spend) / target);
  } catch (e) { return 1; }
}

// ── 国家码归一（2026-10-25）：计划定向写 alpha-2（CN），OpenRTB 标准是 alpha-3（CHN）──
// 两侧口径不一致时，带标准三位码的请求（真实 DSP / 部分 SDK）会因 'CHN' !== 'CN' 全场
// geo_mismatch —— 实测探针复现。统一归一到 alpha-2（与计划侧存量数据的主流写法一致）。
// 未收录的码原样返回（不猜），双向都安全：alpha-2 进 alpha-2 出。
const GEO_A3_TO_A2 = {
  CHN: 'CN', USA: 'US', GBR: 'GB', DEU: 'DE', FRA: 'FR', ITA: 'IT', ESP: 'ES', NLD: 'NL',
  JPN: 'JP', KOR: 'KR', HKG: 'HK', TWN: 'TW', SGP: 'SG', MYS: 'MY', THA: 'TH', VNM: 'VN',
  IDN: 'ID', PHL: 'PH', IND: 'IN', BRA: 'BR', MEX: 'MX', CAN: 'CA', AUS: 'AU', RUS: 'RU',
  SAU: 'SA', ARE: 'AE', TUR: 'TR', POL: 'PL', SWE: 'SE', NOR: 'NO', ZAF: 'ZA', EGY: 'EG',
  PRT: 'PT', GRC: 'GR', CHE: 'CH', AUT: 'AT', BEL: 'BE', IRL: 'IE', UKR: 'UA',
};
function normGeo(code) {
  const c = String(code || '').trim().toUpperCase();
  return GEO_A3_TO_A2[c] || c;
}

async function refresh() {
  if (!_opts || !_opts.pool) return;
  const { pool, brandSafety, pacing, todaySpend, perfFactor } = _opts;
  try {
    const [rows] = await pool.query(
      "SELECT id,advertiser,budget_micros,status,country,app_category,creative_html,landing_url," +
      "target_cpm_micros,intent_tags,intent_profile,review_status,intent_embed,daily_cap_micros," +
      "goal_type,target_cpa_micros,target_roas,is_test,creative_id,geo_country,device_type,os,bid_floor_micros,retarget,retarget_window_days,interest_target,lookalike,exclude_audience," +
      // R1 目标展示量档：快照带该列，pacing.gate 才能在热路径读到每日目标
      "COALESCE(target_impressions,0) target_impressions," +
      // 需求 v1 · E3：事件受众。快照不取该列的话，热路径拿不到 audience_id，
      // 广告主"选了人群"在竞价侧等于没选（与 exclude_audience 曾经踩过的坑同一个形状）。
      "COALESCE(audience_id,0) audience_id," +
      // 2026-10-31 起不再读取 target_units / exclude_products：
      //   计划级单元白名单与产品排除名单都是"人工规则"，会把拍卖结果写死（哪个计划能赢在
      //   请求到达前就定了），产出的曝光/点击数据反映的是名单而不是引擎判断。
      //   现在只保留一条结构性约束——不得在自己的落地产品页上竞价，由 URL 推导（见 ownKeyOf），
      //   其余全部交给相关性/预估/出价同场竞争。
      "app_id,promotion_type,platform,ios_app_store_id,ios_bundle_id,android_package_name," +
      // P0-1/P0-3（2026-10-27 排期）：D 因子归因完整度与计划级形态定向。此前 attribution_partner
      // 根本不在快照里，bid_kernel 的 hasMmp 兜底读到的恒是 undefined —— 补上才真正可用。
      "COALESCE(attribution_partner,'') attribution_partner,COALESCE(ad_formats,'') ad_formats," +
      // 2026-10-28 探索流量保底：快照带 start_date（ms 纪元），竞价侧识别冷启动计划（≤7 天）。
      // 注意用 start_date 而非 created_at——adv_campaign 建表时没有 created_at 列（曾致 refresh 空转、全站 0 候选）；
      // 2026-10-30 已补 created_at/update_time 列并回填，但冷启动口径仍以广告主声明的 start_date 为准，勿混用。
      "COALESCE(start_date,0) start_date FROM adv_campaign " +
      "WHERE status=1 AND (review_status IS NULL OR review_status='approved') " +
      // 归档计划（2026-10-30）：deleted=1 只从列表与竞价下线，历史报表/对账保留
      "AND COALESCE(deleted,0)=0 " +
      "AND (advertiser='' OR advertiser IN (SELECT advertiser FROM adv_balance WHERE balance_micros>0))"
    );
    const byId = new Map(), byCat = new Map(), byGeo = new Map();
    for (const c of rows) {
      c.own_key = ownKeyOf(c.landing_url);      // 计划推广的产品（落地页 URL 推导）
      byId.set(c.id, c);
      const cat = (c.app_category || '').toLowerCase();
      // 【P0 修复：品类通配】原逻辑 `!cat || cat === 'all'` 把「空品类」也当通配桶 '*'，
      // 使历史数据里 app_category 为空的老计划匹配任意请求上下文，直接造成"品类隔离失效"
      // （走查实测：game 品类计划赢下了 cat='puzzle' 的请求）。
      // 现改为：仅 'all' 是显式通配；空品类归入独立桶 '__none__'，仅匹配"请求上下文品类也为空"的情况，
      // 与文档承诺的"计划与媒体 app.category 精确等同匹配"口径对齐。
      // 多品类支持：计划侧 app_category 也允许逗号分隔（"education,productivity"）——
      // 一个 App 同属两个品类时，两个桶都要进，否则它永远匹配不上任一请求。
      const catKeys = String(cat).split(',').map(s => s.trim()).filter(Boolean);
      if (!catKeys.length) catKeys.push('__none__');
      for (const k of catKeys) _add(byCat, (k === 'all') ? '*' : k, c.id);
      const geoKeys = String(c.geo_country || '').split(',').map(s => normGeo(s.trim().toUpperCase())).filter(Boolean);   // 多国定向（2026-10-30）："CN,US" 每国一个桶，与多品类同款策略
      if (!geoKeys.length) geoKeys.push('*');
      for (const g of geoKeys) _add(byGeo, g, c.id);                            // '*' = 不限国家匹配任意请求
    }
    const pol = new Map(), spend = new Map(), perf = new Map(), del = new Map(), cv = new Map(), gm = new Map();
    // ── ml 特征 stats（2026-11-04 数据飞轮）：近 7 天 曝光(以胜出行计)/点击/转化 真实计数 + 计划年龄 ──
    // 喂 feature_store 的 campaign_ctr/campaign_cvr 特征与 bid_kernel 的 pCVR 物理平滑兜底。
    // 此前 bid_kernel.mlCtx.stats 硬编码全 0 → 模型永远把"计划历史表现"看成先验常数。
    // 两次 GROUP BY 批量取全量计划，随快照 3s 周期刷新，热路径 statsOf 同步读零 I/O。
    const st = new Map();
    try {
      const [impRows] = await pool.query(
        "SELECT campaign_id cid, COUNT(*) n FROM bid_win_log WHERE campaign_id>0 AND billable=1 AND (is_test=0 OR is_test IS NULL) AND created_at > NOW() - INTERVAL 7 DAY GROUP BY campaign_id");
      (impRows || []).forEach(r => {
        const k = Number(r.cid) || 0;
        if (k) { if (!st.has(k)) st.set(k, { cImps: 0, cClicks: 0, cConv: 0, ageDays: 0 }); st.get(k).cImps = Number(r.n) || 0; }
      });
      const [cvRows] = await pool.query(
        "SELECT campaign_id cid, SUM(type='click') clicks, SUM(type='conversion') conv FROM conv_log WHERE campaign_id>0 AND created_at > NOW() - INTERVAL 7 DAY GROUP BY campaign_id");
      (cvRows || []).forEach(r => {
        const k = Number(r.cid) || 0;
        if (k) {
          if (!st.has(k)) st.set(k, { cImps: 0, cClicks: 0, cConv: 0, ageDays: 0 });
          const s = st.get(k);
          s.cClicks = Number(r.clicks) || 0; s.cConv = Number(r.conv) || 0;
        }
      });
    } catch (e) {}   // stats 查询失败 → 全 0（与旧行为一致），绝不影响快照主流程
    for (const c of rows) {
      { // 计划年龄（start_date 为 ms 纪元；0/缺失 = 0，冷启动中性）
        const s = st.get(c.id) || { cImps: 0, cClicks: 0, cConv: 0, ageDays: 0 };
        const _sd = c.start_date instanceof Date ? c.start_date.getTime() : (Number(c.start_date) || 0);
        s.ageDays = _sd > 0 ? Math.max(0, (Date.now() - _sd) / 86400000) : 0;
        st.set(c.id, s);
      }
      try { pol.set(c.id, await brandSafety.policy(c.id)); } catch (e) { pol.set(c.id, null); }
      try { spend.set(c.id, Number(c.daily_cap_micros) > 0 ? await todaySpend(c.id) : 0); } catch (e) { spend.set(c.id, 0); }
      try { perf.set(c.id, await perfFactor(c.id)); } catch (e) { perf.set(c.id, 1); }
      try { gm.set(c.id, await goalMultiplier(c)); } catch (e) { gm.set(c.id, 1); }
      // 节奏配置走 pacing.delivery（内部 30s 缓存 + 归一化），直接复用避免热路径再查库
      try { del.set(c.id, await pacing.delivery(c.id)); } catch (e) { del.set(c.id, null); }
      if (c.creative_id) {
        try {
          // 【修复】creatives.status / review_status 两列已在迁移中 DROP，原查询必然报错 →
          // 计划锁定的素材永远取不到（cv 恒为 null），导致"锁定素材"在竞价侧静默失效。
          // 状态真源已收敛到 creative_status。
          const [[x]] = await pool.query(
            "SELECT id,title,type,content,media_url,landing_url,width,height,format FROM creatives WHERE id=? AND campaign_id=? AND creative_status='approved'",
            [c.creative_id, c.id]).catch(() => [[]]);
          cv.set(c.id, x || null);
        } catch (e) { cv.set(c.id, null); }
      }
    }
    // 计划 → 已过审创意 id 列表（频控 scope=creative 需要真实创意 id；此前热路径硬传 0 导致该档位形同虚设）
    const cids = new Map(), cfmt = new Map();
    try {
      const [crows] = await pool.query(
        "SELECT campaign_id,id,format FROM creatives WHERE campaign_id>0 AND creative_status='approved' ORDER BY id ASC");
      (crows || []).forEach(r => {
        if (!cids.has(r.campaign_id)) cids.set(r.campaign_id, []);
        cids.get(r.campaign_id).push(r.id);
        if (!cfmt.has(r.campaign_id)) cfmt.set(r.campaign_id, new Set());
        if (r.format) cfmt.get(r.campaign_id).add(String(r.format).toLowerCase());
      });
    } catch (e) {}
    // 关联表绑定（campaign_creative）同样是计划的"素材能力"来源：只认 legacy 直绑会漏掉
    // 关联表计划（如 #117 经关联表绑 4 条 rewarded），格式能力预检会把可投计划误杀成 0 候选。
    try {
      const [jrows] = await pool.query(
        "SELECT cc.campaign_id campaign_id, c.format format FROM campaign_creative cc JOIN creatives c ON c.id=cc.creative_id WHERE c.creative_status='approved'");
      (jrows || []).forEach(r => {
        if (!cfmt.has(r.campaign_id)) cfmt.set(r.campaign_id, new Set());
        if (r.format) cfmt.get(r.campaign_id).add(String(r.format).toLowerCase());
      });
    } catch (e) {}
    _snap = { byId, byCat, byGeo, pol, spend, perf, del, cv, gm, cids, cfmt, st, ts: Date.now(), ok: true };
  } catch (e) { console.error('[campaignStore] refresh failed:', e.message); }
}

// 倒排索引取候选：品类命中 ∩ 国家命中（空/all 入 '*' 桶，匹配任意）
// test=true → 仅返回 is_test=1 的自测计划（自测沙箱）；test=false → 仅返回真实计划。
// 由此保证测试计划永远不会进入真实拍卖链路，杜绝"蹭真实曝光 + 账务错乱"。
function getCandidates(ctxCat, ctxCountry, test, opts) {
  const o = opts || {};
  const cat = (ctxCat || '').toLowerCase();
  const geo = normGeo((ctxCountry || '').toUpperCase());        // 请求侧 CHN → CN（与计划桶同口径）
  // 请求侧品类【集合】：多品类请求（imp.ext.cats）取并集，不再"只按第一个品类"取候选 ——
  // 家庭日历既是教育也是 AI 工具，只取第一个品类等于把另一半库存白白丢掉。
  const reqCats = (Array.isArray(o.cats) ? o.cats : []).map(s => String(s || '').toLowerCase().trim()).filter(Boolean);
  if (!reqCats.length && cat) reqCats.push(cat);
  // 邻接品类（知识图谱降级）：由调用方在"严格匹配无候选"时传入，这里只把对应桶并进候选池；
  // 分层与准入在 server 侧的 catTier / catAdjacency(0|1) 完成；人工边权 catEdge 已移除，
  // 排序不再乘任何品类权重（数据驱动替代见 category_affinity.js）。这里不掺和业务判断。
  const adjCats = (Array.isArray(o.adjacentCats) ? o.adjacentCats : []).map(s => String(s || '').toLowerCase().trim()).filter(Boolean);
  // 【P0 修复：品类通配】请求上下文品类命中桶 ∩ 显式通配桶；上下文品类为空时额外命中 '__none__' 空品类桶。
  // 不再把"计划空品类"当作通配符，杜绝品类隔离失效。
  const catSet = new Set();
  for (const c of reqCats) (_snap.byCat.get(c) || []).forEach(id => catSet.add(id));
  (_snap.byCat.get('*') || []).forEach(id => catSet.add(id));
  if (!reqCats.length) (_snap.byCat.get('__none__') || []).forEach(id => catSet.add(id));
  for (const c of adjCats) (_snap.byCat.get(c) || []).forEach(id => catSet.add(id));
  // 【口径修复 2026-10-22】请求没带国家（device.geo.country 缺失）时不做地域预过滤。
  // 必须与 server 侧定向判定 `geo && ctx.country && geo !== ctx.country`（请求无 country = 不限）同口径：
  // 此前这里把"请求无 geo"当成"只匹配不限地域的计划"，导致限定国家的计划在
  // 网页 SDK 流量（SDK 未传 geo 时）里永远进不了候选池 —— 表现为国内真实用户上 0 填充。
  const geoSet = geo
    ? new Set([...(_snap.byGeo.get(geo) || []), ...(_snap.byGeo.get('*') || [])])
    : null;                                                     // null = 地域不过滤，交给 server 侧定向
  const out = [];
  // 请求页面的产品归属（媒体 SDK 随竞价上报 site.page）：用于唯一一条结构性约束。
  const reqOwn = ownKeyOf(o.pageUrl);
  for (const id of catSet) if (!geoSet || geoSet.has(id)) {
    const c = _snap.byId.get(id);
    if (!c) continue;
    if (test ? c.is_test !== 1 : c.is_test === 1) continue; // 链路隔离：测试只取测试、真实只取真实
    // 自投自页 = 结构性无效流量（自己买自己的曝光，点击与转化都不代表真实需求），
    // 由落地页/请求页面两边的 URL 直接判定，不依赖任何人工名单。
    if (reqOwn && c.own_key && c.own_key === reqOwn) continue;
    out.push(c);
  }
  return out;
}

const policyOf = (id) => _snap.pol.get(id);
const spendOf = (id) => _snap.spend.get(id) || 0;
// 计划近 7 天真实表现计数（ml 特征 stats；无数据=全 0 冷启动中性）
const statsOf = (id) => _snap.st.get(Number(id) || 0) || { cImps: 0, cClicks: 0, cConv: 0, ageDays: 0 };
const perfOf = (id) => _snap.perf.get(id);
const goalMultOf = (id) => _snap.gm.get(id) || 1;
const deliveryOf = (id) => _snap.del.get(id);
const creativeOf = (id) => _snap.cv.get(id);
// 计划名下已过审创意 id 列表（创意级频控用；空数组 = 无可用创意）
const creativeIdsOf = (id) => _snap.cids.get(id) || [];
// 计划名下过审素材的格式集合（legacy 直绑 ∪ 关联表绑定；竞价侧格式能力预检用）
const formatsOf = (id) => _snap.cfmt.get(id) || null;
const ready = () => _snap.ok;
const snapshot = () => _snap;

// ── 出价透视（P0）：记录每个计划最近一次胜出拍卖的出价明细（内存，进程级）──
// 广告主报表只看得到"目标出价"，引擎实际出价 = target × bidAdjust(节奏) × (1+0.5×相关性) × perf × goalMult × modelMul，
// 再按出价目标封顶。把这些系数在胜出时快照下来，由 /api/campaign/:id/bid-insight 透出，"看到的=引擎算的"。
const _lastBid = new Map();                                   // cid → {ts, ...}
function noteBid(cid, o) {
  try { _lastBid.set(Number(cid) || 0, Object.assign({ ts: Date.now() }, o)); } catch (e) {}
}
function lastBidOf(cid) { return _lastBid.get(Number(cid) || 0) || null; }

// 每计划「被哪条规则挡下」计数（2026-11-03 真实运营轮）：bid_kernel._skip 逐候选调用，
// 内存累加（进程重启清零，诊断端点如实标注口径），/api/advertiser/campaign/:id/diagnosis 读取。
// 此前 no_bid_reasons 只随单次竞价响应回传，广告主控制台看不到"我的计划最近因为什么没量"。
const _skips = new Map();                                     // cid → Map(reason → n)
function noteSkip(cid, reason) {
  try {
    const k = Number(cid) || 0;
    if (!k || !reason) return;
    let m = _skips.get(k);
    if (!m) { m = new Map(); _skips.set(k, m); }
    m.set(reason, (m.get(reason) || 0) + 1);
    // 上限保护：只留最近活跃的 500 个计划（诊断视角足够，防止长尾膨胀）
    if (_skips.size > 500) { const first = _skips.keys().next().value; _skips.delete(first); }
  } catch (e) {}
}
function skipsOf(cid) {
  const m = _skips.get(Number(cid) || 0);
  if (!m) return [];
  return Array.from(m.entries()).map(([reason, n]) => ({ reason, n })).sort((a, b) => b.n - a.n);
}

function start(opts) {
  _opts = opts;
  refresh().catch(() => {});                                  // 首刷不阻塞启动，~1s 内填充
  const ms = Number(process.env.CAMPAIGN_SNAPSHOT_MS || 3000);
  _timer = setInterval(() => refresh().catch(() => {}), ms);
}
function stop() { if (_timer) clearInterval(_timer); _timer = null; }

module.exports = { start, stop, refresh, getCandidates, policyOf, spendOf, statsOf, perfOf, goalMultOf, deliveryOf, creativeOf, creativeIdsOf, formatsOf, ready, snapshot, MIN_RELEVANCE, noteBid, lastBidOf, noteSkip, skipsOf, normGeo };
