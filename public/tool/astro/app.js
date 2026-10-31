/* 星座运势 · 前端交互（无框架，和免费工具同源） */
(function () {
  'use strict';

  var SIGNS = [
    ['aries', '白羊座'], ['taurus', '金牛座'], ['gemini', '双子座'], ['cancer', '巨蟹座'],
    ['leo', '狮子座'], ['virgo', '处女座'], ['libra', '天秤座'], ['scorpio', '天蝎座'],
    ['sagittarius', '射手座'], ['capricorn', '摩羯座'], ['aquarius', '水瓶座'], ['pisces', '双鱼座']
  ];
  var NAME = {}; SIGNS.forEach(function (s) { NAME[s[0]] = s[1]; });
  var PERIOD = { daily: '今日', weekly: '本周', monthly: '本月' };
  var TITLE = { daily: '今日运势', weekly: '本周运势', monthly: '本月运势' };

  var body = document.body;
  var sign = body.getAttribute('data-sign') || '';
  var period = 'daily';
  var result = '';
  var deep = '';
  var loading = false;
  var shared = false;
  var shareNote = '';

  var $ = function (id) { return document.getElementById(id); };
  var out = $('out');
  var go = $('go');
  var tabs = document.querySelectorAll('[data-period]');
  var sel = $('signSel');

  // ── 平台数据引擎驱动埋点：页面只报 placement 名，单元由 /api/publisher/boot 下发 ──
  // 页面绝不硬编码单元 ID（换单元只动平台侧）；发奖走同源服务端中继（api_key 只在服务端）。
  var RW = {};          // boot 下发的 placements: { key: { ad_unit_id, format, name } }
  var RW_CFG = false;
  var REWARD_URL = '/api/astro/reward';   // 同源发奖中继（服务端持 api_key 签名）；/api/tool/astro/reward 从未注册，会 404 导致解锁永远拿不到 granted

  function ensurePlatform(cb) {
    if (window.平台 && window.平台.cmd) { window.平台.cmd.push(cb); return; }
    if (!document.getElementById('lk-pub-sdk')) {
      var s = document.createElement('script');
      s.id = 'lk-pub-sdk'; s.async = true; s.src = location.origin + '/pub_sdk.js';
      (document.head || document.body).appendChild(s);
    }
    var t = setInterval(function () {
      if (window.平台 && window.平台.cmd) { clearInterval(t); window.平台.cmd.push(cb); }
    }, 30);
    setTimeout(function () { clearInterval(t); }, 8000);
  }
  function platformConfigure(extra) {
    if (!RW_CFG) {
      RW_CFG = true;
      try { 平台.configure(Object.assign({ rewardUrl: REWARD_URL }, extra || {})); } catch (e) {}
    } else if (extra) { try { 平台.configure(extra); } catch (e) {} }
  }
  (function bootAds() {
    try {
      var want = ['mystic_deep_unlock', 'mystic_compat_unlock', 'mystic_native'];
      fetch('/api/publisher/boot?domain=' + encodeURIComponent(location.hostname) + '&placements=' + want.join(','))
        .then(function (r) { return r.json(); })
        .then(function (d) {
          if (!d || !d.ok) return;
          RW = d.placements || {};
          var t = setInterval(function () {
            if (window.平台 && 平台.configure && 平台.defineSlot) {
              clearInterval(t);
              platformConfigure();
              平台.configure({ apiKey: d.publishable_key || '', rewardUrl: REWARD_URL });
              // 声明式容器（.al-slot 不会被 SDK autoScan 选中，杜绝空 adUnit 的对账黑洞）：
              // 由引擎下发的单元在这里建位
              document.querySelectorAll('.al-slot[data-placement]').forEach(function (el) {
                var p = RW[el.getAttribute('data-placement')];
                if (!p || !p.ad_unit_id || el.getAttribute('data-defined')) return;
                el.setAttribute('data-defined', '1');
                平台.defineSlot(el, {
                  format: p.format || el.getAttribute('data-format') || 'native',
                  adUnit: p.ad_unit_id,
                  cat: el.getAttribute('data-cat') || 'astrology',
                  geo: el.getAttribute('data-geo') || 'CN',
                  floor: 0,
                  placement: el.getAttribute('data-placement') || '',
                  productKey: p.product_key || '',
                });
              });
              平台.refresh();
            }
          }, 300);
          setTimeout(function () { clearInterval(t); }, 10000);
        }).catch(function () {});
    } catch (e) {}
  })();

  /* 插屏兜底形态已按产品口径下线（激励位空拍 → 免费展开，不再做插屏特例）。 */

  function todayKey() {
    try { return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Shanghai' }).format(new Date()); }
    catch (e) { return new Date().toISOString().slice(0, 10); }
  }
  function todayCN() {
    try { return new Intl.DateTimeFormat('zh-CN', { timeZone: 'Asia/Shanghai', month: 'long', day: 'numeric', weekday: 'long' }).format(new Date()); }
    catch (e) { return new Date().toLocaleDateString(); }
  }
  var day = todayKey();
  if ($('today')) $('today').textContent = todayCN();

  function sid() {
    try {
      var v = localStorage.getItem('al_sid');
      if (!v) { v = 's_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 10); localStorage.setItem('al_sid', v); }
      return v;
    } catch (e) { return ''; }
  }
  function track(event, props) {
    try {
      // 转化归因：全站埋点统一走 /track.js（window.alTrack）。它除运营统计外，还会对
      // 转化类事件（generate_success / *_deep_unlocked …）回传 /api/track/conversion，
      // 把这次生成归因到具体计划 —— 广告主报表里的「生成成本 CPA」就靠这一条。
      // 本页自建的 track() 只发 /api/track/event，等于星座站的生成永远不计转化。
      if (window.alTrack && window.alTrack !== track) {
        if (event !== 'page_view') window.alTrack(event, props);   // page_view 由 track.js 自动上报，别双发
        return;
      }
      var payload = JSON.stringify({ app: 'astrology', event: event, path: location.pathname, ref: document.referrer ? document.referrer.slice(0, 180) : '', sid: sid(), props: props || {} });
      if (navigator.sendBeacon) navigator.sendBeacon('/api/track/event', new Blob([payload], { type: 'application/json' }));
      else fetch('/api/track/event', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: payload, keepalive: true }).catch(function () {});
    } catch (e) {}
  }

  function ckey() { return 'al_f2_' + day + '_' + sign + '_' + period; }   // v2：prompt 升级后旧缓存作废
  function read(key) { try { return JSON.parse(localStorage.getItem(key) || 'null'); } catch (e) { return null; } }
  function write(key, val) { try { localStorage.setItem(key, JSON.stringify(val)); } catch (e) {} }

  function history() { var h = read('al_history'); return Array.isArray(h) ? h : []; }
  function saveHistory(text) {
    var h = history().filter(function (x) { return !(x.sign === sign && x.period === period && x.date === day); });
    h.unshift({ sign: sign, period: period, date: day, text: text, ts: Date.now() });
    write('al_history', h.slice(0, 8));
    renderHistory();
  }
  function renderHistory() {
    var box = $('historyBox');
    if (!box) return;
    var h = history().slice(0, 5);
    if (!h.length) { box.hidden = true; return; }
    box.hidden = false;
    var list = $('historyList');
    list.innerHTML = h.map(function (x) {
      return '<li><a href="/tool/astro/' + x.sign + '.html"><b>' + (NAME[x.sign] || x.sign) + '</b><span>' + (PERIOD[x.period] || '') + ' · ' + x.date + '</span></a></li>';
    }).join('');
  }

  function setSign(next) {
    sign = next;
    if (sel) sel.value = next;
    document.querySelectorAll('.sign[data-sign]').forEach(function (a) { a.classList.toggle('on', a.getAttribute('data-sign') === next); });
    loadCache();
  }

  function loadCache() {
    var hit = read(ckey());
    result = hit && hit.text ? hit.text : '';
    deep = '';
    shared = false;
    shareNote = '';
    render();
  }

  function esc(s) {
    return String(s).replace(/[&<>\"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; });
  }

  function render() {
    if (!out) return;
    if (loading) {
      out.innerHTML = '<section class="panel result"><div class="skeleton"></div><div class="skeleton short"></div><div class="skeleton"></div><div class="skeleton short"></div></section>';
      return;
    }
    if (!result) {
      out.innerHTML = '<section class="panel empty"><p>选择周期后点「生成」，就会得到一段完整的运势解读。</p><p class="muted">同一星座同一天只生成一次，之后直接读取本地缓存。</p></section>';
      return;
    }
    var badge = read(ckey()) ? '<span class="badge">今日已生成</span>' : '';
    var html = '<section class="panel result"><div class="result-head"><div>' +
      '<div class="kicker">' + NAME[sign] + ' · ' + PERIOD[period] + '</div>' +
      '<h2>' + NAME[sign] + ' · ' + TITLE[period] + '</h2></div>' + badge + '</div>' +
      '<p class="fortune">' + esc(result) + '</p>' +
      '<div class="actions">' +
      '<button class="ghost" id="shareBtn">' + (shared ? '分享链接已就绪' : '分享给朋友') + '</button>' +
      '<button class="ghost" id="cardBtn">生成分享图</button>' +
      (deep ? '' : '<button class="ghost" id="deepBtn">看视频解锁《命运星盘详批》</button>') +
      '<a class="ghost" href="/tool/astro/' + sign + '.html">星座主页</a>' +
      '</div><div id="shareMsg">' + shareNote + '</div>' +
      (deep ? '<div class="deep"><h3>' + NAME[sign] + ' · 命运星盘详批</h3><p>' + esc(deep) + '</p></div>' : '') +
      '</section>';
    out.innerHTML = html;

    var sb = $('shareBtn'); if (sb) sb.onclick = share;
    var cb = $('cardBtn'); if (cb) cb.onclick = shareCard;
    var db = $('deepBtn'); if (db) db.onclick = watchToUnlock;
  }

  // ── 9:16 动态分享卡（报告 P2：每星座/每日分享图）────────────────────────
  // 不引 html2canvas：Canvas 2D 直接排版 1080×1920 PNG（内容=当天缓存的那份运势，
  // 每天生成自然"日更"）。优先 navigator.share 带图（移动端原生分享面板，可直接发
  // 小红书/微信），不支持带图分享的桌面浏览器退化为下载 PNG。
  function wrapText(ctx, text, maxWidth, maxLines) {
    var lines = [];
    String(text || '').split(/\n+/).forEach(function (para) {
      var cur = '';
      for (var i = 0; i < para.length; i++) {
        var t = cur + para[i];
        if (ctx.measureText(t).width > maxWidth && cur) { lines.push(cur); cur = para[i]; if (lines.length >= maxLines) { lines[maxLines-1] += '…'; return; } }
        else cur = t;
      }
      if (cur) lines.push(cur);
    });
    return lines.slice(0, maxLines);
  }
  function shareCard() {
    if (!result) return;
    track('share_card', { sign: sign, period: period });
    var W = 1080, H = 1920;
    var cv = document.createElement('canvas'); cv.width = W; cv.height = H;
    var ctx = cv.getContext('2d');
    var g = ctx.createLinearGradient(0, 0, W, H);
    g.addColorStop(0, '#171226'); g.addColorStop(0.55, '#120f1e'); g.addColorStop(1, '#0c0a14');
    ctx.fillStyle = g; ctx.fillRect(0, 0, W, H);
    // 装饰星点（确定性伪随机，不用图）
    ctx.fillStyle = 'rgba(196,181,253,0.35)';
    for (var i = 0; i < 70; i++) {
      var x = (i * 197) % W, y = (i * 613) % H;
      ctx.fillRect(x, y, 2, 2);
    }
    ctx.fillStyle = '#c4b5fd'; ctx.font = '600 44px Montserrat,"PingFang SC","Microsoft YaHei",sans-serif';
    ctx.fillText('DellAI · 星座运势', 72, 130);
    ctx.fillStyle = '#eceef2'; ctx.font = '800 128px "PingFang SC","Microsoft YaHei",sans-serif';
    ctx.fillText(NAME[sign] || sign, 72, 300);
    ctx.fillStyle = '#a78bfa'; ctx.font = '600 46px "PingFang SC","Microsoft YaHei",sans-serif';
    ctx.fillText((PERIOD[period] || '') + ' · ' + todayCN(), 72, 386);
    // 分隔线
    ctx.fillStyle = 'rgba(139,92,246,0.5)'; ctx.fillRect(72, 436, W - 144, 3);
    // 正文
    ctx.fillStyle = '#d7dbe6'; ctx.font = '400 40px "PingFang SC","Microsoft YaHei",sans-serif';
    var lines = wrapText(ctx, result, W - 144, 18);
    var y = 530;
    for (var j = 0; j < lines.length; j++) { ctx.fillText(lines[j], 72, y); y += 68; }
    // 底部：入口 + 免责声明
    ctx.fillStyle = 'rgba(196,181,253,0.9)'; ctx.font = '600 40px "PingFang SC","Microsoft YaHei",sans-serif';
    ctx.fillText('dellai.xyz/tool/astro/' + sign + '.html', 72, H - 190);
    ctx.fillStyle = 'rgba(148,163,184,0.7)'; ctx.font = '300 30px "PingFang SC","Microsoft YaHei",sans-serif';
    ctx.fillText('AI 生成 · 仅供娱乐参考，不构成决策建议', 72, H - 110);
    cv.toBlob(function (blob) {
      if (!blob) return;
      var file = new File([blob], (NAME[sign] || sign) + '-' + PERIOD[period] + '-' + day + '.png', { type: 'image/png' });
      var done = function () {
        var msg = $('shareMsg');
        if (msg) { msg.innerHTML = '<span style="color:#34d399">分享图已生成' + (navigator.canShare && navigator.canShare({ files: [file] }) ? '，已调起系统分享' : '，已开始下载') + '。</span>'; }
      };
      // 带图分享优先；不支持时退化为下载（不假装"已分享"）
      if (navigator.canShare && navigator.canShare({ files: [file] }) && navigator.share) {
        navigator.share({ files: [file], title: NAME[sign] + PERIOD[period] + '运势' }).then(done).catch(function () {});
      } else {
        var a = document.createElement('a');
        a.href = URL.createObjectURL(blob); a.download = file.name;
        document.body.appendChild(a); a.click(); a.remove();
        setTimeout(function () { URL.revokeObjectURL(a.href); }, 4000);
        done();
      }
    }, 'image/png');
  }

  function generate() {
    if (!sign || loading) return;
    loading = true;
    render();
    var t0 = Date.now();
    track('generate_start', { sign: sign, period: period });
    
    // 关键改动：传递 mode 参数给后端
    var mode = period; // daily/weekly/monthly -> overview 模式
    
    fetch('/api/ai-tool', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ tool: 'astrology', content: NAME[sign], sign: NAME[sign], mode: mode, style: 'mystic' })
    }).then(function (r) { return r.json().then(function (d) { return { ok: r.ok, d: d }; }); })
      .then(function (x) {
        var text = x.d && (x.d.result || x.d.fortune);
        if (!x.ok || !text) throw new Error((x.d && (x.d.message || x.d.error)) || '生成失败，请稍后再试');
        result = text;
        write(ckey(), { text: text, ts: Date.now() });
        saveHistory(text);
        track('generate_success', { sign: sign, period: period, ms: Date.now() - t0, source: x.d.source || 'unknown' });
      }).catch(function (e) {
        result = '';
        track('generate_fail', { sign: sign, period: period, ms: Date.now() - t0 });
        if (out) out.innerHTML = '<div class="error">' + esc(e.message || '网络异常') + '</div>';
      }).then(function () {
        loading = false;
        if (result) render();
      });
  }

  // 真正的“解锁”动作：拉取深度解析并渲染
  function doUnlock() {
    if (deep) return;
    var btn = $('deepBtn');
    if (btn) { btn.disabled = true; btn.textContent = '星盘推演中…'; }
    track('unlock_click', { sign: sign, from: period });
    fetch('/api/ai-tool', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ tool: 'astrology', content: NAME[sign], sign: NAME[sign], mode: 'deep', style: 'mystic' })
    }).then(function (r) { return r.json().then(function (d) { return { ok: r.ok, d: d }; }); })
      .then(function (x) {
        var text = x.d && (x.d.result || x.d.fortune);
        if (!x.ok || !text) throw new Error((x.d && (x.d.message || x.d.error)) || '深度解析生成失败');
        deep = text;
        track('unlock_success', { sign: sign });
        render();
      }).catch(function (e) {
        track('generate_fail', { sign: sign, period: 'monthly' });
        if (btn) { btn.disabled = false; btn.textContent = '看视频解锁《命运星盘详批》'; }
        var m = $('shareMsg');
        if (m) m.innerHTML = '<div class="error">' + esc(e.message || '生成失败') + '</div>';
      });
  }

  // 激励视频入口：单元由引擎下发；空拍时降级插屏，再不行免费解锁（不让空拍硬挡用户）
  function watchToUnlock() {
    var btn = $('deepBtn');
    if (btn) { btn.disabled = true; btn.textContent = '正在加载广告…'; }
    track('unlock_click', { sign: sign, from: period, method: 'rewarded' });
    ensurePlatform(function () {
      platformConfigure();
      var unit = (RW.mystic_deep_unlock || {}).ad_unit_id;
      if (!window.平台 || !平台.showRewarded || !unit) {
        track('astro_ad_fallback', { reason: window.平台 ? 'placement_missing' : 'sdk_missing' });
        doUnlock();
        return;
      }
      平台.showRewarded({ adUnit: unit, placement: 'astro_deep_parse' })
        .then(function (r) {
          if (r && r.granted) { track('rewarded_granted', { sign: sign }); doUnlock(); return; }
          var why = (r && r.reason) || 'UNKNOWN';
          track('rewarded_denied', { sign: sign, reason: why });
          var canFallback = why === 'no_fill' || why === 'NO_FILL' || why === 'network_error' || why === 'REWARD_URL_MISSING';
          if (canFallback) {
            track('astro_ad_fallback', { reason: why });
            doUnlock();
            return;
          }
          if (btn) { btn.disabled = false; btn.textContent = '看视频解锁《命运星盘详批》'; }
          var m = $('shareMsg');
          var msg = (why === 'ABANDONED' || why === 'INCOMPLETE_WATCH') ? '要看完整个视频才能解锁哦；也可以分享给朋友免费解锁。' : '广告未完成（' + why + '）；也可以分享给朋友免费解锁。';
          if (m) m.innerHTML = '<div class="muted">' + msg + '</div>';
        }).catch(function () {
          if (btn) { btn.disabled = false; btn.textContent = '看视频解锁《命运星盘详批》'; }
        });
    });
  }

  // 速配完整版解锁：看完激励视频拿《完整相处手册》（空拍/异常 → 免费展开，体验优先）
  function unlockCompatHandbook(aKey, bKey, btn) {
    var aCn = NAME[aKey], bCn = NAME[bKey];
    var box = $('compatDeep');
    if (!box) return;
    btn.disabled = true; btn.textContent = '正在生成《完整相处手册》…';
    track('compat_deep_unlock', { pair: aCn + '×' + bCn });
    fetch('/api/ai-tool', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ tool: 'astrology', mode: 'compat', signA: aCn, signB: bCn, sign: aCn + '×' + bCn, style: 'mystic', deep: true })
    }).then(function (r) { return r.json().then(function (d) { return { ok: r.ok, d: d }; }); })
      .then(function (x) {
        var text = x.d && x.d.result;
        if (!x.ok || !text) throw new Error((x.d && (x.d.message || x.d.error)) || '生成失败，请稍后再试');
        box.innerHTML = '<div class="deep"><h3>' + esc(aCn + ' × ' + bCn + ' · 完整相处手册') + '</h3><p>' + esc(text) + '</p></div>';
        var hit = read(compatCacheKey(aKey, bKey));
        if (hit && hit.text) write(compatCacheKey(aKey, bKey), { score: hit.score, text: hit.text, deep: text });
        track('compat_deep_unlocked', { pair: aCn + '×' + bCn });
      }).catch(function (e) {
        btn.disabled = false; btn.textContent = '📖 看视频解锁《完整相处手册》';
        box.innerHTML = '<p class="muted">' + esc(e.message || '生成失败，请稍后再试') + '</p>';
      });
  }
  function watchCompatUnlock(aKey, bKey) {
    var btn = $('compatDeepBtn');
    if (!btn) return;
    var aCn = NAME[aKey], bCn = NAME[bKey];
    track('compat_unlock_click', { pair: aCn + '×' + bCn, method: 'rewarded' });
    ensurePlatform(function () {
      platformConfigure();
      var unit = (RW.mystic_compat_unlock || {}).ad_unit_id;
      if (!window.平台 || !平台.showRewarded || !unit) {
        track('compat_ad_fallback', { reason: window.平台 ? 'placement_missing' : 'sdk_missing' });
        unlockCompatHandbook(aKey, bKey, btn);
        return;
      }
      平台.showRewarded({ adUnit: unit, placement: 'astro_compat_unlock' }).then(function (r) {
        if (r && r.granted) { track('compat_rewarded_granted', { pair: aCn + '×' + bCn }); unlockCompatHandbook(aKey, bKey, btn); return; }
        var why = (r && r.reason) || 'UNKNOWN';
        track('compat_rewarded_denied', { pair: aCn + '×' + bCn, reason: why });
        var canFallback = why === 'no_fill' || why === 'NO_FILL' || why === 'network_error' || why === 'REWARD_URL_MISSING';
        if (canFallback) { unlockCompatHandbook(aKey, bKey, btn); return; }
        btn.disabled = false; btn.textContent = '📖 看视频解锁《完整相处手册》';
        var m = $('compatOut');
        if (m) m.insertAdjacentHTML('beforeend', '<p class="muted">要看完整个视频才能解锁哦。</p>');
      }).catch(function () {
        btn.disabled = false; btn.textContent = '📖 看视频解锁《完整相处手册》';
      });
    });
  }

  function share() {
    var url = location.origin + '/tool/astro/' + sign + '.html';
    var title = NAME[sign] + TITLE[period];
    var text = result ? (result.replace(/\s+/g, ' ').slice(0, 90) + '…') : title;
    track('share_click', { sign: sign, period: period });

    function done(method, note) {
      shared = true; shareNote = note; track('share_success', { sign: sign, period: period, method: method });
      doUnlock(); render();
    }
    function manual() { done('manual', '<div class="ok">手动复制链接分享：<br><code>' + esc(url) + '</code></div>'); }
    function copy() {
      if (!navigator.clipboard) return manual();
      navigator.clipboard.writeText(title + '\n' + url)
        .then(function () { done('copy', '<div class="ok">链接已复制，深度解析已解锁</div>'); })
        .catch(manual);
    }
    if (navigator.share) {
      navigator.share({ title: title, text: text, url: url })
        .then(function () { done('native', '<div class="ok">已分享，深度解析已解锁</div>'); })
        .catch(copy);
    } else { copy(); }
  }

  // ── 星座速配：两两组合 → 速配指数 + 相处指引；分享链 ?pair=a-b 打开即回放（传播入口）──
  function compatCacheKey(a, b) { return 'al_compat2_' + day + '_' + [a, b].sort().join('-'); }   // v2：prompt 升级后旧缓存作废
  function compatFromUrl() {
    try {
      var m = location.search.match(/[?&]pair=([a-z]+)-([a-z]+)/i) || [];
      var ok = function (k) { return SIGNS.some(function (s) { return s[0] === k; }); };
      if (m[1] && m[2] && ok(m[1]) && ok(m[2])) return [m[1], m[2]];
    } catch (e) {}
    return null;
  }
  function compatLevel(score) {
    return score >= 85 ? '命定之缘' : score >= 70 ? '星光相映' : score >= 55 ? '磨合生辉' : '相爱相杀（要经营）';
  }
  function renderCompat(aKey, bKey, score, text, deep) {
    var box = $('compatOut'), btn = $('compatGo');
    if (!box) return;
    if (btn) { btn.disabled = false; btn.textContent = '✦ 测算速配指数'; }
    var aCn = NAME[aKey], bCn = NAME[bKey];
    var pairUrl = location.origin + '/tool/astro/?pair=' + [aKey, bKey].sort().join('-');
    var deepHtml = deep
      ? '<div class="deep"><h3>' + esc(aCn + ' × ' + bCn + ' · 完整相处手册') + '</h3><p>' + esc(deep) + '</p></div>'
      : '<button class="ghost" id="compatDeepBtn">📖 看视频解锁《完整相处手册》</button>';
    box.innerHTML = '<div class="compat-score"><b>' + score + '</b><span>/100 · ' + compatLevel(score) + '</span></div>' +
      '<p class="fortune">' + esc(text) + '</p>' +
      '<div class="actions">' +
      '<button class="ghost" id="compatShare">分享给 TA，测你们配几分类</button>' +
      deepHtml +
      '</div><div id="compatDeep"></div>';
    var sb = $('compatShare');
    if (sb) sb.onclick = function () {
      track('compat_share', { pair: [aKey, bKey].sort().join('-'), score: score });
      var shareText = '我和 TA 的星座速配指数是 ' + score + ' 分（' + compatLevel(score) + '），你也来测测 👉 ' + pairUrl;
      var coarse = false;
      try { coarse = matchMedia('(pointer:coarse)').matches || (navigator.maxTouchPoints || 0) > 0; } catch (e) {}
      function copied() { sb.textContent = '链接已复制，发给 TA 吧'; setTimeout(function () { sb.textContent = '分享给 TA，测你们配几分类'; }, 2000); }
      function copyFallback() {
        var ta = document.createElement('textarea'); ta.value = shareText; document.body.appendChild(ta); ta.select();
        try { document.execCommand('copy'); copied(); } catch (e) {}
        document.body.removeChild(ta);
      }
      if (navigator.share && coarse) { navigator.share({ title: '星座速配', text: shareText, url: pairUrl }).catch(copyFallback); return; }
      if (navigator.clipboard && navigator.clipboard.writeText) navigator.clipboard.writeText(shareText).then(copied, copyFallback);
      else copyFallback();
    };
    var db = $('compatDeepBtn');
    if (db) db.onclick = function () { watchCompatUnlock(aKey, bKey); };
  }
  function runCompat(aKey, bKey, fromShare) {
    var a = $('compatA'), b = $('compatB'), btn = $('compatGo'), box = $('compatOut');
    if (!a || !b || !box || !btn) return;
    if (aKey) a.value = aKey;
    if (bKey) b.value = bKey;
    if (a.value === b.value) { box.innerHTML = '<p class="muted">选两个不同的星座才能合盘哦。</p>'; return; }
    var pair = [a.value, b.value].sort().join('-');
    var hit = read(compatCacheKey(a.value, b.value));
    if (hit && hit.text) { renderCompat(a.value, b.value, hit.score, hit.text, hit.deep); return; }
    btn.disabled = true; btn.textContent = '正在合盘…';
    box.innerHTML = '<div class="skeleton"></div><div class="skeleton short"></div>';
    track('compat_start', { pair: pair, from: fromShare ? 'share' : 'cta' });
    fetch('/api/ai-tool', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ tool: 'astrology', mode: 'compat', signA: NAME[a.value], signB: NAME[b.value], sign: NAME[a.value] + '×' + NAME[b.value], style: 'mystic' })
    }).then(function (r) { return r.json().then(function (d) { return { ok: r.ok, d: d }; }); })
      .then(function (x) {
        var text = x.d && x.d.result;
        if (!x.ok || !text) throw new Error((x.d && (x.d.message || x.d.error)) || '生成失败，请稍后再试');
        var sm = String(text).match(/配对指数[：:]\s*(\d{1,3})/);
        var score = sm ? Math.max(1, Math.min(100, parseInt(sm[1], 10))) : 61;
        write(compatCacheKey(a.value, b.value), { score: score, text: text });
        track('compat_success', { pair: pair, score: score, source: x.d.source || 'unknown' });
        renderCompat(a.value, b.value, score, text);
      }).catch(function (e) {
        btn.disabled = false; btn.textContent = '✦ 测算速配指数';
        box.innerHTML = '<p class="muted">' + esc(e.message || '网络异常，稍后再试') + '</p>';
        track('compat_fail', { pair: pair });
      });
  }
  (function initCompat() {
    var btn = $('compatGo');
    if (!btn) return;
    btn.onclick = function () { runCompat('', '', false); };
    if (!($('compatA').value)) $('compatA').value = sign || 'aries';
    var q = compatFromUrl();
    if (q) {
      $('compatA').value = q[0]; $('compatB').value = q[1];
      try { $('compatBox').scrollIntoView({ behavior: 'smooth', block: 'start' }); } catch (e) {}
      runCompat(q[0], q[1], true);
    }
  })();

  // 事件绑定
  Array.prototype.forEach.call(tabs, function (b) {
    b.addEventListener('click', function () {
      period = b.getAttribute('data-period');
      Array.prototype.forEach.call(tabs, function (x) { x.classList.toggle('on', x === b); });
      track('cta_click', { action: 'period', period: period, sign: sign });
      loadCache();
    });
  });

  if (go) go.addEventListener('click', generate);

  if (sel) {
    sel.addEventListener('change', function () {
      setSign(sel.value);
      track('cta_click', { action: 'select_sign', sign: sel.value });
    });
  }

  document.querySelectorAll('.sign[data-sign]').forEach(function (a) {
    a.addEventListener('click', function (ev) {
      var k = a.getAttribute('data-sign');
      track('cta_click', { action: 'sign_link', sign: k });
      // 首页选择区：点星座 = 就地选中并生成，不再跳走（跳走会打断"选星座→看结果"的闭环）；
      // 底部「12 星座各自的主页」区（#all）仍保留跳转，那是给 SEO 单页用的入口。
      if (document.body.getAttribute('data-page') !== 'home' || !$('go')) return;
      if (a.closest && a.closest('#all')) return;
      ev.preventDefault();
      setSign(k);
      generate();
    });
  });

  /* ── 今日星历 · 撕页版（2026-10-27 C 端重构）──────────────────────────
     出圈钩子的自己人示范：一页贴在页面上的"纸质星历"，昨天的签还贴着，
     撕开它（撕裂音效 + 纸片飞出）才露出今天的吉凶签。撕这个动作本身就是
     每日回访钩子——撕过的状态持久化，明天才能撕新的一页。
     纪律：不追求复杂。一个物件、一个动作、一个奖励。 */
