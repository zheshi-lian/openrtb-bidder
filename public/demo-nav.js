/* ============================================================================
 * demo-nav.js —— 演示链路间导览（2026-10-28 改「三条链路」）
 * ----------------------------------------------------------------------------
 * 问题：演示的三条链路在 demo.html 列出后，进到任何一条都没有去别的链路的出口，
 *   看完一条就到底了——全貌看不到，也没有自助转化终点。
 * 方案：本组件消费 window.__APPLINK_DEMO（nav.js 顶部，演示目录唯一真源），
 *   在各链路首页页尾自挂载：三条链路胶囊（当前高亮）+ 换条链路看 + 自助注册 CTA。
 *   ★ 不是进度条：三条链路各自独立、谁先看都行，所以不给「已完成 / 第 N 站」语义，
 *     旧的线性编号（①–④ 站、上一站/下一站）已作废。
 * 挂载页：demo.html / advertiser-demo.html / publisher-demo.html / operations-demo.html，
 *   引入位置放在 footer.js 之前（自挂载在共享页脚上方）。
 * 注意：reports.html 未引入 nav.js（管理员控制台口径页），此时使用下方
 *   FALLBACK 兜底——它与 __APPLINK_DEMO.links 保持一致，改目录时先改
 *   nav.js，再同步这里（grep APPLINK_DEMO 可查所有消费点）。
 * ==========================================================================*/
(function () {
  var cat = window.__APPLINK_DEMO;
  var stops = (cat && cat.links && cat.links.length) ? cat.links
  : [{ href: '/advertiser-demo.html', label: '① 广告主链路 Advertiser', title: '广告主 · 投放流程演示' },
     { href: '/publisher-demo.html', label: '② 开发者链路 Publisher', title: '开发者 · 变现全景' },
     { href: '/operations-demo.html', label: '③ 运营管理链路 Ops', title: '运营 · 三本账互印演示' }];

  // 当前链路匹配：href 可能带锚点（/demo.html#special），按 pathname 前缀比对
  var path = location.pathname.toLowerCase();
  var cur = -1;
  for (var i = 0; i < stops.length; i++) {
    var base = String(stops[i].href || '').split('#')[0].toLowerCase();
    if (base && path.indexOf(base) === 0) { cur = i; break; }
  }
  if (cur < 0) return;   // 非链路首页（兜底：只在该出现的页面渲染）

  function esc(s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
    return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); }

  var chips = stops.map(function (s, i) {
    var cls = 'dn-chip' + (i === cur ? ' cur' : ' others');
    return i === cur
      ? '<span class="' + cls + '" aria-current="step">' + esc(s.label) + '</span>'
      : '<a class="' + cls + '" href="' + esc(s.href) + '">' + esc(s.label) + '</a>';
  }).join('');

  // 链路是并列的：不给「上一站 / 下一站」的线性语义，改为「换条链路看」+ 全自助注册收口
  var acts = '';
  var next = stops[(cur + 1) % stops.length];
  if (stops.length > 1) {
    acts += '<a class="dn-btn ghost" href="' + esc(next.href) + '">换条链路看：' + esc(next.short || next.title) + ' →</a>';
  }
  // 转化终点：全自助注册（不强制销售介入，与全站「无需销售介入」口径一致）
  acts += '<a class="dn-btn p" href="/register.html">' + '广告主注册 · 拿预算跑起来 →' + '</a>'
       + '<a class="dn-btn ghost" href="/register.html#publisher">' + '开发者入驻 · 取密钥' + '</a>';

  var CSS =
    '#applink-demo-nav{max-width:1180px;margin:46px auto 0;padding:0 20px}' +
    '#applink-demo-nav .dn-in{display:flex;flex-wrap:wrap;align-items:center;gap:10px 14px;' +
      'border:1px solid rgba(255,255,255,.09);border-radius:14px;padding:13px 16px;' +
      'background:rgba(13,20,38,.75);font:13px/1.7 "Montserrat",-apple-system,BlinkMacSystemFont,"Segoe UI","PingFang SC","Microsoft YaHei",sans-serif;color:#9aa0ad}' +
    '#applink-demo-nav .dn-k{font-size:11px;letter-spacing:.14em;color:#565b66;font-weight:700;white-space:nowrap}' +
    '#applink-demo-nav .dn-chips{display:flex;flex-wrap:wrap;gap:7px}' +
    '#applink-demo-nav .dn-chip{padding:3px 11px;border-radius:999px;font-size:12px;line-height:1.6;' +
      'border:1px solid rgba(255,255,255,.12);color:#9aa0ad;text-decoration:none;white-space:nowrap}' +
    '#applink-demo-nav a.dn-chip:hover{border-color:rgba(139,92,246,.5);color:#a78bfa}' +
    '#applink-demo-nav .dn-chip.cur{background:rgba(139,92,246,.16);border-color:rgba(139,92,246,.45);color:#a78bfa;font-weight:700}' +
    '#applink-demo-nav .dn-chip.done{border-color:rgba(52,211,153,.32);color:#6ee7b7}' +
    '#applink-demo-nav .dn-acts{display:flex;flex-wrap:wrap;gap:8px;margin-left:auto}' +
    '#applink-demo-nav .dn-btn{padding:7px 14px;border-radius:10px;font-size:12.5px;font-weight:700;' +
      'text-decoration:none;white-space:nowrap}' +
    '#applink-demo-nav .dn-btn.p{background:#8b5cf6;color:#fff}' +
    '#applink-demo-nav .dn-btn.p:hover{background:#8b5cf6}' +
    '#applink-demo-nav .dn-btn.ghost{border:1px solid rgba(255,255,255,.14);color:#c9d6f2}' +
    '#applink-demo-nav .dn-btn.ghost:hover{border-color:rgba(139,92,246,.5)}' +
    '@media(max-width:760px){#applink-demo-nav .dn-acts{margin-left:0;width:100%}}';

  var host = document.createElement('div');
  host.id = 'applink-demo-nav';
  host.setAttribute('role', 'navigation');
  host.setAttribute('aria-label', '演示路线');
  host.innerHTML = '<style>' + CSS + '</style><div class="dn-in">' +
    '<span class="dn-k">DEMO ROUTE</span>' +
    '<span class="dn-chips">' + chips + '</span>' +
    '<span class="dn-acts">' + acts + '</span>' +
    '</div>';

  // 挂在共享页脚上方：footer.js 先于本脚本执行时已插入 #applink-footer，插到它前面；
  // 否则（本脚本先跑）直接 append，footer.js 之后 append 自然排在其后。
  var footer = document.getElementById('applink-footer') || document.querySelector('footer');
  if (footer && footer.parentNode) footer.parentNode.insertBefore(host, footer);
  else document.body.appendChild(host);
})();
