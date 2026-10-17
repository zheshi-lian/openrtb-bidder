'use strict';
// build_bp_deck_html.js —— 生成 BP v9.3 路演 HTML（与 build_bp_deck.js 同源内容），
// 再用 Edge headless 打印成 16:9 PDF。
// 用法：node build_bp_deck_html.js [输出.html]
const fs = require('fs');

const CY = '#38BDF8', GRN = '#34D399', AMB = '#FBBF24', RED = '#F87171', PUR = '#A78BFA';
const TXT = '#E8EEFC', MUT = '#93A3C4', LINE = '#26355C', PANEL = '#16203A', DARK = '#101A33', WARN = '#241A10';

const slides = [];
const add = (html) => slides.push(html);

// ── 工具 ─────────────────────────────────────────────────────────
const panel = (inner, cls) => `<div class="panel ${cls || ''}">${inner}</div>`;
const kv = (k, v, c) => `<div class="kv"><b style="color:${c || CY}">${k}</b><span>${v}</span></div>`;

// 01 封面
add(`
<div class="cover">
  <div class="logo">AppLink</div>
  <div class="h1">下一代广告基础设施</div>
  <div class="sub">从「插入」到「抵达」——广告 3.0：理解此刻，在需要时出现</div>
  <div class="row3">
    ${panel('<b class="g">一个账户 · 双角色</b><div class="d">身份通 / 资金通 / 数据通</div>', 'dark')}
    ${panel('<b class="g">AI 驱动的程序化广告平台</b><div class="d">DSP + SSP + 实时竞价引擎</div>', 'dark')}
    ${panel('<b class="g">引擎已跑通</b><div class="d">p99 30.3ms · 二价清算 · v6 模型</div>', 'dark')}
  </div>
  ${panel('<b class="a">天使轮 ¥1,500 万 / 18 个月</b><span class="t">　目标：500 家双角色账户 · 月消耗 ¥1,000 万 · 毛利为正</span>', 'warn')}
  <div class="foot">商业计划书 · 2026 年 10 月 · dellai.xyz（当场可验证）</div>
</div>`);

// 02 目录
add(`
<div class="hd"><span class="sec">C O N T E N T S</span><h2>目录</h2></div>
<div class="toc">
${[
  ['01', '执行摘要与投资亮点', '对标 AppLovin，引擎已跑通，模型可审计'],
  ['02', '核心价值主张', '广告 3.0：从「插入」到「抵达」，三种品族三种兑现'],
  ['03', '为什么是现在', '界面消失 · 决策代理化 · 创意泛滥 · 需求已付费'],
  ['04', '产品与客户准入', '一个账户 = 三通；四个模块 = 四个杠杆；能力边界清晰'],
  ['05', '冷启动与增长', '纯冷启动：双角色网络，零现金先转起来'],
  ['06', '竞争与护城河', '机会主义：站在巨头的缺口里，而不是撞墙'],
  ['07', '商业模式与融资', '交易抽成 25% 净额法，天使轮 ¥1,500 万'],
].map((t, i) => `<div class="tocrow ${i % 2 ? 'alt' : ''}"><b class="c">${t[0]}</b><b>${t[1]}</b><span class="d">${t[2]}</span></div>`).join('')}
</div>`);

// 03 执行摘要
add(`
<div class="hd"><span class="sec">01 · 执行摘要</span><h2>五个投资亮点：模式已验证，引擎已跑通</h2><div class="hsub">凡「已上线」均可在 dellai.xyz 当场验证；凡「预测」均标注状态</div></div>
${[
  ['1', '对标已验证的赚钱模式', 'AppLovin 2025 财年营收 54.81 亿美元、净利 33.34 亿（净利率 61%），营收 +70%、净利 +111%'],
  ['2', '冷启动靠结构，不靠烧钱', '双角色网络：1 个接入者 = 1 份供给 + 1 份需求；零现金互换让网络先转起来'],
  ['3', '引擎已跑通，不是 PPT', 'OpenRTB 2.6 · 二价清算 · eCPM′ · 9 层闭环均以代码存在；本地实测 p99 30.3ms'],
  ['4', '模型成绩可审计，有上限对照', 'v6：AUC(CTR) 0.7629 / AUC(CVR) 0.6174 / ECE 0.0197；对 Bayes 上限达成率 99.8% / 97.2%'],
  ['5', '下一代形态已写进公式', 'eCPM′ 含 UX_cost——打扰用户的广告在排序中被扣钱（已上线，不是承诺）'],
].map(h => `<div class="hl"><span class="n">${h[0]}</span><div><b>${h[1]}</b><div class="d">${h[2]}</div></div></div>`).join('')}`);

// 04 现场可验证
add(`
<div class="hd"><span class="sec">01 · 执行摘要</span><h2>不讲「日消耗」，讲当场可验证</h2><div class="hsub">没有收入数字可讲的那一天，就讲能跑的东西——这是本 BP 的数字纪律</div></div>
<div class="row2">
  ${panel('<b class="c">引擎与账务</b><ul><li>本地实测 p50 10.6ms / p95 25.2ms / <b>p99 30.3ms</b></li><li>二价清算，second_price_micros 回传</li><li>双端账本 + S2S HMAC 签收</li><li>增量实验（holdout / ghost ads / geo-lift）</li></ul>', 'dark')}
  ${panel('<b class="c">现场注册走一遍（实测）</b><ul><li>广告主注册 3.0s · 开发者入驻 0.9s</li><li>建计划 0.5s，邮箱验证后解锁充值</li><li>/openrtb2/bid 返回真实参拍与二价</li><li>基准看板：大盘 CTR 0.389 / CVR 0.331 / eCPM ¥3.16</li></ul>', 'dark')}
</div>
${panel('<b class="a">同时讲清楚三条真实边界（不藏）</b><ul><li>平台当前为 test 模式、外部需求方含 4 个模拟座席，填充率与买方数量暂不对外引用</li><li>公网端到端 p99 2,429ms（引擎内部仅 30.3ms，差距在网络与 TLS）</li><li>无外部付费客户、全链路未用真钱跑通——本轮资金第一用途就是补上这一条</li></ul>', 'warn')}`);

