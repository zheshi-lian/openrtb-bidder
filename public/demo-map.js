/* ============================================================================
 * demo-map.js · 演示地图（全部演示页共享的一条快速导览条）
 * ----------------------------------------------------------------------------
 * 依赖：nav.js 须先于本脚本加载（目录真源在其顶部）。挂载：紧跟全站导航（#applink-nav）之后，
 *       插在页面顶部——从任意一条演示链路进来的访客，都能先看懂"平台是什么"，
 *       再按角色进实景，最后按需进专项演示。
 * 路线（2026-10-27 对标 AppLovin 一条主线）：① 平台实景 → ② 广告主 · 30 秒全自动投放 → ③ 开发者 · 变现全景 → ④ 用户视角
 *       进阶专区（激励闭环 / eCPM′ / AI 原生位 / Prebid / 价值链对照）收在演示中心 #special，内部工具（回归控制台）不进对外主线。
 * 维护（2026-10-27 归一）：目录唯一真源 = nav.js 顶部的 window.__APPLINK_DEMO；本文件只消费，不再维护第二份清单。
 *       「专项」不是死标签：它是通往演示中心专项索引（/demo.html#special）的入口（2026-10-19）。
 *       页面在 nav.js 之后挂本脚本；当前页自动以实心胶囊高亮（pathname 匹配，含 query/hash 容错）。
 * 样式：全部内联注入（不依赖 design.css），深色口径与本组演示页一致。
 * ==========================================================================*/
(function () {
  'use strict';

  var PILLS = (function () {
    var cat = window.__APPLINK_DEMO;
    if (!cat) { return [ { href: '/demo.html', label: '演示中心' } ]; }   // nav.js 未加载时的兜底
    var pills = [ { href: '/demo.html', label: '演示中心', tip: '全部演示的入口：主线 + 进阶专区索引' } ];
    cat.line.forEach(function (x) { pills.push({ href: x.href, label: x.label, tip: x.desc }); });
    pills.push({ sep: true });
    pills.push({ href: '/demo.html#special', label: '进阶专区 →', always: true,
      tip: cat.special.map(function (x) { return x.title; }).join(' / ') + '（想拆机制再看）' });
    return pills;
  })();
  var CSS = '' +
    '#demo-map{background:#0b1322;border-bottom:1px solid #1b2740;' +
      'font:12.5px/1.6 -apple-system,BlinkMacSystemFont,"Segoe UI","PingFang SC","Microsoft YaHei",sans-serif;color:#8fa1c4}' +
    '#demo-map .dm-in{max-width:1240px;margin:0 auto;padding:8px 20px;display:flex;flex-wrap:wrap;gap:6px 8px;align-items:center}' +
    '#demo-map .dm-k{color:#7dd3fc;font-weight:800;letter-spacing:.04em;margin-right:2px}' +
    '#demo-map .dm-h{color:#64748b;margin-right:4px}' +
    '#demo-map .dm{display:inline-flex;align-items:center;padding:3px 11px;border-radius:999px;text-decoration:none;' +
      'border:1px solid #22304f;color:#a9c2e8;background:rgba(56,189,248,.06);white-space:nowrap;' +
      'transition:border-color .15s ease,background .15s ease}' +
    '#demo-map .dm:hover{color:#e0f2fe;border-color:#38bdf8;background:rgba(56,189,248,.16)}' +
    '#demo-map .dm-b{border-style:dashed;border-color:#26324d;color:#8fa1c4;background:transparent}' +
    '#demo-map .dm-b:hover{color:#cfe3ff;border-color:#3b82f6;border-style:solid}' +
    '#demo-map .dm-on{background:linear-gradient(92deg,#3b82f6,#22d3ee);border-color:transparent;color:#04122a;font-weight:800;cursor:default}' +
    '#demo-map .dm-sep{color:#26324d;margin:0 2px}' +
    '#demo-map .dm-note{color:#5b6b8c;margin-left:auto}';

  function norm(p) {
    p = String(p || '/').split('?')[0].split('#')[0];
    if (p.charAt(p.length - 1) === '/') { p += 'index.html'; }
    return p.toLowerCase();
  }

  function build() {
    var cur = norm(location.pathname);
    if (cur === norm('/demo.html')) { return null; }   // 演示中心本身即目录：不再挂胶囊条（避免双目录）
    var box = document.createElement('div');
    box.id = 'demo-map';
    var html = '<div class="dm-in"><span class="dm-k">演示地图</span>' +
      '<span class="dm-h">先总览，再按角色，最后用户视角</span>';
    PILLS.forEach(function (p) {
      if (p.sep) { html += '<span class="dm-sep">｜</span>'; return; }
      if (p.head) { html += '<span class="dm-h">' + p.head + '</span>'; return; }
      var cls = 'dm' + (p.ghost ? ' dm-b' : '');
      var pillHash = String(p.href).split('#')[1] || '';
      var curHash = String(location.hash).replace('#', '');
      var hashOk = (pillHash === curHash) || (!pillHash && !curHash);
      if (!p.always && norm(p.href) === cur && hashOk) {
        html += '<span class="' + cls + ' dm-on" title="当前页面">' + p.label + '</span>';
      } else {
        html += '<a class="' + cls + '" href="' + p.href + '"' +
          (p.tip ? ' title="' + p.tip.replace(/"/g, '&quot;') + '"' : '') + '>' + p.label + '</a>';
      }
    });
    html += '<span class="dm-note">全部免登录 · 任意页可跳</span>';
    box.innerHTML = html + '</div>';
    return box;
  }

  function mount() {
    if (document.getElementById('demo-map')) { return; }
    if (!document.getElementById('demo-map-css')) {
      var st = document.createElement('style');
      st.id = 'demo-map-css';
      st.textContent = CSS;
      document.head.appendChild(st);
    }
    var box = build();
    var anchor = document.getElementById('applink-nav') || document.getElementById('ctop');
    if (anchor && anchor.parentNode) {
      anchor.parentNode.insertBefore(box, anchor.nextSibling);
    } else {
      document.body.insertBefore(box, document.body.firstChild);
    }
  }

  // 本脚本一律挂在 nav.js 之后（导航已同步挂载），直接插入即可；
  // 个别页面把脚本放在了 body 之外/之前时，退化为 DOMContentLoaded。
  if (document.body) { mount(); }
  else { document.addEventListener('DOMContentLoaded', mount); }
})();
