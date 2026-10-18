// osint_radar.js —— 区域商业变动情报（OSINT 商机雷达）
//
// 定位：不是线索分发工具（那是传统销售打法），而是让渠道商从"被动等报修"
//       变成"知道我服务的辖区正在发生什么"。渠道商打开 App 看到的是
//       "我服务区域 3 公里内，本周新开 2 家餐饮店、1 家在招安全员"。
//
// 合规纪律（本模块的生死线）：
//   ① 数据源按 tier 分层：tier0 政府/官方公开 → tier1 授权/采购 → tier2 受限低频 → tier3 禁止；
//   ② tier3（平台内用户行为：登录态、搜索记录、位置轨迹、私信）代码层硬拒绝，无开关可绕过；
//   ③ tier2 受限通道受频率闸门（≥10s/请求、host 日限 60、全局日限 400）与 robots 检查双重约束；
//   ④ 命中个人信息的条目当场丢弃，不脱敏入库；
//   ⑤ 演示数据明确标注 demo:true，不与真实信号混排；
//   ⑥ 派生商机只做"类型 + 紧迫度 + 建议动作"，不对自然人做任何画像；
//   ⑦ 每次抓取写 osint_fetch_log（URL / 状态码 / robots 判定 / 丢弃原因），可对外出示。
//
// 真实抓取适配器见 osint_sources.js（政府采购网等已实跑验证）。

const osintSources = require('./osint_sources');

let pool = null;
function attachPool(p) { pool = p; }

const clamp = (x, lo, hi) => Math.min(hi, Math.max(lo, x));
const num = (v, d = 0) => { const n = Number(v); return Number.isFinite(n) ? n : d; };

// ── 数据源登记：合法性与启用状态（可对外出示）─────────────────────────
// 旧标识保留（历史路由/演示仍在用），但统一补上 tier
const SOURCES = [
  { id: 'enterprise_registry', name: '企业注册公示', type: 'registry', tier: 'tier1_licensed', legal: '授权采购', status: 'needs_contract',
    what: '新企业/个体户注册信息（名称、行业、地址、成立日期）', how: '持牌数据商企业版 API（gsxt 无官方开放 API 且反爬严格，正确做法是买授权而非硬爬）', note: '新开店/新厂 = 最强扩张信号' },
  { id: 'job_posting', name: '公开招聘信息', type: 'jobs', tier: 'tier1_licensed', legal: '授权接口', status: 'needs_contract',
    what: '招聘岗位（店长/安全员/仓管/安保）', how: '招聘平台开放接口或企业官网职位页', note: '招店长/安全员通常意味着扩张或合规加压' },
  { id: 'procurement', name: '政府采购与招标', type: 'procurement', tier: 'tier0_open', legal: '政府主动公开', status: 'adapter',
    what: '招标公告、中标公示', how: '中国政府采购网（财政部主办）公开公告', note: '政企项目，金额可查；真实抓取见 ccgp_dfgg / ccgp_zygg' },
  { id: 'exhibition', name: '行业展会名单', type: 'event', tier: 'tier1_licensed', legal: '公开名单', status: 'needs_contract',
    what: '参展商名单、行业会议', how: '展会官网公开名单 / 地方公共数据开放平台"国内展览"数据集', note: '参展=有预算' },
  { id: 'news_opening', name: '开业/扩张新闻', type: 'news', tier: 'tier2_restricted', legal: '公开内容层', status: 'gated',
    what: '新店开业、新厂投产、融资新闻', how: '公开新闻源/RSS（受频率闸门与 robots 约束）', note: '需人工复核，置信度标低' },
  { id: 'demo_seed', name: '演示数据', type: 'demo', tier: 'demo', legal: '合成', status: 'demo',
    what: '本地生成的模拟信号', how: '内置演示种子', note: '仅用于产品演示，界面明确标注' },
  // 明确禁止的源（写进代码，防止有人后续误接）
  { id: 'social_user_behavior', name: '社交/地图平台用户行为', type: 'forbidden', tier: 'tier3_forbidden', legal: '禁止', status: 'forbidden',
    what: '抖音搜索记录、高德用户行为等平台内用户行为', how: '—', note: '违反平台服务条款与《反不正当竞争法》第二条，本平台不接入，代码层硬拒绝' },
];

