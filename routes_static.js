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
  // 【2026-10-30 点击慢修复】HTML 缓存策略重定：
  //   此前 no-cache → 每次点击跳页都打一次「边缘→隧道→源站」完整往返（跨洋实测 0.6~2s 起步），
  //   且 CF 因邮箱混淆改写正文而剥掉 ETag → 重验证退化为全量重下，点击 = 1~2s 白屏。
  //   现改为：浏览器 20s 短缓存（配合 nav/domainnav 的悬停预取，目录点击几乎 0 请求瞬时渲染）；
  //   代价是部署后 HTML 最多 20s 旧界面（强刷绕过）——比旧事故口径（max-age=20+SWR300=5 分钟）收紧到 20s。
  //   s-maxage/swr 给 CDN 用：配置 CF Cache Rule 缓存 HTML 后自动生效，浏览器侧不受影响。
  res.setHeader('Cache-Control', 'public, max-age=20, must-revalidate, s-maxage=60, stale-while-revalidate=30');
  res.removeHeader('Pragma');
  res.removeHeader('Expires');
  res.sendFile(HOME_HTML);
});

};
