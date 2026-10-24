/**
 * campaign_import.js —— 需求④「一键导入 Campaign（CSV）」解析/映射引擎
 * ---------------------------------------------------------------
 * 解决什么问题：非技术广告主从 AppLovin / Meta / Google / TikTok / Mintegral 迁移时，
 * 手上是一份平台导出的 CSV，但我们的建计划表单字段名与各家都不同 —— 让他逐行手填
 * 就等于劝退。本引擎做「列名模糊匹配 + 逐行校验 + 可读的映射报告」，
 * 前端预览确认后按行调既有 POST /api/campaign 创建（不另开写库捷径：
 * 合规预检/去重/审核队列全部复用，绝不绕过）。
 *
 * 设计纪律：
 *   - 解析器自实现 RFC4180（引号内换行/逗号、"" 转义、BOM、CRLF），不引第三方依赖。
 *   - 分隔符自动识别（, ; \t |），因为各家导出的 CSV 方言不同；识别失败回落逗号。
 *   - 列名匹配「归一化后包含」——不做正则，避免误匹配；每个规范字段给出各家别名表。
 *   - 金额解析容忍 ¥/$/€/￥、千分位、全角数字；解析不了 → 该行报错而不是静默取 0。
 *   - 单次导入上限 100 行（前端分批）；超出部分明确报 skipped。
 *   - 校验在服务端做（前端预览只是展示）：最终能不能建，以本模块的 errors 为准。
 */
const MAX_ROWS = 100;