// 05 三形态
add(`
<div class="hd"><span class="sec">02 · 核心价值主张</span><h2>广告 3.0：从「插入」到「抵达」</h2><div class="hsub">不是「更准地打扰」，而是「不再打扰」——因为它本身有信息量与可读性</div></div>
<div class="row3">
  ${panel('<b class="r">1.0 插入</b><div class="t">在不被需要的时刻出现，用频次换注意</div><div class="d">代价：打扰感强、边际收益归零、合规风险最高</div>', 'dark')}
  ${panel('<b class="a">2.0 定向</b><div class="t">用长期画像猜「谁可能被说服」</div><div class="d">代价：依赖跨 App 追踪，ATT / PIPL 下越来越难</div>', 'dark')}
  ${panel('<b class="g">3.0 抵达</b><div class="t">理解「此刻正在发生什么」，在需要时出现</div><div class="d">前提：实时理解能力 + 不留存设计</div>', 'dark')}
</div>
${panel('<b class="c">核心区别：</b><span class="t">理解是为了此刻的抵达，而不是为了永久的监视。</span>')}
${panel('<b class="c">观察 — 记忆 — 理解：用高密度行为把高维兴趣空间填细</b><ul><li><b>观察</b>：端侧推理（对话原文不出设备）+ 公开世界结构化观察</li><li><b>记忆</b>：记「这类意图在何时何地更容易被满足」，落在群体与上下文，不建个人长期画像</li><li><b>理解</b>：会话轮次 / 任务深度 / 内容参与度，每次回流都是对高维兴趣空间的一次插值</li></ul>', 'dark')}`);

// 06 分品类兑现
add(`
<div class="hd"><span class="sec">02 · 核心价值主张</span><h2>同一主张，三种品族的三种兑现</h2><div class="hsub">「不再打扰」不是只对 AI 应用成立——游戏同样成立，而且游戏是最大的市场</div></div>
${panel('<span class="t">澄清：3.0「抵达」从来不是「不出广告」，而是「不在错误的时刻出现」。游戏里的激励视频恰恰是 3.0 的原生形态——</span><b class="a">用户主动选择看广告换奖励 = 被需要的时刻抵达。</b>', 'warn')}
<table><thead><tr><th>品族</th><th>主张如何兑现</th><th>对应机制（已上线）</th></tr></thead><tbody>
<tr><td><b>AI 应用 / 工具</b></td><td>不打扰：判定任务阶段，深度工作与卡住时不出广告</td><td>6 阶段判定 + 5 种 AI 原生形态 + UX_cost</td></tr>
<tr><td><b>游戏</b></td><td>用户主动选择 + 混合变现效率：激励视频由用户触发；二价不让你多付；LTV 代理告诉你该出多少</td><td>二价清算 · eCPM′ · LTV 规则代理 · 1:1.2 兑换</td></tr>
<tr><td><b>通用 / 品牌</b></td><td>透明可比 + 可验证：每一分钱花得明白</td><td>基准看板 · 二价回传 · 双端账本 · 增量实验</td></tr>
</tbody></table>
${panel('<b class="c">给游戏客户的两句话（路演直接念）</b><ul><li><b>广告主</b>：「我们不讲少打扰，我们讲每一分预算的回收可计算——二价不让你多付，LTV 代理告诉你该出多少价。」</li><li><b>媒体</b>：「激励视频由用户主动触发，留存不受伤；你的收益 1:1.2 变成自己的买量预算。」</li></ul>', 'dark')}`);

// 07 eCPM′
add(`
<div class="hd"><span class="sec">02 · 核心价值主张</span><h2>把「用户体验」写进定价公式——打扰用户会真的少赚钱</h2><div class="hsub">这不是道德口号，是排序公式里的一个减法项</div></div>
${panel('<div class="formula">eCPM′ = Bid × pCTR × pCVR × 1000 × Q × D × C − UX_cost</div>', 'dark')}
<table><thead><tr><th>因子</th><th>含义</th><th>状态</th></tr></thead><tbody>
<tr><td><b>Bid × pCTR × pCVR</b></td><td>CPM / CPC / oCPI / oCPA 统一折算（ESMM 双塔 v6）</td><td class="g">✅ 已上线</td></tr>
<tr><td><b>Q 质量度</b></td><td>素材质量、落地页体验、服务可信度</td><td class="g">✅ 已上线</td></tr>
<tr><td><b>UX_cost</b></td><td>频次 + 打扰度 + AI 交互打断成本，按垂类放大（AI 应用 ×1.3、金融 ×1.5）</td><td class="g">✅ 已上线</td></tr>
<tr><td><b>D 交付系数</b></td><td>pacing、成本达标概率、归因回传完整度</td><td class="a">🔄 需接 MMP</td></tr>
<tr><td><b>C 合规系数</b></td><td>GARM 品牌安全分层 + 授权状态</td><td class="a">🟡 授权待接入</td></tr>
<tr><td><b>AI 交互特征</b></td><td>进训练特征集（ranking 侧已接通）</td><td class="a">📋 接通清单第 1 项</td></tr>
</tbody></table>
${panel('<span class="t">含义：在 AppLink 上，打扰用户会真的少赚钱。行业少见的把「用户体验」从价值观变成激励机制。</span>')}`);

