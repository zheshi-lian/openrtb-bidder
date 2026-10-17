'use strict';
// build_bp_deck.js —— 把 BP v9.3 转成路演 PPTX（16:9 深色主题）
// 用法：node build_bp_deck.js [输出.pptx]
// 设计原则（沿用既有 AppLink 视觉）：
//   · 深海军蓝底 + 青色主强调 + 紫色第三强调 + 语义色（绿=已上线/琥珀=规划/红=不做）
//   · 每页左上角章节编号（01 · 执行摘要），右下页码
//   · 内容只取 BP 中"可当场验证的事实"与"明确结论"，不搬长段落
const PptxGenJS = require('pptxgenjs');

const p = new PptxGenJS();
p.layout = 'LAYOUT_16x9';
p.author = 'AppLink';
p.company = 'AppLink';
p.title = 'AppLink — 下一代广告基础设施（商业计划书）';

// ── 主题 ───────────────────────────────────────────────────────────
const BG = '0B1020', PANEL = '16203A', DARK = '101A33', LINE = '26355C';
const CY = '38BDF8', GRN = '34D399', AMB = 'FBBF24', RED = 'F87171';
const TXT = 'E8EEFC', MUT = '93A3C4', PUR = 'A78BFA', WARN = '241A10';
const F = 'Microsoft YaHei';
const S = () => { const s = p.addSlide(); s.background = { color: BG }; return s; };
let PN = 0;
const TOTAL = 22;

function title(s, t, sub) {
  s.addText(t, { x: 0.5, y: 0.26, w: 9.2, h: 0.46, fontSize: 23, bold: true, color: CY, fontFace: F });
  if (sub) s.addText(sub, { x: 0.5, y: 0.76, w: 9.2, h: 0.36, fontSize: 11.5, color: MUT, fontFace: F });
}
function page(s) { PN++; s.addText(PN + ' / ' + TOTAL, { x: 8.95, y: 5.6, w: 0.55, h: 0.26, fontSize: 9, color: MUT, align: 'right', fontFace: F }); }
function sec(s, n, name) { s.addText(n + '  ·  ' + name, { x: 0.5, y: 5.6, w: 5, h: 0.26, fontSize: 9, color: MUT, fontFace: F }); }
function box(s, x, y, w, h, fill) { s.addShape(p.ShapeType.rect, { x, y, w, h, fill: { color: fill || PANEL }, line: { color: LINE, width: 1 }, rectRadius: 0.03 }); }
function bar(s, x, y, h, c) { s.addShape(p.ShapeType.rect, { x, y, w: 0.05, h, fill: { color: c } }); }
function txt(s, t, o) { s.addText(t, Object.assign({ fontFace: F, color: TXT, fontSize: 11, valign: 'top' }, o || {})); }

// 表格：cols=[{w}], rows=[[c1,c2,...]]，第一行为表头
function table(s, x, y, w, cols, rows, opt) {
  const o = opt || {};
  const th = [{ text: '', options: {} }];
  const head = rows[0].map((c, i) => ({ text: String(c), options: { bold: true, color: CY, fill: { color: DARK }, fontSize: o.fs || 10 } }));
  const body = rows.slice(1).map(r => r.map((c, i) => ({
    text: String(c),
    options: { color: TXT, fill: { color: PANEL }, fontSize: o.fs || 9.5, bold: !!(o.boldCols || []).includes(i) },
  })));
  s.addTable([head, ...body], {
    x, y, w, colW: cols.map(c => c.w),
    rowH: o.rowH || 0.3, border: { type: 'solid', color: LINE, pt: 0.5 },
    fontFace: F, valign: 'middle', autoPage: false,
  });
}

// ═══════════════ 01 封面 ═══════════════
let s = S();
s.addText('AppLink', { x: 0.6, y: 1.0, w: 9, h: 0.8, fontSize: 40, bold: true, color: CY, fontFace: F });
s.addText('下一代广告基础设施', { x: 0.6, y: 1.85, w: 9, h: 0.45, fontSize: 22, color: TXT, fontFace: F });
s.addText('从「插入」到「抵达」——广告 3.0：理解此刻，在需要时出现', { x: 0.6, y: 2.35, w: 9, h: 0.4, fontSize: 14, color: MUT, fontFace: F });
box(s, 0.6, 3.0, 2.95, 1.15, DARK); txt(s, [{ text: '一个账户 · 双角色', options: { bold: true, color: GRN, fontSize: 14 } }, { text: '身份通 / 资金通 / 数据通', options: { color: MUT, fontSize: 10 } }], { x: 0.75, y: 3.15, w: 2.7, h: 0.9 });
box(s, 3.75, 3.0, 2.95, 1.15, DARK); txt(s, [{ text: 'AI 驱动的程序化广告平台', options: { bold: true, color: GRN, fontSize: 12.5 } }, { text: 'DSP + SSP + 实时竞价引擎', options: { color: MUT, fontSize: 10 } }], { x: 3.9, y: 3.15, w: 2.7, h: 0.9 });
box(s, 6.9, 3.0, 2.95, 1.15, DARK); txt(s, [{ text: '引擎已跑通', options: { bold: true, color: GRN, fontSize: 14 } }, { text: 'p99 30.3ms · 二价清算 · v6 模型', options: { color: MUT, fontSize: 10 } }], { x: 7.05, y: 3.15, w: 2.7, h: 0.9 });
box(s, 0.6, 4.35, 9.25, 0.72, WARN);
txt(s, [
  { text: '天使轮 ¥1,500 万 / 18 个月', options: { bold: true, color: AMB, fontSize: 13 } },
  { text: '    目标：500 家双角色账户 · 月消耗 ¥1,000 万 · 毛利为正', options: { color: TXT, fontSize: 11 } },
], { x: 0.8, y: 4.5, w: 8.9, h: 0.45 });
txt(s, '商业计划书 · 2026 年 10 月 · dellai.xyz（当场可验证）', { x: 0.6, y: 5.15, w: 9, h: 0.3, fontSize: 10.5, color: MUT });
page(s);

