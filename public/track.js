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

  /* ── 内部/自测流量标记（2026-12-05）──────────────────────────────────
     缺口：本站自己的走查、书签常开的后台页、开发预览，和服务端 UA 分类里的「human」完全同形，
     于是混进真实读数——实测 2026-11-05→12-05 app_event 共 488 PV，其中一个浏览器就占 318
     （它还在访问 /home.html、/second-curve.html 这类内部页），house ad 上线首日仅有的 2 次
     曝光也来自它。不剔除，任何「PV/曝光/CTR」都是在拿自测流量自我安慰。
     打标方式：任意页面访问一次 ?internal=1（?internal=0 取消），存 localStorage 跨页生效，
     随每次批量上报带 internal:true，服务端落 traffic_class='internal'。 */
  var INTERNAL = false;
  try {
    var qi = new URLSearchParams(location.search).get('internal');
    if (qi === '1') localStorage.setItem('al_internal', '1');
    if (qi === '0') localStorage.removeItem('al_internal');
    INTERNAL = localStorage.getItem('al_internal') === '1';
  } catch (e) { INTERNAL = false; }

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
  // ── 自有站点的渠道归因（2026-10-30 补齐）─────────────────────────────
  // 上面那段 ATTR（imp/cid/pub）是【广告主】投放的点击归因，走 /click → attrib_click；
  // 而 dellai.xyz 自己的官网 / 免费工具页落地时并不经过 /click（/click 明确禁止落地点指回
  // 平台自身域名），所以自有获客来源此前是一段空白：公域投放后答不了「哪条素材/哪个渠道
  // 带来了注册」。这里补第一方 UTM：解析 ?utm_* → 首次触点存 localStorage（跨会话记住）
  // → 每次上报随批次带出，服务端落 app_event.utm_*。
  // 只记渠道参数与落地路径，不记任何输入内容；?notrack=1 已在上面整体退出。
  var UTM_KEYS = ['utm_source', 'utm_medium', 'utm_campaign', 'utm_term', 'utm_content', 'utm_id'];
  // 投放平台点击 ID：有它却没有 utm_source 时补成渠道名，避免「投了钱却记成 direct」
  var AD_HINTS = [['gclid', 'google'], ['fbclid', 'facebook'], ['msclkid', 'bing'], ['ttclid', 'tiktok'], ['qz_gdt', 'gdt']];
  function readUtm() {
    var q = new URLSearchParams(location.search), o = {};
    UTM_KEYS.forEach(function (k) { var v = String(q.get(k) || '').trim(); if (v) o[k] = v.slice(0, 64); });
    if (!o.utm_source) {
      for (var i = 0; i < AD_HINTS.length; i++) {
        if (q.get(AD_HINTS[i][0])) { o.utm_source = AD_HINTS[i][1]; o.utm_medium = o.utm_medium || 'cpc'; break; }
      }
    }
    // 站内已在用的简易来源参数（留资表单等）
    if (!o.utm_source) {
      var s = String(q.get('src') || q.get('ref') || '').trim();
      if (s) { o.utm_source = s.slice(0, 64); o.utm_medium = o.utm_medium || 'referral'; }
    }
    return o;
  }
  function hasAny(o) { for (var k in o) { if (o[k]) return true; } return false; }
  var FT = null;    // first touch：首次触点，跨会话保留
  try {
    var curUtm = readUtm();
    var savedFt = JSON.parse(localStorage.getItem('al_ft') || 'null');
    if (hasAny(curUtm)) {
      FT = { utm: curUtm, landing: location.pathname, ref: document.referrer ? document.referrer.slice(0, 180) : '', ts: Date.now() };
      localStorage.setItem('al_ft', JSON.stringify(FT));
    } else if (savedFt && savedFt.utm) {
      FT = savedFt;
    }
  } catch (e) { FT = null; }
  // 注册页要把它随注册请求一起提交（服务端落 accounts.reg_*），所以对外暴露一个读取口
  window.alFirstTouch = function () {
    return FT ? { utm: FT.utm, landing: FT.landing, ref: FT.ref, ts: FT.ts } : null;
  };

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
  /* ── 断电续传（2026-11-04）：KEY 未取到的短会话里，队列此前会随关页静默蒸发——
     实测 2026-11-03 某时段全部 share 事件 0 落库。现在：pagehide 无 KEY 时把队列
     持久化到 localStorage，下次页面加载恢复合并补发（≤200 条、24h 内有效）。 ── */
  var PENDING_KEY = 'al_track_pending';
  function savePending() {
    try {
      if (!queue.length) return;
      var now = Date.now();
      var keep = queue.filter(function (e) { return now - (e.ts || now) < 86400000; }).slice(-200);
      if (keep.length) localStorage.setItem(PENDING_KEY, JSON.stringify({ ts: now, events: keep }));
    } catch (e) {}
  }
  function restorePending() {
    try {
      var raw = JSON.parse(localStorage.getItem(PENDING_KEY) || 'null');
      if (!raw || !raw.events || !raw.events.length) return;
      var now = Date.now();
      var keep = raw.events.filter(function (e) { return now - (e.ts || 0) < 86400000; });
      localStorage.removeItem(PENDING_KEY);
      if (!keep.length) return;
      queue = keep.concat(queue).slice(-200);
      console.info('[track] 恢复上次未上报事件 ' + keep.length + ' 条');
    } catch (e) {}
  }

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
      .catch(function () { keyState = 2; return false; })
      .then(function (ok) {
        if (!ok && keyState === 2) {
          if (!window.__trackKeyRetry) window.__trackKeyRetry = 0;
          if (window.__trackKeyRetry < 3) { window.__trackKeyRetry++; setTimeout(function () { fetchKey().then(function (ok2) { if (ok2 && queue.length) flush(false); }); }, 8000 * window.__trackKeyRetry); }
        }
        return ok;
      });
  }

  // 2026-11-11 根治：navigator.sendBeacon 的返回值只表示「浏览器接收了请求」，
  // 既读不到响应码也读不到 body.ok；此前 DB 挂掉 / 端点 5xx 时页面照样判定发送成功，
  // 短会话事件就此无声蒸发。改为 fetch + 显式校验 r.ok 与 d.ok，失败方由 flush 持久化补发。
  function send(batch) {
    // 首次触点放在批次级而不是每个事件里：同一个浏览器内它是常量，逐事件重复纯属浪费
    var payload = JSON.stringify({
      key: KEY, app: app, sid: sid(),
      internal: INTERNAL,
      utm: FT ? FT.utm : null,
      landing: FT ? FT.landing : '',
      ft_ref: FT ? FT.ref : '',
      ft_ts: FT ? FT.ts : 0,
      events: batch
    });
    return fetch('/api/apps/telemetry/events', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: payload, keepalive: true
    }).then(function (r) {
      if (!r.ok) return false;
      return r.json().then(function (d) { return !!(d && d.ok); }).catch(function () { return false; });
    }).catch(function () { return false; });
  }

  var inflight = false, sendFailures = 0;
  function flush(sync) {
    if (!queue.length || inflight) return;
    // 关页只做持久化：在途 fetch 的结果无法被本页确认，发起它反而会造成
    // 「服务端已落库 + 本地仍待补发」的重复。下次加载由 restorePending 补发一次。
    if (sync || !KEY) {
      if (!KEY) {
        // 2026-11-04：此前此处直接 return——短会话关页 = 队列静默蒸发。
        window.__trackPending = (window.__trackPending || 0) + queue.length;
        try { if (!window.__trackPendingWarned) { window.__trackPendingWarned = 1; console.warn('[track] key 未就绪，' + queue.length + ' 条事件已持久化待补发'); } } catch (e) {}
      }
      savePending();
      return;
    }
    inflight = true;
    var batch = queue.slice(0, 30);      // 确认落库前不移除，失败时整批仍在 queue 里
    send(batch).then(function (ok) {
      inflight = false;
      if (ok) {
        queue = queue.slice(batch.length);
        sendFailures = 0;
        if (!queue.length) { try { localStorage.removeItem(PENDING_KEY); } catch (e) {} }
        else scheduleFlush();
      } else {
        sendFailures++;
        savePending();                 // 整批仍在 queue，完整写入待补发
        try { console.warn('[track] 上报失败，' + batch.length + ' 条事件已持久化待补发'); } catch (e) {}
        var wait = Math.min(60000, 4000 * Math.pow(2, Math.min(sendFailures, 4)));
        setTimeout(function () { flush(false); }, wait);
      }
    }, function () {
      inflight = false;
      savePending();
      setTimeout(function () { flush(false); }, 8000);
    });
  }

  function scheduleFlush() {
    if (flushTimer) return;
    flushTimer = setTimeout(function () { flushTimer = null; flush(false); }, 4000);
  }

  function track(event, props) {
    try {
      queue.push({
        // 稳定事件 ID：失败重试/断电续传复用同一批对象，服务端据此幂等去重
        eid: 'e_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 10),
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

  restorePending();
  window.alTrack = track;
  try {
    window.addEventListener('pagehide', function () { savePending(); });
  } catch (e) {}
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
