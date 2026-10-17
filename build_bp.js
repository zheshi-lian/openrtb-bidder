// AppLink 天使轮 BP v3
// 与 v2 的核心差异：
//   ① 主体改为【对标 AppLovin 讲清平台逻辑】——情报工具降为 1 页引子，只随手演示
//   ② 补入团队页（COO 李欢真实履历；CEO/CTO 简历未提供，明确留空不编造）
//   ③ 技术状态按实测校准：docx 声称"竞价 p99 ≤ 50ms"，本次实测单请求 152ms、
//      100 并发 p50 4734ms —— 该条改为"待达标"，避免路演被当场问住
const PptxGenJS = require('pptxgenjs');
const p = new PptxGenJS();
p.layout = 'LAYOUT_16x9';
p.author = 'AppLink';
p.title = 'AppLink 天使轮路演';

const BG='0B1020', PANEL='16203A', LINE='26355C', DARK='101A33', WARN='241A10';
const CY='38BDF8', GRN='34D399', AMB='FBBF24', TXT='E8EEFC', MUT='93A3C4', RED='F87171', PUR='A78BFA';
const F = 'Microsoft YaHei';
const S = () => { const s = p.addSlide(); s.background = { color: BG }; return s; };
function title(s, t, sub) {
  s.addText(t, { x:0.5, y:0.28, w:9.5, h:0.48, fontSize:24, bold:true, color:CY, fontFace:F });
  if (sub) s.addText(sub, { x:0.5, y:0.8, w:9.5, h:0.4, fontSize:12, color:MUT, fontFace:F });
}
function box(s,x,y,w,h,fill){ s.addShape(p.ShapeType.rect,{x,y,w,h,fill:{color:fill||PANEL},line:{color:LINE,width:1},rectRadius:0.03}); }
function bar(s,x,y,h,c){ s.addShape(p.ShapeType.rect,{x,y,w:0.055,h,fill:{color:c}}); }
function txt(s,t,o){ s.addText(t,Object.assign({fontFace:F,color:TXT,fontSize:11.5,valign:'top'},o||{})); }
let _PN = 0;
function page(s){ _PN++; s.addText(_PN + ' / ' + _TOTAL,{x:9.0,y:5.62,w:0.5,h:0.28,fontSize:9.5,color:MUT,align:'right',fontFace:F}); }
let _TOTAL = 18;

// ═══════════ 1 封面 ═══════════
let s = S();
s.addText('AppLink', { x:0.6, y:1.15, w:9, h:0.85, fontSize:42, bold:true, color:CY, fontFace:F });
s.addText('AI 应用增长网络', { x:0.6, y:2.0, w:9, h:0.45, fontSize:21, color:TXT, fontFace:F });
s.addText('帮新产品 7 天内用小预算拿到真实市场数据，同时把自己的流量换成别人的用户。', { x:0.6, y:2.5, w:9, h:0.42, fontSize:13.5, color:MUT, fontFace:F });
box(s,0.6,3.2,2.95,1.15,DARK);
txt(s,[{text:'¥299 / 7 天',options:{bold:true,color:GRN,fontSize:15}},{text:'标准验证包，出分市场报告',options:{color:MUT,fontSize:10.5}}],{x:0.75,y:3.35,w:2.7,h:0.9});
box(s,3.75,3.2,2.95,1.15,DARK);
txt(s,[{text:'一个账户 · 双角色',options:{bold:true,color:GRN,fontSize:15}},{text:'既是媒体又是广告主',options:{color:MUT,fontSize:10.5}}],{x:3.9,y:3.35,w:2.7,h:0.9});
box(s,6.9,3.2,2.95,1.15,DARK);
txt(s,[{text:'eCPM′ 交付引擎',options:{bold:true,color:GRN,fontSize:15}},{text:'从"比价格"到"比交付"',options:{color:MUT,fontSize:10.5}}],{x:7.05,y:3.35,w:2.7,h:0.9});
box(s,0.6,4.55,9.25,0.75,WARN);
txt(s,[
  {text:'天使轮 · 2026.10.14',options:{bold:true,color:AMB,fontSize:13}},
  {text:'    融资 ¥1,500 万 / 18 个月 · 目标：500 家双角色开发者、月消耗 ¥1,000 万、贡献毛利为正',options:{color:TXT,fontSize:11.5}},
],{x:0.8,y:4.68,w:8.9,h:0.5});
page(s);

// ═══════════ 2 一页结论 ═══════════
s = S(); title(s,'一页看完','难的部分已经做完并在验证；钱要花在分发与真实需求方上');
const facts=[
 ['竞价引擎','OpenRTB 2.6 多 DSP 聚合 · 二价清算 · 反作弊 · 节奏控制 · 品牌安全 pre-bid 屏蔽',GRN],
 ['效果模型','ESMM 多目标预估（pCTR × pCVR × pLTV），留出集 AUC 0.7629，在线≈离线 skew 0',GRN],
 ['情报能力','app-ads.txt + 商店元数据实时抓取，对任意 App 生效，不依赖自有客户',GRN],
 ['治理与账本','S2S HMAC 双端账本 · 三角色数据隔离 · 申诉/工单链路 · 假数据自动识别',GRN],
 ['移动 SDK','iOS / Android SDK 尚未发布，当前以 Web + OpenRTB 接入为主',AMB],
 ['真实需求方','外部 DSP 目前为本地模拟实现，eCPM 不是市场价',AMB],
 ['竞价延迟','实测单请求 152ms；100 并发 p50 超出 tmax。行业目标 <100ms',AMB],
 ['真实客户','0 家付费客户、0 家接入媒体',AMB],
];
facts.forEach((f,i)=>{
  const y=1.32+i*0.53;
  box(s,0.5,y,9.5,0.45,i<4?DARK:WARN); bar(s,0.5,y,0.45,f[2]);
  txt(s,f[0],{x:0.68,y:y+0.06,w:1.55,h:0.34,bold:true,color:f[2],fontSize:11.5});
  txt(s,f[1],{x:2.3,y:y+0.07,w:7.55,h:0.34,fontSize:10.5});
});
page(s);

