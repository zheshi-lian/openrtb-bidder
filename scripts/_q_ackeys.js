// scripts/_q_acdebug.js — 只读：列出 Redis 里反作弊的计数器（ac:* 键值与剩余有效期），看本机测试流量是否一直在占用每分钟额度
'use strict';
const path = require('path');
const root = path.resolve(__dirname, '..');
process.env.REDIS_URL = process.env.REDIS_URL || 'redis://127.0.0.1:6379';
const cache = require('../cache');
(async () => {
  await new Promise((r) => setTimeout(r, 800));
  const c = cache.client || cache.redis || cache._client;
  if (!c || typeof c.keys !== 'function') { console.log('cache 模块没有暴露 redis 客户端，可用的键：' + Object.keys(cache).join(',')); process.exit(0); }
  const [sample] = await c.scan('0', 'MATCH', 'ac:*', 'COUNT', '500');
  if (!sample.length) { console.log('没有 ac:* 计数器'); process.exit(0); }
  for (const k of sample.slice(0, 40)) {
    const [v, ttl] = await Promise.all([c.get(k), c.ttl(k)]);
    console.log(k.replace(/(:[0-9a-f]{6})[0-9a-f]+$/i, '$1…'), '=', v, '（', ttl, '秒后过期 ）');
  }
  process.exit(0);
})().catch((e) => { console.error(e && e.message); process.exit(2); });
