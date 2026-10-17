'use strict';
// sdk_intel.js —— App SDK 指纹情报（namespace 前缀识别 + app-ads.txt 抓取）
// ──────────────────────────────────────────────────────────────────────────
// 背景（Appluck 的做法）：广告 SDK 在 Android 上以固定 namespace 前缀存在于类清单里，
// 例如 com.google.android.gms.ads → AdMob、com.applovin → AppLovin/MAX。
// 拿到"这个 App 接了哪些变现 SDK"就能做 BD 线索、竞价策略与反作弊判据。
//
// 关键区别：Appluck 靠爬 Google Play APK 拿类清单；我们不爬包，
// 而是由【我们自己发出去的 SDK】在客户端扫已加载类，随竞价请求上报 app.ext.sdk_fingerprint。
// 这样不依赖爬虫、一手实时、无第三方采购成本。服务端这边负责接住、归一化、落库、查询。
//
// 输入格式（三种都收，归一成同一结构）：
//   ["com.applovin", "com.unity3d.ads"]                      字符串数组（namespace）
//   [{ns:"com.applovin", name:"AppLovin"}]                   对象数组
//   "com.applovin,com.unity3d.ads"                           逗号分隔字符串
//
// app-ads.txt（L2）：App 开发者在 <domain>/app-ads.txt 里声明自己授权了哪些变现平台，
//   这是行业标准且可公开抓取，成本几乎为零，是 SDK 指纹之外最直接的"合作关系"信号。

const AD_SDK_NS = [
  // ── 广告网络 ──
  ['com.google.android.gms.ads', 'AdMob', 'ad'],
  ['com.google.android.ump', 'Google UMP(同意管理)', 'ad'],
  ['com.applovin', 'AppLovin / MAX', 'ad'],
  ['com.applovin.mediation', 'AppLovin Mediation', 'ad'],
  ['com.unity3d.ads', 'Unity Ads', 'ad'],
  ['com.facebook.ads', 'Meta Audience Network', 'ad'],
  ['com.mbridge', 'Mintegral', 'ad'],
  ['com.mintegral', 'Mintegral', 'ad'],
  ['com.bytedance', 'Pangle / 穿山甲', 'ad'],
  ['com.bytedance.sdk.openadsdk', 'Pangle / 穿山甲', 'ad'],
  ['com.qq.e', '优量汇(腾讯广告)', 'ad'],
  ['com.tencent.gdt', '广点通(腾讯广告)', 'ad'],
  ['com.tencent.bugly', '腾讯 Bugly', 'other'],
  ['com.baidu.mobads', '百度广告', 'ad'],
  ['com.inmobi', 'InMobi', 'ad'],
  ['com.vungle', 'Vungle / Liftoff', 'ad'],
  ['com.liftoff', 'Liftoff Monetize', 'ad'],
  ['com.ironsource', 'ironSource', 'ad'],
  ['.ironsrc', 'ironSource', 'ad'],
  ['com.chartboost', 'Chartboost', 'ad'],
  ['com.tapjoy', 'Tapjoy', 'ad'],
  ['com.adcolony', 'AdColony', 'ad'],
  ['com.smaato', 'Smaato', 'ad'],
  ['com.fyber', 'Fyber / Digital Turbine', 'ad'],
  ['com.digitalturbine', 'Digital Turbine', 'ad'],
  ['com.amazon.device.ads', 'Amazon Publisher Services', 'ad'],
  ['com.yandex.mobile.ads', 'Yandex Ads', 'ad'],
  ['com.my.target', 'MyTarget', 'ad'],
  ['com.snapchat.kit.sdk.ads', 'Snap Ads', 'ad'],
  ['com.twitter.sdk.android', 'Twitter / X Ads', 'ad'],
  ['com.pinterest', 'Pinterest', 'ad'],
  ['com.zplay', 'ZPlay', 'ad'],
  // ── 聚合 / 中间件 ──
  ['com.anythink', 'TopOn', 'ad'],
  ['com.tradplus', 'TradPlus', 'ad'],
  ['com.topon', 'TopOn', 'ad'],
  // ── 归因 / 分析 ──
  ['com.adjust.sdk', 'Adjust(归因)', 'attribution'],
  ['com.appsflyer', 'AppsFlyer(归因)', 'attribution'],
  ['com.kochava', 'Kochava(归因)', 'attribution'],
  ['com.singular.sdk', 'Singular(归因)', 'attribution'],
  ['com.google.firebase.analytics', 'Firebase Analytics', 'analytics'],
  ['com.umeng', '友盟(分析)', 'analytics'],
];