// ═══════════════ 02 目录 ═══════════════
s = S();
s.addText('C O N T E N T S', { x: 0.6, y: 0.5, w: 4, h: 0.4, fontSize: 15, bold: true, color: CY, fontFace: F });
const toc = [
  ['01', '执行摘要与投资亮点', '对标 AppLovin，引擎已跑通，模型可审计'],
  ['02', '核心价值主张', '广告 3.0：从「插入」到「抵达」，三种品族三种兑现'],
  ['03', '为什么是现在', '界面消失 · 决策代理化 · 创意泛滥 · 需求已付费'],
  ['04', '产品与客户准入', '一个账户 = 三通；四个模块 = 四个杠杆；能力边界清晰'],
  ['05', '冷启动与增长', '纯冷启动：双角色网络，零现金先转起来'],
  ['06', '竞争与护城河', '机会主义：站在巨头的缺口里，而不是撞墙'],
  ['07', '商业模式与融资', '交易抽成 25% 净额法，天使轮 ¥1,500 万'],
];
toc.forEach((t, i) => {
  const y = 1.15 + i * 0.6;
  box(s, 0.6, y, 9.25, 0.52, i % 2 ? PANEL : DARK); bar(s, 0.6, y, 0.52, CY);
  txt(s, [{ text: t[0], options: { bold: true, color: CY, fontSize: 13 } }, { text: '   ' + t[1], options: { bold: true, color: TXT, fontSize: 13 } }, { text: '     ' + t[2], options: { color: MUT, fontSize: 10 } }], { x: 0.85, y: y + 0.12, w: 8.8, h: 0.34 });
});
page(s);

// ═══════════════ 03 执行摘要：五个亮点 ═══════════════
s = S(); title(s, '五个投资亮点：模式已验证，引擎已跑通', '凡"已上线"均可在 dellai.xyz 当场验证；凡"预测"均标注状态');
const hi = [
  ['1', '对标已验证的赚钱模式', 'AppLovin 2025 财年营收 54.81 亿美元、净利 33.34 亿（净利率 61%），营收 +70%、净利 +111%', GRN],
  ['2', '冷启动靠结构，不靠烧钱', '双角色网络：1 个接入者 = 1 份供给 + 1 份需求；零现金互换让网络先转起来', GRN],
  ['3', '引擎已跑通，不是 PPT', 'OpenRTB 2.6 · 二价清算 · eCPM′ · 9 层闭环均以代码存在；本地实测 p99 30.3ms', GRN],
  ['4', '模型成绩可审计，有上限对照', 'v6：AUC(CTR) 0.7629 / AUC(CVR) 0.6174 / ECE 0.0197；对 Bayes 上限达成率 99.8% / 97.2%', GRN],
  ['5', '下一代形态已写进公式', "eCPM′ 含 UX_cost——打扰用户的广告在排序中被扣钱（已上线，不是承诺）", GRN],
];
hi.forEach((h, i) => {
  const y = 1.28 + i * 0.78;
  box(s, 0.5, y, 9.5, 0.68, DARK); bar(s, 0.5, y, 0.68, h[3]);
  txt(s, [{ text: h[0] + '  ', options: { bold: true, color: CY, fontSize: 16 } }, { text: h[1], options: { bold: true, color: TXT, fontSize: 12.5 } }], { x: 0.72, y: y + 0.08, w: 9.1, h: 0.28 });
  txt(s, h[2], { x: 0.72, y: y + 0.36, w: 9.1, h: 0.3, fontSize: 10, color: MUT });
});
sec(s, '01', '执行摘要'); page(s);

// ═══════════════ 04 现场可验证 ═══════════════
s = S(); title(s, '不讲"日消耗"，讲当场可验证', '没有收入数字可讲的那一天，就讲能跑的东西——这是本 BP 的数字纪律');
box(s, 0.5, 1.25, 4.65, 2.05, DARK);
txt(s, [{ text: '引擎与账务', options: { bold: true, color: CY, fontSize: 12.5 } }, { text: '\n· 本地实测 p50 10.6ms / p95 25.2ms / p99 30.3ms\n· 二价清算，second_price_micros 回传\n· 双端账本 + S2S HMAC 签收\n· 增量实验（holdout / ghost ads / geo-lift）', options: { color: TXT, fontSize: 10.5 } }], { x: 0.7, y: 1.4, w: 4.3, h: 1.8 });
box(s, 5.35, 1.25, 4.65, 2.05, DARK);
txt(s, [{ text: '现场注册走一遍（实测）', options: { bold: true, color: CY, fontSize: 12.5 } }, { text: '\n· 广告主注册 3.0s · 开发者入驻 0.9s\n· 建计划 0.5s，邮箱验证后解锁充值\n· /openrtb2/bid 返回真实参拍与二价\n· 基准看板：大盘 CTR 0.389 / CVR 0.331 / eCPM ¥3.16', options: { color: TXT, fontSize: 10.5 } }], { x: 5.55, y: 1.4, w: 4.3, h: 1.8 });
box(s, 0.5, 3.45, 9.5, 1.55, WARN);
txt(s, [{ text: '同时讲清楚三条真实边界（不藏）', options: { bold: true, color: AMB, fontSize: 12 } }, { text: '\n① 平台当前为 test 模式、外部需求方含 4 个模拟座席，填充率与买方数量暂不对外引用\n② 公网端到端 p99 2,429ms（引擎内部仅 30.3ms，差距在网络与 TLS）\n③ 无外部付费客户、全链路未用真钱跑通——本轮资金第一用途就是补上这一条', options: { color: TXT, fontSize: 10.5 } }], { x: 0.7, y: 3.6, w: 9.1, h: 1.3 });
sec(s, '01', '执行摘要'); page(s);

// ═══════════════ 05 价值主张：三形态 ═══════════════
s = S(); title(s, '广告 3.0：从「插入」到「抵达」', '不是"更准地打扰"，而是"不再打扰"——因为它本身有信息量与可读性');
const forms = [
  ['1.0 插入', '在不被需要的时刻出现，用频次换注意', '代价：打扰感强、边际收益归零、合规风险最高', RED],
  ['2.0 定向', '用长期画像猜"谁可能被说服"', '代价：依赖跨 App 追踪，ATT / PIPL 下越来越难', AMB],
  ['3.0 抵达', '理解"此刻正在发生什么"，在需要时出现', '前提：实时理解能力 + 不留存设计', GRN],
];
forms.forEach((f, i) => {
  const x = 0.5 + i * 3.25;
  box(s, x, 1.3, 3.0, 1.5, DARK); bar(s, x, 1.3, 1.5, f[3]);
  txt(s, [{ text: f[0], options: { bold: true, color: f[3], fontSize: 15 } }, { text: '\n' + f[1], options: { color: TXT, fontSize: 10.5 } }, { text: '\n' + f[2], options: { color: MUT, fontSize: 9.5 } }], { x: x + 0.18, y: 1.45, w: 2.7, h: 1.25 });
});
box(s, 0.5, 3.0, 9.5, 0.62, PANEL);
txt(s, [{ text: '核心区别：', options: { bold: true, color: CY } }, { text: '理解是为了此刻的抵达，而不是为了永久的监视。', options: { color: TXT } }], { x: 0.7, y: 3.15, w: 9.1, h: 0.35 });
box(s, 0.5, 3.8, 9.5, 1.35, DARK);
txt(s, [{ text: '观察 — 记忆 — 理解：用高密度行为把高维兴趣空间填细', options: { bold: true, color: CY, fontSize: 12 } }, { text: '\n观察：端侧推理（对话原文不出设备）+ 公开世界结构化观察\n记忆：记"这类意图在何时何地更容易被满足"，落在群体与上下文，不建个人长期画像\n理解：会话轮次 / 任务深度 / 内容参与度，每次回流都是对高维兴趣空间的一次插值', options: { color: TXT, fontSize: 10.5 } }], { x: 0.7, y: 3.95, w: 9.1, h: 1.1 });
sec(s, '02', '核心价值主张'); page(s);

