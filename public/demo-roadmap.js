/* ============================================================================
 * demo-roadmap.js · 「路线图：这一页在演示什么 · 按链路看」共享组件
 * ----------------------------------------------------------------------------
 * 由来：这套「按链路过滤」的路线图 2026-10 最先做在 publisher-demo.html 里，
 *   访客反馈最好（一眼知道自己在哪、还差哪一步），但只在那一页有；
 *   演示中心（demo.html）作为全景页反而没有导览，内容是三大块并列堆着 = 乱的根因之一。
 * 现在抽成本组件：任何演示页都能一行挂载，口径全站一致。
 *
 * 用法（放在 nav.js 之后）：
 *   <div id="demo-roadmap" data-prefer="dev"
 *        data-correspond-dev="① 接入 · ④ 广告位与形态 · ③ 排序"
 *        data-correspond-adv="③ 排序（出价怎么算）· ⑤ 外部买方进场"
 *        data-correspond-ops="设备指纹 · OMID 可见性 · ⑥ 风控与结算可信度"></div>
 *   data-prefer           初始高亮的链路（缺省 all）。设了也不阻塞用户切换。
 *   data-correspond-<key> 该链路【在本页】对应哪些小节；缺省则不显示这一行。
 *
 * 目录真源：window.__APPLINK_DEMO（nav.js 顶部）。文案只写一处，全站同步。
 * 样式：全部内联注入且限定在 #demo-rm 作用域内 —— 与 demo-map.js 同纪律，
 *   不依赖 design.css（演示页分布在官网/控制台两套皮肤里），也不会污染宿主页面。
 * ==========================================================================*/