// ═══════════ 3 问题：双边冷启动 ═══════════
s = S(); title(s,'冷启动是广告平台的头号死因','三方互相等待，谁先动谁吃亏');
const rows=[
 ['新媒体（小 App）','流量小、无历史数据','填充率低、eCPM 低','接入后收益不足，流失'],
 ['新广告主（小预算）','预算小、无转化数据','模型学习期跑不完','成本不可控，停投'],
 ['新平台（我们自己）','两边互相等待','鸡生蛋','无法起量'],
];
rows.forEach((r,i)=>{
  const y=1.3+i*0.82;
  box(s,0.5,y,9.5,0.72,i===2?WARN:DARK); bar(s,0.5,y,0.72,i===2?AMB:CY);
  txt(s,r[0],{x:0.68,y:y+0.2,w:2.2,h:0.34,bold:true,color:i===2?AMB:TXT,fontSize:12});
  txt(s,r[1],{x:3.0,y:y+0.06,w:2.3,h:0.62,fontSize:10.5});
  txt(s,r[2],{x:5.4,y:y+0.06,w:1.9,h:0.62,fontSize:10.5,color:MUT});
  txt(s,r[3],{x:7.45,y:y+0.06,w:2.4,h:0.62,fontSize:10.5,color:RED});
});
txt(s,[{text:'角色',options:{bold:true,color:CY,fontSize:10.5}},{text:'　　困境　　　　　　→ 平台结果　　　　→ 最终结局',options:{color:CY,fontSize:10.5}}],{x:0.68,y:1.02,w:9,h:0.26});
box(s,0.5,3.95,9.5,1.35,DARK);
txt(s,[
  {text:'为什么"低门槛 + 透明"破不了这个局',options:{bold:true,color:CY,fontSize:13}},
  {text:'\n门槛低只解决"进来"，不解决"有收益"。媒体进来发现没广告可展示，照样流失；',options:{fontSize:11.5}},
  {text:'广告主进来发现跑不出数据，照样停投。\n',options:{fontSize:11.5}},
  {text:'必须有机制让"每一个新接入者同时贡献供给和需求"——这正是 AppLovin 做成的原因，也是我们设计的起点。',options:{fontSize:11.5,color:GRN}},
],{x:0.7,y:4.08,w:9.1,h:1.1});
page(s);

// ═══════════ 4 对标 AppLovin（主体页）═══════════
s = S(); title(s,'对标 AppLovin：平台的主体逻辑','它用十年走通的路径，我们按同样逻辑设计，但换一个起点');
// 左：AppLovin 路径
box(s,0.5,1.25,4.6,3.5,DARK);
txt(s,[
  {text:'AppLovin 的实际路径',options:{bold:true,color:CY,fontSize:13.5}},
  {text:'\n① 自有游戏矩阵起步',options:{bold:true,fontSize:11.5,color:TXT}},
  {text:'Clash 系列等自有产品 → 自有供给，不求人',options:{fontSize:10.5,color:MUT}},
  {text:'\n② 做 MAX 聚合工具',options:{bold:true,fontSize:11.5,color:TXT}},
  {text:'把外部媒体的流量也接进来，供给规模变大',options:{fontSize:10.5,color:MUT}},
  {text:'\n③ 用交易数据建效果模型',options:{bold:true,fontSize:11.5,color:TXT}},
  {text:'AXON：从"谁出价高"变成"谁能带来付费用户"',options:{fontSize:10.5,color:MUT}},
  {text:'\n④ 双边规模 → 开放成广告平台',options:{bold:true,fontSize:11.5,color:TXT}},
  {text:'AppDiscovery 对外售卖，2021 年上市',options:{fontSize:10.5,color:MUT}},
  {text:'\n关键：每款新游戏上线，同时给网络增加一份供给和一份需求。',options:{fontSize:10.5,color:GRN}},
],{x:0.7,y:1.38,w:4.25,h:3.25});
// 右：AppLink 对应
box(s,5.35,1.25,4.65,3.5,PANEL);
txt(s,[
  {text:'AppLink 的对应设计',options:{bold:true,color:GRN,fontSize:13.5}},
  {text:'\n① 没有自有游戏 → 用验证场造双边',options:{bold:true,fontSize:11.5,color:TXT}},
  {text:'Launchpad：开发者付费买报告，同时默认接入 SDK',options:{fontSize:10.5,color:MUT}},
  {text:'\n② 同一账户双角色',options:{bold:true,fontSize:11.5,color:TXT}},
  {text:'每个客户同时是媒体和广告主，接入即双边',options:{fontSize:10.5,color:MUT}},
  {text:'\n③ 收益可兑换投放额度（1:1.2）',options:{bold:true,fontSize:11.5,color:TXT}},
  {text:'变现收入留在网络内循环，不必等外部广告主先到位',options:{fontSize:10.5,color:MUT}},
  {text:'\n④ 互推交换：同类目互补产品流量互换',options:{bold:true,fontSize:11.5,color:TXT}},
  {text:'无现金也能获客；外部流量 OpenRTB 采买保底',options:{fontSize:10.5,color:MUT}},
  {text:'\n⑤ eCPM′ 交付引擎 + 合规意图 / 授权 OneID',options:{bold:true,fontSize:11.5,color:TXT}},
  {text:'把效果排序做成可解释、可赔付；定向做成合规替代',options:{fontSize:10.5,color:MUT}},
],{x:5.55,y:1.38,w:4.3,h:3.25});
box(s,0.5,4.92,9.5,0.62,WARN);
txt(s,[
  {text:'诚实的差异：',options:{bold:true,color:AMB,fontSize:11.5}},
  {text:'AppLovin 有十年数据与规模，我们没有。我们不正面竞争——定位是"第二投放渠道 + 验证工具"，先服务大平台服务不好的人群。',options:{color:TXT,fontSize:11}},
],{x:0.7,y:5.02,w:9.1,h:0.45});
page(s);