// ── 商机映射：信号 → 商机类型 / 紧迫度 / 建议动作 ──────────────────────
const SIGNAL_MAP = [
  { match: (s) => s.industry === 'fnb' && s.type === 'new_business', opp: 'remote_patrol', label: '远程巡店需求',
    urgency: 'high', action: '新开餐饮店：远程巡店包（云录像 + 离岗检测 + 烟火识别）' },
  { match: (s) => s.industry === 'factory' && s.type === 'new_business', opp: 'safety', label: '安全生产合规需求',
    urgency: 'high', action: '新工厂：安全生产包（安全帽识别 + 区域闯入 + 烟火报警）' },
  { match: (s) => s.industry === 'warehouse' && s.type === 'new_business', opp: 'warehouse', label: '仓储安全需求',
    urgency: 'high', action: '新仓库：仓储安全包（夜间入侵 + 货物区异常 + 温湿度联动）' },
  { match: (s) => s.type === 'hiring', opp: 'expansion', label: '扩张/合规加压信号',
    urgency: 'mid', action: '招聘安全员/店长通常伴随扩容与合规投入，可带方案上门' },
  { match: (s) => s.type === 'procurement', opp: 'project', label: '招标项目',
    urgency: 'mid', action: '政企项目：按公告要求准备资质与方案' },
  { match: (s) => s.industry === 'retail' && s.type === 'new_business', opp: 'retail', label: '零售门店安防需求',
    urgency: 'mid', action: '新门店：基础安防 + 收银区异常检测' },
];
function mapSignal(s) {
  const type = s.signal_type || s.type || 'new_business';
  const hit = SIGNAL_MAP.find(m => m.match({ ...s, type }));
  return hit ? { opportunity: hit.opp, label: hit.label, urgency: hit.urgency, suggested_action: hit.action } : null;
}

// ── 建表 ────────────────────────────────────────────────────────────────
async function initTables() {
  if (!pool) return;
  const ddl = [
    `CREATE TABLE IF NOT EXISTS osint_signal (
      id BIGINT AUTO_INCREMENT PRIMARY KEY,
      source_id VARCHAR(48) NOT NULL, signal_type VARCHAR(32) DEFAULT 'new_business',
      city VARCHAR(64) DEFAULT '', district VARCHAR(64) DEFAULT '', industry VARCHAR(32) DEFAULT 'other',
      title VARCHAR(500) DEFAULT '', url VARCHAR(500) DEFAULT '', published_at DATE NULL,
      confidence DECIMAL(4,3) DEFAULT 0.5, demo TINYINT DEFAULT 0, tags VARCHAR(255) DEFAULT '',
      opportunity VARCHAR(32) DEFAULT '', urgency VARCHAR(12) DEFAULT '', suggested_action VARCHAR(500) DEFAULT '',
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      INDEX idx_os_city (city, industry), INDEX idx_os_date (published_at), INDEX idx_os_src (source_id), INDEX idx_os_demo (demo))`,
    `CREATE TABLE IF NOT EXISTS osint_zone_brief (
      id BIGINT AUTO_INCREMENT PRIMARY KEY,
      city VARCHAR(64) NOT NULL, period CHAR(7) NOT NULL,
      new_business INT DEFAULT 0, hiring INT DEFAULT 0, procurement INT DEFAULT 0,
      by_industry TEXT, top_actions TEXT, generated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      UNIQUE KEY uk_zone (city, period))`,
    `CREATE TABLE IF NOT EXISTS osint_fetch_log (
      id BIGINT AUTO_INCREMENT PRIMARY KEY,
      source_id VARCHAR(48) NOT NULL, tier VARCHAR(24) DEFAULT '', url VARCHAR(500) DEFAULT '',
      http_status INT DEFAULT 0, robots VARCHAR(32) DEFAULT '', bytes INT DEFAULT 0,
      accepted INT DEFAULT 0, dropped INT DEFAULT 0, reason VARCHAR(64) DEFAULT '',
      fetched_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP, INDEX idx_fl_src (source_id), INDEX idx_fl_at (fetched_at))`,
  ];
  for (const s of ddl) { try { await pool.query(s); } catch (e) { console.error('[osint] 建表失败:', e.message); } }
}
async function init() {}
function snapshot() {
  return { sources: SOURCES.map(s => ({ id: s.id, legal: s.legal, status: s.status, tier: s.tier })),
    real_sources: osintSources.SOURCES.map(s => ({ id: s.id, tier: s.tier, status: s.status })),
    signal_types: ['new_business', 'hiring', 'procurement', 'exhibition', 'news'],
    forbidden: SOURCES.filter(s => s.tier === 'tier3_forbidden').map(s => s.id), has_pool: !!pool };
}

