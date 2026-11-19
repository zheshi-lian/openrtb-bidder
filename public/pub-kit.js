/* pub-kit.js —— 媒体接入的唯一客户端事实源
 *
 * 解决走查里最伤人的三件事：
 *   ① 三个页面各写一套步骤（7 步 / 6 步 / 6 步且名字不同）→ 这里只保留一套 6 步。
 *   ② Web 站点被指到「原生 SDK」文档 → 第 4 步按应用平台自动选 /publisher.html 或 /sdk-guide.html。
 *   ③ 复制到的代码直接调用 平台.xxx → ReferenceError；这里生成的代码一律先进 平台.cmd 队列。
 *
 * 用法：
 *   PubKit.steps('pubSteps', 'unit');           // 渲染统一进度条
 *   PubKit.reviewBanner('pubReview');           // 待审/驳回提示
 *   PubKit.snippet(unit);                       // 生成可复制代码
 *   PubKit.apiSnippet(unit);                    // 纯 API 接入样例（桌面/CLI/AI 编程环境）
 *   PubKit.nbr(3, {code:'BOT_SIG_NO_OS'});      // nbr → 人话
 */
window.PubKit = (function () {
  'use strict';

  var BASE = (location && location.origin && /^https?:/.test(location.origin)) ? location.origin : 'https://dellai.xyz';

  // 唯一 6 步：所有页面都从这里取，禁止再手写第 7 步
  var STEPS = [
    { id: 'signup', title: '入驻与密钥', hint: '拿到 publishable_key（前端）与 api_key（服务端）', href: '/pub-account.html' },
    { id: 'app', title: '添加应用', hint: 'Web 填站点域名；App 填包名 / Bundle ID', href: '/ad_units.html#app' },
    { id: 'unit', title: '创建广告单元', hint: '默认激励视频 rewarded；字段已按最优值预填，创建即拿 au_xxx', href: '/ad_units.html#create' },
    { id: 'sdk', title: '接入 SDK / 埋点', hint: 'Web 贴 div；激励视频用 load/show', href: '/publisher.html#platform' },
    { id: 'check', title: '集成自检', hint: '确认 /ssp/bid 有请求、有胜出', href: '/integrity.html' },
    { id: 'pay', title: '收款与结算', hint: '填收款信息，收益满额可申请出款', href: '/pub-account.html#pay' }
  ];

  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }
  function $(el) { return typeof el === 'string' ? document.getElementById(el) : el; }
  function injectCss() {
    if (document.getElementById('pk-css')) return;
    var st = document.createElement('style');
    st.id = 'pk-css';
    st.textContent = [
      '.pk-steps{display:grid;grid-template-columns:repeat(6,minmax(0,1fr));gap:8px;margin:10px 0 6px}',
      '@media(max-width:900px){.pk-steps{grid-template-columns:repeat(3,minmax(0,1fr))}}',
      '@media(max-width:560px){.pk-steps{grid-template-columns:repeat(2,minmax(0,1fr))}}',
      '.pk-step{display:block;padding:9px 10px;border:1px solid #2a2e3a;border-radius:9px;background:#12141a;text-decoration:none;color:#a5aab5;min-height:70px}',
      '.pk-step b{display:inline-flex;width:19px;height:19px;border-radius:50%;background:#1e2129;color:#c4b5fd;font-size:11px;align-items:center;justify-content:center;margin-right:6px}',
      '.pk-step span{font-size:12.5px;font-weight:700;color:#d6d9e0}',
      '.pk-step small{display:block;margin-top:5px;font-size:11px;line-height:1.55;color:#7d8caa}',
      '.pk-step:hover{border-color:#8b5cf6;background:#10203a}',
      '.pk-step.cur{border-color:#8b5cf6;background:rgba(167,139,250,.12);box-shadow:0 0 0 1px rgba(167,139,250,.25) inset}',
      '.pk-step.cur b{background:#8b5cf6;color:#fff}',
      '.pk-step.done b{background:#1f6f4a;color:#d1fae5}',
      '.pk-cur{display:flex;align-items:center;gap:10px;flex-wrap:wrap;padding:10px 12px;border:1px solid #2a2e3a;border-radius:9px;background:#12141a;margin:10px 0}',
      '.pk-cur-n{flex:none;font-size:11.5px;font-weight:700;color:#fff;background:#8b5cf6;border-radius:999px;padding:3px 9px}',
      '.pk-cur-b{flex:1;min-width:200px;line-height:1.5}',
      '.pk-cur-b b{display:block;font-size:13px;color:#eceef2}',
      '.pk-cur-b small{display:block;font-size:11.5px;color:#9aa0ad;margin-top:2px}',
      '.pk-cur-go,.pk-cur-all{flex:none;font-size:12px;text-decoration:none;padding:5px 10px;border-radius:6px;border:1px solid #343946;color:#a78bfa}',
      '.pk-cur-go{background:#15171f;border-color:#8b5cf6}',
      '.pk-cur-all{color:#9aa0ad}',
      '.pk-cur-go:hover,.pk-cur-all:hover{border-color:#8b5cf6;color:#a78bfa}',
      '.pk-note{margin:2px 0 10px;font-size:12px;color:#9aa0ad;line-height:1.7}',
      '.pk-banner{border-radius:9px;padding:10px 12px;font-size:12.5px;line-height:1.75;margin:10px 0}',
      '.pk-banner.warn{border:1px solid #7c5a12;background:rgba(245,158,11,.10);color:#fbbf24}',
      '.pk-banner.bad{border:1px solid #7f1d1d;background:rgba(239,68,68,.10);color:#fca5a5}',
      '.pk-banner.ok{border:1px solid #14532d;background:rgba(34,197,94,.08);color:#86efac}',
      '.pk-banner a{color:#a78bfa}',
      '.pk-kv{font-family:ui-monospace,Menlo,Consolas,monospace;background:#0c0d12;border:1px solid #23262f;border-radius:6px;padding:2px 6px;color:#7ee787}'
    ].join('\n');
    document.head.appendChild(st);
  }

  // ── 统一进度条 ─────────────────────────────────────────────
  function steps(el, currentId, opts) {
    injectCss();
    el = $(el);
    if (!el) return;
    opts = opts || {};
    var done = opts.done || {};
    var list = opts.steps || STEPS;
    var html = '<div class="pk-steps">';
    for (var i = 0; i < list.length; i++) {
      var s = list[i];
      var cls = 'pk-step' + (s.id === currentId ? ' cur' : '') + (done[s.id] ? ' done' : '');
      var href = (opts.hrefs && opts.hrefs[s.id]) || s.href;
      html += '<a class="' + cls + '" data-step="' + esc(s.id) + '" href="' + esc(href) + '">' +
        '<b>' + (i + 1) + '</b><span>' + esc(s.title) + '</span><small>' + esc(s.hint) + '</small></a>';
    }
    html += '</div>';
    if (opts.note !== false) {
      html += '<div class="pk-note">顺序即心智：<b>应用 → 广告单元 → 埋码 → 自检 → 收款</b>。' +
        '「品类模板 / Waterfall」是可选优化，不是接入前置条件；完整清单只有这一套 6 步。</div>';
    }
    el.innerHTML = html;
    routeSdkStep(el, opts);
  }

  // ── 当前步骤（非概览页只用这一条，不再重复渲染完整 6 步）──────
  // 完整清单的唯一宿主是「概览 / 报表 · 上手引导」（Onboarding.mount）。
  // 应用、接入、自检页只需要回答「我现在在哪一步、下一步点哪里」。
  function currentStep(el, currentId, opts) {
    injectCss();
    el = $(el);
    if (!el) return;
    opts = opts || {};
    var list = opts.steps || STEPS;
    var idx = -1;
    for (var i = 0; i < list.length; i++) {
      if (list[i].id === currentId) { idx = i; break; }
    }
    if (idx < 0) { el.innerHTML = ''; return; }
    var s = list[idx];
    var href = (opts.hrefs && opts.hrefs[s.id]) || s.href;
    var allHref = opts.fullHref || '/publisher_report.html#onb';
    el.innerHTML = '<div class="pk-cur">' +
      '<span class="pk-cur-n">第 ' + (idx + 1) + ' / ' + list.length + ' 步</span>' +
      '<div class="pk-cur-b"><b>' + esc(s.title) + '</b><small>' + esc(s.hint) + '</small></div>' +
      '<a class="pk-cur-go" data-step="' + esc(s.id) + '" href="' + esc(href) + '">本步操作 →</a>' +
      '<a class="pk-cur-all" href="' + esc(allHref) + '">查看完整 6 步清单 →</a>' +
      '</div>';
    routeSdkStep(el, opts);
  }

  // 第 4 步按应用平台自动选文档：有 Web 应用 → Web 接入；只有原生 → 原生 SDK
  var appsPromise = null;
  function loadApps() {
    if (appsPromise) return appsPromise;
    var token = '';
    try { token = (window.Auth && Auth.get && Auth.get() || {}).token || ''; } catch (e) {}
    if (!token) { appsPromise = Promise.resolve([]); return appsPromise; }
    appsPromise = fetch('/api/apps', { headers: { Authorization: 'Bearer ' + token } })
      .then(function (r) { return r.json(); })
      .then(function (d) { return Array.isArray(d) ? d : (Array.isArray(d && d.value) ? d.value : []); })
      .catch(function () { return []; });
    return appsPromise;
  }
  function routeSdkStep(el, opts) {
    loadApps().then(function (apps) {
      if (opts && opts.sdkHref) return;
      if (!apps || !apps.length) return;
      var hasWeb = apps.some(function (a) { return String(a.platform || '').toLowerCase() === 'web'; });
      var href = hasWeb ? '/publisher.html#platform' : '/sdk-guide.html';
      var a = el.querySelector('[data-step="sdk"]');
      if (a) {
        a.href = href;
        a.title = hasWeb ? '检测到你注册的是 Web 应用 → 进 Web 接入引导' : '检测到你注册的是原生 App → 进原生 SDK 文档';
      }
    });
  }

  // ── 审核状态横幅 ───────────────────────────────────────────
  function boot(domain) {
    if (!domain) return Promise.resolve(null);
    var key = 'pk_boot_' + domain;
    try {
      var raw = sessionStorage.getItem(key);
      if (raw) { var o = JSON.parse(raw); if (o && (Date.now() - o.t < 60000)) return Promise.resolve(o.d); }
    } catch (e) {}
    return fetch('/api/publisher/boot?domain=' + encodeURIComponent(domain))
      .then(function (r) { return r.json(); })
      .then(function (d) {
        try { sessionStorage.setItem(key, JSON.stringify({ t: Date.now(), d: d })); } catch (e) {}
        return d;
      })
      .catch(function () { return null; });
  }
  function reviewBanner(el, domain) {
    injectCss();
    el = $(el);
    if (!el) return Promise.resolve(null);
    var dom = domain;
    if (!dom) {
      try { var m = (window.Auth && Auth.get && Auth.get()) || {}; if (m.type === 'publisher') dom = m.scope; } catch (e) {}
    }
    if (!dom) { el.innerHTML = ''; return Promise.resolve(null); }
    return boot(dom).then(function (d) {
      if (!d || d.error) { el.innerHTML = ''; return d; }
      var st = String(d.review_status || 'approved');
      if (st === 'pending') {
        el.innerHTML = '<div class="pk-banner warn"><b>账号待审核（不影响接入）</b>：你现在就可以建应用、建广告单元、埋码并产生收益。' +
          '审核通过后结算流程会更顺；如需加急，联系运营并提供域名 <span class="pk-kv">' + esc(dom) + '</span>。</div>';
      } else if (st === 'rejected') {
        el.innerHTML = '<div class="pk-banner bad"><b>账号被驳回，库存已停止售卖</b>：' + esc(d.review_note || '未填写原因') +
          '<br>整改后请到 <a href="/pub-account.html">账户 / 结算</a> 查看进度或联系运营复核。</div>';
      } else {
        el.innerHTML = '';
      }
      return d;
    });
  }

  // ── nbr / 原因码 → 人话 ────────────────────────────────────
  var NBR = {
    0: ['未知', '平台没有给出具体原因，先看自检页的请求记录。'],
    1: ['请求格式错误', 'OpenRTB 请求不合法：检查 imp / site / device 字段。'],
    2: ['无出价（No Bid）', '链路是通的，只是这次没有需求方出价：底价可能过高、品类/地域暂无预算，或新单元还没积累数据。把底价设为 0 先验证填充。'],
    3: ['无效请求', '常见于反作弊拦截、品牌安全、账户余额/预算不足。看响应 ext.reasons / ext.hint。'],
    4: ['请求超时', '本次竞价未在 tmax 内完成，可重试。'],
    5: ['出价过低', '有需求方，但出价没到底价。'],
    6: ['尺寸不匹配', '广告位尺寸与创意尺寸不匹配。'],
    7: ['不支持', '该广告形态/协议暂不支持。'],
    8: ['限流/容量保护', '平台主动降载，稍后重试。'],
    9: ['广告单元无效', 'ad_unit_id 不存在或不属于当前媒体域名。到 /ad_units.html 复制本域名的 ID。']
  };
  var CODE = {
    AD_UNIT_UNKNOWN: '平台没有这个 ad_unit_id：多半是复制少了几位，或单元还没创建成功。',
    AD_UNIT_MISMATCH: '这个 ad_unit_id 属于另一个媒体域名：广告单元不能跨域名混用。',
    BOT_SIG_NO_OS: 'SDK 没传 device.os（WebView/隐私浏览器常见）。这是提醒，不会拦截。',
    BOT_SIG_NO_SIZE: 'SDK 没传 device.w/h。这是提醒，不会拦截。',
    BOT_SIG_INVALID_IP: '请求来自本机/内网 IP（联调常见）。这是提醒，不会拦截。',
    BOT_SIG_UA: 'UA 明确命中爬虫/自动化特征，会被拦截。',
    BOT_SIG_SUSPECT_ID: '设备 ID 是 test/全 0 等可疑值，会被拦截。',
    REWARD_URL_MISSING: '没配 rewardUrl：SDK 只登记观看信号，不会发奖。生产必须由你的服务端签名回调 /s2s/reward。',
    INCOMPLETE_WATCH: '观看时长不足，服务端拒绝发奖。',
    TOKEN_ALREADY_SETTLED: '这次曝光已经结算过，不能重复领奖。',
    NO_IMPRESSION: '平台查不到这次曝光：impid 不对，或广告根本没 fill。'
  };
  function nbr(code, ext) {
    ext = ext || {};
    if (ext.code && CODE[ext.code]) return { title: (NBR[code] || NBR[0])[0], hint: CODE[ext.code] };
    var row = NBR[code] || NBR[0];
    return { title: row[0], hint: row[1] };
  }

  // ── 代码生成（与 routes_ad_units.js buildAdUnitSnippet 逐行对齐；冲突时以服务端为权威）──
  // P1（2026-11-03 全站走查）：此前兜底版写死 ?v=2.1.2、不带媒体品类、rewardUrl 是占位符——
  // 服务端 2026-10-27 修掉的「无品类 → cat_mismatch 0 填充」坑会从「复制接入代码」通道复活，
  // 且 server.js 对 ?v= 版本资源回 immutable 一年缓存，旧版本号会把旧 SDK 钉死在浏览器。
  function snippet(u) {
    if (!u) return '';
    u = typeof u === 'string' ? { ad_unit_id: u } : u;
    var id = String(u.ad_unit_id || u.adUnit || '');
    var fmt = String(u.format || u.adFormat || 'rewarded').toLowerCase();
    var f = Number(u.floor_cny != null ? u.floor_cny : u.floor);
    var floor = (isFinite(f) && f >= 0) ? f : 0;
    var cat = String(u.cat || '').trim().toLowerCase();
    var catNote = cat ? '' : '\n<!-- ⚠ 该媒体尚未申报品类：先到「账户与结算」补填，否则非「不限」计划不会投你。 -->';
    var sdk = BASE + '/pub_sdk.js?v=stable'; // 稳定指针：服务端 302 到当前版本，升级 SDK 不用改已贴出的代码
    if (fmt === 'rewarded') {
      return '<!-- 激励视频 · 指令式接入（全站只引一次 SDK，不需要放 div） -->' + catNote + '\n' +
        '<script>window.平台 = window.平台 || { cmd: [] };</script>\n' +
        '<script async src="' + sdk + '"></script>\n' +
        '<button id="unlockBtn" disabled>看一段视频，解锁奖励</button>\n' +
        '<script>\n' +
        '  // SDK 异步加载：必须先把回调塞进 平台.cmd 队列，直接调用 平台.xxx 会 ReferenceError\n' +
        '  平台.cmd.push(function () {\n' +
        "    // ① 发奖通道：默认走平台同源中继 " + BASE + "/api/astro/reward（api_key 平台代持代签，联调零后端）；\n" +
        "    //    上生产流量前按 PUBLISHER-GUIDE「迁移到自建」换成你的服务端 HMAC 回调，绝不要把 api_key 带到浏览器。\n" +
        "    平台.configure({ rewardUrl: '" + BASE + "/api/astro/reward' });\n" +
        "    // ② 创建广告对象（floor 已按底价填入；0 = 不设底价；cat = 媒体申报品类）\n" +
        "    var rwAd = 平台.createRewardedAd({ adUnit: '" + id + "', floor: " + floor + (cat ? ", cat: '" + cat + "'" : '') + ", placement: 'unlock' });\n" +
        "    rwAd.load().then(function (ready) { document.getElementById('unlockBtn').disabled = !ready; });\n" +
        "    document.getElementById('unlockBtn').onclick = function () {\n" +
        '      rwAd.show().then(function (r) {\n' +
        '        if (r.granted) { /* 发奖成功：unlockReward(); */ }\n' +
        "        else console.warn('未发奖：', r.reason);\n" +
        '      });\n' +
        '    };\n' +
        '  });\n' +
        '</script>\n' +
        '<!-- 没配 rewardUrl 时 SDK 只返回 granted:false，不会假装发奖。默认 rewardUrl 是平台同源中继（联调零后端）；生产请迁移到自建 HMAC 服务，绝不要把 api_key 带到浏览器。 -->';
    }
    return '<!-- 声明式接入：广告就渲染在这个 div 的位置（banner / 信息流 / 原生） -->' + catNote + '\n' +
      '<div class="ad-slot" data-ad-unit="' + id + '" data-format="' + fmt + '" data-floor="' + floor + '"' + (cat ? ' data-cat="' + cat + '"' : '') + '></div>\n' +
      '<script async src="' + sdk + '"></script>';
  }

  function previewUrl(u) {
    if (!u) return '/unit-preview.html';
    u = typeof u === 'string' ? { ad_unit_id: u } : u;
    return '/unit-preview.html?au=' + encodeURIComponent(u.ad_unit_id || '') +
      '&format=' + encodeURIComponent(u.format || 'rewarded') +
      '&floor=' + encodeURIComponent(u.floor_cny != null ? u.floor_cny : 0);
  }

  // ── 纯 API 接入样例（2026-11-20 · 桌面/CLI/AI 编程环境，无浏览器无 SDK）──
  // 终端类媒体不跑 pub_sdk：一次 POST /ssp/bid → native JSON 自带完整 clickUrl/impTrackers。
  // 完整形态与纪律见 docs/AI-ENV-PUBLISHER-PLAYBOOK-20261120.md；参考实现 sdk/cli-demo/agent-cli-demo.js。
  function apiSnippet(u) {
    if (!u) return '';
    u = typeof u === 'string' ? { ad_unit_id: u } : u;
    var id = String(u.ad_unit_id || u.adUnit || '');
    var f = Number(u.floor_cny != null ? u.floor_cny : u.floor);
    var floor = (isFinite(f) && f >= 0) ? f : 1;
    var cat = String(u.cat || '').trim().toLowerCase() || 'ai_coding';
    return '// 终端/桌面纯 API 接入（Node 18+ 零依赖）。纪律：bidfloor 单位=元/千次；\n' +
      '// cat 必须与媒体申报品类一致（cat_mismatch 会 0 填充）；曝光 GET impTrackers，\n' +
      '// 点击=浏览器打开 clickUrl（自带 cid/imp/pub，302 跳落地页），勿代码内记账。\n' +
      'const r = await fetch("' + BASE + '/ssp/bid", { method: "POST", headers: { "Content-Type": "application/json" },\n' +
      '  body: JSON.stringify({ id: "cli-1", at: 2, cur: ["CNY"],\n' +
      '    imp: [{ id: "imp1", bidfloor: ' + floor + ', ext: { ad_unit_id: "' + id + '", ad_type: "native", cat: "' + cat + '" } }],\n' +
      '    site: { domain: "your.domain" },\n' +
      '    device: { ua: "YourAgent/1.0", os: "Windows", devicetype: 2, w: 1920, h: 1080 } }) });\n' +
      'const j = await r.json();\n' +
      'const b = (j.seatbid || [])[0] && j.seatbid[0].bid[0];\n' +
      'if (!b) return console.log("no-fill", j.nbr, j.ext && j.ext.hint);   // nbr 人话见 PubKit.nbr\n' +
      'if (b.ext.adm_type === "native_json") {\n' +
      '  const n = JSON.parse(b.adm);                                       // {title, body, cta, clickUrl, impTrackers}\n' +
      '  console.log("▸ [赞助·广告]", n.title, "—", n.body, "『" + n.cta + "』");\n' +
      '  (n.impTrackers || []).forEach(u => fetch(u).catch(() => {}));      // 曝光\n' +
      '  // 点击：用系统浏览器打开 n.clickUrl（/ssp/click 记账 + 302 跳落地页）\n' +
      '} else {\n' +
      '  console.log("[TEST] 测试位接入成功（au_test_* 恒填充不计费，上线前换真实单元）");\n' +
      '}';
  }

  function copy(text, btn) {
    function done() {
      if (!btn) return;
      var old = btn.textContent;
      btn.textContent = '已复制';
      btn.classList.add('done');
      setTimeout(function () { btn.textContent = old; btn.classList.remove('done'); }, 1600);
    }
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(text).then(done).catch(function () { fallback(); });
    } else { fallback(); }
    function fallback() {
      var ta = document.createElement('textarea');
      ta.value = text; ta.style.position = 'fixed'; ta.style.left = '-9999px';
      document.body.appendChild(ta); ta.select();
      try { document.execCommand('copy'); done(); } catch (e) { alert('复制失败，请手动选择代码'); }
      document.body.removeChild(ta);
    }
  }

  return {
    STEPS: STEPS,
    steps: steps,
    currentStep: currentStep,
    boot: boot,
    reviewBanner: reviewBanner,
    nbr: nbr,
    snippet: snippet,
    apiSnippet: apiSnippet,
    previewUrl: previewUrl,
    copy: copy,
    esc: esc,
    base: BASE
  };
})();