// 08 四个结构性变化
add(`
<div class="hd"><span class="sec">03 · 为什么是现在</span><h2>AI 带来的四个结构性变化（2026 正在发生，不是预测）</h2><div class="hsub">四件事同时发生 → 广告的竞争单位从「一条广告」变成「一次被理解的时刻」</div></div>
${[
  ['① 界面正在消失', 'ChatGPT 周活超 10 亿、Ads 进入 40+ 国家；Meta 发布 AI 助手 Muse 并整合进硬件', '没有页面就没有版位 → 广告必须长在对话流程里', '5 种 AI 原生形态为「无页面」设计', CY],
  ['② 决策代理化', 'Muse Image 进 Advantage+ 自动生成素材；900 万小微企业在用 AI 广告创作工具', 'agent 读结构化可比数据，不读口号 → 广告必须可被机器读取和比较', '二价清算 / 交付承诺 / 账本全部 API 可读', PUR],
  ['③ 创意成本趋零', '素材生成自动化让「说什么」不再稀缺', '稀缺的是「何时出现、以什么形态出现」', '阶段判定 + UX_cost：竞争单位变成时刻', AMB],
  ['④ 需求侧已在付费', 'ChatGPT Ads 不足 200 天年化收入运行率约 $10 亿，数万广告主', '但今天全部由平台自营（OpenAI / Meta / Google 墙内花园）', '第三方中立基础设施缺位 = AppLink 的缺口', GRN],
].map(c => `<div class="chg"><div class="ct"><b style="color:${c[4]}">${c[0]}</b>　<span class="d">${c[1]}</span></div><div class="cb"><b>含义：</b><span class="t">${c[2]}</span>　<b class="g">AppLink：</b><span class="g">${c[3]}</span></div></div>`).join('')}
<div class="note">引用纪律：[10][11] 转述自行业媒体对官方公告的报道，路演前须以 OpenAI / Meta 官方材料复核；它们证明「方向已发生」，不证明 AppLink 有收入。</div>`);

// 09 市场与聚焦
add(`
<div class="hd"><span class="sec">03 · 为什么是现在</span><h2>市场机会：先聚焦 AI 创作工具一个簇，不铺全品类</h2><div class="hsub">AppLovin 先只做游戏、做了近十年才扩电商——聚焦是常识，不是怯懦</div></div>
<div class="row3">
${[['TAM', '¥800B', '国内程序化广告市场'], ['SAM', '¥350B', '中长尾 + 中小广告主 + AI 应用'], ['SOM', '¥20–30B', '中国 + 东南亚，自下而上滩头']]
    .map(m => panel(`<b class="c big">${m[0]} · ${m[1]}</b><div class="d">${m[2]}</div>`, 'dark')).join('')}
</div>
${panel('<b class="g">第一批客户（90 天）：只做 AI 创作 / 文本工具一个簇</b><ul><li>需求侧：AI 创作 / 文本 70% ｜ AI 翻译 / 笔记 20% ｜ 其他工具 10%</li><li>供给侧：同一批客户（双角色：既是需求也是供给）</li></ul>')}
${panel('<b class="a">合规窗口（为什么旧定向走不下去）</b><div class="t">PIPL / GDPR / Apple ATT 与国内算法推荐、生成式 AI 管理规定持续收紧；依赖麦克风监听、应用列表扫描、跨 App 指纹的定向风险越来越高。「即时意图 + 经授权 + 不留存」成为下一代方向。</div>', 'warn')}`);

// 10 一个账户 = 三通
add(`
<div class="hd"><span class="sec">04 · 产品与客户准入</span><h2>一个账户 = 三通（身份 / 资金 / 数据）</h2><div class="hsub">传统平台把一家公司拆成两个客户：两套账号、资金出网、数据断裂</div></div>
<table><thead><tr><th></th><th>传统平台</th><th>AppLink 一个 entity_id 双角色</th></tr></thead><tbody>
<tr><td><b>身份通</b></td><td>两套账号、两套资质、两份合同</td><td>一个 entity_id，接入一次两边同时能用</td></tr>
<tr><td><b>资金通</b></td><td>收益只能提现，投广告要重新充值</td><td>变现收益 <b>1:1.2 兑换投放额度</b>（平台补贴 20%），钱不出网</td></tr>
<tr><td><b>数据通</b></td><td>转化数据不回流变现侧</td><td>投放转化实时回流，反哺自己的 eCPM′ 定价——越投广告，自己的流量越值钱</td></tr>
</tbody></table>
${panel('<b class="c">「三通」才是双角色的价值：</b><span class="t">单个「既能变现又能投放」只是功能；资金与数据在同一个闭环里互相喂养，才是抄不走的结构。</span>')}
${panel('<div class="d">竞品对照：要用同样能力，今天得同时接 聚合（MAX/TopOn）+ DSP + 归因（Adjust/AppsFlyer）+ 数据服务</div><b class="g">四套系统 · 四份合同 · 四个数据孤岛，而且互不通气。AppLink 是一个账户、一份合同、一套账本。</b>', 'dark')}`);

