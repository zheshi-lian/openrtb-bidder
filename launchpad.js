// launchpad.js —— 模块 A：AI 应用出海 MVP 验证场（Launchpad）
//
// 把"验证需求"变成一个可购买的标准产品，而不是一个需要学习的广告后台：
//   填一个 App 链接 → AI 生成多语言素材 + 推荐 3–5 个测试市场与出价 → ¥299 买验证包 → 7 天跑完 → 出验证报告。
//
// 设计原则（与平台既有约定一致）：
//   ① 复用 store_intel（App Store / Google Play 官方公开元数据，合规抓取）做"认识这个 App"；
//   ② 复用 llm.js（多供应商 + 熔断 + 启发式回落）做"选市场 / 写卖点 / 翻译"；
//   ③ 复用 creative/i18n.js + ai_growth.js 做多语言素材与合规自检；
//   ④ 复用现有 adv_campaign / creatives / bid_win_log / conv_log 真实投放链路，不另起一套账务；
//   ⑤ 归因三方合一：自研轻量 SDK + AppsFlyer/Adjust 回传 + SKAN，统一落到 launchpad_attrib 去重表。
//
// 生命周期：attachPool(pool) → initTables() → init()（全部幂等，在 server.js 的 init() 里调用）

const crypto = require('crypto');
const llm = require('./llm');
const storeIntel = require('./store_intel');
const aiGrowth = require('./ai_growth');
const i18n = require('./creative/i18n');
const ml = require('./ml');   // 数据飞轮（2026-11-04）：launchpad 归因转化同步喂多目标塔（与 conv_log 入账同口径）

let pool = null;
function attachPool(p) { pool = p; }

