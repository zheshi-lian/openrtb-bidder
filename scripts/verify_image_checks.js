// scripts/verify_image_checks.js —— 图片确定性检查护栏（纯本地、零网络、零副作用）
// 固化 2026-11-16 修复：图片审核此前只有 HEAD 可达性，能打开就算过——
// content-type 与实际字节不符、尺寸过小、动图当静态用、人工判违规的图换 URL 重传，全部漏检。
// 本脚本用合成字节直接验证解析与判定，不依赖任何外部图片或 vision 模型。
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const ic = require('../image_checks');

let pass = 0, fail = 0;
function check(name, fn) {
  try { fn(); pass++; console.log('PASS ' + name); }
  catch (e) { fail++; console.log('FAIL ' + name + ' → ' + e.message); }
}

// ── 合成样本 ────────────────────────────────────────────────
function png(w, h, { apng = false } = {}) {
  const ihdr = Buffer.alloc(25);
  ihdr.writeUInt32BE(0x89504e47, 0); ihdr.writeUInt32BE(0x0d0a1a0a, 4);
  ihdr.writeUInt32BE(13, 8); ihdr.write('IHDR', 12, 'ascii');
  ihdr.writeUInt32BE(w, 16); ihdr.writeUInt32BE(h, 20); ihdr[24] = 8;
  if (!apng) return ihdr;
  const actl = Buffer.alloc(20);
  actl.writeUInt32BE(8, 0); actl.write('acTL', 4, 'ascii');
  return Buffer.concat([ihdr, actl]);
}
function gif(w, h, frames = 1) {
  const b = Buffer.alloc(6 + 7);
  b.write('GIF89a', 0, 'ascii'); b.writeUInt16LE(w, 6); b.writeUInt16LE(h, 8);
  const gce = Buffer.from([0x21, 0xf9, 0x04, 0x00, 0x00, 0x00, 0x00]);
  const parts = [b];
  for (let i = 0; i < frames; i++) parts.push(gce);
  return Buffer.concat(parts);
}
function jpeg(w, h) {
  const sof = Buffer.from([0xff, 0xc0, 0x00, 0x11, 0x08, 0, 0, 0, 0, 0x03, 0, 0, 0, 0, 0, 0, 0, 0, 0]);
  sof.writeUInt16BE(h, 5); sof.writeUInt16BE(w, 7);
  return Buffer.concat([Buffer.from([0xff, 0xd8]), sof, Buffer.from([0xff, 0xd9])]);
}
function webpVp8x(w, h, { anim = false } = {}) {
  const b = Buffer.alloc(30);
  b.write('RIFF', 0, 'ascii'); b.writeUInt32LE(22, 4); b.write('WEBP', 8, 'ascii');
  b.write('VP8X', 12, 'ascii'); b.writeUInt32LE(10, 16);
  b.writeUIntLE(w - 1, 24, 3); b.writeUIntLE(h - 1, 27, 3);
  if (!anim) return b;
  const a = Buffer.alloc(12); a.write('ANIM', 0, 'ascii');
  return Buffer.concat([b, a]);
}

// ── ① 字节嗅探：只认字节，不认声明 ──────────────────────────
check('PNG 尺寸从 IHDR 读出', () => {
  const m = ic.sniffImage(png(1200, 628));
  assert.strictEqual(m.format, 'png');
  assert.strictEqual(m.width, 1200);
  assert.strictEqual(m.height, 628);
  assert.strictEqual(m.animated, false);
});
check('APNG（acTL）判为动图', () => {
  const m = ic.sniffImage(png(300, 250, { apng: true }));
  assert.strictEqual(m.animated, true);
});
check('GIF 尺寸与帧数', () => {
  assert.strictEqual(ic.sniffImage(gif(300, 250)).animated, false);
  assert.strictEqual(ic.sniffImage(gif(300, 250, 3)).animated, true);
});
check('JPEG 尺寸从 SOF0 读出', () => {
  const m = ic.sniffImage(jpeg(1080, 1080));
  assert.strictEqual(m.format, 'jpeg');
  assert.strictEqual(m.width, 1080);
  assert.strictEqual(m.height, 1080);
});
check('WebP(VP8X) 尺寸与 ANIM', () => {
  const m = ic.sniffImage(webpVp8x(1200, 628));
  assert.strictEqual(m.format, 'webp');
  assert.strictEqual(m.width, 1200);
  assert.strictEqual(m.animated, false);
  assert.strictEqual(ic.sniffImage(webpVp8x(1200, 628, { anim: true })).animated, true);
});
check('HTML 错误页不会被当成图片', () => {
  assert.strictEqual(ic.sniffImage(Buffer.from('<!doctype html><html>404</html>')), null);
});

