// cache.js —— 可降级 KV 缓存（Redis 可选）+ 轻量指标采集
// 设计目标：本地零依赖可跑；生产设 REDIS_URL 并 npm i ioredis 即自动切换为共享缓存。
// 所有方法均 async，调用方用 await；内存回退时也是同步返回（已包成 Promise）。
const mem = new Map(); // k -> { v, exp }

// === Redis 适配（可选）===
let client = null;
let errLogged = false;
if (process.env.REDIS_URL) {
  try {
    const Redis = require('ioredis');
    client = new Redis(process.env.REDIS_URL, {
      // 断线后持续重试（指数退避上限 5s），不再"一次出错就永久退化"
      retryStrategy: (times) => Math.min(times * 200, 5000),
      // 断线期间命令立即失败而非排队：避免 Redis 抖动时把竞价请求挂住（延迟尖刺）
      enableOfflineQueue: false,
      maxRetriesPerRequest: 2,
    });
    client.on('error', (e) => {
      // 注意：这里不能把 client 置 null——否则 Redis 抖动一次就永久退回内存、永不恢复
      if (!errLogged) { console.error('[cache] redis 暂时不可用，降级内存；客户端持续重连中:', e.message); errLogged = true; }
    });
    client.on('ready', () => { errLogged = false; console.log('[cache] Redis 已就绪，恢复共享缓存'); });
    console.log('[cache] Redis 客户端已创建:', process.env.REDIS_URL);
  } catch (e) {
    console.warn('[cache] 未安装 ioredis，使用内存缓存（npm i ioredis 后设 REDIS_URL 启用共享缓存）');
    client = null;
  }
}
function redisUp() { return !!client && client.status === 'ready'; }

function memGet(k) { const e = mem.get(k); if (!e) return null; if (e.exp && e.exp < Date.now()) { mem.delete(k); return null; } return e.v; }
function memSet(k, v, ttl) { mem.set(k, { v, exp: ttl ? Date.now() + ttl : 0 }); }

async function get(k) {
  if (client) { try { const v = await client.get(k); return v == null ? null : JSON.parse(v); } catch (e) {} }
  return memGet(k);
}
async function set(k, v, ttlMs) {
  if (client) { try { if (ttlMs) await client.set(k, JSON.stringify(v), 'PX', ttlMs); else await client.set(k, JSON.stringify(v)); return; } catch (e) {} }
  memSet(k, v, ttlMs);
}
async function del(k) {
  if (client) { try { await client.del(k); } catch (e) {} }
  mem.delete(k);
}

// === 指标采集（内存，重启可丢；生产可对接 Prometheus）===
const M = { counters: {}, hist: {} };
function incr(name, by = 1) { M.counters[name] = (M.counters[name] || 0) + by; }
function observe(name, ms) {
  const h = M.hist[name] = M.hist[name] || { n: 0, sum: 0, max: 0 };
  h.n++; h.sum += ms; h.max = Math.max(h.max, ms);
}
function snapshot() {
  const hist = {};
  for (const k in M.hist) { const h = M.hist[k]; hist[k] = { n: h.n, avg: h.n ? +(h.sum / h.n).toFixed(2) : 0, max: +(h.max).toFixed(2) }; }
  return { counters: M.counters, hist, backend: redisUp() ? 'redis' : 'memory' };
}

