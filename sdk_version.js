/**
 * sdk_version.js —— 需求 v1 · F2「snippet 版本固定」的唯一真源
 * ------------------------------------------------------------------------
 * 此前官方 snippet 里写死 `pub_sdk.js?v=2.1.2`，而同一个版本号还硬编码在
 * routes_ssp.js 的三处（SDK 版本握手 / no-bid 的 upgrade 提示）。
 * 升级 SDK 要改 4 个地方，漏改一处就会出现「响应说最新是 x，snippet 还指着 y」。
 *
 * 现在：版本号直接读 public/pub_sdk.js 里的 `var VERSION = '...'` ——
 * SDK 自己就是唯一真源，改一次全站同步。读不到（文件缺失/格式变了）时
 * 回落 SDK_VERSION 环境变量，再回落 '2.1.2'，且返回时带 source 说明出处。
 */
const fs = require('fs');
const path = require('path');

function readSdkVersion() {
  try {
    const src = fs.readFileSync(path.join(__dirname, 'public', 'pub_sdk.js'), 'utf8');
    const m = src.match(/var\s+VERSION\s*=\s*['"]([0-9][0-9A-Za-z.\-]*)['"]/);
    if (m && m[1]) return { version: m[1], source: 'public/pub_sdk.js' };
  } catch (e) { /* 文件缺失由下面的回落处理 */ }
  const env = String(process.env.SDK_VERSION || '').trim();
  if (env) return { version: env, source: 'env SDK_VERSION' };
  return { version: '2.1.2', source: 'builtin fallback' };
}

const _r = readSdkVersion();
const VERSION = _r.version;

module.exports = {
  VERSION,
  SOURCE: _r.source,
  /** 稳定版指针：永远指向当前稳定版，页面里写它就不用每次升级都改 HTML */
  STABLE_URL: '/pub_sdk.js?v=stable',
  /** 真实内容地址（带版本号，可被 CDN 长期 immutable 缓存） */
  PINNED_URL: '/pub_sdk.js?v=' + VERSION,
  readSdkVersion,
};
