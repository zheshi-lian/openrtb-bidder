// intent_privacy.js —— 模块 D：合规实时意图计算 + 授权式 OneID
//
// 原则：只用当下的意图，不监听、不偷看、不留存。
//
//   ① 实时意图计算(Intent-as-a-Service)：请求发生时基于上下文信号在线推理，结果秒级过期；
//      不写长期画像（不落 identity.audience_signal，不落 identity_edge），只留审计流水（且不含用户标识）。
//   ② 端侧/边缘推理：AI 应用内的对话语义在端侧提取为意图标签再上报，原文不出设备 —— 服务端做强制校验，
//      发现 payload 里带原文（raw_text / conversation / transcript 等）直接丢弃并计数。
//   ③ 明确红线：不使用麦克风监听、剪贴板读取、应用列表扫描；设备指纹只用于反作弊与频控，不用于跨 App 定向。
//   ④ 授权式 OneID：以用户授权的登录 ID（加盐哈希）+ 媒体一方 ID 为主键；跨 App 合并必须先有授权记录，
//      跨主体匹配只在数据净室内完成且只输出聚合结果。
//   ⑤ 可审计：每次定向记录"用了哪些信号 + 授权依据"，可向广告主、媒体和监管出示。

const crypto = require('crypto');
const llm = require('./llm');

let pool = null;
function attachPool(p) { pool = p; }

// ── 对外红线声明（/README、合规页、DPA 共用同一份真源）────────────────
const RED_LINES = [
  { id: 'no_mic', domain: 'input', statement: '不使用麦克风监听，不采集音频', evidence: 'SDK 未申请 RECORD_AUDIO 权限；服务端不接收音频载荷' },
  { id: 'no_clipboard', domain: 'input', statement: '不读取剪贴板', evidence: 'SDK 不访问 Clipboard API；服务端拒绝含 clipboard 字段的请求' },
  { id: 'no_applist', domain: 'input', statement: '不扫描本机应用列表', evidence: '不调用 packageManager/QUERY_ALL_PACKAGES' },
  { id: 'no_raw_text', domain: 'input', statement: '对话原文不出设备', evidence: '端侧提取标签后仅上报标签；服务端对含原文字段的请求直接丢弃' },
  { id: 'fp_scope', domain: 'device', statement: '设备指纹仅用于反作弊与频控', evidence: 'canonicalId 不参与受众定向特征；跨 App 定向走授权式 OneID' },
  { id: 'intent_ttl', domain: 'retention', statement: '意图推理结果秒级过期，不写入长期画像', evidence: 'intent_rt_session 带 expires_at，过期行由 background job 物理删除' },
  { id: 'consent_first', domain: 'identity', statement: '跨产品身份打通必须先获得用户授权', evidence: 'oneid_consent 无有效授权记录时不合并' },
  { id: 'clean_room', domain: 'identity', statement: '跨主体匹配只在数据净室内完成，仅输出聚合结果', evidence: 'k-anonymity ≥50 且参与方 ≥3 才允许聚合输出' },
];
const DEFAULT_TTL_SEC = Number(process.env.INTENT_TTL_SEC || 60);           // 意图结果默认 60 秒过期
const AUDIT_RETENTION_DAYS = Number(process.env.INTENT_AUDIT_DAYS || 90);   // 审计流水保留 90 天
const CONSENT_TTL_DAYS = Number(process.env.ONEID_CONSENT_DAYS || 365);