// ── 常量 ────────────────────────────────────────────────────────────────
const DAY_MS = 86400000;
// 标准验证包：与对外套餐一致（¥299 / 49 USD，含投放额度，7 天跑完）
const PACKAGES = [
  { code: 'VALIDATE_STD', name: '标准验证包', price_cny: 299, price_usd: 49, credits_cny: 299, duration_days: 7, markets_default: 4, desc: '含 ¥299 投放额度 + 3–5 个测试市场 + 多语言素材生成 + 7 天验证报告' },
  { code: 'VALIDATE_PRO', name: '加速验证包', price_cny: 899, price_usd: 129, credits_cny: 899, duration_days: 7, markets_default: 5, desc: '含 ¥899 投放额度，样本量更大，可扩展到 5 个市场与更多卖点组合' },
];
// 测试市场知识库：基准 CPI（元人民币）/ 付费意愿 / 流量成熟度。
// 数值来自公开行业基准量级（非精确承诺），只用于"给出可执行起点"，最终以实测为准。
const MARKET_LIB = [
  { country: 'US', locale: 'en-US', cpi: 32, tier: 1, payRate: 0.055, note: '付费意愿最高，竞争最激烈' },
  { country: 'JP', locale: 'ja-JP', cpi: 22, tier: 1, payRate: 0.050, note: 'ARPU 高，素材本地化要求高' },
  { country: 'KR', locale: 'ko-KR', cpi: 18, tier: 1, payRate: 0.042, note: '工具类接受度高' },
  { country: 'DE', locale: 'de-DE', cpi: 16, tier: 1, payRate: 0.040, note: '合规敏感，隐私友好型卖点更优' },
  { country: 'GB', locale: 'en-US', cpi: 17, tier: 1, payRate: 0.045, note: '英语圈，可复用 en-US 素材' },
  { country: 'CA', locale: 'en-US', cpi: 15, tier: 1, payRate: 0.042, note: '英语圈低竞争替补' },
  { country: 'AU', locale: 'en-US', cpi: 15, tier: 1, payRate: 0.041, note: '英语圈低竞争替补' },
  { country: 'SG', locale: 'en-US', cpi: 12, tier: 2, payRate: 0.038, note: '东南亚桥头堡，英语可用' },
  { country: 'FR', locale: 'fr-FR', cpi: 12, tier: 2, payRate: 0.033, note: '需法语素材' },
  { country: 'BR', locale: 'pt-BR', cpi: 4.5, tier: 3, payRate: 0.016, note: '低价走量，适合验证 CTR/留存' },
  { country: 'MX', locale: 'es-ES', cpi: 4.0, tier: 3, payRate: 0.015, note: '低价走量，拉美桥头堡' },
  { country: 'TR', locale: 'tr-TR', cpi: 3.6, tier: 3, payRate: 0.014, note: '价格敏感，工具类可跑量' },
  { country: 'ID', locale: 'id-ID', cpi: 2.6, tier: 3, payRate: 0.012, note: '极低成本拉新，付费率低' },
  { country: 'IN', locale: 'hi-IN', cpi: 2.2, tier: 3, payRate: 0.011, note: '全球最低 CPI，适合快速验证安装' },
  { country: 'VN', locale: 'vi-VN', cpi: 2.8, tier: 3, payRate: 0.013, note: '低成本 + 高活跃' },
  { country: 'TH', locale: 'th-TH', cpi: 3.2, tier: 3, payRate: 0.014, note: '低成本 + 内容偏好本地化' },
  { country: 'PH', locale: 'en-US', cpi: 2.9, tier: 3, payRate: 0.012, note: '英语可用 + 低成本' },
  { country: 'RU', locale: 'ru-RU', cpi: 3.0, tier: 3, payRate: 0.013, note: '价格敏感，需俄语素材' },
  { country: 'SA', locale: 'ar-SA', cpi: 6.5, tier: 2, payRate: 0.030, note: '高付费潜力，需 RTL 素材' },
  { country: 'ES', locale: 'es-ES', cpi: 8.0, tier: 2, payRate: 0.026, note: '西语素材可复用至拉美' },
];
// 品类 → 首选市场偏好（出海 AI 应用的经验性倾向）
const CAT_BIAS = {
  productivity: ['US', 'JP', 'DE', 'KR', 'GB'],
  business: ['US', 'GB', 'DE', 'CA', 'AU'],
  education: ['US', 'BR', 'MX', 'ID', 'IN'],
  'graphics-design': ['US', 'JP', 'KR', 'GB', 'BR'],
  photo: ['US', 'JP', 'KR', 'BR', 'ID'],
  utilities: ['US', 'BR', 'IN', 'ID', 'MX'],
  entertainment: ['US', 'BR', 'MX', 'ID', 'TR'],
  'social-networking': ['US', 'BR', 'MX', 'ID', 'PH'],
  finance: ['US', 'GB', 'DE', 'SG', 'CA'],
  health: ['US', 'GB', 'AU', 'DE', 'CA'],
  shopping: ['US', 'GB', 'DE', 'BR', 'MX'],
  books: ['US', 'GB', 'JP', 'DE', 'BR'],
  travel: ['US', 'GB', 'DE', 'JP', 'ES'],
  music: ['US', 'JP', 'BR', 'MX', 'ID'],
  news: ['US', 'GB', 'IN', 'DE', 'ID'],
  lifestyle: ['US', 'JP', 'KR', 'BR', 'TH'],
  navigation: ['US', 'DE', 'BR', 'MX', 'IN'],
  sports: ['US', 'GB', 'BR', 'MX', 'DE'],
  developer: ['US', 'GB', 'DE', 'IN', 'JP'],
  writing: ['US', 'JP', 'DE', 'GB', 'BR'],
  translation: ['JP', 'KR', 'DE', 'BR', 'MX'],
  chat: ['US', 'JP', 'KR', 'BR', 'ID'],
};
// App Store 官方 genre → 平台 app_category slug（platform 用小写连字符）
const GENRE_SLUG = {
  Productivity: 'productivity', Business: 'business', Education: 'education',
  'Graphics & Design': 'graphics-design', PhotoAndVideo: 'photo', Photo: 'photo', Video: 'photo',
  Utilities: 'utilities', Entertainment: 'entertainment', SocialNetworking: 'social-networking',
  Finance: 'finance', HealthAndFitness: 'health', Health: 'health', Shopping: 'shopping',
  Books: 'books', Navigation: 'navigation', Music: 'music', News: 'news',
  Lifestyle: 'lifestyle', Sports: 'sports', Travel: 'travel', Reference: 'education',
  DeveloperTools: 'developer', Efficiency: 'productivity', GrapicsDesign: 'graphics-design',
};
// ── 建表 ────────────────────────────────────────────────────────────────
async function initTables() {
  if (!pool) return;
  const ddl = [
    `CREATE TABLE IF NOT EXISTS launchpad_pkg (
      code VARCHAR(32) PRIMARY KEY, name VARCHAR(64) NOT NULL, price_cny DECIMAL(10,2) DEFAULT 0,
      price_usd DECIMAL(10,2) DEFAULT 0, credits_cny DECIMAL(10,2) DEFAULT 0,
      duration_days INT DEFAULT 7, markets_default INT DEFAULT 4, description TEXT,
      active TINYINT DEFAULT 1, created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP)`,
    `CREATE TABLE IF NOT EXISTS launchpad_run (
      id BIGINT AUTO_INCREMENT PRIMARY KEY,
      account VARCHAR(128) NOT NULL, operator VARCHAR(128) DEFAULT '',
      app_url VARCHAR(500) DEFAULT '', bundle VARCHAR(190) DEFAULT '', app_name VARCHAR(190) DEFAULT '',
      app_category VARCHAR(32) DEFAULT '', store VARCHAR(16) DEFAULT '',
      pkg_code VARCHAR(32) DEFAULT 'VALIDATE_STD', status VARCHAR(16) DEFAULT 'draft',
      budget_cny DECIMAL(10,2) DEFAULT 299, currency VARCHAR(8) DEFAULT 'CNY',
      started_at DATETIME NULL, ends_at DATETIME NULL,
      meta_json TEXT, plan_json TEXT,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      INDEX idx_lp_account (account), INDEX idx_lp_status (status), INDEX idx_lp_created (created_at))`,
    `CREATE TABLE IF NOT EXISTS launchpad_market (
      id BIGINT AUTO_INCREMENT PRIMARY KEY,
      run_id BIGINT NOT NULL, campaign_id INT DEFAULT 0,
      country VARCHAR(8) NOT NULL, locale VARCHAR(8) DEFAULT 'en-US', angle VARCHAR(64) DEFAULT '',
      bid_cny DECIMAL(10,2) DEFAULT 0, budget_cny DECIMAL(10,2) DEFAULT 0, target_cpi_cny DECIMAL(10,2) DEFAULT 0,
      impressions BIGINT DEFAULT 0, clicks BIGINT DEFAULT 0, installs BIGINT DEFAULT 0,
      d1_retained BIGINT DEFAULT 0, payers BIGINT DEFAULT 0, revenue_cny DECIMAL(10,2) DEFAULT 0,
      spend_cny DECIMAL(10,2) DEFAULT 0, verdict VARCHAR(16) DEFAULT '', verdict_note VARCHAR(255) DEFAULT '',
      updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
      UNIQUE KEY uk_run_country (run_id, country), INDEX idx_lm_run (run_id), INDEX idx_lm_camp (campaign_id))`,
    `CREATE TABLE IF NOT EXISTS launchpad_variant (
      id BIGINT AUTO_INCREMENT PRIMARY KEY,
      run_id BIGINT NOT NULL, campaign_id INT DEFAULT 0, creative_id INT DEFAULT 0,
      angle VARCHAR(64) DEFAULT '', format VARCHAR(16) DEFAULT 'native', locale VARCHAR(8) DEFAULT 'en-US',
      headline VARCHAR(190) DEFAULT '', body VARCHAR(500) DEFAULT '', cta VARCHAR(64) DEFAULT '',
      script TEXT, impressions BIGINT DEFAULT 0, clicks BIGINT DEFAULT 0, installs BIGINT DEFAULT 0,
      UNIQUE KEY uk_variant (run_id, angle, format, locale), INDEX idx_lv_run (run_id))`,
    `CREATE TABLE IF NOT EXISTS launchpad_attrib (
      id BIGINT AUTO_INCREMENT PRIMARY KEY,
      run_id BIGINT DEFAULT 0, campaign_id INT DEFAULT 0, imp_id VARCHAR(64) DEFAULT '', click_id VARCHAR(64) DEFAULT '',
      partner VARCHAR(16) DEFAULT 'internal', event VARCHAR(32) DEFAULT 'install',
      revenue_cny DECIMAL(10,2) DEFAULT 0, country VARCHAR(8) DEFAULT '',
      dedupe_key VARCHAR(128) NOT NULL DEFAULT '', raw_json TEXT,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      UNIQUE KEY uk_attrib (partner, dedupe_key), INDEX idx_la_run (run_id), INDEX idx_la_camp (campaign_id), INDEX idx_la_ct (created_at))`,
  ];
  for (const s of ddl) { try { await pool.query(s); } catch (e) { console.error('[launchpad] 建表失败:', e.message); } }
  // 创意 i18n 表（多语言素材落地的承载表，幂等）
  try { i18n.attachPool(pool); await i18n.initTables(); } catch (e) {}
}

