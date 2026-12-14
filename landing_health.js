/**
 * landing_health.js —— 落地页健康（R1 投放联动质量分）数据与巡检引擎
 * ---------------------------------------------------------------
 * 目标：把「一次性体检」变成「持续资产」，并让体检分真实影响投放排序：
 *   ① landing_check 表：每次体检追加一行（时间序列），url_hash 按"规范化去参数 URL"分组；
 *   ② pageQualityOf：体检分 → eCPM′ pageQuality 因子（0.9~1.05 微调，缺数据=1.0 中性）；
 *   ③ latestOf：带 5 分钟进程内缓存的最新分查询（竞价热路径安全）；
 *   ④ patrolTick：巡检在投计划的落地页，最新体检超 24h 或从未查过的限量补检。
 *
 * 纪律：
 *   - 体检分只进「微调因子」，不扭曲 eCPM′ 货币量纲；可灰度（不传 pageQuality 即关闭）。
 *   - 巡检限量（默认每轮 10 个 URL），并复用 routes_seo_check 的 SSRF 防护——runCheck 必须是
 *     已做安全包装的检查函数（routes_seo_check.runSeoCheck），本模块不做裸 fetch。
 *   - findings 只存 suggestions 摘要（≤2KB），完整结果以当场响应为准。
 */
const crypto = require('crypto');

const CACHE_TTL_MS = 5 * 60 * 1000;
const _latestCache = new Map(); // url_hash -> { at, row|null }

