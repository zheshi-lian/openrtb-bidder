// smb_event.js —— SMB 龙虾主机：事件库 + 标准场景包 + 验收标准
//
// 为什么是"事件库"而不是"云录像"：
//   门店现在的云存储是按路数×天数卖录像，是基础功能，ARPU 低且无差异。
//   高频场景真正该存的是【事件】——"10/08 22:14 收银区无人值守 17 分钟"，
//   一条 2KB 的结构化记录 + 一段事件前后 10 秒片段引用，而不是 8 路 × 24 小时 × 2Mbps。
//   三个直接后果：
//     ① 存储成本下降一个数量级（下面是 storageSaving 的真实算式）；
//     ② 事件是结构化的，天然是大模型的理想输入 → 可以按条/按次卖 AI 增值并分成；
//     ③ 事件可判定、可闭环 → 于是有了"验收标准"，产品才立得住。
//
// 这个主机不是"安防 AI 化"，而是：标准场景包 + 套餐报价 + 渠道交付 + 老板端 App。
// 关键在验收标准——没有验收标准，它就退化成一个 AI NVR 功能，卖不出溢价。
//   门店包验收：7 日内生成日报、识别有效事件、形成整改闭环。
//
// 数据来源说明：事件由装在场地的龙虾主机端侧识别后上报（只传结构化事件与片段引用，
// 不传原片、原片不出场地）。行业基准只取脱敏聚合，走 smb_benchmark 的 k-匿名净室。

let pool = null;
function attachPool(p) { pool = p; }

const num = (v, d = 0) => { const n = Number(v); return Number.isFinite(n) ? n : d; };
const clamp = (x, lo, hi) => Math.min(hi, Math.max(lo, x));
const sha = (s) => require('crypto').createHash('sha256').update(String(s)).digest('hex').slice(0, 16);
function customerRef(raw) { return raw ? 'c_' + sha(raw) : ''; }

// ── 标准场景包：硬件 + 模型 + 移动端 + 验收标准 + 报价 ──────────────────
const PACKS = [
  {
    code: 'store_basic', name: '门店包（餐饮/零售）', price_cny: 199, status: 'on',
    hardware: '8 路摄像头 + SMB 龙虾主机',
    models: ['visitor_flow', 'cashier_absent', 'kitchen_compliance', 'night_intrusion'],
    mobile: ['进入异常推送', '门店评分', '整改清单'],
    acceptance: { window_days: 7, daily_report_min: 7, valid_rate_min: 0.85, closed_loop_min: 0.6 },
    sell: '验收口径：7 日内每天出日报、有效事件率≥85%（误报洪水线）、整改闭环率≥60%',
    note: '这是旗舰包：老板每天打开 App 看到的是"今天有 3 件事要处理"，不是一堆录像',
  },
  {
    code: 'kitchen_mingchu', name: '明厨亮灶包（餐饮）', price_cny: 129, status: 'on',
    hardware: '4 路摄像头（后厨 2 + 大堂 2）+ SMB 龙虾主机',
    models: ['kitchen_compliance', 'smoke_fire', 'cashier_absent'],
    mobile: ['违规即时推送', '整改清单', '监管导出'],
    acceptance: { window_days: 7, daily_report_min: 7, valid_rate_min: 0.85, closed_loop_min: 0.6 },
    sell: '验收口径同上（有效率≥85%）；监管导出是刚需，不买可能被罚',
    note: '后厨合规（未戴口罩/帽子/鼠患/烟火）是监管硬要求，属于 must-have',
  },
  {
    code: 'factory_safety', name: '工厂安全包', price_cny: 349, status: 'on',
    hardware: '12 路摄像头 + SMB 龙虾主机',
    models: ['helmet_missing', 'zone_intrusion', 'smoke_fire', 'off_duty'],
    mobile: ['违章抓拍', '安全评分', '整改闭环'],
    acceptance: { window_days: 7, daily_report_min: 7, valid_rate_min: 0.85, closed_loop_min: 0.5 },
    sell: '验收口径同上（有效率≥85%）；安全违章留痕可直接对应《安全生产法》要求',
    note: '工厂侧不买的风险是罚款与停产，比门店侧更硬',
  },
  {
    code: 'warehouse_guard', name: '仓储值守包', price_cny: 259, status: 'on',
    hardware: '8 路摄像头 + SMB 龙虾主机',
    models: ['night_intrusion', 'cargo_zone_anomaly', 'off_duty'],
    mobile: ['夜间异常', '值守证明', '整改清单'],
    acceptance: { window_days: 7, daily_report_min: 7, valid_rate_min: 0.85, closed_loop_min: 0.6 },
    sell: '验收口径同上（有效率≥85%）；值守证明可直接给保险公司看',
    note: '仓储侧可接保险：值守证明 + 事件存证 = 理赔凭证',
  },
];