// ═══════════ 5 产品总览 ═══════════
s = S(); title(s,'一个账户 × 四个模块','全部跑在同一个已上线的竞价引擎上');
const mods=[
 ['A','Launchpad 验证场','填 App 链接 → AI 生成多语言素材、推荐测试市场 → ¥299 跑 7 天 → 出分市场报告','把"验证需求"变成可购买的标准产品，而不是一个要学习的广告后台',GRN,'种子期主入口'],
 ['B','变现即获客 · 互推网络','同一账户双角色；收益 1:1.2 兑换投放额度；同类目互补产品流量互换','每接入 1 个开发者，网络同时多一份供给和一份需求',GRN,'破冷启动核心'],
 ['C','eCPM′ 交付引擎','排序同时看效果、质量、交付能力与合规，不只比价格','对 oCPI/oCPA 提供成本超标赔付，把"透明"升级为"可交付"',AMB,'差异化'],
 ['D','合规实时意图 + 授权 OneID','请求发生时实时推理意图、秒级过期不留存；授权登录 ID 加盐哈希打通多产品','对"监听式精准广告"的合规替代，是下一代基础设施方向',AMB,'结构性机会'],
];
mods.forEach((m,i)=>{
  const y=1.28+i*1.02;
  box(s,0.5,y,9.5,0.92,i<2?DARK:PANEL); bar(s,0.5,y,0.92,m[4]);
  s.addText(m[0],{x:0.62,y:y+0.24,w:0.5,h:0.45,fontSize:17,bold:true,color:m[4],align:'center',fontFace:F});
  txt(s,m[1],{x:1.2,y:y+0.08,w:2.35,h:0.8,bold:true,color:TXT,fontSize:12});
  txt(s,m[2],{x:3.65,y:y+0.06,w:3.35,h:0.82,fontSize:10,color:MUT});
  txt(s,m[3],{x:7.15,y:y+0.06,w:2.7,h:0.82,fontSize:10,color:m[4]});
});
box(s,0.5,5.42,9.5,0.5,DARK);
txt(s,[{text:'设计原则：',options:{bold:true,color:CY,fontSize:11}},{text:'LLM 只走慢路径（素材、画像、报告），绝不进入竞价热路径——热路径要的是确定性延迟，不是智能。',options:{color:TXT,fontSize:11}}],{x:0.7,y:5.5,w:9.1,h:0.36});
page(s);

// ═══════════ 6 模块 A：Launchpad ═══════════
s = S(); title(s,'模块 A · Launchpad 验证场','先交付一份能改变决策的报告，再承接后续预算');
const steps=[
 ['01','定义测试','选定客户类型、目的市场与决策问题；事先约定预算与最低样本量'],
 ['02','小额试投','标准验证包 ¥299 / 49 USD（含投放额度），7 天跑完；外部流量 OpenRTB 采买保底'],
 ['03','交付证据','分市场 CTR、CPI、次日留存、付费转化、卖点 A/B 结论；MMP / SKAN 回传保证可信'],
 ['04','决定扩量','样本不足只报告观察；只有复投与单位经济成立，才产品化扩量'],
];
steps.forEach((st,i)=>{
  const y=1.3+i*0.78;
  box(s,0.5,y,9.5,0.68,DARK); bar(s,0.5,y,0.68,CY);
  txt(s,st[0],{x:0.68,y:y+0.16,w:0.6,h:0.36,bold:true,color:CY,fontSize:15});
  txt(s,st[1],{x:1.4,y:y+0.18,w:1.7,h:0.34,bold:true,color:TXT,fontSize:12});
  txt(s,st[2],{x:3.2,y:y+0.16,w:6.6,h:0.4,fontSize:10.5});
});
box(s,0.5,4.55,4.6,1.5,PANEL);
txt(s,[
  {text:'客户是谁',options:{bold:true,color:CY,fontSize:12.5}},
  {text:'\n1–20 人中国 AI 应用 / 工具类团队，产品面向海外，月投放预算 ¥3,000–50,000。\n',options:{fontSize:10.5}},
  {text:'需求最痛、创始人直接买单、天然双角色、社区集中便于获客。',options:{fontSize:10.5,color:GRN}},
],{x:0.7,y:4.68,w:4.25,h:1.25});
box(s,5.4,4.55,4.6,1.5,PANEL);
txt(s,[
  {text:'首批市场顺序',options:{bold:true,color:CY,fontSize:12.5}},
  {text:'\n东南亚 / 拉美（获量成本低、试错快）→ 中东 / 欧美（高 ARPU）\n',options:{fontSize:10.5}},
  {text:'先在便宜市场把方法论跑通，再进贵市场收钱。',options:{fontSize:10.5,color:GRN}},
],{x:5.6,y:4.68,w:4.25,h:1.25});
page(s);

// ═══════════ 7 模块 B：互推网络 ═══════════
s = S(); title(s,'模块 B · 变现即获客','这是破冷启动的机制核心：每个客户同时是买卖双方');
const mech=[
 ['双角色账户','同一账户既能变现（接 SDK 展示广告）也能投放（建计划买量）。接入一次，两边都成立。'],
 ['收益兑换额度','变现收入可提现，也可按 1:1.2 兑换成投放额度（平台补贴 20%）。资金留在网络内循环，不依赖外部广告主先到位。'],
 ['互推交换','同类目、不直接竞争的产品之间按价值等值交换展示（AI 写作 ↔ AI 翻译）。无现金也能获客。'],
 ['矩阵推荐','基于上下文与品类相关性，在网络内推荐互补产品，提升双方转化率。'],
];
mech.forEach((m,i)=>{
  const y=1.3+i*0.88;
  box(s,0.5,y,9.5,0.78,DARK); bar(s,0.5,y,0.78,GRN);
  txt(s,m[0],{x:0.7,y:y+0.22,w:2.1,h:0.36,bold:true,color:GRN,fontSize:12.5});
  txt(s,m[1],{x:2.95,y:y+0.1,w:6.85,h:0.62,fontSize:10.5});
});
box(s,0.5,4.95,9.5,1.0,PANEL);
txt(s,[
  {text:'为什么这能破局',options:{bold:true,color:CY,fontSize:13}},
  {text:'\n传统平台的两难是"先有广告主还是先有媒体"。双角色 + 额度兑换让这个问题消失：',options:{fontSize:11.5}},
  {text:'每接入 1 个开发者，网络同时增加一份供给和一份需求；早期即使外部广告主不足，互推和兑换额度也能让媒体有收益、广告主有量。',options:{fontSize:11.5,color:GRN}},
],{x:0.7,y:5.08,w:9.1,h:0.78});
page(s);

