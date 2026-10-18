/* sitemap.js —— 全站导航【唯一事实源 / Single Source of Truth】
 *
 * 为什么要有这个文件（第一性原理）：
 *   此前导航被拆成三份、各自维护，必然漂移：
 *     ① nav.js          —— 官网（未登录访客）顶栏，平铺入口
 *     ② console_top.js  —— 控制台顶栏，META.*.flow（一级/二级）
 *     ③ domainnav.js    —— 三级 pill，DOMAIN
 *   更糟的是 console_top.flow 条目还带第三段 sub[]（三级入口），
 *   但每一项都配了 {nosubbar:true} → 顶栏根本不渲染，成了【死数据】。
 *   后果就是前面几轮真实发生的事故：改了 sub 以为改了导航（其实没生效），
 *   或改了 domainnav 而 console_top 没同步 → 进入三级页后目录条目数不一致、时有时无。
 *
 * 收敛后的分层（本文件是唯一的"条目集合"定义处）：
 *   一级 = 角色面（平台运营 / 广告主投放 / 开发者变现）+ 官网
 *   二级 = 业务链路上的「域」，每个域有一个父页（parent）
 *   三级 = 域内的子页（links）；另有 sections = 父页内的页内分区（锚点/切换）
 *
 * 三个渲染器都只读这里，不再自带条目清单：
 *   nav.js         → 官网顶栏（全量展示，跨角色项置灰说明）
 *   console_top.js → 控制台顶栏（按登录角色 + 当前页面所在链路过滤）
 *   domainnav.js   → 三级 pill（按当前页面所在域渲染 links）
 *
 * 用法：任何页面在引入上述三个脚本【之前】引入 <script src="/sitemap.js"></script>。
 *       本文件零依赖、零副作用（不碰 DOM、不发请求），可安全地被任意页面引用。
 */
