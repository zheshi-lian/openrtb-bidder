// 生成优化版 BP docx (顶级分析师视角重写)
const fs = require('fs');

const PAGE_W = 9026; // A4 内容区宽度(twips)
const MARGIN = 1440;

function esc(s) {
  return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}
// 行内 **加粗**
function rich(text) {
  const parts = String(text).split(/\*\*(.+?)\*\*/g);
  return parts.map((p, i) => (i % 2 === 1 ? `<w:r><w:rPr><w:b/></w:rPr><w:t xml:space="preserve">${esc(p)}</w:t></w:r>` : `<w:r><w:t xml:space="preserve">${esc(p)}</w:t></w:r>`)).join('');
}

function para(runsXml, opt = {}) {
  const align = opt.align ? `<w:jc w:val="${opt.align}"/>` : '';
  const before = opt.before != null ? `<w:spacing w:before="${opt.before}" w:after="${opt.after != null ? opt.after : 80}"/>` : `<w:spacing w:after="${opt.after != null ? opt.after : 80}"/>`;
  const ind = opt.ind ? `<w:ind w:left="${opt.ind}"/>` : '';
  const shade = opt.shade ? `<w:shd w:val="clear" w:color="auto" w:fill="${opt.shade}"/>` : '';
  const border = opt.border ? `<w:pBdr><w:bottom w:val="single" w:sz="6" w:space="2" w:color="999999"/></w:pBdr>` : '';
  return `<w:p><w:pPr>${align}${before}${ind}${shade}${border}</w:pPr>${runsXml}</w:p>`;
}

// 标题/段落便捷函数
function title(t) { return para(`<w:r><w:rPr><w:b/><w:color w:val="1F3864"/><w:sz w:val="48"/></w:rPr><w:t xml:space="preserve">${esc(t)}</w:t></w:r>`, { align: 'center', after: 60 }); }
function subtitle(t, c = '2E74B5') { return para(`<w:r><w:rPr><w:color w:val="${c}"/><w:sz w:val="28"/></w:rPr><w:t xml:space="preserve">${esc(t)}</w:t></w:r>`, { align: 'center', after: 40 }); }
function h1(t) { return para(`<w:r><w:rPr><w:b/><w:color w:val="1F3864"/><w:sz w:val="30"/></w:rPr><w:t xml:space="preserve">${esc(t)}</w:t></w:r>`, { before: 240, after: 120, border: true }); }
function h2(t) { return para(`<w:r><w:rPr><w:b/><w:color w:val="2E74B5"/><w:sz w:val="24"/></w:rPr><w:t xml:space="preserve">${esc(t)}</w:t></w:r>`, { before: 160, after: 80 }); }
function h3(t) { return para(`<w:r><w:rPr><w:b/><w:sz w:val="22"/></w:rPr><w:t xml:space="preserve">${esc(t)}</w:t></w:r>`, { before: 120, after: 60 }); }
function p(t, opt) { return para(rich(t), Object.assign({ after: 100 }, opt || {})); }
function bullet(t) { return para(rich(t), { ind: 360, after: 40 }); }
function note(t) { return para(`<w:r><w:rPr><w:color w:val="7F6000"/><w:sz w:val="19"/></w:rPr><w:t xml:space="preserve">${esc('📌 ' + t)}</w:t></w:r>`, { before: 120, after: 120, shade: 'FFF2CC', ind: 120 }); }

function cell(text, opt = {}) {
  const w = opt.w;
  const shade = opt.head ? '<w:shd w:val="clear" w:color="auto" w:fill="1F3864"/>' : (opt.shade || '');
  const rpr = opt.head ? '<w:rPr><w:b/><w:color w:val="FFFFFF"/><w:sz w:val="18"/></w:rPr>' : '<w:rPr><w:sz w:val="18"/></w:rPr>';
  return `<w:tc><w:tcPr><w:tcW w:w="${w}" w:type="dxa"/>${shade}<w:vAlign w:val="center"/></w:tcPr><w:p><w:pPr><w:spacing w:after="20"/></w:pPr><w:r>${rpr}<w:t xml:space="preserve">${esc(text)}</w:t></w:r></w:p></w:tc>`;
}
function table(head, rows, colW) {
  const n = head.length;
  const total = colW ? colW.reduce((a, b) => a + b, 0) : PAGE_W;
  const widths = colW || head.map(() => Math.floor(PAGE_W / n));
  const grid = widths.map(w => `<w:gridCol w:w="${w}"/>`).join('');
  const borders = `<w:tblBorders><w:top w:val="single" w:sz="4" w:color="BFBFBF"/><w:left w:val="single" w:sz="4" w:color="BFBFBF"/><w:bottom w:val="single" w:sz="4" w:color="BFBFBF"/><w:right w:val="single" w:sz="4" w:color="BFBFBF"/><w:insideH w:val="single" w:sz="4" w:color="BFBFBF"/><w:insideV w:val="single" w:sz="4" w:color="BFBFBF"/></w:tblBorders>`;
  const headRow = `<w:tr><w:tcPr/>${head.map((h, i) => cell(h, { w: widths[i], head: true })).join('')}</w:tr>`;
  const bodyRows = rows.map(r => `<w:tr>${r.map((c, i) => cell(c, { w: widths[i] })).join('')}</w:tr>`).join('');
  return `<w:tbl><w:tblPr><w:tblW w:w="${total}" w:type="dxa"/>${borders}<w:tblLook w:val="04A0"/></w:tblPr><w:tblGrid>${grid}</w:tblGrid>${headRow}${bodyRows}</w:tbl>`;
}
function spacer() { return para('', { after: 60 }); }

// ============ 正文内容 ============
const B = [];
B.push(title('AppLink'));
B.push(subtitle('AI 应用与出海游戏的「变现即获客」引擎'));
B.push(subtitle('对标 AppLovin 的轻资产闭环 · 天使轮路演版（优化版）', '595959'));
B.push(para(`<w:r><w:rPr><w:sz w:val="18"/><w:color w:val="595959"/></w:rPr><w:t xml:space="preserve">商业计划书 · 优化版 v1.0 · 2026-10-13 ｜ 种子轮 ¥1500 万（建议值，待确认）｜ dellai.xyz</w:t></w:r>`, { align: 'center', after: 120 }));
B.push(note('本文档由创始团队在原始 v3.1 基础上，按文末独立审核意见、并以「顶级分析师」视角重写优化：定位修正为「自有游戏打底 + AI 应用做增量」、商业化收敛为 2 条收入线（¥299 验证包本轮不发售，改为 ¥2000 起）、LLM 明确不进入竞价热路径、删除虚高估值推导、新增「投资人 9 问（坦诚版）」与「公平竞价承诺页」。所有「待确认 / 待补」项均如实标注，不编造数据。'));

