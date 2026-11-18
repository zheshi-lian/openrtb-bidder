/**
 * routes_auction.js —— 竞价热路径域（钱路 8 条：曝光上报 / DSP 出价 / 快照 / win / imp / click / 转化 / MMP 回传）
 * 2026-11-02 从 server.js 拆出（零路由收官·批H）。行为不变：块体逐字节搬运，
 * 挂载点=原 mmp-postback 注册位，8 条路径全库唯一、注册顺序对结果无影响。
 * 热路径共享 helper（parseUA/reqOs/sdkIntentOf/gatherExternalBids/attachSupplyChain/convAuth/
 * getAttribCfg 等）留守 server.js 单一实现，经 ctx 注入本模块（与 routes_dsp/routes_reward 同款）。
 * 覆盖 8 条：
 *   POST /api/public/app-report      媒体曝光/收益上报（SDK beacon）
 *   POST /openrtb2/bid               DSP 出价入口（外部需求方统一询价）
 *   GET  /api/admin/bid-snapshot     竞价快照自检（admin）
 *   GET  /win                        OpenRTB Win Notice
 *   all  /ssp/imp                    媒体曝光确认（pubImpr 进程内计数随迁）
 *   all  /ssp/click                  媒体点击确认（→ 转化漏斗）
 *   POST /api/track/conversion       转化回传（convAuth 凭据三选一）
 *   all  /api/track/mmp-postback     MMP S2S 回传（MMP_FIELD_MAP/mmpHmac/mmpSigOk 随迁）
 * 挂载（server.js）：
 *   require('./routes_auction')({ app, pool, clientIp, AUCTION, scoreOwnDemand,
 *     isTestAdUnit, extractTestDeviceHit, FALLBACK_PCTR, contextualEstimate, rateHit, buildFormatAd,
 *     pubProbeOk, redirectAllowed, reqDeviceId, reqOs, attachSupplyChain, gatherExternalBids,
 *     ingestSdkIntel, convAuth, rate, getAttribCfg, attribDup, advertiserOfImp });
 */
'use strict';
const cache = require('./cache');
const bidModel = require('./bid_model');
const creativeAb = require('./creative_ab');
const billingChain = require('./billing_chain');
const security = require('./security');
const growthAttrib = require('./growth_attrib');   // 事件字典 SSOT：反向镜像时判 tier / conversion / roas
const retarget = require('./retarget');
const noBid = require('./no_bid_reasons');   // 空拍原因码单一真源
const campaignStore = require('./campaign_store');
const sdkIntel = require('./sdk_intel');
const storeIntel = require('./store_intel');
const ml = require('./ml');
const metrics = require('./metrics');
const anticheat = require('./anticheat');
const crypto = require('crypto'); // mmpHmac/mmpSigOk 用；不显式 require 会落到 Node22 全局 WebCrypto（无 createHmac）
const { normalizeDeviceHints } = require('./account_shared'); // P0-3 设备提示补全（与 server.js 同一模块实例）
const growthLead = require('./growth_lead');
const mmpHub = require('./mmp_hub');
const convLog = require('./conv_log_schema');   // 收入回传币种/来源口径 SSOT

