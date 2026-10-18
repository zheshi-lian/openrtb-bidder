/* domainnav.js —— 全站【三级目录】统一渲染器（唯一入口）
 *
 * 设计原则（第一性原理）：
 *   ① 一个域的目录 = 完整入口集合，必须在【父页与所有子页】一致呈现，
 *      否则进入子页就"被裁掉部分目录"（这就是此前争议申诉页只显示 4 项的根因）。
 *   ② 条目集合【只来自 sitemap.js】。本文件不含任何页面清单 ——
 *      此前这里自带一份 DOMAIN，与 console_top.js 的 flow[].sub 重复且不同步：
 *      console_top 写了「App 情报申报 /sdk-intel.html」而这里没有 → 该三级入口被静默吞掉。
 *      现在两处都读同一份，漂移不可能再发生。
 *   ③ 当前页高亮；角标（必填/建议/可选）始终展示，信息一致。
 *   ④ 支持带 query 的三级（如 /adv-media.html?tab=auto），按 pathname+search 精确高亮。
 *   ⑤ 父页上的「分区」是页内切换/锚点；子页上降级为「指向父页锚点的链接」——格式完全统一。
 *
 * 依赖：/sitemap.js（必须先于本文件引入）
 * 用法：页面 <body> 紧跟 #ctop 之后放 <div id="dirnav" class="panel" style="padding:10px 14px"></div>，
 *      </body> 前引入 <script src="/domainnav.js"></script>。本脚本自包含，不依赖 console_top.js。
 */