// 1
B.push(h1('1. 一页纸：我们是谁、对标谁、凭什么赢'));
B.push(p('**一句话**——AppLovin 用「自有游戏 + 变现中介 + AXON 模型」的闭环，把一家广告公司做成 2025 年营收 54.8 亿美元、净利率 61% 的公司 [5]。AppLink 把同一套闭环搬到「出海游戏 + AI 应用」赛道，并以自有游戏发行业务作为闭环起点（规模待确认），用「双角色开发者网络」替代 AppLovin 的重资产收购，轻资产完成冷启动。'));
B.push(h3('五个投资亮点（每条附可当场验证的证据）'));
B.push(bullet('**对标已被验证的最赚钱模式**：AppLovin 证明了「谁掌握供给侧第一方数据 + 闭环模型，谁就拿走效果广告的超额利润」[5][6]。AppLink 不发明新模式，只换赛道：从手游换到增长最快的出海游戏与 AI 应用。'));
B.push(bullet('**冷启动不靠烧钱等量，靠结构**：每个接入的 AI 应用同时是媒体和广告主，网络 1 个用户 = 1 份供给 + 1 份需求；外部交易所采买保底 + 意图引擎主动找需求，第一天就有数据可学。'));
B.push(bullet('**引擎已经跑通，不是 PPT**：OpenRTB 2.6 竞价、二价清算、eCPM\' 排序、9 层数据闭环全部以代码模块存在，官网可当场发起真实竞价 [2]。'));
B.push(bullet('**可证明的效果，而不是平台单方报表**：内置 holdout / ghost ads / geo-lift 增量测试 + S2S HMAC 双端账本，新平台最缺的「信任」被产品化。'));
B.push(bullet('**一个可以收钱的入口产品**：重新定价的出海验证包（¥2000 起，含投放额度；早期内测 ¥299 价本轮不对外发售），7 天交付分市场 CPI / 留存 / 卖点结论——早期没有规模流量也能产生收入和数据。'));
B.push(h3('关键数字（路演时请替换为真实数据）'));
B.push(table(
  ['指标', '当前值', '说明'],
  [
    ['竞价 p99 延迟', '≤ 50ms（SLA）', '官网公开口径 [2]（注：压测峰值曾超 SLA，详见投资人 9 问 Q8）'],
    ['已接入媒体 / DSP 数', '【待填】', '路演前必须给出真实数字'],
    ['日竞价请求量 / 日消耗', '【待填】', '哪怕很小，也比没有强'],
    ['内测验证包用户 / 付费数', '【待填】', '冷启动有效性的第一证据'],
    ['模型准入线', 'AUC ≥ 0.65，ECE ≤ 0.02', 'eval_harness CI 门禁'],
    ['本轮融资', '¥1500 万 / 18 个月', '建议值，待创始团队确认'],
  ]
));

// 2
B.push(h1('2. 为什么对标 AppLovin：它赢在哪里，我们复制什么'));
B.push(h2('1.5 平台现状真实走查（2026-10-13 · dellai.xyz）'));
B.push(p('在动笔前我们对线上平台做了一轮真实走查，结论：核心引擎已跑通、可被现场验证；但首页定位仍未领先打出「游戏 + AI 应用 / 自有游戏打底」，这是本轮必须修的口径（见 §9.2 与附录 B）。'));
B.push(h3('已真实跑通（路演可当场验证）'));
B.push(bullet('**二价清算（Second-Price）**：首页「看一次真实竞价」演示实时返回参拍方与出价、回传 `second_price_micros`，「报价≠成交、出价高≠花得多」。'));
B.push(bullet('**LLM 不进热路径**：官网原文「多特征 LR 打分 + 双塔 embedding 跑在热路径；LLM 只做慢速冷启动画像，不进竞价热路径（避免 p99 抖动）」——与本文硬约束一致。'));
B.push(bullet('**SDK 情报工具已上线**：首页「查任意 APP 用了哪些广告 SDK、授权了哪些平台」（输入 com.duolingo → 567 条授权关系 / 124 个平台），即 §6.2 媒体增长情报的落地形态。'));
B.push(bullet('多 DSP 并发询价、eCPM\' 排序、S2S HMAC 双端账本、6 种广告形态、GARM 品牌安全 + OMID 可见性、ESMM 三塔、意图引擎、30s 数据飞轮均在线。'));
B.push(bullet('**透明度资产已就位**：IAB 标准 ads.txt / app-ads.txt / sellers.json 与「健康检查」页均已提供——这是头部平台的行业标配，新平台少见，可作为信任背书当场展示。'));
B.push(h3('与 AppLovin 的差距（诚实标注）'));
B.push(bullet('AppLovin 护城河在**规模 + 闭环数据**且**不透明**（官方首页为品牌营销，AXON/MAX/Adjust 等能力需看财报与文档）；AppLink 的差异化应是「开放可验证 + 轻资产双角色 + 游戏/AI 应用垂直聚焦」。'));
B.push(bullet('首页定位仍是通用「程序化广告交易平台」，未领先打出「自有游戏打底 + AI 应用做增量」；公平竞价承诺页、验证包定价页尚未上线——列入 W1–W2 必改。'));
B.push(h3('2.1 AppLovin 的成功公式（五阶段对标，作为全文主线）'));
B.push(p('AppLovin 的护城河不是某个算法，而是一个闭环：自有供给拿到第一方数据 → 变现中介看到全量竞价数据 → AXON 模型越训越准 → 广告主 ROAS 更高 → 预算更多 → 再买更多供给。其官方时间线显示：2018 年开始收购游戏工作室「用第一方数据训练模型」，2020 年上线 AXON 1.0，2023 年 AXON 2.0 推动增长，2025 年出售游戏工作室、全面聚焦广告平台，随后推出自助投放并向所有广告主开放 [6]。'));
B.push(table(
  ['阶段', 'AppLovin 做法', '本质', 'AppLink 对应做法', '我们的改进'],
  [
    ['冷启动供给', '收购游戏工作室，获得自有流量与数据', '用钱买「第一方数据」', '自有游戏发行业务（待确认）+ 双角色网络：每个 AI 应用接入 SDK 即成为媒体', '轻资产，不需收购；供给随客户增长'],
    ['全量竞价数据', 'MAX 聚合变现中介', '站在交易中间看全量出价', 'SSP 聚合 + 多 DSP 并发询价 + 二价清算', 'OpenRTB 2.6 开放接入，DSP 自助注册'],
    ['模型闭环', 'AXON：预测谁会转化、值多少钱', '数据→预估→出价→回流', '9 层闭环：ESMM pCTR/pCVR/pLTV + 校准 + shading', '校准与准入门禁公开可审计'],
    ['归因可信', '收购 Adjust', '自己掌握度量', '对接 AppsFlyer/Adjust，同时提供 holdout 增量报告', '第三方 + 自有增量，双重可验'],
    ['需求获取', '销售 + 自助投放', '等广告主来', '意图引擎主动发现需求、自动生成计划草稿', '需求方不用等广告主来投'],
  ],
  [1500, 1700, 1300, 2400, 2126]
));
B.push(note('**平台真实走查确认（2026-10-13，dellai.xyz）**：平台内部拍卖为**二价（Second-Price）**——广告主按第二高价结算、媒体按二价清算，回传 `second_price_micros`，「报价≠成交、出价高≠花得多」。并发向全部已接入需求方（自有 DSP 保底 + 外部 DSP 增量）询价，取最高价胜出、按次高价清算。仅当从外部一价交易所（如部分 ADX）采买时启用 shading 控制成本，二者不矛盾。以上均可在首页「看一次真实竞价」演示当场验证。'));
B.push(h3('2.2 AI 带来的三个结构性变化（赛道成立的前提）'));
B.push(bullet('**变化① 供给爆发**：做出一个 App 的成本从数月降到数天，长尾 AI 应用数量激增，它们最缺的不是代码，而是「第一批用户和真实数据」。2024 年全球生成式 AI App 下载约 15 亿次，同比 +92% [1]。'));
B.push(bullet('**变化② 出海成为默认选项**：AI 应用天然多语言、海外付费意愿更高，但团队不了解各市场的 CPI、留存、付费率，需要低成本试错——这正是「验证场」这类标准产品的需求原点。'));
B.push(bullet('**变化③ 智算让「实时意图」成为可能**：推理成本持续下降，可以在请求发生的当下实时理解上下文意图并「用完即焚」，不再依赖长期存储的用户画像——这让**合规与效果可以兼得**，也是模块 D 的技术前提。'));
B.push(h3('2.3 合规窗口：旧的定向方式正在失效'));
B.push(p('PIPL、GDPR、Apple ATT 与国内算法推荐、生成式 AI 管理规定持续收紧。依赖麦克风监听、应用列表扫描、跨 App 指纹追踪的定向方式风险越来越高。「基于即时意图、经授权、不留存」的定向是下一代广告基础设施的方向，这是新平台的结构性机会。'));
B.push(h3('2.4 为什么从游戏起步、为什么扩到 AI 应用'));
B.push(bullet('**游戏是第一方数据的天然来源**：我们自带游戏发行业务作为闭环起点（规模待确认）；这是「用收购换数据」的轻量版，也是 AppLovin 对标成立的前提。'));
B.push(bullet('**巨头的缝隙**：AppLovin 的模型和销售体系长在手游上；巨量 / Google / Meta 门槛低但学习期长，小预算跑不出结论。1–20 人的 AI 应用团队两头不靠。'));
B.push(p('**路演金句**：AppLovin 花了数年、通过大规模收购游戏工作室拿到第一方数据；AppLink 自带游戏发行业务作为闭环起点（规模待确认），并让每一个 AI 应用开发者成为我们的「工作室」——他们自带流量，也自带预算。'));

