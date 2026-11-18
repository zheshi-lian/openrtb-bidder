// image_checks.js —— 素材图片的「确定性」检查（无需 vision 模型也不装瞎）
// ---------------------------------------------------------------------------
// 背景：此前图片只做 HEAD 可达性探测（能不能打开）。能打开 ≠ 能投：
//   · 声明的 content-type 与实际字节不符（CDN 把 404 页返回成 200 image/png 很常见）；
//   · 尺寸小于版位最小要求（300×250），投出去就是糊图/拉伸；
//   · 动图字节被当成静态 banner 用；
//   · 已在黑名单里的图片（人工审核判定违规后登记哈希）换 URL 反复提交。
// 这些都能用字节本身判定，不依赖任何模型，也不会误伤正常素材。
//
// 明确不做（需要模型/人工，不在这里假装能做）：
//   图片里的文字/品牌/人物是否违规、是否有不良暗示 —— 语义审核仍交人工或后续 vision 模型；
//   本模块只把「可确定的问题」拦在前面，并给通过确定性检查的图片标 review_required=true。
//
// 纯函数、零 I/O、零副作用，可直接单测（scripts/verify_image_checks.js）。
'use strict';

const crypto = require('crypto');

const MIN_W = 300, MIN_H = 250;      // 常见 banner/原生位的最小可用尺寸
const MAX_BYTES = 5 * 1024 * 1024;   // 单图 5MB 上限（超过拖慢首屏，且多数 SSP 会拒）