// 加盐哈希的盐：优先环境变量，其次与 .rtb_secret 同源的派生值（每次部署可独立轮换）
function oneIdSalt() {
  if (process.env.ONEID_SALT) return process.env.ONEID_SALT;
  try {
    const fs = require('fs'), path = require('path');
    const sec = JSON.parse(fs.readFileSync(path.join(__dirname, '.rtb_secret'), 'utf8'));
    return String(sec.ONEID_SALT || sec.ADMIN_TOKEN || 'applink-oneid-salt');
  } catch (e) { return 'applink-oneid-salt'; }
}
// Alice: 登录 ID 加盐哈希（不可逆；不同 App 传同一 loginId 可得到同一 OneID → 打通同一开发者旗下多产品）
function hashLoginId(loginId) {
  const v = String(loginId || '').trim().toLowerCase();
  if (!v) return '';
  return crypto.createHmac('sha256', oneIdSalt()).update(v).digest('hex').slice(0, 48);
}
function pubOneId(publisher, pubUserId) {
  if (!publisher || !pubUserId) return '';
  return 'p_' + crypto.createHmac('sha256', oneIdSalt()).update([String(publisher).toLowerCase(), String(pubUserId)].join('|')).digest('hex').slice(0, 40);
}

// ── 建表 ────────────────────────────────────────────────────────────────
async function initTables() {
  if (!pool) return;
  const ddl = [
    // 实时意图：带了 expires_at，过期 = 不存在（并可被 purge 物理清除，证明"未留存"）
    `CREATE TABLE IF NOT EXISTS intent_rt_session (
      token VARCHAR(64) PRIMARY KEY, subject_hash VARCHAR(64) DEFAULT '',
      publisher VARCHAR(190) DEFAULT '', app_bundle VARCHAR(190) DEFAULT '',
      topic VARCHAR(190) DEFAULT '', tags_json TEXT, score DECIMAL(5,4) DEFAULT 0,
      source VARCHAR(16) DEFAULT 'server', signals_json TEXT,
      expires_at DATETIME NOT NULL, created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      INDEX idx_irs_exp (expires_at), INDEX idx_irs_sub (subject_hash))`,
    // 定向审计：记录"用了哪些信号 + 授权依据"，不含任何用户标识（尽调/监管可出示）
    `CREATE TABLE IF NOT EXISTS intent_audit (
      id BIGINT AUTO_INCREMENT PRIMARY KEY, req_id VARCHAR(64) DEFAULT '',
      publisher VARCHAR(190) DEFAULT '', app_bundle VARCHAR(190) DEFAULT '',
      signals_json TEXT, consent_basis VARCHAR(64) DEFAULT '', intent_token VARCHAR(64) DEFAULT '',
      intent_tags VARCHAR(255) DEFAULT '', campaign_id INT DEFAULT 0, served TINYINT DEFAULT 0,
      created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
      INDEX idx_ia_req (req_id), INDEX idx_ia_ct (created_at), INDEX idx_ia_pub (publisher))`,
    // 授权式 OneID：授权是身份打通的闸门，无记录不合并
    `CREATE TABLE IF NOT EXISTS oneid_consent (
      id BIGINT AUTO_INCREMENT PRIMARY KEY, subject_hash VARCHAR(64) NOT NULL,
      party VARCHAR(190) DEFAULT '', app_bundle VARCHAR(190) DEFAULT '',
      scopes VARCHAR(255) DEFAULT 'cross_app', consent_text VARCHAR(255) DEFAULT '',
      source VARCHAR(16) DEFAULT 'user_grant',
      granted_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
      expires_at DATETIME NULL, revoked_at DATETIME NULL,
      UNIQUE KEY uk_consent (subject_hash, party, app_bundle), INDEX idx_oc_exp (expires_at))`,
  ];
  for (const s of ddl) { try { await pool.query(s); } catch (e) { console.error('[intent] 建表失败:', e.message); } }
}
async function init() {}
let _timer = null;
function startFlush() { if (_timer) return; _timer = setInterval(() => { purge().catch(() => {}); }, 300000); if (_timer.unref) _timer.unref(); }
function snapshot() {
  return { ttl_sec: DEFAULT_TTL_SEC, audit_days: AUDIT_RETENTION_DAYS, consent_days: CONSENT_TTL_DAYS, has_pool: !!pool, red_lines: RED_LINES.length };
}