// === 无填充原因统计（媒体台面「未填充诊断」卡的数据源）===
// 热路径零 I/O：内存累加，30s 批量 HINCRBY 到 Redis（按天 key、TTL 8 天）。
// Redis 未就绪时只留内存（进程重启清零，查询侧会如实合并内存缓冲，不虚报"无数据"）。
// Redis key: skipf:{YYYY-MM-DD}   field: {publisher}|{ad_unit_id}|{reason}
// 维度约定：publisher = site.domain（无 site 时 app.bundle），unit = imp.ext.ad_unit_id/tagid。
const _skipBuf = new Map();
// 影子双跑等「需要跨 worker / 跨重启累计」的共享计数器（2026-11-08）。
// 此前 ecpm_prime_shadow_* 只进 M.counters：cluster 多 worker 各记一份、重启清零，
// 看板上的 0/5000 既可能是没流量也可能是刚重启，两者分不清。
// 与 skipStat 共用 30s 批量刷盘；查询侧 = Redis 已落盘累计 + 本进程未刷缓冲，不重不漏。
// Redis key: shadowf:{YYYY-MM-DD}   field: 计数器名
const _shadowBuf = new Map();
let _skipFlushT = null;
function _ensureFlushTimer() {
  if (!_skipFlushT) _skipFlushT = setInterval(function () { flushSkipStat(); }, 30000).unref();
}
function sharedDay() { return new Date().toISOString().slice(0, 10); }
function skipStat(pub, unit, reason, by) {
  try {
    if (!reason) return;
    const k = sharedDay() + '|' + String(pub || '') + '|' + String(unit || '') + '|' + String(reason);
    _skipBuf.set(k, (_skipBuf.get(k) || 0) + (by || 1));
    _ensureFlushTimer();
  } catch (e) {}
}
/** 共享计数器：热路径只做内存累加，30s 由 flushSkipStat 合并进 Redis。 */
function shadowStat(name, by) {
  try {
    if (!name) return;
    const k = sharedDay() + '|' + String(name).slice(0, 64);
    _shadowBuf.set(k, (_shadowBuf.get(k) || 0) + (Number(by) || 1));
    _ensureFlushTimer();
  } catch (e) {}
}
async function flushSkipStat() {
  // 两个 buffer 共用一次 pipeline：任一非空才发命令；Redis 不可用时都留在内存等下次。
  if (!redisUp() || (!_skipBuf.size && !_shadowBuf.size)) return;
  const skipBatch = new Map(_skipBuf); _skipBuf.clear();
  const shadowBatch = new Map(_shadowBuf); _shadowBuf.clear();
  try {
    const pipe = client.pipeline();
    for (const [k, n] of skipBatch) {
      const i = k.indexOf('|');
      pipe.hincrby('skipf:' + k.slice(0, i), k.slice(i + 1), n);
      pipe.expire('skipf:' + k.slice(0, i), 8 * 86400);
    }
    for (const [k, n] of shadowBatch) {
      const i = k.indexOf('|');
      pipe.hincrby('shadowf:' + k.slice(0, i), k.slice(i + 1), n);
      pipe.expire('shadowf:' + k.slice(0, i), 8 * 86400);
    }
    await pipe.exec();
  } catch (e) {
    for (const [k, n] of skipBatch) _skipBuf.set(k, (_skipBuf.get(k) || 0) + n);   // 回灌内存，不丢数
    for (const [k, n] of shadowBatch) _shadowBuf.set(k, (_shadowBuf.get(k) || 0) + n);
  }
}
async function skipStatQuery(pub, days) {
  days = Math.min(30, Math.max(1, Number(days) || 7));
  const dayKeys = [];
  for (let i = 0; i < days; i++) dayKeys.push(new Date(Date.now() - i * 86400000).toISOString().slice(0, 10));
  const agg = {};    // reason -> n
  const units = {};  // unit -> { n, reasons: {} }
  function _merge(day, p, unit, reason, n) {
    if (p !== String(pub || '')) return;
    if (dayKeys.indexOf(day) < 0) return;
    agg[reason] = (agg[reason] || 0) + n;
    const u = units[unit] = units[unit] || { n: 0, reasons: {} };
    u.n += n; u.reasons[reason] = (u.reasons[reason] || 0) + n;
  }
  // ① Redis 已落盘部分
  if (redisUp()) {
    try {
      const pipe = client.pipeline();
      dayKeys.forEach(function (d) { pipe.hgetall('skipf:' + d); });
      const res = await pipe.exec();
      (res || []).forEach(function (pair, i) {
        if (!pair || pair[0] || !pair[1]) return;
        const day = dayKeys[i];
        for (const field in pair[1]) {
          const parts = String(field).split('|');
          if (parts.length < 3) continue;
          _merge(day, parts[0], parts[1], parts.slice(2).join('|'), Number(pair[1][field]) || 0);
        }
      });
    } catch (e) {}
  }
  // ② 内存缓冲（未刷盘）部分——重启即丢的窗口期数据，如实并入
  for (const [k, n] of _skipBuf) {
    const parts = String(k).split('|');
    if (parts.length < 4) continue;
    _merge(parts[0], parts[1], parts[2], parts.slice(3).join('|'), n);
  }
  const reasons = Object.keys(agg).map(function (r) { return { reason: r, n: agg[r] }; })
    .sort(function (a, b) { return b.n - a.n; });
  const unitRows = Object.keys(units).map(function (u) {
    const rs = Object.keys(units[u].reasons).map(function (r) { return { reason: r, n: units[u].reasons[r] }; })
      .sort(function (a, b) { return b.n - a.n; });
    return { unit: u, n: units[u].n, top_reason: rs.length ? rs[0].reason : '' };
  }).sort(function (a, b) { return b.n - a.n; }).slice(0, 10);
  const total = reasons.reduce(function (s, r) { return s + r.n; }, 0);
  return { days: days, total: total, reasons: reasons.slice(0, 12), units: unitRows };
}