(function () {
  'use strict';

  var CSS = '' +
    '#demo-rm{border:1px solid #1e3a5f;border-radius:14px;padding:15px 17px;margin:0 0 4px;' +
      'background:linear-gradient(180deg,rgba(167,139,250,.08),transparent);' +
      'font:13px/1.72 "Montserrat",-apple-system,BlinkMacSystemFont,"Segoe UI","PingFang SC","Microsoft YaHei",sans-serif;color:#cbd8ee}' +
    '#demo-rm .rm-h{margin:0 0 6px;font-size:14.5px;font-weight:800;color:#eceef2;display:flex;align-items:center;gap:8px;flex-wrap:wrap}' +
    '#demo-rm .rm-h i{font-style:normal;font-size:11px;font-weight:700;color:#a78bfa;border:1px solid rgba(125,211,252,.35);' +
      'border-radius:999px;padding:1px 9px;background:rgba(125,211,252,.08)}' +
    '#demo-rm .rm-row{display:flex;gap:8px;flex-wrap:wrap;margin:11px 0 9px}' +
    '#demo-rm .rm-b{cursor:pointer;padding:6px 13px;border-radius:999px;font:600 12.5px/1.5 inherit;white-space:nowrap;' +
      'border:1px solid #23262f;background:rgba(167,139,250,.05);color:#a9c2e8;transition:all .15s ease}' +
    '#demo-rm .rm-b:hover{border-color:#8b5cf6;color:#ddd6fe}' +
    '#demo-rm .rm-b.on{background:linear-gradient(92deg,#8b5cf6,#8b5cf6);border-color:transparent;color:#fff;font-weight:800}' +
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
  function tagsOf(el) { return String(el.getAttribute('data-link') || '').trim().split(/\s+/); }
  function has(tag, k) { return tag.indexOf(k) >= 0; }

  // 容器自身不匹配、但内部有节点匹配时不该把整块压暗（.loop / exhibitions 这类汇总容器）
  function descendantMatches(el, k) {
    var kids = el.querySelectorAll('[data-link]');
    for (var i = 0; i < kids.length; i++) { if (has(tagsOf(kids[i]), k)) return true; }
    return false;
  }

  function mount(host) {
    var cat = window.__APPLINK_DEMO;
    if (!cat || !cat.links || !cat.links.length) return;
    var prefer = host.getAttribute('data-prefer') || 'all';
    // 先读走宿主属性（下面是 replaceChild，替换后拿不到 dataset 上的页面级文案）
    var CORRESPOND = {};
    cat.links.forEach(function (l) { CORRESPOND[l.key] = host.getAttribute('data-correspond-' + l.key) || ''; });

    var box = document.createElement('div');
    box.id = 'demo-rm';
    var btns = '<button class="rm-b" data-filter="all">全部</button>';
    cat.links.forEach(function (l) {
      btns += '<button class="rm-b" data-filter="' + esc(l.key) + '">' + esc(l.no + ' ' + l.short) + '</button>';
    });
    var intro = cat.links.map(function (l) {
      return '<b>' + esc(l.no) + ' ' + esc(l.short) + '</b>（' + esc(l.outcome || '') + '）';
    }).join(' · ');
    box.innerHTML =
      '<h3 class="rm-h">路线图：这一页在演示什么 <i>按链路看</i></h3>' +
      '<div class="rm-d">整个平台只有<b>三条链路</b>，各自独立、共享同一套记账口径：' + intro +
        '。点下面的按钮，只高亮该链路涉及的内容。</div>' +
      '<div class="rm-row rm-btns">' + btns + '</div>' +
      '<div class="rm-d" id="demoRmDesc"></div>';
    if (host.parentNode) host.parentNode.replaceChild(box, host);
    else return;

    var descBox = document.getElementById('demoRmDesc');
    var btnEls = box.querySelectorAll('.rm-b');

    function descOf(k) {
      if (k === 'all') {
        return '<b>三条链路怎么咬合：</b>' + esc(cat.spine || '') +
          '<br><b>怎么看：</b>先挑你所在的角色那条链路走一遍，再切另一条看同一笔钱在对面怎么记账——' +
          '两处能对上，才是真的跑通。';
      }
      var l = null;
      for (var i = 0; i < cat.links.length; i++) { if (cat.links[i].key === k) l = cat.links[i]; }
      if (!l) return '';
      var html = '<b>' + esc(l.no + ' ' + l.short) + '：</b>' + esc(l.desc) +
        '<br><b>人话：</b>' + esc(l.tell || '') +
        '<br><b>每一笔落在哪张表：</b><span class="rm-t">' + esc(l.table) + '</span>';
      var cor = CORRESPOND[k] || '';
      if (cor) html += '<br><b>本页对应：</b>' + esc(cor);
      return html;
    }

    function setFilter(k) {
      var all = document.querySelectorAll('[data-link]');
      for (var i = 0; i < all.length; i++) {
        var el = all[i];
        var on = (k === 'all') || has(tagsOf(el), k) || (el.querySelector('[data-link]') && descendantMatches(el, k));
        el.style.transition = 'opacity .18s ease';
        // 2026-10-30：置灰度 0.25 → 0.5。此前太深，走查实测被误读为「权限不足被禁用」；
        // 聚焦语义 = 弱化不相关内容，置灰部分仍可照常操作。
        el.style.opacity = on ? '1' : '0.5';
      }
      if (descBox) {
        // 聚焦态常驻提示：说明「置灰=不属于本链路」且可一键恢复——消除"被禁用"的误读。
        var hint = '';
        if (k !== 'all') {
          var cur = null;
          for (var q = 0; q < cat.links.length; q++) { if (cat.links[q].key === k) cur = cat.links[q]; }
          hint = '<div style="margin-top:6px;font-size:11.5px;color:#a9c2e8">◌ 置灰部分不属于「' +
            esc(cur ? cur.short : k) + '」聚焦，内容仍可照常查看与操作 · 点上方「全部」恢复整页</div>';
        }
        descBox.innerHTML = descOf(k) + hint;
      }
      for (var j = 0; j < btnEls.length; j++) {
        if (btnEls[j].getAttribute('data-filter') === k) btnEls[j].classList.add('on');
        else btnEls[j].classList.remove('on');
      }
    }

    for (var i = 0; i < btnEls.length; i++) {
      btnEls[i].addEventListener('click', function () { setFilter(this.getAttribute('data-filter')); });
    }
    setFilter(prefer);
  }

  function boot() {
    if (document.getElementById('demo-rm')) return;
    if (!document.getElementById('demo-rm-css')) {
      var st = document.createElement('style');
      st.id = 'demo-rm-css';
      st.textContent = CSS;
      document.head.appendChild(st);
    }
    var host = document.getElementById('demo-roadmap');
    if (host) mount(host);
  }

  if (document.body) boot();
  else document.addEventListener('DOMContentLoaded', boot);
})();
