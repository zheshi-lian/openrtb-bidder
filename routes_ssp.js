/* routes_ssp.js —— SSP 竞价引擎（/ssp/bid 多 DSP 并发拍卖 + 胜出通知 + 令牌），2026-10-25 从 server.js 拆出
 *
 * 这是平台热路径：二价拍卖 / 品类匹配 / 反作弊 / 频控 / 素材渲染 / 胜出落库扣费 / rw 令牌签发。
 * 行为不变：块体逐字节搬运；Express 注册顺序由 server.js 原位置 mount 保持。
 * 依赖经工厂注入（server.js 里的共享状态如 pubFloor/_aiMomentBuf 按【引用】共享，
 * Map/数组的内容变更互相可见）。唯 DEMAND_PARTNERS 是 let 重赋值型：server.js 侧
 * 任何重赋值后必须调 sspMod.syncDemand(DEMAND_PARTNERS) 同步（目前仅删除 DSP 一处）。
 */
'use strict';
// 与 server.js 同一批模块（Node 模块缓存保证同实例）
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const cache = require('./cache');
const creativeAb = require('./creative_ab');
// 2026-10-27：sim 需求方（oceanengine/generic/mintegral/adcolony）已退出参拍链路，
// callPartner 只剩 mock/local/http 三种形态，不再 require 各 sim adapter。
const security = require('./security');
const retarget = require('./retarget');
const billing = require('./billing');
const brandSafety = require('./brand_safety');
const identity = require('./identity_graph');
// 样本来源 SSOT（2026-11-17）：胜出行要显式标来源，且只有真实竞价能标 real-db-reallog。
const dataProv = require('./ml/data_provenance');
const ml = require('./ml');
const nnTrace = require('./ml/nn_trace');   // 神经 raw 分数值闸门：NULL 不落 0（Number(null) 会变 0 分）
const bidEng = require('./bid');
const metrics = require('./metrics');
const anticheat = require('./anticheat');
const sdkVersion = require('./sdk_version');   // 需求 v1 · F2：SDK 版本号唯一真源
const rewardInteractive = require('./reward_interactive');   // 激励位·互动解锁（大转盘 / 成语），见模块头部说明
const noBid = require('./no_bid_reasons');                  // 空拍原因码单一真源（与竞价内核 / 运营报表共用）

// mount 时注入
let app, pool, clientIp, normalizeDeviceHints, versionLt, AUCTION, DEMAND_PARTNERS, resolveTestMode;
let sdkIntentOf, eventDict, sdkFpHashOf;   // 需求 v1 · E3：SDK 事件意图 + 事件受众
let claimAuction, releaseAuction;          // 拍卖级幂等（req_id）
let flushWinRow, checkLowBalance;          // 成交关键段：只落本请求那一条胜出行；事务提交后触发低余额提醒
let creativeCopy, approvedCreativesOf;     // 原生素材：真实文案判定 + 计划的过审素材清单
// AI 原生形态判定（与 server.js AD_FORMATS 的 aiNative.TEMPLATES 集合保持一致）
function isAiNativeFmt(f) { return ['ai_result', 'ai_inline', 'ai_followup', 'ai_hint', 'ai_reward', 'ai_task'].indexOf(String(f || '')) >= 0; }
// HTML 文案剥标签取纯文本（AI 卡正文只收纯文本，双行截断由模板负责）
function stripHtmlText(s) { return String(s || '').replace(/<style[\s\S]*?<\/style>/gi, ' ').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim(); }
// ai_task 创意校验：content 必须是 {question, options[2..6]} JSON（option 为非空字符串）
function validTaskJson(content) {
  try {
    const j = typeof content === 'string' ? JSON.parse(content) : content;
    if (!j || typeof j.question !== 'string' || !j.question.trim()) return false;
    if (!Array.isArray(j.options)) return false;
    const opts = j.options.filter(o => typeof o === 'string' && o.trim());
    return opts.length >= 2 && opts.length <= 6;
  } catch (e) { return false; }
}
function parseTaskJson(content) {
  try {
    const j = JSON.parse(String(content || ''));
    if (!validTaskJson(content)) return null;
    return {
      question: String(j.question).trim().slice(0, 80),
      options: j.options.filter(o => typeof o === 'string' && o.trim()).map(o => o.trim().slice(0, 24)),
      reward: j.reward ? String(j.reward).trim().slice(0, 40) : '',
    };
  } catch (e) { return null; }
}
let partnerBreaker, localBreaker, LOCAL_DSP_TIMEOUT_MS, _nobidWarnAt, pubFloor, FALLBACK_PCTR, contextualEstimate, impressionMicros;
let recordSsp, enqueueLog, _aiMomentBuf, aiMomentOf, flushLog, rateHit, RW_TTL_MS, RW_MIN_RATIO;
let buildNative, wrapViewAd, safeJson, pickCreative, ensureClickableAdm, buildFormatAd, creativeFits, RW_MEDIA;
let RW_DURATION, buildVast, rwIssue, bidFpRisk, parseUA, reqDeviceType, anticheatHint, reqDeviceId;
let reqOs, ingestSdkIntel, winNoticeId, winNoticeUrls, notifyInternal, rate;

// ===== 供给方：SSP（OpenRTB 端点，多 DSP 并发拍卖）=====
const pubMetaCache = new Map(); // domain -> {rate,cat,geo,keywords}（内存快取；底层由 cache 持久化到 Redis）
// 竞价热路径配置内存快照：bs_blacklist / waterfall_rules / ab_experiments 变更频率低(秒级)，
// 但原实现每请求同步查库(单次~130ms)，直接决定 p99。改为内存缓存+过期回源，命中即返回。
const _cfgMemo = new Map();
async function memoQuery(key, ttlMs, sql, params) {
  const hit = _cfgMemo.get(key);
  if (hit) {
    if (Date.now() - hit.ts < ttlMs) return hit.val;            // 新鲜：直接返回
    setImmediate(() => {                                        // 过期：后台刷新，本次仍返回旧值(不阻塞)
      pool.query(sql, params || []).then(([rows]) => _cfgMemo.set(key, { ts: Date.now(), val: rows || [] })).catch(() => {});
    });
    return hit.val;
  }
  try {                                                          // 首次：同步加载
    const [rows] = await pool.query(sql, params || []);
    _cfgMemo.set(key, { ts: Date.now(), val: rows || [] });
    return rows || [];
  } catch (e) { return []; }
}
// P2 准入审核状态专用读取（不复用 memoQuery，原因很具体）：
// memoQuery 的 _cfgMemo 是「每个 worker 各自持有」的内存 Map，而且是 stale-while-revalidate
// ——过期那一刻的请求仍返回旧值、只把刷新丢到后台。在 4 worker 集群下这意味着：
//   运营驳回一家媒体 → 只有接住审核请求的那个 worker 会失效 → 其余 worker 最多还能按
//   「pending/approved」继续售卖 10s，且第一次过期请求永远拿到旧值。
// 驳回是「立刻停止售卖」的合规动作，任何 worker 都不该有窗口期。这里改读 Redis：
//   cache.js 在设 REDIS_URL 时是跨 worker 共享的，和上面热路径里的 cache.incr 走同一条链路
//   （本地一次 GET 约 0.5ms，相对 memoQuery 兜底的 ~130ms DB 往返可忽略）。
// 审核接口写库后同步写一次 Redis，四个 worker 立刻一致；TTL 到期回源 DB 读到的也是最新值，
// 不存在「缓存过期后退回旧状态」的路径。
async function pubReviewStatus(domain) {
  const k = 'pubrev:' + domain;
  try {
    const v = await cache.get(k);
    if (v != null && v !== '') return String(v);
  } catch (e) {}
  try {
    const [[p]] = await pool.query('SELECT review_status FROM publishers WHERE domain=?', [domain]);
    const st = (p && p.review_status) ? String(p.review_status) : 'approved';
    cache.set(k, st, 10000).catch(() => {});
    return st;
  } catch (e) { return 'approved'; }   // 查询失败 fail-open：不阻断售卖
}
async function getPub(domain) {
  if (pubMetaCache.has(domain)) return pubMetaCache.get(domain);
  const cm = await cache.get('pub:' + domain).catch(() => null); // Redis 命中 → 重启也不丢
  if (cm) { pubMetaCache.set(domain, cm); return cm; }
  try {
    const [[p]] = await pool.query('SELECT payout_rate,cat,geo,keywords FROM publishers WHERE domain=?', [domain]);
    const meta = p ? {
      rate: Number(p.payout_rate) || 0.70,
      cat: p.cat || '', geo: p.geo || '', keywords: (p.keywords || '').split(',').filter(Boolean),
    } : { rate: 0.70, cat: '', geo: '', keywords: [] };
    pubMetaCache.set(domain, meta);
    cache.set('pub:' + domain, meta, 5 * 60 * 1000).catch(() => {});
    return meta;
  } catch (e) { return { rate: 0.70, cat: '', geo: '', keywords: [] }; }
}
// /ssp/bid 分段耗时统计（SSP_TIMING=1 时开启，每 50 次打一行）：
// 用于定位成交端延迟构成（报价端只有 3ms，成交端却 150ms+，差距只能来自落库与扣费事务）。
const _sspT = { n: 0, total: 0, flush: 0, notify: 0, ac: 0, pre: 0 };
// 分段明细（SSP_TIMING=3 时开启）：每个请求一行 JSON 追加到 logs/ssp_trace.log，异步写、不占响应时间。
// 与上面的聚合统计互补——聚合只分「反作弊/落库/扣费」三大段，明细把其余时间落到具体步骤，
// 回答「端到端比内核多出来的时间到底花在哪」（12-13 实测：读语句中位 0.3ms，卡顿只落在写入与提交上——
// 本机数据目录在 USB 机械盘，每次提交都要等它落盘；所以提速靠少提交、少写入，见下方成交关键段）。
// 读数方法：scripts/_trace_read.js（段名是「起点」，一段的耗时从它到下一段名之间）。
// 开启方式：.env 里写 SSP_TIMING=3 后重启；量完即删（每请求一次文件追加，只适合诊断，不适合常开）。
const _TRACE_FILE = path.join(__dirname, 'logs', 'ssp_trace.log');
// 随请求一并记录的三个进程内指标（只在诊断模式开启）：GC 停顿（ms）、事件循环最大延迟（ms）、驻留内存变化（MB）。
// 用途：区分「这一步本身慢」与「整进程被别的事占住」——后者会表现为延迟落在随机的 I/O 等待点上。
let _gcBuf = null, _loopH = null;
if (process.env.SSP_TIMING === '3') {
  try {
    const hooks = require('perf_hooks');
    _gcBuf = [];
    new hooks.PerformanceObserver((list) => {
      for (const e of list.getEntries()) { _gcBuf.push({ s: e.startTime, d: e.duration }); if (_gcBuf.length > 200) _gcBuf.shift(); }
    }).observe({ entryTypes: ['gc'] });
    _loopH = hooks.monitorEventLoopDelay({ resolution: 2 }); _loopH.enable();
  } catch (e) { _gcBuf = null; _loopH = null; }
}
function _traceOpen(req, res) {
  const tr = { t0: performance.now(), id: (req.body || {}).id, m: [], rss0: process.memoryUsage().rss };
  if (_loopH) _loopH.reset();
  tr.mark = (k) => { tr.m.push(k, performance.now()); };
  const rj = res.json.bind(res);
  res.json = (body) => {
    try {
      const end = performance.now(), ph = {};
      let prev = tr.t0, pk = 'start';
      for (let i = 0; i < tr.m.length; i += 2) { ph[pk] = +(tr.m[i + 1] - prev).toFixed(2); prev = tr.m[i + 1]; pk = tr.m[i]; }
      ph[pk] = +(end - prev).toFixed(2);
      let gc = 0, gcMax = 0;
      if (_gcBuf) for (const g of _gcBuf) { if (g.s >= tr.t0 && g.s <= end) { gc += g.d; if (g.d > gcMax) gcMax = g.d; } }
      const rss1 = process.memoryUsage().rss;
      fs.promises.appendFile(_TRACE_FILE, JSON.stringify({ ts: new Date().toISOString(), id: tr.id, nbr: body && body.nbr,
        seats: body && body.seatbid ? body.seatbid.length : undefined, e2e: +(end - tr.t0).toFixed(1),
        gc: +gc.toFixed(1), gcMax: +gcMax.toFixed(1), loop: _loopH ? +(_loopH.max / 1e6).toFixed(1) : null,
        rss: +((rss1 - tr.rss0) / 1048576).toFixed(1), rssMB: +(rss1 / 1048576).toFixed(0), ph }) + '\n').catch(() => {});
    } catch (e) {}
    return rj(body);
  };
  return tr;
}