// ═══════════════ 06 价值主张：分品类兑现 ═══════════════
s = S(); title(s, '同一主张，三种品族的三种兑现', '"不再打扰"不是只对 AI 应用成立——游戏同样成立，而且游戏是最大的市场');
box(s, 0.5, 1.22, 9.5, 0.66, WARN);
txt(s, [{ text: '澄清：3.0「抵达」从来不是"不出广告"，而是"不在错误的时刻出现"。游戏里的激励视频恰恰是 3.0 的原生形态——', options: { color: TXT } }, { text: '用户主动选择看广告换奖励 = 被需要的时刻抵达。', options: { bold: true, color: AMB } }], { x: 0.7, y: 1.34, w: 9.1, h: 0.45 });
table(s, 0.5, 2.05, 9.5, [{ w: 1.9 }, { w: 4.1 }, { w: 3.5 }], [
  ['品族', '主张如何兑现', '对应机制（已上线）'],
  ['AI 应用 / 工具', '不打扰：判定任务阶段，深度工作与卡住时不出广告', '6 阶段判定 + 5 种 AI 原生形态 + UX_cost'],
  ['游戏', '用户主动选择 + 混合变现效率：激励视频由用户触发；二价不让你多付；LTV 代理告诉你该出多少', '二价清算 · eCPM′ · LTV 规则代理 · 1:1.2 兑换'],
  ['通用 / 品牌', '透明可比 + 可验证：每一分钱花得明白', '基准看板 · 二价回传 · 双端账本 · 增量实验'],
], { fs: 10, rowH: 0.42 });
box(s, 0.5, 3.95, 9.5, 1.2, DARK);
txt(s, [{ text: '给游戏客户的两句话（路演直接念）', options: { bold: true, color: CY, fontSize: 11.5 } }, { text: '\n广告主：「我们不讲少打扰，我们讲每一分预算的回收可计算——二价不让你多付，LTV 代理告诉你该出多少价。」\n媒体：「激励视频由用户主动触发，留存不受伤；你的收益 1:1.2 变成自己的买量预算。」', options: { color: TXT, fontSize: 10.5 } }], { x: 0.7, y: 4.1, w: 9.1, h: 1.0 });
sec(s, '02', '核心价值主张'); page(s);

// ═══════════════ 07 eCPM′ 公式 ═══════════════
s = S(); title(s, '把"用户体验"写进定价公式——打扰用户会真的少赚钱', '这不是道德口号，是排序公式里的一个减法项');
box(s, 0.5, 1.25, 9.5, 0.75, DARK);
txt(s, [{ text: "eCPM′ = Bid × pCTR × pCVR × 1000 × Q × D × C − UX_cost", options: { bold: true, color: CY, fontSize: 16, fontFace: 'Consolas' } }], { x: 0.7, y: 1.45, w: 9.1, h: 0.4 });
table(s, 0.5, 2.2, 9.5, [{ w: 1.6 }, { w: 5.6 }, { w: 2.3 }], [
  ['因子', '含义', '状态'],
  ['Bid × pCTR × pCVR', 'CPM / CPC / oCPI / oCPA 统一折算（ESMM 双塔 v6）', '✅ 已上线'],
  ['Q 质量度', '素材质量、落地页体验、服务可信度', '✅ 已上线'],
  ['UX_cost', '频次 + 打扰度 + AI 交互打断成本，按垂类放大（AI 应用 ×1.3、金融 ×1.5）', '✅ 已上线'],
  ['D 交付系数', 'pacing、成本达标概率、归因回传完整度', '🔄 需接 MMP'],
  ['C 合规系数', 'GARM 品牌安全分层 + 授权状态', '🟡 授权待接入'],
  ['AI 交互特征', '进训练特征集（ranking 侧已接通）', '📋 接通清单第 1 项'],
], { fs: 10, rowH: 0.36 });
box(s, 0.5, 4.55, 9.5, 0.62, PANEL);
txt(s, [{ text: '含义：在 AppLink 上，打扰用户会真的少赚钱。行业少见的把"用户体验"从价值观变成激励机制。', options: { color: TXT } }], { x: 0.7, y: 4.7, w: 9.1, h: 0.35 });
sec(s, '02', '核心价值主张'); page(s);

// ═══════════════ 08 为什么是现在：四个结构性变化 ═══════════════
s = S(); title(s, 'AI 带来的四个结构性变化（2026 正在发生，不是预测）', '四件事同时发生 → 广告的竞争单位从"一条广告"变成"一次被理解的时刻"');
const chg = [
  ['① 界面正在消失', 'ChatGPT 周活超 10 亿、Ads 进入 40+ 国家；Meta 发布 AI 助手 Muse 并整合进硬件', '没有页面就没有版位 → 广告必须长在对话流程里', '5 种 AI 原生形态为"无页面"设计'],
  ['② 决策代理化', 'Muse Image 进 Advantage+ 自动生成素材；900 万小微企业在用 AI 广告创作工具', 'agent 读结构化可比数据，不读口号 → 广告必须可被机器读取和比较', '二价清算 / 交付承诺 / 账本全部 API 可读'],
  ['③ 创意成本趋零', '素材生成自动化让"说什么"不再稀缺', '稀缺的是"何时出现、以什么形态出现"', '阶段判定 + UX_cost：竞争单位变成时刻'],
  ['④ 需求侧已在付费', 'ChatGPT Ads 不足 200 天年化收入运行率约 $10 亿，数万广告主', '但今天全部由平台自营（OpenAI / Meta / Google 墙内花园）', '第三方中立基础设施缺位 = AppLink 的缺口'],
];
chg.forEach((c, i) => {
  const y = 1.24 + i * 0.92;
  box(s, 0.5, y, 9.5, 0.84, i % 2 ? PANEL : DARK); bar(s, 0.5, y, 0.84, [CY, PUR, AMB, GRN][i]);
  txt(s, [{ text: c[0] + '　', options: { bold: true, color: CY, fontSize: 12 } }, { text: c[1], options: { color: MUT, fontSize: 9.5 } }], { x: 0.72, y: y + 0.07, w: 9.1, h: 0.3 });
  txt(s, [{ text: '含义：', options: { bold: true, color: TXT, fontSize: 10 } }, { text: c[2] + '　', options: { color: TXT, fontSize: 10 } }, { text: 'AppLink：', options: { bold: true, color: GRN, fontSize: 10 } }, { text: c[3], options: { color: GRN, fontSize: 10 } }], { x: 0.72, y: y + 0.4, w: 9.1, h: 0.4 });
});
txt(s, '引用纪律：[10][11] 转述自行业媒体对官方公告的报道，路演前须以 OpenAI / Meta 官方材料复核；它们证明"方向已发生"，不证明 AppLink 有收入。', { x: 0.5, y: 5.0, w: 9.5, h: 0.4, fontSize: 8.5, color: MUT });
sec(s, '03', '为什么是现在'); page(s);