// 11 四个模块 = 四个杠杆
add(`
<div class="hd"><span class="sec">04 · 产品与客户准入</span><h2>四个模块不是四个产品，是同一套引擎上的四个杠杆</h2><div class="hsub">同一份身份、同一本账、同一份回流数据，被四个模块分别当成杠杆用</div></div>
<div class="grid2">
${[
  ['A · Launchpad 出海验证场', '获客杠杆', '新市场 / 新产品的第一批用户与真实数据', '¥2000 起，7 天出分市场报告', CY],
  ['B · 变现即获客（互推网络）', '留存杠杆', '用流量换用户、收益换额度，零现金起量', '三种关系：同主体额度 / 异主体互换 / 多 App 矩阵', GRN],
  ['C · eCPM′ 交付引擎', '效率杠杆', '同样的预算拿到更多量、更稳的成本', 'oCPI 超目标 20% 赔付（≥20 转化生效）', PUR],
  ['D · 合规意图 + 授权 OneID', '信任杠杆', '敢接广告、不怕投诉、过得了合规', '实时意图秒级过期，原文不出设备', AMB],
].map(m => panel(`<b style="color:${m[4]}">${m[0]}</b><span class="d">　·　${m[1]}</span><div class="t"><b>替你撬动：</b>${m[2]}</div><div class="d"><b>关键事实：</b>${m[3]}</div>`, 'dark')).join('')}
</div>
${panel('<span class="d">另有：情报 SaaS 三件套（引流钩子，非收入线）｜ 公平竞价承诺（关联方同一条拍卖、同一套 eCPM′，月报可审计）</span>')}`);

// 12 客户准入清单
add(`
<div class="hd"><span class="sec">04 · 产品与客户准入</span><h2>客户准入清单：我们现在能接什么单、不能接什么单</h2><div class="hsub">把边界讲清楚，冷启动才知道该挑谁——「随便拉个客户都能用」是误解</div></div>
<table><thead><tr><th>投放单型</th><th>状态</th><th>依赖与说明</th></tr></thead><tbody>
<tr><td><b>CPM 品牌曝光</b></td><td class="g">✅ 现在就能接</td><td>不依赖预估——唯一的「无模型依赖」单型</td></tr>
<tr><td><b>CPC</b></td><td class="g">✅ 现在就能接</td><td>CTR 塔（v6 AUC 0.7629），主力单型</td></tr>
<tr><td><b>oCPI（激活 / 注册）</b></td><td class="g">✅ 现在就能接</td><td>CVR 塔（AUC 0.6174）；累计 ≥20 转化才开赔付</td></tr>
<tr><td><b>游戏 oROAS / LTV</b></td><td class="a">🟡 能预估、不能赔付</td><td>规则版 LTV 代理已上线；赔付需 LTV 塔 + ≥20 转化</td></tr>
<tr><td><b>次留 / 付费等深度转化</b></td><td class="a">🔄 2026 Q4</td><td>0.x% 级稀疏目标，需更多真实样本</td></tr>
<tr><td><b>AI 应用场景专属优化</b></td><td class="a">🔄 2026 Q4</td><td>交互特征未进训练集；现并入通用 tools 类目（评分最低档）</td></tr>
<tr><td><b>电商 GMV 预测</b></td><td class="r">❌ 2027</td><td>缺价值预估与交易数据</td></tr>
</tbody></table>
${panel('<b class="c">规则：</b><span class="t">① 冷启动只接「现在能服务」的单；② 不能接的单 = 下一批客户的接入前提（每接一个客户，都用它的真实日志换模型能力）；③ 不为了签单承诺做不到的优化目标。</span><div class="d">一句话给客户：「现在进来，我们保证你的预算花得明白；要我们保证 ROAS / LTV，等你的第一份回流日志进来，90 天内给答案。」</div>', 'dark')}`);

// 13 品类×模型能力矩阵
add(`
<div class="hd"><span class="sec">04 · 产品与客户准入</span><h2>品类 × 模型能力矩阵：现在能服务谁，谁要等新塔</h2><div class="hsub">模型能力 → 能接什么单型 → 能找什么客户。当前不需再挂新塔，最该做的是接通</div></div>
<table><thead><tr><th>品类</th><th>主流单型</th><th>需要的能力</th><th>结论</th></tr></thead><tbody>
<tr><td><b>AI 创作 / 生产力工具</b></td><td>oCPI</td><td>pCTR + pCVR</td><td class="g">✅ 现在就能服务（第一优先）</td></tr>
<tr><td><b>中小工具 / 效率类</b></td><td>CPM / CPC</td><td>pCTR</td><td class="g">✅ 现在就能服务</td></tr>
<tr><td><b>游戏（休闲 / 益智）</b></td><td>oCPI</td><td>pCTR + pCVR</td><td class="g">✅ 可接；oROAS 要等塔</td></tr>
<tr><td><b>游戏（中重度）/ 订阅制 AI</b></td><td>oROAS</td><td>LTV 塔（同构）</td><td class="a">🟡 能预估、不能赔付</td></tr>
<tr><td><b>电商 / 本地生活</b></td><td>oCPA / GMV</td><td>价值预测 + 交易数据</td><td class="r">❌ 短期不接</td></tr>
<tr><td><b>金融 / 教育 / B2B</b></td><td>线索质量</td><td>长周期归因 30–90 天</td><td class="r">❌ 短期不接</td></tr>
</tbody></table>
${panel('<div class="t">与游戏同构、共用一个 LTV 塔的只有「订阅制 AI 应用」（都是长线回收问题）；电商 / 金融教育不是补塔能解决的。</div><b class="c">接通清单（比挂新塔更紧迫）：</b><ul><li>① AI 交互特征进训练集（9 个信号 ranking 侧已生效，模型离 Bayes 上限只差 0.2%，这是唯一有效提升路径）</li><li>② eCPM′ 从双跑切正赛（ECPM_PRIME_RANK=1）　③ 接 MMP 补 D 因子归因回传　④ LTV 塔（等第一批客户续费日志）</li></ul>', 'dark')}`);