// ── ① 实时意图推理 ──────────────────────────────────────────────────────
// 输入只能是"当下上下文信号"：页面/对话主题、App 类目、时段、粗粒度地区。绝不接受个人标识性内容。
const BANNED_INPUT = ['raw_text', 'conversation', 'transcript', 'clipboard', 'audio', 'contacts', 'installed_apps', 'text', 'prompt'];
function signalHygiene(signals = {}) {
  const violations = Object.keys(signals || {}).filter(k => BANNED_INPUT.includes(String(k).toLowerCase()));
  return { ok: violations.length === 0, violations };
}
const KEYWORD_MAP = [
  { tag: 'travel', kw: ['flight', 'hotel', 'trip', 'visa', '旅游', '机票', '酒店', '签证'] },
  { tag: 'shopping', kw: ['buy', 'price', 'deal', 'cart', '购买', '价格', '优惠', '购物车'] },
  { tag: 'education', kw: ['learn', 'course', 'exam', '学习', '课程', '考试', '英语'] },
  { tag: 'finance', kw: ['loan', 'invest', 'stock', 'crypto', '贷款', '理财', '股票'] },
  { tag: 'fitness', kw: ['workout', 'diet', 'yoga', '健身', '减肥', '训练'] },
  { tag: 'writing', kw: ['write', 'resume', 'essay', 'caption', '写作', '简历', '文案'] },
  { tag: 'translation', kw: ['translate', 'i18n', 'language', '翻译', '语种'] },
  { tag: 'design', kw: ['design', 'logo', 'poster', 'photo edit', '设计', '海报', '修图'] },
  { tag: 'career', kw: ['interview', 'job', 'hiring', 'promotion', '面试', '求职', '晋升'] },
  { tag: 'devtools', kw: ['code', 'debug', 'deploy', 'api', '编程', '调试', '部署'] },
  { tag: 'entertainment', kw: ['movie', 'music', 'game', 'anime', '电影', '音乐', '游戏'] },
  { tag: 'parenting', kw: ['baby', 'kids', 'school', '育儿', '孩子', '母婴'] },
];
function heuristicTags(signals = {}) {
  const hay = [signals.page_topic, signals.dialog_topic, signals.app_category, String(signals.keywords || ''), String(signals.title || '')]
    .map(s => String(s || '').toLowerCase()).join(' ');
  const hit = KEYWORD_MAP.filter(m => m.kw.some(k => hay.includes(k))).map(m => m.tag);
  const hour = Number.isFinite(Number(signals.hour)) ? Number(signals.hour) : new Date().getHours();
  const timeTag = hour >= 7 && hour < 11 ? 'morning_commute' : (hour >= 18 && hour < 23 ? 'evening_leisure' : (hour >= 23 || hour < 7 ? 'late_night' : 'work_hours'));
  return [...new Set([...hit, timeTag])].slice(0, 6);
}

