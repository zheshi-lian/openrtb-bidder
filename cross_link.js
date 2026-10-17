'use strict';
// cross_link.js —— ③ 跨端身份关联（媒体 × 广告主 同一主体识别）
// ──────────────────────────────────────────────────────────────────────────
// 最值钱也最危险的一个：同一家公司既注册媒体又注册广告主时，平台天然掌握它的
// 投放与变现两侧数据，可以做双向推荐（给媒体推合适的广告主、给广告主推合适的媒体）。
//
// 【为什么危险】一旦把"你投的竞品也在我们这儿变现"这类信息告诉任一方，
// 平台信任当场崩塌 —— 媒体会担心广告主绕过它，广告主会担心底价被抬。
//
// 【所以这里的实现纪律】
//   1. 只做【推荐】，不做披露：输出永远是黑箱分数，绝不返回对方的具体数据
//   2. 关联结果只存内部表 cross_link，不进任何对外接口的返回体
//   3. 每一条关联都带 confidence 与 signals（命中了哪些弱信号），人工可复核
//   4. 一键退出：任一方关掉情报参与权，这里的数据立即失效
//
// 检测信号（都是弱信号，单独不足以定论，加权合并）：
//   · 注册邮箱同域        （acme.com ↔ acme.com）
//   · 名称词根重叠         （Acme ↔ acme）
//   · 媒体域名词根 = 广告主作用域词根（acme.cn ↔ Acme）
//   · 落地页域名 = 媒体域名

const WEIGHTS = { email_domain: 3, name_token: 2, scope_domain: 2, landing_domain: 3 };
const THRESHOLD = 4;   // 达到才算关联，避免把"都叫 XX科技"的这种误判成同一家

function tokens(s) {
  return String(s || '').toLowerCase().replace(/[^a-z0-9\u4e00-\u9fa5]+/g, ' ')
    .split(/\s+/).filter(x => x.length >= 2 && !['ltd', 'inc', 'co', 'com', 'cn', 'tech', 'group', '公司', '有限公司'].includes(x));
}
function emailDomain(u) { const m = String(u || '').match(/@([^\s@]+)$/); return m ? m[1].toLowerCase() : ''; }
function rootOf(s) {  // 取名称/域名的主词根：acme.cn → acme；Acme Brand → acme
  const t = tokens(String(s || '').replace(/\./g, ' '));
  return t.length ? t.sort((a, b) => b.length - a.length)[0] : '';
}
function hostOf(u) { const m = String(u || '').match(/^https?:\/\/([^\/\s:]+)/i); return m ? m[1].toLowerCase() : ''; }

// 公共邮箱域名不算"同主体"证据：两个都用 @qq.com 注册的公司显然不是同一家。
// 公共邮箱 + 保留/测试域名都不算"同主体"证据。
// 保留域名（RFC 2606）永远不可能是真实客户；test.com/t.com 是我们的冒烟测试在用的。
const PUBLIC_EMAIL = new Set(['gmail.com', 'qq.com', '163.com', '126.com', 'outlook.com', 'hotmail.com',
  'yahoo.com', 'icloud.com', 'foxmail.com', 'sina.com', 'sohu.com', 'aliyun.com', '139.com', 'yeah.net', 'live.com',
  'test.com', 't.com', 'example.com', 'example.org', 'example.net', 'invalid', 'localhost', 'local']);
const RESERVED_DOMAIN = /(^|\.)(example\.(com|org|net)|test|invalid|local|localhost)$/i;

// mysql2 会把 JSON 列自动解析成对象/数组，所以这里必须兼容"已是对象"和"还是字符串"两种形态。
// 只写 JSON.parse 的话，对已解析的数组会抛异常 → 被 catch 成 [] → 前端信号列全是空的
// （实测 confidence=7 但 signals 显示为空，就是这个原因）。
function asArray(v) {
  if (Array.isArray(v)) return v;
  if (v && typeof v === 'object') return [v];
  try { const p = JSON.parse(v); return Array.isArray(p) ? p : (p ? [p] : []); } catch (e) { return []; }
}

