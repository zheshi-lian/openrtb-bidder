// retarget.js —— 受众分群 / 再营销（设备级）
//
// 为什么单独一个模块：再营销的最小闭环是「哪些设备见过这个广告主的广告」。
// bid_win_log 出于隐私只落聚合维度、没有设备标识，所以这里用「内存累加器 + 周期落库」
// 维护 advertiser→canonical设备 的活跃池（与 pacing.freqMem / identity._aud 同一套零 I/O 模式）：
//   · 竞价热路径命中广告时调 observeExposure() 记一笔（只更新内存，无 I/O、不拖慢 RTB）
//   · 广告主把计划设为「再营销」时，竞价侧用 inPool() 判断本设备是否在池中，不在池→不参竞
//   · startFlush() 周期把池子落 campaign_retarget_pool 表，供持久化与规模统计
//
// 合规：只存 canonical_id（identity_graph 里已加盐哈希的设备标识），不存原始 IDFA/邮箱/手机号。
// 跨 worker 一致性：竞价是多进程 cluster（4 worker），进程内 Map 不共享 → 记录曝光的 worker 与
// 后续再营销竞价命中的 worker 可能不同。因此写入时同步一份到共享 cache(Redis)，读取时先走内存
// 快路径、未命中再回落共享 cache，保证「任何 worker 看到过曝光的设备都能被再营销命中」。

const cache = require('./cache');

let pool = null;
function attachPool(p) { pool = p; }

async function initTables() {
  if (!pool) return;
  await pool.query(`CREATE TABLE IF NOT EXISTS campaign_retarget_pool (
    advertiser VARCHAR(128) NOT NULL,
    canonical_id VARCHAR(80) NOT NULL,
    last_seen BIGINT,
    imps INT DEFAULT 1,
    PRIMARY KEY (advertiser, canonical_id)
  )`).catch(() => {});
}

// 内存：advertiser -> Map(canonicalId -> lastSeenTs)
const mem = new Map();
// Lookalike 种子画像：advertiser -> {os:{}, country:{}}（由 observeExposure 自动采集）
const seed = new Map();
// ── 排除受众集合（2026-10-24 闭环补断）────────────────────────────────────
// campaigns.html 的「排除受众」（exclude_installed / exclude_converted / both）此前只落库、
// 竞价侧完全不读 —— UI 可配但不生效。这里补上设备级集合，由转化回传链路实时维护：
//   · observeConverted(adv, dev, 'install'|'conversion') 在转化入账时调用；
//   · isExcluded(adv, dev, mode) 在竞价热路径判定（mem 快路径 + Redis 跨 worker 回落）。
// 合规：只存 canonical_id（identity_graph 已加盐哈希），不存原始 IDFA/邮箱/手机号。
const convMem = new Map();           // advertiser -> Map(canonicalId -> {install:ts, conv:ts})
const EXCL_TTL = { install: 180 * 86400000, conv: 90 * 86400000 };   // 安装 180 天 / 转化 90 天

function keyOf(adv, cid) { return 'rt:' + adv + ':' + cid; }
function xKeyOf(adv, cid, kind) { return 'rt:x:' + kind + ':' + adv + ':' + cid; }

// 记录一次命中（曝光）到该广告主的再营销池：内存 + 共享 cache(Redis)
function observeExposure(advertiser, campaignId, canonicalId, traits) {
  const adv = String(advertiser || '').trim();
  const cid = String(canonicalId || '').trim();
  if (!adv || !cid) return;                 // 无广告主/无设备标识不进入池
  let m = mem.get(adv);
  if (!m) { m = new Map(); mem.set(adv, m); }
  const now = Date.now();
  m.set(cid, now);
  // 共享一份到 Redis（跨 worker 可见）；存 30 天 TTL，读取时再按各计划的 windowDays 判定
  cache.set(keyOf(adv, cid), now, 30 * 86400000).catch(() => {});
  // Lookalike 种子画像：记录池内设备的 OS / 地域构成（服务端自动采集，零用户打扰）
  const t = traits || {};
  let s = seed.get(adv);
  if (!s) { s = { os: {}, country: {} }; seed.set(adv, s); }
  const os = String(t.os || '').trim().toLowerCase(), co = String(t.country || '').trim().toUpperCase();
  if (os) s.os[os] = (s.os[os] || 0) + 1;
  if (co) s.country[co] = (s.country[co] || 0) + 1;
}

// Lookalike（相似人群）：目标不是"看过广告的人"，而是"与看过广告的人画像相似的新设备"。
// 用池内设备的 OS/地域主流构成当种子，新设备只要命中种子的主导 OS 且（地域一致或池无地域）即视为相似。
function lookalikeMatch(advertiser, os, country) {
  const adv = String(advertiser || '').trim();
  const s = seed.get(adv);
  if (!s) return false;
  const osKeys = Object.keys(s.os);
  if (!osKeys.length) return false;
  const myOs = String(os || '').trim().toLowerCase();
  if (myOs && !s.os[myOs]) return false;                 // OS 不在种子画像里 → 不相似
  const coKeys = Object.keys(s.country);
  if (coKeys.length) {
    const myCo = String(country || '').trim().toUpperCase();
    if (myCo && !s.country[myCo]) return false;          // 地域也不在种子里 → 不相似
  }
  return true;
}