const FORMAT_MIME = { png: 'image/png', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp' };

function _png(buf) {
  // 89 50 4E 47 0D 0A 1A 0A | len(4) 'IHDR' w(4) h(4) ...
  if (buf.length < 24) return null;
  if (buf.readUInt32BE(0) !== 0x89504e47) return null;
  const w = buf.readUInt32BE(16), h = buf.readUInt32BE(20);
  // acTL 出现在 IDAT 之前，是 APNG 动画标记
  const head = buf.slice(0, Math.min(buf.length, 4096));
  let animated = false;
  const idx = head.indexOf(Buffer.from('acTL', 'ascii'));
  if (idx >= 0) animated = true;
  return { format: 'png', width: w, height: h, animated };
}

function _gif(buf) {
  if (buf.length < 13) return null;
  const sig = buf.slice(0, 6).toString('ascii');
  if (sig !== 'GIF87a' && sig !== 'GIF89a') return null;
  const w = buf.readUInt16LE(6), h = buf.readUInt16LE(8);
  // 动画判定：图形控制扩展 0x21 0xF9 出现 ≥2 次
  let frames = 0;
  for (let i = 0; i + 1 < buf.length; i++) if (buf[i] === 0x21 && buf[i + 1] === 0xf9) frames++;
  return { format: 'gif', width: w, height: h, animated: frames >= 2 };
}

function _jpeg(buf) {
  if (buf.length < 4 || buf[0] !== 0xff || buf[1] !== 0xd8) return null;
  let o = 2;
  while (o + 9 < buf.length) {
    if (buf[o] !== 0xff) { o++; continue; }
    const m = buf[o + 1];
    if (m === 0xd8 || m === 0x01 || (m >= 0xd0 && m <= 0xd7)) { o += 2; continue; }
    if (m === 0xd9 || m === 0xda) break;              // EOI / SOS 后不再有尺寸
    const len = buf.readUInt16BE(o + 2);
    if (len < 2) break;
    // SOF0..SOF15（排除 DHT=C4 / JPG=C8 / DAC=CC）
    if (m >= 0xc0 && m <= 0xcf && m !== 0xc4 && m !== 0xc8 && m !== 0xcc) {
      return { format: 'jpeg', width: buf.readUInt16BE(o + 7), height: buf.readUInt16BE(o + 5), animated: false };
    }
    o += 2 + len;
  }
  return { format: 'jpeg', width: 0, height: 0, animated: false };   // 可识别但没读到尺寸
}

function _webp(buf) {
  if (buf.length < 30) return null;
  if (buf.slice(0, 4).toString('ascii') !== 'RIFF') return null;
  if (buf.slice(8, 12).toString('ascii') !== 'WEBP') return null;
  const kind = buf.slice(12, 16).toString('ascii');
  if (kind === 'VP8X') {
    // 4B flags/reserved | 3B canvas w-1 | 3B canvas h-1
    const w = (buf[24] | (buf[25] << 8) | (buf[26] << 16)) + 1;
    const h = (buf[27] | (buf[28] << 8) | (buf[29] << 16)) + 1;
    const animated = buf.slice(0, Math.min(buf.length, 4096)).indexOf(Buffer.from('ANIM', 'ascii')) >= 0;
    return { format: 'webp', width: w, height: h, animated };
  }
  if (kind === 'VP8L') {
    // 0x2F 后 4 字节小端：w-1 (14bit) | h-1 (14bit) | alpha | version
    if (buf[20] !== 0x2f) return null;
    const b = buf.readUInt32LE(21);
    return { format: 'webp', width: (b & 0x3fff) + 1, height: ((b >> 14) & 0x3fff) + 1, animated: false };
  }
  if (kind === 'VP8 ') {
    // 3B frame tag | 9D 01 2A | 2B width | 2B height
    if (!(buf[23] === 0x9d && buf[24] === 0x01 && buf[25] === 0x2a)) return null;
    return { format: 'webp', width: buf.readUInt16LE(26) & 0x3fff, height: buf.readUInt16LE(28) & 0x3fff, animated: false };
  }
  return null;
}

// 只认字节，不认声明：content-type / 扩展名都可以骗人，字节不会。
function sniffImage(buf) {
  if (!Buffer.isBuffer(buf) || buf.length < 12) return null;
  return _png(buf) || _jpeg(buf) || _gif(buf) || _webp(buf) || null;
}

function extOf(url) {
  try {
    const p = new URL(String(url || '')).pathname.toLowerCase();
    const m = p.match(/\.(png|jpe?g|gif|webp)(?:$|[?#])/);
    return m ? (m[1] === 'jpg' ? 'jpeg' : m[1]) : '';
  } catch (e) { return ''; }
}

function sha256(buf) {
  return crypto.createHash('sha256').update(buf).digest('hex');
}

// 检查一张图：返回 { ok, format, width, height, animated, bytes, sha256, issues[], review_required }
// issues 结构与合规引擎一致：{ code, level, penalty, detail }；level='block' 才会硬拦。
function checkImage(buf, opts) {
  const o = opts || {};
  const declared = String(o.declaredType || '').toLowerCase().split(';')[0].trim();
  const declaredExt = o.declaredExt != null ? String(o.declaredExt).toLowerCase() : extOf(o.url);
  const issues = [];
  const bytes = Buffer.isBuffer(buf) ? buf.length : 0;
  const meta = sniffImage(buf);
  const hash = Buffer.isBuffer(buf) && buf.length ? sha256(buf) : '';

  if (!meta) {
    issues.push({ code: 'IMAGE_FORMAT_UNSUPPORTED', level: 'warn', penalty: 8,
      detail: '下载到的字节不是 PNG/JPEG/GIF/WebP（声明为 ' + (declared || declaredExt || '未知') + '，前 8 字节 ' + (bytes ? buf.slice(0, 8).toString('hex') : '空') + '）——多半是 404 页面或防盗链占位' });
  } else {
    const mime = FORMAT_MIME[meta.format] || '';
    // 声明格式归一化：content-type 的历史别名不能算"格式不符"。
    // image/jpg、image/pjpeg 都是 jpeg 的合法写法（大量老 CDN 仍在发），
    // image/x-png 是 png 的微软老写法——不过这一层，正常 JPEG 会被误报
    // IMAGE_FORMAT_MISMATCH（warn=5 分），广告主看到警告却改不动任何东西。
    let declaredFmt = /jpe?g|pjpeg/.test(declared) ? 'jpeg' : (declared.split('/')[1] || '');
    if (declaredFmt === 'x-png') declaredFmt = 'png';
    const mismatch = (declared && declared.startsWith('image/') && declaredFmt && declaredFmt !== meta.format)
      || (declaredExt && declaredExt !== meta.format);
    if (mismatch) {
      issues.push({ code: 'IMAGE_FORMAT_MISMATCH', level: 'warn', penalty: 5,
        detail: '声明的格式是 ' + (declared || declaredExt) + '，实际字节是 ' + meta.format + '（' + mime + '）——部分版位按声明格式渲染会裂图' });
    }
    if (meta.width && meta.height && (meta.width < MIN_W || meta.height < MIN_H)) {
      issues.push({ code: 'IMAGE_TOO_SMALL', level: 'warn', penalty: 8,
        detail: '图片尺寸 ' + meta.width + '×' + meta.height + ' 小于建议下限 ' + MIN_W + '×' + MIN_H + '——大版位会被拉伸模糊或被版位拒收' });
    }
    if (meta.animated) {
      issues.push({ code: 'IMAGE_ANIMATED', level: 'warn', penalty: 3,
        detail: '这是动图（APNG/GIF/动画 WebP）：静态 banner 位会只显示首帧，且部分媒体禁止动画素材' });
    }
  }
  if (bytes > MAX_BYTES) {
    issues.push({ code: 'IMAGE_TOO_LARGE', level: 'warn', penalty: 6,
      detail: '图片体积 ' + (bytes / 1048576).toFixed(1) + 'MB 超过建议上限 5MB——首屏与竞价时延都会被拖慢' });
  }
  const bl = Array.isArray(o.blocklist) ? o.blocklist : (o.blocklist instanceof Set ? Array.from(o.blocklist) : []);
  if (hash && bl.indexOf(hash) >= 0) {
    issues.push({ code: 'IMAGE_BLOCKLISTED', level: 'block', penalty: 100,
      detail: '该图片哈希已在人工审核黑名单（sha256 ' + hash.slice(0, 12) + '…）：换 URL 重传同样会被拦，请替换素材' });
  }
  return {
    ok: !issues.some(x => x.level === 'block'),
    format: meta ? meta.format : null,
    width: meta ? meta.width : null,
    height: meta ? meta.height : null,
    animated: meta ? !!meta.animated : null,
    bytes, sha256: hash,
    issues,
    // 确定性检查通过 ≠ 内容合规：语义审核仍需人工/vision 模型，如实标注，避免"绿了就以为审过了"
    review_required: issues.length === 0,
  };
}

module.exports = { sniffImage, checkImage, extOf, sha256, FORMAT_MIME, MIN_W, MIN_H, MAX_BYTES };
