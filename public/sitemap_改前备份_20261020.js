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
  //   oneline 【已升为全站默认】原语义=父页入口与三级同排；现在 domainnav 一律一排渲染，
  //           该字段不再影响行为，保留仅供回溯（勿再靠它调整排版）
  //   parentLabel 父页入口在三级目录里的显示名（可选，默认取 label）
  //   sections 父页内的页内分区（id 必须真实存在于父页 DOM，否则自动降级为父页锚点链接）
  //   links   三级子页（href 可带 query，如 /adv-media.html?tab=auto）
  //   desc    官网顶栏里该组的说明文案（可选，仅营销站用）
  var DOMAINS = [
    // ════════ 广告主 · 投放链路（对标 AppLovin ADVERTISE）════════
    // ① 开投准备 Onboarding = 投放【前】的完整路径：注册 → 充值 → 归因接入 → 素材 → 建计划 → 审核，
    //    已完成项自动勾选（对标 AppLovin ADVERTISE Onboarding / Launch checklist）。
    //    汇量《广告主自助投放平台操作指南》第三部分「（四）投放前准备」同样归在投放模块下，而非报表模块下。
    //    「投放检查」原挂增长看板，语义属投放前，一并归本域。
    // ★ 本域默认 tab = 「投放检查」(/growth-checklist.html)，不是出海验证场：
    //   ① 它是"开投前"的最后一道闸（已建计划 → 审核通过 → 余额充足 → 已有曝光），是必经动作；
    //   ② 上手引导清单（注册 → 充值 → 归因接入 → 素材 → 建计划 → 审核）也挂在这一页
    //      （原挂 /campaigns.html，属"错位"：清单内容是投放前准备，不是计划管理）。
    //   ③ 出海验证场 /launchpad.html 是市场/素材侧的实验场，属于可选，故降为第二个入口。
    //   oneline:true = 二级父页入口与三级同排（与「概览/报表」「审核/品牌安全」同形态），
    //   父页本身就是三级里的第一项，点它即回到默认 tab。
    { key: 'onboarding', role: 'advertiser', parent: '/growth-checklist.html',
      label: '开投准备 Onboarding', oneline: true, sections: [],
      links: [
        { href: '/growth-checklist.html', label: '投放检查' },
        { href: '/launchpad.html',        label: '出海验证场' }
      ] },

    // ② 归因 / 追踪 = 归因接入与效果度量。
    // ⚠ 「交付引擎」曾暂挂本域，2026-10-19 按用户要求【移出导航】暂存 PENDING，同日用户拍板归属【选项 B → 「报表 Reports」】并落位。
    //   移出理由：它的四块内容是【投放中/后】的（因子说明 / 沙箱试算 / "为什么它没量"诊断 / 成本超 20% 赔付承诺），
    //   不是"投放前准备"；竞品口径参考 AppLovin Troubleshooting（独立一级，不在 Welcome 下）、
    //   Pangle Appeal Procedure（Policies and Guidelines）——结论：不能用投放前动作去讲投放中后的诊断，
    //   但归属应落在报表链路（诊断与明细同一域）。落位细节见「报表」域注释。
    //   本域因此保持"纯父页"形态（0 三级），导航里自然降级为可直接点击的父页入口 —— 与「广告系列」同形态。
    //   2026-10-19 用户再确认：保持 0 三级不再补（状态服务于内容——没有内容就不硬撑层级，有内容再加）。
    { key: 'attribution', role: 'advertiser', parent: '/adv-attribution.html',
      label: '归因 / 追踪 Attribution', sections: [], links: [] },

    // ③ AI Creative Studio = 素材生产与创意自动化。二级目录用产品名（AI Creative Studio），
    //    三级目录用功能名（素材库 / 创意自动化）——两级不重名，也不会让人把「素材库」当成整个模块。
    //    口径对标：AppLovin 把 creative 单列为一级能力；Mintegral 的创意线是 Mindworks / Playturbo；
    //    Google Ads 的素材入口叫 Asset library（素材库）。共同点都是「产品名在上、功能名在下」，
    //    与本次两级命名一致。
    //    此前「素材库」是二级 tab、「创意自动化」只是页内 tab，两者层级不一致，现拆成同域两个独立三级页面：
    //    素材库 = /adv-media.html，创意自动化 = /creative-auto.html（后端 /api/creative-auto/* 见 routes_creative_auto.js）。
    //    这样两个功能各自成页、互不干扰，三级目录各给一个真实入口。
    // ★ label 全站同一格式【中文 English】：广告主下拉菜单与控制台二级 tab 都取这个字段，
    //   此前本项只有英文（AI Creative Studio），在一排"开投准备 Onboarding / 广告系列 Campaigns
    //   / 增长优化 Optimization / 报表 Reports / 账号与服务 Account & Support"里是唯一没有中文的，
    //   看着像漏翻译。补中文后六个二级入口格式一致。
    { key: 'creative', role: 'advertiser', parent: '/adv-media.html',
      label: '素材创意 AI Creative Studio', oneline: true,
      sections: [],
      links: [
        { href: '/adv-media.html',            label: '素材库' },
        { href: '/creative-auto.html',        label: '创意自动化' }
      ] },

    // ④ 广告系列 = 计划创建与管理。投放前的准备项已上移到「开投准备」，本域无三级 →
    //    导航里自然降级为可直接点击的父页入口（对标 AppLovin Campaign structure）。
    { key: 'campaigns', role: 'advertiser', parent: '/campaigns.html',
      label: '广告系列 Campaigns', sections: [], links: [] },

    // 增长优化（原「增长看板」，2026-10-19 改名）= 投放分析与优化域。
    //   为什么改名：「看板」只描述"看"，但本域真正的动作是【看了之后怎么优化】——
    //   从概览/洞察/留存的判断，到"为什么没量"的诊断（交付引擎）与成本赔付承诺，
    //   是一条"发现 → 诊断 → 优化"的链路，叫"看板"把后半段说没了。
    //   域内内容全部下沉为【三级页面】，不再用页内 tab 切卡片——
    // 此前 6 张卡片挤在一个页面里靠"看板设置"显隐/排序，用户既要从目录找、又要在页内找，
    // 本次按用户要求把每一项都做成三级控制台入口（与「报表」域同一形态）。
    // 口径（对标竞品）：
    //   增长优化 = 已聚合的洞察 + 诊断 + 优化动作，回答"整体怎么样 / 该怎么改"
    //             （对标 AppLovin Dashboard + Troubleshooting / 汇量「首页数据总览」+「投放优化指引」）
    //   报表     = 维度交叉、下钻、导出，回答"明细是什么"（对标 AppLovin Reporting / 汇量「广告效果监控报表」）
    // 2026-10-19 统一三级目录格式（用户报「analytics.html 与 growth-overview.html 不一致」）：
    // ★ parent 直接取【第一个三级 tab】/growth-overview.html，不再走"落地页 → 再点一次"：
    //   此前 parent 是 /analytics.html（一句结论 + 入口索引），用户从二级 tab 进来还得再切一次，
    //   而且它在三级目录里没有对应 pill（不参与一排），与 /growth-overview.html 的目录形态对不上
    //   —— 这就是"两个页面不一致"的根因。现在：
    //     ① 点二级「增长优化」→ 直接落在第一个三级 tab（我的概览）；
    //     ② /analytics.html 降为本域第二个入口「今日结论」（URL 不变，外链不失效）。
    // ★ 2026-10-19 二次校准：「交付引擎」自「报表」域移入本域。
    //   它是【诊断 + 服务承诺】（为什么没量 / 哪些因子拖后腿 / 成本超 20% 赔付），
    //   动作的落点在"优化"，放在只做数据查询的报表域里会被当成一张报表而埋掉 —— 用户也反馈位置不对。
    //   顺序上放在 AI 洞察之后：洞察说"发生了什么" → 诊断说"为什么" → 才谈得上优化。
    { key: 'report', role: 'advertiser', parent: '/growth-overview.html',
      // 英文名用户指定用 Growth（与"增长"对应、更短，且不撞 Optimization 这种通用词）
      label: '增长优化 Growth', sections: [],
      links: [
        { href: '/growth-overview.html',        label: '我的概览' },
        { href: '/analytics.html',              label: '今日结论' },
        { href: '/advertiser-dashboard.html',   label: '实时数据台' },
        { href: '/growth-cohort.html',          label: 'LTV / 留存' },
        { href: '/growth-insights.html',        label: 'AI 洞察' },
        { href: '/delivery-engine.html',        label: '交付引擎' },
        // GEO 优化（2026-10-19 新增）：AI 答案引擎正在变成流量入口，落地页"能不能被引
        // 用"直接影响自然量与买量摊薄后的获客成本 —— 这属于增长优化，不是报表。
        // 且它是【真能算】的：/api/creatives 取自己的落地页 → /api/seo-check 真实抓取打分，
        // 不是概念页；算不出来的项（被引用次数等）页面里明确标"规划中"，不冒充。
        { href: '/growth-geo.html',             label: 'GEO 优化' },
        { href: '/growth-correlation.html',     label: '深度 → 转化' },
        { href: '/growth-monitor.html',         label: '投放监控' }
      ] },

    // ★ 报表域：只承载"数据查询 / 明细下钻 / 导出"，与「增长优化」职责分离。
    //   口径（对标竞品）：
    //     增长优化 = 已聚合的洞察 + 诊断 + 优化动作（对标 AppLovin Dashboard + Troubleshooting）
    //     报表     = 维度交叉、下钻、导出（对标 AppLovin Reporting / 汇量「广告效果监控报表」）
    //   此前 12 项全挤在一个域里，看板、报表、工具混在一起，用户看不出该先去哪。
    // 2026-10-19 二次校准（三处，均为用户反馈"位置不对"后复核）：
    //   ① 「交付引擎」移出本域 → 归「增长优化」（它是诊断 + 赔付承诺，动作落点在优化，不是一张报表）。
    //   ② 「计划明细」从【页内锚点卡片】拆为独立三级页 /campaign-report.html：
    //      同域其它 tab 都是"一页一主题"，唯独它俩挤在一页、点 pill 只是滚动锚点，
    //      体验不一致；且计划明细会越做越重（预算 / 状态 / 审核 / 下钻），挂在别人页面底部会被忽略。
    //   ③ 「竞品对标」保留本域（审核结论）：它回答"我比同基准差在哪"，输出的是【聚合基准对照表】，
    //      本质是数据查询而非动作；AppLovin / 汇量都没有独立的 benchmark 一级入口，
    //      因此没有强竞品约束，按"它产出的是报表"归类 —— 与分维度报表 / 计划明细 / 竞价监控同类。
    //      它不进「增长优化」的原因：优化域每一项都要落到"该改什么"，而基准对照只给事实不给建议。
    { key: 'advreport', role: 'advertiser', parent: '/adv-report.html',
      label: '报表 Reports', sections: [],
      links: [
        { href: '/adv-report.html',           label: '分维度报表' },
        { href: '/campaign-report.html',      label: '计划明细' },
        { href: '/bid-monitor.html',          label: '竞价监控' },
        { href: '/competitor-benchmark.html', label: '竞品对标' }
      ] },

    // ⑦ 账号与服务 = 7 个页内分区 + 3 个子页（非 oneline，子页单独成行以体现层级）。
    //    对标 AppLovin Account Settings / Troubleshooting + Pangle Payment & Accounts Management / Appeal Procedure。
    { key: 'account', role: 'advertiser', parent: '/adv-account.html',
      label: '账号与服务 Account & Support',
      sections: [
        { id: 'sec-profile',     label: '账户信息',    level: 'req', tip: '账户资料，建议补全' },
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
      // ⚠ 首项必须是父页 /ad_units.html（二级 tab 的落地页）——口径：点二级目录 = 落到第一颗 pill，
      //   不要再让"先看文档"的排序把父页挤到第二位（父页与第一个 tab 不是同一页 = 又要多切一次）。
      //   「接入引导」紧随其后，依然是新开发者进来的第二步。
      links: [
        { href: '/ad_units.html',  label: '应用 / 广告单元' },
        { href: '/publisher.html', label: '接入引导', public: true },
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
    // 运营活动 / 工单 / 运营控制台：这三个此前都是线上存在但无导航入口的孤儿页。
    // 按实际用途（运营日常工作）归到运营主工作台下，而不是散在演示组里。
    // 注意：归位后会一并进入 console_top 的角色门禁（需 admin 登录），这是权限模型的正确要求。
    // parentLabel：父页 /console.html 本身是运营总览大盘（有内容），它在三级目录里
    // 作为首颗 pill 出现（本域无 sections，且父页不在 links 里），名字要能看出是"总览"。
    { key: 'console',    role: 'admin', parent: '/console.html',   label: '控制台', parentLabel: '运营总览', sections: [],
      links: [
        { href: '/ops_console.html',    label: '运营与信任控制台' },
        { href: '/tickets.html',        label: '运营工单' },
        { href: '/activity_admin.html', label: '运营活动管理' },
        // 运营活动领奖页 = 上面「运营活动管理」建的活动对应的【C 端终端用户】领奖入口
        // （调 /api/activity/:id/public 与 /grant，无需登录）。
        // ⚠ public:true = 不进 console_top 的角色门禁：它是发给终端用户的页面，
        //   被门禁挡在登录页外就废了；运营只是从这里进去预览/排查自己建的活动。
        { href: '/applink-activity.html', label: '运营活动领奖（终端用户）', public: true }
      ] },
    { key: 'dashboard',  role: 'admin', parent: '/dashboard.html', label: '实时大盘',     sections: [], links: [] },
    // 合同属财务 / 结算环节，归结算报表域（不是运营工作台）
    { key: 'reports',    role: 'admin', parent: '/reports.html',   label: '结算报表', parentLabel: '结算总览', sections: [],
      links: [{ href: '/contracts.html', label: '合同 / 电子签' }] },
    { key: 'admreview',  role: 'admin', parent: '/review.html',    label: '审核台',       sections: [], links: [] },
    { key: 'strategy',   role: 'admin', parent: '/strategy.html',  label: '策略配置',     sections: [], links: [] },
    { key: 'advanced',   role: 'admin', parent: '/advanced.html',  label: '高级能力',     sections: [], links: [] },
    { key: 'smbgrowth',  role: 'admin', parent: '/smb-growth.html',label: 'SMB 增长工作台', sections: [], links: [] }
  ];

  // ── 待归置 PENDING：已从导航移出 / 尚未决定归属的页面（寄放区，只登记不渲染）──────
  //  为什么不直接删掉条目：删了就变成"线上能访问、但全站没有任何入口"的孤儿页，
  //  下次既没人知道它还该不该存在，也没人知道当初为什么被移出。
  //  为什么不硬塞进某个域：归属没想清楚就落位，等于把错误固化进"唯一事实源"——
  //  而 sitemap.js 是所有渲染器（nav.js / console_top.js / domainnav.js）的取数处，错一次三处一起错。
  //
  //  出闸（移出 PENDING → 进 DOMAINS）须给出两条判据，与孤儿页归位同一口径：
  //    ① 角色：页面实际调用的 API 前缀 / 鉴权方式，决定它属 admin / advertiser / publisher；
  //    ② 链路：它服务哪条业务链的【哪一步】（投放前 / 投放中 / 投放后 / 结算 / 服务）。
  var PENDING = [
    // 2026-10-19 ✓ 清空：唯一驻留项「交付引擎」已按用户拍板（候选 B）落位到「报表 Reports」域：
    //   ① 角色 advertiser（后台诊断工具，买方视角）；② 链路 = 投放中/后诊断
    //   （分维度报表 → 计划明细 → 交付引擎"为什么没量" → 赔付承诺），与「报表」域同一步骤。
    //   移出与落位全过程见「归因」与「报表」两域注释。
    // 后续再有"想不清归属"的页面，一律先加到这里，不要直接塞进 DOMAINS。
  ];

  // ── 12 个孤儿页归位记录（2026-10-19，供回溯，不要再改回"散在演示组"）──────────
  // 判据 = 角色（页面实际调用的 API 前缀 / 鉴权方式）× 链路（它服务哪条业务链的哪一步）。
  //   advertiser-dashboard.html → 广告主实时数据台，KPI 汇总 → advertiser · 增长优化 report
  //   contracts.html            → 合同/电子签，财务结算环节 → admin · 结算报表 reports
  //   ops_console.html          → 运营与信任控制台（广告主+运营双视角）→ admin · 控制台 console
  //   tickets.html              → 运营工单，运营日常工作 → admin · 控制台 console
  //   activity_admin.html       → 运营活动管理（建活动/看发放）→ admin · 控制台 console
  //   security.html             → 个人两步验证（/api/account/2fa/*，三角色共用，无链路属性）
  //                             → 不登记为任何域的 links（会违反"页面不跨域重复归属"），
  //                               归宿是 console_top.js 右上角账户菜单。
  //   applink-activity.html     → 【C 端终端用户】领奖页（/api/activity/:id/public、/grant，
  //                             无需登录）→ 归平台运营 · 控制台三级「运营活动领奖（终端用户）」，
  //                             标 public:true 不进角色门禁；运营侧建活动的入口是 activity_admin。
  //                             它不是「互推网络」（那是 /api/network/*）。
  //   app-report.html           → App 广告技术栈情报，免费查询 → 官网 nav.js Resources 组
  //   ecpm_demo.html / ai-native-demo.html / family-homework.html / index.html
  //                            → 演示/示例，无链路属性 → 官网 nav.js Demo 组
  //   ⚠ 所有归位到 admin/advertiser/publisher 域的页面都会进入 console_top 的角色门禁，
  //     需对应账号登录才能看 —— 这是权限模型的正确要求，不是缺陷。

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
    PENDING: PENDING,
    pathOf: pathOf,
    domainOf: domainOf,
    domainsOfRole: domainsOfRole,
    roleOfPath: roleOfPath
  };
})();
