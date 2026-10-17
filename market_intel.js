'use strict';
// market_intel.js —— ② 广告主获客情报
// ──────────────────────────────────────────────────────────────────────────
// 对广告主回答三个问题：这类品类的流量分布在哪些 App、竞争密度如何、建议出价区间。
// 依赖：L1 商店品类（store_intel）+ SDK 指纹（sdk_intel）+ 本站历史成交价（bid_win_log）。
//
// 【冷启动下的诚实边界】成交价分位来自本站真实竞价账本，是真的；
// 但样本量小时分位不稳，所以接口会带回样本数与"是否足以决策"的标记，
// 不让广告主拿 20 个样本的分位去当预算依据。缺数据就说缺，不编。

const INDUSTRIES = ['游戏', '电商', '教育', '金融', '招聘', '医疗', 'SaaS', '房产', '制造', '本地生活'];

// 品类覆盖体检：哪些平台行业有商店品类支撑、哪些没有。
// 为什么需要：招聘/房产/制造是 B2B 垂直行业，App Store 里【没有】对应分类
// （招聘 App 散在 Business、房产散在 Lifestyle、制造几乎没有 C 端 App）。
// 不告诉用户这件事，他们会在 ② 里对着一个空表格以为系统坏了。
const INDUSTRY_COVERAGE = {
  '游戏': { genres: 20, status: 'ok', note: '商店品类丰富，覆盖最好' },
  '电商': { genres: 5, status: 'ok', note: 'Shopping / Catalogs' },
  '教育': { genres: 10, status: 'ok', note: 'Education / Reference / Kids' },
  '金融': { genres: 2, status: 'thin', note: '仅 Finance，覆盖偏薄' },
  '医疗': { genres: 6, status: 'ok', note: 'Medical / Health & Fitness' },
  'SaaS': { genres: 9, status: 'ok', note: 'Business / Productivity / Developer Tools' },
  '本地生活': { genres: 37, status: 'ok', note: '覆盖最杂，需靠关键词收敛' },
  '工具': { genres: 6, status: 'ok', note: 'Utilities / Photo & Video 等' },
  '招聘': { genres: 0, status: 'none', note: '商店无对应分类；招聘类 App 散落在 Business，靠商店元数据选不到量' },
  '房产': { genres: 0, status: 'none', note: '商店无对应分类；房产类 App 散落在 Lifestyle / News' },
  '制造': { genres: 0, status: 'none', note: 'B2B 行业，几乎没有 C 端 App，商店元数据覆盖不到' },
};

async function ensureCols(pool) {
  // store_intel 的列要先就位（L1 是前置）
  try { await require('./store_intel').ensureCols(pool); } catch (e) {}
}

// 关键词兜底：招聘/房产/制造在商店品类里【没有】对应分类，
// 靠 App 名称 / 开发者名里的关键词捞回来一部分（有噪声，但比空表格好）。
const INDUSTRY_KEYWORDS = {
  '招聘': ['招聘', '求职', '找工作', '人才', 'job', 'career', 'recruit', 'hr'],
  '房产': ['房产', '买房', '租房', '二手房', '楼盘', '家装', 'property', 'real estate', 'housing'],
  '制造': ['制造', '工厂', '工业', '生产', '供应链', 'manufactur', 'factory', 'supply chain', 'mes', 'erp'],
  '金融': ['金融', '理财', '贷款', '信用卡', '记账', '证券', '基金', '保险', 'finance', 'loan', 'bank', 'invest'],
  '医疗': ['医疗', '健康', '问诊', '挂号', '药', 'medical', 'health', 'clinic'],
  '教育': ['教育', '学习', '课程', '单词', '考试', 'education', 'learn', 'course', 'study'],
  '电商': ['电商', '购物', '商城', '海淘', '优惠券', 'shop', 'shopping', 'store', 'deal'],
  'SaaS': ['办公', '协作', '文档', '日程', 'email', 'office', 'productivity', 'workspace', 'team'],
  '本地生活': ['外卖', '美食', '出行', '打车', '旅游', '酒店', '生活', 'food', 'travel', 'local', 'life'],
  '游戏': ['游戏', 'game', 'play', 'puzzle', 'rpg', 'slg'],
};

// 品类覆盖体检：把"能不能靠商店元数据选量"讲清楚，避免用户对着空表发呆
function categoryCoverage() {
  return INDUSTRIES.map(i => {
    const c = INDUSTRY_COVERAGE[i] || { genres: 0, status: 'none', note: '未评估' };
    return { industry: i, store_genres: c.genres, status: c.status, note: c.note };
  });
}

