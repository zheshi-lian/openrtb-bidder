// voc_cleanroom.js —— 授权式 VOC 净室（Shulex 类"爬电商评论"产品的更优解）
//
// 先回答"Shulex 这类产品怎么合规"：
//   Shulex（杭州数里行间科技，跨境电商 AI 客服 + VOC 洞察）的护城河从来不是"爬"，
//   而是三件事，缺一件就会踩线：
//     ① 走官方通道：亚马逊 SP-API / Product Advertising API 等平台自己开的口子，拿的是"平台授权"；
//     ② 拿第一方数据：它承接商家的客服会话与售后，那是商家授权给它的自有数据，不是爬来的；
//     ③ 只卖洞察不卖原文库：输出 VOC 报告/主题聚类，不转售爬下来的评论原文，避免构成对原平台
//        的"实质性替代"（《反不正当竞争法》第二条的核心判断标准）。
//   反过来，纯爬电商评论的风险正是：违反平台 ToS（合同责任）+ 数据权益竞争（不正当竞争）
//   + 评论含个人信息的处理缺乏合法性基础（个保法 13 条）+ 实质性替代原平台。
//
// 本模块的做法（比爬更合适，且成本更低）：
//   channel 只有三种，第四种 crawled_reviews 在代码层直接拒绝：
//     first_party     客户/渠道商把自己的评价、工单、客服会话授权导入（最强，零法律风险）
//     official_api    电商/服务平台开放接口 OAuth 授权拉取（平台自己开的口子）
//     public_aggregate 公开评分档位等聚合事实（不出原文、不出用户身份）
//   纪律（复用 smb_benchmark 的净室纪律）：
//     ① 原文不落库：入库前只保留主题标签 + 情感极性 + 哈希，原文当场丢弃；
//     ② k-匿名：同一主题样本 < K_MIN(50) 不输出；
//     ③ 只出聚合：主题 / 提及数 / 情感分 / 环比，样例句做掩码，不做自然人画像；
//     ④ 不转售：对外只提供洞察，不提供可还原的原始语料。

let pool = null;
function attachPool(p) { pool = p; }

const K_MIN = 50;
const num = (v, d = 0) => { const n = Number(v); return Number.isFinite(n) ? d === undefined ? 0 : n : d; };
const sha = (s) => require('crypto').createHash('sha256').update(String(s)).digest('hex').slice(0, 32);

const CHANNELS = {
  first_party: { legal: '客户自有数据 + 明确授权', needs: '客户授权书 + 用途声明', note: '推荐：零法律风险，且数据质量最高' },
  official_api: { legal: '平台开放接口 OAuth 授权', needs: '平台开发者资质 + 用户/店铺授权', note: '平台自己开的口子，如亚马逊 SP-API、淘宝开放平台' },
  public_aggregate: { legal: '公开聚合事实（评分档位等）', needs: '无', note: '只取档位与计数，不取原文与用户身份' },
  crawled_reviews: { legal: '禁止', needs: '不可申请', note: '爬取第三方平台评论原文：违反平台 ToS，并可能构成实质性替代' },
};

// 主题词典（面向 SMB 安防/云服务场景，可按客户行业扩展）
const TOPICS = [
  { id: 'night_vision', name: '夜视/低照度效果', kws: ['夜视', '晚上看不清', '黑', '夜间', '逆光', '低照'] },
  { id: 'storage', name: '录像存储与回放', kws: ['存储', '录像', '回放', '硬盘', '云存', '覆盖', '保存天数'] },
  { id: 'app_ux', name: 'App 体验/卡顿', kws: ['卡顿', '闪退', '打不开', '加载', 'App', '登录不上', '掉线'] },
  { id: 'false_alarm', name: '告警误报', kws: ['误报', '乱报警', '太灵敏', '一直响', '推送太多'] },
  { id: 'install_service', name: '安装与上门服务', kws: ['安装', '上门', '施工', '布线', '调试', '师傅'] },
  { id: 'after_sale', name: '售后响应', kws: ['售后', '维修', '报修', '响应', '客服', '没人管', '工单'] },
  { id: 'price', name: '价格与续费', kws: ['价格', '贵', '续费', '涨价', '套餐', '收费', '流量费'] },
  { id: 'sharing', name: '多端/多人共享', kws: ['共享', '多人', '子账号', '分权限', '门店', '连锁'] },
  { id: 'ai_feature', name: 'AI 识别能力', kws: ['识别', '人形', '烟火', '安全帽', '离岗', '客流', '检测'] },
  { id: 'network', name: '联网与稳定性', kws: ['断网', '离线', 'WiFi', '4G', '网络', '掉线', '不稳'] },
];
const POS = ['清晰', '稳定', '好用', '满意', '方便', '省心', '不错', '很快', '推荐', '划算', '及时', '专业'];
const NEG = ['模糊', '卡顿', '闪退', '误报', '贵', '慢', '差', '投诉', '没人', '失望', '后悔', '故障', '坏', '断'];