// 只按 namespace 前缀匹配（不依赖类清单）：命中即记录该 SDK
function matchNs(raw) {
  const s = String(raw || '').trim().toLowerCase();
  if (!s) return null;
  let best = null;
  for (const [ns, name, kind] of AD_SDK_NS) {
    const p = ns.toLowerCase();
    if (s === p || s.indexOf(p + '.') === 0 || p.indexOf(s + '.') === 0) {
      if (!best || p.length > best.ns.length) best = { ns: p, name, kind };
    }
  }
  return best;
}

// 归一化任意输入 → {sdks:[{ns,name,kind}], unknown:[ns], count}
function normalize(input) {
  const list = [];
  if (Array.isArray(input)) list.push(...input);
  else if (typeof input === 'string') list.push(...input.split(/[,;\s]+/));
  else if (input && typeof input === 'object') list.push(input);
  const sdks = new Map(), unknown = [];
  for (const it of list) {
    let ns = null, name = null;
    if (typeof it === 'string') ns = it;
    else if (it && typeof it === 'object') { ns = it.ns || it.namespace || it.pkg || it.package; name = it.name || it.sdk; }
    if (!ns && name) { const m = matchNs(name); if (m) { if (!sdks.has(m.ns)) sdks.set(m.ns, m); } continue; }
    const m = matchNs(ns);
    if (m) { if (!sdks.has(m.ns)) sdks.set(m.ns, { ns: m.ns, name: name || m.name, kind: m.kind }); }
    else if (String(ns || '').trim()) unknown.push(String(ns).trim());
  }
  const arr = [...sdks.values()];
  return { sdks: arr, unknown: unknown.slice(0, 20), count: arr.length };
}

async function ensureTable(pool) {
  await pool.query(`CREATE TABLE IF NOT EXISTS app_sdk_intel (
    id BIGINT AUTO_INCREMENT PRIMARY KEY,
    app_bundle VARCHAR(190) NOT NULL,
    app_name VARCHAR(190) DEFAULT '',
    app_id VARCHAR(190) DEFAULT '',
    store_url VARCHAR(500) DEFAULT '',
    publisher VARCHAR(128) DEFAULT '',
    country VARCHAR(8) DEFAULT '',
    sdks JSON,
    sdk_count INT DEFAULT 0,
    ad_sdk_count INT DEFAULT 0,
    unknown_ns JSON,
    source VARCHAR(24) DEFAULT 'sdk_scan',
    app_ads_systems JSON,
    app_ads_checked_at TIMESTAMP NULL,
    seen_count INT DEFAULT 1,
    bd_status VARCHAR(16) DEFAULT 'new',
    bd_note VARCHAR(500) DEFAULT '',
    -- 数据可信度：verified=媒体已注册且邮箱非测试 / test=压测造的假数据 / unverified=来源不明。
    -- 为什么要这一列：冷启动阶段库里混着大量自造的测试 App（本表一度 18 条全是假的），
    -- 没标记的话运营会把"18 个高优先级线索"当成真的去联系，而它们连公司都不存在。
    data_trust VARCHAR(16) DEFAULT 'unverified',
    first_seen TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    last_seen TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
    UNIQUE KEY uk_bundle (app_bundle),
    INDEX idx_pub (publisher), INDEX idx_last (last_seen))`);
  // 轻量列迁移：CREATE TABLE IF NOT EXISTS 对【已存在】的表不会补新增列，
  // 不补的话后加的字段（bd_status 等）在旧表上查会直接报 Unknown column。
  try {
    const [cols] = await pool.query(
      "SELECT COLUMN_NAME FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'app_sdk_intel'");
    const have = new Set(cols.map(c => c.COLUMN_NAME));
    if (!have.has('bd_status')) await pool.query("ALTER TABLE app_sdk_intel ADD COLUMN bd_status VARCHAR(16) DEFAULT 'new'");
    if (!have.has('bd_note')) await pool.query('ALTER TABLE app_sdk_intel ADD COLUMN bd_note VARCHAR(500) DEFAULT \'\'');
    if (!have.has('data_trust')) await pool.query("ALTER TABLE app_sdk_intel ADD COLUMN data_trust VARCHAR(16) DEFAULT 'unverified'");
  } catch (e) { /* 列已存在或无权 ALTER 时忽略 */ }
}