var QIAN = [
    ['上上', '✨', '云开月正明，好事近人前', ['主动出击', '见想见的人'], '犹豫'],
    ['上上', '🌟', '东风已至，扬帆即行', ['签约启动', '表白邀约'], '观望'],
    ['上吉', '🏮', '灯火之处，有贵人之意', ['请教前辈', '整理旧物'], '熬夜'],
    ['上吉', '🍀', '小确幸连成线的一天', ['记录灵感', '请客破费'], '抠细节'],
    ['上', '🌅', '破晓之光，先照勤快人', ['早起半小时', '推进搁置事'], '赖床'],
    ['上', '🔔', '消息将至，铃声要开', ['回复消息', '核对日程'], '失联'],
    ['上', '🧭', '方向对了，慢也是快', ['写三行计划', '散步想事'], '急转弯'],
    ['中平', '☕', '平顺之中藏一口甜', ['认真吃早饭', '整理桌面'], '比较'],
    ['中平', '🌧', '细雨润物，宜静不宜躁', ['读十页书', '复盘一次'], '硬碰硬'],
    ['中平', '🪞', '照见自己，是今日课题', ['写下情绪', '独处十分钟'], '扎堆'],
    ['中平', '🎲', '小赌怡情，见好就收', ['试个小改变', '清理订阅'], 'all in'],
    ['中吉', '🌱', '新芽冒头，值得浇灌', ['学一点新东西', '浇花'], '拔苗'],
    ['中吉', '🎈', '有人惦记你，回个消息', ['主动联系', '说句谢谢'], '冷战'],
    ['中吉', '🍵', '慢火煮茶，滋味更长', ['深度工作一小时', '早点吃饭'], '赶工'],
    ['吉', '🍬', '甜头在下午，撑住上午', ['午休二十分钟', '列明日清单'], '空腹决策'],
    ['吉', '📚', '翻到哪页，哪页有用', ['随手翻书', '清收藏夹'], '胡思乱想'],
    ['吉', '🛶', '顺水推舟，借势而为', ['答应邀约', '跟进进度'], '逆流硬撑'],
    ['平', '🌫', '雾里看花，宜等风向', ['收集信息', '先问一句'], '拍板'],
    ['平', '🕰', '旧事回头，处理即可', ['还一笔小债', '回个旧邮件'], '翻旧账'],
    ['平', '🧦', '小麻烦别放大，先穿好袜子', ['检查细节', '备份文件'], '脑补'],
    ['动', '🌀', '风起于青萍之末', ['换条路走', '起身动一动'], '久坐'],
    ['动', '⚡', '今日宜破局，不宜守成', ['说一直不敢说的话', '删掉一个借口'], '拖延'],
    ['变', '🦋', '变化不是坏事，是换幕', ['换个环境', '试条新路线'], '抗拒'],
    ['慎', '🧊', '大事缓一缓，冰面化冻需要时间', ['只做小事', '多听少说'], '催促'],
    ['慎', '🔇', '沉默是今日的铠甲', ['少表态', '存草稿'], '争论'],
    ['凶转吉', '🌦', '午后云开，早间避争执', ['上午少表态', '下午行动'], '上午硬刚'],
    ['吉', '💎', '打磨自己，是最稳的投资', ['练一项技能', '早睡一次'], '熬夜刷手机'],
    ['上上', '🌙', '月圆宜许愿，写在纸上', ['写下愿望', '睡前复盘'], '敷衍自己']
  ];
  function qianOf(dateStr) {
    var salt = '';
    try { salt = localStorage.getItem('al_sid') || ''; } catch (e) {}
    var s = (dateStr || day) + '|' + (sign || 'astro') + '|' + salt;
    var h = 0;
    for (var i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) >>> 0;
    return QIAN[h % QIAN.length];
  }
  function tearSound() {
    /* 撕纸音效：WebAudio 合成（噪声 + 带通 + 快速衰减），无外部音频文件 */
    try {
      var AC = window.AudioContext || window.webkitAudioContext;
      if (!AC) return;
      var ac = tearSound._ctx || (tearSound._ctx = new AC());
      if (ac.state === 'suspended') ac.resume();
      var dur = 0.45, buf = ac.createBuffer(1, Math.floor(ac.sampleRate * dur), ac.sampleRate);
      var d = buf.getChannelData(0);
      for (var i = 0; i < d.length; i++) {
        var t = i / d.length;
        d[i] = (Math.random() * 2 - 1) * (t < 0.3 ? 0.4 : 1) * Math.pow(1 - t, 0.5);
      }
      var srcS = ac.createBufferSource(); srcS.buffer = buf;
      var bp = ac.createBiquadFilter(); bp.type = 'bandpass'; bp.frequency.value = 2400; bp.Q.value = 0.7;
      var g = ac.createGain();
      g.gain.setValueAtTime(0.6, ac.currentTime);
      g.gain.exponentialRampToValueAtTime(0.001, ac.currentTime + dur);
      srcS.connect(bp); bp.connect(g); g.connect(ac.destination);
      srcS.start();
    } catch (e) { /* 无声环境直接忽略 */ }
  }
  function calDateInfo(offsetDays) {
    var dt = new Date(Date.now() - (offsetDays || 0) * 86400000);
    var p = function (n) { return String(n).padStart(2, '0'); };
    var dmy = dt.getFullYear() + '-' + p(dt.getMonth() + 1) + '-' + p(dt.getDate());
    var wk = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'][dt.getDay()];
    return { key: dmy, md: (dt.getMonth() + 1) + '月' + dt.getDate() + '日', wk: wk };
  }
  function tornToday() {
    try { return localStorage.getItem('al_starcal_' + day) === '1'; } catch (e) { return false; }
  }
  function markTorn() {
    try { localStorage.setItem('al_starcal_' + day, '1'); } catch (e) {}
  }
  function todayCardHtml(q, tearable) {
    var lv = q[0], emoji = q[1], text = q[2], doArr = q[3], dont = q[4];
    return '<div class="cal-today">' +
      '<span class="cal-seal">宜</span>' +
      '<div class="cal-lv">' + emoji + ' ' + lv + '签</div>' +
      '<div class="cal-text">' + esc(text) + '</div>' +
      '<div class="cal-do">宜 · ' + esc(doArr[0]) + ' ／ ' + esc(doArr[1]) + '</div>' +
      '<div class="cal-dont">忌 · ' + esc(dont) + '</div>' +
      '<button class="cal-share">分享这支签</button>' +
      '</div>';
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
  function drawCalCard(q) {
    var W = 1080, H = 1440;
    var cv = document.createElement('canvas'); cv.width = W; cv.height = H;
    var x = cv.getContext('2d');
    var g = x.createLinearGradient(0, 0, W, H);
    g.addColorStop(0, '#120d24'); g.addColorStop(0.55, '#1b1534'); g.addColorStop(1, '#0b0916');
    x.fillStyle = g; x.fillRect(0, 0, W, H);
    for (var i = 0; i < 130; i++) {
      x.globalAlpha = Math.random() * 0.6 + 0.1;
      x.fillStyle = '#f3ecd8';
      x.beginPath(); x.arc(Math.random() * W, Math.random() * H, Math.random() * 2.2, 0, 6.29); x.fill();
    }
    x.globalAlpha = 1;
    x.strokeStyle = 'rgba(243,217,139,.75)'; x.lineWidth = 4;
    x.strokeRect(40, 40, W - 80, H - 80);
    x.strokeRect(56, 56, W - 112, H - 112);
    x.textAlign = 'center';
    x.fillStyle = '#a78bfa'; x.font = '600 34px system-ui';
    x.fillText('今日星历 · ' + day, W / 2, 150);   // day 是字符串（=todayKey()），写成 day() 会抛 TypeError 导致整张分享图卡生成失败
    x.fillStyle = '#f3d98b'; x.font = '800 76px system-ui';
    x.fillText(q[1] + ' ' + q[0] + '签', W / 2, 270);
    x.fillStyle = '#ece7f6'; x.font = '400 44px system-ui';
    wrapText(x, '「' + q[2] + '」', W / 2, 420, W - 240, 66);
    x.fillStyle = '#86efac'; x.font = '400 38px system-ui';
    x.fillText('宜 · ' + q[3][0], W / 2, 640);
    x.fillText('宜 · ' + q[3][1], W / 2, 710);
    x.fillStyle = '#fda4af';
    x.fillText('忌 · ' + q[4], W / 2, 780);
    x.fillStyle = '#9a8fb8'; x.font = '400 30px system-ui';
    x.fillText('dellai.xyz/tool/astro · 撕一页你的', W / 2, H - 210);
    try {
      var qr = qrcode(0, 'M'); qr.addData(location.origin + '/tool/astro/'); qr.make();
      var n = qr.getModuleCount(), cell = Math.max(2, Math.floor(230 / n)), size = cell * n;
      var qx = (W - size) / 2, qy = H - 190;
      x.fillStyle = '#fff'; x.fillRect(qx - 12, qy - 12, size + 24, size + 24);
      x.fillStyle = '#0b0916';
      for (var r = 0; r < n; r++) for (var c2 = 0; c2 < n; c2++) if (qr.isDark(r, c2)) x.fillRect(qx + c2 * cell, qy + r * cell, cell, cell);
    } catch (e) {}
    return cv;
  }
  function bindShare(box) {
    var sh = box.querySelector('.cal-share');
    if (!sh) return;
    sh.onclick = function (ev) {
      ev.stopPropagation();
      var q = box._q || qianOf();
      track('share_click', { tool: 'starcal' });
      try {
        var cv = drawCalCard(q);
        cv.toBlob(function (blob) {
          if (!blob) return;
          var file = new File([blob], 'star-calendar.png', { type: 'image/png' });
          var shared = false;
          if (navigator.canShare && navigator.canShare({ files: [file] })) {
            navigator.share({ files: [file], title: '今日星历' }).then(function () { track('share_success', { tool: 'starcal', method: 'image_native' }); }, function () {});
            shared = true;
          }
          var url = URL.createObjectURL(blob);
          var ov = document.createElement('div');
          ov.style.cssText = 'position:fixed;inset:0;background:rgba(4,8,18,.8);display:grid;place-items:center;z-index:120;padding:16px';
          ov.innerHTML = '<div style="background:#151027;border:1px solid #2b2350;border-radius:16px;padding:14px;max-width:400px;width:100%;text-align:center">' +
            '<div style="color:#ece7f6;font-weight:700;margin-bottom:10px">你的今日星历</div>' +
            '<img src="' + url + '" style="width:100%;border-radius:12px;display:block">' +
            '<a href="' + url + '" download="star-calendar.png" style="display:block;margin-top:10px;padding:10px;border-radius:10px;background:linear-gradient(135deg,#f3d98b,#a78bfa);color:#241a05;font-weight:700;text-decoration:none">⬇ 保存图片</a>' +
            '<p style="font-size:11px;color:#9a8fb8;margin:8px 0 0">' + (shared ? '系统分享已唤起' : '长按图片也可保存/转发') + '</p>' +
            '<button style="margin-top:6px;background:none;border:0;color:#9a8fb8;cursor:pointer;font-size:13px">关闭</button></div>';
          document.body.appendChild(ov);
          ov.querySelector('button').onclick = function () { ov.remove(); };
          ov.onclick = function (e) { if (e.target === ov) ov.remove(); };
          track('share_success', { tool: 'starcal', method: 'image' });
        }, 'image/png');
      } catch (e) {
        var t = '我的今日星历【' + q[0] + '】' + q[2] + ' —— 宜' + q[3][0] + '，忌' + q[4] + '。撕一页你的 👉 ' + location.origin + '/tool/astro/';
        if (navigator.clipboard && navigator.clipboard.writeText)
          navigator.clipboard.writeText(t).then(function () { sh.textContent = '已复制 ✓'; track('share_success', { tool: 'starcal', method: 'copy' }); });
      }
    };
  }
  function mountStarCal() {
    var anchor = document.getElementById('compatBox') || document.getElementById('historyBox') || out;
    if (!anchor) return;
    var sec = document.createElement('section');
    sec.className = 'panel cal-panel';
    sec.id = 'starCal';
    var q = qianOf();
    var torn = tornToday();
    sec.innerHTML = '<h2 class="section-title">今日星历</h2>' +
      '<div class="cal-stack">' +
      todayCardHtml(q, !torn) +
      (torn ? '' :
        '<div class="cal-paper" id="calPaper" role="button" tabindex="0" aria-label="撕开今天的星历">' +
        '<div class="cal-head">' + calDateInfo(1).md + ' ' + calDateInfo(1).wk + ' · 昨日</div>' +
        '<div class="cal-body">「' + esc(qianOf(calDateInfo(1).key)[2]) + '」</div>' +
        '<div class="cal-tear-tip">↓ 撕开今天</div>' +
        '</div>') +
      '</div>' +
      (torn ? '<p class="cal-note">今天撕过了 · 明天来撕新的一页</p>' : '<p class="cal-note">每天一页 · 撕开才有今天的吉凶</p>');
    if (anchor.parentNode) anchor.parentNode.insertBefore(sec, anchor);
    sec._q = q;
    bindShare(sec);
    var paper = document.getElementById('calPaper');
    if (!paper) return;
    var torn = false;
    function doTear() {
      if (torn) return;
      torn = true;
      tearSound();
      paper.classList.add('tearing');
      track('generate_start', { tool: 'starcal' });
      setTimeout(function () {
        paper.remove();
        markTorn();
        var note = sec.querySelector('.cal-note');
        if (note) note.textContent = '今天撕过了 · 明天来撕新的一页';
        try { if (typeof window.__alNativeRefresh === 'function') window.__alNativeRefresh(); } catch (e) {}
        track('cal_torn', { tool: 'starcal', lv: q[0] });
      }, 750);
    }
    paper.addEventListener('click', doTear);
    paper.addEventListener('keydown', function (e) { if (e.key === 'Enter' || e.key === ' ') doTear(); });
  }
  /* 星穹氛围层：13 页共享一个 canvas 星空（纯装饰，见 /ambience.js） */
  (function ambience() {
    if (document.querySelector('script[src*="ambience"]')) return;
    var s = document.createElement('script');
    s.src = '/ambience.js?v=1'; s.defer = true;
    (document.head || document.body).appendChild(s);
  })();
  (function qrLib() {
    if (document.querySelector('script[src*="qrcode"]')) return;
    var s = document.createElement('script');
    s.src = '/qrcode.min.js'; s.defer = true;
    (document.head || document.body).appendChild(s);
  })();
  mountStarCal();

  // ── 运势邮件提醒（留存通道 2026-10-31）：所有星座页共享一个订阅卡，双确认 + 一键退订 ──
  (function subscribeCard() {
    var footer = document.querySelector('.site-footer');
    if (!footer || document.getElementById('subCard')) return;
    var box = document.createElement('section');
    box.className = 'panel'; box.id = 'subCard';
    box.style.marginBottom = '18px';
    box.innerHTML =
      '<h2 class="section-title">每日运势提醒</h2>' +
      '<p class="muted" style="font-size:13px">每天上午一封邮件，提醒你来看 ' + (NAME[sign] ? NAME[sign] : '') + '最新运势。' +
      '需要先点确认邮件才算订阅，随时可在邮件底部一键退订。</p>' +
      '<div style="display:flex;gap:8px;flex-wrap:wrap;margin-top:8px">' +
      '<input id="subEmail" type="email" placeholder="you@example.com" style="flex:1;min-width:220px;padding:10px 12px;border:1px solid #343946;border-radius:8px;background:#12141a;color:#eceef2;font-family:inherit">' +
      '<button class="ghost" id="subBtn" style="padding:10px 16px">订阅提醒</button></div>' +
      '<div id="subMsg" class="muted" style="font-size:12px;margin-top:8px;min-height:18px"></div>';
    footer.parentNode.insertBefore(box, footer);
    var btn = document.getElementById('subBtn');
    if (btn) btn.onclick = async function () {
      var em = document.getElementById('subEmail');
      var msg = document.getElementById('subMsg');
      var v = em && em.value.trim();
      if (!v || !/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(v)) { msg.textContent = '请填写有效邮箱'; msg.style.color = '#f87171'; return; }
      btn.disabled = true; msg.style.color = ''; msg.textContent = '提交中…';
      try {
        var r = await fetch('/api/astro/subscribe', { method: 'POST', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ email: v, sign: sign || 'aries' }) });
        var d = await r.json();
        if (d.ok) { msg.style.color = '#34d399'; msg.textContent = d.note || '确认邮件已发送，请到邮箱点确认。'; track('subscribe', { sign: sign }); }
        else { msg.style.color = '#f87171'; msg.textContent = d.error || '订阅失败，请稍后再试'; }
      } catch (e) { msg.style.color = '#f87171'; msg.textContent = '网络异常：' + e.message; }
      finally { btn.disabled = false; }
    };
  })();

  if (!sign) sign = sel ? sel.value : 'libra';
  if (sel) sel.value = sign;
  document.querySelectorAll('.sign[data-sign]').forEach(function (a) {
    a.classList.toggle('on', a.getAttribute('data-sign') === sign);
  });
  loadCache();
  renderHistory();
  track('page_view', { sign: sign, page: body.getAttribute('data-page') || 'home' });
})();
