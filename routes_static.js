/**
 * routes_static.js —— 营销首页 + SDK 稳定版指针
 * 2026-11-01 从 server.js 拆出（零路由收官·批I）。行为不变：块体逐字节搬运。
 * 覆盖 2 条（数组形式注册）：
 *   GET ['/pub_sdk.js','/pub-kit.js']  ?v=stable → 302 到当前真实版本（1h 防缓存）
 *   GET ['/','/home','/home.html']     营销首页（20s 浏览器短缓存 + CDN s-maxage）
 * 挂载（server.js，⚠ 必须保持在 express.static('public') 之前）：
 *   require('./routes_static')({ app });
 */
'use strict';
const path = require('path');
const sdkVersion = require('./sdk_version'); // 需求 v1 · F2：SDK 版本号唯一真源

module.exports = function register(ctx) {
  const { app } = ctx || {};
  if (!app) throw new Error('[routes_static] missing ctx: app');

// 需求 v1 · F2：`?v=stable` 是【稳定版指针】，302 到当前真实版本（`?v=2.1.2` 这类带版本号的 URL
// 被浏览器与 CDN 按 immutable 缓存一年）。这样升级 SDK 只改 public/pub_sdk.js 的 VERSION，
// 已经贴过 snippet 的媒体页面不用逐个去改。
// ⚠ 重定向本身【绝不能】被缓存一年：那样版本升级后就再也推不动了。定 1 小时：
//   既挡掉大部分重复请求，又保证升级后最多 1 小时内全网跟上。
app.get(['/pub_sdk.js', '/pub-kit.js'], (req, res, next) => {
  const v = String(req.query.v || '').trim().toLowerCase();
  if (v !== 'stable') return next();
  res.setHeader('Cache-Control', 'public, max-age=3600, s-maxage=3600');
  res.redirect(302, req.path + '?v=' + sdkVersion.VERSION);
});
const HOME_HTML = path.join(__dirname, 'public', 'home.html');
app.get(['/', '/home', '/home.html'], (req, res) => {
  // 【2026-11-02 点击慢二次修复】隧道税测算：源站 TTFB 31ms，公网 1.2~2.2s —— HTML max-age=20
  //   一过，每次导航都让边缘穿隧道回源校验（REVALIDATED），跨洋 RTT≈1~2s，这就是
  //   "免费产品点击响应慢"的病灶。现改为：浏览器 60s（SWR 后台刷新，重复点击恒瞬时）+
  //   边缘 300s + SWR 600s（5 分钟内导航零回源）。代价：部署生效 ≤60s(浏览器)/≤300s(边缘)，
  //   需即时生效时 Purge 或强刷。⚠ 本策略与 CF Browser TTL→Respect origin 配套（同日操作）：
  //   源站头成为唯一真源的前提是静态引用全部带 ?v=（public/_bump_versions.js 已刷）。
  res.setHeader('Cache-Control', 'public, max-age=60, s-maxage=300, stale-while-revalidate=600');
  res.removeHeader('Pragma');
  res.removeHeader('Expires');
  res.sendFile(HOME_HTML);
});

};