// ── Lookalike 种子跨 worker 共享（2026-10-24 闭环补断）──────────────────────
// 断点：seed 原是纯进程内 Map，而竞价是 4 worker cluster —— "记录曝光那个 worker"才有种子，
// 其余 3 个 worker 上 lookalike 永远不命中（表现为"开了 lookalike 后流量时有时无"）。
// 修法：flush() 把种子快照写 Redis（rt:seed:<adv>，TTL 7 天）；本函数 mem 未命中时读 Redis，
// 并带 60s 进程内负/正缓存，保证热路径不会每请求打 Redis。
const seedCache = new Map();          // adv -> { ts, seed|null }
const SEED_CACHE_TTL = 60 * 1000;
function seedKeyOf(adv) { return 'rt:seed:' + adv; }

function matchSeed(s, os, country) {
  if (!s || !s.os) return false;
  const osKeys = Object.keys(s.os);
  if (!osKeys.length) return false;
  const myOs = String(os || '').trim().toLowerCase();
  if (myOs && !s.os[myOs]) return false;
  const coKeys = s.country ? Object.keys(s.country) : [];
  if (coKeys.length) {
    const myCo = String(country || '').trim().toUpperCase();
    if (myCo && !s.country[myCo]) return false;
  }
  return true;
}

async function lookalikeMatchShared(advertiser, os, country) {
  const adv = String(advertiser || '').trim();
  if (!adv) return false;
  const local = seed.get(adv);
  if (local && Object.keys(local.os || {}).length) return matchSeed(local, os, country);
  const now = Date.now();
  const hit = seedCache.get(adv);
  if (hit && now - hit.ts < SEED_CACHE_TTL) return matchSeed(hit.seed, os, country);
  try {
    const raw = await cache.get(seedKeyOf(adv));
    let s = null;
    try { s = raw ? JSON.parse(raw) : null; } catch (e) { s = null; }
    seedCache.set(adv, { ts: now, seed: s });
    return matchSeed(s, os, country);
  } catch (e) { return false; }
}

// 本设备是否在该广告主的再营销池内（windowDays 内见过其广告）。
// 内存快路径优先；未命中回落共享 cache(Redis)，实现跨 worker 命中。
async function inPool(advertiser, canonicalId, windowDays) {
  const adv = String(advertiser || '').trim();
  const cid = String(canonicalId || '').trim();
  if (!adv || !cid) return false;
  const win = (Number(windowDays) > 0 ? Number(windowDays) : 7) * 86400000;
  const m = mem.get(adv);
  if (m) { const ts = m.get(cid); if (ts && (Date.now() - ts) <= win) return true; }
  try {
    const v = await cache.get(keyOf(adv, cid));
    if (v && (Date.now() - Number(v)) <= win) {
      let mm = mem.get(adv); if (!mm) { mm = new Map(); mem.set(adv, mm); }
      mm.set(cid, Number(v));
      return true;
    }
  } catch (e) {}
  return false;
}

// ── 排除受众：记录一次转化/安装（mem + Redis，跨 worker）────────────────────
// kind: 'install'（已安装该广告主的 App）| 'conversion'（已转化）。
// 由转化入账链路调用：/api/track/conversion、/api/track/mmp-postback、/api/public/conv。
function observeConverted(advertiser, canonicalId, kind, ts) {
  const adv = String(advertiser || '').trim();
  const cid = String(canonicalId || '').trim();
  const k = (kind === 'install') ? 'install' : 'conversion';
  if (!adv || !cid) return;
  const now = Number(ts) || Date.now();
  let m = convMem.get(adv);
  if (!m) { m = new Map(); convMem.set(adv, m); }
  const prev = m.get(cid) || {};
  prev[k] = Math.max(now, Number(prev[k]) || 0);
  m.set(cid, prev);
  cache.set(xKeyOf(adv, cid, k), String(now), EXCL_TTL[k]).catch(() => {});
}

