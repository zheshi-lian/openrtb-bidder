// 源站静态资源压缩（零第三方依赖，基于 node:zlib）
// ──────────────────────────────────────────────────────────────────────────
// 背景：/vendor/prebid.js 是 3.4MB 的 Prebid.js 全量构建。站点挂在 Cloudflare
// Tunnel 后面，CDN 只压缩"边缘→浏览器"这一跳，"源站→边缘"那一跳仍是原尺寸：
// 回源实测 27s（未压缩）/ 7.4s（br）。源站先压缩后，回源体积降到 ~1MB。
//
// 用法：挂在所有 express.static 之前；只处理 GET/HEAD 的文本类静态资源。
// 已带 Content-Encoding 的响应、非 200、体积过小或压完反而变大的一律原样透传。
'use strict';

const zlib = require('zlib');

const MIN_BYTES = Number(process.env.STATIC_COMPRESS_MIN || 1024);
const COMPRESSIBLE = /\.(?:js|mjs|cjs|css|html?|htm|json|map|svg|xml|txt|csv|md)$/i;
const BR_QUALITY = Number(process.env.STATIC_BR_QUALITY || 5);

function pickEncoding(acceptEncoding) {
  const ae = String(acceptEncoding || '').toLowerCase();
  // 带 q=0 的编码视为不接受
  const ok = (name) => new RegExp('(?:^|,)\\s*' + name + '\\s*(?:;\\s*q=(?:0(?:\\.0+)?))?\\s*(?:,|$)').test(ae)
    && !new RegExp('(?:^|,)\\s*' + name + '\\s*;\\s*q=0(?:\\.0+)?(?:,|$)').test(ae);
  if (ok('br')) return 'br';
  if (ok('gzip')) return 'gzip';
  return null;
}

function addVary(res, value) {
  const cur = res.getHeader('Vary');
  if (!cur) return res.setHeader('Vary', value);
  const parts = String(cur).split(',').map(s => s.trim()).filter(Boolean);
  if (!parts.includes(value)) parts.push(value);
  res.setHeader('Vary', parts.join(', '));
}

module.exports = function staticCompress(req, res, next) {
  if (req.method !== 'GET' && req.method !== 'HEAD') return next();
  if (!COMPRESSIBLE.test(req.path || String(req.url).split('?')[0])) return next();
  const enc = pickEncoding(req.headers['accept-encoding']);
  if (!enc || res.getHeader('Content-Encoding')) return next();

  const chunks = [];
  const origWrite = res.write;
  const origEnd = res.end;
  let hooked = true;
  const unhook = () => { res.write = origWrite; res.end = origEnd; hooked = false; };

  const push = (chunk, encoding) => {
    if (!chunk) return;
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk, encoding || 'utf8'));
  };

  res.write = function (chunk, encoding, cb) {
    if (!hooked) return origWrite.apply(res, arguments);
    push(chunk, encoding);
    return true;
  };

  res.end = function (chunk, encoding, cb) {
    if (!hooked) return origEnd.apply(res, arguments);
    let callback;
    if (typeof chunk === 'function') { callback = chunk; chunk = null; }
    else if (typeof encoding === 'function') { callback = encoding; encoding = null; }
    else if (typeof cb === 'function') { callback = cb; }
    push(chunk, encoding);

    const body = chunks.length ? Buffer.concat(chunks) : Buffer.alloc(0);
    unhook();

    // 304 / 404 / HEAD / 太小：原样透传（Content-Length 由上游 static 已设好，不要动）
    if (res.statusCode !== 200 || body.length < MIN_BYTES) {
      return body.length ? origEnd.call(res, body, callback) : origEnd.call(res, callback);
    }

    const finish = (err, out) => {
      if (err || !out || out.length >= body.length) {
        return origEnd.call(res, body, callback);
      }
      res.setHeader('Content-Encoding', enc);
      res.setHeader('Content-Length', out.length);
      addVary(res, 'Accept-Encoding');
      origEnd.call(res, out, callback);
    };

    if (enc === 'br') {
      zlib.brotliCompress(body, { params: { [zlib.constants.BROTLI_PARAM_QUALITY]: BR_QUALITY } }, finish);
    } else {
      zlib.gzip(body, { level: 6 }, finish);
    }
  };

  next();
};

module.exports.pickEncoding = pickEncoding;
