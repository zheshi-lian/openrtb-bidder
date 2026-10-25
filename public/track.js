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

  // ── 广告点击归因（P0-NEW-07 生成成本闭环）──────────────────────────────
  // 点击广告跳到落地页时，URL 会带 imp/cid/pub（服务端 /ssp/click 302 与
  // pub_sdk.js trk() 两条路径统一口径）。落地页的深度转化事件（generate_success、
  // *_deep_unlocked 等）除进运营统计外，还要回传 /api/track/conversion 归因到计划，
  // 广告主报表才能看到「生成成本 CPA」。去重与归因窗口由服务端裁决（attribDup）。
  var ATTR = null;
  try {
    var aq = new URLSearchParams(location.search);
    var impIn = aq.get('imp') || '';
    if (impIn) {
      ATTR = { imp: impIn, cid: aq.get('cid') || '', pub: aq.get('pub') || '' };
      sessionStorage.setItem('al_attr', JSON.stringify(ATTR));
    } else {
      ATTR = JSON.parse(sessionStorage.getItem('al_attr') || 'null');
    }
  } catch (e) { ATTR = null; }
  var CONV_EVENTS = { generate_success: 1, t2v_generate: 1, signup: 1, purchase: 1 };
  function isConvEvent(name) {
    return !!CONV_EVENTS[name] || /_deep_unlocked$/.test(String(name || ''));
  }
  var convSent = {};
  try { convSent = JSON.parse(sessionStorage.getItem('al_conv_sent') || '{}') || {}; } catch (e) {}
  function postConversion(event) {
    if (!ATTR || !ATTR.imp) return;
    var key = ATTR.imp + '|' + event;
    if (convSent[key]) return;                 // 同一 imp 同一事件会话内只发一次
    convSent[key] = 1;
    try { sessionStorage.setItem('al_conv_sent', JSON.stringify(convSent)); } catch (e) {}
    try {
      var body = JSON.stringify({ impid: ATTR.imp, cid: ATTR.cid, publisher: ATTR.pub || 'unknown', event: event });
      fetch('/api/track/conversion', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: body, keepalive: true
      }).catch(function () {});
    } catch (e) { /* 回传失败不影响页面 */ }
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
      // 深度转化事件：带归因上下文时同步回传转化（生成成本/深度解锁成本可归因到计划）
      if (isConvEvent(event)) postConversion(event);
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