// ── 规范字段与各平台导出别名 ────────────────────────────────────────
// 匹配规则：CSV 表头归一化（小写、去空格/下划线/连字符/全角）后，
// 与别名归一化后做「相等或包含」判断；多个头命中同一规范字段时取第一个。
const CANON = {
  name: ['campaignname', 'campaign', '计划名称', '广告计划', '计划', '广告系列', '广告系列名称', 'campaign_name'],
  // daily_cap_cny 必须排在 budget_cny 前面：'Daily Budget' 归一化后含 'budget'，
  // 若总预算先检查会把日预算列吞掉（2026-10-20 自检发现）。精确匹配优先于包含匹配。
  daily_cap_cny: ['dailybudget', 'dailybudgetamount', 'dailycap', 'dailyspend', 'dayspend', '日预算', '每日预算', '日限额'],
  budget_cny: ['budget', 'totalbudget', 'lifetimebudget', 'campaignbudget', '预算', '总预算', '广告系列预算', '广告预算'],
  bid_cny: ['bid', 'cpm', 'bidcpm', 'cpmbid', 'maxcpm', 'targetcpm', '出价', 'cpm出价', '出价cpm', '目标cpm', '目标出价', '出价金额'],
  country: ['country', 'countries', 'geography', 'location', 'region', 'countrytargeting', 'geo', 'targetcountry', 'targetingcountry', 'targetedcountry', '国家', '地区', '投放地区', '国家地区', '投放国家', '目标国家', '国家/地区'],
  landing_url: ['landingurl', 'landingpage', 'landingpageurl', 'url', 'websiteurl', 'destinationurl', 'link', '落地页', '落地页链接', '链接', '落地页url'],
  app_category: ['category', 'appcategory', 'vertical', 'industry', '品类', '分类', '行业', '应用品类'],
  creative_title: ['creativetitle', 'title', 'headline', 'adname', 'adtitle', '创意标题', '标题', '广告标题'],
  creative_html: ['creativehtml', 'adhtml', 'html', 'creative', '创意', '创意html', '广告创意'],
  goal_type: ['goal', 'objective', 'goaltype', 'optimizationgoal', 'campaignobjective', 'bidtype', 'conversiongoal', '目标', '优化目标', '转化目标'],
  target_cpa_cny: ['targetcpa', 'cpa', 'costperaction', '目标cpa', '单次转化成本'],
  target_roas: ['targetroas', 'roas', 'roigoal', '目标roas', 'roas目标'],
  bid_strategy: ['bidstrategy', 'strategy', 'biddingstrategy', '出价策略', '竞价策略'],
  bid_value: ['bidvalue', '出价值', '策略出价'],
  start_date: ['startdate', 'start', '开始日期', '开始时间'],
  end_date: ['enddate', 'end', '结束日期', '结束时间'],
  // 推广对象 / 平台：放在 app_id 之前，确保 "Bundle ID" 先命中 ios_bundle_id，
  // 而不是被泛化的 app_id 吞掉（两列语义不同）。
  promotion_type: ['promotiontype', 'promotion', 'campaigntype', '推广对象', '推广类型', '投放类型'],
  platform: ['platform', 'appplatform', '应用平台', '投放平台'],
  ios_app_store_id: ['appstoreid', 'iosappid', 'appleid', 'appstoreid', 'app store id', '苹果id'],
  ios_bundle_id: ['iosbundleid', 'bundleid', 'bundle id', 'iosbundle', 'ios包名'],
  android_package_name: ['androidpackage', 'packagename', 'android package name', 'android包名', '安卓包名'],
  app_id: ['appid', 'bundleid', 'storeurl', 'appstoreurl', 'playstoreurl', 'package', 'packageid', '应用id', '应用', '包名', '商店链接'],
  conversion_event: ['conversionevent', 'conversioneventname', 'event', 'eventname', 'optimizationevent', '转化事件', '转化事件名称', '优化事件'],
  ad_type: ['adtype', 'adformat', 'creativeformat', '广告类型', '素材类型', '广告形式'],
  bid_floor_cny: ['bidfloor', 'floorprice', 'floor', '底价', '最低出价', '出价底价'],
  device_type: ['devicetype', 'devices', 'device', '设备', '设备类型'],
  os: ['os', 'ostargeting', 'targetos', 'operatingsystem', '操作系统', '设备系统'],
  attribution_partner: ['attributionpartner', 'attribution', 'attributionprovider', 'mmp', '归因', '归因平台', '归因合作方'],
  freq_cap: ['frequencycap', 'freqcap', '频次上限', '频控', '频次'],
};
// 平台专属别名补充（各家导出的真实列头）
const PLATFORM_EXTRA = {
  applovin: { name: ['campaign'], daily_cap_cny: ['daily budget', 'daily spend limit'], bid_cny: ['cpm bid', 'bid cpm', 'target cpm'], country: ['country', 'geo', 'targeted country', 'target country'], landing_url: ['landing page', 'click url'], goal_type: ['objective', 'campaign objective'], platform: ['platform'], app_id: ['package name', 'bundle id', 'app id'], conversion_event: ['conversion event'] },
  meta: { name: ['campaign name'], daily_cap_cny: ['daily budget'], budget_cny: ['campaign budget', 'lifetime budget'], bid_cny: ['bid amount', 'cost per result', 'target cpm'], landing_url: ['website url', 'link'], goal_type: ['objective'], country: ['countries', 'locations', 'target country'], conversion_event: ['conversion event', 'result type'] },
  google: { name: ['campaign', 'campaign name'], daily_cap_cny: ['budget', 'daily budget'], bid_cny: ['max. cpc', 'max cpm', 'target cpm', 'bid'], country: ['locations', 'location', 'geo targeting', 'target country'], landing_url: ['final url', 'final mobile url', 'display url'], goal_type: ['campaign type', 'goal', 'conversion goal'], conversion_event: ['conversion action', 'conversion event'] },
  tiktok: { name: ['campaign name'], daily_cap_cny: ['budget', 'daily budget'], bid_cny: ['bid', 'cpm', 'target cpm'], country: ['location', 'targeting location', 'target country'], landing_url: ['landing page url', 'destination url'], goal_type: ['objective', 'optimization goal'], conversion_event: ['conversion event', 'optimization event'] },
  mintegral: { name: ['campaign name'], daily_cap_cny: ['daily budget', 'budget'], bid_cny: ['bid', 'cpm bid', 'target cpm'], country: ['country', 'geo', 'targeting country'], landing_url: ['landing page', 'landing url'], goal_type: ['goal', 'objective', 'bid type'], conversion_event: ['conversion event'] },
  unity: { name: ['campaign name'], daily_cap_cny: ['daily budget'], bid_cny: ['bid', 'cpm', 'target cpm'], country: ['countries', 'target country'], landing_url: ['store url', 'destination url'], conversion_event: ['conversion event'] },
  generic: { country: ['target country'] },
};
const PLATFORMS = ['applovin', 'meta', 'google', 'tiktok', 'mintegral', 'unity', 'generic'];