// ═══════════ 8 模块 C：eCPM′ ═══════════
s = S(); title(s,'模块 C · eCPM′ 交付引擎','从"比谁出价高"到"比谁能真把用户交付出去"');
box(s,0.5,1.25,9.5,0.72,DARK);
s.addText('eCPM′ = Bid × pCTR × pCVR × 1000 × Q × D × C − UX_cost',
  { x:0.7, y:1.36, w:9.1, h:0.5, fontSize:15, bold:true, color:CY, align:'center', fontFace:'Consolas' });
const fac=[
 ['Bid × pCTR × pCVR','支持 CPM / CPC / oCPI / oCPA，统一折算到千次展示价值','✅ 已上线（ESMM 三塔）'],
 ['Q 质量度','素材质量、落地页体验、服务可信度','✅ 已上线'],
 ['D 交付系数','预算消耗进度（pacing）、成本达标概率、归因回传完整度','🔄 2026 Q4'],
 ['C 合规系数','品牌安全、授权状态、素材合规','🟡 GARM 分层已上线'],
 ['UX_cost 体验成本','频次、打扰度、对媒体留存的负面影响','📋 2027 Q1'],
];
fac.forEach((f,i)=>{
  const y=2.12+i*0.58;
  box(s,0.5,y,9.5,0.5,i<2?DARK:PANEL); bar(s,0.5,y,0.5,i<2?GRN:AMB);
  txt(s,f[0],{x:0.68,y:y+0.1,w:2.5,h:0.32,bold:true,color:i<2?GRN:AMB,fontSize:11});
  txt(s,f[1],{x:3.3,y:y+0.1,w:4.35,h:0.32,fontSize:10});
  txt(s,f[2],{x:7.8,y:y+0.1,w:2.05,h:0.32,fontSize:10,color:i<2?GRN:AMB});
});
box(s,0.5,5.1,9.5,0.85,WARN);
txt(s,[
  {text:'交付承诺：',options:{bold:true,color:AMB,fontSize:12}},
  {text:'对 oCPI / oCPA 计划提供"成本超出目标 20% 以上部分赔付额度"的保障（达到最低转化量后生效）——把"透明"升级为"可交付"。',options:{color:TXT,fontSize:11}},
  {text:'\n这不是营销话术，是写进合同的条款。团队过去在效果广告领域做过同类产品（见团队页）。',options:{color:MUT,fontSize:10.5}},
],{x:0.7,y:5.2,w:9.1,h:0.68});
page(s);

// ═══════════ 9 模块 D：合规意图 ═══════════
s = S(); title(s,'模块 D · 合规实时意图 + 授权式 OneID','对"监听式精准广告"的合规替代，是新平台的结构性机会');
box(s,0.5,1.25,4.6,2.35,DARK);
txt(s,[
  {text:'原则：只用当下的意图',options:{bold:true,color:CY,fontSize:13}},
  {text:'\n· 请求发生时，基于上下文信号（页面/对话主题、App 类目、时段、粗粒度地区）实时推理意图',options:{fontSize:10.5}},
  {text:'· 推理结果秒级过期，不写入长期画像',options:{fontSize:10.5}},
  {text:'· 端侧提取意图标签再上报，原文不出设备',options:{fontSize:10.5}},
  {text:'· 红线：不用麦克风监听、剪贴板读取、应用列表扫描；指纹仅用于反作弊与频控，不用于跨 App 定向',options:{fontSize:10.5,color:RED}},
],{x:0.7,y:1.38,w:4.25,h:2.1});
box(s,5.4,1.25,4.6,2.35,DARK);
txt(s,[
  {text:'授权式 OneID',options:{bold:true,color:CY,fontSize:13}},
  {text:'\n· 以用户授权的登录 ID（加盐哈希）+ 媒体一方 ID 为主键',options:{fontSize:10.5}},
  {text:'· 打通同一开发者旗下多个产品与双角色账户',options:{fontSize:10.5}},
  {text:'· 跨主体匹配只在数据净室内完成，仅输出聚合结果',options:{fontSize:10.5}},
  {text:'· 每次定向记录使用了哪些信号、授权依据，可向广告主、媒体和监管出示',options:{fontSize:10.5,color:GRN}},
],{x:5.6,y:1.38,w:4.25,h:2.1});
box(s,0.5,3.75,9.5,1.0,PANEL);
txt(s,[
  {text:'为什么这是窗口期',options:{bold:true,color:AMB,fontSize:13}},
  {text:'\nPIPL、GDPR、Apple ATT 与国内算法推荐、生成式 AI 管理规定持续收紧。依赖麦克风监听、应用列表扫描、跨 App 指纹追踪的定向方式风险越来越高。',options:{fontSize:11}},
  {text:'"基于即时意图、经授权、不留存"是下一代广告基础设施的方向——大平台船大难掉头，这是新平台少有的结构性机会。',options:{fontSize:11,color:GRN}},
],{x:0.7,y:3.88,w:9.1,h:0.78});
box(s,0.5,4.9,9.5,1.05,DARK);
txt(s,[
  {text:'对外一句话',options:{bold:true,color:CY,fontSize:12}},
  {text:'\n广告主获得接近"意图定向"的效果，媒体和用户获得合规保障——两头都不必妥协。',options:{fontSize:11.5,color:TXT}},
],{x:0.7,y:5.0,w:9.1,h:0.85});
page(s);

// ═══════════ 数据飞轮 ═══════════
s = S(); title(s,'数据飞轮：为什么越用越准','模型不是上线那天定死的——每一笔预算的复盘都在改进下一次出价');
const fly = [
 ['① 授权信号回流','只用授权事件（点击 / 转化 / 付费），按市场与产品打标，30 秒内回到线'],
 ['② 在线增量更新','ESMM 三塔持续吸收新样本；冷启动新产品用 LLM 读 App 内容给出初始人群与出价先验'],
 ['③ 定期校准','预估概率每 30 分钟做一次温度缩放校准，保证 pCTR 报出来的数可用于预算决策'],
 ['④ 复盘进入下一次出价','验证报告把"哪个市场、什么卖点有效"写回模型与素材库，下一位客户直接受益'],
];
fly.forEach((f,i)=>{
  const y=1.3+i*0.72;
  box(s,0.5,y,9.5,0.62,DARK); bar(s,0.5,y,0.62,GRN);
  txt(s,f[0],{x:0.7,y:y+0.15,w:2.4,h:0.34,bold:true,color:GRN,fontSize:12});
  txt(s,f[1],{x:3.25,y:y+0.06,w:6.55,h:0.54,fontSize:10.5});
});
// 飞轮闭环示意
box(s,0.5,4.35,9.5,0.85,PANEL);
s.addText('更多客户 → 更多授权数据 → 更准的预估与报告 → 更高转化与留存 → 更多客户',
  { x:0.7, y:4.5, w:9.1, h:0.5, fontSize:14, bold:true, color:CY, align:'center', fontFace:F });