// 14 模型
add(`
<div class="hd"><span class="sec">05 · 冷启动与增长</span><h2>一个底座 · 三个公开集分支 · 真实日志微调</h2><div class="hsub">公开集训分支与冷启动先验；上线必须用真实回流日志微调（provenance 守卫）</div></div>
<table><thead><tr><th>分支</th><th>数据集</th><th>规模（训练日志实测）</th><th>结果</th></tr></thead><tbody>
<tr><td><b>A · CTR 塔</b></td><td>Criteo</td><td>训练 3,667 万 + 留出 917 万行，41.6M 参数</td><td>留出 AUC(CTR) 0.6258（早停）</td></tr>
<tr><td><b>B · CVR 塔</b></td><td>阿里妈妈</td><td>478,138 行，5.6M 参数，先验 p(cvr)=1.89%</td><td>留出 AUC(CVR) 0.5992（早停）</td></tr>
<tr><td><b>C · 双标签同源</b></td><td>腾讯社交广告</td><td>4 稀疏 + 3 稠密，无出价维度</td><td>click + conversion 同源</td></tr>
</tbody></table>
<div class="row2">
  ${panel('<b class="g">生产模型 v6（真实回流日志）</b><ul><li>AUC(CTR) <b>0.7629</b></li><li>AUC(CVR) <b>0.6174</b></li><li>ECE 0.0196 → 0.0197（Platt 校准）</li><li>LogLoss 0.5766 vs 基线 0.6882</li><li>Top10% lift <b>1.85×</b></li><li>5 项 CI 门禁全过</li></ul>', 'dark')}
  ${panel('<b class="c">离理论上限还有多远</b><ul><li>AUC(CTR) 0.7629 / 上限 0.7641 → 达成率 <b>99.8%</b></li><li>AUC(CVR) 0.6174 / 上限 0.6354 → 达成率 <b>97.2%</b></li></ul><div class="hl2">结论：现有特征已基本学尽，换数据集 / 加轮数都无效——唯一路径是新增有效特征（AI 交互特征）或更多样本。</div>', 'dark')}
</div>`);

// 15 冷启动三步走
add(`
<div class="hd"><span class="sec">05 · 冷启动与增长</span><h2>冷启动三步走：先跑通真实闭环，再接外部供需</h2><div class="hsub">不采买流量，也不假设自有游戏——第一批客户自己就是供给方与需求方</div></div>
${[
  ['1', '双角色开发者跑通真实闭环', '1–2 个月', '接入 6–10 家同一簇的双角色开发者（AI 创作 / 文本工具）：既是媒体也是广告主。零现金先转起来：簇内互补互换 + 收益 1:1.2 兑换额度。再拿 1–2 家真金白银跑通 竞价→扣费→归因→结算→对账。', CY],
  ['2', '接外部供给与需求', '3–4 个月', '供给侧：聚合自定义 Network 适配器接入外部应用（MAX / AdMob / LevelPlay；TopOn / TradPlus）。需求侧：接入外部 DSP / ADX。目标 eCPM +20–30%，自有流量占比 ≤20%。', PUR],
  ['3', '规模化', '5–6 个月', '销售拓展 + 开发者拓展 + 垂直聚焦（AI 创作 → 翻译 → 笔记 → 图像，不铺全品类）。目标：月消耗迈向 ¥1,000 万，毛利为正。', GRN],
].map(st => `<div class="step"><span class="sn" style="color:${st[4]}">${st[0]}</span><div><b>${st[1]}</b><span class="d">　${st[2]}</span><div class="d">${st[3]}</div></div></div>`).join('')}
${panel('<span class="a">为什么这个顺序：先闭环后规模（否则每个数字都不可信）｜先交换后采买（零现金制造真实流量与样本）｜先一个簇后全品类（K_MIN 与互补边只存在于簇内）</span>', 'warn')}`);

// 16 交换流量逻辑
add(`
<div class="hd"><span class="sec">05 · 冷启动与增长</span><h2>交换流量的逻辑：三种关系必须分开讲</h2><div class="hsub">「关联」和「交换」混为一谈，是冷启动能不能讲通的分水岭</div></div>
<table><thead><tr><th>关系</th><th>怎么判定（代码实测）</th><th>要不要交换流量</th></tr></thead><tbody>
<tr><td><b>① 同主体双角色</b></td><td>弱信号加权 ≥4（邮箱同域 3 / 落地页域名 3 / 词根 2）；公共邮箱与保留域名不算证据</td><td><b>不需要交换</b>——自己给自己，零摩擦</td></tr>
<tr><td><b>② 异主体互补</b></td><td>互补命中 +0.45、同类竞争 −0.35、规模相近 +0.2、同地域 +0.1、质量 +0.1</td><td><b>这才是「交换」</b>：等值计价、双向建计划、按已投估值清算补差</td></tr>
<tr><td><b>③ 同开发者多 App</b></td><td>同一开发者体系内授权打通</td><td>可交换，信任成本最低</td></tr>
</tbody></table>
${panel('<b class="a">直接回答「交换是不是也得是关联企业」：恰恰相反。</b><span class="t">「关联」服务额度通道（自己的收益变自己的预算）；「交换」要求对象不是同一主体、也不是同类竞争，而是场景相连的不同公司——安防 App ↔ 消防 App。</span>', 'warn')}
<div class="row2">
  ${panel('<b class="c">行业关联网络效应</b><div class="t">边数 ∝ N·k（线性），可达路径 ∝ N²（平方）。AI 应用天然成图：写作↔翻译↔语法↔笔记，一个接入即带来 4 条边。</div>', 'dark')}
  ${panel('<b class="a">诚实现状（走查实测）</b><div class="t">双角色主体 2 ｜ 已见媒体 12 家 ｜ 互推 27 组 / ¥54,000。边太少，网络效应尚未显现——第一笔钱就是要把一个簇填到 K_MIN 以上。</div>', 'dark')}
</div>`);