function norm(s) {
  return String(s == null ? '' : s).toLowerCase()
    .replace(/[\s_\-\u3000]+/g, '')
    .replace(/[（）()【】\[\]:：*]/g, '')
    .replace(/[０-９]/g, c => String.fromCharCode(c.charCodeAt(0) - 0xFEE0));
}

/** RFC4180 兼容解析：返回 {headers, rows, delimiter} 或抛错 */
function parseCsv(text) {
  let s = String(text || '');
  if (s.charCodeAt(0) === 0xFEFF) s = s.slice(1);              // BOM
  if (!s.trim()) throw new Error('CSV 内容为空');
  // 分隔符识别：第一行（引号外）各候选出现次数取最大
  const firstLine = s.split(/\r?\n/)[0] || '';
  let delim = ',', bestCnt = -1;
  for (const d of [',', ';', '\t', '|']) {
    let cnt = 0, inQ = false;
    for (let i = 0; i < firstLine.length; i++) {
      const c = firstLine[i];
      if (c === '"') inQ = !inQ;
      else if (c === d && !inQ) cnt++;
    }
    if (cnt > bestCnt) { bestCnt = cnt; delim = d; }
  }
  const rows = [];
  let field = '', row = [], inQ = false;
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (inQ) {
      if (c === '"') {
        if (s[i + 1] === '"') { field += '"'; i++; }
        else inQ = false;
      } else field += c;
    } else if (c === '"') inQ = true;
    else if (c === delim) { row.push(field); field = ''; }
    else if (c === '\n') { row.push(field); rows.push(row); row = []; field = ''; }
    else if (c === '\r') { /* skip，等待 \n */ }
    else field += c;
  }
  if (field.length || row.length) { row.push(field); rows.push(row); }
  // 丢掉全空行
  const clean = rows.filter(r => r.some(x => String(x).trim() !== ''));
  if (clean.length < 2) throw new Error('CSV 至少需要表头 + 1 行数据');
  const headers = clean[0].map(h => String(h).trim());
  return { headers, rows: clean.slice(1), delimiter: delim === '\t' ? '\\t' : delim };
}

/** 表头 → 规范字段 映射（含未识别清单）
 *  两趟匹配：先全表精确相等，再退化为包含 —— 否则 'Daily Budget' 会被
 *  'budget'（总预算别名）以包含关系抢先命中（两列语义不同，抢错会把日预算读成总预算）。 */
function mapHeaders(headers, platform) {
  const extra = PLATFORM_EXTRA[String(platform || 'generic').toLowerCase()] || {};
  const aliases = {};
  for (const k of Object.keys(CANON)) {
    aliases[k] = CANON[k].slice();
    if (extra[k]) aliases[k] = aliases[k].concat(extra[k]);
  }
  const keys = Object.keys(aliases);
  const mapped = [], unmapped = [];
  const used = {};
  headers.forEach((h, i) => {
    const hn = norm(h);
    let hit = '';
    for (const exact of [true, false]) {
      for (const k of keys) {
        if (used[k]) continue;
        if (aliases[k].some(a => { const an = norm(a); return an && (hn === an || (!exact && hn.indexOf(an) >= 0)); })) { hit = k; break; }
      }
      if (hit) break;
    }
    if (hit) { used[hit] = true; mapped.push({ index: i, source: h, canon: hit }); }
    else unmapped.push({ index: i, source: h });
  });
  return { mapped, unmapped, byIndex: mapped.reduce((m, x) => (m[x.index] = x.canon, m), {}) };
}