// ── 事件类型字典（端侧模型 → 事件）────────────────────────────────────
const EVENT_TYPES = {
  cashier_absent: { name: '收银区无人值守', severity: 1, model: 'cashier_absent', pack: 'store_basic', sec_per_event: 1020 },
  night_intrusion: { name: '夜间区域闯入', severity: 2, model: 'night_intrusion', pack: 'store_basic', sec_per_event: 180 },
  kitchen_compliance: { name: '后厨合规违规', severity: 1, model: 'kitchen_compliance', pack: 'kitchen_mingchu', sec_per_event: 240 },
  visitor_flow: { name: '客流计数', severity: 0, model: 'visitor_flow', pack: 'store_basic', sec_per_event: 1 },
  helmet_missing: { name: '未戴安全帽', severity: 2, model: 'helmet_missing', pack: 'factory_safety', sec_per_event: 120 },
  zone_intrusion: { name: '危险区域闯入', severity: 2, model: 'zone_intrusion', pack: 'factory_safety', sec_per_event: 150 },
  smoke_fire: { name: '烟火', severity: 2, model: 'smoke_fire', pack: 'kitchen_mingchu', sec_per_event: 60 },
  off_duty: { name: '岗位无人/离岗', severity: 1, model: 'off_duty', pack: 'factory_safety', sec_per_event: 300 },
  cargo_zone_anomaly: { name: '货物区异常', severity: 1, model: 'cargo_zone_anomaly', pack: 'warehouse_guard', sec_per_event: 200 },
  // AI 视觉复核员（routes_curve2_vlm.js）：现场画面 + 任意一句话规则的命中，没有对应的专用模型名。
  // 规则原文记在 camera 字段；封闭类别（安全帽/烟火…）仍用上面各自的专用类型。
  vlm_rule: { name: '自定义规则命中', severity: 1, model: 'vlm_rule', pack: 'store_basic', sec_per_event: 10 },
};

// ── 存储账：事件库 vs 全量云录像（这是卖存储升级的真实算式）──────────
const STORAGE = {
  event_kb: 2,                    // 一条结构化事件 2KB
  clip_sec: 10, bitrate_mbps: 2,  // 事件附带前后 10 秒片段（IPC 预录标准能力）+ 截图，2Mbps
  channels: 8, hours_per_day: 24, days: 30,
  events_per_store_month: 200,    // 一个门店每月有效事件的保守估计
};
function storageSaving(storeCount = 1, eventsPerStore = STORAGE.events_per_store_month) {
  const clipMb = STORAGE.clip_sec * STORAGE.bitrate_mbps / 8;                 // ≈2.5MB/条（前后 10 秒）
  const perEventKb = STORAGE.event_kb + clipMb * 1024;                        // ≈7.7MB/条
  // 8 路 × 24h × 30 天 × 2Mbps → 单位 MB（不是 KB）
  const videoMbPerStore = STORAGE.channels * STORAGE.hours_per_day * STORAGE.days
    * STORAGE.bitrate_mbps * 3600 / 8;
  const eventKbPerStore = perEventKb * (Number(eventsPerStore) || 1);
  const n = Math.max(1, Number(storeCount) || 1);
  return {
    per_event_kb: Math.round(perEventKb),
    events_per_store_month: Number(eventsPerStore) || 1,
    event_kb_per_store_month: Math.round(eventKbPerStore),
    video_gb_per_store_month: +(videoMbPerStore / 1024).toFixed(1),
    saving_ratio: +((videoMbPerStore * 1024) / eventKbPerStore).toFixed(0),
    event_gb_month: +(eventKbPerStore * n / 1024 / 1024).toFixed(2),
    video_gb_month: +(videoMbPerStore * n / 1024).toFixed(0),
    stores: n,
    // 三层存储口径（2026-11-18）：热层云事件库（免费）→ 温层边缘 NVR（7–15 天全量）→ 冷层本地盘（合规留存）
    // 关键纪律：不是"用 NVR 替代云存"，而是按数据价值密度分层；合规取证场景必须保留云存+连续时间戳。
    tiers: {
      hot: { layer: '云 · 事件库', content: '结构化事件 + 截图 + 前后 5–10 秒片段 + 大模型描述（支持文搜）',
        monthly_cost_cny_est: 1, charge: '免费（纳管/套装钩子）', why: '事件是推送的，绕开了云存回看流量的成本黑洞' },
      warm: { layer: '边 · NVR', content: '近 7–15 天全量录像 + 超级编码/AOR 低存 + 硬盘健康监测 + 关键帧自动上云',
        charge: '硬件一次性 + 套装内', why: '承接"设备坏了录像还在"的可靠性责任，不是靠硬盘永不坏' },
      cold: { layer: '本地盘 · 合规留存', content: '30–90 天滚动覆盖；后厨/收银/保险理赔单独开云存',
        charge: '按需开云存', why: '合规取证需连续时间戳，不为了毛利劝客户关掉云存' },
    },
    compliance_note: '合规场景（明厨亮灶/收银纠纷/保险理赔/劳动仲裁）必须保留连续录像与可信时间戳，事件库只做索引与证据片段，不做替代。',
    note: `纯事件口径：1 店每月 ${eventsPerStore} 条事件 = ${Math.round(eventKbPerStore / 1024)}MB；同店全量云录像 = ${(videoMbPerStore / 1024).toFixed(0)}GB（${(videoMbPerStore / 1024 / 1024).toFixed(2)}TB）。按需调阅原始录像，不再全量上云。`,
  };
}

