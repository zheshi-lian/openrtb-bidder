/* routes_advertiser_console.js —— 广告主控制台 API（计划 CRUD / 出价 / 日程 / 合规预检 / 洞察），
 * 2026-10-25 从 server.js 拆出。行为不变：块体逐字节搬运，原位置 mount。
 * resolveAdvScope 留在 server.js（块外 14 处引用，上移到本区块之前）。
 */
'use strict';
// 与 server.js 同一批模块（Node 模块缓存保证同实例）
const cache = require('./cache');
const attribution = require('./attribution');
const roasGate = require('./roas_gate');

// ── 分维度效果看板（对标 AppLovin Performance Dashboard）──
// 第一性原理：平台的护城河是"ROI 预测比对手更准"，而前提是广告主能看清
// 「哪个素材 / 哪个地域 / 哪种设备 / 哪个时段」真的赚钱 —— 看不清就无法优化，数据飞轮断在这里。
// 原先 /api/advertiser/me 只返回该广告主的聚合值（总曝光/总消耗/总GMV），没有任何拆分维度。
// 依赖 bid_win_log 的 device_type / country / ad_format（本次新增）+ creative_id + created_at。
const PERF_DIMS = {
  creative:  { col: 'creative_id',  label: '素材' },
  campaign:  { col: 'campaign_id',  label: '计划ID' },
  geo:       { col: 'country',      label: '地域' },
  device:    { col: 'device_type',  label: '设备' },
  os:        { col: 'os',           label: '系统' },
  model:     { col: 'device_model', label: '机型' },
  unit:      { col: 'ad_unit_id',   label: '广告单元' },
  // 需求 v1 · C1/C2：广告主要看"投到了哪儿"。site 就是媒体域（bid_win_log.publisher
  // 存的就是 br.site.domain），ad_unit 是 unit 的行业惯用名别名 —— 只加别名，不改存储。
  ad_unit:   { col: 'ad_unit_id',   label: '广告位' },
  site:      { col: 'publisher',    label: '媒体域' },
  format:    { col: 'ad_format',    label: '广告形态' },
  // 2026-10-30 对标 MAX Mediation 报表：按需求方/Network 拆收益（partner 列同日新增，
  // 旧数据为 NULL 会归入 (未标注) 组——与未标注单元同一处理口径）。
  network:   { col: 'partner',      label: '需求方' },
  publisher: { col: 'publisher',    label: '媒体' },
  // 注意：含 '(' 的是表达式，不能再加表别名前缀（w.HOUR(...) 会被 MySQL 当成
  // schema 限定的存储函数 → "execute command denied for routine 'w.HOUR'"）。
  hour:      { col: 'HOUR(w.created_at)', expr: true, label: '时段' },
  day:       { col: 'DATE(w.created_at)', expr: true, label: '日期' },
};
function perfDimExpr(d) { return d.expr ? d.col : ('w.' + d.col); }
// 报表时区：把 IANA 时区名换算成 MySQL 的 '+08:00' 偏移。
// 只用数字偏移（不用 'Asia/Shanghai' 这类命名时区），避免依赖 MySQL 时区表（多数镜像未装载 → CONVERT_TZ 返回 NULL）。
function tzOffsetSql(tz) {
  const t = normTimezone(tz);
  if (!t) return null;
  try {
    const parts = new Intl.DateTimeFormat('en-US', { timeZone: t, timeZoneName: 'shortOffset' }).formatToParts(new Date());
    const v = (parts.find(p => p.type === 'timeZoneName') || {}).value || '';
    const m = v.match(/GMT([+-])(\d{1,2})(?::(\d{2}))?/);
    if (!m) return null;
    return (m[1] === '-' ? '-' : '+') + String(m[2]).padStart(2, '0') + ':' + String(m[3] || '00').padStart(2, '0');
  } catch (e) { return null; }
}

const compliancePreflight = require('./compliance_preflight');
const imageChecks = require('./image_checks');
const creativeAb = require('./creative_ab');
const llm = require('./llm');
const pacing = require('./pacing');
const retarget = require('./retarget');
const security = require('./security');
const campaignStore = require('./campaign_store');

// mount 时注入
let app, pool, getPlatformMode, getAccountProducingMode, scheduleToMask, daypartMaskFromDaysHours, detectCreativeClickIssues;
let ctaBlockResponse, llmRel, enrichCampaign, normalizeFreqCap, normTimezone, rate, resolveAdvScope;
// 计划归属校验（2026-11-01 注入）：跨端点共用的单一实现留在 server.js（routes_pacing 也用它），
// 这里只接引用 —— 复制一份会让"谁能改这条计划"的口径在两处漂移。
let assertCampaignOwner;