// 某品类下的 App 清单 + 竞争密度
async function appsInCategory(pool, industry, { limit = 100 } = {}) {
  if (!pool || !industry) return [];
  try {
    await ensureCols(pool);
    // ① 先按映射后的行业精确匹配；② 再按关键词兜底（招聘/房产/制造这类没有商店分类的行业靠它捞）
    const kws = INDUSTRY_KEYWORDS[industry] || [];
    const kwCond = kws.map(() => '(app_name LIKE ? OR store_developer LIKE ?)').join(' OR ');
    const kwArgs = [];
    kws.forEach(k => { kwArgs.push('%' + k + '%', '%' + k + '%'); });
    const [rows] = await pool.query(
      `SELECT app_bundle, app_name, publisher, store_industry, store_category, store_rating, store_installs,
              ad_sdk_count, sdks, app_ads_systems, seen_count, last_seen
       FROM app_sdk_intel
       WHERE store_industry=? ${kwCond ? 'OR ' + kwCond : ''}
       ORDER BY store_installs DESC, ad_sdk_count DESC, seen_count DESC LIMIT ?`,
      [String(industry)].concat(kwArgs, [Number(limit) || 100]));
    return rows.map(r => {
      const systems = Array.isArray(r.app_ads_systems) ? r.app_ads_systems : [];
      const adSdks = (r.sdks || []).filter(s => s.kind === 'ad').map(s => s.name);
      // 这条是"精确行业命中"还是"关键词兜底命中"——后者有噪声，UI 要标出来
      const exact = String(r.store_industry || '') === String(industry);
      return {
        bundle: r.app_bundle, name: r.app_name, publisher: r.publisher,
        store_industry: r.store_industry || null, store_category: r.store_category || null,
        matched_by: exact ? 'industry' : 'keyword',
        store_rating: r.store_rating != null ? Number(r.store_rating) : null,
        store_installs: r.store_installs ? Number(r.store_installs) : null,
        ad_sdk_count: Number(r.ad_sdk_count) || 0, ad_sdk_names: adSdks,
        authorized_platforms: systems.length,
        impressions: r.seen_count || 1, last_seen: r.last_seen,
        // 竞争密度：广告 SDK 数 + 授权平台数，越高说明这个 App 的库存越抢手
        competition: (Number(r.ad_sdk_count) || 0) + systems.length,
      };
    });
  } catch (e) { return []; }
}

// 建议出价区间：本站历史成交价分位（CPM 元），按广告形态拆分
async function bidRanges(pool, { country = 'CN', format = '' } = {}) {
  if (!pool) return [];
  try {
    const where = ['billable=1', 'is_test=0', 'price_micros>0'];
    const args = [];
    if (country) { where.push('country=?'); args.push(String(country)); }
    if (format) { where.push('ad_format=?'); args.push(String(format).toLowerCase()); }
    const [rows] = await pool.query(
      `SELECT LOWER(ad_format) fmt, country,
              COUNT(*) n,
              PERCENTILE_CONT(0.25) WITHIN GROUP (ORDER BY price_micros) OVER (PARTITION BY LOWER(ad_format)) p25,
              PERCENTILE_CONT(0.50) WITHIN GROUP (ORDER BY price_micros) OVER (PARTITION BY LOWER(ad_format)) p50,
              PERCENTILE_CONT(0.75) WITHIN GROUP (ORDER BY price_micros) OVER (PARTITION BY LOWER(ad_format)) p75,
              PERCENTILE_CONT(0.90) WITHIN GROUP (ORDER BY price_micros) OVER (PARTITION BY LOWER(ad_format)) p90
       FROM bid_win_log WHERE ${where.join(' AND ')}
       GROUP BY LOWER(ad_format), country LIMIT 50`, args);
    // MySQL 8 的窗口函数已在上面算好；为兼容低版本，退化成手动分位
    if (rows && rows.length && rows[0].p25 != null) {
      return rows.map(r => ({
        format: r.fmt, country: r.country, samples: Number(r.n) || 0,
        p25_cpm: +(Number(r.p25) / 1e6 * 1000).toFixed(3), p50_cpm: +(Number(r.p50) / 1e6 * 1000).toFixed(3),
        p75_cpm: +(Number(r.p75) / 1e6 * 1000).toFixed(3), p90_cpm: +(Number(r.p90) / 1e6 * 1000).toFixed(3),
        reliable: (Number(r.n) || 0) >= 100,
      }));
    }
  } catch (e) { /* 低版本 MySQL 没有窗口函数时走下面这条路 */ }
  // 退化路径：取原始值在内存里算分位
  try {
    const where = ['billable=1', 'is_test=0', 'price_micros>0'];
    const args = [];
    if (country) { where.push('country=?'); args.push(String(country)); }
    if (format) { where.push('ad_format=?'); args.push(String(format).toLowerCase()); }
    const [rows] = await pool.query(
      `SELECT LOWER(ad_format) fmt, price_micros FROM bid_win_log WHERE ${where.join(' AND ')} LIMIT 200000`, args);
    const byFmt = new Map();
    for (const r of rows) {
      const k = String(r.fmt || 'unknown');
      if (!byFmt.has(k)) byFmt.set(k, []);
      byFmt.get(k).push(Number(r.price_micros) || 0);
    }
    const out = [];
    for (const [fmt, arr] of byFmt) {
      arr.sort((a, b) => a - b);
      const q = (p) => arr[Math.min(arr.length - 1, Math.floor(p * arr.length))] || 0;
      out.push({
        format: fmt, country: country || 'ALL', samples: arr.length,
        p25_cpm: +(q(0.25) / 1e6 * 1000).toFixed(3), p50_cpm: +(q(0.50) / 1e6 * 1000).toFixed(3),
        p75_cpm: +(q(0.75) / 1e6 * 1000).toFixed(3), p90_cpm: +(q(0.90) / 1e6 * 1000).toFixed(3),
        reliable: arr.length >= 100,
      });
    }
    return out.sort((a, b) => b.samples - a.samples);
  } catch (e) { return []; }
}