// ═══════════════ 09 市场与聚焦 ═══════════════
s = S(); title(s, '市场机会：先聚焦 AI 创作工具一个簇，不铺全品类', 'AppLovin 先只做游戏、做了近十年才扩电商——聚焦是常识，不是怯懦');
const mk = [['TAM', '¥800B', '国内程序化广告市场'], ['SAM', '¥350B', '中长尾 + 中小广告主 + AI 应用'], ['SOM', '¥20–30B', '中国 + 东南亚，自下而上滩头']];
mk.forEach((m, i) => {
  const x = 0.5 + i * 3.25;
  box(s, x, 1.25, 3.0, 1.1, DARK); bar(s, x, 1.25, 1.1, CY);
  txt(s, [{ text: m[0] + ' · ' + m[1], options: { bold: true, color: CY, fontSize: 17 } }, { text: '\n' + m[2], options: { color: MUT, fontSize: 10 } }], { x: x + 0.2, y: 1.4, w: 2.7, h: 0.85 });
});
box(s, 0.5, 2.55, 9.5, 1.15, PANEL);
txt(s, [{ text: '第一批客户（90 天）：只做 AI 创作 / 文本工具一个簇', options: { bold: true, color: GRN, fontSize: 12.5 } }, { text: '\n需求侧：AI 创作 / 文本 70% ｜ AI 翻译 / 笔记 20% ｜ 其他工具 10%\n供给侧：同一批客户（双角色：既是需求也是供给）', options: { color: TXT, fontSize: 10.5 } }], { x: 0.7, y: 2.7, w: 9.1, h: 0.9 });
box(s, 0.5, 3.9, 9.5, 1.25, WARN);
txt(s, [{ text: '合规窗口（为什么旧定向走不下去）', options: { bold: true, color: AMB, fontSize: 12 } }, { text: '\nPIPL / GDPR / Apple ATT 与国内算法推荐、生成式 AI 管理规定持续收紧；依赖麦克风监听、应用列表扫描、跨 App 指纹的定向风险越来越高。"即时意图 + 经授权 + 不留存"成为下一代方向。', options: { color: TXT, fontSize: 10.5 } }], { x: 0.7, y: 4.05, w: 9.1, h: 1.0 });
sec(s, '03', '为什么是现在'); page(s);

// ═══════════════ 10 一个账户 = 三通 ═══════════════
s = S(); title(s, '一个账户 = 三通（身份 / 资金 / 数据）', '传统平台把一家公司拆成两个客户：两套账号、资金出网、数据断裂');
table(s, 0.5, 1.25, 9.5, [{ w: 1.5 }, { w: 3.6 }, { w: 4.4 }], [
  ['', '传统平台', 'AppLink 一个 entity_id 双角色'],
  ['身份通', '两套账号、两套资质、两份合同', '一个 entity_id，接入一次两边同时能用'],
  ['资金通', '收益只能提现，投广告要重新充值', '变现收益 1:1.2 兑换投放额度（平台补贴 20%），钱不出网'],
  ['数据通', '转化数据不回流变现侧', '投放转化实时回流，反哺自己的 eCPM′ 定价——越投广告，自己的流量越值钱'],
], { fs: 10.5, rowH: 0.44, boldCols: [0] });
box(s, 0.5, 3.25, 9.5, 0.72, PANEL);
txt(s, [{ text: '"三通"才是双角色的价值：', options: { bold: true, color: CY } }, { text: '单个"既能变现又能投放"只是功能；资金与数据在同一个闭环里互相喂养，才是抄不走的结构。', options: { color: TXT } }], { x: 0.7, y: 3.4, w: 9.1, h: 0.45 });
box(s, 0.5, 4.15, 9.5, 1.0, DARK);
txt(s, [{ text: '竞品对照：要用同样能力，今天得同时接 聚合（MAX/TopOn）+ DSP + 归因（Adjust/AppsFlyer）+ 数据服务', options: { color: MUT, fontSize: 10.5 } }, { text: '\n四套系统 · 四份合同 · 四个数据孤岛，而且互不通气。AppLink 是一个账户、一份合同、一套账本。', options: { bold: true, color: GRN, fontSize: 11 } }], { x: 0.7, y: 4.3, w: 9.1, h: 0.8 });
sec(s, '04', '产品与客户准入'); page(s);

// ═══════════════ 11 四个模块 = 四个杠杆 ═══════════════
s = S(); title(s, '四个模块不是四个产品，是同一套引擎上的四个杠杆', '同一份身份、同一本账、同一份回流数据，被四个模块分别当成杠杆用');
const mods = [
  ['A · Launchpad 出海验证场', '获客杠杆', '新市场 / 新产品的第一批用户与真实数据', '¥2000 起，7 天出分市场报告', CY],
  ['B · 变现即获客（互推网络）', '留存杠杆', '用流量换用户、收益换额度，零现金起量', '三种关系：同主体额度 / 异主体互换 / 多 App 矩阵', GRN],
  ['C · eCPM′ 交付引擎', '效率杠杆', '同样的预算拿到更多量、更稳的成本', 'oCPI 超目标 20% 赔付（≥20 转化生效）', PUR],
  ['D · 合规意图 + 授权 OneID', '信任杠杆', '敢接广告、不怕投诉、过得了合规', '实时意图秒级过期，原文不出设备', AMB],
];
mods.forEach((m, i) => {
  const x = 0.5 + (i % 2) * 4.9, y = 1.25 + Math.floor(i / 2) * 1.55;
  box(s, x, y, 4.6, 1.4, DARK); bar(s, x, y, 1.4, m[4]);
  txt(s, [{ text: m[0], options: { bold: true, color: m[4], fontSize: 12 } }, { text: '　·　' + m[1], options: { color: MUT, fontSize: 10.5 } }], { x: x + 0.18, y: y + 0.1, w: 4.3, h: 0.3 });
  txt(s, [{ text: '替你撬动：', options: { bold: true, color: TXT, fontSize: 10 } }, { text: m[2], options: { color: TXT, fontSize: 10 } }], { x: x + 0.18, y: y + 0.45, w: 4.3, h: 0.4 });
  txt(s, [{ text: '关键事实：', options: { bold: true, color: MUT, fontSize: 9.5 } }, { text: m[3], options: { color: MUT, fontSize: 9.5 } }], { x: x + 0.18, y: y + 0.95, w: 4.3, h: 0.35 });
});
box(s, 0.5, 4.5, 9.5, 0.65, PANEL);
txt(s, [{ text: '另有：情报 SaaS 三件套（引流钩子，非收入线）｜ 公平竞价承诺（关联方同一条拍卖、同一套 eCPM′，月报可审计）', options: { color: MUT, fontSize: 10 } }], { x: 0.7, y: 4.65, w: 9.1, h: 0.4 });
sec(s, '04', '产品与客户准入'); page(s);