async function init() {
  if (!pool) return;
  // 套餐播种：已存在则只更新价格/额度（运营可在后台改价，不改后台也能跑）
  for (const p of PACKAGES) {
    try {
      await pool.query(
        `INSERT INTO launchpad_pkg (code,name,price_cny,price_usd,credits_cny,duration_days,markets_default,description,active)
         VALUES (?,?,?,?,?,?,?,?,1)
         ON DUPLICATE KEY UPDATE name=VALUES(name), price_cny=VALUES(price_cny), price_usd=VALUES(price_usd),
           credits_cny=VALUES(credits_cny), duration_days=VALUES(duration_days), markets_default=VALUES(markets_default),
           description=VALUES(description)`,
        [p.code, p.name, p.price_cny, p.price_usd, p.credits_cny, p.duration_days, p.markets_default, p.desc]);
    } catch (e) { console.error('[launchpad] 套餐播种失败:', e.message); }
  }
}

function snapshot() {
  return { packages: PACKAGES.map(p => p.code), markets_in_lib: MARKET_LIB.length, has_pool: !!pool };
}

// ── 工具 ────────────────────────────────────────────────────────────────
const num = (v, d = 0) => { const n = Number(v); return Number.isFinite(n) ? n : d; };
function listPackages() { return PACKAGES.map(p => ({ ...p })); }
function pkgOf(code) { return PACKAGES.find(p => p.code === String(code || '').toUpperCase()) || PACKAGES[0]; }

