/* console_top.js —— 控制台统一定位栏（所有受控后台页共用）
 *
 * 第一性原理：
 *   ① 控制台必须有「持久导航」——品牌(回官网) + 本角色可访问的模块 + 官网出口。
 *   ② 身份永远在右上角（对标 AppLovin / 汇量），左上角只放品牌。
 *   ③ 权限不由这里决定，真闸门在 server.js 的 requireAuth(...)。
 *   ④ 【链路 ≠ 账号权限】两者必须分开：
 *        flow = 业务链路上的环节（投放链路 / 变现链路 / 运营审核链路），按角色不同；
 *        acct = 账号与权限、账号安全——是"账号维度"的东西，不属于任何业务链路，
 *              放在右上角账号菜单里，不混进链路 tab，否则会让人以为"变现链路里有一环叫账号权限"。
 *
 * 依赖：/sitemap.js（必须先于本文件引入）
 * 用法：<body> 后放 <div id="ctop"></div>，</body> 前引入本脚本（需先引入 /admin.js）
 */
window.ConsoleTop = (function () {
  var SITE = window.AppLinkSite;
  if (!SITE) {
    // 真源缺失时不静默失败：否则后台顶栏会整条消失且没有任何线索。
    console.error('[console_top] 缺少 /sitemap.js —— 控制台顶栏未渲染。请在引入 console_top.js 之前引入 sitemap.js。');
    return { render: function () {}, logout: function () {}, toggle: function () {}, gate: function () { return true; }, META: {} };
  }
  // 账号维度入口：不属于任何业务链路，只进右上账号菜单（不占 tab）
  // ⚠ 这里必须是菜单条目的【唯一真源】：曾经 153 行还硬编码了一条「账号安全 · 两步验证」，
  //   与 advertiser/publisher 的 ACCT 条目指向同一个 /security.html → 菜单里出现两个"账号安全"。
  // ⚠ 2026-10-20：admin 里的 /account.html【已移除】。它现在是「客户与服务」二级的落地页
  //   （顶栏 tab 直接可点），再放进账号菜单就是同一目的地两个入口 —— 而账号菜单的收敛原则
  //   第一条就是"不放顶栏已经能到的地方"。
  var ACCT = {
    admin:      [['/security.html', '账号安全 · 两步验证']],
    advertiser: [['/security.html', '账号安全 · 两步验证']],
    publisher:  [['/security.html', '账号安全 · 两步验证']]
  };

  // ★ META 不再自带条目清单：由 sitemap.js 按角色派生。
  //   flow 只留 [href, label] 两段（一级/二级），三级入口全部交给 domainnav.js。
  //
  //   为什么必须删掉原来的第三段 sub[]（三级）+ 第四段 {nosubbar:true}：
  //     {nosubbar:true} 的语义是"顶栏不渲染这段次级 tab" —— 也就是说 sub[] 从来
  //     没有被渲染过，是【死数据】。真正的三级渲染在 domainnav.js 的 DOMAIN 里。
  //     两处重复定义同一个"三级集合"，且只有一处生效，于是前面几轮出现了典型事故：
  //       ① 改了 sub[] 以为改了导航 → 毫无变化；
  //       ② 改了 domainnav 而 console_top 没同步 → 两边条目数不一致；
  //       ③ console_top 写了「App 情报申报 /sdk-intel.html」而 domainnav 没有
  //          → 该三级入口从 ad_units.html 进去就看不到（目录被吞）。
  //   现在两个渲染器取同一份数据，此类漂移在结构上不可能再发生。
  var META = (function () {
    var M = {};
    Object.keys(SITE.ROLES).forEach(function (role) {
      var r = SITE.ROLES[role];
      M[role] = {
        label: r.label, tone: r.tone, home: r.home, flow: r.flow || '',
        nav: SITE.domainsOfRole(role).map(function (d) { return [d.parent, d.label]; }),
        acct: ACCT[role] || []
      };
    });
    return M;
  })();

  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"]/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c];
    });
  }
  function isDark() {
    var m = (getComputedStyle(document.body).backgroundColor || '').match(/\d+/g);
    if (!m) return true;
    return (0.299 * (+m[0]) + 0.587 * (+m[1]) + 0.114 * (+((m[2] != null) ? m[2] : 0))) < 140;
  }
  function setTheme(h, dark, chip) {
    // ★ 主题类必须带 ct- 前缀（ct-bar / ct-chip），不能用裸 bar / chip：
    //   setTheme 会整体覆写 #ctop 的 className，而页面自带 <style> 里常见
    //   `.bar{height:8px;display:inline-block}`（画小条形图）这类通用类 ——
    //   2026-10-24 走查：dashboard.html 的 .bar 规则把 #ctop 压成 8px 高、
    //   蓝底、inline-block，48px 的 .ct-in 溢出容器，把紧随其后的三级目录
    //   （#dirnav）盖在顶栏内容区下面 —— 用户看到的就是"二级目录盖住三级目录"。
    //   .ctop.ct-bar 不设置 display/height，页面 .bar 一旦同名就会乘虚而入。
    //   命名空间化之后，页面规则永远不可能再命中顶栏（同类事故在 smb-growth
    //   的 .bar 进度条、publisher 的 .chip 筛选器上同样存在，只是还没被报）。
    h.className = 'ctop ' + (chip ? 'ct-chip' : 'ct-bar');
    h.style.setProperty('--ct-bg', dark ? '#101218' : '#ffffff');
    h.style.setProperty('--ct-bd', dark ? '#2a2e3a' : '#e2e8f0');
    h.style.setProperty('--ct-fg', dark ? '#eceef2' : '#0f172a');
    h.style.setProperty('--ct-mut', dark ? '#9aa0ad' : '#64748b');
    h.style.setProperty('--ct-chip', dark ? '#15171f' : '#f1f5f9');
  }
  // ④ 导航按「当前页面所在业务链路」决定，而不是按登录角色：
  //   广告主漏斗页 → 投放链路 tab；开发者漏斗页 → 变现链路 tab；
  //   运营/平台/账号类页面才按角色（默认平台运营）。
  // 账户域子页（争议申诉 / CSM / 反作弊）与报表域子页（竞价监控 / 竞品对标）均属广告主链路，
  // 列入后域内顶栏统一为「广告系列 / 归因 / 报表 / AI Creative Studio / 账户」，消除进入子页后的顶栏跳变。
  // A/B/C/D 新模块的链路归属（三级页仍属各自链路，只是不再占二级 tab）：
  //   广告主链路下沉三级：出海验证场、交付引擎 → 报表域
  //   开发者链路下沉三级：互推网络 → 概览/报表域；意图与隐私 → 审核/品牌安全域
  //   SMB 增长工作台是平台运营视图，归属 admin.flow，不进任何业务链路
  function pickMeta(me) {
    var role = SITE.roleOfPath(location.pathname);
    if (role && META[role]) return META[role];
    return (me && me.type && META[me.type]) || META.admin;
  }
  // 二级 tab 的中英双语：宽屏保留英文对照，窄屏只留中文。
  // 7 个 tab 的中英全称在 1280px 下会把第一条「开投准备」挤出可视区，
  // 响应式隐藏英文后仍是一行完整可读，且不用横向滚动/裁切。
  function splitTabLabel(label) {
    var s = String(label || '');
    var m = s.match(/^(.*[\u4e00-\u9fa5）)])\s+([A-Za-z][A-Za-z0-9 .&+'’()|/-]*)$/);
    if (!m) return s;
    return '<span class="ct-tab-cn">' + m[1] + '</span><span class="ct-tab-en">' + m[2] + '</span>';
  }
  function render() {
    var h = document.getElementById('ctop');
    if (!h) return;
    var bodyMargin = parseFloat(getComputedStyle(document.body).marginTop) || 0;
    setTheme(h, isDark(), bodyMargin > 0);

    // ⚠ 与下方 session() 同源：页面没引 admin.js 时（all-formats / lead-runbook），
    //   window.Auth 为 undefined → 这里若只看 Auth 就会把已登录用户渲染成"登录"。
    //   10-20 修"三级目录跳登录页"时只修了 gate()，render() 漏接（2026-11-05 开发者走查 P1）。
    var me = (window.Auth && typeof Auth.get === 'function' && Auth.get()) || session() || null;
    var here = location.pathname;

    // 未登录：品牌 + 官网出口 + 登录
    if (!me || !me.token) {
      h.innerHTML = '<div class="ct-in">' +
        '<a class="ct-brand" href="/home.html" title="回到官网首页">◀ AppLink</a>' +
        '<span class="ct-sp"></span>' +
        '<a class="ct-home" href="/home.html">官网首页</a>' +
        '<a class="ct-lnk" href="/login.html">登录</a>' +
        '</div>';
      return;
    }

    var m = pickMeta(me) || { label: me.type, tone: '#8aa0c8', home: '/console.html', nav: [], acct: [] };
    // ④ 业务链路 tab：只渲染【二级/域】入口，三级一律交给 domainnav.js 的 pill。
    //   高亮由"当前页所属域"反推 → 进入三级子页后，其所属二级 tab 仍正确高亮（消除顶栏跳变）。
    var curDomain = SITE.domainOf(here);
    var tabs = (m.nav || []).map(function (t) {
      var active = !!(curDomain && SITE.pathOf(curDomain.parent) === SITE.pathOf(t[0]));
      return '<a href="' + t[0] + '" class="ct-tab' + (active ? ' on' : '') + '">' + splitTabLabel(t[1]) + '</a>';
    }).join('');
    // ④ 账号维度入口（不进链路 tab，进右上账号菜单）
    var acctItems = (m.acct || []).map(function (a) {
      return '<a class="ct-menu-it" href="' + a[0] + '">' + a[1] + '</a>';
    }).join('');
    // 已经在本角色工作台时，不再显示"进入我的XX台"——否则点了只是刷新当前页，看着像按钮没用。
    // 【身份 ≠ 链路】身份永远取登录角色(me.type)；模块 tab 才按"当前页面所在业务链路"(m) 切换。
    //   此前 home 取 m.home → admin 浏览广告主页时，「我的运营台」却链到广告主的 campaigns.html。
    var ident = (me && me.type && META[me.type]) || META.admin;
    // admin 跨角色查看他人链路时显式提示：身份不会因浏览页面而改变
    var viewingRow = (ident !== m)
      ? ('<div class="ct-menu-row ct-menu-dim">你以 <b>' + esc(ident.label) + '</b> 身份浏览 <b>' + esc(m.label) + '</b> 链路（身份不会改变）</div>')
      : '';
    // 账号菜单收敛原则（2026-10-20 走查反馈，勿回退）：
    //   ① 不放"我的XX台"跳转——顶栏的链路 tab / 页内目录 pill 已经能到，放这里等于同一目的地两个入口；
    //   ② 不放"返回官网首页"——顶栏右侧常驻「官网首页」按钮；
    //   ③ 不放"切换 / 登录其他账号"——与「登出」重复（登出即清会话并落到登录页，在那里登录任何账号）；
    //   ④ 账号设置项只来自 ACCT（唯一真源），杜绝同一页面两个"账号安全"。
    // 菜单只剩：身份头 + 数据作用域 + [跨链路提示] + 账号设置 + 登出。

    // 注（2026-10-29）：原 R4 在顶栏右侧固定放了一组「工具箱」入口（增长看板 / 创意工作台 /
    // 免费产品）。这三个页面在别处都已有按角色管理的入口（广告主控制台首页、adv-media.html、
    // footer.js 的「全部免费产品」等），顶栏再放一份既重复又会在开发者/运营视角下出现广告主工具、
    // 且样式与二级 tab 同款造成"多出一排目录"的错觉，故删除——保持顶栏只有「链路 tab + 官网首页 + 账号」。
    h.innerHTML =
      '<div class="ct-in">' +
        '<a class="ct-brand" href="/home.html" title="回到官网首页">◀ AppLink</a>' +
        '<span class="ct-tabs">' + tabs + '</span>' +
        '<span class="ct-sp"></span>' +
        '<a class="ct-home" href="/home.html" title="回到官网首页">官网首页</a>' +
        '<button class="ct-acc-btn" title="账号与权限">' +
          '<span class="ct-dot" style="background:' + ident.tone + '"></span>' +
          '<span class="ct-accname">' + esc(me.username) + '</span>' +
          '<span class="ct-caret">▾</span>' +
        '</button>' +
        '<div class="ct-menu" id="ct-menu">' +
          '<div class="ct-menu-hd">' + esc(ident.label) + ' · ' + esc(me.username) + '</div>' +
          '<div class="ct-menu-row">数据作用域：<b>' + esc(me.scope || '*') + '</b></div>' +
          viewingRow +
          acctItems +
          '<button class="ct-menu-it ct-menu-out" onclick="ConsoleTop.logout()">退出登录</button>' +
        '</div>' +
      '</div>';
    // 不再自动横向滚动：tab 条改为换行后，整排始终完整可见。
    // 之前 scrollIntoView 会把当前 tab 滚进视野，位于它前面的「开投准备」被推出容器，
    // 正是用户看到的「第一个目录被裁切」。
    // 账号菜单开合改由 JS 绑定，并在菜单内部阻止冒泡：
    // 否则点菜单里的项会冒泡到下方 document 的关闭逻辑，菜单刚打开就被关掉（表现=点了没反应）。
    var accBtn = h.querySelector('.ct-acc-btn');
    if (accBtn) accBtn.addEventListener('click', function (e) {
      e.preventDefault(); e.stopPropagation();
      var mm = document.getElementById('ct-menu'); if (mm) mm.classList.toggle('open');
    });
    var mn = document.getElementById('ct-menu');
    if (mn) mn.addEventListener('click', function (e) { e.stopPropagation(); });
  }
  function toggle(e) {
    if (e) { e.preventDefault(); e.stopPropagation(); }
    var m = document.getElementById('ct-menu');
    if (m) m.classList.toggle('open');
  }
  function logout() {
    try { localStorage.removeItem('applink_admin'); sessionStorage.removeItem('applink_admin'); } catch (e) {}
    ['auth_token', 'auth_role', 'auth_scope', 'auth_user'].forEach(function (k) {
      try { localStorage.removeItem(k); sessionStorage.removeItem(k); } catch (e) {}
    });
    fetch('/api/admin/logout', { method: 'POST' }).catch(function () {});
    location.href = '/login.html';
  }
  // 页面级角色门禁：三角色链路隔离。当前页面要求某角色时，登录角色不匹配（且非 admin）即重定向回本职后台。
  // 注意：这只是前端 UX 闸门；真正的经营数据隔离仍由 server.js 的 requireAuth(...) 在接口层强制。
  // ★ 页面角色门禁表不再手写：由 sitemap.js 自动派生（页面归属域 → 域归属角色）。
  //   此前这里是一份硬编码路径表，与 flow / sub / domainnav 三处并列 —— 新增一个页面要改四处，
  //   漏改任意一处就表现为「页面能进但目录不对」或「目录在但门禁不对」。现在只认 sitemap.js 一份。
  // 2026-10-20：/account.html 已升为「客户与服务」二级的父页，门禁由下面的 DOMAINS 派生，
  // 这里再登记一次就是同一页面两处定义（漂移源），故清空。
  // 注：/security.html 三角色共用，不设门禁（与原行为一致）。
  var EXTRA_PAGE_ROLE = {
  };
  var PAGE_ROLE = (function () {
    var m = {};
    Object.keys(EXTRA_PAGE_ROLE).forEach(function (p) { m[p] = EXTRA_PAGE_ROLE[p]; });
    SITE.DOMAINS.forEach(function (d) {
      var links = d.links || [];
      var parentPath = SITE.pathOf(d.parent);
      // 域父页若同时被本域某个 public 链接指到（如 reports.html 的访客对账样例），
      // 该页豁免门禁——否则父页条目会把 public 豁免覆盖掉（2026-11-05 实测踩坑）。
      var parentPublic = links.some(function (l) { return l.public && SITE.pathOf(l.href) === parentPath; });
      if (!parentPublic) m[parentPath] = d.role;
      links.forEach(function (l) {
        // 公开文档页（如 SDK 接入 / 接入引导）不设门禁：
        // "在某个域的目录里" ≠ "必须登录"，两者混同会把访客堵在登录页外面。
        if (l.public) return;
        m[SITE.pathOf(l.href)] = d.role;
      });
    });
    return m;
  })();
  // 跨链路拦截（不当 Asshole Sysadmin 式"静默弹回"）：
  // 旧实现 location.replace(home) 会让目标页先渲染出来、再被一脚踢回本职后台 —— 用户看到的就是"闪一下又跳回来"，
  // 既不知道发生了什么，也以为系统坏了。现在改为原地盖一层说明层：讲清楚链路归属 + 给下一步按钮，且不再发生导航。
  function blockCross(me, req) {
    var mine = META[me.type] || { label: me.type, tone: '#64748b', home: '/home.html', flow: '工作台' };
    var want = META[req] || { label: req, flow: '该链路' };
    if (document.getElementById('ct-gate')) return;
    var ov = document.createElement('div');
    ov.id = 'ct-gate';
    ov.style.cssText = 'position:fixed;inset:0;z-index:9999990;background:#0b1020;overflow:auto;padding:28px 20px;' +
      'font:14px/1.8 "Montserrat",-apple-system,BlinkMacSystemFont,"Segoe UI","PingFang SC","Microsoft YaHei",sans-serif;color:#eceef2';
    ov.innerHTML =
      '<div style="max-width:560px;margin:8vh auto;background:#15171f;border:1px solid #2a2e3a;border-radius:14px;padding:24px 26px;box-shadow:0 16px 44px rgba(0,0,0,.5)">' +
        '<div style="font-size:16px;font-weight:800;margin-bottom:10px">当前账号无权访问本页</div>' +
        '<div style="color:#b8c6e2">' +
          '本页属于 <b style="color:' + (want.tone || '#a78bfa') + '">' + (want.flow || want.label) + '</b> 链路，' +
          '而你当前以 <b style="color:' + (mine.tone || '#64748b') + '">' + (mine.label || me.type) + '</b>' +
          '（<code style="background:#12141a;border:1px solid #23262f;border-radius:5px;padding:1px 6px">' + esc(me.username || '') + '</code>）身份登录。<br>' +
          '广告主（买量）与开发者（变现）是两套互相隔离的账号与数据体系，一个账号只能看到自己链路内的经营数据。' +
          '这不是故障，是权限隔离。' +
        '</div>' +
        '<div style="margin-top:18px;display:flex;gap:9px;flex-wrap:wrap">' +
          '<a href="' + (mine.home || '/home.html') + '" style="flex:1;min-width:160px;text-align:center;background:#8b5cf6;color:#fff;border:0;border-radius:9px;padding:10px 16px;font-weight:800;text-decoration:none">回到我的' + (mine.flow || '工作台') + '</a>' +
          '<a href="/login.html" style="flex:1;min-width:160px;text-align:center;background:#1e2129;color:#eceef2;border:1px solid #2a2e3a;border-radius:9px;padding:10px 16px;text-decoration:none">切换 / 登录' + (want.label || '') + '账号</a>' +
        '</div>' +
        '<div style="margin-top:10px">' +
          '<a href="/register.html#' + (req === 'publisher' ? 'publisher' : (req === 'advertiser' ? 'advertiser' : 'admin')) + '" style="display:block;text-align:center;background:#10182e;color:#9fb4dc;border:1px solid #2a2e3a;border-radius:9px;padding:9px 16px;text-decoration:none">还没有该身份账号？去注册</a>' +
        '</div>' +
        '<div style="margin-top:14px;font-size:12px;color:#64748b">服务端接口层另有 requireAuth(...) 强制隔离，前端这道gate只是 UX 提示，不是安全边界。</div>' +
      '</div>';
    document.body.appendChild(ov);
  }
  // 会话读取：优先用 admin.js 的 Auth（唯一真源），页面没引 admin.js 时自己读 applink_admin。
  // ⚠ 曾经的线上故障：waterfall / launchpad / growth-network 等页面只引了 console_top.js 没引 admin.js，
  //   window.Auth 为 undefined → 下面一律判定"未登录" → 已登录的运营点三级目录也被踢到
  //   /login.html?next=/waterfall.html（用户报的"三级目录进去就跳登录页"）。
  //   门禁是权限判断，绝不能因为"谁提供了会话"这种加载细节而误伤。
  function session() {
    if (window.Auth && typeof Auth.get === 'function') { var a = Auth.get(); if (a) return a; }
    try {
      var raw = localStorage.getItem('applink_admin') || sessionStorage.getItem('applink_admin');
      if (raw) { var o = JSON.parse(raw); if (o && o.token) return o; }
    } catch (e) {}
    var tk = (localStorage.getItem('auth_token') || sessionStorage.getItem('auth_token') || '');
    if (!tk) return null;
    return {
      token: tk,
      type: localStorage.getItem('auth_role') || sessionStorage.getItem('auth_role') || '',
      scope: localStorage.getItem('auth_scope') || sessionStorage.getItem('auth_scope') || '',
      username: localStorage.getItem('auth_user') || sessionStorage.getItem('auth_user') || ''
    };
  }
  function gate() {
    var req = PAGE_ROLE[location.pathname];
    if (!req) return true; // 未列入门禁的页面（官网/登录/注册/文档等）对所有角色开放
    var me = session();
    // 带上来路：登录后回到原页面（login.html 的 safeNext() 已做同源校验，无 open redirect 风险）。
    // 不带 next 的话用户会被踢到登录页、登录后又被丢回默认首页，来回两趟还不知道发生了什么。
    if (!me || !me.token) {
      location.replace('/login.html?next=' + encodeURIComponent(location.pathname + (location.search || '')));
      return false;
    }
    // 2026-11-05 IA 审计修复：admin 域页面此前只查登录不查角色（req==='admin' 短路了下面的
    // 跨链路判断），广告主/开发者账号撞运营台会看到整页空壳 + 满屏 401。现在 admin 域要求
    // me.type==='admin'，其他角色走 blockCross 说明层（链路隔离不是故障，是权限设计）。
    if (me.type !== req && me.type !== 'admin') {
      blockCross(me, req);
      return false;
    }
    return true;
  }
  return { render: render, logout: logout, toggle: toggle, gate: gate, META: META };
})();