/**
 * 共享计数器查询：Redis 已落盘（所有 worker / 历史重启累计） + 本进程尚未刷盘的缓冲。
 * 刻意不读 M.counters —— 那是单 worker 内存视图，再叠一次会重复计数。
 */
async function shadowStatQuery(names, days) {
  const want = new Set((names || []).map(String));
  days = Math.min(30, Math.max(1, Number(days) || 7));
  const dayKeys = [];
  for (let i = 0; i < days; i++) dayKeys.push(new Date(Date.now() - i * 86400000).toISOString().slice(0, 10));
  const byName = {};
  let scope = 'redis_shared';
  if (redisUp()) {
    try {
      const pipe = client.pipeline();
      dayKeys.forEach(function (d) { pipe.hgetall('shadowf:' + d); });
      // /api/ml/snapshot 会走这里：Redis 慢查询不得把整个快照端点挂住，800ms 后按失败回落到内存视图。
      const res = await Promise.race([
        pipe.exec(),
        new Promise(function (_, rj) { setTimeout(function () { rj(new Error('shadow redis timeout')); }, 800).unref(); }),
      ]);
      (res || []).forEach(function (pair) {
        if (!pair || pair[0] || !pair[1]) return;
        for (const field in pair[1]) {
          if (!want.has(field)) continue;
          byName[field] = (byName[field] || 0) + (Number(pair[1][field]) || 0);
        }
      });
    } catch (e) { scope = 'redis_error'; }
  } else scope = 'memory_only';
  let pending = 0;
  for (const [k, n] of _shadowBuf) {
    const parts = String(k).split('|');
    if (parts.length < 2 || dayKeys.indexOf(parts[0]) < 0 || !want.has(parts[1])) continue;
    byName[parts[1]] = (byName[parts[1]] || 0) + n;
    pending += n;
  }
  const total = Object.keys(byName).reduce(function (s, k) { return s + byName[k]; }, 0);
  return { days: days, total: total, by_name: byName, pending_in_memory: pending, scope: scope,
    note: scope === 'memory_only'
      ? 'Redis 未就绪：仅本 worker 内存视图，重启会清零，不可作全站结论'
      : 'Redis 已落盘累计 + 本进程未刷缓冲' };
}

module.exports = { get, set, del, incr, observe, snapshot, skipStat, shadowStat, flushSkipStat, skipStatQuery, shadowStatQuery, redisReady: redisUp };