// 解析 App 链接（App Store 各国域名 + Google Play）
function parseAppUrl(url) {
  const u = String(url || '').trim();
  const out = { store: '', appId: '', bundle: '', market: 'us', raw: u };
  if (!u) return out;
  const appleM = u.match(/apps\.apple\.com\/(?:([a-z]{2})\/)?app\/(?:[^\/\?#]*\/)?id(\d+)/i);
  if (appleM) { out.store = 'ios'; out.market = (appleM[1] || 'us').toLowerCase(); out.appId = appleM[2]; return out; }
  const playIdM = u.match(/play\.google\.com\/store\/apps\/details\?[^#]*\bid=([A-Za-z0-9._\-]+)/i);
  if (playIdM) {
    out.store = 'google'; out.bundle = decodeURIComponent(playIdM[1]);
    const hl = u.match(/[?&](?:hl|gl)=([A-Za-z\-]{2,5})/); if (hl) out.market = hl[1].toLowerCase();
    return out;
  }
  // 裸包名 / 裸名称
  if (/^[A-Za-z][A-Za-z0-9_.-]*(\.[A-Za-z][A-Za-z0-9_.-]*){1,}$/.test(u) && !/\s/.test(u)) out.bundle = u;
  return out;
}

function categoryOf(meta) {
  const g = String((meta && (meta.category || meta.genre)) || '').trim();
  if (GENRE_SLUG[g]) return GENRE_SLUG[g];
  const key = g.replace(/\s*&\s*/g, '').replace(/[\s\/]+/g, '-').toLowerCase();
  if (GENRE_SLUG[key]) return GENRE_SLUG[key];
  for (const k of Object.keys(GENRE_SLUG)) if (k.toLowerCase().replace(/[^a-z]/g, '') === key.replace(/[^a-z]/g, '')) return GENRE_SLUG[k];
  return String(meta && meta.industry ? meta.industry : (g || 'all')).toLowerCase().replace(/[^a-z0-9\-]/g, '').slice(0, 32) || 'all';
}

// ① 认识这个 App：官方商店元数据（合规抓取公开信息）
async function analyzeApp({ appUrl, name, bundle }) {
  const parsed = parseAppUrl(appUrl);
  const guessName = name || (parsed.appId ? '' : String(appUrl || '').replace(/^https?:\/\//, '').slice(0, 60));
  let meta = { found: false };
  try {
    const r = await storeIntel.fetchStore({
      bundle: bundle || parsed.bundle || '', name: guessName || parsed.appId || '',
      country: parsed.market || 'us', allowPlay: true,
    });
    if (r && r.found) meta = { found: true, ...r };
    else meta = { found: false, error: (r && (r.error || r.itunes_error)) || '商店未命中', meta: r };
  } catch (e) { meta = { found: false, error: e.message }; }
  const appName = (meta.found && (meta.store_name || meta.trackName)) || guessName || '';
  const appDev = (meta.found && (meta.developer || meta.store_developer)) || '';
  return {
    parsed, found: !!meta.found, error: meta.error || '',
    app_name: appName, bundle: bundle || parsed.bundle || '', appId: parsed.appId || '',
    developer: appDev, category: categoryOf(meta), raw_category: (meta.found && (meta.category || meta.genre)) || '',
    installs: num(meta.installs), rating: num(meta.rating), rating_count: num(meta.rating_count),
    store_url: (meta.found && (meta.store_url || meta.trackViewUrl)) || String(appUrl || ''),
  };
}

// ② 推荐测试市场与出价（启发式起底 + LLM 增强；LLM 不可用完全可降级）
function marketsHeuristic(appMeta, budgetCny, want) {
  const cat = String((appMeta && appMeta.category) || 'all').toLowerCase();
  const bias = CAT_BIAS[cat] || CAT_BIAS.productivity;
  const reserve = 0.9;                       // 留 10% 作为机动（跑得好可加预算）
  const n = Math.max(3, Math.min(5, want || 4));
  const perMarket = (budgetCny * reserve) / n;
  const scored = MARKET_LIB.map(m => {
    const installs = perMarket / Math.max(m.cpi, 0.5);
    // 样本显著性：单市场至少要能买到 ~30 个安装才有判断力
    const significance = installs >= 30 ? 1 : Math.max(0, installs / 30);
    const biasBonus = bias.includes(m.country) ? (n - Math.min(bias.indexOf(m.country), n)) / n * 0.3 : 0;
    const tierBonus = (4 - m.tier) * 0.06;
    const score = significance * 0.5 + biasBonus + tierBonus + Math.min(m.payRate, 0.06) * 4;
    return { ...m, installs_est: Math.round(installs), score: +score.toFixed(4) };
  }).filter(m => m.installs_est >= 15);      // 买不到 15 个安装的市场不进候选
  scored.sort((a, b) => b.score - a.score);
  // 强制多样性：至少保留一个低成本走量市场（若尚未选中）
  const picked = scored.slice(0, n);
  if (!picked.some(m => m.tier === 3) && scored.some(m => m.tier === 3)) {
    const cheap = scored.filter(m => m.tier === 3).sort((a, b) => b.score - a.score)[0];
    if (cheap) { picked.pop(); picked.push(cheap); }
  }
  return picked.sort((a, b) => b.score - a.score).map(m => ({
    country: m.country, locale: m.locale, locale_name: (i18n.LOCALES[m.locale] || {}).name || m.locale,
    currency: (i18n.LOCALES[m.locale] || {}).currency || 'USD',
    bench_cpi_cny: m.cpi, bid_cny: +(m.cpi * 0.95).toFixed(2), target_cpi_cny: m.cpi,
    budget_cny: +perMarket.toFixed(2), installs_est: m.installs_est,
    tier: m.tier, pay_rate_bench: m.payRate, why: m.note,
  }));
}

async function recommendPlan(appMeta, opts = {}) {
  const budgetCny = num(opts.budgetCny, 299);
  const want = num(opts.markets, 4);
  const heur = marketsHeuristic(appMeta, budgetCny, want);
  let ai = null, source = 'heuristic';
  if (llm.ENABLED) {
    const sys = '你是移动应用出海增长顾问，只输出 JSON，不要解释文字。';
    const user = `为这个 App 设计一次 7 天 MVP 验证投放，预算 ${budgetCny} 元人民币（含投放额度）。
App：${JSON.stringify({ name: appMeta.app_name, category: appMeta.category, raw_category: appMeta.raw_category, developer: appMeta.developer, installs: appMeta.installs, rating: appMeta.rating })}
启发式候选市场（含基准 CPI，人民币）：${JSON.stringify(heur.map(m => ({ c: m.country, cpi: m.bench_cpi_cny, why: m.why })))}
返回 JSON：{"markets":[{"country":"ISO 国家代码","why":"一句中文理由","angle":"针对该市场的主推卖点短语"}],"selling_points":[{"key":"英文短key","headline":"英文标题≤30字符","body":"英文描述≤60字符","cta":"行动号召"}],"risk":"最大风险一句话"}
要求：markets 数量 3–5 个，必须全部来自候选列表；selling_points 2–3 个，必须彼此差异明显（用于 A/B 验证哪个卖点有效）。`;
    const r = await llm.chat(sys, user, true);
    if (r && Array.isArray(r.markets) && r.markets.length) {
      ai = r; source = 'llm';
      // LLM 意见作用于"排序与卖点文案"，市场可用性仍以知识库为准（避免幻觉国家）
      const order = new Map(r.markets.map((m, i) => [String(m.country || '').toUpperCase(), i]));
      heur.forEach(m => { const i = order.get(m.country); if (i != null) { m.ai_rank = i; m.ai_angle = String((r.markets[i] && r.markets[i].angle) || ''); } });
      heur.sort((a, b) => (a.ai_rank ?? 99) - (b.ai_rank ?? 99) || a.score - b.score);
    }
  }
  const angles = normalizeAngles(ai && ai.selling_points, appMeta);
  const markets = (heur.length ? heur : marketsHeuristic(appMeta, budgetCny, 5)).slice(0, Math.max(3, Math.min(5, want)));
  const perMarket = +((budgetCny * 0.9) / markets.length).toFixed(2);
  return {
    markets: markets.map(m => ({ ...m, budget_cny: perMarket, angle: m.ai_angle || m.angle || '' })),
    selling_points: angles, risk: (ai && ai.risk) || '样本量有限，结论以相对排序为准，不做绝对值承诺',
    plan_source: source, budget_cny: budgetCny,
  };
}

function normalizeAngles(list, appMeta) {
  const fallback = [
    { key: 'time_saver', headline: 'Save hours every week', body: 'Let AI do the busywork, not you.', cta: 'Try free' },
    { key: 'pro_result', headline: 'Studio-grade results', body: 'Professional output without the learning curve.', cta: 'Get started' },
    { key: 'privacy', headline: 'Your data stays private', body: 'Processed securely, never sold.', cta: 'Try it now' },
  ];
  let out = [];
  if (Array.isArray(list)) {
    out = list.slice(0, 3).map((a, i) => ({
      key: String(a.key || ('angle_' + (i + 1))).replace(/[^a-zA-Z0-9_]/g, '').slice(0, 32) || ('angle_' + (i + 1)),
      headline: String(a.headline || '').slice(0, 60) || fallback[i % 3].headline,
      body: String(a.body || '').slice(0, 120) || fallback[i % 3].body,
      cta: String(a.cta || '').slice(0, 24) || fallback[i % 3].cta,
    }));
  }
  if (!out.length) out = fallback.slice(0, 2);
  out.forEach(a => { a.formats = ['native', 'banner', 'rewarded']; });
  return out;
}

// ③ 多语言素材：LLM 翻译优先，缺失则保留英文并标注待人工校对
async function translateText(text, from, to) {
  if (!text || to === from) return text;
  if (llm.ENABLED) {
    const sys = '你是出海本地化译审。只输出译文，不要引号、不要解释、不要额外标点。保持营销语气与长度约束。';
    const user = `把下面的广告文案翻译成目标语言（${to}），保留品牌名与占位符：\n${text}`;
    const r = await llm.chat(sys, user, false);
    if (r && String(r).trim()) return String(r).trim().slice(0, 400);
  }
  return text;
}

function bannerHtml(a, locale) {
  return `<div style="font:600 15px/1.3 system-ui,sans-serif;padding:12px 14px;color:#eaf2ff;background:linear-gradient(120deg,#12224a,#1d2f66);border:1px solid #2b3f77;border-radius:8px;max-width:480px;display:flex;align-items:center;gap:10px" data-locale="${locale}">
  <span style="font-size:22px">✨</span>
  <div><div>${escapeHtml(a.headline)}</div>
  <div style="font-weight:400;font-size:12px;opacity:.85;margin-top:2px">${escapeHtml(a.body)}</div></div>
  <span style="margin-left:auto;background:#2f7af5;padding:6px 10px;border-radius:6px;font-size:12px">${escapeHtml(a.cta)}</span></div>`;
}
function nativeHtml(a, locale) {
  return `<div style="font:500 14px/1.45 system-ui,sans-serif;color:#dbe6ff;background:#101a33;border:1px solid #26355c;border-radius:8px;padding:12px;max-width:520px" data-locale="${locale}">
  <div style="font-size:16px;font-weight:700;margin-bottom:4px">${escapeHtml(a.headline)}</div>
  <div style="opacity:.9">${escapeHtml(a.body)}</div>
  <div style="margin-top:8px;display:inline-block;background:#27ae60;padding:6px 12px;border-radius:6px;color:#fff">${escapeHtml(a.cta)}</div></div>`;
}
function rewardedScript(a, appMeta) {
  const name = appMeta.app_name || 'the app';
  return [
    `Hook (0–2s): "You just spent 20 minutes doing this by hand."`,
    `Demo (2–8s): split screen — manual way crawling vs ${name} finishing in one tap.`,
    `Payoff (8–12s): ${a.headline} — ${a.body}`,
    `Reward (12–15s): "Claim your free reward: 1 week unlimited." button "${a.cta}"`,
    `End card: app icon, ${appMeta.developer || appMeta.app_name || 'App'}`,
  ].join('\n');
}
function escapeHtml(s) {
  return String(s || '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

// 素材包生成：只落不上线，purchase 时才真正写 creatives
async function creativePlan(appMeta, plan) {
  const locales = [...new Set(plan.markets.map(m => m.locale))];
  const out = { units: [], locales, samples: {} };
  for (const a of plan.selling_points) {
    for (const fmt of ['native', 'banner', 'rewarded']) {
      for (const loc of locales) {
        if (fmt === 'rewarded' && loc !== locales[0]) continue;   // 视频脚本只出一份英文版，中文字幕待人工
        const copy = loc === 'en-US' ? { headline: a.headline, body: a.body, cta: a.cta } : {
          headline: await translateText(a.headline, 'en-US', loc),
          body: await translateText(a.body, 'en-US', loc),
          cta: await translateText(a.cta, 'en-US', loc),
        };
        // 合规自检（夸大/绝对化/缺广告标识）
        const chk = aiGrowth.complianceCheck(`${copy.headline} ${copy.body} ${copy.cta}`);
        out.units.push({
          angle: a.key, format: fmt, locale: loc, copy,
          html: fmt === 'banner' ? bannerHtml(copy, loc) : (fmt === 'native' ? nativeHtml(copy, loc) : ''),
          script: fmt === 'rewarded' ? rewardedScript(copy, appMeta) : '',
          compliance: chk.passed, issues: chk.issues || [],
        });
      }
    }
  }
  out.sample_locales = locales.slice(0, 3);
  return out;
}

// ── ④ 建验证跑（draft → purchased 时才真正创建计划）────────────────────
async function createRun({ account, operator, appMeta, plan, pkgCode, creatives }) {
  const pkg = pkgOf(pkgCode);
  // 素材包与选市场方案一并落盘：purchase 时要原样还原（不重新生成，避免"看到的和投出去的不是一套素材"）
  const planJson = Object.assign({}, plan || {}, { kits: (creatives && creatives.units) || [] });
  const [r] = await pool.query(
    `INSERT INTO launchpad_run (account,operator,app_url,bundle,app_name,app_category,store,pkg_code,status,budget_cny,currency,meta_json,plan_json)
     VALUES (?,?,?,?,?,?,?,?,'draft',?, 'CNY', ?, ?)`,
    [String(account || ''), String(operator || ''), String((appMeta && appMeta.store_url) || ''),
      String((appMeta && appMeta.bundle) || ''), String((appMeta && appMeta.app_name) || ''),
      String((appMeta && appMeta.category) || 'all'),       String((appMeta && appMeta.parsed && appMeta.parsed.store) || ''),
      pkg.code, pkg.credits_cny, JSON.stringify(appMeta || {}), JSON.stringify(planJson)]);
  const runId = r.insertId;
  // 先把卖点 A/B 变体登记好（曝光/点击/安装后续回写，用于"哪个卖点有效"）
  for (const u of (creatives && creatives.units) || []) {
    await pool.query(
      `INSERT INTO launchpad_variant (run_id,angle,format,locale,headline,body,cta,script)
       VALUES (?,?,?,?,?,?,?,?)
       ON DUPLICATE KEY UPDATE headline=VALUES(headline), body=VALUES(body), cta=VALUES(cta), script=VALUES(script)`,
      [runId, u.angle, u.format, u.locale, u.copy.headline, u.copy.body, u.copy.cta, u.script || '']).catch(() => {});
  }
  return { runId, pkg };
}

// ⑤ 购买 → 真实创建逐市场计划 + 创意（复用现有投放链路）
async function purchase({ runId, isTest }) {
  const [[run]] = await pool.query('SELECT * FROM launchpad_run WHERE id=?', [Number(runId)]);
  if (!run) throw new Error('RUN_NOT_FOUND');
  if (run.status !== 'draft') return { ok: false, reason: 'ALREADY_PURCHASED', runId };
  const plan = safeJson(run.plan_json, { markets: [] });
  const appMeta = safeJson(run.meta_json, {});
  const pkg = pkgOf(run.pkg_code);
  const started = new Date();
  const ends = new Date(started.getTime() + Number(pkg.duration_days || 7) * DAY_MS);
  // ① 付款留痕：写入 adv_recharge（走现有充值流水口径，micros 与平台一致），并给账户等额投放额度。
  //   为什么写这一笔：验证包是"买了才投"，套餐款必须能在「充值/消耗」口径里被查到，
  //   否则后续对账时无法解释"预算 ¥299 是从哪来的"。
  try {
    await pool.query(
      `INSERT INTO adv_recharge (advertiser, amount_micros, operator, note)
       VALUES (?,?,?,?)`,
      [run.account, Math.round((Number(run.budget_cny) || 0) * 1e6), String(run.operator || 'launchpad'),
        '验证包 ' + pkg.code + ' 付款']).catch(() => {});
  } catch (e) { /* 充值流水失败不阻塞投放 */ }
  // 【关键】套餐是"含投放额度"的：额度必须进真实投放余额表 adv_balance。
  // 竞价快照只取 `advertiser IN (SELECT advertiser FROM adv_balance WHERE balance_micros>0)` 的计划，
  // 只写 adv_recharge 流水而不进余额 → 计划会被快照过滤掉，表现为"买了钱、计划也建了，但一条曝光都没有"。
  const creditsMicros = Math.round((Number(run.budget_cny) || 0) * 1e6);
  await pool.query('INSERT INTO adv_balance (advertiser,balance_micros) VALUES (?,?) ON DUPLICATE KEY UPDATE balance_micros=balance_micros+?',
    [run.account, creditsMicros, creditsMicros]).catch(() => {});
  // 流水也要落（source=launchpad）：否则审计时这笔套餐额度"凭空出现"，分不清是客户充值还是套餐赠送
  await pool.query('INSERT INTO adv_recharge (advertiser,amount_micros,operator,note,source) VALUES (?,?,?,?,?)',
    [run.account, creditsMicros, 'launchpad', 'Launchpad 套餐投放额度 #' + runId, 'launchpad']).catch(() => {});
  const [[balanceRow]] = await pool.query('SELECT balance_micros bal FROM adv_balance WHERE advertiser=?', [run.account]).catch(() => [[{ bal: 0 }]]);
  const perMarket = +((Number(run.budget_cny) * 0.9) / Math.max(1, plan.markets.length)).toFixed(2);
  const created = [];
  for (const m of plan.markets) {
    const angleUnits = (plan.kits || []).filter(u => u.format !== 'rewarded' && u.locale === m.locale);
    const primary = angleUnits[0] || (plan.kits || [])[0];
    const name = `[Launchpad#${runId}] ${run.app_name} · ${m.country}`;
    // 目标 CPM 由目标 CPI 折算：保守假设每千次曝光产生 ASSUMED_IPM 个安装（不到位的价格交由 ML/pacing 调节）
    const ASSUMED_IPM = 1.5;
    const targetCpmCny = Math.max(2, Number(num(m.target_cpi_cny) * ASSUMED_IPM).toFixed(2));
    const [ci] = await pool.query(
      `INSERT INTO adv_campaign (name,advertiser,budget_micros,status,country,app_category,creative_html,landing_url,
        target_cpm_micros,intent_tags,review_status,goal_type,target_cpa_micros,target_roas,daily_cap_micros,geo_country,
        app_id,conversion_event,bid_strategy,bid_value,start_date,end_date,is_test)
       VALUES (?,?,?,1,?,?,?,?,?,?,'approved',?,?,?,?,?,?, 'install','OCPI',?,?,?,?)`,
      [name, run.account, Math.round(perMarket * 1e6), m.country, (appMeta.category || 'all'),
        (primary && primary.html) || '', appMeta.store_url || '',
        Math.round(targetCpmCny * 1e6),   // 目标 CPM（元）×1e6 → micros
        String([m.country, (appMeta.category || ''), 'launchpad', (m.angle || '')].filter(Boolean).join(',')).slice(0, 128),
        'CPI', Math.round(num(m.bid_cny) * 1e6), 1, Math.round(perMarket * 1e6), m.country,
        // 注意：bid_value(oCPI 目标出价) 必须传 —— 少了它会导致列与参数数量不匹配而整条 INSERT 失败
        appMeta.bundle || '', Math.round(num(m.bid_cny) * 1e6),
        started.getTime(), ends.getTime(), isTest ? 1 : 0]);
    const campaignId = ci.insertId;
    // ② 创意：该市场的主钱素材（native + banner），多语言译文写入 creative_i18n
    const units = angleUnits.filter((u, i, arr) => arr.findIndex(x => x.angle === u.angle) === i);
    for (const u of units) {
      const [cr] = await pool.query(
        `INSERT INTO creatives (advertiser,campaign_id,format,type,title,content,landing_url,width,height,creative_status,app_id)
         VALUES (?,?,?, 'html',?,?,?,?,?, 'approved',?)`,
        [run.account, campaignId, u.format, String(u.copy.headline || '').slice(0, 120), u.html || '',
          appMeta.store_url || '', u.format === 'banner' ? 320 : 0, u.format === 'banner' ? 50 : 0, appMeta.bundle || '']);
      await pool.query('UPDATE launchpad_variant SET campaign_id=?, creative_id=? WHERE run_id=? AND angle=? AND format=? AND locale=?',
        [campaignId, cr.insertId, runId, u.angle, u.format, m.locale]).catch(() => {});
      // 译文落地（热路径 zero-DB：投放时按 locale 从 creative_i18n 读）
      const others = (plan.kits || []).filter(x => x.angle === u.angle && x.format === u.format && x.locale !== m.locale);
      for (const o of others) {
        await i18n.setText({ creativeId: cr.insertId, campaignId }, o.locale, 'headline', o.copy.headline, 'machine');
        await i18n.setText({ creativeId: cr.insertId, campaignId }, o.locale, 'body', o.copy.body, 'machine');
        await i18n.setText({ creativeId: cr.insertId, campaignId }, o.locale, 'cta', o.copy.cta, 'machine');
      }
    }
    // 目标 CPI 依据 evidence：K礼包里保留目标 cpi
    await pool.query(
      `INSERT INTO launchpad_market (run_id,campaign_id,country,locale,angle,bid_cny,budget_cny,target_cpi_cny)
       VALUES (?,?,?,?,?,?,?,?)
       ON DUPLICATE KEY UPDATE campaign_id=VALUES(campaign_id), bid_cny=VALUES(bid_cny), budget_cny=VALUES(budget_cny), target_cpi_cny=VALUES(target_cpi_cny)`,
      [runId, campaignId, m.country, m.locale, String(m.angle || '').slice(0, 64), num(m.bid_cny), perMarket, num(m.target_cpi_cny)]);
    created.push({ campaign_id: campaignId, country: m.country, budget_cny: perMarket, bid_cny: num(m.bid_cny) });
  }
  await pool.query("UPDATE launchpad_run SET status='running', started_at=?, ends_at=? WHERE id=?", [started, ends, runId]);
  return { ok: true, runId, campaigns: created, ends_at: ends.toISOString(), balance_cny: Number(balanceRow && balanceRow.bal) || 0 };
}

function safeJson(s, d) { try { return JSON.parse(s) || d; } catch (e) { return d; } }

// ⑥ 归因回传统一入口：AppsFlyer / Adjust / SKAN / 自研 SDK
async function ingestAttribution({ runId, partner, payload, query, ip }) {
  const p = String(partner || '').toLowerCase();
  const body = payload || {};
  const cid = num(body.campaign_id || (query && query.cid) || body.cid, 0);
  const impId = String(body.imp_id || (query && query.impid) || body.impid || '').slice(0, 64);
  const clickId = String(body.click_id || (query && query.clickid) || (query && query.id) || '').slice(0, 64);
  const revenue = num(body.revenue_cny ?? body.revenue ?? (body.event_value && body.event_value.value) ?? 0, 0);
  let event = String(body.event || body.event_name || '').toLowerCase();
  // 各平台字段归一化
  if (p === 'appsflyer') event = AF_EVENT[event] || event || 'install';
  else if (p === 'adjust') event = ADJUST_EVENT[String(body.event_token || '')] || event || 'install';
  else if (p === 'skan') event = 'install';                       // SKAN 只回传安装/粗糙值
  if (!event) event = 'install';
  let dedupe = String(body.dedupe_key || body.transaction_id || (query && query.transaction_id) || '');
  if (!dedupe) dedupe = crypto.createHash('sha1').update([p, event, impId, clickId, Date.now() >> 12].join('|')).digest('hex').slice(0, 24);
  // 未指明 run 时按 campaign 反查
  let rid = num(runId, 0);
  if (!rid && cid > 0) {
    const [[row]] = await pool.query('SELECT run_id FROM launchpad_market WHERE campaign_id=? LIMIT 1', [cid]);
    if (row) rid = row.run_id;
  }
  const [r] = await pool.query(
    `INSERT IGNORE INTO launchpad_attrib (run_id,campaign_id,imp_id,click_id,partner,event,revenue_cny,dedupe_key,raw_json)
     VALUES (?,?,?,?,?,?,?,?,?)`,
    [rid, cid, impId, clickId, p, event.slice(0, 32), revenue, dedupe.slice(0, 128), JSON.stringify({ body, query, ip }).slice(0, 4000)]);
  // 同步写平台归因事实表（conv_log），让既有 ML/报表口径可用
  if (cid > 0 && r.affectedRows > 0 && (event === 'install' || event === 'purchase')) {
    // ⚠2026-11-04 修复两处：① conv_log.amount 口径是【元】（perfFactor/goalMultiplier/ROAS 全按元读），
    //   原来写 Math.round(revenue*1e6) 把元当 micros 放大了一百万倍，一条 ¥5 purchase 能把该计划
    //   ROAS 抬到天文数字；② 此前不喂 ml 塔 → launchpad 转化永远进不了模型。
    await pool.query(
      `INSERT INTO conv_log (imp_id,campaign_id,type,amount,created_at) VALUES (?,?,?,?,NOW())`,
      [impId || dedupe, cid, 'conversion', Math.max(0, Number(revenue) || 0)]).catch(() => {});
    try { ml.onConversion(String(impId || dedupe), Math.round((Number(revenue) || 0) * 1e6)).catch(() => {}); } catch (e) {}
  }
  return { ok: true, inserted: r.affectedRows, event, run_id: rid, dedupe_key: dedupe };
}
const AF_EVENT = { 'install': 'install', 'af_complete_registration': 'signup', 'af_purchase': 'purchase', 'af_start_trial': 'trial', 'af_level_achieved': 'retention', 'launch': 'install', 'session': 'session', 'retention_d1': 'd1_retained', 'd1_retained': 'd1_retained' };
const ADJUST_EVENT = {};

// ⑦ 验证报告：分市场 CTR / CPI / 次留 / 付费转化 + 卖点 A/B + 结论
async function report(runId) {
  const [[run]] = await pool.query('SELECT * FROM launchpad_run WHERE id=?', [Number(runId)]);
  if (!run) return null;
  const plan = safeJson(run.plan_json, {});
  const [markets] = await pool.query('SELECT * FROM launchpad_market WHERE run_id=? ORDER BY bid_cny ASC', [Number(runId)]);
  const cids = markets.map(m => m.campaign_id).filter(Boolean);
  const rows = [];
  for (const m of markets) {
    const [[imp]] = cids.length && m.campaign_id
      ? await pool.query('SELECT COUNT(*) n, COALESCE(SUM(price_micros),0) spend FROM bid_win_log WHERE campaign_id=? AND is_test=0 AND billable=1', [m.campaign_id])
      : [[{ n: 0, spend: 0 }]];
    const [[clk]] = cids.length && m.campaign_id
      ? await pool.query("SELECT COUNT(*) n FROM conv_log WHERE campaign_id=? AND type='click'", [m.campaign_id])
      : [[{ n: 0 }]];
    const [[conv]] = cids.length && m.campaign_id
      ? await pool.query("SELECT COUNT(*) n FROM conv_log WHERE campaign_id=? AND type='conversion'", [m.campaign_id])
      : [[{ n: 0 }]];
    // 次留 / 付费来自归因回传（自研 SDK + MMP + SKAN 三方归一）
    const [[attr]] = await pool.query(
      `SELECT COALESCE(SUM(event='install'),0) installs, COALESCE(SUM(event='d1_retained'),0) d1,
              COALESCE(SUM(event='purchase'),0) payers, COALESCE(SUM(revenue_cny),0) rev
       FROM launchpad_attrib WHERE run_id=? AND (campaign_id=? OR country=?)`,
      [Number(runId), m.campaign_id || 0, m.country]);
    const impressions = Number(imp.n) || 0, clicks = Number(clk.n) || 0;
    const spend = Number(imp.spend) / 1e6;
    const installs = Number(attr.installs) || Number(conv.n) || 0;
    const d1 = Number(attr.d1) || 0, payers = Number(attr.payers) || 0, rev = Number(attr.rev) || 0;
    const ctr = impressions ? clicks / impressions : 0;
    const cpi = installs ? spend / installs : null;
    const d1r = installs ? d1 / installs : null;
    const payr = installs ? payers / installs : null;
    const { verdict, note } = verdictOf({ installs, cpi, target: num(m.target_cpi_cny), ctr, d1r, payr });
    await pool.query(
      `UPDATE launchpad_market SET impressions=?,clicks=?,installs=?,d1_retained=?,payers=?,revenue_cny=?,spend_cny=?,verdict=?,verdict_note=? WHERE id=?`,
      [impressions, clicks, installs, d1, payers, rev, +spend.toFixed(2), verdict, note.slice(0, 250), m.id]).catch(() => {});
    rows.push({
      country: m.country, locale: m.locale, campaign_id: m.campaign_id, angle: m.angle,
      impressions, clicks, installs, d1_retained: d1, payers, revenue_cny: rev, spend_cny: +spend.toFixed(2),
      ctr: +ctr.toFixed(4), cpi_cny: cpi != null ? +cpi.toFixed(2) : null,
      target_cpi_cny: num(m.target_cpi_cny), d1_retention: d1r != null ? +d1r.toFixed(4) : null,
      pay_rate: payr != null ? +payr.toFixed(4) : null, verdict, note,
    });
  }
  // 卖点 A/B：同 run 内，按 angle 汇总（跨市场）
  const [variants] = await pool.query('SELECT * FROM launchpad_variant WHERE run_id=?', [Number(runId)]);
  const angleStat = {};
  variants.forEach(v => {
    const k = v.angle || 'default';
    angleStat[k] = angleStat[k] || { angle: k, impressions: 0, clicks: 0, installs: 0, creatives: 0, headline: v.headline };
    angleStat[k].impressions += Number(v.impressions) || 0;
    angleStat[k].clicks += Number(v.clicks) || 0;
    angleStat[k].installs += Number(v.installs) || 0;
    angleStat[k].creatives += Number(v.creative_id) > 0 ? 1 : 0;
  });
  const ab = Object.values(angleStat).map(a => ({
    ...a, ctr: a.impressions ? +(a.clicks / a.impressions).toFixed(4) : 0,
    cvr: a.clicks ? +(a.installs / a.clicks).toFixed(4) : 0,
  })).sort((x, y) => y.ctr - x.ctr);
  const total = rows.reduce((a, r) => ({ impressions: a.impressions + r.impressions, clicks: a.clicks + r.clicks, installs: a.installs + r.installs, spend: a.spend + r.spend_cny }), { impressions: 0, clicks: 0, installs: 0, spend: 0 });
  // 结论：继续投 / 换市场 / 改产品
  const decision = decideAll(rows, { plan });
  return {
    run: {
      id: Number(run.id), app_name: run.app_name, app_url: run.app_url, bundle: run.bundle,
      app_category: run.app_category, status: run.status, pkg: run.pkg_code,
      started_at: run.started_at, ends_at: run.ends_at, budget_cny: Number(run.budget_cny),
    },
    totals: { ...total, ctr: total.impressions ? +(total.clicks / total.impressions).toFixed(4) : 0, cpi_cny: total.installs ? +(total.spend / total.installs).toFixed(2) : null },
    markets: rows, ab_result: ab, decision,
    attribution: await attributionSetup(Number(runId), { run }),
  };
}

function verdictOf({ installs, cpi, target, ctr, d1r, payr }) {
  if (installs < 20) return { verdict: 'insufficient', note: '样本不足（<20 安装），结论暂不可靠，建议加预算或换低成本市场跑量' };
  if (target > 0 && cpi != null && cpi > target * 1.5) return { verdict: 'switch_market', note: `CPI ¥${cpi.toFixed(2)} 高于目标 ¥${target} 的 1.5 倍，该市场获客成本失控` };
  if (d1r != null && d1r < 0.20) return { verdict: 'fix_product', note: `次留 ${(d1r * 100).toFixed(1)}% 低于 20% 健康线，买得到人但留不住，建议先改产品/新手引导` };
  if (target > 0 && cpi != null && cpi <= target * 1.2 && ctr >= 0.008) return { verdict: 'continue', note: `CPI ¥${cpi.toFixed(2)} 达标且 CTR ${(ctr * 100).toFixed(2)}%，建议加预算放量` };
  if (payr != null && payr < 0.01 && cpi != null && cpi <= target * 1.2) return { verdict: 'fix_product', note: '获客成本可控但付费转化极低，需验证变现路径' };
  return { verdict: 'continue', note: '指标无红线，建议小规模加预算继续验证' };
}

function decideAll(rows, { plan }) {
  const usable = rows.filter(r => r.verdict !== 'insufficient');
  if (!usable.length) return { action: 'insufficient', headline: '样本不足，无法下结论', detail: '建议加预算或换到低成本市场跑量后复测（当前无任何市场达到 ≥20 安装的判断门槛）。' };
  const best = usable.slice().sort((a, b) => (a.cpi_cny ?? 1e9) - (b.cpi_cny ?? 1e9))[0];
  const cont = usable.filter(r => r.verdict === 'continue');
  const fixPrev = usable.length && usable.every(r => r.verdict === 'fix_product');
  if (fixPrev) return { action: 'fix_product', headline: '建议改产品', detail: `所有可判定市场都判为「留不住/不付费」：能买到人，但次留或付费转化不达标。代表市场 ${best.country}，次留 ${((best.d1_retention || 0) * 100).toFixed(1)}%。` };
  if (cont.length) return { action: 'continue', headline: `继续投放：优先 ${best.country}`, detail: `最优市场 ${best.country} CPI ¥${best.cpi_cny}，${cont.length} 个市场达标；建议把预算集中到 ${cont.map(c => c.country).join('/')}。` };
  return { action: 'switch_market', headline: `建议换市场：避开 ${usable.map(r => r.country).join('/')}`, detail: '当前测试市场获客成本普遍超目标 1.5 倍；建议换到更低成本市场验证需求，或先改进素材 CTR 再复测。' };
}

// ⑧ 归因接入配置（给开发者复制即用）
async function attributionSetup(runId, { run: cached } = {}) {
  let run = cached;
  if (!run) { const [[r]] = await pool.query('SELECT * FROM launchpad_run WHERE id=?', [Number(runId)]); run = r; }
  if (!run) return null;
  const base = process.env.PUBLIC_BASE || (process.env.PUBLIC_HOST ? 'https://' + process.env.PUBLIC_HOST : 'https://dellai.xyz');
  const pb = `${base}/api/launchpad/attribution/postback`;
  const [markets] = await pool.query('SELECT campaign_id,country FROM launchpad_market WHERE run_id=?', [Number(runId)]);
  return {
    run_id: Number(runId), app_category: run.app_category, bundle: run.bundle,
    self_sdk: {
      name: 'AppLink Lightweight SDK', version: '1.0',
      // 自研轻量 SDK：只回传 installation / d1_retention / purchase 三类事件，设备级 Hero(s salted hash) 不跨 App 定向
      snippet: `(function(){var A=window.AppLink||{};A.run=${runId};A.endpoint='${pb}';\n`
        + ` A.track=function(ev,opt){opt=opt||{};return fetch(A.endpoint+'?partner=internal&run=${runId}',{method:'POST',\n`
        + `  headers:{'Content-Type':'application/json'},body:JSON.stringify({event:ev,campaign_id:opt.campaign_id,imp_id:opt.imp_id,revenue_cny:opt.revenue_cny||0})});};\n`
        + ` window.AppLink=A;})();`,
      events: ['install', 'signup', 'd1_retained', 'purchase'],
      usage: 'AppLink.track("purchase",{campaign_id:123, revenue_cny:9.9})',
    },
    appsflyer: { postback_url: `${pb}?partner=appsflyer&run=${runId}`, note: '在 AppsFlyer 后台 → 合作伙伴配置 → 添加回传（In-App Event Postback），event 名会自动归一到 install/purchase/d1_retained' },
    adjust: { postback_url: `${pb}?partner=adjust&run=${runId}`, note: '在 Adjust 后台 → App → All callbacks → 粘贴为 Partner callback' },
    skan: { note: 'SKAN 由 Apple 直接回传至 /api/attribution/skan/postback（平台已内置），本验证跑的 media_source=${campaign_id} 用于还原转化率' },
    campaigns: markets.map(m => ({ campaign_id: m.campaign_id, country: m.country })),
  };
}

// 列表：支持按账户过滤 + 状态统计
async function listRuns(account, limit = 50) {
  if (account) {
    const [rows] = await pool.query('SELECT * FROM launchpad_run WHERE account=? ORDER BY id DESC LIMIT ?', [account, Number(limit) || 50]);
    return rows;
  }
  const [rows] = await pool.query('SELECT * FROM launchpad_run ORDER BY id DESC LIMIT ?', [Number(limit) || 50]);
  return rows;
}

module.exports = {
  attachPool, initTables, init, snapshot,
  PACKAGES, MARKET_LIB, listPackages, pkgOf,
  parseAppUrl, analyzeApp, recommendPlan, marketsHeuristic, creativePlan,
  createRun, purchase, report, ingestAttribution, attributionSetup, listRuns,
  categoryOf, verdictOf,
};
