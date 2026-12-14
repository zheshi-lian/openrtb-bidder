/* tool-cta.js —— 流量页 → 免费 AI 工具 的单行入口（2026-12-04）
 *
 * 背景：免费工具（/tool/*）本身没有流量，只作为 LLM 可用性的验证面；
 *   有流量的是星座/塔罗这些 SEO 落地页。所以入口方向反过来：从流量页指向工具页。
 *   与 play-next.js 的区别：那个是随机 2–3 个产品卡（可能不出现工具），
 *   这里是固定一条细线入口，视觉权重低、不和产品卡抢位置。
 *
 * 用法：页面 </body> 前加 <script src="/tool-cta.js?v=1" defer></script>
 * 行为：插在 <main>（无 main 则 .wrap）末尾；/tool/* 页自身不插；
 *   点击走 track.js 的 product_click（from:'tool-cta'），与 play-next 同一套归因。
 */
(function () {
  'use strict';
  var here = location.pathname;
  // 工具页自己不需要导回去。注意不能用「以 /tool/ 开头就跳过」：
  //   /tool/astro/ 是星座站（12 个星座页，真正的流量页），不是工具本身。
  var SELF = ['/tool/astrology.html', '/tool/tarot.html', '/tool/ziwei.html', '/tool/image-tool.html',
    '/tool/writing-assistant.html', '/tool/seo-check.html', '/tool/ecpm-score.html',
    '/tool/star-cal.html', '/free-tools.html'];
  if (SELF.indexOf(here) >= 0) return;
  // 英文落地页（/en/horoscope/*）用英文文案：工具页本身只有中文，不假装是英文产品。
  var EN = here.indexOf('/en/') === 0;
  var TOOLS = EN ? [
    { id: 'astrology-app', href: '/tool/astrology.html', name: 'Psych Reading' },
    { id: 'tarot', href: '/tool/tarot.html', name: 'AI Tarot' },
    { id: 'writing', href: '/tool/writing-assistant.html', name: 'Writing Assistant' },
    { id: 'ziwei', href: '/tool/ziwei.html', name: 'Zi Wei Dou Shu' }
  ] : [
    { id: 'astrology-app', href: '/tool/astrology.html', name: '星座心理版' },
    { id: 'tarot', href: '/tool/tarot.html', name: 'AI 塔罗' },
    { id: 'writing', href: '/tool/writing-assistant.html', name: '写作助手' },
    { id: 'ziwei', href: '/tool/ziwei.html', name: '紫微斗数' }
  ];
  var HEAD = EN ? '— Free AI tools (Chinese) —' : '— 免费 AI 工具 —';

  var STYLE_ID = 'tool-cta-style';
  if (!document.getElementById(STYLE_ID)) {
    var st = document.createElement('style');
    st.id = STYLE_ID;
    st.textContent =
      '.tcta{max-width:720px;margin:22px auto 8px;padding:0 4px;text-align:center;' +
      'font:13px/1.7 "Montserrat",-apple-system,BlinkMacSystemFont,"Segoe UI","PingFang SC","Microsoft YaHei",sans-serif;' +
      'color:#9aa0ad}' +
      '.tcta .k{letter-spacing:.14em;font-size:11.5px;margin-right:8px}' +
      '.tcta a{color:#c4b5fd;text-decoration:none;padding:2px 2px;border-bottom:1px solid rgba(167,139,250,.28)}' +
      '.tcta a:hover{color:#fff;border-bottom-color:rgba(167,139,250,.75)}' +
      '.tcta .sep{color:#4b5262;margin:0 7px}';
    document.head.appendChild(st);
  }

  function mount() {
    if (document.querySelector('[data-tool-cta]')) return;
    var el = document.createElement('div');
    el.className = 'tcta';
    el.setAttribute('data-tool-cta', '1');
    el.innerHTML = '<span class="k">' + HEAD + '</span>' + TOOLS.map(function (t) {
      return '<a href="' + t.href + '" data-product="' + t.id + '">' + t.name + '</a>';
    }).join('<span class="sep">·</span>');
    // 挂载点（2026-12-04 从页尾提到首屏）：
    //   星座页 / 英文运势页 = 运势生成区 .panel 之后（标题下方，不抢生成按钮的位置）；
    //   塔罗指南页 = 标题下的引言 p.sub 之后（那里没有 .panel）；
    //   都找不到时才退回页顶。原实现 appendChild 到 main/.wrap 末尾，入口全压在页脚上方。
    var host = document.querySelector('main') || document.querySelector('.wrap') || document.body;
    var anchor = host.querySelector('section.panel') || host.querySelector('p.sub') || host.querySelector('h1');
    if (anchor && anchor.parentNode) anchor.parentNode.insertBefore(el, anchor.nextSibling);
    else host.insertBefore(el, host.firstChild);
    el.addEventListener('click', function (e) {
      var a = e.target && e.target.closest ? e.target.closest('a[data-product]') : null;
      if (!a) return;
      try { if (window.alTrack) window.alTrack('product_click', { product: a.getAttribute('data-product'), from: 'tool-cta' }); } catch (err) {}
    });
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', mount);
  else mount();
})();