module.exports = function register(ctx) {
  const { app, pool, clientIp, AUCTION, scoreOwnDemand, isTestAdUnit, extractTestDeviceHit,
    FALLBACK_PCTR, contextualEstimate, rateHit, buildFormatAd, pubProbeOk, redirectAllowed,
    reqDeviceId, reqOs, attachSupplyChain, gatherExternalBids, ingestSdkIntel,
    convAuth, rate, getAttribCfg, attribDup, advertiserOfImp } = ctx || {};
  // ⚠ 启动期契约断言：缺任一依赖立即 fail-fast（挂载错漏在 boot 就炸，不等到请求期）。
  const needFn = [clientIp, isTestAdUnit, extractTestDeviceHit, contextualEstimate, rateHit,
    buildFormatAd, pubProbeOk, redirectAllowed, reqDeviceId, reqOs, attachSupplyChain,
    gatherExternalBids, ingestSdkIntel, convAuth, rate, getAttribCfg, attribDup, advertiserOfImp];
  if (!app || !pool || !AUCTION || !scoreOwnDemand || needFn.some(f => typeof f !== 'function'))
    throw new Error('[routes_auction] missing ctx —— 对照文件头挂载清单逐项核对 server.js mount 行');
  // 收入回传三列幂等迁移。只告警不阻塞：insertConversion 会探测列并回退旧 INSERT，
  // 绝不因 schema 迁移让竞价热路径 500。
  convLog.ensure(pool).catch(e => console.error('[conv_log_schema] ensure:', e && e.message));

app.post('/api/public/app-report', async (req, res) => {
  if (!pubProbeOk(clientIp(req))) {
    return res.status(429).json({ ok: false, error: '查询过于频繁，请 1 分钟后再试', retry_after_ms: 60000 });
  }
  const bundle = String((req.body || {}).bundle || '').trim();
  if (!bundle || bundle.length < 3) return res.status(400).json({ ok: false, error: 'bundle 至少 3 个字符' });
  const name = String(req.body.name || '').trim();
  let domain = String(req.body.domain || '').trim().replace(/^https?:\/\//, '').replace(/\/.*$/, '');

  // 由包名/名称推导官网域名候选：com.duolingo → duolingo.com / duolingo.cn；
  // 名称 "Duolingo" → duolingo.com。这是免费工具不依赖我方数据的关键——用户提供线索，我们推导。
  const cands = [];
  const add = (d) => { if (d && /^[a-z0-9.-]+\.[a-z]{2,}$/i.test(d) && cands.indexOf(d) < 0) cands.push(d); };
  if (domain) add(domain);
  const parts = bundle.split('.').filter(Boolean);
  // 反向拼：跳过 com/cn/org/android/ios/app/mobile 这类通用段
  const SKIP = { com: 1, cn: 1, org: 1, net: 1, io: 1, co: 1, app: 1, android: 1, ios: 1, mobile: 1, www: 1, dev: 1 };
  const rev = parts.slice().reverse().filter(p => !SKIP[String(p).toLowerCase()]);
  if (rev.length) {
    const core = rev.slice(0, 2).join('.');
    add(core + '.com'); add(core + '.cn'); add(core + '.io'); add('www.' + core + '.com');
    if (rev.length >= 2) add(rev[1] + '.' + rev[0]);
  }
  if (name) {
    const n = name.toLowerCase().replace(/[^a-z0-9]+/g, '');
    if (n.length >= 3) { add(n + '.com'); add(n + '.cn'); }
  }

  // 逐个抓 app-ads.txt，取授权关系最多的那个（同一开发者常有多个候选域名）
  // 2026-11-05 走查修复：6 候选串行 × 每域最多 2 次 × 8s 超时，外网受限时最坏 96s+，
  // 而前端承诺「约需 3-10 秒」。改为：候选域并行抓取 + 商店两区查询与抓取并行，
  // 总耗时被单次抓取超时封顶（≤16s），不再随候选数量线性放大。
  const [crawlResults, storeResults] = await Promise.all([
    Promise.all(cands.slice(0, 6).map(d => sdkIntel.crawlAppAdsTxtSmart(d))),
    Promise.all(['cn', 'us'].map(cc =>
      storeIntel.fetchStore({ bundle, name, country: cc }).catch(e => ({ error: String(e && e.message || e) })))),
  ]);
  const attempts = [];
  let best = null;
  cands.slice(0, 6).forEach((d, i) => {
    const r = crawlResults[i];
    attempts.push({ domain: d, ok: !r.error, count: r.count || 0, url: r.url, systems: r.systems || [], error: r.error });
    if (!r.error && (!best || (r.count || 0) > (best.count || 0))) best = r;
  });

  // 商店元数据（iTunes 官方 API，公开可用）
  // ⚠ 必须校验 bundleId：iTunes 是按【名称】模糊搜索的，搜 "Spotify" 会返回
  // "must.fm for Spotify Stats"、搜 "TikTok" 返回 "YouTube"。不校验就会把
  // 别的 App 的信息当成查询结果呈现 —— 那是在制造假情报，比没有更糟。
  // 所以：bundleId 不匹配时只提示"未匹配到同名 App"，不展示其名称/开发者。
  let store = null, storeError = '', storeMismatch = false;
  // 商店查询走两个区（上面已与抓取并行发出）：很多 App 的 bundleId 只在美区能按名称搜到
  //（cn 区搜 "Duolingo" 返回的不是本体）。宁可多一次公开 API 调用，也不要给出查不到的结果。
  for (const rec of storeResults) {
    if (rec && rec.found && rec.bundle_matched) { store = rec; storeError = ''; break; }
    if (rec && rec.found && !storeMismatch) {
      storeMismatch = true;
      storeError = 'iTunes 未按包名精确匹配到（名称搜索返回的是 ' + rec.store_name + '，已拒纳）';
    } else if (!storeError) storeError = (rec && rec.error) || '未找到';
  }

  // 是否授权我方（dellai.xyz）：这是 BD 判定的核心信号
  const ourDomain = sdkIntel.OUR_DOMAIN;
  const authorizesUs = !!(best && best.systems && best.systems.some(s => String(s.domain || '').toLowerCase().indexOf(ourDomain) >= 0));

  // 顺手沉淀：用户每查一次就帮我们补一条数据（source=public_query，可信度由 recomputeTrust 判定）
  try {
    if (best && best.systems && best.systems.length) {
      await pool.query(
        `INSERT INTO app_sdk_intel (app_bundle, app_name, publisher, sdks, app_ads_systems, ad_sdk_count, sdk_count, source, last_seen)
         VALUES (?,?,?,?,?,?,?, 'public_query', CURRENT_TIMESTAMP)
         ON DUPLICATE KEY UPDATE app_ads_systems=VALUES(app_ads_systems), ad_sdk_count=VALUES(ad_sdk_count),
           last_seen=CURRENT_TIMESTAMP`,
        [bundle, name || bundle, best.domain, JSON.stringify([]),
         JSON.stringify(best.systems), best.systems.length, 0]);
    }
  } catch (e) { /* 沉淀失败不影响查询结果返回 */ }

  // 需求⑤：把查询结果升维成"增长机会"——按公开可见信号（授权网络数 / 评分 / 品类）
  // 给出接入 AppLink 后的保守提升区间。刻意标注 basis 与 disclaimer：这是引导钩子，
  // 不是收益承诺（详见 growth_lead.js 头部纪律）。
  const uplift = growthLead.estimateUplift({
    network_count: best ? (best.systems && best.systems.length) || 0 : 0,
    rating: store ? Number(store.rating) || 0 : 0,
    category: store ? store.category : '',
  });
  const growth = Object.assign({}, uplift, {
    eligible: !authorizesUs,
    cta: authorizesUs
      ? '该 App 已授权本平台：可在报表里核对实际收益，或注册媒体后把整条产品线纳入监控。'
      : '该 App 尚未接入 AppLink：以当前公开数据估算，接入后的变现提升区间如下（留联系方式可拿到接入清单与跟进）。',
  });

  res.json({
    ok: true, bundle, name, domain: best ? best.domain : (domain || ''),
    domain_candidates: cands.slice(0, 6), ads_attempts: attempts,
    ads: best ? { url: best.url, count: best.count, systems: best.systems } : null,
    store: store ? { name: store.store_name, seller: store.developer, category: store.category,
      rating: store.rating, source: 'iTunes Search API' } : null,
    store_error: store ? '' : storeError,
    authorizes_us: authorizesUs, our_domain: ourDomain,
    growth,
  });
});

app.post('/openrtb2/bid', async (req, res) => {
  let br = req.body || {};
  // ── 私有协议直连入口（P1-6 收尾 2026-10-31）────────────────────────────
  // AppLovin/Pangle 私有格式请求在此识别 → 归一化 → 转成内部 OpenRTB，走同一套拍卖。
  // 安全边界：只对「没有 imp 数组」的请求体尝试识别（标准 OpenRTB 接入方零触碰、零开销）；
  // 识别不中或归一化失败按原样走后续流程（400/错误响应），PROTOCOL_INGEST=0 可整体关闭。
  // 注意：响应仍是内部 OpenRTB 口径——私有协议的响应侧回译（bid response → partner 私有格式）
  // 属对接联调范畴，待真实对方流量接入时按其规范补齐。
  if (process.env.PROTOCOL_INGEST !== '0' && !Array.isArray(br.imp)) {
    const _pf = require('./protocol/index');
    const _partner = _pf.detect(req.headers, br);
    if (_partner) {
      const _norm = _pf.normalize(_partner, br);
      const _rtb = _pf.toOpenRTB(_norm);
      if (_norm.ok && _rtb) {
        br = _rtb;
        req.body = br;
        cache.incr('protocol_ingest_' + _partner);
      } else {
        return res.status(400).json({ error: 'private protocol normalize failed', partner: _partner,
          reason: _norm.reason || 'unknown', detail: _norm.error || '', hint: '可到 /api/protocol/normalize 用样例排查字段' });
      }
    }
  }
  normalizeDeviceHints(br);   // P0-3：缺 os/w/h 先按 UA 补全，避免把 WebView 误判成 bot
  ingestSdkIntel(br);
  // ── tmax：买方给定的本次竞价预算（毫秒）──
  // 规范含义：买方会在这个时间窗结束后丢弃任何响应；长期超时的 SSP 会被降权/限流甚至踢出竞价，
  // 与出价高低完全无关——这是 DSP 对接自查表里第一条就写的技术项（此前全库未处理）。
  // 处置原则：① 记下接收时刻 ② 每次要花时间之前先看还剩多少 ③ 不够就跳过外部询价，保自有结果返回。
  const _recvAt = Date.now();
  const _tmaxMs = Number(br.tmax) || 0;
  const _remainMs = () => (_tmaxMs ? Math.max(0, _tmaxMs - (Date.now() - _recvAt)) : Infinity);
  if (_tmaxMs) cache.incr('tmax_seen');
  // schain：趁 br 还没被深度改写，在转发给外部买方之前挂上（含站点 → 本交易所两跳）
  attachSupplyChain(br);
  // ① 识别测试链路（Test AdUnit ID / ext.test / Prebid / 请求头 四种写法）—— 与 /ssp/bid 一致，避免两套端点行为漂移
  //   测试链路：仅自有 DSP 参拍、仅 is_test=1 计划可胜出、不扣真实预算（通过 imp.ext.ownOnly=true 屏蔽外部 DSP）
  //   记录触发来源（test_reason）用于响应，避免"改动了 br.ext.test 后再判断"导致的来源丢失
  var _testReason = null;
  var _auIdForReason = '';
  if (br.imp && br.imp[0]) {
    var _imp0r = br.imp[0];
    // 广告位标识：平台扩展字段 → OpenRTB 标准 imp[].tagid → imp.id。
    // 标准接入方（Prebid 适配器 / 第三方 SDK）通常只发 tagid；此前不认 tagid，
    // 这类曝光会静默归到"空版位"，媒体在分版位报表里完全看不到这部分收入。
    _auIdForReason = String((_imp0r.ext && (_imp0r.ext.ad_unit_id || _imp0r.ext.adUnitId)) || _imp0r.tagid || _imp0r.id || '');
  }
  if (isTestAdUnit(_auIdForReason)) _testReason = 'test_ad_unit_id';
  else {
    var _testDeviceHit = extractTestDeviceHit(br);
    if (_testDeviceHit) { _testReason = 'test_device_id'; }
    else if (br.ext && br.ext.prebid && (br.ext.prebid.test === true || br.ext.prebid.test === 1)) _testReason = 'ext.prebid.test';
    else if (br.ext && (br.ext.test === true || br.ext.test === 1 || br.ext.test === '1')) _testReason = 'ext.test';
    else if (req.headers['x-test-mode'] === '1' || req.headers['x-sandbox-mode'] === '1') _testReason = 'header';
  }
  const _impTest = !!_testReason;
  {
    if (_impTest) {
      br.ext = br.ext || {}; br.ext.test = true;
      if (br.imp && br.imp[0]) { br.imp[0].ext = br.imp[0].ext || {}; br.imp[0].ext.ownOnly = true; }
    }
  }
  // ② 评分内核 + 外部需求方聚合
  // ⚠ 热路径异常必须降级为空响应，绝不让它逃逸成未捕获异常打崩 worker：
  //   实测过一次命名函数表达式的 ReferenceError 直接从这儿逃逸 → 进程退出 → 全站竞价 ECONNRESET/no-bid。
  let body;
  try {
    body = await scoreOwnDemand(br);
  } catch (e) {
    console.error('[bid] scoreOwnDemand 异常，降级为空响应（不让 worker 崩）: ' + (e && e.stack ? e.stack.split('\n')[0] : e));
    metrics.incr('bid_kernel_error');
    body = { id: br.id, seatbid: [], nbr: 8, _degraded: true };
  }
  if (body._error) return res.status(500).json({ error: body._error });
  if (body._status === 503) return res.status(503).json(body);
  const impid = (br.imp && br.imp[0] && br.imp[0].id) || 'imp';
  const own = (body.seatbid && body.seatbid[0] && body.seatbid[0].bid && body.seatbid[0].bid[0]) || null;
  // Fix-04：把所有参拍方（自有 + 外部）汇成一张候选表，再决定赢家。
  // 此前只把「自有 vs 外部最高价」二选一返回单个 seat，且根本不暴露参拍方 →
  // 首页承诺"多 DSP 同场二价拍卖"，用户调用后只看到 1 个 seat，无法当场验证（走查报告 N-P0-6）。
  // Fix-P0：当自有 DSP 有有效 campaign（cid > 0）时，自有 DSP 优先胜出。
  // 2026-10-27：外部候选只剩 type='http' 真实询价（sim 座席已删），不再有 simulated 标记。
  const cands = [];
  const hasValidOwnBid = own && Number(own.cid) > 0;
  if (own) cands.push({ seat: (body.seatbid[0] && body.seatbid[0].seat) || 'zhuque-dsp', bid: own, micros: Number(own.price) || 0, isOwn: true });
  try {
    // tmax 闸门：剩余预算不足时不再问外部需求方。宁可少一个候选，
    // 也不要让整条请求超时 —— 对方 SSP 只看我们几点回来，不看我们内部排了几个询价。
    const _reserve = Number(process.env.TMAX_RESERVE_MS || 15);
    if (_tmaxMs && _remainMs() < _reserve) {
      cache.incr('tmax_exceeded');
      console.warn('[bid] tmax 预算耗尽，跳过外部询价 tmax=' + _tmaxMs + 'ms 已用=' + (Date.now() - _recvAt) + 'ms');
    } else {
      const _budget = _tmaxMs ? Math.max(0, _remainMs() - _reserve) : 0;
      (await gatherExternalBids(br, _budget)).forEach((e) => cands.push({ seat: e.seat, bid: e.bid, micros: e.micros, isOwn: false }));
    }
  } catch (e) { /* 外部需求方失败不阻塞自有出价 */ }
  // Fix-P0：当自有 DSP 有有效 campaign 时，自有 DSP 优先胜出（保证 cid 有效）
  // 无有效 campaign 时，按价格排序
  if (hasValidOwnBid) {
    // 自有 DSP 优先：按价格排序，但自有 DSP 出价提升到最高
    cands.sort((a, b) => {
      if (a.isOwn && !b.isOwn) return -1;
      if (!a.isOwn && b.isOwn) return 1;
      return b.micros - a.micros;
    });
  } else {
    // 无有效自有 campaign：按价格排序
    cands.sort((a, b) => b.micros - a.micros);
  }
  const seats = cands.map((c) => ({ seat: c.seat, bid_micros: c.micros, isOwn: c.isOwn }));
  const waterfall = {
    participants: seats.map((s) => s.seat), participant_count: seats.length,
    seats, winner: cands.length ? cands[0].seat : '',
    second_price_micros: cands.length > 1 ? cands[1].micros : 0,
    auction: AUCTION.secondPrice ? 'second_price' : 'first_price',
    has_valid_campaign: hasValidOwnBid,
    // 2026-10-27：sim_dsp_note 已随 sim 座席删除。当前参拍方 = 自有 zhuque-dsp +
    // EXTERNAL_DSP_HTTP 配置的真实 OpenRTB 需求方（见 /api/dsp/active）。
    note: hasValidOwnBid
      ? '自有 DSP 有有效 campaign，优先胜出；外部真实需求方出价作对比参考'
      : '无有效自有 campaign，按价格排序胜出',
  };
  // 响应 ext：显式 is_test / test_reason / external_simulated / test_owns_only / test_device_id，供 SDK 端区分测试链路
  const extResp = { waterfall };
  // R3.3（2026-10-26）：本端点是 DSP 报价端点，全程不产生扣费（真实扣费只有 SSP 进程内直调与
  // 持 HMAC 密钥的 /notify）。在响应里显式说明计费路径，消除"报价≠扣费"的认知摩擦。
  extResp.billing_note = '本端点为报价端点（quote-only，不扣预算/余额）。真实扣费路径：SSP 托管链路 /ssp/bid（媒体 SDK/服务端接入）或胜出通知 /notify（持 HMAC 密钥）。';
  if (_impTest) {
    extResp.is_test = true;
    extResp.test_reason = _testReason;   // 使用原始触发来源（test_ad_unit_id / test_device_id / ext.test / ext.prebid.test / header）
    extResp.test_owns_only = true;        // 明示外部 DSP 已被屏蔽（仅自有参拍）
    if (_testReason === 'test_device_id') extResp.test_device_id = _testDeviceHit;
    if (_testReason === 'test_ad_unit_id') extResp.test_ad_unit_id = _auIdForReason;
    extResp.note = '测试链路：不扣真实预算/余额、不计媒体分成/平台收入；仅用于端到端联调。';
  }
  if (!cands.length) {
    // 空拍必须带原因。内核正常时用它的真实清单；内核异常降级、或自有 DSP 根本没回时，
    // 用同一份 SSOT 生成兜底原因——绝不退回"检查底价/品类/地域与预算"那句万能误导。
    // 2026-11-06 前：scoreOwnDemand 被 catch 降级成 {nbr:8,_degraded:true} 时 ext 里
    // 完全没有 no_bid_reasons，调用方只能看到"没广告"，看不到"内核异常"这个真原因。
    let _nbr = (body.ext && body.ext.no_bid_reasons) || null;
    if (!_nbr) {
      const d = noBid.fallback({ degraded: !!body._degraded, noOwnResponse: !body._degraded });
      _nbr = { candidates: 0, by_campaign: [], reasons: d.reasons, primary: d.primary, summary: d.summary };
    }
    extResp.no_bid_reasons = _nbr;
    // P1-5（2026-10-27 排期）：intent_rt 回显（ai_context / intent_token / sdk_event 的解析结果），
    // AI 应用据此自检"我声明的上下文平台收到了没有"。
    if (body.ext && body.ext.intent_rt) extResp.intent_rt = body.ext.intent_rt;
    const _note = String(_nbr.summary || body.note || '本次无买方出价（原因见 ext.no_bid_reasons）');
    extResp.bid_note = _note;
    // waterfall.note 原本写死"无有效自有 campaign，按价格排序胜出"——空拍时并没有胜出，
    // 这句会把"没库存"和"内核异常"都误报成配置问题，必须按本次真实原因改写。
    if (extResp.waterfall) extResp.waterfall.note = '本次空拍：' + _note;
    return res.json(Object.assign({}, body, {
      ext: extResp,
      note: _impTest ? (extResp.note || body.note || _note) : _note,
    }));
  }
  const win = cands[0];
  const wbid = Object.assign({}, win.bid, { impid });
  const _impForEst = (br.imp && br.imp[0]) || {};   // 本端点里 impression 走 br.imp[0]，没有独立的 imp 变量
  // eCPM' 可解释字段：自有 DSP 用它自己逐计划算出的预估；
  // 外部/非自有需求方原先直接给 0.015/0.025 的"平台统一代表性预估"（只随品类变、不随形态与时段变，
  // 也不是模型输出），现改为按本次请求上下文实时预估，取不到才回落常量。
  {
    const be = wbid.ext || {};
    const e0 = (win.bid && win.bid.ext) || {};
    const ce = (be.pctr == null && e0.pctr == null) ? contextualEstimate(_impForEst.ext, new Date().getHours(), _impForEst.bidfloor, reqOs(br), reqDeviceId(br)) : null;
    wbid.ext = Object.assign(wbid.ext || {}, {
      intent_score: be.intent_score != null ? be.intent_score : (e0.intent_score != null ? e0.intent_score : 0.65),
      pcvr: be.pcvr != null ? be.pcvr : (e0.pcvr != null ? e0.pcvr : (ce ? ce.pcvr : FALLBACK_PCVR)),
      pctr: be.pctr != null ? be.pctr : (e0.pctr != null ? e0.pctr : (ce ? ce.pctr : FALLBACK_PCTR)),
      pltv_micros: be.pltv_micros != null ? be.pltv_micros : (e0.pltv_micros != null ? e0.pltv_micros : Math.round((wbid.price || 1000000) * 0.85)),
      neural: (be.neural != null ? be.neural : (e0.neural != null ? e0.neural : (ce ? true : false))),
      pctr_source: (be.pctr != null || e0.pctr != null) ? 'campaign_model' : (ce ? 'context_model' : 'constant_fallback'),
    });
  }
  return res.json({
    id: br.id, cur: 'CNY',
    seatbid: [{ seat: win.seat, bid: [wbid] }],
    ext: extResp,
  });
});

app.get('/api/admin/bid-snapshot', security.requireAuth('admin'), (_, res) => {
  try {
    const snap = campaignStore.snapshot();
    const byCat = {}, byGeo = {};
    for (const [k, v] of snap.byCat) byCat[k] = [...v];
    for (const [k, v] of snap.byGeo) byGeo[k] = [...v];
    res.json({
      ok: !!snap.ok, refreshed_ms_ago: snap.ts ? Date.now() - snap.ts : null,
      campaigns: snap.byId.size, by_cat: byCat, by_geo: byGeo, ids: [...snap.byId.keys()],
      hint: snap.ok ? '快照就绪；若 by_cat 里没有计划的品类桶，请求侧品类就对不上（= no-bid）' : '快照未就绪：refresh 失败（多为 SQL/依赖异常被 catch 吞掉），所有竞价都会 no-bid',
    });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

app.get('/win', async (req, res) => {
  const q = req.query || {};
  const kind = String(q.k || 'n').slice(0, 8);
  const impid = String(q.impid || '').slice(0, 64);
  if (!impid) return res.status(400).json({ error: 'impid required' });
  const priceRaw = String(q.price || '');
  // ${AUCTION_PRICE} 未替换时原样到达（宏字符串）：记为 0 并标记，便于发现未做宏替换的接入方
  const macro = /\$\{/.test(priceRaw);
  const cpm = macro ? 0 : Number(priceRaw);
  const micros = Number.isFinite(cpm) ? Math.round(cpm * 1e6 / 1000) : 0;
  try {
    await pool.query('INSERT IGNORE INTO win_notice (imp_id,req_id,bid_id,kind,seat,cid,crid,publisher,ad_unit_id,price_micros,product_key) VALUES (?,?,?,?,?,?,?,?,?,?,?)',
      [impid, String(q.reqid || '').slice(0, 64), String(q.bidid || '').slice(0, 64), kind,
       String(q.seat || '').slice(0, 64), Number(q.cid) || 0, Number(q.crid) || 0,
       String(q.pub || '').slice(0, 128), String(q.au || '').slice(0, 32), micros,
       String(q.pk || '').slice(0, 64)]);
    cache.incr('win_notice_' + kind);
  } catch (e) { /* 留痕失败不影响广告展示 */ }
  if (String(q.fmt) === 'gif') {
    res.type('image/gif');
    return res.end(Buffer.from('R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7', 'base64'));
  }
  // 需求 v1 · B2：k=l 是 OpenRTB 标准 lurl（点击跳转），必须 302 到落地页。
  // 此前一律回 204 —— 点击留痕有了，用户却停在原地，落地页 0 到达、归因断链、
  // 广告主看到的只有"点击率还行但没转化"。
  // 未带 u（计划/素材都没落地页）时保持 204：宁可不跳，也不跳到一个空地址。
  if (kind === 'l') {
    const target = String(q.u || '').trim();
    if (target && redirectAllowed(target)) {
      try { cache.incr('win_click_redirect'); } catch (e) {}
      return res.redirect(302, target);
    }
    return res.status(204).end();
  }
  res.status(204).end();
});

// 媒体方曝光上报（由 pub_sdk.js 自动调用）
// ★ POST 兼容（2026-10-26 走查修复）：SDK 的 beacon() 走 navigator.sendBeacon(url)，
//   不带 body 也是 **POST**；这里原先只注册了 GET → 实测 POST /ssp/imp = 404，
//   原生位的曝光与点击确认全部丢失。改为 app.all 后线上已缓存的旧 SDK 也立刻恢复。
const pubImpr = {};
// 曝光信标去重（进程内、有界）：同一次曝光会先发 render 再发 viewable，
// 计数器要按"曝光"而非"信标"计，否则可见率被信标数稀释。
const _impSeen = new Map();
function _impFirst(imp) {
  const k = String(imp || '');
  if (!k) return false;
  if (_impSeen.has(k)) return false;
  if (_impSeen.size > 50000) _impSeen.clear();
  _impSeen.set(k, Date.now());
  return true;
}
app.all('/ssp/imp', (req, res) => {
  const pub = req.query.pub || 'unknown';
  pubImpr[pub] = (pubImpr[pub] || 0) + 1;
  // 曝光确认（2026-11-16 口径修复）：st=render = 客户端确认"广告已渲染"（曝光成立），
  // st=viewable = MRC 可见性确认；旧 SDK 只发 vw=0/1，按旧语义兼容处理。
  const imp = String(req.query.imp || '').slice(0, 64);
  const st = String(req.query.st || '').toLowerCase();
  const vwRaw = req.query.vw;
  // hasVw = 本次信标带来了「可见性结论」（新 SDK 的 st=viewable 或旧 SDK 的 vw=0/1）；
  // 只有 render（无 vw）表示"已渲染、还没测完"，不能写 viewable——否则把「未测量」
  // 永久记成「不可见」，missing 与 not_viewable 就混成一个数（2026-11-19 修复）。
  const hasVw = (st === 'viewable') || vwRaw != null;
  const vw = (st === 'viewable') || Number(vwRaw) >= 1 ? 1 : 0;
  if (imp) {
    if (hasVw) {
      // 曝光确认 + 可见性结论：viewable 只升不降（GREATEST），重复/迟到信标不会回退
      pool.query('UPDATE bid_win_log SET imp_seen_at=COALESCE(imp_seen_at,NOW()), viewable=GREATEST(COALESCE(viewable,0), ?) WHERE imp_id=?',
        [vw, imp]).catch(() => {});
    } else {
      // 纯渲染确认：只打曝光时刻，viewable 保持 NULL 等第二次信标
      pool.query('UPDATE bid_win_log SET imp_seen_at=COALESCE(imp_seen_at,NOW()) WHERE imp_id=?',
        [imp]).catch(() => {});
    }
    const first = _impFirst(imp);
    // 计数器按"曝光"去重，不按信标数：先发 render 再发 viewable 的同一曝光只算一次可见性结论
    if (st === 'viewable' || Number(vwRaw) >= 1) cache.incr('imp_viewable');
    else if (vwRaw != null) cache.incr('imp_not_viewable');   // 旧 SDK 或新 SDK 的 vw=0 补报
    else if (first) cache.incr('imp_render');
  }
  res.status(204).end();
});

app.all('/ssp/click', async (req, res) => {
  if (rateHit(String(req.headers['x-forwarded-for'] || req.ip || '').split(',')[0].trim())) return res.status(429).json({ error: 'rate limited' });
  const pub = req.query.pub || 'unknown';
  const cid = req.query.cid ? +req.query.cid : null;
  const imp = req.query.imp || '';
  if (!imp) return res.status(400).end();
  const [[ex]] = await pool.query('SELECT device_id, creative_id, created_at FROM bid_win_log WHERE imp_id=?', [imp]);
  if (!ex) return res.status(204).end(); // 反作弊：无对应曝光的点击直接忽略
  const clickDeviceId = (ex && ex.device_id) || '';
  const clickIp = String(req.headers['x-forwarded-for'] || req.ip || '').split(',')[0].trim();
  const impTs = ex && ex.created_at ? new Date(ex.created_at).getTime() : 0;
  anticheat.observeClick(clickDeviceId, clickIp, impTs).catch(() => {});

  // 点击去重 + 归因窗口：conv_log 没有唯一键，INSERT IGNORE 实际不会去重（同一 imp 可重复计点击）。
  // 改为按该广告主的可配规则判定后再写。
  const clickAdv = await advertiserOfImp(imp);
  const clickCfg = await getAttribCfg(clickAdv);
  const [[clickWin]] = await pool.query('SELECT TIMESTAMPDIFF(DAY, created_at, NOW()) AS age_days FROM bid_win_log WHERE imp_id=?', [imp]);
  const clickInWindow = clickWin && Number(clickWin.age_days) <= Number(clickCfg.click_window_days || clickCfg.window_days);
  if (clickInWindow && !(await attribDup(clickCfg.dedup_rule, imp, 'click', clickCfg.dedup_window_minutes))) {
    await pool.query('INSERT INTO conv_log (type,campaign_id,publisher,imp_id) VALUES (?,?,?,?)', ['click', cid, pub, imp]).catch(() => {});
  }
  // 点击是比曝光更强的再营销信号（2026-10-24）：点击设备即入该广告主的再营销池。
  // 与曝光入池同一套 canonical_id 口径；无设备标识（老数据/匿名点击）时不入池，不猜。
  if (clickAdv && clickDeviceId) {
    try { retarget.observeExposure(clickAdv, cid || 0, clickDeviceId, {}); } catch (e) {}
  }
  // ① MMP 外发回传：把点击带到广告主配置的归因平台（AppsFlyer / Adjust / Singular … 的 click 宏）。
  // 宏替换：{impid} {clickid} {cid} {publisher}——无配置则不发，不影响主链路。
  (function () {
    pool.query('SELECT advertiser FROM adv_campaign WHERE id=?', [Number(cid) || 0]).then(function (r) {
      const adv = (r && r[0] && r[0].advertiser) ? r[0].advertiser : '';
      if (!adv) return null;
      return pool.query('SELECT * FROM mmp_configs WHERE advertiser=? AND enabled=1', [adv]);
    }).then(function (r2) {
      const cfgs = (r2 && r2[0]) || [];
      cfgs.forEach(function (c) {
        const url = String(c.postback_url || '')
          .replace(/\{impid\}/g, encodeURIComponent(imp))
          .replace(/\{clickid\}/g, encodeURIComponent(imp))
          .replace(/\{cid\}/g, String(cid || ''))
          .replace(/\{publisher\}/g, encodeURIComponent(pub));
        if (!/^https?:\/\//i.test(url)) return;
        fetch(url, { method: 'GET' }).then(function (resp) {
          pool.query('INSERT INTO mmp_postback_log (provider,advertiser,imp_id,event,url,ok) VALUES (?,?,?,?,?,?)',
            [c.provider, c.advertiser, imp, 'click', url.slice(0, 512), resp.ok ? 1 : 0]).catch(function () {});
        }).catch(function () {
          pool.query('INSERT INTO mmp_postback_log (provider,advertiser,imp_id,event,url,ok) VALUES (?,?,?,?,?,0)',
            [c.provider, c.advertiser, imp, 'click', url.slice(0, 512)]).catch(function () {});
        });
      });
    }).catch(function () {});
  })();
  creativeAb.bump(imp, 'clicks').catch(() => {}); // A/B：点击计入所服务创意版本
  // 多目标模型回流（pCTR）：点击即 CTR 塔的正样本
  ml.onClick(imp).catch(() => {});
  // ── B2 收尾（2026-10-25）：/ssp/click 承担两种角色 ──
  // ① SDK 信标（sendBeacon/Image，只需记账）；② 合成模板 CTA 的导航目标（<a href> 直指这里，
  //    buildFormatAd 各模板都这么生成）。此前一律 204 —— 模板 CTA 点击后用户停在空白页：
  //    CTR 有数、落地页 0 到达、归因断链（实测 cid=50 的点击即此形态）。
  // 判定：Sec-Fetch-Dest=document（旧浏览器不带该头时保守视为导航）→ 302 到
  // 「素材库落地页 > 计划落地页」；信标请求（empty/image）保持 204，行为不变。
  // 安全：只跳 DB 里配置过的落地页（绝不接受 ?u= 之类请求参数），且过 redirectAllowed 白名单；
  // 无落地页时保持 204 —— 宁可不跳，也不跳到空地址。
  // POST 只可能是 SDK 信标（sendBeacon 不传 body 也发 POST），绝不能 302 ——
  // 信标拿到的 302 不会被浏览器跳转，白白浪费一次点击记账还丢落地页到达。
  const sfd = String(req.headers['sec-fetch-dest'] || '').toLowerCase();
  if (req.method === 'GET' && (!sfd || sfd === 'document')) {
    let target = '';
    try {
      // 落地页解析顺序：关联表绑定素材 > 旧列素材 > 计划落地页。
      // 素材⇄计划唯一真源是 campaign_creative 关联表；creatives.campaign_id 旧列只反映"首支"，
      // 多绑定的素材（campaign_id=0）必须走关联表才查得到。曾踩坑：不限定计划会撞上
      // 恰好同 id 的其他计划创意（id=50 撞孤儿行，跳错落地页），所以限定必须带 campaign_id。
      const cridNum = Number(ex.creative_id) || 0;
      if (cridNum > 0 && cid) {
        const [[crL]] = await pool.query(
          'SELECT c.landing_url FROM campaign_creative cc JOIN creatives c ON c.id=cc.creative_id '
          + 'WHERE cc.campaign_id=? AND c.id=? AND IFNULL(c.landing_url,"")<>"" LIMIT 1', [Number(cid), cridNum]).catch(() => [[]]);
        if (crL && crL.landing_url) target = String(crL.landing_url);
        if (!target) {
          const [[cr]] = await pool.query('SELECT landing_url FROM creatives WHERE id=? AND campaign_id=? AND IFNULL(landing_url,"")<>""', [cridNum, Number(cid)]).catch(() => [[]]);
          if (cr && cr.landing_url) target = String(cr.landing_url);
        }
      }
      if (!target && cid) {
        const [[cc]] = await pool.query('SELECT landing_url FROM adv_campaign WHERE id=? AND IFNULL(landing_url,"")<>""', [Number(cid)]).catch(() => [[]]);
        if (cc && cc.landing_url) target = String(cc.landing_url);
      }
    } catch (e) { target = ''; }
    if (target && redirectAllowed(target)) {
      try { cache.incr('ssp_click_redirect'); } catch (e) {}
      // 归因透传（P0-NEW-07 生成成本闭环）：与服务端渲染的 302 跳转对齐 pub_sdk.js 客户端
      // trk() 的参数口径（imp/cid/pub），落地页 track.js 捕获后才能在 generate_success 等
      // 深度事件时回传 /api/track/conversion 归因到计划。广告主已自带 imp= 则不覆盖。
      try {
        if (/[?&]imp=/.test(target) === false) {
          const extra = 'imp=' + encodeURIComponent(imp) + '&cid=' + encodeURIComponent(String(cid || ''))
            + (pub ? '&pub=' + encodeURIComponent(pub) : '');
          target = target + (target.indexOf('?') >= 0 ? '&' : '?') + extra;
        }
      } catch (e) { /* 透传失败不阻断跳转 */ }
      return res.redirect(302, target);
    }
  }
  res.status(204).end();
});

app.post('/api/track/conversion', convAuth, async (req, res) => {
  const { cid, publisher, impid, amount } = req.body || {};
  // 事件名（2026-10-25 口径补全）：落地页/SDK 回传时带 event（page_view/deep_unlock/generate_success…），
  // 落进 conv_log.event_name——没有它，"深度事件 vs 浅事件"在账本里无法区分，引擎评估失去进料。
  const trackEventName = String((req.body && (req.body.event || req.body.event_name)) || '').slice(0, 64);
  const pub = publisher || 'unknown';
  const imp = impid || '';
  if (!imp) return res.status(400).json({ error: 'impid required' });
  const amt = Number(amount) || 0;
  if (amt < 0 || amt > 1e7) return res.status(400).json({ error: 'amount out of range' }); // 反作弊：金额区间校验，防刷 GMV
  // 归因窗口 + 去重：改为按该广告主的可配规则判定。
  // 原先：完全没有时间校验（一年后的转化照样归因），且去重规则写死、点击不去重。
  // 新增 CTA/VTA 分窗：先判「点击归因」(click 窗口，默认 7 天)，命中则按点击归因；
  // 否则按「浏览归因」(view 窗口，默认 1 天) 处理——与 SKAN / 行业口径对齐（点击权重 > 浏览，且窗口更短）。
  // product_key 随胜出行继承：转化落库时带上产品键，修「有转化没产品归因」。
  const [[win]] = await pool.query("SELECT TIMESTAMPDIFF(DAY, created_at, NOW()) AS age_days, COALESCE(product_key,'') AS product_key FROM bid_win_log WHERE imp_id=?", [imp]);
  if (!win) return res.status(400).json({ error: 'unknown impression' }); // 反作弊：转化必须对应真实曝光
  // 【P0 兜底：漏斗不变量】转化数物理上不可能超过该计划的曝光数（一次曝光至多一次转化）。
  // 走查发现平台级 53 转化 / 11 点击 = 481.8%，远超 100% 的物理上限。
  // 根因是转化回传端未做上限校验，而报表侧直接用 conversions/clicks 计算 CVR，被 0 点击污染。
  // 现加两道防线：① 转化数不得超过该计划近 30 天曝光数；② 违反时拒收并显式返回原因，
  // 让 MMP 侧能定位问题而不是静默写入被污染的漏斗。
  const cidNum = cid ? +cid : null;
  if (cidNum > 0) {
    const [[cvGuard]] = await pool.query(
      "SELECT COUNT(*) imps, COALESCE(SUM(type='conversion'),0) conv, COALESCE(SUM(type='click'),0) clicks " +
      "FROM conv_log WHERE campaign_id=? AND created_at > NOW()-INTERVAL 30 DAY", [cidNum]).catch(() => [{ imps: 0, conv: 0, clicks: 0 }]);
    const cImpsN = Number(cvGuard && cvGuard.imps) || 0;
    const cConvN = Number(cvGuard && cvGuard.conv) || 0;
    const cClicksN = Number(cvGuard && cvGuard.clicks) || 0;
    // 曝光数以 bid_win_log 为准（conv_log 里的 click/conversion 行不计入曝光）
    const [[impCount]] = await pool.query(
      'SELECT COUNT(*) imps FROM bid_win_log WHERE campaign_id=? AND created_at > NOW()-INTERVAL 30 DAY', [cidNum]).catch(() => [{ imps: 0 }]);
    const impressionN = Number(impCount && impCount.imps) || 0;
    if (impressionN > 0 && (cConvN + 1) > impressionN) {
      return res.json({ ok: false, amount: 0, rejected: 'FUNNEL_INARIANT_VIOLATED',
        reason: '转化数已超曝光数上限（物理不可能：一次曝光至多一次转化）',
        campaign_id: cidNum, impressions_30d: impressionN, conversions_30d: cConvN, clicks_30d: cClicksN,
        note: '请检查 MMP 是否重复回传、或是否存在未计曝光的转化来源' });
    }
  }
  const advOfImp = await advertiserOfImp(imp);
  const cfg = await getAttribCfg(advOfImp);
  const clickWinDays = Number(cfg.click_window_days) || cfg.window_days;
  const viewWinDays = Number(cfg.view_window_days) || 1;
  // 是否存在窗口内的点击（点击归因优先）
  const [[clk]] = await pool.query(
    "SELECT 1 FROM conv_log WHERE type='click' AND imp_id=? AND created_at >= NOW() - INTERVAL ? DAY",
    [imp, clickWinDays]).catch(() => [[]]);
  const attributed = clk ? 'click' : 'view';
  const effWinDays = clk ? clickWinDays : viewWinDays;
  if (Number(win.age_days) > effWinDays) {
    return res.json({ ok: true, amount: 0, rejected: 'ATTRIBUTION_WINDOW_EXPIRED',
      attributed, window_days: effWinDays, age_days: Number(win.age_days) });
  }
  if (await attribDup(cfg.dedup_rule, imp, 'conversion', cfg.dedup_window_minutes)) {
    return res.json({ ok: true, amount: 0, dup: true, rule: cfg.dedup_rule, dedup_window_minutes: cfg.dedup_window_minutes });
  }

  try {
    await convLog.insertConversion(pool, {
      campaign_id: cid ? +cid : null, publisher: pub, imp_id: imp, amount: amt,
      event_name: trackEventName, source: 's2s',
      product_key: (win && win.product_key) || '',
      currency: (req.body && (req.body.currency || req.body.curr)) || '',
      fx_source: (req.body && req.body.fx_source) || '',
    });
    // 反向镜像（2026-11-08）：站内转化同时进 attrib_event，补齐双通道对账的另一边。
    // 只写归因表，绝不回写 conv_log（双计风险）；tier / conversion / roas 一律由事件字典判定。
    try {
      const curr = (req.body && (req.body.currency || req.body.curr)) || 'CNY';
      const v = growthAttrib.validateEvent({ event: trackEventName, value: amt, currency: curr });
      await convLog.mirrorToAttrib(pool, {
        imp_id: imp, campaign_id: cid ? +cid : null, publisher: pub, advertiser: advOfImp,
        event_name: v.event || trackEventName, tier: v.tier, amount: amt, currency: curr,
        conversion: !!(v.def && v.def.conversion), roas: !!(v.def && v.def.roas),
        source: 's2s_mirror',
      });
    } catch (e) { /* 镜像失败不影响入账 */ }
    // P2-9：AI 形态 CPA 计划在站内转化到达时同样结算（与 MMP 回传同一钩子，幂等）
    billingChain.cpaChargeHook(imp, 'track:' + trackEventName).then(function (r) {
      if (r && r.charged) { try { metrics.incr('cpa_charged'); } catch (e2) {} }
    }).catch(function () {});
    // 排除受众集合回填（2026-10-24 闭环补断）：转化设备进"已转化"集合；该计划的转化事件为
    // install 类时同时进"已安装"。这是 campaigns.html「排除受众」唯一的数据来源——
    // 不回填，广告主配了 exclude_converted / exclude_installed 也拦不住已转化用户。
    try {
      const [[wrow]] = await pool.query('SELECT device_id FROM bid_win_log WHERE imp_id=?', [imp]).catch(() => [[]]);
      const devId = (wrow && wrow.device_id) || '';
      const convAdv = await advertiserOfImp(imp);
      if (devId && convAdv) {
        retarget.observeConverted(convAdv, devId, 'conversion');
        if (cidNum > 0) {
          const [[crow]] = await pool.query('SELECT conversion_event FROM adv_campaign WHERE id=?', [cidNum]).catch(() => [[]]);
          const cev = String((crow && crow.conversion_event) || '').toLowerCase();
          if (cev === 'install' || cev === 'app_install' || /install/.test(cev)) retarget.observeConverted(convAdv, devId, 'install');
        }
      }
    } catch (e) {}
    bidModel.trainConversion(imp).catch(() => {}); // 在线模型正样本回流（旧单模型，保留作对照）
    // 多目标模型回流（pCVR + pLTV）：标签回流是"离线训练→在线 serving 一致性"的燃料
    ml.onConversion(imp, Math.round(amt * 1e6)).catch(() => {});
    creativeAb.bump(imp, 'conversions').catch(() => {}); // A/B：转化计入所服务创意版本
    res.json({ ok: true, amount: amt });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// ── MMP 厂商字段映射：各家回传字段名不同，先归一化再入账 ────────────────
// 没有厂商适配层时，只有 imp_id 能被认出来，金额与事件名全部丢失 ——
// 结果是"接了 MMP 但只能算转化数、算不了 ROAS/价值"，D 因子的归因完整度也上不去。
const MMP_FIELD_MAP = {
  appsflyer: { imp: ['impid', 'imp_id', 'af_impid', 'clickid'], event: ['event_name', 'eventName', 'af_event_name'], amount: ['event_revenue', 'af_revenue', 'revenue'] },
  adjust:    { imp: ['impid', 'imp_id', 'click_id'], event: ['event', 'event_name', 'event_token'], amount: ['event_revenue', 'revenue', 'amount'] },
  kochava:   { imp: ['impid', 'imp_id', 'click_id'], event: ['event_name', 'event'], amount: ['event_revenue', 'revenue', 'amount'] },
  branch:    { imp: ['impid', 'imp_id'], event: ['event', 'event_name', 'name'], amount: ['event_revenue', 'revenue', 'amount'] },
  singular:  { imp: ['impid', 'imp_id'], event: ['event', 'event_name'], amount: ['event_revenue', 'revenue', 'amount'] },
  tenjin:    { imp: ['impid', 'imp_id'], event: ['event', 'event_name'], amount: ['event_revenue', 'revenue', 'amount'] },
};
function mmpPick(q, keys) {
  for (const k of keys) { const v = q[k]; if (v != null && String(v).trim() !== '') return String(v).trim(); }
  return '';
}
function mmpHmac(secret, raw) {
  return crypto.createHmac('sha256', String(secret || '')).update(String(raw)).digest('hex');
}
function mmpSigOk(a, b) {
  try {
    const x = Buffer.from(String(a || ''), 'utf8'), y = Buffer.from(String(b || ''), 'utf8');
    return x.length === y.length && crypto.timingSafeEqual(x, y);
  } catch (e) { return false; }
}

// MMP → 本平台：S2S 转化回传（公开端点；以 bid_win_log 为唯一事实源，无对应曝光直接拒）
// 加固点（此前该端点无任何鉴权，任何人带一个 imp_id 就能给任意计划写转化）：
//   ⓪ router_token：接入向导生成的 URL 内嵌 token（rt=），回传即定位到具体接入方 ——
//      真实 MMP 后台不会替你算 HMAC，URL 内嵌 token 是各家都支持的形态；无 token 的旧接入不受影响
//   ① 按 provider 归一化字段（事件名 / 金额不再丢）
//   ② HMAC-SHA256 验签 + 时间戳防重放（配了 mmp_configs.secret 才强制；未配放行但标注 unsigned）
//   ③ IP 白名单（mmp_configs.ip_allow）
//   ④ 回传全部落 mmp_postback_log(inbound=1)，可对账、可追责；不认识的 imp_id 也落一条
//      （UNKNOWN_IMPRESSION）——此前静默 404，广告主只能靠猜为什么"接不通"
//   ⑤ 成功入账后回流出价模型与素材 A/B（metrics/ml/bidModel/creativeAb）——
//      此前这条链路只写 conv_log，模型永远收不到 MMP 转化正样本（与 handleConv 口径不一致）
app.all('/api/track/mmp-postback', async (req, res) => {
  const q = Object.assign({}, req.query || {}, req.body || {});
  const provider = String(q.provider || q.mmp || '').trim().toLowerCase() || 'appsflyer';
  const map = MMP_FIELD_MAP[provider] || MMP_FIELD_MAP.appsflyer;
  const imp = String(mmpPick(q, map.imp) || q.impid || q.clickid || q.imp || '').trim();
  if (!imp) return res.status(400).json({ error: 'impid/clickid required' });
  const eventName = String(mmpPick(q, map.event) || 'conversion').trim().slice(0, 64) || 'conversion';
  const amountCny = Math.max(0, Number(mmpPick(q, map.amount)) || 0);
  const clientIp = String(req.headers['x-forwarded-for'] || req.ip || '').split(',')[0].trim();
  // ⓪ 接入指纹：URL 内嵌 rt token（老接入 URL 里没有 rt → 跳过本检查，向后兼容）
  const rtToken = String(q.rt || q.router_token || '').trim().slice(0, 64);
  let cfgByToken = null;
  if (rtToken) {
    cfgByToken = await mmpHub.tokenLookup(pool, rtToken);
    if (!cfgByToken) {
      await pool.query('INSERT INTO mmp_postback_log (provider,advertiser,imp_id,event,url,ok,inbound,amount_cny,sig_ok) VALUES (?,?,?,?,?,0,1,?,0)',
        [provider, '', imp, eventName, 'BAD_ROUTER_TOKEN', amountCny]).catch(() => {});
      return res.status(401).json({ error: 'bad router_token', hint: '请粘贴接入向导里生成的完整 URL（含 rt= 参数）；轮换 token 后旧 URL 会立即失效' });
    }
  }
  try {
    // 演示 / 联调态：合成 impid（带 test 标记或 imp_(test|flow|sandbox)_ 前缀）无需真实曝光事实源，直接登记转化用于端到端联调
    const isTest = q.test === '1' || q.test === true || q.test === 1 || /^imp_(test|flow|sandbox)_/i.test(imp);
    if (isTest) {
      await convLog.insertConversion(pool, {
        campaign_id: Number(q.campaign) || 0, publisher: '', imp_id: imp, amount: amountCny,
        provider, event_name: eventName, source: 'self_test',
        currency: q.event_currency || q.currency || '', fx_source: q.fx_source || '',
      }, { mmp: true });
      // 测试分支刻意不镜像 attrib_event：合成曝光没有真实胜出行，镜像会污染双通道对账。
      // 合成曝光也要落回传日志（inbound=1）：/api/mmp/self-test 的最终证据就是这行。
      // 此前 test 分支直接 return，日志为空 → 自检永远"链路未通"，明明端点已经通了。
      await pool.query('INSERT INTO mmp_postback_log (provider,advertiser,imp_id,event,url,ok,inbound,amount_cny,sig_ok) VALUES (?,?,?,?,?,1,1,?,0)',
        [provider, (cfgByToken && cfgByToken.advertiser) || '', imp, eventName, 'TEST_SYNTHETIC', amountCny]).catch(() => {});
      return res.json({ ok: true, test: true, provider, event: eventName, amount_cny: amountCny });
    }
    const [[win]] = await pool.query("SELECT campaign_id, COALESCE(product_key,'') AS product_key, TIMESTAMPDIFF(DAY, created_at, NOW()) AS age_days FROM bid_win_log WHERE imp_id=?", [imp]);
    if (!win) {
      // 不认识的 imp_id：不再静默 404。落一条 inbound 日志（能定位到接入方 token 就带上），
      // 让广告主在「回传日志」里一眼看到"收到了，但没匹配上"以及常见原因 —— 接不通必须可诊断。
      await pool.query('INSERT INTO mmp_postback_log (provider,advertiser,imp_id,event,url,ok,inbound,amount_cny,sig_ok) VALUES (?,?,?,?,?,0,1,?,1)',
        [provider, (cfgByToken && cfgByToken.advertiser) || '', imp, eventName, 'UNKNOWN_IMPRESSION', amountCny]).catch(() => {});
      return res.status(404).json({
        error: 'unknown impression',
        hint: '回传里的 impid/clickid 在本平台没有任何曝光记录：① outbound 点击回调（{impid} 宏）是否已配到 MMP 后台；② 回传宏是否用的是点击 ID（[CLICK_ID]/{click_id}）而不是广告 ID；③ 测试事件请加 test=1',
        imp_id: imp.slice(0, 64),
      });
    }
    // ① 取该广告主的 MMP 配置（用于鉴权）；带 rt token 时以 token 命中的配置为准
    const adv = await advertiserOfImp(imp);
    const [cfgs] = await pool.query('SELECT * FROM mmp_configs WHERE advertiser=? AND enabled=1', [adv]).catch(() => [[]]);
    const cfg = cfgByToken || (cfgs || []).find(c => String(c.provider || '').toLowerCase() === provider) || (cfgs || [])[0] || null;
    let sigOk = 0, unsigned = false;
    if (cfg && String(cfg.secret || '').trim()) {
      const ts = Number(q.ts || q.timestamp || 0);
      const sig = String(q.sig || q.signature || '').trim();
      if (!sig) {
        await pool.query('INSERT INTO mmp_postback_log (provider,advertiser,imp_id,event,url,ok,inbound,amount_cny,sig_ok) VALUES (?,?,?,?,?,0,1,?,0)',
          [provider, adv || '', imp, eventName, 'NO_SIGNATURE', amountCny]).catch(() => {});
        return res.status(401).json({ error: 'missing signature（该接入方已配置回传密钥，需带 sig/ts）' });
      }
      if (!ts || Math.abs(Math.floor(Date.now() / 1000) - ts) > 300) {
        return res.status(401).json({ error: 'timestamp expired or missing（ts 需为 unix 秒，允许 ±300s）' });
      }
      const raw = [imp, eventName, amountCny, ts].join('|');
      sigOk = mmpSigOk(mmpHmac(cfg.secret, raw), sig) ? 1 : 0;
      if (!sigOk) {
        await pool.query('INSERT INTO mmp_postback_log (provider,advertiser,imp_id,event,url,ok,inbound,amount_cny,sig_ok) VALUES (?,?,?,?,?,0,1,?,0)',
          [provider, adv || '', imp, eventName, 'BAD_SIGNATURE', amountCny]).catch(() => {});
        return res.status(401).json({ error: 'bad signature' });
      }
    } else { unsigned = true; }
    // ② IP 白名单
    if (cfg && String(cfg.ip_allow || '').trim()) {
      const allow = String(cfg.ip_allow).split(',').map(s => s.trim()).filter(Boolean);
      if (allow.length && allow.indexOf(clientIp) < 0) {
        return res.status(403).json({ error: 'ip not allowed', ip: clientIp });
      }
    }
    // ③ 归因窗口与去重
    const mmpCfg = await getAttribCfg(adv);
    if (Number(win.age_days) > Number(mmpCfg.window_days)) {
      return res.json({ ok: true, dup: false, rejected: 'ATTRIBUTION_WINDOW_EXPIRED', window_days: mmpCfg.window_days, age_days: Number(win.age_days) });
    }
    if (await attribDup(mmpCfg.dedup_rule, imp, 'conversion', mmpCfg.dedup_window_minutes)) {
      return res.json({ ok: true, dup: true, rule: mmpCfg.dedup_rule, dedup_window_minutes: mmpCfg.dedup_window_minutes });
    }
    // ④ 入账：金额 / 事件名 / 来源一起落，ROAS 才可能算出来
    await convLog.insertConversion(pool, {
      campaign_id: Number(win.campaign_id) || 0, publisher: '', imp_id: imp, amount: amountCny,
      provider, event_name: eventName, source: 'mmp',
      product_key: (win && win.product_key) || '',
      currency: q.event_currency || q.currency || '', fx_source: q.fx_source || '',
    }, { mmp: true });
    // 反向镜像（2026-11-08）：MMP 回传与站内转化同口径，补齐双通道对账的另一边。
    // event_key = imp_id + event，两通道同一曝光同一事件只落一行（INSERT IGNORE），不双计。
    try {
      const curr = q.event_currency || q.currency || 'CNY';
      const v = growthAttrib.validateEvent({ event: eventName, value: amountCny, currency: curr });
      await convLog.mirrorToAttrib(pool, {
        imp_id: imp, campaign_id: Number(win.campaign_id) || 0, publisher: '', advertiser: adv || '',
        event_name: v.event || eventName, tier: v.tier, amount: amountCny, currency: curr,
        conversion: !!(v.def && v.def.conversion), roas: !!(v.def && v.def.roas),
        source: 'mmp_mirror',
      });
    } catch (e) { /* 镜像失败不影响入账 */ }
    // P2-9：AI 形态 CPA 计划在此结算（MMP 回传 = 广告主侧最权威的转化事实）
    billingChain.cpaChargeHook(imp, 'mmp:' + provider + ':' + eventName).then(function (r) {
      if (r && r.charged) { try { metrics.incr('cpa_charged'); } catch (e2) {} }
    }).catch(function () {});
    // 排除受众集合回填（2026-10-24）：MMP 回传是广告主侧最权威的转化事实，
    // install 类事件同时标记"已安装"，供 exclude_audience 竞价侧过滤（与站内回传同一口径）。
    try {
      const [[mrow]] = await pool.query('SELECT device_id FROM bid_win_log WHERE imp_id=?', [imp]).catch(() => [[]]);
      const mDev = (mrow && mrow.device_id) || '';
      if (mDev && adv) {
        retarget.observeConverted(adv, mDev, 'conversion');
        if (/install/i.test(String(eventName || ''))) retarget.observeConverted(adv, mDev, 'install');
      }
    } catch (e) {}
    // ⑤ 在线回流：MMP 回传是【已发生的转化事实】，必须和 handleConv 一样喂给
    //    计数器 / 多目标模型 / 旧单模型 / 素材 A/B——否则模型永远收不到 MMP 转化正样本，
    //    "接入 MMP → 归因完整度提升 → 出价更准"的链路是断的。
    try {
      metrics.incr('conv');
      ml.onConversion(imp, Math.round(amountCny * 1e6)).catch(() => {});
      bidModel.trainConversion(imp).catch(() => {});
      creativeAb.bump(imp, 'conversions').catch(() => {});
    } catch (e) { /* 回流失败不影响回传入账（入账是真源，回流是增强） */ }
    await pool.query('INSERT INTO mmp_postback_log (provider,advertiser,imp_id,event,url,ok,inbound,amount_cny,sig_ok) VALUES (?,?,?,?,?,1,1,?,?)',
      [provider, adv || '', imp, eventName, (req.originalUrl || '/api/track/mmp-postback').slice(0, 512), amountCny, sigOk]).catch(() => {});
    res.json({ ok: true, provider, event: eventName, amount_cny: amountCny, signed: sigOk === 1, unsigned, router: !!cfgByToken });
  } catch (e) { res.status(500).json({ error: e.message }); }
});
};
