'use strict';
// store_intel.js —— L1 商店元数据（免费版）
// ──────────────────────────────────────────────────────────────────────────
// 四层情报体系里的 L1：包名 / 品类 / 评分 / 安装量。用于 BD 线索排序与广告主选 App。
//
// 【免费渠道，两个都接】
//   ① iTunes Search API：官方免费、无需 key、无 ToS 风险，iOS 全覆盖。
//      https://itunes.apple.com/search?media=software&entity=software&country=cn&term=...
//   ② Google Play 详情页：没有免费官方 API，只能解析网页。
//      ⚠ 违反 Google ToS，且页面结构随时会变。所以：默认关闭，手动触发，解析失败静默降级，
//        绝不放进常驻爬虫。等需求验证清楚再评估采购（$450/月那档）。
//
// 设计原则：**不做常驻爬虫**。品类/评分只用于 BD 排序与广告主选量，一天一次足够。
// 这里只提供"按需抓一个 / 小批量补全（带间隔与并发上限）"，不提供"全量日更"。

const GENRE_TO_INDUSTRY = {
  'games': '游戏', 'game': '游戏', '游戏': '游戏',
  'shopping': '电商', '电商': '电商', 'food & drink': '本地生活', '餐饮美食': '本地生活',
  'travel': '本地生活', '旅游': '本地生活', 'local life': '本地生活', '生活': '本地生活',
  'business': 'SaaS', '商务': 'SaaS', 'productivity': 'SaaS', '效率': 'SaaS',
  'developer tools': 'SaaS', 'utilities': '工具', '工具': '工具',
  'education': '教育', '教育': '教育', 'reference': '教育', 'book': '教育', '图书': '教育',
  'finance': '金融', '财务': '金融', 'medical': '医疗', '医疗': '医疗',
  'health & fitness': '医疗', '健康健美': '医疗',
  'photo & video': '工具', '摄影与录像': '工具',
  'social networking': '本地生活', '社交': '本地生活', 'music': '本地生活', '音乐': '本地生活',
  'news': '本地生活', '新闻': '本地生活', 'weather': '工具', '天气': '工具',
  'navigation': '工具', '导航': '工具', 'lifestyle': '本地生活', '生活风格': '本地生活',
  'sports': '本地生活', '体育': '本地生活', 'graphics & design': 'SaaS', '设计': 'SaaS',
  'entertainment': '本地生活', '娱乐': '本地生活', 'magazines & newspapers': '本地生活', '杂志报纸': '本地生活',
  'catalogs': '电商', '商品指南': '电商', 'stickers': '本地生活', '贴纸': '本地生活',
};
function toIndustry(genre) {
  const g = String(genre || '').trim().toLowerCase();
  if (!g) return null;
  if (GENRE_TO_INDUSTRY[g]) return GENRE_TO_INDUSTRY[g];
  for (const k of Object.keys(GENRE_TO_INDUSTRY)) if (g.indexOf(k) >= 0) return GENRE_TO_INDUSTRY[k];
  return null;
}

const TIMEOUT = () => Number(process.env.STORE_INTEL_TIMEOUT_MS || 8000);

async function jget(url) {
  const ctl = new AbortController();
  const t = setTimeout(() => ctl.abort(), TIMEOUT());
  try {
    const r = await fetch(url, { signal: ctl.signal, headers: { 'User-Agent': 'Mozilla/5.0 (compatible; adtech-intel/1.0)' }, redirect: 'follow' });
    if (!r.ok) return { error: 'HTTP ' + r.status };
    return { text: await r.text() };
  } catch (e) { return { error: String(e && e.message || e) }; } finally { clearTimeout(t); }
}

// ① iTunes：官方免费接口
async function fetchItunes(name, country = 'cn', wantBundle) {
  if (!name) return { error: 'name required' };
  const url = 'https://itunes.apple.com/search?media=software&entity=software&limit=5&country='
    + encodeURIComponent(country) + '&term=' + encodeURIComponent(String(name).slice(0, 80));
  const r = await jget(url);
  if (r.error) return r;
  try {
    const j = JSON.parse(r.text);
    const hits = (j.results || []).filter(x => x.kind === 'software');
    if (!hits.length) return { error: '未找到' };
    // 在返回结果里找 bundleId 精确匹配的那个，而不是无脑取 hits[0]。
    // 按名称模糊搜索时，搜 "Duolingo" 第一个结果可能不是 Duolingo 本体；
    // 取第一个就把别的 App 的信息当成查询结果 —— 那是制造假情报。
    const want = String(wantBundle || '').toLowerCase();
    let h = want ? (hits.find(x => String(x.bundleId || '').toLowerCase() === want) || null) : null;
    let matched = !!h;
    if (!h) { h = hits[0]; }
    return {
      source: 'itunes', found: true, store_name: h.trackName || '', developer: h.artistName || '',
      bundle_id: h.bundleId || '', track_id: h.trackId || null, bundle_matched: matched,
      category: h.primaryGenreName || '', industry: toIndustry(h.primaryGenreName),
      rating: h.averageUserRating != null ? Number(h.averageUserRating) : null,
      rating_count: h.userRatingCount != null ? Number(h.userRatingCount) : null,
      installs: null, // iTunes 不提供安装量
      store_url: h.trackViewUrl || '', country: String(country).toUpperCase(),
    };
  } catch (e) { return { error: '解析失败: ' + e.message }; }
}