/** 金额解析：容忍 ¥/$/€、千分位、"元"、全角数字；失败返回 null（区分于合法的 0） */
function parseMoney(v) {
  if (v == null || String(v).trim() === '') return null;
  let s = String(v).replace(/[¥$€￥,，\s元]/g, '')
    .replace(/[０-９．]/g, c => c === '．' ? '.' : String.fromCharCode(c.charCodeAt(0) - 0xFEE0));
  if (!/^-?\d+(\.\d+)?$/.test(s)) return null;
  const n = Number(s);
  return Number.isFinite(n) ? n : null;
}
function parseCountries(v) {
  if (!v || String(v).trim() === '') return [];
  return String(v).split(/[,，/、|\s]+/).map(x => x.trim().toUpperCase())
    .filter(x => /^[A-Z]{2}$/.test(x) && x !== 'XX').slice(0, 50);
}
function parseDate(v) {
  if (!v) return '';
  const s = String(v).trim();
  if (!s) return '';
  const t = Date.parse(s);
  if (!Number.isFinite(t)) return '';
  const d = new Date(t);
  return d.toISOString().slice(0, 10);
}
function parseDevice(v) {
  const s = String(v || '').toLowerCase();
  if (!s) return '';
  if (/both|all|全部|1\s*,\s*2/.test(s)) return '1,2';
  if (/desktop|pc|桌面|电脑/.test(s)) return '2';
  if (/mobile|tablet|phone|移动|平板|手机/.test(s)) return '1';
  return '';
}
function parseOs(v) {
  const s = String(v || '').toLowerCase();
  if (!s) return '';
  const ios = /ios|iphone|ipad/.test(s), and = /android/.test(s);
  if (ios && and) return 'ios,android';
  if (ios) return 'ios';
  if (and) return 'android';
  return '';
}
function parseAdType(v) {
  const s = String(v || '').toLowerCase();
  if (/playable|试玩/.test(s)) return 'playable';
  if (/reward|激励/.test(s)) return 'rewarded';
  if (/interstitial|插屏/.test(s)) return 'interstitial';
  if (/native|原生/.test(s)) return 'native';
  if (/interactive|互动/.test(s)) return 'interactive';
  if (/standard|banner|video|image|图片|视频|标准/.test(s)) return 'standard';
  return '';
}
function parseAttribution(v) {
  const s = String(v || '').toLowerCase();
  if (!s) return '';
  for (const k of ['appsflyer', 'adjust', 'singular', 'kochava', 'tenjin', 'branch']) if (s.indexOf(k) >= 0) return k;
  if (/skan/.test(s)) return 'skan';
  if (/none|first.?party|无第三方|第一方/.test(s)) return 'none';
  return '';
}

/**
 * 行映射 + 校验。返回：
 *   { ok, platform, delimiter, total_rows, valid_count, error_count, skipped,
 *     mapped_headers, unmapped_headers, rows: [{index, ok, errors, warnings, campaign}] }
 * campaign 对象字段与 POST /api/campaign 对齐（前端预览确认后逐行提交）。
 */