// ═══════════════ 12 客户准入清单 ═══════════════
s = S(); title(s, '客户准入清单：我们现在能接什么单、不能接什么单', '把边界讲清楚，冷启动才知道该挑谁——"随便拉个客户都能用"是误解');
table(s, 0.5, 1.22, 9.5, [{ w: 2.5 }, { w: 2.0 }, { w: 5.0 }], [
  ['投放单型', '状态', '依赖与说明'],
  ['CPM 品牌曝光', '✅ 现在就能接', '不依赖预估——唯一的"无模型依赖"单型'],
  ['CPC', '✅ 现在就能接', 'CTR 塔（v6 AUC 0.7629），主力单型'],
  ['oCPI（激活 / 注册）', '✅ 现在就能接', 'CVR 塔（AUC 0.6174）；累计 ≥20 转化才开赔付'],
  ['游戏 oROAS / LTV', '🟡 能预估、不能赔付', '规则版 LTV 代理已上线；赔付需 LTV 塔 + ≥20 转化'],
  ['次留 / 付费等深度转化', '🔄 2026 Q4', '0.x% 级稀疏目标，需更多真实样本'],
  ['AI 应用场景专属优化', '🔄 2026 Q4', '交互特征未进训练集；现并入通用 tools 类目（评分最低档）'],
  ['电商 GMV 预测', '❌ 2027', '缺价值预估与交易数据'],
], { fs: 10, rowH: 0.34 });
box(s, 0.5, 4.05, 9.5, 1.1, DARK);
txt(s, [{ text: '规则：', options: { bold: true, color: CY } }, { text: '① 冷启动只接"现在能服务"的单；② 不能接的单 = 下一批客户的接入前提（每接一个客户，都用它的真实日志换模型能力）；③ 不为了签单承诺做不到的优化目标。', options: { color: TXT, fontSize: 10.5 } }, { text: '\n一句话给客户："现在进来，我们保证你的预算花得明白；要我们保证 ROAS / LTV，等你的第一份回流日志进来，90 天内给答案。"', options: { color: MUT, fontSize: 10 } }], { x: 0.7, y: 4.2, w: 9.1, h: 0.9 });
sec(s, '04', '产品与客户准入'); page(s);

// ═══════════════ 13 品类 × 模型能力矩阵 ═══════════════
s = S(); title(s, '品类 × 模型能力矩阵：现在能服务谁，谁要等新塔', '模型能力 → 能接什么单型 → 能找什么客户。当前不需再挂新塔，最该做的是接通');
table(s, 0.5, 1.22, 9.5, [{ w: 2.6 }, { w: 1.9 }, { w: 2.4 }, { w: 2.6 }], [
  ['品类', '主流单型', '需要的能力', '结论'],
  ['AI 创作 / 生产力工具', 'oCPI', 'pCTR + pCVR', '✅ 现在就能服务（第一优先）'],
  ['中小工具 / 效率类', 'CPM / CPC', 'pCTR', '✅ 现在就能服务'],
  ['游戏（休闲 / 益智）', 'oCPI', 'pCTR + pCVR', '✅ 可接；oROAS 要等塔'],
  ['游戏（中重度）/ 订阅制 AI', 'oROAS', 'LTV 塔（同构）', '🟡 能预估、不能赔付'],
  ['电商 / 本地生活', 'oCPA / GMV', '价值预测 + 交易数据', '❌ 短期不接'],
  ['金融 / 教育 / B2B', '线索质量', '长周期归因 30–90 天', '❌ 短期不接'],
], { fs: 10, rowH: 0.33 });
box(s, 0.5, 3.6, 9.5, 1.55, DARK);
txt(s, [{ text: '与游戏同构、共用一个 LTV 塔的只有"订阅制 AI 应用"（都是长线回收问题）；电商 / 金融教育不是补塔能解决的。', options: { color: TXT, fontSize: 10.5 } }, { text: '\n接通清单（比挂新塔更紧迫）：', options: { bold: true, color: CY, fontSize: 11 } }, { text: '\n① AI 交互特征进训练集（9 个信号 ranking 侧已生效，模型离 Bayes 上限只差 0.2%，这是唯一有效提升路径）\n② eCPM′ 从双跑切正赛（ECPM_PRIME_RANK=1）　③ 接 MMP 补 D 因子归因回传　④ LTV 塔（等第一批客户续费日志）', options: { color: TXT, fontSize: 10 } }], { x: 0.7, y: 3.75, w: 9.1, h: 1.35 });
sec(s, '04', '产品与客户准入'); page(s);

