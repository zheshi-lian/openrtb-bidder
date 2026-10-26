// 只读 GET 端点的 TTL 响应缓存（2026-10-26）：报表类端点由多条聚合查询组成，重复请求（刷新、轮询看板）
// 会反复打 DB。这里做一层轻量响应缓存，减轻库压力。
// 设计纪律：
//   ① 只缓存 GET；POST/其它一律跳过（不改变任何写行为）。
//   ② 缓存键 = 版本前缀 + 账户作用域 + 原始 URL（含 query）→ 不同媒体/广告主/管理员查询互不串数据。
//   ③ 只缓存 2xx 响应（4xx/5xx 一律不缓存，避免把"无权限/报错"也缓存住）。
//   ④ ?nocache=1 强制回源，便于调试与即时生效。
//   ⑤ 数据时效：竞价/账务日志按批异步落库，最长延迟约 60s，故默认 TTL 取 60s 与数据新鲜度对齐。
const cache = require('./cache');

function scopeKey(req) {
  const a = req.account || {};
  const s = a.s || req.pubScope || req.query.api_key || req.query.domain || req.query.publisher || '';
  return (a.t || 'pub') + ':' + String(s);
}

function cachedJson(ttlMs, opts) {
  opts = opts || {};
  const prefix = opts.prefix || 'v1';
  return async function (req, res, next) {
    if (req.method !== 'GET') return next();
    if (req.query && req.query.nocache === '1') return next();
    const key = 'resp:' + prefix + ':' + scopeKey(req) + ':' + (req.originalUrl || req.url);
    let hit = null;
    try { hit = await cache.get(key); } catch (e) {}
    if (hit && hit.body) {
      res.set('X-Cache', 'HIT');
      if (hit.contentType) res.set('Content-Type', hit.contentType);
      return res.status(hit.status || 200).send(hit.body);
    }
    res.set('X-Cache', 'MISS');
    const _json = res.json.bind(res);
    const _send = res.send.bind(res);
    let captured = null, capType = null;
    res.json = function (obj) { try { captured = JSON.stringify(obj); capType = 'application/json; charset=utf-8'; } catch (e) {} return _json(obj); };
    res.send = function (b) { if (typeof b === 'string' || Buffer.isBuffer(b)) captured = b; return _send(b); };
    res.on('finish', function () {
      if (captured == null) return;
      if (res.statusCode >= 200 && res.statusCode < 300) {
        cache.set(key, { body: captured, contentType: capType || res.get('Content-Type'), status: res.statusCode }, ttlMs).catch(() => {});
      }
    });
    next();
  };
}

// 主动失效（例如写操作后清对应前缀的报表缓存）——目前版本化前缀已能自然过期，故仅暴露工具函数备用。
async function invalidatePrefix(prefix) {
  // 内存 + Redis 都不支持前缀扫描时，调用方可用 cache.del 精确失效；这里不强制实现扫描。
  return true;
}

module.exports = { cachedJson, scopeKey, invalidatePrefix };