function tagText(t) {
  const s = String(t || '');
  const topics = TOPICS.filter(tp => tp.kws.some(k => s.includes(k))).map(tp => tp.id);
  let p = 0, n = 0;
  POS.forEach(w => { if (s.includes(w)) p++; });
  NEG.forEach(w => { if (s.includes(w)) n++; });
  let sentiment = 0;
  if (p || n) sentiment = (p - n) / (p + n);
  return { topics, sentiment: Math.round(sentiment * 1000) / 1000, pos: p, neg: n };
}
function maskQuote(t) {
  let s = String(t || '').slice(0, 120);
  s = s.replace(/1[3-9]\d{9}/g, '[手机号]')
    .replace(/[\w.+-]+@[\w-]+\.[\w.]+/g, '[邮箱]')
    .replace(/[^\s]{0,6}(先生|女士|老师)/g, '[称呼]')
    .replace(/[^\s]{0,10}(店|公司|门店)/g, '[商户]');
  return s;
}

async function initTables() {
  if (!pool) return;
  const ddl = [
    `CREATE TABLE IF NOT EXISTS voc_source (
      id BIGINT AUTO_INCREMENT PRIMARY KEY,
      tenant_ref VARCHAR(64) NOT NULL, channel VARCHAR(24) NOT NULL, platform VARCHAR(64) DEFAULT '',
      scope VARCHAR(255) DEFAULT '', authorized TINYINT DEFAULT 1, note VARCHAR(500) DEFAULT '',
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP, INDEX idx_voc_tenant (tenant_ref))`,
    `CREATE TABLE IF NOT EXISTS voc_topic_agg (
      id BIGINT AUTO_INCREMENT PRIMARY KEY,
      source_id BIGINT NOT NULL, period CHAR(7) NOT NULL, topic VARCHAR(32) NOT NULL,
      mentions INT DEFAULT 0, sentiment DECIMAL(5,3) DEFAULT 0, bucket_size INT DEFAULT 0,
      sample_masked VARCHAR(300) DEFAULT '', suppressed TINYINT DEFAULT 0,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      UNIQUE KEY uk_voc_topic (source_id, period, topic))`,
  ];
  for (const s of ddl) { try { await pool.query(s); } catch (e) { console.error('[voc] 建表失败:', e.message); } }
}
async function init() { }
function snapshot() {
  return { k_min: K_MIN, channels: Object.keys(CHANNELS), forbidden: ['crawled_reviews'], topics: TOPICS.map(t => t.id), has_pool: !!pool };
}

// 登记来源（爬取的评论源在此被拒绝）
async function registerSource({ tenant, channel, platform, scope, note }) {
  const ch = String(channel || '');
  if (!CHANNELS[ch]) return { ok: false, reason: 'UNKNOWN_CHANNEL', allowed: Object.keys(CHANNELS).filter(k => k !== 'crawled_reviews') };
  if (ch === 'crawled_reviews') {
    return { ok: false, reason: 'CHANNEL_FORBIDDEN', note: '爬取第三方平台评论原文属禁止通道：违反平台 ToS，且可能构成实质性替代（反不正当竞争法第二条）。请改用 first_party / official_api / public_aggregate' };
  }
  if (!tenant) return { ok: false, reason: 'TENANT_REQUIRED' };
  const ref = sha(String(tenant));
  const [r] = await pool.query(
    'INSERT INTO voc_source (tenant_ref,channel,platform,scope,note) VALUES (?,?,?,?,?)',
    [ref, ch, String(platform || '').slice(0, 64), String(scope || '').slice(0, 255), String(note || '').slice(0, 500)]);
  return { ok: true, id: r.insertId, tenant_ref: ref, channel: ch, legal: CHANNELS[ch].legal, note: CHANNELS[ch].note };
}