// ── AI 增值计费：事件库本身免费（钩子），只对大模型深度分析按条收费 ─────
// 2026-11-18 定价口径修正：事件库存取成本约 ¥1/店/月，免费送；收入锚点是场景套装
// （替代的人工成本，¥129–349/店/月）。这里保留 aiUsage 的既有公式与数字以维持回归，
// 语义（2026-11-20 B2B 订阅制重构）：深度分析做成增值权益包（月付、含额度），不向门店逐条扣费。
// overage_cny_per_event 保留为增值包内部的成本换算单价（算额度包该定多大），不是对外逐条价签。
const AI_PRICING = {
  included_per_store: 100, overage_cny_per_event: 0.15, daily_report_cny: 0.5,
  event_library_included: true, event_library_cost_est_cny: 1,
  pricing_model: '事件库免费（钩子）；场景套装按月订阅（锚定替代人工）；深度 AI 分析做成增值权益包（月付含额度，不逐条计费）',
  revenue_anchor: '场景套装 ¥129–349/店/月，替代巡店/值守/巡检人力，而不是 12 元/月的存储月费',
};
async function aiUsage({ customer, period }) {
  const per = String(period || currentPeriod());
  const ref = customerRef(customer);
  const [r] = await pool.query(
    `SELECT COUNT(*) n, SUM(CASE WHEN ai_analyzed=1 THEN 1 ELSE 0 END) analyzed FROM smb_event WHERE customer_ref=? AND DATE_FORMAT(occurred_at,'%Y-%m')=?`,
    [ref, per]);
  const n = Number((r && r[0] && r[0].n) || 0);
  const included = AI_PRICING.included_per_store;
  return {
    ok: true, period: per, events: n, included, overage: Math.max(0, n - included),
    overage_cny: +(Math.max(0, n - included) * AI_PRICING.overage_cny_per_event).toFixed(2),
    daily_report_cny: +((AI_PRICING.daily_report_cny) * 30).toFixed(2),
    pricing_model: AI_PRICING.pricing_model,
    revenue_anchor: AI_PRICING.revenue_anchor,
    note: '事件库本身免费（成本约 ¥1/店/月，是获客钩子）；每月含 100 条深度分析，超出部分的 overage_cny 是增值权益包的成本换算参考（用来定包大小），对门店按包月收、不逐条扣费。收入来自场景套装订阅，不是存储月费。',
  };
}