// 17 第一批客户画像
add(`
<div class="hd"><span class="sec">05 · 冷启动与增长</span><h2>第一批闭环客户：具体到细分场景</h2><div class="hsub">五条硬筛选条件全部满足才进第一批；目标 = 安装 / 激活（oCPI 现在就能服务）</div></div>
<table><thead><tr><th>优先级</th><th>细分场景</th><th>为什么是它</th></tr></thead><tbody>
<tr><td><b class="g">P0 主簇</b></td><td>AI 写作 / 文本（简历求职信、商务邮件、营销文案、长文）</td><td>任务链最长、信号维度最全（轮次 + 深度 + 编辑率 + 重试 + 导出）；「生成中」天然适配赞助提示位；互补边最多</td></tr>
<tr><td><b class="c">P1 同簇</b></td><td>AI 翻译 / 本地化</td><td>任务完成后立刻出现「下一步」需求，与写作互补性最强</td></tr>
<tr><td><b class="c">P1 同簇</b></td><td>AI 笔记 / 知识管理</td><td>「导出 / 协作 / 存储」是写作的自然下游，变现与互推双向成立</td></tr>
<tr><td><b>P2 扩展</b></td><td>AI 图像 / 设计工具</td><td>模态 = image，走结果页内嵌；信号维度少一档，故排后</td></tr>
<tr><td><b class="r">明确不做</b></td><td>游戏、电商、金融、教育、大厂</td><td>要么要新塔、要么没有对应数据、要么议价权不对等</td></tr>
</tbody></table>
<div class="row2">
  ${panel('<b class="g">90 天四条验收条件</b><ul><li>① ≥1 家真钱跑通全链路</li><li>② 簇内 ≥3 组互补互换成交（零现金）</li><li>③ 回流日志 ≥5 万条带交互特征样本</li><li>④ 簇内节点达 K_MIN（≥50）并出首份基准月报</li></ul>', 'dark')}
  ${panel('<b class="c">BD 路径（SDK 情报还没到当主路径的程度）</b><div class="t">SDK 情报降级为调研工具（判断有没有自有流量、值不值得进第一批）；主路径改为开发者社区 + 出海工具链 + 品类垂直社群 + 老客户介绍。</div>', 'dark')}
</div>`);

// 18 AppLovin 对标 + 机会主义
add(`
<div class="hd"><span class="sec">06 · 竞争与护城河</span><h2>对标 AppLovin：同一条路径，轻资产版本</h2><div class="hsub">2026-06 Axon 已向全球电商广告主开放自助——但每个巨头动作都留下缺口</div></div>
<table><thead><tr><th>阶段</th><th>AppLovin 做法</th><th>本质</th><th>AppLink 的轻资产版</th></tr></thead><tbody>
<tr><td><b>冷启动供给</b></td><td>收购游戏工作室</td><td>用钱买第一方数据</td><td>双角色开发者自供给（不假设自有游戏）</td></tr>
<tr><td><b>全量竞价数据</b></td><td>MAX 聚合</td><td>站交易中间看全量出价</td><td>SSP + 多 DSP 并发 + 二价清算</td></tr>
<tr><td><b>模型闭环</b></td><td>AXON</td><td>数据→预估→出价→回流</td><td>9 层闭环 + ESMM + 校准，可审计</td></tr>
<tr><td><b>归因可信</b></td><td>收购 Adjust</td><td>自掌度量</td><td>对接 AppsFlyer / Adjust + holdout 增量双验</td></tr>
<tr><td><b>需求获取</b></td><td>销售 + 自助</td><td>等广告主来</td><td>意图引擎主动发现需求</td></tr>
</tbody></table>
${panel('<b class="g">机会主义读法：它的每一次扩张都在替我们教育市场、留下客户、制造不信任</b><ul><li>① 把中小电商教育成「自助投放」用户 → 这批用户同时是媒体 → 双角色网络整批接走（它结构上接不了：两套体系 + 自有池优先）</li><li>② 越往电商走，越证明「垂直场景深度」比「全行业覆盖」值钱 → 我们在 AI 应用的阶段深度它没有</li><li>③ 卖游戏工作室、收购 Adjust → 中立性缺口出现：广告主需要不跟它抢生意的第三方做基准与归因</li></ul><div class="hl2">结论：站在缺口里，而不是撞墙。</div>', 'dark')}`);