// 上报/合并：同一 bundle 的 SDK 集合取并集（只增不减），累计 seen_count
async function record(pool, rec) {
  if (!pool || !rec || !rec.bundle) return null;
  try {
    await ensureTable(pool);
    const norm = normalize(rec.sdks);
    // 注意：count===0 也要落库。一个"接了我们但没有任何其他广告 SDK"的 App 是蓝海库存，
    // 正是 BD 最想找的那类；早年这里直接 return null，导致这类 App 在情报里彻底不存在。
    const sdksJson = JSON.stringify(norm.sdks);
    const unkJson = norm.unknown.length ? JSON.stringify(norm.unknown) : null;
    await pool.query(
      `INSERT INTO app_sdk_intel (app_bundle,app_name,app_id,store_url,publisher,country,sdks,sdk_count,ad_sdk_count,unknown_ns,source,seen_count)
       VALUES (?,?,?,?,?,?,?,?,?,?, 'sdk_scan', 1)
       ON DUPLICATE KEY UPDATE
         app_name=COALESCE(NULLIF(VALUES(app_name),''),app_name),
         app_id=COALESCE(NULLIF(VALUES(app_id),''),app_id),
         store_url=COALESCE(NULLIF(VALUES(store_url),''),store_url),
         publisher=COALESCE(NULLIF(VALUES(publisher),''),publisher),
         country=COALESCE(NULLIF(VALUES(country),''),country),
         sdks=CASE WHEN VALUES(sdk_count)=0 THEN sdks ELSE VALUES(sdks) END,
         sdk_count=CASE WHEN VALUES(sdk_count)=0 THEN sdk_count ELSE VALUES(sdk_count) END,
         ad_sdk_count=CASE WHEN VALUES(ad_sdk_count)=0 THEN ad_sdk_count ELSE VALUES(ad_sdk_count) END,
         unknown_ns=COALESCE(VALUES(unknown_ns),unknown_ns),
         seen_count=seen_count+1,
         last_seen=CURRENT_TIMESTAMP`,
      [String(rec.bundle).slice(0, 190), String(rec.name || '').slice(0, 190), String(rec.id || '').slice(0, 190),
        String(rec.storeurl || '').slice(0, 500), String(rec.publisher || '').slice(0, 128), String(rec.country || '').slice(0, 8),
        sdksJson, norm.count, norm.sdks.filter(s => s.kind === 'ad').length, unkJson]);
    return norm;
  } catch (e) { return null; }
}

// 自助申报（媒体在后台勾选）也走这里，source 不同
async function declare(pool, { bundle, name, publisher, sdks }) {
  if (!pool || !bundle) return null;
  try {
    await ensureTable(pool);
    const norm = normalize(sdks);
    await pool.query(
      `INSERT INTO app_sdk_intel (app_bundle,app_name,publisher,sdks,sdk_count,ad_sdk_count,source,seen_count)
       VALUES (?,?,?,?,?,?, 'self_declared', 1)
       ON DUPLICATE KEY UPDATE
         app_name=COALESCE(NULLIF(VALUES(app_name),''),app_name),
         publisher=COALESCE(NULLIF(VALUES(publisher),''),publisher),
         sdks=VALUES(sdks), sdk_count=VALUES(sdk_count), ad_sdk_count=VALUES(ad_sdk_count),
         source='self_declared', seen_count=seen_count+1, last_seen=CURRENT_TIMESTAMP`,
      [String(bundle).slice(0, 190), String(name || '').slice(0, 190), String(publisher || '').slice(0, 128),
        JSON.stringify(norm.sdks), norm.count, norm.sdks.filter(s => s.kind === 'ad').length]);
    return norm;
  } catch (e) { return { error: e.message }; }
}

async function lookup(pool, bundle) {
  if (!pool || !bundle) return null;
  try {
    await ensureTable(pool);
    const [rows] = await pool.query('SELECT * FROM app_sdk_intel WHERE app_bundle=?', [String(bundle).slice(0, 190)]);
    return rows[0] || null;
  } catch (e) { return null; }
}

