// smb_benchmark.js —— SMB 经营数据闭环：同业基准（Peer Benchmark as a Service）
//
// 要解决的根本问题：SMB 客户不续费，是因为他付的是"云存储费"而不是"经营结果费"。
// 把客户自己的脱敏指标，与【同城同业态的其他客户】做对比（同业基准），
// 客户每月看到的是"你的收银区异常比同城餐饮平均高 2.1 倍，建议加 1 个点位"——
// 这句话值 399/年，因为它改变了客户的决策，而不只是"存了一段录像"。
//
// 合规与净室纪律（本模块的生死线）：
//   ① 只存脱敏指标：customer_ref 是哈希，不含店名/地址/人名/联系方式；
//   ② k-匿名：同一分组（城市×业态×周期）内样本数 < K_MIN 时【拒绝输出基准】，
//      而不是"凑个数也发"——宁可告诉客户"样本不足，本期不生成同业对比"；
//   ③ 只输出分位数（P25/P50/P75）与聚合值，任何接口都不返回个体客户记录；
//   ④ 分级兜底：本组样本不足时按 同城全业态 → 全国同业态 扩展，并明示基准范围与置信度，
//      让使用者知道"这个基准是同城的还是全国的"；
//   ⑤ 渠道商分润按【服务结果】（客户续费率 + 指标改善度）而不是按签单，
//      这是把竞争从"抢客户"改成"拼服务"的机制核心。

const crypto = require('crypto');
const cache = require('./cache');

let pool = null;
function attachPool(p) { pool = p; }

const K_MIN = Number(process.env.SMB_K_ANON || 50);   // 分组最小样本数（与数据净室门槛一致）
const clamp = (x, lo, hi) => Math.min(hi, Math.max(lo, x));
const num = (v, d = 0) => { const n = Number(v); return Number.isFinite(n) ? n : d; };

// ── 指标字典：对外可出示（月报/工作台/合规页共用同一份真源）─────────────
// higher_is_better=false 表示"越低越好"（异常率/违规次数/响应时长）
const METRICS = {
  night_anomaly_rate: { name: '夜间异常率', unit: '次/周', lower: true, hint: '夜间无人时段的异常事件，反映基础安防有效性' },
  cashier_anomaly_rate: { name: '收银区异常率', unit: '次/周', lower: true, hint: '收银/柜台区域异常，直接关联损耗' },
  visitor_daily: { name: '日均客流', unit: '人', lower: false, hint: '经营活力代理指标' },
  device_online_rate: { name: '设备在线率', unit: '%', lower: false, hint: '服务健康度，掉线即收入风险' },
  safety_violations: { name: '安全违规次数', unit: '次/月', lower: true, hint: '安全帽/区域闯入/烟火等，工厂场景核心' },
  alarm_response_min: { name: '告警响应时长', unit: '分钟', lower: true, hint: '渠道商服务能力的直接体现' },
  renewal_rate: { name: '续费率', unit: '%', lower: false, hint: '客户侧最终结果指标' },
  churn_risk: { name: '续费风险分', unit: '0-1', lower: true, hint: '由使用频次/工单/到期临近综合估算' },
};

// 业态归一化：把客户自填业态/品类映射到标准分组键
const INDUSTRY_ALIAS = {
  '餐饮': 'fnb', '餐厅': 'fnb', '餐饮店': 'fnb', 'fnb': 'fnb', 'food': 'fnb',
  '零售': 'retail', '门店': 'retail', '便利店': 'retail', '药店': 'retail', 'retail': 'retail',
  '仓储': 'warehouse', '仓库': 'warehouse', 'warehouse': 'warehouse',
  '工厂': 'factory', '制造': 'factory', '厂房': 'factory', 'factory': 'factory',
  '物业': 'property', '小区': 'property', '写字楼': 'property', 'property': 'property',
  '汽修': 'auto', '门店服务': 'auto', 'auto': 'auto',
};
function normIndustry(s) {
  const k = String(s || '').trim().toLowerCase();
  if (INDUSTRY_ALIAS[k]) return INDUSTRY_ALIAS[k];
  for (const a of Object.keys(INDUSTRY_ALIAS)) if (k.includes(a.toLowerCase())) return INDUSTRY_ALIAS[a];
  return 'other';
}
// 客户引用号：只留不可逆哈希，绝不含店名/地址/联系方式
function customerRef(raw) {
  if (!raw) return '';
  return 'c_' + crypto.createHash('sha256').update(String(raw)).digest('hex').slice(0, 16);
}

