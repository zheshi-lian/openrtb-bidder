/* ============================================================================
 * demo-roadmap.js · 「路线图：三条链路怎么咬合」共享组件（v2 2026-10-30 导航化）
 * ----------------------------------------------------------------------------
 * v1 的问题（用户走查两次指出）：链路按钮做的是「页面内过滤」——点了只把不属于该
 *   链路的内容置灰，看起来像链接实际不动窝，两次被误读成「权限不足被禁用」。
 * v2 改为【纯导航语义】：
 *   · 链路按钮 = <a> 直接跳转到该链路的演示页（advertiser/publisher/operations-demo）；
 *   · 当前页所属的链路高亮为「本页」，不再可点；
 *   · 「全部」= 回演示中心看全景（在演示中心本页时高亮不可点）；
 *   · 悬停按钮时下方说明区显示该链路的「人话 + 落表」预览，点击即走——预览归预览，
 *     导航归导航，绝不再动页面内容的可见性。
 * 用法（放在 nav.js 之后）：
 *   <div id="demo-roadmap" data-prefer="dev"      ← 本页所属链路（缺省 = 演示中心全景页）
 *        data-correspond-dev="..." data-correspond-adv="..." data-correspond-ops="...">
 * 目录真源：window.__APPLINK_DEMO（nav.js 顶部，links[].href 即各链路演示页）。
 * 样式：内联注入限定 #demo-rm 作用域，不依赖 design.css。
 * ==========================================================================*/