async function list(pool, { kw = '', publisher = '', limit = 100, offset = 0 } = {}) {
  if (!pool) return [];
  try {
    await ensureTable(pool);
    const where = [], args = [];
    if (kw) { where.push('(app_bundle LIKE ? OR app_name LIKE ? OR JSON_SEARCH(sdks, "one", ?) IS NOT NULL)'); args.push('%' + kw + '%', '%' + kw + '%', '%' + kw + '%'); }
    if (publisher) { where.push('publisher=?'); args.push(publisher); }
    const w = where.length ? 'WHERE ' + where.join(' AND ') : '';
    const [rows] = await pool.query(`SELECT * FROM app_sdk_intel ${w} ORDER BY last_seen DESC LIMIT ? OFFSET ?`,
      args.concat([Number(limit) || 100, Number(offset) || 0]));
    const [[{ total }]] = await pool.query(`SELECT COUNT(*) total FROM app_sdk_intel ${w}`, args);
    return { rows, total };
  } catch (e) { return { rows: [], total: 0, error: e.message }; }
}

async function stats(pool) {
  if (!pool) return null;
  try {
    await ensureTable(pool);
    const [[c]] = await pool.query('SELECT COUNT(*) apps, SUM(sdk_count) sdk_hits, SUM(ad_sdk_count) ad_hits FROM app_sdk_intel');
    const [bySdk] = await pool.query(
      `SELECT s.name, s.kind, COUNT(*) apps FROM app_sdk_intel a
       JOIN JSON_TABLE(a.sdks, '$[*]' COLUMNS(name VARCHAR(190) PATH '$.name', kind VARCHAR(24) PATH '$.kind')) s
       GROUP BY s.name, s.kind ORDER BY apps DESC LIMIT 30`);
    // 蓝海：已接 ≥1 家广告网络、但没接我们的（我们的 SDK 无法从 namespace 判断，用"未申报我方"近似）
    const [[blue]] = await pool.query(`SELECT COUNT(*) n FROM app_sdk_intel WHERE ad_sdk_count=0 OR sdk_count=0`);
    const [[cross]] = await pool.query(`SELECT COUNT(*) n FROM app_sdk_intel WHERE ad_sdk_count>=2`);
    // mysql2 对 SUM()/COUNT() 可能返回 DECIMAL 字符串，统一转 Number，否则前端 KPI 会拼出 "11"
    return {
      apps: Number(c.apps) || 0, sdk_hits: Number(c.sdk_hits) || 0, ad_sdk_hits: Number(c.ad_hits) || 0,
      no_ad_sdk: Number(blue.n) || 0, multi_ad_sdk: Number(cross.n) || 0, by_sdk: bySdk,
    };
  } catch (e) { return { error: e.message }; }
}

// ── L2：app-ads.txt 抓取 ──
// App 开发者在 https://<domain>/app-ads.txt 声明授权的变现平台（IAB 标准）
async function crawlAppAdsTxt(domain) {
  const d = String(domain || '').trim().replace(/^https?:\/\//, '').replace(/\/.*$/, '');
  if (!d || !/^[a-z0-9.-]+\.[a-z]{2,}$/i.test(d)) return { error: '域名不合法' };
  const url = 'https://' + d + '/app-ads.txt';
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), Number(process.env.SDK_INTEL_TIMEOUT_MS || 8000));
  try {
    const r = await fetch(url, { signal: ctl.signal, headers: { 'User-Agent': 'Mozilla/5.0 (compatible; adtech-intel/1.0)' }, redirect: 'follow' });
    if (!r.ok) return { error: 'HTTP ' + r.status, url };
    const txt = await r.text();
    const systems = [];
    for (const line of txt.split('\n')) {
      const s = line.trim();
      if (!s || s.startsWith('#')) continue;
      const f = s.split(',').map(x => x.trim());
      // 注意括号：`&&` 优先级高于 `||`，不括起来会让 f.length<3 的行从第二个条件漏过
      const rel = (f[2] || '').toUpperCase();
      if (f.length >= 3 && (rel === 'DIRECT' || rel === 'RESELLER')) {
        if (f[0]) systems.push({ domain: f[0], account: f[1], relation: f[2].toUpperCase(), tagid: f[3] || '' });
      }
    }
    return { url, domain: d, systems, count: systems.length };
  } catch (e) { return { error: String(e && e.message || e), url }; } finally { clearTimeout(timer); }
}

