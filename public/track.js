/* track.js —— 全站轻量第一方埋点（免费工具 / 官网共用）
 * 用法：<script src="/track.js" data-app="writing" defer></script>
 * 事件：page_view 自动上报；业务代码可调用 window.alTrack('generate_success', {...})
 * 隐私：只发匿名会话 ID 与扁平属性，不收集输入内容；服务端见 routes_ops.js。
 */
(function () {
  'use strict';
  var s = document.currentScript;
  var app = (s && s.getAttribute('data-app')) || document.body.getAttribute('data-app') || 'site';

  // 匿名统计可退出：任意页面加 ?notrack=1 关闭，?track=1 恢复。
  try {
    var q = new URLSearchParams(location.search);
    if (q.get('notrack') === '1') localStorage.setItem('al_optout', '1');
    if (q.get('track') === '1') localStorage.removeItem('al_optout');
    if (localStorage.getItem('al_optout') === '1') {
      window.alTrack = function () {};
      return;
    }
  } catch (e) { /* 隐私模式 / 禁用存储：继续匿名统计 */ }

  function sid() {
    try {
      var v = localStorage.getItem('al_sid');
      if (!v) { v = 's_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 10); localStorage.setItem('al_sid', v); }
      return v;
    } catch (e) { return ''; }
  }

  function track(event, props) {
    try {
      var payload = JSON.stringify({
        app: app,
        event: event,
        path: location.pathname,
        ref: document.referrer ? document.referrer.slice(0, 180) : '',
        sid: sid(),
        props: props || {}
      });
      if (navigator.sendBeacon) {
        navigator.sendBeacon('/api/track/event', new Blob([payload], { type: 'application/json' }));
      } else {
        fetch('/api/track/event', {
          method: 'POST', headers: { 'Content-Type': 'application/json' },
          body: payload, keepalive: true
        }).catch(function () {});
      }
    } catch (e) { /* 埋点失败不影响页面 */ }
  }

  window.alTrack = track;
  track('page_view', { page: location.pathname });

  document.addEventListener('click', function (e) {
    var a = e.target && e.target.closest ? e.target.closest('a[href]') : null;
    if (!a) return;
    try {
      if (/^https?:/i.test(a.href) && a.hostname && a.hostname !== location.hostname) {
        track('outbound_click', { to: a.hostname, path: location.pathname });
      }
    } catch (err) { /* ignore */ }
  });
})();