// 3
B.push(h1('3. 核心优势与价值'));
B.push(h3('3.1 三方价值'));
B.push(table(
  ['对象', '痛点', 'AppLink 给的价值', '可衡量结果（目标）'],
  [
    ['AI 应用/游戏开发者（广告主侧）', '小预算跑不出数据；不知去哪国、卖哪个点', '出海验证包（¥2000 起），7 天出分市场 CPI/留存/卖点结论；增量测试证明「真的有用」', '注册到首投 ≤ 24h；验证包→持续投放 ≥ 30%'],
    ['AI 应用/游戏开发者（媒体侧）', '流量小、填充低、收益不稳', '自有 DSP 保底 + 外部 DSP 增量；收益可 1:1.2 兑换投放额度', '填充率 ≥ 85%；收益转额度 ≥ 25%'],
    ['外部 DSP / 品牌', '长尾 AI 流量难采买、质量不可验', 'OpenRTB 2.6 自助接入；GARM 品牌安全 + OMID 可见性', '无效流量拦截 ≥ 95%'],
    ['投资人', '广告平台冷启动死亡率高', '网络效应 + 闭环数据资产 + 验证包现金流，三条线同时成立', 'LTV/CAC ≥ 3；2027Q4 月消耗 ¥1000 万'],
  ],
  [1900, 2200, 3000, 1926]
));
B.push(h3('3.2 五大优势（每条都有证据）'));
B.push(table(
  ['优势', '为什么难复制', '当场可验证的证据'],
  [
    ['① 结构性冷启动：双角色网络', '每接入 1 个产品同时增加供需；巨头产品线分属不同部门，难以打通', '双角色账户（entity_id 关联）+ 收益转额度'],
    ['② 全链路数据闭环', '9 层闭环需采集、校准、出价、归因同时在线，单点工具做不到', '官网「数据飞轮」与 eval_harness 准入线 [2]'],
    ['③ 出价更省钱：一价 shading + 胜率模型', '外部交易所多为一价拍卖，不 shading 就会多付钱', 'bid/shading.js + bid/winrate.js；可展示 shading 前后成本对比'],
    ['④ 效果可证明：增量测试产品化', '新平台最缺信任；holdout/ghost ads/geo-lift 直接回答「没有你会怎样」', 'incrementality.js；每份验证报告附增量结论'],
    ['⑤ 合规优先 + LLM 不进热路径', '「只用当下意图、不留存」在 ATT/PIPL 下更可持续；且热路径确定性、低延迟', 'LLM 不进竞价热路径；意图秒级过期；红线清单'],
  ],
  [2500, 3300, 3226]
));

// 4
B.push(h1('4. 数据闭环：AppLink 增长引擎（我们的 AXON）'));
B.push(p('**设计原则**：轻模型跑热路径（毫秒级），LLM 只走慢路径（画像、意图、素材、报告），保证 p99 ≤ 50ms；每一次展示、点击、转化都回流成训练信号，模型越准 → ROI 越高 → 预算越多 → 数据越厚。'));
B.push(h3('9 层数据闭环'));
B.push(table(
  ['层级', '模块', '做什么', '对业务的价值'],
  [
    ['① 数据采集', 'identity_graph.js + brand_safety.js', '身份归一/概率设备图(仅反作弊与授权打通)、品牌安全分级', '频控、反作弊、同一开发者多产品打通'],
    ['② 特征工程', 'feature_store.js + PSI 漂移', '20+ 特征在线/离线共用；漂移告警', '消除训练/线上不一致'],
    ['③ 多目标预估', 'multi_objective.js + neural_bridge.js', 'pCTR/pCVR/pLTV(ESMM)；离线权重在线化', '买「会付费的用户」'],
    ['④ 概率校准', 'calibration.js', 'Platt/Isotonic，ECE 监控', '预估概率可直接当钱用'],
    ['⑤ 出价决策', 'bid/shading.js + bid/winrate.js', '一价 shading；清盘价→P(win)', '一价拍卖少付冤枉钱'],
    ['⑥ 行为回流', 'onClick/onConversion', '30s SGD 更新；校准每 30min refit', '小预算快速收敛'],
    ['⑦ 模型管理', 'registry.js + eval_harness.js + shadow_traffic.js', 'shadow→canary→active；AUC≥0.65,ECE≤0.02', '新模型不拿客户钱试错'],
    ['⑧ 归因', 'multi_touch.js + skan.js + incrementality.js', '6 种归因(含 Shapley)；SKAN4.0；holdout/ghost/geo', '证明真实增量'],
    ['⑨ 意图匹配', 'intent_agent_llm.js', '公开信息爬取→LLM 抽意图→命中上浮（慢路径）', '主动发现需求，解决需求侧冷启动'],
  ],
  [1100, 2700, 3100, 2126]
));
B.push(note('合规提示：① identity_graph 的「概率设备图」在 ATT/GDPR/PIPL 下属高敏感能力，对外表述为「仅用于反作弊、频控和同一开发者体系内的授权打通，不用于跨 App 定向」；② intent_agent_llm 爬取限于公开页面并遵守 robots，意图结果不写入长期画像；③ 「自动建 campaign」只生成计划草稿，须广告主确认并充值后才会花钱；④ 全部 LLM 推理均在慢路径，竞价热路径为确定性规则与轻模型，p99 ≤ 50ms。'));