// 推理入口：返回 token（不透明句柄），调用方拿着 token 参与竞价；服务端不再持有用户标识
async function infer({ publisher, appBundle, subjectHash, signals, ttlSec }) {
  const hygiene = signalHygiene(signals);
  if (!hygiene.ok) {
    return { ok: false, reason: 'INPUT_RED_LINE', violations: hygiene.violations,
      note: '请求包含疑似原文/敏感字段（' + hygiene.violations.join(',') + '），已按红线拒绝处理：原文不出设备' };
  }
  let tags = [], topic = '', score = 0.6, source = 'heuristic';
  const base = {
    app_category: signals.app_category || '', page_topic: signals.page_topic || '', dialog_topic: signals.dialog_topic || '',
    hour: signals.hour, geo_region: signals.geo_region || '', keywords: signals.keywords || '',
  };
  if (llm.ENABLED) {
    const sys = '你是隐私优先的实时意图推理器。只基于当下上下文信号推理"此刻的意图"，不推测个人身份、不做长期画像。只输出 JSON。';
    const user = `上下文信号：${JSON.stringify(base)}\n返回 JSON：{"topic":"一句话意图主题","tags":["意图标签"],"confidence":0到1}\n要求：tags 最多 6 个、必须是可定向的兴趣/意图类目（英文小写），不得包含人名/地名以外的个人属性，不得包含健康(敏感)/政治/宗教/性取向受保护属性。`;
    const r = await llm.chat(sys, user, true);
    if (r && Array.isArray(r.tags) && r.tags.length) {
      tags = [...new Set(r.tags.map(String).map(s => s.toLowerCase().replace(/[^a-z0-9_\u4e00-\u9fa5]/g, '')).filter(Boolean))].slice(0, 6);
      topic = String(r.topic || '').slice(0, 190);
      score = Math.max(0, Math.min(1, Number(r.confidence) || 0.7));
      source = 'llm';
    }
  }
  if (!tags.length) { tags = heuristicTags(signals); topic = String(signals.dialog_topic || signals.page_topic || '').slice(0, 190); score = 0.5; }
  const token = 'it_' + crypto.randomBytes(16).toString('hex');
  const ttl = Number(ttlSec) > 0 ? Number(ttlSec) : DEFAULT_TTL_SEC;
  if (pool) {
    await pool.query(
      `INSERT INTO intent_rt_session (token,subject_hash,publisher,app_bundle,topic,tags_json,score,source,signals_json,expires_at)
       VALUES (?,?,?,?,?,?,?,?,?, DATE_ADD(NOW(), INTERVAL ? SECOND))`,
      [token, String(subjectHash || '').slice(0, 64), String(publisher || '').slice(0, 190), String(appBundle || '').slice(0, 190),
        topic, JSON.stringify(tags), score, source, JSON.stringify(base), ttl]).catch(() => {});
  }
  return { ok: true, token, tags, topic, score, source, expires_in_sec: ttl, note: '结果不写入长期画像，' + ttl + ' 秒后失效' };
}

// 端侧/边缘上报：只收标签，不收原文
async function edgeReport({ publisher, appBundle, subjectHash, tags, topic, ttlSec }) {
  if (!Array.isArray(tags) || !tags.length) return { ok: false, reason: 'TAGS_REQUIRED' };
  if (tags.some(t => String(t).length > 64)) return { ok: false, reason: 'TAG_TOO_LONG', note: '疑似原文随标签上报，已被拒绝（原文不出设备）' };
  const clean = [...new Set(tags.map(t => String(t).toLowerCase().replace(/[^a-z0-9_\u4e00-\u9fa5]/g, '')).filter(Boolean))].slice(0, 8);
  const token = 'it_' + crypto.randomBytes(16).toString('hex');
  const ttl = Number(ttlSec) > 0 ? Number(ttlSec) : DEFAULT_TTL_SEC;
  if (pool) {
    await pool.query(
      `INSERT INTO intent_rt_session (token,subject_hash,publisher,app_bundle,topic,tags_json,score,source,signals_json,expires_at)
       VALUES (?,?,?,?,?,?,1.0,'edge', '{}', DATE_ADD(NOW(), INTERVAL ? SECOND))`,
      [token, String(subjectHash || '').slice(0, 64), String(publisher || '').slice(0, 190), String(appBundle || '').slice(0, 190),
        String(topic || '').slice(0, 190), JSON.stringify(clean), ttl]).catch(() => {});
  }
  return { ok: true, token, tags: clean, source: 'edge', expires_in_sec: ttl, note: '端侧推理结果已接收，原文未离设备' };
}

// 取意图：过期即失效（热点 Trade: 一次查询 + 内存 comparison，不加锁）
async function resolveToken(token) {
  if (!pool || !token) return null;
  const [[r]] = await pool.query('SELECT * FROM intent_rt_session WHERE token=? AND expires_at>NOW() LIMIT 1', [String(token).slice(0, 64)]);
  if (!r) return null;
  let tags = []; try { tags = JSON.parse(r.tags_json) || []; } catch (e) {}
  return { token: r.token, tags, topic: r.topic, score: Number(r.score) || 0, source: r.source, publisher: r.publisher, app_bundle: r.app_bundle, expires_at: r.expires_at };
}