function mount(c) {
  app = c.app, pool = c.pool, clientIp = c.clientIp, normalizeDeviceHints = c.normalizeDeviceHints;
  versionLt = c.versionLt, AUCTION = c.AUCTION, DEMAND_PARTNERS = c.DEMAND_PARTNERS, resolveTestMode = c.resolveTestMode;
  partnerBreaker = c.partnerBreaker, localBreaker = c.localBreaker, LOCAL_DSP_TIMEOUT_MS = c.LOCAL_DSP_TIMEOUT_MS, _nobidWarnAt = c._nobidWarnAt;
  pubFloor = c.pubFloor, FALLBACK_PCTR = c.FALLBACK_PCTR, contextualEstimate = c.contextualEstimate, impressionMicros = c.impressionMicros;
  recordSsp = c.recordSsp, enqueueLog = c.enqueueLog, _aiMomentBuf = c._aiMomentBuf, aiMomentOf = c.aiMomentOf;
  flushLog = c.flushLog, rateHit = c.rateHit, RW_TTL_MS = c.RW_TTL_MS, RW_MIN_RATIO = c.RW_MIN_RATIO;
  buildNative = c.buildNative, wrapViewAd = c.wrapViewAd, safeJson = c.safeJson, pickCreative = c.pickCreative;
  ensureClickableAdm = c.ensureClickableAdm, buildFormatAd = c.buildFormatAd, creativeFits = c.creativeFits, RW_MEDIA = c.RW_MEDIA;
  RW_DURATION = c.RW_DURATION, buildVast = c.buildVast, rwIssue = c.rwIssue, bidFpRisk = c.bidFpRisk;
  parseUA = c.parseUA, reqDeviceType = c.reqDeviceType, anticheatHint = c.anticheatHint, reqDeviceId = c.reqDeviceId;
  reqOs = c.reqOs, ingestSdkIntel = c.ingestSdkIntel, winNoticeId = c.winNoticeId, winNoticeUrls = c.winNoticeUrls;
  notifyInternal = c.notifyInternal, rate = c.rate;
  flushWinRow = c.flushWinRow, checkLowBalance = c.checkLowBalance;   // 成交关键段：单事务落胜出行 + 提交后再查低余额
  claimAuction = c.claimAuction, releaseAuction = c.releaseAuction;
  creativeCopy = c.creativeCopy, approvedCreativesOf = c.approvedCreativesOf;
  // 需求 v1 · E3：事件意图（与 /openrtb2/bid 共用 server.js 的 sdkIntentOf，避免两处漂移）
  sdkIntentOf = c.sdkIntentOf, eventDict = c.eventDict, sdkFpHashOf = c.sdkFpHashOf;
  // ── 平台测试广告位创意（2026-11-18 竞品走查 P1-1 落地）─────────────────
  // au_test_* 单元键恒返回平台测试创意（对标 AdMob 官方测试 ID 的「确定性首日体验」，
  // TopOn Test Tool 的设备维度隔离同理）：库存再薄也能让新开发者第一天看到广告。
  // 边界：报价恒为 0；不进真实拍卖/瀑布/A-B；不落 bid_win_log、不扣预算、不计分成；
  // rewarded 只验证「加载→播放→完播」，granted 恒 false（发奖联调走沙箱计划+rewardUrl）。
  function buildTestAdm(fmt, unitKey, w, h) {
    const _w = Number(w) || 300, _h = Number(h) || 250;
    const FONT = "font-family:-apple-system,'PingFang SC','Microsoft YaHei',Montserrat,sans-serif;";
    const ribbon = (fs) => '<div style="position:absolute;top:34%;left:-14%;width:128%;text-align:center;font-size:' + fs + 'px;font-weight:800;color:rgba(255,255,255,.13);transform:rotate(-14deg);letter-spacing:10px;pointer-events:none;user-select:none">TEST</div>';
    const chip = '<div style="position:absolute;top:6px;left:8px;background:#8b5cf6;color:#fff;font-size:10px;font-weight:800;padding:2px 8px;border-radius:999px;letter-spacing:1px">TEST · 不计费</div>';
    const card = (bh, inner, fs1, fs2) =>
      '<div style="position:relative;width:100%;height:100%;min-height:' + bh + 'px;box-sizing:border-box;overflow:hidden;background:#0c0d12;' + FONT + 'color:#eceef2">' +
      ribbon(fs1) + chip +
      '<div style="position:relative;padding:' + (bh <= 60 ? '0 10px;display:flex;align-items:center;height:100%;box-sizing:border-box;gap:8px' : '16px') + '">' + inner + '</div></div>';
    const okHead = (fs) => '<div style="font-size:' + fs + 'px;font-weight:800;line-height:1.3">✓ 接入成功</div>';
    const meta = (fs) => '<div style="font-size:' + fs + 'px;color:#9aa0ad;line-height:1.5;margin-top:4px">测试单元 <code style="color:#a78bfa">' + unitKey + '</code> · 恒填充 · 不计费 · 不落账</div>' +
      '<div style="font-size:' + fs + 'px;color:#64748b;margin-top:4px">上线前请到 /ad_units.html 替换为你的真实单元键</div>';
    const f = String(fmt || 'banner').toLowerCase();
    if (f === 'rewarded' || f === 'video') {
      const media = process.env.RW_MEDIA || 'https://media.w3.org/2010/05/sintel/trailer.mp4';
      const vast = '<VAST version="4.0"><Ad id="test"><InLine><AdSystem>applink-test</AdSystem><AdTitle>TEST Rewarded（平台测试素材 · 不发奖）</AdTitle><Creatives><Creative id="1" sequence="1"><Linear><Duration>00:00:52</Duration><MediaFiles><MediaFile delivery="progressive" type="video/mp4" width="640" height="360"><![CDATA[' + media + ']]></MediaFile></MediaFiles></Linear></Creative></Creatives></InLine></Ad></VAST>';
      return { admType: 'vast4', adm: vast };
    }
    if (f === 'ai_result' || f === 'ai_inline' || f === 'ai_followup' || f === 'ai_hint') {
      const adm =
        '<div class="al-ad" style="box-sizing:border-box;' + FONT + 'border-left:3px solid #8b5cf6;background:#101320;color:#c9cdd6;padding:10px 12px;border-radius:8px;position:relative;overflow:hidden;max-width:560px">' +
        ribbon(26) + chip +
        '<div style="position:relative"><div style="font-size:12px;color:#8b5cf6;font-weight:700;margin-bottom:4px">测试答案赞助 · 明示广告</div>' +
        '<div style="font-size:14px;color:#eceef2;line-height:1.55">这是一条<b>平台测试赞助</b>：接入成功后，这里会按用户当前意图展示广告主文案并明示广告。</div>' +
        '<div style="font-size:11px;color:#64748b;margin-top:6px">测试位不计费不落账 · 上线前换成真实单元键</div></div></div>';
      return { admType: 'html', adm: adm };
    }
    if (f === 'banner' && _h <= 60) {
      const adm =
        '<div style="position:relative;width:100%;height:' + _h + 'px;box-sizing:border-box;overflow:hidden;background:#0c0d12;' + FONT + 'color:#eceef2">' +
        ribbon(22) + chip +
        '<div style="position:relative;height:100%;display:flex;align-items:center;gap:8px;padding:0 10px;box-sizing:border-box">' +
        '<div style="font-size:13px;font-weight:700;white-space:nowrap">✓ 测试位接入成功</div>' +
        '<div style="font-size:11px;color:#9aa0ad;white-space:nowrap;overflow:hidden;text-overflow:ellipsis">' + unitKey + '</div>' +
        '<div style="margin-left:auto;background:#8b5cf6;color:#fff;font-size:11px;font-weight:700;padding:4px 10px;border-radius:999px;white-space:nowrap">不计费</div>' +
        '</div></div>';
      return { admType: 'html', adm: adm };
    }
    // native / mrec / interstitial / banner(大尺寸) / 默认 → 自适应卡片
    const adm =
      '<div style="position:relative;width:100%;max-width:' + Math.max(_w, 300) + 'px;height:100%;min-height:' + Math.max(_h, 140) + 'px;box-sizing:border-box;overflow:hidden;background:#0c0d12;' + FONT + 'color:#eceef2">' +
      ribbon(34) + chip +
      '<div style="position:relative;padding:18px 16px">' +
      okHead(20) +
      '<div style="font-size:12px;color:#9aa0ad;line-height:1.6;margin-top:8px">测试单元 <code style="color:#a78bfa">' + unitKey + '</code>（' + f + '）恒填充 · 不计费 · 不落账。</div>' +
      '<div style="font-size:12px;color:#64748b;line-height:1.6;margin-top:6px">上线前请到「应用与版位」替换为你的真实单元键；发奖联调见 sdk-guide#s2s。</div>' +
      '<div style="margin-top:12px;display:inline-block;background:#8b5cf6;color:#fff;font-size:12px;font-weight:700;padding:6px 16px;border-radius:999px">TEST AD</div>' +
      '</div></div>';
    return { admType: 'html', adm: adm };
  }

app.post('/ssp/bid', async (req, res) => {
  const _dbg = (m) => { if (process.env.SSP_DEBUG === '1') console.log('[ssp-dbg] ' + m); };
  _dbg('t0 id=' + (req.body || {}).id);
  const _t0 = process.env.SSP_TIMING === '1' ? performance.now() : 0;
  const _tr = process.env.SSP_TIMING === '3' ? _traceOpen(req, res) : null;
  const _mk = (k) => { if (_tr) _tr.mark(k); };
  const _tEnd = () => {
    if (!_t0) return;
    _sspT.n++; _sspT.total += performance.now() - _t0;
    if (_sspT.n % 20 === 0) {
      const avg = (x) => +(x / _sspT.n).toFixed(2);
      console.log(`[ssp-timing] n=${_sspT.n} total=${avg(_sspT.total)}ms = anticheat ${avg(_sspT.ac)} + flushLog(落库) ${avg(_sspT.flush)} + notify(扣费) ${avg(_sspT.notify)} + 其余 ${avg(_sspT.total - _sspT.ac - _sspT.flush - _sspT.notify)}`);
      _sspT.n = 0; _sspT.total = 0; _sspT.flush = 0; _sspT.notify = 0; _sspT.ac = 0; _sspT.pre = 0;
    }
    if (process.env.SSP_TIMING === '2') {
      console.log(`[ssp-timing-each] total=${(performance.now() - _t0).toFixed(1)}ms`);
    }
  };
  const ip = clientIp(req);
  ingestSdkIntel(req.body);   // SDK 指纹采集：与 /openrtb2/bid 同一入口语义，放最前面避免漏采
  if (rateHit(ip)) return res.status(429).json({ error: 'rate limited' }); // 反作弊：单 IP 频率限制
  // 容量节流：QPS 超限或 p99 恶化时主动降载，宁可少接也不能把全站拖成超时雪崩
  const th = bidEng.shouldProcess({ key: 'ssp', priority: 'normal' });
  if (!th.ok) { metrics.incr('throttled'); return res.status(503).json({ id: (req.body || {}).id, seatbid: [], nbr: 8, retry_after_ms: th.retryAfterMs }); }
  const t0 = Date.now(); cache.incr('bid_requests'); metrics.incr('bid_requests');
  // 竞价端到端延迟观测（SLO: p99<10ms）：包裹 res.json，任何返回路径都计入，供 /metrics 与 /api/console/slo 断言
  const _respJson = res.json.bind(res);
  res.json = (body) => { try { metrics.observe('bid', Date.now() - t0); } catch (e) {} return _respJson(body); };
  const br = req.body || {};
  if (!br.id) return res.status(400).json({ error: 'missing id' });
  _dbg('after-normalize'); normalizeDeviceHints(br);   // P0-3：缺 os/w/h 先按 UA 补全，再进反作弊
  const publisher = (br.site && br.site.domain) || 'unknown';
  // P0-4：广告单元归属校验 —— 有单元的媒体，填错/抄错 ID 时返回明确 nbr:9，而不是“静默 0 填充”
  const _imp0 = (br.imp && br.imp[0]) || {};
  const _impExt0 = _imp0.ext || {};
  // 广告位标识三选一：平台扩展 ad_unit_id → OpenRTB 标准 imp[].tagid → 空。
  // 标准接入方通常只发 tagid；此前不认 tagid，这类曝光会静默归到"空版位"，
  // 本次实测中未归因曝光一度占到媒体报表收入的 34%。
  const _auIdReq = String(_impExt0.ad_unit_id || _impExt0.adUnitId || _imp0.tagid || '').trim();
  // R5（2026-10-26）产品维度归因：请求侧优先（SDK 从 boot placements 透传 imp.ext.product_key），
  // SDK 未带时回落 ad_units.product_key（媒体后台显式绑定列）——不再靠单元名称模糊匹配。
  const _pkReq = String(_impExt0.product_key || '').slice(0, 64);
  let _auPk = '';
  if (_auIdReq && /^au_/i.test(_auIdReq) && !/^au_test_/i.test(_auIdReq)) {
    try {
      const [[_owner]] = await pool.query('SELECT publisher,review_status,review_note,product_key,video_mute,video_autoplay FROM ad_units WHERE ad_unit_id=? LIMIT 1', [_auIdReq]);
      _auPk = String((_owner && _owner.product_key) || '').slice(0, 64);
      const [[_ownCnt]] = await pool.query('SELECT COUNT(*) n FROM ad_units WHERE publisher=?', [publisher]);
      if (_owner && String(_owner.publisher) !== String(publisher)) {
        return res.json({ id: br.id, seatbid: [], nbr: 9,
          ext: { code: 'AD_UNIT_MISMATCH', ad_unit_id: _auIdReq,
            hint: '这个 ad_unit_id 属于另一个媒体域名。请到 /ad_units.html 复制本域名下的单元 ID（广告单元 ID 不是密钥，但不能跨域名混用）。' },
          note: '广告单元不属于当前媒体：' + _auIdReq });
      }
      if (!_owner && Number((_ownCnt || {}).n) > 0) {
        return res.json({ id: br.id, seatbid: [], nbr: 9,
          ext: { code: 'AD_UNIT_UNKNOWN', ad_unit_id: _auIdReq,
            hint: '平台没有这个 ad_unit_id。请到 /ad_units.html 核对（ID 形如 au_xxxxxxxxxxxx），或先用测试 ID au_test_native_001 验证链路。' },
          note: '广告单元不存在：' + _auIdReq });
      }
      // 单元级审核：pending 仍可投放（宽进严管）；rejected 立即停售，并返回可诊断的 nbr=3。
      if (_owner && String(_owner.review_status || 'approved') === 'rejected') {
        cache.incr('blocked_ad_unit_review');
        return res.json({ id: br.id, seatbid: [], nbr: 3,
          ext: { code: 'AD_UNIT_REJECTED', ad_unit_id: _auIdReq,
            hint: '该广告单元已被平台驳回：' + (_owner.review_note || '请到「应用与版位」查看原因并修改后重新提交审核。') },
          note: '广告单元未通过审核：' + _auIdReq });
      }
    } catch (e) { /* 校验失败不阻塞竞价（fail-open） */ }
  }
  _mk('unit');
  // SDK 版本握手：老版本只提示不拦截，响应 ext 里告诉集成方该升级了
  const _sdkVer = String((br.ext && br.ext.sdk && br.ext.sdk.version) || '').trim();
  // 需求 v1 · F2：最新版本不再硬编码，改从 sdk_version（读 public/pub_sdk.js 的 VERSION）取。
  // 此前 '2.1.2' 写死在 3 处，升级漏改一处就会出现"响应说最新是 x、snippet 还指向 y"。
  const _sdkOutdated = !!(_sdkVer && versionLt(_sdkVer, sdkVersion.VERSION));
  // 需求 v1 · E3：SDK 行为事件 → 实时意图。媒体侧真实入口是 /ssp/bid，
  // 此前只有 /openrtb2/bid（DSP 入口）会算 intent_rt，媒体埋了点却永远拿不到回传。
  // recentIntent 有 30s 缓存，这里多调一次不会给热路径增加数据库负担。
  let _sdkIntent = null;
  try { if (sdkIntentOf) _sdkIntent = await sdkIntentOf(br); } catch (e) { _sdkIntent = null; }
  _mk('intent');
  const _intentExt = (_sdkIntent && (_sdkIntent.tags || []).length)
    ? { intent_rt: { source: _sdkIntent.source, tags: _sdkIntent.tags, topic: _sdkIntent.topic,
        intent: _sdkIntent.intent, window_min: _sdkIntent.window_min } }
    : {};
  let acWarnings = [];
  // 真人/代理流量分类（2026-11-01）：反作弊门禁的副产品直接转成流量质量凭证。
  // human=过门禁且无告警；suspect=有 warn 级信号；bot=有 block 级信号（仅测试链路放行）；
  // unknown=反作弊未跑/异常。随胜出行落库，广告主报表透出为「真人曝光占比」。
  let acVerdict = 'unknown';
  _dbg('after-intent'); const pub = await getPub(publisher); _dbg('got-pub'); _mk('pub');   // 媒体方画像(含 supply crawler 回填的 cat/geo)
  // P2 准入审核：仅「已驳回」的媒体停止售卖（pending 仍可投放 = 宽进严管），避免把新接入的
  // 媒体直接打成 0 填充。走 Redis（跨 worker 共享 + 审核接口写库后同步失效）而非单 worker
  // 内存 memo，合规结论在任何 worker 都即时生效（详见上方 pubReviewStatus 的注释）。
  try {
    _dbg('before-rev'); const rev = await pubReviewStatus(publisher); _dbg('after-rev=' + rev);
    if (rev === 'rejected') {
      cache.incr('blocked_publisher_review');
      return res.json({ id: br.id, seatbid: [], nbr: 3, note: '该媒体未通过平台准入审核，已停止售卖其库存' });
    }
  } catch (e) {}
  _mk('rev');
  // ① 竞价请求留痕（填充率的分母）：无论最终有无填充，请求都要计数，否则算不出填充率。
  // 测试请求也落库（媒体自检要看「确实发到了 /ssp/bid」），但带 is_test=1，生产报表/填充率分母会排除。
  const _reqIsTest = (resolveTestMode(br) || req.headers['x-test-mode'] === '1' || req.headers['x-sandbox-mode'] === '1') ? 1 : 0;
  // 品类库存覆盖（2026-10-27）：把本次请求"实际生效"的品类并集落库——竞价匹配（bid_kernel）
  // 用的就是这套并集，落库口径必须一致，否则覆盖报表与真实匹配两张皮。
  // 来源：imp.ext.cat(s) + site.cat(s) + 媒体申报 publishers.cat；全空 = 未申报（cat_missing_rate 的分子）。
  // ⚠ 用入口处的 _impExt0/_imp0：`imp` 到 276 行才声明，此处引用是 TDZ ReferenceError
  //   （已踩：所有 /ssp/bid 请求被 unhandled rejection 打崩 worker，进程反复重启）。
  // ⚠ 采集函数必须是【函数声明】：具名函数表达式 `(function foo(){})()` 的名字只在自身
  //   作用域可见，后面再调用 foo 是 ReferenceError（bid_kernel _pushCat 踩过同款，注释在案）。
  function _collectCats(v) {
    if (v == null) return;
    if (Array.isArray(v)) { v.forEach(_collectCats); return; }
    String(v).toLowerCase().split(',').map(s => s.trim()).filter(Boolean).forEach(s => _catsSet.add(s));
  }
  const _catsSet = new Set();
  _collectCats(_impExt0 && (_impExt0.cats || _impExt0.cat));
  _collectCats(br.site && (br.site.cats || br.site.cat));
  _collectCats(pub && pub.cat);
  const _catsReq = Array.from(_catsSet).slice(0, 12).join(',').slice(0, 160);
  _dbg('before-enqueue'); enqueueLog('req', [String(br.id || ''), String(publisher), _auIdReq.slice(0, 32), _reqIsTest, (_pkReq || _auPk || ''), _catsReq]);
  // ⑤ 品牌安全黑名单：命中即不参拍（pre-bid 屏蔽），而不是"先曝光再下架"
  // （媒体屏蔽广告主名单已在 scoreOwnDemand 内读取并过滤，两个竞价入口共用同一处逻辑）
  try {
    const [bl] = await memoQuery('bs:' + publisher, 15000, "SELECT kind,value FROM bs_blacklist WHERE enabled=1 AND scope IN ('*',?)", [publisher]);
    const kw = String((br.site && br.site.keywords) || '');
    const hit = (bl || []).find(function (x) {
      if (x.kind === 'domain') return String(publisher).toLowerCase().indexOf(String(x.value).toLowerCase()) >= 0;
      if (x.kind === 'keyword') return kw.toLowerCase().indexOf(String(x.value).toLowerCase()) >= 0;
      return false;
    });
    if (hit) { cache.incr('bs_blacklist_blocked'); return res.json({ id: br.id, seatbid: [], nbr: 3 }); }
  } catch (e) {}
  _mk('bs');
  // P1 隐私同意(GDPR/CCPA)透传：从 OpenRTB regs / user.consent 取，落库用于合规审计
  const consent = (br.user && br.user.consent) || '';
  const regs = br.regs ? JSON.stringify(br.regs) : '';
  // P2 竞价侧设备频次风控：单设备窗口内竞价超阈值 → 设备农场嫌疑
  const devFp = (br.device && br.device.ext && br.device.ext.fp) || (br.imp && br.imp[0] && br.imp[0].ext && br.imp[0].ext.device_fp) || '';
  const fr = bidFpRisk(devFp, ip);
  if (!fr.ok) return res.status(429).json({ error: 'device risk', why: fr.reason });
  // P1 底价优化：媒体方未设底价时，用该媒体方近期清盘价 EMA 作为建议底价（动态底价）
  const imp0 = (br.imp && br.imp[0]) || {};
  if (!imp0.bidfloor || Number(imp0.bidfloor) <= 0) {
    const sf = pubFloor[publisher];
    if (sf) imp0.bidfloor = Math.max(0.5, +(sf * 0.9 / 1e6).toFixed(4));
  }
  // 供给上下文补全：媒体方 SDK 未带 cat/geo 时，用已爬取的画像补全 → 提升意图匹配 eCPM
  const imp = (br.imp && br.imp[0]) || {};
  br.imp = br.imp || [imp];
  if (!imp.ext) imp.ext = {};
  if (!imp.ext.cat && pub.cat) imp.ext.cat = pub.cat;
  if (!(br.device && br.device.geo && br.device.geo.country) && pub.geo) {
    br.device = br.device || {}; br.device.geo = br.device.geo || {}; br.device.geo.country = pub.geo;
  }
  const kw = ((br.site && br.site.keywords) || '').split(',').filter(Boolean);
  if (pub.keywords.length && !kw.length) { br.site = br.site || {}; br.site.keywords = pub.keywords.join(','); }
  // 身份解析（供给侧同样需要：频控、跨 App 识别、设备级反作弊都依赖 canonical 设备标识）
  const idReqS = identity.fromOpenRTB(br);
  const idResS = identity.resolve(idReqS.ids, idReqS.signals, { consented: idReqS.consented, bundle: idReqS.signals.bundle });
  // 品牌安全：供给侧命中 GARM Floor（色情/暴力/仇恨等零容忍内容）→ 直接不卖，保护所有广告主
  const bsSup = brandSafety.classify({
    publisher, domain: publisher, bundle: (br.app && br.app.bundle) || '',
    app_category: imp.ext.cat || '', keywords: kw, title: (br.site && br.site.name) || '',
  });
  if (bsSup.garmTier === 0) {
    metrics.incr('brand_safety_blocked');
    brandSafety.logEvent(0, publisher, { code: 'GARM_FLOOR', detail: bsSup.floorHit }).catch(() => {});
    return res.json({ id: br.id, seatbid: [], nbr: 3 });   // nbr=3 无效请求（未通过审核/政策）
  }
  // 反作弊门禁：黑名单 → bot 信号 → 频率异常 → 曝光上限（平台级流量质量管控）
  _mk('pre_ac');
  const _tAC = process.env.SSP_TIMING === '1' ? performance.now() : 0;
  try {
    const acResult = await anticheat.check({
      deviceId: (idResS.canonicalId || ''),
      ip: ip,
      publisher: publisher,
      device: br.device || {},
      user: br.user || {},
      ua: (br.device && br.device.ua) || '',
    });
    // 【P1 修复 2026-10-30】测试链路不做反作弊硬拦。
    // 演示页/联调每点一次形态就是一次竞价，同一设备几秒内十几次请求 → 被“设备/同IP 请求过于频繁”
    // 直接 nbr:3 拦掉（实测从第 6 张卡片开始全部 NO_FILL），访客只会读成“平台没广告/演示是假的”。
    // 沙箱流量零计费、本就是合成流量，拦它没有任何反欺诈收益；保留警告与事件日志，可观测性不变。
    // （注意：testMode 在本函数后方才计算，这里用同一判定函数就地求值。）
    const _acTestMode = resolveTestMode(br) || req.headers['x-test-mode'] === '1' || req.headers['x-sandbox-mode'] === '1';
    if (!acResult.ok && !_acTestMode) {
      cache.incr('anticheat_blocked');
      anticheat.recordBlock(idResS.canonicalId || '', ip).catch(() => {});
      for (const r of acResult.reasons) {
        anticheat.logEvent({
          device_id: idResS.canonicalId || '',
          ip: ip,
          publisher: publisher,
          reason: r.code,
          action: r.severity === 'warn' ? 'warn' : 'block',
          detail: r.detail || '',
        }).catch(() => {});
      }
      // ⚠ 只回一个 nbr:3 对集成中的开发者是黑盒：他不知道自己被反作弊拦了，
      // 只会看到"没广告"，然后反复重试 —— 反而把 IP/设备频控打得更死。
      // 所以这里必须给出「人话原因 + 怎么解决」，并提供调试端点让媒体自检。
      return res.json({
        id: br.id, seatbid: [], nbr: 3,
        ext: {
          anticheat: acResult.detail,
          blocked: true,
          reasons: (acResult.reasons || []).map(r => ({ code: r.code, detail: r.detail, severity: r.severity })),
          hint: anticheatHint((acResult.reasons || []).map(r => r.code)),
          debug_url: '/api/anticheat/debug',
        },
        note: '请求被反作弊拦截：' + anticheatHint((acResult.reasons || []).map(r => r.code)),
      });
    }
    for (const r of acResult.reasons) {
      if (r.severity === 'warn' || !acResult.ok) {
        cache.incr('anticheat_warn');
        anticheat.logEvent({
          device_id: idResS.canonicalId || '',
          ip: ip,
          publisher: publisher,
          reason: r.code,
          action: 'warn',
          detail: r.detail || '',
        }).catch(() => {});
      }
    }
    acWarnings = (acResult.warnings || []).map(r => ({ code: r.code, detail: r.detail }));
    const _acSev = (acResult.reasons || []).map(r => String(r.severity || 'warn'));
    // R8-0（2026-11-01 数据核查结论）：生产成交里 suspect 占 831/834，其中 88% warn 是
    // BOT_SIG_INVALID_IP——本机/内网走查请求（真实用户必经 Cloudflare，req.ip 为公网出口）。
    // 新增 internal 分类：① 来源 IP 为内网/回环；② 未带 CF-Connecting-IP（直连源站，绕过代理）。
    // internal 不进 human/suspect 生产口径（GATE 脚本同步排除），走查流量从此结构性剥离而非污染判定。
    const _rawIp = String(ip || '');
    const _isInternalIp = !_rawIp || /^(127\.|10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|::1|fc|fd)/i.test(_rawIp) || _rawIp === 'localhost';
    const _viaProxy = !!(req.headers && (req.headers['cf-connecting-ip'] || req.headers['x-forwarded-for']));
    acVerdict = _isInternalIp || !_viaProxy ? 'internal'
      : (_acSev.includes('block') ? 'bot' : (_acSev.length ? 'suspect' : 'human'));
    // 演示/预览流量单列（2026-11-16）：publisher-demo.html 用 pdemo-* 请求 id 故意绕开沙箱
    // 以拿到真实出价，但它是运营预览、不是媒体投放——此前被记为 human，进而
    // ① 把「曝光确认覆盖率」拉低到 40%（演示页从不渲染 SDK 曝光信标）；
    // ② 把演示成交价混进全站成交价分布（胜率曲线/底价建议的样本里混入假流量）。
    // 判定双保险：演示媒体域 demo.* 或 pdemo-* 请求 id；只影响统计口径，不影响计费与投放。
    if (/^demo\./i.test(String(publisher || '')) || /^pdemo-/i.test(String(br.id || ''))) acVerdict = 'demo';
  } catch (e) { /* 反作弊检查失败不阻塞竞价（fail-open） */ }
  if (_tAC) _sspT.ac += performance.now() - _tAC;
  _mk('ac');
  // 竞价总 deadline：到点即返回已到达的出价，p99 不再被最慢的 partner 决定
  // 库存范围开关：公开落地页广告位带 ownOnly 时，只让「自有」需求方参与，
  // 外部/Kuaishou 演示创意不进公开页面；管理台/演示页走完整多需求方竞价（竞价引擎逻辑不变）。
  // ── 测试广告位短路（2026-11-18 竞品走查 P1-1 落地）────────────────────
  // au_test_* 单元键 = 平台官方测试位：不走拍卖，恒返回平台测试创意。库存再薄，
  // 新开发者第一天也能确定性看到广告（对标 AdMob 官方测试 ID 的零风险首日体验）。
  // 边界：报价恒 0；不进真实拍卖/瀑布/A-B；不落 bid_win_log、不扣预算、不计分成；
  // rewarded 只验证加载→播放→完播，granted 恒 false（发奖联调走沙箱计划+rewardUrl）。
  if (_auIdReq && /^au_test_/i.test(_auIdReq)) {
    try {
      const _tf = String((_impExt0 && _impExt0.ad_type) || (_imp0 && _imp0.ext && _imp0.ext.ad_type) || 'banner').toLowerCase();
      const _tb = _imp0 && _imp0.banner ? _imp0.banner : {};
      const _t = buildTestAdm(_tf, _auIdReq, _tb.w, _tb.h);
      cache.incr('test_unit_served');
      return res.json({
        id: br.id,
        seatbid: [{ bid: [{
          impid: 'testimp-' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6),
          price: 0,
          adm: _t.adm,
          ext: { test: true, code: 'TEST_UNIT', ad_format: _tf, adm_type: _t.admType, cid: 0, crid: 'test-' + _tf },
        }], seat: 'test' }],
        ext: { test: true, code: 'TEST_UNIT' },
        note: '平台测试广告位（au_test_*）：恒填充 · 不计费 · 不落账；上线前请到 /ad_units.html 替换为真实单元键。',
      });
    } catch (e) { /* 测试创意构建失败不阻塞（落回正常链路，由竞拍兜底） */ }
  }
  // 测试链路开关（P1 强化）：识别四种写法，任一命中即进入「自测沙箱」——
  //   ① br.ext.test / imp.ext.test（OpenRTB 直接开关）
  //   ② br.ext.prebid.test（Prebid.js 标准写法）
  //   ③ Test AdUnit ID（au_test_*）—— 行业惯例，媒体无需改请求体，只换单元 ID 即可
  //   ④ X-Test-Mode / X-Sandbox-Mode 请求头（脚本 / curl 友好）
  // 进入测试链路后：仅自有 DSP 参拍、仅 is_test=1 的自测计划可胜出、
  // 胜出按 test 计费（不扣真实预算/余额、不计媒体分成/平台收入）。
  const testMode = resolveTestMode(br) || req.headers['x-test-mode'] === '1' || req.headers['x-sandbox-mode'] === '1';
  // 测试【写入】标记（2026-11-18）：与 testMode 分开，两个问题不要混成同一个开关。
  //   testMode  → “这整场竞价跑沙箱”：仅自有 DSP 参拍、仅 is_test=1 的自测计划可胜出。
  //   testWrite → “这行不许当真实样本”：只影响落库的 is_test / label_source，竞价规则不变。
  // 验证脚本要的是后者。做成同一个开关的代价是实测过的：断言成交的套件必需生产库存，
  // 套上沙箱就只剩 nbr=2（无合格候选），于是测试行只能以 is_test=0 落库，
  // 在标记层面和真实回流长得一模一样 —— 历史 4321 行就是这么积出来的（见 scripts/tag_legacy_wins.js）。
  const testWrite = testMode || req.headers['x-test-write'] === '1';
  if (testMode) {
    br.ext = br.ext || {}; br.ext.test = true;  // 透传给自有 DSP 评分内核，使其只取 is_test=1 候选
  }
  let partners = (imp.ext && imp.ext.ownOnly) ? DEMAND_PARTNERS.filter(p => p.isOwn) : DEMAND_PARTNERS.slice();
  if (testMode) partners = partners.filter(p => p.isOwn); // 测试链路不引入外部真实/模拟需求方，保持沙箱纯净
  // ② 多级 Waterfall：按 (scope, ad_unit, country) 的规则把需求源分成 N 个层级（tier）
  //   · position = 层级序号（越小越先），同一 position 的多个需求源属于同一层
  //   · floor_cny = 该层底价（元），转发给该层需求方时写进 imp.bidfloor，低于此价不出价
  //   · mode = parallel（层内并发，默认）/ sequential（逐层询价，上一层无填充才问下一层）
  //   · timeout_ms = 该层等待上限（0 = 用全局 deadline）
  // 无规则时保持原有行为：全部需求方一次并发拍卖。
  let wfTiers = [];
  try {
    const auidW = String(_impExt0.ad_unit_id || _impExt0.adUnitId || _imp0.tagid || '');
    const [wr] = await memoQuery('wf:' + publisher + ':' + auidW, 15000,
      'SELECT demand_source,position,floor_cny,mode,timeout_ms FROM waterfall_rules WHERE enabled=1 AND scope IN (?,?) AND (ad_unit_id=? OR ad_unit_id="") ORDER BY position ASC, id ASC',
      [publisher, '*', auidW]).catch(async () =>
        await memoQuery('wf2:' + publisher + ':' + auidW, 15000,
          'SELECT demand_source,position,floor_cny FROM waterfall_rules WHERE enabled=1 AND scope IN (?,?) AND (ad_unit_id=? OR ad_unit_id="") ORDER BY position ASC, id ASC',
          [publisher, '*', auidW]));
    if (wr && wr.length) {
      const tierMap = new Map();
      wr.forEach(function (r) {
        const pos = Number(r.position) || 0;
        let t = tierMap.get(pos);
        if (!t) {
          t = { position: pos, floorCny: Number(r.floor_cny) || 0, mode: String(r.mode || 'parallel').toLowerCase(), timeoutMs: Number(r.timeout_ms) || 0, sources: [] };
          tierMap.set(pos, t);
        }
        if (t.sources.indexOf(r.demand_source) < 0) t.sources.push(r.demand_source);
        if (Number(r.floor_cny) > t.floorCny) t.floorCny = Number(r.floor_cny);
        if (String(r.mode || '').toLowerCase() === 'sequential') t.mode = 'sequential';
        if (Number(r.timeout_ms) > t.timeoutMs) t.timeoutMs = Number(r.timeout_ms) || 0;
      });
      wfTiers = Array.from(tierMap.values()).sort((a, b) => a.position - b.position);
      // 排序兜底：即便走并发模式，也保证响应里的需求方顺序与层级一致
      const pos = {};
      wr.forEach(function (r) { if (pos[r.demand_source] == null) pos[r.demand_source] = Number(r.position); });
      partners = partners.slice().sort(function (a, b) {
        const pa = pos[a.name] != null ? pos[a.name] : 999, pb = pos[b.name] != null ? pos[b.name] : 999;
        return pa - pb;
      });
    }
  } catch (e) {}
  _mk('wf');
  // ③ A/B：按请求 id 稳定分桶，demand_source 组直接裁剪参与方；bid_floor / ecpm_weight 由变体参数生效
  let abExp = null, abVariant = null;
  try {
    const [exps] = await memoQuery('abexp', 30000, 'SELECT * FROM ab_experiments WHERE status=1 ORDER BY id DESC LIMIT 1');
    if (exps && exps[0]) {
      abExp = exps[0];
      const cfg = safeJson(abExp.config) || {};
      const variants = cfg.variants || [];
      if (variants.length) {
        const h = crypto.createHash('sha1').update(String(br.id || '') + String(abExp.id)).digest('hex');
        abVariant = variants[parseInt(h.slice(0, 8), 16) % variants.length];
        if (abVariant && abExp.kind === 'demand_source' && Array.isArray(abVariant.demand_sources)) {
          const allow = abVariant.demand_sources;
          partners = partners.filter(function (p) { return allow.indexOf(p.name) >= 0; });
        }
        // bid_floor 组：把变体倍率写进转发请求的 bidfloor，让自有 DSP 真正按新底价过滤
        // （此前只记录曝光、不改变行为，属于"假实验"）
        if (abVariant && abExp.kind === 'bid_floor' && Number(abVariant.floor_mul) > 0) {
          const mul = Number(abVariant.floor_mul);
          (br.imp || []).forEach(function (x) {
            if (!x) return;
            const base = Number(x.bidfloor) > 0 ? Number(x.bidfloor) : 1.0;
            x.bidfloor = Number((base * mul).toFixed(4));
          });
        }
      }
    }
  } catch (e) {}
  _mk('ab');
  // 单个需求方询价（抽成函数：多级瀑布流要按层重复调用，且每层可带自己的底价）
  // 2026-10-27：sim 座席分支（oceanengine/generic/mintegral/adcolony）已删，
  // 剩余形态 = mock（演示占位）/ local（自有 zhuque-dsp）/ http（真实 OpenRTB 询价）。
  const callPartner = async (p, body) => {
    if (p.type === 'mock') {
      const imp = (body.imp && body.imp[0]) || {};
      return { seatbid: [{ seat: p.name, bid: [{ id: 'b-mock', impid: imp.id, price: p.priceMicros, adm: p.adm, crid: p.crid, cid: 0, ext: { cid: 0 } }] }] };
    }
    if (p.type === 'local' && typeof p.bid === 'function') {
      // 进程内自有 DSP：去自回环 HTTP，省一次往返 + 并发翻倍。
      // 也挂熔断：自有 DSP 若死循环/死锁会直接拖死整条竞价链路（此前无任何超时保护）。
      const lb = localBreaker.get(p.name);
      if (lb && lb.until > Date.now()) { cache.incr('local_breaker_skip'); return null; }
      const lc = new AbortController();
      const lto = setTimeout(() => lc.abort(), LOCAL_DSP_TIMEOUT_MS);
      try {
        const r = await p.bid(body, { internal: true, signal: lc.signal });
        clearTimeout(lto); localBreaker.delete(p.name);
        return r;
      } catch (e) {
        clearTimeout(lto);
        // 【可观测性】自有 DSP 是竞价的主供给，它的异常必须留痕。
        // 此前这里静默 return null：异常被吞 → 表现为"全站 no-bid"却查不到任何原因，
        // 且熔断器还会把失败累加到 3 次后 60s 不再调用（雪球效应，排障时看到的现象会自愈又复发）。
        console.error('[local] 自有 DSP 异常：' + (e && e.stack ? e.stack.split('\n').slice(0, 5).join(' | ') : e));
        const cur = localBreaker.get(p.name) || { fails: 0, until: 0 };
        cur.fails++;
        if (cur.fails >= 3) { cur.until = Date.now() + 60000; cur.fails = 0; cache.incr('local_breaker_open'); console.error('[local] DSP 熔断(60s)', p.name); }
        return null;
      }
    }
    // 外部 HTTP 需求方：熔断 + 短超时（deadlineAll 只等 100ms，10s 超时毫无意义且堆积资源）
    const pbl = partnerBreaker.get(p.name);
    if (pbl && pbl.until > Date.now()) { cache.incr('demand_breaker_skip'); return null; }
    const ctrl = new AbortController();
    const to = setTimeout(() => ctrl.abort(), Number(process.env.DSP_HTTP_TIMEOUT_MS || 250));
    try {
      const r = await fetch(p.url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body), signal: ctrl.signal });
      clearTimeout(to);
      partnerBreaker.delete(p.name);
      return await r.json();
    } catch (e) {
      clearTimeout(to);
      const cur = partnerBreaker.get(p.name) || { fails: 0, until: 0 };
      cur.fails++;
      if (cur.fails >= 3) { cur.until = Date.now() + 60000; cur.fails = 0; cache.incr('demand_breaker_open'); console.error('[demand] partner 熔断(60s)', p.name, p.url); }
      return null;
    }
  };
  // 把该层底价（元）写进转发请求的 imp.bidfloor，让需求方真的按层底价过滤
  const withFloor = (floorCny) => {
    if (!(Number(floorCny) > 0)) return br;
    const floorMicros = Math.round(Number(floorCny) * 1e6);
    return Object.assign({}, br, { imp: (br.imp || []).map(x => (x ? Object.assign({}, x, { bidfloor: floorMicros }) : x)) });
  };
  const respByName = new Map();
  const collect = (list, responses) => {
    const out = [];
    responses.forEach((resp, idx) => {
      if (!resp) return;
      const partner = list[idx];
      respByName.set(partner.name, resp);
      (resp.seatbid || []).forEach(seat => (seat.bid || []).forEach(bid => out.push({ partner, seat, bid, micros: bid.price || 0 })));
    });
    return out;
  };
  // 全局硬截止：任何一层外部询价都不允许拖过 BID_HARD_DEADLINE_MS（默认 120ms），
  // 把 P99 直接压在"最慢可容忍需求方"之内，而非被任一慢 DSP 拖垮（对标 AppLovin <10ms 目标）。
  // 各层若自带 waterfall_rules.timeout_ms 则优先用层配置，否则用此全局兜底。
  const BID_HARD_DEADLINE_MS = Number(process.env.BID_HARD_DEADLINE_MS || 120);
  // 多 Network 询价埋点（P2）：包一层计时 + 填充标记，火势不完（.catch 吞掉，绝不因埋点失败影响竞价）。
  // 语义：latency_ms = 该需求方本次真实响应耗时；got_bid = 是否回了报价（与 deadline 无关——
  //   回了但超时也算"填充过、只是没被采用"，这样填充率才是"这个网络到底给不给量"的真实口径）。
  const _netReqLog = (rid, name, ms, got) => {
    // 2026-12-13：询价埋点不等结果，改为响应发出后再写（同 bid_bid_log，见「成交关键段复用同一条连接」）
    try {
      afterResp.push(() => pool.query('INSERT INTO net_bid_request (req_id,partner,latency_ms,got_bid) VALUES (?,?,?,?)',
        [String(rid || '').slice(0, 64), String(name || '').slice(0, 64), Math.max(0, Number(ms) || 0), got ? 1 : 0]).catch(() => {}));
    } catch (e) { /* 埋点永不影响主流程 */ }
  };
  const callPartnerTimed = (p, body) => {
    const t0 = Date.now();
    const rid = br.id;
    return Promise.resolve(callPartner(p, body)).then(
      (r) => {
        let got = 0;
        try { got = (r && r.seatbid && r.seatbid[0] && r.seatbid[0].bid && r.seatbid[0].bid.length) ? 1 : 0; } catch (e) {}
        _netReqLog(rid, p.name, Date.now() - t0, got);
        return r;
      },
      () => { _netReqLog(rid, p.name, Date.now() - t0, 0); return null; }
    );
  };
  const runTier = async (list, floorCny, timeoutMs) => {
    if (!list.length) return [];
    const body = withFloor(floorCny);
    const cap = Number(timeoutMs) > 0 ? Number(timeoutMs) : BID_HARD_DEADLINE_MS;
    // 自有 DSP（type='local'）不适用「外部慢询价」的 120ms 硬截止：它是进程内计算，
    // 内部自带 OPENRTB_DEADLINE_MS（默认 300ms）候选循环 deadline，外层预算必须与之匹配
    //（+100ms 收尾余量；可用 LOCAL_DSP_DEADLINE_MS 显式覆盖，设 120 即回退旧行为）。
    // 修复背景：120ms < 300ms 错配导致负载抖动时自有出价（net_bid_request 实测 161~368ms）
    // 被 deadlineAll 到点丢弃 → allBids 为空 → /ssp/bid 全空响应（vloop 回归偶发红灯根因）。
    const localCap = Number(timeoutMs) > 0 ? cap
      : Math.max(cap, Number(process.env.LOCAL_DSP_DEADLINE_MS || (Number(process.env.OPENRTB_DEADLINE_MS || 300) + 100)));
    const jobs = list.map(p => {
      const budget = p.type === 'local' ? localCap : cap;
      return bidEng.deadlineAll([callPartnerTimed(p, body)], budget).then(r => r[0]);
    });
    const responses = await Promise.all(jobs);
    return collect(list, responses);
  };
  // 多级瀑布流执行：sequential = 逐层询价（上一层无填充才问下一层，胜出层级价格更优）
  // parallel = 各层同时询价但各自带层底价；无规则 = 原行为（全量并发一次拍卖）
  _mk('pre_tier');
  // ── 成交关键段复用同一条连接（2026-12-13 成交路径提速）──────────────────────────────
  // 实测（SSP_TIMING=3 分段计时 + 在数据库端口前加时间戳代理逐条量）：卡顿在数据库一侧，只落在
  // 写入和提交上——读 154 条里 1% ≥8ms，写 92 条里 18%，提交 8 条里 50%（中位 17ms）。
  // 根因是数据目录在 USB 机械盘上，每次提交都等它落盘。所以提速靠两件事：少提交（下方把占位、
  // 胜出行、扣费合成一个事务）、少写入（不等结果的旁路留痕挪到响应之后）。
  // 这里先取走一条连接，让成交后的预检查 → 占位 → 胜出行 → 扣费 → 选素材都串在它上面执行：
  // 合并事务必须同一条连接，顺带省掉每条查询各自等连接池分配的开销。
  // （曾以为卡顿来自「取到哪条连接算哪条」的连接池调度，实测只换连接、不改事务时中位仍在 83ms，不是主因。）
  // 不变：语句、顺序、「先有胜出行再扣费」、(imp_id,req_id)/req_id 幂等。事务边界的变化见下方「合并成一个事务」。
  let hot = null, _tx = null, _hotBusy = true;   // _tx：非空 = 本请求的事务仍打开；_hotBusy：处理函数还在用这条连接
  try { hot = await pool.getConnection(); } catch (e) { hot = null; }
  const db = hot || pool;            // 取不到连接时退回连接池，与旧实现一致
  const afterResp = [];              // 响应发出后再执行的旁路写入
  const _crMemo = new Map();         // 本请求内「计划的过审素材清单」去重（同一请求里会查 3–5 次），只活在这一次请求里
  const relHot = () => {
    if (!hot) return;
    const c = hot; hot = null;
    const back = () => { try { c.release(); } catch (e) {} };
    // 兜底：开着事务的连接绝不能还回池里（会被别的请求接着用）
    if (_tx) { _tx = null; c.rollback().catch(() => {}).then(back, back); } else back();
  };
  const _endTxn = async (doCommit) => {
    if (!_tx) return true;
    const c = _tx; _tx = null;
    try { if (doCommit) await c.commit(); else await c.rollback(); return true; } catch (e) {
      try { await c.rollback(); } catch (e2) {}
      console.error('[win-txn] ' + (doCommit ? 'commit' : 'rollback') + ' 失败: ' + (e && e.message));
      return !doCommit;
    }
  };
  if (hot) {
    // 只在处理函数自己发响应时归还：客户端中途断开也不能把「还在用的连接」还回池里。
    // 兜底定时器：万一处理函数异常挂住，60 秒后强制回滚并归还。必须长于数据库的锁等待上限（50 秒）——
    // 否则可能在正常等锁时把连接收走。宁可不成交也不漏连接。
    const _rj = res.json.bind(res);
    res.json = (body) => { _hotBusy = false; relHot(); return _rj(body); };
    res.once('close', () => { if (!_hotBusy) relHot(); });
    setTimeout(() => { if (hot && _hotBusy) { console.error('[win-txn] 请求超时未结束，强制回滚并归还连接'); relHot(); } }, 60000).unref();
  }
  res.once('close', () => { for (let i = 0; i < afterResp.length; i++) { try { afterResp[i](); } catch (e) {} } afterResp.length = 0; });
  _mk('hot');
  const wfTrace = [];
  let allBids = [];
  if (wfTiers.length && wfTiers.some(t => t.mode === 'sequential')) {
    for (const t of wfTiers) {
      const sub = partners.filter(p => t.sources.indexOf(p.name) >= 0);
      if (!sub.length) continue;
      const got = await runTier(sub, t.floorCny, t.timeoutMs);
      wfTrace.push({ tier: t.position, mode: 'sequential', sources: t.sources, floor_cny: t.floorCny, bids: got.length });
      if (got.length) { allBids = got; break; }
    }
    // 兜底：所有层级都没填充时回到全量并发，绝不因为配了顺序瀑布流就空返
    if (!allBids.length) {
      const got = await runTier(partners, 0, 0);
      wfTrace.push({ tier: 'fallback', mode: 'parallel', sources: partners.map(p => p.name), floor_cny: 0, bids: got.length });
      allBids = got;
    }
  } else if (wfTiers.length) {
    const groups = wfTiers.map(t => ({ t, list: partners.filter(p => t.sources.indexOf(p.name) >= 0) }));
    const rest = partners.filter(p => !wfTiers.some(t => t.sources.indexOf(p.name) >= 0));
    const runs = await Promise.all(groups.map(g => runTier(g.list, g.t.floorCny, g.t.timeoutMs)));
    groups.forEach((g, i) => wfTrace.push({ tier: g.t.position, mode: 'parallel', sources: g.t.sources, floor_cny: g.t.floorCny, bids: runs[i].length }));
    if (rest.length) runs.push(await runTier(rest, 0, 0));
    allBids = runs.reduce((a, b) => a.concat(b), []);
  } else {
    allBids = await runTier(partners, 0, 0);
  }
  _mk('tier');
  // P1 统一竞价增强：聚合外部 SSP（类 AppLovin MAX 的"中介聚合多供给"）；SUPPLY_PARTNERS 默认空则不生效
  const supplyPartners = safeJson(process.env.SUPPLY_PARTNERS) || [];
  let sres = [];
  if (!testMode && Array.isArray(supplyPartners) && supplyPartners.length) {
    try {
      sres = await Promise.all(supplyPartners.map(async (sp) => {
        try {
          const ctrl = new AbortController(); const to = setTimeout(() => ctrl.abort(), 10000);
          const r = await fetch(sp.url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(br), signal: ctrl.signal });
          clearTimeout(to); return { sp, json: await r.json() };
        } catch (e) { console.error('supply err', sp.name, e.message); return null; }
      }));
      sres.forEach((s) => {
        if (!s || !s.json) return;
        (s.json.seatbid || []).forEach(seat => (seat.bid || []).forEach(bid => allBids.push({ partner: { name: s.sp.name, isOwn: false }, seat, bid, micros: bid.price || 0 })));
      });
    } catch (e) {}
  }
  if (!allBids.length) {
    // 空拍可观测：计数器 + 限频告警（10s 一条）。排查"为什么没出价"时按 req id 反查 net_bid_request 埋点。
    cache.incr('ssp_no_bid');
    if (Date.now() - _nobidWarnAt > 10000) {
      _nobidWarnAt = Date.now();
      console.warn('[nobid] req=' + String(br.id || '') + ' partners=' + partners.length + ' wfTiers=' + wfTiers.length + ' test=' + (testMode ? 1 : 0));
    }
    // 空拍透出原因（2026-10-23）：把自有 DSP 的候选级 skip 计数回传给调用方。
    // 此前只回一句"检查底价/品类/地域与预算"——媒体与广告主看到这句话仍然不知道该改什么，
    // 只能来问平台。现在 ext.no_bid_reasons 直接给出"每个候选被哪条规则挡下"的计数。
    let _ownReasons = null, _ownDegraded = false;
    // E3：自有 DSP 回的 intent_rt 也要透传到顶层 ext —— 没有它，"埋点后 bid 响应 intent_rt 非空"
    // 这条验收只有在恰好有计划胜出时才可能通过，零余额/审核中导致的空拍会把信号一起吞掉。
    let _ownIntentRt;
    try {
      for (const [, resp] of respByName) {
        // nbr=8 = 内核异常降级 / 容量节流；两者都不是"没库存"，原因必须区分开
        if (resp && (resp._degraded || Number(resp.nbr) === 8)) _ownDegraded = true;
        if (resp && resp.ext && resp.ext.no_bid_reasons && !_ownReasons) _ownReasons = resp.ext.no_bid_reasons;
        if (resp && resp.ext && resp.ext.intent_rt != null && _ownIntentRt === undefined) _ownIntentRt = resp.ext.intent_rt;
        if (_ownReasons && _ownIntentRt !== undefined) break;
      }
    } catch (e) {}
    // A1 池级诊断（需求 v1）：candidates=0 时所有规则计数器都是 0，调用方仍然不知道
    // "是整库里没有计划，还是计划都被审核/余额挡下"。只在空拍分支做一次轻量聚合
    // （不进热路径），把"池子里到底有什么"直接回传，把玄学变成清单。
    if (_ownReasons && Number(_ownReasons.candidates) === 0) {
      try {
        const [[pl]] = await pool.query(
          "SELECT COUNT(*) total, SUM(status=1) on_status, SUM(review_status='pending') pending, " +
          "SUM(review_status='rejected') rejected, SUM(is_test=1) sandbox FROM adv_campaign WHERE 1");
        const [byCat] = await pool.query('SELECT app_category, COUNT(*) n FROM adv_campaign WHERE status=1 GROUP BY app_category ORDER BY n DESC LIMIT 10');
        const [bal] = await pool.query('SELECT COUNT(*) n FROM adv_balance WHERE balance_micros <= 0');
        _ownReasons.pool = {
          campaigns_total: Number(pl.total) || 0,
          campaigns_on: Number(pl.on_status) || 0,
          review_pending: Number(pl.pending) || 0,
          review_rejected: Number(pl.rejected) || 0,
          sandbox_only: Number(pl.sandbox) || 0,
          by_category: (byCat || []).map(r => ({ app_category: r.app_category || '(空)', n: Number(r.n) || 0 })),
          advertisers_zero_balance: Number((bal[0] || {}).n) || 0,
        };
        _ownReasons.pool_hint = _ownReasons.pool.campaigns_on === 0
          ? '没有任何 status=1 的计划 —— 这是广告主/运营侧的配置问题，不是竞价链路问题'
          : (_ownReasons.pool.review_pending > 0
            ? '有 ' + _ownReasons.pool.review_pending + ' 条计划卡在审核（review_status=pending）'
            : '池子里有在投计划，但都被请求侧条件挡下 → 看 by_campaign 与各计数器');
      } catch (e) { /* 诊断失败绝不影响竞价响应 */ }
    }
    // 2026-11-06：自有 DSP 没给可诊断结果时，用同一份 SSOT 补真实原因。
    // 旧实现这里 _ownReasons=null → ext 里没有 no_bid_reasons，note 却写死"检查底价/品类/地域与预算"，
    // 把内核异常 / 需求方超时统统误报成客户的配置问题。
    if (!_ownReasons) {
      const _d0 = noBid.fallback({ degraded: _ownDegraded, noOwnResponse: !_ownDegraded });
      _ownReasons = { candidates: 0, by_campaign: [], reasons: _d0.reasons, primary: _d0.primary, summary: _d0.summary };
    }
    // 池级统计补进来后用【同一份判定】重算摘要：否则会出现 pool_hint 说"卡在审核"、
    // summary 却说"检查底价"的两套口径。context 由内核在 no-bid 时一并给出（无循环引用）。
    {
      const _state = Object.assign({}, _ownReasons.context || {}, {
        candidates: Number(_ownReasons.candidates) || 0,
        counters: _ownReasons,
        pool: _ownReasons.pool || null,
        degraded: _ownDegraded,
      });
      const _d = noBid.summarize(_state);
      _ownReasons.reasons = _d.reasons;
      _ownReasons.primary = _d.primary;
      _ownReasons.summary = _d.summary;
    }
    const _extOut = Object.assign({},
      acWarnings.length ? { warnings: acWarnings } : {},
      _intentExt,
      _sdkOutdated ? { sdk: { version: _sdkVer, latest: sdkVersion.VERSION, outdated: true, upgrade: sdkVersion.STABLE_URL } } : {},
      _ownReasons ? { no_bid_reasons: _ownReasons } : {},
      _ownIntentRt !== undefined ? { intent_rt: _ownIntentRt } : {},
      // 排障三件套：本次到底问了谁、谁回了话、走了几层瀑布、是不是测试链路。
      // "没有匹配的广告"有太多种成因，少了这三样只能靠猜。
      { bid_trace: {
          partners: partners.map(p => ({ name: p.name, type: p.type, isOwn: !!p.isOwn })),
          responded: [...respByName.keys()],
          wf_trace: wfTrace,
          test_mode: !!testMode,
        } });
    return res.json({ id: br.id, seatbid: [], nbr: 2,
      ...(Object.keys(_extOut).length ? { ext: _extOut } : {}),
      note: String(_ownReasons.summary || '本次无需求方出价（原因见 ext.no_bid_reasons）') + '（详见 ext.no_bid_reasons）' });
  }
  allBids.sort((a, b) => b.micros - a.micros);
  const best = allBids[0];
  // ① 各需求方出价留痕（胜率的分母=参与次数）：只记 seat 名与价格，不记素材内容
  // 2026-12-13：改为响应发出后再写（见上方「成交关键段复用同一条连接」）。它不等结果，却会占住
  // 连接池最上面的连接、和紧接着的成交关键段抢资源；挪到响应之后对竞价结果零影响
  //（最坏情况＝进程在响应后瞬间崩溃，丢一行留痕——与原先 fire-and-forget 的丢失窗口同量级）。
  (function () {
    const rid = String(br.id || '');
    const _bidRows = [];
    for (let bi = 0; bi < allBids.length; bi++) {
      const it = allBids[bi];
      _bidRows.push([rid, String((it.bid && it.bid.impid) || ''), String((it.partner && it.partner.name) || 'unknown'),
        Number(it.micros) || 0, bi === 0 ? 1 : 0]);
    }
    if (_bidRows.length) afterResp.push(() => {
      for (let bi = 0; bi < _bidRows.length; bi++) pool.query('INSERT INTO bid_bid_log (req_id,imp_id,partner,price_micros,won) VALUES (?,?,?,?,?)', _bidRows[bi]).catch(() => {});
    });
  })();
  const second = allBids.length > 1 ? allBids[1].micros : best.micros;
  const winMicros = AUCTION.secondPrice ? Math.min(best.micros, second + 10000) : best.micros; // 清盘价（CPM micros，报价口径）
  const grossMicros = impressionMicros(winMicros);            // SSP 向需求方实收 = 单次曝光金额（钱口径）
  const payoutMicros = Math.round(grossMicros * pub.rate);    // 给媒体分成(媒体方独立费率)
  // ── 胜出行必须先于扣费落库（P0 账务修正）──
  // notifyCore 在扣费前会校验 (imp_id, req_id) 是否已存在于 bid_win_log（无胜出行 → 判为孤儿、
  // 仅把账本行标 billable=0 而不扣费）。而原先 enqueueLog('win') 排在扣费**之后**，
  // 于是自有 DSP 每次胜出都被自己的孤儿防护拦下：广告照常返回、广告主从未扣费、
  // 媒体分成却照常计提（billing.accruePublisher 在扣费之后无条件执行）
  // —— 这正是"平台账实不符"与"应收虚增/虚减"的系统性根因。
  // 现在：先把胜出行写出并等待落库，再走扣费事务。
  const winBid = { ...best.bid, price: winMicros };
  const bestCid = best.bid.cid || (best.bid.ext && best.bid.ext.cid);
  const winFeat = (best.bid.ext && Array.isArray(best.bid.ext.feat)) ? JSON.stringify(best.bid.ext.feat) : null;
  // ml 决策向量（29 维 v4，bid_kernel 经 bid.ext.feat_ml 原样回传）：落胜出行，供点击/转化回流时
  // attachLabel 回填带标签样本 + learnFromLog 学习。此前只有旧单模型 8 维 feat，维度不符 → 回填静默全挂。
  const winFeatMl = (best.bid.ext && Array.isArray(best.bid.ext.feat_ml)) ? JSON.stringify(best.bid.ext.feat_ml) : null;
  // 引擎现在回传唯一 impid（ext.req_imp_id 才是请求侧 imp.id）——反查 imp 时优先按 req_imp_id 匹配
  const _reqImpId = String((best.bid.ext && best.bid.ext.req_imp_id) || best.bid.impid || '');
  var winImp = null;
  for (var wi = 0; wi < (br.imp || []).length; wi++) {
    if (String((br.imp[wi] || {}).id) === _reqImpId) { winImp = br.imp[wi]; break; }
  }
  // 与入口处同一套取值顺序：平台扩展 → 标准 tagid。否则请求侧认下了 tagid，
  // 落库却写空，媒体在分版位报表里依旧看不到这部分收入。
  const _unitFull = String(((winImp && winImp.ext) ? (winImp.ext.ad_unit_id || winImp.ext.adUnitId) : '') || (winImp && winImp.tagid) || '');
  const adUnitId = _unitFull.slice(0, 32);   // 列宽截断只用于落库
  // 无填充诊断归因口径与 bid_kernel.js 一致（2026-12-11）：publisher 无 site 时回落 app.bundle；
  // 版位进统计键不截断，否则同一版位被拆成两条。
  const _skipPub = String((br.site && br.site.domain) || (br.app && br.app.bundle) || '');
  const _skipCid = Number(bestCid) || 0;
  const winDevice = reqDeviceType(br) || String((br.device && br.device.devicetype) || 0);
  const winCountry = String((br.device && br.device.geo && br.device.geo.country) || '').toUpperCase();
  const winFormat = String((imp.ext && imp.ext.ad_type) || 'banner').toLowerCase();
  const _ua = parseUA(br.device && br.device.ua);
  const winDeviceId = idResS && idResS.canonicalId ? idResS.canonicalId : '';
  // R5：胜出行产品键——请求侧 ext.product_key 优先，回落 ad_units.product_key（_auPk 在入口处已查）
  const winProductKey = String(((winImp && winImp.ext) ? winImp.ext.product_key : '') || _auPk || '').slice(0, 64);
  // ── 空 adm 预检（2026-10-24 账务完整性：计费无展示）────────────────────
  // 真实事故：计划 #18 的胜出引用素材 #18，但素材库里该行已被删（素材删除不自动解绑计划），
  // campaign.creative_html 也是空 → adm='' 照样写胜出行 + 扣广告主 + 计提媒体分成，
  // SDK 端 empty_adm 收起槽位：页面无广告、钱照扣。对账层表现为"消耗与分成都在涨、展示恒为 0"。
  // 在写胜出行/扣费【之前】拦下：无任何可渲染素材（关联表/legacy 绑定/fallback 全空）→ no-bid 不入账。
  // push 形态 adm 本就为空（内容在 ext.push）、rewarded 有平台兜底视频，均不在此列。
  if (!testMode && winFormat !== 'push' && winFormat !== 'rewarded') {
    const [[preCr]] = await db.query(
      `SELECT 1 x FROM campaign_creative cc JOIN creatives c ON c.id=cc.creative_id
        WHERE cc.campaign_id=? AND c.creative_status='approved' AND (c.format=? OR c.format='any') LIMIT 1`,
      [Number(bestCid) || 0, winFormat]).catch(() => [[]]);
    _mk('pre_q1');
    const hasLinked = !!(preCr && preCr.x);
    if (!hasLinked) {
      const [[preLegacy]] = await db.query(
        `SELECT 1 x FROM creatives
          WHERE campaign_id=? AND creative_status='approved' AND (format=? OR format='any') AND IFNULL(content,'')<>'' LIMIT 1`,
        [Number(bestCid) || 0, winFormat]).catch(() => [[]]);
      const [[preCamp]] = await db.query('SELECT IFNULL(creative_html,\'\') h FROM adv_campaign WHERE id=?',
        [Number(bestCid) || 0]).catch(() => [[]]);
      const hasHtml = !!(preCamp && String(preCamp.h || '').trim().length > 30);
      if (!(preLegacy && preLegacy.x) && !hasHtml) {
        cache.incr('win_empty_adm_nobid');
        cache.skipStat(_skipPub, _unitFull, 'win_empty_adm', 1, _skipCid, winFormat);   // 胜出后被拒也进未填充诊断（今日 #117 事故同类）
        return res.json({ id: br.id, seatbid: [], nbr: 2,
          ext: { no_bid_reasons: { empty_adm: { campaigns: [Number(bestCid) || 0],
            reason: '胜出计划无可渲染素材（素材被删未解绑且无 fallback），拒绝成交不计费' } } },
          note: '胜出计划缺素材：请到计划页重新绑定素材——素材库删除不会自动从计划解绑' });
      }
    }
    // 原生位：必须至少有一条可渲染的真实文案（真实标题/5~200 字正文/含标签的 HTML）。
    // 实测计划 61/66 只有文本或通用素材时，页面会出平台占位模板「赞助推广 #cid」，广告主照常扣费
    // ——本轮 43 次胜出中 20 次属占位或不可见。占位模板不是广告：没有可渲染文案就直接 no-bid，
    // 宁可不成交也不收“放了个占位符”的钱。
    if (winFormat === 'native' || isAiNativeFmt(winFormat)) {
      let hasCopy = false;
      try {
        const _crList = await approvedCreativesOf(Number(bestCid) || 0, hot, _crMemo).catch(() => []);
        hasCopy = (_crList || []).some(function (c) {
          return !!creativeCopy({ title: c.title, content: c.content, landing_url: c.landing_url });
        });
      } catch (e) {}
      if (!hasCopy) {
        cache.incr('win_no_renderable_creative_nobid');
        cache.skipStat(_skipPub, _unitFull, 'no_renderable_creative', 1, _skipCid, winFormat);
        return res.json({ id: br.id, seatbid: [], nbr: 2,
          ext: { code: 'NO_RENDERABLE_CREATIVE', no_bid_reasons: { no_creative: { campaigns: [Number(bestCid) || 0],
            reason: '原生/AI 原生位需要可渲染文案（真实标题/正文/HTML），平台占位模板不计费' } } },
          note: '胜出计划没有可渲染的原生素材：占位模板不成交、不计费，请上传原生素材或在计划里补充标题/正文' });
      }
    }
    // ai_task（任务奖励·真互动）：胜出计划必须至少有一条 content 为合法任务 JSON 的过审创意
    // （{question, options[≥2]}）。点不了的"任务卡"就是占位模板 —— 不成交、不计费。
    if (winFormat === 'ai_task') {
      let hasTask = false;
      try {
        const _crList = await approvedCreativesOf(Number(bestCid) || 0, hot, _crMemo).catch(() => []);
        hasTask = (_crList || []).some(function (c) { return validTaskJson(c.content); });
      } catch (e) {}
      if (!hasTask) {
        cache.incr('win_no_task_creative_nobid');
        cache.skipStat(_skipPub, _unitFull, 'no_task_creative', 1, _skipCid, winFormat);
        return res.json({ id: br.id, seatbid: [], nbr: 2,
          ext: { code: 'NO_TASK_CREATIVE', no_bid_reasons: { no_task: { campaigns: [Number(bestCid) || 0],
            reason: '任务奖励位需要 content 为 {question, options[≥2]} JSON 的过审创意，占位不成交不计费' } } },
          note: '胜出计划没有可交互的任务素材：请在素材库上传任务 JSON（question + options），或改投 ai_result 等形态' });
      }
    }
  }
  _mk('pre');
  // ── 拍卖级幂等（req_id）：同一场拍卖只能成交计费一次 ──────────────
  // 竞价的 SDK 重试 / 网络重放会带同一个 req_id，但每次竞价都会生成新的 imp_id，
  // 而账本唯一键是 (imp_id, req_id) → 每次都能“合法”再扣一次（实测同一 req_id 3 次扣费）。
  // 幂等必须立在“拍卖身份”上：首笔成交占位成功才计费，重放只返回同样广告、不二次扣费。
  // ── 占位 + 胜出行 + 扣费：同一个事务，只等一次提交（2026-12-13 成交路径提速）──
  // 实测（方法见上方「成交关键段复用同一条连接」；数据库侧逐条计时用 scripts/_probe_dbproxy.js）：
  // 本机数据库的数据目录在 USB 机械盘上，每次提交都要等它落盘——同一批请求里读取只有 1% 会卡、
  // 写入 18%、提交 50%（中位 17ms）。原先这三步各自独立提交（占位 INSERT、胜出行 INSERT、扣费事务），
  // 成交路径要等三次落盘。合并成一个事务后只等一次，并且三者原子生效：
  //   · 不会出现「有账本行却没有胜出行」的孤儿账本（同一事务、先后次序不变）；
  //   · 不会出现「占了位却没写胜出行」的残留占位（回滚时一并撤销）。
  // 不变的：语句与顺序、「先有胜出行再扣费」、(imp_id,req_id)/req_id 幂等、余额不足不扣费、
  // 测试链路零金额记账、重放行的审计留痕。
  if (hot) { try { await hot.beginTransaction(); _tx = hot; } catch (e) { _tx = null; } }
  let _dupAuction = false, _claimKey = '';
  if (!_tx) {   // 没拿到专用连接或开事务失败：宁可不出广告，也不能在没有事务保护的情况下扣费
    return res.status(503).json({ id: br.id, seatbid: [], nbr: 8, note: '计费服务不可用，已停止返回广告' });
  }
  try {
    // 【P0 补漏 2026-10-30】占位与胜出行不再被 testMode 跳过：
    //   ① 测试链路此前不占位 → 同一 (publisher, req_id) 的重试可以二次成交（实测 2 条账本 / 1 场拍卖）；
    //   ② 测试链路此前不写胜出行 → 账本行永远找不到对应胜出，对账里全成「孤儿账本」
    //      （104 条 0 元孤儿全部来自 is_test 流量），三本账无法逐笔复算。
    // 现在两条链路统一：占位 → 写胜出行（is_test 显式标注）→ 扣费事务。生产报表仍按 is_test 排除。
    const _claim = await claimAuction(publisher, String(br.id || ''), String(best.bid.impid), Number(bestCid) || 0, _tx);
    _dupAuction = !_claim.ok; _claimKey = _claim.key || '';
    _mk('claim');
    // billable=0 的重放行保留审计轨迹（报表/对账统一只认 billable=1）
    // 末尾两个 = 神经网未校准原始分（每次胜出都落，作为 neural:* 校准器的整流样本源）
    const _nnPair = nnTrace.rawPair((best.bid.ext && best.bid.ext.feat_nn) || null);
    const _nn = nnTrace.hasUsablePair(_nnPair) ? _nnPair : { ctr: null, cvr: null };
    enqueueLog('win', [Number(bestCid) || 0, Number(best.bid.crid) || 0, String(best.bid.impid), String(br.id || ''), grossMicros, publisher, consent, winFeat, winFeatMl, adUnitId, winDevice, winCountry, winFormat, _ua.os, _ua.model, winDeviceId, testWrite ? 1 : 0, _dupAuction ? 0 : 1, winProductKey, String((best.partner && best.partner.name) || '').slice(0, 64), acVerdict,
      _nn.ctr, _nn.cvr], testWrite ? '' : dataProv.REAL);   // is_test 写入不是真实回流：不标（=unknown）
    const _tF = process.env.SSP_TIMING === '1' ? performance.now() : 0;
    // 胜出行：只把本请求这一条写进【本事务】（别的请求的行留在共享缓冲里，由它们自己落库）。
    // 写不进去（列数不合规）就不扣费——宁可不出广告，也不产生「扣了费却没有胜出行」的孤儿账本。
    const _winRowState = await flushWinRow(_tx, String(best.bid.impid));
    if (_tF) _sspT.flush += performance.now() - _tF;
    if (_winRowState === 'dropped') throw Object.assign(new Error('win_row_dropped'), { _silent: true });
    _mk('flush');
  if (!_dupAuction && best.partner.isOwn) { // 自有 DSP：广告主按「二价清盘价」付费（不是自己的出价），避免虚高
    {
      const notifyBody = {
        cid: best.bid.cid || (best.bid.ext && best.bid.ext.cid), crid: best.bid.crid,
        impid: best.bid.impid, reqid: String(br.id || ''), price: winMicros, win: true,
        test: testMode ? 1 : 0 // 显式声明本次胜出所属链路，/notify 据此零金额记账（双保险，与 is_test 计划互补）
      };
      notifyBody.sig = security.notifySignature(notifyBody);
      // 【P1 延迟优化】原先这里自环 fetch http://127.0.0.1:PORT/notify —— 同机回环仍是一次完整
      // HTTP 往返（建连 + 序列化 + 集群 LB 转发），实测占 /ssp/bid 端到端 p50 的大头。
      // 改为进程内直调同一套扣费事务（HMAC 校验与幂等完全一致），省掉整段网络开销。
      const _tN = process.env.SSP_TIMING === '1' ? performance.now() : 0;
      // 扣费在本事务里执行（它不自己开/提交事务）：与占位、胜出行同进同退
      const notifyResult = await notifyInternal(notifyBody, _tr, _tx, true);
      if (_tN) _sspT.notify += performance.now() - _tN;
      _mk('notify');
      if (notifyResult._status >= 400 || !notifyResult.counted) {
        // 没有真正成交（计划不存在、计费异常等）→ 整体回滚：占位、胜出行、账本行一并撤销。
        // 媒体重试时仍可正常成交（否则一次失败会永久占住这场拍卖）。
        console.error('[win-txn] 扣费未成立，已整体回滚: ' + JSON.stringify(notifyResult).slice(0, 300));
        await _endTxn(false);
        return res.json({ id: br.id, seatbid: [], nbr: 3, note: '账户余额或计划预算不足，未返回广告' });
      }
      // 成交（含余额不足的留痕行、测试链路零金额记账）：一次提交，占位 + 胜出行 + 扣费同时生效
      if (!(await _endTxn(true))) {
        return res.status(503).json({ id: br.id, seatbid: [], nbr: 8, note: '计费服务不可用，已停止返回广告' });
      }
      _mk('n:commit');
      if (notifyResult.insufficient) {
        // 预算/余额不足：账本行（insufficient=1、charge_micros=0）已留痕，应收口径不虚增。
        // 按原口径把胜出行标 billable=0（没下发广告就不该在生产口径里算一次胜出），并释放占位让重试可成交。
        try { await db.query('UPDATE bid_win_log SET billable=0 WHERE imp_id=? AND req_id=?', [String(best.bid.impid), String(br.id || '')]); } catch (e) {}
        if (_claimKey) await releaseAuction(publisher, String(br.id || ''), hot);
        return res.json({ id: br.id, seatbid: [], nbr: 3, note: '账户余额或计划预算不足，未返回广告' });
      }
      // 【P0 修复 2026-10-30】这里不再因 charged=0 释放占位。
      // charged=0 有两种含义：a) 上面那种「余额不足」；b) 零金额记账成交（测试链路 / is_test 计划 / CPA 延迟计费）。
      // 旧实现一律释放 → 同一 req_id 的重试在 b) 下会再成交一次，同一场拍卖写出两条账本、两条胜出。
      // 是否成交以 counted/insufficient 判定，金额是否为 0 不再影响拍卖身份。
      // 低余额提醒：余额已提交生效后再查（24h 冷却一次，不阻塞成交）
      try { if (checkLowBalance) checkLowBalance(Number(notifyBody.cid) || 0); } catch (e) {}
    }
  } else {
    // 重放（billable=0 的审计行）或外部需求方胜出：只落占位与胜出行
    if (!(await _endTxn(true))) {
      return res.status(503).json({ id: br.id, seatbid: [], nbr: 8, note: '计费服务不可用，已停止返回广告' });
    }
  }
  } catch (e) {
    await _endTxn(false);
    if (!(e && e._silent)) console.error('[win-txn] 成交关键段异常，已整体回滚: ' + (e && e.message ? e.message : e));
    return res.status(503).json({ id: br.id, seatbid: [], nbr: 8, note: '计费服务不可用，已停止返回广告' });
  }
  _mk('notify_end');
  // 再营销池入池（2026-10-24 闭环补断）：必须在【扣费确认之后】——只有成交的曝光才进受众池，
  // 未成交（余额不足被拒 nbr:3）的竞价不再污染池子与 lookalike 种子。
  // 只对自有 DSP 胜出入池（外部需求方的受众由对方自行管理）；测试链路不入池。
  if (best.partner.isOwn && winDeviceId && !testMode && !_dupAuction) {
    try { retarget.observeExposure((best.bid.ext && best.bid.ext.advertiser) || '', Number(bestCid) || 0, winDeviceId, { os: _ua.os, country: winCountry }); } catch (e) {}
  }
  if (!testMode && !_dupAuction) recordSsp(grossMicros, payoutMicros, publisher); // 真实链路且非重放才计入平台收入/指标
  // 胜率模型：只用已确认计费的结果拟合市场分布。
  // 注意这里传的是「报价口径」的 CPM micros（winMicros / best.micros）——模型拟合的是市场价格水平，
  // 与扣费用的是两个单位，不能混用。
  if (!testMode && !_dupAuction) bidEng.onAuctionEnd({
    publisher, format: String((imp.ext && imp.ext.ad_type) || 'banner').toLowerCase(),
    country: (br.device && br.device.geo && br.device.geo.country) || '',
  }, winMicros, true, best.micros); // 测试链路不污染胜率/市场分布模型
  // 媒体应付累计：仅在广告主扣费确认后计提。
  if (!testMode && !_dupAuction) billing.accruePublisher(publisher, payoutMicros, 'WIN:' + String(br.id || '')).catch(() => {}); // 测试链路/重放不计提媒体分成
  // 外部 DSP 真实扣账：非自有需求方胜出时，按其清盘价记下「应收」（对方按此向我们结算），
  // 不再"暂不开放"。同一 (imp_id, req_id) 复合唯一键保证幂等，重复回放不会重复计应收。
  if (!testMode && !_dupAuction && !best.partner.isOwn) {
    pool.query(
      'INSERT INTO dsp_settlement (partner,imp_id,req_id,gross_micros,payable_micros,platform_fee_micros,status) VALUES (?,?,?,?,?,?,?) ' +
      'ON DUPLICATE KEY UPDATE gross_micros=VALUES(gross_micros)',
      [String(best.partner.name || 'unknown'), String(best.bid.impid), String(br.id || ''),
       grossMicros, payoutMicros, grossMicros - payoutMicros, 'PENDING']).catch(() => {});
  }
  // （winBid / bestCid / winFeat / adUnitId 等已在上方「胜出行必须先于扣费落库」处计算并落库）
  // ④ 频控 / 刷新 / 尺寸：按广告单元下发给 SDK 本地执行（服务端替客户端计数不可靠，只能下发策略）
  // ③ A/B 曝光留痕：把本次曝光与结果记到所属变体，供 /api/ab/results 汇总
  if (abExp && abVariant && !_dupAuction) {
    pool.query('INSERT INTO ab_exposure (exp_id,variant_key,imp_id,won,price_micros) VALUES (?,?,?,?,?)',
      [abExp.id, String(abVariant.key || 'A'), String(best.bid.impid), 1, grossMicros]).catch(() => {});
  }
  // 赢价日志已在上方「胜出行必须先于扣费落库」处写并即刻落库（解决自有 DSP 胜出不扣费的 P0 账务漏洞），
  // 这里不再重复 enqueue，避免与上面的 const 声明冲突（重复声明会导致整个文件 SyntaxError、进程起不来）。
  anticheat.observeImpression(winDeviceId).catch(() => {}); // 反作弊：更新设备 24h 曝光计数
  // 创意曝光记账（2026-11-04 修复双计 + 互动归因）：
  // ① 此前 bump(imp,'impressions') 与 credit(impressions:1) 对同一次曝光各计一次
  //    → creatives.impressions 恒为真实胜出的 2 倍（实测 4/4 素材精确 2×），Thompson/fair 权重全被稀释；
  // ② rewarded 位"互动解锁优先"会在下方改写 crid（视频→互动），而记账发生在改写之前
  //    → 互动曝光全被记到视频素材头上（实测：响应 crid=互动2637、库里=视频2636，互动臂 0 曝光）。
  // 现口径：曝光/花费一次性记在【最终服务的创意】上——rewarded 分支尾部归一后记账，
  // 非 rewarded 形态 crid 不改写、就地记账；bump(imp,'impressions') 撤销（与 credit 重复）。
  const fmt = String((imp.ext && imp.ext.ad_type) || ((imp.ext && imp.ext.reward) ? 'rewarded' : '') || 'banner');
  const _impCredit = { impressions: 1, spendMicros: (testMode || _dupAuction) ? 0 : grossMicros };   // 测试链路只计曝光、不计花费
  if (fmt !== 'rewarded') creativeAb.credit(Number(best.bid.crid) || 0, _impCredit).catch(() => {});
  // ── 数据飞轮（2026-11-04）：曝光负样本学习，每次真实胜出都学，不采样 ──
  // CTR 塔必须看到大量"没点"的曝光才能学出真实 CTR；采样只限制特征【落库】频率，不限制【学习】。
  // 纯内存 SGD（mo.learn），无 I/O，不影响热路径时延。向量 = 竞价决策用的那个（bid.ext.feat_ml 原样回传）。
  if (!testMode && !_dupAuction && best.bid.ext && Array.isArray(best.bid.ext.feat_ml)) {
    ml.onWin(Number(bestCid) || 0, best.bid.ext.feat_ml).catch(() => {});
  }
  // 特征落库（离线训练样本源 + 标签回流锚点）：写入即与在线同一套 compute()，天然无 training-serving skew。
  // 采样写入，避免高 QPS 下把特征日志表打爆（采样率随负载自适应）。
  // 2026-11-04：v4 行优先落"竞价决策用的那个向量"（feat_ml），消灭"落库特征 ≠ 决策特征"的残余 skew
  // （旧路径在 ssp 侧用另一套精简 ctx 重算，relScore/行为特征等与决策时不一致）；feat_ml 缺失时回落旧路径。
  if (!testMode && Math.random() < bidEng.throttle.sampleRate('feature_log', Number(process.env.FEATURE_LOG_RATE || 0.2))) {
    const _mlImpCtx = {
      campaign: { app_category: imp.ext && imp.ext.cat, target_cpm_micros: 0 },
      ctxCat: (imp.ext && imp.ext.cat) || '', format: String((imp.ext && imp.ext.ad_type) || 'banner'),
      geo: (br.device && br.device.geo && br.device.geo.country) || '',
      publisher, floorMicros: Math.round((imp0.bidfloor || 0) * 1e6),
      deviceType: (br.device && br.device.devicetype) || 0,
      noPersonalization: !!(br.ext && br.ext.no_personalization),
      // R-A（2026-11-01）：AI 交互信号透传进特征管线——SDK 随请求带的 imp.ext.ai_signals
      // 此前只落 bid_win_ai_feature（导出用），现在同时进 ml_feature_log v5 双写（喂模型）。
      aiSignals: (imp.ext && imp.ext.ai_signals) || null,
    };
    if (best.bid.ext && Array.isArray(best.bid.ext.feat_ml)) {
      // feat_nn：本次决策时神经网的未校准原始分（bid_kernel 回传），随曝光落库供 neural:* 校准拟合。
      ml.onImpressionVec(String(best.bid.impid), Number(bestCid) || 0, best.bid.ext.feat_ml, _mlImpCtx,
        (best.bid.ext && best.bid.ext.feat_nn) || null).catch(() => {});
    } else {
      ml.onImpression(String(best.bid.impid), Number(bestCid) || 0, _mlImpCtx).catch(() => {});
    }
  }
  _mk('post');
  // 激励视频：服务端签发一次性签名令牌，前端 SDK 只能上报、无法自证完播
  // （fmt 已在上方创意记账处声明——rewarded 分支尾部要复用它做创意归一）
  // 设备指纹：SDK/客户端随竞价上报，写入令牌实现"设备绑定"，跨设备重放将被拒
  const rwFp = (imp.ext && imp.ext.device_fp) || (br.device && br.device.ext && br.device.ext.fp) || '';
  // 上下文动态文案的请求侧上下文：阶段取 ai_interaction 的实时判定（peek，不清缓冲 ——
  // 响应构造处还要用它回传"平台为什么此刻给/不给广告"），品类/关键词/地区来自本次请求。
  const _fmtCtx = {
    moment: ((aiMomentOf(best.bid.impid) || {}).moment) || '',
    category: (imp.ext && imp.ext.cat) || '',
    keyword: kw.join(','),
    country: (br.device && br.device.geo && br.device.geo.country) || '',
    hour: new Date().getHours(),
  };
  if (fmt === 'rewarded') {
    const rw = rwIssue(best.bid.impid, bestCid, publisher, rwFp);
    // 行业标准：视频广告返回 VAST 4.0 XML；imp.ext.protocol='html' 时可退回 HTML 创意
    const useVast = imp.ext.protocol !== 'html';
    // 优先用广告主素材库里的真实视频（此前永远硬编码 RW_MEDIA，广告主上传的素材根本不生效）
    // 兜底标题不得自称"AppLink-N"：用户会读成"下载 AppLink 这个 App"（实测被当成推广下载）。
    // 无名素材统一标"赞助推广"，保留 #cid 供排障。
    let rwMedia = RW_MEDIA, rwDur = RW_DURATION, rwTitle = bestCid ? ('赞助视频广告 #' + bestCid) : 'rewarded-ad';
    let rwDurSec = Math.round(String(RW_DURATION).split(':').reduce((a, x) => a * 60 + (Number(x) || 0), 0));
    let ownVast = '';
    // ── 互动解锁优先（2026-10-31）──
    // 5 秒成片既讲不清卖点也带不来意愿，用户看完只为拿奖励 —— 广告主的钱等于买了个过场。
    // 激励位主路径改成真互动：素材库里若有 reward_interactive，就下发广告主自己写的
    // 大转盘 / 知识接龙（转到的每一项、答对的每一题都是该产品真实能做的事），
    // 结束时给真实 CTA + 落地页。完成信号仍由 SDK 回传、服务端裁决发奖，不存在“点一下就算”。
    let _rwInt = null;
    try {
      const _intCr = await pickCreative(bestCid, 'rw_interactive', {
        publisher, keyword: kw.join(','), moment: _fmtCtx.moment, category: _fmtCtx.category, country: _fmtCtx.country,
      }, undefined, hot);
      if (_intCr && _intCr.content) {
        _rwInt = rewardInteractive.build(_intCr.content, { landing: _intCr.landing_url || '', brand: '' });
        if (_rwInt) winBid.crid = String(_intCr.id || winBid.crid || '');
      }
    } catch (e) { _rwInt = null; }
    if (_rwInt) {
      winBid.adm = _rwInt.html;
      winBid.ext = Object.assign({}, best.bid.ext, {
        rw, rw_min_ratio: RW_MIN_RATIO, rw_ttl_ms: RW_TTL_MS,
        rw_duration_sec: _rwInt.sec,
        rw_kind: _rwInt.kind,              // wheel | idiom（报表可按玩法治聚合）
        rw_interactive: 1,
        // 真片阶段（2026-11-02）：互动素材里带了广告主自己的成片时，先播片再进互动。
        // 时长是「片 + 互动」的总和，海报上的「约 N 秒」与完播分母共用这一个值。
        rw_video: _rwInt.video || undefined,
        rw_video_sec: _rwInt.videoSec || 0,
        rw_poster: _rwInt.poster || undefined,
        rw_title: _rwInt.title, rw_cta: _rwInt.cta, rw_landing: _rwInt.landing,
        ad_type: 'rewarded', ad_format: 'rewarded', adm_type: 'html',
      });
      await db.query('INSERT IGNORE INTO rw_token (imp_id,campaign_id,publisher,device_fp) VALUES (?,?,?,?)', [rw.impid, rw.cid, publisher, rw.fp || '']).catch(() => {});
    }
    // 视频次之（仅当本条计划没有互动素材）：只认广告主自己上传、时长够长的成片。
    // 15 秒是激励位能讲清一个卖点的下限；短于它的素材（含此前的 5 秒 AI 样片）不参与竞价展示，
    // 宁可回落到平台默认视频，也不把一条讲不出东西的片子当成「广告投了」记在账上。
    const RW_MIN_AD_SEC = Number(process.env.RW_MIN_AD_SEC || 15);
    if (!_rwInt) { try {
      const rwCr = await pickCreative(bestCid, 'rewarded', { publisher, keyword: kw.join(','), moment: _fmtCtx.moment, category: _fmtCtx.category, country: _fmtCtx.country }, undefined, hot);
      if (rwCr) {
        // type='vast' 不代表 content 真是 VAST：素材库里存在"标了 vast、实际是 HTML"的素材
        // （旧模板 / 自动建素材写入的）。直接采用会让激励位下发一段 HTML —— 用户点了「看视频」
        // 只看到一张卡片、永远播不了，且现象极像"平台坏了"。必须校验后再用。
        const _c = String(rwCr.content || '');
        const _isVast = /<VAST[\s>]/i.test(_c) || /<InLine[\s>]/i.test(_c);
        if (rwCr.type === 'vast' && _isVast) ownVast = _c;   // 真 VAST 才直接采用
        // media_url 同理：海报 svg / 图片被当成视频源会让播放器直接报错
        const _crSec = Number(rwCr.durationSec) || 0;
        if (rwCr.mediaUrl && /\.(mp4|m3u8|webm|mov)(\?|$)/i.test(String(rwCr.mediaUrl)) && (!_crSec || _crSec >= RW_MIN_AD_SEC)) rwMedia = rwCr.mediaUrl;
        // 时长必须跟素材走：广告主传 15 秒，VAST 却写 52 秒（平台兜底片长）时，
        // 海报上“看约 52 秒”是假的 → 用户预期错位、完播判定的分母也错。
        // 素材库 duration_sec 有值就以它为准（广告主上传时填的/探测到的真实时长）。
        if (Number(rwCr.durationSec) > 0) {
          const _ds = Math.max(1, Math.round(Number(rwCr.durationSec)));
          rwDurSec = _ds;
          rwDur = [Math.floor(_ds / 3600), Math.floor((_ds % 3600) / 60), _ds % 60]
            .map(n => String(n).padStart(2, '0')).join(':');
        }
        if (rwCr.title) rwTitle = rwCr.title;
        if (rwCr.id) winBid.crid = String(rwCr.id);
      }
    } catch (e) {}
    }
    // 外部 DSP 的 sim 模式只回 `<!-- placeholder -->` 这类空壳 adm（演示里就是一个空白视频位）。
    // 胜出方没给出带 <MediaFile> 的可用 VAST 时，用广告主素材 / 平台兜底素材重建，绝不下发空壳。
    const curAdm = String(winBid.adm || '');
    const externalVastOk = curAdm.indexOf('<MediaFile') >= 0;
    if (!_rwInt && useVast && (ownVast || !externalVastOk)) {
      let vast = ownVast || buildVast({
        impid: rw.impid, cid: rw.cid,
        title: rwTitle, mediaUrl: rwMedia, duration: rwDur,
        pub: publisher
      });
      // 第三方可见性验证（IAS / DoubleVerify / Moat / OMID）注入 VAST <AdVerifications>
      const bpol = await brandSafety.policy(bestCid).catch(() => brandSafety.DEFAULT_POLICY);
      const vscripts = brandSafety.verificationScripts(bpol, rw.impid);
      if (vscripts.length) vast = brandSafety.injectVerifications(vast, vscripts, { impid: rw.impid, cid: rw.cid, pub: publisher });
      winBid.adm = vast;
      // 可观测：这次播的是广告主素材还是平台兜底样片 —— 排查"视频不是我投的"时的第一手依据。
      // 兜底样片是设计行为（没有可用视频素材时的占位），但必须能在响应里被看出来，不能靠猜。
      try {
        winBid.ext = Object.assign(winBid.ext || {}, {
          rw_media: rwMedia,
          rw_media_source: ownVast ? 'advertiser_vast' : (rwMedia !== RW_MEDIA ? 'advertiser_media' : 'platform_fallback'),
        });
      } catch (e) {}
    }
    // 互动素材已写好完整 ext（adm=HTML），不要再被视频口径覆盖
    if (!_rwInt) winBid.ext = Object.assign({}, best.bid.ext, {
      rw, rw_min_ratio: RW_MIN_RATIO, rw_ttl_ms: RW_TTL_MS,
      rw_duration_sec: rwDurSec,   // 海报时长提示与完播分母的同一口源头
      ad_type: 'rewarded', ad_format: 'rewarded', adm_type: useVast ? 'vast4' : 'html'
    });
    await db.query('INSERT IGNORE INTO rw_token (imp_id,campaign_id,publisher,device_fp) VALUES (?,?,?,?)', [rw.impid, rw.cid, publisher, rw.fp || '']).catch(() => {});
    // ── 创意归一（2026-11-04）：互动解锁/视频重选改写的是 winBid.crid（响应层），
    // 而胜出行落库(814)与创意记账发生在此之前、读的是 best.bid.crid（改写前）——
    // 互动曝光从此全被记到视频素材头上，creativeAb 的 Thompson 把互动的转化表现算进视频后验。
    // 三处归一到【最终服务的创意】：① 响应 winBid.crid（已有）② 胜出行 UPDATE ③ 曝光/花费 credit。
    const _finalCrid = Number(winBid.crid) || Number(best.bid.crid) || 0;
    if (_finalCrid && _finalCrid !== Number(best.bid.crid)) {
      best.bid.crid = _finalCrid;
      await db.query('UPDATE bid_win_log SET creative_id=? WHERE imp_id=?', [_finalCrid, String(best.bid.impid)]).catch(() => {});
    }
    creativeAb.credit(_finalCrid, _impCredit).catch(() => {});
  } else if (fmt !== 'banner') {
    // 其它形态：插屏 / 开屏 / 原生 / icon / push（优先用素材库真实创意，否则合成占位）
    const [[ccRow]] = await db.query('SELECT creative_id FROM adv_campaign WHERE id=?', [bestCid]).catch(() => [[]]);
    _mk('cc');
    const cr = await pickCreative(bestCid, fmt, { publisher, keyword: kw.join(','), moment: _fmtCtx.moment, category: _fmtCtx.category, country: _fmtCtx.country }, ccRow && ccRow.creative_id, hot);
    _mk('pick');
    // 应用内 View 需要的坐标容器：真实创意与合成模板共用同一份几何信息
    const viewGeo = {
      activity: (imp.ext && (imp.ext.activity || imp.ext.activity_name || imp.ext.activityName)) || 'com.example.MainActivity',
      x: (imp.ext && (imp.ext.x || imp.ext.px)) || 40,
      y: (imp.ext && (imp.ext.y || imp.ext.py)) || 120,
      w: (imp.ext && (imp.ext.w || imp.ext.width)) || 300,
      h: (imp.ext && (imp.ext.h || imp.ext.height)) || 140,
    };
    // ai_task（任务奖励·真互动）：独立装配 —— 从胜出计划的过审素材里取合法任务 JSON
    // （候选层已在胜出前 no-bid 保证至少一条），签发一次性任务令牌：
    // 与激励视频同一条 /s2s/reward 结算权威（设备绑定 + 防重放），广告主按"完成互动"计费。
    // 页面侧：SDK 点击桥捕获 #al-task-N → 走媒体 rewardUrl 中继 → granted → 发放媒体定义的奖励。
    if (fmt === 'ai_task') {
      let _task = null, _taskCr = null;
      try {
        const _tList = await approvedCreativesOf(Number(bestCid) || 0, hot, _crMemo).catch(() => []);
        for (let _i = 0; _i < (_tList || []).length; _i++) {
          const _t = parseTaskJson(_tList[_i] && _tList[_i].content);
          if (_t) { _task = _t; _taskCr = _tList[_i]; break; }
        }
      } catch (e) {}
      if (_task && _taskCr) {
        const rw = rwIssue(best.bid.impid, bestCid, publisher, rwFp);
        await db.query('INSERT IGNORE INTO rw_token (imp_id,campaign_id,publisher,device_fp) VALUES (?,?,?,?)',
          [rw.impid, rw.cid, publisher, rw.fp || '']).catch(() => {});
        const fa = buildFormatAd('ai_task', {
          impid: best.bid.impid, cid: bestCid, publisher, task: _task,
          landingUrl: String(_taskCr.landing_url || ''),
          adUnitId: String((winImp && winImp.ext && winImp.ext.ad_unit_id) || ''),
        });
        if (fa && fa.adm) {
          winBid.crid = String(_taskCr.id);
          winBid.adm = fa.adm;
          winBid.ext = Object.assign({}, best.bid.ext, {
            ad_format: 'ai_task', adm_type: 'html',
            rw, rw_ttl_ms: RW_TTL_MS,
            landing: String(_taskCr.landing_url || ''),
          });
        }
      }
      if (!winBid.adm) {   // 双保险：候选层已 no-bid，理论上不可达；真到了就按空处理不计呈现
        winBid.adm = '';
        winBid.ext = Object.assign({}, best.bid.ext, { moment_blocked: 'no_task_creative' });
      }
    } else if (creativeFits(cr, fmt)) {
      winBid.crid = String(cr.id); // A/B 归因到具体创意（而非仅 campaign）
      if (cr.type === 'vast') {
        winBid.adm = cr.content;
        winBid.ext = Object.assign({}, best.bid.ext, { ad_format: fmt, adm_type: 'vast4' });
      } else if (cr.type === 'native' || (cr.type === 'image' && cr.mediaUrl)) {
        // 图片素材修复（2026-11-01）：type=image 此前落进 HTML 兜底分支，media_url 从未进 adm——
        // 现在图片原生创意与 native 同路，且把图喂进 buildNative（image 字段）
        const nat = Object.assign(buildNative({ cid: bestCid, impid: best.bid.impid, publisher, title: cr.title || '原生广告', image: cr.mediaUrl || '' }), cr.content ? safeJson(cr.content) : {});
        winBid.adm = JSON.stringify(nat);
        winBid.ext = Object.assign({}, best.bid.ext, { ad_format: 'native', adm_type: 'native_json' });
      } else if (cr.type === 'push') {
        // 【2026-10-31 修复】纯文本推送素材（标题 + 正文，最常见的写法）此前走 safeJson 得到 null，
        // 媒体拿到的 ext.push 是空对象 —— 成交了却没有推送内容，推送位等于不出广告。
        // 现在：content 是 JSON 就用 JSON；不是 JSON 则按 title/body 走标准 push 载荷构造。
        // 注意 safeJson 解析失败返回 {}（不是 null）——只判真值会让空对象通过，
        // 结果还是「成交了但 ext.push={}」。所以必须确认载荷里真的有内容。
        const _pj = cr.content ? safeJson(cr.content) : null;
        let _pp = (_pj && typeof _pj === 'object' && !Array.isArray(_pj) && (_pj.title || _pj.body || _pj.clickUrl))
          ? Object.assign(buildPush({ impid: best.bid.impid, cid: bestCid, publisher: publisher }), _pj) : null;
        if (!_pp) {
          const _pf = buildFormatAd('push', {
            impid: best.bid.impid, cid: bestCid, publisher,
            title: cr.title || ('赞助推广 #' + bestCid),
            body: (cr.content && cr.content.length > 5 && cr.content.length < 200) ? cr.content : '',
          });
          _pp = (_pf && _pf.push) || null;
        }
        winBid.adm = '';
        winBid.ext = Object.assign({}, best.bid.ext, { ad_format: 'push', adm_type: 'push', push: _pp });
      } else {
        // HTML 类创意：若 content 是完整 HTML 则直接用；若是占位符（短字符串/无标签）则用 buildFormatAd 模板重新生成
        // view 形态此前被强制排除（丢掉广告主设计稿，只能看占位图）；现在改为「真实创意 + 坐标容器包裹」，
        // 既保留 SDK addView 需要的 activity/像素坐标，又能用上广告主上传的设计稿。
        const isHtml = cr.content && cr.content.indexOf('<') !== -1 && cr.content.length > 30;
        if (isHtml) {
          winBid.adm = (fmt === 'view') ? wrapViewAd(cr.content, viewGeo) : cr.content;
          // 点击链路补齐（2026-10-24）：pub_sdk 的点击优先级是「创意自带 <a> > ext.landing」，
          // 都要过媒体 landingAllow 白名单。HTML 素材裸发时 ext 里没有 landing → 广告主 div 无 <a>
          // 时点击只打点（/ssp/click 有数）不跳转，CTR 有数但落地页 0 到达、归因断链。
          // 这里把创意落地页随 ext 下发，点击桥就能统一开落地页（仍受白名单约束）。
          winBid.ext = Object.assign({}, best.bid.ext, { ad_format: fmt, adm_type: 'html', landing: String(cr.landingUrl || '') });
        } else {
          // 用创意元数据喂给格式模板，生成完整可渲染的 HTML
          const fa = buildFormatAd(fmt, {
            impid: best.bid.impid, cid: bestCid, publisher,
            title: cr.title || ('赞助推广 #' + bestCid),
            body: (cr.content && cr.content.length > 5 && cr.content.length < 200) ? cr.content : ('由 ADX 下发的 ' + fmt + ' 广告'),
            mediaUrl: cr.mediaUrl || RW_MEDIA, duration: RW_DURATION,
            // 上下文动态文案（阶段/品类/关键词/地区/时段）
            moment: _fmtCtx.moment, category: _fmtCtx.category, keyword: _fmtCtx.keyword,
            country: _fmtCtx.country, hour: _fmtCtx.hour,
            // 应用内 View：把请求侧 Activity + 像素坐标传给模板（SDK 里 addView 时按坐标嵌视图树）
            activity: (imp.ext && (imp.ext.activity || imp.ext.activity_name || imp.ext.activityName)) || 'com.example.MainActivity',
            x: (imp.ext && (imp.ext.x || imp.ext.px)) || 40,
            y: (imp.ext && (imp.ext.y || imp.ext.py)) || 120,
            w: (imp.ext && (imp.ext.w || imp.ext.width)) || 300,
            h: (imp.ext && (imp.ext.h || imp.ext.height)) || 140,
          });
          if (fa) {
            winBid.adm = fa.adm;
            winBid.ext = Object.assign({}, best.bid.ext, { ad_format: fmt, adm_type: fa.admType, push: fa.push || null, landing: String(cr.landingUrl || ''),
              // 文案层改动回传（可解释：广告主/开发者能看到这句文案为什么变了）
              copy: fa.copy || undefined, moment_blocked: fa.moment_blocked || undefined });
          } else {
            winBid.adm = cr.content || '';
            winBid.ext = Object.assign({}, best.bid.ext, { ad_format: fmt, adm_type: 'html' });
          }
        }
      }
    } else {
      // 跨格式降级（2026-10-25）：候选池不按素材格式过滤（campaignStore 只按品类/地域预筛），
      // banner-only 计划照样能赢原生位 —— 此时 pickCreative(native) 找不到原生创意，
      // 走到这里直接出平台占位模板（实测 ZODIAC 计划 cid=50：有过审 banner 创意 #82，
      // 页面却出"赞助推广 #50"占位 + "下载"CTA，广告主花钱投的是占位符）。
      // 原生位对 HTML adm 完全兼容（占位模板本身就是 HTML），因此 native 形态允许降级：
      // 取该计划任意带真实 HTML 的过审创意按 HTML 下发，真素材 > 占位模板。
      // 降级在 ext.cross_format_from 明示（广告主可自查），不悄悄改；其余形态几何受限，维持占位。
      let crossCr = null;
      if (fmt === 'native') {
        try {
          const [[alt]] = await db.query(
            "SELECT id,title,content,landing_url,format FROM creatives WHERE campaign_id=? AND creative_status='approved' " +
            "AND IFNULL(content,'')<>'' AND content LIKE '%<%' AND LENGTH(content)>30 AND format IN ('banner','any') " +
            "ORDER BY (format='banner') DESC, id DESC LIMIT 1", [bestCid]);
          if (alt) crossCr = alt;
        } catch (e) {}
      }
      if (crossCr) {
        const _xu = { impid: String(best.bid.impid || ''), cid: Number(bestCid) || 0,
          publisher: String(publisher || ''), adUnitId: String((winImp && winImp.ext && winImp.ext.ad_unit_id) || ''),
          landingUrl: String(crossCr.landing_url || '') };
        const _xRw = ensureClickableAdm(String(crossCr.content), _xu);
        winBid.crid = String(crossCr.id);   // A/B 与点击归因到真实创意，不再记 cid 兜底
        winBid.adm = _xRw.adm;
        winBid.ext = Object.assign({}, best.bid.ext, {
          ad_format: fmt, adm_type: 'html', landing: String(crossCr.landing_url || ''),
          cross_format_from: fmt, cta_rewrite: _xRw.rewritten > 0 ? { count: _xRw.rewritten, to: '/win?k=l' } : undefined,
        });
      } else {
      // 原生位：没有 HTML 创意时，用计划里的真实文案直接拼 native JSON。
      // 处理前：这里一律走 buildFormatAd → 页面出「赞助推广 #cid / 由 ADX 下发的 native 广告」，
      // 广告主花了钱、用户看到的是平台占位符（本轮 43 次胜出中 20 次属占位或不可见）。
      // 真文案 > 占位模板；只有完全无文案时才会走到下面（且已在胜出前被 no-bid 拦下）。
      let textCr = null;
      if (fmt === 'native' || isAiNativeFmt(fmt)) {
        try {
          const _cands = await approvedCreativesOf(Number(bestCid) || 0, hot, _crMemo).catch(() => []);
          // 【2026-10-29 修复】此前按 id DESC 取【第一条】有文案的素材 → 一个计划里绑了
          // ai_result / ai_hint / ai_task 三条素材时，三个位全都拿最后一条（ai_task）的标题，
          // 正文还把任务 JSON 原样印在答案下方（实测 ai_result 位输出 {&quot;question&quot;:…}）。
          // 现在按「形态匹配 > any 通配 > 其他」优先序挑，任务 JSON 不参与 AI 文案位。
          const _fmtKey = String(fmt || '').toLowerCase();
          const _rank = (c) => {
            const f = String(c.format || '').toLowerCase();
            return f === _fmtKey ? 2 : (f === 'any' ? 1 : 0);
          };
          const _ordered = (_cands || [])
            .map((c, i) => ({ c: c, i: i, r: _rank(c) }))
            .sort((a, b) => (b.r - a.r) || (a.i - b.i))
            .map(x => x.c);
          for (let _i = 0; _i < _ordered.length; _i++) {
            const _c = _ordered[_i];
            if (validTaskJson(_c.content)) continue;   // 任务 JSON 只服务 ai_task，不能当文案
            const _cp = creativeCopy({ title: _c.title, content: _c.content, landing_url: _c.landing_url });
            if (_cp) { textCr = { id: _c.id, cp: _cp }; break; }
          }
        } catch (e) {}
      }
      if (textCr) {
        const _cp = textCr.cp;
        winBid.crid = String(textCr.id);
        if (isAiNativeFmt(fmt)) {
          // AI 原生位：即使素材是 HTML，也只用其标题/正文走 ai_native 模板 —— 裸 div 没有广告标识、
          // 不可关闭、高度失控，塞进答案下方是体验与合规双重事故（creativeFits 同一口径）。
          const _fa = buildFormatAd(fmt, {
            impid: best.bid.impid, cid: bestCid, publisher,
            title: _cp.title || ('赞助推荐 #' + bestCid),
            body: (_cp.html ? (stripHtmlText(_cp.body) || _cp.title || '') : (_cp.body || _cp.title || '')).slice(0, 120),
            landingUrl: _cp.landingUrl || '',
            adUnitId: String((winImp && winImp.ext && winImp.ext.ad_unit_id) || ''),
          });
          winBid.crid = String(textCr.id);
          winBid.adm = (_fa && _fa.adm) || '';
          winBid.ext = Object.assign({}, best.bid.ext, { ad_format: fmt, adm_type: (_fa && _fa.admType) || 'html',
            landing: _cp.landingUrl || '', text_creative: String(textCr.id) });
        } else if (_cp.html) {
          const _xu2 = { impid: String(best.bid.impid || ''), cid: Number(bestCid) || 0, publisher,
            adUnitId: String(((winImp && winImp.ext && winImp.ext.ad_unit_id) || '')), landingUrl: _cp.landingUrl || '' };
          const _xRw2 = ensureClickableAdm(String(_cp.body), _xu2);
          winBid.adm = _xRw2.adm;
          winBid.ext = Object.assign({}, best.bid.ext, { ad_format: fmt, adm_type: 'html', landing: _cp.landingUrl || '',
            text_creative: String(textCr.id) });
        } else {
          const _nat = buildNative({ cid: bestCid, impid: best.bid.impid, publisher,
            title: _cp.title || undefined, body: _cp.body || undefined, cta: '查看详情' });
          winBid.adm = JSON.stringify(_nat);
          winBid.ext = Object.assign({}, best.bid.ext, { ad_format: fmt, adm_type: 'native_json',
            landing: _cp.landingUrl || '', text_creative: String(textCr.id) });
        }
      } else {
      const fa = buildFormatAd(fmt, {
        impid: best.bid.impid, cid: bestCid, publisher,
        title: bestCid ? ('赞助推广 #' + bestCid) : 'ad',
        body: '由 ADX 下发的 ' + fmt + ' 广告',
        mediaUrl: RW_MEDIA, duration: RW_DURATION,
        // 上下文动态文案（阶段/品类/关键词/地区/时段）
        moment: _fmtCtx.moment, category: _fmtCtx.category, keyword: _fmtCtx.keyword,
        country: _fmtCtx.country, hour: _fmtCtx.hour,
        // 应用内 View：请求侧 Activity + 像素坐标
        activity: (imp.ext && (imp.ext.activity || imp.ext.activity_name || imp.ext.activityName)) || 'com.example.MainActivity',
        x: (imp.ext && (imp.ext.x || imp.ext.px)) || 40,
        y: (imp.ext && (imp.ext.y || imp.ext.py)) || 120,
        w: (imp.ext && (imp.ext.w || imp.ext.width)) || 300,
        h: (imp.ext && (imp.ext.h || imp.ext.height)) || 140,
      });
      if (fa) {
        winBid.adm = fa.adm;
        winBid.ext = Object.assign({}, best.bid.ext, { ad_format: fmt, adm_type: fa.admType, push: fa.push || null,
          copy: fa.copy || undefined, moment_blocked: fa.moment_blocked || undefined, placeholder_creative: !textCr });
      }
      }
      }
    }
  }
  _mk('build');
  cache.observe('bid_latency', Date.now() - t0); cache.incr('wins'); metrics.incr('bid_win');
  // 调试透出：?trace=1 时附上各参与方真实调用结果，证明外部 DSP/SSP 真的被调用（不影响正常响应）
  let participants = null;
  if (req.query.trace === '1') {
    // 【修复】此前用 DEMAND_PARTNERS 的下标去取 responses，而 responses 是按 waterfall 排序/裁剪后的
    // partners 结果 → 顺序一旦变化，trace 里每个座席的出价与状态全部张冠李戴。改为按座席名取。
    participants = DEMAND_PARTNERS.map((p) => {
      const resp = respByName.get(p.name);
      let st = resp === undefined ? 'skipped' : 'timeout', top = 0;
      if (resp && resp.seatbid) {
        st = 'bid';
        resp.seatbid.forEach(s => (s.bid || []).forEach(b => { if ((b.price || 0) > top) top = b.price; }));
      } else if (resp === null) st = 'error';
      return { seat: p.name, type: p.type, status: st, topBidMicros: top, won: !!(best && best.partner.name === p.name) };
    });

    sres.forEach((s) => {
      if (!s || !s.json) return;
      let top = 0; (s.json.seatbid || []).forEach(seat => (seat.bid || []).forEach(b => { if ((b.price || 0) > top) top = b.price; }));
      participants.push({ seat: s.sp.name, type: 'supply', status: 'bid', topBidMicros: top, won: false });
    });
  }
  // ④ 频控 / 刷新 / 尺寸下发：必须放在「形态处理」之后——
  // 形态处理会用 best.bid.ext 重建 winBid.ext，放在它之前会被整段覆盖（已踩坑）。
  try {
    const [[au2]] = await db.query('SELECT freq_cap,freq_window_hours,refresh_interval,size FROM ad_units WHERE ad_unit_id=? AND publisher=?', [adUnitId, publisher]);
    if (au2) {
      winBid.ext = Object.assign({}, winBid.ext, {
        freq_cap: Number(au2.freq_cap) || 0,
        freq_window_hours: Number(au2.freq_window_hours) || 24,
        refresh_interval: Number(au2.refresh_interval) || 0,
        size: au2.size || '',
        product_key: winProductKey || ''   // R5：媒体可在响应里核对本次曝光归到了哪个产品
      });
    }
  } catch (e) {}
  // AI 交互判定回传：让 AI 应用开发者能在响应里看到"平台为什么此刻给/不给广告"，
  // 而不是一个黑盒 —— 阶段、打断成本、意图强度三项都是本次请求实时算出来的，可直接展示给客户自查。
  {
    const am = aiMomentOf(best.bid.impid);
    if (am) {
      winBid.ext = Object.assign({}, winBid.ext, {
        moment: am.moment, interruption_cost: am.interruption_cost, intent_strength: am.intent_strength, ai_native: true,
      });
      _aiMomentBuf.delete(String(best.bid.impid));   // 取用即清，避免缓冲长期驻留
    }
  }
  // eCPM' 可解释字段：自有 DSP 用逐计划算出的预估；非自有需求方不再给"品类常量"，
  // 改为按本次请求上下文（品类/形态/时段/底价）实时预估，取不到才回落常量。
  {
    const e0 = (best && best.bid && best.bid.ext) || {};
    const hasOwn = (winBid.ext && winBid.ext.pctr != null) || (e0.pctr != null);
    const ce = hasOwn ? null : contextualEstimate(imp.ext, new Date().getHours(), imp.bidfloor, reqOs(br), reqDeviceId(br));
    const px = (winBid.ext && winBid.ext.intent_score != null) ? winBid.ext.intent_score : (e0.intent_score != null ? e0.intent_score : 0.65);
    const pcv = (winBid.ext && winBid.ext.pcvr != null) ? winBid.ext.pcvr : (e0.pcvr != null ? e0.pcvr : (ce ? ce.pcvr : FALLBACK_PCVR));
    const pct = (winBid.ext && winBid.ext.pctr != null) ? winBid.ext.pctr : (e0.pctr != null ? e0.pctr : (ce ? ce.pctr : FALLBACK_PCTR));
    const plv = (winBid.ext && winBid.ext.pltv_micros != null) ? winBid.ext.pltv_micros : (e0.pltv_micros != null ? e0.pltv_micros : Math.round((winBid.price || 1000000) * 0.85));
    winBid.ext = Object.assign(winBid.ext, { intent_score: px, pcvr: pcv, pctr: pct, pltv_micros: plv,
      neural: hasOwn ? !!(e0.neural) : !!ce,
      pctr_source: hasOwn ? 'campaign_model' : (ce ? 'context_model' : 'constant_fallback') });
  }
  // 【P1 胜出通知标准化】OpenRTB 2.6 标准宏：媒体/SDK 拿到广告后按约定回调 nurl，
  // 平台侧即可独立确认成交（此前只有服务端自环通知，媒体自己无法对账）。
  // 宏替换在 SDK 侧完成：${AUCTION_PRICE} 是清盘价（ micros 之外的元，按 OpenRTB 惯例用「每千次」价）。
  if (!testMode) {
    const notice = winNoticeUrls({
      impid: String(best.bid.impid || ''), reqid: String(br.id || ''), seat: String(best.partner.name || ''),
      bidid: winNoticeId(best), priceMicros: winMicros, cid: Number(bestCid) || 0, crid: Number(best.bid.crid) || 0,
      publisher, adUnitId,
    });
    winBid.nurl = notice.nurl;
    winBid.burl = notice.burl;
    winBid.lurl = notice.lurl;
  }
  // ── B1：裸 CTA 自动重写（需求 v1）──
  // 广告主素材的 CTA 若写成 <button>/<div> 或 href="#"，点了不会跳转：点击有数、
  // 落地页 0 到达、归因断链。这里在下发前把裸 <a> 补成 OpenRTB 标准 lurl（/win?k=l），
  // 由 /win 统一 302 到落地页并留痕 —— 广告主不必改素材，但改写行为随
  // ext.cta_rewrite 回传，不悄悄动手（悄悄改素材 = 下次排查时没人知道是谁改的）。
  try {
    const _clp = String((winBid.ext && winBid.ext.landing) || (best.c && best.c.landing_url) || '').trim();
    const _rw = ensureClickableAdm(winBid.adm, {
      impid: String(best.bid.impid || ''), cid: Number(bestCid) || 0, publisher, adUnitId, landingUrl: _clp,
    });
    if (_rw.rewritten > 0) {
      winBid.adm = _rw.adm;
      winBid.ext = Object.assign({}, winBid.ext, { cta_rewrite: { count: _rw.rewritten, to: '/win?k=l' } });
      cache.incr('cta_rewrite_total').catch(() => {});
    }
  } catch (e) {}
  // ── C4 结算价口径透出 + A2 空 adm 必带 reason（需求 v1）──
  // ① 此前媒体只拿到 winning price，看不到次高价与清盘方式 → 报表永远复算不出 gross，
  //    也没法回答"是不是按一价在收我钱"。三个字段随 ext 下发，逐笔可复算。
  // ② 空 adm 时平台照样记账，SDK 只能 collapse('empty_adm') 且没有原因 —— 这正是
  //    "账在动、用户什么都没看到"的根源。统一给 reason 码，SDK 直接展示，不靠猜。
  try {
    // 视频位单元级设置透传（2026-10-30 roadmap③）：mute/autoplay 由媒体在单元上配置，
    // SDK renderVideo 按此应用（缺省静音=1、autoplay=0，与行业默认一致）。
    try {
      if (String(winFormat || '').toLowerCase() === 'rewarded' || String(winFormat || '').toLowerCase() === 'interstitial') {
        winBid.ext = Object.assign({}, winBid.ext, {
          video_mute: _owner && _owner.video_mute != null ? Number(_owner.video_mute) : 1,
          video_autoplay: _owner && _owner.video_autoplay != null ? Number(_owner.video_autoplay) : 0,
        });
      }
    } catch (e) {}
    winBid.ext = Object.assign({}, winBid.ext, {
      settlement_price_micros: winMicros,
      second_price_micros: allBids.length > 1 ? allBids[1].micros : 0,
      auction_type: AUCTION.secondPrice ? 'second_price' : 'first_price',
      // 拍卖级幂等：true = 本请求是一次重放，广告照常返回但不再计费/分成（便于 SDK 与广告主自查）
      dup_auction: _dupAuction || undefined,
    });
    if (!String(winBid.adm || '').trim()) {
      winBid.ext.reason = (winBid.ext && winBid.ext.moment_blocked) ? 'MOMENT_BLOCKED' : 'CREATIVE_EMPTY';
      winBid.ext.moment_blocked = !!winBid.ext.moment_blocked;
      winBid.ext.reason_hint = winBid.ext.reason === 'MOMENT_BLOCKED'
        ? '文案层按交互阶段主动不下发（设计行为），本次不应记为用户可见曝光'
        : '赢家创意体为空：本应在候选阶段就被过滤，请检查计划绑定的素材内容';
    }
  } catch (e) {}
  // 无单元归因提醒（2026-10-30 P1 收口）：胜出但不带任何单元标识的请求，曝光只能落
  // 「（未标注广告单元）」（7d 实测占比 33%）。计费照常（不惩罚流量），但响应里给可读
  // 告警引导接入方带 tagid —— 修复动作在接入方，平台不猜归属。
  if (!_auIdReq) {
    try {
      winBid.ext = Object.assign({}, winBid.ext, {
        attribution: 'unattributed',
        attribution_hint: '本次曝光未带广告单元标识（imp.ext.ad_unit_id 或 imp.tagid），收益只能计入「（未标注广告单元）」。请到 /ad_units.html 复制单元 ID 并随请求下发，即可按单元拆收益与可见率。',
      });
    } catch (e) {}
  }
  _mk('tail');
  _tEnd();
  res.json({ id: br.id, cur: 'CNY', seatbid: [{ seat: best.partner.name, bid: [winBid] }],
    ...(participants ? { participants } : {}),
    // 非拦截类诊断：soft 反作弊提醒 + SDK 版本握手（只提示，不影响本次填充）
    ...((acWarnings.length || _sdkOutdated || _intentExt.intent_rt) ? { ext: Object.assign({},
      acWarnings.length ? { warnings: acWarnings,
        warning_hint: '这些不是拦截：缺 os/尺寸/本机 IP 只做提醒；反复出现请升级 SDK 或检查 WebView 是否透传 device 字段。' } : {},
      _intentExt,
      _sdkOutdated ? { sdk: { version: _sdkVer, latest: sdkVersion.VERSION, outdated: true, upgrade: sdkVersion.STABLE_URL } } : {}
    ) } : {}),
    // 多级瀑布流执行轨迹（有规则才带）：每层需求源 / 层底价 / 该层出价数，便于对账与调优
    ...(wfTrace.length ? { waterfall: { tiers: wfTrace, mode: wfTiers.some(t => t.mode === 'sequential') ? 'sequential' : 'parallel' } } : {}) });
});