function normalizeUrl(u) {
  let s = String(u || '').trim();
  if (!/^https?:\/\//i.test(s)) s = 'https://' + s;
  try {
    const p = new URL(s);
    p.hash = '';
    p.search = '';
    const host = p.hostname.toLowerCase().replace(/^www\./, '');
    const path = p.pathname.replace(/\/+$/, '');
    return (host + (path && path !== '/' ? path : '')) || host;
  } catch (e) { return String(s).slice(0, 180).toLowerCase(); }
}
function hashOf(u) { return crypto.createHash('md5').update(normalizeUrl(u)).digest('hex'); }

/** 落地页巡检只收公网 URL（2026-11-20 走查 P3）：夹具/走查计划会把 http://127.0.0.1:8080/…
 *  这类内网地址登记成 landing_url——巡检它永远失败或显示"未体检"，纯噪音；
 *  真正的公网巡检在 runSeoCheck 里另有 SSRF hostAllowed 兜底，这里是入口侧降噪。 */
function isPublicLandingUrl(u) {
  try {
    const p = new URL(String(u || '').trim());
    if (!/^https?:$/.test(p.protocol)) return false;
    // 2026-12-01：/drama/ 是 noindex 的演示页（短剧激励解锁演示），不是真实广告落地页。
    // 历史夹具计划把它登记为 landing_url，导致每轮巡检固定产出一条 54 分噪音；
    // 在入口侧排除，健康视图与 patrolTick 共用同一口径。
    if (/^\/drama(\/|$)/i.test(p.pathname)) return false;
    const h = p.hostname.toLowerCase();
    if (h === 'localhost' || h.endsWith('.localhost') || h.endsWith('.local') || h.endsWith('.internal')) return false;
    if (/^\d+\.\d+\.\d+\.\d+$/.test(h)) {
      const [a, b] = h.split('.').map(Number);
      if (a === 127 || a === 10 || a === 0) return false;                       // loopback / 私有 / 保留
      if (a === 192 && b === 168) return false;
      if (a === 172 && b >= 16 && b <= 31) return false;
      if (a === 169 && b === 254) return false;                                 // link-local
      return true;
    }
    if (h === '[' || h.indexOf(':') >= 0) return !/^(::1|fe80:|fc00:|fd)/i.test(h); // IPv6 本地段粗判
    return true;
  } catch (e) { return false; }
}

async function ensureTable(pool) {
  await pool.query(`CREATE TABLE IF NOT EXISTS landing_check (
    id BIGINT AUTO_INCREMENT PRIMARY KEY,
    url_hash CHAR(32) NOT NULL,
    url VARCHAR(512) DEFAULT '',
    score INT DEFAULT 0,
    findings MEDIUMTEXT NULL,
    source VARCHAR(32) DEFAULT 'manual',
    advertiser VARCHAR(128) DEFAULT '',
    checked_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    INDEX idx_hash_time (url_hash, checked_at),
    INDEX idx_adv (advertiser, checked_at)
  )`).catch(e => { if (!/already exists/i.test(e.message)) throw e; });
}

/** 追加一条体检记录（时间序列；查重交给调用方的缓存/巡检节奏） */
async function recordCheck(pool, { url, score, findings, source, advertiser }) {
  if (!pool || !url) return { ok: false, error: 'missing pool/url' };
  await ensureTable(pool);
  const f = findings || {};
  const slim = JSON.stringify({
    suggestions: Array.isArray(f.suggestions) ? f.suggestions.slice(0, 10) : [],
    status: f.status, ms: f.ms, hasLlmsTxt: !!f.hasLlmsTxt, hasRobotsTxt: !!f.hasRobotsTxt,
  }).slice(0, 2000);
  const [r] = await pool.query(
    'INSERT INTO landing_check (url_hash,url,score,findings,source,advertiser) VALUES (?,?,?,?,?,?)',
    [hashOf(url), String(url).slice(0, 512), Math.max(0, Math.min(100, Number(score) || 0)),
     slim, String(source || 'manual').slice(0, 32), String(advertiser || '').slice(0, 128)]);
  _latestCache.delete(hashOf(url)); // 新记录即时可见（热路径缓存失效）
  return { ok: true, id: r.insertId };
}

/** 体检分 → pageQuality 因子（引擎口径的唯一实现，勿在别处重复映射） */
function pageQualityOf(score) {
  if (score == null) return 1.0;          // 缺数据 = 中性，绝不惩罚没体检过的页面
  const s = Number(score) || 0;
  if (s >= 80) return 1.05;
  if (s >= 60) return 1.0;
  if (s >= 40) return 0.95;
  return 0.9;
}

/** 最新一条体检记录（带缓存；竞价热路径专用） */
async function latestOf(pool, url) {
  const h = hashOf(url);
  const hit = _latestCache.get(h);
  if (hit && Date.now() - hit.at < CACHE_TTL_MS) return hit.row;
  await ensureTable(pool);
  const [rows] = await pool.query(
    'SELECT url, score, source, checked_at FROM landing_check WHERE url_hash=? ORDER BY id DESC LIMIT 1', [h]).catch(() => [[]]);
  const row = (rows && rows[0]) || null;
  if (_latestCache.size > 800) _latestCache.clear();
  _latestCache.set(h, { at: Date.now(), row });
  return row;
}

/** 同步读缓存：竞价热路径只走这里，miss 返回 null 由调用方异步补热，绝不 await SQL。 */
function pageQualityPeek(url) {
  const h = hashOf(url);
  const hit = _latestCache.get(h);
  if (!hit || Date.now() - hit.at >= CACHE_TTL_MS) return null;
  const score = hit.row ? Number(hit.row.score) : null;
  try { return { score, pageQuality: pageQualityOf(score), checked_at: hit.row ? hit.row.checked_at : null }; }
  catch (e) { return null; }
}

/** 竞价链用：{score, pageQuality, checked_at}，任何异常都回落中性 1.0 */
async function pageQualityFor(pool, url) {
  try {
    const r = await latestOf(pool, url);
    const score = r ? Number(r.score) : null;
    return { score, pageQuality: pageQualityOf(score), checked_at: r ? r.checked_at : null };
  } catch (e) { return { score: null, pageQuality: 1.0, checked_at: null }; }
}

/** 某账户落地页的健康视图：urls=[{url}] → 每条 {url, latest, trend[], diff}
 *  去重纪律：带 UTM 等参数变体的同一页面按规范化 url_hash 合并为一行（aliases 记变体数），
 *  否则同一落地页会显示多行、每行同一条时间线，误导"我有多个页面"。 */
async function healthView(pool, urls) {
  await ensureTable(pool);
  const out = [];
  const seen = {};
  for (const raw of (urls || [])) {
    const u = String(raw || '').trim();
    if (!u) continue;
    const h = hashOf(u);
    if (seen[h]) { seen[h].aliases.push(u); continue; }
    const [rows] = await pool.query(
      'SELECT score, source, checked_at, findings FROM landing_check WHERE url_hash=? ORDER BY id DESC LIMIT 8', [h]).catch(() => [[]]);
    const list = rows || [];
    const latest = list[0] || null;
    const prev = list[1] || null;
    const entry = {
      url: u,
      aliases: [],
      score: latest ? Number(latest.score) : null,
      pageQuality: pageQualityOf(latest ? Number(latest.score) : null),
      checked_at: latest ? latest.checked_at : null,
      source: latest ? latest.source : null,
      diff: (latest && prev) ? Number(latest.score) - Number(prev.score) : null,
      trend: list.map(r => Number(r.score)).reverse(),
      suggestions: latest && latest.findings ? (JSON.parse(latest.findings).suggestions || []) : [],
    };
    seen[h] = entry; out.push(entry);
  }
  for (const e of out) e.alias_count = e.aliases.length;
  return out;
}

/**
 * 巡检一轮：在投且过审计划的 landing_url 去重后，最新体检超 24h 或从未查过的，限量补检。
 * @param runCheck async(url) => {finalScore, suggestions...}——必须是带 SSRF 防护的检查函数
 */
async function patrolTick(pool, runCheck, opts) {
  const o = opts || {};
  const limit = Math.min(Number(o.limit) || 10, 30);
  const staleHours = Number(o.staleHours) || 24;
  try {
    await ensureTable(pool);
    const [rows] = await pool.query(
      `SELECT DISTINCT TRIM(a.landing_url) url FROM adv_campaign a
        WHERE a.status=1 AND a.review_status='approved' AND a.landing_url<>'' LIMIT 300`).catch(() => [[]]);
    const urls = [...new Set((rows || []).map(r => String(r.url || '').trim()).filter(u => /^https?:\/\//i.test(u) && isPublicLandingUrl(u)))];
    const stale = [];
    for (const u of urls) {
      const r = await latestOf(pool, u).catch(() => null);
      if (!r || (Date.now() - new Date(r.checked_at).getTime()) > staleHours * 3600 * 1000) stale.push(u);
      if (stale.length >= limit) break;
    }
    let checked = 0;
    for (const u of stale) {
      try {
        const res = await runCheck(u);
        if (res && typeof res.finalScore === 'number') {
          await recordCheck(pool, { url: u, score: res.finalScore, findings: res, source: 'patrol', advertiser: '' });
          checked++;
        }
      } catch (e) { /* 单页失败不阻塞本轮 */ }
    }
    return { ok: true, scanned: urls.length, checked, stale_total: stale.length };
  } catch (e) { return { ok: false, error: e.message, checked: 0 }; }
}

module.exports = { normalizeUrl, hashOf, isPublicLandingUrl, ensureTable, recordCheck, pageQualityOf, latestOf, pageQualityPeek, pageQualityFor, healthView, patrolTick };
