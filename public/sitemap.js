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
    admin:      { label: '平台运营 Operations', tone: '#f59e0b', home: '/console.html',          flow: '平台运营' },
    advertiser: { label: '广告主 Advertiser',   tone: '#8b5cf6', home: '/campaigns.html',        flow: '广告主投放' },
    publisher:  { label: '开发者 Publisher',   tone: '#22c55c', home: '/publisher_report.html', flow: '开发者变现' }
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
  //   secTip   分区切换时底部那行说明的【域级默认文案】（分区自带 tip 时优先用分区的）。
  //            不填且分区也无 tip → 不渲染这一行。⚠ 该文案曾经在 domainnav.js 里写死成
  //            「账户设置为按需填写项…」，导致其它带分区的域（如运营总览）也挂出这句。
  //   links   三级子页（href 可带 query，如 /adv-media.html?tab=auto）
  //   desc    官网顶栏里该组的说明文案（可选，仅营销站用）
  var DOMAINS = [
    // ════════ 广告主 · 投放链路（对标 AppLovin ADVERTISE）════════
    // ① 开投准备 = 投放【前】的完整路径：注册 → 充值 → 归因接入 → 素材 → 建计划 → 审核，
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
        { href: '/growth-checklist.html', label: '开投准备 Onboarding' },
        { href: '/launchpad.html',        label: '出海验证场 Global Testbed' }
      ] },

    // ② 归因 / 追踪 = 归因接入与效果度量。
    // ⚠ 「交付引擎」曾暂挂本域，2026-10-19 按用户要求【移出导航】暂存 PENDING，同日用户拍板归属【选项 B → 「报表」】并落位。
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
    //   此前本项只有英文（AI Creative Studio），在一排"开投准备 / 广告系列
    //   / 增长优化 Optimization / 报表 / 账号与服务"里是唯一没有中文的，
    //   看着像漏翻译。补中文后六个二级入口格式一致。
    { key: 'creative', role: 'advertiser', parent: '/adv-media.html',
      label: '素材创意 AI Creative Studio', oneline: true,
      sections: [],
      links: [
        { href: '/adv-media.html',            label: '素材库 Creative Library' },
        { href: '/creative-auto.html',        label: '创意自动化 Creative Auto' },
        { href: '/creative-batch.html',       label: '批量生产 Batch Studio' }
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
      // 英文名用户指定用 Growth（与"增长"对应、更短、且不撞 Optimization 这种通用词）
      label: '增长优化 Growth', sections: [],
      // ★ 2026-10-25 三次收敛（用户走查反馈："11 个 tab 太复杂、与概览重复"）：
      //   ① 「今日结论」撤销——它与「我的概览」第一张卡是同一份 conclusion（conclusion.js 唯一实现），
      //      独占一个 tab 只多出一份"入口索引"；索引已并入概览页底部（#entries），
      //      /analytics.html 保留为跳转页（外链不失效）。
      //   ② 「投放监控」撤销——四个数字与「我的概览」「实时数据台」同源（/api/advertiser/me），
      //      唯一增量是 60 秒自动刷新，已并入「实时数据台」；/growth-monitor.html 同样保留跳转。
      //   ③ 剩余 9 个按用户旅程排序：看数（概览/实时）→ 诊断（洞察/交付引擎）→ 动作（工作台/创意实验）
      //      → 深度分析（LTV 留存 / 深度转化 / GEO）——顺序即"先看、再懂、再改、再深挖"。
      links: [
        { href: '/growth-overview.html',        label: '我的概览 Overview' },
        { href: '/advertiser-dashboard.html',   label: '实时数据台 Live Data' },
        { href: '/growth-insights.html',        label: 'AI 洞察 AI Insights' },
        { href: '/delivery-engine.html',        label: '交付引擎 Delivery Engine' },
        // 目标工作台（2026-10-24 五刀·②前台化）：auto-bid 全套 + budget-tune 预览/执行/回执
        //   的唯一落点。零新后端——全部接既有 API；洞察卡与计划行「⚡出价」都深链到这里。
        { href: '/growth-workbench.html',       label: '目标工作台 Goal Workbench' },
        // 创意实验与优选（2026-10-21 从「素材创意」域迁入）：A/B 变体判胜出 → 暂停尾部 →
        // 胜出组再生成。它是【投放中】的数据驱动优化动作，不是"生产/管理创意资产"，
        // 与素材库/创意自动化（生产+管理）职责分离；竞品亦把创意优选归数据/优化侧。
        { href: '/creative-experiments.html',   label: '创意实验与优选 Creative Experiments' },
        { href: '/growth-cohort.html',          label: 'LTV / 留存' },
        { href: '/growth-correlation.html',     label: '深度 → 转化 Depth → Conversion' },
        // GEO 优化（2026-10-19 新增）：AI 答案引擎正在变成流量入口，落地页"能不能被引
        // 用"直接影响自然量与买量摊薄后的获客成本 —— 这属于增长优化，不是报表。
        // 且它是【真能算】的：/api/creatives 取自己的落地页 → /api/seo-check 真实抓取打分，
        // 不是概念页；算不出来的项（被引用次数等）页面里明确标"规划中"，不冒充。
        { href: '/growth-geo.html',             label: '落地页健康 Landing Health' }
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
        { href: '/adv-report.html',           label: '分维度报表 Dimension Reports' },
        { href: '/campaign-report.html',      label: '计划明细 Campaign Detail' },
        { href: '/bid-monitor.html',          label: '竞价监控 Bid Monitor' },
        { href: '/competitor-benchmark.html', label: '竞品对标 Competitor Benchmark' }
      ] },

    // ⑦ 账号与服务 = 7 个页内分区 + 4 个子页（非 oneline，子页单独成行以体现层级）。
    //    对标 AppLovin Account Settings / Troubleshooting + Pangle Payment & Accounts Management / Appeal Procedure。
    { key: 'account', role: 'advertiser', parent: '/adv-account.html',
      label: '账号与服务 Account & Support',
      // 这行说明此前写死在 domainnav.js 里，属于"账户设置"这一屏的口径，故搬到这里。
      secTip: '账户设置为按需填写项（非投放流程）；流程见首页「上手引导」。',
      sections: [
        { id: 'sec-profile',     label: '账户信息 Account Info',    level: 'req', tip: '账户资料，建议补全' },
        { id: 'sec-billing',     label: '计费与支付 Billing & Payments',  level: 'req', tip: '投放必填：账户余额为 0 不会参拍' },
        { id: 'sec-team',        label: '团队与权限 Team & Roles',  level: 'opt', tip: '可选：邀请成员、分配角色' },
        { id: 'sec-keys',        label: 'API 密钥',    level: 'opt', tip: '可选：Open API 对接用' },
        { id: 'sec-notif',       label: '通知偏好 Notifications',    level: 'opt', tip: '可选：邮件 / 站内提醒' },
        { id: 'sec-attribution', label: '归因 & 事件 Attribution & Events', level: 'rec', tip: '效果投放（ROAS / oCPI）建议配置' },
        { id: 'sec-compliance',  label: '合规 & 隐私 Compliance & Privacy', level: 'rec', tip: 'App 类投放建议配置' }
      ],
      links: [
        { href: '/dispute.html',    label: '争议申诉 Disputes' },
        { href: '/csm.html',        label: 'CSM 客户成功' },
        { href: '/anti-fraud.html', label: '反作弊 Anti-Fraud' },
        // AI 能力与用量：模型由平台提供并承担成本，所以要给广告主一个"用了多少"的地方
        // （此前配额与用量没有任何可见入口，超额只在接口里返回 402，用户不知道发生了什么）。
        { href: '/adv-ai-usage.html', label: 'AI 能力与用量 AI Usage' }
      ] },

    // ════════ 开发者 · 变现链路（对标 AppLovin MAX / 汇量 Mintegral）═══════
    // 概览/报表域：互推网络（变现收益换额度 + 流量互换）属于变现后的收益运营动作，归三级。
    { key: 'pubreport', role: 'publisher', parent: '/publisher_report.html',
      label: '概览 / 报表 Revenue', oneline: true,
      sections: [{ id: 'sec-overview', label: '收益报表 Revenue Reports', level: null, anchor: true }],
      links: [
        { href: '/publisher_report.html', label: '收益报表 Revenue Reports' },
        { href: '/growth-network.html',   label: '互推网络 Cross-Promo Network' }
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
        { href: '/ad_units.html',  label: '应用 / 广告单元 Apps & Ad Units' },
        { href: '/pub-apps.html',  label: '应用数据 App Analytics' },
        { href: '/publisher.html', label: '接入指南 Setup Guide', public: true },
        { href: '/sdk-intel.html', label: 'App 情报申报' },
        // SDK 接入文档只保留「产品与文档」一个家（2026-10-30 IA 审查）：对标 AppLovin——
        // SDK docs 住在文档站，后台管理目录不放文档；此处曾有第二份入口，撤下防双家漂移。
        { href: '/integrity.html', label: '集成自检 Integration Check' },
        // 广告单元预览：指令式 SDK 改造时新增的页面，此前只在 publisher.html 里被链到、
        // 却没登记进任何域 → 挂了 console_top 但目录里没有它（verify_nav_ssot 孤儿检查报 FAIL）。
        // 语义 = 接入前先看这个版位能不能竞价、贴到页面长什么样，故排在自检之后、Waterfall 之前。
        { href: '/unit-preview.html', label: '版位预览 Placement Preview' },
        { href: '/all-formats.html', label: '全形式验证台 All Formats' },
        { href: '/waterfall.html', label: 'Waterfall 配置' }
      ] },

    // 审核/品牌安全域：意图与隐私（授权式 OneID + 端侧标签 + 净室）本质是
    // 隐私合规与品牌安全的同一件事，归本域三级。
    { key: 'review', role: 'publisher', parent: '/pub-review.html',
      label: '审核 / 品牌安全 Review', oneline: true,
      sections: [{ id: 'sec-review', label: '素材/广告审核 Creative Review', level: null, anchor: true }],
      links: [
        { href: '/pub-review.html',     label: '素材/广告审核 Creative Review' },
        { href: '/intent-privacy.html', label: '意图与隐私 Intent & Privacy' }
      ] },

    // 账户与结算域：纯二级（密钥 / 收款 / 结算），无三级子页。
    { key: 'payments', role: 'publisher', parent: '/pub-account.html',
      label: '账户 / 结算 Payments', sections: [], links: [] },

    // ════════ 平台运营（管理面，不是业务链路）═════════════════════════════
    //
    // ★ 2026-10-20 运营后台信息架构重做（用户反馈："一级二级里又包着三级，太混乱"）
    //
    // 【根因】旧的一级是按五种不同维度混着切的：
    //   控制台（按"场所"）· 实时大盘 / 结算报表（按"呈现形态"）
    //   · 审核台 / 策略配置（按"动作"）· 高级能力（按"能力等级"）
    //   · SMB 增长工作台（按"业务线"）
    // 同一层级混用多个切分维度 = 用户无法预测"某个东西该在哪"，只能挨个点开找。
    // 更糟的是「控制台」下还挂着「运营总览」「运营与信任控制台」——同一个词套两层；
    // 而 /console.html 一个页面里又塞了 12 个异质区块（经营对象 + BD 情报 + 内部实验，
    // 还带着 P1/P2/P3、②、③、L1 这类内部研发编号），于是"二级像一级、三级像二级"。
    //
    // 【竞品口径】(Google Ad Manager / 汇量 Mintegral / AppLovin)
    //   ① 一级 ≤ 6 项。GAM = 广告资源 / 订单 / 报告 / 受众 / 结算 / 管理；
    //      汇量广告主自助平台 = 首页 / 广告投放 / 报表中心 / 账号管理 / 帮助中心。
    //   ② 一级按【管理对象】切，不按呈现形态切 —— GAM 把"报告"与"结算"分开，
    //      是因为管的东西不同（一个是数据、一个是钱），不是因为一个是表格一个是卡片。
    //   ③ 看板 / 大盘【不单独成一级】—— 它是"首页 / 概览"（汇量首页、GAM Home）；
    //      AppLovin 的一级是 MAX / ADVERTISE / 账户三个面，Dashboard 在面里面。
    //   ④ 账号维度（用户 / 权限 / 账单 / 操作日志）收在同一个二级下
    //      （汇量：账号管理 > 用户管理 / 修改密码 / 在线充值 / 账单管理 / 操作日志）。
    //   ⑤ 审核是独立能力（AppLovin: Protect your brand > Ad Review），不挂在别的东西下面。
    //
    // 【新的切分维度】统一为「运营要回答什么问题」，共 6 个：
    //   ① 总览      —— 今天平台怎么样
    //   ② 客户与服务 —— 服务谁、谁能登录
    //   ③ 审核与风控 —— 什么能上、什么被拦
    //   ④ 结算与合同 —— 钱怎么算、凭证在哪
    //   ⑤ 引擎配置  —— 系统怎么跑
    //   ⑥ 研究台    —— 内部研究与验证（不产生平台动作，所以不混进日常运营）
    // 判断一个页面该进哪个：问它【回答上面哪个问题】。
    // 六个都回答不了 → 它是内部探索（研究台）或只是演示（隔离区），不要硬塞。
    //
    // ⚠ 分区名不带 "/"："/" 在一排 pill 里会被读成"两个入口"（广告主 / 计划 → 广告主、计划）。
    { key: 'console', role: 'admin', parent: '/console.html', label: '总览 Overview',
      sections: [
        { id: 'sec-overview', label: '平台 KPI',   level: null, tip: '今日与累计的核心指标；下方卡片说明这一页能改什么、不能改什么。' },
        { id: 'sec-adv',      label: '广告主与计划 Advertisers & Campaigns', level: null, tip: '全部广告主与计划，支持关键词筛选；只有「充值」在本页，其余账号操作去「客户与服务 › 账号与权限」。' },
        { id: 'sec-pub',      label: '媒体方 Publishers',     level: null, tip: '供给侧媒体清单与分成比例；实时列来自内存账本（重启归零），历史数据看计划表。' },
        { id: 'sec-rw',       label: '激励审计 Reward Audit',   level: null, tip: '激励视频的发放成功 / 被拒绝 / 总请求；拒绝原因在 reward_log 表，演示页「反作弊验证」面板可复现。' },
        { id: 'sec-recon',    label: '对账明细 Ledger Reconciliation',   level: null, tip: '逐笔对齐三本账（胜出应收/广告主实扣/媒体计提），异常行带标签；孤儿隔离与补记默认先干跑。' }
      ],
      links: [{ href: '/dashboard.html', label: '实时大盘 Live Dashboard' }] },

    // ② 客户与服务 = 账号维度 + 服务客户的动作，按汇量的口径收在同一个二级下。
    //    /account.html 此前只挂在右上角账号菜单里（"账号维度不属于任何业务链路"是对的），
    //    但它实际承载了【开通账号 / 账号清单 / 角色与作用域】—— 这就是客户与服务的主体，
    //    藏在菜单里等于让运营每次都要先想起来"有个页面叫账号与权限"。现提升为本域父页。
    //    同时 /console.html 页内那份功能更少的「账号管理（租户开通）」已删除，消除双入口。
    { key: 'customers', role: 'admin', parent: '/account.html', label: '客户与服务 Customers', sections: [],
      links: [
        { href: '/account.html',          label: '账号与权限 Accounts & Roles' },
        { href: '/tickets.html',          label: '运营工单 Ops Tickets' },
        { href: '/activity_admin.html',   label: '运营活动管理 Activity Ops' },
        // 运营活动领奖页 = 上面「运营活动管理」建的活动对应的【C 端终端用户】领奖入口
        // （调 /api/activity/:id/public 与 /grant，无需登录）。
        // ⚠ public:true = 不进 console_top 的角色门禁：它是发给终端用户的页面，
        //   被门禁挡在登录页外就废了；运营只是从这里进去预览/排查自己建的活动。
        { href: '/applink-activity.html', label: '运营活动领奖（终端用户） Reward Claim', public: true }
      ] },

    // ③ 审核与风控 = 什么能上、什么被拦。审核是独立能力（AppLovin Ad Review 同理），不挂在别处。
    //    ops_console.html（原名「运营与信任控制台」）本质是信任与合规：审计日志、管理员邀请码、
    //    2FA/强口令、作用域隔离、充值订单核验、ads.txt —— 与审核同一件事的两端（事前准入 + 事后留痕）。
    { key: 'admreview', role: 'admin', parent: '/review.html', label: '审核与风控 Trust', sections: [],
      links: [
        { href: '/review.html',      label: '审核台 Review Console' },
        { href: '/ops_console.html', label: '信任与合规 Trust & Compliance' }
      ] },

    // ④ 结算与合同 = 钱。与"总览/报表"分开，因为管的东西不同（GAM 把 Billing 单列，同理）。
    //    2026-10-23 新增第三项「充值与入账」（/admin-recharge.html）：
    //    此前代客入账 / 申请单审批 / 扫码凭证核验三件事都塞在「审核与风控 · 信任与合规」页的一个页内 tab 里，
    //    运营按"钱在哪"的直觉会去找结算，找不到 → 客户线下付了钱没人入账，充值链路在最后一环断掉。
    //    判据：① 角色 admin（/api/advertiser/recharge、/api/admin/recharge-* 全部 admin 鉴权）；
    //          ② 链路 = 结算的【最前一步】（先有钱进账，才有结算与开票）。
    { key: 'reports', role: 'admin', parent: '/reports.html', label: '结算与合同 Billing', sections: [],
      links: [
        // public:true = 豁免 console_top.gate() 的登录跳转（PAGE_ROLE 构建时跳过 public 项）：
        // 本页访客模式（演示路线第④站 · 公开对账样例）是刻意设计（2026-10-30「演示模块访客可见原则」），
        // 此前被 gate 误杀——访客被踢到登录页、公开样例永不可见（2026-11-05 IA 审计实测）。
        // 豁免只放行页面壳，写操作仍由服务端鉴权。
        { href: '/reports.html',        label: '结算报表 Settlement Reports', public: true },
        { href: '/contracts.html',      label: '合同与电子签 Contracts & E-Sign' },
        { href: '/admin-recharge.html', label: '充值与入账 Top-up & Deposits' }
      ] },

    // ⑤ 引擎配置 = 系统怎么跑：改参数（策略）与看引擎自带了哪些能力（能力清单）分成两项。
    //    原「高级能力」是按"能力等级"命名 —— 等级是相对的评价，会随新增能力失效，
    //    且"高级"无法回答"这里面是什么"。改名后按内容命名。
    { key: 'strategy', role: 'admin', parent: '/strategy.html', label: '引擎配置 Engine', sections: [],
      links: [
        { href: '/strategy.html', label: '投放策略 Delivery Strategy' },
        { href: '/advanced.html', label: '引擎能力 Engine Capabilities' }
      ] },

    // ⑥ 研究台 = 内部研究与验证。共同性质：【不产生任何平台动作】——
    //    不扣费、不改投放、不动账本、不审核任何东西。因此不与日常运营混排。
    //    情报台（App SDK 指纹 / 商店元数据 / 选量 / 跨端关联 / 数据资产）回答"值不值得合作"；
    //    实验台（变现效率基准 / 意图推荐 / MVP 沙箱 / 数据合作社）回答"能不能做、值不值得做"。
    //    ⚠ 这两个页面原本是 /console.html 里的 7 个区块，与经营对象混在一个页面里，
    //      且 UI 上直接挂着 P1/P2/P3、②、③、L1 这类【内部研发优先级编号】——
    //      那是排期语言，不是产品信息架构，用户看到"广告主选量 ②"并不知道 ① 在哪。
    { key: 'research', role: 'admin', parent: '/ops-intel.html', label: '研究台 Research', sections: [],
      links: [
        { href: '/ops-intel.html', label: '情报台 Intelligence' },
        { href: '/ops-lab.html',   label: '实验台 Lab' }
      ] },

    // ◆ 隔离区：示例 / 演示 —— 它是做出来的【样例】，不是平台能力，
    //   不回答上面六个问题中的任何一个，因此单独放一边，不参与运营面六个模块的比较。
    //   （同上：它也不进官网的能力清单，避免被误读成"已上线功能"。）
    // 增长服务 GEO Services（2026-10-27）：与广告投放并行的服务业务线——线索/交付/月报/SOP。
    // 服务费走线下合同（平台不碰资金），本组是交付工具箱与证据链。
    // ⚠ SMB 工作台（2026-11-03）已从本组移出 → 见下方「第二曲线 · SMB 隔离区」域。
    { key: 'geosvc', role: 'admin', parent: '/geo-services.html', label: '增长服务 GEO Services', sections: [],
      links: [
        { href: '/geo-services.html',    label: '服务台 · SOP' },
        { href: '/geo-report.html',      label: '客户月报 Monthly Report' },
        { href: '/leads-admin.html',     label: '线索面板 Leads Panel' },
        { href: '/lead-runbook.html',    label: '跟进手册 Follow-up Playbook' },
        { href: '/visibility-admin.html', label: 'LLM 提及度' }
      ] },

    // ◆ 第二曲线 · SMB 隔离区（2026-11-03 六轮终态 → 2026-11-05 再次裁定移出平台导航）：
    //   2026-11-03 用户裁定（原话）："这个 tab 跟平台其他页面都没有关系，只能在这个二级目录里流转，
    //   可以将战略引子作为这个 tab 的首页。不要跳转到平台首页去。"
    //   2026-11-05 用户裁定（IA/权限审计轮，原话）："smb 跟平台是隔离的，你可以也移到免费产品里。"
    //   → curve2 域条目自 DOMAINS 移除：admin 控制台顶栏不再出现「第二曲线 · SMB 隔离区」平台 tab
    //   （SMB 与平台隔离，不再与引擎配置/研究台并列）；公开入口移至 nav.js「Resources · 免费产品」组
    //   （指向访客可见的引子页 /second-curve.html）。
    //   2026-11-12（权限审计轮，用户确认"开放给访客"）：工作台 /smb-growth.html 已随免费产品对访客开放——
    //   页面去掉登录重定向、移除 admin.js；routes_smb_osint/event/voc/curve2_device/growth_sop 的 AUTH 改为
    //   GET 透传访客、写操作(POST)仍 requireAuth('admin','advertiser'[,'publisher'])。不要再给工作台加回登录门禁。
    //   模块内部结构不变：两页均不引 console_top / nav / footer，导航由 /curve2_top.js 模块顶栏承担，
    //   出模块只能浏览器返回；noindex 保留；channel-desk 的 platform_keep_cny 路由层强制非管理员只看渠道视角。
    //   ⑧ 调用台账为样例页签（纯前端，无接口）。
    //   （原 DOMAINS 条目：{ key:'curve2', role:'admin', parent:'/second-curve.html',
    //     label:'第二曲线 · SMB 隔离区', sections:[], links:[{href:'/smb-growth.html',label:'实证工作台'}] }）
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
    // 2026-11-05 curve2 出平台导航（用户裁定"smb 跟平台是隔离的，可以也移到免费产品里"）：
    //   /second-curve.html → 已落 nav.js「Resources · 免费产品」组（公开引子页，noindex 保留）；
    //   /smb-growth.html   → 不进公共导航（登录门禁工作台），唯一入口 = second-curve 引子页内链，
    //   登记于此防孤儿化。模块结构见 DOMAINS 内 curve2 注释块。
    { href: '/smb-growth.html', label: 'SMB 实证工作台（curve2，入口=引子页）', note: '2026-11-05 移出平台导航' },
    // 2026-11-03 （/second-curve.html 曾短暂寄放本区作"无归属营销页"，同日已按用户裁定成为
    //   curve2 域的 parent = 模块首页，见 DOMAINS 内 curve2 注释，不再寄放。）
    // 2026-10-19 ✓ 清空：唯一驻留项「交付引擎」已按用户拍板（候选 B）落位到「报表」域：
    //   ① 角色 advertiser（后台诊断工具，买方视角）；② 链路 = 投放中/后诊断
    //   （分维度报表 → 计划明细 → 交付引擎"为什么没量" → 赔付承诺），与「报表」域同一步骤。
    //   移出与落位全过程见「归因」与「报表」两域注释。
    // 后续再有"想不清归属"的页面，一律先加到这里，不要直接塞进 DOMAINS。
  ];

  // ── 12 个孤儿页归位记录（2026-10-19，供回溯，不要再改回"散在演示组"）──────────
  // 判据 = 角色（页面实际调用的 API 前缀 / 鉴权方式）× 链路（它服务哪条业务链的哪一步）。
  //   advertiser-dashboard.html → 广告主实时数据台，KPI 汇总 → advertiser · 增长优化 report
  //   contracts.html            → 合同/电子签，财务结算环节 → admin · 结算与合同 reports
  //   ops_console.html          → 信任与合规（审计留痕/邀请码/2FA/充值核验）→ admin · 审核与风控 admreview
  //   tickets.html              → 运营工单，服务客户的动作 → admin · 客户与服务 customers
  //   activity_admin.html       → 运营活动管理（建活动/看发放）→ admin · 客户与服务 customers
  //   security.html             → 个人两步验证（/api/account/2fa/*，三角色共用，无链路属性）
  //                             → 不登记为任何域的 links（会违反"页面不跨域重复归属"），
  //                               归宿是 console_top.js 右上角账户菜单。
  //   applink-activity.html     → 【C 端终端用户】领奖页（/api/activity/:id/public、/grant，
  //                             无需登录）→ 归平台运营 · 控制台三级「运营活动领奖（终端用户）」，
  //                             标 public:true 不进角色门禁；运营侧建活动的入口是 activity_admin。
  //                             它不是「互推网络」（那是 /api/network/*）。
  //   app-report.html           → App 广告技术栈情报，免费查询 → 官网 nav.js Resources 组
  //   ecpm_demo.html / ai-native-demo.html / prebid-demo.html（index.html 已改为跳转；家庭作业本已于 2026-11-02 下架、12-05 连同页面与接口一并删除）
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
