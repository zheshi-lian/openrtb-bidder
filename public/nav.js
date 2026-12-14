/* ============================================================================
 * demo-catalog · 演示目录（2026-10-27 归一为单一真源；2026-10-28 重构为「三条链路」）
 * ----------------------------------------------------------------------------
 * 此前演示入口有三处独立清单（nav.js Demo 组 / demo-map.js PILLS / demo.html 卡片），
 * 加页面要三处同步 = 杂乱的结构性原因。现在：
 *   nav.js 在所有页面加载，本对象即为唯一真源；
 *   demo-map.js 的胶囊、demo-roadmap.js 的路线图、demo.html 的链路卡都从这里消费。
 * 加/删演示页只改这里（或用 grep 'APPLINK_DEMO' 检查还有没有别处硬编码）。
 *
 * ★ 口径修正（2026-10-28）：平台里是【三条各自独立的链路】，不是"三个角色看同一条链路"。
 *   旧文案「三个角色，一条链路」是错的——广告主、开发者、运营走的是三件事：
 *     ① 广告主链路：充值 → 建计划 → 竞价 → 二价扣费 → 归因 → 越投越准（投放）
 *     ② 开发者链路：接 SDK → 广告位 → 多买方竞价 → 展示计量 → 分成结算（变现）
 *     ③ 运营管理链路：准入合规 → 反作弊 → 模型门禁 → 双端账本 → 结算风控（把两边的账对平）
 *   三者互相依赖但不合并：同一笔曝光的唯一编号会在三条链路上各落下一条记录，这才是对账能平的原因。
 *   编号全站唯一，不得在某一页里另排一套：① 广告主 ② 开发者 ③ 运营管理。
 *
 * ★ 三层内容边界（2026-11-05 重新梳理，改动前先确认内容该落在哪一层）：
 *   ① 首页 /home.html —— 只回答「值不值得继续了解」：一句利益 + CTA、AI 增长闭环、
 *      一次 LIVE 实跑、核心机制、双边价值、可验证结论、定价与尽调索引。
 *      不放：示例页清单、需登录的控制台功能页、noindex 内部验证台、字段名/端点/表名。
 *      去演示层只留一个入口 /demo.html；去示例层从 /demo.html#special 进。
 *   ② 演示层 /demo.html + advertiser-demo / publisher-demo / operations-demo 三页 ——
 *      只回答「平台怎么跑一遍」：三条角色链路 + 主干七步 + 数据口径三档 + 示例层索引。
 *      全部免登录、不产生真实费用；不放：可写操作、内部回归、价值主张铺陈。
 *   ③ 示例层 special 清单 —— 只回答「单个机制能不能亲手试」：eCPM′ / AI 原生位 /
 *      激励闭环 / Prebid / 回归控制台等可实跑样例，示例估算必须在页内标注。
 *   ◆ 控制台（/campaigns.html、/adv-media.html 等需登录的真实功能页）不属以上三层，
 *      首页不得把控制台页当「示例」直链；/tool/* 归官网 Resources 免费工具，也不算示例。
 *   唯一真源：本对象的 links（三条链路）与 special（示例层）；demo-map.js、
 *      demo-roadmap.js、demo.html 只消费，不另维护第二份清单。
 * ==========================================================================*/
window.__APPLINK_DEMO = {
  // 2026-11-05：special = 示例层清单；demo.html 的 #special 与 publisher-demo 进阶专区共同消费，不再另排目录。
  links: [
    { key: 'adv', no: '①', href: '/advertiser-demo.html', min: '约 5 分钟',
      label: '① 广告主链路 Advertiser · 投放', short: '广告主链路', title: '广告主 · 投放流程演示',
      outcome: '投放获客',
      q: '我的预算怎么花、花到哪、效果怎么证明？',
      desc: '给目标与预算，系统代管定向、出价与调优；赢者只按第二名扣钱，每一笔消耗可查、每一次转化可对账。',
      tell: '你给预算和目标，我们帮你买到人，只按第二名扣钱，每一笔都能查。',
      pts: ['AI 建计划 / 做素材 / 逐小时调优，不必盯盘',
            '二价清算：赢者按第二高价付费，成本可预期',
            '站内事件 + MMP 六家 / SKAN 双通道，同一曝光只计一次转化'],
      table: 'adv_ledger（扣费）· conv_log（转化）· bid_win_log（成交）' },
    { key: 'dev', no: '②', href: '/publisher-demo.html', min: '约 5 分钟',
      label: '② 开发者链路 Publisher · 变现', short: '开发者链路', title: '开发者 (Publisher) · 变现全景',
      outcome: '流量变现',
      q: '我的流量怎么卖出更高价、钱什么时候到我账上？',
      desc: '一次接入，多家买方同场竞价抬升 eCPM；19 种形态（含 6 种 AI 原生位）一套引擎，分成实时入账。',
      tell: '一次请求让所有买家抢，谁给得多谁上，按约定比例实时入账。',
      pts: ['自营需求 + 外部 DSP + Prebid 头部竞价同场，不再一家垄断定价',
            '19 种广告形态（含 6 种 AI 原生位），按 cron 场景各取所需',
            '服务端 S2S HMAC 签收才结算；变现收益可转为投放额度'],
      table: 'ad_units · bid_win_log · network_ledger' },
    { key: 'ops', no: '③', href: '/operations-demo.html', min: '约 5 分钟',
      label: '③ 运营管理链路 Ops · 对账', short: '运营管理链路', title: '运营 · 三本账互印演示',
      outcome: '把两边的账对平',
      q: '两边的钱和数，怎么证明对得上？',
      desc: '广告生意最容易扯皮的是「数对不上」——用两条独立账本 + 同一笔曝光的唯一编号串起曝光到结算，逐笔可追溯。',
      tell: '一样东西记两本账，用同一个编号串起来，所以对不对得上当场就能查。',
      pts: ['准入合规 → 反作弊 → 模型门禁 → 结算风控，六道闸都留痕',
            '计费账本 / 媒体分成 / 归因流水三本账互相印证',
            '对账报表给出每一笔差异的来源，而不是只给一个总数'],
      table: 'adv_ledger · network_ledger · conv_log → 对账报表' },
  ],
  // 进阶专项：link 标明它主要属于哪条链路（多条用空格分隔）——演示中心按链路过滤时用。
  special: [
    { href: '/drama/', link: 'dev', title: '短剧激励解锁 · 发行方接入', desc: '5 集连续剧真实工作流：看广告解锁单集 → 服务端剧集权益（防重放，进度跨刷新恢复）→ 双边账本逐笔可核；观剧页信息流/集间插屏位齐备，发行方换 user_id 即可复用。' },
    { href: '/reward-demo.html', link: 'dev', title: '激励广告 · 积分闭环', desc: '看完广告得积分 → 兑换大模型使用额度：VAST 播放、服务端完播裁决、积分流水的每一步都可见。' },
    { href: '/ecpm_demo.html', link: 'adv dev', title: 'eCPM′ 价值竞价', desc: '质量度 × 折算出价的完整计算：为什么它赢、差在哪——每一轮排序都能逐因子拆开看。（演示示例估算，页面已标注）' },
    { href: '/ai-native-demo.html', link: 'dev', title: 'AI 原生广告演示台', desc: 'AI 应用里的 6 种原生位：拖动交互特征，实时看形态与阶段判定。' },
    { href: '/prebid-demo.html', link: 'dev', title: 'Prebid.js 端到端竞价', desc: '浏览器端 Header Bidding 实跑：AppLink 以 Bidder 身份接入，多需求方同场竞价。' },
    { href: '/demo-console.html', link: 'adv dev ops', title: '全链路回归控制台', desc: '广告主 × 开发者全链路一键实跑（内部验证工具，写操作需管理员登录）。' },
  ],
  // 一句话说清一笔交易怎么在三本账间咬合（用于演示总览与路线图"全部"视图）
  spine: '同一笔交易，三方各记一本账：开发者记收入、广告主记消耗、运营把两本对齐——同一个 ID 串起来，对不对得上当场逐笔可查。',
};
/* nav.js —— AppLink 全站唯一顶部导航（v2：按角色分组，替代各页散落的旧 header 导航）
 * 用法：页面 </body> 前引入 <script src="/nav.js?v=内容哈希（md5前10位）"></script>
 * 架构：广告主 · 投放（买量） / 开发者 · 变现（流量） / 平台运营 / 演示与示例
 */