// 5
B.push(h1('5. 冷启动：我们如何度过（核心）'));
B.push(p('广告平台的冷启动不是一个问题，而是需求、供给、模型、信任四个同时发生的问题。AppLink 对每一个都有对应的产品机制，而不是只靠补贴。'));
B.push(table(
  ['冷启动', '表现', 'AppLink 解法', '对应模块', '闸门'],
  [
    ['需求冷启动', '没有广告主，媒体没收益', '① 出海验证包（¥2000 起）：开发者为「数据和结论」付费，而非为流量付费（早期 ¥299 内测价本轮不发售）② 意图引擎主动发现正在找用户的 AI 应用，生成计划草稿+预估报告去触达', 'Launchpad、intent_agent_llm', '100 家付费验证用户'],
    ['供给冷启动', '没有流量，广告主跑不出量', '① 自有游戏发行业务作为第一方保底供给（规模待确认）② 外部交易所采买保底：一价 shading+胜率模型，7 天内必出数据③ 验证场用户默认接入 SDK，成为媒体；收益 1:1.2 兑换额度④ 自有 DSP 保底填充', 'bid/shading、双角色账户', '自有流量占展示 ≥ 20%'],
    ['模型冷启动', '没有历史数据，预估不准', '① neural_bridge 离线预训练+LLM 画像先验，第 0 天可用② 全局+个体模型融合，shading 内置探索③ 校准每 30min refit，ECE 门禁兜底④ shadow→canary→active', 'neural_bridge、calibration、registry', 'AUC≥0.65 且 ECE≤0.02'],
    ['信任冷启动', '新平台报表没人信', '① 每份验证报告附 holdout 增量结论② S2S HMAC 双端账本逐笔对账③ 对接 AppsFlyer/Adjust + SKAN', 'incrementality、skan、结算账本', '结算差异率 ≤ 1%'],
  ],
  [1300, 1900, 3300, 1600, 926]
));
B.push(h3('5.1 冷启动六步机制（策略逻辑）'));
B.push(p('冷启动不靠补贴等量，而靠六个环环相扣的机制——每一步都同时解决「钱、量、数据」中的一个：'));
B.push(table(
  ['步骤', '做法', '解决的问题'],
  [
    ['① 需求先行', '验证场以「付费买报告」形式售卖，开发者为数据付费而非为流量付费', '早期没有规模流量也能收钱'],
    ['② 外部流量保底', '验证场的投放通过 OpenRTB 采买外部交易所流量，保证 7 天内跑出数据', '自有流量不足'],
    ['③ 供给自带', '验证场用户默认接入 SDK，变现收益可兑换额度', '每个广告主同时变成媒体'],
    ['④ 互推网络', '同类目互补产品之间流量交换', '无现金也能获客'],
    ['⑤ 外部 DSP 增量', '网络流量达到规模后，开放给外部 DSP 竞价抬升 eCPM', '媒体收益提升'],
    ['⑥ 效果交付', '数据积累后提供 oCPA 与交付保障', '留住大预算广告主'],
  ],
  [1600, 4200, 3226]
));
B.push(note('供给扩张的行业标准做法：外部游戏/应用绝大多数通过聚合 SDK 变现，因此除直连 SDK 外，必须在 MAX / AdMob / LevelPlay / ironSource / TopOn 中作为**自定义 Network（bidding adapter）**接入，才能低成本规模化拿到外部供给——已列入 §9.2 的 W7–W10。这是广告行业的标准供给通道，不是可选项。'));
B.push(h3('5.2 冷启动三步走（时间表，约 6 个月闭环）'));
B.push(p('上述六步是「机制逻辑」，下表是「时间表」。不靠补贴等量，按「先跑通链路 → 再接外部 DSP → 最后规模化」的顺序推进，每一步都有可验证的产出与闸门：'));
B.push(table(
  ['步骤', '时间', '动作', '目标 / 产出'],
  [
    ['第 1 步 跑通链路', '1–2 个月', '① 自有 DSP 保底（已有）② 找 1–2 个真实广告主（小预算，验证结算）③ 找 1–2 个真实媒体（小流量，验证变现）', '产出案例研究：广告主 ROI + 媒体 eCPM；形成首份可对外佐证的数据'],
    ['第 2 步 外部 DSP 接入', '3–4 个月', '① 国内：找独立 DSP 或 ADX 合作② 出海：接入 Google AdX / Facebook Audience Network', '目标 eCPM 提升 20–30%；供给质量与填充显著改善'],
    ['第 3 步 规模化', '5–6 个月', '① 销售拓展（广告主）② 开发者拓展（媒体）③ 垂直行业聚焦（游戏 / 电商 / 工具）', '月消耗迈向 ¥1000 万；双角色网络形成正循环'],
  ],
  [1600, 1300, 3600, 2526]
));
B.push(p('**牵引力引擎**：上述每一步获客，都由 §6.6 的三类情报 SaaS 驱动——媒体增长情报帮开发者看清「竞品接了哪些网络」，广告主获客情报帮广告主看清「流量在哪、该出多少价」，跨端身份关联把同一家公司的投放与变现自动撮合。它们既是冷启动期的获客钩子，也是双角色网络效应的起点。'));
B.push(h3('5.3 冷启动数据账（假设口径，用于回答「钱够不够买到数据」）'));
B.push(p('以第一阶段外部采买预算 ¥60 万 为例（属于本轮「流量与补贴」预算 ¥375 万的一部分）：'));
B.push(table(
  ['环节', '假设', '结果'],
  [
    ['外部采买展示', '平均 CPM ¥15（东南亚/拉美为主）', '约 4000 万次展示'],
    ['点击', 'CTR 1.0%', '约 40 万次点击 → 足够训练 pCTR 塔'],
    ['安装/转化', '点击到安装 10%', '约 4 万次转化 → pCVR 塔达到可用样本量'],
    ['付费回传', '安装到付费 2–3%（经 MMP 回传）', '约 800–1200 个付费样本 → pLTV 先用 LLM 先验+品类基准，逐步替换'],
    ['shading 节省', '一价拍卖少付 10–20%（目标，需 A/B 验证）', '同样预算多买 10–20% 的数据'],
  ],
  [1800, 3600, 3626]
));
B.push(p('**结论**：不到 ¥100 万的外部采买，就能让三塔模型在首批 3–5 个市场跨过准入线；之后每个新接入的双角色开发者都在降低采买比例、提高毛利。以上为测算假设，需用内测真实数据替换。（注：美国样本成本更高，约 $95K 对应 2 万次展示级别，已在投资人 9 问 Q7 中说明。）'));

