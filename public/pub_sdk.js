/**
 * pub_sdk.js —— 平台 发布方 SDK v2（生产级）
 *
 * v1 的问题（演示级，不能上生产）：
 *   ① 同步 IIFE、一失败就静默，媒体页面被拖死、无重试、无超时
 *   ② 无隐私合规：不读 TCF/USP/GPP，不判 ATT，ID 照发 → GDPR/CCPA 风险
 *   ③ 无广告形态语义：只塞 HTML，VAST 视频靠服务端拼、客户端不解析不埋点
 *   ④ 无 MRAID：富媒体/可玩广告无法与容器交互（expand/close/自定义关闭）
 *   ⑤ 无可见性测量：曝光埋点在渲染瞬间就发，等于"发了就算"，买方不信
 *
 * v2 补齐（对标 AppLovin MAX 的 SDK 级数据能力）：
 *   · 纯异步装载：不阻塞主文档；slot 占位预留，避免 CLS；命令队列 平台.cmd 支持先配置后加载
 *   · 重试：指数退避 + 抖动，超时可控；失败塌陷或回落兜底创意，绝不抛错到媒体页
 *   · 隐私：TCF v2 (__tcfapi) / USP / GPP 读取 + 同意串解码；无同意则发 regs.gdpr=1 且禁个性化
 *   · iOS：ATT 状态（0/1/2/3）决定 IFA 是否透传；SKAN 提供原生桥与 conversion value 上报
 *   · VAST 4.0 客户端解析：MediaFile 选型、TrackingEvents(start~complete)、skipoffset、点击
 *   · OMID：自动注入 omid-session.js，≥50% 像素持续 ≥1s 才算可见曝光，回传 /vast/omid
 *   · MRAID 3 最小桥：getState/expand/close/useCustomClose/open/supports 等，可玩广告可用
 *   · 反作弊：设备指纹、可见性、真实播放时长一并上报，服务端才有可信结算依据
 *   · 行为事件采集：业务事件（登录/通关/加购…）与广告曝光/点击批量回流 /api/sdk/collect，
 *     喂养 pLTV / 意图模型；配 ?api_key= 或 configure({apiKey})（值用 publishable_key）即启用，30s 或满 20 条一送
 *
 * 用法（异步，推荐）：
 *   <script async src="https://dellai.xyz/pub_sdk.js"></script>
 *   <div class="ad-slot" data-floor="1.0" data-cat="puzzle" data-geo="CN" data-kw="game"></div>
 *
 * 用法（行为事件采集，可选）：
 *   <script async src="https://dellai.xyz/pub_sdk.js?api_key=pk_xxx"></script>
 *   平台.track('login', { level: 3 });         // 自定义业务事件
 *   平台.trackImpression({ impid: 'imp-1' });  // 手动补曝光（曝光/点击默认自动埋点）
 *   平台.flushEvents(true);                    // 立即发送（sync=true 走 beacon，适合离场）
 *   平台.newSession();                         // 手动切分会话
 *
 * 用法（显式）：
 *   window.平台 = window.平台 || { cmd: [] };
 *   平台.cmd.push(function () {
 *     平台.configure({ endpoint: 'https://dellai.xyz', landingAllow: ['example.com'], timeoutMs: 3000 });
 *     平台.defineSlot('slot-1', { format: 'rewarded', floor: 0 });   // 新接入先 0 拿量
 *     平台.refresh('slot-1');
 *   });
 *
 * 用法（指令式 · 激励视频解锁，对标 AppLovin MAX 的 load/show 分离）：
 *   // 适合"点按钮 → 弹视频 → 看完解锁"的产品逻辑；声明式 div 留给不想写 JS 的接入方
 *   var ad = 平台.createRewardedAd({ adUnit: 'au_xxx', floor: 0, placement: 'unlock_deep_parse' });   // 底价按单元配置，0=不设
 *   ad.load().then(function (ready) { if (ready) btn.disabled = false; });  // 提前预载，点击即播
 *   btn.onclick = function () {
 *     ad.show().then(function (r) {
 *       if (r.granted) unlockDeepParse();        // 发奖由【媒体服务端】裁决，SDK 只透传结果
 *       else console.log('未发奖：', r.reason);  // no_fill / ABANDONED / INCOMPLETE_WATCH / …
 *     });
 *   };
 *   // 一步式（不预载）：平台.showRewarded({ adUnit: 'au_xxx' }).then(...)
 *   // 生产必须 configure({ rewardUrl: 'https://你的服务端/reward' })：由你的服务端持 api_key
 *   做 HMAC 回调平台 /s2s/reward —— 浏览器里的一切都可伪造，SDK 绝不自行判定发奖。
 *   联调期可 configure({ rewardUrl: '/api/astro/reward' }) 走同源中继（api_key 只在服务端）。
 */
