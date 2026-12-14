/* house-ad.js —— 站内推广位（自有产品，不接第三方广告网络）
 *
 * 为什么不是"空着等联盟"：本站 .al-slot 走的是自有 DSP，没有 campaign 时是 no_fill，
 * 版位上会留下一个「广告」标签配空气。house ad 把这块位置换成自家真实可用的免费产品，
 * 不产生收入，但能把"版位有没有人看、有没有人点"变成可量化的数字——这是接联盟前唯一能做的事。
 *
 * 用法：页面 </body> 前加 <script src="/house-ad.js?v=1" defer></script>
 *   · 页面里已有 <aside class="house-ad">（25 个星座页）→ 就地替换内容，保留外壳与位置；
 *   · 页面里有 <div data-house-ad="1"></div> → 往这个容器里渲染；
 *   · 两者都没有 → 不注入（工具页布局各不相同，不乱插）。
 * 创意按页面路径做确定性轮换：同一页每次打开看到的是同一组，不同页不同组，
 *   且不会推当前正在看的那个页面（避免"点进去还是这里"）。
 * 埋点走 track.js 的 window.alTrack：曝光 house_ad_view、点击 product_click(from:'house-ad')，
 *   与 play-next.js / tool-cta.js 同一套归因口径；?notrack=1 由 track.js 统一关闭。
 */
