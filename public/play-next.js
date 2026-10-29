/* play-next.js —— 「接下来玩什么」跨产品星门（2026-10-27）
 *
 * 为什么有这个文件：走查发现 4/5 条广告计划的落地页是"从 A 页回 A 页"（自循环），
 * 目录页 CTR≈2% —— 产品之间的导流基本为零。本文件在每款产品的结果区尾部
 * 挂一条极简"星门"：随机 2-3 个其他产品的深链，点击走 data-product →
 * track.js 的 product_click 平台埋点（应用/产品键归因），目录与互推效果在
 * /pub-apps.html 与漏斗报表里直接可见。
 *
 * 用法：<script src="/play-next.js?v=1" defer></script>（挂载点见 MOUNT）
 */
(function () {
  'use strict';
  var PRODUCTS = [
    { id: 'astrology-app', emoji: '✦', name: 'AI 星盘相位', line: '今天的心理破局报告', href: '/tool/astrology.html' },
    { id: 'astrology-seo', emoji: '☾', name: '12 星座站', line: '吉凶预警与星座速配', href: '/tool/astro/' },
    { id: 'ziwei', emoji: '☯', name: 'AI 紫微斗数', line: '一张命盘看十年大运', href: '/tool/ziwei.html' },
    { id: 'tarot', emoji: '🔮', name: 'AI 塔罗', line: '抽今天的牌，翻面即解读', href: '/tool/tarot.html' },
    { id: 'image', emoji: '◈', name: 'AI 文生视频', line: '一句话生成 5 秒成片', href: '/tool/image-tool.html' },
    { id: 'writing', emoji: '✎', name: 'AI 写作助手', line: '小红书/邮件/口播直接出稿', href: '/tool/writing-assistant.html' },
    { id: 'homework', emoji: '▤', name: '家庭作业本', line: '作业自动拆成家庭日历', href: '/tool/homework.html' }
  ];
  // 当前页排除（由 body[data-next-exclude] 指定，默认按路径推断）
  var here = location.pathname;
  var EXCLUDE = { '/tool/astrology.html': 'astrology-app', '/tool/ziwei.html': 'ziwei', '/tool/tarot.html': 'tarot',
    '/tool/image-tool.html': 'image', '/tool/writing-assistant.html': 'writing', '/tool/homework.html': 'homework' };
  var selfId = document.body.getAttribute('data-next-exclude') || EXCLUDE[here] || (here.indexOf('/astro/') === 0 ? 'astrology-seo' : '');

  var STYLE_ID = 'play-next-style';
  if (!document.getElementById(STYLE_ID)) {
    var st = document.createElement('style');
    st.id = STYLE_ID;
    st.textContent =
      '.pnx{max-width:720px;margin:26px auto 0;padding:0 4px;font:15px/1.6 "Montserrat",-apple-system,BlinkMacSystemFont,"Segoe UI","PingFang SC","Microsoft YaHei",sans-serif}' +
      '.pnx-t{font-size:12px;letter-spacing:.14em;color:#9aa0ad;text-align:center;margin-bottom:10px}' +
      '.pnx-row{display:flex;gap:10px;flex-wrap:wrap;justify-content:center}' +
      '.pnx a{display:flex;align-items:center;gap:9px;min-width:180px;flex:1;max-width:260px;' +
      'padding:11px 14px;border-radius:13px;border:1px solid rgba(167,139,250,.22);' +
      'background:linear-gradient(160deg,rgba(167,139,250,.07),rgba(196,181,253,.04));' +
      'color:#eceef2;text-decoration:none;transition:.18s}' +
      '.pnx a:hover{transform:translateY(-2px);border-color:rgba(167,139,250,.55)}' +
      '.pnx .i{font-size:19px}.pnx .n{font-size:13px;font-weight:700}.pnx .l{font-size:11px;color:#9aa0ad}' +
      '@media(max-width:520px){.pnx a{max-width:none}}';
    document.head.appendChild(st);
  }

  var pool = PRODUCTS.filter(function (p) { return p.id !== selfId; });
  // 轻洗牌：按"日期+产品"确定性轮换，同一天同一页看到的是同一组（稳定、可复盘）
  var day = new Date().toISOString().slice(0, 10);
  var seed = 0;
  for (var i = 0; i < day.length; i++) seed = (seed * 31 + day.charCodeAt(i)) >>> 0;
  pool = pool.map(function (p, idx) { return { p: p, k: (seed * (idx + 7)) % 997 }; })
    .sort(function (a, b) { return a.k - b.k; }).map(function (x) { return x.p; });
  var picks = pool.slice(0, 3);

  function mount() {
    var el = document.createElement('div');
    el.className = 'pnx';
    el.setAttribute('data-next', '1');
    el.innerHTML = '<div class="pnx-t">— 接下来玩什么 —</div><div class="pnx-row">' +
      picks.map(function (p) {
        return '<a href="' + p.href + '" data-product="' + p.id + '"><span class="i">' + p.emoji + '</span>' +
          '<span><span class="n">' + p.name + '</span><br><span class="l">' + p.line + '</span></span></a>';
      }).join('') + '</div>';
    var anchor = document.querySelector('.al-ad') || document.getElementById('applink-nav');
    if (anchor && anchor.parentNode) anchor.parentNode.insertBefore(el, anchor);
    else document.body.appendChild(el);
    el.addEventListener('click', function (e) {
      var a = e.target && e.target.closest ? e.target.closest('a[data-product]') : null;
      if (!a) return;
      try { if (window.alTrack) window.alTrack('product_click', { product: a.getAttribute('data-product'), from: 'play-next' }); } catch (err) {}
    });
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', mount);
  else mount();
})();