box(s,0.5,5.35,9.5,0.78,WARN);
txt(s,[
  {text:'为什么这是护城河而不是功能：',options:{bold:true,color:AMB,fontSize:11.5}},
  {text:'单点能力（竞价、预估、报告）都能被复制；但"各市场 CPI / 留存 / 付费率基准"这类数据只能靠真实交易一单一单攒出来，后来者没有捷径。',options:{color:TXT,fontSize:10.5}},
],{x:0.7,y:5.44,w:9.1,h:0.62});
page(s);

// ═══════════ 技术基础 ═══════════
s = S(); title(s,'已经上线、可当场验证的技术基础','这一页是路演时打开后台逐项过的清单');
const tech=[
 ['多 DSP 聚合竞价','OpenRTB 2.6 并发询价 · 二价清算 · 自有 DSP 保底',GRN,'已上线'],
 ['效果预估','ESMM 三塔 pCTR × pCVR × pLTV；留出集 AUC 0.7629',GRN,'已上线'],
 ['验证体系','影子流量回放 · 离线/在线 skew 断言 · Bayes 上限测算 · 模型上线门禁',GRN,'已上线'],
 ['风控','设备指纹 · 重放拦截 · 实时黑名单 · 反作弊自检端点',GRN,'已上线'],
 ['结算','S2S HMAC 签收回执 · 双端账本 · 逐笔可核',GRN,'已上线'],
 ['排序与度量','eCPM′ 中的 Q 质量度、GARM 品牌安全分层',GRN,'已上线'],
 ['移动 SDK','iOS / Android SDK',AMB,'未发布'],
 ['交付引擎','pacing · oCPI 自动出价 · 交付系数 D · 赔付规则',AMB,'开发中'],
 ['意图与身份','实时意图计算 · 端侧意图 SDK · 授权 OneID · 数据净室',AMB,'规划中'],
 ['竞价延迟','行业目标 <100ms；本次实测单请求 152ms、高并发下超出 tmax',RED,'待达标'],
];
tech.forEach((t,i)=>{
  const y=1.28+i*0.45;
  box(s,0.5,y,9.5,0.38,i<6?DARK:(i===9?WARN:PANEL)); bar(s,0.5,y,0.38,t[2]);
  txt(s,t[0],{x:0.68,y:y+0.04,w:2.0,h:0.3,bold:true,color:t[2],fontSize:10.5});
  txt(s,t[1],{x:2.8,y:y+0.05,w:5.7,h:0.3,fontSize:10});
  txt(s,t[3],{x:8.6,y:y+0.05,w:1.25,h:0.3,fontSize:10,color:t[2],align:'right'});
});
box(s,0.5,5.9,9.5,0.42,WARN);
txt(s,'⚠ 延迟一项如实标注为"待达标"：宁可路演时承认，也不要给出一个投资人一试就破的数字。',{x:0.7,y:5.97,w:9.1,h:0.3,fontSize:10.5,color:AMB});
page(s);

// ═══════════ 目标市场 ═══════════
s = S(); title(s,'滩头市场：中国 AI 应用出海团队','先打最痛、决策最快、天然双角色、社区最集中的一群人');
box(s,0.5,1.25,4.6,2.5,DARK);
txt(s,[
  {text:'客户画像',options:{bold:true,color:CY,fontSize:13}},
  {text:'\n· 1–20 人的中国 AI 应用 / 工具类团队',options:{fontSize:11}},
  {text:'· 产品面向海外，月投放预算 ¥3,000–50,000',options:{fontSize:11}},
  {text:'· 创始人直接买单，没有采购流程',options:{fontSize:11}},
  {text:'· 既有流量要变现，又要买量获客（天然双角色）',options:{fontSize:11}},
  {text:'\n最痛的点：缺数据、缺用户。做得出产品，卖不出去。',options:{fontSize:11,color:GRN}},
],{x:0.7,y:1.38,w:4.25,h:2.25});
box(s,5.4,1.25,4.6,2.5,PANEL);
txt(s,[
  {text:'市场顺序：先便宜后贵',options:{bold:true,color:CY,fontSize:13}},
  {text:'\n① 东南亚 / 拉美',options:{bold:true,fontSize:11.5,color:TXT}},
  {text:'获量成本低、试错快，先把方法论与报告口径跑通',options:{fontSize:10.5,color:MUT}},
  {text:'\n② 中东 / 欧美',options:{bold:true,fontSize:11.5,color:TXT}},
  {text:'高 ARPU，方法论验证后进来收钱',options:{fontSize:10.5,color:MUT}},
  {text:'\n顺序反了会在贵市场烧钱买教训。',options:{fontSize:10.5,color:AMB}},
],{x:5.6,y:1.38,w:4.25,h:2.25});
box(s,0.5,3.9,9.5,1.15,DARK);
txt(s,[
  {text:'市场规模（口径分层，不混用）',options:{bold:true,color:CY,fontSize:12.5}},
  {text:'\nTAM　全球应用获客（UA）+ 应用内变现市场 —— 引用第三方报告',options:{fontSize:10.5}},
  {text:'SAM　中小应用开发者（月预算 ≤ 5 万美元）的 UA + 变现支出 —— TAM × 中小开发者占比',options:{fontSize:10.5}},
  {text:'SOM　中国出海 AI / 工具类应用团队 —— 目标客户数 × 年均消耗',options:{fontSize:10.5,color:GRN}},
],{x:0.7,y:4.02,w:9.1,h:0.95});
box(s,0.5,5.2,9.5,0.95,WARN);
txt(s,[
  {text:'口径说明：',options:{bold:true,color:AMB,fontSize:11}},
  {text:'不同品类 / 地区的市场数字不可直接相加；AI 应用下载量是需求信号，不等于广告投放预算。SOM 中的"中国出海 AI 应用团队数量"仍待调研——',options:{color:TXT,fontSize:10.5}},
  {text:'路演时如被追问，如实说明估算方法与待验证项，不给出无法回溯的精确数。',options:{color:MUT,fontSize:10.5}},
],{x:0.7,y:5.3,w:9.1,h:0.78});
page(s);

