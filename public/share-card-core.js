/* share-card-core.js —— 分享卡平台组件 v1.0（2026-11-04 立项）
 * ─────────────────────────────────────────────────────────────────────
 * 为什么存在：五张分享卡五份手写实现，三种坏法（QR 超画布被裁 / qrcode 库
 * 未加载被 try/catch 静默吞 / QR 裸 URL 零回流归因）——同构代码修一处不传播。
 * 本组件把四件套收编为平台能力：
 *   ① QR 安全区算式（白卡 222px，qy=H-348，box 1080..1302）+ 回流归因自动打标
 *   ② firstSentence 统一首句截取（到句号/去【】/去尾标点/≤cap，永不悬挂省略号）
 *   ③ 星空底图 + 双框 + 四角花（可换主题色）
 *   ④ 统一预览层（出图/保存/系统分享/复制链接 + share 漏斗事件自动埋点）
 * 产品侧只传 opts：{ tool, eyebrow, title, meta, art, keywords, quoteSource,
 *                    quoteFallback, qrTarget, cta, domain, theme }
 * 断言纪律：QR 缺库/绘制失败 = 抛 ShareCardError（响亮失败），绝不静默跳过——
 * 「面向用户前修复」由组件内建，不再依赖走查撞见。
 */
(function (window) {
  'use strict';
  var VER = '1.1.0';
  var LIB_SRC = '/qrcode.min.js';
  var W = 1080, H = 1440;
  /* 2026-11-20 v1.1.0：新增 opts.ratio='9:16'（1080×1920 竖版，手机壁纸/朋友圈竖图）。
   * 默认不传仍为 3:4（1080×1440），既有调用方零影响。两套布局锚点：
   * 多出的 480px 主要给艺术区加高（330→520）与引言区下移，QR/落款锚定 H 自适应。 */

  function esc(s) { return String(s == null ? '' : s).replace(/[&<>"]/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]; }); }
  function track(ev, props) {
    try { if (window.alTrack) window.alTrack(ev, Object.assign({ via: 'share-card-core', ver: VER }, props || {})); } catch (e) {}
  }

  /* ── 首句截取（统一四步：到句号 / 去【】 / 去尾标点 / ≤cap）── */
  function firstSentence(s, cap) {
    var m = String(s || '').replace(/【[^】]*】/g, ' ').replace(/\s+/g, ' ').trim();
    var cut = m.split(/[。！？\n]/)[0] || '';
    if (cut.length > cap) cut = cut.slice(0, cap - 1);
    cut = cut.replace(/[：、，；,.\s]+$/, '');
    return cut.trim();
  }

  /* ── qrcode 库保障：缺库自动加载（响亮失败，替代历史静默跳过）── */
  var libPromise = null;
  function ensureQrLib() {
    if (window.qrcode) return Promise.resolve(true);
    if (libPromise) return libPromise;
    libPromise = new Promise(function (resolve, reject) {
      var s = document.createElement('script');
      s.src = LIB_SRC;
      s.onload = function () { resolve(true); };
      s.onerror = function () {
        track('share_qr_missing', { reason: 'lib_load_failed', lib: LIB_SRC });
        reject(new Error('ShareCardError: qrcode 库加载失败（' + LIB_SRC + '）——QR 未绘制，禁止静默出卡'));
      };
      document.head.appendChild(s);
    });
    return libPromise;
  }

  /* ── 回流归因：统一 share 协议（utm_source=share / medium=卡型 / campaign=share_backflow）── */
  function backflowUrl(target, medium) {
    var joiner = String(target || '').indexOf('?') >= 0 ? '&' : '?';
    return location.origin + target + joiner + 'utm_source=share&utm_medium=' + encodeURIComponent(medium || 'card') + '&utm_campaign=share_backflow';
  }

  /* ── 底图：星空 + 双框 + 四角菱花（HH=画布高，3:4=1440 / 9:16=1920）── */
  function base(x, theme, HH) {
    var g = x.createLinearGradient(0, 0, W, HH);
    var bg = theme.bg || ['#120d24', '#1b1534', '#0b0916'];
    g.addColorStop(0, bg[0]); g.addColorStop(0.55, bg[1]); g.addColorStop(1, bg[2]);
    x.fillStyle = g; x.fillRect(0, 0, W, HH);
    for (var i = 0; i < 130; i++) {
      x.globalAlpha = Math.random() * 0.6 + 0.1;
      x.fillStyle = theme.star || '#f3ecd8';
      x.beginPath(); x.arc(Math.random() * W, Math.random() * HH, Math.random() * 2.2, 0, 6.29); x.fill();
    }
    x.globalAlpha = 1;
    x.strokeStyle = theme.frame || 'rgba(196,181,253,.75)'; x.lineWidth = 4;
    x.strokeRect(40, 40, W - 80, HH - 80);
    x.strokeStyle = theme.frame2 || 'rgba(243,217,139,.5)'; x.lineWidth = 1.5;
    x.strokeRect(56, 56, W - 112, HH - 112);
    ornament(x, 100, 100, 16); ornament(x, W - 100, 100, 16);
    ornament(x, 100, HH - 100, 16); ornament(x, W - 100, HH - 100, 16);
  }
  function ornament(x, cx, cy, r) {
    x.save();
    x.strokeStyle = 'rgba(243,217,139,.8)'; x.lineWidth = 2;
    x.beginPath();
    x.moveTo(cx, cy - r); x.lineTo(cx + r, cy); x.lineTo(cx, cy + r); x.lineTo(cx - r, cy); x.closePath();
    x.stroke();
    x.beginPath(); x.arc(cx, cy, r * 0.32, 0, 6.29); x.stroke();
    x.restore();
  }
  function pill(x, px, py, text, w, theme) {
    x.strokeStyle = theme.pill || 'rgba(243,217,139,.65)'; x.lineWidth = 1.5;
    x.beginPath(); x.roundRect(px, py, w, 44, 22); x.stroke();
    x.fillStyle = theme.gold || '#f3d98b';
    x.fillText(text, px + w / 2, py + 30);
  }

  /* ── QR：安全区算式 + 白卡 + 内容断言（失败响亮抛错，绝不静默出无码卡）── */
  function drawQr(x, target, theme, HH) {
    if (!window.qrcode) throw new Error('ShareCardError: window.qrcode 缺失——QR 未绘制，禁止静默出卡');
    var qr = qrcode(0, 'M'); qr.addData(target); qr.make();
    var n = qr.getModuleCount(), cell = Math.max(2, Math.floor(200 / n)), size = cell * n;
    var qx = (W - size) / 2, qy = HH - 348;
    x.fillStyle = '#fff'; x.fillRect(qx - 12, qy - 12, size + 24, size + 24);
    x.fillStyle = '#0b0916';
    for (var r = 0; r < n; r++) for (var c = 0; c < n; c++) if (qr.isDark(r, c)) x.fillRect(qx + c * cell, qy + r * cell, cell, cell);
    return { x: qx - 12, y: qy - 12, w: size + 24, h: size + 24 };
  }

  /* ── 统一预览层：出图/保存/系统分享/复制链接 + share 漏斗埋点 ── */
  function preview(cv, opts) {
    return new Promise(function (resolve) {
      cv.toBlob(function (blob) {
        if (!blob) { resolve(null); return; }
        var file = new File([blob], (opts.file || 'share-card') + '.png', { type: 'image/png' });
        var shared = false;
        if (navigator.canShare && navigator.canShare({ files: [file] }) && navigator.share) {
          navigator.share({ files: [file], title: opts.title || 'AppLink' }).then(function () { track('share_success', { tool: opts.tool, method: 'image_native' }); }, function () {});
          shared = true;
        }
        var ov = document.createElement('div'); ov.className = 'sh-ov';
        ov.style.cssText = 'position:fixed;inset:0;background:rgba(4,8,18,.82);display:grid;place-items:center;z-index:120;padding:16px';
        ov.innerHTML = '<div style="background:#151027;border:1px solid #2b2350;border-radius:16px;padding:14px;max-width:400px;width:100%;text-align:center">' +
          '<div style="color:#ece7f6;font-weight:700;margin-bottom:10px">' + esc(opts.previewTitle || '你的分享卡') + '</div>' +
          '<img class="sc-img" alt="分享卡" style="width:100%;border-radius:12px;display:block">' +
          '<a class="sc-dl" download style="display:block;margin-top:10px;padding:10px;border-radius:10px;background:linear-gradient(135deg,#f3d98b,#a78bfa);color:#241a05;font-weight:700;text-decoration:none">⬇ 保存图片</a>' +
          '<button class="sc-cp" style="margin-top:8px;padding:8px 14px;border-radius:10px;background:rgba(139,92,246,.15);border:1px solid #2b2350;color:#c4b5fd;cursor:pointer;font:inherit">复制链接</button>' +
          '<p style="font-size:11px;color:#9a8fb8;margin:8px 0 0">' + (shared ? '系统分享已唤起' : '长按图片也可保存/转发') + '</p>' +
          '<button class="sc-x" style="margin-top:6px;background:none;border:0;color:#9a8fb8;cursor:pointer;font-size:13px">关闭</button></div>';
        document.body.appendChild(ov);
        var url = URL.createObjectURL(blob);
        ov.querySelector('.sc-img').src = url;
        ov.querySelector('.sc-dl').href = url;
        ov.querySelector('.sc-dl').download = file.name;
        ov.querySelector('.sc-cp').onclick = function () {
          if (navigator.clipboard) navigator.clipboard.writeText(location.origin + opts.qrTarget).then(function () { track('share_success', { tool: opts.tool, method: 'copy' }); if (window.toast) window.toast('链接已复制'); });
        };
        ov.querySelector('.sc-x').onclick = function () { ov.remove(); };
        ov.onclick = function (e) { if (e.target === ov) ov.remove(); };
        track('share_open', { tool: opts.tool });
        resolve(cv);
      }, 'image/png');
    });
  }

  /* ── 主入口：render(opts) → Promise<canvas> ──
     opts.art = function (x, zone) 回调；zone = {cx, cy, w, h, W, H}（艺术区，随 ratio 变化）。
     opts.ratio='9:16' 竖版；默认 3:4（既有调用零影响）。
     不传 art 时组件画默认卡（月亮+星）。 */
  function render(opts) {
    opts = opts || {};
    if (!opts.tool) throw new Error('ShareCardError: opts.tool 必填（分享漏斗按产品归因）');
    if (!opts.qrTarget) throw new Error('ShareCardError: opts.qrTarget 必填（回流入口是卡的组成部分，缺它=零回流）');
    var theme = opts.theme || {};
    return ensureQrLib().then(function () {
      var HH = opts.ratio === '9:16' ? 1920 : H;
      // 9:16 多出的 480px 分配：艺术区加高下移 / pills 与引言下移 / 分隔行下移；
      // QR 与落款锚定 HH 自适应。字号不缩放（竖版保持可读优先）。
      var L = (opts.ratio === '9:16')
        ? { artCy: 580, artH: 500, artW: 240, pillsY: 900, quoteY: 1010, sepY: 1260, brandY: 1312 }
        : { artCy: 480, artH: 330, artW: 210, pillsY: 700, quoteY: 810, sepY: 990, brandY: 1044 };
      var cv = document.createElement('canvas'); cv.width = W; cv.height = HH;
      var x = cv.getContext('2d');
      base(x, theme, HH);
      x.textAlign = 'center';
      // 眉头 + 分隔
      x.fillStyle = theme.accent || '#a78bfa'; x.font = '600 32px system-ui';
      x.fillText(opts.eyebrow || '', W / 2, 140);
      x.strokeStyle = 'rgba(243,217,139,.55)'; x.lineWidth = 2;
      x.beginPath(); x.moveTo(W / 2 - 90, 168); x.lineTo(W / 2 + 90, 168); x.stroke();
      // 标题（衬线）+ 元信息
      x.fillStyle = '#f3ecd8'; x.font = '800 72px Georgia, "SimSun", serif';
      x.fillText(opts.title || '', W / 2, 248);
      if (opts.meta) { x.fillStyle = '#9a8fb8'; x.font = '400 28px system-ui'; x.fillText(opts.meta, W / 2, 300); }
      // 艺术区（产品回调；默认月亮+星迷你卡）
      var zone = { cx: W / 2, cy: L.artCy, w: L.artW, h: L.artH, W: W, H: HH };
      if (typeof opts.art === 'function') { try { opts.art(x, zone); } catch (e) { track('share_art_fail', { tool: opts.tool, err: String(e.message).slice(0, 80) }); defaultArt(x, zone, theme); } }
      else defaultArt(x, zone, theme);
      // 产品 art 回调可能改 textAlign 等状态——组件后续绘制强制恢复基准态
      x.textAlign = 'center';
      // 关键词 pills
      var kws = opts.keywords || [];
      if (kws.length) {
        x.font = '500 26px system-ui';
        var widths = kws.map(function (s) { return x.measureText(s).width + 44; });
        var tw = widths.reduce(function (a, b) { return a + b; }, 0) + (kws.length - 1) * 18;
        var px = W / 2 - tw / 2, py = L.pillsY;
        kws.forEach(function (s, i) { pill(x, px, py, s, widths[i], theme); px += widths[i] + 18; });
      }
      // 核心一句（统一首句截取，永不悬挂省略号）
      var quote = firstSentence(opts.quoteSource, 50) || opts.quoteFallback || '';
      if (quote) {
        x.fillStyle = '#ece7f6'; x.font = '400 40px "PingFang SC","Microsoft YaHei",sans-serif';
        wrapText(x, '「' + quote + '」', W / 2, L.quoteY, W - 380, 56);
      }
      // 分隔 + 品牌行
      x.strokeStyle = 'rgba(243,217,139,.45)'; x.lineWidth = 2;
      x.beginPath(); x.moveTo(140, L.sepY); x.lineTo(W - 140, L.sepY); x.stroke();
      x.fillStyle = theme.gold || '#f3d98b'; x.font = '600 32px system-ui';
      x.fillText(opts.brandLine || '免费 · 免注册 · AI 为你解读', W / 2, L.brandY);
      // QR（回流归因自动打标 + 断言）
      var qrUrl = backflowUrl(opts.qrTarget, opts.medium || opts.tool);
      drawQr(x, qrUrl, theme, HH);
      // 底部落款分层：域名 → CTA
      x.fillStyle = '#9a8fb8'; x.font = '400 26px system-ui';
      x.fillText(opts.domain || location.hostname, W / 2, HH - 118);
      x.fillStyle = theme.accent || '#a78bfa'; x.font = '600 34px system-ui';
      x.fillText(opts.cta || '扫码 · 立即体验', W / 2, HH - 76);
      track('share_card_render', { tool: opts.tool, ratio: opts.ratio || '3:4' });
      return opts.preview === false ? cv : preview(cv, opts);
    });
  }
  function defaultArt(x, zone, theme) {
    var w = zone.w * 0.72, h = zone.h * 0.82, cx = zone.cx, cy = zone.cy;
    var g2 = x.createLinearGradient(cx - w / 2, cy - h / 2, cx + w / 2, cy + h / 2);
    g2.addColorStop(0, '#2a2150'); g2.addColorStop(1, '#191331');
    x.fillStyle = g2;
    x.beginPath(); x.roundRect(cx - w / 2, cy - h / 2, w, h, 16); x.fill();
    x.strokeStyle = 'rgba(212,183,180,.9)'; x.lineWidth = 3;
    x.beginPath(); x.roundRect(cx - w / 2 + 8, cy - h / 2 + 8, w - 16, h - 16, 12); x.stroke();
    var my = cy - h * 0.10, mr = w * 0.16;
    x.fillStyle = '#f3ecd8';
    x.beginPath(); x.arc(cx, my, mr, 0.6, 4.6); x.fill();
    x.fillStyle = '#2a2150';
    x.beginPath(); x.arc(cx + mr * 0.42, my - mr * 0.18, mr * 0.82, 0, 6.29); x.fill();
    x.fillStyle = '#f3d98b';
    var sx = cx + w * 0.16, sy = my - h * 0.16, sr = w * 0.05;
    x.beginPath();
    for (var i = 0; i < 5; i++) {
      var a1 = -Math.PI / 2 + i * 2.513, a2 = a1 + 1.257;
      x.lineTo(sx + Math.cos(a1) * sr * 2, sy + Math.sin(a1) * sr * 2);
      x.lineTo(sx + Math.cos(a2) * sr, sy + Math.sin(a2) * sr);
    }
    x.closePath(); x.fill();
  }
  function wrapText(x, text, cx, y, maxW, lh) {
    var line = '', yy = y;
    for (var i = 0; i < text.length; i++) {
      var test = line + text[i];
      if (x.measureText(test).width > maxW && line) { x.fillText(line, cx, yy); line = text[i]; yy += lh; }
      else line = test;
    }
    if (line) x.fillText(line, cx, yy);
  }

  window.ShareCard = { render: render, firstSentence: firstSentence, backflowUrl: backflowUrl, version: VER };
})(window);