window.AppLinkSite = (function () {
  // ── 一级：角色面 ────────────────────────────────────────────────
  // 官网面（guest）不参与控制台渲染，只用于营销站说明"平台有哪些能力"。
  var ROLES = {
    admin:      { label: '平台运营', tone: '#f59e0b', home: '/console.html',          flow: '平台运营' },
    advertiser: { label: '广告主',   tone: '#3b82f6', home: '/campaigns.html',        flow: '广告主投放' },
    publisher:  { label: '开发者',   tone: '#22c55c', home: '/publisher_report.html', flow: '开发者变现' }
  };

  // ── 二级（域）+ 三级（links）─────────────────────────────────────
  // 字段说明：
  //   key     域标识（唯一）
  //   role    归属角色面：admin / advertiser / publisher
  //   parent  父页（该二级的默认落地页）
  //   label   二级显示名
  //   oneline 三级与父页入口同排渲染（父页本身也是一个"入口"，不与子页分高低层级）
  //   sections 父页内的页内分区（id 必须真实存在于父页 DOM，否则自动降级为父页锚点链接）
  //   links   三级子页（href 可带 query，如 /adv-media.html?tab=auto）
  //   desc    官网顶栏里该组的说明文案（可选，仅营销站用）
  var DOMAINS = [
    // ════════ 广告主 · 投放链路（对标 AppLovin ADVERTISE）════════
    { key: 'campaigns', role: 'advertiser', parent: '/campaigns.html',
      label: '广告系列 Campaigns', sections: [], links: [] },

    { key: 'attribution', role: 'advertiser', parent: '/adv-attribution.html',
      label: '归因 / 追踪 Attribution', sections: [], links: [] },

    // 增长看板 = 投放分析与交付监控域。
    // 出海验证场（投放前市场/素材验证）与交付引擎（投放中交付保障与赔付口径）
    // 都不是"投放主链路上的一环"，故与竞价监控、竞品对标同排作为三级入口。
    // ★ 本域此前只有「投放监控」一个 section，页面里另外 7 张卡片根本没有目录入口
    //   → 用户只能靠滚动找，也是"页面内容奇怪"的直观来源。
    //   现在把页内 8 张卡片全部登记为三级锚点（第一行），子页链接放第二行（不再 oneline）：
    //     第一行 = 本页内的卡片（看板 / 报表 / 投放前检查，按页面实际顺序排列）
    //     第二行 = 域内的独立子页（竞价监控 / 竞品对标 / 出海验证场 / 交付引擎）
    //   口径：看板回答"怎么样"，报表回答"明细为什么"，检查清单是"投放前的准备"——
    //        三者都属增长看板域，但在目录里分区呈现，避免混在一张卡片流里让人看不懂。
    { key: 'report', role: 'advertiser', parent: '/analytics.html',
      label: '增长看板 Growth',
      sections: [
        { id: 'card-overview',    label: '我的概览',   level: null, anchor: true, tip: '核心 KPI 汇总' },
        { id: 'card-cohort',      label: 'LTV / 留存', level: null, anchor: true, tip: 'D1/D7/D28 留存与 eCPI/LTV/ROAS' },
        { id: 'card-insights',    label: 'AI 洞察',    level: null, anchor: true, tip: '异常归因 → 建议 → 一句结论' },
        { id: 'card-correlation', label: '深度→转化',  level: null, anchor: true, tip: '任务完成深度与转化率相关性' },
        { id: 'card-perf',        label: '分维度报表', level: null, anchor: true, tip: '维度交叉分析，支持导出 CSV' },
        { id: 'card-monitor',     label: '投放监控',   level: null, anchor: true, tip: '每 60 秒自动刷新' },
        { id: 'card-checklist',   label: '投放检查',   level: null, anchor: true, tip: '全部通过才算真正开投' },
        { id: 'card-camps',       label: '计划明细',   level: null, anchor: true, tip: '计划级投放明细' }
      ],
      links: [
        { href: '/bid-monitor.html',          label: '竞价监控' },
        { href: '/competitor-benchmark.html', label: '竞品对标' },
        { href: '/launchpad.html',            label: '出海验证场' },
        { href: '/delivery-engine.html',      label: '交付引擎' }
      ] },

    // ★ 素材库域：此前「素材库」是二级 tab、「创意自动化」只是它页面内的一个 tab，
    //   两者层级不一致（一个在顶栏、一个在页内）。现统一为同一域下的三级：
    //   href 用 ?tab=auto，adv-media.html 启动时已支持按 query 切到创意自动化。
    { key: 'creative', role: 'advertiser', parent: '/adv-media.html',
      label: '创意工坊 AI Studio', oneline: true,
      sections: [],
      links: [
        { href: '/adv-media.html',            label: '素材库' },
        { href: '/adv-media.html?tab=auto',   label: '创意自动化' }
      ] },

    // 账户域：7 个页内分区 + 3 个子页（非 oneline，子页单独成行以体现层级）
    { key: 'account', role: 'advertiser', parent: '/adv-account.html',
      label: '账户 / 账单 Billing',
      sections: [
        { id: 'sec-profile',     label: '账户信息',    level: 'req', tip: '开户资料，建议补全' },
        { id: 'sec-billing',     label: '计费与支付',  level: 'req', tip: '投放必填：账户余额为 0 不会参拍' },
        { id: 'sec-team',        label: '团队与权限',  level: 'opt', tip: '可选：邀请成员、分配角色' },
        { id: 'sec-keys',        label: 'API 密钥',    level: 'opt', tip: '可选：Open API 对接用' },
        { id: 'sec-notif',       label: '通知偏好',    level: 'opt', tip: '可选：邮件 / 站内提醒' },
        { id: 'sec-attribution', label: '归因 & 事件', level: 'rec', tip: '效果投放（ROAS / oCPI）建议配置' },
        { id: 'sec-compliance',  label: '合规 & 隐私', level: 'rec', tip: 'App 类投放建议配置' }
      ],
      links: [
        { href: '/dispute.html',    label: '争议申诉' },
        { href: '/csm.html',        label: 'CSM 客户成功' },
        { href: '/anti-fraud.html', label: '反作弊' }
      ] },

    // ════════ 开发者 · 变现链路（对标 AppLovin MAX / 汇量 Mintegral）═══════
    // 概览/报表域：互推网络（变现收益换额度 + 流量互换）属于变现后的收益运营动作，归三级。
    { key: 'pubreport', role: 'publisher', parent: '/publisher_report.html',
      label: '概览 / 报表 Revenue', oneline: true,
      sections: [{ id: 'sec-overview', label: '收益报表', level: null, anchor: true }],
      links: [
        { href: '/publisher_report.html', label: '收益报表' },
        { href: '/growth-network.html',   label: '互推网络' }
      ] },

    // 应用与版位域 = 开发者从"接入"到"配置"的完整路径，按实际动作顺序排列：
    //   接入引导 → 应用/广告单元 → App 情报申报 → SDK 接入 → 集成自检 → Waterfall 配置
    // ⚠ 此前 console_top 的 sub 里有「App 情报申报 /sdk-intel.html」，
    //   但 domainnav 的 units.links 里没有 → 从 ad_units.html 进去看不到该入口（三级被吞）。
    //   现在以本文件为准，两个渲染器取同一份，杜绝此类漂移。
    { key: 'units', role: 'publisher', parent: '/ad_units.html',
      label: '应用 / 版位 Apps & Units', oneline: true,
      sections: [],
      // ⚠ public:true = 该页【不需要登录】，不进入 console_top 的门禁表。
      //   原因：门禁表此前由本文件的 links 自动派生，等于把"出现在哪个域的目录里"
      //   和"必须登录"混为一谈。但两者是正交的——接入引导、SDK 接入是【文档】，
      //   对标 AppLovin / 汇量的开发者文档，未登录访客本来就该能看；
      //   而广告单元、情报申报、自检、Waterfall 涉及经营数据，才需要登录。
      //   不区分的后果：访客从三级目录点「SDK 接入」被直接弹到登录页，
      //   既看不了文档，也不知道为什么要登录（这是本次反馈的"自动跳转登录页"）。
      links: [
        { href: '/publisher.html', label: '接入引导', public: true },
        { href: '/ad_units.html',  label: '应用 / 广告单元' },
        { href: '/sdk-intel.html', label: 'App 情报申报' },
        { href: '/sdk-guide.html', label: 'SDK 接入', public: true },
        { href: '/integrity.html', label: '集成自检' },
        { href: '/waterfall.html', label: 'Waterfall 配置' }
      ] },

    // 审核/品牌安全域：意图与隐私（授权式 OneID + 端侧标签 + 净室）本质是
    // 隐私合规与品牌安全的同一件事，归本域三级。
    { key: 'review', role: 'publisher', parent: '/pub-review.html',
      label: '审核 / 品牌安全 Review', oneline: true,
      sections: [{ id: 'sec-review', label: '素材/广告审核', level: null, anchor: true }],
      links: [
        { href: '/pub-review.html',     label: '素材/广告审核' },
        { href: '/intent-privacy.html', label: '意图与隐私' }
      ] },

    // 账户与结算域：纯二级（密钥 / 收款 / 结算），无三级子页。
    { key: 'payments', role: 'publisher', parent: '/pub-account.html',
      label: '账户 / 结算 Payments', sections: [], links: [] },

    // ════════ 平台运营（管理面，不是业务链路）═══════════════════
    // 交付引擎 / 意图与隐私 已从运营 tab 移除：它们的主战场在各自业务链路。
    // SMB 增长工作台是平台侧视图，保留在运营面。
    { key: 'console',    role: 'admin', parent: '/console.html',   label: '控制台',       sections: [], links: [] },
    { key: 'dashboard',  role: 'admin', parent: '/dashboard.html', label: '实时大盘',     sections: [], links: [] },
    { key: 'reports',    role: 'admin', parent: '/reports.html',   label: '结算报表',     sections: [], links: [] },
    { key: 'admreview',  role: 'admin', parent: '/review.html',    label: '审核台',       sections: [], links: [] },
    { key: 'strategy',   role: 'admin', parent: '/strategy.html',  label: '策略配置',     sections: [], links: [] },
    { key: 'advanced',   role: 'admin', parent: '/advanced.html',  label: '高级能力',     sections: [], links: [] },
    { key: 'smbgrowth',  role: 'admin', parent: '/smb-growth.html',label: 'SMB 增长工作台', sections: [], links: [] }
  ];

  // 取 href 的 pathname 部分（去掉 ?query / #hash），用于"当前页属于哪个域"的判定
  function pathOf(href) {
    var s = String(href || '');
    var i = s.search(/[?#]/);
    return i >= 0 ? s.slice(0, i) : s;
  }

  // ── 查询：当前路径落在哪个域（自动反查，不再手工维护 UNITS/PUBREP 之类的路径列表）──
  // 此前那份手工列表就是漂移源：加了页面忘了加列表 → 页面挂了 domainnav 却静默不渲染。
  function domainOf(p) {
    var path = pathOf(p);
    for (var i = 0; i < DOMAINS.length; i++) {
      var d = DOMAINS[i];
      if (pathOf(d.parent) === path) return d;
      for (var j = 0; j < d.links.length; j++) {
        if (pathOf(d.links[j].href) === path) return d;
      }
    }
    return null;
  }

  // 某个角色面下的所有域（二级），供 console_top 渲染顶栏
  function domainsOfRole(role) {
    return DOMAINS.filter(function (d) { return d.role === role; });
  }

  // 某个路径所属角色面（用于"当前页面所在链路"判定），取不到时回退 null
  function roleOfPath(p) {
    var d = domainOf(p);
    return d ? d.role : null;
  }

  return {
    ROLES: ROLES,
    DOMAINS: DOMAINS,
    pathOf: pathOf,
    domainOf: domainOf,
    domainsOfRole: domainsOfRole,
    roleOfPath: roleOfPath
  };
})();