// 6
B.push(h1('6. 产品：一个账户 × 四个模块'));
B.push(table(
  ['模块', '给谁', '核心功能', '状态'],
  [
    ['A. Launchpad 出海验证场', '刚做出产品的 AI 应用/游戏团队', '填 App 链接→AI 生成多语言素材→推荐 3–5 个市场→7 天出报告（CTR/CPI/次留/付费/卖点 A/B/增量）', 'W3–W6 交付 v1'],
    ['B. 变现即获客', '双角色开发者', '同一账户变现+投放；收益 1:1.2 兑换额度；同类目互补产品流量交换', 'SDK v1 开发中'],
    ['C. eCPM\' 交付引擎', '所有广告主', 'eCPM\'=Bid×pCTR×pCVR×1000×Q×D×C−UX_cost；oCPI/oCPA；超出目标成本 20% 以上部分赔付额度', '排序 ✅ / 交付系数 D 🔄'],
    ['D. 合规意图 + 授权 OneID', '广告主、媒体、监管', '请求时实时推理意图，秒级过期；授权登录 ID+一方 ID；跨主体只在净室聚合', '意图匹配已有 / OneID 📋'],
  ],
  [1900, 2000, 3200, 1926]
));
B.push(h3('6.1 模块 A：AI 应用出海 MVP 验证场（Launchpad）'));
B.push(bullet('**目标客户**：刚做出产品、想验证「哪个国家、哪类用户、什么卖点」的 AI 应用团队。'));
B.push(bullet('**一键建计划**：填 App 链接，AI 自动生成多语言素材（banner / 原生 / 激励视频脚本）、推荐 3–5 个测试市场与出价。'));
B.push(bullet('**小额试投**：验证包 ¥2000 起（含投放额度），7 天跑完（早期内测 ¥299 价本轮不发售）。'));
B.push(bullet('**验证报告**：分市场的 CTR、CPI、次日留存、付费转化、卖点 A/B 结果，以及「建议继续投 / 换市场 / 改产品」的结论。'));
B.push(bullet('**归因**：自研轻量 SDK + 对接 AppsFlyer / Adjust 回传 + SKAN，保证数据可信。'));
B.push(p('**价值**：把「验证需求」变成一个可购买的标准产品，而不是一个需要学习的广告后台。'));
B.push(h3('6.2 模块 B：变现即获客——产品矩阵互推网络'));
B.push(bullet('**同一账户双角色**：开发者接入 SDK 后既能变现，也能投放。'));
B.push(bullet('**收益可兑换投放额度**：变现收入可提现，也可按 1:1.2 兑换成投放额度（平台补贴 20%）。注：该 20% 为**有上限的促销补贴**，计入 CAC / 销售费用，不确认为收入。'));
B.push(bullet('**互推交换**：开发者可选择「流量换流量」（同类目互不竞争的产品之间按价值等值交换展示），无现金也能获客。'));
B.push(bullet('**矩阵推荐**：基于上下文与品类相关性，在网络内推荐互补产品（如 AI 写作工具 ↔ AI 翻译工具），提升双方转化率。'));
B.push(p('**为什么能破冷启动**：每接入 1 个开发者，网络同时多一份供给和一份需求；早期即使外部广告主不足，互推和兑换额度也能让媒体有收益、广告主有量。'));
B.push(h3('6.3 模块 C：eCPM\' 交付引擎——从「比价格」到「比交付」'));
B.push(p('纯竞价只看谁出价高；AppLink 排序同时考虑效果、质量、交付能力和合规：eCPM\' = Bid × pCTR × pCVR × 1000 × Q × D × C − UX_cost'));
B.push(table(
  ['因子', '含义', '当前状态'],
  [
    ['Bid × pCTR × pCVR', '支持 CPM / CPC / oCPI / oCPA，统一折算到千次展示价值', '✅ 已上线（ESMM 三塔 pCTR × pCVR × pLTV）'],
    ['Q 质量度', '素材质量、落地页体验、服务可信度', '✅ 已上线'],
    ['D 交付系数', '预算消耗进度（pacing）、成本达标概率、归因回传完整度', '🔄 2026 Q4 开发'],
    ['C 合规系数', '品牌安全、授权状态、素材合规', '🟡 GARM 分层已上线，授权状态待接入'],
    ['UX_cost 体验成本', '频次、打扰度、对媒体留存的负面影响', '📋 2027 Q1'],
  ],
  [2200, 3800, 3026]
));
B.push(p('**交付承诺**：对 oCPI / oCPA 计划提供「成本超出目标 20% 以上部分赔付额度」的保障（**达到最低转化量后生效**，且以额度而非现金形式），把「透明」升级为「可交付」。注：该承诺为或有负债，需按历史赔付率计提准备金。'));
B.push(h3('6.4 模块 D：合规实时意图计算 + 授权式 OneID'));
B.push(p('**原则**：只用当下的意图，不监听、不偷看、不留存。'));
B.push(bullet('**实时意图计算（Intent-as-a-Service）**：在请求发生时，基于上下文信号（页面/对话主题、App 类目、时段、粗粒度地区）实时推理意图，推理结果秒级过期，不写入长期画像。'));
B.push(bullet('**端侧 / 边缘推理**：AI 应用内的对话语义可在端侧提取为意图标签再上报，原文不出设备。'));
B.push(bullet('**明确红线**：不使用麦克风监听、剪贴板读取、应用列表扫描；设备指纹仅用于反作弊和频控，不用于跨 App 定向。'));
B.push(bullet('**授权式 OneID**：以用户授权的登录 ID（加盐哈希）+ 媒体一方 ID 为主键，打通同一开发者旗下多个产品与双角色账户；跨主体匹配只在数据净室内完成，仅输出聚合结果。'));
B.push(bullet('**可审计**：每次定向记录使用了哪些信号、授权依据，可向广告主、媒体和监管出示。'));
B.push(p('**对外卖点**：广告主获得接近「意图定向」的效果，媒体和用户获得合规保障——这是对「监听式精准广告」的合规替代。'));
B.push(h3('6.5 公平竞价承诺（对外宣传前上线）'));
B.push(p('为防止「平台偏袒自有游戏」的利益冲突担忧（AppLovin 2025 出售游戏工作室也是为消除此类顾虑），我们承诺：'));
B.push(bullet('自有游戏账户统一打上「关联方」标识，和外部广告主走同一条拍卖、同一套 eCPM\' 公式，不设内部加权或优先填充。'));
B.push(bullet('数据隔离：外部广告主的转化与素材数据不给自营投放团队看，只进行聚合级模型训练。'));
B.push(bullet('每月公开一份「关联方竞价报告」：关联方胜率、清算价和外部的对比，可交第三方审计。'));
B.push(note('路演对外表述：对投资人重点讲「自有游戏=第一方数据+保底供需+冷启动不靠烧钱」；对外部广告主/媒体不放在首屏卖点，用「平台已在自有游戏发行业务中实战验证」带过，并单列本页公平竞价承诺。'));
B.push(h2('6.6 冷启动期情报 SaaS：获客与留存的钩子'));
B.push(p('冷启动最大的难点是「没有第一批客户」。我们用三类情报产品作为获客钩子——它们不需要先有规模流量就能给媒体/广告主即时价值，从而为双角色网络积累第一批真实用户：'));
B.push(h3('① 媒体增长情报（对媒体）'));
B.push(bullet('**「你的竞品接了哪些网络、授权了哪些平台、eCPM 区间如何」**。现已上线：首页「查任意 APP 用了哪些广告 SDK」工具，输入包名即可实时抓取该 App 官网 app-ads.txt 与应用商店信息（例：com.duolingo → 567 条授权关系 / 124 个广告平台），用于 BD 线索、竞品技术栈对标、确认是否已接入我方。'));
B.push(h3('② 广告主获客情报（对广告主）'));
B.push(bullet('**「这类品类的流量分布在哪些 App、竞争密度如何、建议出价区间」**。规划中：基于一方竞价回流 + 应用商店情报，给出品类级流量分布与建议出价，让小预算广告主不必先交学费就能定策略。'));
B.push(h3('③ 跨端身份关联（最值钱也最危险）'));
B.push(bullet('你说得对：同一家公司既注册媒体又注册广告主时，我们天然知道「这家公司的投放与变现是同一套生意」。这能做什么——**双向推荐**：给媒体推荐合适的广告主、给广告主推荐合适的媒体，这正是真正的网络效应。规划中（需合规护栏 + 双方授权）。'));
B.push(note('合规护栏：跨端身份关联是护城河，也是最高风险点。对外表述严格限定为「同一开发者体系内的授权打通 + 反作弊/频控」，不用于跨 App 定向；触发双向推荐前须双方授权；数据境内外分区、可审计。AppLovin 2025 出售游戏工作室也是为消除「既当裁判又当运动员」的顾虑——我们更早把护栏写进产品。'));

// 7
B.push(h1('7. 竞争格局'));
B.push(table(
  ['维度', '巨量/腾讯/Google/Meta', 'AppLovin/Unity/Mintegral', 'AppLink'],
  [
    ['起投与学习期', '门槛低，学习期长，小预算难出结论', '偏游戏、偏中大预算', '出海验证包（¥2000 起），7 天出报告'],
    ['服务对象', '全行业', '手游为主，正扩展电商', '出海游戏 + AI/工具类应用'],
    ['变现与获客', '分属不同产品', '部分打通', '同一账户，收益可兑换额度'],
    ['效果证明', '平台单方报表', '平台单方报表', '增量测试 + 双端账本'],
    ['定向方式', '长期画像', '设备级数据', '即时意图 + 授权 OneID'],
    ['需求获取', '等广告主来', '销售 + 自助', '意图引擎主动发现'],
    ['透明度/可验证', '平台单方报表', '平台单方报表', '增量测试 + 双端账本 + 二价回传 + 现场演示可验证'],
  ],
  [1500, 2700, 2700, 2126]
));
B.push(p('**定位**：不替代头部平台，先在自有游戏与中长尾游戏里跑通闭环（自有游戏规模待确认）、并上线公平竞价机制后，再差异化切入 AI 应用的「第一投放渠道 + 验证工具」和「第二变现渠道」。AppLovin 推出自助投放、向所有广告主开放 [6]，说明长尾广告主方向被验证，也是我们最大的外部风险——应对是更深的 AI 应用垂直能力（验证报告、双角色网络、中文出海服务）。'));
B.push(p('**护城河**：① 网络效应（每个新产品同时贡献供需）；② **跨端身份关联带来的双向推荐**——同一家公司既做媒体又做广告主时，天然撮合供需，是真正的网络效应起点（详见 §6.6）；③ AI 应用/游戏早期验证数据资产（各市场 CPI/留存基准）；④ 闭环模型的迭代速度（30s 回流 + 准入门禁）；⑤ 合规意图计算的技术与流程壁垒；⑥ 开放可验证的信任（S2S HMAC 双端账本、second_price_micros 回传、现场演示）。'));