// ═══════════════ 14 模型：一个底座三分支 ═══════════════
s = S(); title(s, '一个底座 · 三个公开集分支 · 真实日志微调', '公开集训分支与冷启动先验；上线必须用真实回流日志微调（provenance 守卫）');
table(s, 0.5, 1.22, 9.5, [{ w: 1.5 }, { w: 1.7 }, { w: 3.5 }, { w: 2.8 }], [
  ['分支', '数据集', '规模（训练日志实测）', '结果'],
  ['A · CTR 塔', 'Criteo', '训练 3,667 万 + 留出 917 万行，41.6M 参数', '留出 AUC(CTR) 0.6258（早停）'],
  ['B · CVR 塔', '阿里妈妈', '478,138 行，5.6M 参数，先验 p(cvr)=1.89%', '留出 AUC(CVR) 0.5992（早停）'],
  ['C · 双标签同源', '腾讯社交广告', '4 稀疏 + 3 稠密，无出价维度', 'click + conversion 同源'],
], { fs: 10, rowH: 0.36 });
box(s, 0.5, 2.75, 4.65, 2.35, DARK); bar(s, 0.5, 2.75, 2.35, GRN);
txt(s, [{ text: '生产模型 v6（真实回流日志）', options: { bold: true, color: GRN, fontSize: 12 } }, { text: '\n· AUC(CTR) 0.7629\n· AUC(CVR) 0.6174\n· ECE 0.0196 → 0.0197（Platt 校准）\n· LogLoss 0.5766 vs 基线 0.6882\n· Top10% lift 1.85×\n· 5 项 CI 门禁全过', options: { color: TXT, fontSize: 10.5 } }], { x: 0.7, y: 2.9, w: 4.3, h: 2.1 });
box(s, 5.35, 2.75, 4.65, 2.35, DARK); bar(s, 5.35, 2.75, 2.35, CY);
txt(s, [{ text: '离理论上限还有多远', options: { bold: true, color: CY, fontSize: 12 } }, { text: '\nAUC(CTR) 0.7629 / 上限 0.7641 → 达成率 99.8%\nAUC(CVR) 0.6174 / 上限 0.6354 → 达成率 97.2%', options: { color: TXT, fontSize: 10.5 } }, { text: '\n\n结论：现有特征已基本学尽，换数据集 / 加轮数都无效——唯一路径是新增有效特征（AI 交互特征）或更多样本。', options: { bold: true, color: AMB, fontSize: 10.5 } }], { x: 5.55, y: 2.9, w: 4.3, h: 2.1 });
sec(s, '05', '冷启动与增长'); page(s);

// ═══════════════ 15 冷启动三步走 ═══════════════
s = S(); title(s, '冷启动三步走：先跑通真实闭环，再接外部供需', '不采买流量，也不假设自有游戏——第一批客户自己就是供给方与需求方');
const steps = [
  ['1', '双角色开发者跑通真实闭环', '1–2 个月', '接入 6–10 家同一簇的双角色开发者（AI 创作 / 文本工具）：既是媒体也是广告主。零现金先转起来：簇内互补互换 + 收益 1:1.2 兑换额度。再拿 1–2 家真金白银跑通 竞价→扣费→归因→结算→对账。', CY],
  ['2', '接外部供给与需求', '3–4 个月', '供给侧：聚合自定义 Network 适配器接入外部应用（MAX / AdMob / LevelPlay；TopOn / TradPlus）。需求侧：接入外部 DSP / ADX。目标 eCPM +20–30%，自有流量占比 ≤20%。', PUR],
  ['3', '规模化', '5–6 个月', '销售拓展 + 开发者拓展 + 垂直聚焦（AI 创作 → 翻译 → 笔记 → 图像，不铺全品类）。目标：月消耗迈向 ¥1,000 万，毛利为正。', GRN],
];
steps.forEach((st, i) => {
  const y = 1.25 + i * 1.15;
  box(s, 0.5, y, 9.5, 1.02, DARK); bar(s, 0.5, y, 1.02, st[4]);
  txt(s, [{ text: st[0] + '　', options: { bold: true, color: st[4], fontSize: 20 } }, { text: st[1], options: { bold: true, color: TXT, fontSize: 13 } }, { text: '　' + st[2], options: { color: MUT, fontSize: 10.5 } }], { x: 0.72, y: y + 0.08, w: 9.1, h: 0.32 });
  txt(s, st[3], { x: 0.72, y: y + 0.42, w: 9.1, h: 0.55, fontSize: 10, color: MUT });
});
box(s, 0.5, 4.75, 9.5, 0.55, WARN);
txt(s, [{ text: '为什么这个顺序：先闭环后规模（否则每个数字都不可信）｜先交换后采买（零现金制造真实流量与样本）｜先一个簇后全品类（K_MIN 与互补边只存在于簇内）', options: { color: AMB, fontSize: 9.5 } }], { x: 0.7, y: 4.85, w: 9.1, h: 0.4 });
sec(s, '05', '冷启动与增长'); page(s);

// ═══════════════ 16 交换流量逻辑 ═══════════════
s = S(); title(s, '交换流量的逻辑：三种关系必须分开讲', '"关联"和"交换"混为一谈，是冷启动能不能讲通的分水岭');
table(s, 0.5, 1.22, 9.5, [{ w: 2.0 }, { w: 4.4 }, { w: 3.1 }], [
  ['关系', '怎么判定（代码实测）', '要不要交换流量'],
  ['① 同主体双角色', '弱信号加权 ≥4（邮箱同域 3 / 落地页域名 3 / 词根 2）；公共邮箱与保留域名不算证据', '不需要交换——自己给自己，零摩擦'],
  ['② 异主体互补', '互补命中 +0.45、同类竞争 −0.35、规模相近 +0.2、同地域 +0.1、质量 +0.1', '这才是"交换"：等值计价、双向建计划、按已投估值清算补差'],
  ['③ 同开发者多 App', '同一开发者体系内授权打通', '可交换，信任成本最低'],
], { fs: 10, rowH: 0.4 });
box(s, 0.5, 2.95, 9.5, 0.72, WARN);
txt(s, [{ text: '直接回答"交换是不是也得是关联企业"：恰恰相反。', options: { bold: true, color: AMB } }, { text: '"关联"服务额度通道（自己的收益变自己的预算）；"交换"要求对象不是同一主体、也不是同类竞争，而是场景相连的不同公司——安防 App ↔ 消防 App。', options: { color: TXT, fontSize: 10 } }], { x: 0.7, y: 3.05, w: 9.1, h: 0.55 });
box(s, 0.5, 3.85, 4.65, 1.3, DARK);
txt(s, [{ text: '行业关联网络效应', options: { bold: true, color: CY, fontSize: 11.5 } }, { text: '\n边数 ∝ N·k（线性），可达路径 ∝ N²（平方）。AI 应用天然成图：写作↔翻译↔语法↔笔记，一个接入即带来 4 条边。', options: { color: TXT, fontSize: 10 } }], { x: 0.7, y: 4.0, w: 4.3, h: 1.05 });
box(s, 5.35, 3.85, 4.65, 1.3, DARK);
txt(s, [{ text: '诚实现状（走查实测）', options: { bold: true, color: AMB, fontSize: 11.5 } }, { text: '\n双角色主体 2 ｜ 已见媒体 12 家 ｜ 互推 27 组 / ¥54,000。边太少，网络效应尚未显现——第一笔钱就是要把一个簇填到 K_MIN 以上。', options: { color: TXT, fontSize: 10 } }], { x: 5.55, y: 4.0, w: 4.3, h: 1.05 });
sec(s, '05', '冷启动与增长'); page(s);