// 本设备是否应被排除（mode: installed / converted / both）。热路径可 await（与 inPool 同模式）。
async function isExcluded(advertiser, canonicalId, mode) {
  const adv = String(advertiser || '').trim();
  const cid = String(canonicalId || '').trim();
  const md = String(mode || '').toLowerCase();
  if (!adv || !cid || (md !== 'installed' && md !== 'converted' && md !== 'both')) return false;
  const needInstall = (md === 'installed' || md === 'both');
  const needConv = (md === 'converted' || md === 'both');
  const hit = (rec, k) => rec && Number(rec[k]) && (Date.now() - Number(rec[k])) <= EXCL_TTL[k];
  const m = convMem.get(adv);
  if (m) {
    const rec = m.get(cid);
    if ((needInstall && hit(rec, 'install')) || (needConv && hit(rec, 'conv'))) return true;
  }
  // Redis 回落（跨 worker）：安装与转化分别一个 key
  try {
    if (needInstall) {
      const v = await cache.get(xKeyOf(adv, cid, 'install'));
      if (v && (Date.now() - Number(v)) <= EXCL_TTL.install) return true;
    }
    if (needConv) {
      const v = await cache.get(xKeyOf(adv, cid, 'conversion'));
      if (v && (Date.now() - Number(v)) <= EXCL_TTL.conv) return true;
    }
  } catch (e) {}
  return false;
}

function poolSize(advertiser) {
  const m = mem.get(String(advertiser || '').trim());
  return m ? m.size : 0;
}

// 周期落库（fire-and-forget，失败静默，下轮重试）
async function flush() {
  if (!pool || !mem.size) return;
  const now = Date.now();
  const snapshot = [...mem.entries()].map(([adv, m]) => ({ adv, entries: [...m.entries()] }));
  mem.clear();
  for (const { adv, entries } of snapshot) {
    for (const [cid, ts] of entries) {
      await pool.query(
        `INSERT INTO campaign_retarget_pool (advertiser, canonical_id, last_seen, imps)
         VALUES (?,?,?,1)
         ON DUPLICATE KEY UPDATE last_seen=VALUES(last_seen), imps=imps+1`,
        [adv, cid, ts]
      ).catch(() => {});
    }
  }
  // Lookalike 种子快照写 Redis：让其余 worker 也能读到种子（跨 worker 共享，见 lookalikeMatchShared）
  for (const [adv, s] of seed.entries()) {
    if (!s || !Object.keys(s.os || {}).length) continue;
    cache.set(seedKeyOf(adv), JSON.stringify(s), 7 * 86400000).catch(() => {});
  }
}

let _timer = null;
function startFlush() { if (_timer) return; _timer = setInterval(() => flush().catch(() => {}), 15000); }

// 池规模（内存 + 库），供广告主后台展示「我的再营销受众池」
// 窗口化（2026-10-25 五刀·③ P1）：计划开关带 windowDays（1/3/7 天），此前只有两口径总数，
// "窗口 7 天"的开关对不上"近 7 天还有多少设备在池"——广告主不敢开。补窗口计数：
//   windowed{d1,d3,d7} = 近 N 天内仍有曝光的在池设备数（按 campaign_retarget_pool.last_seen 去重；
//   内存热池 ≤15s 落库周期，未落库的设备不计入窗口，口径在 note 里注明）；
//   last_exposure_at 取 DB MAX 与内存热池的较大者，"最近一次曝光"不因落库延迟而滞后。
async function poolStats(advertiser, opts) {
  const adv = String(advertiser || '').trim();
  const memSize = poolSize(adv);
  let dbSize = 0, windowed = null, lastMs = 0;
  if (pool && adv) {
    try {
      const now = Date.now();
      const [[r]] = await pool.query(
        `SELECT COUNT(*) c,
                COALESCE(SUM(last_seen >= ?),0) d1,
                COALESCE(SUM(last_seen >= ?),0) d3,
                COALESCE(SUM(last_seen >= ?),0) d7,
                COALESCE(MAX(last_seen),0) mx
           FROM campaign_retarget_pool WHERE advertiser=?`,
        [now - 86400000, now - 3 * 86400000, now - 7 * 86400000, adv]);
      dbSize = Number(r && r.c) || 0;
      windowed = { d1: Number(r && r.d1) || 0, d3: Number(r && r.d3) || 0, d7: Number(r && r.d7) || 0 };
      lastMs = Number(r && r.mx) || 0;
    } catch (e) { dbSize = 0; }
  }
  const m = mem.get(adv);
  if (m) { for (const ts of m.values()) { if (ts > lastMs) lastMs = ts; } }
  const out = { advertiser: adv, in_memory: memSize, persisted: dbSize };
  if (windowed) out.windowed = windowed;
  if (lastMs) { out.last_exposure_ms = lastMs; out.last_exposure_at = new Date(lastMs).toISOString(); }
  const w = Number(opts && opts.window);
  if (w) out.window = w;
  out.note = 'windowed=近 N 天仍有曝光的在池设备数（last_seen 去重，内存热池 ≤15s 落库延迟不计入）；last_exposure_at=最近一次曝光时间';
  return out;
}

module.exports = { attachPool, initTables, observeExposure, observeConverted, inPool, isExcluded, lookalikeMatch, lookalikeMatchShared, poolSize, flush, startFlush, poolStats };
