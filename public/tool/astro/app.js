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
  // 健壮 JSON 读取：网关/CDN 偶发返回 HTML 错误页时，给用户可读文案而不是裸的解析错误
  //（2026-11-01 走查实测：Cloudflare 偶发 HTML 响应曾把 "Unexpected token '<'" 原样吐在页面上）
  function readJson(r) {
    return r.text().then(function (t) {
      var d = null;
      try { d = JSON.parse(t); } catch (e) { d = null; }
      if (!d) throw new Error('网络波动，请稍后重试');
      return { ok: r.ok, status: r.status, d: d };
    });
  }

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
    }).then(readJson)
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
    }).then(readJson)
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
          var msg = (why === 'ABANDONED' || why === 'INCOMPLETE_WATCH') ? '要看完整个视频才能解锁哦' : '广告未完成（' + why + '），稍后再试';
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
    }).then(readJson)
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

  // ── 分享（2026-10-31 诚实化重做）────────────────────────────────────────
  // 旧版病灶：分享即解锁——native 分享被【取消】也走 catch→copy→done→doUnlock()，
  // 桌面端没有系统分享面板更是点一下就解锁。用户裁决「分享是坏的」。
  // 第一性原理：分享是传播动作，客户端无法验证对方是否真的看到——假装校验就是造假。
  // 现在：分享 = 纯分享（系统分享/复制链接，如实反馈结果）；深度解析的唯一闸门 =
  // 激励视频（服务端发奖裁决），空拍/异常已有免费兜底，不拿假分享替代。
  function share() {
    var url = location.origin + '/tool/astro/' + sign + '.html';
    var title = NAME[sign] + TITLE[period];
    var text = result ? (result.replace(/\s+/g, ' ').slice(0, 90) + '…') : title;
    track('share_click', { sign: sign, period: period });
    function note(html) { shareNote = html; var m = $('shareMsg'); if (m) m.innerHTML = html; }
    function copied() {
      shared = true;
      track('share_success', { sign: sign, period: period, method: 'copy' });
      note('<div class="ok">链接已复制——去微信/小红书粘贴给朋友吧</div>');
      render();
    }
    function copy() {
      if (!navigator.clipboard) {
        note('<div class="ok">手动复制链接：<br><code>' + esc(url) + '</code></div>');
        shared = true; track('share_success', { sign: sign, period: period, method: 'manual' });
        return;
      }
      navigator.clipboard.writeText(title + '\n' + url).then(copied, function () {
        note('<div class="ok">手动复制链接：<br><code>' + esc(url) + '</code></div>');
      });
    }
    if (navigator.share) {
      // 只有用户真正完成系统分享才算 share_success；取消/失败只是无操作，不撒谎
      navigator.share({ title: title, text: text, url: url })
        .then(function () {
          shared = true;
          track('share_success', { sign: sign, period: period, method: 'native' });
          note('<div class="ok">已分享 ✓ 想发图更吸睛？点「生成分享图」。</div>');
          render();
        })
        .catch(function () { /* 用户取消是正常操作，不降级不诱导 */ });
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
    }).then(readJson)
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
        var d = null;
        try { d = await r.json(); } catch (e) { d = null; }
        if (!d) throw new Error('网络波动，请稍后重试');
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