// ═══════════════ 17 第一批客户画像 ═══════════════
s = S(); title(s, '第一批闭环客户：具体到细分场景', '五条硬筛选条件全部满足才进第一批；目标 = 安装 / 激活（oCPI 现在就能服务）');
table(s, 0.5, 1.22, 9.5, [{ w: 1.3 }, { w: 3.2 }, { w: 5.0 }], [
  ['优先级', '细分场景', '为什么是它'],
  ['P0 主簇', 'AI 写作 / 文本（简历求职信、商务邮件、营销文案、长文）', '任务链最长、信号维度最全（轮次 + 深度 + 编辑率 + 重试 + 导出）；"生成中"天然适配赞助提示位；互补边最多'],
  ['P1 同簇', 'AI 翻译 / 本地化', '任务完成后立刻出现"下一步"需求，与写作互补性最强'],
  ['P1 同簇', 'AI 笔记 / 知识管理', '"导出 / 协作 / 存储"是写作的自然下游，变现与互推双向成立'],
  ['P2 扩展', 'AI 图像 / 设计工具', '模态 = image，走结果页内嵌；信号维度少一档，故排后'],
  ['明确不做', '游戏、电商、金融、教育、大厂', '要么要新塔、要么没有对应数据、要么议价权不对等'],
], { fs: 10, rowH: 0.36 });
box(s, 0.5, 3.55, 4.65, 1.6, DARK); bar(s, 0.5, 3.55, 1.6, GRN);
txt(s, [{ text: '90 天四条验收条件', options: { bold: true, color: GRN, fontSize: 11.5 } }, { text: '\n① ≥1 家真钱跑通全链路\n② 簇内 ≥3 组互补互换成交（零现金）\n③ 回流日志 ≥5 万条带交互特征样本\n④ 簇内节点达 K_MIN（≥50）并出首份基准月报', options: { color: TXT, fontSize: 10 } }], { x: 0.7, y: 3.7, w: 4.3, h: 1.35 });
box(s, 5.35, 3.55, 4.65, 1.6, DARK); bar(s, 5.35, 3.55, 1.6, CY);
txt(s, [{ text: 'BD 路径（SDK 情报还没到当主路径的程度）', options: { bold: true, color: CY, fontSize: 11.5 } }, { text: '\nSDK 情报降级为调研工具（判断有没有自有流量、值不值得进第一批）；主路径改为开发者社区 + 出海工具链 + 品类垂直社群 + 老客户介绍。', options: { color: TXT, fontSize: 10 } }], { x: 5.55, y: 3.7, w: 4.3, h: 1.35 });
sec(s, '05', '冷启动与增长'); page(s);

// ═══════════════ 18 AppLovin 对标 + 机会主义 ═══════════════
s = S(); title(s, '对标 AppLovin：同一条路径，轻资产版本', '2026-06 Axon 已向全球电商广告主开放自助——但每个巨头动作都留下缺口');
table(s, 0.5, 1.22, 9.5, [{ w: 1.9 }, { w: 2.6 }, { w: 2.4 }, { w: 2.6 }], [
  ['阶段', 'AppLovin 做法', '本质', 'AppLink 的轻资产版'],
  ['冷启动供给', '收购游戏工作室', '用钱买第一方数据', '双角色开发者自供给（不假设自有游戏）'],
  ['全量竞价数据', 'MAX 聚合', '站交易中间看全量出价', 'SSP + 多 DSP 并发 + 二价清算'],
  ['模型闭环', 'AXON', '数据→预估→出价→回流', '9 层闭环 + ESMM + 校准，可审计'],
  ['归因可信', '收购 Adjust', '自掌度量', '对接 AppsFlyer / Adjust + holdout 增量双验'],
  ['需求获取', '销售 + 自助', '等广告主来', '意图引擎主动发现需求'],
], { fs: 9.5, rowH: 0.33 });
box(s, 0.5, 3.35, 9.5, 1.8, DARK);
txt(s, [{ text: '机会主义读法：它的每一次扩张都在替我们教育市场、留下客户、制造不信任', options: { bold: true, color: GRN, fontSize: 12 } }, { text: '\n① 把中小电商教育成"自助投放"用户 → 这批用户同时是媒体 → 双角色网络整批接走（它结构上接不了：两套体系 + 自有池优先）\n② 越往电商走，越证明"垂直场景深度"比"全行业覆盖"值钱 → 我们在 AI 应用的阶段深度它没有\n③ 卖游戏工作室、收购 Adjust → 中立性缺口出现：广告主需要不跟它抢生意的第三方做基准与归因', options: { color: TXT, fontSize: 10 } }, { text: '\n\n结论：站在缺口里，而不是撞墙。', options: { bold: true, color: AMB, fontSize: 11 } }], { x: 0.7, y: 3.5, w: 9.1, h: 1.6 });
sec(s, '06', '竞争与护城河'); page(s);

// ═══════════════ 19 竞争分层 + 国内 ═══════════════
s = S(); title(s, '国内不能照搬 AppLovin：三根支柱逐条不成立', '大厂垄断公开流量市场，但不垄断中小开发者关系、簇内互换与中立基准');
table(s, 0.5, 1.22, 9.5, [{ w: 2.4 }, { w: 3.4 }, { w: 3.7 }], [
  ['AppLovin 支柱', '国内现实', '结论'],
  ['自有游戏工作室', '我们没有也不假设自有游戏资产', '这根支柱不用——改用双角色开发者第一方日志'],
  ['MAX 聚合（供给侧）', '供给侧被大厂聚合把持（TopOn / TradPlus / GroMore / 芒果）', '正面抢胜率低，只做适配器共存'],
  ['AXON（模型）', '国内有字节、腾讯、阿里的成熟引擎', '拼通用模型毫无胜算'],
], { fs: 10, rowH: 0.4 });
box(s, 0.5, 2.85, 9.5, 1.05, PANEL);
txt(s, [{ text: '可走通的变体：', options: { bold: true, color: GRN, fontSize: 12 } }, { text: '不碰公开流量市场，先做"行业簇内双边网络 + 中立服务（基准 / 归因 / 增量）"——簇内闭环对巨头的结构性不敏感；等簇内密度起来，再逐步接外部供给。', options: { color: TXT, fontSize: 10.5 } }], { x: 0.7, y: 3.0, w: 9.1, h: 0.85 });
box(s, 0.5, 4.05, 9.5, 1.1, DARK);
txt(s, [{ text: '对比矩阵（节选）', options: { bold: true, color: CY, fontSize: 11 } }, { text: '\n起投门槛：巨头门槛低学习期长 ｜ AppLovin 偏游戏中大预算 ｜ AppLink ¥2,000 起、7 天出报告\n效果证明：巨头与 AppLovin 均为单方报表 ｜ AppLink 增量测试 + 双端账本\n打扰成本内化：巨头无 ｜ AppLovin 无 ｜ AppLink UX_cost 进 eCPM′ 排序', options: { color: TXT, fontSize: 10 } }], { x: 0.7, y: 4.2, w: 9.1, h: 0.9 });
sec(s, '06', '竞争与护城河'); page(s);