(function () {
  var SITE = window.AppLinkSite;
  if (!SITE) {
    // 真源缺失时不静默失败：给出可定位的提示，避免又出现"目录莫名其妙不见了"。
    console.error('[domainnav] 缺少 /sitemap.js —— 三级目录未渲染。请在引入 domainnav.js 之前引入 sitemap.js。');
    return;
  }

  var LEVEL = {
    req: { t: '必填', c: 'lv-req' },
    rec: { t: '建议', c: 'lv-rec' },
    opt: { t: '可选', c: 'lv-opt' }
  };

  function badge(level) {
    if (!level || !LEVEL[level]) return '';
    return '<span class="dir-badge ' + LEVEL[level].c + '">' + LEVEL[level].t + '</span>';
  }

  // ★ 全站三级目录【唯一构建器】—— 统一视觉与条目集合的唯一入口
  //   - 父页且分区在本页真实存在 → 页内切换按钮（button）；否则降级为父页锚点链接（a）
  //   - anchor:true 的分区恒为锚点链接，保持滚动定位行为
  //   - 三级子页：当前页高亮；统一不再追加 ↗ 箭头（此前三处各自硬编码 ' ↗'，是"格式不统一"的直观来源）
  //   - isParent=true 且 links 非空时：links 与父页入口同排（oneline）；否则子页单独成行体现层级，
  //     并在首位补「← 返回上级」（此前从三级子页只能靠浏览器后退才能回到二级）。
  function buildUnified(d, host, path, isParent) {
    var full = location.pathname + (location.search || '');
    var list = document.createElement('div'); list.className = 'dir-list';
    var secs = [];

    // 「← 返回上级」：仅非 oneline 域需要（oneline 域的父页入口已在首颗 pill，无需重复）
    if (!isParent && !d.oneline) {
      var back = document.createElement('a');
      back.className = 'dir-pill dir-back';
      back.href = d.parent;
      back.textContent = '← 返回' + d.label;
      back.title = '返回「' + d.label + '」';
      list.appendChild(back);
    }

    d.sections.forEach(function (s) {
      var wantToggle = isParent && !s.anchor;
      var h = wantToggle ? document.getElementById(s.id) : null;
      var panel = h && h.closest ? h.closest('.panel') : null;
      var el;
      if (panel) {
        el = document.createElement('button');
        el.type = 'button'; el.className = 'dir-pill'; el.setAttribute('data-sec', s.id);
        el.innerHTML = s.label + badge(s.level);
        // 用 window.__acctActivate（render 时挂载）做兜底，避免依赖函数提升的作用域歧义
        el.addEventListener('click', function () {
          try { (window.__acctActivate || function () {})(s.id, true); } catch (e) {}
        });
      } else {
        el = document.createElement('a');
        el.className = 'dir-pill dir-link';
        el.href = (isParent && s.anchor) ? ('#' + s.id) : (d.parent + '#' + s.id);
        el.innerHTML = s.label + badge(s.level);
      }
      el.title = s.tip || s.label;
      list.appendChild(el);
      if (panel) secs.push({ id: s.id, panel: panel, meta: s, btn: el });
    });

    host.appendChild(list);

    if (d.links.length) {
      var row = d.oneline ? list : document.createElement('div');
      if (!d.oneline) row.className = 'dir-list dir-sub';
      d.links.forEach(function (l) {
        var a = document.createElement('a');
        // 高亮：带 query/hash 的条目按完整串精确匹配；普通条目按 pathname 匹配
        var exact = l.href.indexOf('?') >= 0 || l.href.indexOf('#') >= 0;
        var on = exact ? (l.href === full) : (SITE.pathOf(l.href) === path && !location.search);
        a.className = 'dir-pill dir-link' + (on ? ' on' : '');
        a.href = l.href; a.textContent = l.label; a.title = '打开 ' + l.label;
        row.appendChild(a);
      });
      if (!d.oneline) host.appendChild(row);
    }

    // 父页：锚点 pill 按 hash 高亮，否则点了没有任何反馈。
    // ⚠ 原来限定 d.oneline 才高亮 —— 改为非 oneline 域（如增长看板，卡片锚点 + 子页分两行）后
    //   这一整段不会执行，用户点了锚点看不出当前在哪张卡片。这里去掉 oneline 限制。
    if (isParent) {
      var anchors = [];
      d.sections.forEach(function (s, i) {
        var el = list.children[i];
        if (el && el.classList && el.classList.contains('dir-link')) anchors.push({ id: s.id, el: el });
      });
      var syncAnchor = function () {
        var cur = (location.hash || '').replace('#', '');
        anchors.forEach(function (a) { a.el.classList.toggle('on', a.id === cur); });
      };
      syncAnchor();
      window.addEventListener('hashchange', syncAnchor);
    }

    // 仅父页且存在可切换分区时，启用页内切换 + 锚点/hashchange
    if (isParent && secs.length) {
      var tip = document.createElement('div'); tip.className = 'dir-tip'; tip.id = 'dir-tip';
      tip.textContent = '账户设置为按需填写项（非投放流程）；流程见首页「上手引导」。';
      host.appendChild(tip);
      function activate(id, push) {
        secs.forEach(function (s) {
          var on = s.id === id;
          s.panel.style.display = on ? '' : 'none';
          if (s.btn) s.btn.classList.toggle('on', on);
          if (on) tip.textContent = (s.meta.tip || s.label) + '（本页分区为设置项，不是投放流程；流程见首页「上手引导」）';
        });
        if (push) { try { history.replaceState(null, '', '#' + id); } catch (e) { location.href = '#' + id; } }
      }
      window.__acctActivate = activate;
      var initial = (location.hash || '').replace('#', '');
      activate(secs.some(function (s) { return s.id === initial; }) ? initial : secs[0].id, false);
      window.addEventListener('hashchange', function () {
        var h = (location.hash || '').replace('#', '');
        if (secs.some(function (s) { return s.id === h; })) activate(h, false);
      });
    }
  }

  function render() {
    var host = document.getElementById('dirnav');
    if (!host) {
      // 自动挂载：页面没写 #dirnav 时，插到 #ctop 之后（与 console_top.js 自挂载行为一致）
      var ctop = document.getElementById('ctop');
      if (!ctop || !ctop.parentNode) return;
      host = document.createElement('div');
      host.id = 'dirnav'; host.className = 'panel dirnav'; host.style.padding = '10px 14px';
      if (ctop.nextSibling) ctop.parentNode.insertBefore(host, ctop.nextSibling);
      else ctop.parentNode.appendChild(host);
    }
    var path = location.pathname;
    // ★ 自动反查所属域：不再手工维护路径列表，加页面只要进 sitemap.js 就自动有目录
    var d = SITE.domainOf(path);
    if (!d) return;
    buildUnified(d, host, path, path === SITE.pathOf(d.parent));
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', render);
  else render();
})();