// ═══════════ 11 情报工具（引子）═══════════
s = S(); title(s,'随手一演示：情报工具','这是引子，不是主体——用 1 分钟证明我们懂行，然后回到平台逻辑');
box(s,0.5,1.25,5.85,2.75,DARK);
txt(s,[
  {text:'演示步骤（当场可复现）',options:{bold:true,color:CY,fontSize:13}},
  {text:'\n1  打开 dellai.xyz/app-report.html',options:{fontSize:11.5}},
  {text:'2  输入 com.duolingo → 回车',options:{fontSize:11.5,bold:true,color:TXT}},
  {text:'3  屏幕出现：567 条授权关系 · 124 个广告平台',options:{fontSize:11.5}},
  {text:'　  DIRECT 26 / RESELLER 541',options:{fontSize:11.5}},
  {text:'4  页面给出结论："是否授权我方 = 否" → 一条 BD 线索',options:{fontSize:11.5,color:GRN}},
  {text:'\n全程无需登录、无需联系我们、无需我们平台上有客户。',options:{fontSize:10.5,color:MUT}},
  {text:'数据来自该 App 官网公开的 app-ads.txt 与 iTunes 接口。',options:{fontSize:10.5,color:MUT}},
],{x:0.7,y:1.38,w:5.5,h:2.5});
box(s,6.55,1.25,3.45,2.75,PANEL);
txt(s,[
  {text:'它在商业上的位置',options:{bold:true,color:AMB,fontSize:12.5}},
  {text:'\n· 获客引子：来查的人都是精准线索',options:{fontSize:10.5}},
  {text:'· 信任凭证：证明我们懂行，知道该看什么数据',options:{fontSize:10.5}},
  {text:'· 可独立售卖：监控授权关系变化、竞品对标',options:{fontSize:10.5}},
  {text:'· 数据沉淀：每次查询免费帮我们补一条数据',options:{fontSize:10.5}},
  {text:'\n但它不构成平台主体，也不解决双边问题。',options:{fontSize:10.5,color:RED}},
],{x:6.75,y:1.38,w:3.1,h:2.5});
box(s,0.5,4.15,9.5,1.75,DARK);
txt(s,[
  {text:'演示之后怎么回到主体',options:{bold:true,color:CY,fontSize:13}},
  {text:'\n"这个工具告诉我们该去找谁、他们用什么。但它只是个入口——真正的问题是：找到了之后，拿什么让他们留下来？"',options:{fontSize:11.5,color:TXT}},
  {text:'\n答案就是前面四个模块：验证场让他们第一次就拿到价值，双角色与额度兑换让他们不必等外部广告主，eCPM′ 与合规意图让我们在效果和信任上都能站住。',options:{fontSize:11.5,color:GRN}},
  {text:'\n情报是引子，平台是主体——顺序不要讲反。',options:{fontSize:11.5,color:AMB,bold:true}},
],{x:0.7,y:4.28,w:9.1,h:1.5});
page(s);

// ═══════════ 竞争与差异化 ═══════════
s = S(); title(s,'竞争与差异化','不比覆盖规模；把小预算验证与可解释、可赔付做到极致');
const cmp = [
 ['起投门槛与学习期','门槛低但学习期长，小预算难出数据','偏游戏、偏中大预算','¥299 验证包，7 天出报告'],
 ['服务对象','全行业','游戏为主','AI / 工具类出海应用'],
 ['变现与获客','分属不同产品','部分打通','同一账户，收益可兑换投放额度'],
 ['排序逻辑','黑盒','黑盒','eCPM′ 可解释，含交付系数与赔付条款'],
 ['定向方式','长期画像','设备级数据','实时意图 + 授权 OneID，不留存'],
 ['结算','平台单方报表','平台单方报表','S2S HMAC 双端账本，逐笔可核'],
];
cmp.forEach((c,i)=>{
  const y=1.3+i*0.62;
  box(s,0.5,y,9.5,0.54,i%2===0?DARK:PANEL); bar(s,0.5,y,0.54,CY);
  txt(s,c[0],{x:0.7,y:y+0.13,w:2.15,h:0.3,bold:true,color:TXT,fontSize:10.5});
  txt(s,c[1],{x:2.95,y:y+0.14,w:2.35,h:0.3,fontSize:9.5,color:MUT});
  txt(s,c[2],{x:5.4,y:y+0.14,w:1.9,h:0.3,fontSize:9.5,color:MUT});
  txt(s,c[3],{x:7.4,y:y+0.14,w:2.45,h:0.3,fontSize:9.5,color:GRN});
});
// 表头
txt(s,[{text:'维度',options:{bold:true,color:CY,fontSize:10}},{text:'　巨量 / 腾讯 / Google / Meta　　AppLovin / Unity / Mintegral　　AppLink',options:{color:CY,fontSize:10}}],{x:0.7,y:1.02,w:9.1,h:0.26});
box(s,0.5,5.15,9.5,1.0,PANEL);
txt(s,[
  {text:'护城河（按可复制难度排序）',options:{bold:true,color:CY,fontSize:12}},
  {text:'\n① 网络效应：每个新产品同时贡献供需，接入越多双边越厚　② 早期验证数据：各市场 CPI / 留存 / 付费率基准，只能靠真实交易一单一单攒',options:{fontSize:10.5}},
  {text:'\n③ 合规意图计算的技术与流程壁垒（授权、不留存、可审计）',options:{fontSize:10.5}},
  {text:'\n不正面竞争：国内定位为大平台之外的"第二投放渠道 + 验证工具"，不替代头部平台。',options:{fontSize:10.5,color:AMB}},
],{x:0.7,y:5.26,w:9.1,h:0.85});
page(s);