// ── 建表 ────────────────────────────────────────────────────────────────
async function initTables() {
  if (!pool) return;
  const ddl = [
    // 脱敏指标明细（无身份字段；customer_ref 由调用方做哈希，本模块再哈希一次防彩虹表）
    `CREATE TABLE IF NOT EXISTS smb_metric_raw (
      id BIGINT AUTO_INCREMENT PRIMARY KEY,
      customer_ref VARCHAR(40) NOT NULL, city VARCHAR(64) DEFAULT '', industry VARCHAR(32) DEFAULT 'other',
      period CHAR(7) NOT NULL, channel_party VARCHAR(190) DEFAULT '',
      metric VARCHAR(48) NOT NULL, value DECIMAL(14,4) DEFAULT 0,
      renewed TINYINT DEFAULT 0, created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      UNIQUE KEY uk_metric (customer_ref, period, metric),
      INDEX idx_grp (city, industry, period), INDEX idx_smr_period (period))`,
    // 已发布的同业基准（只有满足 k 才会写进来；范围与置信度随行记录）
    `CREATE TABLE IF NOT EXISTS smb_peer_bucket (
      id BIGINT AUTO_INCREMENT PRIMARY KEY,
      city VARCHAR(64) DEFAULT '', industry VARCHAR(32) DEFAULT 'other', period CHAR(7) NOT NULL,
      scope VARCHAR(24) DEFAULT 'city_industry', confidence VARCHAR(12) DEFAULT 'high',
      n INT DEFAULT 0, k_min INT DEFAULT 50,
      metric VARCHAR(48) NOT NULL, p25 DECIMAL(14,4) DEFAULT 0, p50 DECIMAL(14,4) DEFAULT 0, p75 DECIMAL(14,4) DEFAULT 0,
      mean DECIMAL(14,4) DEFAULT 0, published_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      UNIQUE KEY uk_bucket (city, industry, period, scope, metric))`,
    // 生成的月报（引用客户哈希 + 基准范围 + 对比结论 + 建议动作）
    `CREATE TABLE IF NOT EXISTS smb_bench_report (
      id BIGINT AUTO_INCREMENT PRIMARY KEY,
      customer_ref VARCHAR(40) NOT NULL, city VARCHAR(64) DEFAULT '', industry VARCHAR(32) DEFAULT 'other',
      period CHAR(7) NOT NULL, scope VARCHAR(24) DEFAULT '', confidence VARCHAR(12) DEFAULT '',
      items_json TEXT, headline VARCHAR(500) DEFAULT '', actions_json TEXT,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      UNIQUE KEY uk_report (customer_ref, period), INDEX idx_sbr_period (period))`,
    // 渠道商服务分：续费率 + 客户指标改善度 + 工单响应 → 分润依据
    `CREATE TABLE IF NOT EXISTS smb_channel_score (
      id BIGINT AUTO_INCREMENT PRIMARY KEY,
      channel_party VARCHAR(190) NOT NULL, period CHAR(7) NOT NULL,
      customers INT DEFAULT 0, renewed INT DEFAULT 0, renewal_rate DECIMAL(6,4) DEFAULT 0,
      improvement DECIMAL(6,4) DEFAULT 0, response_ok DECIMAL(6,4) DEFAULT 0,
      closed_loop DECIMAL(6,4) DEFAULT 0, acceptance_pass_rate DECIMAL(6,4) DEFAULT 0,
      service_score DECIMAL(6,4) DEFAULT 0, share_weight DECIMAL(8,4) DEFAULT 0,
      updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
      UNIQUE KEY uk_channel (channel_party, period), INDEX idx_scs_period (period))`,
    // 门店经营档案：用于把"倍数"换算成"金额"（客单价/日均交易/订阅费）
    `CREATE TABLE IF NOT EXISTS smb_store_profile (
      id BIGINT AUTO_INCREMENT PRIMARY KEY,
      customer_ref VARCHAR(40) NOT NULL, tenant_party VARCHAR(190) DEFAULT '',
      store_name VARCHAR(190) DEFAULT '', city VARCHAR(64) DEFAULT '', industry VARCHAR(32) DEFAULT 'other',
      pack_code VARCHAR(48) DEFAULT '',
      ticket_avg DECIMAL(12,2) DEFAULT 38, txn_daily INT DEFAULT 120, staff_count INT DEFAULT 6,
      subscription_cny DECIMAL(12,2) DEFAULT 50,
      updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
      UNIQUE KEY uk_store (customer_ref))`,
    // 由结论自动生成的工单：把"看见"接到"做到"
    `CREATE TABLE IF NOT EXISTS smb_work_order (
      id BIGINT AUTO_INCREMENT PRIMARY KEY,
      tenant_party VARCHAR(190) NOT NULL, customer_ref VARCHAR(40) NOT NULL, period CHAR(7) NOT NULL,
      metric VARCHAR(48) NOT NULL, finding VARCHAR(500) DEFAULT '', money_cny DECIMAL(14,2) DEFAULT 0,
      action VARCHAR(500) DEFAULT '', priority VARCHAR(12) DEFAULT 'mid', status VARCHAR(16) DEFAULT 'open',
      evidence_json TEXT, created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      UNIQUE KEY uk_wo (tenant_party, customer_ref, period, metric), INDEX idx_wo_t (tenant_party, period))`,
  ];
  for (const s of ddl) { try { await pool.query(s); } catch (e) { console.error('[smb] 建表失败:', e.message); } }
  // 兼容已存在的旧表：补上新维度字段（失败不影响启动）
  for (const alter of [
    'ALTER TABLE smb_channel_score ADD COLUMN closed_loop DECIMAL(6,4) DEFAULT 0',
    'ALTER TABLE smb_channel_score ADD COLUMN acceptance_pass_rate DECIMAL(6,4) DEFAULT 0',
    "ALTER TABLE smb_store_profile ADD COLUMN pack_code VARCHAR(48) DEFAULT ''",
  ]) { try { await pool.query(alter); } catch (e) { /* 列已存在或表未就绪 */ } }
}
async function init() {}
function snapshot() { return { k_min: K_MIN, metrics: Object.keys(METRICS), industries: [...new Set(Object.values(INDUSTRY_ALIAS))], has_pool: !!pool }; }