// 19 国内不能照搬
add(`
<div class="hd"><span class="sec">06 · 竞争与护城河</span><h2>国内不能照搬 AppLovin：三根支柱逐条不成立</h2><div class="hsub">大厂垄断公开流量市场，但不垄断中小开发者关系、簇内互换与中立基准</div></div>
<table><thead><tr><th>AppLovin 支柱</th><th>国内现实</th><th>结论</th></tr></thead><tbody>
<tr><td><b>自有游戏工作室</b></td><td>我们没有也不假设自有游戏资产</td><td>这根支柱不用——改用双角色开发者第一方日志</td></tr>
<tr><td><b>MAX 聚合（供给侧）</b></td><td>供给侧被大厂聚合把持（TopOn / TradPlus / GroMore / 芒果）</td><td>正面抢胜率低，只做适配器共存</td></tr>
<tr><td><b>AXON（模型）</b></td><td>国内有字节、腾讯、阿里的成熟引擎</td><td>拼通用模型毫无胜算</td></tr>
</tbody></table>
${panel('<b class="g">可走通的变体：</b><span class="t">不碰公开流量市场，先做「行业簇内双边网络 + 中立服务（基准 / 归因 / 增量）」——簇内闭环对巨头的结构性不敏感；等簇内密度起来，再逐步接外部供给。</span>')}
${panel('<b class="c">对比矩阵（节选）</b><ul><li>起投门槛：巨头门槛低学习期长 ｜ AppLovin 偏游戏中大预算 ｜ <b>AppLink ¥2,000 起、7 天出报告</b></li><li>效果证明：巨头与 AppLovin 均为单方报表 ｜ <b>AppLink 增量测试 + 双端账本</b></li><li>打扰成本内化：巨头无 ｜ AppLovin 无 ｜ <b>AppLink UX_cost 进 eCPM′ 排序</b></li></ul>', 'dark')}`);

// 20 商业模式
add(`
<div class="hd"><span class="sec">07 · 商业模式与融资</span><h2>商业模式：交易抽成为主，净额法确认</h2><div class="hsub">唯一规模化收入线是交易抽成；情报与验证包是获客钩子，不是收入</div></div>
<div class="row2">
  ${panel('<b class="g">收入线（唯一规模化）</b><ul><li>交易抽成 20–30%（媒体分成 70–80%）</li><li>净额法（代理）确认 = 消耗 × 抽成</li><li>二价清算 · 广告主预付实时扣费 · 媒体月结</li><li>S2S HMAC 签收回执为结算唯一权威</li></ul>', 'dark')}
  ${panel('<b>获客产品（非收入）</b><ul><li>情报 SaaS 三件套：KPI 是注册与激活数</li><li>验证包 ¥2,000 起（含投放额度）</li><li>20% 兑换补贴记 SUBSIDY，计入 CAC，不确认为收入</li></ul>')}
</div>
<table><thead><tr><th>单位经济（驱动模型，基准情景）</th><th>2027</th><th>2028</th><th>2029</th></tr></thead><tbody>
<tr><td><b>年底月消耗</b></td><td>¥1,000 万</td><td>¥2,500 万</td><td>¥6,000 万</td></tr>
<tr><td><b>交易收入（抽成 25%）</b></td><td>¥1,350 万</td><td>¥6,048 万</td><td>¥1.55 亿</td></tr>
<tr><td><b>净利</b></td><td class="g">+¥474 万</td><td class="g">+¥3,060 万</td><td class="g">+¥1.02 亿</td></tr>
</tbody></table>
<div class="note">驱动模型：年 GMV = 年内平均月活投放账户 × 户均月消耗 × 12。敏感性：若 2027 月消耗仅 ¥500 万，全年净亏约 ¥195 万，里程碑顺延但资金仍覆盖 18 个月。</div>`);

// 21 融资
add(`
<div class="hd"><span class="sec">07 · 商业模式与融资</span><h2>天使轮融资：¥1,500 万 / 18 个月</h2><div class="hsub">资金用途与里程碑逐项对齐；第一批仅 6–10 家 AI 创作工具客户起步</div></div>
<div class="row4">
${[['研发', '45%', '¥675 万'], ['流量与补贴', '25%', '¥375 万'], ['增长与运营', '20%', '¥300 万'], ['合规与储备', '10%', '¥150 万']]
    .map(u => panel(`<div class="d">${u[0]}</div><b class="c big">${u[1]}</b><div class="t">${u[2]}</div>`, 'dark')).join('')}
</div>
<div class="row2">
  ${panel('<b class="g">里程碑（18 个月）</b><ul><li>500 家双角色账户</li><li>月消耗 ¥1,000 万</li><li>验证包转化 ≥ 30%</li><li>毛利为正，单位经济跑通</li></ul>', 'dark')}
  ${panel('<b class="a">止损线（写进 BP）</b><ul><li>3 个月内拿不到 1 个真实付费广告主 → 转技术授权 / 白牌输出，不续烧</li><li>连续 2 季度毛利 &lt; 15% → 暂停额度补贴、上调抽成</li></ul>', 'warn')}
</div>
${panel('<b class="c">团队（≤5 人）</b><div class="t">李欢在岗（唯一全职）｜ CTO、增长招募中 ｜ 合规顾问外部化。这是当前最大的执行风险，已单列 R6：6 个月内招不到 CTO → 改外包 + 顾问制。</div>')}`);

// 22 尾页
add(`
<div class="end">
  <div class="h1">广告不再强行插入，</div>
  <div class="h1">而是在被需要的时刻抵达。</div>
  <div class="sub">AppLink · 下一代广告基础设施 · AI 驱动的程序化广告平台</div>
  <div class="sub2">2026.10 · dellai.xyz</div>
  ${panel('<b class="a">数字纪律：</b><span class="t">凡「已上线」可当场验证；凡「预测」标注状态与时间点；不拿未发生的数字换估值。</span>', 'warn')}
</div>`);