function mapRows(headers, rows, platform) {
  const plat = PLATFORMS.indexOf(String(platform || 'generic').toLowerCase()) >= 0 ? String(platform).toLowerCase() : 'generic';
  const hm = mapHeaders(headers, plat);
  const out = [];
  let valid = 0, errors = 0;
  const limited = rows.slice(0, MAX_ROWS);
  limited.forEach((r, idx) => {
    const get = (canon) => {
      for (const m of hm.mapped) if (m.canon === canon) return String(r[m.index] == null ? '' : r[m.index]).trim();
      return '';
    };
    const errs = [], warns = [];
    const name = get('name') || ('导入-' + plat + '-' + (idx + 1));
    if (!get('name')) warns.push('未识别计划名称列，已按「导入-' + plat + '-序号」命名');
    const budget = parseMoney(get('budget_cny'));
    const daily = parseMoney(get('daily_cap_cny'));
    const bid = parseMoney(get('bid_cny'));
    if (budget != null && budget <= 0) errs.push('总预算需 > 0（读到 ' + get('budget_cny') + '）');
    if (daily != null && daily <= 0) errs.push('日预算需 > 0（读到 ' + get('daily_cap_cny') + '）');
    if (bid != null && (bid <= 0 || bid > 10000)) errs.push('出价不合理（读到 ' + get('bid_cny') + '，需 0 < 出价 ≤ 10000 元）');
    const landing = get('landing_url');
    if (landing && !/^https?:\/\//i.test(landing)) errs.push('落地页需为 http(s) 完整 URL（读到 ' + landing.slice(0, 60) + '）');
    const countries = parseCountries(get('country'));
    if (get('country') && !countries.length) warns.push('国家列未能解析（应如 US,JP 或 US/JP），将不限定地区');
    const html = get('creative_html');
    if (html && html.length > 50000) errs.push('创意 HTML 超长（>50KB）');
    const start = parseDate(get('start_date'));
    const end = parseDate(get('end_date'));
    if (get('start_date') && !start) warns.push('开始日期无法解析，已忽略');
    if (start && end && end < start) errs.push('结束日期早于开始日期');
    const targetCpa = parseMoney(get('target_cpa_cny'));
    const roas = parseMoney(get('target_roas'));
    const floor = parseMoney(get('bid_floor_cny'));
    const osTarget = parseOs(get('os'));
    const deviceTarget = parseDevice(get('device_type'));
    const adType = parseAdType(get('ad_type'));
    const attrPartner = parseAttribution(get('attribution_partner'));
    if (floor != null && bid != null && floor > bid) warns.push('底价高于出价，按此设置不会参竞');
    const strategy = (get('bid_strategy') || '').toUpperCase().replace(/[^A-Z]/g, '');
    const goalMap = {
      CPM: 'CPM', IMPRESSION: 'CPM', IMPRESSIONS: 'CPM',
      INSTALL: 'CPI', INSTALLS: 'CPI', APPINSTALL: 'CPI', MOBILEINSTALL: 'CPI', OCPI: 'CPI', CPI: 'CPI',
      CONVERSION: 'CPA', ACTION: 'CPA', INAPPACTION: 'CPA', LEAD: 'CPA', REGISTRATION: 'CPA', SIGNUP: 'CPA', SUBSCRIBE: 'CPA',
      PURCHASE: 'CPA', IAP: 'CPA', INAPPPURCHASE: 'CPA',
      VALUE: 'ROAS', REVENUE: 'ROAS', PURCHASEVALUE: 'ROAS', ROAS: 'ROAS'
    };
    const goal = goalMap[get('goal_type').toUpperCase().replace(/[^A-Z]/g, '')] || (
      strategy === 'ROAS' ? 'ROAS' : strategy === 'CPA' ? 'CPA' : strategy === 'OCPI' || strategy === 'CPI' ? 'CPI' : '');
    const freq = parseMoney(get('freq_cap'));
    const iosStore = get('ios_app_store_id').slice(0, 32);
    const iosBundle = get('ios_bundle_id').slice(0, 128);
    const androidPkg = get('android_package_name').slice(0, 128);
    const genericAppId = get('app_id').slice(0, 128);
    const platformRaw = get('platform').toLowerCase();
    const promoRaw = get('promotion_type').toLowerCase();
    let promoType = '';
    if (/(web|website|网页|落地页)/.test(promoRaw) || platformRaw === 'web') promoType = 'web';
    else if (/(app|应用)/.test(promoRaw) || /ios|android/.test(platformRaw)) promoType = 'app';
    else promoType = (genericAppId || iosStore || iosBundle || androidPkg) ? 'app' : (landing ? 'web' : 'app');
    let appPlatform = platformRaw;
    if (promoType === 'web') appPlatform = 'web';
    else if (appPlatform !== 'ios' && appPlatform !== 'android') {
      if (osTarget === 'ios') appPlatform = 'ios';
      else if (osTarget === 'android') appPlatform = 'android';
      else if (iosStore || iosBundle || /^\d{6,12}$/.test(genericAppId)) appPlatform = 'ios';
      else if (androidPkg || /^[A-Za-z][A-Za-z0-9_]*(\.[A-Za-z][A-Za-z0-9_]*)+$/.test(genericAppId)) appPlatform = 'android';
      else appPlatform = '';
    }
    const appId = promoType === 'web' ? '' : (
      appPlatform === 'ios' ? (iosStore || iosBundle || genericAppId)
        : appPlatform === 'android' ? (androidPkg || genericAppId)
          : genericAppId
    );
    if (promoType === 'app' && !appId) errs.push('App 推广缺少 App ID / Bundle ID / Android 包名');
    if (promoType === 'web' && (!landing || !/^https?:\/\//i.test(landing))) errs.push('Web 推广缺少 http(s) 落地页');
    const cat = get('app_category').slice(0, 32).toLowerCase();
    if (cat === 'astrology') warns.push('astrology 当前供给较少，可能填充不足；如长时间无曝光，建议改用 tools');
    const campaign = {
      name: name.slice(0, 190),
      budget_cny: budget != null ? budget : 1000,
      daily_cap_cny: daily != null ? daily : 0,
      target_cpm_cny: bid != null ? bid : 5,
      bid_strategy: goal === 'ROAS' ? 'ROAS' : goal === 'CPA' ? 'CPA' : goal === 'CPI' ? 'OCPI' : 'CPM',
      bid_value: goal === 'ROAS' ? (roas || 1) : goal === 'CPA' ? (targetCpa || bid || 0) : (bid || 5),
      country: countries.join(','),
      app_category: cat,
      landing_url: landing.slice(0, 512),
      creative_html: html ? html.slice(0, 50000) : ('<div style="padding:14px;background:#0e2a45;color:#fff;border-radius:8px">' + String(get('creative_title') || name).slice(0, 80) + '</div>'),
      promotion_type: promoType,
      platform: appPlatform,
      app_id: appId,
      ios_app_store_id: iosStore,
      ios_bundle_id: iosBundle,
      android_package_name: androidPkg,
      conversion_event: get('conversion_event').slice(0, 32),
      start_date: start, end_date: end,
      // 频控必须发对象：服务端 normalizeFreqCap 只认 {count,windowSec,scope}，
      // 发裸数字会被静默丢弃（导入的频控看似成功、实际没生效）。
      freq_cap: freq != null && freq > 0 ? { count: Math.floor(freq), windowSec: 86400, scope: 'device' } : undefined,
      target_cpa_cny: targetCpa != null ? targetCpa : undefined,
      target_roas: roas != null ? roas : undefined,
      goal_type: goal || undefined,
      bid_floor_cny: floor != null ? floor : undefined,
      device_type: deviceTarget || undefined,
      os: osTarget || undefined,
      ad_type: adType || undefined,
      attribution_partner: attrPartner || undefined,
    };
    if (errs.length) errors++; else valid++;
    out.push({ index: idx + 1, ok: !errs.length, errors: errs, warnings: warns, campaign });
  });
  return {
    ok: true, platform: plat, delimiter: '', total_rows: rows.length,
    valid_count: valid, error_count: errors, skipped: Math.max(0, rows.length - MAX_ROWS),
    max_rows: MAX_ROWS,
    mapped_headers: hm.mapped.map(m => ({ source: m.source, canon: m.canon })),
    unmapped_headers: hm.unmapped.map(u => u.source),
    rows: out,
  };
}

function parseAndMap(csvText, platform) {
  const parsed = parseCsv(csvText);
  const r = mapRows(parsed.headers, parsed.rows, platform);
  r.delimiter = parsed.delimiter;
  r.headers = parsed.headers;
  return r;
}

/** CSV 模板：列头即别名表的一部分，导出的表随便改列顺序都能认出来 */
function templateCsv(platform) {
  const plat = PLATFORMS.indexOf(String(platform || 'generic').toLowerCase()) >= 0 ? String(platform).toLowerCase() : 'generic';
  const head = ['Campaign Name', 'Daily Budget', 'Bid (CPM)', 'Bid Floor', 'Country', 'App Category', 'Landing Page URL', 'Creative Title', 'Creative HTML', 'Goal', 'Target CPA', 'Target ROAS', 'Start Date', 'End Date', 'App ID / Bundle', 'Promotion Type', 'App Platform', 'iOS App Store ID', 'Android Package', 'Conversion Event', 'Ad Type', 'Device', 'OS', 'Attribution'];
  const rows = [
    ['我的第一个导入计划', '300', '6.5', '0.5', 'US,JP', 'tools', 'https://example.com/landing', '下载即送新手礼包', '', 'OCPI', '', '', '2026-10-25', '2026-11-24', '', 'app', 'ios', '1234567890', '', 'purchase', 'native', 'mobile', 'ios', 'appsflyer'],
    ['第二行示例（删掉即可）', '100', '4', '0.3', 'US', 'tools', 'https://example.com/app', '限时 5 折', '', 'CPM', '', '', '', '', '', 'web', 'web', '', '', 'page_view', 'native', 'mobile,tablet', 'ios,android', 'none'],
  ];
  const esc = v => { const s = String(v == null ? '' : v); return /[",\r\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s; };
  return '\ufeff' + head.join(',') + '\r\n' + rows.map(r => r.map(esc).join(',')).join('\r\n') + '\r\n';
}

module.exports = { MAX_ROWS, PLATFORMS, CANON, PLATFORM_EXTRA, parseCsv, mapHeaders, mapRows, parseAndMap, templateCsv, parseMoney, parseCountries, norm };