(function () {
  'use strict';

  var CSS = '' +
    '#demo-rm{border:1px solid #1e3a5f;border-radius:14px;padding:15px 17px;margin:0 0 4px;' +
      'background:linear-gradient(180deg,rgba(167,139,250,.08),transparent);' +
      'font:13px/1.72 "Montserrat",-apple-system,BlinkMacSystemFont,"Segoe UI","PingFang SC","Microsoft YaHei",sans-serif;color:#cbd8ee}' +
    '#demo-rm .rm-h{margin:0 0 6px;font-size:14.5px;font-weight:800;color:#eceef2;display:flex;align-items:center;gap:8px;flex-wrap:wrap}' +
    '#demo-rm .rm-h i{font-style:normal;font-size:11px;font-weight:700;color:#a78bfa;border:1px solid rgba(167,139,250,.35);' +
      'border-radius:999px;padding:1px 9px;background:rgba(139,92,246,.08)}' +
    '#demo-rm .rm-row{display:flex;gap:8px;flex-wrap:wrap;margin:11px 0 9px}' +
    '#demo-rm .rm-b{cursor:pointer;padding:6px 13px;border-radius:999px;font:600 12.5px/1.5 inherit;white-space:nowrap;' +
      'border:1px solid #23262f;background:rgba(167,139,250,.05);color:#a9c2e8;text-decoration:none;display:inline-block;transition:all .15s ease}' +
    '#demo-rm a.rm-b:hover{border-color:#8b5cf6;color:#ddd6fe;transform:translateY(-1px)}' +
    '#demo-rm .rm-b.on{background:linear-gradient(92deg,#8b5cf6,#8b5cf6);border-color:transparent;color:#fff;font-weight:800;cursor:default}' +
    '#demo-rm .rm-d{font-size:12.5px;line-height:1.85;color:#9db0d2}' +
    '#demo-rm .rm-d b{color:#eceef2;font-weight:700}' +
    '#demo-rm .rm-d .rm-t{display:inline-block;margin:0 4px;padding:0 7px;border-radius:999px;border:1px solid #2a3855;' +
      'color:#9aa0ad;font:600 11px/1.7 inherit}' +
    '@media(max-width:640px){#demo-rm{padding:13px 14px}#demo-rm .rm-b{padding:5px 11px;font-size:12px}}';

  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }

  function mount(host) {
    var cat = window.__APPLINK_DEMO;
    if (!cat || !cat.links || !cat.links.length) return;
    var prefer = host.getAttribute('data-prefer') || 'all';   // 本页所属链路（'all' = 演示中心全景页）
    var CORRESPOND = {};
    cat.links.forEach(function (l) { CORRESPOND[l.key] = host.getAttribute('data-correspond-' + l.key) || ''; });

    // 当前页路径匹配：本页所属的链路按钮高亮为「本页」，其余按钮 = 跳转链接
    var path = location.pathname.toLowerCase();
    var curKey = prefer;
    cat.links.forEach(function (l) {
      var base = String(l.href || '').split('#')[0].toLowerCase();
      if (base && path.indexOf(base) === 0) curKey = l.key;
    });

    var box = document.createElement('div');
    box.id = 'demo-rm';
    var btns = '';
    // 「全部」：全景页本身 → 高亮；链路页 → 跳回演示中心
    if (curKey === 'all') btns += '<span class="rm-b on" aria-current="page">全部 · 全景（本页）</span>';
    else btns += '<a class="rm-b" data-key="all" href="/demo.html" title="回演示中心看三条链路全景">全部 · 全景</a>';
    cat.links.forEach(function (l) {
      if (l.key === curKey) btns += '<span class="rm-b on" aria-current="page">' + esc(l.no + ' ' + l.short + '（本页）') + '</span>';
      else btns += '<a class="rm-b" data-key="' + esc(l.key) + '" href="' + esc(l.href) + '" title="跳转到：' + esc(l.title || l.short) + '">' + esc(l.no + ' ' + l.short) + '</a>';
    });
    var intro = cat.links.map(function (l) {
      return '<b>' + esc(l.no + ' ' + l.short) + '</b>（' + esc(l.outcome || '') + '）';
    }).join(' · ');
    box.innerHTML =
      '<h3 class="rm-h">三条链路怎么咬合 <i>点链路直达演示页</i></h3>' +
      '<div class="rm-d">整个平台只有<b>三条各自独立的链路</b>，共享同一套记账口径：' + intro +
        '。<b>点上面的链路直达对应演示页</b>，走完再回全景对全景。</div>' +
      '<div class="rm-row rm-btns">' + btns + '</div>' +
      '<div class="rm-d" id="demoRmDesc"></div>';
    if (host.parentNode) host.parentNode.replaceChild(box, host);
    else return;

    var descBox = document.getElementById('demoRmDesc');
    var btnEls = box.querySelectorAll('.rm-b');

    function descOf(k) {
      if (k === 'all') {
        return '<b>三条链路怎么咬合：</b>' + esc(cat.spine || '') +
          '<br><b>怎么看：</b>点链路直达对应演示页，走完一条再切另一条——看同一笔钱在对面怎么记账，' +
          '两处能对上，才是真的跑通。悬停按钮可先预览每条链路讲什么。';
      }
      var l = null;
      for (var i = 0; i < cat.links.length; i++) { if (cat.links[i].key === k) l = cat.links[i]; }
      if (!l) return '';
      var html = '<b>' + esc(l.no + ' ' + l.short) + '：</b>' + esc(l.desc) +
        '<br><b>人话：</b>' + esc(l.tell || '') +
        '<br><b>每一笔落在哪张表：</b><span class="rm-t">' + esc(l.table) + '</span>' +
        '<br><b>点击上方按钮直达该演示页 →</b>';
      return html;
    }
    function descCorrespond(k) {
      var html = descOf(k);
      var cor = CORRESPOND[k] || '';
      if (cor) html += '<br><b>本页对应：</b>' + esc(cor);
      return html;
    }

    // 预览：悬停链路按钮显示该链路说明（本页所属链路常驻显示），点击即跳转
    function showDesc(k) {
      if (descBox) descBox.innerHTML = (k === 'all' || k === curKey) ? descCorrespond(k === 'all' ? 'all' : k) : descOf(k);
    }
    for (var i = 0; i < btnEls.length; i++) {
      (function (el) {
        var k = el.getAttribute('data-key');
        el.addEventListener('mouseenter', function () { showDesc(k); });
        el.addEventListener('mouseleave', function () { showDesc(curKey); });
      })(btnEls[i]);
    }
    showDesc(curKey);
  }

  function boot() {
    if (document.getElementById('demo-rm')) return;
    if (!document.getElementById('demo-rm-css')) {
      var st = document.createElement('style');
      st.id = 'demo-rm-css';
      st.textContent = CSS;
      document.head.appendChild(st);
    }
    var hosts = document.querySelectorAll('#demo-roadmap');
    for (var i = 0; i < hosts.length; i++) mount(hosts[i]);
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot);
  else boot();
})();