const css = `
*{box-sizing:border-box;margin:0;padding:0}
body{background:#0B1020;font-family:"Microsoft YaHei","PingFang SC",sans-serif;color:${TXT};-webkit-print-color-adjust:exact;print-color-adjust:exact}
@page{size:1280px 720px;margin:0}
.slide{width:1280px;height:720px;padding:34px 46px;page-break-after:always;position:relative;overflow:hidden;background:#0B1020}
.slide:last-child{page-break-after:auto}
.pn{position:absolute;right:46px;bottom:20px;font-size:11px;color:${MUT}}
.sc{position:absolute;left:46px;bottom:20px;font-size:11px;color:${MUT}}
.hd{margin-bottom:16px}
.hd h2{font-size:27px;color:${CY};font-weight:700;margin:4px 0 4px}
.sec{font-size:12px;color:${MUT};letter-spacing:2px}
.hsub{font-size:13px;color:${MUT};margin-bottom:6px}
.panel{background:${PANEL};border:1px solid ${LINE};border-radius:8px;padding:12px 14px;margin-bottom:10px}
.panel.dark{background:${DARK}}
.panel.warn{background:${WARN}}
.panel b{font-size:13px}
.row2{display:flex;gap:12px}.row2>*{flex:1}
.row3{display:flex;gap:12px}.row3>*{flex:1}
.row4{display:flex;gap:10px}.row4>*{flex:1}
.grid2{display:grid;grid-template-columns:1fr 1fr;gap:12px}
table{width:100%;border-collapse:collapse;margin-bottom:10px;font-size:12.5px}
th{background:${DARK};color:${CY};font-size:12px;text-align:left;padding:7px 9px;border:1px solid ${LINE}}
td{padding:7px 9px;border:1px solid ${LINE};background:${PANEL};vertical-align:middle;line-height:1.45}
ul{list-style:none;margin-top:5px}
li{font-size:12px;line-height:1.62;padding-left:12px;position:relative}
li:before{content:"·";position:absolute;left:0;color:${CY}}
.d{color:${MUT};font-size:11.5px;line-height:1.55}
.t{font-size:12px;line-height:1.6}
.c{color:${CY}}.g{color:${GRN}}.a{color:${AMB}}.r{color:${RED}}
.big{font-size:19px}
.hl{display:flex;gap:12px;background:${DARK};border:1px solid ${LINE};border-left:4px solid ${GRN};border-radius:6px;padding:10px 14px;margin-bottom:9px;align-items:flex-start}
.hl .n{font-size:22px;color:${CY};font-weight:700;min-width:20px}
.hl b{font-size:14px}.hl .d{font-size:11.5px;margin-top:2px}
.chg{background:${PANEL};border:1px solid ${LINE};border-left:4px solid ${CY};border-radius:6px;padding:9px 14px;margin-bottom:8px}
.chg .ct{font-size:12px}.chg .cb{font-size:11.5px;margin-top:4px;line-height:1.5}
.note{font-size:10.5px;color:${MUT};margin-top:6px}
.step{display:flex;gap:14px;background:${DARK};border:1px solid ${LINE};border-radius:6px;padding:10px 14px;margin-bottom:9px;border-left:4px solid ${CY}}
.step .sn{font-size:26px;font-weight:700;min-width:26px}
.step b{font-size:14px}.step .d{font-size:11.5px;margin-top:3px;line-height:1.5}
.tocrow{display:flex;align-items:center;gap:14px;background:${PANEL};border:1px solid ${LINE};border-radius:6px;padding:11px 16px;margin-bottom:9px}
.tocrow.alt{background:${DARK}}
.tocrow .c{font-size:16px;font-weight:700;min-width:26px}
.tocrow b{font-size:14px}.tocrow .d{font-size:11.5px;margin-left:auto}
.cover{padding-top:78px}
.logo{font-size:52px;color:${CY};font-weight:700}
.cover .h1{font-size:30px;margin-top:14px}
.cover .sub{font-size:16px;color:${MUT};margin-top:12px}
.cover .foot{font-size:12.5px;color:${MUT};margin-top:26px}
.cover .row3{margin-top:30px}
.cover .panel{min-height:86px}
.cover .panel .g{font-size:15px}
.cover .warn{margin-top:16px}
.end{padding-top:130px}
.end .h1{font-size:34px;color:${CY};font-weight:700;line-height:1.4}
.end .sub{font-size:16px;color:${MUT};margin-top:26px}
.end .sub2{font-size:14px;color:${MUT};margin-top:8px}
.end .warn{margin-top:34px}
.formula{font-family:Consolas,monospace;font-size:19px;color:${CY};font-weight:700;text-align:center;padding:6px 0}
.hl2{font-size:12px;color:${AMB};margin-top:8px;line-height:1.55}
`;

const html = `<!DOCTYPE html><html lang="zh-CN"><head><meta charset="utf-8"><title>AppLink — 下一代广告基础设施（商业计划书）</title><style>${css}</style></head><body>
${slides.map((b, i) => `<section class="slide">${b}<div class="sc">${i === 0 ? '' : (i <= 7 ? (i <= 3 ? '01 · 执行摘要' : i <= 6 ? '02 · 核心价值主张' : '03 · 为什么是现在') : i <= 13 ? (i <= 10 ? '04 · 产品与客户准入' : '05 · 冷启动与增长') : i <= 19 ? (i <= 18 ? '06 · 竞争与护城河' : '07 · 商业模式与融资') : '')}</div><div class="pn">${i + 1} / ${slides.length}</div></section>`).join('\n')}
</body></html>`;

const out = process.argv[2] || 'bp_deck.html';
fs.writeFileSync(out, html, 'utf8');
console.log('生成成功: ' + out + '（' + slides.length + ' 页）');