// 8
B.push(h1('8. 商业模式与单位经济'));
B.push(p('种子期只保留 2 条收入线（按审核意见收敛；增长订阅与意图 API 推迟至 2027 Q2 后，视规模与合规再定）：'));
B.push(table(
  ['收入线', '定价', '说明'],
  [
    ['交易抽成', '广告消耗的 20–30%', '核心收入；冷启动可写「前 N 个月让利」'],
    ['出海验证包', '¥2000 起（含投放额度；早期 ¥299 内测价本轮不对外发售）', '入口产品，早期现金流 + 数据来源；重新定价以覆盖「分市场 CPI/留存/卖点」所需样本量'],
  ],
  [1800, 4200, 3026]
));
B.push(p('**结算**：广告主预付、按实际消耗实时扣费，无最低充值；媒体月结，双角色用户可随时把收益转为投放额度。竞价采用**二价（Second-Price）清算**，广告主按第二高价付费，报价高≠花得多。'));
B.push(p('**单位经济（目标）**：验证包→持续投放 ≥ 30%；持续用户月均消耗 ¥5000；获客成本 ≤ ¥800；LTV/CAC ≥ 3。'));
B.push(h3('8.1 单位经济自洽性检验（分析师视角）'));
B.push(bullet('**净收入口径**：净收入 = 广告主消耗 × 抽成 − 外部流量采买成本（TAC） − 补贴（1:1.2 兑换中的 20%） − 结算损耗。BP 中的「抽成 20–30%」为**毛口径**，扣除 TAC 与补贴后的净口径需在投后单独披露。'));
B.push(bullet('**里程碑反算**：500 家双角色 × 平均月消耗 ¥1–2 万 = ¥500–1000 万/月。要达成「月消耗 ¥1000 万」需平均 ¥2 万/月（取目标区间上限），因此需以「账户数 1000」或「头部客户占比」作为缓冲——否则该里程碑偏乐观，路演时应主动说明敏感性。'));
B.push(bullet('**保底库存风险敞口**：自有 DSP 保底会买入暂无广告主承接的库存（单一买方时清算价≈底价），形成存货风险与资金占用。需设单月敞口上限并按填充率动态调整，不应无限兜底。'));
B.push(bullet('**补贴会计口径**：1:1.2 收益转额度中的 20% 为平台补贴，应计入 CAC / 销售费用并设上限，不应计入收入（避免虚增 GMV 与收入）。'));
B.push(bullet('**赔付准备金**：oCPI/oCPA「超目标成本 20% 以上部分赔付额度」为或有负债，需按历史赔付率计提准备金，且仅在达到最低转化量后生效。'));
B.push(note('¥299 验证包的数据账（直接套用 §5.3 假设：CPM ¥15、CTR 1%、点击到安装 10%、安装到付费 2–3%）：¥299 约买 2 万次展示→200 点击→20 安装→0.4–0.6 付费，撑不起「分市场结论」，故本轮不发售 ¥299，改为 ¥2000 起（多数作投放额度）。'));

// 9
B.push(h1('9. 市场进入与排期'));
B.push(h3('9.1 滩头市场'));
B.push(bullet('**谁**：1–20 人的中国 AI 应用 / 工具类 App 团队，产品面向海外，月投放预算 ¥3000–5 万。'));
B.push(bullet('**为什么先做它**：需求最痛（缺数据、缺用户）、决策快（创始人直接买单）、天然双角色（既有流量又要获客）、社区集中便于获客；且出海是 AI 应用的默认选项（天然多语言、海外付费意愿更高），但需要低成本试错。'));
B.push(bullet('**首批验证市场**：东南亚、拉美（获量成本低、试错快）→ 中东、欧美（高 ARPU）。自有游戏发行业务提供第一方保底供给（规模待确认）。'));
B.push(p('**种子客户来源**：独立开发者社区（V2EX、即刻、少数派、Product Hunt、Indie Hackers、Reddit）、AI 编程工具用户群、出海服务商、黑客马拉松。'));
B.push(p('**首批 50 家**：以「免费验证包 + 创始人 1v1 复盘」换取案例授权——用案例换案例，是冷启动期最便宜的信任资产。'));
B.push(p('**杀手级渠道**：在 AI 编程工具中提供「一键接入 AppLink SDK」模板与 MCP / API，让接入发生在产品诞生的那一刻。'));
B.push(h3('9.2 未来 12 周'));
B.push(table(
  ['周次', '时间', '交付', '验收'],
  [
    ['W1–W2', '10/13–10/26', '官网与 BP 口径统一；首页新增验证场入口与等待名单；路演 Demo 脚本；公平竞价承诺页', '等待名单 ≥ 100；官网与 BP 冲突清零'],
    ['W3–W6', '10/27–11/23', '验证场 v1；Android SDK v1 + 双角色账户；增量报告模板；在线支付(支付宝/微信/Stripe)', '10 家内测 7 天拿到报告；首笔线上充值'],
    ['W7–W10', '11/24–12/21', '收益转额度、互推 v1；MMP 回传 + SKAN；交付引擎 v1(pacing+oCPI+D)；公平竞价：关联方标识+数据隔离+月度报告', '20 对产品互推；消耗偏差 ≤ 10%'],
    ['W11–W12', '12/22–2027/01/04', '合规基础：隐私政策、授权管理、广告标识、游戏广告资质校验、算法备案材料', '合规清单全部有负责人'],
  ],
  [1300, 1700, 3600, 2426]
));
B.push(h3('9.3 季度路线'));
B.push(table(
  ['季度', '产品', '业务目标'],
  [
    ['2027 Q1', 'iOS SDK、oCPA、验证报告 v2、多币种', '100 家付费；月消耗 ¥100 万'],
    ['2027 Q2', '实时意图 v1、授权 OneID v1、矩阵推荐', '300 家双角色；月消耗 ¥300 万'],
    ['2027 Q3', '端侧意图 SDK、交付赔付、体验成本因子', '500 家双角色；互推占展示 ≥ 20%'],
    ['2027 Q4', '数据净室、意图 API、外部 DSP 规模化', '月消耗 ¥1000 万；毛利为正'],
    ['2028 H1', 'AI 对话内原生广告、中东/欧美本地化', '月消耗 ¥2500 万'],
  ],
  [1500, 3800, 3726]
));

// 10
B.push(h1('10. 核心指标'));
B.push(p('**北极星**：每月通过 AppLink 获得首批 1000 个真实用户的 AI 应用/游戏数量。'));
B.push(table(
  ['类别', '指标', '2027 Q2 目标'],
  [
    ['验证场', '注册到首投时间 / 验证包转持续投放', '≤ 24h / ≥ 30%'],
    ['网络', '双角色账户占比 / 收益转额度比例', '≥ 40% / ≥ 25%'],
    ['模型', 'AUC / ECE / shading 节省率', '≥ 0.65 / ≤ 0.02 / ≥ 10%'],
    ['交付', 'oCPI 成本达标率', '≥ 80%'],
    ['媒体', '填充率 / 月留存', '≥ 85% / ≥ 70%'],
    ['质量', '无效流量拦截率 / 结算差异率', '≥ 95% / ≤ 1%'],
  ],
  [1600, 3800, 3626]
));