// 源查找：本地登记 + 真实适配器登记
const ALL_SOURCES = () => [...SOURCES, ...osintSources.SOURCES];
function findSource(id) { return ALL_SOURCES().find(x => x.id === String(id || '')); }

// ── 信号录入（公开源或演示种子）──────────────────────────────────────
async function ingestSignal(s) {
  const src = findSource(s.source_id);
  if (!src) return { ok: false, reason: 'UNKNOWN_SOURCE', allowed: ALL_SOURCES().map(x => x.id) };
  if (src.tier === 'tier3_forbidden' || src.type === 'forbidden') {
    return { ok: false, reason: 'SOURCE_FORBIDDEN', tier: 'tier3_forbidden',
      note: '该数据源为平台内用户行为，本平台明令禁止：违反平台服务条款，并触及《反不正当竞争法》第二条与《个人信息保护法》，无开关可绕过' };
  }
  // 命中个人信息 → 当场丢弃，不脱敏入库
  const sc = osintSources.scrub(String(s.title || '') + ' ' + String(s.tags || ''));
  if (sc.pii) return { ok: false, reason: 'PII_DETECTED_DROPPED', note: '命中个人信息，整条不落库' };
  const type = ['new_business', 'hiring', 'procurement', 'exhibition', 'news'].includes(s.signal_type) ? s.signal_type : 'new_business';
  const row = {
    source_id: src.id, signal_type: type,
    city: String(s.city || '').slice(0, 64), district: String(s.district || '').slice(0, 64),
    industry: String(s.industry || 'other').slice(0, 32),
    title: String(s.title || '').slice(0, 500), url: String(s.url || '').slice(0, 500),
    published_at: s.published_at || null,
    confidence: clamp(num(s.confidence, 0.5), 0, 1),
    demo: src.type === 'demo' ? 1 : 0,
    tags: String(s.tags || '').slice(0, 255),
  };
  // 商机映射：真实适配器给出的品类级 hint 优先，回退到本地通用规则。
  // no_opp=true 表示只命中行业归属（如"学校买课桌椅"）——只进业态统计，不派生商机，避免误导渠道商。
  const opp = s.no_opp ? {}
    : (s.opportunity_hint
      ? { opportunity: s.opportunity_hint, urgency: s.urgency_hint || 'mid', suggested_action: s.action_hint || '', label: '' }
      : mapSignal({ ...row, industry: row.industry })) || {};
  const [r] = await pool.query(
    `INSERT INTO osint_signal (source_id,signal_type,city,district,industry,title,url,published_at,confidence,demo,tags,opportunity,urgency,suggested_action)
     VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    [row.source_id, row.signal_type, row.city, row.district, row.industry, row.title, row.url,
      row.published_at, row.confidence, row.demo, row.tags, opp.opportunity || '', opp.urgency || '', opp.suggested_action || '']);
  return { ok: true, id: r.insertId, ...row, opportunity: opp.opportunity || '', urgency: opp.urgency || '', suggested_action: opp.suggested_action || '' };
}

// 演示种子：明确标注 demo，不与真实信号混排
const DEMO_SEED = [
  { source_id: 'demo_seed', signal_type: 'new_business', city: '杭州', district: '余杭区', industry: 'fnb', title: '新注册餐饮个体户（演示）', confidence: 0.8, published_at: '2026-10-10' },
  { source_id: 'demo_seed', signal_type: 'new_business', city: '杭州', district: '西湖区', industry: 'fnb', title: '新注册餐饮个体户（演示）', confidence: 0.8, published_at: '2026-10-11' },
  { source_id: 'demo_seed', signal_type: 'hiring', city: '杭州', district: '滨江区', industry: 'factory', title: '某制造企业招聘安全主管（演示）', confidence: 0.6, published_at: '2026-10-09' },
  { source_id: 'demo_seed', signal_type: 'new_business', city: '杭州', district: '萧山区', industry: 'warehouse', title: '新注册仓储物流企业（演示）', confidence: 0.8, published_at: '2026-10-12' },
  { source_id: 'demo_seed', signal_type: 'procurement', city: '杭州', district: '上城区', industry: 'retail', title: '某商超安防改造招标公告（演示）', confidence: 0.9, published_at: '2026-10-08' },
  { source_id: 'demo_seed', signal_type: 'new_business', city: '深圳', district: '南山区', industry: 'fnb', title: '新注册餐饮个体户（演示）', confidence: 0.8, published_at: '2026-10-12' },
  { source_id: 'demo_seed', signal_type: 'hiring', city: '深圳', district: '宝安区', industry: 'factory', title: '某电子厂招聘安全员（演示）', confidence: 0.6, published_at: '2026-10-13' },
];
async function seedDemo() {
  // 幂等：每次灌演示信号前先清掉旧演示行。
  // 否则反复调用会在表里堆几百条同标题 demo 行，把真实信号挤出版面（演示本该可控，不该污染排序）。
  let replaced = 0;
  try { const [r] = await pool.query('DELETE FROM osint_signal WHERE demo=1'); replaced = Number(r.affectedRows || 0); } catch (e) { }
  let n = 0;
  for (const s of DEMO_SEED) { const r = await ingestSignal(s); if (r.ok) n++; }
  return { ok: true, seeded: n, replaced_demo_rows: replaced, demo: true };
}

// ── 区域简报：城市 × 周期 聚合（不给个体，只给变动统计）────────────────
async function zoneBrief(city, period) {
  const per = String(period || currentPeriod());
  const [rows] = await pool.query(
    'SELECT industry, signal_type, COUNT(*) n, urgency FROM osint_signal WHERE city=? AND DATE_FORMAT(published_at,\'%Y-%m\')=? GROUP BY industry, signal_type, urgency',
    [String(city || ''), per]);
  const byIndustry = {}, actions = [];
  let nb = 0, hiring = 0, proc = 0;
  rows.forEach(r => {
    const k = r.industry;
    byIndustry[k] = byIndustry[k] || { industry: k, new_business: 0, hiring: 0, procurement: 0, high_urgency: 0 };
    if (r.signal_type === 'new_business') { byIndustry[k].new_business += Number(r.n); nb += Number(r.n); }
    if (r.signal_type === 'hiring') { byIndustry[k].hiring += Number(r.n); hiring += Number(r.n); }
    if (r.signal_type === 'procurement') { byIndustry[k].procurement += Number(r.n); proc += Number(r.n); }
    if (r.urgency === 'high') byIndustry[k].high_urgency += Number(r.n);
    if (r.urgency === 'high' && !actions.some(a => a.industry === k)) {
      actions.push({ industry: k, action: suggestFor(k, r.signal_type) });
    }
  });
  const brief = { city: String(city || ''), period: per, new_business: nb, hiring, procurement: proc,
    by_industry: Object.values(byIndustry), top_actions: actions,
    note: '简报只含公开信号聚合，不含任何个人数据；演示信号已标注 demo' };
  await pool.query(
    `INSERT INTO osint_zone_brief (city,period,new_business,hiring,procurement,by_industry,top_actions)
     VALUES (?,?,?,?,?,?,?)
     ON DUPLICATE KEY UPDATE new_business=VALUES(new_business), hiring=VALUES(hiring), procurement=VALUES(procurement),
       by_industry=VALUES(by_industry), top_actions=VALUES(top_actions)`,
    [brief.city, per, nb, hiring, proc, JSON.stringify(brief.by_industry), JSON.stringify(actions)]);
  return brief;
}
function suggestFor(industry, type) {
  const m = {
    fnb: '餐饮：主推远程巡店包，强调"离岗检测 + 烟火识别"',
    factory: '工厂：主推安全生产包，强调合规与罚款风险',
    warehouse: '仓储：主推夜间入侵 + 货物区异常',
    retail: '零售：基础安防 + 收银区异常检测',
    property: '物业：周界防范 + 高空抛物',
    auto: '汽修：工位监管 + 配件区异常',
  };
  return m[industry] || '按标准行业包跟进';
}
function currentPeriod() { const d = new Date(); return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0'); }

// 商机列表（按城市/行业/紧迫度过滤；默认过滤演示数据，除非显式要）
async function opportunities({ city, industry, urgency, includeDemo = false, limit = 50 }) {
  const where = [], vals = [];
  if (!includeDemo) where.push('demo=0');
  if (city) { where.push('city=?'); vals.push(city); }
  if (industry) { where.push('industry=?'); vals.push(industry); }
  if (urgency) { where.push('urgency=?'); vals.push(urgency); }
  const sql = `SELECT * FROM osint_signal ${where.length ? 'WHERE ' + where.join(' AND ') : ''} ORDER BY published_at DESC, id DESC LIMIT ?`;
  vals.push(Number(limit) || 50);
  const [rows] = await pool.query(sql, vals);
  return rows;
}

// ── 真实抓取：调用 osint_sources 适配器并入库 ─────────────────────────
// 这是"真实数据展示"的入口：政府采购网等 tier0 源无需 key，直接 GET 即可拿到当日公告。
async function fetchReal(sourceId, opts = {}) {
  const r = await osintSources.run(sourceId, opts);
  const log = async (o) => {
    try {
      await pool.query(
        `INSERT INTO osint_fetch_log (source_id,tier,url,http_status,robots,bytes,accepted,dropped,reason) VALUES (?,?,?,?,?,?,?,?,?)`,
        [sourceId, r.tier || '', String((r.meta && r.meta.url) || opts.url || (osintSources.SOURCES.find(s => s.id === sourceId) || {}).endpoint || '').slice(0, 500),
          Number((r.meta && r.meta.http_status) || opts.status || 0), String(((r.meta && r.meta.robots) || r.robots || {}).reason || ''),
          Number((r.meta && r.meta.bytes) || 0), Number(o.accepted || 0), Number(o.dropped || 0), String(o.reason || r.reason || '').slice(0, 64)]);
    } catch (e) { /* 日志失败不阻断主流程 */ }
  };
  if (!r.ok) { await log({ reason: r.reason }); return r; }
  const items = r.items || [];
  let accepted = 0, dropped = 0, duplicated = 0;
  for (const it of items) {
    if (it.url) {
      try {
        const [dup] = await pool.query('SELECT id FROM osint_signal WHERE source_id=? AND url=? LIMIT 1', [sourceId, String(it.url).slice(0, 500)]);
        if (dup && dup.length) { duplicated++; continue; }
      } catch (e) { /* 去重查询失败不阻断 */ }
    }
    const res = await ingestSignal(it);
    if (res.ok) accepted++; else dropped++;
  }
  await log({ accepted, dropped });
  return { ok: true, source_id: sourceId, tier: r.tier, fetched: items.length, accepted, dropped, duplicated,
    items: items.slice(0, Number(opts.preview || 10)), meta: r.meta,
    note: '按原文 URL 去重；命中个人信息的条目当场丢弃，不脱敏入库' };
}

// 真实抓取日志（可对外出示的合规证据）
async function fetchLog(limit = 50) {
  try {
    const [rows] = await pool.query('SELECT * FROM osint_fetch_log ORDER BY id DESC LIMIT ?', [Number(limit) || 50]);
    return rows;
  } catch (e) { return []; }
}

// 数据源合法性面板（对外出示）
function sourcePanel() {
  const p = osintSources.panel();
  return {
    principle: '按 tier 分层取数：政府/官方公开优先，授权采购次之，公开内容层受限低频，平台内用户行为禁止',
    tiers: p.tiers,
    rate_limits: p.rate_limits,
    laws: p.laws,
    real_sources: osintSources.SOURCES,
    sources: SOURCES,
    forbidden_channels: ALL_SOURCES().filter(s => s.tier === 'tier3_forbidden').map(s => ({ id: s.id, why: s.note || s.why_legal })),
    derivation: '派生商机只做"类型 + 紧迫度 + 建议动作"，不对自然人做画像',
    demo_data: '演示信号带 demo=1，接口默认过滤，不与真实信号混排',
    fetch_discipline: ['抓取前必检 robots.txt（缓存 24h）', '同 host 请求间隔 ≥10s，host 日限 60，全局日限 400',
      '遇到 401/403/429 直接放弃，绝不绕过访问控制', '命中个人信息的条目当场丢弃，不脱敏入库', '每次抓取写 osint_fetch_log，可对外出示'],
  };
}

module.exports = {
  attachPool, initTables, init, snapshot,
  SOURCES, SIGNAL_MAP, ingestSignal, seedDemo, zoneBrief, opportunities,
  mapSignal, sourcePanel, currentPeriod, fetchReal,
  findSource, ALL_SOURCES, fetchReal, fetchLog,
  REAL_SOURCES: osintSources.SOURCES, osintSources,
};
