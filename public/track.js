/* track.js —— 免费产品埋点 · 平台化客户端（2026-10-27 v plat1）
 *
 * 数据归属变化：产品事件不再进产品自己的 JSONL（/api/track/event 已 410 下线），
 * 全部改走 dellai 平台：注册应用（/api/apps）→ pk_ 鉴权批量上报（/api/apps/telemetry/events）
 * → MySQL app_event → 开发者后台 /pub-apps.html 漏斗×收入报表。
 * 页面用法不变：<script src="/track.js?v=plat1" data-app="ziwei" defer></script>
 * 业务代码照旧 window.alTrack(event, props)；本文件负责取 publishable_key 与批量发送。
 *
 * 归因链路不变：带 ?imp= 落地时，generate_success / *_deep_unlocked 等深度转化仍回传
 * /api/track/conversion 归因到广告计划——这是广告主的账，与产品埋点是两条线。
 *
 * 隐私：只发匿名会话 ID 与扁平属性，不收集输入内容；?notrack=1 可退出。
 */
(function () {
  'use strict';
  var s = document.currentScript;
  var app = (s && s.getAttribute('data-app')) || document.body.getAttribute('data-app') || 'site';
  var VER = 'plat1';

  // 匿名统计可退出：任意页面加 ?notrack=1 关闭，?track=1 恢复。
  try {
    var q0 = new URLSearchParams(location.search);
    if (q0.get('notrack') === '1') localStorage.setItem('al_optout', '1');
    if (q0.get('track') === '1') localStorage.removeItem('al_optout');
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
  // *_deep_unlocked 等）除进平台产品埋点外，还要回传 /api/track/conversion 归因到计划，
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

  // ── 平台上报：publishable_key 只取一次（公开钥匙，泄露无害），失败重试不丢事件 ──
  var KEY = '';
  var keyState = 0;            // 0=未取 1=取到了 2=取失败待重试
  var queue = [];
  var flushTimer = null;

  function fetchKey() {
    if (keyState === 1) return Promise.resolve(true);
    try {
      var cached = JSON.parse(sessionStorage.getItem('al_pk_' + app) || 'null');
      if (cached && cached.k && Date.now() - cached.t < 1800000) { KEY = cached.k; keyState = 1; return Promise.resolve(true); }
    } catch (e) {}
    return fetch('/api/apps/telemetry/config?domain=' + encodeURIComponent(location.hostname) + '&app=' + encodeURIComponent(app) + '&v=' + VER)
      .then(function (r) { return r.json(); })
      .then(function (d) {
        if (d && d.ok && d.publishable_key) {
          KEY = d.publishable_key; keyState = 1;
          try { sessionStorage.setItem('al_pk_' + app, JSON.stringify({ k: KEY, t: Date.now() })); } catch (e) {}
          return true;
        }
        keyState = 2; return false;
      })
      .catch(function () { keyState = 2; return false; });
  }

  function send(batch) {
    var payload = JSON.stringify({ key: KEY, app: app, sid: sid(), events: batch });
    try {
      if (navigator.sendBeacon) {
        return navigator.sendBeacon('/api/apps/telemetry/events', new Blob([payload], { type: 'application/json' }));
      }
    } catch (e) {}
    fetch('/api/apps/telemetry/events', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: payload, keepalive: true
    }).catch(function () {});
    return true;
  }

  function flush(sync) {
    if (!queue.length) return;
    if (!KEY) return;                          // 钥匙没取到：不发废请求，队列留给下一次触发（config 通常 <100ms 返回）
    var batch = queue.splice(0, 30);
    var ok = send(batch);
    if (!ok && !sync) queue = batch.concat(queue);   // beacon 拒收（队满等）：塞回下次再发
    if (queue.length) scheduleFlush();
  }

  function scheduleFlush() {
    if (flushTimer) return;
    flushTimer = setTimeout(function () { flushTimer = null; flush(false); }, 4000);
  }

  function track(event, props) {
    try {
      queue.push({
        event: event,
        path: location.pathname,
        ref: document.referrer ? document.referrer.slice(0, 180) : '',
        props: props || {},
        ts: Date.now()
      });
      if (isConvEvent(event)) postConversion(event);
      if (keyState === 1) { if (queue.length >= 8) flush(false); else scheduleFlush(); }
      else if (keyState !== 2) fetchKey().then(function (ok) { if (ok) flush(false); else scheduleFlush(); });
      else { scheduleFlush(); if (queue.length >= 12) fetchKey().then(function (ok) { if (ok) flush(false); }); }
    } catch (e) { /* 埋点失败不影响页面 */ }
  }

  window.alTrack = track;
  try { window.addEventListener('pagehide', function () { flush(true); }); } catch (e) {}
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