// ── ② 授权式 OneID ──────────────────────────────────────────────────────
async function grantConsent({ loginId, party, appBundle, scopes, consentText, days }) {
  const sub = hashLoginId(loginId);
  if (!sub) return { ok: false, reason: 'LOGIN_ID_REQUIRED' };
  const ttl = Number(days) > 0 ? Number(days) : CONSENT_TTL_DAYS;
  if (pool) {
    await pool.query(
      `INSERT INTO oneid_consent (subject_hash,party,app_bundle,scopes,consent_text,granted_at,expires_at,revoked_at)
       VALUES (?,?,?,?,?, NOW(), DATE_ADD(NOW(), INTERVAL ? DAY), NULL)
       ON DUPLICATE KEY UPDATE scopes=VALUES(scopes), consent_text=VALUES(consent_text), granted_at=NOW(),
         expires_at=DATE_ADD(NOW(), INTERVAL ? DAY), revoked_at=NULL`,
      [sub, String(party || '').slice(0, 190), String(appBundle || '').slice(0, 190),
        String(scopes || 'cross_app').slice(0, 255), String(consentText || '').slice(0, 255), ttl, ttl]);
  }
  return { ok: true, subject_hash: sub, scopes: String(scopes || 'cross_app'), expires_in_days: ttl, note: '授权生效期间可打通同一开发者旗下产品' };
}
async function revokeConsent({ loginId, party, appBundle }) {
  const sub = hashLoginId(loginId);
  if (pool) await pool.query('UPDATE oneid_consent SET revoked_at=NOW() WHERE subject_hash=? AND party=? AND app_bundle=?', [sub, String(party || ''), String(appBundle || '')]);
  return { ok: true, subject_hash: sub, revoked: true, note: '授权已撤回，后续请求不再跨产品合并' };
}
// 身份解析：只在有效授权范围内返回 OneID；跨 App 合并必须每一侧都有授权
async function resolveOneId({ loginId, publisher, pubUserId, appBundle }) {
  const sub = hashLoginId(loginId);
  if (!sub) return { ok: false, reason: 'LOGIN_ID_REQUIRED' };
  let consented = [];
  if (pool) {
    const [rows] = await pool.query(
      `SELECT party,app_bundle,scopes FROM oneid_consent
       WHERE subject_hash=? AND revoked_at IS NULL AND (expires_at IS NULL OR expires_at>NOW())`, [sub]);
    consented = rows;
  }
  const pid = pubOneId(publisher, pubUserId);
  const inScope = !appBundle || consented.some(c => c.app_bundle === appBundle || c.app_bundle === '');
  const sameParty = !publisher || consented.some(c => c.party === publisher);
  const linked = consented.length > 0 && inScope && sameParty;
  return {
    ok: true, subject_hash: sub, publisher_one_id: pid || null,
    linked_apps: linked ? consented.map(c => c.app_bundle).filter(Boolean) : [],
    consent_count: consented.length, linked,
    consent_basis: linked ? 'user_grant:' + consented[0].scopes : (consented.length ? 'grant_out_of_scope' : 'no_grant'),
    note: linked ? '授权有效期内，同一开发者旗下产品可打通（双角色同一主体）' : '无有效授权，本请求不参与跨产品身份合并',
  };
}
// 跨主体匹配：只在数据净室 DCM 条件下输出聚合，且必须 k-anonymity
async function cleanRoomAggregate({ industry } = {}) {
  try {
    const dataCoop = require('./data_coop');
    if (!dataCoop.ENABLED) return { ok: false, reason: 'CLEAN_ROOM_DISABLED', note: '数据净室默认关闭（DATA_COOP=1 开启），且要求≥3 参与方', status: dataCoop.status() };
    const r = await dataCoop.aggregate(pool, { industry: industry || '' });
    return { ok: true, mode: 'aggregate_only', min_bucket: dataCoop.MIN_BUCKET, data: r };
  } catch (e) { return { ok: false, reason: 'CLEAN_ROOM_ERROR', error: e.message }; }
}