async function initTables() {
  if (!pool) return;
  const ddl = [
    // 事件库：结构化，替代全量录像
    `CREATE TABLE IF NOT EXISTS smb_event (
      id BIGINT AUTO_INCREMENT PRIMARY KEY,
      customer_ref VARCHAR(40) NOT NULL, pack_code VARCHAR(48) DEFAULT 'store_basic',
      event_type VARCHAR(48) NOT NULL, severity TINYINT DEFAULT 1,
      camera VARCHAR(64) DEFAULT '', occurred_at DATETIME NOT NULL, duration_sec INT DEFAULT 0,
      ai_confidence DECIMAL(4,3) DEFAULT 0.9, evidence_ref VARCHAR(120) DEFAULT '',
      size_kb INT DEFAULT 2, valid TINYINT DEFAULT 1, ai_analyzed TINYINT DEFAULT 0,
      resolved TINYINT DEFAULT 0, resolved_at DATETIME NULL, resolution_note VARCHAR(500) DEFAULT '',
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      INDEX idx_ev_store (customer_ref, occurred_at), INDEX idx_ev_type (event_type),
      INDEX idx_ev_unresolved (customer_ref, resolved), INDEX idx_ev_month (occurred_at))`,
    // 日报：验收标准之一（7 日内每天生成）
    `CREATE TABLE IF NOT EXISTS smb_daily_report (
      id BIGINT AUTO_INCREMENT PRIMARY KEY,
      customer_ref VARCHAR(40) NOT NULL, report_date DATE NOT NULL,
      event_count INT DEFAULT 0, high_count INT DEFAULT 0, unresolved INT DEFAULT 0,
      top_events TEXT, actions TEXT, generated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      UNIQUE KEY uk_daily (customer_ref, report_date))`,
    // 验收记录：不达标就明确提示回退成 AI NVR 功能
    `CREATE TABLE IF NOT EXISTS smb_acceptance (
      id BIGINT AUTO_INCREMENT PRIMARY KEY,
      customer_ref VARCHAR(40) NOT NULL, pack_code VARCHAR(48) DEFAULT '',
      window_days INT DEFAULT 7, daily_report_count INT DEFAULT 0,
      valid_rate DECIMAL(5,3) DEFAULT 0, closed_loop_rate DECIMAL(5,3) DEFAULT 0,
      verdict VARCHAR(12) DEFAULT 'pending', reason VARCHAR(500) DEFAULT '',
      fallback TINYINT DEFAULT 0, created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      UNIQUE KEY uk_acc (customer_ref, pack_code))`,
  ];
  for (const s of ddl) { try { await pool.query(s); } catch (e) { console.error('[event] 建表失败:', e.message); } }
}
async function init() { }
function snapshot() {
  return { packs: PACKS.map(p => p.code), event_types: Object.keys(EVENT_TYPES),
    storage: storageSaving(1), ai_pricing: AI_PRICING, has_pool: !!pool };
}
function packs() { return PACKS; }
function currentPeriod() { const d = new Date(); return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0'); }

// ── 事件上报（龙虾主机端侧识别后只传结构化结果 + 片段引用）────────────
async function ingestEvent(e) {
  const ref = customerRef(e.customer);
  if (!ref) return { ok: false, reason: 'CUSTOMER_REQUIRED' };
  const type = EVENT_TYPES[e.event_type];
  if (!type) return { ok: false, reason: 'UNKNOWN_EVENT_TYPE', allowed: Object.keys(EVENT_TYPES) };
  const pack = PACKS.find(p => p.code === String(e.pack_code || type.pack || 'store_basic'));
  if (!pack) return { ok: false, reason: 'UNKNOWN_PACK', allowed: PACKS.map(p => p.code) };
  // 端侧误报标记：valid=0 表示店主判为误报，验收的有效事件率要用它
  const valid = e.valid === false ? 0 : 1;
  const occurred = String(e.occurred_at || new Date().toISOString().slice(0, 19).replace('T', ' '));
  const clipSec = STORAGE.clip_sec;
  const [r] = await pool.query(
    `INSERT INTO smb_event (customer_ref,pack_code,event_type,severity,camera,occurred_at,duration_sec,ai_confidence,evidence_ref,size_kb,valid,ai_analyzed)
     VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`,
    [ref, pack.code, e.event_type, type.severity, String(e.camera || '').slice(0, 64), occurred,
      num(e.duration_sec, type.sec_per_event), clamp(num(e.ai_confidence, 0.9), 0, 1),
      // live:// = 现场画面未留存（视觉复核员的上传照片只在内存里过一遍，服务器没有这张图）
      (e.live_evidence ? 'live://' : 'clip://') + sha(ref + e.event_type + occurred),
      // size_kb 默认按标准片段估；上传照片没有片段，由调用方给出真实体积
      Number(e.size_kb) > 0 ? Math.round(Number(e.size_kb)) : STORAGE.event_kb + Math.round(clipSec * STORAGE.bitrate_mbps / 8 * 1024),
      valid, e.ai_analyzed === false ? 0 : 1]);
  return { ok: true, id: r.insertId, customer_ref: ref, event_type: e.event_type, severity: type.severity,
    name: type.name, occurred_at: occurred, valid, note: '原片不出场地；行业基准只取脱敏聚合' };
}

// 事件列表（默认只看未闭环的——老板端 App 的"待处理"就是这个）
async function events({ customer, pack_code, unresolved_only = true, limit = 50 }) {
  const where = [], vals = [];
  if (customer) { where.push('customer_ref=?'); vals.push(customerRef(customer)); }
  if (pack_code) { where.push('pack_code=?'); vals.push(String(pack_code)); }
  if (unresolved_only) where.push('resolved=0');
  const [rows] = await pool.query(
    `SELECT * FROM smb_event ${where.length ? 'WHERE ' + where.join(' AND ') : ''} ORDER BY occurred_at DESC LIMIT ?`,
    [...vals, Number(limit) || 50]);
  return rows;
}
// 整改闭环：事件 → 处理 → 复核 → resolved
async function resolveEvent({ customer, event_id, note }) {
  const ref = customerRef(customer);
  const [r] = await pool.query(
    'UPDATE smb_event SET resolved=1, resolved_at=NOW(), resolution_note=? WHERE customer_ref=? AND id=?',
    [String(note || '').slice(0, 500), ref, Number(event_id) || 0]);
  return { ok: true, affected: r.affectedRows, note: '闭环后才计入整改闭环率' };
}

// 日报：验收标准之一，也是老板每天打开 App 看到的第一屏
async function dailyReport({ customer, date }) {
  const ref = customerRef(customer);
  const d = String(date || new Date().toISOString().slice(0, 10));
  const [rows] = await pool.query(
    `SELECT event_type, severity, COUNT(*) n FROM smb_event
     WHERE customer_ref=? AND DATE(occurred_at)=? GROUP BY event_type, severity ORDER BY n DESC`, [ref, d]);
  const [un] = await pool.query('SELECT COUNT(*) n FROM smb_event WHERE customer_ref=? AND DATE(occurred_at)=? AND resolved=0', [ref, d]);
  const total = rows.reduce((a, r) => a + Number(r.n), 0);
  const high = rows.filter(r => Number(r.severity) >= 2).reduce((a, r) => a + Number(r.n), 0);
  const top = rows.slice(0, 3).map(r => ({ name: (EVENT_TYPES[r.event_type] || {}).name || r.event_type, n: Number(r.n) }));
  const actions = rows.filter(r => Number(r.severity) >= 1).slice(0, 3).map(r => ({
    event: (EVENT_TYPES[r.event_type] || {}).name || r.event_type,
    action: ACTION_FOR[r.event_type] || '按整改清单处理并在 App 内确认',
  }));
  const report = { customer_ref: ref, date: d, event_count: total, high_count: high,
    unresolved: Number((un && un[0] && un[0].n) || 0), top_events: top, actions,
    headline: total === 0 ? '今日无异常事件' : `今日 ${total} 起事件，其中 ${high} 起高优先级` };
  await pool.query(
    `INSERT INTO smb_daily_report (customer_ref,report_date,event_count,high_count,unresolved,top_events,actions)
     VALUES (?,?,?,?,?,?,?)
     ON DUPLICATE KEY UPDATE event_count=VALUES(event_count), high_count=VALUES(high_count),
       unresolved=VALUES(unresolved), top_events=VALUES(top_events), actions=VALUES(actions)`,
    [ref, d, total, high, report.unresolved, JSON.stringify(top), JSON.stringify(actions)]);
  return report;
}
const ACTION_FOR = {
  cashier_absent: '收银区补一次定点位或开启无人值守提醒，并在 App 内确认整改',
  night_intrusion: '核对夜间闯入录像片段，确认后厨/后门门禁，并在 App 内确认整改',
  kitchen_compliance: '按后厨合规清单整改（口罩/帽子/鼠患/卫生），拍照上传闭环',
  helmet_missing: '当日安全交底强调安全帽，违章人员重新培训并留痕',
  zone_intrusion: '危险区域加警戒线/电子围栏，并在 App 内确认整改',
  smoke_fire: '立即现场复核烟火告警，确认无风险后在 App 内闭环',
  off_duty: '调整排班或补装点位覆盖盲区',
  cargo_zone_anomaly: '核对货物区异常片段，确认后调整告警灵敏度',
};

// ── 验收标准：没有它，这个主机就退化成一个 AI NVR 功能 ─────────────────
async function acceptance({ customer, pack_code, window_days, period }) {
  const ref = customerRef(customer);
  if (!ref) return { ok: false, reason: 'CUSTOMER_REQUIRED' };
  const pack = PACKS.find(p => p.code === String(pack_code || 'store_basic'));
  if (!pack) return { ok: false, reason: 'UNKNOWN_PACK', allowed: PACKS.map(p => p.code) };
  const days = Number(window_days || pack.acceptance.window_days);
  // 2026-11-18 修复：原先用 CURDATE()/NOW() 固定看"最近 N 天"，历史/试点月份的数据
  // （如 2026-10 的事件）永远被判"无事件"。改为：传 period 时以该月最后一天为锚点回看，
  // 不传才用今天——这样真实试点与历史数据都能验收。
  const per = String(period || '').trim().slice(0, 7);
  // 锚点取「该客户在本月的最后一条事件日期」；没有事件才回落月末。
  // 用月末会让"本月进行中"的试点（如 11-18 的事件）落在 [月末-7, 月末] 之外被误判无数据。
  let anchor = null;
  if (per) {
    const [mx] = await pool.query(
      `SELECT DATE_FORMAT(MAX(occurred_at),'%Y-%m-%d') d FROM smb_event WHERE customer_ref=? AND DATE_FORMAT(occurred_at,'%Y-%m')=?`,
      [ref, per]);
    anchor = (mx && mx[0] && mx[0].d) || `${per}-31`;
  }
  const repSql = anchor
    ? `SELECT COUNT(*) n FROM smb_daily_report WHERE customer_ref=? AND report_date BETWEEN DATE_SUB(?, INTERVAL ? DAY) AND ?`
    : `SELECT COUNT(*) n FROM smb_daily_report WHERE customer_ref=? AND report_date >= DATE_SUB(CURDATE(), INTERVAL ? DAY)`;
  const repVals = anchor ? [ref, anchor, days, anchor] : [ref, days];
  const [rep] = await pool.query(repSql, repVals);
  const dailyCount = Number((rep && rep[0] && rep[0].n) || 0);
  // 事件窗口的上界必须取到锚点当天结束。原写法 BETWEEN … AND ? 的上界是裸日期，MySQL 当作当天 00:00:00，
  // 锚点当天零点以后的事件全被排除——而锚点正是"本月最后一条事件所在的那天"，等于把它自己切掉了。
  // 一直没暴露是因为灌入的是连续 7 天数据，少算最后一天照样达标；2026-12-13 视觉复核员现场生成的
  // 当天事件被判"无事件"才翻出来。日报的 report_date 是 DATE 类型，两端含，不受影响。
  const evSql = anchor
    ? `SELECT COUNT(*) total, SUM(valid) valid, SUM(resolved) resolved FROM smb_event
       WHERE customer_ref=? AND occurred_at >= DATE_SUB(?, INTERVAL ? DAY) AND occurred_at < DATE_ADD(?, INTERVAL 1 DAY)`
    : `SELECT COUNT(*) total, SUM(valid) valid, SUM(resolved) resolved FROM smb_event
       WHERE customer_ref=? AND occurred_at >= DATE_SUB(NOW(), INTERVAL ? DAY)`;
  const evVals = anchor ? [ref, anchor, days, anchor] : [ref, days];
  const [ev] = await pool.query(evSql, evVals);
  const total = Number((ev && ev[0] && ev[0].total) || 0);
  const valid = Number((ev && ev[0] && ev[0].valid) || 0);
  const resolved = Number((ev && ev[0] && ev[0].resolved) || 0);
  const validRate = total ? valid / total : 0;
  const closedRate = valid ? resolved / valid : 0;

  const checks = [
    { key: 'daily_report', pass: dailyCount >= pack.acceptance.daily_report_min,
      need: `7 日内生成日报 ≥${pack.acceptance.daily_report_min} 篇`, got: `${dailyCount} 篇`,
      why: '日报是老板每天打开 App 的理由，没有日报就没有日活' },
    { key: 'valid_rate', pass: total > 0 && validRate >= pack.acceptance.valid_rate_min,
      need: `有效事件率 ≥${Math.round(pack.acceptance.valid_rate_min * 100)}%`, got: total ? Math.round(validRate * 100) + '%' : '无事件',
      why: '误报率过高，老板会关掉推送——这个包就死了' },
    { key: 'closed_loop', pass: valid > 0 && closedRate >= pack.acceptance.closed_loop_min,
      need: `整改闭环率 ≥${Math.round(pack.acceptance.closed_loop_min * 100)}%`, got: valid ? Math.round(closedRate * 100) + '%' : '无有效事件',
      why: '只报不管 = 无效交付；闭环才形成"整改清单"这个持续价值' },
  ];
  const passAll = checks.every(c => c.pass);
  const verdict = passAll ? 'pass' : 'fail';
  const reason = passAll
    ? '验收通过：日报、有效事件、整改闭环三项均达标'
    : '未通过：' + checks.filter(c => !c.pass).map(c => c.key + '（需要 ' + c.need + '，实际 ' + c.got + '）').join('；');
  await pool.query(
    `INSERT INTO smb_acceptance (customer_ref,pack_code,window_days,daily_report_count,valid_rate,closed_loop_rate,verdict,reason,fallback)
     VALUES (?,?,?,?,?,?,?,?,?)
     ON DUPLICATE KEY UPDATE window_days=VALUES(window_days), daily_report_count=VALUES(daily_report_count),
       valid_rate=VALUES(valid_rate), closed_loop_rate=VALUES(closed_loop_rate),
       verdict=VALUES(verdict), reason=VALUES(reason), fallback=VALUES(fallback)`,
    [ref, pack.code, days, dailyCount, +validRate.toFixed(3), +closedRate.toFixed(3), verdict, reason, verdict === 'fail' ? 1 : 0]);
  return {
    ok: true, customer_ref: ref, pack: pack.code, pack_name: pack.name, window_days: days,
    verdict, reason, checks, fallback: verdict === 'fail',
    fallback_note: verdict === 'fail'
      ? '未达验收标准：按约定回退为 AI NVR 功能（只做本地智能录像，不卖事件库与 AI 增值）'
      : '',
  };
}

// 事件库 → 脱敏指标：直接喂给同业基准，形成"真数据"闭环
async function deriveMetrics({ customer, period, channel, city, industry }) {
  const ref = customerRef(customer);
  const per = String(period || currentPeriod());
  const [rows] = await pool.query(
    `SELECT event_type, COUNT(*) n, AVG(duration_sec) dur FROM smb_event
     WHERE customer_ref=? AND DATE_FORMAT(occurred_at,'%Y-%m')=? AND valid=1 GROUP BY event_type`, [ref, per]);
  const cnt = {}; rows.forEach(r => { cnt[r.event_type] = Number(r.n); });
  const [flow] = await pool.query(
    `SELECT COUNT(*) n FROM smb_event WHERE customer_ref=? AND DATE_FORMAT(occurred_at,'%Y-%m')=? AND event_type='visitor_flow'`, [ref, per]);
  const metrics = {
    cashier_anomaly_rate: +(((cnt.cashier_absent || 0) / 4.33).toFixed(2)),
    night_anomaly_rate: +(((cnt.night_intrusion || 0) / 4.33).toFixed(2)),
    visitor_daily: Math.round((Number((flow && flow[0] && flow[0].n) || 0)) / 30),
  };
  const bench = require('./smb_benchmark');
  const r = await bench.ingestMetrics({ customer, city, industry, period: per, channel, metrics });
  return { ok: r.ok !== false, customer_ref: ref, period: per, derived: metrics, note: '由事件库推导的脱敏指标，进入 k-匿名净室' };
}

module.exports = {
  attachPool, initTables, init, snapshot,
  PACKS, EVENT_TYPES, STORAGE, AI_PRICING, customerRef,
  packs, storageSaving, aiUsage, ingestEvent, events, resolveEvent, dailyReport,
  acceptance, deriveMetrics, currentPeriod,
};