// ── ② 判定规则 ──────────────────────────────────────────────
check('尺寸过小 → IMAGE_TOO_SMALL', () => {
  const r = ic.checkImage(png(100, 100), { declaredType: 'image/png' });
  assert.ok(r.issues.some(x => x.code === 'IMAGE_TOO_SMALL'));
  assert.strictEqual(r.ok, true);   // warn 级，不单独封杀
});
check('声明 png 实际 jpeg → IMAGE_FORMAT_MISMATCH', () => {
  const r = ic.checkImage(jpeg(600, 500), { declaredType: 'image/png', url: 'https://x/a.png' });
  assert.ok(r.issues.some(x => x.code === 'IMAGE_FORMAT_MISMATCH'));
  assert.strictEqual(r.format, 'jpeg');
});
check('image/jpg 与 image/pjpeg 归一为 jpeg（合法别名不得误报 mismatch）', () => {
  // 2026-11-19：老 CDN 至今仍在发 image/jpg。归一化缺失时，一张完全合规的 JPEG
  // 会被判 IMAGE_FORMAT_MISMATCH（warn=5），广告主看到警告却改不动任何东西。
  for (const t of ['image/jpg', 'image/pjpeg', 'image/jpeg', 'IMAGE/JPG']) {
    const r = ic.checkImage(jpeg(600, 500), { declaredType: t, url: 'https://x/a.jpg' });
    assert.strictEqual(r.format, 'jpeg');
    assert.strictEqual(r.issues.some(x => x.code === 'IMAGE_FORMAT_MISMATCH'), false, t + ' 被误报');
  }
});
check('image/x-png 归一为 png（微软老写法），但真不符仍报 mismatch', () => {
  const ok = ic.checkImage(png(600, 500), { declaredType: 'image/x-png', url: 'https://x/a.png' });
  assert.strictEqual(ok.issues.some(x => x.code === 'IMAGE_FORMAT_MISMATCH'), false);
  const bad = ic.checkImage(png(600, 500), { declaredType: 'image/x-png', url: 'https://x/a.jpg' });
  assert.ok(bad.issues.some(x => x.code === 'IMAGE_FORMAT_MISMATCH'));
});
check('非图片字节 → IMAGE_FORMAT_UNSUPPORTED', () => {
  const r = ic.checkImage(Buffer.from('<html>not an image</html>'), { declaredType: 'image/png' });
  assert.ok(r.issues.some(x => x.code === 'IMAGE_FORMAT_UNSUPPORTED'));
});
check('黑名单哈希 → block 级、ok=false（换 URL 也拦）', () => {
  const buf = png(600, 500);
  const h = ic.sha256(buf);
  const r = ic.checkImage(buf, { declaredType: 'image/png', blocklist: [h] });
  const iss = r.issues.find(x => x.code === 'IMAGE_BLOCKLISTED');
  assert.ok(iss && iss.level === 'block');
  assert.strictEqual(r.ok, false);
});
check('同一字节不同 URL 仍命中黑名单（哈希不看 URL）', () => {
  const buf = gif(320, 250);
  const h = ic.sha256(buf);
  assert.ok(ic.checkImage(buf, { url: 'https://new-cdn.example/x.gif', blocklist: new Set([h]) }).issues
    .some(x => x.code === 'IMAGE_BLOCKLISTED'));
});
check('干净图片：review_required=true（确定性过了≠语义合规）', () => {
  const r = ic.checkImage(png(1200, 628), { declaredType: 'image/png' });
  assert.strictEqual(r.issues.length, 0);
  assert.strictEqual(r.review_required, true);
  assert.strictEqual(r.ok, true);
  assert.strictEqual(r.width, 1200);
});
check('有问题图片不会被标成 review_required（先修确定性问题）', () => {
  const r = ic.checkImage(png(80, 60), { declaredType: 'image/png' });
  assert.strictEqual(r.review_required, false);
});
check('体积超限 → IMAGE_TOO_LARGE', () => {
  const big = Buffer.concat([png(1200, 628), Buffer.alloc(ic.MAX_BYTES)]);
  const r = ic.checkImage(big, { declaredType: 'image/png' });
  assert.ok(r.issues.some(x => x.code === 'IMAGE_TOO_LARGE'));
});

// ── ③ 接线护栏：预检/建计划必须用字节检查，且黑名单可运营 ─────────────
const CONSOLE = path.join(__dirname, '..', 'routes_advertiser_console.js');
const cs = fs.readFileSync(CONSOLE, 'utf8');
check('图片探测已从 HEAD 升级为取字节 + imageChecks.checkImage', () => {
  assert.ok(/imageChecks\.checkImage\(/.test(cs));
  assert.ok(/Range.*bytes=0-/.test(cs));
  assert.ok(!/method: 'HEAD'/.test(cs));
});
check('建计划入口与 live 预检都会探测 HTML 内联 <img src>', () => {
  assert.ok(/_imgUrlsFromHtml\(_scanText\)/.test(cs));
  assert.ok(/_applyImageProbes\(r, \(Array\.isArray\(_imgList\)/.test(cs));
});
check('图片黑名单有增删查三个管理员端点', () => {
  assert.ok(/app\.get\('\/api\/ops\/image-blocklist'/.test(cs));
  assert.ok(/app\.post\('\/api\/ops\/image-blocklist'/.test(cs));
  assert.ok(/app\.delete\('\/api\/ops\/image-blocklist\/:sha256'/.test(cs));
});
check('预检响应如实标注语义审核未做（image_review_required）', () => {
  assert.ok(/image_review_required/.test(cs));
});

console.log(`\n通过 ${pass} / 失败 ${fail}`);
process.exit(fail ? 1 : 0);