// ═══════════ 团队 ═══════════
s = S(); title(s,'团队','把做过的事讲清楚，比把想做的事讲宏大更有说服力');
// 创始人：李欢（真实履历）
box(s,0.5,1.25,9.5,2.6,DARK); bar(s,0.5,1.25,2.6,GRN);
txt(s,[
  {text:'李欢 · 创始人 / CEO',options:{bold:true,color:GRN,fontSize:15}},
  {text:'　　20 年 ToB 商业化 · 百亿规模经营 · 0→1 实操 · 北京交通大学交通工程学士',options:{color:MUT,fontSize:11}},
],{x:0.7,y:1.36,w:9.1,h:0.4});
const li=[
 ['阿里巴巴 · 钉钉','产品总监（M4/P9）','核心协作场景 DAU 100 万 → 7,000 万，NPS 43→60；音视频商业化从 0 建至亿级 GAAP；连续 11 年绩效 A'],
 ['紫鹿科技','COO','统筹产品、GTM 与销售，对 GMV 与利润负责；12 个月 GMV 0 → 2,000 万，自建 L2C 经营闭环'],
 ['微传播（430193）','董事长 / 董事','传统媒介代理体系内主导 AI 转型；落地公共数据授权运营与交易，跑通定价与分成结算'],
 ['浙江大华','产品解决方案副总经理','所辖 6 条产品线年销 100 亿+，业务群贡献公司 60%+ 利润；从 0 到 1 赢杭州地铁一号线亿级订单'],
];
li.forEach((l,i)=>{
  const y=1.85+i*0.44;
  txt(s,[
    {text:l[0]+'　',options:{bold:true,color:TXT,fontSize:11}},
    {text:l[1]+'　',options:{color:CY,fontSize:10.5}},
    {text:l[2],options:{color:MUT,fontSize:10.5}},
  ],{x:0.72,y:y,w:9.05,h:0.4});
});
box(s,0.5,4.0,9.5,0.62,PANEL);
txt(s,[{text:'与 AppLink 的直接对应：',options:{bold:true,color:GRN,fontSize:11}},
  {text:'效果广告效果计价产品（把"为效果付费"落成可签署条款）→ eCPM′ 交付引擎；公共数据授权运营与交易 → 情报资产 + 授权 OneID；GMV 0→2,000 万 → 冷启动打法。',options:{color:TXT,fontSize:10.5}}],
  {x:0.7,y:4.09,w:9.1,h:0.46});
// 空缺岗位
box(s,0.5,4.78,4.6,1.55,WARN);
txt(s,[
  {text:'CTO',options:{bold:true,color:AMB,fontSize:13}},
  {text:'\n竞价引擎与机器学习工程（待招聘）',options:{fontSize:10.5,color:MUT}},
  {text:'\n路演会当场演示竞价链路与模型指标，该岗位需能回答技术追问。',options:{fontSize:10,color:MUT}},
],{x:0.7,y:4.9,w:4.25,h:1.35});
box(s,5.4,4.78,4.6,1.55,WARN);
txt(s,[
  {text:'增长负责人 · 合规顾问',options:{bold:true,color:AMB,fontSize:13}},
  {text:'\n出海 UA / 开发者社区运营；PIPL / GDPR / 算法备案（均待招聘）',options:{fontSize:10.5,color:MUT}},
  {text:'\n种子期团队 8–12 人：工程 5–6、增长与客户成功 2–3、产品 1、合规（顾问）1。',options:{fontSize:10,color:MUT}},
],{x:5.6,y:4.9,w:4.25,h:1.35});
page(s);

// ═══════════ 13 GTM 与 12 周排期 ═══════════
s = S(); title(s,'增长路径：先跑通 90 天学习循环','未过闸门不扩建重型平台');
const gtm=[
 ['种子期','2026 Q4 – 2027 Q1','100 家付费验证用户 · 20 个公开案例','社区内容 + 免费验证包 + 创始人 1v1 复盘'],
 ['网络期','2027 Q2 – Q3','500 家活跃双角色开发者 · 互推跑通','收益转额度补贴 · 出海服务商与 AI 编程工具合作'],
 ['规模期','2027 Q4 – 2028','月消耗 ¥1,000 万+ · 外部 DSP 大规模参拍','意图 API · 区域代理 · 开发者大会'],
];
gtm.forEach((g,i)=>{
  const y=1.28+i*0.8;
  box(s,0.5,y,9.5,0.7,DARK); bar(s,0.5,y,0.7,CY);
  txt(s,g[0],{x:0.7,y:y+0.2,w:1.4,h:0.34,bold:true,color:CY,fontSize:12.5});
  txt(s,g[1],{x:2.2,y:y+0.21,w:2.0,h:0.34,fontSize:10.5,color:MUT});
  txt(s,g[2],{x:4.35,y:y+0.06,w:2.6,h:0.6,fontSize:10.5,color:TXT});
  txt(s,g[3],{x:7.1,y:y+0.06,w:2.75,h:0.6,fontSize:10,color:MUT});
});
box(s,0.5,3.8,9.5,1.75,PANEL);
txt(s,[
  {text:'未来 12 周（2026-10-13 起）关键交付',options:{bold:true,color:CY,fontSize:12.5}},
  {text:'\nW1–W2　官网与 BP 口径统一；首页新增验证场入口与等待名单（验收：等待名单 ≥ 100）',options:{fontSize:10.5}},
  {text:'W3–W6　验证场 v1：App 链接解析、AI 素材生成、市场推荐、验证包购买、外部流量采买（验收：10 家内测 7 天出报告）',options:{fontSize:10.5}},
  {text:'　　　　 并行：移动 SDK v1（Android 先行）+ 双角色账户（验收：同一账户可同时变现和投放）',options:{fontSize:10.5}},
  {text:'W7–W10 收益转额度、互推交换 v1；MMP 回传 + SKAN（验收：首批 20 对产品完成互推）',options:{fontSize:10.5}},
  {text:'W11–W12 合规基础：隐私政策、授权管理、数据分级、算法备案材料（验收：清单项全部有负责人与时间点）',options:{fontSize:10.5}},
],{x:0.7,y:3.92,w:9.1,h:1.55});
box(s,0.5,5.7,9.5,0.6,WARN);
txt(s,[{text:'种子客户来源：',options:{bold:true,color:AMB,fontSize:10.5}},
  {text:'独立开发者社区（V2EX / 即刻 / 少数派 / Product Hunt / Indie Hackers）、AI 编程工具用户群、出海服务商、黑客马拉松；首批 50 家以"免费验证包 + 创始人 1v1"换案例。',options:{color:TXT,fontSize:10}}],
  {x:0.7,y:5.78,w:9.1,h:0.48});
