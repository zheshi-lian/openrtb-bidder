/* perf.js —— 点击即时反馈 + 站内页面预取（无依赖，约 3KB）
 *
 * 为什么需要：公网访问经 CDN 隧道回源，点三级目录后到新页面首帧之间
 * 有 0.3~1.5s 的"什么都没发生"的空档，用户会以为没点上、于是重复点击。
 * 这里做两件成本极低的事：
 *   ① pointerdown 的同一帧在顶部画一条 2px 进度条 —— 先给"已收到"的反馈；
 *   ② 鼠标悬停 / 手指按下时预取同源 HTML —— 真正点击时命中本地或边缘缓存。
 * 不做花哨动效：只有一条线，且尊重 prefers-reduced-motion。
 */
(function () {
  'use strict';
  var doc = document;
  var win = window;
  if (!doc || !doc.addEventListener) return;

  /* ── 顶部进度条 ───────────────────────────────────────────── */
  var bar = null;
  var hideTimer = 0;
  var failsafe = 0;
  var raf = win.requestAnimationFrame || function (fn) { return setTimeout(fn, 16); };

  function ensureBar() {
    if (bar && bar.parentNode) return bar;
    if (!doc.body) return null;
    bar = doc.createElement('div');
    bar.id = 'nav-progress';
    doc.body.appendChild(bar);
    return bar;
  }

  function startProgress() {
    var el = ensureBar();
    if (!el) return;
    clearTimeout(hideTimer);
    clearTimeout(failsafe);
    el.style.transition = 'none';
    el.style.transform = 'scaleX(.06)';
    el.style.opacity = '1';
    el.classList.add('on');
    // 下一帧起用过渡推到 72%：不假装加载完成，剩下的等新页面接管
    raf(function () {
      raf(function () {
        el.style.transition = 'transform .9s cubic-bezier(.2,.7,.3,1),opacity .15s linear';
        el.style.transform = 'scaleX(.72)';
      });
    });
    // 兜底：跳转被取消（confirm 取消 / 下载 / 新标签）时 6s 内收掉
    failsafe = setTimeout(finishProgress, 6000);
  }

  function finishProgress() {
    clearTimeout(failsafe);
    var el = bar;
    if (!el) return;
    el.style.transform = 'scaleX(1)';
    el.style.opacity = '0';
    el.classList.remove('on');
    hideTimer = setTimeout(function () {
      if (!el) return;
      el.style.transition = 'none';
      el.style.transform = 'scaleX(0)';
    }, 260);
  }

  function sameOriginLink(a) {
    if (!a || !a.href) return false;
    if (a.target && a.target !== '_self') return false;
    if (a.hasAttribute('download')) return false;
    if (a.getAttribute('rel') && /external|nofollow/.test(a.getAttribute('rel'))) return false;
    var url;
    try { url = new URL(a.href, location.href); } catch (e) { return false; }
    if (url.origin !== location.origin) return false;
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return false;
    // 只跳锚点不换页：不进进度条（交给页面自己的平滑滚动）
    if (url.pathname === location.pathname && url.search === location.search && url.hash) return false;
    return true;
  }

  function onClick(e) {
    if (e.defaultPrevented) return;
    if (e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
    var a = e.target && e.target.closest ? e.target.closest('a[href]') : null;
    if (!sameOriginLink(a)) return;
    startProgress();
  }

  /* ── 站内预取：悬停 60ms / 触摸按下即取 ────────────────────── */
  var conn = navigator.connection || navigator.mozConnection || navigator.webkitConnection || {};
  var seen = Object.create(null);
  var count = 0;
  var hoverTimer = 0;
  var MAX_PREFETCH = 10;

  function canPrefetch() {
    if (conn.saveData) return false;
    var t = conn.effectiveType || '';
    if (t === 'slow-2g' || t === '2g') return false;
    if (doc.visibilityState && doc.visibilityState !== 'visible') return false;
    return count < MAX_PREFETCH;
  }

  function prefetch(a) {
    if (!canPrefetch() || !sameOriginLink(a)) return;
    var url;
    try { url = new URL(a.href, location.href); } catch (e) { return; }
    // 当前页不预取：既浪费一个请求，也会让"预取数"被无效链接占满
    if (url.pathname === location.pathname) return;
    url.hash = '';
    var href = url.href;
    if (seen[href]) return;
    seen[href] = 1;
    count++;
    var link = doc.createElement('link');
    link.rel = 'prefetch';
    link.as = 'document';
    link.href = href;
    (doc.head || doc.documentElement).appendChild(link);
  }

  function onPointerOver(e) {
    var a = e.target && e.target.closest ? e.target.closest('a[href]') : null;
    if (!a || !sameOriginLink(a)) return;
    clearTimeout(hoverTimer);
    hoverTimer = setTimeout(function () { prefetch(a); }, 60);
  }

  function onPointerOut() {
    clearTimeout(hoverTimer);
  }

  if (doc.addEventListener) {
    doc.addEventListener('pointerdown', onClick, { passive: true, capture: true });
    doc.addEventListener('click', function (e) {
      // 键盘 Enter / 旧浏览器没有 pointerdown 时补一次
      if (e.defaultPrevented || e.detail !== 0) return;
      var a = e.target && e.target.closest ? e.target.closest('a[href]') : null;
      if (sameOriginLink(a)) startProgress();
    }, true);
    doc.addEventListener('pointerover', onPointerOver, { passive: true });
    doc.addEventListener('pointerout', onPointerOut, { passive: true });
    doc.addEventListener('touchstart', function (e) {
      var a = e.target && e.target.closest ? e.target.closest('a[href]') : null;
      if (a && sameOriginLink(a)) prefetch(a);
    }, { passive: true });
  }

  win.addEventListener('pageshow', finishProgress);
  win.addEventListener('load', finishProgress);
  win.addEventListener('pagehide', finishProgress);

  /* 空闲时把当前页目录里的相邻页面取回来（最多 6 个）。
     加上 HTML 的 20s 浏览器缓存，点二级/三级目录基本是"立刻出页"。
     只取导航里真实存在的链接，不猜测、不遍历全站。 */
  function prefetchNav() {
    if (!canPrefetch()) return;
    // 有三级目录的页面，domainnav.js 已经按"本域同级页"预取过一轮；
    // 这里只补 3 个二级 tab（跨域入口），不重复取三级页。
    if (doc.getElementById('dirnav')) {
      var tabs = [].slice.call(doc.querySelectorAll('#ctop .ct-tab[href]')).filter(function (a) {
        return !a.classList.contains('on');
      });
      tabs.slice(0, 3).forEach(prefetch);
      return;
    }
    // 营销页没有三级目录：预取一级导航里的前 4 个入口
    var links = [].slice.call(doc.querySelectorAll('#applink-nav .menu a[href]'));
    links.slice(0, 4).forEach(prefetch);
  }
  if (typeof win.requestIdleCallback === 'function') {
    win.requestIdleCallback(prefetchNav, { timeout: 2500 });
  } else {
    setTimeout(prefetchNav, 1200);
  }
})();