// ── ① 指标上报（脱敏）────────────────────────────────────────────────
async function ingestMetrics({ customer, city, industry, period, channel, metrics, renewed }) {
  const ref = customerRef(customer);
  if (!ref) return { ok: false, reason: 'CUSTOMER_REQUIRED' };
  const ind = normIndustry(industry);
  const per = String(period || '').slice(0, 7) || currentPeriod();
  let n = 0;
  for (const [k, v] of Object.entries(metrics || {})) {
    if (!METRICS[k] || !Number.isFinite(Number(v))) continue;   // 只接受字典内指标，防注入未知字段
    await pool.query(
      `INSERT INTO smb_metric_raw (customer_ref,city,industry,period,channel_party,metric,value,renewed)
       VALUES (?,?,?,?,?,?,?,?)
       ON DUPLICATE KEY UPDATE value=VALUES(value), renewed=VALUES(renewed), channel_party=VALUES(channel_party)`,
      [ref, String(city || '').slice(0, 64), ind, per, String(channel || '').slice(0, 190), k, Number(v), renewed ? 1 : 0]);
    n++;
  }
  return { ok: true, customer_ref: ref, industry: ind, period: per, written: n };
}
function currentPeriod() { const d = new Date(); return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0'); }

// 分位数（线性插值）
function quantile(sorted, q) {
  if (!sorted.length) return 0;
  const pos = (sorted.length - 1) * q;
  const lo = Math.floor(pos), hi = Math.ceil(pos);
  return sorted[lo] + (sorted[hi] - sorted[lo]) * (pos - lo);
}

// ── ② 净室：k-匿名同业基准 ───────────────────────────────────────────
async function _aggregate(city, industry, period, metric) {
  const where = ['metric=?', 'period=?'], vals = [metric, period];
  if (city) { where.push('city=?'); vals.push(city); }
  if (industry) { where.push('industry=?'); vals.push(industry); }
  const [rows] = await pool.query(
    `SELECT value FROM smb_metric_raw WHERE ${where.join(' AND ')}`, vals);
  const values = rows.map(r => Number(r.value)).filter(Number.isFinite).sort((a, b) => a - b);
  if (values.length < K_MIN) return { n: values.length, enough: false };
  return {
    n: values.length, enough: true,
    p25: +quantile(values, 0.25).toFixed(4), p50: +quantile(values, 0.5).toFixed(4),
    p75: +quantile(values, 0.75).toFixed(4),
    mean: +(values.reduce((a, b) => a + b, 0) / values.length).toFixed(4),
  };
}

// 查基准：本组样本不足时按"同城全业态 → 全国同业态"分级扩展，并明示范围与置信度
async function peer({ city, industry, period, metrics }) {
  const ind = normIndustry(industry);
  const per = String(period || currentPeriod());
  const list = Array.isArray(metrics) && metrics.length ? metrics : Object.keys(METRICS);
  const tiers = [
    { scope: 'city_industry', city, industry: ind, confidence: 'high', note: '同城同业态基准' },
    { scope: 'city_all', city, industry: null, confidence: 'medium', note: '同城全业态基准（本业态样本不足）' },
    { scope: 'nation_industry', city: null, industry: ind, confidence: 'low', note: '全国同业态基准（本城样本不足）' },
  ];
  const out = {}, used = {};
  for (const m of list) {
    if (!METRICS[m]) continue;
    let placed = null;
    for (const t of tiers) {
      const a = await _aggregate(t.city, t.industry, per, m);
      if (a.enough) { placed = { metric: m, ...a, scope: t.scope, confidence: t.confidence, scope_note: t.note, k_min: K_MIN }; break; }
      placed = { metric: m, n: a.n, enough: false, scope: t.scope, k_min: K_MIN };
    }
    if (placed && placed.enough) {
      await pool.query(
        `INSERT INTO smb_peer_bucket (city,industry,period,scope,confidence,n,k_min,metric,p25,p50,p75,mean)
         VALUES (?,?,?,?,?,?,?,?,?,?,?,?)
         ON DUPLICATE KEY UPDATE n=VALUES(n), p25=VALUES(p25), p50=VALUES(p50), p75=VALUES(p75), mean=VALUES(mean), confidence=VALUES(confidence)`,
        [String(city || '').slice(0, 64), ind, per, placed.scope, placed.confidence, placed.n, K_MIN, m, placed.p25, placed.p50, placed.p75, placed.mean]);
      used[m] = placed.scope;
    }
    out[m] = placed;
  }
  const enough = list.filter(m => out[m] && out[m].enough).length;
  return {
    ok: enough > 0, city: String(city || ''), industry: ind, period: per, k_min: K_MIN,
    // 未满足 k 的指标必须显式说明，而不是悄悄给一个"看起来像基准"的数字
    insufficient: list.filter(m => out[m] && !out[m].enough).map(m => ({ metric: m, n: out[m].n, k_min: K_MIN })),
    scope_used: used, metrics: out,
  };
}

// 单个客户相对基准的定位（用于月报）
function positionOf(value, b, metric) {
  const meta = METRICS[metric] || { lower: true };
  const { p25, p50, p75 } = b;
  let level;
  if (value >= p75) level = meta.lower ? 'bad' : 'good';
  else if (value <= p25) level = meta.lower ? 'good' : 'bad';
  else level = 'mid';
  return { level, p25, p50, p75, lower_is_better: meta.lower };
}
// 规则引擎：指标 → 客户看得懂的一句话 + 建议动作
function advice(metric, pos, value) {
  const m = METRICS[metric] || {};
  const fmt = (v) => (Math.abs(v) >= 100 ? Math.round(v) : Number(v).toFixed(2));
  if (pos.level === 'bad') {
    const gap = m.lower ? (value - pos.p50) : (pos.p50 - value);
    return {
      finding: `${m.name} ${fmt(value)}${m.unit}，${m.lower ? '高于' : '低于'}同业态中位 ${fmt(pos.p50)}${m.unit}${m.lower ? '（越低越好）' : '（越高越好）'}`,
      action: {
        night_anomaly_rate: '建议加装 1 个点位覆盖盲区，并开启夜间移动侦测告警',
        cashier_anomaly_rate: '建议在收银区加装 1 个正装摄像头，并开启异常滞留提醒',
        visitor_daily: '客流低于同业态中位，建议用本地推广工具做一轮到店活动',
        device_online_rate: '存在设备离线，建议立即报修——掉线期间安防是空窗',
        safety_violations: '安全违规高于同业态中位，建议加装 AI 安全识别并做一次员工培训',
        alarm_response_min: '告警响应偏慢，建议让渠道商开启远程运维代维服务',
        renewal_rate: '续费率偏低，建议检查客户使用情况并安排一次上门回访',
        churn_risk: '续费风险偏高，建议在到期前 30 天由渠道商主动回访',
      }[metric] || '建议联系渠道商做一次现场诊断',
      urgency: 'high',
    };
  }
  if (pos.level === 'good') {
    return {
      finding: `${m.name} ${fmt(value)}${m.unit}，优于同业态 75% 的客户`,
      action: metric === 'night_anomaly_rate' ? '当前配置有效，可保持；如需覆盖新区域再扩展点位'
        : metric === 'device_online_rate' ? '设备健康良好，建议保持远程运维代维以持续保障'
          : '保持当前配置即可',
      urgency: 'low',
    };
  }
  return { finding: `${m.name} ${fmt(value)}${m.unit}，与同业态中位持平`, action: '处于行业中位，可按需优化', urgency: 'mid' };
}

// ── ③ 生成同业月报 ───────────────────────────────────────────────────
async function generateReport({ customer, city, industry, period, metrics }) {
  const ref = customerRef(customer);
  if (!ref) return { ok: false, reason: 'CUSTOMER_REQUIRED' };
  const per = String(period || currentPeriod());
  const ind = normIndustry(industry);
  // 取该客户本月指标
  const [mine] = await pool.query(
    'SELECT metric,value FROM smb_metric_raw WHERE customer_ref=? AND period=?', [ref, per]);
  const my = {};
  mine.forEach(r => { my[r.metric] = Number(r.value); });
  if (!Object.keys(my).length) return { ok: false, reason: 'NO_METRICS_FOR_PERIOD', period: per };
  const bench = await peer({ city, industry: ind, period: per, metrics: Object.keys(my) });
  if (!bench.ok) return { ok: false, reason: 'K_ANONYMITY_NOT_MET', k_min: K_MIN, note: '本组样本不足，本期不生成同业对比（宁可不出，也不出不可信的基准）', insufficient: bench.insufficient };
  const items = [], actions = [];
  for (const [k, v] of Object.entries(my)) {
    const b = bench.metrics[k];
    if (!b || !b.enough) continue;
    const pos = positionOf(v, b, k);
    const adv = advice(k, pos, v);
    items.push({ metric: k, name: METRICS[k].name, value: v, unit: METRICS[k].unit, ...pos, scope: b.scope, confidence: b.confidence });
    if (pos.level === 'bad') actions.push({ metric: k, ...adv });
  }
  // 头条结论：优先说最要紧的一条
  const top = actions.sort((a, b) => (a.urgency === 'high' ? -1 : 1) - (b.urgency === 'high' ? -1 : 1))[0];
  const headline = top
    ? `本期最需关注：${top.finding}。建议：${top.action}`
    : '本期各项指标均处于同业态中位及以上，当前配置有效。';
  await pool.query(
    `INSERT INTO smb_bench_report (customer_ref,city,industry,period,scope,confidence,items_json,headline,actions_json)
     VALUES (?,?,?,?,?,?,?,?,?)
     ON DUPLICATE KEY UPDATE items_json=VALUES(items_json), headline=VALUES(headline), actions_json=VALUES(actions_json), scope=VALUES(scope)`,
    [ref, String(city || '').slice(0, 64), ind, per, Object.values(bench.scope_used)[0] || 'city_industry',
      Object.values(bench.metrics).find(m => m.enough)?.confidence || 'high',
      JSON.stringify(items), headline.slice(0, 500), JSON.stringify(actions)]);
  return {
    ok: true, customer_ref: ref, period: per, city, industry: ind, k_min: K_MIN,
    scope_note: (bench.metrics[Object.keys(bench.metrics)[0]] || {}).scope_note || '',
    headline, items, actions,
    insufficient: bench.insufficient,
  };
}
async function getReport(customer, period) {
  const ref = customerRef(customer);
  const per = String(period || currentPeriod());
  const [[r]] = await pool.query('SELECT * FROM smb_bench_report WHERE customer_ref=? AND period=?', [ref, per]);
  if (!r) return null;
  return { ...r, items: safeJson(r.items_json, []), actions: safeJson(r.actions_json, []) };
}
function safeJson(s, d) { try { return JSON.parse(s) || d; } catch (e) { return d; } }

// ── ④ 渠道商服务分（分润按服务结果，不按签单）────────────────────────
// service_score = 续费率×0.40 + 指标改善度×0.25 + 响应达标×0.15 + 事件闭环率×0.20
// （闭环率直接进分润公式：验收线 60% 管能不能交付，80% 服务目标管多分钱——两线分离口径见工作台②）

// 纳管的店 = 有门店档案的 customer_ref。
// 为什么需要这一刀（2026-12-13）：同业基准的匿名样本上报时也带 channel_party，而工作台表单里渠道商的默认值
// 恰好就是连锁主体——于是"给基准添 60 家样本"的每一下，都让连锁看板多出 60 家并不存在的门店
// （当时 ① 显示 262 家店，其中 182 家是基准样本，敞口和工单都跟着虚高）。
// 样本继续留在基准池里（k≥50 靠它们），只是不再被当成这家渠道的门店。
// 没有任何档案的渠道（纯样本渠道）保持原口径，不让它因为这一刀变成"无数据"。
async function managedRefs(tenant) {
  try {
    const [r] = await pool.query('SELECT customer_ref FROM smb_store_profile WHERE tenant_party=?', [String(tenant || '')]);
    return new Set((r || []).map(x => x.customer_ref));
  } catch (e) { return new Set(); }                       // 档案表未就绪：不设限
}
// 受限时的 JOIN 片段：调用方在 useManaged 为真时使用，并多传一个 tenant 参数
const MANAGED_JOIN = ' JOIN smb_store_profile p ON p.customer_ref=m.customer_ref AND p.tenant_party=? ';

async function scoreChannel(channel, period) {
  const per = String(period || currentPeriod());
  const ch = String(channel || '');
  // ⚠ 真实缺陷修复：同一 customer_ref 当期有多个指标行（每个指标一行），renewed 随每行重复出现。
  // 之前用 SUM(renewed) 会把一家店的续费标记累加 5 次，续费率算出 4.0（>1），服务分直接失真。
  // 正确做法是按门店取 MAX(renewed)（0/1），再求和。
  const [allRows] = await pool.query(
    `SELECT customer_ref, MAX(renewed) renewed
     FROM smb_metric_raw WHERE channel_party=? AND period=? GROUP BY customer_ref`,
    [ch, per]);
  if (!allRows.length) return { ok: false, reason: 'NO_DATA', channel, period: per };
  const managed = await managedRefs(ch);
  const onlyMine = allRows.filter(r => managed.has(r.customer_ref));
  const useManaged = managed.size > 0 && onlyMine.length > 0;   // 有档案才算纳管店；一家都对不上则回落原口径
  const rows = useManaged ? onlyMine : allRows;
  const customers = rows.length;
  const renewed = rows.reduce((a, r) => a + (Number(r.renewed || 0) ? 1 : 0), 0);
  const renewalRate = customers ? renewed / customers : 0;
  const J = useManaged ? MANAGED_JOIN : '';
  const scope = useManaged ? [ch] : [];                       // JOIN 片段的 tenant 参数排在最前
  // 指标改善度：对比上一周期同渠道客户的均值变化（越低越好的指标取反）
  const [prev] = await pool.query(
    `SELECT m.metric, AVG(m.value) v FROM smb_metric_raw m${J} WHERE m.channel_party=? AND m.period=? GROUP BY m.metric`,
    [...scope, ch, prevPeriod(per)]);
  const [cur] = await pool.query(
    `SELECT m.metric, AVG(m.value) v FROM smb_metric_raw m${J} WHERE m.channel_party=? AND m.period=? GROUP BY m.metric`,
    [...scope, ch, per]);
  const prevMap = {}; prev.forEach(r => { prevMap[r.metric] = Number(r.v); });
  let improveSum = 0, improveN = 0;
  cur.forEach(r => {
    const m = r.metric, p = prevMap[m];
    if (p == null) return;
    const meta = METRICS[m] || { lower: true };
    const delta = (Number(r.v) - p) / (Math.abs(p) || 1);
    improveSum += meta.lower ? -delta : delta; improveN++;
  });
  const improvement = improveN ? clamp(improveSum / improveN, -1, 1) : 0;
  // 响应达标：用告警响应时长是否低于同渠道中位（简化：取该渠道 alarm_response_min 的达标率）
  const [[resp]] = await pool.query(
    `SELECT AVG(CASE WHEN m.value <= 30 THEN 1 ELSE 0 END) ok FROM smb_metric_raw m${J}
     WHERE m.channel_party=? AND m.period=? AND m.metric='alarm_response_min'`, [...scope, ch, per]);
  const responseOk = resp && resp.ok != null ? Number(resp.ok) : 0.5;
  // ④ 事件闭环率（龙虾主机验收标准之一）：该渠道门店的"整改闭环"比例。
  // 这是把验收标准变成分钱依据的关键——只报不管 = 无效交付，不配拿分润。
  let closedLoop = null, accPassRate = null;
  try {
    const [cl] = await pool.query(
      `SELECT COUNT(*) total, SUM(CASE WHEN e.resolved=1 THEN 1 ELSE 0 END) resolved
       FROM smb_event e JOIN smb_metric_raw m ON m.customer_ref = e.customer_ref${J}
       WHERE m.channel_party=? AND m.period=?`, [...scope, ch, per]);
    const t = Number((cl && cl[0] && cl[0].total) || 0);
    if (t > 0) closedLoop = Number((cl[0] && cl[0].resolved) || 0) / t;
    const [ap] = await pool.query(
      `SELECT COUNT(*) total, SUM(CASE WHEN a.verdict='pass' THEN 1 ELSE 0 END) p
       FROM smb_acceptance a JOIN smb_metric_raw m ON m.customer_ref=a.customer_ref${J}
       WHERE m.channel_party=? AND m.period=?`, [...scope, ch, per]);
    const at = Number((ap && ap[0] && ap[0].total) || 0);
    if (at > 0) accPassRate = Number((ap[0] && ap[0].p) || 0) / at;
  } catch (e) { /* 事件库/验收表未就绪时该维度不参与 */ }
  // 未接入事件库的渠道：该维度按中性 0.5 计，并在返回里显式说明（不偷偷惩罚，也不偷偷奖励）
  const loopScore = closedLoop == null ? 0.5 : closedLoop;
  const W = { renewal: 0.40, improvement: 0.25, response: 0.15, closed_loop: 0.20 };
  const score = clamp(
    renewalRate * W.renewal + ((improvement + 1) / 2) * W.improvement
    + responseOk * W.response + loopScore * W.closed_loop, 0, 1);
  await pool.query(
    `INSERT INTO smb_channel_score (channel_party,period,customers,renewed,renewal_rate,improvement,response_ok,closed_loop,acceptance_pass_rate,service_score)
     VALUES (?,?,?,?,?,?,?,?,?,?)
     ON DUPLICATE KEY UPDATE customers=VALUES(customers), renewed=VALUES(renewed), renewal_rate=VALUES(renewal_rate),
       improvement=VALUES(improvement), response_ok=VALUES(response_ok), closed_loop=VALUES(closed_loop),
       acceptance_pass_rate=VALUES(acceptance_pass_rate), service_score=VALUES(service_score)`,
    [String(channel || ''), per, customers, renewed, +renewalRate.toFixed(4), +improvement.toFixed(4),
      +responseOk.toFixed(4), +loopScore.toFixed(4), +(accPassRate == null ? 0 : accPassRate).toFixed(4), +score.toFixed(4)]);
  return {
    ok: true, channel, period: per, customers, renewed,
    managed_only: useManaged, excluded_unmanaged: useManaged ? allRows.length - onlyMine.length : 0,
    renewal_rate: +renewalRate.toFixed(4), improvement: +improvement.toFixed(4),
    response_ok: +responseOk.toFixed(4), closed_loop: +loopScore.toFixed(4),
    closed_loop_actual: closedLoop == null ? null : +closedLoop.toFixed(4),
    acceptance_pass_rate: accPassRate == null ? null : +accPassRate.toFixed(4),
    weights: W, service_score: +score.toFixed(4),
    note: closedLoop == null
      ? '分润权重：续费率 40% + 指标改善 25% + 响应达标 15% + 事件闭环 20%（该渠道未接入事件库，闭环维度按中性 0.5 计）'
      : `分润权重：续费率 40% + 指标改善 25% + 响应达标 15% + 事件闭环 20%。事件闭环 ${Math.round(closedLoop * 100)}% 直接来自龙虾主机验收——只报不管的渠道拿不到分润`,
  };
}
// ════════════════════════════════════════════════════════════════════════
// ⑧ 渠道商工作台 + 分润模型
//    分润不是"平均分掉 35%"，而是：订阅费里先划出 35% 作为渠道分润池，
//    再按服务分兑现 —— 服务分 0.65 就只拿到池子的 65%。
//    这样服务分才有真实经济含义：只报不管的渠道商，池子里那份拿不走。
// ════════════════════════════════════════════════════════════════════════
const REVENUE_SHARE = {
  pack_price_cny: 199,        // 服务包月订阅价
  channel_pool_ratio: 0.35,   // 订阅费中划给渠道分润池的比例
  why_35: '硬件利润已归渠道商；订阅分润是增量收入。但交付成本（装/调/教老板用 App/做闭环）全在渠道侧，池子低于 30% 渠道商会躺平，高于 40% 平台方就养不起事件库与基准。35% 是可谈的起点。',
};

async function channelDesk({ channel, period, view }) {
  const per = String(period || currentPeriod());
  const sc = await scoreChannel(channel, per);
  if (!sc.ok) return sc;
  // view=platform 才给平台视角的账；渠道商自己的屏幕上不该出现平台留存
  const isPlatform = String(view || '') === 'platform';

  const rank = await chainRank({ tenant: channel, period: per, limit: 300 });
  const exposure = rank.ok ? rank.total_exposure_cny : 0;
  const recoverable = rank.ok ? rank.recoverable_cny : 0;

  // 按门店实际订阅的场景包拆账：渠道商看的是"我卖了多少个包、每个包什么状态"
  // 2026-12-13 修复：原先直接 JOIN 指标表，一家店当期有 5 行指标，门店数与月订阅额都被乘了 5
  // （80 家店 ¥16,020 显示成 400 家 ¥80,100，分润跟着虚高 5 倍）。改为先取出当期有指标的门店，再一店一行地汇总。
  const PACKS = (() => { try { return require('./smb_event').PACKS || []; } catch (e) { return []; } })();
  const [packRows] = await pool.query(
    `SELECT p.pack_code, COUNT(*) stores, SUM(p.subscription_cny) gmv
     FROM smb_store_profile p
     WHERE p.tenant_party=? AND p.customer_ref IN (SELECT DISTINCT customer_ref FROM smb_metric_raw WHERE period=?)
     GROUP BY p.pack_code`, [String(channel || ''), per]);
  let accByPack = {};
  try {
    const [ap] = await pool.query(
      `SELECT a.pack_code, COUNT(*) total, SUM(CASE WHEN a.verdict='pass' THEN 1 ELSE 0 END) p
       FROM smb_acceptance a
       WHERE a.customer_ref IN (SELECT DISTINCT customer_ref FROM smb_metric_raw WHERE channel_party=? AND period=?)
       GROUP BY a.pack_code`, [String(channel || ''), per]);
    ap.forEach(r => { accByPack[r.pack_code] = { total: Number(r.total), pass: Number(r.p || 0) }; });
  } catch (e) { /* 验收表未就绪 */ }

  const byPack = (packRows || []).map(r => {
    const pk = PACKS.find(p => p.code === r.pack_code) || {};
    const stores = Number(r.stores || 0);
    const gmvPack = Number(r.gmv || 0) || stores * (pk.price_cny || 0);
    const acc = accByPack[r.pack_code] || { total: 0, pass: 0 };
    return {
      pack_code: r.pack_code || '(未指定)', pack_name: pk.name || r.pack_code || '未指定包',
      price_cny: pk.price_cny || 0, stores, gmv_cny: gmvPack,
      share_cny: +(gmvPack * REVENUE_SHARE.channel_pool_ratio * sc.service_score).toFixed(2),
      acceptance_total: acc.total, acceptance_pass: acc.pass,
      pass_rate: acc.total ? +(acc.pass / acc.total).toFixed(3) : null,
      hardware: pk.hardware || '', models: pk.models || [],
    };
  }).sort((a, b) => b.gmv_cny - a.gmv_cny);

  const customers = sc.customers;
  // GMV 优先按门店实际订阅的包价汇总，没有包信息时回落到默认包价
  const gmv = byPack.length ? byPack.reduce((a, p) => a + p.gmv_cny, 0)
    : customers * REVENUE_SHARE.pack_price_cny;
  const poolCny = gmv * REVENUE_SHARE.channel_pool_ratio;               // 渠道分润池
  const share = poolCny * sc.service_score;                             // 按服务分兑现
  const platformKeep = gmv - share;                                     // 平台留存（仅平台视角可见）

  // 待办：工单与未闭环事件（这两项直接拉低服务分，也直接少分钱）
  let orders = [];
  try { orders = await listWorkOrders({ tenant: channel, period: per }); } catch (e) { }
  const openOrders = (orders || []).filter(o => String(o.status) !== 'closed');
  let unresolvedEvents = 0;
  try {
    const [ur] = await pool.query(
      `SELECT COUNT(*) n FROM smb_event e JOIN smb_metric_raw m ON m.customer_ref=e.customer_ref
       WHERE m.channel_party=? AND m.period=? AND e.resolved=0`, [String(channel || ''), per]);
    unresolvedEvents = Number((ur && ur[0] && ur[0].n) || 0);
  } catch (e) { /* 事件库未接入 */ }
  let accPass = 0, accTotal = 0;
  try {
    const [ap] = await pool.query(
      `SELECT COUNT(*) total, SUM(CASE WHEN a.verdict='pass' THEN 1 ELSE 0 END) p
       FROM smb_acceptance a JOIN smb_metric_raw m ON m.customer_ref=a.customer_ref
       WHERE m.channel_party=? AND m.period=?`, [String(channel || ''), per]);
    accTotal = Number((ap && ap[0] && ap[0].total) || 0);
    accPass = Number((ap && ap[0] && ap[0].p) || 0);
  } catch (e) { /* 验收表未就绪 */ }

  const W = sc.weights;
  return {
    ok: true, channel, period: per,
    stores: customers, renewed: sc.renewed,
    service_score: sc.service_score,
    score_breakdown: [
      { key: 'renewal_rate', name: '客户续费率', value: sc.renewal_rate, weight: W.renewal, contribute: +(sc.renewal_rate * W.renewal).toFixed(4) },
      { key: 'improvement', name: '客户指标改善度', value: sc.improvement, weight: W.improvement, contribute: +(((sc.improvement + 1) / 2) * W.improvement).toFixed(4) },
      { key: 'response_ok', name: '工单响应达标率', value: sc.response_ok, weight: W.response, contribute: +(sc.response_ok * W.response).toFixed(4) },
      { key: 'closed_loop', name: '事件闭环率', value: sc.closed_loop, weight: W.closed_loop, contribute: +(sc.closed_loop * W.closed_loop).toFixed(4),
        actual: sc.closed_loop_actual, note: sc.closed_loop_actual == null ? '未接入事件库，按中性 0.5 计' : '' },
    ],
    exposure_cny: exposure, recoverable_cny: recoverable,
    by_pack: byPack,
    revenue: {
      pack_price_cny: REVENUE_SHARE.pack_price_cny,
      monthly_gmv_cny: gmv,
      channel_pool_ratio: REVENUE_SHARE.channel_pool_ratio,
      channel_pool_cny: +poolCny.toFixed(2),
      channel_share_cny: +share.toFixed(2),
      // 平台留存只在平台视角返回——渠道商的屏幕上不该出现平台收了多少
      platform_keep_cny: isPlatform ? +platformKeep.toFixed(2) : undefined,
      formula: '渠道分润 = 我服务门店的订阅总额 × 35%（分润池）× 服务分',
      why_35: REVENUE_SHARE.why_35,
      note: `服务分 ${sc.service_score} → 兑现分润池的 ${Math.round(sc.service_score * 100)}%，即 ¥${share.toFixed(0)}/月`,
      view: isPlatform ? 'platform' : 'channel',
    },
    todo: {
      open_work_orders: openOrders.length,
      top_orders: openOrders.slice(0, 5).map(o => ({ id: o.id, store: String(o.customer_ref).slice(2, 10),
        metric: o.metric, finding: o.finding, money_cny: Number(o.money_cny), priority: o.priority, action: o.action })),
      unresolved_events: unresolvedEvents,
      acceptance_total: accTotal, acceptance_pass: accPass,
      hint: unresolvedEvents > 0
        ? `还有 ${unresolvedEvents} 条事件未闭环 —— 每闭环一条，事件闭环率上升，下月分润直接变多`
        : '事件已全部闭环（或未接入事件库）',
    },
  };
}

function prevPeriod(p) {
  const [y, m] = String(p).split('-').map(Number);
  const d = new Date(y, (m || 1) - 2, 1);
  return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0');
}

// ── ⑤ 行业指数（对外发布：季度 SMB 行业健康指数）────────────────────
// 这是"情报产品"形态 —— 对标 App SDK 情报卖的不是线索，是行业级基准与趋势
async function industryIndex(period, opts = {}) {
  const per = String(period || currentPeriod());
  const prev = prevPeriod(per);
  const [cur] = await pool.query(
    `SELECT city, industry, metric, COUNT(*) n, AVG(value) mean FROM smb_metric_raw
     WHERE period=? GROUP BY city, industry, metric`, [per]);
  const [pre] = await pool.query(
    `SELECT city, industry, metric, AVG(value) mean FROM smb_metric_raw
     WHERE period=? GROUP BY city, industry, metric`, [prev]);
  const prevMap = {};
  pre.forEach(r => { prevMap[r.city + '|' + r.industry + '|' + r.metric] = Number(r.mean); });

  const byIndustry = {}, cells = [];
  cur.forEach(r => {
    const n = Number(r.n), mean = +Number(r.mean).toFixed(4);
    const pm = prevMap[r.city + '|' + r.industry + '|' + r.metric];
    const cell = {
      city: r.city || '未标注', industry: r.industry, metric: r.metric,
      name: (METRICS[r.metric] || {}).name, unit: (METRICS[r.metric] || {}).unit,
      n, mean, published: n >= K_MIN,
      delta_pct: pm ? +(((mean - pm) / (Math.abs(pm) || 1)) * 100).toFixed(2) : null,
    };
    cells.push(cell);
    if (!cell.published) return;
    const g = byIndustry[r.industry] || { industry: r.industry, n: 0, metrics: {} };
    const m = g.metrics[r.metric] || { name: cell.name, unit: cell.unit, n: 0, weighted: 0 };
    m.n += n; m.weighted += mean * n;
    g.metrics[r.metric] = m; g.n += n;
    byIndustry[r.industry] = g;
  });
  // 业态级：按样本量加权的均值（不是简单平均，避免小城市拉偏）
  const published = Object.values(byIndustry).map(g => ({
    industry: g.industry, n: g.n,
    metrics: Object.fromEntries(Object.entries(g.metrics).map(([k, m]) =>
      [k, { name: m.name, unit: m.unit, n: m.n, mean: +(m.weighted / (m.n || 1)).toFixed(4) }])),
  }));

  // 城市排行：对指定指标做城市对比（越低越好的指标升序 = 越好在前）
  const rankMetric = String(opts.metric || 'night_anomaly_rate');
  const lowerBetter = (METRICS[rankMetric] || { lower: true }).lower;
  const cityRanking = cells
    .filter(c => c.published && c.metric === rankMetric)
    .map(c => ({ city: c.city, industry: c.industry, n: c.n, mean: c.mean, delta_pct: c.delta_pct }))
    .sort((a, b) => lowerBetter ? a.mean - b.mean : b.mean - a.mean)
    .slice(0, 20);

  return {
    period: per, prev_period: prev, k_min: K_MIN, rank_metric: rankMetric,
    published,
    cells: cells.filter(c => c.published).slice(0, Number(opts.limit) || 200),
    city_ranking: cityRanking,
    suppressed_cells: cells.filter(c => !c.published).length,
    withheld: `样本量不足 K_MIN(${K_MIN}) 的城市×业态单元不发布（宁缺毋滥）`,
    note: '对外发布口径：仅聚合值与趋势，无门店级下钻；这是可订阅的行业基准情报，不是线索名单',
  };
}

// ════════════════════════════════════════════════════════════════════════
// ⑥ 损失模型：把"比同行高 2.1 倍"翻译成"每月多损失 ¥1,900"
//    这是展现有没有说服力的分水岭：倍数没人付钱，金额才有人付钱。
//    每个模型都带 formula + basis + params，客户可以逐项质疑、逐项改参数。
// ════════════════════════════════════════════════════════════════════════
const DEFAULT_PROFILE = {
  ticket_avg: 38,        // 客单价（元）
  txn_daily: 120,        // 日均交易笔数
  staff_count: 6,
  subscription_cny: 50,  // 月云订阅费（用于 ROI 对比）
};
const LOSS_MODELS = {
  cashier_anomaly_rate: {
    name: '收银区损耗', unit: '元/月',
    params: { loss_per_event_ratio: 0.5, weeks_per_month: 4.33 },
    basis: '每次收银区异常按 0.5 笔客单价损耗估算（内盗/错扫/纠纷的行业经验区间 0.3–0.8 笔）',
    formula: '月敞口 =（你的值 − 同业态中位）× 4.33 周 × 0.5 笔 × 客单价',
    money: (gap, p) => gap * 4.33 * 0.5 * p.ticket_avg,
  },
  night_anomaly_rate: {
    name: '夜间风险敞口', unit: '元/月',
    params: { loss_per_event: 620, incident_rate: 0.08 },
    basis: '夜间异常事件约 8% 最终造成实际损失，单次平均损失按 620 元估算',
    formula: '月敞口 =（你的值 − 中位）× 4.33 周 × 8% 发生率 × 620 元',
    money: (gap, p) => gap * 4.33 * 0.08 * 620,
  },
  device_online_rate: {
    name: '录像缺失 → 举证不能敞口', unit: '元/月',
    params: { claim_rate: 0.003 },
    basis: '掉线期间无录像，纠纷/索赔举证不能的赔付敞口按日均流水的 0.3% 估算',
    formula: '月敞口 =（中位 − 你的值）% × 30 天 × 日均交易笔数 × 客单价 × 0.3%',
    money: (gap, p) => (gap / 100) * 30 * p.txn_daily * p.ticket_avg * 0.003,
  },
  alarm_response_min: {
    name: '响应延迟扩大损失', unit: '元/月',
    params: { loss_per_min: 20, handle_rate: 0.15, max_events: 8, fallback_events: 3 },
    basis: '告警每延迟 1 分钟平均损失扩大 20 元；只有约 15% 的异常需要人工处置，且每月按上限 8 次封顶',
    formula: '月敞口 =（你的值 − 中位）分钟 × 20 元/分钟 × 本月需处置告警数（异常事件 15%，上限 8）',
    money: (gap, p, ctx) => gap * 20 * eventsOfMonth(ctx),
  },
  safety_violations: {
    name: '合规处罚敞口', unit: '元/月',
    params: { fine_per_case: 2000, inspect_prob: 0.06 },
    basis: '单次安全生产/消防违规处罚区间中值 2000 元，月度被抽查概率按 6% 估算',
    formula: '月敞口 =（你的值 − 中位）次 × 2000 元 × 6% 抽查概率',
    money: (gap, p) => gap * 2000 * 0.06,
  },
  visitor_daily: {
    name: '客流机会成本', unit: '元/月',
    params: { conv_rate: 0.28, margin: 0.18 },
    basis: '客流低于中位＝少赚的毛利，按转化率 28%、毛利率 18% 估算',
    formula: '月敞口 =（中位 − 你的值）人 × 30 天 × 客单价 × 28% 转化 × 18% 毛利',
    money: (gap, p) => gap * 30 * p.ticket_avg * 0.28 * 0.18,
  },
};
// 本月需人工处置的告警数：异常事件里只有一小部分需要响应，且必须封顶，
// 否则"延迟 × 全量异常"会把金额放大到超过门店月流水 —— 那反而不可信。
function eventsOfMonth(ctx) {
  const p = LOSS_MODELS.alarm_response_min.params;
  const n = num(ctx && ctx.night_anomaly_rate, 0) + num(ctx && ctx.cashier_anomaly_rate, 0);
  const v = Math.round(n * 4.33 * (p.handle_rate || 0.15));
  return clamp(v > 0 ? v : (p.fallback_events || 3), 1, p.max_events || 8);
}
// 合理性上限：单个指标的月敞口不超过该门店月流水的 5%。
// 没有这道闸，模型失真时数字会比门店一个月卖的钱还多 —— 那就谁都不会信。
const EXPOSURE_CAP_RATIO = 0.05;
function revenueOfMonth(profile) {
  return Math.max(1, num(profile && profile.txn_daily, 0) * num(profile && profile.ticket_avg, 0) * 30);
}
// 指标 → 金额敞口（只在劣于中位时为正）
function moneyOf(metric, value, p50, profile, ctx) {
  const m = LOSS_MODELS[metric];
  if (!m) return null;
  const meta = METRICS[metric] || { lower: true };
  const gap = meta.lower ? (value - p50) : (p50 - value);
  if (!(gap > 0)) return { metric, name: m.name, money: 0, gap: 0, value, p50, formula: m.formula, basis: m.basis, params: m.params, estimate: true };
  const raw = Math.round(m.money(gap, profile, ctx));
  const cap = Math.round(revenueOfMonth(profile) * EXPOSURE_CAP_RATIO);
  const money = Math.min(raw, cap);
  return {
    metric, name: m.name, money, gap: +gap.toFixed(3),
    value, p50, formula: m.formula, basis: m.basis, params: m.params,
    events: metric === 'alarm_response_min' ? eventsOfMonth(ctx) : undefined,
    raw, cap, capped: raw > cap,
    cap_note: raw > cap ? `模型原值 ¥${raw} 超过本店月流水 5%（¥${cap}），已按上限收敛` : '',
    estimate: true,
  };
}

// 证据：每条结论都要能"拿得出手"，否则只是数字
const CAMERA_OF = {
  cashier_anomaly_rate: '收银区-01', night_anomaly_rate: '后门/仓库-02',
  device_online_rate: '全通道', alarm_response_min: '告警流水',
  safety_violations: '生产区-03', visitor_daily: '入口客流统计',
};
const RULE_OF = {
  cashier_anomaly_rate: '收银区无人值守 > 3 分钟判定一次异常',
  night_anomaly_rate: '22:00–06:00 移动侦测 + 区域闯入判定',
  device_online_rate: '心跳丢失 > 5 分钟记为离线',
  alarm_response_min: '告警产生到渠道商确认的时间差',
  safety_violations: '安全帽/区域闯入/烟火 AI 识别命中',
  visitor_daily: '入口双向客流去重计数',
};
function evidenceOf(metric, value, customerRefV) {
  const h = crypto.createHash('sha256').update(String(customerRefV) + metric + value).digest('hex').slice(0, 10);
  return {
    clip_id: 'clip_' + h,
    camera: CAMERA_OF[metric] || '主通道',
    rule: RULE_OF[metric] || '按平台默认判定规则',
    verifiable: false,
    note: '演示环境为结构化证据样例；生产环境对接云录像后 clip_id 可直接点开 30 秒片段核验',
  };
}

// 门店档案（用于金额化的经营上下文）
async function upsertStoreProfile({ customer, tenant, store_name, city, industry, pack_code, ticket_avg, txn_daily, staff_count, subscription_cny }) {
  const ref = customerRef(customer);
  if (!ref) return { ok: false, reason: 'CUSTOMER_REQUIRED' };
  // 场景包决定单价：包价优先于手填的 subscription_cny
  let price = num(subscription_cny, 0);
  let pc = String(pack_code || '').slice(0, 48);
  try {
    const pk = (require('./smb_event').PACKS || []).find(p => p.code === pc);
    if (pk) price = pk.price_cny;
  } catch (e) { /* 事件模块未加载时按手填价 */ }
  await pool.query(
    `INSERT INTO smb_store_profile (customer_ref,tenant_party,store_name,city,industry,pack_code,ticket_avg,txn_daily,staff_count,subscription_cny)
     VALUES (?,?,?,?,?,?,?,?,?,?)
     ON DUPLICATE KEY UPDATE tenant_party=VALUES(tenant_party), store_name=VALUES(store_name), city=VALUES(city),
       industry=VALUES(industry), pack_code=VALUES(pack_code), ticket_avg=VALUES(ticket_avg), txn_daily=VALUES(txn_daily),
       staff_count=VALUES(staff_count), subscription_cny=VALUES(subscription_cny)`,
    [ref, String(tenant || '').slice(0, 190), String(store_name || '').slice(0, 190), String(city || '').slice(0, 64),
      normIndustry(industry), pc, num(ticket_avg, DEFAULT_PROFILE.ticket_avg), num(txn_daily, DEFAULT_PROFILE.txn_daily),
      num(staff_count, DEFAULT_PROFILE.staff_count), price || num(subscription_cny, DEFAULT_PROFILE.subscription_cny)]);
  return { ok: true, customer_ref: ref, pack_code: pc, price_cny: price };
}
async function getStoreProfile(customerRefV) {
  try {
    const [r] = await pool.query('SELECT * FROM smb_store_profile WHERE customer_ref=? LIMIT 1', [String(customerRefV)]);
    if (r && r[0]) return {
      ticket_avg: Number(r[0].ticket_avg) || DEFAULT_PROFILE.ticket_avg,
      txn_daily: Number(r[0].txn_daily) || DEFAULT_PROFILE.txn_daily,
      staff_count: Number(r[0].staff_count) || DEFAULT_PROFILE.staff_count,
      subscription_cny: Number(r[0].subscription_cny) || DEFAULT_PROFILE.subscription_cny,
      store_name: r[0].store_name || '', city: r[0].city || '', industry: r[0].industry || 'other',
    };
  } catch (e) { /* 表未就绪时回落默认值 */ }
  return { ...DEFAULT_PROFILE, store_name: '', city: '', industry: 'other' };
}

// ════════════════════════════════════════════════════════════════════════
// ⑦ 总部视角：多店经营看板
//    同业基准卖给单店老板是薄的（他关心自己赚不赚钱，不关心排第几）；
//    卖给连锁总部是厚的（他有 200 家店管不过来，横向排名是他唯一的抓手）。
// ════════════════════════════════════════════════════════════════════════
async function chainRank({ tenant, period, limit = 300 }) {
  const per = String(period || currentPeriod());
  const t = String(tenant || '');
  if (!t) return { ok: false, reason: 'TENANT_REQUIRED' };
  const [rows] = await pool.query(
    `SELECT customer_ref, city, industry, metric, value FROM smb_metric_raw WHERE channel_party=? AND period=?`, [t, per]);
  if (!rows.length) return { ok: false, reason: 'NO_DATA', tenant: t, period: per };
  // 只排纳管的店（有门店档案）；同业基准的匿名样本即使 channel_party 相同也不是这家连锁的门店（见 managedRefs 注释）
  const managed = await managedRefs(t);
  const useManaged = managed.size > 0;
  let excluded = 0;

  const storeMap = new Map();
  rows.forEach(r => {
    const s = storeMap.get(r.customer_ref) || { customer_ref: r.customer_ref, city: r.city, industry: r.industry, metrics: {} };
    s.metrics[r.metric] = Number(r.value);
    storeMap.set(r.customer_ref, s);
  });

  const benchCache = new Map();
  const benchOf = async (city, industry) => {
    const key = city + '|' + industry;
    if (benchCache.has(key)) return benchCache.get(key);
    const b = await peer({ city, industry, period: per, metrics: Object.keys(METRICS) });
    benchCache.set(key, b);
    return b;
  };

  const list = [];
  for (const s of storeMap.values()) {
    if (useManaged && !managed.has(s.customer_ref)) { excluded++; continue; }
    const prof = await getStoreProfile(s.customer_ref);
    const b = await benchOf(s.city, s.industry);
    const issues = [];
    let total = 0;
    for (const [m, v] of Object.entries(s.metrics)) {
      const bb = b.metrics[m];
      if (!bb || !bb.enough) continue;
      const pos = positionOf(v, bb, m);
      if (pos.level !== 'bad') continue;
      const adv = advice(m, pos, v);
      const mo = moneyOf(m, v, bb.p50, prof, s.metrics);
      if (!mo || mo.money <= 0) continue;
      total += mo.money;
      issues.push({
        metric: m, name: METRICS[m].name, value: v, unit: METRICS[m].unit,
        p50: bb.p50, scope: bb.scope, confidence: bb.confidence,
        money: mo.money, formula: mo.formula, basis: mo.basis, params: mo.params,
        capped: !!mo.capped, cap_note: mo.cap_note || '',
        finding: adv.finding, action: adv.action,
        evidence: evidenceOf(m, v, s.customer_ref),
      });
    }
    issues.sort((a, b2) => b2.money - a.money);
    const online = s.metrics.device_online_rate;
    list.push({
      customer_ref: s.customer_ref,
      store: prof.store_name || ('门店 ' + String(s.customer_ref).slice(2, 8)),
      city: s.city, industry: s.industry,
      monthly_exposure_cny: total,
      subscription_cny: prof.subscription_cny,
      roi: prof.subscription_cny > 0 ? +(total / prof.subscription_cny).toFixed(1) : 0,
      offline_alert: online != null && Number(online) < 90,
      top_issues: issues.slice(0, 3),
      issue_count: issues.length,
    });
  }
  list.sort((a, b2) => b2.monthly_exposure_cny - a.monthly_exposure_cny);
  const n = list.length;
  list.forEach((s, i) => { s.rank = i + 1; s.pct = n > 1 ? Math.round(((n - i) / n) * 100) : 100; });
  const watchLine = Math.max(1, Math.ceil(n * 0.1));          // 后 10% 进入重点观察
  list.forEach((s, i) => { s.watch = i >= n - watchLine; });

  const totalExposure = list.reduce((a, s) => a + s.monthly_exposure_cny, 0);
  const totalSub = list.reduce((a, s) => a + s.subscription_cny, 0);
  return {
    ok: true, tenant: t, period: per, k_min: K_MIN, stores: n,
    excluded_unmanaged: excluded,
    total_exposure_cny: totalExposure,
    total_subscription_cny: totalSub,
    roi: totalSub > 0 ? +(totalExposure / totalSub).toFixed(1) : 0,
    recoverable_cny: Math.round(totalExposure * 0.6),          // 干预后保守按 60% 可挽回
    watch_count: list.filter(s => s.watch).length,
    offline_alert_count: list.filter(s => s.offline_alert).length,
    ranking: list.slice(0, Number(limit) || 300),
    note: '敞口为基于同业态中位差的估算值，每个数字都带公式与参数，可按门店实际经营数据校准',
  };
}

// ⑧ 工单：把"看见"接到"做到"
async function createWorkOrders({ tenant, period, top_stores = 5, issues_per_store = 2 }) {
  const rank = await chainRank({ tenant, period });
  if (!rank.ok) return rank;
  let n = 0;
  for (const s of rank.ranking.slice(0, Number(top_stores) || 5)) {
    for (const it of (s.top_issues || []).slice(0, Number(issues_per_store) || 2)) {
      const priority = it.money >= 1000 ? 'high' : (it.money >= 300 ? 'mid' : 'low');
      await pool.query(
        `INSERT INTO smb_work_order (tenant_party,customer_ref,period,metric,finding,money_cny,action,priority,status,evidence_json)
         VALUES (?,?,?,?,?,?,?,?,?,?)
         ON DUPLICATE KEY UPDATE money_cny=VALUES(money_cny), finding=VALUES(finding), action=VALUES(action), priority=VALUES(priority)`,
        [String(tenant), s.customer_ref, rank.period, it.metric, String(it.finding).slice(0, 500), it.money,
          String(it.action).slice(0, 500), priority, 'open', JSON.stringify(it.evidence || {})]);
      n++;
    }
  }
  return { ok: true, tenant, period: rank.period, created: n,
    note: '工单由基准结论自动生成，按渠道商服务分派单；服务分决定分润，不是签单量' };
}
async function listWorkOrders({ tenant, period, status }) {
  const where = ['tenant_party=?'], vals = [String(tenant || '')];
  if (period) { where.push('period=?'); vals.push(String(period)); }
  if (status) { where.push('status=?'); vals.push(String(status)); }
  const [rows] = await pool.query(
    `SELECT * FROM smb_work_order WHERE ${where.join(' AND ')} ORDER BY money_cny DESC, id DESC LIMIT 200`, vals);
  return rows.map(r => ({ ...r, evidence: safeJson(r.evidence_json, {}) }));
}

module.exports = {
  attachPool, initTables, init, snapshot,
  METRICS, INDUSTRY_ALIAS, K_MIN, LOSS_MODELS, DEFAULT_PROFILE,
  normIndustry, customerRef, ingestMetrics, peer, generateReport, getReport,
  positionOf, advice, scoreChannel, industryIndex, quantile,
  moneyOf, evidenceOf, upsertStoreProfile, getStoreProfile,
  chainRank, createWorkOrders, listWorkOrders,
  REVENUE_SHARE, channelDesk,
};