async function report(pool, { industry, country = 'CN' } = {}) {
  const apps = await appsInCategory(pool, industry);
  const bids = await bidRanges(pool, { country });
  const withStore = apps.filter(a => a.store_industry).length;
  const noStore = apps.length - withStore;
  return {
    industry: industry || '(全部)',
    country,
    apps_total: apps.length,
    apps_with_store_meta: withStore,
    apps_missing_store_meta: noStore,
    // 冷启动标记：品类覆盖不足时不要拿这份报告当决策依据
    data_sufficient: apps.length >= 20 && withStore >= 10,
    apps,
    bid_ranges: bids,
    category_coverage: categoryCoverage().find(c => c.industry === industry) || null,
    note: '成交价分位来自本站真实竞价账本；样本 <100 的行标记为不可靠，不要用于预算决策。',
  };
}

// 数据资产盘点：把"广告业务作为数据源"的产出量化。
// 为什么重要： Appluck 卖掉广告层是因为数据资产已攒完；我们还没攒完，
// 所以需要一个仪表盘回答"我们离能卖数据服务还差多少"。
async function assets(pool) {
  const zero = { apps: 0, with_fingerprint: 0, with_app_ads: 0, with_store_meta: 0, with_installs: 0,
    real_apps: 0, bid_samples: 0, click_samples: 0, conv_samples: 0, publishers: 0, cross_links: 0 };
  if (!pool) return zero;
  try {
    await ensureCols(pool);
    const [[a]] = await pool.query(
      `SELECT COUNT(*) apps,
              SUM(CASE WHEN sdk_count>0 THEN 1 ELSE 0 END) with_fingerprint,
              SUM(CASE WHEN app_ads_systems IS NOT NULL AND JSON_LENGTH(app_ads_systems)>0 THEN 1 ELSE 0 END) with_app_ads,
              SUM(CASE WHEN store_fetched_at IS NOT NULL THEN 1 ELSE 0 END) with_store_meta,
              SUM(CASE WHEN store_installs>0 THEN 1 ELSE 0 END) with_installs,
              COUNT(DISTINCT publisher) publishers
       FROM app_sdk_intel`);
    const [[b]] = await pool.query(
      `SELECT COUNT(*) bid_samples FROM bid_win_log WHERE billable=1 AND is_test=0`);
    const [[c]] = await pool.query(`SELECT COUNT(*) n FROM conv_log WHERE type='click'`);
    const [[d]] = await pool.query(`SELECT COUNT(*) n FROM conv_log WHERE type='conversion'`);
    const [[x]] = await pool.query(`SELECT COUNT(*) n FROM cross_link`).catch(() => [{ n: 0 }]);
    const withMeta = Number(a.with_store_meta) || 0;
    // 三道闸门（对应"什么时候能对外卖数据服务"）
    const gates = [
      { name: '≥100 个真实 App 有 SDK 指纹', now: Number(a.with_fingerprint) || 0, need: 100, ok: (Number(a.with_fingerprint) || 0) >= 100 },
      { name: '≥50 个 App 有 app-ads.txt 抓取结果', now: Number(a.with_app_ads) || 0, need: 50, ok: (Number(a.with_app_ads) || 0) >= 50 },
      { name: '≥30 个 App 有商店元数据（L1）', now: withMeta, need: 30, ok: withMeta >= 30 },
    ];
    return {
      apps: Number(a.apps) || 0,
      with_fingerprint: Number(a.with_fingerprint) || 0,
      with_app_ads: Number(a.with_app_ads) || 0,
      with_store_meta: withMeta,
      with_installs: Number(a.with_installs) || 0,
      publishers: Number(a.publishers) || 0,
      bid_samples: Number(b.bid_samples) || 0,
      click_samples: Number(c.n) || 0,
      conv_samples: Number(d.n) || 0,
      cross_links: Number(x.n) || 0,
      gates,
      ready_to_sell_data: gates.every(g => g.ok),
    };
  } catch (e) { return Object.assign(zero, { error: e.message }); }
}

module.exports = { INDUSTRIES, appsInCategory, bidRanges, report, categoryCoverage, assets, INDUSTRY_KEYWORDS };