// 入库：原文不落库，只落主题标签 + 情感极性 + 计数
async function ingest({ source_id, texts }) {
  const arr = Array.isArray(texts) ? texts : [];
  if (!arr.length) return { ok: false, reason: 'NO_TEXTS' };
  const period = currentPeriod();
  const acc = new Map();
  let dropped = 0;
  for (const raw of arr) {
    const t = String(raw || '');
    if (!t.trim()) { dropped++; continue; }
    const r = tagText(t);
    if (!r.topics.length) { dropped++; continue; }
    for (const tp of r.topics) {
      const a = acc.get(tp) || { mentions: 0, sum: 0, n: 0, sample: '' };
      a.mentions++; a.sum += r.sentiment; a.n++;
      if (!a.sample) a.sample = maskQuote(t);
      acc.set(tp, a);
    }
  }
  const upserts = [];
  for (const [topic, a] of acc) {
    const sent = a.n ? a.sum / a.n : 0;
    await pool.query(
      `INSERT INTO voc_topic_agg (source_id,period,topic,mentions,sentiment,bucket_size,sample_masked)
       VALUES (?,?,?,?,?,?,?)
       ON DUPLICATE KEY UPDATE mentions=mentions+VALUES(mentions),
         sentiment=(sentiment*bucket_size + VALUES(sentiment)*VALUES(bucket_size))/(bucket_size+VALUES(bucket_size)),
         bucket_size=bucket_size+VALUES(bucket_size)`,
      [Number(source_id), period, topic, a.mentions, sent, a.n, a.sample.slice(0, 300)]);
    upserts.push({ topic, mentions: a.mentions, sentiment: Math.round(sent * 1000) / 1000, bucket_size: a.n });
  }
  return { ok: true, source_id: Number(source_id), period, ingested: arr.length - dropped, dropped,
    note: '原文未落库；仅保留主题标签、情感极性与掩码样例', topics: upserts };
}

// 聚合查询：样本 < K_MIN 的主题不出（k-匿名纪律）
async function topics({ source_id, period, include_suppressed = false }) {
  const per = String(period || currentPeriod());
  const where = ['period=?'], vals = [per];
  if (source_id) { where.push('source_id=?'); vals.push(Number(source_id)); }
  const [rows] = await pool.query(
    `SELECT v.*, s.channel, s.platform FROM voc_topic_agg v LEFT JOIN voc_source s ON s.id=v.source_id
     WHERE ${where.join(' AND ')} ORDER BY v.mentions DESC`, vals);
  const out = rows.map(r => {
    const sup = Number(r.bucket_size) < K_MIN;
    return {
      topic: r.topic, topic_name: (TOPICS.find(t => t.id === r.topic) || {}).name || r.topic,
      period: r.period, mentions: Number(r.mentions),
      sentiment: sup ? null : Number(r.sentiment),
      bucket_size: Number(r.bucket_size), channel: r.channel, platform: r.platform,
      suppressed: sup, sample_masked: sup ? '' : r.sample_masked,
      reason: sup ? `样本不足 k=${K_MIN}，按 k-匿名纪律不输出` : '',
    };
  });
  return include_suppressed ? out : out.filter(x => !x.suppressed);
}

// 对外说明面板（可直接给客户/法务看）
function panel() {
  return {
    why_not_scrape: [
      '平台 ToS 明确禁止抓取 → 合同责任，且实践中易被风控封禁',
      '大量爬取并对外提供同类数据 → 可能构成对原平台的实质性替代（反不正当竞争法第二条）',
      '评论常含个人信息，爬取缺乏合法性基础（个人信息保护法第 13 条）',
      '《网络数据安全管理条例》（2025-01-01 施行）对批量收集公开个人信息有明确约束',
    ],
    shulex_style_three_keys: [
      '走官方通道（平台开放 API，拿到平台授权）',
      '拿第一方数据（承接客户客服/售后，客户授权）',
      '只卖洞察不卖原文库（不做实质性替代）',
    ],
    our_channels: CHANNELS,
    cleanroom_rules: [
      `原文不落库：入库前只保留主题标签 + 情感极性 + 掩码样例`,
      `k-匿名：同一主题样本 < ${K_MIN} 不输出`,
      '只出聚合：主题 / 提及数 / 情感分，不做自然人画像',
      '不转售：对外只提供洞察，不提供可还原的原始语料',
    ],
    k_min: K_MIN,
  };
}

function currentPeriod() { const d = new Date(); return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0'); }

module.exports = {
  attachPool, initTables, init, snapshot,
  CHANNELS, TOPICS, K_MIN, panel, registerSource, ingest, topics, tagText, maskQuote, currentPeriod,
};
