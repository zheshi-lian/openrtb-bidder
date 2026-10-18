/* nav.js —— AppLink 全站唯一顶部导航（v2：按角色分组，替代各页散落的旧 header 导航）
 * 用法：页面 </body> 前引入 <script src="/nav.js"></script>
 * 架构：广告主 · 投放（买量） / 开发者 · 变现（流量） / 平台运营 / 演示与示例
 */
(function () {
  var SITE = window.AppLinkSite;
  if (!SITE) {
    // 真源缺失时不静默失败：否则官网顶栏会整条消失且没有任何线索。
    console.error('[nav] 缺少 /sitemap.js —— 官网顶栏未渲染。请在引入 nav.js 之前引入 sitemap.js。');
    return;
  }
  // 已登录开发者 vs 未入驻访客：开发者链路的首个入口不同。
  // 对标竞品（AppLovin / 汇量）：入驻是一次性动作，入驻完成后不再展示"去入驻"，只给入驻与接入信息。
  // 角色链路（竞品口径：AppLovin ADVERTISE / MAX、汇量 Mintegral 都是「买量」与「变现」两套独立账号体系）。
  // 已登录某角色后，另一条链路的工作台入口在导航里置灰并说明原因 ——
  // 而不是让人点进去、页面加载出来再被一脚踢回本职工作台（闪一下就跳走，像坏了）。
  function curTop(k) { return localStorage.getItem(k) || sessionStorage.getItem(k) || ''; }
  var ROLE = {
    admin:      { cn: '平台运营', tone: '#f59e0b', home: '/console.html',          flow: '平台运营' },
    advertiser: { cn: '广告主',   tone: '#3b82f6', home: '/campaigns.html',        flow: '广告主投放' },
    publisher:  { cn: '开发者',   tone: '#22c55e', home: '/publisher_report.html', flow: '开发者变现' },
  };
  var _meTop = null;
  try { _meTop = curTop('applink_admin') ? JSON.parse(curTop('applink_admin')) : null; } catch (e) { _meTop = null; }
  var myType = (_meTop && _meTop.token && ROLE[_meTop.type]) ? _meTop.type : '';   // '' = 未登录
  // 登录者视觉标识：未登录不显示徽标，避免误导"我已经是XX角色"
  var myLabel = myType ? ROLE[myType].cn : '';
  var mePub = !!(_meTop && _meTop.type === 'publisher' && _meTop.token);
  // item.roles 未声明 = 全角色可用；'guest' 代表未登录也可见
  function allowed(item) {
    if (!item.roles) return true;
    if (!myType) return item.roles.indexOf('guest') >= 0;
    return item.roles.indexOf(myType) >= 0;
  }
  var ADV_ROLES = ['advertiser', 'admin', 'guest'];
  var PUB_ROLES = ['publisher', 'admin', 'guest'];

  // ★ 角色面下的二级/三级条目【只来自 sitemap.js】，与控制台顶栏、三级 pill 同源。
  //   此前官网这里另写一份平铺清单：改了控制台忘改官网（或反之），
  //   两边条数与层级就对不上 —— 这正是"为什么需要营销 1/2 级"被质疑的根因。
  //   现在两者是同一份数据的两种呈现：官网全量展示（跨角色项置灰说明），控制台按角色过滤。
  function itemsOfRole(role, roles) {
    return SITE.domainsOfRole(role).map(function (d) {
      var it = { href: d.parent, label: d.label, roles: roles };
      // 有三级子页的域，在官网顶栏展开为子菜单（与控制台三级 pill 同一份 links）
      if (d.links && d.links.length) {
        it.children = d.links.map(function (l) {
          return { href: l.href, label: l.label, roles: roles };
        });
      }
      return it;
    });
  }

  var advItems = [{ href: '/register.html', label: '自助开户 Onboarding', roles: ['advertiser', 'guest'] }]
    .concat(itemsOfRole('advertiser', ADV_ROLES));

  // 对标竞品（AppLovin / 汇量）：入驻是一次性动作，入驻完成后不再展示"去入驻"。
  var pubItems = (mePub ? [] : [{ href: '/register.html#publisher', label: '自助入驻 Onboarding', roles: ['publisher', 'guest'] }])
    .concat(itemsOfRole('publisher', PUB_ROLES));

  var GROUPS = [
    // 1️⃣ 广告主投放（买量）：二级 = 域，三级 = 域内子页（与控制台同源）
    { label: 'Advertiser · 广告主投放', flow: '广告主投放', items: advItems },
    // 2️⃣ 开发者变现（流量）：同上
    { label: 'Publisher · 开发者变现', flow: '开发者变现', items: pubItems },
    // 3️⃣ 产品：定价 / 说明书（免费工具已归入 Resources 组，不再混在产品里）
    { label: 'Product · 产品', items: [
      { href: '/pricing.html', label: '定价 Pricing' },
      { href: '/product-spec.html', label: '产品说明书' },
    ]},
    // 4️⃣ 免费工具：无需开户即可用，是官网获客与 SEO 的主入口，故独立成组（对标行业惯例）。
    //    与 Demo 组的区别：Resources 是【真能拿来算的工具】，Demo 是【看平台怎么跑的演示】。
    { label: 'Resources · 免费工具', items: [
      { href: '/tool/ecpm-score.html', label: "免费 eCPM′ 打分器" },
      { href: '/app-report.html', label: 'App 技术栈情报 · 免费查询' },
    ]},
    // 4️⃣ 文档：接入 / SDK / DSP / 合规
    { label: 'Docs · 文档', items: [
      { href: '/docs.html', label: '接入文档' },
      { href: '/sdk-guide.html', label: '原生 SDK 接入（iOS/Android）' },
      { href: '/dsp.html', label: '外部 DSP 接入（需求方）' },
      // 「竞争对手」内容此前只有 product-spec.html 里的一个锚点，全站无入口 → 找不到。
      // 这里给一个明确的官网入口；而「竞品对标」看板是广告主投放决策工具，
      // 归广告主链路 · 增长看板（报表）域三级，由 domainnav.js 渲染。
      { href: '/product-spec.html#competitors', label: '竞品分析 · 行业经验' },
    ]},
    // 5️⃣ 合规与信任：提为一级组。理由——这是尽调、客户准入、投资人必看的页面，
    //    埋在 Docs 里会被当成"开发文档的一部分"而错过。
    //    ⚠ 注意 security.html 不在这里：它标题虽叫「账号安全」，实际是【个人 2FA 设置页】
    //    （调 /api/account/2fa/*），需登录且与"平台安全白皮书"无关，
    //    放对外一级组会造成"未登录点了就跳登录页"。已改挂控制台右上角账户菜单。
    // 只放真实存在的页面，不为"看起来不单薄"而拼凑锚点——
    // product-spec.html 里并没有 #fair-auction，硬加会成为点了没反应的死链。
    { label: 'Trust · 合规与信任', items: [
      { href: '/compliance.html', label: '合规与测试说明（SOC2 / Test ID）' },
    ]},
    // 演示与示例（非角色主链路，不占一级目录）
    // 一级入口 = 平台实景总览（价值链 + 两个真实客户 App 的实景体验），
    // 广告主 / 媒体 / 激励广告 / 回归控制台作为它的次级入口，不再各自为战散成独立演示页。
    // 演示与示例（非角色主链路，不占一级目录）
    // 一级入口 = 平台实景总览（价值链 + 两个真实客户 App 的实景体验）。
    // ★ 下方「待判定」一部分是线上存在但此前【没有任何导航入口】的页面（孤儿页）。
    //   按用户要求全部收进来以便逐个检查归属，不删除、不隐藏 —— 判定后再决定
    //   是归位到业务链路、还是正式归档。用 (待定) 标注，避免误当成已完成的正式页面。
    { label: 'Demo · 演示与示例', home: '/ai-app-demo.html',
      desc: '前 5 项为正式演示；标 (待定) 的是线上存在但无导航入口的页面，收在此处待确认归属。',
      items: [
      { href: '/ai-app-demo.html', label: '平台实景 · 价值链' },
      { href: '/advertiser-demo.html', label: '广告主演示平台' },
      { href: '/media-demo.html', label: '媒体演示平台' },
      { href: '/reward-demo.html', label: '激励广告 · 积分闭环' },
      { href: '/demo-console.html', label: '回归控制台（深一层）' },
      // ── 以下为演示类孤儿页（有明确用途，仅缺入口）──
      { href: '/ai-native-demo.html', label: 'AI 原生广告演示台' },
      { href: '/family-homework.html', label: '家庭作业本（示例 App）' },
      // App 情报查询是【可对外使用的免费工具】，已归入 Resources 组，此处不重复
      { href: '/ecpm_demo.html', label: 'eCPM 估算演示' },
      { href: '/applink-activity.html', label: '互推活动' },
      // ── 以下为待判定归属（原无入口，收进来供逐个检查）──
      { href: '/tickets.html', label: '工单 Tickets（待定）' },
      { href: '/contracts.html', label: '合同 Contracts（待定）' },
      { href: '/ops_console.html', label: '运营控制台 Ops（待定）' },
      { href: '/activity_admin.html', label: '活动管理后台（待定）' },
      { href: '/advertiser-dashboard.html', label: '广告主看板（待定）' },
    ]},
  ];
  function lockTip(flow) {
    if (!myType) return '';
    return '当前登录身份为「' + myLabel + '」，' + flow + '属于另一条独立链路，需要用对应的 ' + flow + ' 账号登录。点击菜单项查看原因与下一步。';
  }
  // 跨链路被挡时给「说明 + 下一步」，而不是静默跳走或直接踢回本职后台
  function showLocked(flow, item) {
    if (!myType || !ROLE[myType]) return;   // 未登录不存在"跨链路被挡"，永不弹这个框
    var old = document.getElementById('applink-lock'); if (old) old.remove();
    var want = (flow.indexOf('开发者') >= 0 || flow.indexOf('Publisher') >= 0) ? 'publisher' : 'advertiser';
    var wantCn = ROLE[want].cn;
    var isSameLogin = (_meTop && ROLE[want]);
    var ov = document.createElement('div');
    ov.id = 'applink-lock';
    ov.style.cssText = 'position:fixed;inset:0;z-index:1000000;background:rgba(3,8,20,.72);display:flex;align-items:center;justify-content:center;padding:20px';
    ov.innerHTML =
      '<div style="max-width:460px;background:#16203a;border:1px solid #26355c;border-radius:14px;padding:20px 22px;' +
      'font:13.5px/1.75 system-ui,\'Microsoft YaHei\',sans-serif;color:#e8eefc;box-shadow:0 16px 44px rgba(0,0,0,.55)">' +
        '<div style="font-size:15px;font-weight:700;margin-bottom:10px">当前账号无权进入「' + flow + '」</div>' +
        '<div style="color:#b8c6e2">你正以 <b style="color:' + ROLE[myType].tone + '">' + myLabel + '</b>' +
          (isSameLogin ? '（' + (_meTop.username || '') + '）' : '') + ' 身份登录，刚刚点击的是 <b>' + item + '</b>。<br>' +
          '买量（广告主投放）与变现（开发者变现）是<b>两套互相隔离的账号体系</b>：各自有独立的账号、数据与结算，' +
          '一个账号只能看到自己链路内的数据（对标 AppLovin ADVERTISE / MAX、汇量 Mintegral）。</div>' +
        '<div style="margin-top:16px;display:flex;gap:8px;flex-wrap:wrap">' +
          '<a href="/login.html" style="flex:1;min-width:150px;text-align:center;background:linear-gradient(92deg,#3b82f6,#22d3ee);' +
            'color:#04122a;border:0;border-radius:8px;padding:9px 14px;font-weight:700;text-decoration:none">切换 / 登录' + wantCn + '账号</a>' +
          '<a href="/register.html#' + want + '" style="flex:1;min-width:150px;text-align:center;background:#1f2942;' +
            'color:#e8eefc;border:1px solid #26355c;border-radius:8px;padding:9px 14px;text-decoration:none">还没有？免费' +
            (want === 'publisher' ? '入驻开发者' : '开广告主户') + '</a>' +
        '</div>' +
        '<div style="margin-top:12px;display:flex;gap:8px">' +
          '<a href="' + ROLE[myType].home + '" style="flex:1;text-align:center;background:#10182e;color:#9fb4dc;border:1px solid #26355c;' +
            'border-radius:8px;padding:8px 14px;text-decoration:none">回我的' + ROLE[myType].flow + '工作台</a>' +
          '<button type="button" style="flex:1;background:transparent;color:#8a93a6;border:1px solid #26355c;border-radius:8px;' +
            'padding:8px 14px;cursor:pointer;font:inherit" data-close>知道了</button>' +
        '</div>' +
      '</div>';
    document.body.appendChild(ov);
    ov.addEventListener('click', function (e) {
      if (e.target === ov || (e.target.dataset && e.target.dataset.close !== undefined)) ov.remove();
    });
  }

  var path = location.pathname;
  var style = document.createElement('style');
  style.textContent =
    '#applink-nav{position:sticky;top:0;z-index:99999;display:flex;align-items:center;gap:2px;' +
    'padding:0 16px;height:56px;font:13px/1.45 -apple-system,BlinkMacSystemFont,"Segoe UI","PingFang SC","Microsoft YaHei",sans-serif;' +
    'background:linear-gradient(180deg,rgba(14,20,40,.97),rgba(9,13,28,.92));' +
    'backdrop-filter:blur(16px) saturate(160%);-webkit-backdrop-filter:blur(16px) saturate(160%);' +
    'border-bottom:1px solid rgba(255,255,255,.07);' +
    'box-shadow:inset 0 1px 0 rgba(255,255,255,.05),0 14px 40px -18px rgba(0,0,0,.8)}' +
    '#applink-nav::after{content:"";position:absolute;left:0;right:0;bottom:0;height:1px;background:linear-gradient(90deg,transparent,rgba(56,189,248,.55),rgba(34,211,238,.55),transparent)}' +
    '#applink-nav .brand{color:#fff;font-weight:800;margin-right:18px;letter-spacing:.3px;text-decoration:none;font-size:15.5px;text-shadow:0 0 22px rgba(56,189,248,.4);transition:text-shadow .2s ease,transform .2s ease}' +
    '#applink-nav .brand:hover{text-shadow:0 0 30px rgba(56,189,248,.75);transform:translateY(-.5px)}' +
    '#applink-nav .grp{position:relative}' +
    '#applink-nav .glabel{display:inline-flex;align-items:center;color:#a3aec8;padding:8px 13px;border-radius:9px;cursor:pointer;' +
    'user-select:none;font-weight:500;transition:color .16s ease,background .16s ease}' +
    '#applink-nav .grp:hover .glabel,#applink-nav .glabel:hover{background:rgba(56,189,248,.12);color:#fff}' +
    '#applink-nav .grp.on .glabel{color:#fff;font-weight:600;background:rgba(56,189,248,.13)}' +
    // ⚠ 菜单与标题之间的间隙原本用 padding-top:12px，但下一行 padding:6px 是【简写属性】，
    //    会把 padding-top 一起覆盖掉 —— 菜单直接贴到标题上，视觉上就是"没对齐"。
    //    改用 margin-top（padding 与 margin 互不覆盖），背景也不会延伸进间隙里。
    '#applink-nav .menu{display:none;position:absolute;top:100%;left:0;min-width:196px;margin-top:10px;' +
    'background:rgba(19,26,48,.97);backdrop-filter:blur(18px) saturate(160%);-webkit-backdrop-filter:blur(18px) saturate(160%);' +
    'border:1px solid rgba(255,255,255,.1);border-radius:13px;padding:6px;' +
    'box-shadow:0 22px 48px -16px rgba(0,0,0,.7),0 2px 10px rgba(0,0,0,.32)}' +
    '#applink-nav .grp:hover .menu,#applink-nav .grp.open .menu{display:block}' +
    '#applink-nav .menu a{position:relative;display:block;color:#b6c1da;text-decoration:none;padding:8px 12px 8px 14px;border-radius:9px;white-space:nowrap;' +
    'transition:color .16s ease,background .16s ease}' +
    '#applink-nav .menu a::before{content:"";position:absolute;left:6px;top:50%;transform:translateY(-50%);width:0;height:15px;border-radius:2px;background:linear-gradient(180deg,#38bdf8,#22d3ee);transition:width .16s ease}' +
    // ⚠ 原本 hover 时 padding-left 从 14px 变 16px，文字会【横向抖动 2px】——
    //    这是"下拉菜单没对齐"最直观的来源。hover 反馈交给左侧 ::before 光条即可，不动文字位置。
    '#applink-nav .menu a:hover{background:rgba(56,189,248,.12);color:#fff}' +
    '#applink-nav .menu a:hover::before{width:3px}' +
    '#applink-nav .menu a.on{background:linear-gradient(92deg,rgba(56,189,248,.92),rgba(34,211,238,.86));color:#04122a;font-weight:700}' +
    '#applink-nav .gdesc{font-size:11px;color:#77839d;padding:6px 12px 8px;line-height:1.5;' +
    'border-bottom:1px solid rgba(255,255,255,.07);margin-bottom:4px}' +
    /* 标题与菜单之间的 12px 视觉间隙用透明桥接，鼠标下移穿过时仍保持 .grp:hover，菜单不消失 */
    '#applink-nav .grp::after{content:"";position:absolute;left:0;right:0;top:100%;height:12px;z-index:1}' +
    /* 跨链路项：置灰但可见。参考 AppLovin/汇量——另一条链路的入口仍展示（说明平台有这条能力），
       只是明确"当前账号不能进"，并给下一步。不做"直接消失"，否则用户会以为什么功能都没有。 */
    // ⚠ .dis（跨链路置灰项）原本 padding 是 8px 12px，而可点击项 a 是 8px 12px 8px 14px，
    //    左内边距差 2px → 置灰项与可点击项的文字【左边缘对不齐】。这里统一成同一套内边距。
    '#applink-nav .menu .dis{display:block;color:#5c6680;text-decoration:none;padding:8px 12px 8px 14px;border-radius:9px;' +
    'white-space:nowrap;cursor:help;font-size:13px;opacity:.85;transition:color .16s ease,background .16s ease,opacity .16s ease}' +
    '#applink-nav .menu .dis:hover{background:rgba(255,255,255,.045);color:#7c88a5;opacity:1}' +
    '#applink-nav .grp.locked .glabel{color:#66708a}' +
    '#applink-nav .grp.locked .glabel:hover{background:rgba(255,255,255,.05);color:#8994b0}' +
    /* 三级菜单（子菜单）样式 - 对标 AppLovin/Mintegral 的导航结构 */
    '#applink-nav .sub{position:relative}' +
    '#applink-nav .sub > a{display:flex;align-items:center;justify-content:space-between;padding:8px 12px 8px 14px;border-radius:9px;' +
    'color:#b6c1da;text-decoration:none;font-size:13px;transition:color .16s ease,background .16s ease;cursor:pointer}' +
    '#applink-nav .sub > a:hover{background:rgba(56,189,248,.12);color:#fff}' +
    '#applink-nav .sub .caret{font-size:10px;opacity:.6;transition:transform .2s ease}' +
    '#applink-nav .sub:hover .caret,#applink-nav .sub.open .caret{transform:rotate(90deg)}' +
    '#applink-nav .sub-menu{display:none;position:absolute;left:100%;top:0;min-width:180px;padding:6px 0 6px 4px;' +
    'background:rgba(19,26,48,.98);backdrop-filter:blur(18px) saturate(160%);-webkit-backdrop-filter:blur(18px) saturate(160%);' +
    'border:1px solid rgba(255,255,255,.1);border-radius:13px;box-shadow:0 22px 48px -16px rgba(0,0,0,.7),0 2px 10px rgba(0,0,0,.32);' +
    'z-index:100}' +
    '#applink-nav .sub:hover .sub-menu,#applink-nav .sub.open .sub-menu{display:block}' +
    '#applink-nav .sub-menu a{display:block;color:#b6c1da;text-decoration:none;padding:8px 14px;border-radius:9px;font-size:13px;' +
    'white-space:nowrap;transition:color .16s ease,background .16s ease,padding .16s ease}' +
    '#applink-nav .sub-menu a::before{content:"";position:absolute;left:6px;top:50%;transform:translateY(-50%);width:0;height:15px;border-radius:2px;background:linear-gradient(180deg,#38bdf8,#22d3ee);transition:width .16s ease}' +
    '#applink-nav .sub-menu a:hover{background:rgba(56,189,248,.12);color:#fff;padding-left:16px}' +
    '#applink-nav .sub-menu a:hover::before{width:3px}' +
    '#applink-nav .sub-menu a.on{background:linear-gradient(92deg,rgba(56,189,248,.92),rgba(34,211,238,.86));color:#04122a;font-weight:700}' +
    /* 二级菜单项（有子菜单的） */
    '#applink-nav .menu .sub-item{position:relative;margin:0 6px 4px 10px}' +
    '#applink-nav .menu .sub-item-label{padding:8px 14px;border-radius:9px;color:#b6c1da;font-size:13px;' +
    'cursor:pointer;display:flex;align-items:center;justify-content:space-between;transition:color .16s ease,background .16s ease}' +
    '#applink-nav .menu .sub-item-label:hover{background:rgba(56,189,248,.12);color:#fff}' +
    '#applink-nav .menu .sub-item-label .arrow{font-size:10px;opacity:.6;transition:transform .2s ease}' +
    '#applink-nav .menu .sub-item.open .arrow{transform:rotate(180deg)}' +
    '#applink-nav .menu .sub-item-children{display:none;padding:4px 0 4px 16px;border-left:1px solid rgba(56,189,248,.2);margin-left:18px}' +
    '#applink-nav .menu .sub-item.open .sub-item-children{display:block}' +
    '#applink-nav .menu .sub-item-children a{display:block;color:#93a3c4;text-decoration:none;padding:6px 12px;border-radius:8px;font-size:12.5px;' +
    'white-space:nowrap;transition:color .16s ease,background .16s ease,padding .16s ease}' +
    '#applink-nav .menu .sub-item-children a:hover{background:rgba(56,189,248,.1);color:#fff;padding-left:14px}' +
    '#applink-nav .menu .sub-item-children a.on{background:linear-gradient(92deg,rgba(56,189,248,.85),rgba(34,211,238,.8));color:#04122a;font-weight:600}' +
    /* 右上角账号菜单（切换账号 / 登出）：登录后必须能退出，否则用户被困在当前账号里 */
    '#applink-nav .navm{position:relative}' +
    '#applink-nav .navm-btn{background:linear-gradient(92deg,#38bdf8,#22d3ee);color:#04122a;border:0;border-radius:9px;' +
    'padding:7px 13px;font-weight:700;font-size:13px;cursor:pointer;white-space:nowrap;font-family:inherit;' +
    'box-shadow:0 6px 18px -6px rgba(34,211,238,.55);transition:transform .16s ease,box-shadow .16s ease}' +
    '#applink-nav .navm-btn:hover{transform:translateY(-1px);box-shadow:0 10px 24px -6px rgba(34,211,238,.7)}' +
    '#applink-nav .navm-caret{font-size:10px;opacity:.75}' +
    '#applink-nav .navm-menu{display:none;position:absolute;right:0;top:100%;min-width:216px;padding-top:10px;' +
    'background:rgba(19,26,48,.98);backdrop-filter:blur(18px) saturate(160%);-webkit-backdrop-filter:blur(18px) saturate(160%);' +
    'border:1px solid rgba(255,255,255,.1);border-radius:13px;padding:6px;' +
    'box-shadow:0 22px 48px -16px rgba(0,0,0,.7);z-index:100000}' +
    '#applink-nav .navm-menu.open{display:block}' +
    '#applink-nav .navm::after{content:"";position:absolute;right:0;top:100%;width:170px;height:10px}' +
    '#applink-nav .navm-hd{padding:8px 10px 6px;font-weight:700;font-size:12.5px;color:#fff}' +
    '#applink-nav .navm-it{display:block;width:100%;text-align:left;padding:8px 10px;border:0;background:transparent;' +
    'color:#b6c1da;text-decoration:none;font-size:12.5px;border-radius:9px;cursor:pointer;font-family:inherit;' +
    'transition:color .16s ease,background .16s ease}' +
    '#applink-nav .navm-it:hover{background:rgba(255,255,255,.07);color:#fff}' +
    '#applink-nav .navm-out{color:#fb7185;margin-top:4px;border-top:1px solid rgba(255,255,255,.08);' +
    'border-radius:0 0 9px 9px;padding-top:10px}' +
    '#applink-nav .navm-out:hover{color:#fb7185;background:rgba(251,113,133,.13)}';
  document.head.appendChild(style);

  var html = '<a class="brand" href="/home.html">AppLink</a>';
  // 【P1 全局测试模式标记】：是否显示 TEST MODE 徽标由后端真源（/api/env）决定。
  // 这里【初始隐藏】而不是先显示再隐藏：先渲染再改就是用户看到的"闪现一下 TEST MODE"，
  // 首屏即终态（含 sessionStorage 缓存的上一结论），异步请求只做校准。
  html += '<span id="test-mode-badge" style="display:none;margin-right:14px;padding:3px 8px;font-size:11px;font-weight:700;letter-spacing:.06em;' +
    'color:#fcd34d;background:rgba(251,191,36,.14);border:1px solid rgba(251,191,36,.35);border-radius:99px;white-space:nowrap;' +
    'cursor:pointer" title="演示/测试环境：所有账号默认测试身份，供给与需求均为测试数据；外部 DSP 为本地 sim 演示">' +
    '⚠️ TEST MODE' +
    '</span>';
  for (var g = 0; g < GROUPS.length; g++) {
    var grp = GROUPS[g];
    var grpOn = false, locked = 0;
    for (var j = 0; j < grp.items.length; j++) {
      if (path === grp.items[j].href || (grp.items[j].href === '/media-demo.html' && path === '/')) grpOn = true;
      if (!allowed(grp.items[j])) locked++;
    }
    // 整组都被当前角色锁住 → 组标签也降亮度并给出原因；部分锁住则只锁对应项。
    var grpLocked = locked > 0 && locked === grp.items.length;
    var glabel = grp.home
      ? '<a class="glabel" href="' + grp.home + '">' + grp.label + '</a>'
      : '<span class="glabel"' + (grpLocked ? ' title="' + lockTip(grp.flow || grp.label) + '"' : '') + '>' + grp.label + '</span>';
    html += '<div class="grp' + (grpOn ? ' on' : '') + (grpLocked ? ' locked' : '') + '">' + glabel +
      '<div class="menu"><div class="gdesc">' + (grp.desc || '') + '</div>';
    for (var i = 0; i < grp.items.length; i++) {
      var it = grp.items[i];
      var on = path === it.href || (it.href === '/media-demo.html' && path === '/');
      // 检查是否有子菜单（三级目录）
      if (it.children) {
        // 渲染二级菜单项（有子菜单的）
        var hasOnChild = false;
        for (var c = 0; c < it.children.length; c++) {
          if (path === it.children[c].href) { hasOnChild = true; break; }
        }
        html += '<div class="sub-item' + (hasOnChild ? ' open' : '') + '">';
        html += '<div class="sub-item-label">' + it.label + '<span class="arrow">▸</span></div>';
        html += '<div class="sub-item-children">';
        for (var c = 0; c < it.children.length; c++) {
          var child = it.children[c];
          var childOn = path === child.href;
          if (!allowed(child)) {
            html += '<span class="dis" data-flow="' + (grp.flow || grp.label) + '" data-item="' + child.label + '" title="点击了解原因与下一步">' +
              child.label + '</span>';
            continue;
          }
          html += '<a href="' + child.href + '"' + (childOn ? ' class="on"' : '') + '>' + child.label + '</a>';
        }
        html += '</div></div>';
        continue;
      }
      // 普通链接项
      if (!allowed(it)) {
        html += '<span class="dis" data-flow="' + (grp.flow || grp.label) + '" data-item="' + it.label + '" title="点击了解原因与下一步">' +
          it.label + '</span>';
        continue;
      }
      html += '<a href="' + it.href + '"' + (on ? ' class="on"' : '') + '>' + it.label + '</a>';
    }
    html += '</div></div>';
  }
  // 复用已有的 #applink-nav（如 home.html 的静态容器），避免与 nav.js 注入的再叠加成两条导航；
  // 没有时才新建并插到 body 顶部（其余营销页走这条）。
  var existing = document.getElementById('applink-nav');
  var nav = existing || document.createElement('div');
  nav.id = 'applink-nav';
  nav.innerHTML = html +
    '<span style="flex:1"></span>' +
    '<span id="applink-auth">' +
      '<a href="/register.html" style="color:#9aa6c0;text-decoration:none;padding:4px 11px;white-space:nowrap">注册</a>' +
      '<a id="平台-login" href="/login.html" style="color:#7fd1ff;text-decoration:none;padding:4px 11px;border:1px solid #3a4358;border-radius:5px;white-space:nowrap">登录</a>' +
    '</span>';
  if (!existing) document.body.insertBefore(nav, document.body.firstChild);
  // 【P1 动态测试模式状态】：徽标是否显示 = 后端真源 /api/env，且以【平台运行模式】为准。
  // 之前只看 is_prod（NODE_ENV），与管理员在控制台切换的 platform_mode 是两套开关：
  // 管理员切到生产模式（system_config.platform_mode=production）后，
  // /api/env.test_mode 已变 false，但 is_prod 仍是 false → 首页继续挂着 TEST MODE（文案与后端脱节）。
  // 现在：test_mode=true 才显示；platform_mode=production 一律隐藏。
  var ENV_CACHE_KEY = 'applink_env_cache';
  var ENV_CACHE_TTL = 5 * 60 * 1000;
  function readEnvCache() {
    try {
      var raw = sessionStorage.getItem(ENV_CACHE_KEY); if (!raw) return null;
      var o = JSON.parse(raw);
      if (!o || !o.ts || (Date.now() - o.ts) > ENV_CACHE_TTL) return null;
      return o.env;
    } catch (e) { return null; }
  }
  function writeEnvCache(env) {
    try { sessionStorage.setItem(ENV_CACHE_KEY, JSON.stringify({ ts: Date.now(), env: env })); } catch (e) {}
  }
  var applyEnv = function (env) {
      if (!env) return;
      var badge = document.getElementById('test-mode-badge');
      if (!badge) return;
      // 兼容旧后端（无 test_mode 字段）时退回 is_prod 判定
      var isTest = (env.test_mode === undefined || env.test_mode === null) ? (env.is_prod !== true) : (env.test_mode === true);
      if (!isTest) {
        badge.style.display = 'none';   // 平台已切生产模式：不再显示 TEST MODE 徽标
      } else {
        badge.style.display = 'inline-block';
        // 演示/测试环境：保持徽标，点击跳合规说明
        badge.setAttribute('onclick', "location.href='/compliance.html'");
        // 动态更新 title 以反映最新外部 DSP / SOC2 状态
        var parts = [];
        if (env.external_dsp_simulated) parts.push('外部 DSP 为本地 sim 演示');
        if (env.all_accounts_test) parts.push('所有账号默认测试身份');
        if (env.soc2_status && env.soc2_status !== 'certified') parts.push('SOC2 ' + env.soc2_status);
        if (parts.length) badge.title = '演示/测试环境 · ' + parts.join(' · ');
      }
      // 若页面已有 #test-mode-banner（如首页顶部横幅），同步其文案（只同步一次，避免重复追加链接）
      var banner = document.getElementById('test-mode-banner');
      if (banner && env.test_mode_banner && banner.getAttribute('data-env-synced') !== '1') {
        banner.setAttribute('data-env-synced', '1');
        banner.textContent = env.test_mode_banner;
        // 保留末尾链接
        var link = document.createElement('a');
        link.href = '/compliance.html';
        link.style.cssText = 'color:#fcd34d;text-decoration:underline';
        link.textContent = ' SOC2 合规说明 →';
        banner.appendChild(document.createTextNode(' '));
        banner.appendChild(link);
      }
  };
  var syncEnv = function () {
    return fetch('/api/env', { cache: 'no-store' }).then(function (r) { return r.json(); }).then(function (env) {
      if (!env) return;
      writeEnvCache(env);
      applyEnv(env);
    }).catch(function () { /* /api/env 不可用不影响导航 */ });
  };
  // ① 先用上一次的结论同步渲染（首屏即终态，不闪）→ ② 再异步校准（管理员切了模式也能跟上）
  applyEnv(readEnvCache());
  syncEnv();
  // 管理员常在另一个标签页（控制台）切换模式后切回本站：页面没重载就不会重新拉取，
  // 徽标会停在旧状态 → 回前台时重新取一次真源。
  document.addEventListener('visibilitychange', function () { if (!document.hidden) syncEnv(); });
  // 品牌链接：已在首页时点击不再整页重载（避免"点一下闪一下"的体验），改为平滑回到顶部
  var brand = nav.querySelector('.brand');
  if (brand) brand.addEventListener('click', function (e) {
    if (location.pathname === '/home.html' || location.pathname === '/' || location.pathname === '') {
      e.preventDefault(); try { window.scrollTo({ top: 0, behavior: 'smooth' }); } catch (err) { window.scrollTo(0, 0); }
    }
  });
  // 点击切换（兼容不响应 hover 的环境）；点击其它区域收起
  nav.addEventListener('click', function (e) {
    var grp = e.target.closest ? e.target.closest('.grp') : null;
    var open = nav.querySelectorAll('.grp.open');
    for (var k = 0; k < open.length; k++) if (open[k] !== grp) open[k].classList.remove('open');
    if (grp && e.target.classList && e.target.classList.contains('glabel')) grp.classList.toggle('open');
    // 三级菜单：点击二级标签展开/收起子菜单
    var subItem = e.target.closest ? e.target.closest('.sub-item') : null;
    if (subItem && e.target.classList && e.target.classList.contains('sub-item-label')) {
      e.stopPropagation();
      subItem.classList.toggle('open');
    }
  });
  document.addEventListener('click', function (e) {
    if (!nav.contains(e.target)) {
      var open = nav.querySelectorAll('.grp.open');
      for (var k = 0; k < open.length; k++) open[k].classList.remove('open');
    }
  });
  // 跨链路项被点击：拦下来，弹出「为什么 + 下一步」，绝不真的导航过去（避免进页面再被弹回的闪跳）
  nav.addEventListener('click', function (e) {
    var el = e.target && e.target.closest ? e.target.closest('.dis') : null;
    if (!el) return;
    e.preventDefault(); e.stopPropagation();
    showLocked(el.getAttribute('data-flow') || '', el.getAttribute('data-item') || '');
  });
  // 右上角：公共站导航只显示入口，不显示身份。
  // 身份（账号 + 作用域 + 登出）属于控制台，由 console_top.js 渲染——绝不污染营销页。
  // 只认 admin.js 的会话键 applink_admin（旧 auth_token/auth_user 键是遗留垃圾，已停读）。
  (function () {
    var box = document.getElementById('applink-auth'); if (!box) return;
    var cur = function (k) { return localStorage.getItem(k) || sessionStorage.getItem(k) || ''; };
    var me = null;
    try { me = cur('applink_admin') ? JSON.parse(cur('applink_admin')) : null; } catch (e) { me = null; }
    if (!me || !me.token) return;   // 未登录：保留「注册 / 登录」链接
    var esc = function (s) {
      return String(s == null ? '' : s).replace(/[&<>"]/g, function (c) {
        return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c];
      });
    };
    var home = me.type === 'advertiser' ? '/campaigns.html'
             : (me.type === 'publisher' ? '/publisher_report.html' : '/console.html');
    var homeLabel = me.type === 'advertiser' ? '进入广告主投放'
                  : (me.type === 'publisher' ? '进入开发者变现' : '管理后台');
    // 原先登录后只有一个「进入XX」芯片：已在该工作台时点了只是刷新自己（像没用），
    // 而且全站没有任何登出/切换账号入口 → 用户被困在当前账号里。这里补成真正的账号菜单。
    var homeItem = (location.pathname === home) ? ''
      : '<a class="navm-it" href="' + home + '">' + homeLabel + '</a>';
    box.innerHTML =
      '<div class="navm">' +
        '<button class="navm-btn" type="button">' + esc(me.username || me.type) + ' <span class="navm-caret">▾</span></button>' +
        '<div class="navm-menu">' +
          '<div class="navm-hd"><span style="display:inline-block;width:8px;height:8px;border-radius:50%;' +
            'background:' + ((ROLE[me.type] || {}).tone || '#64748b') + ';margin-right:6px"></span>' +
            esc((ROLE[me.type] || {}).cn || me.type || '') + ' · ' + esc(me.username || '') + '</div>' +
          '<div style="padding:2px 10px 8px;font-size:11.5px;color:#8a93a6;line-height:1.5">' +
            '本账号仅可访问「' + esc((ROLE[me.type] || {}).flow || '') + '」链路；另一条链路的入口在导航里已置灰。</div>' +
          homeItem +
          '<a class="navm-it" href="/login.html">切换 / 登录其他账号</a>' +
          '<button class="navm-it navm-out" type="button">登出</button>' +
        '</div>' +
      '</div>';
    var btn = box.querySelector('.navm-btn');
    var menu = box.querySelector('.navm-menu');
    var outBtn = box.querySelector('.navm-out');
    if (btn && menu) {
      btn.addEventListener('click', function (e) { e.preventDefault(); e.stopPropagation(); menu.classList.toggle('open'); });
      menu.addEventListener('click', function (e) { e.stopPropagation(); });   // 点菜单内部不关闭
    }
    document.addEventListener('click', function () { if (menu) menu.classList.remove('open'); });
    if (outBtn) outBtn.addEventListener('click', function (e) {
      e.preventDefault(); e.stopPropagation();
      try { localStorage.removeItem('applink_admin'); sessionStorage.removeItem('applink_admin'); } catch (err) {}
      ['auth_token', 'auth_role', 'auth_scope', 'auth_user'].forEach(function (k) {
        try { localStorage.removeItem(k); sessionStorage.removeItem(k); } catch (err) {}
      });
      fetch('/api/admin/logout', { method: 'POST' }).catch(function () {});
      location.href = '/login.html';   // 落到登录页，方便直接换账号（与控制台顶栏登出行为一致）
    });
  })();
})();