page(s);

// ═══════════ 14 商业模式 ═══════════
s = S(); title(s,'商业模式与单位经济','收入 = 实际消耗 × 明示抽成；不把投放预算当平台收入');
const rev=[
 ['验证包','¥299 / 49 USD 起（含投放额度）','标准化产品，毛利来自报告与服务','首批'],
 ['交易抽成','广告消耗的 20–30%','媒体分成 70–80%，可按流量质量调整','规模化收入'],
 ['增长订阅','¥199–999 / 月','持续 A/B、多市场报告、素材无限生成、互推优先级','后续'],
 ['意图 API','按调用量计费','向第三方媒体 / DSP 输出合规意图标签（2027 起）','后续'],
];
rev.forEach((r,i)=>{
  const y=1.28+i*0.72;
  box(s,0.5,y,9.5,0.62,i<2?DARK:PANEL); bar(s,0.5,y,0.62,i<2?GRN:AMB);
  txt(s,r[0],{x:0.7,y:y+0.16,w:1.6,h:0.32,bold:true,color:i<2?GRN:AMB,fontSize:12});
  txt(s,r[1],{x:2.4,y:y+0.17,w:2.6,h:0.32,fontSize:10.5});
  txt(s,r[2],{x:5.15,y:y+0.06,w:3.5,h:0.52,fontSize:10,color:MUT});
  txt(s,r[3],{x:8.8,y:y+0.17,w:1.05,h:0.32,fontSize:10,color:i<2?GRN:AMB,align:'right'});
});
box(s,0.5,4.28,4.6,1.35,PANEL);
txt(s,[
  {text:'结算规则',options:{bold:true,color:CY,fontSize:12}},
  {text:'\n· 广告主预付、按实际消耗实时扣费、无最低充值',options:{fontSize:10.5}},
  {text:'· 媒体默认月结',options:{fontSize:10.5}},
  {text:'· 双角色用户可随时把收益转为投放额度',options:{fontSize:10.5}},
  {text:'· 抽成在合同与账单中明示，不做隐藏 spread',options:{fontSize:10.5,color:GRN}},
],{x:0.7,y:4.4,w:4.25,h:1.15});
box(s,5.4,4.28,4.6,1.35,PANEL);
txt(s,[
  {text:'单位经济目标',options:{bold:true,color:CY,fontSize:12}},
  {text:'\n· 验证包付费用户 → 持续投放转化率 ≥ 30%',options:{fontSize:10.5}},
  {text:'· 持续用户月均消耗 ¥5,000',options:{fontSize:10.5}},
  {text:'· 获客成本 ≤ ¥800',options:{fontSize:10.5}},
  {text:'· LTV / CAC ≥ 3',options:{fontSize:10.5,color:GRN}},
  {text:'　（以上为目标口径，待 cohort 验证）',options:{fontSize:9.5,color:AMB}},
],{x:5.6,y:4.4,w:4.25,h:1.15});
box(s,0.5,5.78,9.5,0.55,DARK);
txt(s,[{text:'北极星指标：',options:{bold:true,color:CY,fontSize:11.5}},
  {text:'每月"通过 AppLink 获得首批 1,000 个真实用户"的 AI 应用数量。',options:{color:TXT,fontSize:11.5}}],{x:0.7,y:5.87,w:9.1,h:0.4});
page(s);

// ═══════════ 15 The Ask ═══════════
s = S(); title(s,'The Ask','用 18 个月，把已验证的系统变成可审计的增长闭环');
box(s,0.5,1.25,9.5,1.15,DARK);
txt(s,[
  {text:'¥1,500 万 天使轮 · 18 个月',options:{bold:true,color:CY,fontSize:20}},
  {text:'\n换三样可验证的东西：真实需求方接入、真实付费客户、单位经济成立。',options:{fontSize:12.5,color:TXT}},
],{x:0.75,y:1.4,w:9,h:0.95});
const use=[
 ['研发 45%','¥675 万','外部 DSP 适配 · 移动 SDK · 交付引擎 · 公平竞价闸门'],
 ['增长与运营 20%','¥300 万','情报工具获客 · 种子客户 · 客户成功 · 复购实验'],
 ['流量与补贴 25%','¥375 万','小额采买验证 · 收益转额度补贴（设预算上限）'],
 ['合规与储备 10%','¥150 万','法务备案 · 授权体系 · 数据净室 · 应急'],
];
use.forEach((u,i)=>{
  const y=2.6+i*0.62;
  box(s,0.5,y,9.5,0.54,DARK); bar(s,0.5,y,0.54,CY);
  txt(s,u[0],{x:0.7,y:y+0.11,w:2.1,h:0.32,bold:true,color:CY,fontSize:11.5});
  txt(s,u[1],{x:2.9,y:y+0.12,w:1.2,h:0.32,fontSize:11,color:GRN});
  txt(s,u[2],{x:4.3,y:y+0.12,w:5.5,h:0.32,fontSize:10.5,color:MUT});
});
box(s,0.5,5.2,9.5,0.95,WARN);
txt(s,[
  {text:'18 个月闸门（未达即收缩，不用"再给一年"掩盖问题）',options:{bold:true,color:AMB,fontSize:12}},
  {text:'\n500 家双角色开发者 · 月消耗 ¥1,000 万 · 验证包转持续投放 ≥ 30% · 贡献毛利为正',options:{fontSize:11.5,color:TXT}},
  {text:'\n所有规模与财务数字均为规划假设，非承诺性预测。',options:{fontSize:10,color:MUT}},
],{x:0.7,y:5.32,w:9.1,h:0.75});
page(s);

const out = process.argv[2] || 'AppLink_天使轮路演_v3.pptx';
p.writeFile({ fileName: out }).then(() => console.log('已生成: ' + out));