// 测试/演示账号不计入关联：我们的跑测账号名里都带 e2e/bench/reallog 等标记，
// 且常用 .example.com 域名。不滤掉的话一次扫出几百对"关联"，全是噪声。
// 只匹配【明确的跑测标记】，不要用 acme/sdk/dbg/test 这类通用词 ——
// 早先的正则里放了 acme，结果把真实客户"Acme Media"也当成测试账号过滤掉，直接漏报。
const TEST_RE = /(^|[^a-z])(e2e|bench|reallog|rulepub|shadow|demo|sdkintel|sdkdecl|sdkv|sdktest|bd-)([^a-z]|$)/i;
function isTestAccount(a) {
  const s = String(a.username || '') + ' ' + String(a.scope || '') + ' ' + String(a.display || '');
  if (TEST_RE.test(s)) return true;
  const d = emailDomain(a.username);
  if (!d || PUBLIC_EMAIL.has(d) || RESERVED_DOMAIN.test(d)) return true;
  // 作用域/域名本身是保留域名的（audit-dom-xxx.example.com）也不是真实客户
  return RESERVED_DOMAIN.test(String(a.scope || '')) || RESERVED_DOMAIN.test(String(a.username || ''));
}

// 词根必须是"名字样"的：纯数字（时间戳）和过短的词不算，否则"都带同一串编号"会被误判成同一家
function isNameToken(t) { return t && t.length >= 3 && !/^\d+$/.test(t); }

function scorePair(pub, adv) {
  const signals = [];
  const pe = emailDomain(pub.username), ae = emailDomain(adv.username);
  if (pe && ae && pe === ae && !PUBLIC_EMAIL.has(pe)) signals.push({ k: 'email_domain', w: WEIGHTS.email_domain, v: pe });
  const pn = rootOf(pub.name || pub.scope), an = rootOf(adv.scope || adv.name);
  if (isNameToken(pn) && isNameToken(an) && (pn === an || pn.indexOf(an) >= 0 || an.indexOf(pn) >= 0)) {
    signals.push({ k: 'name_token', w: WEIGHTS.name_token, v: pn + ' ≈ ' + an });
  }
  const pr = rootOf(pub.scope), ar = rootOf(adv.scope);
  if (isNameToken(pr) && isNameToken(ar) && (pr === ar || pr.indexOf(ar) >= 0 || ar.indexOf(pr) >= 0)) {
    signals.push({ k: 'scope_domain', w: WEIGHTS.scope_domain, v: pr + ' ≈ ' + ar });
  }
  const pl = hostOf(pub.landing_url);
  if (pl && isNameToken(ar) && (pl.indexOf(ar) >= 0 || rootOf(pl) === ar)) {
    signals.push({ k: 'landing_domain', w: WEIGHTS.landing_domain, v: pl });
  }
  const score = signals.reduce((s, x) => s + x.w, 0);
  // 关联判定：【一个强标识即可】，或【多个弱信号累积】。
  //   强标识 = 企业邮箱同域 / 落地页域名命中（权重 3）—— 单这一个就够，
  //   早年写成 "score>=4 且有强信号"，结果邮箱同域只有 3 分反而判不出，直接漏报。
  //   弱信号 = 名称词根 / 域名词根像 —— 单独不足以定论，两个加起来才算。
  const strong = signals.some(x => x.w >= 3);
  return { score, signals, linked: (strong && score >= 3) || score >= 6 };
}

async function ensureTable(pool) {
  await pool.query(`CREATE TABLE IF NOT EXISTS cross_link (
    id BIGINT AUTO_INCREMENT PRIMARY KEY,
    publisher_id INT, advertiser_id INT,
    publisher_domain VARCHAR(128), advertiser_scope VARCHAR(128),
    confidence INT DEFAULT 0,
    signals JSON,
    status VARCHAR(16) DEFAULT 'suspected',
    note VARCHAR(500) DEFAULT '',
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
    UNIQUE KEY uk_pair (publisher_id, advertiser_id),
    INDEX idx_conf (confidence))`);
}