(function () {
  'use strict';
  var VER = 'ha1';

  // 创意库：只放站内真实存在、免注册可用的页面。加新创意就加一行，不用改渲染逻辑。
  //   tags 决定它适合出现在哪类页面：astro=星座/运势页、consumer=其他免费工具页、dev=接入与文档页。
  //   在星座页推「OpenRTB 接入文档」等于把广告位送空——流量页的读者不是开发者。
  var CREATIVES = [
    { id: 'free-tools', href: '/free-tools.html', title: '全部免费 AI 工具', tags: ['astro', 'consumer'],
      desc: '文案、塔罗、星座、图片生成，免注册直接用。', cta: '打开免费产品目录' },
    { id: 'astro', href: '/tool/astro/', title: '12 星座 · 本月运势', tags: ['astro', 'consumer'],
      desc: '每月初自动更新，每个星座一页，含事业 / 感情 / 财运与幸运元素。', cta: '看本月运势' },
    { id: 'tarot', href: '/tool/tarot.html', title: 'AI 塔罗 · 每日一抽', tags: ['astro', 'consumer'],
      desc: '每天抽一张牌，看今日提示与可执行的一条建议。', cta: '抽一张' },
    { id: 'star-cal', href: '/tool/star-cal.html', title: '每日星签 · 撕一页', tags: ['astro', 'consumer'],
      desc: '一天一句，打开就看完，不用登录。', cta: '撕一页' },
    { id: 'app-report', href: '/app-report.html', title: '你在做出海 App？', tags: ['dev'],
      desc: '输入包名，查它接了哪些广告 SDK、授权了哪些变现平台。', cta: '查任意 App 的变现栈' },
    { id: 'seo-check', href: '/tool/seo-check.html', title: '落地页体检 · SEO / GEO', tags: ['dev'],
      desc: '给落地页做一次结构与可被抓取性检查，给出可执行的改法。', cta: '跑一次体检' },
    { id: 'docs', href: '/docs.html', title: 'OpenRTB / SDK 接入文档', tags: ['dev'],
      desc: '面向广告主与媒体开发者：测试单元、联调步骤、字段说明。', cta: '看接入文档' },
    { id: 'sdk-guide', href: '/sdk-guide.html', title: '原生 SDK 接入（iOS / Android）', tags: ['dev'],
      desc: '六端 SDK、版本校验与测试设备白名单，接入即可退款对账。', cta: '看 SDK 接入' }
  ];

  // 页面归类：由路径判定，不做内容研判
  function pageType(p) {
    if (/^\/(tool\/astro|astro|en\/horoscope)\//.test(p)) return 'astro';
    if (/^\/(docs|sdk-guide|app-report|product-spec|dsp|compliance|openapi|advanced)/.test(p) ||
      /^\/tool\/(seo-check|ecpm-score)\.html$/.test(p)) return 'dev';
    return 'consumer';
  }

  var STYLE_ID = 'house-ad-style';

  function injectStyle() {
    if (document.getElementById(STYLE_ID)) return;
    var st = document.createElement('style');
    st.id = STYLE_ID;
    st.textContent =
      '.house-ad{border:1px solid rgba(255,255,255,.10);border-radius:12px;padding:14px 16px;' +
      'margin:18px 0;background:rgba(255,255,255,.02);text-align:left}' +
      '.house-ad .ad-label{display:inline-block;font-size:10.5px;letter-spacing:.12em;' +
      'color:#8b93a7;border:1px solid rgba(255,255,255,.14);border-radius:999px;' +
      'padding:1px 8px;margin-bottom:10px}' +
      '.house-ad .ha-list{display:flex;flex-wrap:wrap;gap:14px}' +
      '.house-ad .ha-item{flex:1 1 240px;min-width:0}' +
      '.house-ad .ha-item+.ha-item{border-left:1px solid rgba(255,255,255,.08);padding-left:14px}' +
      '.house-ad .ha-item strong{display:block;font-size:13.5px;color:#e7e9ef;margin-bottom:4px}' +
      '.house-ad .ha-item p{margin:0 0 6px;font-size:12.5px;line-height:1.65;color:#9aa0ad}' +
      '.house-ad .ha-item a{font-size:12.5px;color:#c4b5fd;text-decoration:none;' +
      'border-bottom:1px solid rgba(167,139,250,.3)}' +
      '.house-ad .ha-item a:hover{color:#fff;border-bottom-color:rgba(167,139,250,.75)}' +
      '@media(max-width:560px){.house-ad .ha-item+.ha-item{border-left:0;padding-left:0;' +
      'border-top:1px solid rgba(255,255,255,.08);padding-top:10px}}';
    document.head.appendChild(st);
  }

  // 稳定哈希：同一路径永远选到同一组，避免刷新时文案跳动
  function hash(s) {
    var h = 2166136261;
    for (var i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = (h * 16777619) >>> 0; }
    return h >>> 0;
  }

  function isSelf(href, here) {
    if (href === here) return true;
    // /tool/astro/ 是目录：栏目首页推自己没意义，但具体星座页推栏目首页是合理的
    if (href.slice(-1) === '/' && href.length > 1) return here.indexOf(href) === 0;
    return false;
  }

  function pick(n) {
    var here = location.pathname.replace(/\/index\.html$/, '/');
    var type = pageType(here);
    var pool = CREATIVES.filter(function (c) {
      return !isSelf(c.href, here) && c.tags.indexOf(type) >= 0;
    });
    // 同类创意不够两条时退回全库（但仍排除自己），宁可相关度低也不空位
    if (pool.length < n) pool = CREATIVES.filter(function (c) { return !isSelf(c.href, here); });
    if (!pool.length) pool = CREATIVES.slice();
    var start = hash(here + '|' + VER) % pool.length;
    var out = [];
    for (var i = 0; i < Math.min(n, pool.length); i++) out.push(pool[(start + i) % pool.length]);
    return out;
  }

  function track(ev, props) {
    try { if (window.alTrack) window.alTrack(ev, props || {}); } catch (e) {}
  }

  function obsImpressions(root) {
    var items = root.querySelectorAll('[data-ha-id]');
    if (!items.length) return;
    function fire(el) {
      if (el.getAttribute('data-ha-seen') === '1') return;
      el.setAttribute('data-ha-seen', '1');
      track('house_ad_view', { product: el.getAttribute('data-ha-id'), from: 'house-ad', ver: VER });
    }
    if (!('IntersectionObserver' in window)) { Array.prototype.forEach.call(items, fire); return; }
    var io = new IntersectionObserver(function (entries) {
      entries.forEach(function (en) { if (en.isIntersecting) { fire(en.target); io.unobserve(en.target); } });
    }, { threshold: 0.5 });
    Array.prototype.forEach.call(items, function (el) { io.observe(el); });
  }

  /* 空槽位收尾：自有 DSP 无 campaign 时 .al-slot 是 no_fill，pub_sdk 会把这个槽隐藏（display:none +
   * 清空内容），但外层「广告 · 由 AppLink 提供」的标签还在页面上——一个广告标签配空气，
   * 比不放广告更差：读者会认为页面坏了。这里把整个外层（[aria-label="广告"]）在槽位空时收掉，
   * 并用 MutationObserver 盯着槽位：一旦之后填充成功（悬停回填 / 用户交互后出价）立即恢复外层。 */
  function sweepEmptySlots() {
    var slots = document.querySelectorAll('.al-slot[data-placement]');
    Array.prototype.forEach.call(slots, function (slot) {
      var wrap = slot.closest ? slot.closest('[aria-label="广告"]') : null;
      if (!wrap || wrap.getAttribute('data-ha-wrap') === VER) return;
      wrap.setAttribute('data-ha-wrap', VER);
      var booted = false;
      function sync() {
        // 判断依据只用「有没有渲染出子节点」：pub_sdk 的 collapse 会清空 innerHTML 并 display:none，
        // 回填时两者同时恢复，所以子节点数是最稳的信号（display 在部分页面被内联样式覆盖）。
        var empty = slot.children.length === 0;
        wrap.style.display = empty ? 'none' : '';
        if (!empty) wrap.setAttribute('data-ha-filled', '1');
      }
      function boot() {
        if (booted) return;
        booted = true;
        sync();
        if (window.MutationObserver) {
          try {
            new MutationObserver(sync).observe(slot, {
              attributes: true, attributeFilter: ['style', 'class'], childList: true, subtree: false
            });
          } catch (e) {}
        }
      }
      // 等 SDK 跑完首轮竞价再判（早于它会误杀：此时所有槽位都还没填充）
      // 任一槽位已渲染出内容 = SDK 已跑过一轮（async 的 pub_sdk 可能早于本脚本，事件就等不到了）
      if (window.__alSdkReady || document.querySelector('.al-slot[data-placement] > *')) boot();
      else {
        window.addEventListener('al-sdk-ready', boot, { once: true });
        setTimeout(boot, 3000);   // SDK 没加载/被拦时的兜底：3 秒后按现状收掉空位
      }
    });
  }

  function render(host) {
    var picks = pick(2);
    host.innerHTML =
      '<span class="ad-label">赞助 · 站内推荐</span><div class="ha-list">' +
      picks.map(function (c) {
        return '<div class="ha-item" data-ha-id="' + c.id + '">' +
          '<strong>' + c.title + '</strong><p>' + c.desc + '</p>' +
          '<a href="' + c.href + '" data-product="' + c.id + '" data-from="house-ad">' + c.cta + ' →</a>' +
          '</div>';
      }).join('') + '</div>';
    host.addEventListener('click', function (e) {
      var a = e.target && e.target.closest ? e.target.closest('a[data-product]') : null;
      if (!a) return;
      track('product_click', { product: a.getAttribute('data-product'), from: 'house-ad', ver: VER });
    });
    obsImpressions(host);
  }

  function mount() {
    var hosts = [];
    var existing = document.querySelectorAll('.house-ad');
    Array.prototype.forEach.call(existing, function (el) {
      if (el.getAttribute('data-house-ad') === VER) return;   // 已渲染过
      hosts.push(el);
    });
    var placeholders = document.querySelectorAll('[data-house-ad]');
    Array.prototype.forEach.call(placeholders, function (el) {
      if (hosts.indexOf(el) >= 0 || el.getAttribute('data-house-ad') === VER) return;
      if (el.children.length) return;                          // 作者自己填了内容就不动
      hosts.push(el);
    });
    injectStyle();
    hosts.forEach(function (host) {
      host.setAttribute('data-house-ad', VER);
      host.setAttribute('aria-label', '赞助 · 站内推荐');
      // 占位容器（工具页用的裸 div）不是 .house-ad 时补上 class，否则拿到的是无边框裸文本
      if (typeof host.className === 'string' && host.className.indexOf('house-ad') < 0) {
        host.className = (host.className ? host.className + ' ' : '') + 'house-ad';
      }
      render(host);
    });
    sweepEmptySlots();
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', mount);
  else mount();
})();
