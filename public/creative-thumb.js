/* creative-thumb.js —— 素材卡缩略图（2026-11-05 走查：素材无缩略图是 creative-first 体验的门面缺口）
 * 设计：
 *   html(c)     返回占位字符串（图片直接出 <img>；视频/HTML 返回带 data-* 的占位 div）。
 *               纯字符串、不碰 window → 供 adv-media 的回归脚本在 Node 里直接抽源码真跑。
 *   enhance()   浏览器侧渐进增强：IntersectionObserver 把进入视口的占位换成真实
 *               <video 首帧> / <iframe sandbox 静态快照>。离屏不预载，一屏几十卡不拖垮页面。
 * 口径：
 *   - 视频判定按 media_url（.mp4/.webm）或形态（vast/rewarded/interstitial），与投放侧一致；
 *     加载失败回落 🎬 占位（素材文件可能已过期/被清理）。
 *   - HTML 快照 iframe 与详情抽屉同款 sandbox="allow-scripts"（AI 原生素材靠脚本渲染），
 *     但只在可见时挂载；referrerpolicy=no-referrer 不带后台 referer。
 * 用法：
 *   grid.innerHTML = cards.map(c => CreativeThumb.html(c))…
 *   CreativeThumb.enhance(grid, id => byId[id]);   // getById 返回素材对象或 undefined */
(function () {
  'use strict';
  function esc(s) {
    return String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  }
  function isImgUrl(u) { return /\.(jpe?g|png|gif|webp|avif|bmp|svg)(\?|#|$)/i.test(String(u || '')); }
  function isVideoUrl(u) { return /\.(mp4|webm|mov|m4v)(\?|#|$)/i.test(String(u || '')); }
  function videoCapable(c) {
    if (!c || !c.media_url) return false;
    if (isVideoUrl(c.media_url)) return true;
    var t = String(c.type || '');
    return t === 'vast' || c.format === 'rewarded' || c.format === 'interstitial';
  }
  var PH_STYLE = 'display:flex;align-items:center;justify-content:center;width:100%;height:100%;min-height:86px;text-align:center;color:#a5aab5;font-size:12.5px;line-height:1.6';

  function html(c) {
    if (!c) return '';
    if (c.media_url && isImgUrl(c.media_url)) return '<img decoding="async" loading="lazy" src="' + esc(c.media_url) + '" alt="">';
    if (videoCapable(c)) {
      var dur = c.video_duration || c.duration_sec;
      return '<div class="crt-lz" data-crt-kind="video" data-crt-id="' + esc(c.id) + '" style="' + PH_STYLE + '">🎬 视频' + (dur ? '<br><span style="font-size:11px;color:#7f8c8d">' + esc(dur) + 's · 滚动到可见时加载首帧</span>' : '') + '</div>';
    }
    var t = String(c.type || '');
    if (t === 'native' || t === 'push') {
      return '<div style="text-align:left;width:100%;padding:0 8px"><b style="color:#eceef2">' + esc(String(c.title || '')) + '</b><div style="margin-top:4px">' + esc(String(c.content || '').slice(0, 60)) + '</div></div>';
    }
    return '<div class="crt-lz" data-crt-kind="html" data-crt-id="' + esc(c.id) + '" style="' + PH_STYLE + '">HTML 素材<br><span style="font-size:11px;color:#7f8c8d">滚动到可见时加载真实样式</span></div>';
  }

  var io = null;
  function ensureObserver(getById) {
    if (io) return io;
    if (typeof IntersectionObserver === 'undefined') return null;
    io = new IntersectionObserver(function (entries) {
      entries.forEach(function (en) {
        if (!en.isIntersecting) return;
        mount(en.target, getById);
        io.unobserve(en.target);
      });
    }, { rootMargin: '260px 0px' });
    return io;
  }
  function mount(ph, getById) {
    var id = Number(ph.getAttribute('data-crt-id')) || 0;
    var kind = ph.getAttribute('data-crt-kind');
    var c = getById ? getById(id) : null;
    if (!c) return;
    if (kind === 'video' && c.media_url) {
      var v = document.createElement('video');
      var src = String(c.media_url).split('#')[0] + '#t=0.5';
      v.src = src;
      v.preload = 'metadata';
      v.muted = true;
      v.playsInline = true;
      v.setAttribute('muted', '');
      v.setAttribute('playsinline', '');
      v.style.cssText = 'width:100%;height:100%;object-fit:contain;background:#0d1017;display:block';
      v.addEventListener('error', function () { ph.innerHTML = '🎬 视频<br><span style="font-size:11px;color:#7f8c8d">首帧加载失败（文件可能已下线）</span>'; });
      ph.style.padding = '0';
      ph.textContent = '';
      ph.appendChild(v);
    } else if (kind === 'html') {
      var f = document.createElement('iframe');
      f.setAttribute('sandbox', 'allow-scripts');
      f.setAttribute('referrerpolicy', 'no-referrer');
      f.setAttribute('title', '素材快照 #' + id);
      f.style.cssText = 'width:100%;height:100%;border:0;background:#fff;display:block';
      f.srcdoc = String(c.content || '');
      ph.style.padding = '0';
      ph.textContent = '';
      ph.appendChild(f);
    }
  }
  function enhance(root, getById) {
    if (!root || typeof document === 'undefined') return;
    var phs = root.querySelectorAll('.crt-lz:not([data-crt-mounted])');
    if (!phs.length) return;
    var obs = ensureObserver(getById);
    var FIRST_N = 8; // 首屏前 8 个立即挂载：IO 依赖渲染帧，后台/遮挡标签页帧被挂起时 IO 永不触发（IAB 实测），首屏不该陪葬
    var rest = [];
    Array.prototype.forEach.call(phs, function (p, i) {
      p.setAttribute('data-crt-mounted', '1');
      if (obs && i >= FIRST_N) { rest.push(p); return; }
      mount(p, getById);
    });
    if (obs) rest.forEach(function (p) { obs.observe(p); });
  }

  window.CreativeThumb = { html: html, enhance: enhance, isImgUrl: isImgUrl, videoCapable: videoCapable };
})();