// ═══════════════ 20 商业模式 ═══════════════
s = S(); title(s, '商业模式：交易抽成为主，净额法确认', '唯一规模化收入线是交易抽成；情报与验证包是获客钩子，不是收入');
box(s, 0.5, 1.25, 4.65, 1.7, DARK); bar(s, 0.5, 1.25, 1.7, GRN);
txt(s, [{ text: '收入线（唯一规模化）', options: { bold: true, color: GRN, fontSize: 12 } }, { text: '\n交易抽成 20–30%（媒体分成 70–80%）\n净额法（代理）确认 = 消耗 × 抽成\n二价清算 · 广告主预付实时扣费 · 媒体月结\nS2S HMAC 签收回执为结算唯一权威', options: { color: TXT, fontSize: 10.5 } }], { x: 0.7, y: 1.4, w: 4.3, h: 1.45 });
box(s, 5.35, 1.25, 4.65, 1.7, PANEL); bar(s, 5.35, 1.25, 1.7, MUT);
txt(s, [{ text: '获客产品（非收入）', options: { bold: true, color: MUT, fontSize: 12 } }, { text: '\n情报 SaaS 三件套：KPI 是注册与激活数\n验证包 ¥2,000 起（含投放额度）\n20% 兑换补贴记 SUBSIDY，计入 CAC，不确认为收入', options: { color: TXT, fontSize: 10.5 } }], { x: 5.55, y: 1.4, w: 4.3, h: 1.45 });
table(s, 0.5, 3.15, 9.5, [{ w: 3.1 }, { w: 2.1 }, { w: 2.1 }, { w: 2.2 }], [
  ['单位经济（驱动模型，基准情景）', '2027', '2028', '2029'],
  ['年底月消耗', '¥1,000 万', '¥2,500 万', '¥6,000 万'],
  ['交易收入（抽成 25%）', '¥1,350 万', '¥6,048 万', '¥1.55 亿'],
  ['净利', '+¥474 万', '+¥3,060 万', '+¥1.02 亿'],
], { fs: 10, rowH: 0.34 });
txt(s, '驱动模型：年 GMV = 年内平均月活投放账户 × 户均月消耗 × 12。敏感性：若 2027 月消耗仅 ¥500 万，全年净亏约 ¥195 万，里程碑顺延但资金仍覆盖 18 个月。', { x: 0.5, y: 4.65, w: 9.5, h: 0.5, fontSize: 9.5, color: MUT });
sec(s, '07', '商业模式与融资'); page(s);

// ═══════════════ 21 融资 ═══════════════
s = S(); title(s, '天使轮融资：¥1,500 万 / 18 个月', '资金用途与里程碑逐项对齐；第一批仅 6–10 家 AI 创作工具客户起步');
const use = [['研发', '45%', '¥675 万'], ['流量与补贴', '25%', '¥375 万'], ['增长与运营', '20%', '¥300 万'], ['合规与储备', '10%', '¥150 万']];
use.forEach((u, i) => {
  const x = 0.5 + i * 2.4;
  box(s, x, 1.25, 2.2, 1.0, DARK); bar(s, x, 1.25, 1.0, CY);
  txt(s, [{ text: u[0], options: { color: MUT, fontSize: 10 } }, { text: '\n' + u[1], options: { bold: true, color: CY, fontSize: 18 } }, { text: '\n' + u[2], options: { color: TXT, fontSize: 10.5 } }], { x: x + 0.18, y: 1.35, w: 1.9, h: 0.85 });
});
box(s, 0.5, 2.45, 4.65, 1.5, DARK); bar(s, 0.5, 2.45, 1.5, GRN);
txt(s, [{ text: '里程碑（18 个月）', options: { bold: true, color: GRN, fontSize: 12 } }, { text: '\n· 500 家双角色账户\n· 月消耗 ¥1,000 万\n· 验证包转化 ≥ 30%\n· 毛利为正，单位经济跑通', options: { color: TXT, fontSize: 10.5 } }], { x: 0.7, y: 2.6, w: 4.3, h: 1.25 });
box(s, 5.35, 2.45, 4.65, 1.5, WARN); bar(s, 5.35, 2.45, 1.5, AMB);
txt(s, [{ text: '止损线（写进 BP）', options: { bold: true, color: AMB, fontSize: 12 } }, { text: '\n3 个月内拿不到 1 个真实付费广告主 → 转技术授权 / 白牌输出，不续烧。\n\n连续 2 季度毛利 < 15% → 暂停额度补贴、上调抽成。', options: { color: TXT, fontSize: 10.5 } }], { x: 5.55, y: 2.6, w: 4.3, h: 1.25 });
box(s, 0.5, 4.15, 9.5, 1.0, PANEL);
txt(s, [{ text: '团队（≤5 人）', options: { bold: true, color: CY, fontSize: 11.5 } }, { text: '\n李欢在岗（唯一全职）｜CTO、增长招募中｜合规顾问外部化。这是当前最大的执行风险，已单列 R6：6 个月内招不到 CTO → 改外包 + 顾问制。', options: { color: TXT, fontSize: 10.5 } }], { x: 0.7, y: 4.3, w: 9.1, h: 0.8 });
sec(s, '07', '商业模式与融资'); page(s);

// ═══════════════ 22 尾页 ═══════════════
s = S();
s.addText('广告不再强行插入，', { x: 0.6, y: 1.9, w: 9, h: 0.5, fontSize: 26, bold: true, color: CY, fontFace: F });
s.addText('而是在被需要的时刻抵达。', { x: 0.6, y: 2.45, w: 9, h: 0.5, fontSize: 26, bold: true, color: CY, fontFace: F });
s.addText('AppLink · 下一代广告基础设施 · AI 驱动的程序化广告平台', { x: 0.6, y: 3.2, w: 9, h: 0.4, fontSize: 13, color: MUT, fontFace: F });
s.addText('2026.10 · dellai.xyz', { x: 0.6, y: 3.6, w: 9, h: 0.35, fontSize: 12, color: MUT, fontFace: F });
box(s, 0.6, 4.3, 9.25, 0.75, WARN);
txt(s, [{ text: '数字纪律：', options: { bold: true, color: AMB } }, { text: '凡"已上线"可当场验证；凡"预测"标注状态与时间点；不拿未发生的数字换估值。', options: { color: TXT, fontSize: 11 } }], { x: 0.8, y: 4.45, w: 8.9, h: 0.5 });
page(s);

const out = process.argv[2] || 'AppLink_BP_路演_v9.pptx';
p.writeFile({ fileName: out }).then(f => console.log('生成成功: ' + f + '（' + PN + ' 页）'));