// 扫描一遍账号表，产出"疑似同一主体"的媒体×广告主配对。
// 只写内部表，不对外暴露；返回结果仅供运营人工复核。
async function detect(pool) {
  if (!pool) return { pairs: 0, linked: 0 };
  try {
    await ensureTable(pool);
    const [accs] = await pool.query(
      `SELECT id, type, username, scope, display FROM accounts WHERE status=1`);
    const pubs = accs.filter(a => a.type === 'publisher' && !isTestAccount(a));
    const advs = accs.filter(a => a.type === 'advertiser' && !isTestAccount(a));
    const skipped = accs.length - pubs.length - advs.length;
    // 落地页域名：从该广告主的一个计划里取（没有就跳过这个信号）
    let land = new Map();
    try {
      const [rows] = await pool.query(
        `SELECT advertiser, MIN(landing_url) landing_url FROM adv_campaign
         WHERE landing_url IS NOT NULL AND landing_url<>'' GROUP BY advertiser`);
      for (const r of rows) land.set(String(r.advertiser), r.landing_url);
    } catch (e) {}
    let pairs = 0, linked = 0;
    const matched = [];   // 本轮命中的 (pub_id, adv_id)
    for (const p of pubs) {
      const P = { username: p.username, scope: p.scope, name: p.display, landing_url: '' };
      for (const a of advs) {
        const A = { username: a.username, scope: a.scope, name: a.display, landing_url: land.get(String(a.scope)) || land.get(String(a.display)) || '' };
        const r = scorePair(P, A);
        pairs++;
        if (!r.linked) continue;
        linked++;
        await pool.query(
          `INSERT INTO cross_link (publisher_id,advertiser_id,publisher_domain,advertiser_scope,confidence,signals,status)
           VALUES (?,?,?,?,?,?, 'suspected')
           ON DUPLICATE KEY UPDATE confidence=VALUES(confidence), signals=VALUES(signals)`,
          [p.id, a.id, String(p.scope || ''), String(a.scope || ''), r.score, JSON.stringify(r.signals)]);
        matched.push([p.id, a.id]);
      }
    }
    // 失效清理：上一轮命中但这一轮不再命中的"疑似"行要删掉，否则列表里留着历史误报。
    // 只删 status='suspected' 的 —— 人工确认/排除过的行是运营的判断，不能被自动扫描推翻。
    try {
      if (matched.length) {
        const ph = matched.map(() => '(?,?)').join(',');
        await pool.query(
          `DELETE FROM cross_link WHERE status='suspected' AND (publisher_id, advertiser_id) NOT IN (${ph})`,
          matched.flat());
      } else {
        await pool.query("DELETE FROM cross_link WHERE status='suspected'");
      }
    } catch (e) { /* 清理失败不影响本次扫描结果 */ }
    return { pairs, linked, skipped_test_accounts: skipped };
  } catch (e) { return { pairs: 0, linked: 0, error: e.message }; }
}

async function list(pool, { minConf = 0, limit = 100 } = {}) {
  if (!pool) return [];
  try {
    await ensureTable(pool);
    const [rows] = await pool.query(
      `SELECT c.*, pu.display pub_name, ad.display adv_name
       FROM cross_link c
       LEFT JOIN accounts pu ON pu.id=c.publisher_id
       LEFT JOIN accounts ad ON ad.id=c.advertiser_id
       WHERE c.confidence>=? ORDER BY c.confidence DESC, c.id DESC LIMIT ?`,
      [Number(minConf) || 0, Number(limit) || 100]);
    return rows.map(r => ({
      id: r.id, confidence: r.confidence, status: r.status,
      signals: asArray(r.signals),
      publisher: { id: r.publisher_id, domain: r.publisher_domain, name: r.pub_name },
      advertiser: { id: r.advertiser_id, scope: r.advertiser_scope, name: r.adv_name },
      note: r.note, updated_at: r.updated_at,
    }));
  } catch (e) { return []; }
}

async function setStatus(pool, id, status, note) {
  const ok = ['suspected', 'confirmed', 'rejected', 'opted_out'];
  if (!pool || !id || ok.indexOf(String(status)) < 0) return false;
  try {
    await ensureTable(pool);
    await pool.query('UPDATE cross_link SET status=?, note=? WHERE id=?', [String(status), String(note || '').slice(0, 500), Number(id)]);
    return true;
  } catch (e) { return false; }
}

module.exports = { WEIGHTS, THRESHOLD, scorePair, detect, list, setStatus, ensureTable };