(function (global) {
  'use strict';

  // 2.4.0：曝光信标协议变更（2026-11-19）——渲染即发 st=render，MRC 达标记 st=viewable&vw=1，
  // 观察窗结束仍未达标补发 st=render&vw=0。旧版只在"看见"时发第一个信标，渲染但不可见的曝光
  // 在服务端完全丢失。「行为变了就必须换版本号」：?v=stable 会 302 到 VERSION，
  // 不升版本等于让已接入的媒体页面继续缓存旧 SDK 一年。
  var VERSION = '2.4.1';

  // SDK 级轻提示（2.3.7）：激励解锁失败（空拍/频控/网络）默认可见，防"点了没反应"。
  // 单例 DOM：重复触发不叠层；2.6s 自动消失。页面接管提示时传 silentNoFillHint 关闭。
  function sdkHint(msg, opts) {
    try {
      var old = document.getElementById('al-sdk-hint');
      if (old && old.parentNode) old.parentNode.removeChild(old);
      var d = document.createElement('div');
      d.id = 'al-sdk-hint';
      d.style.cssText = 'position:fixed;left:50%;bottom:64px;transform:translateX(-50%);z-index:2147483000;background:rgba(20,22,28,.92);color:#fff;padding:10px 16px;border-radius:10px;font:13px/1.5 system-ui,-apple-system,"PingFang SC",sans-serif;box-shadow:0 4px 16px rgba(0,0,0,.25);max-width:80vw;text-align:center;pointer-events:none';
      d.textContent = String(msg || '');
      document.body.appendChild(d);
      setTimeout(function () { var x = document.getElementById('al-sdk-hint'); if (x && x.parentNode) x.parentNode.removeChild(x); }, (opts && opts.ms) || 2600);
    } catch (e) {}
  }
  var doc = global.document;

  // ───────── 配置 ─────────
  var cfg = {
    endpoint: '',            // 空 = 本脚本所在 origin
    timeoutMs: 3000,
    retries: 2,
    landingAllow: ['example.com', 'dellai.xyz'],
    omid: true,
    mraid: true,
    debug: false,
    att: null,               // 由 App 原生注入：0未决定/1受限/2拒绝/3授权
    ifa: '',                 // 由 App 原生注入（ATT=3 才有）
    deviceFp: '',
    apiKey: '',              // 媒体后台 publishable_key（pk_；行为事件采集鉴权；也支持 script src 上带 ?api_key=）
    trackAds: true,          // 是否自动把广告曝光/点击计入行为事件流（默认开）
    // 激励视频发奖中继 = 媒体【自己的服务端】地址。SDK 完播后把观看证据 POST 到这里，
    // 由媒体服务端用 api_key 做 HMAC-SHA256 回调平台 /s2s/reward（唯一发奖权威）。
    // 不配置 = SDK 只登记客户端信号，返回 granted:false + REWARD_URL_MISSING（绝不假装发奖）。
    rewardUrl: '',
    // 演示/联调专用：平台代签（内部走 /ssp/reward + /s2s/reward 两步）。
    // apiKey 会暴露在浏览器里，仅限联调；生产必须改 rewardUrl 自有服务端。
    rewardDemo: null,        // 历史联调开关（不推荐）；生产请用 rewardUrl 指向服务端中继
  };

  function log() { if (cfg.debug && global.console) { try { console.log.apply(console, ['[平台]'].concat([].slice.call(arguments))); } catch (e) {} } }

  // 本脚本所在 origin：跨域嵌入任意媒体站都能正确回连 平台
  function scriptOrigin() {
    if (cfg.endpoint) return cfg.endpoint.replace(/\/+$/, '');
    var tags = doc.querySelectorAll('script[src]');
    for (var i = 0; i < tags.length; i++) {
      var s = tags[i].src || '';
      if (s.indexOf('pub_sdk') !== -1) { try { return new URL(s).origin; } catch (e) {} }
    }
    return location.origin;
  }
  var BASE = scriptOrigin();

  // 调试模式开关（2026-11-18 竞品走查 P1-2，对标 TopOn setNetworkLogDebug）：
  //   ?pub_debug=1 / data-pub-debug="1" / 平台.setDebug(true) 三选一。
  // 开启后 log() 输出竞价明细（请求/响应/失败原因）；上线前请关闭（不泄露内部细节给终端用户）。
  try { if (scriptParam('pub_debug') === '1' || scriptParam('debug') === '1') cfg.debug = true; } catch (e) {}

  // 脚本标签参数：把 publishable_key 写在 ?api_key= 上（参数名历史原因仍叫 api_key）
  //   <script async src="https://dellai.xyz/pub_sdk.js?api_key=pk_xxx"></script>
  //   <script async src="https://dellai.xyz/pub_sdk.js" data-api-key="xxxx"></script>
  function scriptParam(name) {
    try {
      if (cfg[name]) return cfg[name];
      var tags = doc.querySelectorAll('script[src]');
      for (var i = 0; i < tags.length; i++) {
        var s = tags[i];
        if ((s.src || '').indexOf('pub_sdk') === -1) continue;
        var v = '';
        try { v = new URL(s.src).searchParams.get(name) || ''; } catch (e) {}
        if (!v) v = s.getAttribute('data-' + name.replace(/_/g, '-')) || '';
        if (!v) v = s.getAttribute('data-' + name) || '';
        if (v) return v;
      }
    } catch (e) {}
    return '';
  }

  // ───────── 工具 ─────────
  function rid(prefix) {
    return prefix + '-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 10);
  }
  function beacon(url) {
    try {
      if (navigator.sendBeacon) { if (navigator.sendBeacon(url)) return; }
      var img = new Image(); img.src = url;
    } catch (e) {}
  }
  function beaconAll(urls) { (urls || []).forEach(function (u) { beacon(u); }); }

  // ───────── 行为事件采集（→ /api/sdk/collect）─────────
  // 对标 MAX 的 user journey：曝光/点击/自定义业务事件（登录、通关、加购……）批量回流，
  // 成为 pLTV / 意图模型的燃料。纪律与原生 SDK 一致：
  //   · 只报"发生了什么"的键值，不报页面内容；无同意（purposes[3]=false）时本地剥 props；
  //   · 批量聚合（20 条或 30s 一次）+ pagehide 兜底（beacon），失败整批退回重试；
  //   · 会话 30 分钟空档自动切分（sessionStorage 持久一个 tab 会话）。
  var tq = { queue: [], sid: '', last: 0, purposes: null, started: false, sending: false };
  var TRACK_MAX = 200;
  function tSid() {
    try {
      var s = global.sessionStorage && sessionStorage.getItem('lk_sid');
      if (!s) { s = rid('s'); global.sessionStorage && sessionStorage.setItem('lk_sid', s); }
      return s;
    } catch (e) { return rid('s'); }
  }
  function tPersonalize() { return !(tq.purposes && tq.purposes[3] === false); }
  function trackEnqueue(name, props) {
    if (!/^[a-z][a-z0-9_\-.:]{1,63}$/.test(name)) return;
    if (!tq.started) { tq.started = true; tq.sid = tSid(); tq.last = Date.now();
      tq.queue.push({ event: 'session_start', props: { session: tq.sid }, ts: Date.now() }); }
    if (Date.now() - tq.last > 30 * 60 * 1000) { tq.sid = rid('s'); tq.queue.push({ event: 'session_start', props: { session: tq.sid }, ts: Date.now() }); }
    tq.last = Date.now();
    tq.queue.push({ event: name, props: tPersonalize() ? (props || {}) : {}, ts: Date.now() });
    while (tq.queue.length > TRACK_MAX) tq.queue.shift();
    if (tq.queue.length >= 20) flushEvents(false);
  }
  function trackAd(ev, bid, br) {
    if (cfg.trackAds === false || !cfg.apiKey) return;
    try {
      var p = { imp_id: (bid && bid.impid) || '' };
      var cid = (bid && ((bid.ext && bid.ext.cid) || bid.cid)) || ''; if (cid) p.cid = cid;
      var pub = (br && br.site && br.site.domain) || ''; if (pub) p.pub = pub;
      // 场景埋点（2026-10-29）：同一次曝光要能回答「在哪个页面的哪个位置、什么形态、哪款产品」。
      // 此前事件只有 imp_id/cid/pub —— 报表只能按页面汇总，同一个原生位出现在 5 个场景里分不清哪个有效。
      // placement / product_key / format 均来自 slot.spec（页面 data-placement 与 boot 下发），
      // 服务端竞价侧也收到同一份 placement，两端口径一致，可逐场景对账。
      var sp = (bid && bid.ext) || {};
      var sl = _lastSlotOf(bid);
      var pl = (sl && sl.spec && sl.spec.placement) || sp.placement || '';
      if (pl) p.placement = String(pl).slice(0, 48);
      var pk = (sl && sl.spec && sl.spec.productKey) || sp.product_key || '';
      if (pk) p.product_key = String(pk).slice(0, 64);
      var fm = (sl && sl.spec && sl.spec.format) || sp.ad_format || '';
      if (fm) p.format = String(fm).slice(0, 16);
      trackEnqueue(ev, p);
    } catch (e) {}
  }
  // 按 impid 找回当前 slot：渲染函数里能直接拿到 slot，但视频/点击桥是异步回调，
  // 只能靠 impid 反查 —— 这也是避免把 A 位的 placement 记到 B 位上的唯一可靠做法。
  function _lastSlotOf(bid) {
    try {
      var id = (bid && bid.impid) || '';
      if (!id) return null;
      for (var k in slots) { if (slots[k] && slots[k].impid === id) return slots[k]; }
    } catch (e) {}
    return null;
  }
  function flushEvents(sync) {
    if (!cfg.apiKey || !tq.queue.length || tq.sending) return Promise.resolve(false);
    var batch = tq.queue.splice(0, tq.queue.length);
    var payload = {
      bundle: location.hostname || '',
      fp: fingerprint(tPersonalize()),
      platform: /Mobi|Android|iPhone|iPad/i.test(navigator.userAgent) ? 'webview' : 'web',
      attrs: { os: navigator.platform || '', osv: '', locale: navigator.language, tz: String(new Date().getTimezoneOffset()) },
      session_id: tq.sid, events: batch, consent: tPersonalize(),
      source: 'pub-sdk/' + VERSION, site: location.host,
    };
    var body = JSON.stringify(payload);
    var url = BASE + '/api/sdk/collect';
    if (sync && navigator.sendBeacon) {
      // beacon 不能带自定义头 → key 放 query（服务端两种都收）；失败退回队列
      try {
        var ok = navigator.sendBeacon(url + '?api_key=' + encodeURIComponent(cfg.apiKey), new Blob([body], { type: 'application/json' }));
        if (ok) return Promise.resolve(true);
      } catch (e) {}
      tq.queue = batch.concat(tq.queue); return Promise.resolve(false);
    }
    tq.sending = true;
    return fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Api-Key': cfg.apiKey }, body: body, keepalive: true, credentials: 'omit' })
      .then(function (r) { return !!r.ok; })
      .catch(function () { return false; })
      .then(function (ok) { tq.sending = false; if (!ok) tq.queue = batch.concat(tq.queue); return ok; });
  }
  // 页面离开时兜底发送（keepalive/beacon 是唯一可靠的离场通道）
  function trackFlushOnExit() {
    try {
      global.addEventListener('pagehide', function () { flushEvents(true); });
      doc.addEventListener('visibilitychange', function () { if (doc.visibilityState === 'hidden') flushEvents(true); });
    } catch (e) {}
  }
  function esc(s) {
    return String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  }
  function safeUrl(u, allow) {
    try {
      var h = new URL(u, location.href);
      if (h.protocol !== 'http:' && h.protocol !== 'https:') return null;
      if (!allow || !allow.length) return h.href;
      // 平台自托管落地页（与 平台 同 origin，如 /landing/...）天然可信，直接放行
      if (h.origin === BASE) return h.href;
      var ok = allow.some(function (d) { return h.hostname === d || h.hostname.endsWith('.' + d); });
      return ok ? h.href : null;
    } catch (e) { return null; }
  }
  // 落地页追踪透传：点击发生时把 imp/cid/pub 追加到落地页 URL，落地页留资时用它回连归因。
  // 只在已通过 safeUrl 校验的 URL 上追加（仅改 query，不动 host/path）；广告主已自带 imp 则不覆盖。
  function trk(u, bid, br) {
    if (!u) return u;
    var imp = bid && bid.impid ? String(bid.impid) : '';
    if (!imp) return u;                        // 无 imp（离线预览等）不追加
    if (u.indexOf('imp=') >= 0) return u;      // 广告主已配好追踪参数，不覆盖
    var cid = ((bid && bid.ext && bid.ext.cid) || bid.cid || '');
    var pub = (br && br.site && br.site.domain) || '';
    var a = 'imp=' + encodeURIComponent(imp);
    if (cid) a += '&cid=' + encodeURIComponent(cid);
    if (pub) a += '&pub=' + encodeURIComponent(pub);
    return u + (u.indexOf('?') >= 0 ? '&' : '?') + a;
  }
  // 统一落地页打开（2026-10-30 P0 修复）：iframe 点击桥经 postMessage 回到父页面后，
  // 用户手势(user activation)已丢失，此时 window.open('_blank') 会被弹窗拦截器静默拦截
  // ——点击计了费、用户却看不到任何反应（实测复现）。策略：先试新窗，失败（返回 null）
  // 立即回退【当前页导航】，保证"点击必有响应"；带原生手势的调用点（onclick/addEventListener
  // click）open 本就可靠，回退仅在其被策略拦截时兜底。
  function openLanding(raw, bid, br) {
    var l = safeUrl(String(raw || ''), cfg.landingAllow);
    if (!l) return false;
    var u = trk(l, bid, br);
    var w = null;
    try { w = global.open(u, '_blank', 'noopener'); } catch (e) { w = null; }
    if (w) return 'popup';
    try { global.location.assign(u); return 'navigate'; } catch (e2) {}
    return false;
  }
  function fetchWithTimeout(url, opt, ms) {
    return new Promise(function (resolve, reject) {
      var done = false;
      var timer = setTimeout(function () { if (!done) { done = true; reject(new Error('timeout')); } }, ms);
      fetch(url, opt).then(function (r) {
        if (done) return; done = true; clearTimeout(timer);
        if (!r.ok) return reject(new Error('http ' + r.status));
        resolve(r);
      }, function (e) { if (done) return; done = true; clearTimeout(timer); reject(e); });
    });
  }
  // 指数退避 + 抖动：避免全网同秒重试打爆 平台（ thundering herd ）
  function backoff(attempt) {
    var base = Math.min(2000, 300 * Math.pow(2, attempt));
    return base / 2 + Math.random() * (base / 2);
  }

  // ───────── 隐私：TCF v2 / USP / GPP / ATT ─────────
  // TCF 同意串（base64url）v2 结构：ver(6b) | created | updated | cmpId | cmpVersion |
  // consentScreen | consentLanguage | vendorListVersion | tcfPolicyVersion | isServiceSpecific |
  // useNonStandardStacks | specialFeatureOptins(12b) | purposesConsent(24b) | purposesLITransparency(24b) ...
  function decodeTcf(str) {
    try {
      var bin = atob(str.replace(/-/g, '+').replace(/_/g, '/'));
      var bits = '';
      for (var i = 0; i < bin.length; i++) {
        var c = bin.charCodeAt(i);
        for (var b = 7; b >= 0; b--) bits += ((c >> b) & 1) ? '1' : '0';
      }
      var version = parseInt(bits.substr(0, 6), 2);
      if (version !== 2) return { version: version, purposes: {} };
      var p = bits.substr(78, 24); // 78 = 6+36+36 = header 前 78 位后即 purposesConsent
      return {
        version: 2,
        purposes: {
          // Purpose 1: 存储/访问信息；3: 广告个性化画像；4: 广告投放
          1: p[0] === '1', 3: p[2] === '1', 4: p[3] === '1',
        },
        raw: str,
      };
    } catch (e) { return { version: 0, purposes: {} }; }
  }
  function readUsp() {
    var v = '';
    try { v = global.localStorage && localStorage.getItem('uspString') || ''; } catch (e) {}
    return v;
  }
  function consent() {
    return new Promise(function (resolve) {
      var out = { gdpr: 0, consent: '', usp: readUsp(), gpp: '', purposes: {}, source: 'none' };
      var settled = false;
      function finish() { if (!settled) { settled = true; resolve(out); } }
      setTimeout(finish, 600); // 隐私 API 不能拖住竞价
      try {
        if (global.__tcfapi && typeof global.__tcfapi === 'function') {
          global.__tcfapi('getTCData', 2, function (tc, ok) {
            if (ok && tc) {
              out.gdpr = tc.gdprApplies === undefined ? (tc.tcString ? 1 : 0) : (tc.gdprApplies ? 1 : 0);
              out.consent = tc.tcString || '';
              out.source = 'tcf';
              if (tc.tcString) out.purposes = decodeTcf(tc.tcString).purposes || {};
            }
            finish();
          });
        } else if (global.__gpp && typeof global.__gpp === 'function') {
          global.__gpp('getGPPData', function (d) {
            if (d && d.gppString) { out.gpp = d.gppString; out.source = 'gpp'; }
            finish();
          });
        } else finish();
      } catch (e) { finish(); }
    });
  }
  // ATT：App 通过 平台.configure({att,ifa}) 或原生桥 window.__平台_NATIVE__ 注入
  function attStatus() {
    var n = global.__平台_NATIVE__ || {};
    var s = cfg.att != null ? cfg.att : n.att;
    if (s == null) return { status: 0, ifa: '' };
    return { status: Number(s), ifa: Number(s) === 3 ? (cfg.ifa || n.ifa || '') : '' };
  }
  // SKAdNetwork：Web 侧无法直接读写 SKAN，只能把"该给多少 conversion value"告知原生层
  var skan = {
    setValue: function (value, coarse) {
      var payload = { type: 'skan_cv', value: value & 63, coarse: coarse || '' };
      try {
        if (global.webkit && global.webkit.messageHandlers && global.webkit.messageHandlers.平台) {
          global.webkit.messageHandlers.平台.postMessage(payload); return true;
        }
        if (global.平台Android && global.平台Android.postMessage) {
          global.平台Android.postMessage(JSON.stringify(payload)); return true;
        }
      } catch (e) {}
      return false;
    },
    isAvailable: function () {
      return !!(global.webkit && global.webkit.messageHandlers && global.webkit.messageHandlers.平台) || !!global.平台Android;
    },
  };

  // R8-0：第一方稳定 ID。随机生成、仅存本站 localStorage、不含任何明文个人信息，
  // 可随用户清缓存删除；同意个性化后才随竞价请求发送（见 buildRequest 的 purposes[3] 闸）。
  function firstPartyUid() {
    try {
      var k = 'applink_uid';
      var v = localStorage.getItem(k);
      if (!v) {
        v = 'w_' + Date.now().toString(36) + Math.random().toString(36).slice(2, 10);
        localStorage.setItem(k, v);
      }
      return v;
    } catch (e) { return ''; }
  }

  // 设备指纹：只用于反作弊与频控，不做跨站追踪；无同意时降级为粗粒度
  // 两种粒度分开缓存：否则"先采集事件（coarse）"会把后续竞价请求的指纹也降级，
  // 反之"先竞价（full）"会让 opt-out 后的事件带着完整指纹。同一次访问两种都稳定。
  function fingerprint(personalizeAllowed) {
    if (cfg.deviceFp) return cfg.deviceFp;
    var cacheKey = personalizeAllowed ? '_fpFull' : '_fpCoarse';
    if (cfg[cacheKey]) return cfg[cacheKey];
    try {
      var c = doc.createElement('canvas');
      var g = c.getContext('2d');
      g.textBaseline = 'top'; g.font = '13px Arial'; g.fillText('平台', 2, 2);
      var parts = [navigator.userAgent, screen.width + 'x' + screen.height, navigator.language,
        String(new Date().getTimezoneOffset()), c.toDataURL().length];
      if (personalizeAllowed) {
        // P1-6（2026-10-27 排期）：指纹加厚 —— WebGL 渲染器 / 常见字体探测 / deviceMemory。
        // 全部只进哈希、原始值不出设备；personalizeAllowed=false（CCPA opt-out / 未同意）时
        // 一律不加，coarse 指纹只服务反作弊与频控。不引入任何额外权限请求。
        parts.push(String(navigator.hardwareConcurrency || 0));
        try { if (navigator.deviceMemory != null) parts.push(String(navigator.deviceMemory)); } catch (e) {}
        try {
          var gc = doc.createElement('canvas');
          var gl = gc.getContext('webgl') || gc.getContext('experimental-webgl');
          if (gl) {
            var dbg = gl.getExtension('WEBGL_debug_renderer_info');
            parts.push(dbg ? String(gl.getParameter(dbg.UNMASKED_RENDERER_WEBGL)) : String(gl.getParameter(gl.RENDERER)));
          }
        } catch (e) {}
        try {
          var fonts = ['Arial', 'Helvetica', 'Verdana', 'Georgia', 'Times New Roman', 'Courier New', 'Segoe UI',
            'SimSun', 'Microsoft YaHei', 'PingFang SC', 'Hiragino Sans GB'];
          var fp = [];
          for (var fi = 0; fi < fonts.length; fi++) {
            fp.push(doc.fonts && doc.fonts.check ? (doc.fonts.check('12px "' + fonts[fi] + '"') ? '1' : '0') : '-');
          }
          parts.push(fp.join(''));
        } catch (e) {}
      }
      var s = parts.join('|');
      var h = 0;
      for (var i = 0; i < s.length; i++) { h = ((h << 5) - h + s.charCodeAt(i)) | 0; }
      cfg[cacheKey] = 'fp' + (h >>> 0).toString(36);
      return cfg[cacheKey];
    } catch (e) { return ''; }
  }

  // 操作系统名：反作弊门禁只认 device.os（不从 UA 反推），缺失即判 bot 直接 no-bid。
  // 优先 UA Client Hints 的 platform，再回落 UA 串解析；取不到返回 ''（让服务端给明确 hint）。
  function osName() {
    try {
      if (navigator.userAgentData && navigator.userAgentData.platform) return String(navigator.userAgentData.platform);
    } catch (e) {}
    var ua = navigator.userAgent || '';
    if (/Windows NT 10|Windows NT 6\.4/i.test(ua)) return 'Windows';
    if (/Windows/i.test(ua)) return 'Windows';
    if (/iPhone|iPad|iPod/i.test(ua)) return 'iOS';
    if (/Mac OS X|Macintosh/i.test(ua)) return 'macOS';
    if (/Android/i.test(ua)) return 'Android';
    if (/CrOS/i.test(ua)) return 'ChromeOS';
    if (/Linux/i.test(ua)) return 'Linux';
    return '';
  }
  function screenSize() {
    try {
      var w = Math.max(screen.width || 0, window.innerWidth || 0) || 0;
      var h = Math.max(screen.height || 0, window.innerHeight || 0) || 0;
      return { w: w, h: h };
    } catch (e) { return { w: 0, h: 0 }; }
  }
  // R8（2026-10-26）移动端判定：激励视频在窄屏/竖屏下走全屏 overlay（声明式海报也升级为全屏），
  // 桌面保持原布局。以视口宽度 ≤ 520px 或移动 UA 为准——与 defineSlot 的场景无关，只看设备。
  function isMobileViewport() {
    try {
      if (/Mobi|Android|iPhone|iPad/i.test(navigator.userAgent || '')) return true;
      return (global.innerWidth || 0) > 0 && (global.innerWidth || 0) <= 520;
    } catch (e) { return false; }
  }

  // ───────── OpenRTB 2.6 请求构造 ─────────
  function buildRequest(slot, c) {
    var st = slot.spec || {};
    var imp = {
      id: slot.id,
      bidfloor: Number(st.floor || 0) || 0,
      secure: location.protocol === 'https:' ? 1 : 0,
      ext: { ad_type: st.format || 'banner', device_fp: fingerprint(c.purposes && c.purposes[3]) },
    };
    // 指令式调用的埋点位置（如 unlock_deep_parse）与端侧 AI 交互信号（可选）：
    // 服务端据此做时刻判定（generating 不下发等）与相关性排序。只传数值/枚举，不传页面内容。
    if (st.placement) imp.ext.placement = String(st.placement).slice(0, 48);
    if (st.aiSignals && typeof st.aiSignals === 'object') imp.ext.ai_signals = st.aiSignals;
    // 广告单元归因：带上 data-ad-unit，服务端据此把曝光/收益归到具体广告单元
    if (st.adUnit) imp.ext.ad_unit_id = String(st.adUnit).slice(0, 32);
    // R5（2026-10-26）产品维度归因：spec.productKey 来自 boot 下发的 placements[].product_key，
    // 服务端按它把曝光写到流水 product_key 列（一个域名多款产品不再串归因）
    var _pk = st.productKey || st.product_key || '';
    if (_pk) imp.ext.product_key = String(_pk).slice(0, 64);
    if (st.format === 'rewarded' || st.format === 'interstitial' || st.format === 'splash') {
      imp.video = { mimes: ['video/mp4'], minduration: 5, maxduration: 60, w: st.w || 0, h: st.h || 0, linearity: 1, skip: 0 };
      imp.ext.reward = st.format === 'rewarded' ? 1 : 0;
    } else if (st.format === 'native') {
      imp.native = { request: '{"ver":"1.2","assets":[{"id":1,"required":1,"title":{"len":25}},{"id":2,"required":1,"img":{"type":3,"w":120,"h":120}},{"id":3,"required":1,"data":{"type":2,"len":90}}]}' };
    } else {
      // ⑦ MREC 固定 300×250（App 暂停页 / 中插位）；App Open 走开屏语义、按全屏处理
      imp.banner = st.format === 'mrec'
        ? { w: 300, h: 250 }
        : { w: st.w || slot.el.clientWidth || 320, h: st.h || slot.el.clientHeight || 50 };
    }
    if (st.cat) imp.ext.cat = st.cat;
    var att = attStatus();
    var scr = screenSize();
    var device = {
      ua: navigator.userAgent, ip: '',
      os: osName(),                      // 反作弊必需（detectBotSignals 只认 device.os）
      w: scr.w, h: scr.h,                // 屏幕尺寸（不是 banner 尺寸）；缺失同样判 bot
      language: navigator.language,
      js: 1, devicetype: /Mobi|Android|iPhone/i.test(navigator.userAgent) ? 1 : 2,
      geo: st.geo ? { country: st.geo } : {},
      ext: { fp: fingerprint(false) },
    };
    // ATT=3 才允许透传 IDFA/IFA——ATT 未授权仍发 IFA 是 iOS 审核直接拒审的红线
    if (att.status === 3 && att.ifa) { device.ifa = att.ifa; device.ext.att = 3; }
    else device.ext.att = att.status;

    var br = {
      id: rid('req'),
      at: 2,                                   // 二价拍卖
      tmax: cfg.timeoutMs,
      imp: [imp],
      // siteDomain：本地回环/自有域名代理预览时显式声明发布方域名（广告单元按域名归属校验）；
      // 缺省照旧取 location.host，不影响线上媒体。
      site: { domain: cfg.siteDomain || location.host, page: location.href, keywords: (st.kw || []).join(',') },
      device: device,
      user: {},
      regs: {},
      source: { fd: 1, tid: rid('tid') },
      ext: { sdk: { name: '平台-pub-sdk', version: VERSION } },
    };
    // R8-0（2026-11-01 数据核查）：第一方稳定 ID → user.buyeruid（身份图谱 web_cookie 通道）。
    // 用途：跨会话设备稳定归一 → traffic_class=human 判定 / 频控 / CRM 人群包匹配。
    // 隐私：随机生成、仅存本站 localStorage、可随清缓存删除、不关联任何明文个人信息；
    // 与指纹同一道同意闸（purposes[3]），未同意个性化一律不发送，请求里只留 coarse 指纹。
    if (c.purposes && c.purposes[3]) {
      var _uid = firstPartyUid();
      if (_uid) { br.user.buyeruid = _uid; br.ext.login_id = _uid; }
    }
    if (st.cat) br.app = { cat: [st.cat] };
    if (c.gdpr) br.regs.gdpr = 1;
    if (c.consent) br.user.consent = c.consent;          // TCF 同意串透传，服务端留存合规审计
    if (c.usp) br.regs.us_privacy = c.usp;
    if (c.gpp) br.regs.gpp = c.gpp;
    if (!c.purposes || c.purposes[3] === false) br.ext.no_personalization = 1; // 无个性化同意 → 只投上下文
    return br;
  }

  // ───────── VAST 4.0 客户端解析 ─────────
  function parseVast(xmlText) {
    try {
      var x = new DOMParser().parseFromString(xmlText, 'text/xml');
      if (x.querySelector('parsererror')) return null;
      var ad = x.querySelector('InLine') ? x.querySelector('Ad') : null;
      var media = null, best = -1;
      var mfs = x.querySelectorAll('MediaFile');
      for (var i = 0; i < mfs.length; i++) {
        var m = mfs[i];
        var type = (m.getAttribute('type') || '').toLowerCase();
        var bitrate = Number(m.getAttribute('bitrate') || 0);
        var score = (type === 'video/mp4' ? 1000 : type.indexOf('video/') === 0 ? 100 : 0) + bitrate;
        if (score > best) { best = score; media = { url: (m.textContent || '').trim(), type: type, w: +m.getAttribute('width') || 0, h: +m.getAttribute('height') || 0 }; }
      }
      var tracking = {};
      var tes = x.querySelectorAll('TrackingEvents Tracking, Tracking');
      for (var j = 0; j < tes.length; j++) {
        var ev = tes[j].getAttribute('event');
        if (!ev) continue;
        var u = (tes[j].textContent || '').trim();
        (tracking[ev] = tracking[ev] || []).push(u);
      }
      var imps = [];
      var ies = x.querySelectorAll('Impression');
      for (var k = 0; k < ies.length; k++) imps.push((ies[k].textContent || '').trim());
      var click = x.querySelector('ClickThrough');
      var clickTrack = [];
      var cts = x.querySelectorAll('ClickTracking');
      for (var q = 0; q < cts.length; q++) clickTrack.push((cts[q].textContent || '').trim());
      var dur = x.querySelector('Duration');
      var verifications = [];
      var vs = x.querySelectorAll('Verification');
      for (var v = 0; v < vs.length; v++) {
        var js = vs[v].querySelector('JavaScriptResource[apiFramework="omid"]');
        if (js) verifications.push({ vendor: vs[v].getAttribute('vendor') || '', url: (js.textContent || '').trim() });
      }
      return {
        media: media, tracking: tracking, impressions: imps,
        adTitle: (function () { var t = x.querySelector('AdTitle'); return t ? (t.textContent || '').trim() : ''; })(),
        clickThrough: click ? (click.textContent || '').trim() : '',
        clickTracking: clickTrack,
        duration: dur ? (dur.textContent || '').trim() : '00:00:00',
        verifications: verifications,
        skipOffset: x.querySelector('Linear') ? (x.querySelector('Linear').getAttribute('skipoffset') || '') : '',
      };
    } catch (e) { return null; }
  }
  function durToMs(s) {
    var m = /^(\d+):(\d+):(\d+)/.exec(String(s || ''));
    return m ? ((+m[1]) * 3600 + (+m[2]) * 60 + (+m[3])) * 1000 : 0;
  }

  // ───────── MRAID 3 最小桥 ─────────
  // 可玩广告/富媒体通过 postMessage 请求容器能力；容器只暴露白名单能力，不暴露页面上下文
  function mraidBridge(iframe, slot, ctx) {
    var state = 'default';
    var listeners = {};
    function post(o) { try { iframe.contentWindow.postMessage({ mraid: o }, '*'); } catch (e) {} }
    var api = {
      getState: function () { return state; },
      getPlacementType: function () { return 'inline'; },
      getVersion: function () { return '3.0'; },
      isViewable: function () { return true; },
      supports: function (f) { return ['sms', 'tel', 'storePicture', 'inlineVideo', 'location'].indexOf(f) >= 0; },
      useCustomClose: function (use) { post({ action: 'useCustomClose', use: !!use }); },
      expand: function (url) {
        state = 'expanded';
        iframe.style.cssText = 'position:fixed;left:0;top:0;width:100%;height:100%;z-index:2147483647;border:0';
        post({ action: 'stateChange', state: state });
        if (url) { var l = safeUrl(url, cfg.landingAllow); if (l) openLanding(l, ctx && ctx.bid, ctx && ctx.br); }
      },
      close: function () {
        state = 'default';
        iframe.style.cssText = 'border:0;width:100%;height:100%;display:block';
        post({ action: 'stateChange', state: state });
        try { iframe.parentNode && iframe.parentNode.removeChild(iframe); } catch (e) {}
        slot.el && (slot.el.innerHTML = '');
      },
      open: function (url) { var l = safeUrl(url, cfg.landingAllow); if (l) openLanding(l, ctx && ctx.bid, ctx && ctx.br); },
      addEventListener: function (ev, fn) { (listeners[ev] = listeners[ev] || []).push(fn); },
      removeEventListener: function (ev, fn) {
        if (!listeners[ev]) return;
        listeners[ev] = listeners[ev].filter(function (f) { return f !== fn; });
      },
      getScreenSize: function () { return { width: global.innerWidth, height: global.innerHeight }; },
      getMaxSize: function () { return { width: global.innerWidth, height: global.innerHeight }; },
      getDefaultPosition: function () { var r = slot.el.getBoundingClientRect(); return { x: r.left, y: r.top, width: r.width, height: r.height }; },
      getCurrentPosition: function () { return api.getDefaultPosition(); },
      getLocation: function () { return null; }, // 无同意不返回定位（隐私红线）
      setOrientationProperties: function () {},
      playVideo: function () {},
    };
    return api;
  }

  // 曝光上报 + 可见性标记（2026-10-26 走查 P0-5 闭环；2026-11-16 口径拆分）
  //
  // 广告业口径：曝光（rendered）与可见（viewable）是两件事。此前 SDK 把二者揉在一起——
  // 只有等到 MRC「≥50% 像素、连续 ≥1 秒」才发第一个信标，90 秒没看见才补发 vw=0。
  // 结果：广告明明渲染了，只要用户没滚到 / 页面提前离开，服务端就一条曝光确认都收不到，
  // 「曝光确认 / 胜出」覆盖率长期只有 ~40%，被误读成"投放没生效"。
  //
  // 现在分两步、都用同一端点：
  //   ① 渲染即发 st=render    → 曝光成立（分母口径）
  //   ② 达到 MRC 再发 st=viewable&vw=1 → 可见性单独统计（分子口径），只升不降
  // 旧版 SDK（只发 vw=0/1）继续被服务端兼容，不需要媒体改代码。
  function fireImpression(slot, bid, br) {
    var imp = bid.impid || '';
    var base = BASE + '/ssp/imp?imp=' + encodeURIComponent(imp) +
      '&pub=' + encodeURIComponent(br.site.domain) +
      (bid.price != null ? '&price=' + encodeURIComponent(bid.price) : '');
    var renderSent = false;
    var sendRender = function () { if (renderSent) return; renderSent = true; beacon(base + '&st=render'); };
    var sendViewable = function () { renderSent = true; beacon(base + '&st=viewable&vw=1'); };
    // 渲染了但观察窗内从未达到 MRC 标准：必须显式回 vw=0。
    // 2026-11-19 修复：上一版 finish(0) 复用了 sendRender()，而 render 已经发过 → 直接 no-op，
    // 服务端永远收不到「不可见」结论，viewable 列停在 NULL（被算进 missing），
    // 「渲染了但没看见」与「根本没渲染」在库里无法区分。
    var sendNotViewable = function () { renderSent = true; beacon(base + '&st=render&vw=0'); };
    sendRender();   // 渲染确认不受可见性测量影响，先落地
    if (typeof global.IntersectionObserver === 'undefined' || !slot || !slot.el) return;
    // 媒体显式关闭可见性测量：只保留上面已发的渲染确认，不再补 vw=1。
    // 2026-11-19 修复：此前这里直接 sendViewable()，等于把"没测"报成"可见"——
    // 可见率是媒体/广告主都看的质量指标，不测量就只能缺席（viewable 保持 NULL），不能虚报。
    if (cfg.viewable === false) return;
    var done = false, timer = null, io = null;
    var finish = function (vw) {
      if (done) return; done = true;
      if (timer) { clearTimeout(timer); timer = null; }
      if (io) { try { io.disconnect(); } catch (e) {} }
      if (vw) sendViewable(); else sendNotViewable();
    };
    try {
      io = new global.IntersectionObserver(function (entries) {
        var e0 = entries[0]; if (!e0) return;
        var ratio = e0.intersectionRatio || 0;
        if (!done && ratio >= 0.5) { if (!timer) timer = setTimeout(function () { finish(1); }, 1000); }
        else if (timer) { clearTimeout(timer); timer = null; }
      }, { threshold: [0, 0.5, 1] });
      io.observe(slot.el);
    } catch (e) { return; }
    // 兜底 90s（2026-10-30 从 30s 放宽）：below-fold 广告用户晚滚动到也应计可见——
    // 实测多数单元可见率 0% 的主因是 30s 兜底先于用户滚动触发 vw=0。MRC 的 1s 连续可见
    // 判定不变，只是观察窗拉长；用户 90s 内从未看到才算不可见（曝光仍已确认，不丢）。
    setTimeout(function () { finish(0); }, 90000);
    // 离场补报（2026-10-30）：用户在观察窗内直接离开时，可见性测量会整笔丢失。
    // pagehide/切后台按"最后一次已知状态"补发：≥0.5 视为可见（MRC 1s 连续项在离场场景下如实放弃）。
    var lastRatio = 0;
    try {
      var probe = new global.IntersectionObserver(function (es) {
        var e0 = es && es[0]; if (e0) lastRatio = e0.intersectionRatio || 0;
      }, { threshold: [0, 0.5, 1] });
      probe.observe(slot.el);
    } catch (e2) {}
    var flushVw = function () {
      if (done) return;
      if (timer) { clearTimeout(timer); timer = null; }
      try { doc.removeEventListener('visibilitychange', onVis); } catch (e5) {}
      finish(lastRatio >= 0.5 ? 1 : 0);
    };
    var onVis = function () { if (doc.visibilityState === 'hidden') flushVw(); };
    try { global.addEventListener('pagehide', flushVw, { once: true }); } catch (e3) {}
    try { doc.addEventListener('visibilitychange', onVis); } catch (e4) {}
  }

  // ───────── 渲染 ─────────
  function renderBanner(slot, bid, br) {
    var el = slot.el;
    var ext = bid.ext || {};
    var landing = safeUrl((ext.landing || ''), cfg.landingAllow);
    var clickUrl = BASE + '/ssp/click?cid=' + encodeURIComponent(ext.cid || bid.cid || 0) +
      '&imp=' + encodeURIComponent(bid.impid) + '&pub=' + encodeURIComponent(br.site.domain);
    // 重渲染时先摘掉上一轮的点击桥，否则同一个 slot 会挂 N 个监听 → 一次点击记 N 次
    if (slot._clickMsg) { try { global.removeEventListener('message', slot._clickMsg); } catch (e) {} slot._clickMsg = null; }
    // 沙箱 iframe：广告主 JS 无法访问媒体主页面（防 cookie 窃取 / DOM 篡改）
    var inner = '<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">' +
      '<style>html,body{margin:0;padding:0}*{box-sizing:border-box}</style></head><body>' +
      '<div id="平台-root">' + (bid.adm || '') + '</div>' +
      '<script>' +
      // 点击桥（关键）：创意被装进 sandbox iframe 后，iframe 内的点击【不会冒泡到父文档】，
      // 父页面挂再多监听也收不到 → 广告点了没反应、/ssp/click 不打、CTR 恒为 0。
      // 这里在创意文档内捕获阶段拦截一切点击：阻止 iframe 内自行跳转（无 allow-top-navigation
      // 时导航会被浏览器拦或把广告位跳走），改为 postMessage 交给父页面统一计数 + 开落地页。
      '(function(){function hit(href){try{parent.postMessage({__lkClick:1,href:href||""},"*");}catch(e){}}' +
      'document.addEventListener("click",function(e){var a=e.target||document;' +
      'while(a&&a!==document&&String(a.tagName||"").toUpperCase()!=="A"){a=a.parentNode;}' +
      'var href=(a&&a.getAttribute&&String(a.tagName||"").toUpperCase()==="A")?(a.getAttribute("href")||""):"";' +
      'if(href&&href.charAt(0)!=="#"){e.preventDefault();}' +
      'hit(href);},true);})();' +
      // 可玩/富媒体若引用 mraid.js，这里给出最小桥，避免创意直接报错白屏
      (cfg.mraid ? 'window.mraid={_q:[]};' +
        '["getState","getPlacementType","getVersion","supports","expand","close","open","useCustomClose",' +
        '"addEventListener","removeEventListener","getScreenSize","getMaxSize","getDefaultPosition",' +
        '"getCurrentPosition","getLocation","setOrientationProperties","isViewable","playVideo"]' +
        '.forEach(function(k){window.mraid[k]=function(){window.parent.postMessage({平台Mraid:k,args:[].slice.call(arguments)},"*");};});' +
        'window.addEventListener("message",function(e){var d=e.data||{};if(d.mraid){if(d.mraid.action==="stateChange"){window.mraid._state=d.mraid.state;' +
        '(window.mraid._l&&window.mraid._l.stateChange||[]).forEach(function(f){f(d.mraid.state)});}' +
        'if(d.mraid.action==="useCustomClose"){window.mraid._ucc=d.mraid.use;}}});' : '') +
      '<\/script></body></html>';
    var f = doc.createElement('iframe');
    f.setAttribute('title', 'advertisement');
    f.setAttribute('scrolling', 'no');
    f.sandbox = 'allow-scripts allow-popups allow-popups-to-escape-sandbox';
    // AI 原生位的高度是模板定死的（≤40 / ≤96 / ≤190）；iframe 写死 height:100% 而宿主 .al-slot
    // 没有高度时，浏览器会把替换元素按默认 150px 渲染 —— 40px 的提示位也占 150px，
    // 答案下方凭空多出一块空白，看起来像“广告没加载出来”。按形态给高度，空白消失。
    var fmtHeight = { ai_hint: 42, ai_followup: 46, ai_inline: 62, ai_result: 92, ai_reward: 132, ai_task: 190, playable: 300, interstitial: 380 };
    var fixedH = fmtHeight[String((slot.spec && slot.spec.format) || '').toLowerCase()] || 0;
    f.style.cssText = 'border:0;width:100%;height:' + (fixedH ? fixedH + 'px' : '100%') + ';display:block;overflow:hidden';
    f.srcdoc = inner;
    el.innerHTML = ''; el.appendChild(f);

    // ── ai_task 任务奖励（2026-10-27，v2.2.0）：选项点击不导航，走结算 ──
    // 一次性任务令牌在 ai_task 竞价胜出时由服务端签发（ext.rw，设备绑定）。
    // 点击桥从 iframe postMessage 收到 #al-task-N → POST 媒体 rewardUrl 中继 →
    // /s2s/reward 用同一结算权威核销令牌（防重放）→ granted 后：
    //   ① postMessage 回 iframe 做视觉反馈（选中项变绿、其余置灰）
    //   ② 在广告位容器上派发 'al-task-granted' 事件，页面用它解锁内容/发积分
    // 奖励内容由媒体定义（解锁深度内容 / +1 生成额度 / 积分），平台只管结算可信。
    function completeTask(answer) {
      if (slot._taskDone) return;
      var ext2 = bid.ext || {};
      var cid2 = ext2.cid || bid.cid || 0;
      var fp2 = (ext2.rw && ext2.rw.fp) || cfg.deviceFp || '';
      if (!cfg.rewardUrl) {
        try { slot.el.dispatchEvent(new CustomEvent('al-task-granted', { detail: { impid: bid.impid, answer: answer, granted: false, reason: 'REWARD_URL_MISSING' } })); } catch (e) {}
        return;
      }
      trackAd('task_submit', bid, br);
      fetch(cfg.rewardUrl, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          impid: bid.impid, cid: cid2, publisher: br.site.domain,
          watchedMs: 1000, durationMs: 1000,   // 任务无视频时长：1:1 比例通过 /s2s/reward 完播闸
          device_fp: fp2, ts: Date.now(), task: { answer: answer },
        }),
      }).then(function (r) { return r.json().catch(function () { return null; }); })
        .then(function (j) {
          var granted = !!(j && (j.granted === true || j.ok === true));
          slot._taskDone = granted;
          trackAd(granted ? 'task_complete' : 'task_fail', bid, br);
          try { if (f.contentWindow) f.contentWindow.postMessage({ alTaskDone: granted ? answer : -1 }, '*'); } catch (e) {}
          try {
            slot.el.dispatchEvent(new CustomEvent('al-task-granted', {
              detail: { impid: bid.impid, answer: answer, granted: granted, reason: (j && (j.reason || j.why)) || (granted ? 'GRANTED' : 'REJECTED') },
            }));
          } catch (e) {}
        })
        .catch(function () { trackAd('task_fail', bid, br); });
    }
    var clickHandler = function (e) {
      var href = (e && e.__href) || '';
      var tm = /^#al-task-(\d+)$/.exec(String(href || ''));
      if (tm) { completeTask(Number(tm[1])); return; }
      var target = href ? safeUrl(href, cfg.landingAllow) : landing;
      beacon(clickUrl);
      trackAd('ad_click', bid, br);
      var l = target || landing;
      if (l) openLanding(l, bid, br);
    };
    slot.clickHandler = clickHandler;
    var onMsg = function (ev) {
      var d = ev && ev.data;
      if (!d || d.__lkClick !== 1) return;
      try { if (ev.source && f.contentWindow && ev.source !== f.contentWindow) return; } catch (e) {}
      clickHandler({ __href: String(d.href || '') });
    };
    global.addEventListener('message', onMsg);
    slot._clickMsg = onMsg;

    if (cfg.mraid) slot.mraid = mraidBridge(f, slot, { bid: bid, br: br });
    f.addEventListener('load', function () {
      // 曝光：渲染完成再发；可见性(MRC 50%/1s)由 fireImpression 内部确认后回传 vw
      fireImpression(slot, bid, br);
      trackAd('ad_impression', bid, br);
      if (cfg.omid) startOmid(slot, f, bid, 'banner');
    });
  }

  // 视频渲染分发：插屏/开屏 = 自动播放；激励视频（声明式）= 先出"点击观看"海报。
  // 页面加载就自动播完整视频是用户体验灾难，也是各平台无效流量政策明令禁止的行为；
  // 激励视频必须等用户主动点击（该点击同时构成自动播放所需的用户手势）。
  function renderVideo(slot, bid, br, vast) {
    if (String((slot.spec && slot.spec.format) || '') === 'rewarded') { renderRewardedPoster(slot, bid, br, vast); return; }
    playVideoTracked(bid, br, vast, slot.el, { fit: 'cover' });
  }

  // 声明式激励位海报：点击 → 播放 → 完播结算。结算结果经 onReward 回调交还媒体
  // （声明式接入没有产品代码接管发奖；要自己接管请用指令式 showRewarded/createRewardedAd）。
  function renderRewardedPoster(slot, bid, br, vast) {
    var el = slot.el;
    el.innerHTML = '';
    // 互动型激励（bid.ext.rw_interactive）：文案必须说清「做什么、给什么」，
    // 不再一律写「看视频」—— 用户点开发现是转盘，预期落空就会直接关。
    var _ex = bid.ext || {};
    var _isInt = Number(_ex.rw_interactive) === 1;
    var box = doc.createElement('div');
    box.style.cssText = 'position:relative;width:100%;min-height:120px;background:#0f172a;border-radius:10px;overflow:hidden;' +
      'display:flex;flex-direction:column;align-items:center;justify-content:center;gap:8px;padding:14px;box-sizing:border-box;' +
      'color:#e2e8f0;font-family:inherit;text-align:center';
    var tip = doc.createElement('div');
    // 先说清楚要看多久：用户不知道长度就不敢点（这是激励视频最大的点击流失点）。
    // 时长取 VAST <Duration>（广告主素材真实时长）或 rw_duration_sec，取不到就说“一段视频”，不编数字。
    var rwSec = Math.round((durToMs(vast.duration) || 0) / 1000) || (Number(_ex.rw_duration_sec) || 0);
    tip.innerHTML = _isInt
      ? ('<div style="font-size:13px;font-weight:600">' +
        esc(_ex.rw_title || '玩一个小互动，解锁奖励') + '</div>' +
        '<div style="font-size:11px;color:#94a3b8;margin-top:4px">约 ' + rwSec + ' 秒 · ' +
        esc(_ex.rw_cta || '完成后领取') + ' · 完成后由服务端校验</div>')
      : ('<div style="font-size:13px;font-weight:600">' +
        (rwSec > 0 ? ('看约 ' + rwSec + ' 秒视频，领取奖励') : '看一段视频，领取奖励') + '</div>' +
        '<div style="font-size:11px;color:#94a3b8;margin-top:4px">看完由服务端校验后才发奖（防刷量）</div>');
    var btn = doc.createElement('button');
    btn.type = 'button';
    btn.textContent = _isInt ? '▶ 开始互动' : '▶ 观看激励视频';
    btn.style.cssText = 'border:0;border-radius:8px;padding:9px 18px;background:#8b5cf6;color:#fff;font-size:13px;cursor:pointer';
    box.appendChild(tip); box.appendChild(btn);
    el.appendChild(box);
    var started = false;
    function start() {
      if (started) return; started = true;
      btn.disabled = true; btn.textContent = '播放中…';
      // R8（2026-10-26）：移动端声明式激励也升级为全屏 overlay（竖版裁切+滚动锁定+44px 关闭钮），
      // 不再在 slot 卡片里内嵌小窗播放——小窗在竖屏下既看不清也点不到关闭。
      var playP = _isInt
        ? playInteractiveOverlay(slot, bid, br)
        : (isMobileViewport()
          ? playRewardedOverlay(slot, bid, br, vast)
          : playVideoTracked(bid, br, vast, el, { fit: 'cover' }));
      playP.then(function (w) {
        return settleReward(slot, bid, br, w);
      }).then(function (out) {
        btn.style.display = 'none';
        if (out && out.granted) {
          tip.innerHTML = '<div style="font-size:13px;font-weight:600;color:#34d399">奖励已发放</div>';
        } else if (out && (out.pending || out.reason === 'AWAIT_S2S')) {
          tip.innerHTML = '<div style="font-size:12px;color:#a78bfa">奖励发放中…稍后到账（如长时间未到账请联系开发者）</div>';
        } else {
          tip.innerHTML = '<div style="font-size:12px;color:#fbbf24">未发放奖励：' + esc((out && out.reason) || 'UNKNOWN') + '</div>' +
            '<div style="font-size:11px;color:#94a3b8;margin-top:4px">声明式接入需 configure({ rewardUrl }) 才会发奖（推荐服务端中继）</div>';
        }
      });
    }
    btn.addEventListener('click', start);
    slot.clickHandler = function (e) { e.preventDefault(); start(); };
  }

  // ───────── 视频播放（VAST 4.0 tracking + 观看证据）─────────
  // mount：声明式 = slot.el；指令式 = 全屏 overlay 舞台。
  // 返回观看证据 { completed, watchedMs, durationMs, rewardResult }，由调用方决定是否结算。
  function playVideoTracked(bid, br, vast, mount, opts) {
    opts = opts || {};
    return new Promise(function (resolve) {
      var durationMs = durToMs(vast.duration) || 0;
      var fired = {};
      function fire(ev) { if (fired[ev]) return; fired[ev] = 1; beaconAll(vast.tracking[ev] || []); }
      function done(w) {
        try { v.pause(); } catch (e) {}
        if (opts.onDone) { try { opts.onDone(); } catch (e) {} }
        resolve(w);
      }
      mount.innerHTML = '';
      var v = doc.createElement('video');
      v.setAttribute('playsinline', ''); v.setAttribute('webkit-playsinline', '');
      // 单元级视频设置（2026-10-30 roadmap③）：bid.ext.video_mute/video_autoplay 由媒体在
      // 广告单元上配置、SSP 随胜出响应透传；缺省与行业默认一致（静音 + 自动播放）。
      var vm_ = bid && bid.ext && bid.ext.video_mute != null ? Number(bid.ext.video_mute) : 1;
      var va_ = bid && bid.ext && bid.ext.video_autoplay != null ? Number(bid.ext.video_autoplay) : 1;
      v.muted = vm_ === 1; v.autoplay = va_ === 1;
      if (!v.autoplay) v.controls = true;   // 不自动播放就必须给控件，否则黑屏无进度
      v.style.cssText = 'width:100%;height:100%;object-fit:' + (opts.fit || 'contain') + ';display:block;background:#000';
      v.src = vast.media ? vast.media.url : '';
      mount.appendChild(v);
      // 进度条：告诉用户「看到哪了 / 还剩多久」——激励视频最怕“不知道还要多久”，
      // 只显示百分比时用户会在 80% 处反复确认是否能拿到奖。
      var badge = doc.createElement('div');
      badge.style.cssText = 'position:absolute;left:0;right:0;bottom:0;padding:6px 10px;z-index:2;' +
        'background:linear-gradient(transparent,rgba(0,0,0,.72));color:#e2e8f0;font-size:12px;text-align:center;pointer-events:none';
      badge.textContent = '广告播放中…';
      try { if (!mount.style.position) mount.style.position = 'relative'; } catch (e) {}
      mount.appendChild(badge);

      beaconAll(vast.impressions);
      // 平台曝光回传（此前视频位只发第三方 VAST 曝光，平台 /ssp/imp 从未触发 → 视频曝光漏计、viewable 不落库）
      beacon(BASE + '/ssp/imp?imp=' + encodeURIComponent(bid.impid) + '&pub=' + encodeURIComponent(br.site.domain) + '&vw=1');
      trackAd('ad_impression', bid, br);
      v.addEventListener('loadedmetadata', function () { if (v.duration) durationMs = v.duration * 1000; });
      v.addEventListener('timeupdate', function () {
        if (!durationMs) return;
        var r = v.currentTime / (durationMs / 1000);
        if (r >= 0.25) fire('firstQuartile');
        if (r >= 0.5) fire('midpoint');
        if (r >= 0.75) fire('thirdQuartile');
        var pct = Math.min(1, r);
        var left = Math.max(0, Math.ceil((durationMs / 1000) - v.currentTime));
        badge.textContent = pct >= 1 ? '已完成' : ('已观看 ' + Math.round(pct * 100) + '% · 还需 ' + left + ' 秒');
        if (opts.onProgress) { try { opts.onProgress(pct); } catch (e) {} }
      });
      v.addEventListener('play', function () { fire('start'); });
      v.addEventListener('ended', function () {
        fire('complete');
        done({ completed: true, watchedMs: Math.round(durationMs), durationMs: Math.round(durationMs), rewardResult: 'completed' });
      });
      v.addEventListener('error', function () {
        done({ completed: false, watchedMs: 0, durationMs: Math.round(durationMs), rewardResult: 'media_error' });
      });
      // 点击 → 落地页（与 renderBanner 同一套白名单 + 追踪透传）
      if (vast.clickThrough) {
        var l = safeUrl(vast.clickThrough, cfg.landingAllow);
        v.addEventListener('click', function () {
          beaconAll(vast.clickTracking);
          trackAd('ad_click', bid, br);
          if (l) openLanding(l, bid, br);
        });
      }
      if (cfg.omid) startOmid(null, v, bid, 'video');
      // 自动播放被拦（无用户手势/省电模式/旧 WebView）时必须给可点的播放入口：
      // 只写一句「等用户点播放条」而没有播放按钮，结果是黑屏 + 无进度 + 永远拿不到奖励
      // （实测后台标签页/WebView 下全部卡在 0 秒）。
      function showPlayGate() {
        if (fired.__gate) return; fired.__gate = 1;
        var g = doc.createElement('button');
        g.type = 'button';
        g.textContent = '▶ 点击播放';
        g.setAttribute('aria-label', '点击播放广告');
        g.style.cssText = 'position:absolute;left:50%;top:50%;transform:translate(-50%,-50%);z-index:3;' +
          'border:0;border-radius:10px;padding:12px 22px;background:rgba(139,92,246,.96);color:#fff;' +
          'font-size:15px;font-weight:600;cursor:pointer;box-shadow:0 8px 24px rgba(0,0,0,.35)';
        try { if (!mount.style.position) mount.style.position = 'relative'; } catch (e) {}
        mount.appendChild(g);
        g.addEventListener('click', function () {
          try { g.parentNode.removeChild(g); } catch (e) {}
          var p2 = v.play();
          // 仍然播不动：退到原生控件，让用户至少能自己点播放（可观测、可完成，不是黑屏）
          if (p2 && p2.catch) p2.catch(function () { v.controls = true; });
        });
      }
      var _play = v.play();
      if (_play && _play.catch) _play.catch(showPlayGate);
      // 兜底：部分 WebView 的 play() 既不 resolve 也不 reject，视频就停在第 0 秒
      setTimeout(function () { try { if (v.paused && v.currentTime === 0) showPlayGate(); } catch (e) {} }, 1200);
    });
  }

  // OMID：可见曝光是"买方信不信你的数"的分水岭——渲染即计数没有意义
  function startOmid(slot, el, bid, kind) {
    try {
      var impid = bid.impid;
      var scriptUrl = BASE + '/omid-session.js';
      var s = doc.createElement('script');
      s.src = scriptUrl;
      s.async = true;
      // 通过 window.__OMID__ 注入会话上下文（真实生产应改为官方 omsdk）
      global.__OMID__ = { impid: impid, cid: (bid.ext && bid.ext.cid) || bid.cid || 0, base: BASE, el: el, kind: kind };
      s.onload = function () { delete global.__OMID__; };
      doc.head.appendChild(s);
    } catch (e) {}
  }

  // ───────── 激励结算：客户端只上报证据，发奖由服务端裁决 ─────────
  // 两步（与原生 SDK 及 S2S_ENFORCE=1 口径一致）：
  //   ① POST /ssp/reward 带 rw 一次性令牌 + 真实观看时长 —— 客户端"声称看完"，只登记信号
  //   ② 媒体自己的服务端（configure({ rewardUrl })）持 api_key 做 HMAC-SHA256，
  //      回调平台 /s2s/reward —— 唯一发奖权威；SDK 只把裁决结果透传给产品代码
  // 纪律：浏览器里的一切都可伪造，SDK【绝不】自行判定 granted；
  //       未配置 rewardUrl 时返回 granted:false + REWARD_URL_MISSING，不会假装成功。
  async function settleReward(slot, bid, br, watch) {
    var ext = bid.ext || {};
    var rw = ext.rw || null;
    var fp = (rw && rw.fp) || cfg.deviceFp || '';
    var cid = (ext.cid || bid.cid || 0);
    var out = {
      ok: false, granted: false,
      impid: bid.impid || '', cid: cid,
      rewardResult: (watch && watch.rewardResult) || '',
    };
    if (!watch || !watch.completed) { out.reason = 'ABANDONED'; return finishReward(out); }
    var evidence = {
      impid: bid.impid, cid: cid, publisher: br.site.domain,
      watchedMs: watch.watchedMs, durationMs: watch.durationMs,
      device_fp: fp, ts: Date.now(),
    };
    // ① 客户端信号（带令牌；登记不结算。S2S_ENFORCE=1 时服务端返回 pending:'await_s2s'）
    var j1 = null;
    try {
      j1 = await (await fetch(BASE + '/ssp/reward', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          impid: evidence.impid, cid: evidence.cid, publisher: evidence.publisher, rw: rw,
          watchedMs: evidence.watchedMs, durationMs: evidence.durationMs, device_fp: evidence.device_fp,
        }),
      })).json();
    } catch (e) { j1 = { ok: false, why: 'CLIENT_SIGNAL_UNREACHABLE' }; }
    out.clientSignal = j1;
    if (!j1 || !j1.ok) { out.reason = (j1 && j1.why) || 'CLIENT_SIGNAL_FAILED'; return finishReward(out); }

    // ②a 演示/联调：平台代签（内部把两步都走完）。apiKey 暴露在浏览器，仅限联调
    if (cfg.rewardDemo && cfg.rewardDemo.apiKey) {
      try {
        var rd = await (await fetch(BASE + '/api/reward/demo-complete', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'X-Api-Key': cfg.rewardDemo.apiKey },
          body: JSON.stringify({
            publisher: evidence.publisher, imp_id: evidence.impid, cid: evidence.cid, rw: rw,
            watched_ms: evidence.watchedMs, duration_ms: evidence.durationMs, device_fp: evidence.device_fp,
          }),
        })).json();
        out.serverVerdict = rd;
        out.granted = !!(rd && (rd.granted === true || rd.ok === true));
        if (!out.granted) {
          if (rd && (rd.pending === 'await_s2s' || rd.verdict === 'await_s2s')) { out.reason = 'AWAIT_S2S'; out.pending = true; }
          else out.reason = (rd && (rd.why || rd.error)) || 'DEMO_SETTLE_REJECTED';
        }
        // 平台积分闭环（可选）：配了 subjectHash 就把"看完得积分"一并发了
        if (out.granted && cfg.rewardDemo.subjectHash) {
          try {
            out.credits = await (await fetch(BASE + '/api/reward/grant', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json', 'X-Api-Key': cfg.rewardDemo.apiKey },
              body: JSON.stringify({ publisher: evidence.publisher, subject_hash: cfg.rewardDemo.subjectHash, imp_id: evidence.impid }),
            })).json();
          } catch (e) {}
        }
      } catch (e) { out.reason = 'DEMO_SETTLE_FAILED'; }
      return finishReward(out);
    }

    // ②b 生产：媒体服务端 S2S 中继（唯一权威）
    if (!cfg.rewardUrl) { out.reason = 'REWARD_URL_MISSING'; return finishReward(out); }
    try {
      var r = await fetch(cfg.rewardUrl, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          impid: evidence.impid, cid: evidence.cid, publisher: evidence.publisher, rw: rw,
          watchedMs: evidence.watchedMs, durationMs: evidence.durationMs,
          device_fp: evidence.device_fp, ts: evidence.ts,
        }),
      });
      var j = await r.json().catch(function () { return null; });
      out.serverVerdict = j;
      out.granted = !!(j && (j.granted === true || j.ok === true));
      // 中继响应的透传字段（2026-10-31 修复）：媒体的发奖中继常在响应里带回业务结果
      // （如 t2i 的 credits 余额）。此前只有演示代签路径回传 credits，生产 S2S 路径丢弃
      // ——页面拿到 r.credits === undefined，奖励服务端已入账但 UI 不刷新（实测 image-tool
      // 看视频 +1 显示不更新的根因；服务端 reward_log/t2i_reward 均已正常入账）。
      if (j && j.credits != null) out.credits = j.credits;
      if (j && j.credited != null) out.credited = j.credited;
      if (!out.granted) {
        if (j && (j.pending === 'await_s2s' || j.verdict === 'await_s2s' || j.pending === true)) { out.reason = 'AWAIT_S2S'; out.pending = true; }
        else out.reason = (j && (j.reason || j.why)) || ('HTTP_' + r.status);
      }
    } catch (e) { out.reason = 'REWARD_URL_UNREACHABLE'; }
    return finishReward(out);
  }
  function finishReward(out) {
    out.ok = !!out.granted;
    try { if (typeof 平台.onReward === 'function') 平台.onReward(out); } catch (e) {}
    return out;
  }

  function collapse(slot, reason) {
    var el = slot.el;
    if (slot.spec && slot.spec.collapse !== false) { el.style.display = 'none'; slot._collapsed = true; }
    if (slot.spec && slot.spec.keepContent !== true) el.innerHTML = '';
    slot.lastError = reason;
    log('collapse', slot.id, reason);
  }
  // 回填时必须恢复显示：collapse 只是「本次没填充」的临时状态。
  // 之前只设 display:none 不恢复，一旦某次 no_fill/频控，后续即使竞价成功也永远看不见
  // （实测星盘版位 lastBid/impid 都有值、容器仍不可见，本轮 14 次胜出全部如此）。
  function reveal(slot) {
    if (!slot || !slot._collapsed) return;
    slot._collapsed = false;
    try { slot.el.style.display = ''; } catch (e) {}
  }

  // 单次竞价（含重试）：声明式 fill 与指令式 showRewarded 共用同一出口。
  // 返回 bid 或 null；null 时 slot.lastError 已置（no_fill / network_error）。
  async function fetchBid(br, slot) {
    for (var attempt = 0; attempt <= cfg.retries; attempt++) {
      try {
        var r = await fetchWithTimeout(BASE + '/ssp/bid', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(br),
          credentials: 'omit',
          keepalive: false,
        }, cfg.timeoutMs);
        var resp = await r.json();
        var seat = resp.seatbid && resp.seatbid[0];
        var bid = seat && seat.bid && seat.bid[0];
        if (!bid) {
          if (slot) {
            slot.lastError = 'no_fill';
            slot.lastNbr = resp && resp.nbr;
            slot.lastExt = (resp && resp.ext) || null;
          }
          // 空拍不是错误，但对集成方是“黑盒”：把 nbr / 平台原因码写进事件流，自检页可直接看到
          try {
            trackEnqueue('sdk_no_fill', {
              ad_unit: (slot && slot.spec && slot.spec.adUnit) || '',
              nbr: (resp && resp.nbr) || 0,
              code: (resp && resp.ext && resp.ext.code) || '',
              note: (resp && (resp.note || (resp.ext && resp.ext.hint))) || '',
            });
          } catch (e) {}
          return null;
        }
        return bid;
      } catch (e) {
        if (slot) slot.attempt = attempt;
        log('bid attempt ' + attempt + ' failed', e.message);
        if (attempt < cfg.retries) await new Promise(function (res) { setTimeout(res, backoff(attempt)); });
      }
    }
    if (slot) slot.lastError = 'network_error';
    return null;
  }

  // ───────── 单次填充（含重试） ─────────
  async function fill(slot) {
    var c = await consent();
    try { tq.purposes = (c && c.purposes) || {}; } catch (e) {}   // 事件采集与竞价共用同一份同意结论
    var br = buildRequest(slot, c);
    slot.lastRequest = br;
    var bid = await fetchBid(br, slot);
    if (!bid) {
      collapse(slot, slot.lastError || 'no_fill');
      // 全部重试失败才上报（失败率是可观测性的一部分，不能静默）；no_fill 不是错误，不上报
      if (slot.lastError === 'network_error') {
        try { beacon(BASE + '/sdk/error?slot=' + encodeURIComponent(slot.id) + '&pub=' + encodeURIComponent(location.host)); } catch (e) {}
      }
      return;
    }
    // 频控：命中上限则本次不投放（collapse 而非报错），并停止该位的后续请求
    var ex = bid.ext || {};
    var cap = Number(ex.freq_cap || 0) || (slot.spec && slot.spec.freqCap) || 0;
    var winH = Number(ex.freq_window_hours || 0) || 24;
    if (freqHit(slot, cap, winH)) { collapse(slot, 'freq_capped'); return; }
    slot.lastBid = bid;
    slot.impid = bid.impid || '';
    slot.cid = (bid.ext && bid.ext.cid) || bid.cid || '';
    // 暴露当前 impid 给宿主页：落地页既展示广告又回传自己的转化时，用 平台.getImps() 取 impid 归因
    try { if (typeof 平台.onImpression === 'function') 平台.onImpression(slot.impid, slot.id); } catch (e) {}
    freqBump(slot, winH);
    // 自动刷新：仅 banner / MREC，间隔由服务端下发（0=不刷新）
    var ri = Number(ex.refresh_interval || 0) || (slot.spec && slot.spec.refreshInterval) || 0;
    if (ri > 0 && isRefreshable(slot)) setTimeout(function () { fill(slot); }, ri * 1000);
    var vast = null;
    var adm = String(bid.adm || '');
    // 文案层按交互阶段主动不下发（deep_work / frustrated）：服务端已选出赢家但 adm 为空。
    // 此时必须折叠广告位，而不是往页面里塞一个空盒子 —— 空盒子会被开发者当成渲染 bug 上报。
    // push 形态本来就带空 adm（载荷在 ext.push 里），不能按空处理。
    if (!adm && !((bid.ext && bid.ext.adm_type) === 'push' && bid.ext.push)) {
      collapse(slot, (bid.ext && bid.ext.moment_blocked) || 'empty_adm');
      return;
    }
    reveal(slot);   // 有素材就要可见：先把 collapse 留下的 display:none 恢复
    // 服务端返回 VAST XML（视频）或 HTML/native JSON
    if (adm.indexOf('<VAST') === 0 || adm.indexOf('<?xml') === 0) vast = parseVast(adm);
    try {
      if (vast && vast.media) renderVideo(slot, bid, br, vast);
      else if ((bid.ext && bid.ext.adm_type) === 'native_json') renderNative(slot, bid, br);
      else renderBanner(slot, bid, br);
    } catch (e) {
      log('render failed', e.message);
      collapse(slot, 'render_error');
    }
  }

  function renderNative(slot, bid, br) {
    var n = {};
    try { n = JSON.parse(bid.adm || '{}'); } catch (e) {}
    var el = slot.el;
    el.innerHTML = '';
    var wrap = doc.createElement('div');
    wrap.style.cssText = 'font-family:inherit;display:flex;gap:8px;padding:8px;align-items:center';
    var img = doc.createElement('img');
    img.src = n.icon || n.image || ''; img.style.cssText = 'width:48px;height:48px;border-radius:8px';
    var box = doc.createElement('div');
    box.innerHTML = '<div style="font-weight:600;font-size:14px">' + esc(n.title || '') + '</div>' +
      '<div style="font-size:12px;color:#666">' + esc(n.body || '') + '</div>';
    var cta = doc.createElement('a');
    cta.textContent = n.cta || '了解详情';
    cta.style.cssText = 'margin-left:auto;background:#8b5cf6;color:#fff;padding:6px 12px;border-radius:6px;font-size:12px;text-decoration:none';
    var clickUrl = BASE + '/ssp/click?cid=' + encodeURIComponent((bid.ext && bid.ext.cid) || bid.cid || 0) +
      '&imp=' + encodeURIComponent(bid.impid) + '&pub=' + encodeURIComponent(br.site.domain);
    cta.href = 'javascript:void(0)';
    cta.onclick = function (e) {
      e.preventDefault(); beacon(clickUrl);
      trackAd('ad_click', bid, br);
      var l = safeUrl(n.clickUrl || n.landingUrl || '', cfg.landingAllow);
      if (l) openLanding(l, bid, br);
    };
    wrap.appendChild(img); wrap.appendChild(box); wrap.appendChild(cta);
    el.appendChild(wrap);
    beaconAll(n.impTrackers || []);
    fireImpression(slot, bid, br);
    trackAd('ad_impression', bid, br);
  }

  // ───────── Slot 管理 ─────────
  var slots = {};
  function defineSlot(id, spec) {
    var el = typeof id === 'string' ? doc.getElementById(id) : id;
    if (!el) { log('slot not found', id); return null; }
    if (!el.id) el.id = rid('slot');
    var s = slots[el.id] = slots[el.id] || { id: el.id, el: el, spec: spec || {} };
    s.spec = Object.assign({}, s.spec, spec || {});
    // 占位预留：避免广告回填导致布局跳动（CLS），媒体体验指标
    if (!el.style.minHeight && s.spec.h) el.style.minHeight = s.spec.h + 'px';
    return s;
  }
  // ④ 频控 / 刷新：服务端只下发策略(freq_cap / freq_window_hours / refresh_interval)，
  // 计数与定时器由 SDK 本地执行——服务端无法稳定识别"同一用户"，替客户端计数不可靠。
  function freqKey(unitId, winH) {
    var bucket = Math.floor(Date.now() / (Math.max(1, winH || 24) * 3600 * 1000));
    return 'lkfreq:' + (unitId || 'default') + ':' + bucket;
  }
  function freqHit(slot, cap, winH) {
    if (!cap || cap <= 0) return false;
    try { return (parseInt(localStorage.getItem(freqKey(slot.spec && slot.spec.adUnit, winH)) || '0', 10) || 0) >= cap; }
    catch (e) { return false; }
  }
  function freqBump(slot, winH) {
    try {
      var k = freqKey(slot.spec && slot.spec.adUnit, winH);
      localStorage.setItem(k, String((parseInt(localStorage.getItem(k) || '0', 10) || 0) + 1));
    } catch (e) {}
  }
  function isRefreshable(slot) {
    var f = String((slot.spec && slot.spec.format) || 'banner');
    return f === 'banner' || f === 'mrec';   // 全屏类不允许自动刷新（用户体验与政策红线）
  }
  function refresh(ids) {
    var list = ids ? [].concat(ids) : Object.keys(slots);
    list.forEach(function (id) {
      var s = slots[id];
      // 指令式临时位（不在 DOM 里、只服务一次 show）不参与全量刷新
      if (s && !(s.spec && s.spec.imperative)) fill(s);
    });
  }
  function destroy(id) {
    var s = slots[id];
    if (s) { s.el.innerHTML = ''; delete slots[id]; }
  }

  // 自动扫描：兼容 v1 的 data-* 写法
  function autoScan() {
    var nodes = doc.querySelectorAll('.ad-slot,[data-ad-slot]');
    for (var i = 0; i < nodes.length; i++) {
      var el = nodes[i];
      if (!el.id) el.id = rid('slot');
      var d = el.dataset || {};
      defineSlot(el, {
        // 底价默认 0：让新接入先看到填充，再按品类逐步提价（P1-4）。
        // 以前默认 1.0 元/千次，新站点没有匹配需求 → 直接 0 填充，媒体以为“接错了”。
        floor: parseFloat(d.floor || '0') || 0,
        cat: d.cat || '', geo: d.geo || '',
        kw: (d.kw || '').split(',').filter(Boolean),
        format: d.format || d.adType || 'banner',
        w: parseInt(d.w || '0', 10), h: parseInt(d.h || '0', 10),
        // 广告单元 ID：由「开发者后台 · 广告单元」创建后生成，报表按此维度拆解
        // 用法：<div class="ad-slot" data-ad-unit="au_xxxxxxxx" ...>
        adUnit: d.adUnit || '',
        // 频控/刷新也可在页面直接声明（服务端下发的优先级更高，二者取其一生效）
        freqCap: parseInt(d.freqCap || '0', 10) || 0,
        refreshInterval: parseInt(d.refreshInterval || '0', 10) || 0,
      });
    }
    refresh();
  }

  // ───────── 指令式激励广告（Imperative Rewarded，对标 AppLovin MAX）─────────
  // createRewardedAd（建广告对象）→ load（预载竞价）→ show（用户点击后弹全屏视频）
  // → 完播 → 服务端裁决 → Promise 透传 { granted, reason, impid, ... }。
  // 声明式 div 保留给"不想写 JS"的接入方；产品级接入（看完解锁）请用这一组。
  function rewardedSpec(spec) {
    spec = spec || {};
    return {
      format: 'rewarded',
      floor: Number(spec.floor || 0) || 0,
      cat: spec.cat || '', geo: spec.geo || '',
      kw: spec.kw || [],
      adUnit: spec.adUnit || '',
      w: 0, h: 0,
      freqCap: 0, refreshInterval: 0,
      placement: spec.placement || '',      // 产品侧埋点位置，随竞价上报（如 unlock_deep_parse）
      aiSignals: spec.aiSignals || null,    // 端侧 AI 交互信号（数值/枚举，服务端做时刻判定）
      collapse: false,                      // 指令式不占 DOM 位，不塌陷
      keepContent: true,
      imperative: true,                     // 标记：refresh() 全量刷新时跳过
    };
  }
  function detachEl() {
    var el = doc.createElement('div');
    el.style.cssText = 'position:fixed;left:-9999px;top:0;width:1px;height:1px;overflow:hidden';
    return el;
  }

  // 全屏激励视频 overlay：用户已点击（有手势），muted 自动播放合规；
  // 关闭按钮 = 主动放弃（rewardResult:'abandoned'，服务端同样不会发奖）。
  // R8（2026-10-26）竖屏适配：竖屏把舞台改为 3:4 竖版裁切（视频 cover 填充），横屏 16:9；
  // 播放期间锁定背景滚动；关闭按钮 44px 触区；orientationchange/resize 时按当前方向重排。
  function playRewardedOverlay(slot, bid, br, vast) {
    return new Promise(function (resolve) {
      var root = doc.createElement('div');
      root.setAttribute('data-lk-rw', '1');
      root.style.cssText = 'position:fixed;inset:0;z-index:2147483647;background:rgba(2,6,17,.94);display:flex;' +
        'flex-direction:column;align-items:center;justify-content:center;font-family:inherit;padding:16px;box-sizing:border-box';
      var bar = doc.createElement('div');
      bar.style.cssText = 'position:absolute;top:0;left:0;right:0;display:flex;align-items:center;justify-content:space-between;' +
        'padding:10px 14px;color:#94a3b8;font-size:12px';
      var tag = doc.createElement('span');
      tag.textContent = '广告 · 看完即可获得奖励';
      var closeBtn = doc.createElement('button');
      closeBtn.type = 'button';
      closeBtn.textContent = '✕';
      closeBtn.setAttribute('aria-label', '关闭');
      // 44×44：Apple HIG 最小触区；手机上误触率显著低于 32px
      closeBtn.style.cssText = 'border:0;background:rgba(148,163,184,.16);color:#e2e8f0;border-radius:10px;' +
        'width:44px;height:44px;font-size:16px;cursor:pointer';
      bar.appendChild(tag); bar.appendChild(closeBtn);
      var stage = doc.createElement('div');
      stage.style.cssText = 'width:100%;max-width:720px;aspect-ratio:16/9;background:#000;border-radius:12px;overflow:hidden;position:relative';
      var hint = doc.createElement('div');
      hint.style.cssText = 'margin-top:10px;color:#94a3b8;font-size:12px;text-align:center';
      hint.textContent = '播放完成后由服务端校验发奖；中途关闭不会发放';
      // 2026-11-04 素材完整性走查：纯视频激励此前只有关闭按钮——看得见推什么、点不出链接。
      // 常驻 CTA 条（品牌名来自 VAST AdTitle）：点击 → VAST ClickThrough（=平台 /ssp/click，
      // GET 记账 + 302 到素材/计划落地页）；无 ClickThrough 时本地拼同款 URL 兜底，链路不空转。
      var brandName = (vast && vast.adTitle) ? String(vast.adTitle).trim() : '';
      var ctaRow = doc.createElement('div');
      ctaRow.style.cssText = 'margin-top:12px;display:flex;align-items:center;gap:10px;width:100%;max-width:720px';
      var ctaBtn = doc.createElement('button');
      ctaBtn.type = 'button';
      ctaBtn.textContent = (brandName ? brandName + ' · ' : '') + '了解详情 →';
      ctaBtn.style.cssText = 'flex:1;border:0;background:linear-gradient(92deg,#6366f1,#a78bfa);color:#0b0918;' +
        'font-weight:800;font-size:15px;padding:13px 18px;border-radius:12px;cursor:pointer;font-family:inherit';
      ctaBtn.addEventListener('click', function () {
        var target = (vast && vast.clickThrough && /^https?:\/\//i.test(vast.clickThrough)) ? vast.clickThrough : '';
        if (!target) {
          target = BASE + '/ssp/click?cid=' + encodeURIComponent((bid.ext && bid.ext.cid) || bid.cid || 0) +
            '&imp=' + encodeURIComponent(bid.impid) + '&pub=' + encodeURIComponent((br && br.site && br.site.domain) || '');
        }
        var w = null;
        try { w = global.open(target, '_blank', 'noopener'); } catch (e) { w = null; }
        if (!w) { try { global.location.assign(target); } catch (e2) {} }
      });
      ctaRow.appendChild(ctaBtn);
      root.appendChild(bar); root.appendChild(stage); root.appendChild(ctaRow); root.appendChild(hint);
      doc.body.appendChild(root);
      // 方向感知：竖屏 3:4（视频 cover 填充、避免小窗+大片留白），横屏 16:9
      function layoutForOrientation() {
        var s = screenSize();
        var portrait = s.h > s.w;
        stage.style.aspectRatio = portrait ? '3/4' : '16/9';
        stage.style.maxWidth = portrait ? '480px' : '720px';
      }
      layoutForOrientation();
      var _onOrient = function () { layoutForOrientation(); };
      global.addEventListener('orientationchange', _onOrient);
      global.addEventListener('resize', _onOrient);
      // 背景滚动锁定（激励播放期间页面不应跟着滚）
      var _prevOverflow = '';
      try { _prevOverflow = doc.body.style.overflow || ''; doc.body.style.overflow = 'hidden'; } catch (e) {}
      var closed = false;
      function finish(w) {
        if (closed) return; closed = true;
        global.removeEventListener('orientationchange', _onOrient);
        global.removeEventListener('resize', _onOrient);
        try { doc.body.style.overflow = _prevOverflow; } catch (e) {}
        try { doc.body.removeChild(root); } catch (e) {}
        resolve(w);
      }
      closeBtn.addEventListener('click', function () {
        finish({ completed: false, watchedMs: 0, durationMs: 0, rewardResult: 'abandoned' });
      });
      playVideoTracked(bid, br, vast, stage, {
        fit: 'cover',
        onProgress: function (r) { hint.textContent = '已观看 ' + Math.round(r * 100) + '%'; },
      }).then(finish);
    });
  }

  // ───────── 互动激励 overlay（2026-10-31）─────────
  // adm 是一段自包含 HTML（大转盘 / 知识接龙），由广告主素材直接生成：转到的每一项、
  // 答对的每一题都是该产品真实能做的事，结束时给真实 CTA 与落地页。
  // 隔离：sandbox=allow-scripts（不给 same-origin），素材碰不到页面 DOM / cookie / localStorage。
  // 完成仍需服务端裁决：__rwDone 只是“用户做完了”的信号，奖励走 settleReward → /ssp/reward。
  function playInteractiveOverlay(slot, bid, br) {
    return new Promise(function (resolve) {
      var ex = bid.ext || {};
      var durMs = (Number(ex.rw_duration_sec) || 0) * 1000;
      var root = doc.createElement('div');
      root.setAttribute('data-lk-rw', '1');
      root.style.cssText = 'position:fixed;inset:0;z-index:2147483647;background:rgba(2,6,17,.94);display:flex;' +
        'flex-direction:column;align-items:center;justify-content:center;font-family:inherit;padding:16px;box-sizing:border-box';
      var bar = doc.createElement('div');
      bar.style.cssText = 'position:absolute;top:0;left:0;right:0;display:flex;align-items:center;justify-content:space-between;' +
        'padding:10px 14px;color:#94a3b8;font-size:12px';
      var _hasVid = !!ex.rw_video;   // 互动素材带广告主成片时，先播片再进互动
      var tag = doc.createElement('span');
      tag.textContent = _hasVid ? '广告 · 看完再答一题即可解锁' : '广告 · 完成互动即可解锁';
      var closeBtn = doc.createElement('button');
      closeBtn.type = 'button';
      closeBtn.textContent = '✕';
      closeBtn.setAttribute('aria-label', '关闭');
      closeBtn.style.cssText = 'border:0;background:rgba(148,163,184,.16);color:#e2e8f0;border-radius:10px;' +
        'width:44px;height:44px;font-size:16px;cursor:pointer';
      bar.appendChild(tag); bar.appendChild(closeBtn);
      var stage = doc.createElement('div');
      // 有真片时给更高的容器：竖屏 9:16 片子在 460×620 里只能缩成窄条，字看不清。
      stage.style.cssText = 'width:100%;max-width:' + (_hasVid ? '520px' : '460px') + ';' +
        'height:' + (_hasVid ? 'min(88vh,820px)' : 'min(78vh,620px)') + ';background:#0b1020;' +
        'border-radius:14px;overflow:hidden;position:relative';
      var frame = doc.createElement('iframe');
      frame.setAttribute('sandbox', 'allow-scripts allow-forms allow-popups');
      // 沙箱 iframe 默认没有自动播放权限：成片会停在第一帧，用户以为卡住。
      // 这里显式授权（仅 autoplay/fullscreen，不给 same-origin），片子里仍是静音自动起播。
      frame.setAttribute('allow', 'autoplay; fullscreen');
      frame.setAttribute('referrerpolicy', 'no-referrer');
      frame.setAttribute('title', String(ex.rw_title || '互动广告'));
      frame.style.cssText = 'width:100%;height:100%;border:0;display:block;background:#0b1020';
      frame.srcdoc = String(bid.adm || '');
      stage.appendChild(frame);
      var hint = doc.createElement('div');
      hint.style.cssText = 'margin-top:10px;color:#94a3b8;font-size:12px;text-align:center';
      hint.textContent = '按提示完成互动后解锁；中途关闭不会发放';
      root.appendChild(bar); root.appendChild(stage); root.appendChild(hint);
      doc.body.appendChild(root);
      var _prevOverflow = '';
      try { _prevOverflow = doc.body.style.overflow || ''; doc.body.style.overflow = 'hidden'; } catch (e) {}
      var closed = false;
      function finish(w) {
        if (closed) return; closed = true;
        try { doc.body.style.overflow = _prevOverflow; } catch (e) {}
        try { doc.body.removeChild(root); } catch (e) {}
        global.removeEventListener('message', onMsg);
        resolve(w);
      }
      closeBtn.addEventListener('click', function () {
        finish({ completed: false, watchedMs: 0, durationMs: durMs, rewardResult: 'abandoned' });
      });
      function onMsg(ev) {
        if (!ev || !ev.data) return;
        try { if (frame.contentWindow && ev.source !== frame.contentWindow) return; } catch (e) {}
        var d = ev.data;
        if (d.__lkClick === 1) {
          var href = String(d.href || '');
          if (!/^https?:\/\//i.test(href)) href = String(ex.rw_landing || '');
          var l = safeUrl(href, cfg.landingAllow);
          if (l) { beacon(BASE + '/ssp/click?imp=' + encodeURIComponent(bid.impid) + '&pub=' + encodeURIComponent(br.site.domain)); trackAd('ad_click', bid, br); openLanding(l, bid, br); }
          return;
        }
        if (d.__rwDone === 1) {
          // 互动时长由用户实际耗时给出，但不宣小于素材声明值（防抖/后台挂起导致偏小）
          var usedMs = Number(d.ms) || 0;
          var evMs = Math.max(durMs, usedMs || 0);
          finish({ completed: true, watchedMs: evMs, durationMs: durMs || evMs, rewardResult: 'interactive_completed', kind: String(ex.rw_kind || '') });
        }
      }
      global.addEventListener('message', onMsg);
      frame.addEventListener('load', function () {
        // 曝光口径与视频位一致：渲染即曝光（可见性由 fireImpression 的 MRC 判定另计）
        beacon(BASE + '/ssp/imp?imp=' + encodeURIComponent(bid.impid) + '&pub=' + encodeURIComponent(br.site.domain) + '&vw=1');
        trackAd('ad_impression', bid, br);
      });
      if (isMobileViewport()) stage.style.height = 'min(82vh,680px)';
    });
  }

  function createRewardedAd(spec) {
    var s = rewardedSpec(spec);
    var h = { _slot: null, _bid: null, _br: null, _freq: null, _load: null, _shown: false };
    h.load = function () {
      if (h._load) return h._load;
      h._load = (async function () {
        var slot = defineSlot(detachEl(), s);
        var c = await consent();
        try { tq.purposes = (c && c.purposes) || {}; } catch (e) {}
        var br = buildRequest(slot, c);
        var bid = await fetchBid(br, slot);
        if (!bid) { h._load = null; return false; }
        var ex = bid.ext || {};
        var cap = Number(ex.freq_cap || 0) || 0;
        var winH = Number(ex.freq_window_hours || 0) || 24;
        if (freqHit(slot, cap, winH)) { slot.lastError = 'freq_capped'; h._load = null; return false; }
        h._slot = slot; h._bid = bid; h._br = br; h._freq = { cap: cap, winH: winH };
        h._load = null;
        return true;
      })().catch(function (e) { h._load = null; log('createRewardedAd load failed', e && e.message); return false; });
      return h._load;
    };
    h.isReady = function () { return !!h._bid; };
    // 空拍/频控默认可见提示（2026-11-03 真实运营轮）：此前 SDK 把失败原因返回给页面，
    // 但多数页面不消费 —— 用户点「看广告解锁」后界面毫无反应，会反复点击（星签/美图实测）。
    // SDK 级默认 toast 一次性兜底所有页面；页面想自己接管时传 { silentNoFillHint: true }。
    var hintOf = function (reason) {
      if (reason === 'freq_capped') return '今天已看过太多次，稍后再来解锁～';
      if (reason === 'network_error') return '网络不太顺畅，稍后再试～';
      return '广告暂时没有库存，稍后再试～';
    };
    h.show = async function () {
      if (h._shown) return { ok: false, granted: false, reason: 'ALREADY_SHOWN', impid: (h._bid && h._bid.impid) || '' };
      if (!h._bid) {
        var ready = await h.load();
        if (!ready) {
          var _rs = (h._slot && h._slot.lastError) || 'no_fill';
          if (!(h._spec && h._spec.silentNoFillHint)) sdkHint(hintOf(_rs));
          h.destroy(); return { ok: false, granted: false, reason: _rs, impid: '' };
        }
      }
      h._shown = true;
      if (h._freq && h._freq.cap > 0) freqBump(h._slot, h._freq.winH);
      var adm = String((h._bid && h._bid.adm) || '');
      // 互动型激励：adm 是 HTML（大转盘 / 知识接龙），没有 VAST 也没有视频源，
      // 此前会直接落到 NO_VAST_MEDIA 报错 → 用户点“解锁”什么都没发生。
      if (Number((h._bid.ext || {}).rw_interactive) === 1 && adm.indexOf('<') >= 0) {
        var w0 = await playInteractiveOverlay(h._slot, h._bid, h._br);
        var out0 = await settleReward(h._slot, h._bid, h._br, w0);
        h.destroy();
        return out0;
      }
      var vast = (adm.indexOf('<VAST') === 0 || adm.indexOf('<?xml') === 0) ? parseVast(adm) : null;
      if (!vast || !vast.media) {
        var cid0 = (h._bid.ext && h._bid.ext.cid) || h._bid.cid || 0;
        var imp0 = h._bid.impid || '';
        if (!(h._spec && h._spec.silentNoFillHint)) sdkHint('广告素材还没有准备好，稍后再试～');
        h.destroy();
        return { ok: false, granted: false, reason: 'NO_VAST_MEDIA', impid: imp0, cid: cid0 };
      }
      var watch = await playRewardedOverlay(h._slot, h._bid, h._br, vast);
      var out = await settleReward(h._slot, h._bid, h._br, watch);
      h.destroy();
      return out;
    };
    h.destroy = function () {
      try { if (h._slot) destroy(h._slot.id); } catch (e) {}
      h._bid = null; h._br = null;
    };
    return h;
  }

  // 一步式：不预载，点击即竞价即播（适合低频入口；高频入口建议 createRewardedAd 预载）
  function showRewarded(spec) {
    return createRewardedAd(spec).show();
  }

  var 平台 = {
    version: VERSION,
    configure: function (o) { Object.assign(cfg, o || {}); if (cfg.endpoint) BASE = cfg.endpoint.replace(/\/+$/, ''); return 平台; },
    defineSlot: defineSlot,
    refresh: refresh,
    destroy: destroy,
    // ── 指令式激励广告（对标 AppLovin MAX 的 load/show 分离）──
    createRewardedAd: createRewardedAd,
    showRewarded: showRewarded,
    settleReward: settleReward,   // 自建播放器的媒体：自己播 VAST，结算仍走平台链路
    onReward: null,
    onImpression: null,
    getImps: function () {
      var out = [];
      Object.keys(slots).forEach(function (k) { out.push({ slot: k, impid: slots[k].impid || '', cid: slots[k].cid || '' }); });
      return out;
    },
    skan: skan,
    consent: consent,
    attStatus: attStatus,
    // ── 行为事件采集（对标 MAX user journey → /api/sdk/collect）──
    // 需 configure({ apiKey: 'pk_xxx' }) 或脚本标签 ?api_key=pk_xxx / data-api-key；无 key 时全部为安全空操作。
    track: function (name, props) { trackEnqueue(name, props); return 平台; },
    trackImpression: function (bid, br) { trackAd('ad_impression', bid, br); return 平台; },
    flushEvents: function (sync) { return flushEvents(!!sync); },
    newSession: function () {
      tq.started = true; tq.sid = rid('s'); tq.last = Date.now();
      tq.queue.push({ event: 'session_start', props: { session: tq.sid }, ts: Date.now() });
      if (tq.queue.length >= 20) flushEvents(false);
      return tq.sid;
    },
    eventQueueSize: function () { return tq.queue.length; },
    // ── 页内诊断（2026-11-18 竞品走查 P1-2，对标 TopOn integrationChecking）──
    // 开发者调试时人在自己的页面里，不该被迫切回平台自检页：
    //   平台.setDebug(true)            → 打开竞价明细日志（等价 ?pub_debug=1）
    //   平台.diagnose()                → 结构化状态 + 建议；console.table 可视化，返回对象供自检页/CI 消费
    setDebug: function (v) { cfg.debug = !!v; if (cfg.debug) log('debug 已开启（上线前请关闭）'); return 平台; },
    diagnose: function () {
      var out = {
        version: VERSION,
        endpoint: BASE || '(same-origin)',
        debug: !!cfg.debug,
        rewardUrl: cfg.rewardUrl || '(未配置——激励 granted 恒 false；发奖联调见 sdk-guide#s2s)',
        consentReady: false,
        slots: [],
        suggestions: [],
      };
      try { out.consentReady = !!(tq && tq.purposes); } catch (e) {}
      Object.keys(slots).forEach(function (k) {
        var s = slots[k];
        out.slots.push({
          slot: k,
          format: (s.spec && s.spec.format) || '(未指定)',
          adUnit: (s.spec && s.spec.adUnit) || '',
          state: s.lastBid ? '已填充' : (s.lastError || '尚未请求'),
          nbr: (s.lastNbr != null ? s.lastNbr : ''),
          impid: s.impid || '',
          cid: s.cid || '',
        });
      });
      if (!out.slots.length) out.suggestions.push('还没有广告位：平台.defineSlot(id, { format, adUnit }) 建位后 平台.refresh(id)；联调期 adUnit 用测试键 au_test_native_001 / au_test_rewarded_001（恒填充、不计费）。');
      Object.keys(slots).forEach(function (k) {
        var s = slots[k];
        if (s.lastError === 'no_fill') out.suggestions.push('位「' + k + '」no_fill(nbr=' + (s.lastNbr != null ? s.lastNbr : '?') + ')：联调请先换测试单元键 au_test_native_001（恒填充）；真实单元看「应用与版位」的竞价诊断。');
        if (s.lastError === 'network_error') out.suggestions.push('位「' + k + '」网络失败：检查 平台.configure({ endpoint }) 与跨域/中继配置。');
        if (s.lastError === 'freq_capped') out.suggestions.push('位「' + k + '」命中频控：测试时换设备/清 localStorage，或等频控窗口过去。');
        if (s.spec && s.spec.adUnit && /^au_test_/i.test(s.spec.adUnit) && s.lastBid) out.suggestions.push('位「' + k + '」正在使用测试单元键（恒填充·不计费）：上线前请到 /ad_units.html 换成你的真实单元键。');
      });
      try { if (global.console && console.table && out.slots.length) console.table(out.slots); } catch (e) {}
      log('diagnose', out);
      return out;
    },
    _slots: slots,
    _cfg: cfg,
  };

  // 命令队列：允许发布方在 SDK 加载完成前就 push 配置/建位
  var prev = global.平台 || {};
  var queue = prev.cmd || [];
  平台.cmd = { push: function (fn) { try { fn(平台); } catch (e) { log('cmd error', e.message); } } };
  global.平台 = 平台;
  // 就绪广播（2026-10-30）：页面接线不再依赖固定轮询窗——监听 al-sdk-ready 即刻 defineSlot，
  // 慢网（pub_sdk 加载实测可到 100s）下 10s 放弃窗=广告位永久空白，此事件是根治锚点。
  try { global.dispatchEvent(new CustomEvent('al-sdk-ready', { detail: { version: VERSION } })); } catch (e) {}
  for (var qi = 0; qi < queue.length; qi++) { try { queue[qi](平台); } catch (e) { log('queued cmd error', e.message); } }

  // ── 互推落地归因（2026-11-03）：URL 带 imp/cid 参数时自动回传"到达"事件 ──
  // 互推/外投点击经 openLanding 带参数进站；此前工具页丢弃参数 → 只有点击账（/ssp/click），
  // 没有"到达"账，互推效果无法按计划归因。会话内同一 imp 只报一次；失败静默不碰主功能。
  (function () {
    var lq; try { lq = new URLSearchParams(global.location.search); } catch (e) { return; }
    var li = String(lq.get('imp') || lq.get('impid') || lq.get('al_imp') || '');
    var lc = String(lq.get('al_click') || '');
    if (!li && !lc) return;
    try { if (global.sessionStorage.getItem('al_land_imp') === li) return; } catch (e2) {}
    try { global.sessionStorage.setItem('al_land_imp', li); } catch (e3) {}
    try {
      fetch(BASE + '/api/public/landing-attrib', { method: 'POST', headers: { 'Content-Type': 'application/json' },
        keepalive: true,
        body: JSON.stringify({ imp_id: li, click_id: lc, campaign_id: Number(lq.get('cid')) || 0, publisher: String(lq.get('pub') || '') }) }).catch(function () {});
    } catch (e4) {}
  })();

  // 无显式配置时自动扫描已有广告位（v1 行为兼容）
  var boot = function () {
    // 行为事件采集：publishable_key 可从脚本标签自动读；离场兜底 + 30s 周期冲刷（未满 20 条的零头）
    if (!cfg.apiKey) { var k = scriptParam('api_key'); if (k) cfg.apiKey = k; }
    trackFlushOnExit();
    try { global.setInterval(function () { flushEvents(false); }, 30000); } catch (e) {}
    if (!Object.keys(slots).length) autoScan();
  };
  if (doc.readyState !== 'loading') boot();
  else doc.addEventListener('DOMContentLoaded', boot);
})(window);