// 动态注册外部 DSP（合作方案落地：Appluck 类供给/需求接入）
  // ── no-bid 原因码字典（公开 · 2026-11-18 竞品走查 P2-4 落地）────────────
  // SSOT 是 no_bid_reasons.js（REASON_DICT/REASON_HINT 与竞价内核/运营报表共用）；
  // 这里只是把它暴露给 docs.html#errors 动态渲染——总表永不与代码漂移。
  // 只读、无敏感数据（码+中文+动作），匿名可读：开发者排障时人在自己页面里，不该先去登录。
  app.get('/api/no-bid-dictionary', (req, res) => {
    const rows = Object.keys(noBid.REASON_DICT).map(function (code) {
      return { code: code, label: noBid.REASON_DICT[code], hint: noBid.REASON_HINT[code] || '' };
    });
    res.json({ ok: true, source: 'no_bid_reasons.js (SSOT)', count: rows.length, reasons: rows });
  });

app.post('/ssp/demand', (req, res) => {
  const { name, url, payoutRate = 0.6 } = req.body || {};
  if (!name || !url) return res.status(400).json({ error: 'name,url required' });
  DEMAND_PARTNERS.push({ name, type: 'http', url, payoutRate, isOwn: false });
  res.json({ ok: true, partners: DEMAND_PARTNERS.map(p => p.name) });
});

}

function syncDemand(list) { DEMAND_PARTNERS = list; }  // server.js 侧重赋值 DEMAND_PARTNERS 后调用
module.exports = { mount, syncDemand, pubMetaCache, _cfgMemo, memoQuery, getPub, pubReviewStatus, _sspT };