// ── ③ 定向审计（可出示给广告主/媒体/监管）──────────────────────────────
async function logTargeting({ reqId, publisher, appBundle, signals, consentBasis, intentToken, intentTags, campaignId, served }) {
  if (!pool) return null;
  await pool.query(
    `INSERT INTO intent_audit (req_id,publisher,app_bundle,signals_json,consent_basis,intent_token,intent_tags,campaign_id,served,created_at)
     VALUES (?,?,?,?,?,?,?,?,?,NOW())`,
    [String(reqId || '').slice(0, 64), String(publisher || '').slice(0, 190), String(appBundle || '').slice(0, 190),
      JSON.stringify(signals || {}).slice(0, 4000), String(consentBasis || '').slice(0, 64),
      String(intentToken || '').slice(0, 64), String((intentTags || []).join(',')).slice(0, 255),
      Number(campaignId) || 0, served ? 1 : 0]).catch(() => {});
  return true;
}
async function auditOf(reqId) {
  if (!pool) return null;
  const [rows] = await pool.query('SELECT * FROM intent_audit WHERE req_id=? ORDER BY id DESC LIMIT 20', [String(reqId).slice(0, 64)]);
  return rows;
}
async function auditList({ publisher, limit = 50 } = {}) {
  if (!pool) return [];
  if (publisher) {
    const [rows] = await pool.query('SELECT * FROM intent_audit WHERE publisher=? ORDER BY id DESC LIMIT ?', [publisher, Number(limit) || 50]);
    return rows;
  }
  const [rows] = await pool.query('SELECT * FROM intent_audit ORDER BY id DESC LIMIT ?', [Number(limit) || 50]);
  return rows;
}

// ── ④ 过期清理：证明"说过期就过期、说不留存就不留存"────────────────────
async function purge() {
  if (!pool) return { sessions: 0, audits: 0 };
  const [a] = await pool.query('DELETE FROM intent_rt_session WHERE expires_at<=NOW()').catch(() => [{ affectedRows: 0 }]);
  const [b] = await pool.query('DELETE FROM intent_audit WHERE created_at < DATE_SUB(NOW(), INTERVAL ? DAY)', [AUDIT_RETENTION_DAYS]).catch(() => [{ affectedRows: 0 }]);
  return { sessions: Number(a && a.affectedRows) || 0, audits: Number(b && b.affectedRows) || 0 };
}

// 隐私对外摘要（隐私页 / 合规报告可直接用）
function transparency() {
  return {
    principle: '只用当下的意图，不监听、不偷看、不留存',
    intent_ttl_sec: DEFAULT_TTL_SEC,
    audit_retention_days: AUDIT_RETENTION_DAYS,
    red_lines: RED_LINES,
    signals_allowed: ['app_category', 'page_topic', 'dialog_topic(端侧抽取标签)', 'hour', 'geo_region(coarse)', 'keywords(公开)' ],
    signals_forbidden: BANNED_INPUT,
    identity: {
      primary_key: '用户授权登录ID(HMAC-SHA256 加盐) + 媒体一方ID',
      cross_app: '同一开发者旗下多产品，需逐产品授权；撤回立即生效',
      cross_party: '仅在数据净室内聚合输出，k≥50 且参与方≥3',
    },
  };
}

module.exports = {
  attachPool, initTables, init, startFlush, snapshot, purge,
  RED_LINES, BANNED_INPUT, hashLoginId, pubOneId,
  infer, edgeReport, resolveToken, signalHygiene, heuristicTags,
  grantConsent, revokeConsent, resolveOneId, cleanRoomAggregate,
  logTargeting, auditOf, auditList, transparency,
  DEFAULT_TTL_SEC, AUDIT_RETENTION_DAYS,
};