(function () {
  function injectStyle() {
    // 始终以本脚本的权威样式为准：若页面自带旧版 #ctop-css（不含 .ct-tabs/.ct-tab 等新规则），
    // 会导致后台 tab 退化为浏览器默认紫色链接、无间距 → 先移除再注入，保证所有后台页视觉一致。
    var ex = document.getElementById('ctop-css');
    if (ex && ex.getAttribute('data-ctop') === 'authored') return;
    if (ex && ex.parentNode) ex.parentNode.removeChild(ex);
    var st = document.createElement('style');
    st.id = 'ctop-css';
    st.setAttribute('data-ctop', 'authored');
    st.textContent =
      '.ctop{color:var(--ct-fg);font:12.5px/1.4 "Montserrat",-apple-system,BlinkMacSystemFont,"Segoe UI","PingFang SC","Microsoft YaHei",sans-serif;box-sizing:border-box}' +
      '.ctop.ct-bar{background:var(--ct-bg);border-bottom:1px solid var(--ct-bd);position:sticky;top:0;z-index:60}' +
      '.ctop.ct-chip{background:var(--ct-bg);border:1px solid var(--ct-bd);border-radius:10px;margin-bottom:14px}' +
      '.ct-in{max-width:none;margin:0;padding:0 16px;min-height:48px;box-sizing:border-box;display:flex;align-items:center;gap:6px;flex-wrap:nowrap}' +
      '.ct-sp{flex:1;min-width:4px}' +
      '.ct-brand{flex:none;font-weight:800;color:var(--ct-fg);text-decoration:none;letter-spacing:.3px;white-space:nowrap}' +
      '.ct-brand:hover{color:#a78bfa}' +
      // 二级 tab 加中文前缀后（如「素材创意」）总宽度会变长：
      // 缩小内边距 + 允许横向收缩滚动，并让整行不换行——否则右侧账号名会被挤到第二行。
      // tab 条允许换行：宁可顶栏高 30px，也不把第一个目录裁掉/挤成一条看不清的横条。
      // 宽屏仍是一行；窄屏自动折成两行，所有目录始终完整可读。
      '.ct-tabs{display:inline-flex;gap:2px;background:var(--ct-chip);border:1px solid var(--ct-bd);border-radius:8px;padding:2px;flex:1 1 auto;min-width:0;max-width:100%;overflow:visible;flex-wrap:wrap;align-content:center;scrollbar-width:none}' +
      '.ct-tab{display:inline-flex;align-items:center;height:30px;padding:0 9px;border-radius:6px;color:var(--ct-mut);text-decoration:none;font-size:12.5px;font-weight:600;white-space:nowrap}' +
      '.ct-tab:hover{color:var(--ct-fg)}' +
      '.ct-tab.on{background:#8b5cf6;color:#fff}' +
      '.ct-tab-en{font-size:10.5px;font-weight:500;opacity:.72;margin-left:4px}' +
      // 1280 及以下：中文目录已能完整表达；隐藏英文对照，7 个 tab 恢复单行，
      // 不再出现 6+1 的折行，也不会把第一个目录挤出可视区。
      '@media (max-width:1399px){.ct-tab-en{display:none}}' +
      '.ct-subtabs{display:inline-flex;gap:1px;background:var(--ct-chip);border:1px solid var(--ct-bd);border-radius:8px;padding:2px;margin-left:2px}' +
      '.ct-subtab{display:inline-flex;align-items:center;height:30px;padding:0 10px;border-radius:6px;color:var(--ct-mut);text-decoration:none;font-size:12.5px;font-weight:600;white-space:nowrap}' +
      '.ct-subtab:hover{color:var(--ct-fg)}' +
      '.ct-subtab.on{background:rgba(34,197,94,.20);color:#86efac}' +
      '.ct-home{display:inline-flex;align-items:center;height:30px;padding:0 10px;border-radius:7px;border:1px solid var(--ct-bd);background:var(--ct-chip);color:var(--ct-fg);text-decoration:none;font-weight:700;font-size:12px;white-space:nowrap;flex:none}' +
      '.ct-home:hover{border-color:#8b5cf6;color:#a78bfa}' +
      '.ct-acc-btn{position:relative;display:inline-flex;align-items:center;gap:5px;height:28px;padding:0 9px;border:1px solid var(--ct-bd);background:var(--ct-chip);color:var(--ct-fg);border-radius:8px;cursor:pointer;font-size:12px;font-weight:600;white-space:nowrap;flex:0 1 auto;min-width:120px;max-width:340px}' +
      '.ct-acc-btn:hover{border-color:#8b5cf6}' +
      '.ct-dot{width:8px;height:8px;border-radius:50%;flex:none}' +
      '.ct-accname{font-family:ui-monospace,Consolas,monospace;flex:1 1 auto;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}' +
      '.ct-caret{color:var(--ct-mut);font-size:10px}' +
      '.ct-menu{display:none;position:absolute;right:18px;top:calc(100% + 4px);min-width:230px;background:var(--ct-bg);border:1px solid var(--ct-bd);border-radius:10px;box-shadow:0 10px 26px rgba(0,0,0,.28);padding:6px;z-index:70}' +
      '.ct-menu.open{display:block}' +
      '.ct-menu-hd{padding:7px 10px 4px;font-weight:800;font-size:12.5px;color:var(--ct-fg)}' +
      '.ct-menu-row{padding:2px 10px;font-size:11.5px;color:var(--ct-mut)}' +
      '.ct-menu-row b{font-family:ui-monospace,Consolas,monospace;color:var(--ct-fg)}' +
      '.ct-menu-dim{padding-bottom:6px;border-bottom:1px solid var(--ct-bd);margin-bottom:4px}' +
      '.ct-menu-it{display:block;width:100%;text-align:left;padding:7px 10px;border:0;background:transparent;color:var(--ct-fg);text-decoration:none;font-size:12.5px;border-radius:7px;cursor:pointer;font-family:inherit}' +
      '.ct-menu-it:hover{background:var(--ct-chip);color:#a78bfa}' +
      '.ct-menu-out{color:#f87171;margin-top:4px;border-top:1px solid var(--ct-bd);border-radius:0 0 7px 7px;padding-top:9px}' +
      '.ct-menu-out:hover{color:#f87171;background:rgba(248,113,113,.12)}' +
      '.ct-lnk{padding:5px 11px;border-radius:7px;background:#8b5cf6;color:#fff;text-decoration:none;font-weight:700;font-size:12px}' +
      '@media (max-width:900px){.ct-tabs{display:none}.ct-brand{font-size:12px}}' +
      /* 品牌「◀ AppLink」始终保留：它本身就是回官网的入口，用户明确要求保留。
         右侧的「官网首页」按钮在桌面端隐藏，避免同一目的地出现两个入口、也把空间还给 tab。 */
      '@media (min-width:901px){.ct-home{display:none}}';
    document.head.appendChild(st);
  }
  document.addEventListener('click', function () {
    var m = document.getElementById('ct-menu');
    if (m) m.classList.remove('open');
  });
  function boot() { injectStyle(); if (!ConsoleTop.gate()) return; ConsoleTop.render(); }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot);
  else boot();
})();