// 11
B.push(h1('11. 财务预测（假设口径）'));
B.push(table(
  ['指标', '2027', '2028', '2029'],
  [
    ['年广告消耗(GMV)', '¥0.6 亿', '¥3 亿', '¥8 亿'],
    ['平均平台抽成', '25%', '24%', '23%'],
    ['交易收入', '¥1500 万', '¥7200 万', '¥1.84 亿'],
    ['验证包+订阅+API', '¥300 万', '¥1500 万', '¥4000 万'],
    ['总收入', '¥1800 万', '¥8700 万', '¥2.24 亿'],
    ['净利润', '亏损约 ¥1200 万', '盈亏平衡', '盈利'],
  ],
  [2200, 2200, 2200, 2426]
));
B.push(p('平台收入 = 消耗 × 抽成（不是消耗 × 毛利率）。参考：中国互联网广告市场 2025E 约 ¥7257 亿 [3]；全球程序化广告支出 2024 年约 5950 亿美元 [4]。'));
B.push(note('估值口径：删除原 v3.1 中「ARR ¥5.3 亿 → ¥26 亿」的虚高估值推导——该推算基于未验证的规模化假设，路演易被审计追问。本轮以 ¥1500 万 / 18 个月、到 2027Q4 月消耗 ¥1000 万作为可验证里程碑，估值在 A 轮以真实消耗与网络效应证据再谈。'));

// 12
B.push(h1('12. 团队与融资'));
B.push(p('创始人 / CEO：**李欢（LI HUAN）**——广告平台或出海增长背景（真实履历待补充）。战略、融资、开发者生态。其余关键角色（CTO、增长负责人、合规顾问）当前空缺，正在招募；路演时以「创始人在位 + 顾问网络 + 招聘计划」如实呈现，不虚构团队。'));
B.push(table(
  ['角色', '背景要求', '职责', '状态'],
  [
    ['创始人/CEO', '广告平台或出海增长', '战略、融资、生态', '李欢（在岗）'],
    ['CTO', '竞价引擎与机器学习', '竞价、闭环模型、意图计算', '招募中'],
    ['增长负责人', '出海 UA / 开发者社区', '验证场 GTM、案例', '招募中'],
    ['合规顾问', 'PIPL/GDPR/算法备案', '授权体系、净室、备案', '外部顾问（待签约）'],
  ],
  [1800, 3000, 2400, 1826]
));
B.push(table(
  ['用途', '占比', '金额', '说明'],
  [
    ['研发', '45%', '¥675 万', 'SDK、验证场、交付引擎、意图计算'],
    ['流量与补贴', '25%', '¥375 万', '冷启动外部采买（含 §5.2 的 ¥60 万）、收益转额度补贴'],
    ['增长与运营', '20%', '¥300 万', '社区、内容、客户成功'],
    ['合规与储备', '10%', '¥150 万', '备案、法务、应急'],
  ],
  [1800, 1200, 1800, 4226]
));
B.push(p('18 个月里程碑：500 家双角色开发者、月消耗 ¥1000 万、验证包转化率 ≥ 30%。'));

// 13
B.push(h1('13. 风险与应对'));
B.push(table(
  ['风险', '应对'],
  [
    ['早期流量不足、验证数据不可信', '外部采买保底；只对达到最低样本量的指标下结论；附增量测试'],
    ['互推流量质量低、互相刷量', '设备指纹 + 行为风控；互推按有效转化而非展示结算'],
    ['概率设备图/爬取引发合规风险', '仅用于反作弊与授权范围内打通；爬取限公开页面；意图不留存；数据境内外分区'],
    ['AppLovin 等巨头下沉长尾', '聚焦 AI 应用/游戏垂直、中文出海服务与双角色网络效应'],
    ['补贴烧钱', '收益转额度补贴设上限，按留存与消耗动态调整'],
  ],
  [4000, 5026]
));

// 14
B.push(h1('14. 投资人最关心的 9 个问题（我们诚实回答）'));
B.push(bullet('**Q1 你们和 AppLovin 差在哪，凭什么赢？** 不正面竞争手游。AppLovin 用收购换数据，我们用双角色网络 + 自有游戏发行业务（待确认）换数据，成本结构更轻；赛道是 AI 应用/游戏，它们的模型与销售体系都不在这里。'));
B.push(bullet('**Q2 没有流量，验证包怎么交付？** 外部交易所采买保底，一价 shading + 胜率模型控制成本，7 天内必出数据；SDK 流量是增量，不是前提。'));
B.push(bullet('**Q3 模型没数据，凭什么准？** 第 0 天用离线预训练权重 + LLM 画像先验；30 秒回流在线更新；每 30 分钟校准；新模型必须通过 AUC≥0.65 且 ECE≤0.02 才能接管流量。'));
B.push(bullet('**Q4 广告主为什么信你的数据？** holdout/ghost ads/geo-lift 增量测试 + 第三方 MMP 回传 + S2S HMAC 双端账本，数据可以对账。'));
B.push(bullet('**Q5 合规怎么做？** LLM 不进热路径、意图秒级过期、不监听不扫描；设备图只用于反作弊和授权范围内打通。'));
B.push(bullet('**Q6 这笔钱花完能到哪？** 18 个月 500 家双角色、月消耗 ¥1000 万，具备 A 轮的网络效应证据。'));
B.push(bullet('**Q7 自有游戏真的有吗？（弱点）** 诚实说——自有游戏发行业务是本次定位修正的关键前提，但其规模、日活、广告位目前【待确认】。若规模有限，闭环起点将更多依赖外部采买与双角色网络，冷启动节奏相应调整。这是路演前必须补齐的真实数据。'));
B.push(bullet('**Q8 竞价延迟达标吗？（弱点）** SLA 标称 p99 ≤ 50ms，但压测曾出现单请求 152ms、100 并发 4734ms（超 tmax 3000ms）的情况。我们已将其列为待达标项，正在做热路径裁剪与缓存，路演时如实标注「目标 ≤ 50ms，当前峰值待优化」。'));
B.push(bullet('**Q9 估值怎么定？（弱点）** 已删除原虚高估值推导。本轮按 ¥1500 万 / 18 个月融资需求定价，A 轮再以真实消耗与网络效应证据重谈，避免早期被估值锚定。'));