// ② Google Play 页面解析（ToS 风险，仅手动触发）
function parsePlay(html) {
  const g = (re) => { const m = html.match(re); return m ? m[1] : null; };
  const genre = g(/itemprop="genre"[^>]*>([^<]+)</) || g(/"genre"\s*:\s*"([^"]+)"/);
  const rating = g(/\[\[\["([\d.]+)"\],\[\s*"([\d., KM]+)"\s*\]\]/) || null;
  const ratingAlt = g(/aria-label="([\d.]+) 分（满分 5 分）/);
  const installs = g(/([\d,]+[+\s]*)?(?:次)?下载/) || g(/"installs"\s*:\s*"?([\d,]+)"?/);
  const dev = g(/<a[^>]*href="\/store\/apps\/developer[^"]*"[^>]*>([^<]+)</) || g(/"developer"\s*:\s*"([^"]+)"/);
  return {
    category: genre ? genre.trim() : null,
    rating: ratingAlt ? Number(ratingAlt) : (rating ? Number(rating) : null),
    installs: installs ? String(installs).replace(/[^\d]/g, '') : null,
    developer: dev ? dev.trim() : null,
  };
}
async function fetchPlay(bundle) {
  if (!bundle) return { error: 'bundle required' };
  const url = 'https://play.google.com/store/apps/details?id=' + encodeURIComponent(String(bundle).slice(0, 120))
    + '&hl=zh_CN&gl=CN';
  const r = await jget(url);
  if (r.error) return r;
  try {
    const p = parsePlay(r.text);
    if (!p.category && !p.installs) return { error: '页面结构已变或未上架' };
    return {
      source: 'google_play', found: true, store_name: '', developer: p.developer || '',
      category: p.category || '', industry: toIndustry(p.category),
      rating: p.rating, rating_count: null, installs: p.installs ? Number(p.installs) : null,
      store_url: url, country: 'CN',
    };
  } catch (e) { return { error: '解析失败: ' + e.message }; }
}

// 统一入口：优先 iTunes（免费合规），失败再试 Play（手动触发时）
async function fetchStore({ bundle, name, country = 'cn', allowPlay = false }) {
  let r = await fetchItunes(name || bundle, country, bundle);
  if (r && r.found) return r;
  if (allowPlay) {
    const p = await fetchPlay(bundle);
    if (p && p.found) return p;
    return { error: (r && r.error) || (p && p.error) || '未找到' };
  }
  return { error: (r && r.error) || '未找到', itunes_error: r && r.error };
}

async function ensureCols(pool) {
  const want = [
    ['store_name', "VARCHAR(190) DEFAULT ''"],
    ['store_developer', "VARCHAR(190) DEFAULT ''"],
    ['store_category', "VARCHAR(64) DEFAULT ''"],
    ['store_industry', "VARCHAR(32) DEFAULT ''"],
    ['store_rating', "DECIMAL(3,2) NULL"],
    ['store_rating_count', "INT DEFAULT 0"],
    ['store_installs', "BIGINT DEFAULT 0"],
    ['store_country', "VARCHAR(8) DEFAULT ''"],
    ['store_url', "VARCHAR(500) DEFAULT ''"],
    ['store_source', "VARCHAR(24) DEFAULT ''"],
    ['store_fetched_at', "TIMESTAMP NULL"],
  ];
  try {
    const [cols] = await pool.query("SELECT COLUMN_NAME FROM information_schema.COLUMNS WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME='app_sdk_intel'");
    const have = new Set(cols.map(c => c.COLUMN_NAME));
    for (const [c, ddl] of want) if (!have.has(c)) await pool.query('ALTER TABLE app_sdk_intel ADD COLUMN ' + c + ' ' + ddl);
  } catch (e) { /* ignore */ }
}

async function apply(pool, bundle, rec) {
  if (!pool || !bundle || !rec || !rec.found) return false;
  try {
    await ensureCols(pool);
    await pool.query(
      `UPDATE app_sdk_intel SET store_name=?, store_developer=?, store_category=?, store_industry=?,
        store_rating=?, store_rating_count=?, store_installs=?, store_country=?, store_url=?, store_source=?, store_fetched_at=CURRENT_TIMESTAMP
       WHERE app_bundle=?`,
      [rec.store_name || '', rec.developer || '', rec.category || '', rec.industry || '',
        rec.rating, rec.rating_count || 0, rec.installs || 0, rec.country || '', rec.store_url || '',
        rec.source || '', String(bundle).slice(0, 190)]);
    return true;
  } catch (e) { return false; }
}

// 小批量补全：带间隔 + 数量上限，避免把免费接口打挂或被封
async function backfill(pool, { limit = 20, gapMs = 1200, allowPlay = false, country = 'cn' } = {}) {
  if (!pool) return { done: 0, ok: 0, fail: 0 };
  try {
    await ensureCols(pool);
    const [rows] = await pool.query(
      `SELECT app_bundle, app_name FROM app_sdk_intel
       WHERE (store_fetched_at IS NULL OR store_fetched_at < NOW() - INTERVAL 7 DAY) AND app_name<>''
       ORDER BY ad_sdk_count DESC, last_seen DESC LIMIT ?`, [Number(limit) || 20]);
    let ok = 0, fail = 0;
    for (const r of rows) {
      const rec = await fetchStore({ bundle: r.app_bundle, name: r.app_name, country, allowPlay });
      if (rec && rec.found && await apply(pool, r.app_bundle, rec)) ok++; else fail++;
      await new Promise(x => setTimeout(x, Number(gapMs) || 1000));
    }
    return { done: rows.length, ok, fail };
  } catch (e) { return { done: 0, ok: 0, fail: 0, error: e.message }; }
}

module.exports = { GENRE_TO_INDUSTRY, toIndustry, fetchItunes, fetchPlay, fetchStore, ensureCols, apply, backfill };
