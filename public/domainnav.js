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
 *   ⑥ 【一横排 · 全站统一】分区 + 三级子页 + 父页入口同排渲染，不再拆两行、不再单挂返回排。
 *      因此 sitemap 里的 oneline 标记已成为全站默认（保留字段仅供回溯，不再影响渲染）。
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
  //   - 【一横排】sections（页内分区）+ links（三级子页）+ 父页入口 全部渲染在同一个 .dir-list 里
  //   - 父页且分区在本页真实存在 → 页内切换按钮（button）；否则降级为父页锚点链接（a）
  //   - anchor:true 的分区恒为锚点链接，保持滚动定位行为
  //   - 三级子页：当前页高亮；统一不再追加 ↗ 箭头（此前三处各自硬编码 ' ↗'，是"格式不统一"的直观来源）
  //
  // 为什么取消「分区一行 / 子页一行」的拆行与单独那排「← 返回上级」：
  //   ① 拆两行 → 同一个域在父页上看着是"2 个 + 3 个"、在子页上又是另一种排布（用户报的
  //      "报表 5 个三级目录不在一排""账号与服务 10 个不在一排"就是它）；
  //   ② 独立返回排 → 目录永远占两行，且父页若本身就是一个入口就会重复出现两次；
  //   ③ 三级子页上离开本域只能靠浏览器后退（此前补返回排是为了解决它，但代价是格式分裂）。
  // 统一后的口径：【目录第一颗 pill 恒为本域默认 tab】——二级 tab 直接落在这里，不需要再切一次；
  //   要回父页就点第一颗 pill，不再需要单独一排返回按钮。
  // ★ 点击即时反馈：点三级 pill 是【整页跳转】——从点击到新页面渲染出来之间浏览器是白屏的
  //   （公网跨洋实测 0.5~2s），而页内分区（button）是立刻切换的。同一排里两种点击体验并存，
  //   用户就会说"有的 tab 点了有反应、有的要卡一下"。这里把跳转类也补上即时反馈：
  //     ① 同一帧把该 pill 置为选中（视觉上"已经切过去了"）；
  //     ② 目录下方立刻出现一条进度条，明确"正在加载"。
  //   ⚠ 只做视觉反馈，不阻止默认跳转 —— 拦下来自己做 SPA 会让登录门禁/锚点/脚本顺序全线复杂化。
  function pressFeedback(el, host) {
    if (el && el.classList) el.classList.add('on');
    if (!host || !host.appendChild) return;
    var bar = document.createElement('div');
    bar.className = 'dir-progress';
    host.appendChild(bar);
  }

  // ★ 同域三级页预取：页面空闲时把本域其它三级页的 HTML 提前拉进浏览器缓存。
  //   配合服务端「no-cache + must-revalidate」（见 server.js），点击时命中已缓存副本、
  //   只需一次轻量校验即可渲染，体感接近瞬时。
  //   只预取【本域同级页面】——全站预取会把带宽与服务端连接打满，反而更慢。
  function prefetchSiblings(hrefs, cur, parentHref) {
    try {
      var want = hrefs.concat([parentHref]).filter(function (h) {
        return h && SITE.pathOf(h) !== SITE.pathOf(cur);
      }).slice(0, 8);
      var idle = window.requestIdleCallback || function (f) { return setTimeout(f, 900); };
      idle(function () {
        want.forEach(function (h) {
          var l = document.createElement('link');
          l.rel = 'prefetch'; l.as = 'document'; l.href = SITE.pathOf(h);
          document.head.appendChild(l);
        });
      });
    } catch (e) {}
  }

  function buildUnified(d, host, path, isParent) {
    var full = location.pathname + (location.search || '');
    var list = document.createElement('div'); list.className = 'dir-list';
    var secs = [];
    var anchors = [];

    // ① 父页入口：仅当父页【没有登记在 links 里】且【本域没有页内分区】时才补到行首。
    //    有 sections 的域（报表 / 账号与服务）父页内容就是各分区本身，点任一分区即回到父页，
    //    再补一颗父页 pill 只会与分区重复。补了之后：父页在目录里始终有落点，
    //    三级子页上不再需要"返回上级"按钮也能回到本域首页。
    var parentInLinks = d.links.some(function (l) { return SITE.pathOf(l.href) === SITE.pathOf(d.parent); });
    if (!parentInLinks && (!d.sections || !d.sections.length)) {
      var home = document.createElement('a');
      home.className = 'dir-pill dir-link' + (path === SITE.pathOf(d.parent) ? ' on' : '');
      home.href = d.parent;
      home.textContent = d.parentLabel || d.label;
      home.title = '打开' + (d.parentLabel || d.label);
      list.appendChild(home);
    }

    // 去重：oneline 域里父页本身既是 links 里的入口、又以 section 形式登记时，
    // 会长出两颗一模一样的 pill（pubreport「收益报表×2」、review「素材/广告审核×2」），
    // 用户会以为目录坏了。规则：link 指向父页且 label 与某个 section 相同 → 该 section 跳过。
    var dupSec = {};
    d.links.forEach(function (l) {
      if (SITE.pathOf(l.href) === SITE.pathOf(d.parent)) dupSec[l.label] = true;
    });

    d.sections.forEach(function (s) {
      if (dupSec[s.label]) return;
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
        anchors.push({ id: s.id, el: el });
      }
      el.title = s.tip || s.label;
      list.appendChild(el);
      if (panel) secs.push({ id: s.id, panel: panel, meta: s, btn: el });
    });

    host.appendChild(list);

    // ③ 三级子页：与上面的分区【同一排】，顺序 = sitemap.js 里的声明顺序
    var siblings = [];
    d.links.forEach(function (l) {
      var a = document.createElement('a');
      // 高亮：带 query/hash 的条目按完整串精确匹配；普通条目按 pathname 匹配
      var exact = l.href.indexOf('?') >= 0 || l.href.indexOf('#') >= 0;
      var on = exact ? (l.href === full) : (SITE.pathOf(l.href) === path && !location.search);
      a.className = 'dir-pill dir-link' + (on ? ' on' : '');
      a.href = l.href; a.textContent = l.label; a.title = '打开 ' + l.label;
      // 点击即时反馈（见 pressFeedback）：整页跳转期间浏览器是白屏的，不能让用户干等
      a.addEventListener('click', function (e) {
        if (e.metaKey || e.ctrlKey || e.shiftKey || e.button !== 0) return; // 新标签/新窗口打开：不接管
        pressFeedback(a, host);
      });
      list.appendChild(a);
      siblings.push(l.href);
    });
    // 同域三级页预取：让下一次点击少等一次完整往返（详见 prefetchSiblings）
    prefetchSiblings(siblings, full, SITE.pathOf(d.parent));

    // 父页：锚点 pill 按 hash 高亮，否则点了没有任何反馈。
    //   anchors 在上面的 section 循环里同步收集（不能再按 list.children[i] 反查：
    //   去重会跳过某些 section，下标就错位了）。
    if (isParent) {
      var syncAnchor = function () {
        var cur = (location.hash || '').replace('#', '');
        // ★ 无 hash 时把【第一个分区】视为当前 —— 否则同一个页面两种渲染：
        //   /adv-report.html#card-perf 有高亮（看得出在哪），/adv-report.html 一片灰（看不出在哪），
        //   用户会认为"同一个页面两次打开不一样"。口径：以带 hash 的那种为准。
        if (!cur && anchors.length) cur = anchors[0].id;
        anchors.forEach(function (a) { a.el.classList.toggle('on', a.id === cur); });
      };
      syncAnchor();
      window.addEventListener('hashchange', syncAnchor);
    }

    // 仅父页且存在可切换分区时，启用页内切换 + 锚点/hashchange
    // ⚠ 分区说明行的文案【不能硬编码】：它原本写死了「账户设置为按需填写项（非投放流程）…」，
    //   那是照着 adv-account.html 那一屏写的。运营后台重做后「总览」域也带上了分区，
    //   结果运营总览页底下挂出一句"账户设置…"——张冠李戴，且没有任何配置项能改掉它。
    //   现在文案只来自 sitemap：分区自己的 tip，没有则回退到域级 secTip，都没有就不渲染这一行。
    if (isParent && secs.length) {
      var tip = null;
      if (d.secTip || secs.some(function (s) { return !!s.meta.tip; })) {
        tip = document.createElement('div'); tip.className = 'dir-tip'; tip.id = 'dir-tip';
        host.appendChild(tip);
      }
      function activate(id, push) {
        // 2026-11-05 修复（adv-account「API 密钥」tab 空白实证）：存在 panel 嵌套时，
        // 某分区的"面板"可能是另一分区面板的祖先（如计费大面板同时是 ④⑤⑥⑦ 分区的容器）。
        // 激活子分区时必须保住祖先 panel 链可见，否则子面板被藏进 display:none 的容器 → 整页空白。
        var ancPanels = [];
        secs.forEach(function (s) {
          if (s.id !== id) return;
          var p = s.panel.parentElement;
          while (p && p !== document.body) {
            if (p.classList && p.classList.contains('panel')) ancPanels.push(p);
            p = p.parentElement;
          }
        });
        secs.forEach(function (s) {
          var on = s.id === id || ancPanels.indexOf(s.panel) >= 0;
          s.panel.style.display = on ? '' : 'none';
          if (s.btn) s.btn.classList.toggle('on', s.id === id);
          if (s.id === id && tip) tip.textContent = s.meta.tip || d.secTip || '';
        });
        // 分区切换回调：页面可以注册 window.__dirnavOnActivate(id) 做【切到哪个区才拉哪个区的数据】。
        //   没有它，带分区的页面只能首屏把 5 个区的接口一起打出去 —— 用户只看得到第一个区，
        //   却要先等 5 个请求。这是"点进去很慢"的一个真实来源。
        if (push && typeof window.__dirnavOnActivate === 'function') {
          try { window.__dirnavOnActivate(id); } catch (e) {}
        }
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
      host.id = 'dirnav'; host.className = 'dirnav';
      if (ctop.nextSibling) ctop.parentNode.insertBefore(host, ctop.nextSibling);
      else ctop.parentNode.appendChild(host);
    }
    // ★ 宿主规范化：页面手写的 <div id="dirnav" class="panel"> 缺 .dirnav 类，
    //   而 .dirnav{display:flex;flex-direction:column;gap:9px} 全靠这个类生效。
    //   缺了它两行 pill 会紧紧贴在一起（第二行只有 2px 上边距 + 一道虚线），
    //   表现为"目录里只显示一行/只显示 2 个"——这次用户报的就是这个现象。
    //   在这里统一补类，无论页面怎么写都不再依赖各页记得加。
    if (host.classList && !host.classList.contains('dirnav')) host.classList.add('dirnav');
    var path = location.pathname;
    // ★ 自动反查所属域：不再手工维护路径列表，加页面只要进 sitemap.js 就自动有目录
    var d = SITE.domainOf(path);
    if (!d) return;
    // ★ 0 三级域（sections 与 links 皆空，如「广告系列」「归因与追踪」）：
    //   目录里没有任何可导航的条目，留着就是一个 padding:14px 的空白灰盒子——
    //   比"没有目录"更像故障（用户会以为条目被吞了）。这里直接把宿主摘掉，并在控制台留一条线索。
    if ((!d.sections || !d.sections.length) && (!d.links || !d.links.length)) {
      console.info('[domainnav] 「' + d.label + '」为纯父页域（0 个三级入口），按预期不渲染三级目录。');
      if (host.parentNode) host.parentNode.removeChild(host);
      return;
    }
    buildUnified(d, host, path, path === SITE.pathOf(d.parent));
  }

  // ★ 悬停预取（2026-10-30 点击慢修复）：指针悬停/键盘聚焦任一内链，就提前拉目标页。
  //   配合 HTML 的 20s 短缓存，悬停 0.3s+ 再点击 = 0 请求瞬时渲染（公网跨洋 0.6~2s 的
  //   白屏直接消失）。同 URL 只挂一次 prefetch；触屏无 hover 不触发，idle 兜底仍在。
  (function () {
    var done = {};
    function prefetch(href) {
      try {
        var u = new URL(href, location.href);
        if (u.origin !== location.origin) return;
        if (u.pathname === location.pathname && u.search === location.search) return;
        if (done[u.href]) return;
        done[u.href] = 1;
        var l = document.createElement('link');
        l.rel = 'prefetch'; l.as = 'document'; l.href = u.href;
        document.head.appendChild(l);
      } catch (e) {}
    }
    document.addEventListener('pointerover', function (e) {
      var a = e.target && e.target.closest ? e.target.closest('a[href]') : null;
      if (a) prefetch(a.getAttribute('href'));
    }, { passive: true });
    document.addEventListener('focusin', function (e) {
      var a = e.target && e.target.closest ? e.target.closest('a[href]') : null;
      if (a) prefetch(a.getAttribute('href'));
    });
  })();

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', render);
  else render();
})();