(function () {
  var SITE = window.AppLinkSite;
  if (!SITE) {
    // 真源缺失时不静默失败：否则官网顶栏会整条消失且没有任何线索。
    console.error('[nav] 缺少 /sitemap.js —— 官网顶栏未渲染。请在引入 nav.js 之前引入 sitemap.js。');
    return;
  }
  // 已登录开发者 vs 未注册访客：开发者链路的首个入口不同。
  // 对标竞品（AppLovin / 汇量）：注册是一次性动作，注册完成后不再展示"去注册"，只给接入信息。
  // 角色链路（竞品口径：AppLovin ADVERTISE / MAX、汇量 Mintegral 都是「买量」与「变现」两套独立账号体系）。
  // 已登录某角色后，另一条链路的工作台入口在导航里置灰并说明原因 ——
  // 而不是让人点进去、页面加载出来再被一脚踢回本职工作台（闪一下就跳走，像坏了）。
  function curTop(k) { return localStorage.getItem(k) || sessionStorage.getItem(k) || ''; }
  var ROLE = {
    admin:      { cn: '平台运营', tone: '#f59e0b', home: '/console.html',          flow: '平台运营' },
    advertiser: { cn: '广告主',   tone: '#8b5cf6', home: '/campaigns.html',        flow: '广告主投放' },
    publisher:  { cn: '开发者',   tone: '#22c55e', home: '/publisher_report.html', flow: '开发者变现' },
  };
  var _meTop = null;
  try { _meTop = curTop('applink_admin') ? JSON.parse(curTop('applink_admin')) : null; } catch (e) { _meTop = null; }
  var myType = (_meTop && _meTop.token && ROLE[_meTop.type]) ? _meTop.type : '';   // '' = 未登录
  // 登录者视觉标识：未登录不显示徽标，避免误导"我已经是XX角色"
  var myLabel = myType ? ROLE[myType].cn : '';
  var mePub = !!(_meTop && _meTop.type === 'publisher' && _meTop.token);
  // 同一口径（2026-10-19「一致行动」）：登录对应角色后隐藏本链路注册入口 —— 广告主 / 开发者两侧对称。
  var meAdv = !!(_meTop && _meTop.type === 'advertiser' && _meTop.token);
  // item.roles 未声明 = 全角色可用；'guest' 代表未登录也可见
  function allowed(item) {
    if (!item.roles) return true;
    if (!myType) return item.roles.indexOf('guest') >= 0;
    return item.roles.indexOf(myType) >= 0;
  }
  var ADV_ROLES = ['advertiser', 'admin', 'guest'];
  var PUB_ROLES = ['publisher', 'admin', 'guest'];

  // 下拉项双语：左侧中文、右侧英文。显式 en 优先；否则从 "开投准备"
  // 这类既有标签里拆出尾部英文，避免为了排版再维护一份重复清单。
  function splitBilingual(label) {
    var s = String(label || '').trim();
    var trailing = s.match(/^(.*[\u4e00-\u9fa5）)])\s*(?:\/|·|-|—)?\s*([A-Za-z][A-Za-z0-9 .&+''()|/–-]*)$/);
    if (trailing && trailing[1].trim() && trailing[2].trim()) {
      return { cn: trailing[1].trim().replace(/[\/·\-—]\s*$/, ''), en: trailing[2].trim() };
    }
    var leading = s.match(/^([A-Za-z][A-Za-z0-9 .&+''()|/–-]*?)\s*(?:\/|·|-|—)?\s*([\u4e00-\u9fa5].*)$/);
    if (leading && leading[1].trim() && leading[2].trim()) {
      return { cn: leading[2].trim(), en: leading[1].trim().replace(/[\/·\-—]\s*$/, '') };
    }
    return { cn: s, en: '' };
  }
  function labelHtml(label, en) {
    var b = en ? { cn: String(label || ''), en: String(en) } : splitBilingual(label);
    if (!b.en) return b.cn;
    return '<span class="lbl"><span class="lbl-cn">' + b.cn + '</span><span class="lbl-en">' + b.en + '</span></span>';
  }
  // 一级分组名同样是"英文 · 中文"：宽屏保留双语，窄屏只留中文。
  // 6 组全称在 1000px 笔记本上会挤成一条；隐藏英文后仍有完整语义，菜单之间也有呼吸感。
  function groupLabelHtml(label) {
    var s = String(label || '');
    var m = s.match(/^([A-Za-z][A-Za-z0-9 .&+''()|/-]*?)\s*·\s*([\u4e00-\u9fa5].*)$/);
    if (!m) return s;
    return '<span class="grp-en">' + m[1] + '</span><span class="grp-sep"> · </span><span class="grp-cn">' + m[2] + '</span>';
  }

  // ★ 角色面下的二级/三级条目【只来自 sitemap.js】，与控制台顶栏、三级 pill 同源。
  //   此前官网这里另写一份平铺清单：改了控制台忘改官网（或反之），
  //   两边条数与层级就对不上 —— 这正是"为什么需要营销 1/2 级"被质疑的根因。
  //   现在两者是同一份数据的两种呈现：官网全量展示（跨角色项置灰说明），控制台按角色过滤。
  function itemsOfRole(role, roles) {
    return SITE.domainsOfRole(role).map(function (d) {
      var it = { href: d.parent, label: d.label, roles: roles };
      // ★ 三级条目 = 页内分区(sections) + 子页(links)，与 domainnav.js 的页面目录【同一份数据、同一套规则】。
      //   此前只映射 d.links，于是同一个域在顶栏和页面里的条数不一样：
      //     「报表」       顶栏 2 项（竞价监控 / 竞品对标） vs 页面 4 项（分维度报表 / 计划明细 / 竞价监控 / 竞品对标）
      //     「账号与服务」 顶栏 3 项（争议申诉 / CSM / 反作弊） vs 页面 10 项（7 个页内分区 + 3 个子页）
      //   用户报的"这个页面显示 2 个三级目录，进页面看到其实有 4 个"就是这个漂移。
      //   去重规则与 domainnav.js 保持一致：link 指向父页且 label 与某个 section 相同 → 该 section 跳过，
      //   否则「概览/报表」「审核/品牌安全」会各长出两颗一模一样的 pill。
      var dupSec = {};
      (d.links || []).forEach(function (l) {
        if (SITE.pathOf(l.href) === SITE.pathOf(d.parent)) dupSec[l.label] = true;
      });
      var kids = [];
      (d.sections || []).forEach(function (s) {
        if (dupSec[s.label]) return;
        // 页内分区 = 父页锚点（href 带 #），点它落在父页对应卡片
        kids.push({ href: d.parent + '#' + s.id, label: s.label, roles: roles });
      });
      (d.links || []).forEach(function (l) {
        kids.push({ href: l.href, label: l.label, roles: roles });
      });
      if (kids.length) it.children = kids;
      return it;
    });
  }

  // ★ 注册项命名口径（2026-10-19 竞品调研；两个入口必须【成对】修改）：
  //   汇量 Mintegral：右上角一个 Sign Up ▾，展开只有两项 —— as an Advertiser / as a Publisher，
  //   注册站也分在 adv.mintegral.com / dev.mintegral.com 两个子域；
  //   AppLovin：右上角 Get started 直接进广告主注册（ads.applovin.com/auth/signup），
  //   业务菜单按结果动词命名（Advertise / Monetize）。
  //   → 本站保留"链路内注册入口"的形态（用户确认：留在下拉里），命名与 register.html
  //     的角色选项卡（广告主注册 / 开发者入驻）一致；页面名随用户反馈由「开户与入驻」
  //     改为「注册」（跟竞品 Sign Up 口径）。入口一律叫「注册」；
  //     开户审核 / 开户行 等流程内行业表述保持不变。
  var advItems = (meAdv ? [] : [{ href: '/register.html', label: '广告主注册 Advertiser Signup', roles: ['advertiser', 'guest'] }])
    .concat(itemsOfRole('advertiser', ADV_ROLES));

  // 对标竞品（AppLovin / 汇量）：注册是一次性动作，注册完成后不再展示"去注册"。
  // 广告主侧同规则（见上方 meAdv）—— 2026-10-19 一致行动，两侧行为对称。
  var pubItems = (mePub ? [] : [{ href: '/register.html#publisher', label: '开发者入驻 Publisher Signup', roles: ['publisher', 'guest'] }])
    .concat(itemsOfRole('publisher', PUB_ROLES));

  var GROUPS = [
    // 1️⃣ 广告主投放（买量）：二级 = 域，三级 = 域内子页（与控制台同源）
    { label: 'Advertiser · 广告主投放', flow: '广告主投放', items: advItems },
    // 2️⃣ 开发者变现（流量）：同上
    { label: 'Publisher · 开发者变现', flow: '开发者变现', items: pubItems },
    // 3️⃣ 产品与文档（2026-10-23 由原「Product · 产品」+「Docs · 文档」合并而来）：
    //    合并前一级目录 6 组里最碎的两块就是它们——「产品」只有定价 / 说明书 2 项，
    //    「文档」却有 10 项，并列成组逼用户先猜"该点哪个"；而对访客来说，
    //    定价 / 说明书 / 接入文档 / 合规 / 服务条款本来就是同一趟「了解平台」的旅程，
    //    合并后一级目录 = 5 组，产品与参考材料不再被人为拆开。
    //    ⚠ security.html 仍不在这里：它标题虽叫「账号安全」，实际是【个人 2FA 设置页】
    //    （调 /api/account/2fa/*），需登录且与"平台安全白皮书"无关，
    //    放对外一级组会造成"未登录点了就跳登录页"。已改挂控制台右上角账户菜单。
    //    只放真实存在的页面，不为"看起来不单薄"而拼凑锚点——
    //    product-spec.html 里并没有 #fair-auction，硬加会成为点了没反应的死链。
    { label: 'Product & Docs · 产品与文档', items: [
      { href: '/pricing.html', label: '定价 Pricing' },
      { href: '/product-spec.html', label: '产品说明书 Product Spec' },
      { href: '/docs.html', label: '接入文档 Docs' },
      { href: '/sdk-guide.html', label: '原生 SDK 接入（iOS/Android）' },
      { href: '/dsp.html', label: '外部 DSP 接入（需求方）' },
      { href: '/product-spec.html#competitors', label: '竞品分析 · 行业经验 Benchmarks' },
      { href: '/compliance.html', label: '合规与测试说明（SOC2 / Test ID）' },
      // 支持与工程入口（2026-10-20 新增，均为真实可用的页面/接口，不是占位）：
      { href: '/openapi.html', label: 'API 目录（自动生成）' },
      { href: '/help.html', label: '帮助中心 · 工单 Help & Tickets' },
      { href: '/status.html', label: '服务状态 Status' },
      { href: '/about.html', label: '关于本站 About' },
      { href: '/contact.html', label: '联系我们 Contact' },
      { href: '/privacy.html', label: '隐私政策 Privacy' },
      { href: '/terms.html', label: '服务条款 Terms' },
    ]},
    // 4️⃣ 免费工具：无需注册即可用，是官网获客与 SEO 的主入口，故独立成组（对标行业惯例）。
    //    与 Demo 组的区别：Resources 是【真能拿来算的工具】，Demo 是【看平台怎么跑的演示】。
    { label: 'Resources · 免费产品', items: [
      { href: '/free-tools.html', label: '免费产品目录（全部）All Free Tools', en: 'All Free Products' },
      { href: '/tool/astro/', label: 'AI 星座运势 · 12 星座站 Horoscope', en: '12 Sign Site' },
      { href: '/tool/astrology.html', label: 'AI 星座运势 · 心理版 Psych Edition', en: 'Interactive' },
      { href: '/tool/tarot.html', label: 'AI 塔罗 · 每日一抽 Tarot', en: 'AI Tarot' },
      { href: '/tool/star-cal.html', label: '每日星签 · 撕一页 Daily Star Sign', en: 'Daily Star Sign' },
      { href: '/tool/ziwei.html', label: 'AI 紫微斗数 Ziwei Doushu', en: 'Zi Wei Dou Shu' },
      { href: '/tool/image-tool.html', label: 'AI 美图 · 一句话生成插画', en: 'Text to Image' },
      { href: '/tool/writing-assistant.html', label: 'AI 写作助手 Writing Assistant', en: 'AI Writing' },
      { href: '/app-report.html', label: 'App 情报查询', en: 'App Intel' },
      { href: '/tool/ecpm-score.html', label: 'eCPM′ 打分器', en: 'eCPM Scorer' },
      { href: '/tool/seo-check.html', label: 'AI 落地页体检 Landing Audit', en: 'Landing Audit' },
      // 2026-11-05 用户裁定（IA/权限审计轮）：SMB 与平台隔离，第二曲线入口从 admin 平台导航
      // （sitemap DOMAINS curve2 域）移入免费产品组——引子页访客可见；工作台登录门禁、从引子页进入。
      { href: '/second-curve.html', label: 'SMB 增长实验 · 第二曲线', en: 'SMB Growth Lab' },
    ]},
    // 5️⃣ 演示与示例（非角色主链路，不占一级目录）
    // 一级入口 = 演示中心 /demo.html（三条链路全景 + 专项演示索引）；本组标题即链接。
    // ★ 一级菜单 = 演示中心 + ①②③ 三条链路 + 进阶专区（2026-10-28）。
    //   旧口径「一条主线、第 1~4 站」已作废：平台里不是一条走到底的路线，是三条各自独立的链路
    //   （谁先看都行），故编号只表示链路身份（①广告主 ②开发者 ③运营管理），不表示阅读顺序。
    //   专项演示（激励闭环 / eCPM′ / AI 原生位 / Prebid / 回归控制台）只收在演示中心 #special。
    // ⚠ 加演示页的同步口径：只改本文件顶部的 window.__APPLINK_DEMO —— 演示地图胶囊（demo-map.js）、
    //   路线图组件（demo-roadmap.js）、演示中心卡片（demo.html）三处都从它消费，不再各自维护清单。
    //   归位到控制台三级目录的页面（tickets / contracts / ops_console / activity_admin /
    //   advertiser-dashboard / applink-activity，均需登录）与免费工具（app-report）不在此重复。
    // Demo 组（2026-10-27 归一 / 2026-10-28 改三条链路）：条目来自 window.__APPLINK_DEMO（本文件顶部的单一真源）。
    //   一级菜单 = 演示中心 + ①②③ 三条链路 + 专项演示索引（去掉了原来的「第 N 站」线性编号，
    //   因为平台里并不是一条走到底的路线：三条链路各自独立，谁先看都行）。
    { label: 'Demo · 演示与示例', home: '/demo.html',
      desc: '演示中心：三条角色链路（① 投放 / ② 变现 / ③ 对账）+ 主干七步 + 示例清单；全部免登录，数据来自真实接口。',
      items: ([{ href: '/demo.html', label: '演示中心 Demo Center' }])
        .concat(window.__APPLINK_DEMO.links.map(function (x) { return { href: x.href, label: x.label }; }))
    ,
      // 归位记录（2026-10-19）：6 个需登录的后台页已移去控制台三级目录，见 sitemap.js 底部注释。
    },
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
      '<div style="max-width:460px;background:#15171f;border:1px solid #2a2e3a;border-radius:14px;padding:20px 22px;' +
      'font:13.5px/1.75 "Montserrat",-apple-system,BlinkMacSystemFont,"Segoe UI","PingFang SC","Microsoft YaHei",sans-serif;color:#eceef2;box-shadow:0 16px 44px rgba(0,0,0,.55)">' +
        '<div style="font-size:15px;font-weight:700;margin-bottom:10px">当前账号无权进入「' + flow + '」</div>' +
        '<div style="color:#b8c6e2">你正以 <b style="color:' + ROLE[myType].tone + '">' + myLabel + '</b>' +
          (isSameLogin ? '（' + (_meTop.username || '') + '）' : '') + ' 身份登录，刚刚点击的是 <b>' + item + '</b>。<br>' +
          '买量（广告主投放）与变现（开发者变现）是<b>两套互相隔离的账号体系</b>：各自有独立的账号、数据与结算，' +
          '一个账号只能看到自己链路内的数据。</div>' +
        '<div style="margin-top:16px;display:flex;gap:8px;flex-wrap:wrap">' +
          '<a href="/login.html" style="flex:1;min-width:150px;text-align:center;background:#8b5cf6;color:#fff;' +
            'color:#fff;border:0;border-radius:8px;padding:9px 14px;font-weight:700;text-decoration:none">切换 / 登录' + wantCn + '账号</a>' +
          '<a href="/register.html#' + want + '" style="flex:1;min-width:150px;text-align:center;background:#1e2129;' +
            'color:#eceef2;border:1px solid #2a2e3a;border-radius:8px;padding:9px 14px;text-decoration:none">还没有？免费' +
            (want === 'publisher' ? '注册开发者账号' : '注册广告主账号') + '</a>' +
        '</div>' +
        '<div style="margin-top:12px;display:flex;gap:8px">' +
          '<a href="' + ROLE[myType].home + '" style="flex:1;text-align:center;background:#10182e;color:#9fb4dc;border:1px solid #2a2e3a;' +
            'border-radius:8px;padding:8px 14px;text-decoration:none">回我的' + ROLE[myType].flow + '工作台</a>' +
          '<button type="button" style="flex:1;background:transparent;color:#8a93a6;border:1px solid #2a2e3a;border-radius:8px;' +
            'padding:8px 14px;cursor:pointer;font:inherit" data-close>知道了</button>' +
        '</div>' +
      '</div>';
    document.body.appendChild(ov);
    ov.addEventListener('click', function (e) {
      if (e.target === ov || (e.target.dataset && e.target.dataset.close !== undefined)) ov.remove();
    });
  }

  var path = location.pathname;
  // 当前页的完整定位串（含 query 与 hash）：三级入口里存在 /adv-media.html?tab=auto、
  // /adv-report.html#card-perf 这类"同路径、不同落点"的条目，只用 pathname 比对无法区分。
  var CUR_FULL = location.pathname + (location.search || '') + (location.hash || '');
  var style = document.createElement('style');
  style.textContent =
    '#applink-nav{position:sticky;top:0;z-index:99999;display:flex;align-items:center;gap:2px;' +
    'padding:0 16px;height:56px;font:13px/1.45 "Montserrat",-apple-system,BlinkMacSystemFont,"Segoe UI","PingFang SC","Microsoft YaHei",sans-serif;' +
    'background:linear-gradient(180deg,rgba(14,20,40,.97),rgba(9,13,28,.92));' +
    'border-bottom:1px solid rgba(255,255,255,.07);' +
    'box-shadow:inset 0 1px 0 rgba(255,255,255,.05),0 14px 40px -18px rgba(0,0,0,.8)}' +
    '#applink-nav::after{content:"";position:absolute;left:0;right:0;bottom:0;height:1px;background:linear-gradient(90deg,transparent,rgba(139,92,246,.5),transparent)}' +
    '#applink-nav .brand{color:#fff;font-weight:800;margin-right:18px;letter-spacing:.3px;text-decoration:none;font-size:15.5px;text-shadow:0 0 22px rgba(139,92,246,.4);transition:text-shadow .2s ease,transform .2s ease}' +
    '#applink-nav .brand:hover{text-shadow:0 0 30px rgba(139,92,246,.75);transform:translateY(-.5px)}' +
    '#applink-nav .grp{position:relative}' +
    '#applink-nav .glabel{display:inline-flex;align-items:center;color:#a3aec8;padding:8px 13px;border-radius:9px;cursor:pointer;' +
    'user-select:none;font-weight:500;transition:color .16s ease,background .16s ease}' +
    '#applink-nav .grp:hover .glabel,#applink-nav .glabel:hover{background:rgba(139,92,246,.12);color:#fff}' +
    '#applink-nav .grp.on .glabel{color:#fff;font-weight:600;background:rgba(139,92,246,.13)}' +
    // ⚠ 菜单与标题之间的间隙原本用 padding-top:12px，但下一行 padding:6px 是【简写属性】，
    //    会把 padding-top 一起覆盖掉 —— 菜单直接贴到标题上，视觉上就是"没对齐"。
    //    改用 margin-top（padding 与 margin 互不覆盖），背景也不会延伸进间隙里。
    '#applink-nav .menu{display:none;position:absolute;top:100%;left:0;min-width:228px;margin-top:10px;' +
    'background:rgba(19,26,48,.97);backdrop-filter:blur(18px) saturate(160%);-webkit-backdrop-filter:blur(18px) saturate(160%);' +
    'border:1px solid rgba(255,255,255,.1);border-radius:13px;padding:6px;' +
    'box-shadow:0 22px 48px -16px rgba(0,0,0,.7),0 2px 10px rgba(0,0,0,.32)}' +
    '#applink-nav .grp:hover .menu,#applink-nav .grp.open .menu{display:block}' +
    '#applink-nav .menu a{position:relative;display:block;color:#b6c1da;text-decoration:none;padding:8px 12px 8px 14px;border-radius:9px;white-space:nowrap;' +
    'transition:color .16s ease,background .16s ease}' +
    '#applink-nav .menu a::before{content:"";position:absolute;left:6px;top:50%;transform:translateY(-50%);width:0;height:15px;border-radius:2px;background:#8b5cf6;transition:width .16s ease}' +
    // ⚠ 原本 hover 时 padding-left 从 14px 变 16px，文字会【横向抖动 2px】——
    //    这是"下拉菜单没对齐"最直观的来源。hover 反馈交给左侧 ::before 光条即可，不动文字位置。
    '#applink-nav .menu a:hover{background:rgba(139,92,246,.12);color:#fff}' +
    '#applink-nav .menu a:hover::before{width:3px}' +
    '#applink-nav .menu a.on{background:#8b5cf6;color:#fff;font-weight:700}' +
    /* 下拉项双语：中文在左、英文在右，便于和 AppLovin / Mintegral 的英文导航逐项对标 */
    '#applink-nav .lbl{display:flex;align-items:center;justify-content:space-between;gap:18px;width:100%;min-width:0}' +
    '#applink-nav .lbl-cn{min-width:0;overflow:hidden;text-overflow:ellipsis}' +
    '#applink-nav .lbl-en{font-size:10.5px;line-height:1.2;color:#6f7f9f;letter-spacing:.03em;white-space:nowrap;opacity:.92}' +
    '#applink-nav .menu a.on .lbl-en,#applink-nav .sub-item-children a.on .lbl-en{color:rgba(255,255,255,.75)}' +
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
    '#applink-nav .sub > a:hover{background:rgba(139,92,246,.12);color:#fff}' +
    '#applink-nav .sub .caret{font-size:10px;opacity:.6;transition:transform .2s ease}' +
    '#applink-nav .sub:hover .caret,#applink-nav .sub.open .caret{transform:rotate(90deg)}' +
    '#applink-nav .sub-menu{display:none;position:absolute;left:100%;top:0;min-width:210px;padding:6px 0 6px 4px;' +
    'background:rgba(19,26,48,.98);backdrop-filter:blur(18px) saturate(160%);-webkit-backdrop-filter:blur(18px) saturate(160%);' +
    'border:1px solid rgba(255,255,255,.1);border-radius:13px;box-shadow:0 22px 48px -16px rgba(0,0,0,.7),0 2px 10px rgba(0,0,0,.32);' +
    'z-index:100}' +
    '#applink-nav .sub:hover .sub-menu,#applink-nav .sub.open .sub-menu{display:block}' +
    '#applink-nav .sub-menu a{display:block;color:#b6c1da;text-decoration:none;padding:8px 14px;border-radius:9px;font-size:13px;' +
    'white-space:nowrap;transition:color .16s ease,background .16s ease,padding .16s ease}' +
    '#applink-nav .sub-menu a::before{content:"";position:absolute;left:6px;top:50%;transform:translateY(-50%);width:0;height:15px;border-radius:2px;background:#8b5cf6;transition:width .16s ease}' +
    '#applink-nav .sub-menu a:hover{background:rgba(139,92,246,.12);color:#fff;padding-left:16px}' +
    '#applink-nav .sub-menu a:hover::before{width:3px}' +
    '#applink-nav .sub-menu a.on{background:#8b5cf6;color:#fff;font-weight:700}' +
    /* 二级菜单项（有下级的域）—— 与普通项【同左缘、同内边距】。
       ⚠ 此前 margin 是 0 6px 4px 10px：10px 左边距让「开投准备」等有下级的域比
       「广告主注册 / 归因·追踪 / 广告系列」等普通项多缩进 10px，看起来就像前一项的下级
       （用户反馈 #2）。现在所有二级行统一从 14px 起排，三角只在行尾表示"可展开"。 */
    '#applink-nav .menu .sub-item{position:relative;margin:0}' +
    '#applink-nav .menu .sub-item-label{position:relative;padding:8px 12px 8px 14px;border-radius:9px;color:#b6c1da;font-size:13px;' +
    'cursor:pointer;display:flex;align-items:center;justify-content:space-between;transition:color .16s ease,background .16s ease}' +
    '#applink-nav .menu .sub-item-label:hover{background:rgba(139,92,246,.12);color:#fff}' +
    /* 跨角色锁定的二级域：整条 label 一起置灰、不可导航，也不再显示可展开的箭头。
       之前只把三级子项渲染成 .dis，二级域名仍是可点的 <a class="home"> ——
       用户看到的就是"开发者目录没有全部置灰"。 */
    '#applink-nav .menu .sub-item.locked .sub-item-label{color:#5c6680;cursor:help;opacity:.85;background:transparent}' +
    '#applink-nav .menu .sub-item.locked .sub-item-label:hover{background:rgba(255,255,255,.045);color:#7c88a5;opacity:1}' +
    '#applink-nav .menu .sub-item.locked .sub-item-label::before{display:none}' +
    '#applink-nav .menu .sub-item.locked .sub-item-label .home{color:inherit;cursor:help}' +
    /* hover 光条提到 label 层（普通项是 .menu a::before）：整行反馈一致；同时屏蔽
       a.home 从 .menu a 继承的同位光条，避免两条相同的光条叠在一起 */
    '#applink-nav .menu .sub-item-label::before{content:"";position:absolute;left:6px;top:50%;transform:translateY(-50%);width:0;height:15px;border-radius:2px;background:#8b5cf6;transition:width .16s ease}' +
    '#applink-nav .menu .sub-item-label:hover::before{width:3px}' +
    '#applink-nav .menu .sub-item-label .home::before{display:none}' +
    '#applink-nav .menu .sub-item-label .arrow{font-size:10px;opacity:.6;transition:transform .2s ease;cursor:pointer;padding:0 2px}' +
    /* 展开后三角转向下：翻转 180° 会变成 ◂，会被读成"收起 / 指回父级" */
    '#applink-nav .menu .sub-item.open .arrow{transform:rotate(90deg)}' +
    /* ★ 二级域标签内的「回父页」链接：整条 label 里只有它是导航，箭头是展开开关。
       ⚠ padding 必须归零：它会从 .menu a 继承 8px 12px 8px 14px，再叠上 label 自己的
       14px 左内边距 → 域名的文字会比普通行（广告主注册 / 归因·追踪 / 广告系列）
       右移 14px，"对齐"只对了盒子、没对到文字。 */
    '#applink-nav .menu .sub-item-label .home{flex:1;min-width:0;padding:0;color:inherit;text-decoration:none;cursor:pointer;' +
    'overflow:hidden;text-overflow:ellipsis;white-space:nowrap}' +
    /* hover 时 a.home 不再叠一层背景：整行背景由 label 统一给（否则文字区与箭头区深浅不一） */
    '#applink-nav .menu .sub-item-label a.home:hover{color:#fff;background:transparent}' +
    /* 当前所在域：让顶栏也能回答"我在哪条链路/哪个域"，而不是只有页内目录知道 */
    '#applink-nav .menu .sub-item.on > .sub-item-label{color:#fff;background:rgba(139,92,246,.10)}' +
    /* 子项缩进 18px+16px → 14px+14px：引导线对齐父项文字左缘 */
    '#applink-nav .menu .sub-item-children{display:none;padding:4px 0 4px 14px;border-left:1px solid rgba(139,92,246,.2);margin-left:14px}' +
    '#applink-nav .menu .sub-item.open .sub-item-children{display:block}' +
    '#applink-nav .menu .sub-item-children a{display:block;color:#9aa0ad;text-decoration:none;padding:6px 12px;border-radius:8px;font-size:12.5px;' +
    'white-space:nowrap;transition:color .16s ease,background .16s ease}' +
    /* hover 不再改 padding-left：文字横跳 2px 是"没对齐"的另一种来源 */
    '#applink-nav .menu .sub-item-children a:hover{background:rgba(139,92,246,.1);color:#fff}' +
    '#applink-nav .menu .sub-item-children a.on{background:#8b5cf6;color:#fff;font-weight:600}' +
    /* ≤980px 的汉堡按钮：桌面默认隐藏（显示开关在底部 max-width:980px 那条媒体查询里） */
    '#applink-nav .nav-burger{display:none}' +
    /* 右上角账号菜单（切换账号 / 登出）：登录后必须能退出，否则用户被困在当前账号里 */
    '#applink-nav .navm{position:relative}' +
    '#applink-nav .navm-btn{background:#8b5cf6;color:#fff;border:0;border-radius:9px;' +
    'padding:7px 13px;font-weight:700;font-size:13px;cursor:pointer;white-space:nowrap;font-family:inherit;' +
    'box-shadow:0 6px 18px -8px rgba(0,0,0,.45);transition:transform .16s ease,box-shadow .16s ease}' +
    '#applink-nav .navm-btn:hover{transform:translateY(-1px);box-shadow:0 10px 24px -8px rgba(0,0,0,.5)}' +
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
    '#applink-nav .navm-out:hover{color:#fb7185;background:rgba(251,113,133,.13)}' +
    /* 恢复双语后顶栏变长。小屏只收紧字号与内边距，不退化成纯中文——对标入口保留英文。 */
    '@media(max-width:1180px){#applink-nav{padding:0 16px}#applink-nav .brand{margin-right:10px;font-size:14.5px}' +
    '#applink-nav .glabel{padding:8px 9px;font-size:12.5px}' +
    /* 窄屏优先保证一级目录的呼吸感：隐藏英文前缀，避免菜单挤成一条 */
    '#applink-nav .grp-en,#applink-nav .grp-sep{display:none}}' +
    /* ≤980px：横向导航收成「汉堡 + 纵向抽屉」。
       此前窄屏只是继续压字号（11.5px），五个一级目录 + 注册/登录仍横向硬挤，
       文字被压扁竖排、整条导航变形（手机上最明显）。
       现在：一级目录默认收起，点 ☰ 展开为纵向面板，点目录名再展开二级/三级；
       桌面（>980px）行为零改动——所有规则都包在本条媒体查询里。 */
    '@media(max-width:980px){' +
    '#applink-nav{height:auto;min-height:52px;flex-wrap:wrap;align-content:flex-start;padding:8px 12px}' +
    '#applink-nav .nav-burger{display:inline-flex;align-items:center;justify-content:center;width:38px;height:38px;margin-left:8px;' +
      'border:1px solid rgba(139,92,246,.35);border-radius:9px;background:transparent;color:#a5e8fb;font-size:17px;cursor:pointer;font-family:inherit;transition:background .16s ease}' +
    '#applink-nav .nav-burger:hover{background:rgba(139,92,246,.14);color:#fff}' +
    '#applink-nav .grp{display:none;order:9;width:100%}' +
    '#applink-nav.mob-open .grp{display:block}' +
    /* 展开后的面板可能很高：封顶到视口内滚动，导航本身是 sticky，不把页面内容顶出屏 */
    '#applink-nav.mob-open{max-height:calc(100vh - 10px);max-height:calc(100dvh - 10px);overflow-y:auto}' +
    '#applink-nav .glabel{width:100%;padding:12px 2px;font-size:14px;justify-content:flex-start;border-bottom:1px solid rgba(255,255,255,.06)}' +
    '#applink-nav .grp .menu{position:static;min-width:0;margin:0;padding:2px 0 6px;background:transparent;border:0;box-shadow:none;' +
      'backdrop-filter:none;-webkit-backdrop-filter:none}' +
    /* 触屏没有 hover：面板里一律点击展开（沿用 .grp.open），避免"碰到就开、松手就关"的抖动。
       同选择器后置覆盖上面的 .grp:hover .menu 规则。 */
    '#applink-nav .grp:hover .menu{display:none}' +
    '#applink-nav .grp.open .menu{display:block}' +
    /* 长标签允许换行 + 隐藏右侧英文：窄面板里 nowrap 会横向溢出 */
    '#applink-nav .menu a,#applink-nav .menu .dis{white-space:normal;padding-top:9px;padding-bottom:9px}' +
    '#applink-nav .lbl{flex-wrap:wrap;gap:4px}' +
    '#applink-nav .lbl-en{display:none}' +
    '#applink-nav .sub-menu{position:static;min-width:0;background:transparent;border:0;box-shadow:none;padding:0 0 0 4px}' +
    '#applink-nav .sub:hover .sub-menu{display:none}' +
    '#applink-nav .sub.open .sub-menu{display:block}' +
    '#applink-nav .gdesc{display:none}' +
    '#applink-nav .grp::after{display:none}' +
    '}';
  document.head.appendChild(style);

  var html = '<a class="brand" href="/home.html">AppLink</a>';
  // 【P1 全局测试模式标记】：是否显示 TEST MODE 徽标由后端真源（/api/env）决定。
  // 这里【初始隐藏】而不是先显示再隐藏：先渲染再改就是用户看到的"闪现一下 TEST MODE"，
  // 首屏即终态（含 sessionStorage 缓存的上一结论），异步请求只做校准。
  html += '<span id="test-mode-badge" style="display:none;margin-right:14px;padding:3px 8px;font-size:11px;font-weight:700;letter-spacing:.06em;' +
    'color:#fcd34d;background:rgba(251,191,36,.14);border:1px solid rgba(251,191,36,.35);border-radius:99px;white-space:nowrap;' +
    'cursor:pointer" title="演示环境：链路完整可看，不产生真实扣费">' +
    '⚠️ 演示环境' +
    '</span>';
  for (var g = 0; g < GROUPS.length; g++) {
    var grp = GROUPS[g];
    var grpOn = false, locked = 0;
    for (var j = 0; j < grp.items.length; j++) {
      if (path === grp.items[j].href) grpOn = true;
      if (!allowed(grp.items[j])) locked++;
    }
    // 整组都被当前角色锁住 → 组标签也降亮度并给出原因；部分锁住则只锁对应项。
    var grpLocked = locked > 0 && locked === grp.items.length;
    var glabel = grp.home
      ? '<a class="glabel" href="' + grp.home + '">' + groupLabelHtml(grp.label) + '</a>'
      : '<span class="glabel"' + (grpLocked ? ' title="' + lockTip(grp.flow || grp.label) + '"' : '') + '>' + groupLabelHtml(grp.label) + '</span>';
    html += '<div class="grp' + (grpOn ? ' on' : '') + (grpLocked ? ' locked' : '') + '">' + glabel +
      '<div class="menu"><div class="gdesc">' + (grp.desc || '') + '</div>';
    for (var i = 0; i < grp.items.length; i++) {
      var it = grp.items[i];
      var on = path === it.href;
      // 检查是否有子菜单（三级目录）
      if (it.children) {
        // 渲染二级菜单项（有子菜单的）
        // ★ "当前在哪" 的判定必须带 hash/query 感知：三级里既有 /adv-media.html?tab=auto，
        //   也有 /adv-report.html#card-perf 这类页内分区锚点，只用 pathname 比对会全部落空。
        var kids = it.children;
        var hashKids = [];
        for (var c0 = 0; c0 < kids.length; c0++) {
          if (SITE.pathOf(kids[c0].href) === path && kids[c0].href.indexOf('#') >= 0) hashKids.push(kids[c0].href);
        }
        function childIsOn(href) {
          if (SITE.pathOf(href) !== path) return false;
          if (href.indexOf('#') < 0 && href.indexOf('?') < 0) return !location.hash;
          if (href === CUR_FULL) return true;
          // ★ 无 hash 直接访问父页（/adv-report.html）时，把**第一个页内分区**视为当前 ——
          //   否则同一个页面两种渲染：/adv-report.html#card-perf 有高亮（看得出在哪），
          //   /adv-report.html 一片灰（看不出在哪），用户会认为"同一个页面两次打开不一样"。
          //   口径：以后者为准（保留 /adv-report.html#card-perf 的渲染）。
          if (!location.hash && href.indexOf('#') >= 0) return hashKids[0] === href;
          return false;
        }
        var hasOnChild = false, inDomain = (path === SITE.pathOf(it.href));
        for (var c = 0; c < kids.length; c++) {
          if (childIsOn(kids[c].href)) { hasOnChild = true; inDomain = true; }
        }
        // ★ 跨角色：整个二级域一起置灰。二级域本身就是一条导航（回该域父页），
        //   只锁三级子项会让跨角色目录"看起来还能点"，权限表达不完整。
        if (!allowed(it)) {
          html += '<div class="sub-item locked">' +
            '<div class="sub-item-label dis" data-flow="' + (grp.flow || grp.label) + '" data-item="' + it.label + '" title="点击了解原因与下一步">' +
              '<span class="home">' + labelHtml(it.label, it.en) + '</span>' +
            '</div></div>';
          continue;
        }
        html += '<div class="sub-item' + (hasOnChild ? ' open' : '') + (inDomain ? ' on' : '') + '">';
        // ★ 二级域标签本身是【可点击的链接】（回到该域父页 = 该域默认 tab）；
        //   只有右侧箭头负责展开/收起。此前整条 label 都是展开开关，
        //   于是"想回到报表页，只能靠浏览器后退"——用户报的「需要返回报表可以直接点击目录」。
        html += '<div class="sub-item-label">' +
          '<a class="home" href="' + it.href + '" title="进入「' + it.label + '」">' + labelHtml(it.label, it.en) + '</a>' +
          '<span class="arrow" title="展开 / 收起三级入口">▸</span></div>';
        html += '<div class="sub-item-children">';
        for (var c = 0; c < kids.length; c++) {
          var child = kids[c];
          var childOn = childIsOn(child.href);
          if (!allowed(child)) {
            html += '<span class="dis" data-flow="' + (grp.flow || grp.label) + '" data-item="' + child.label + '" title="点击了解原因与下一步">' +
              labelHtml(child.label, child.en) + '</span>';
            continue;
          }
          html += '<a href="' + child.href + '"' + (childOn ? ' class="on"' : '') + '>' + labelHtml(child.label, child.en) + '</a>';
        }
        html += '</div></div>';
        continue;
      }
      // 普通链接项
      if (!allowed(it)) {
        html += '<span class="dis" data-flow="' + (grp.flow || grp.label) + '" data-item="' + it.label + '" title="点击了解原因与下一步">' +
          labelHtml(it.label, it.en) + '</span>';
        continue;
      }
      html += '<a href="' + it.href + '"' + (on ? ' class="on"' : '') + '>' + labelHtml(it.label, it.en) + '</a>';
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
    // 销售线索 CTA（原右上角「预约演示」）已按运营决策移除；留资表单仍在首页页脚 #demo-request，
    // 由页内锚点（home.html 首屏 cta-sub 的「预约演示」链接）触达，提交链路 /api/public/ruankao-lead 不变。
    // ≤980px 的汉堡开关（桌面隐藏）：展开/收起纵向导航面板
    '<button class="nav-burger" id="nav-burger" type="button" aria-label="展开导航" aria-expanded="false">☰</button>' +
    '<span id="applink-auth">' +
      '<a href="/register.html" style="color:#9aa6c0;text-decoration:none;padding:4px 11px;white-space:nowrap">注册</a>' +
      '<a id="平台-login" href="/login.html" style="color:#c4b5fd;text-decoration:none;padding:4px 11px;border:1px solid #3a4358;border-radius:5px;white-space:nowrap">登录</a>' +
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
      // 消费者免费产品页不展示广告交易系统的 TEST MODE 徽标：
      // 徽标面向控制台 / 审核场景，普通用户在内容页看到只会误以为整站是测试站。
      // 免费产品页的广告位由平台配置下发并参与真实竞价，状态以控制台与 /api/env 为准。
      if (document.body && document.body.getAttribute('data-consumer') === '1') {
        badge.style.display = 'none';
        return;
      }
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
  // 「预约演示」CTA 已移除；首页页内锚点滚到页脚表单的行为由 home.html 自身维护。
  // ≤980px 汉堡开关：展开/收起纵向导航面板（桌面 >980px 按钮被媒体查询隐藏，此逻辑不会触发）
  var burger = nav.querySelector('#nav-burger');
  if (burger) burger.addEventListener('click', function (e) {
    e.preventDefault(); e.stopPropagation();
    var on = nav.classList.toggle('mob-open');
    burger.setAttribute('aria-expanded', on ? 'true' : 'false');
    burger.textContent = on ? '✕' : '☰';
  });
  // 点击切换（兼容不响应 hover 的环境）；点击其它区域收起
  nav.addEventListener('click', function (e) {
    var grp = e.target.closest ? e.target.closest('.grp') : null;
    var open = nav.querySelectorAll('.grp.open');
    for (var k = 0; k < open.length; k++) if (open[k] !== grp) open[k].classList.remove('open');
    if (grp && e.target.classList && e.target.classList.contains('glabel')) grp.classList.toggle('open');
    // 三级菜单：点【箭头】展开/收起子菜单；点域标签里的链接则是正常导航（回该域父页）。
    var subItem = e.target.closest ? e.target.closest('.sub-item') : null;
    if (subItem && e.target.classList) {
      var isHomeLink = e.target.classList.contains('home');
      var onToggle = e.target.classList.contains('sub-item-label') || e.target.classList.contains('arrow');
      if (!isHomeLink && onToggle) {
        e.stopPropagation();
        subItem.classList.toggle('open');
      }
    }
  });
  document.addEventListener('click', function (e) {
    if (!nav.contains(e.target)) {
      var open = nav.querySelectorAll('.grp.open');
      for (var k = 0; k < open.length; k++) open[k].classList.remove('open');
      // 手机抽屉同理：点导航外任意位置收起
      nav.classList.remove('mob-open');
      if (burger) { burger.setAttribute('aria-expanded', 'false'); burger.textContent = '☰'; }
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

  // ★ 悬停预取（2026-10-30 点击慢修复）：悬停/聚焦内链即预拉目标页，配合 HTML 20s 短缓存，
  //   点击 = 0 请求瞬时渲染。同 URL 只挂一次；触屏无 hover 不触发。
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
})();