// 15-18 附录
B.push(h1('15. 附录 A：路演 12 页叙事'));
B.push(table(
  ['页', '标题', '一句话要讲清的事'],
  [
    ['1', 'AI 应用与出海游戏时代的 AppLovin', '我们是谁、对标谁'],
    ['2', '做得出来，卖不出去', 'AI 应用/游戏供给爆发，冷启动是最大痛点 [1]'],
    ['3', 'AppLovin 为什么赢', '自有供给 + 中介 + 模型闭环 = 超额利润 [5][6]'],
    ['4', '我们复制哪一段、改进哪一段', '双角色网络 + 自有游戏打底，替代收购工作室'],
    ['5', '产品 Demo', '现场发起一次真实竞价 + 一份验证报告'],
    ['6', '增长引擎（数据闭环图）', '9 层闭环，30s 回流，准入门禁'],
    ['7', '冷启动三问三答', '需求/供给/模型/信任四张表'],
    ['8', '冷启动数据账', '¥60 万如何买到让模型可用的数据'],
    ['9', '商业模式', '验证包(¥2000 起) + 抽成（2 条线，¥299 不出）'],
    ['10', '牵引力', '【真实数据】等待名单、内测、付费'],
    ['11', '路线图与里程碑', '12 周 + 季度闸门'],
    ['12', '团队与融资', '¥1500 万，18 个月，到月消耗 ¥1000 万'],
  ],
  [800, 4200, 4026]
));
B.push(h1('16. 附录 B：口径修正与待补清单'));
B.push(table(
  ['项目', '修正后口径'],
  [
    ['清算 vs 出价', '平台内部为**二价（Second-Price）**：广告主按第二高价结算、媒体按二价清算，回传 second_price_micros；仅当向外部一价交易所采买时启用 shading 控制成本，二者不矛盾，路演时需讲清'],
    ['特征维度', '统一为 feature_store 20+ 特征，规划项单独标注'],
    ['延迟', 'p99 ≤ 50ms（注：压测峰值曾超，见投资人 9 问 Q8）'],
    ['结算', '媒体月结、广告主实时扣费'],
    ['验证包', '统一 ¥2000 起（含投放额度）；早期 ¥299 内测价不发售'],
    ['待补真实数据', '已接入媒体/DSP 数、日请求量、内测用户数、shading 节省率 A/B、团队真实履历、自有游戏规模'],
  ],
  [2600, 6426]
));
B.push(h3('16.1 术语与行业标准口径（确保路演用词专业准确）'));
B.push(table(
  ['术语', '口径定义'],
  [
    ['二价 vs 一价', '二价（Second-Price）：最高价胜出、按次高价清算；一价（First-Price）：按自身出价成交。平台内部为二价，向外部一价交易所采买时才启用 shading'],
    ['eCPM vs eCPM\'', 'eCPM = Bid × pCTR × pCVR × 1000；eCPM\' 在此基础上乘质量度 Q、交付系数 D、合规系数 C，并扣体验成本 UX_cost'],
    ['填充率 vs 胜率', '填充率=有广告返回的请求占比（媒体视角）；胜率=出价赢得拍卖的占比（买方视角）。两者不可混用'],
    ['抽成（take rate）', '平台从广告主消耗中留存的比例；本 BP 的 20–30% 为毛口径，需扣除 TAC 与补贴后看净额'],
    ['pacing', '预算消耗进度控制，避免预算在投放日早期耗尽'],
    ['oCPI / oCPA', '以目标 CPI/CPA 为约束的智能出价；需达到最低转化量才进入稳定期，赔付条款亦以此为前提'],
    ['S2S vs C2S', 'S2S=服务端到服务端回传（结算唯一权威）；C2S=客户端回传，易被伪造，仅作辅助'],
    ['IVT', '无效流量（Invalid Traffic）；拦截口径需与 MRC 标准对齐，不可自说自话'],
    ['ads.txt / app-ads.txt / sellers.json', 'IAB 透明度标准，声明授权关系；平台已提供，是可当场展示的信任资产'],
  ],
  [2600, 6426]
));
B.push(h1('17. 附录 C：参考资料'));
B.push(bullet('[1] Sensor Tower, 2025 State of Mobile: AI is everywhere on mobile. https://sensortower.com/blog/2025-state-of-mobile-ai-is-everywhere-on-mobile'));
B.push(bullet('[2] AppLink 官网. https://dellai.xyz/'));
B.push(bullet('[3] 中国经济网，中国互联网广告市场数据. http://www.ce.cn/xwzx/gnsz/gdxw/202601/t20260109_2691924.shtml'));
B.push(bullet('[4] Statista, Programmatic advertising. https://www.statista.com/topics/2498/programmatic-advertising/'));
B.push(bullet('[5] AppLovin Investor Relations, Quarterly Results（2025 全年营收 54.8 亿美元，净利率 61%）. https://investors.applovin.com/financials/quarterly-results/default.aspx'));
B.push(bullet('[6] AppLovin, About us. https://www.applovin.com/en/about'));
B.push(h1('18. 附录 D：本文档优化说明（审核意见采纳）'));
B.push(p('本优化版在原始 v3.1 基础上，按文末独立审核意见并以顶级分析师视角重写：'));
B.push(bullet('定位改为「自有游戏打底 + AI 应用做增量」，自有游戏规模【待确认】，不虚构。'));
B.push(bullet('商业化收敛为 2 条收入线；¥299 验证包本轮不发售，改为 ¥2000 起（含投放额度）。'));
B.push(bullet('LLM 明确不进入竞价热路径，仅走慢路径（画像/意图/素材/报告）。'));
B.push(bullet('删除虚高估值推导（原 ARR ¥5.3 亿→¥26 亿）。'));
B.push(bullet('新增「投资人 9 问（坦诚版）」，主动暴露自有游戏待确认、竞价延迟待达标等弱点。'));
B.push(bullet('新增「公平竞价承诺页」，关联方标识/同拍卖/月度报告先于对外宣传。'));
B.push(bullet('所有【待填/待确认】如实标注，不编造数据。'));

const body = B.join('');

// ============ 组装 docx ============
const documentXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
<w:body>
${body}
<w:sectPr><w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="${MARGIN}" w:right="${MARGIN}" w:bottom="${MARGIN}" w:left="${MARGIN}" w:header="720" w:footer="720" w:gutter="0"/></w:sectPr>
</w:body>
</w:document>`;

const contentTypes = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
<Default Extension="xml" ContentType="application/xml"/>
<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>
<Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/>
<Override PartName="/docProps/core.xml" ContentType="application/vnd.openxmlformats-package.core-properties+xml"/>
<Override PartName="/docProps/app.xml" ContentType="application/vnd.openxmlformats-officedocument.extended-properties+xml"/>
</Types>`;

const rels = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>
<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/package/2006/relationships/metadata/core-properties" Target="docProps/core.xml"/>
<Relationship Id="rId3" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/extended-properties" Target="docProps/app.xml"/>
</Relationships>`;

const docRels = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>
</Relationships>`;

const styles = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
<w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:ascii="Calibri" w:eastAsia="宋体" w:hAnsi="Calibri" w:cs="Calibri"/><w:sz w:val="21"/><w:szCs w:val="21"/></w:rPr></w:rPrDefault></w:docDefaults>
<w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/></w:style>
</w:styles>`;

const core = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:dcterms="http://purl.org/dc/terms/" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance">
<dc:title>AppLink 商业计划书（优化版）</dc:title>
<dc:creator>AppLink</dc:creator>
<cp:lastModifiedBy>AppLink</cp:lastModifiedBy>
</cp:coreProperties>`;

const app = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Properties xmlns="http://schemas.openxmlformats.org/officeDocument/2006/extended-properties">
<Application>AppLink BP Builder</Application>
</Properties>`;

const outDir = 'bp_opt';
if (fs.existsSync(outDir)) fs.rmSync(outDir, { recursive: true, force: true });
fs.mkdirSync(outDir + '/_rels', { recursive: true });
fs.mkdirSync(outDir + '/word/_rels', { recursive: true });
fs.mkdirSync(outDir + '/docProps', { recursive: true });
fs.writeFileSync(outDir + '/[Content_Types].xml', contentTypes, 'utf8');
fs.writeFileSync(outDir + '/_rels/.rels', rels, 'utf8');
fs.writeFileSync(outDir + '/word/document.xml', documentXml, 'utf8');
fs.writeFileSync(outDir + '/word/styles.xml', styles, 'utf8');
fs.writeFileSync(outDir + '/word/_rels/document.xml.rels', docRels, 'utf8');
fs.writeFileSync(outDir + '/docProps/core.xml', core, 'utf8');
fs.writeFileSync(outDir + '/docProps/app.xml', app, 'utf8');
console.log('BUILT parts; body paragraphs ~', (body.match(/<w:p[ >]/g) || []).length);
