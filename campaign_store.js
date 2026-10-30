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
  ts: 0, ok: false,
};
let _timer = null, _opts = null;

function _add(map, k, id) { if (!map.has(k)) map.set(k, new Set()); map.get(k).add(id); }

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
    const [[agg]] = await _opts.pool.query(
      `SELECT COALESCE(SUM(b.price_micros),0) spend,
              COALESCE(SUM(cv.amount),0) value,
              COALESCE(SUM(cv.n),0) conv
       FROM bid_win_log b
       LEFT JOIN (
         SELECT campaign_id, SUM(type='conversion') n,
                SUM(CASE WHEN type='conversion' THEN amount ELSE 0 END) amount
         FROM conv_log WHERE created_at > NOW() - INTERVAL 3 DAY GROUP BY campaign_id
       ) cv ON cv.campaign_id = b.campaign_id
       WHERE b.campaign_id=? AND b.created_at > NOW() - INTERVAL 3 DAY`,
      [c.id]);
    const spend = Number(agg && agg.spend) || 0;
    const value = Number(agg && agg.value) || 0;
    const conv = Number(agg && agg.conv) || 0;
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
      // 需求 v1 · E3：事件受众。快照不取该列的话，热路径拿不到 audience_id，
      // 广告主"选了人群"在竞价侧等于没选（与 exclude_audience 曾经踩过的坑同一个形状）。
      "COALESCE(audience_id,0) audience_id," +
      // 计划级单元定向：逗号分隔 au_xxx 白名单，空=不限（热路径内存过滤，见 getCandidates）
      "COALESCE(target_units,'') target_units," +
      // 自循环堵漏（2026-10-30）：计划声明"不投哪些产品"（product_key，逗号分隔），空=不排除。
      // XSELL 互推类计划用它自动排除落地产品自身，不再靠手维护 target_units 白名单。
      "COALESCE(exclude_products,'') exclude_products," +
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
    for (const c of rows) {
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
    _snap = { byId, byCat, byGeo, pol, spend, perf, del, cv, gm, cids, cfmt, ts: Date.now(), ok: true };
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
  // 分层与折算仍在 server 侧的 catTier/catEdge 完成，这里不掺和业务判断。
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
  // 计划级单元定向：请求带 ad_unit_id（opts.unitId）时，配置了白名单的计划只在自己的单元参拍。
  const reqUnit = String(o.unitId || '').toLowerCase();
  // 自循环堵漏（2026-10-30）：请求侧产品键（imp.ext.product_key，请求不带单元 ID 时也常带 pk）。
  const reqPk = String(o.productKey || '').toLowerCase();
  for (const id of catSet) if (!geoSet || geoSet.has(id)) {
    const c = _snap.byId.get(id);
    if (!c) continue;
    if (test ? c.is_test !== 1 : c.is_test === 1) continue; // 链路隔离：测试只取测试、真实只取真实
    // 【堵漏①】带单元白名单的计划必须在带 ad_unit_id 的请求上参战——空单元请求历史上有
    //   278 条/14 天（塔罗页 167 条）绕过白名单，任何计划都能赢在自家产品页。
    //   空单元流量的填充交给无白名单计划（REALSET 等品类通投）兜底，填充率不受影响。
    if (c.target_units && !reqUnit) continue;
    if (reqUnit && c.target_units) {
      const allow = String(c.target_units).split(',').map(s => s.trim().toLowerCase()).filter(Boolean);
      if (allow.length && allow.indexOf(reqUnit) < 0) continue;
    }
    // 【堵漏②】exclude_products：计划声明"不投哪些产品"（product_key），请求侧产品键命中即跳过——
    //   XSELL 互推类计划自动排除落地产品自身，规则化而不是靠手维护白名单。
    if (c.exclude_products && reqPk &&
        String(c.exclude_products).toLowerCase().split(',').map(s => s.trim()).filter(Boolean).indexOf(reqPk) >= 0) continue;
    out.push(c);
  }
  return out;
}

const policyOf = (id) => _snap.pol.get(id);
const spendOf = (id) => _snap.spend.get(id) || 0;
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

function start(opts) {
  _opts = opts;
  refresh().catch(() => {});                                  // 首刷不阻塞启动，~1s 内填充
  const ms = Number(process.env.CAMPAIGN_SNAPSHOT_MS || 3000);
  _timer = setInterval(() => refresh().catch(() => {}), ms);
}
function stop() { if (_timer) clearInterval(_timer); _timer = null; }

module.exports = { start, stop, refresh, getCandidates, policyOf, spendOf, perfOf, goalMultOf, deliveryOf, creativeOf, creativeIdsOf, formatsOf, ready, snapshot, MIN_RELEVANCE, noteBid, lastBidOf, normGeo };