function mount(c) {
  app = c.app, pool = c.pool, getPlatformMode = c.getPlatformMode, getAccountProducingMode = c.getAccountProducingMode;
  scheduleToMask = c.scheduleToMask, daypartMaskFromDaysHours = c.daypartMaskFromDaysHours, detectCreativeClickIssues = c.detectCreativeClickIssues, ctaBlockResponse = c.ctaBlockResponse;
  llmRel = c.llmRel, enrichCampaign = c.enrichCampaign, normalizeFreqCap = c.normalizeFreqCap, normTimezone = c.normTimezone;
  rate = c.rate, resolveAdvScope = c.resolveAdvScope;
  assertCampaignOwner = c.assertCampaignOwner;
  if (typeof assertCampaignOwner !== 'function') throw new Error('[routes_advertiser_console] missing ctx: assertCampaignOwner');
  // 图片哈希黑名单表在建表时就位（2026-11-19）：此前只在首次预检/查询时才 CREATE TABLE IF NOT EXISTS，
  // 导致「刚部署、还没人投稿」时运维查 /api/ops/image-blocklist 直接报表不存在，
  // 也让人误判成"黑名单功能没上线"。DDL 幂等，失败只降级（不影响预检本身）。
  try {
    pool.query(`CREATE TABLE IF NOT EXISTS image_blocklist (
        sha256 CHAR(64) PRIMARY KEY, reason VARCHAR(190) DEFAULT '',
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP, created_by VARCHAR(64) DEFAULT '')`)
      .catch(() => {});
  } catch (e) { /* 建表失败不阻塞挂载：真正写入/查询时还会再建一次 */ }
// ===== 广告主控制台 API =====

// 幂等去重缓存：advertiser:name → { id, ts }，5 秒窗口内相同请求直接返回已创建计划
// 第一性原理：同一次意图只能落一次库，friction 不该由"用户不敢点"来承担
var _campaignDedup = new Map();
function _dedupKey(advertiser, name) {
  var bucket = Math.floor(Date.now() / 5000); // 5 秒时间桶
  return advertiser + ':' + name + ':' + bucket;
}
function _checkDedup(advertiser, name) {
  var key = _dedupKey(advertiser, name);
  var entry = _campaignDedup.get(key);
  if (entry) return entry;
  return null;
}
function _setDedup(advertiser, name, id) {
  var key = _dedupKey(advertiser, name);
  _campaignDedup.set(key, { id: id, ts: Date.now() });
  // 定期清理过期条目
  if (_campaignDedup.size > 200) {
    var now = Date.now();
    for (var k of _campaignDedup.keys()) {
      var v = _campaignDedup.get(k);
      if (now - v.ts > 30000) _campaignDedup.delete(k);
    }
  }
}

// ── 推广对象字段（Web / iOS / Android）────────────────────────────────
// 兼容旧的单一 app_id：新调用可以只传拆分字段，服务端自动汇总为 app_id；
// 老调用不传 promotion_type 时仍按 App 计划处理，不改变既有语义。
let _advPromoColsReady = null;
function ensureAdvCampaignPromoColumns() {
  if (_advPromoColsReady) return _advPromoColsReady;
  _advPromoColsReady = (async () => {
    const cols = [
      "ALTER TABLE adv_campaign ADD COLUMN promotion_type VARCHAR(8) DEFAULT ''",
      "ALTER TABLE adv_campaign ADD COLUMN platform VARCHAR(16) DEFAULT ''",
      "ALTER TABLE adv_campaign ADD COLUMN ios_app_store_id VARCHAR(32) DEFAULT ''",
      "ALTER TABLE adv_campaign ADD COLUMN ios_bundle_id VARCHAR(128) DEFAULT ''",
      "ALTER TABLE adv_campaign ADD COLUMN android_package_name VARCHAR(128) DEFAULT ''",
      // 计划级单元定向（对标 MAX 的 ad-unit 线条）：空=不限；逗号分隔 au_xxx 白名单
      "ALTER TABLE adv_campaign ADD COLUMN target_units VARCHAR(512) DEFAULT ''",
      // 计划级形态白名单（2026-10-30 接通幽灵下拉）：空=不限；逗号分隔 19 形态，引擎 format_target_skip 闸消费
      "ALTER TABLE adv_campaign ADD COLUMN ad_formats VARCHAR(255) DEFAULT ''",
      // 归档（2026-10-30 对标 AppLovin archive）：软删标记，列表/竞价快照过滤，历史报表保留
      "ALTER TABLE adv_campaign ADD COLUMN deleted TINYINT DEFAULT 0",
      // 只改默认值，不动旧数据：老行留空，由前端/接口按 app_id 推断 Web/App。
      "ALTER TABLE adv_campaign MODIFY COLUMN promotion_type VARCHAR(8) DEFAULT ''",
    ];
    for (const sql of cols) await pool.query(sql).catch(() => {});
  })().catch(() => {});
  return _advPromoColsReady;
}
function _promoTxt(v) { return String(v == null ? '' : v).trim(); }
// 计划级单元定向归一化：接受数组或逗号/分号分隔串，只保留 au_ 开头的单元 ID，去重；空=不限
function _normTargetUnits(v) {
  const raw = Array.isArray(v) ? v.join(',') : String(v == null ? '' : v);
  const list = raw.split(/[,;\s]+/).map(s => s.trim()).filter(s => /^au_[a-z0-9]{8,32}$/i.test(s));
  return Array.from(new Set(list.map(s => s.toLowerCase()))).join(',').slice(0, 512);
}
// 计划级形态白名单（复核 2026-10-30：前端 ad_type 曾是幽灵字段——提交后服务端无人接收）。
// 现统一写 ad_formats 列：逗号串，仅收 19 种合法形态（与 server.js AD_FORMATS 同源）；空=不限，跟随绑定素材形态。
const _AD_FORMATS_ALL = ['banner', 'mrec', 'rewarded', 'interstitial', 'splash', 'app_open', 'native', 'icon', 'push', 'float', 'interactive', 'playable', 'view',
  'ai_result', 'ai_inline', 'ai_followup', 'ai_hint', 'ai_reward', 'ai_task'];
function _normAdFormats(v) {
  const raw = Array.isArray(v) ? v.join(',') : String(v == null ? '' : v);
  const list = raw.split(/[,;\s]+/).map(s => s.trim().toLowerCase()).filter(s => _AD_FORMATS_ALL.includes(s));
  return Array.from(new Set(list)).join(',').slice(0, 255);
}
// 多国定向：geo_country 允许逗号串（"CN,US,JP"），大写归一去重；A3→A2 归一在 campaign_store.normGeo 读取侧做。
// 空串=不限（与单国时代的"留空=不限"口径一致）。
function _normGeoList(v) {
  const raw = Array.isArray(v) ? v.join(',') : String(v == null ? '' : v);
  const list = raw.split(/[,;\s]+/).map(s => s.trim().toUpperCase()).filter(s => /^[A-Z]{2,3}$/.test(s));
  return Array.from(new Set(list)).join(',').slice(0, 255);
}
function normalizePromotionFields(b) {
  b = b || {};
  let promotion_type = _promoTxt(b.promotion_type).toLowerCase();
  let platform = _promoTxt(b.platform).toLowerCase();
  const ios_app_store_id = _promoTxt(b.ios_app_store_id);
  const ios_bundle_id = _promoTxt(b.ios_bundle_id);
  const android_package_name = _promoTxt(b.android_package_name);
  const rawAppId = _promoTxt(b.app_id);
  if (platform === 'web' && promotion_type !== 'app') promotion_type = 'web';
  if (promotion_type !== 'web' && promotion_type !== 'app') {
    // 【默认值必须是"能投出去"的那个】此前这里的三元两个分支都返回 'app'，
    // 于是"不显式指定推广对象"的调用（脚本 / 第三方对接 / 早期前端）一律建出 App 计划，
    // 而平台当前供给以网页库存为主 → 竞价侧 promo_app_vs_web 把候选全部跳过，
    // 表现为"计划已审核、有预算、有素材，却 0 曝光且看不出原因"。
    // 判据：没有任何 App 标识（app_id / App Store ID / iOS Bundle / Android 包名），
    // 且填了 http(s) 落地页或平台标了 web → 按 Web 推广（与前端默认选中 Web 一致）。
    // 反之（带 App 标识）才是 App 推广，语义不变，老计划不受影响。
    const hasAppId = !!(rawAppId || ios_app_store_id || ios_bundle_id || android_package_name);
    const _ld = _promoTxt(b.landing_url);
    const hasLanding = /^https?:\/\//i.test(_ld);
    promotion_type = (!hasAppId && (hasLanding || platform === 'web')) ? 'web' : 'app';
  }
  if (promotion_type === 'web') {
    platform = 'web';
  } else if (platform !== 'ios' && platform !== 'android') {
    // 老数据/老调用：从 app_id 或拆分字段推断平台，推断不出则留空（不强行改语义）。
    if (/^\d{6,12}$/.test(rawAppId)) platform = 'ios';
    else if (/^[A-Za-z][A-Za-z0-9_]*(\.[A-Za-z][A-Za-z0-9_]*)+$/.test(rawAppId)) platform = 'android';
    else if (ios_app_store_id || ios_bundle_id) platform = 'ios';
    else if (android_package_name) platform = 'android';
    else platform = '';
  }
  // 兼容只传 app_id 的老调用/老数据：根据平台把 app_id 回填到拆分字段，编辑弹窗才不会丢值。
  const _iosStore = ios_app_store_id || (platform === 'ios' && /^\d{6,12}$/.test(rawAppId) ? rawAppId : '');
  const _iosBundle = ios_bundle_id || (platform === 'ios' && rawAppId && !/^\d{6,12}$/.test(rawAppId) ? rawAppId : '');
  const _androidPkg = android_package_name || (platform === 'android' ? rawAppId : '');
  const app_id = promotion_type === 'web' ? '' : (
    rawAppId || (platform === 'ios'
      ? (_iosStore || _iosBundle)
      : platform === 'android'
        ? _androidPkg
        : (_iosStore || _iosBundle || _androidPkg))
  );
  return { promotion_type, platform, app_id, ios_app_store_id: _iosStore, ios_bundle_id: _iosBundle, android_package_name: _androidPkg };
}
function promotionExplicit(b) {
  b = b || {};
  return b.promotion_type != null || b.platform != null || b.ios_app_store_id != null ||
    b.ios_bundle_id != null || b.android_package_name != null;
}
function validatePromotionFields(n, b) {
  b = b || {};
  if (n.promotion_type === 'web') {
    const url = _promoTxt(b.landing_url);
    if (!url || !/^https?:\/\//i.test(url)) return 'Web 推广必须填写 http(s) 落地页';
    if (_promoTxt(b.attribution_partner).toLowerCase() === 'skan') return 'Web 推广不使用 SKAN，请把归因方式改为「无第三方」或 Web MMP';
    return null;
  }
  if (n.platform !== 'ios' && n.platform !== 'android') return 'App 推广请选择 iOS 或 Android 平台';
  if (n.platform === 'ios') {
    if (!n.ios_app_store_id && !n.ios_bundle_id) return 'iOS 推广至少填写 App Store ID（数字）或 Bundle ID';
    if (n.ios_app_store_id && !/^\d{6,12}$/.test(n.ios_app_store_id)) return 'App Store ID 应为 6-12 位数字';
    if (n.ios_bundle_id && !/^[A-Za-z0-9][A-Za-z0-9.-]*$/.test(n.ios_bundle_id)) return 'Bundle ID 只能包含字母、数字、点、连字符';
    if (_promoTxt(b.attribution_partner).toLowerCase() === 'skan' && !/^\d{6,12}$/.test(n.ios_app_store_id)) {
      return 'SKAN 归因必须填写数字 App Store ID（不能只填 Bundle ID）';
    }
  } else {
    if (!n.android_package_name) return 'Android 推广必须填写包名（如 com.example.app）';
    if (!/^[A-Za-z][A-Za-z0-9_]*(\.[A-Za-z][A-Za-z0-9_]*)+$/.test(n.android_package_name)) {
      return 'Android 包名格式不正确（示例：com.example.app）';
    }
  }
  if (!n.app_id) return '无法生成 App ID，请检查平台标识';
  return null;
}

// ── A 模块 · 实时预检 API（P1-4，2026-10-31）────────────────────────────
// 此前合规引擎只有两个调用点（建计划 / 创意复检），都是「提交时报错」——广告主看不到
// 「哪句话、哪个词、扣了几分」，前端把 issues[] 整个丢掉。这个端点把同一引擎暴露给
// 建计划表单边填边检：不点提交就能看到命中项与扣分明细。
// 匿名可用（预填阶段可能未登录）：纯文本扫描、不落库、不返回任何平台数据；
// IP 限流 30 次/分钟，防止被当成免费违禁词检测 API 滥用。
const _pfHits = new Map();
// 图片可达性探测（SSRF 防护与 routes_sample_creatives 同纪律：仅 http(s)、禁内网/本机、限时）。
function _imgHostAllowed(hostname) {
  const h = String(hostname || '').toLowerCase();
  if (!h || h === 'localhost' || h.endsWith('.local') || h.endsWith('.internal')) return false;
  if (/^(127\.|10\.|192\.168\.|169\.254\.|172\.(1[6-9]|2\d|3[01])\.|0\.|::1|\[)/.test(h)) return false;
  return true;
}
// 图片黑名单（人工审核判定违规后登记哈希，换 URL 重传同样拦得住）。
// 表可能还没建（老库/只读账号）：建表失败不阻塞预检，退化为空集合。
let _blCache = { at: 0, set: new Set() };
async function _loadImageBlocklist(force) {
  if (!force && Date.now() - _blCache.at < 60000) return _blCache.set;
  try {
    await pool.query(`CREATE TABLE IF NOT EXISTS image_blocklist (
      sha256 CHAR(64) PRIMARY KEY, reason VARCHAR(190) DEFAULT '',
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP, created_by VARCHAR(64) DEFAULT '')`);
    const [rows] = await pool.query('SELECT sha256 FROM image_blocklist');
    _blCache = { at: Date.now(), set: new Set((rows || []).map(r => String(r.sha256 || '').toLowerCase()).filter(Boolean)) };
  } catch (e) { _blCache = { at: Date.now(), set: _blCache.set || new Set() }; }
  return _blCache.set;
}

// 图片探测（2026-11-16 升级）：HEAD → GET(Range) 取真实字节。
// HEAD 只能证明"能打开"，无法判断"能不能投"；现在按字节判格式/尺寸/动图/黑名单哈希，
// 语义内容（图里写了什么）仍需人工或 vision 模型，checkImage 会如实标 review_required。
async function _probeImage(u) {
  let parsed = null;
  try { parsed = new URL(u); } catch (e) { return { url: u, ok: false, issue: { code: 'IMAGE_INVALID', level: 'warn', penalty: 15, detail: '图片 URL 不合法：' + u.slice(0, 80) } }; }
  if (!_imgHostAllowed(parsed.hostname)) return { url: u, ok: false, issue: { code: 'IMAGE_HOST_BLOCKED', level: 'warn', penalty: 10, detail: '图片 URL 指向内网/本机地址，拒绝探测也禁止投放：' + parsed.hostname } };
  const ctl = (typeof AbortController !== 'undefined') ? new AbortController() : null;
  const timer = ctl ? setTimeout(() => ctl.abort(), 4000) : null;
  try {
    const resp = await fetch(parsed.href, { method: 'GET', redirect: 'follow', signal: ctl ? ctl.signal : undefined,
      headers: { 'User-Agent': 'Mozilla/5.0 (compatible; AppLinkBot/1.0; preflight-image-probe)',
                 'Range': 'bytes=0-' + (imageChecks.MAX_BYTES - 1) } });
    if (timer) clearTimeout(timer);
    const ct = String(resp.headers.get('content-type') || '').toLowerCase();
    if (!resp.ok) return { url: u, ok: false, issue: { code: 'IMAGE_UNREACHABLE', level: 'warn', penalty: 12, detail: '图片 URL 探测失败（HTTP ' + resp.status + '）——投出去就是裂图：' + u.slice(0, 80) } };
    if (ct && !ct.startsWith('image/')) return { url: u, ok: false, issue: { code: 'IMAGE_BAD_TYPE', level: 'warn', penalty: 10, detail: '该 URL 返回的不是图片（content-type: ' + ct + '）：' + u.slice(0, 80) } };
    // 体积护栏：声明超过 5MB 的图不下载（避免把预检变成流量放大器），直接按"过大"告警
    const declaredLen = Number(resp.headers.get('content-length')) || 0;
    if (declaredLen > imageChecks.MAX_BYTES) {
      return { url: u, ok: true, content_type: ct || '(未返回)', content_length: declaredLen,
        issue: { code: 'IMAGE_TOO_LARGE', level: 'warn', penalty: 6, detail: '图片体积 ' + (declaredLen / 1048576).toFixed(1) + 'MB 超过建议上限 5MB——首屏与竞价时延都会被拖慢' } };
    }
    let buf = null;
    try { buf = Buffer.from(await resp.arrayBuffer()); } catch (e) { buf = null; }
    if (!buf || !buf.length) return { url: u, ok: true, content_type: ct || '(未返回)', content_length: declaredLen || null };
    const bl = await _loadImageBlocklist(false);
    const chk = imageChecks.checkImage(buf, { declaredType: ct, url: u, blocklist: bl });
    return { url: u, ok: chk.ok, content_type: ct || '(未返回)', content_length: buf.length,
      format: chk.format, width: chk.width, height: chk.height, animated: chk.animated,
      sha256: chk.sha256, review_required: chk.review_required,
      issues: chk.issues, issue: chk.issues[0] || null };
  } catch (e) {
    if (timer) clearTimeout(timer);
    return { url: u, ok: false, issue: { code: 'IMAGE_UNREACHABLE', level: 'warn', penalty: 12, detail: '图片 URL 探测超时/失败（' + (e.name === 'AbortError' ? '4s 超时' : e.message) + '）：' + u.slice(0, 80) } };
  }
}
// 从创意 HTML 里提取 <img src>（此前只探测 body.images 与素材 media_url，
// 直接写在 creative_html 里的图片完全绕过检查——恰恰是最常见的建计划方式）。
function _imgUrlsFromHtml(html) {
  const out = [];
  const s = String(html || '');
  const re = /<img\b[^>]*\bsrc\s*=\s*["']([^"']+)["']/gi;
  let m;
  while ((m = re.exec(s)) && out.length < 5) {
    const u = String(m[1] || '').trim();
    if (/^https?:\/\//i.test(u)) out.push(u);
  }
  return out;
}
// 把图片探测结果并入预检结果（live 预检与建计划入口共用同一口径）：
// ≤5 张、并行、4s 超时、SSRF 防护；只追加 warn 级 issue（可达性问题不该单独封杀建计划），
// 扣分后重算 score/blocked，与规则引擎同分可复现。
async function _applyImageProbes(r, rawList) {
  if (!r || r.enabled === false) return r;   // 预检总开关关闭时不做探测（尊重 COMPLIANCE_PREFLIGHT=0）
  const urls = (Array.isArray(rawList) ? rawList : String(rawList || '').split(','))
    .map(x => String(x || '').trim()).filter(Boolean).slice(0, 5);
  if (!urls.length) return r;
  const probes = await Promise.all(urls.map(_probeImage));
  r.image_probes = probes.map(p => ({
    url: p.url.slice(0, 120), ok: p.ok, content_type: p.content_type || undefined,
    format: p.format || undefined, width: p.width || undefined, height: p.height || undefined,
    animated: p.animated == null ? undefined : p.animated, sha256: p.sha256 || undefined,
    review_required: p.review_required == null ? undefined : p.review_required,
    issues: (p.issues || (p.issue ? [p.issue] : [])).map(x => x.code),
  }));
  const issues = Array.isArray(r.issues) ? r.issues : (r.issues = []);
  // 一张图可能同时命中多条（格式不符 + 尺寸过小 + 黑名单），此前只并入第一条
  for (const p of probes) for (const iss of (p.issues || (p.issue ? [p.issue] : []))) {
    if (!issues.some(x => x.code === iss.code && x.detail === iss.detail)) issues.push(iss);
  }
  // 语义审核归属：确定性检查都过了也仍需人工/vision 复核，如实回传给前端（不给"绿了就合规"的假象）
  r.image_review_required = probes.some(p => p.review_required === true);
  const penalty = issues.reduce((s, x) => s + (Number(x.penalty) || 0), 0);
  r.score = Math.max(0, Math.min(100, 100 - penalty));
  r.hard_block = issues.some(x => x.level === 'block');
  r.blocked = r.hard_block || r.score < r.threshold;
  r.ok = !r.blocked;
  return r;
}

app.post('/api/advertiser/preflight', async (req, res) => {
  const ip = String(req.headers['x-forwarded-for'] || req.ip || '').split(',')[0].trim().slice(0, 64) || 'anon';
  const bkt = Math.floor(Date.now() / 60000);
  const hit = _pfHits.get(ip);
  if (!hit || hit.bkt !== bkt) _pfHits.set(ip, { bkt, n: 1 }); else hit.n += 1;
  if (_pfHits.get(ip).n > 30) return res.status(429).json({ error: 'rate limited', hint: '预检 30 次/分钟，请稍后再试' });
  const b = req.body || {};
  try {
    const _imgList = b.images || b.media_url || b.image_url || [];
    const r = compliancePreflight.preflight({
      title: b.title || b.name || '',
      html: [b.html, b.content, b.creative_html].filter(Boolean).join('\n'),
      landing_url: b.landing_url || b.landingUrl || '',
      app_category: b.app_category || '',
      images: _imgList,
    });
    // 图片可达性探测（最多 5 张、并行 4s 超时）——不阻塞预检规则结果，探测 issues 追加进同一张清单
    // 直接写在 HTML 里的 <img src> 同样纳入（此前只探测 images[]/media_url，最常见的建计划方式反而漏检）
    await _applyImageProbes(r, (Array.isArray(_imgList) ? _imgList : String(_imgList || '').split(','))
      .concat(_imgUrlsFromHtml([b.html, b.content, b.creative_html].filter(Boolean).join('\n'))));
    res.json(Object.assign({}, r, {
      hint: '与建计划入口（POST /api/campaign）同引擎同分；score<threshold 或命中 block 规则时提交会被 400 拦截。图片做字节级确定性检查（可达性/格式/尺寸/动图/黑名单）；图内文字与语义合规仍需人工或 vision 模型复核（review_required 为 true 即表示这一层还没做）。',
    }));
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// ── 图片黑名单（人工审核结论沉淀，2026-11-16）──────────────────────────
// 语义审核（图里写了什么）需要 vision 模型或人工，本平台当前没有模型可用；
// 但"这张图已经被判违规"这件事可以确定性地复用：登记 sha256 后，换 URL 重传同样被拦。
// 这也是把人工审核的边际成本降到最低的方式——审一次，永久生效。
app.get('/api/ops/image-blocklist', security.requireAuth('admin'), async (req, res) => {
  try {
    await _loadImageBlocklist(true);
    await pool.query(`CREATE TABLE IF NOT EXISTS image_blocklist (
      sha256 CHAR(64) PRIMARY KEY, reason VARCHAR(190) DEFAULT '',
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP, created_by VARCHAR(64) DEFAULT '')`);
    const [rows] = await pool.query('SELECT sha256,reason,created_at,created_by FROM image_blocklist ORDER BY created_at DESC LIMIT 200');
    res.json({ ok: true, count: rows.length, items: rows });
  } catch (e) { res.status(500).json({ error: e.message }); }
});
app.post('/api/ops/image-blocklist', security.requireAuth('admin'), async (req, res) => {
  try {
    const b = req.body || {};
    let hash = String(b.sha256 || '').trim().toLowerCase();
    if (!/^[a-f0-9]{64}$/.test(hash)) {
      // 允许直接贴 URL：当场下载算哈希（与预检同一套 SSRF/超时护栏）
      if (!b.url) return res.status(400).json({ error: 'need sha256 (64 hex) or url' });
      const p = await _probeImage(String(b.url));
      hash = String(p.sha256 || '');
      if (!/^[a-f0-9]{64}$/.test(hash)) return res.status(400).json({ error: 'cannot fetch image bytes', probe: p });
    }
    await pool.query(`CREATE TABLE IF NOT EXISTS image_blocklist (
      sha256 CHAR(64) PRIMARY KEY, reason VARCHAR(190) DEFAULT '',
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP, created_by VARCHAR(64) DEFAULT '')`);
    await pool.query('INSERT INTO image_blocklist (sha256,reason,created_by) VALUES (?,?,?) ON DUPLICATE KEY UPDATE reason=VALUES(reason)',
      [hash, String(b.reason || '').slice(0, 190), String((req.account && req.account.s) || '').slice(0, 64)]);
    await _loadImageBlocklist(true);
    res.json({ ok: true, sha256: hash });
  } catch (e) { res.status(500).json({ error: e.message }); }
});
app.delete('/api/ops/image-blocklist/:sha256', security.requireAuth('admin'), async (req, res) => {
  try {
    const hash = String(req.params.sha256 || '').trim().toLowerCase();
    if (!/^[a-f0-9]{64}$/.test(hash)) return res.status(400).json({ error: 'bad sha256' });
    const [r] = await pool.query('DELETE FROM image_blocklist WHERE sha256=?', [hash]);
    await _loadImageBlocklist(true);
    res.json({ ok: true, removed: Number(r.affectedRows) || 0 });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

app.post('/api/campaign', security.requireAuth('admin','advertiser'), async (req, res) => {
  const { name, advertiser: advBody, budget_cny, country, app_category, creative_html, landing_url, target_cpm_cny, intent_tags,
          goal_type, target_cpa_cny, target_roas, daily_cap_cny, geo_country, schedule, creative_id, device_type, os, bid_floor_cny,
          retarget, retarget_window_days, freq_cap, creative_ids, interest_target, lookalike,
          app_id, conversion_event, attribution_partner, attribution_key, start_date, end_date, bid_strategy, bid_value, exclude_audience, exclusion, target_impressions,
          pacing_mode, daypart, timezone, fallback_html, sandbox, is_test, isTest, sandbox_mode, sandboxMode,
          promotion_type, platform, ios_app_store_id, ios_bundle_id, android_package_name,
          // 需求 v1 · B1：CTA 不可点的处理策略。'block'（默认）直接拒绝建计划，
          // 'warn' 只记录。放行必须显式声明，避免"点了保存就当没事"。
          cta_policy } = req.body || {};
  const advertiser = (req.account && req.account.t === 'advertiser') ? req.account.s : (advBody || '');
  if (!name) return res.status(400).json({ error: 'name required' });
  if (String(name).trim().length > 190) return res.status(400).json({ error: '计划名过长（最多 190 字符）' });
  if (budget_cny != null && (!Number.isFinite(Number(budget_cny)) || Number(budget_cny) <= 0)) {
    return res.status(400).json({ error: '总预算需大于 0' });
  }
  if (daily_cap_cny != null && (!Number.isFinite(Number(daily_cap_cny)) || Number(daily_cap_cny) < 0)) {
    return res.status(400).json({ error: '日预算不能为负数' });
  }
  // 推广对象：仅在调用方显式传了新字段时校验，老调用保持原行为（避免破坏已有集成）。
  const _promo = normalizePromotionFields(req.body || {});
  const _promoErr = promotionExplicit(req.body || {}) ? validatePromotionFields(_promo, req.body || {}) : null;
  if (_promoErr) return res.status(400).json({ error: _promoErr, code: 'PROMOTION_INVALID' });
  await ensureAdvCampaignPromoColumns();
  // ── MMP 双轨打通 ──────────────────────────────────────────────────────
  // 此前存在两套互不相干的归因配置：账户级 mmp_configs（广告主在账户页配的 AppsFlyer/Adjust…）
  // 与计划级 adv_campaign.attribution_partner（建计划时手填）。两者不互通的后果是：
  // 广告主明明在账户里配好了 MMP，建出来的计划 attribution_partner 仍是空 →
  // delivery_engine 判定 hasMmp=false → D 因子的归因回传完整度被打到 0.6（配了也白配）。
  // 现在：建计划未显式指定时自动带出账户级配置；显式指定则以计划为准。
  let _attrPartner = String(attribution_partner || '').trim().toLowerCase();
  let _attrKey = String(attribution_key || '').trim();
  if (!_attrPartner && advertiser) {
      // 【2026-10-28 走查 P0】出价原始值校验（在 normalize 静默改价之前）：
  // 低于 1 元 CPM 的提交会被 normalize 悄悄改成默认 5 元——广告主看到的与提交的不一致。
  {
    const _raw = Number((req.body || {}).target_cpm_micros);
    if (req.body && req.body.target_cpm_micros != null && (!Number.isFinite(_raw) || _raw / 1e6 < 1 || _raw / 1e6 > 500)) {
      return res.status(400).json({ ok: false, error: 'CPM_OUT_OF_RANGE',
        message: 'CPM out of range: ' + (_raw / 1e6).toFixed(4) + ' CNY per 1000 impressions. Field unit is micros (1 CNY = 1000000 micros); or pass target_cpm_cny in CNY. Valid range: 1-500 CNY.' });
    }
  }
try {
      const [[mc]] = await pool.query('SELECT provider, api_key FROM mmp_configs WHERE advertiser=? AND enabled=1 ORDER BY id DESC LIMIT 1', [advertiser]).catch(() => [[]]);
      if (mc && mc.provider) {
        _attrPartner = String(mc.provider).trim().toLowerCase();
        if (!_attrKey && mc.api_key) _attrKey = String(mc.api_key).trim();
      }
    } catch (e) {}
  }
  // 兜底创意：前端/接口文档可能用 creative_html 或 fallback_html，两种命名都接受（统一口径）
  const creativeHtml = (creative_html != null && String(creative_html).trim()) ? creative_html : (fallback_html || '');

  // ── 幂等校验：5 秒内同 advertiser + 同 name 的重复请求直接返回已创建计划 ──
  const dup = _checkDedup(advertiser, name);
  if (dup) {
    return res.json({ ok: true, id: dup.id, duplicate: true, note: '已在 5 秒内创建，返回已有计划 #' + dup.id });
  }

  // 多素材 A/B：creative_ids 传多个 → 全部绑定到本计划、creative_id 置 0（走 Thompson 自动优选）
  // 单素材仍按原逻辑锁定 creative_id（保底行为不变）
  const cids = Array.isArray(creative_ids) ? creative_ids.map(Number).filter(x => x > 0) : [];
  let cid = Number(creative_id) || 0;
  let hasCreative = cids.length > 0 || cid > 0 || (creativeHtml && String(creativeHtml).trim());
  // 开户即送示例素材：未显式选创意时，自动绑定该广告主首个已审创意（对标 AppLovin 首次登录即送模板，降低冷启动门槛）
  if (!hasCreative) {
    try {
      const [[fc]] = await pool.query("SELECT id FROM creatives WHERE advertiser=? AND creative_status='approved' ORDER BY id ASC LIMIT 1", [advertiser]);
      if (fc && fc.id) { cid = fc.id; hasCreative = true; }
    } catch (e) {}
  }
  const lockCreative = cids.length === 1 ? cids[0] : (cids.length ? 0 : cid);
  if (!hasCreative) return res.status(400).json({ error: '请在素材库选择创意，或填写兜底创意HTML；也可先到「素材库」上传一支素材' });
  // ── A 模块 · 素材合规预检（P0）：此前预检代码被塞在 marketing-agent 目录且从未接入任何路由 ──
  // 现在 pre-bid 之前先把关：命中违禁词/恶意脚本 → 直接 400，不进入审核队列与拍卖。
  // 纪律：规则引擎是确定性的（同一素材同分）；预检自身异常 → 放行但如实标注 degraded，绝不因预检故障瘫痪建计划。
  let compliance = null;
  try {
    let _scanText = String(creativeHtml || '');
    const _scanIds = (cids.length ? cids : (cid > 0 ? [cid] : [])).slice(0, 20);
    // 图片清单：请求体显式传入 + 选中素材的 media_url（与 live 预检同一份规则）
    const _imgUrls = [];
    const _bodyImgs = (req.body || {}).images;
    if (Array.isArray(_bodyImgs)) _imgUrls.push(..._bodyImgs);
    else if (typeof _bodyImgs === 'string' && _bodyImgs.trim()) _imgUrls.push(..._bodyImgs.split(','));
    if (_scanIds.length) {
      const [cc] = await pool.query('SELECT title,content,media_url FROM creatives WHERE id IN (?)', [_scanIds]).catch(() => [[]]);
      _scanText += '\n' + (cc || []).map(x => String(x.title || '') + ' ' + String(x.content || '')).join('\n');
      for (const x of cc || []) if (x && x.media_url) _imgUrls.push(String(x.media_url));
    }
    // HTML 内联 <img src> 也纳入（含兜底创意 creative_html）
    _imgUrls.push(..._imgUrlsFromHtml(_scanText));
    compliance = compliancePreflight.preflight({ title: name, html: _scanText, landing_url: landing_url, app_category, images: _imgUrls });
    // 建计划入口同样跑图片可达性探测（2026-11-16 修复）：此前 images[] 只进 live 预检，
    // 直接调 API 或前端 debounce 未触发时，图片规则在"真正落库"这一步形同虚设。
    await _applyImageProbes(compliance, _imgUrls);
    const _override = (req.body && req.body.compliance_override === true) && req.account && req.account.t === 'admin';
    if (!compliance.ok && !_override) {
      cache.incr('compliance_blocked');
      return res.status(400).json({
        error: '素材未通过合规预检（得分 ' + compliance.score + '，低于拦截线 ' + compliance.threshold + '）',
        code: 'COMPLIANCE_BLOCKED', compliance,
        hint: '请修改创意文案 / 落地页后重试；确认为误判时管理员可传 compliance_override=true 放行',
      });
    }
    if (!compliance.ok && _override) compliance.overridden = true;
  } catch (e) {
    compliance = { ok: true, degraded: true, engine: 'rules-v1', score: null, error: e.message };
  }
  // 统一出价策略（对齐 AppLovin / Mintegral）：bid_strategy + bid_value 映射到引擎的 goal_type / target_*
  //   CPM  = 目标千次曝光成本（元）      CPA  = 目标单次转化成本（元）
  //   oCPI = 目标单次安装成本 CPI（元）  ROAS = 目标广告支出回报率（倍数，如 1.5）
  // 未传 bid_strategy 时回退到旧字段 goal_type，保证老调用兼容。
  const strategy = (String(bid_strategy || '').toUpperCase() || String(goal_type || 'CPM').toUpperCase());
  const bv = Number(bid_value) || 0;
  let _cpmCny = Number(target_cpm_cny) || 5;
  let _cpaCny = Number(target_cpa_cny) || 0;
  let _roas = Number(target_roas) || 1;
  let _impDaily = Number(target_impressions) || 0; // R1 目标展示量档（每日目标展示数）
  if (strategy === 'CPM' && bv > 0) _cpmCny = bv;
  else if ((strategy === 'CPA' || strategy === 'OCPI' || strategy === 'CPI') && bv > 0) _cpaCny = bv;
  else if (strategy === 'ROAS' && bv > 0) _roas = bv;
  else if (strategy === 'IMPRESSIONS' && bv > 0) _impDaily = Math.max(1, Math.round(bv));
  const budget_micros = Math.round((budget_cny || 1000) * 1e6);
  const target_cpm_micros = Math.round(_cpmCny * 1e6);
  const daily_cap_micros = Math.round((daily_cap_cny || 0) * 1e6);
  const target_cpa_micros = Math.round(_cpaCny * 1e6);
  const roas = _roas;
  // R1：IMPRESSIONS=目标展示量（按天排期），出价层按 CPM 基准走，见 pacing.js gate 的分母切换
  const goal = strategy === 'IMPRESSIONS' ? 'IMPRESSIONS' : ((strategy === 'OCPI' || strategy === 'CPI') ? 'CPI' : (strategy === 'ROAS' ? 'ROAS' : (strategy === 'CPA' ? 'CPA' : 'CPM')));
  // pLTV 塔未训练前，ROAS 计划只允许管理员显式确认后创建（判据见 roas_gate.js）。
  const _rg = roasGate.assertGoalAllowed({
    account: req.account, goal, confirm: (req.body || {}).roas_confirm,
  });
  if (!_rg.ok) return res.status(_rg.status).json({
    code: _rg.error, error: _rg.error, message: _rg.message,
    how: _rg.how, pltv_source: _rg.pltv_source,
  });
  const bid_floor_micros = Math.round((Number(bid_floor_cny) || 0) * 1e6);
  // ① 日期兼容：前端 <input type="date"> 传 "YYYY-MM-DD"（直接 Number() 会得到 NaN → 日期丢失），也可能传 epoch ms
  const _toMs = (v) => { if (!v) return 0; const n = Number(v); if (Number.isFinite(n) && n > 1e12) return n; const t = Date.parse(String(v)); return Number.isFinite(t) ? t : 0; };
  // 未声明开始时间 = 立即开始（默认落当前时刻）。此前留空 → start_date=0 → 竞价侧探索流量保底
  // （EXPLORE，≤7 天冷启动计划独占场次）视为老计划，新计划拿不到任何冷启动保护，只能靠手动
  // 抬价破局（2026-11-03 实测 #220 起量公式=名义价≥老计划×1.4）。UI 语义"不填=马上投"本就如此。
  const startMs = _toMs(start_date) || Date.now();
  const endMs = _toMs(end_date);
  if (startMs && endMs && endMs < startMs) return res.status(400).json({ error: '结束日期不能早于开始日期' });
  // 【品类口径统一】'*' 曾被当作"不限"写进过库（编辑弹窗的旧写法），但竞价侧只有 'all' 是显式通配：
  // '*' 既不算严格匹配、在知识图谱里也没有边 → 整条计划被跳过，表现为"计划一直在投但 0 曝光"。
  // 这里做兜底归一化，历史数据与前端任何写法都不会再掉进这个洞。
  // 注意：空品类保持空（= 只匹配同样无品类的流量），不擅自升级成通配 —— 那是刻意收紧的口径。
  const _catRaw = String(app_category || '').trim().toLowerCase();
  const _cat = (_catRaw === '*') ? 'all' : _catRaw;
  if (_cat.length > 32) return res.status(400).json({ error: '品类过长（最多 32 字符）' });
  const _landing = String(landing_url || '').trim();
  if (_landing && _promo.promotion_type !== 'app' && !/^https?:\/\//i.test(_landing)) return res.status(400).json({ error: 'Web 落地页需为 http(s) 完整 URL' });
  // ② 排除受众兼容：前端传 exclusion 对象，也可直接传 exclude_audience 枚举（none/installed/converted/both）
  let exclAud = String(exclude_audience || '').trim().toLowerCase();
  if (!exclAud && exclusion && typeof exclusion === 'object') {
    const ei = Number(exclusion.exclude_installed) ? 1 : 0;
    const ec = Number(exclusion.exclude_converted) ? 1 : 0;
    exclAud = (ei && ec) ? 'both' : (ei ? 'installed' : (ec ? 'converted' : 'none'));
  }
  if (!exclAud) exclAud = 'none';
  // 【P1 修复】sandbox / is_test 字段：此前 campaigns.html 编辑弹窗有 is_test 但建计划表单没有，
  // 且后端建计划根本不落 is_test 列，导致"沙箱开关形同虚设"（走查报告发现）。
  // 现支持 sandbox / is_test / isTest / sandbox_mode / sandboxMode 5 种写法，全部落 is_test 列。
  // 【方案 A】三粒度判定：
  //   平台模式 = test → 强制 is_test=1（所有新计划默认沙箱）
  //   平台模式 = production + 账号未授权 → 强制 is_test=1（账号级兜底）
  //   平台模式 = production + 账号已授权 → 尊重前端传入的 sandbox 参数
  let _isTestVal = 0;
  const _sbRaw = (sandbox != null ? sandbox : (sandbox_mode != null ? sandbox_mode : (isTest != null ? isTest : is_test)));
  if (_sbRaw === true || _sbRaw === 1 || _sbRaw === '1' || _sbRaw === 'true') _isTestVal = 1;
  // 三粒度覆盖：平台测试 → 强制沙箱；生产但账号未授权 → 强制沙箱
  const _platformMode = await getPlatformMode();
  const _producing = await getAccountProducingMode(advertiser || '');
  if (_platformMode === 'test' || (_platformMode === 'production' && _producing === 0)) {
    _isTestVal = 1;
  }
  const _convEvent = String(conversion_event || (_promo.promotion_type === 'web' ? 'page_view' : 'install')).trim().toLowerCase();
  // 【2026-10-25 修复】VALUES 占位符必须与列数一致（39 列 = 39 个 ?）——此前 41 个 ? 对 39 列，
  // 每次建计划都 MySQL 语法报错；该 rejection 被 async handler 吞掉 → 请求挂起、计划永远建不出来。
  const [r] = await pool.query('INSERT INTO adv_campaign (name,advertiser,budget_micros,country,app_category,creative_html,landing_url,target_cpm_micros,intent_tags,review_status,goal_type,target_cpa_micros,target_roas,daily_cap_micros,geo_country,creative_id,device_type,os,bid_floor_micros,retarget,retarget_window_days,interest_target,lookalike,app_id,conversion_event,attribution_partner,attribution_key,start_date,end_date,bid_strategy,bid_value,exclude_audience,is_test,promotion_type,platform,ios_app_store_id,ios_bundle_id,android_package_name,target_units) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)',
    [name, advertiser || '', budget_micros, country || '', _cat, creativeHtml || '', landing_url || '', target_cpm_micros, intent_tags || '', 'pending', goal, target_cpa_micros, roas, daily_cap_micros, _normGeoList(geo_country), lockCreative, String(device_type || '').trim(), String(os || '').trim().toLowerCase(), bid_floor_micros, Number(retarget) ? 1 : 0, Math.max(1, Number(retarget_window_days) || 7), String(interest_target || '').trim().toLowerCase(), Number(lookalike) ? 1 : 0,
     _promo.app_id, _convEvent, _attrPartner, _attrKey, startMs, endMs, strategy, bv, exclAud, _isTestVal,
     _promo.promotion_type, _promo.platform, _promo.ios_app_store_id, _promo.ios_bundle_id, _promo.android_package_name,
     _normTargetUnits(req.body ? req.body.target_units : '')]);
  // ↑ 2026-10-25 修复：此处此前写成 _normTargetUnits(b.target_units)，但本作用域没有变量 b ——
  //   ReferenceError 在 async handler 里被全局 unhandledRejection 兜底吞掉，Express 4 不会把
  //   异步拒绝转成 500 → 每一次建计划请求都无响应挂起（growth_loop ② 起全链路假死）。
  // 确保 is_test 列存在（兼容尚未执行 ALTER 的老库；幂等）
  try { await pool.query('ALTER TABLE adv_campaign ADD COLUMN is_test TINYINT DEFAULT 0'); } catch (e) {}
  if (_isTestVal === 1) {
    try { await pool.query('UPDATE adv_campaign SET is_test=1 WHERE id=?', [r.insertId]); } catch (e) {}
  }
  // 计划级形态白名单（2026-10-30 接通幽灵下拉）：ad_formats 有值才写，空=不限。
  // 引擎侧 FORMAT_DECLARED_SKIP 闸消费（bid_kernel），与绑定素材的"能投什么"语义分开。
  {
    const _af = _normAdFormats((req.body || {}).ad_formats);
    if (_af) { try { await pool.query('UPDATE adv_campaign SET ad_formats=? WHERE id=?', [_af, r.insertId]); } catch (e) {} }
  }
  // 合规预检得分落库（幂等 ALTER；老库缺列不影响建计划），供审核台/审计使用
  if (compliance && compliance.score != null) {
    try { await pool.query('ALTER TABLE adv_campaign ADD COLUMN compliance_score INT DEFAULT NULL'); } catch (e) {}
    await pool.query('UPDATE adv_campaign SET compliance_score=? WHERE id=?', [Math.round(compliance.score), r.insertId]).catch(() => {});
  }
  // 计划↔素材库 强关联：把所选创意绑定到本计划（campaign_id），bidder 只取素材库
  // 【2026-10-27 CTA 预检·恢复】所选素材的按钮/链接必须可点，否则点击与归因恒为 0。
  // 命中硬阻断（CTA_NOT_CLICKABLE 等）时返回 4xx + 修复指引；cta_policy:'warn' 可显式放行。
  {
    const _ctaIds = cids.length ? cids : (cid > 0 ? [cid] : []);
    const _ctaLand = String(landing_url || '');
    if (_ctaIds.length) {
      const _issues = await detectCreativeClickIssues(advertiser || '', _ctaIds, _ctaLand).catch(function () { return []; });
      const _blk = ctaBlockResponse(_issues, cta_policy);
      if (_blk) {
        // 刚插入的计划已被 CTA 硬阻断：归档而不是留僵尸 pending（2026-11-05 运营实测：
        // 400 里没有 id、列表里却多出一条永远待审的同名计划，广告主无法自助清理）。
        // 只归档"刚创建+未过审"的本条；已有 approved 计划不受影响。
        try { await pool.query('UPDATE adv_campaign SET deleted=1 WHERE id=? AND (review_status IS NULL OR review_status<>"approved")', [r.insertId]); } catch (e) {}
        return res.status(_blk.status).json(Object.assign({
          hint: "给素材按钮加 <a href=落地页>，或提交 cta_policy:'warn' 明确接受",
          campaign_id: r.insertId,
          note: '本次创建的计划已随阻断一并归档；修复素材可点性后请重新创建',
        }, _blk));
      }
    }
  }
  const bindIds = cids.length ? cids : (cid > 0 ? [cid] : []);
  for (const one of bindIds) await pool.query('UPDATE creatives SET campaign_id=? WHERE id=? AND advertiser=?', [r.insertId, one, advertiser]).catch(() => {});
  // ── 兜底创意入库（2026-10-25 修复 P0-2）───────────────────────────────
  // 事故：用 creative_html 兜底建计划时，HTML 只写进 adv_campaign.creative_html，
  // 素材库没有对应行 → pickCreative() 取不到素材 → 竞价侧 creative_empty_precheck 出局；
  // 更糟的是计划永远停在 review_status=pending（自动过审只在"绑定素材"分支触发），
  // 广告主看到"审核中"却永远等不到结果。现把兜底 HTML 同步落成一支已审素材。
  let autoCreativeId = 0;
  if (!bindIds.length && String(creativeHtml || '').trim()) {
    try {
      const [[dup]] = await pool.query(
        "SELECT id FROM creatives WHERE campaign_id=? AND advertiser=? AND creative_status='approved' LIMIT 1", [r.insertId, advertiser]);
      if (dup && dup.id) autoCreativeId = dup.id;
      else {
        const [cr] = await pool.query(
          "INSERT INTO creatives (advertiser,campaign_id,format,type,title,content,landing_url,width,height,creative_status,review_note) VALUES (?,?,'any','html',?,?,?,0,0,'approved',?)",
          [advertiser, r.insertId, '兜底创意·' + String(name).slice(0, 60), String(creativeHtml), String(landing_url || ''),
           '兜底创意自动入库（合规预检 ' + (compliance && compliance.score != null ? compliance.score : 'n/a') + ' 分）']);
        autoCreativeId = cr.insertId;
        await pool.query('UPDATE adv_campaign SET creative_id=? WHERE id=?', [autoCreativeId, r.insertId]).catch(() => {});
      }
      if (autoCreativeId) await pool.query('INSERT IGNORE INTO campaign_creative (campaign_id,creative_id,advertiser) VALUES (?,?,?)',
        [r.insertId, autoCreativeId, advertiser]).catch(() => {});
    } catch (e) { console.error('[campaign] 兜底创意入库失败:', e.message); }
  }
  // ── 计划自动审核（2026-10-25 修复 P0-2）───────────────────────────────
  // 规则：合规预检通过（blocked=false 且得分 ≥ 拦截线）且已有一支可投素材 → 立即放行。
  // 人工审核只留给：合规预检降级（规则引擎异常）、命中 flag 规则、或没有可用素材的计划。
  // 对标 Meta/AdMob：低风险创意是机器放行，不是排队等人工；过去"预检 100 分仍 pending"
  // 是纯人工闸门造成的，等于把自动化审核白做了一遍。
  let finalReviewStatus = 'pending';
  try {
    const hasPlayable = bindIds.length > 0 || autoCreativeId > 0;
    const scoreOk = !compliance || compliance.ok !== false;
    const threshold = Number(compliance && compliance.threshold) || 60;
    const scoreVal = (compliance && compliance.score != null) ? Number(compliance.score) : null;
    const scorePass = scoreVal == null ? !!scoreOk : (scoreOk && scoreVal >= threshold);
    if (hasPlayable && scorePass) {
      await pool.query("UPDATE adv_campaign SET review_status='approved', review_note=? WHERE id=?",
        ['自动审核通过（合规预检 ' + (scoreVal == null ? 'n/a' : scoreVal) + ' 分 · 素材已就绪）', r.insertId]);
      finalReviewStatus = 'approved';
      await security.logAudit(req, 'campaign:auto_approve', 'campaign#' + r.insertId,
        'score=' + (scoreVal == null ? 'n/a' : scoreVal) + ' creatives=' + (bindIds.length || (autoCreativeId ? 1 : 0))).catch(() => {});
    } else {
      await pool.query("UPDATE adv_campaign SET review_note=? WHERE id=?",
        [hasPlayable ? '待人工复核（合规预检未达标）' : '待人工复核（没有可投素材）', r.insertId]).catch(() => {});
    }
  } catch (e) { console.error('[campaign] 自动审核失败:', e.message); }
  // 投放时段(daypart) + 频控(freq_cap)：写入 campaign_delivery（空/全天=默认）
  const fcNorm = normalizeFreqCap(freq_cap);
  // 优先级：① daypart obj（{days, hours}）→ 生成 hex mask；② schedule 字符串预设 → scheduleToMask()；③ 都不填 = null（全天）
  let daypartMask = null;
  if (daypart && (daypart.days || daypart.hours)) {
    const days = Array.isArray(daypart.days) ? daypart.days.map(Number).filter(x => x >= 1 && x <= 7) : [];
    const hours = Array.isArray(daypart.hours) ? daypart.hours.map(Number).filter(x => x >= 0 && x <= 23) : [];
    daypartMask = daypartMaskFromDaysHours(days, hours);
  } else if (schedule && String(schedule).trim()) {
    daypartMask = scheduleToMask(schedule);
  }
  const pm = String(pacing_mode || '').trim().toUpperCase();
  const mode = (pm === 'SMOOTH' || pm === 'ASAP' || pm === 'EVEN') ? pm : 'SMOOTH';
  const tz = normTimezone(timezone);
  if (daypartMask || fcNorm || tz) {
    try {
      await pool.query(`INSERT INTO campaign_delivery (campaign_id,mode,daypart,freq_cap,timezone) VALUES (?,?,?,?,?)
        ON DUPLICATE KEY UPDATE mode=VALUES(mode), daypart=COALESCE(VALUES(daypart), daypart),
        freq_cap=COALESCE(VALUES(freq_cap), freq_cap), timezone=COALESCE(NULLIF(VALUES(timezone),''), timezone)`,
        [r.insertId, mode, daypartMask, fcNorm ? JSON.stringify(fcNorm) : null, tz]);
    } catch (e) {
      // 兼容尚未执行 ALTER 的老库
      await pool.query(`INSERT INTO campaign_delivery (campaign_id,mode,daypart,freq_cap) VALUES (?,?,?,?)
        ON DUPLICATE KEY UPDATE mode=VALUES(mode), daypart=COALESCE(VALUES(daypart), daypart), freq_cap=COALESCE(VALUES(freq_cap), freq_cap)`,
        [r.insertId, mode, daypartMask, fcNorm ? JSON.stringify(fcNorm) : null]).catch(() => {});
      console.error('[pacing]', e.message);
    }
  }
  // 点击 / 落地页提醒（不阻塞创建，只把"投出去了却没效果"的静默原因显式说出来）：
  // 广告按 CPM 计费，但 CTR、点击与归因全部依赖"点击后有去处"。没有落地页或素材 CTA 不可点
  // → 用户点了不跳转、点击数据为 0，优化没有输入。这是最容易静默发生的失败，必须在建计划时提示。
  const _clickWarn = await detectCreativeClickIssues(advertiser, bindIds, landing_url).catch(() => []);
  // ── B1：CTA 不可点【阻断】──
  // 警告不产生任何改变：广告主点"保存"就走人，广告照投、点击恒为 0，一个月后
  // 得出结论"这个平台没量"。要么让它可点，要么不让这条计划建起来 —— 默认阻断，
  // 需要放行的（存量迁移、纯曝光品牌单）用 body {cta_policy:'warn'} 显式声明。
  const _blk = ctaBlockResponse(_clickWarn, cta_policy);
  if (_blk) return res.status(_blk.status).json(_blk.body);
  enrichCampaign(r.insertId).catch(e => console.error('[enrich]', e.message)); // 异步 LLM 抽意图
  pool.query('UPDATE adv_campaign SET submitted_at=? WHERE id=?', [Date.now(), r.insertId]).catch(() => {}); // 审核透明度：进队时间（老库缺列不致命）
  pool.query('UPDATE adv_campaign SET target_impressions=? WHERE id=?', [Math.max(0, Math.round(Number(_impDaily) || 0)), r.insertId]).catch(() => {}); // R1 目标展示量档
  _setDedup(advertiser, name, r.insertId); // 记录幂等键
  // 【2026-10-28 走查】同名计划提醒（跨窗口重试常产生重复计划，不阻断只提示）
  let _sameNameWarn = null;
  try {
    const [[d0]] = await pool.query('SELECT id FROM adv_campaign WHERE advertiser=? AND name=? AND id<>?', [advertiser || '', name, r.insertId]);
    if (d0) _sameNameWarn = '已存在同名计划 #' + d0.id;
  } catch (e) {}
  // 【2026-10-28 走查断点5】创建成功响应带 next_steps：广告主建完计划最常卡在
  // "然后呢"——审核没过、没绑正式素材、沙箱没转生产，都会静默零曝光。按计划真实状态生成。
  // 审核透明度（SLA）：等待审核这一步直接给队列数与近 30 天平均审核时长，替代"已提交审核"的黑箱。
  let _slaNote = '';
  try {
    const [[pc]] = await pool.query("SELECT COUNT(*) n FROM adv_campaign WHERE review_status='pending' AND COALESCE(is_test,0)=0");
    const [durs] = await pool.query(
      "SELECT reviewed_at - submitted_at AS dur_ms FROM adv_campaign WHERE reviewed_at > 0 AND submitted_at > 0 AND reviewed_at >= submitted_at AND reviewed_at > ? ORDER BY reviewed_at DESC LIMIT 200",
      [Date.now() - 30 * 86400000]);
    const _ds = durs.map(r => Number(r.dur_ms)).filter(v => v >= 0).sort((a, b) => a - b);
    const _avgH = _ds.length ? (_ds.reduce((s, v) => s + v, 0) / _ds.length) / 3600000 : null;
    _slaNote = '当前待审计划 ' + pc.n + ' 条' + (_avgH !== null ? ('；近 30 天平均审核 ' + (_avgH < 1 ? Math.round(_avgH * 60) + ' 分钟' : _avgH.toFixed(1) + ' 小时') + '（样本 ' + _ds.length + ' 条）') : '');
  } catch (e) {} // 老库缺 submitted_at/reviewed_at 列时静默降级为无 SLA 注记
  const _nextSteps = [];
  if (finalReviewStatus !== 'approved') {
    _nextSteps.push({ step: '等待审核通过', detail: '合规预检未达标，审核通过前不参拍；通过后列表状态会变为「审核通过」' + (_slaNote ? '（' + _slaNote + '）' : ''), href: '/campaigns.html' });
  }
  if (!cids.length && (!creativeHtml || !String(creativeHtml).trim())) {
    _nextSteps.push({ step: '补充正式素材', detail: '本次自动绑定了账户里的已有素材；正式投放前建议到素材库补充/自制素材并回绑', href: '/adv-media.html' });
  }
  if (Number(is_test || sandbox || isTest || sandboxMode || 0) === 1) {
    _nextSteps.push({ step: '沙箱计划不进真实拍卖', detail: '联调通过后，到计划列表「投放环境」一键转生产', href: '/campaigns.html' });
  }
  _nextSteps.push({ step: '核对开投检查清单', detail: '余额 / 邮箱验证 / 归因配置全部通过才算真正开投', href: '/growth-checklist.html' });
  res.json({ ok: true, id: r.insertId, same_name_warning: _sameNameWarn, llm_enrich: llm.ENABLED, review_status: finalReviewStatus,
    auto_creative_id: autoCreativeId || null, compliance, click_warnings: _clickWarn, next_steps: _nextSteps,
    note: finalReviewStatus === 'approved'
      ? '合规预检通过，计划已自动放行（无需等待人工审核）'
      : '已进入人工审核队列（合规预检未达标或没有可投素材）' });
});
// 审核透明度（SLA 可视化）：当前待审队列数 + 近 30 天平均审核时长。
// 数据底座 = adv_campaign.submitted_at（进队）/ reviewed_at（出队），见 server.js 建表区。
// 老库缺列时 available=false 降级返回，不 500。
app.get('/api/advertiser/review-status', security.requireAuth('admin', 'advertiser'), async (req, res) => {
  try {
    const [[pc]] = await pool.query("SELECT COUNT(*) n FROM adv_campaign WHERE review_status='pending' AND COALESCE(is_test,0)=0");
    let avg_hours_30d = null, median_hours_30d = null, sample_n = 0;
    try {
      const [durs] = await pool.query(
        "SELECT reviewed_at - submitted_at AS dur_ms FROM adv_campaign WHERE reviewed_at > 0 AND submitted_at > 0 AND reviewed_at >= submitted_at AND reviewed_at > ? ORDER BY reviewed_at DESC LIMIT 200",
        [Date.now() - 30 * 86400000]);
      const _ds = durs.map(r => Number(r.dur_ms)).filter(v => v >= 0).sort((a, b) => a - b);
      sample_n = _ds.length;
      if (sample_n) {
        avg_hours_30d = +((_ds.reduce((s, v) => s + v, 0) / sample_n) / 3600000).toFixed(2);
        median_hours_30d = +((_ds[Math.floor(sample_n / 2)]) / 3600000).toFixed(2);
      }
    } catch (e) {} // 缺列降级：只报队列数
    res.json({ ok: true, pending_count: pc.n, avg_hours_30d, median_hours_30d, sample_n, available: sample_n > 0 });
  } catch (e) { res.status(500).json({ error: e.message }); }
});
app.get('/api/campaigns', security.requireAuth('admin','advertiser'), async (req, res) => {
  await ensureAdvCampaignPromoColumns();
  const acc = req.account;
  // 归档（2026-10-30 对标 AppLovin archive）：默认不返回已归档计划；?archived=1 只看已归档。
  // 历史报表/对账不受影响（软删，只过滤列表与竞价快照）。
  const _arch = req.query.archived === '1' ? 1 : 0;
  const sql = acc.t === 'advertiser'
    // 【编辑字段对齐】creative_html / landing_url 此前不在返回列里：编辑弹窗回填补不进去，
    // 广告主一保存就把"兜底创意 / 落地页"清空（页面看着保存成功，实际投放素材没了）。
    // ad_formats：编辑弹窗的形态白名单回填用（复核 2026-10-30 接通幽灵下拉）。
    ? 'SELECT id,name,advertiser,budget_micros,status,country,app_category,target_cpm_micros,intent_tags,intent_profile,review_status,review_note,is_test,goal_type,target_cpa_micros,target_roas,COALESCE(target_impressions,0) target_impressions,daily_cap_micros,geo_country,creative_id,device_type,os,bid_floor_micros,retarget,retarget_window_days,interest_target,lookalike,app_id,promotion_type,platform,ios_app_store_id,ios_bundle_id,android_package_name,conversion_event,attribution_partner,attribution_key,start_date,end_date,bid_strategy,bid_value,exclude_audience,creative_html,landing_url,COALESCE(ad_formats,\'\') ad_formats, COALESCE((SELECT 1 FROM creatives cc WHERE cc.campaign_id=c.id LIMIT 1),0) AS has_creative, COALESCE((SELECT w.price_micros FROM bid_win_log w WHERE w.campaign_id=c.id AND w.billable=1 ORDER BY w.id DESC LIMIT 1),0) AS last_bid_micros, (SELECT COUNT(*) FROM bid_win_log w2 WHERE w2.campaign_id=c.id AND w2.billable=1) AS last_win_wins FROM adv_campaign c WHERE advertiser=? AND COALESCE(deleted,0)=?'
    : 'SELECT id,name,advertiser,budget_micros,status,country,app_category,target_cpm_micros,intent_tags,intent_profile,review_status,review_note,is_test,goal_type,target_cpa_micros,target_roas,COALESCE(target_impressions,0) target_impressions,daily_cap_micros,geo_country,creative_id,device_type,os,bid_floor_micros,retarget,retarget_window_days,interest_target,lookalike,app_id,promotion_type,platform,ios_app_store_id,ios_bundle_id,android_package_name,conversion_event,attribution_partner,attribution_key,start_date,end_date,bid_strategy,bid_value,exclude_audience,creative_html,landing_url,COALESCE(ad_formats,\'\') ad_formats, COALESCE((SELECT 1 FROM creatives cc WHERE cc.campaign_id=c.id LIMIT 1),0) AS has_creative, COALESCE((SELECT w.price_micros FROM bid_win_log w WHERE w.campaign_id=c.id AND w.billable=1 ORDER BY w.id DESC LIMIT 1),0) AS last_bid_micros, (SELECT COUNT(*) FROM bid_win_log w2 WHERE w2.campaign_id=c.id AND w2.billable=1) AS last_win_wins FROM adv_campaign c WHERE COALESCE(deleted,0)=?';
  const [rows] = await pool.query(sql, acc.t === 'advertiser' ? [acc.s, _arch] : [_arch]);
  res.json(rows.map(c => ({
    ...c, budget_cny: c.budget_micros / 1e6, target_cpm_cny: c.target_cpm_micros / 1e6, bid_floor_cny: (c.bid_floor_micros || 0) / 1e6,
    intent_summary: (c.intent_profile && JSON.parse(c.intent_profile).summary) || null,
    intent_source: c.intent_profile ? 'llm' : 'manual',
    last_bid_cny: c.last_bid_micros ? c.last_bid_micros / 1e6 : null,
    bid_suppressed: !!(c.last_bid_micros && c.target_cpm_micros && c.last_bid_micros < c.target_cpm_micros * 0.9),
  })));
});

// 广告主「竞品对标」。
// 之前该页直接打 /api/console/overview（admin-only），广告主一进去就 403，整页退化成
// "数据接口暂时不可用"。但也不能简单放开那个接口——它返回平台总 GMV、分媒体账本等
// 全平台数据，给单个广告主看是越权。所以单独出一个只含「我自己 + 大盘均值」的作用域版本。
app.get('/api/advertiser/benchmark', security.requireAuth('admin', 'advertiser'), async (req, res) => {
  const acc = req.account;
  const mine = acc.t === 'advertiser' ? acc.s : null;
  try {
    // 我自己的计划维度指标（conversions=点击归因转化：同 imp 有 click 行才算——
    // view-through 转化不计入 CVR 分子，否则 conv>click 会让 CVR 结构性超 100%）
    const [rows] = await pool.query(`
      SELECT c.id, c.name, c.app_category, c.status, c.budget_micros,
             COALESCE(t.impressions,0) impressions, COALESCE(t.spend_micros,0) spend_micros,
             COALESCE(k.clicks,0) clicks, COALESCE(v.conversions,0) conversions
      FROM adv_campaign c
      LEFT JOIN (SELECT campaign_id, COUNT(*) impressions, SUM(price_micros) spend_micros FROM bid_win_log
                   WHERE billable=1 AND (is_test=0 OR is_test IS NULL) GROUP BY campaign_id) t ON t.campaign_id=c.id
      LEFT JOIN (SELECT campaign_id, COUNT(*) clicks FROM conv_log WHERE type='click' GROUP BY campaign_id) k ON k.campaign_id=c.id
      LEFT JOIN (SELECT v.campaign_id, COUNT(*) conversions FROM conv_log v WHERE v.type='conversion'
                 AND v.imp_id IN (SELECT cl.imp_id FROM conv_log cl WHERE cl.type='click') GROUP BY v.campaign_id) v ON v.campaign_id=c.id
      ${mine ? 'WHERE c.advertiser=?' : ''}
      ORDER BY c.id DESC LIMIT 100`, mine ? [mine] : []);
    // 大盘均值（只暴露比率类聚合，不暴露别家广告主的绝对消耗）。
    // 2026-11-18 重写：旧写法 LEFT JOIN conv_log 后 COUNT(*)——同一胜出若带 click+conversion
    // 两行会被数两次（JOIN 扇出虚增 imps，11-05 概览扇出同族）。改为标量子查询各算各的，
    // convs 只计点击归因转化（view-through 另见归因页口径）。
    const [[mk]] = await pool.query(`
      SELECT
        (SELECT COUNT(*) FROM bid_win_log WHERE (is_test=0 OR is_test IS NULL) AND billable=1) imps,
        (SELECT COUNT(*) FROM conv_log WHERE type='click'
           AND imp_id IN (SELECT imp_id FROM bid_win_log WHERE (is_test=0 OR is_test IS NULL) AND billable=1)) clicks,
        (SELECT COUNT(*) FROM conv_log WHERE type='conversion'
           AND imp_id IN (SELECT imp_id FROM bid_win_log WHERE (is_test=0 OR is_test IS NULL) AND billable=1)
           AND imp_id IN (SELECT imp_id FROM conv_log WHERE type='click')) convs,
        (SELECT COALESCE(SUM(price_micros),0) FROM bid_win_log WHERE (is_test=0 OR is_test IS NULL) AND billable=1) gross_micros`);
    const agg = rows.reduce((a, r) => ({
      impressions: a.impressions + Number(r.impressions || 0), spend: a.spend + Number(r.spend_micros || 0),
      clicks: a.clicks + Number(r.clicks || 0), conversions: a.conversions + Number(r.conversions || 0),
    }), { impressions: 0, spend: 0, clicks: 0, conversions: 0 });
    // 补齐竞品对标页顶部卡所需的三个字段（active_ad_units / impressions_today）。
    // 少了这两个，页面 safeGet 取到 0 会被误读成"平台没有版位/没有量"。
    const [[au]] = await pool.query("SELECT COUNT(*) n FROM ad_units WHERE status=1");
    const [[td]] = await pool.query("SELECT COUNT(*) n FROM bid_win_log WHERE billable=1 AND (is_test=0 OR is_test IS NULL) AND DATE(created_at)=CURDATE()");
    const rate = (n, d) => (d > 0 ? n / d : null);
    // 样本门（2026-11-05 广告主走查遗留收口）：大盘 CVR 分母是点击，样本太小时
    // 转化事件可多于点击（view-through / 多事件），出现过「大盘 CVR 190%」这种
    // 超过 100% 的噪声值，直接吓退广告主。点击 <10 一律 null——前端 cmp() 已有
    // 「样本不足」分支，透传曝光数供广告主自行判断样本可信度。
    const market = {
      impressions: Number(mk.imps) || 0,
      ctr: rate(Number(mk.clicks), Number(mk.imps)),
      cvr: Number(mk.clicks) >= 10 ? rate(Number(mk.convs), Number(mk.clicks)) : null,
      ecpm_cny: Number(mk.imps) ? (Number(mk.gross_micros) / 1e6) / (Number(mk.imps) / 1000) : null,
    };
    res.json({
      ok: true,
      scope: mine || 'platform',
      active_campaigns: rows.filter(r => Number(r.status) === 1).length,
      active_ad_units: Number(au.n) || 0,
      impressions_today: Number(td.n) || 0,
      total_campaigns: rows.length,
      mine: {
        impressions: agg.impressions, clicks: agg.clicks, conversions: agg.conversions,
        spend_cny: agg.spend / 1e6,
        ctr: rate(agg.clicks, agg.impressions), cvr: rate(agg.conversions, agg.clicks),
        ecpm_cny: agg.impressions ? (agg.spend / 1e6) / (agg.impressions / 1000) : null,
      },
      market,
      campaigns: rows.map(r => ({ id: r.id, name: r.name, category: r.app_category, status: r.status,
        impressions: Number(r.impressions), clicks: Number(r.clicks), conversions: Number(r.conversions),
        spend_cny: Number(r.spend_micros) / 1e6,
        ctr: rate(Number(r.clicks), Number(r.impressions)), cvr: rate(Number(r.conversions), Number(r.clicks)) })),
    });
  } catch (e) { res.status(500).json({ ok: false, error: String(e && e.message || e) }); }
});

// 编辑已有 Campaign（inline edit 支持：预算/日预算/出价/目标/日期/受众/排除/意图标签 等）
// 对标 AppLovin：广告主能直接改计划，不需重建。变更 pacing/daypart/freqCap 时同步写 campaign_delivery。
// ── 计划诊断（2026-11-03 真实运营轮）：「为什么没量」从玄学变成可读清单 ──
// 三路数据源：① campaign_store 快照（品类/形态声明/素材覆盖/探索期资格）；
// ② noteSkip 内存计数（进程启动以来每计划被拦原因 Top）；③ 最近一次胜出出价透视。
// 此前品类填错 = cat_mismatch_skip 静默零曝光、声明形态没有素材 = 激励位落平台占位片，
// 广告主侧全部不可见（#220 实测三轮调优才起量，每一轮原因都只能靠平台侧查库）。
app.get('/api/advertiser/campaign/:id/diagnosis', security.requireAuth('admin', 'advertiser'), async (req, res) => {
  const id = Number(req.params.id) || 0;
  try {
    const [[c]] = await pool.query("SELECT id,name,advertiser,status,review_status,app_category,COALESCE(ad_formats,'') ad_formats,start_date,daily_cap_micros,target_cpm_micros,landing_url FROM adv_campaign WHERE id=?", [id]);
    if (!c) return res.status(404).json({ error: 'not found' });
    if (req.account.t === 'advertiser' && c.advertiser !== req.account.s) return res.status(403).json({ error: '无权查看他人计划' });
    // 素材覆盖（与 campaign_store.formatsOf 同口径：直绑 + 关联表，只认已过审）
    const [crs] = await pool.query(
      "SELECT id,format,creative_status,title FROM creatives WHERE campaign_id=? AND creative_status='approved' " +
      "UNION SELECT c.id,c.format,c.creative_status,c.title FROM campaign_creative cc JOIN creatives c ON c.id=cc.creative_id WHERE cc.campaign_id=? AND c.creative_status='approved'", [id, id]);
    const fmts = Array.from(new Set((crs || []).map(r => String(r.format || '').toLowerCase()).filter(Boolean)));
    const declared = String(c.ad_formats || '').split(',').map(s => s.trim().toLowerCase()).filter(Boolean);
    // 声明了但素材库没有对应能力（'any' 可兜底；rewarded 可由 rw_interactive 承接）
    const missing = declared.filter(f => f !== 'any' && !fmts.includes(f) && !(f === 'rewarded' && fmts.includes('rw_interactive')));
    const now = Date.now();
    const sd = Number(c.start_date) || 0;
    const daysLeft = sd ? Math.max(0, Math.ceil((sd + 7 * 86400000 - now) / 86400000)) : 0;
    const exploreEligible = sd > 0 && (now - sd) <= 7 * 86400000;
    const skips = campaignStore.skipsOf(id) || [];
    const hints = [];
    if (!fmts.length) hints.push('计划还没有任何已过审素材：所有形态都不会参拍。请上传素材并等待审核通过。');
    if (missing.length) hints.push('声明形态 [' + missing.join(',') + '] 没有对应已过审素材：即使胜出也投不出自己的素材（激励位会落平台占位片，2026-11-03 已在内核预检拦截）。请补素材或收紧形态声明。');
    if (!String(c.app_category || '').trim()) hints.push('未填品类：只能匹配同样无品类的流量。建议填 all（全品类）或与落地页一致的品类（如 astrology/tools/game/education）。');
    if (skips.some(s => s.reason === 'cat_mismatch_skip' && s.n > 5)) hints.push('近期多次被品类分层拦下（cat_mismatch）：计划品类与流量品类不一致，改品类或改 all。');
    if (skips.some(s => s.reason === 'no_creative_format' && s.n > 5)) hints.push('近期多次因素材形态缺口被拦（no_creative_format）：激励/插屏/开屏需要对应形态素材，任务位需要任务 JSON 素材。');
    if (exploreEligible) hints.push('冷启动探索保底生效中（剩余约 ' + daysLeft + ' 天，每场约 15% 概率新计划独占参竞）。');
    res.json({
      ok: true,
      campaign: {
        id: c.id, name: c.name, status: c.status, review_status: c.review_status,
        app_category: c.app_category || '', ad_formats: c.ad_formats || '', start_date: sd,
        target_cpm_cny: (Number(c.target_cpm_micros) || 0) / 1e6,
        daily_cap_cny: (Number(c.daily_cap_micros) || 0) / 1e6,
      },
      creatives: { approved_count: (crs || []).length, formats: fmts, declared_formats: declared, declared_missing_coverage: missing },
      explore: { eligible: exploreEligible, days_left: daysLeft, prob: Number(process.env.EXPLORE_PROB || 0.15) },
      skips_since_boot: skips,
      last_bid: campaignStore.lastBidOf(id),
      hints,
      note: 'skips_since_boot 为本进程启动以来的内存计数（重启清零）；品类/形态为库内实时值。',
    });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

app.put('/api/campaign/:id', security.requireAuth('admin', 'advertiser'), async (req, res) => {
  const id = Number(req.params.id);
  const b = req.body || {};
  try {
    await ensureAdvCampaignPromoColumns();
    const [[c]] = await pool.query('SELECT * FROM adv_campaign WHERE id=?', [id]);
    if (!c) return res.status(404).json({ error: 'not found' });
    if (req.account.t === 'advertiser' && c.advertiser !== req.account.s) return res.status(403).json({ error: '无权修改他人计划' });
    // 编辑时把"当前值 + 本次修改"合并后再校验，避免只改一个字段时丢失另一侧信息。
    const _merged = Object.assign({}, c, b);
    const _nextPromo = normalizePromotionFields(_merged);
    const _promoExplicit = promotionExplicit(b) || b.app_id != null;
    const _promoErr = (_promoExplicit || _nextPromo.promotion_type === 'web')
      ? validatePromotionFields(_nextPromo, _merged) : null;
    if (_promoErr) return res.status(400).json({ error: _promoErr, code: 'PROMOTION_INVALID' });
    if (b.budget_cny != null && (!Number.isFinite(Number(b.budget_cny)) || Number(b.budget_cny) <= 0)) {
      return res.status(400).json({ error: '总预算需大于 0' });
    }
    if (b.daily_cap_cny != null && (!Number.isFinite(Number(b.daily_cap_cny)) || Number(b.daily_cap_cny) < 0)) {
      return res.status(400).json({ error: '日预算不能为负数' });
    }
    const set = [], val = [];
    const p = (col, v) => { if (v !== undefined && v !== null) { set.push(col + '=?'); val.push(v); } };
    // 基础字段
    p('name', b.name != null ? String(b.name).trim() : null);
    p('is_test', b.is_test != null ? (Number(b.is_test) ? 1 : 0) : null); // 自测开关：运营/广告主把计划切到"自测沙箱"（测试链路不扣费、不进真实拍卖）
    p('budget_micros', b.budget_cny != null ? Math.round(Number(b.budget_cny) * 1e6) : null);
    p('daily_cap_micros', b.daily_cap_cny != null ? Math.round(Number(b.daily_cap_cny) * 1e6) : null);
    p('country', b.country != null ? String(b.country).trim() : null);
    p('geo_country', b.geo_country != null ? _normGeoList(b.geo_country) : null);
    // 与建计划同源的品类口径归一化：'*' → 'all'（只有 all 是竞价侧认的通配，'*' 会被整条跳过）
    p('app_category', b.app_category != null ? (function (v) { const s = String(v).trim().toLowerCase(); return s === '*' ? 'all' : s; })(b.app_category) : null);
    // 计划级单元定向：传空串 = 清除（不限）；传数组/串 = 白名单
    if (b.target_units !== undefined) p('target_units', _normTargetUnits(b.target_units));
    if (b.ad_formats !== undefined) p('ad_formats', _normAdFormats(b.ad_formats));
    // ── 出价策略一致性（bid_strategy / bid_value / target_* 必须同源）──
    // 竞品口径（AppLovin / 汇量）：广告主只面对一个"出价目标"，策略与数值一起生效。
    // 此前编辑时这几个字段各写各的：把策略从 CM 改成 CPA 并填 bid_value=20 时，
    // target_cpa_micros 不会被重算 → 引擎仍按老 CPM 目标出价（"改了没生效"类投诉）；
    // 反过来只传 target_cpm_cny 时 bid_value 还留着旧值，UI 上两个数对不上。
    // 现在任一相关字段变化，就按「当前值 + 本次修改」整体归一后再落库。
    if (b.bid_strategy != null || b.bid_value != null || b.target_cpm_cny != null
      || b.target_cpa_cny != null || b.target_roas != null || b.goal_type != null) {
      const _s = String(b.bid_strategy || c.bid_strategy || b.goal_type || c.goal_type || 'CPM').toUpperCase();
      const _bv = Number(b.bid_value != null ? b.bid_value : c.bid_value) || 0;
      let _cpm = b.target_cpm_cny != null ? Number(b.target_cpm_cny) : (Number(c.target_cpm_micros) || 0) / 1e6;
      let _cpa = b.target_cpa_cny != null ? Number(b.target_cpa_cny) : (Number(c.target_cpa_micros) || 0) / 1e6;
      let _roas = b.target_roas != null ? Number(b.target_roas) : (Number(c.target_roas) || 1);
      let _imp = b.target_impressions != null ? Number(b.target_impressions) : (Number(c.target_impressions) || 0);
      if (_bv > 0) {
        if (_s === 'CPM') _cpm = _bv;
        else if (_s === 'CPA' || _s === 'CPI' || _s === 'OCPI') _cpa = _bv;
        else if (_s === 'ROAS') _roas = _bv;
        else if (_s === 'IMPRESSIONS') _imp = Math.max(1, Math.round(_bv));
      }
      const _goal = (_s === 'IMPRESSIONS') ? 'IMPRESSIONS' : ((_s === 'ROAS') ? 'ROAS'
        : ((_s === 'CPA' || _s === 'CPI' || _s === 'OCPI') ? ((_s === 'CPI' || _s === 'OCPI') ? 'CPI' : 'CPA') : 'CPM'));
      // 只在【本次显式改了出价策略】时闸；改预算/素材但沿用既有 ROAS 计划不重复拦。
      const _strategyTouched = b.bid_strategy != null || b.goal_type != null;
      const _rg = roasGate.assertGoalAllowed({
        account: req.account,
        goal: _strategyTouched ? _goal : '',
        confirm: b.roas_confirm,
      });
      if (!_rg.ok) return res.status(_rg.status).json({
        code: _rg.error, error: _rg.error, message: _rg.message,
        how: _rg.how, pltv_source: _rg.pltv_source,
      });
      p('bid_strategy', _s);
      p('bid_value', _bv);
      p('goal_type', _goal);
      p('target_cpm_micros', Math.round((Number(_cpm) || 0) * 1e6));
      p('target_cpa_micros', Math.round((Number(_cpa) || 0) * 1e6));
      p('target_roas', Number(_roas) || 0);
      p('target_impressions', Math.max(0, Math.round(Number(_imp) || 0)));
      // 出价为 0 的计划会被竞价侧 below_floor_precheck 静默跳过，表现为"一直在投但 0 曝光"。
      // 与其让它在库里烂掉，不如当场拒绝并说清原因。
      // IMPRESSIONS 档出价层按 CPM 基准走，目标 CPM 同样必须 > 0 才能参拍
      if ((_goal === 'CPM' || _goal === 'IMPRESSIONS') && !(Number(_cpm) > 0)) {
        return res.status(400).json({ error: '目标 CPM 需大于 0（出价为 0 的计划无法参拍）' });
      }
    }
    p('bid_floor_micros', b.bid_floor_cny != null ? Math.round(Number(b.bid_floor_cny) * 1e6) : null);
    p('intent_tags', b.intent_tags != null ? String(b.intent_tags).trim() : null);
    if (_promoExplicit) {
      p('promotion_type', _nextPromo.promotion_type);
      p('platform', _nextPromo.platform);
      p('ios_app_store_id', _nextPromo.ios_app_store_id);
      p('ios_bundle_id', _nextPromo.ios_bundle_id);
      p('android_package_name', _nextPromo.android_package_name);
      p('app_id', _nextPromo.app_id);
    } else if (b.app_id != null) {
      p('app_id', String(b.app_id).trim());
    }
    p('conversion_event', b.conversion_event != null ? String(b.conversion_event).trim().toLowerCase() : null);
    p('attribution_partner', b.attribution_partner != null ? String(b.attribution_partner).trim().toLowerCase() : null);
    p('attribution_key', b.attribution_key != null ? String(b.attribution_key).trim() : null);
    // bid_strategy / bid_value 已在上面「出价策略一致性」块里与 target_* 一起归一，这里不重复写
    p('device_type', b.device_type != null ? String(b.device_type).trim() : null);
    p('os', b.os != null ? String(b.os).trim().toLowerCase() : null);
    p('retarget', b.retarget != null ? (Number(b.retarget) ? 1 : 0) : null);
    p('retarget_window_days', b.retarget_window_days != null ? Math.max(1, Number(b.retarget_window_days) || 7) : null);
    p('interest_target', b.interest_target != null ? String(b.interest_target).trim().toLowerCase() : null);
    p('lookalike', b.lookalike != null ? (Number(b.lookalike) ? 1 : 0) : null);
    // 【编辑字段对齐】这几个字段建计划时能写、编辑时此前被静默丢弃 →
    // 广告主在编辑弹窗里改了落地页/兜底创意却"保存成功但不生效"，是最容易被投诉的一类问题。
    p('landing_url', b.landing_url != null ? String(b.landing_url).trim() : null);
    p('creative_html', b.creative_html != null ? String(b.creative_html) : null);
    p('creative_id', b.creative_id != null ? (Number(b.creative_id) || 0) : null);
    // 排除受众：兼容 exclusion obj 和 exclude_audience 枚举
    let exclAud = b.exclude_audience != null ? String(b.exclude_audience).trim().toLowerCase() : null;
    if (!exclAud && b.exclusion && typeof b.exclusion === 'object') {
      const ei = Number(b.exclusion.exclude_installed) ? 1 : 0;
      const ec = Number(b.exclusion.exclude_converted) ? 1 : 0;
      exclAud = (ei && ec) ? 'both' : (ei ? 'installed' : (ec ? 'converted' : 'none'));
    }
    if (exclAud) p('exclude_audience', exclAud);
    // 日期：兼容 YYYY-MM-DD / epoch ms
    const _toMs = (v) => { if (!v) return 0; const n = Number(v); if (Number.isFinite(n) && n > 1e12) return n; const t = Date.parse(String(v)); return Number.isFinite(t) ? t : 0; };
    const _sMs = _toMs(b.start_date), _eMs = _toMs(b.end_date);
    if (_sMs && _eMs && _eMs < _sMs) return res.status(400).json({ error: '结束日期不能早于开始日期' });
    if (b.start_date !== undefined) p('start_date', _toMs(b.start_date));
    if (b.end_date !== undefined) p('end_date', _toMs(b.end_date));
    // 状态：允许广告主启停（不改审核状态）
    if (b.status !== undefined) p('status', Number(b.status) ? 1 : 0);
    // 只改投放配置（频控/时段/时区/Pacing）时 adv_campaign 无列可更新 —— 这不是错误，
    // 此前一律返回 400「无可更新字段」，导致"关掉频控"这类纯配置操作根本保存不了。
    const hasDeliveryPatch = b.freq_cap !== undefined || b.timezone !== undefined ||
      b.pacing_mode != null || b.daypart !== undefined || Array.isArray(b.creative_ids);
    if (!set.length && !hasDeliveryPatch) return res.status(400).json({ error: '无可更新字段' });
    // 需求 v1 · B1：编辑时同样阻断 CTA 不可点。只在「本次动了素材或落地页」时判定 ——
    // 否则改个预算也被卡住，阻断就没了可执行性：当事人的动作必须和他看到的提示对得上。
    let _editClickWarn = [];
    if (Array.isArray(b.creative_ids) || b.landing_url != null) {
      const _eids = Array.isArray(b.creative_ids)
        ? b.creative_ids.map(Number).filter(x => x > 0)
        : [Number(c.creative_id) || 0].filter(x => x > 0);
      const _elp = b.landing_url != null ? b.landing_url : c.landing_url;
      _editClickWarn = await detectCreativeClickIssues(c.advertiser, _eids, _elp).catch(() => []);
      const _eblk = ctaBlockResponse(_editClickWarn, b.cta_policy);
      if (_eblk) return res.status(_eblk.status).json(_eblk.body);
    }
    if (set.length) {
      val.push(id);
      await pool.query('UPDATE adv_campaign SET ' + set.join(',') + ' WHERE id=?', val);
    }
    // 多素材 A/B 绑定：编辑弹窗也允许改绑（>1 个自动进 Thompson 优选；0 个 = 解绑并回落到兜底 HTML）
    if (Array.isArray(b.creative_ids)) {
      const ids = b.creative_ids.map(Number).filter(x => x > 0);
      const own = (req.account.t === 'advertiser') ? c.advertiser : null;
      try {
        await pool.query('UPDATE creatives SET campaign_id=0 WHERE campaign_id=?', [id]);
        for (const one of ids) {
          await pool.query('UPDATE creatives SET campaign_id=? WHERE id=?' + (own ? ' AND advertiser=?' : ''),
            own ? [id, one, own] : [id, one]).catch(() => {});
        }
        if (ids.length === 1) await pool.query('UPDATE adv_campaign SET creative_id=? WHERE id=?', [ids[0], id]);
        else if (ids.length !== 1) await pool.query('UPDATE adv_campaign SET creative_id=0 WHERE id=?', [id]);
        creativeAb.bust(id);
      } catch (e) { console.error('[creative bind]', e.message); }
    }
    // 同步 pacing/daypart/freqCap/timezone 到 campaign_delivery
    // 【可清除】此前只有"传了值才写"，导致广告主把频控改成 0（不限）或时段改成全天时
    // 旧配置永远删不掉。现在用「字段是否出现」判断是否更新，null/全开 = 显式清除。
    const pm = String(b.pacing_mode || '').trim().toUpperCase();
    const daypartObj = b.daypart && (b.daypart.days || b.daypart.hours);
    const daypartClear = b.daypart === null || b.daypart_clear === true || b.daypart_clear === 1 || b.daypart_clear === '1';
    const fcSent = b.freq_cap !== undefined;
    const fcNorm = fcSent ? normalizeFreqCap(b.freq_cap) : null;   // null = 关闭频控
    const tz = normTimezone(b.timezone);
    const tzSent = b.timezone !== undefined;
    let daypartMask = null;
    if (daypartObj) {
      const days = Array.isArray(b.daypart.days) ? b.daypart.days.map(Number).filter(x => x >= 1 && x <= 7) : [];
      const hours = Array.isArray(b.daypart.hours) ? b.daypart.hours.map(Number).filter(x => x >= 0 && x <= 23) : [];
      daypartMask = daypartMaskFromDaysHours(days, hours);
    } else if (daypartClear) {
      daypartMask = pacing.defaultMask();   // 回到 7×24 全开
    }
    if (pm || daypartMask || fcSent || tzSent) {
      const mode = (pm === 'SMOOTH' || pm === 'ASAP' || pm === 'EVEN') ? pm : null;
      try {
        await pacing.save(id, {
          mode: mode || undefined,
          daypart: daypartMask || undefined,
          freqCap: fcSent ? fcNorm : undefined,
          timezone: tzSent ? tz : undefined,
        });
      } catch (e) { console.error('[pacing]', e.message); }
    }
    // 编辑即视为修改了配置，如果原本是 rejected，自动重提审核
    const [[c2]] = await pool.query('SELECT review_status FROM adv_campaign WHERE id=?', [id]);
    if (c2 && c2.review_status === 'rejected') {
      await pool.query("UPDATE adv_campaign SET review_status='pending', review_note='', reviewed_at=0, submitted_at=? WHERE id=?", [Date.now(), id]); // 重提=重新进队（审核透明度口径）
    }
    // 自动审核（与建计划同一套规则，2026-10-25 修复 P0-2）：
    // 编辑后合规达标且已有可投素材 → 直接放行，不再让客户在"改了文案仍等人工"里空转。
    let finalRev = c2 && c2.review_status === 'rejected' ? 'pending' : (c2 ? c2.review_status : null);
    if (String(finalRev) === 'pending') {
      try {
        const [[row]] = await pool.query('SELECT compliance_score FROM adv_campaign WHERE id=?', [id]);
        const [[cc]] = await pool.query("SELECT COUNT(*) n FROM creatives WHERE campaign_id=? AND creative_status='approved'", [id]);
        const playable = Number(cc && cc.n) > 0;
        const score = (row && row.compliance_score != null) ? Number(row.compliance_score) : null;
        if (playable && (score == null || score >= 60)) {
          await pool.query("UPDATE adv_campaign SET review_status='approved', review_note=? WHERE id=?",
            ['自动审核通过（编辑后复核 · 合规预检 ' + (score == null ? 'n/a' : score) + ' 分）', id]);
          finalRev = 'approved';
          await security.logAudit(req, 'campaign:auto_approve', 'campaign#' + id, 'after-edit score=' + (score == null ? 'n/a' : score)).catch(() => {});
        }
      } catch (e) {}
    }
    enrichCampaign(id).catch(e => console.error('[enrich]', e.message));
    res.json({ ok: true, id, review_status: finalRev,
      click_warnings: _editClickWarn });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// 对标 AppLovin：广告主自助启停计划（无需管理员代操作）。
// 仅计划归属者（advertiser 作用域）或管理员可操作；resume 被驳回(rejected)的计划会被拦截（需先重提审核）。
async function setCampaignDelivery(id, nextStatus, req, res) {
  try {
    const cid = Number(id);
    const [[c]] = await pool.query('SELECT id,advertiser,review_status,status FROM adv_campaign WHERE id=?', [cid]);
    if (!c) return res.status(404).json({ error: 'not found' });
    if (req.account.t === 'advertiser' && c.advertiser !== req.account.s) return res.status(403).json({ error: '无权操作他人计划' });
    if (nextStatus === 1 && String(c.review_status) === 'rejected') {
      return res.status(409).json({ error: 'REJECTED', message: '计划已被驳回，请编辑后重新提交审核再启用' });
    }
    await pool.query('UPDATE adv_campaign SET status=? WHERE id=?', [nextStatus ? 1 : 0, cid]);
    enrichCampaign(cid).catch(() => {});
    await security.logAudit(req, nextStatus ? 'campaign:resume' : 'campaign:pause', 'adv_campaign', String(cid));
    return res.json({ ok: true, id: cid, status: nextStatus ? 1 : 0, review_status: c.review_status });
  } catch (e) { return res.status(500).json({ error: e.message }); }
}
app.post('/api/campaign/:id/pause', security.requireAuth('admin', 'advertiser'), (req, res) => setCampaignDelivery(req.params.id, 0, req, res));
app.post('/api/campaign/:id/resume', security.requireAuth('admin', 'advertiser'), (req, res) => setCampaignDelivery(req.params.id, 1, req, res));

// 计划归档（2026-10-30 对标 AppLovin archive）：软删——不进默认列表、不进竞价快照，历史报表/对账保留。
// 复核确认全仓此前无任何删除/归档端点，列表只增不减（走查一天产生 8 条）。
app.post('/api/campaign/:id/archive', security.requireAuth('admin', 'advertiser'), async (req, res) => {
  const id = Number(req.params.id) || 0;
  if (!id) return res.status(400).json({ error: 'campaign id 必填' });
  try { await pool.query('ALTER TABLE adv_campaign ADD COLUMN deleted TINYINT DEFAULT 0'); } catch (e) {}
  try {
    const acc = req.account;
    const [[c]] = await pool.query('SELECT id,advertiser FROM adv_campaign WHERE id=?', [id]);
    if (!c) return res.status(404).json({ error: 'campaign not found' });
    if (acc.t === 'advertiser' && c.advertiser !== acc.s) return res.status(403).json({ error: '无权操作他人计划' });
    const b = req.body || {};
    const archived = (b.archived === 0 || b.archived === '0' || b.archived === false) ? 0 : 1;
    await pool.query('UPDATE adv_campaign SET deleted=?, update_time=NOW() WHERE id=?', [archived, id]);
    await security.logAudit(req, 'campaign:archive', 'campaign#' + id, 'archived=' + archived);
    res.json({ ok: true, id, archived });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// ── 可定向广告单元清单（建计划页 target_units 选择器的数据源）──────────
// 为什么补这个端点：adv_campaign.target_units（计划级单元白名单）服务端早就支持，
// 连竞价热路径的过滤都写了（campaign_store.js），但广告主侧没有任何"能选哪些单元"的接口，
// 于是 UI 无从下手、这个能力一直没人用得上。单元 ID 是公开标识（会明文出现在页面 HTML 里），
// 不是密钥，给广告主看没有泄露问题。
app.get('/api/advertiser/targetable-units', security.requireAuth('admin', 'advertiser'), async (req, res) => {
  try {
    const [rows] = await pool.query(
      "SELECT ad_unit_id, name, format, publisher, floor_cny FROM ad_units "
      + "WHERE review_status='approved' AND visible=1 ORDER BY publisher ASC, id DESC LIMIT 200"
    ).catch(() => [[]]);
    res.json({
      ok: true,
      units: (rows || []).map(u => ({
        ad_unit_id: u.ad_unit_id, name: u.name || '', format: u.format || '',
        publisher: u.publisher || '', floor_cny: Number(u.floor_cny) || 0,
      })),
      limit: 200,
      note: '只返回已审核通过且未隐藏的单元。选定单元后计划只在这些单元上参竞；不选 = 全域不限。',
    });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// ── 出价透视 + 学习期状态（对标 MAX 的 bid insight / learning）──────────
// 广告主只看得到"目标出价"，引擎实际出价 = target × bidAdjust(节奏) × (1+0.5×相关性) × perf × goalMult × modelMul，
// 再按出价目标封顶。这里把每个系数与最近一次真实胜出拍卖一并透出——"看到的=引擎算的"。
app.get('/api/campaign/:id/bid-insight', security.requireAuth('admin', 'advertiser'), async (req, res) => {
  const id = Number(req.params.id);
  try {
    const [[c]] = await pool.query('SELECT * FROM adv_campaign WHERE id=?', [id]);
    if (!c) return res.status(404).json({ error: 'not found' });
    if (req.account.t === 'advertiser' && c.advertiser !== req.account.s) return res.status(403).json({ error: '无权查看他人计划' });
    const perf = Number(campaignStore.perfOf(id)) || 1;
    const goalMult = Number(campaignStore.goalMultOf(id)) || 1;
    const spent = campaignStore.spendOf(id);
    // paceEval 是同步函数（签名无 await），直接调用
    const paceInfo = (() => { try { return pacing.paceEval(c, spent, { mode: (campaignStore.deliveryOf(id) || {}).mode }); } catch (e) { return null; } })();
    const last = campaignStore.lastBidOf(id);
    // 学习期（与 refitCalibration 的护栏同口径）：每计划 ≥100 条带标签样本 / 全局 ≥200 条毕业后进"行为接管"
    const [[lab]] = await pool.query(
      "SELECT COUNT(*) n FROM ml_feature_log WHERE entity_id=? AND (label_click IS NOT NULL OR label_conv IS NOT NULL)", [String(id)]);
    const [[cnt]] = await pool.query(
      `SELECT COUNT(*) imps FROM bid_win_log WHERE campaign_id=? AND billable=1 AND (is_test=0 OR is_test IS NULL) AND created_at > NOW()-INTERVAL 30 DAY`, [id]);
    const [[cv]] = await pool.query(
      `SELECT COALESCE(SUM(type='click'),0) clicks, COALESCE(SUM(type='conversion'),0) convs FROM conv_log WHERE campaign_id=? AND created_at > NOW()-INTERVAL 30 DAY`, [id]);
    const labeledN = Number(lab.n) || 0;
    const LEARN_NEED = 100;
    const learning = {
      status: labeledN >= LEARN_NEED ? 'active' : 'learning',
      labeled_samples: labeledN, need_samples: LEARN_NEED,
      progress: Math.min(1, labeledN / LEARN_NEED),
      impressions_30d: Number(cnt.imps) || 0,
      clicks_30d: Number(cv.clicks) || 0, conversions_30d: Number(cv.convs) || 0,
      note: labeledN >= LEARN_NEED
        ? '已积累足够带标签样本，出价由历史表现接管（perf/goalMult 生效）'
        : '冷启动：先验出价为主，转化回传越多出价校准越快（本期 ' + labeledN + '/' + LEARN_NEED + ' 条带标签样本）',
    };
    // R1 目标展示量档：进度（当日计费胜出 vs 每日目标）；非该档位恒 null
    let impressions_progress = null;
    if (String(c.goal_type || '').toUpperCase() === 'IMPRESSIONS' && Number(c.target_impressions) > 0) {
      const [[ti]] = await pool.query(
        'SELECT COUNT(*) n FROM bid_win_log WHERE campaign_id=? AND COALESCE(billable,1)=1 AND (is_test=0 OR is_test IS NULL) AND created_at >= CURDATE()', [id]).catch(() => [[]]);
      impressions_progress = { today: Number(ti && ti.n) || 0, target: Number(c.target_impressions) };
    }
    res.json({
      ok: true, campaign_id: id,
      impressions_progress,
      config: {
        bid_strategy: c.bid_strategy || c.goal_type || 'CPM',
        target_cpm_micros: Number(c.target_cpm_micros) || 0,
        target_cpa_micros: Number(c.target_cpa_micros) || 0,
        target_roas: Number(c.target_roas) || 0,
        budget_micros: Number(c.budget_micros) || 0, daily_cap_micros: Number(c.daily_cap_micros) || 0,
        target_units: c.target_units || '', device_type: c.device_type || '',
      },
      coefficients: {
        perf_factor: perf, goal_multiplier: goalMult,
        pacing_bid_adjust: paceInfo ? paceInfo.bidAdjust : 1,
        note: '实际出价 = 目标出价 × 节奏系数 × (1 + 0.5×相关性) × 表现系数 × 目标系数 × 模型系数；CPM 目标封顶=目标出价，CPA/ROAS 封顶=2×',
      },
      last_auction: last,           // 最近一次真实胜出：引擎出价/各系数/pctr/pcvr/eCPM′/命中单元
      learning,
      delivery_factors: '/api/delivery/factors/' + id,   // D/C/UX 三因子明细（可解释）
    });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// ── 素材诊断（P2）：合规预检实时重跑 + 投放表现，素材库/审核台可常驻展示 ──
app.get('/api/creatives/:id/diagnosis', security.requireAuth('admin', 'advertiser'), async (req, res) => {
  const id = Number(req.params.id);
  try {
    const [[cr]] = await pool.query('SELECT * FROM creatives WHERE id=?', [id]);
    if (!cr) return res.status(404).json({ error: 'not found' });
    if (req.account.t === 'advertiser' && cr.advertiser !== req.account.s) return res.status(403).json({ error: '无权查看他人素材' });
    let compliance = { ok: true, score: null, issues: [], degraded: true };
    try {
      compliance = compliancePreflight.preflight({
        title: cr.title || '', html: cr.content || '', landing_url: cr.landing_url || '', app_category: '',
      });
    } catch (e) { compliance = { ok: true, score: null, issues: [{ code: 'ENGINE_ERROR', msg: e.message }], degraded: true }; }
    const [[stats]] = await pool.query(
      `SELECT COUNT(*) imps, COALESCE(SUM(type='click'),0) clicks, COALESCE(SUM(type='conversion'),0) convs
         FROM conv_log WHERE campaign_id IN (SELECT campaign_id FROM campaign_creative WHERE creative_id=?)`, [id]).catch(() => [[{ imps: 0, clicks: 0, convs: 0 }]]);
    res.json({
      ok: true, creative_id: id, creative_status: cr.creative_status,
      compliance: { ok: compliance.ok, score: compliance.score, threshold: compliance.threshold, issues: compliance.issues || [], degraded: !!compliance.degraded },
      delivery: { impressions: Number(stats.imps) || 0, clicks: Number(stats.clicks) || 0, conversions: Number(stats.convs) || 0 },
      hint: compliance.ok ? '素材通过合规预检' : '存在合规风险项：修改文案/落地页后重新提交',
    });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

app.post('/api/intent-match', security.requireAuth('admin', 'advertiser'), async (req, res) => {
  const ctx = req.body || {};
  // 数据隔离：广告主只看自己名下的计划。
  // 【安全修复】此前本接口完全匿名且 SELECT 全量在投计划（名称/预算/目标CPM/意图画像），
  // 任何人一次请求即可枚举所有广告主的商业数据。
  const isAdv = req.account.t === 'advertiser';
  const [rows] = await pool.query(
    isAdv ? 'SELECT * FROM adv_campaign WHERE status=1 AND advertiser=?' : 'SELECT * FROM adv_campaign WHERE status=1',
    isAdv ? [req.account.s] : []);
  const matches = [];
  for (const c of rows) {
    const rel = await llmRel(c, ctx);
    matches.push({
      id: c.id, name: c.name,
      intent_score: rel.score, source: rel.llm ? 'llm' : 'heuristic', reason: rel.reason,
      est_cpm_cny: Math.round(Math.min(c.target_cpm_micros, c.budget_micros) * (1 + 0.5 * rel.score) / 1e4) / 100,
    });
  }
  matches.sort((a, b) => b.intent_score - a.intent_score);
  res.json({ ctx, llm_enabled: llm.ENABLED, llm_hot_path: process.env.LLM_HOT_PATH === '1', matches,
    hint: matches.length ? undefined : (isAdv ? ('当前账户下没有「在投(status=1)」计划；建计划并审核通过后即可看到意图匹配结果（' + (llm.ENABLED ? 'LLM 已配置，热路径开启后自动激活' : 'LLM 未配置，走 LR 启发式') + '）') : '暂无在投计划') });
});

// LLM 抽取意图：单个 campaign 重抽（创建时也会自动抽）
app.post('/api/intent-extract/:id', security.requireAuth('admin','advertiser'), async (req, res) => {
  try {
    const id = +req.params.id;
    if (req.account.t === 'advertiser') {
      const [[c]] = await pool.query('SELECT id FROM adv_campaign WHERE id=? AND advertiser=?', [id, req.account.s]);
      if (!c) return res.status(403).json({ error: '无权操作他人计划' });
    }
    await enrichCampaign(id);
    const [[c]] = await pool.query('SELECT id,name,intent_tags,intent_profile FROM adv_campaign WHERE id=?', [id]);
    res.json({ ok: true, id: c.id, name: c.name, intent_tags: c.intent_tags, intent_profile: c.intent_profile ? JSON.parse(c.intent_profile) : null, llm_enabled: llm.ENABLED });
  } catch (e) { res.status(500).json({ error: e.message }); }
});
// LLM 抽取意图：批量重抽所有在投 campaign
app.post('/api/intent-extract', security.requireAdmin('enrich'), async (req, res) => {
  try {
    const [rows] = await pool.query('SELECT id FROM adv_campaign WHERE status=1');
    await Promise.all(rows.map(r => enrichCampaign(r.id)));
    res.json({ ok: true, enriched: rows.length, llm_enabled: llm.ENABLED });
  } catch (e) { res.status(500).json({ error: e.message }); }
});
// 并单：更新 campaign 意图标签（意图 Agent 自动撮合时调用）
// 广告主自助视图：只看自己作用域内的计划 + 聚合数据（对标 AppLovin 广告主后台）
// ── 广告主作用域解析（消除运营走查时的 401 / 空数据）──
// 广告主恒为自己；运营(admin)可用 ?advertiser= 指定任意广告主，
// 缺省回退到「最近建过计划的广告主」，避免 admin 以 scope='*' 查询（advertiser='*' 匹配不到任何行）
// 导致前端显示「加载失败 / 加载中…」。
app.get('/api/advertiser/me', security.requireAuth('admin', 'advertiser'), async (req, res) => {
  const adv = await resolveAdvScope(req);
  try {
    await ensureAdvCampaignPromoColumns();
    const [rows] = await pool.query('SELECT id,name,advertiser,budget_micros,status,review_status,country,app_category,target_cpm_micros,app_id,promotion_type,platform,landing_url,conversion_event,attribution_partner,creative_id,is_test, COALESCE((SELECT 1 FROM creatives cc WHERE cc.campaign_id=adv_campaign.id LIMIT 1),0) AS has_creative FROM adv_campaign WHERE advertiser=? AND COALESCE(deleted,0)=0', [adv]);
    // 概览聚合：对标 AppLovin 首屏 Performance 概览，补齐 clicks/conversions/CTR/ROAS（原先只有曝光/消耗/GMV）。
    // 2026-11-05 两处口径修复：
    // ① 扇出乘法 bug：旧写法 bid_win_log（一计划百行）与 conv 子查询（一计划一行）同层 JOIN，
    //    SUM(c.clicks/c.conversions/c.amount) 被胜出行数重复累加（实测 1 点击 × 44 次胜出 = 44 点击，
    //    生命周期 CVR 显示 ≈94% 直接击穿数据可信度）。
    // ② 测试隔离：排除 is_test=1（沙箱/走查）与已归档计划；is_test 落在子查询内部，
    //    不能写外层 WHERE（LEFT JOIN 语义下会把无曝光的活计划整行滤掉）。
    // 正确形态：两个子查询各自聚合到【计划粒度一行】，再在计划层 JOIN——无扇出。
    const [[agg]] = await pool.query(`
      SELECT COALESCE(SUM(b.imp),0) impressions,
             COALESCE(SUM(b.spent),0)/1e6 spent_cny,
             COALESCE(SUM(c.amount),0) gmv,
             COALESCE(SUM(c.clicks),0) clicks,
             COALESCE(SUM(c.conversions),0) conversions
      FROM adv_campaign a
      LEFT JOIN (
        SELECT campaign_id, COUNT(DISTINCT imp_id) imp, SUM(price_micros) spent
        FROM bid_win_log WHERE (is_test=0 OR is_test IS NULL) AND billable=1 GROUP BY campaign_id
      ) b ON b.campaign_id = a.id
      LEFT JOIN (
        SELECT campaign_id,
               SUM(type='click') AS clicks,
               SUM(type='conversion') AS conversions,
               SUM(CASE WHEN type='conversion' THEN amount ELSE 0 END) AS amount
        FROM conv_log GROUP BY campaign_id
      ) c ON c.campaign_id = a.id
      WHERE a.advertiser LIKE ? AND a.is_test=0`, [adv]);
    const [[prof]] = await pool.query('SELECT company,tax_id,app_category,target_cpm_cny,landing_url FROM advertiser_profile WHERE advertiser=?', [adv]).catch(() => [[]]);
    // 余额必须随 profile 一起回：growth-cards/delivery 的投放检查清单读 profile.balance_cny，
    // 此前只查 advertiser_profile（无余额列）→ 恒为 undefined → 永远显示"账户余额不足"。
    const [[bal]] = await pool.query('SELECT balance_micros FROM adv_balance WHERE advertiser=?', [adv]).catch(() => [[{ balance_micros: 0 }]]);
    const imp = Number(agg.impressions) || 0, spend = Number(agg.spent_cny) || 0, gmv = Number(agg.gmv) || 0;
    const clicks = Number(agg.clicks) || 0, conv = Number(agg.conversions) || 0;
    res.json({ advertiser: adv, profile: Object.assign({ balance_cny: ((bal && bal.balance_micros) || 0) / 1e6 }, prof || null), campaigns: rows.map(c => ({ ...c, budget_cny: c.budget_micros / 1e6 })),
      stats: { impressions: imp, spent_cny: spend, gmv, clicks, conversions: conv,
        ctr: imp ? +(clicks / imp * 100).toFixed(2) : 0,
        cpa_cny: conv ? +(spend / conv).toFixed(2) : 0,
        roas: spend ? +(gmv / spend).toFixed(4) : 0 } });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// 广告主自助结算/对账：按 campaign 拆分自己的消耗/GMV/转化（对标 AppLovin 广告主看报表，无需管理员令牌）
// 路由前缀 /api/advertiser/* 不在 ADMIN_PREFIXES 的 /api/reports 下，不会被管理员网关拦截 → 广告主可自助查询
app.get('/api/advertiser/settlement', security.requireAuth('admin', 'advertiser'), async (req, res) => {
  const adv = req.account.t === 'advertiser' ? req.account.s : String(req.query.advertiser || '').trim();
  if (!adv) return res.status(400).json({ error: 'advertiser required' });
  try {
    // 2026-11-05 修扇出乘法：bid_win_log 与 conv 子查询同层 JOIN 时 SUM(cv.*) 被胜出行数放大，
    // 与 /api/advertiser/me 同款 bug。改为两个子查询各自聚到计划粒度再 JOIN。
    const [rows] = await pool.query(`SELECT c.id,c.name,c.status,c.budget_micros,c.target_cpm_micros,
      COALESCE(b.spent,0)/1e6 spent_cny,
      COALESCE(cv.amount,0) gmv,
      COALESCE(b.imp,0) impressions,
      COALESCE(cv.clicks,0) clicks,
      COALESCE(cv.conversions,0) conversions
      FROM adv_campaign c
      LEFT JOIN (SELECT campaign_id, COUNT(DISTINCT imp_id) imp, SUM(price_micros) spent FROM bid_win_log WHERE (is_test=0 OR is_test IS NULL) AND billable=1 GROUP BY campaign_id) b ON b.campaign_id=c.id
      LEFT JOIN (SELECT campaign_id, SUM(type='click') clicks, SUM(type='conversion') conversions, SUM(CASE WHEN type='conversion' THEN amount ELSE 0 END) amount FROM conv_log GROUP BY campaign_id) cv ON cv.campaign_id=c.id
      WHERE c.advertiser=? AND c.is_test=0 AND COALESCE(c.deleted,0)=0 ORDER BY c.id DESC`, [adv]);
    let totalSpent = 0, totalGmv = 0;
    const list = rows.map(function (c) {
      const s = Number(c.spent_cny) || 0, g = Number(c.gmv) || 0; totalSpent += s; totalGmv += g;
      const conv = Number(c.conversions) || 0;
      return { id: c.id, name: c.name, status: c.status, budget_cny: Number(c.budget_micros) / 1e6, target_cpm_cny: Number(c.target_cpm_micros) / 1e6,
        impressions: Number(c.impressions) || 0, spent_cny: s, gmv: g, clicks: Number(c.clicks) || 0, conversions: conv,
        cpa_cny: conv ? +(s / conv).toFixed(4) : 0, roas: s ? +(g / s).toFixed(4) : 0 };
    });
    res.json({ advertiser: adv, total_spent_cny: totalSpent, total_gmv: totalGmv, campaigns: list,
      note: '广告主自助对账：以上为你的计划消耗/GMV，与媒体侧结算相互独立；争议以服务端账本为准。' });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// ── 广告主资料补全（对标 AppLovin/Mintegral：开户后在 Settings 页按需补全，不阻塞建计划）──
// GET /api/advertiser/profile → 返回当前广告主资料
app.get('/api/advertiser/profile', security.requireAuth('admin', 'advertiser'), async (req, res) => {
  const adv = req.account.s;
  try {
    const [[prof]] = await pool.query('SELECT * FROM advertiser_profile WHERE advertiser=?', [adv]);
    res.json(prof || { advertiser: adv, company: '', tax_id: '', app_category: '', target_cpm_cny: 6, landing_url: '',
      goal: '', privacy_policy_url: '', dpa_url: '', alert_over_budget: 1, alert_anomaly: 1, alert_email: '' });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// PUT /api/advertiser/profile → 更新广告主资料（公司名、税号、品类、目标CPM、落地页、网站、联系方式）
app.put('/api/advertiser/profile', security.requireAuth('admin', 'advertiser'), async (req, res) => {
  const adv = await resolveAdvScope(req);
  const b = req.body || {};
  try {
    // 只更新"本次传了"的字段：未传的合规字段保持原值，避免被默认值覆盖
    const put2 = [], v2 = [];
    const setF = function (col, val) { if (val !== undefined && val !== null) { put2.push(col + '=?'); v2.push(val); } };
    setF('company', b.company != null ? String(b.company) : null);
    setF('tax_id', b.tax_id != null ? String(b.tax_id) : null);
    setF('app_category', b.app_category != null ? String(b.app_category) : null);
    setF('target_cpm_cny', b.target_cpm_cny != null ? (Number(b.target_cpm_cny) || 6) : null);
    setF('landing_url', b.landing_url != null ? String(b.landing_url) : null);
    // 开户目标（投放目标 install/purchase/retention/brand）属账户资料；
    // 合规字段（privacy_policy_url / dpa_url / terms_url / coppa_mode / alert_*）已统一收敛到
    // /api/advertiser/compliance 单一入口，此处不再重复接收，避免"同一字段两条写入路径"。
    setF('goal', b.goal != null ? String(b.goal) : null);
    if (put2.length) {
      const cols = put2.map(function (s) { return s.split('=')[0]; });
      const insCols = ['advertiser'].concat(cols).concat(['updated_at']);
      const insVals = [adv].concat(v2).concat([Date.now()]);
      // ON DUPLICATE KEY UPDATE 必须用 VALUES(col) 而不是 '?'：
      // 用 '?' 会额外需要一组绑定值（此处只提供了 INSERT 的值）→ 报 SQL 绑定错误。
      const upd = cols.map(function (c) { return c + '=VALUES(' + c + ')'; }).concat(['updated_at=VALUES(updated_at)']);
      await pool.query('INSERT INTO advertiser_profile (' + insCols.join(',') + ') VALUES (' +
        insCols.map(function () { return '?'; }).join(',') + ') ON DUPLICATE KEY UPDATE ' + upd.join(','), insVals);
    }
    res.json({ ok: true, message: '资料已更新' });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// ── 计划域其余端点（2026-11-01 从 server.js 并入）──────────────────────────
// 此前 POST /api/campaign、GET /api/campaigns、PUT /api/campaign/:id 在本文件，
// 而审核流转（approve/reject/resubmit）、素材绑定、审核队列、两个 410 迁移桩却内联在
// server.js —— 同一资源被切成两处，改一处容易漏另一处。现在计划域进一个文件。
//
// ⚠ assertCampaignOwner 由 ctx 注入：它是跨端点共用的归属校验（routes_pacing 也用），
//   必须留在 server.js 单一实现，复制一份会让两处口径漂移。

// 意图标签 PUT /api/campaign/:id/tags 已下线（2026-10-27 孤儿分诊）：
// campaigns.html 计划创建/编辑直接写 intent_tags 字段，本端点是第二份写入口。410 桩带迁移指引。
app.put('/api/campaign/:id/tags', (req, res) => {
  res.status(410).json({
    ok: false, error: 'CAMPAIGN_TAGS_REMOVED',
    message: '意图标签统一走计划编辑 PUT /api/campaign/:id 的 intent_tags 字段（campaigns.html 编辑弹窗）。',
    see: ['/api/campaign/:id'],
  });
});
// 素材审核通过（只有通过 approved 的素材才参拍）
app.put('/api/campaign/:id/approve', security.requireAuth('admin', 'advertiser'), async (req, res) => {
  try {
    const id = +req.params.id;
    const [[c]] = await pool.query('SELECT id,advertiser,review_status FROM adv_campaign WHERE id=?', [id]);
    if (!c) return res.status(404).json({ error: 'campaign not found' });
    // 广告主仅可审核通过【自己】的计划（素材库「创意自动化 Demo 计划」闭环）；跨租户 403
    if (req.account.t === 'advertiser' && c.advertiser !== req.account.s) return res.status(403).json({ error: '无权审核他人计划' });
    await pool.query("UPDATE adv_campaign SET review_status='approved', review_note='', reviewed_at=? WHERE id=?", [Date.now(), id]);
    res.json({ ok: true, review_status: 'approved' });
  } catch (e) { res.status(500).json({ error: e.message }); }
});
// ④ 审核驳回（必须填原因）：与 approve 组成完整流转 pending → approved / rejected，
// 广告主能在后台看到驳回原因并据此修改，而不是"一直 pending 不知道为什么"
app.put('/api/campaign/:id/reject', security.requireAdmin('reject'), async (req, res) => {
  const note = String((req.body && req.body.note) || '').trim();
  if (!note) return res.status(400).json({ error: '驳回必须填写原因（广告主据此修改后重提）' });
  try {
    await pool.query("UPDATE adv_campaign SET review_status='rejected', review_note=?, reviewed_at=? WHERE id=?", [note.slice(0, 255), Date.now(), +req.params.id]);
    res.json({ ok: true, review_status: 'rejected' });
  } catch (e) { res.status(500).json({ error: e.message }); }
});
// 广告主驳回后「重提审核」：清零驳回原因并回到 pending（与编辑自动送审等价，独立入口便于 UI 一键操作）
app.put('/api/campaign/:id/resubmit', security.requireAuth('admin', 'advertiser'), async (req, res) => {
  const id = +req.params.id;
  try {
    const [[c]] = await pool.query('SELECT id,advertiser,review_status FROM adv_campaign WHERE id=?', [id]);
    if (!c) return res.status(404).json({ error: 'campaign not found' });
    if (req.account.t === 'advertiser' && c.advertiser !== req.account.s) return res.status(403).json({ error: '无权操作他人计划' });
    await pool.query("UPDATE adv_campaign SET review_status='pending', review_note='', reviewed_at=0, submitted_at=? WHERE id=?", [Date.now(), id]);
    res.json({ ok: true, review_status: 'pending' });
  } catch (e) { res.status(500).json({ error: e.message }); }
});
// 频控读写 GET/POST /api/campaign/:id/freqcap 已下线（2026-10-27 孤儿分诊）：
// 页面统一走 /api/pacing/:cid（读）与计划编辑的 freq_cap 字段（写）。410 桩带迁移指引。
// 数据结构与判定逻辑在 pacing.js（campaign_delivery.freq_cap + gate/freqAllow）。
const freqcapGone = (req, res) => {
  res.status(410).json({
    ok: false, error: 'CAMPAIGN_FREQCAP_REMOVED',
    message: '频控统一走 /api/pacing/:cid（读）与计划编辑 PUT /api/campaign/:id 的 freq_cap 字段（写）。',
    see: ['/api/pacing/:cid', '/api/campaign/:id'],
  });
};
app.get('/api/campaign/:id/freqcap', freqcapGone);
app.post('/api/campaign/:id/freqcap', freqcapGone);

// ===== 多素材 A/B 管理（单计划 → 多素材，Thompson 自动优选 + 疲劳度）=====
// GET  返回该计划挂着的素材 + 实时疲劳度（供广告主看"哪条素材开始疲劳"）
app.get('/api/campaign/:id/creatives', security.requireAuth('admin', 'advertiser'), async (req, res) => {
  const cid = +req.params.id;
  const own = await assertCampaignOwner(req, cid);
  if (!own.ok) return res.status(own.code).json({ error: own.msg });
  // 直接查库（不走 creativeAb.variants 的 30s 缓存），保证看板看到的曝光/点击/疲劳度是最新值。
  // 多对多：关联表优先，无记录回退 creatives.campaign_id（与 pickCreative 同一口径）。
  let _raw = [];
  try {
    const [r] = await pool.query("SELECT c.id,c.title,c.format,COALESCE(c.impressions,0) impressions,COALESCE(c.clicks,0) clicks,COALESCE(c.conversions,0) conversions FROM campaign_creative cc JOIN creatives c ON c.id=cc.creative_id WHERE cc.campaign_id=? AND c.creative_status='approved' ORDER BY c.id DESC", [cid]);
    _raw = r || [];
  } catch (e) { _raw = []; }
  if (!_raw.length) {
    const [r2] = await pool.query("SELECT id,title,format,COALESCE(impressions,0) impressions,COALESCE(clicks,0) clicks,COALESCE(conversions,0) conversions FROM creatives WHERE campaign_id=? AND creative_status='approved'", [cid]).catch(() => [[]]);
    _raw = r2 || [];
  }
  const rowsRaw = _raw;
  const rows = creativeAb.computeFatigue(rowsRaw || []);
  res.json({ campaign_id: cid, creatives: rows.map(v => ({ id: v.id, title: v.title, format: v.format, impressions: v.impressions, clicks: v.clicks, conversions: v.conversions, ctr: v.ctr, fatigue: v.fatigue })) });
});
// POST 批量挂/换素材：解绑旧集合、挂新集合；挂多个即进入 A/B 模式（解除单素材锁定）
app.post('/api/campaign/:id/creatives', security.requireAuth('admin', 'advertiser'), async (req, res) => {
  const cid = +req.params.id;
  const own = await assertCampaignOwner(req, cid);
  if (!own.ok) return res.status(own.code).json({ error: own.msg });
  const ids = Array.isArray((req.body || {}).creative_ids) ? req.body.creative_ids.map(Number).filter(x => x > 0) : null;
  if (ids === null) return res.status(400).json({ error: 'creative_ids 数组必填（空数组=解绑全部）' });
  // 只允许挂属于自己的素材
  const [mine] = await pool.query('SELECT id FROM creatives WHERE id IN (?) AND advertiser=?', [ids, own.c.advertiser]);
  const okIds = mine.map(m => m.id);
  // 多对多（一支素材可被多条计划引用）：关联表是唯一真源
  await pool.query('DELETE FROM campaign_creative WHERE campaign_id=?', [cid]).catch(() => {});
  for (const one of okIds) {
    await pool.query('INSERT IGNORE INTO campaign_creative (campaign_id,creative_id,advertiser) VALUES (?,?,?)', [cid, one, own.c.advertiser]).catch(() => {});
  }
  // 旧列 creatives.campaign_id 只作兼容（未改造的脚本/查询仍读它）：多对多下它只能反映首支，
  // 投放以关联表为准，不影响结果；保留写入是为了不让两处说法互相矛盾。
  await pool.query('UPDATE creatives SET campaign_id=0 WHERE campaign_id=?', [cid]);
  if (okIds[0]) await pool.query('UPDATE creatives SET campaign_id=? WHERE id=?', [cid, okIds[0]]);
  if (okIds.length !== 1) await pool.query('UPDATE adv_campaign SET creative_id=0 WHERE id=?', [cid]); // 多素材→A/B 模式
  creativeAb.bust(cid);
  await security.logAudit(req, 'campaign:creatives', 'campaign#' + cid, JSON.stringify(okIds));
  // 【自动审核】补齐"开户后投不出去"的断点：素材已绑定且为已通过状态时，低风险计划自动放行，
  // 审核人力集中到高风险 / 需人工复核的场景。判定与放行全程留审计，规则可随时收紧。
  let autoReview = null;
  try {
    // ① 绑定即过规则引擎（2026-10-25 补齐）：此前只自动放行【计划】，素材 creative_status
    //    仍卡 pending（pickCreative 只取 approved）→ "计划已过审却 0 曝光"，运营还得去审核台
    //    再点一轮。绑定后对 pending/draft 素材立刻跑 autoReviewCreative：auto_approve 规则→过；
    //    auto_reject→驳回带原因；flag/无命中→留人工（审核台待办计数可见，不静默）。
    //    routes_creative_review 在 server.js 里挂载较晚，这里按需 require，不与挂载顺序耦合。
    const creativeMod = require('./routes_creative_review');
    const crAuto = { approved: 0, rejected: 0, pending: 0 };
    for (const one of okIds) {
      const [[st]] = await pool.query("SELECT creative_status FROM creatives WHERE id=?", [one]).catch(() => [[]]);
      if (!st || !['pending', 'draft'].includes(String(st.creative_status))) continue;
      await creativeMod.autoReviewCreative(one).catch(() => {});
      const [[st2]] = await pool.query("SELECT creative_status FROM creatives WHERE id=?", [one]).catch(() => [[]]);
      const s2 = String((st2 && st2.creative_status) || 'pending');
      if (s2 === 'approved') crAuto.approved++;
      else if (s2 === 'rejected') crAuto.rejected++;
      else crAuto.pending++;
    }
    // ② 计划自动放行条件收紧为"至少一支素材已可投"（approved>0），避免计划过了、素材全
    //    pending 的空转组合；素材留人工时响应 needs_manual，前端提示去审核台。
    if (okIds.length > 0 && crAuto.approved > 0 && own.c && String(own.c.review_status) === 'pending') {
      await pool.query("UPDATE adv_campaign SET review_status='approved', review_note='自动审核通过（素材已就绪）' WHERE id=?", [cid]);
      autoReview = 'approved';
      await security.logAudit(req, 'campaign:auto_approve', 'campaign#' + cid, 'creatives=' + okIds.length);
    } else if (crAuto.pending > 0) {
      autoReview = 'needs_manual';
    }
    await security.logAudit(req, 'campaign:creatives_autoreview', 'campaign#' + cid, 'auto=' + JSON.stringify(crAuto)).catch(() => {});
  } catch (e) { /* 自动审核失败不影响绑定结果 */ }
  res.json({ ok: true, campaign_id: cid, attached: okIds, ab_mode: okIds.length !== 1, auto_review: autoReview });
});

// 审核队列（按状态拉待审/已驳回计划）——审核台 review.html 消费
app.get('/api/campaigns/review', security.requireAuth('admin'), async (req, res) => {
  try {
    const st = String(req.query.status || 'pending');
    const [rows] = await pool.query('SELECT id,name,advertiser,app_category,landing_url,target_cpm_micros,review_status,review_note FROM adv_campaign WHERE review_status=? ORDER BY id DESC LIMIT 100', [st]);
    res.json(rows);
  } catch (e) { res.status(500).json({ error: e.message }); }
});

app.get('/api/advertiser/performance', security.requireAuth('admin', 'advertiser'), async (req, res) => {
  const adv = await resolveAdvScope(req);
  if (!adv) return res.status(400).json({ error: 'advertiser 必填（当前无任何广告主计划）' });
  // 支持多维交叉下钻：?dims=geo,os,creative（也兼容旧的单 ?dim=geo）
  // 需求 v1 · C1：此前非法维度被 filter 静默丢掉，调用方拿到 200 + 一份"creative 维度"
  // 的数据却以为是 ad_unit，报表会直接读错。现在：
  //   ① 非法维度一律回显到 unsupported_dims（默认不 400，避免存量页面因为多传一个维度就白屏）；
  //   ② 加 ?strict=1 时严格 400 —— 对外 API / 新页面用严格模式，存量页面行为不变。
  const rawDimList = String(req.query.dims || req.query.dim || 'creative').split(',').map(s => s.trim()).filter(Boolean);
  const unsupportedDims = rawDimList.filter(s => !PERF_DIMS[s]);
  const strictDim = req.query.strict === '1' || req.query.strict === 'true';
  if (unsupportedDims.length && strictDim) {
    return res.status(400).json({ error: 'UNSUPPORTED_DIM', unsupported: unsupportedDims, supported: Object.keys(PERF_DIMS) });
  }
  const rawDims = rawDimList.filter(s => PERF_DIMS[s]);
  const dims = rawDims.length ? rawDims : ['creative'];
  const days = Math.min(90, Math.max(1, Number(req.query.days) || 7));
  // 日期对比（2026-11-05 对标 AppLovin date compare）：?offset_days=N 把整个窗口前移——
  // 窗口 = (now-offset-days, now-offset]。前端"环比上一周期"勾选后带 offset_days=days 拉上期再并排算 Δ。
  const offset = Math.min(180, Math.max(0, Number(req.query.offset_days) || 0));
  // 计划级下钻：?campaign_id=N 只看该计划（广告主从计划列表「报表」直达）
  const cid = Math.max(0, Number(req.query.campaign_id) || 0);
  // 时区：?tz=Asia/Shanghai → 时段/日期维度按广告主当地时间切分（否则看到的是服务端 UTC 的时段）
  const tzOff = tzOffsetSql(req.query.tz);
  try {
    const exprs = dims.map(k => {
      if (!tzOff) return perfDimExpr(PERF_DIMS[k]);
      if (k === 'hour') return `HOUR(CONVERT_TZ(w.created_at,'+00:00','${tzOff}'))`;
      if (k === 'day') return `DATE(CONVERT_TZ(w.created_at,'+00:00','${tzOff}'))`;
      return perfDimExpr(PERF_DIMS[k]);
    });
    const selExprs = exprs.map((e, i) => `${e} AS dk${i}`).join(',');
    // 曝光与消耗来自 bid_win_log；点击/转化/GMV 来自 conv_log（按 imp_id 关联到曝光，保证口径一致）
    const [rows] = await pool.query(`
      SELECT ${selExprs},
             -- 2026-11-20 口径对齐：改 DISTINCT imp_id（与 /overview 同语义；防 DUPLICATE_AUCTION
             -- 行把同一曝光计两次——#25 曾出现胜出 50 / 账本 52 的重复拍卖行）。
             COUNT(DISTINCT w.imp_id) AS impressions,
             -- 真人曝光占比（2026-11-01）：traffic_class 由反作弊门禁随胜出行落库（human/suspect/bot/unknown），
             -- 历史行/未跑门禁的行为 unknown 不计入分子——宁缺勿错，不拿"未判定"冒充真人。
             COALESCE(SUM(w.traffic_class='human'),0) AS human_impressions,
             COALESCE(SUM(w.price_micros),0) AS spend_micros,
             COALESCE(SUM(c.clicks),0) AS clicks,
             COALESCE(SUM(c.conversions),0) AS conversions,
             COALESCE(SUM(c.gmv_micros),0) AS gmv_micros
      FROM bid_win_log w FORCE INDEX (idx_cover_wins)      JOIN adv_campaign a ON a.id = w.campaign_id
      LEFT JOIN (
        SELECT imp_id,
               SUM(type='click') AS clicks,
               SUM(type='conversion') AS conversions,
               -- conv_log.amount 口径是【元】，×1e6 对齐 price_micros（与 insights.agg 同步修复，勿回退）
               SUM(CASE WHEN type='conversion' THEN amount*1000000 ELSE 0 END) AS gmv_micros
        FROM conv_log GROUP BY imp_id
      ) c ON c.imp_id = w.imp_id
      WHERE a.advertiser = ? AND w.billable=1
        -- 2026-11-20 口径对齐：补 is_test=0（此前缺，测试计划曝光会混进"生产"报表；
        -- overview/trend/campaign-metrics 均有此过滤，本端点是全文件唯一漏网）。
        AND w.is_test=0
        -- 2026-11-20 窗口语义统一：滚动 NOW() 窗口改"最近 N 个自然日（含今天，截至当前）"，
        -- 与 /overview、/trend 同窗口（否则 KPI 与逐日合计/报表合计永远差窗口首日的行）。
        -- 环比（offset_days）语义保持：上期=整体再前移 offset 个自然日，截止上期 00:00。
        -- days/offset 均为服务端 Math.min/max 钳制后的整数，可安全内插。
        AND w.created_at >= CURDATE() - INTERVAL ${days - 1 + offset} DAY
        AND w.created_at < CURDATE() - INTERVAL ${offset - 1} DAY
        AND w.created_at <= NOW()${cid ? ' AND w.campaign_id = ?' : ''}
        -- 2026-11-01 去污：impressions 分母同步排除 unknown（历史未分类行）与 internal（本机/内网走查），
        -- 否则真人占比被历史行稀释、被走查流量稀释——宁少勿错，与 GATE 口径一致。
        AND w.traffic_class NOT IN ('unknown','internal')
      GROUP BY ${exprs.join(',')}
      ORDER BY impressions DESC
      LIMIT 500`, cid ? [adv, cid] : [adv]);
    // 素材维度：附上标题/形态/实时疲劳度（创意级 A/B 与疲劳度的可视化）
    const creativeIdx = dims.indexOf('creative');
    let creativeMeta = {};
    if (creativeIdx >= 0) {
      try {
        // 需求 v1 · C2：补 width/height，报表可直接给出素材尺寸（排查"图被拉伸/位子太小"时不用再去素材库翻）
        const [crs] = await pool.query("SELECT id,title,format,width,height,COALESCE(impressions,0) impressions,COALESCE(clicks,0) clicks,COALESCE(conversions,0) conversions FROM creatives WHERE advertiser=?", [adv]);
        creativeMeta = {}; creativeAb.computeFatigue(crs || []).forEach(v => { creativeMeta[v.id] = v; });
      } catch (e) {}
    }
    const items = rows.map(r => {
      const imp = Number(r.impressions) || 0;
      const spend = Number(r.spend_micros) || 0;
      const clicks = Number(r.clicks) || 0;
      const conv = Number(r.conversions) || 0;
      const gmv = Number(r.gmv_micros) || 0;
      const keys = dims.map((_, i) => (r['dk' + i] == null || r['dk' + i] === '') ? '(未知)' : String(r['dk' + i]));
      const o = {
        key: keys.join(' / '), dims: Object.fromEntries(dims.map((k, i) => [k, keys[i]])),
        impressions: imp,
        // 需求 v1 · C2：wins 与 impressions 同源（bid_win_log 一行 = 一次胜出曝光），
        // 显式带出是因为报表里"曝光"与"胜出"常被当成两件事，口径必须写在接口上。
        wins: imp,
        // 真人曝光占比：机器流量过半时代广告主最关心的"我买到的是不是真实人类的注意力"。
        // 只报占比不暴露判定细节（讲所得不讲机制）；unknown 不进分子。
        human_impressions: Number(r.human_impressions) || 0,
        human_share: imp ? +((Number(r.human_impressions) || 0) / imp * 100).toFixed(2) : 0,
        spend_cny: +(spend / 1e6).toFixed(4),
        clicks, conversions: conv,
        gmv_cny: +(gmv / 1e6).toFixed(4),
        cpm_cny: imp ? +(spend / 1e6 / (imp / 1000)).toFixed(4) : 0,
        ctr: imp ? +(clicks / imp * 100).toFixed(3) : 0,
        cpc_cny: clicks ? +(spend / 1e6 / clicks).toFixed(4) : 0,
        cpa_cny: conv ? +(spend / 1e6 / conv).toFixed(4) : 0,
        cvr: imp ? +(conv / imp * 100).toFixed(3) : 0,
        roas: spend ? +(gmv / spend).toFixed(4) : 0,
      };
      if (creativeIdx >= 0) {
        const meta = creativeMeta[Number(r['dk' + creativeIdx])];
        if (meta) {
          o.creative_title = meta.title; o.creative_format = meta.format;
          o.fatigue = meta.fatigue; o.creative_ctr = meta.ctr;
          // 需求 v1 · C2：素材尺寸。宽高都缺时给 null，不拿 '0×0' 冒充"已知"。
          const w = Number(meta.width) || 0, h = Number(meta.height) || 0;
          o.creative_size = (w > 0 && h > 0) ? (w + '×' + h) : null;
        }
      }
      return o;
    });
    const sum = items.reduce((s, x) => ({
      impressions: s.impressions + x.impressions, wins: (s.wins || 0) + (Number(x.wins) || 0),
      human_impressions: (s.human_impressions || 0) + (x.human_impressions || 0),
      spend_cny: +(s.spend_cny + x.spend_cny).toFixed(4),
      clicks: s.clicks + x.clicks, conversions: s.conversions + x.conversions, gmv_cny: +(s.gmv_cny + x.gmv_cny).toFixed(4),
    }), { impressions: 0, wins: 0, human_impressions: 0, spend_cny: 0, clicks: 0, conversions: 0, gmv_cny: 0 });
    // 汇总行的真人占比按总量重算（各组分占比的加权平均 ≠ 总占比）
    sum.human_share = sum.impressions ? +(sum.human_impressions / sum.impressions * 100).toFixed(2) : 0;
    // 频次分析：同一设备在窗口内被曝光 N 次的分布（证明边际效果递减，指导频控设置）。
    // 2026-11-19 修复：旧写法按 w.imp_id 分组，而 bid_win_log.imp_id 全表唯一（一行 = 一次曝光），
    // 于是每个分组恒为 1 → 频次分布永远是「1 次: 全部用户」，这个指标实际上从未工作过。
    // 真正的频次是「设备维度」的曝光次数（与 /api/analytics/reach 同口径）；
    // 空 device_id 是未拿到标识的曝光，不能聚成一个"超级用户"，直接排除。
    const [freq] = await pool.query(`
      SELECT cnt AS freq, COUNT(*) AS users FROM (
        SELECT COUNT(*) AS cnt FROM bid_win_log w JOIN adv_campaign a ON a.id=w.campaign_id
        WHERE a.advertiser LIKE ? AND w.created_at > NOW() - INTERVAL ? DAY
          AND w.billable=1 AND (w.is_test=0 OR w.is_test IS NULL) AND w.device_id<>''
        GROUP BY w.device_id
      ) t GROUP BY cnt ORDER BY cnt LIMIT 20`, [adv, days]).catch(() => [[]]);
    // CSV 导出（对标 AppLovin：任意维度报表可下载）。加 UTF-8 BOM 保证 Excel 打开中文不乱码。
    if (String(req.query.format || '').toLowerCase() === 'csv') {
      const head = [...dims.map(k => PERF_DIMS[k].label), '曝光', '真人曝光占比(%)', '点击', '转化', '花费(CNY)', 'CTR(%)', 'CVR(%)', 'CPC', 'CPA', 'CPM', 'ROAS'];
      const esc = v => '"' + String(v == null ? '' : v).replace(/"/g, '""') + '"';
      const lines = [head.join(',')];
      for (const x of items) {
        lines.push([...dims.map(k => x.dims[k]), x.impressions, x.human_share, x.clicks, x.conversions, x.spend_cny, x.ctr, x.cvr, x.cpc_cny, x.cpa_cny, x.cpm_cny, x.roas].map(esc).join(','));
      }
      res.setHeader('Content-Type', 'text/csv; charset=utf-8');
      // ⚠ Content-Disposition 的 filename 只能是 ASCII：广告主名常是中文，
      // 直接拼进去会抛 "Invalid character in header content" → 导出按钮 500（实测 免费产品自营）。
      // 处理：filename 用 ASCII 化名，filename* 用 RFC 5987 的 UTF-8 形式保留原名。
      const fname = 'perf_' + String(adv).replace(/[^\x20-\x7E]/g, '').replace(/["\\]/g, '').trim() + '_' + dims.join('-') + '_' + days + 'd.csv';
      const fnameUtf8 = encodeURIComponent('perf_' + adv + '_' + dims.join('-') + '_' + days + 'd.csv');
      res.setHeader('Content-Disposition', `attachment; filename="${fname}"; filename*=UTF-8''${fnameUtf8}`);
      return res.send('\uFEFF' + lines.join('\n'));
    }
    // 数据时效（与 /api/advertiser/overview 同口径）：竞价/账务日志按批异步落库，最长延迟约 60s。
    // 此前只有 overview 带 data_as_of、报表主接口不带 → 广告主对着报表问"刚投的钱怎么没动静"，
    // 页面上也只能靠一句静态文案解释，不随数据刷新。现在由服务端给出时间戳，前端直接显示。
    // internal 消耗透出（2026-11-03 真实运营轮）：验证脚本/内网走查流量（traffic_class='internal'）
    // 同样计费扣款，但被主口径排除（2026-11-01 去污）→ 广告主看到"余额在掉、报表没有"。
    // 单独透出不混入主口径——消耗结构透明与口径纯净两头都要。真实案例：2026-11-03 验证脚本
    // 四波消耗各家 REAL 计划 ≈¥3.97（#214 承担 ¥1.54），广告主报表此前完全不可见。
    let internal_spend = { wins: 0, spend_cny: 0, by_campaign: [] };
    try {
      const [irows] = await pool.query(
        `SELECT w.campaign_id, COUNT(*) wins, COALESCE(SUM(w.price_micros),0) micros
         FROM bid_win_log w JOIN adv_campaign a ON a.id = w.campaign_id
         WHERE a.advertiser = ? AND w.created_at >= CURDATE() - INTERVAL ? DAY AND w.created_at <= NOW() AND w.billable=1
           AND (w.is_test=0 OR w.is_test IS NULL)
           AND w.traffic_class = 'internal'
         GROUP BY w.campaign_id ORDER BY micros DESC LIMIT 50`, [adv, days - 1]);
      internal_spend.by_campaign = (irows || []).map(r => ({
        campaign_id: r.campaign_id, wins: Number(r.wins) || 0, spend_cny: +((Number(r.micros) || 0) / 1e6).toFixed(4),
      }));
      internal_spend.wins = internal_spend.by_campaign.reduce((s, r) => s + r.wins, 0);
      internal_spend.spend_cny = +internal_spend.by_campaign.reduce((s, r) => s + r.spend_cny, 0).toFixed(4);
    } catch (e) {}
    res.json({ advertiser: adv, dim: dims[0], dims, dim_label: dims.map(k => PERF_DIMS[k].label).join('×'), days,
      window: { days, offset_days: offset },
      unsupported_dims: unsupportedDims, supported_dims: Object.keys(PERF_DIMS),
      tz: tzOff ? String(req.query.tz) : '', campaign_id: cid, total: sum, items,
      internal_spend,
      data_as_of: new Date().toISOString(),
      data_latency_note: '实时累计口径；竞价/账务日志批量落库，最长延迟约 60 秒。转化回传窗口与去重见 /compliance.html。',
      frequency: Array.isArray(freq) ? freq.map(f => ({ freq: Number(f.freq), users: Number(f.users) })) : [] });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// ── 保存报表（2026-11-05 对标 AppLovin Saved Reports：当前视图一键存/取，跨会话复用）──
// 存的是【视图参数】不是数据快照：dims/days/compare/tz —— 取回时按当下数据重新拉取，
// 不存在"报表过期"问题。同名保存=覆盖（upsert），删除校验归属。
let _srTableReady = false;
async function ensureSavedReportTable() {
  if (_srTableReady) return;
  await pool.query(`CREATE TABLE IF NOT EXISTS adv_saved_report (
    id BIGINT AUTO_INCREMENT PRIMARY KEY,
    advertiser VARCHAR(128) NOT NULL,
    name VARCHAR(80) NOT NULL,
    params_json TEXT,
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    UNIQUE KEY uk_adv_name (advertiser, name))`);
  _srTableReady = true;
}
app.get('/api/advertiser/saved-reports', security.requireAuth('admin', 'advertiser'), async (req, res) => {
  const adv = await resolveAdvScope(req);
  if (!adv) return res.status(400).json({ error: 'advertiser 必填' });
  try {
    await ensureSavedReportTable();
    const [rows] = await pool.query('SELECT id,name,params_json,created_at FROM adv_saved_report WHERE advertiser=? ORDER BY id DESC LIMIT 50', [adv]);
    res.json({ ok: true, items: (rows || []).map(r => {
      let p = {};
      try { p = JSON.parse(r.params_json || '{}'); } catch (e) {}
      return { id: r.id, name: r.name, params: p, created_at: r.created_at };
    }) });
  } catch (e) { res.status(500).json({ error: e.message }); }
});
app.post('/api/advertiser/saved-reports', security.requireAuth('admin', 'advertiser'), async (req, res) => {
  const adv = await resolveAdvScope(req);
  if (!adv) return res.status(400).json({ error: 'advertiser 必填' });
  const b = req.body || {};
  const name = String(b.name || '').trim().slice(0, 80);
  if (!name) return res.status(400).json({ error: '报表名必填' });
  const params = { dims: Array.isArray(b.dims) ? b.dims.slice(0, 3) : [], days: Number(b.days) || 7,
    compare: !!b.compare, tz: String(b.tz || '') };
  try {
    await ensureSavedReportTable();
    await pool.query(
      'INSERT INTO adv_saved_report (advertiser,name,params_json) VALUES (?,?,?) ' +
      'ON DUPLICATE KEY UPDATE params_json=VALUES(params_json)',
      [adv, name, JSON.stringify(params)]);
    res.json({ ok: true, name, params, note: '同名保存=覆盖；存的是视图参数，取回时按当下数据重拉。' });
  } catch (e) { res.status(500).json({ error: e.message }); }
});
app.delete('/api/advertiser/saved-reports', security.requireAuth('admin', 'advertiser'), async (req, res) => {
  const adv = await resolveAdvScope(req);
  if (!adv) return res.status(400).json({ error: 'advertiser 必填' });
  const id = Number((req.body && req.body.id) || req.query.id) || 0;
  if (!id) return res.status(400).json({ error: 'id 必填' });
  try {
    await ensureSavedReportTable();
    const [r] = await pool.query('DELETE FROM adv_saved_report WHERE id=? AND advertiser=?', [id, adv]);
    res.json({ ok: true, removed: r.affectedRows || 0 });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// ── 多触点归因（对标 AppLovin 概率/多触点归因，广告主自助）──
// 此前平台只有 last-touch 桩：100% 功劳给最后一次曝光，做心智的前链路媒体零功劳。
// 现把 attribution/multi_touch.js（6 种模型，含 data_driven Shapley + 浏览归因 VTA）通过
// 广告主自助接口暴露：广告主可切换模型看「同一转化，不同口径下各媒体的功劳分配」。
// 路由挂在 /api/advertiser/* 下，受 advertiser 作用域隔离，只能看自己的计划。
const MT_MODELS = Object.keys(attribution.multiTouch.MODELS);
app.get('/api/advertiser/attribution', security.requireAuth('admin', 'advertiser'), async (req, res) => {
  const adv = await resolveAdvScope(req);
  if (!adv) return res.status(400).json({ error: 'advertiser 必填（当前无任何广告主计划）' });
  const model = MT_MODELS.includes(String(req.query.model || '')) ? String(req.query.model) : 'time_decay';
  const cid = req.query.campaign_id ? Number(req.query.campaign_id) : null;
  const lookback = Math.min(90, Math.max(1, Number(req.query.days) || 30));
  try {
    const where = ['a.advertiser LIKE ?', "c.type IN ('install','purchase','conversion','click')"];
    const params = [adv];
    if (cid) { where.push('c.campaign_id=?'); params.push(cid); }
    // 取该广告主最近一条有转化的记录，构建其转化前的完整触点链
    const [[conv]] = await pool.query(
      `SELECT c.campaign_id, c.imp_id, c.created_at FROM conv_log c JOIN adv_campaign a ON a.id=c.campaign_id
       WHERE ${where.join(' AND ')} AND c.created_at > NOW() - INTERVAL ? DAY ORDER BY c.created_at DESC LIMIT 1`,
      [...params, lookback]).catch(() => [[]]);
    const result = {
      advertiser: adv, model, available_models: MT_MODELS,
      vta_factor: attribution.multiTouch.VTA_FACTOR,
      campaign_id: conv ? Number(conv.campaign_id) : null, conv_at: conv ? conv.created_at : null,
      journey_len: 0, touchpoints: [], rollup: [],
      // 6 种模型对比：让广告主一眼看出"换个口径结果差多少"——计量透明度的卖点
      comparison: {},
    };
    if (conv && conv.imp_id) {
      const journey = await attribution.journeyFor(pool, { impId: conv.imp_id, lookbackDays: lookback });
      const attr = attribution.multiTouch.attribute(journey, model, { vta: { enabled: true } });
      result.journey_len = journey.length;
      result.touchpoints = attr.touchpoints;
      result.rollup = attr.rollup;
      if (req.query.compare === '1') {
        const convTs = new Date(conv.created_at).getTime();
        result.comparison = attribution.multiTouch.compare(journey, { convTs, vta: { enabled: true } });
      }
    }
    res.json(result);
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// ── 广告主实时总览（对标 AppLovin 实时仪表盘）──
// 把分散在 /me / performance / payment 的指标聚合成「一个请求拿到投放概览」，
// 让广告主打开后台就能看到实时曝光/点击/转化/消耗/在投计划数，无需等管理员导出报表。
// 受 advertiser 作用域隔离：只能看自己的计划；admin 可带 ?advertiser= 查看任意广告主。
app.get('/api/advertiser/overview', security.requireAuth('admin', 'advertiser'), async (req, res) => {
  const self = await resolveAdvScope(req);
  const adv = (req.account && req.account.t === 'admin' && req.query.advertiser) ? String(req.query.advertiser) : self;
  if (!adv) return res.status(400).json({ error: 'advertiser 必填（当前账号无任何广告主计划）' });
  const days = Math.min(90, Math.max(1, Number(req.query.days) || 7));
  try {
    const [[agg]] = await pool.query(`
      SELECT COUNT(DISTINCT w.imp_id) impressions, COALESCE(SUM(w.price_micros),0) gross_micros,
             COALESCE(SUM(l.charge_micros),0) spend_micros
      FROM bid_win_log w
      -- 2026-11-20 口径对齐两件套：
      -- ① traffic_class NOT IN ('unknown','internal')：internal（内网走查/验证流量）与 unknown
      --    不进广告主 KPI——performance 端点自 2026-11-01 去污起就是此口径，internal 单独以
      --    internal_spend 透出；overview 是后来加的，漏跟了这个设计，导致同一"近 7 天"窗口
      --    KPI 显示 170 而报表 153（内网行被计进 KPI 却又被文案声称"不计入"）。此修后
      --    dashboard"另有内网流量 X 次（不计入 KPI）"文案首次与实现一致。
      -- ② ledger 改子查询聚合去重：直 JOIN adv_ledger 在同 imp_id+req_id 多行（REPLAY 重放行）
      --    时会把 SUM(price_micros)/SUM(charge_micros) 一起扇出翻倍（对账页 #25 重复拍卖同款形态）。
      LEFT JOIN (
        SELECT imp_id, req_id, SUM(charge_micros) charge_micros
        FROM adv_ledger WHERE billable=1 AND insufficient=0 GROUP BY imp_id, req_id
      ) l ON l.imp_id=w.imp_id AND l.req_id=w.req_id
      JOIN adv_campaign a ON a.id=w.campaign_id
      WHERE a.advertiser LIKE ? AND w.billable=1 AND (w.is_test=0 OR w.is_test IS NULL)
        AND w.traffic_class NOT IN ('unknown','internal')
        -- 2026-11-20 窗口语义统一：滚动 NOW()-7d（横跨 8 个自然日）改为"最近 7 个自然日（含
        -- 今天，截至当前）"——与 /trend、/performance 三端点同窗口，"逐日合计=KPI"才严格成立。
        AND w.created_at >= CURDATE() - INTERVAL ? DAY AND w.created_at <= NOW()`, [adv, days - 1])
      .catch(() => [{ impressions: 0, gross_micros: 0, spend_micros: 0 }]);
    const [[clk]] = await pool.query(`
      SELECT COALESCE(SUM(c.type='click'),0) clicks, COALESCE(SUM(c.type='conversion'),0) conversions
      FROM conv_log c JOIN adv_campaign a ON a.id=c.campaign_id
      WHERE a.advertiser LIKE ? AND c.created_at >= CURDATE() - INTERVAL ? DAY AND c.created_at <= NOW()`, [adv, days - 1])
      .catch(() => [{ clicks: 0, conversions: 0 }]);
    const [[camp]] = await pool.query(`SELECT COUNT(*) total, COALESCE(SUM(status=1),0) live FROM adv_campaign WHERE advertiser LIKE ?`, [adv])
      .catch(() => [{ total: 0, live: 0 }]);
    const imp = Number(agg.impressions) || 0, spend = Number(agg.spend_micros) || 0, conv = Number(clk.conversions) || 0, clkN = Number(clk.clicks) || 0;
    res.json({
      advertiser: adv, days,
      impressions: imp,
      gross_cny: +((Number(agg.gross_micros) || 0) / 1e6).toFixed(2),
      spend_cny: +(spend / 1e6).toFixed(2),
      clicks: clkN, conversions: conv,
      campaigns_total: Number(camp.total) || 0, campaigns_live: Number(camp.live) || 0,
      ctr: imp ? +(clkN / imp * 100).toFixed(2) : 0,
      cpa_cny: conv ? +(spend / 1e6 / conv).toFixed(2) : 0,
      roas: spend ? +((Number(agg.gross_micros) || 0) / spend).toFixed(4) : 0,
      // 数据时效（P1）：竞价/账务日志按批异步落库（enqueued log 定时 flush），报表口径最长延迟 ~60s；
      // 明示延迟口径减少"刚投的钱怎么还没动"类客诉（AppLovin 明示 48h 信任窗口同理）。
      data_as_of: new Date().toISOString(),
      data_latency_note: '实时累计口径；竞价/账务日志批量落库，最长延迟约 60 秒。转化回传窗口与去重见 /compliance.html。',
    });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// ── 逐日趋势（2026-11-05 走查 P1：全站 0 时序图，AppLovin dashboard 是图表优先）──
// 口径与 /overview 完全一致（is_test=0 + 广告主作用域），只是按天拆开；缺数日补零，
// 前端不用自己拼时间轴。双子查询各自按天聚合，避免扇出乘法（同 me 端点教训）。
app.get('/api/advertiser/trend', security.requireAuth('admin', 'advertiser'), async (req, res) => {
  const adv = await resolveAdvScope(req);
  if (!adv) return res.status(400).json({ error: 'advertiser 必填（当前账号无任何广告主计划）' });
  const days = Math.min(30, Math.max(1, Number(req.query.days) || 7));
  try {
    const [imp] = await pool.query(`
      SELECT DATE(w.created_at) d, COUNT(DISTINCT w.imp_id) imp, COALESCE(SUM(w.price_micros),0) spend
      FROM bid_win_log w JOIN adv_campaign a ON a.id=w.campaign_id
      WHERE a.advertiser LIKE ? AND (w.is_test=0 OR w.is_test IS NULL) AND w.billable=1
        -- 2026-11-20 口径对齐：排除 unknown/internal，与 /overview 严格同口径（逐日合计=KPI 总数），
        -- 此前趋势含内网行，趋势合计 ≠ 概览 KPI，广告主对不上账。
        AND w.traffic_class NOT IN ('unknown','internal')
        -- 2026-11-20 逐日序列对齐：窗口从"滚动 NOW()-7d"改为"自然日起点 CURDATE()-(days-1)"。
        -- 滚动窗口横跨 8 个本地日（边缘两日各只有部分数据），DATE() 落在窗口首日的行其键不在
        -- 前端 days 个自然日序列里 → 逐日合计恒小于 KPI（实测差 27 行/¥0.46）。
        -- 自然日窗口后每个分组的键都在序列内，逐日合计=KPI 严格成立。
        AND w.created_at >= CURDATE() - INTERVAL ? DAY AND w.created_at <= NOW()
      GROUP BY DATE(w.created_at)`, [adv, days - 1]).catch(() => []);
    const [clk] = await pool.query(`
      SELECT DATE(c.created_at) d, COALESCE(SUM(c.type='click'),0) clicks, COALESCE(SUM(c.type='conversion'),0) conv
      FROM conv_log c JOIN adv_campaign a ON a.id=c.campaign_id
      WHERE a.advertiser LIKE ? AND c.created_at >= CURDATE() - INTERVAL ? DAY AND c.created_at <= NOW()
      GROUP BY DATE(c.created_at)`, [adv, days - 1]).catch(() => []);
    // mysql2 把 DATE() 返回成本地零点的 Date 对象——必须用本地时区格式化回 YYYY-MM-DD，
    // 不能 String(r.d)（会得到 "Wed Nov 05 2026 00:00:00 GMT+0800"），也不能 toISOString
    // （本地零点转 UTC 会倒退一天）。键不一致 = 合并全空 = 图表永远空态（2026-11-05 实测踩坑）。
    const dkey = (d) => {
      if (d instanceof Date) return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
      return String(d).slice(0, 10);
    };
    const impMap = new Map((imp || []).map(r => [dkey(r.d), r]));
    const clkMap = new Map((clk || []).map(r => [dkey(r.d), r]));
    const series = [];
    for (let i = days - 1; i >= 0; i--) {
      const dt = new Date(Date.now() - i * 86400000);
      const key = dt.getFullYear() + '-' + String(dt.getMonth() + 1).padStart(2, '0') + '-' + String(dt.getDate()).padStart(2, '0');
      const wi = impMap.get(key) || {}, wc = clkMap.get(key) || {};
      series.push({
        date: key,
        impressions: Number(wi.imp) || 0,
        spend_cny: +(Number(wi.spend) || 0) / 1e6,
        clicks: Number(wc.clicks) || 0,
        conversions: Number(wc.conv) || 0,
      });
    }
    res.json({ ok: true, advertiser: adv, days, series,
      note: '逐日口径与概览一致（is_test=0，排除内网/验证与未分类流量）；当天为截至当前的实时累计，日志批量落库最长延迟约 60 秒。' });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// ── 计划行内指标（2026-11-05 走查：AppLovin 列表行内即花费/曝光/CTR，dellai 要跳报表才知道）──
// 供 campaigns.html 列表异步装饰（同学习期徽标模式）；双子查询防扇出，口径 is_test=0。
app.get('/api/advertiser/campaign-metrics', security.requireAuth('admin', 'advertiser'), async (req, res) => {
  const adv = await resolveAdvScope(req);
  if (!adv) return res.status(400).json({ error: 'advertiser 必填（当前账号无任何广告主计划）' });
  const days = Math.min(30, Math.max(1, Number(req.query.days) || 7));
  try {
    const [rows] = await pool.query(`
      SELECT a.id,
             COALESCE(b.imp,0) impressions,
             COALESCE(b.spent,0)/1e6 spend_cny,
             COALESCE(cv.clicks,0) clicks,
             COALESCE(cv.conversions,0) conversions
      FROM adv_campaign a
      LEFT JOIN (SELECT campaign_id, COUNT(DISTINCT imp_id) imp, SUM(price_micros) spent
                 FROM bid_win_log WHERE (is_test=0 OR is_test IS NULL) AND billable=1
                   -- 2026-11-20 口径对齐：与 overview/performance 同口径（自然日窗口 + 排内网行）
                   AND traffic_class NOT IN ('unknown','internal')
                   AND created_at >= CURDATE() - INTERVAL ? DAY AND created_at <= NOW()
                 GROUP BY campaign_id) b ON b.campaign_id=a.id
      LEFT JOIN (SELECT campaign_id, SUM(type='click') clicks, SUM(type='conversion') conversions
                 FROM conv_log WHERE created_at >= CURDATE() - INTERVAL ? DAY AND created_at <= NOW()
                 GROUP BY campaign_id) cv ON cv.campaign_id=a.id
      WHERE a.advertiser LIKE ? AND a.is_test=0 AND COALESCE(a.deleted,0)=0`, [days - 1, days - 1, adv]);
    const list = (rows || []).map(r => {
      const imp = Number(r.impressions) || 0, clk = Number(r.clicks) || 0;
      return { id: Number(r.id), impressions: imp, spend_cny: +(Number(r.spend_cny) || 0).toFixed(2),
        clicks: clk, conversions: Number(r.conversions) || 0, ctr: imp ? +(clk / imp * 100).toFixed(2) : 0 };
    });
    res.json({ ok: true, advertiser: adv, days, campaigns: list });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// ── 留存 Cohort（对标 AppLovin Cohort：D0/D7/D14/D28）──
// 第一性原理：广告主打的是"用户终身价值"，只有看清「获客日 → 第 N 日仍活跃」的留存曲线，
// 才能把 CPM/CPA 出价校准到真实 LTV，否则 ROI 预测永远是拍脑袋。
// 锚定：conversion=首次转化日(D0=激活日)；impression=首次曝光日(D0=获客日)。
// 活跃判定：该 device 在 cohort_day + N 当天有任意 bid_win_log 曝光（"被再次看到"=仍活跃）。
// 留存口径对齐 AppLovin：D1 / D7 / D28（D0=激活当日≈100% 不单列，改为更有决策价值的 D1 次留与 D28 长留）
const COHORT_OFFSETS = [1, 7, 28];
app.get('/api/advertiser/cohort', security.requireAuth('admin', 'advertiser'), async (req, res) => {
  const adv = await resolveAdvScope(req);
  if (!adv) return res.status(400).json({ error: 'advertiser 必填（当前无任何广告主计划）' });
  const _reqMetric = String(req.query.metric || 'conversion');
  // 2026-10-18 修复：此前 metric=ltv 被静默回落成 conversion，LTV 视角永远看不到。
  // ltv = 以【首次付费日】分批（user_revenue_event，只存加盐哈希），留存 = 该批用户在 offset 天后仍有付费。
  let metric = _reqMetric === 'impression' ? 'impression' : (_reqMetric === 'ltv' ? 'ltv' : 'conversion');
  let ltvFallback = false;      // ltv → conversion → impression 的降级链，每一次降级都必须可解释
  const fallbackChain = [];
  try {
    // ltv 口径的前提是广告主接了 LTV 事件（POST /api/ltv/revenue-event）。没接就回落转化口径，
    // 再没转化就回落曝光口径；每一次回落都写在 note 里 —— 空表会被读成"平台没数据"，
    // 真相通常是"这位客户还没接事件"。
    if (metric === 'ltv') {
      const [[lc]] = await pool.query(
        'SELECT COUNT(*) c FROM user_revenue_event WHERE advertiser = ? AND occurred_at > NOW() - INTERVAL 70 DAY', [adv]).catch(() => [[]]);
      if (!lc || Number(lc.c) === 0) { fallbackChain.push('ltv'); metric = 'conversion'; ltvFallback = true; }
    }
    if (metric === 'conversion') {
      const [[cc]] = await pool.query(`SELECT COUNT(*) c
        FROM conv_log c JOIN bid_win_log bw ON bw.imp_id = c.imp_id
        JOIN adv_campaign a ON a.id = bw.campaign_id
        WHERE c.type='conversion' AND a.advertiser LIKE ? AND c.created_at > NOW() - INTERVAL 70 DAY`, [adv]).catch(() => [[]]);
      if (!cc || Number(cc.c) === 0) { fallbackChain.push('conversion'); metric = 'impression'; }
    }
    // ① 构建 cohort：device -> 首次(转化|曝光)日
    let cohortSql, cohortParams;
    if (metric === 'impression') {
      // 空 device_id 不是一个"用户"：混进来会聚成一个假设备，cohort 规模与留存率都被污染。
      // 口径与报表一致：只认计费曝光（billable=1，is_test 兼容 NULL）。
      cohortSql = `SELECT w.device_id AS device_id, DATE(MIN(w.created_at)) AS cohort_day
        FROM bid_win_log w JOIN adv_campaign a ON a.id=w.campaign_id
        WHERE a.advertiser LIKE ? AND w.created_at > NOW() - INTERVAL 70 DAY
          AND w.billable=1 AND (w.is_test=0 OR w.is_test IS NULL) AND w.device_id<>''
        GROUP BY w.device_id`;
      cohortParams = [adv];
    } else if (metric === 'ltv') {
      cohortSql = `SELECT subject_hash AS device_id, DATE(MIN(occurred_at)) AS cohort_day
        FROM user_revenue_event WHERE advertiser = ? AND occurred_at > NOW() - INTERVAL 70 DAY
        GROUP BY subject_hash`;
      cohortParams = [adv];
    } else {
      cohortSql = `SELECT x.device_id AS device_id, DATE(MIN(x.conv_ts)) AS cohort_day
        FROM (SELECT bw.device_id AS device_id, c.created_at AS conv_ts
              FROM conv_log c JOIN bid_win_log bw ON bw.imp_id=c.imp_id
              JOIN adv_campaign a ON a.id=bw.campaign_id
              WHERE c.type='conversion' AND a.advertiser LIKE ? AND c.created_at > NOW()-INTERVAL 70 DAY
                AND bw.billable=1 AND (bw.is_test=0 OR bw.is_test IS NULL) AND bw.device_id<>'') x
        GROUP BY x.device_id`;
      cohortParams = [adv];
    }
    // ② 活跃日（device 在 advertiser 作用域内被曝光的日期集合，近 120 天）
    // ltv 口径：留存必须来自同一张付费事件表（device_id 与 subject_hash 不是一个标识域，混用会得到全 0）
    const activeSql = metric === 'ltv'
      ? `SELECT subject_hash AS device_id, DATE(occurred_at) AS active_day
        FROM user_revenue_event WHERE advertiser = ? AND occurred_at > NOW() - INTERVAL 120 DAY
        GROUP BY subject_hash, DATE(occurred_at)`
      : `SELECT w.device_id AS device_id, DATE(w.created_at) AS active_day
        FROM bid_win_log w JOIN adv_campaign a ON a.id = w.campaign_id
        WHERE a.advertiser LIKE ? AND w.created_at > NOW() - INTERVAL 120 DAY
          AND w.billable=1 AND (w.is_test=0 OR w.is_test IS NULL) AND w.device_id<>''
        GROUP BY w.device_id, DATE(w.created_at)`;
    // ③ 每个 offset 各 LEFT JOIN 一次活跃表，统计仍留存的设备数
    const joins = COHORT_OFFSETS.map((o, i) =>
      `LEFT JOIN (${activeSql}) ac${i} ON ac${i}.device_id=co.device_id AND ac${i}.active_day = DATE_ADD(co.cohort_day, INTERVAL ${o} DAY)`).join('\n');
    const sel = COHORT_OFFSETS.map((o, i) =>
      `COUNT(DISTINCT CASE WHEN ac${i}.device_id IS NOT NULL THEN co.device_id END) AS d${i}`).join(',\n');
    const sql = `SELECT co.cohort_day, COUNT(DISTINCT co.device_id) AS size, ${sel}
      FROM (${cohortSql}) co ${joins}
      GROUP BY co.cohort_day ORDER BY co.cohort_day DESC LIMIT 12`;
    const [rows] = await pool.query(sql, [...cohortParams, ...COHORT_OFFSETS.map(() => adv)]);
    // ④ eCPI / LTV / ROAS：按 cohort 聚合获客花费与贡献 GMV，补齐"成本/价值"视角
    // eCPI = 获客花费 / 用户数（元）；LTV = 该批用户贡献 GMV / 用户数（元）；ROAS = LTV / eCPI
    let gmvSpendApprox = null;
    const spendMap = {}, gmvMap = {};
    // ltv 口径：LTV 直接来自付费事件（准确）；eCPI 无法把投放消耗关联到加盐哈希用户，
    // 因此用「同期总消耗 / 该批付费用户数」近似，并在返回体里标 approx —— 不冒充精确值。
    let approxEcpI = false;
    try {
      if (metric === 'ltv') {
        const [gp] = await pool.query(`SELECT co.cohort_day AS cohort_day, COALESCE(SUM(e.amount_cny),0) AS gmv
          FROM (${cohortSql}) co
          JOIN user_revenue_event e ON e.subject_hash = co.device_id AND e.advertiser = ? AND e.occurred_at >= co.cohort_day
          GROUP BY co.cohort_day`, [adv].concat(cohortParams ? [] : []));
        gp.forEach(r => { gmvMap[String(r.cohort_day)] = Number(r.gmv) || 0; });
        // 近似 eCPI：同期该广告主总消耗 / 当日付费用户数（口径已标注，不用于赔付）
        const [sp] = await pool.query(`SELECT DATE(w.created_at) AS d, COALESCE(SUM(w.price_micros),0) AS spend_micros
          FROM bid_win_log w JOIN adv_campaign a ON a.id = w.campaign_id
          WHERE a.advertiser = ? AND w.billable = 1 AND (w.is_test=0 OR w.is_test IS NULL) AND w.created_at > NOW() - INTERVAL 120 DAY
          GROUP BY DATE(w.created_at)`, [adv]);
        const spendByDay = {}; sp.forEach(r => { spendByDay[String(r.d)] = Number(r.spend_micros) || 0; });
        gmvSpendApprox = { spendByDay };
        approxEcpI = true;
      } else {
        const [sp] = await pool.query(`SELECT co.cohort_day AS cohort_day, COALESCE(SUM(w.price_micros),0) AS spend_micros
          FROM (${cohortSql}) co JOIN bid_win_log w ON w.device_id=co.device_id AND w.billable=1 AND (w.is_test=0 OR w.is_test IS NULL) AND w.created_at >= co.cohort_day
          GROUP BY co.cohort_day`, cohortParams);
        sp.forEach(r => { spendMap[String(r.cohort_day)] = Number(r.spend_micros) || 0; });
        const [gp] = await pool.query(`SELECT co.cohort_day AS cohort_day, COALESCE(SUM(c.amount),0) AS gmv
          FROM (${cohortSql}) co
          JOIN bid_win_log w ON w.device_id=co.device_id AND w.billable=1 AND (w.is_test=0 OR w.is_test IS NULL) AND w.created_at >= co.cohort_day
          JOIN conv_log c ON c.imp_id=w.imp_id AND c.type='conversion' AND c.created_at >= co.cohort_day
          GROUP BY co.cohort_day`, cohortParams);
        gp.forEach(r => { gmvMap[String(r.cohort_day)] = Number(r.gmv) || 0; });
      }
    } catch (e) {}
    const fmtDate = (x) => { try { const dt = (x instanceof Date) ? x : new Date(String(x)); if (isNaN(+dt)) return String(x); const p = n => String(n).padStart(2, '0'); return dt.getFullYear() + '-' + p(dt.getMonth() + 1) + '-' + p(dt.getDate()); } catch (e) { return String(x); } };
    const matrix = rows.map(r => {
      const size = Number(r.size) || 0;
      const out = { cohort_day: fmtDate(r.cohort_day), size };
      COHORT_OFFSETS.forEach((o, i) => {
        const n = Number(r['d' + i] || 0);
        out['d' + i] = size ? +((n / size) * 100).toFixed(1) : 0;
        out['n' + i] = n;
      });
      let spendMicros = spendMap[String(r.cohort_day)] || 0;
      if (metric === 'ltv' && gmvSpendApprox) {
        // 近似 eCPI：该批用户首次付费当天的投放消耗 / 该批人数
        const d = fmtDate(r.cohort_day);
        spendMicros = (gmvSpendApprox.spendByDay[d] || 0);
      }
      const gmv = gmvMap[String(r.cohort_day)] || 0;
      out.eCPI_cny = size ? +((spendMicros / 1e6) / size).toFixed(4) : 0;
      out.ltv_cny = size ? +(gmv / size).toFixed(4) : 0;
      out.roas = out.eCPI_cny ? +(out.ltv_cny / out.eCPI_cny).toFixed(2) : 0;
      return out;
    });
    const notes = [];
    if (fallbackChain.length) {
      const label = { ltv: 'LTV 事件', conversion: '转化事件' }[fallbackChain[0]];
      notes.push(`近 70 天无${label}（LTV 需接入 POST /api/ltv/revenue-event），已沿 ${fallbackChain.join(' → ')} → ${metric} 降级；当前表为【${metric}】口径留存，不是 LTV 视角`);
    }
    if (approxEcpI) notes.push('eCPI 为近似值（同期总消耗/付费用户数），仅用于参考，不用于赔付');
    if (!matrix.length) notes.push('该广告主近 70 天无任何可用于分批的事件，留存表为空是数据事实，不是接口故障');
    res.json({
      advertiser: adv, metric, requested_metric: _reqMetric,
      ltv_fallback: ltvFallback, fallback_chain: fallbackChain,
      offsets: COHORT_OFFSETS, matrix,
      ecpi_approx: approxEcpI, note: notes.join('；'),
    });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

}

module.exports = { mount, PERF_DIMS };