// 智能抓取：很多站点把 app-ads.txt 部署在 www 子域（duolingo.com 会 302 到空响应，
// www.duolingo.com 才有 567 条）。所以两个都试，取结果更完整的那个。
async function crawlAppAdsTxtSmart(domain) {
  const d = String(domain || '').trim().replace(/^https?:\/\//, '').replace(/\/.*$/, '');
  if (!d) return { error: '域名不合法' };
  let best = await crawlAppAdsTxt(d);
  if (best.error || !(best.count > 0)) {
    const alt = d.replace(/^www\./i, '') === d ? 'www.' + d : d.replace(/^www\./i, '');
    const r2 = await crawlAppAdsTxt(alt);
    if (!r2.error && (r2.count || 0) > (best.count || 0)) best = r2;
  }
  return best;
}

async function saveAppAds(pool, bundle, res) {
  if (!pool || !bundle || !res || res.error) return false;
  try {
    await ensureTable(pool);
    await pool.query('UPDATE app_sdk_intel SET app_ads_systems=?, app_ads_checked_at=CURRENT_TIMESTAMP WHERE app_bundle=?',
      [JSON.stringify(res.systems || []), String(bundle).slice(0, 190)]);
    return true;
  } catch (e) { return false; }
}

// ── 按媒体聚合的"广告网络密度"（竞价特征用）──────────────────────────
// 为什么要按 publisher 而不是按 bundle：bid_win_log 里没有 app_bundle 列，
// 但有 publisher。一个媒体旗下 App 接了多少家广告网络，直接反映它的库存竞争程度
// 与变現成熟度 —— 这是很有价值的供给侧信号，而且在线查表零成本。
let _adnet = new Map(), _adnetTs = 0;
// 注意：本模块的函数都是"显式传 pool"风格（没有模块级 _pool），这里保持一致，
// 否则会出现 ReferenceError 直接把服务进程打挂（重启后所有接口 502）。
async function refreshAdnet(pool) {
  if (!pool) return null;
  try {
    await ensureTable(pool);
    const [rows] = await pool.query(
      `SELECT publisher, COUNT(*) apps, AVG(ad_sdk_count) avg_ad, MAX(ad_sdk_count) max_ad
       FROM app_sdk_intel WHERE publisher<>'' GROUP BY publisher`);
    const m = new Map();
    for (const r of rows) m.set(String(r.publisher), { apps: Number(r.apps) || 0, avg: Number(r.avg_ad) || 0, max: Number(r.max_ad) || 0 });
    _adnet = m; _adnetTs = Date.now();
    return m.size;
  } catch (e) { return null; }
}
// 在线查询：该媒体旗下 App 的平均广告 SDK 数（无数据回落 null，由调用方决定默认值）
function adnetOf(publisher) {
  const p = _adnet.get(String(publisher || ''));
  return p ? p.avg : null;
}
function adnetMaxOf(publisher) {
  const p = _adnet.get(String(publisher || ''));
  return p ? p.max : null;
}

// ── L1/L2 融合的 BD 线索评分 ────────────────────────────────────────
// app-ads.txt 里出现的域名 → 已知广告平台。用于判断"这个 App 授权了谁"。
const ADS_TXT_PLATFORMS = [
  ['google.com', 'Google AdMob/AdX'], ['doubleclick.net', 'Google AdX'],
  ['applovin.com', 'AppLovin'], ['unity3d.com', 'Unity Ads'], ['facebook.com', 'Meta AN'],
  ['mintegral.com', 'Mintegral'], ['bytedance.com', 'Pangle'], ['pangle.cn', 'Pangle'],
  ['qq.com', '优量汇'], ['tencent.com', '优量汇'], ['baidu.com', '百度'],
  ['appnexus.com', 'Xandr'], ['xandr.com', 'Xandr'], ['rubiconproject.com', 'Magnite'],
  ['pubmatic.com', 'PubMatic'], ['openx.com', 'OpenX'], ['indexexchange.com', 'Index'],
  ['smartadserver.com', 'Smart'], ['criteo.com', 'Criteo'], ['taboola.com', 'Taboola'],
  ['outbrain.com', 'Outbrain'], ['districtm.io', 'District M'], ['sovrn.com', 'Sovrn'],
  ['teads.com', 'Teads'], ['sharethrough.com', 'ShareThrough'], ['yahoo.com', 'Yahoo'],
  ['amazon.com', 'APS'], ['freewheel.com', 'FreeWheel'], ['spotify.com', 'Spotify'],
  ['adsafety.net', 'IAS'], ['moat.com', 'DoubleVerify'],
];
// 我方 SSP 在 app-ads.txt 里的域名（媒体授权我们时会写这个）
const OUR_DOMAIN = String(process.env.INTEL_OUR_DOMAIN || 'dellai.xyz').toLowerCase();

function platformsOf(systems) {
  const out = [];
  for (const s of (systems || [])) {
    const d = String(s.domain || '').toLowerCase();
    for (const [k, name] of ADS_TXT_PLATFORMS) {
      if (d === k || d.endsWith('.' + k)) { if (out.indexOf(name) < 0) out.push(name); break; }
    }
  }
  return out;
}
function authorizesUs(systems) {
  return (systems || []).some(s => {
    const d = String(s.domain || '').toLowerCase();
    return d === OUR_DOMAIN || d.endsWith('.' + OUR_DOMAIN);
  });
}

// 线索评分：已授权竞品越多 → 变现越成熟、越值得挖；
// 已授权我方 → 已是客户，不再是"线索"（降权）。
// 注意：评分里【没有】品类/eCPM 分位 —— 那需要 L1 商店数据，目前没有，
// 所以宁缺勿滥，不要用一个拍脑袋的权重把结论带偏。
// includeTest=false（默认）时剔除 test 数据：BD 看到"18 个线索"里全是自造的假 App 是灾难性的，
// 会让人误以为真有 18 家公司可联系。真要看测试数据时显式传 includeTest=true。
async function bdLeads(pool, { limit = 200, onlyNew = false, includeTest = false } = {}) {
  if (!pool) return [];
  try {
    await ensureTable(pool);
    const [rows] = await pool.query(
      `SELECT * FROM app_sdk_intel ${includeTest ? '' : "WHERE data_trust<>'test'"} ORDER BY ad_sdk_count DESC, last_seen DESC LIMIT ?`,
      [Number(limit) || 200]);
    return rows.map(r => {
      const systems = Array.isArray(r.app_ads_systems) ? r.app_ads_systems : null;
      const comp = systems ? platformsOf(systems) : [];
      const ours = systems ? authorizesUs(systems) : false;
      const adCount = Number(r.ad_sdk_count) || 0;
      const sdkNames = (r.sdks || []).filter(s => s.kind === 'ad').map(s => s.name);
      // 无 app-ads.txt 数据时只能用 SDK 指纹估一个保守分，并如实标注依据
      let score = 0, basis = '';
      if (systems) {
        score = comp.length * 2 + (ours ? -5 : 3) + (systems.length >= 20 ? 2 : 0);
        basis = 'app-ads.txt(' + systems.length + ' 家授权)';
      } else {
        score = adCount;
        basis = '仅 SDK 指纹(' + adCount + ' 家)';
      }
      const reasons = [];
      if (ours) reasons.push('已授权我方，属存量客户');
      else if (systems) reasons.push('授权了 ' + comp.length + ' 家竞品但未授权我方');
      else reasons.push('未抓到 app-ads.txt，仅有 SDK 指纹');
      if (adCount >= 3) reasons.push('广告 SDK ' + adCount + ' 家，变现成熟');
      if (adCount === 0) reasons.push('无广告 SDK，蓝海库存');
      return {
        bundle: r.app_bundle, name: r.app_name, publisher: r.publisher,
        ad_sdk_count: adCount, sdk_names: sdkNames,
        competitor_platforms: comp, authorizes_us: ours,
        app_ads_total: systems ? systems.length : null,
        lead_score: score, basis, reasons,
        // ── 发行视角（与 BD 视角同一份数据，目标不同）──
        // BD 线索 = 让 App 授权我方变现（轻合作，签约即走）
        // 发行对象 = 我们出钱买量、深度分成甚至收购（重绑定，要评估开发者规模与品类空间）
        store_rating: r.store_rating != null ? Number(r.store_rating) : null,
        store_installs: r.store_installs ? Number(r.store_installs) : null,
        store_industry: r.store_industry || null,
        publishing_score: (() => {
          const inst = Number(r.store_installs) || 0;
          const rating = r.store_rating != null ? Number(r.store_rating) : 0;
          let s = adCount * 2 + comp.length * 1.5;
          const why = [];
          if (adCount >= 3) { why.push('广告 SDK ' + adCount + ' 家，变现已跑通'); }
          if (comp.length >= 5) { why.push('授权 ' + comp.length + ' 家竞品，说明有预算承接能力'); }
          if (rating >= 4) { s += 2; why.push('商店评分 ' + rating.toFixed(1) + '，产品质量过关'); }
          if (inst >= 1000000) { s += 3; why.push('安装量 100 万+，有基本盘'); }
          else if (inst >= 100000) { s += 2; why.push('安装量 10 万+'); }
          else if (inst >= 10000) { s += 1; why.push('安装量 1 万+'); }
          else { why.push('安装量过小或未知，需人工核实'); }
          if (ours) { s -= 5; why.push('已授权我方，属存量客户而非发行对象'); }
          if (adCount === 0) { why.push('无任何广告 SDK，变现空白——适合从零共建'); }
          return { score: Math.max(0, Math.round(s)), reasons: why };
        })(),
        bd_status: r.bd_status || 'new', bd_note: r.bd_note || '', last_seen: r.last_seen,
        data_trust: r.data_trust || 'unverified',
      };
    }).filter(x => !onlyNew || !x.authorizes_us);
  } catch (e) { return []; }
}

// BD 跟进状态：内部销售流程用，不对外
async function setBdStatus(pool, bundle, status, note) {
  if (!pool || !bundle) return false;
  const ok = ['new', 'contacted', 'qualified', 'won', 'lost', 'ignored'];
  if (ok.indexOf(String(status)) < 0) return false;
  try {
    await ensureTable(pool);
    await pool.query('UPDATE app_sdk_intel SET bd_status=?, bd_note=? WHERE app_bundle=?',
      [String(status), String(note || '').slice(0, 500), String(bundle).slice(0, 190)]);
    return true;
  } catch (e) { return false; }
}

// ── 数据可信度判定 ──────────────────────────────────────────────────
// 冷启动阶段最大的风险不是"没数据"，而是"假数据看起来像真数据"。
// 判定规则（宁可标 unverified，不可误标 verified）：
//   · publisher 在 publishers 表里不存在            → test
//   · 对应账号邮箱是测试邮箱（bench.test/example.com 等）→ test
//   · 包名或域名命中压测命名                        → test
//   · 其余已注册且邮箱正常的                        → verified
const TEST_EMAIL = /(bench\.test|example\.(com|org|net)|\.test$|\.invalid$|\.local$|localhost)/i;
const TEST_NAME = /(^|[^a-z])(e2e|bench|reallog|rulepub|bulkpub|ai-demo|sdkdecl|sdkv|sdktest|dbg|acme|duolingo|taboola|spotify)([^a-z]|$)/i;

async function recomputeTrust(pool) {
  if (!pool) return null;
  try {
    await ensureTable(pool);
    const [rows] = await pool.query('SELECT app_bundle, publisher FROM app_sdk_intel');
    const [pubs] = await pool.query('SELECT domain FROM publishers');
    const pubSet = new Set((pubs || []).map(r => String(r.domain || '').toLowerCase()));
    const [accs] = await pool.query("SELECT scope, username FROM accounts WHERE type='publisher' AND status=1");
    const emailByScope = new Map();
    for (const a of accs || []) emailByScope.set(String(a.scope || '').toLowerCase(), String(a.username || ''));

    let verified = 0, test = 0, unverified = 0;
    for (const r of rows) {
      const b = String(r.app_bundle || '').toLowerCase();
      const d = String(r.publisher || '').toLowerCase();
      let trust = 'verified';
      if (TEST_NAME.test(b) || TEST_NAME.test(d)) trust = 'test';
      else if (!d || !pubSet.has(d)) trust = 'test';                    // 域名没注册过 = 凭空造的
      else {
        const em = emailByScope.get(d) || '';
        if (!em || TEST_EMAIL.test(em)) trust = 'test';
      }
      await pool.query('UPDATE app_sdk_intel SET data_trust=? WHERE app_bundle=?', [trust, r.app_bundle]);
      if (trust === 'verified') verified++; else if (trust === 'test') test++; else unverified++;
    }
    return { total: rows.length, verified, test, unverified };
  } catch (e) { return { error: e.message }; }
}

// 批量申报：一个媒体一次提交整个产品线（name/bundle 列表）。
// 为什么要批量：单个手工填报是"1 次人工 = 1 个 App"，而开发者通常有 3~20 个 App。
// 不提供批量入口，覆盖度永远追不上人工成本。
async function declareBatch(pool, publisher, apps) {
  if (!pool || !publisher || !Array.isArray(apps) || !apps.length) return { ok: false, error: 'publisher 和 apps[] 必填' };
  try {
    await ensureTable(pool);
    const out = [];
    for (const a of apps.slice(0, 100)) {
      const bundle = String((a && a.bundle) || '').trim().slice(0, 190);
      if (!bundle) { out.push({ bundle: null, ok: false, error: 'bundle 为空' }); continue; }
      const norm = normalize(a.sdks || []);
      await pool.query(
        `INSERT INTO app_sdk_intel (app_bundle,app_name,publisher,sdks,sdk_count,ad_sdk_count,source,seen_count)
         VALUES (?,?,?,?,?,?, 'self_declared', 1)
         ON DUPLICATE KEY UPDATE
           app_name=COALESCE(NULLIF(VALUES(app_name),''),app_name),
           publisher=COALESCE(NULLIF(VALUES(publisher),''),publisher),
           sdks=CASE WHEN VALUES(sdk_count)=0 THEN sdks ELSE VALUES(sdks) END,
           sdk_count=CASE WHEN VALUES(sdk_count)=0 THEN sdk_count ELSE VALUES(sdk_count) END,
           ad_sdk_count=CASE WHEN VALUES(ad_sdk_count)=0 THEN ad_sdk_count ELSE VALUES(ad_sdk_count) END,
           seen_count=seen_count+1, last_seen=CURRENT_TIMESTAMP`,
        [bundle, String(a.name || '').slice(0, 190), String(publisher).slice(0, 128),
          JSON.stringify(norm.sdks), norm.count, norm.sdks.filter(s => s.kind === 'ad').length]);
      out.push({ bundle, ok: true, sdk_count: norm.count });
    }
    return { ok: true, declared: out.filter(x => x.ok).length, items: out };
  } catch (e) { return { ok: false, error: e.message }; }
}

// 为所有已注册媒体自动抓 app-ads.txt。
// app-ads.txt 是【域名级】的（一个开发者一个文件覆盖他全部 App），
// 所以抓到的结果要挂到该媒体名下所有 App 上——这正是"授权了谁"的信号。
async function crawlForPublishers(pool, { limit = 50, gapMs = 800 } = {}) {
  if (!pool) return { done: 0, ok: 0, fail: 0 };
  let done = 0, ok = 0, fail = 0;
  try {
    // 域名来源：已注册的媒体账号 + 已经申报过 App 的媒体域名
    const [doms] = await pool.query(
      `SELECT DISTINCT scope AS d FROM accounts WHERE type='publisher' AND status=1 AND scope IS NOT NULL AND scope<>''
       UNION SELECT DISTINCT publisher AS d FROM app_sdk_intel WHERE publisher<>'' LIMIT ?`, [Number(limit) || 50]);
    for (const row of doms) {
      const d = String(row.d || '').trim();
      if (!d || d.indexOf('.') < 0) continue;
      done++;
      const r = await crawlAppAdsTxtSmart(d);
      if (r.error || !(r.count > 0)) { fail++; await new Promise(x => setTimeout(x, Number(gapMs) || 500)); continue; }
      // 把结果挂到该媒体名下所有 App
      const [apps] = await pool.query('SELECT app_bundle FROM app_sdk_intel WHERE publisher=?', [d]);
      for (const a of apps) await saveAppAds(pool, a.app_bundle, r);
      // 该域名下还没有 App 记录时，建一条域名级占位，至少把授权关系留下来
      if (!apps.length) {
        await pool.query(
          `INSERT INTO app_sdk_intel (app_bundle,app_name,publisher,app_ads_systems,app_ads_checked_at,source,seen_count)
           VALUES (?,?,?,?,CURRENT_TIMESTAMP,'domain_crawl',1)
           ON DUPLICATE KEY UPDATE app_ads_systems=VALUES(app_ads_systems), app_ads_checked_at=CURRENT_TIMESTAMP, seen_count=seen_count+1`,
          ['domain:' + d, d, d, JSON.stringify(r.systems || [])]);
      }
      ok++;
      await new Promise(x => setTimeout(x, Number(gapMs) || 500));
    }
    return { done, ok, fail };
  } catch (e) { return { done, ok, fail, error: e.message }; }
}

module.exports = {
  AD_SDK_NS, matchNs, normalize, ensureTable, record, declare, lookup, list, stats, crawlAppAdsTxt, saveAppAds,
  refreshAdnet, adnetOf, adnetMaxOf, bdLeads, setBdStatus, ADS_TXT_PLATFORMS, OUR_DOMAIN,
  declareBatch, crawlForPublishers, crawlAppAdsTxtSmart,
  recomputeTrust, TEST_EMAIL, TEST_NAME,
};
