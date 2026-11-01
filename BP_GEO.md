# BP —— 落地页健康（GEO）服务商业模式 v2

> 2026-11-02 · AppLink（dellai.xyz）内部文档 · 对外版需另行裁剪（对外纪律：讲所得不讲引擎机制、不摆冷启动数字、规划中如实标注）
> v2 变更：按市场调研重建——补市场规模/付费动机/竞品定价对标，服务分层定为「访客体检验证层 / 广告主专业版产品层 / 人力服务变现层（$1,500–$30,000/月）」
> 引注见文末；所有假设显式标注。

---

## 1. 一句话定位

**卖"企业在 AI 答案里的可见性"——本质是把客户做成 AI 愿意引用的信源**：免费体检让访客看见缺口，广告主专业版（AI 增长控制台）自助承接，人力服务按 $1,500–$30,000/月交付"体检—整改—监控—引用"全托管。健康分同时是 AppLink 竞价排序的真实因子，投放客户的整改效果直接反映在获客成本上——这是纯工具厂商没有的闭环。

**被引用的三道门（产品的信源观，2026-11-02 定稿）**：

```
① 可检索 —— 页面进得了引擎的检索池（索引收录 + AI 爬虫能抓）
              被 robots.txt 整站屏蔽 GPTBot/PerplexityBot 的站点，永远不进信源池；
              体检器已新增 AI 爬虫可达性探测（GPTBot/OAI-SearchBot/ChatGPT-User/PerplexityBot/
              ClaudeBot/Bingbot/Google-Extended 等 9 个，探测整站 Disallow，先探测不扣分）
② 可摘录 —— 结构化、可整段摘走（健康分覆盖的主场：schema/canonical/描述/H1/AI 可读性）
③ 可信 ——  第三方背书、原创数据、实体一致性（Digital PR/社区存在感/引用份额建设，
              对应 §3.4 同行拆解的最高杠杆项；健康分回答不了这环，靠第③层交付）
```

第②环是入场券（人人都能补），第①环被多数人忽略（屏蔽了都不知道），第③环才是拉开差距、也是 retainer 永续的理由——三层服务正好按这道门递进。

## 2. 市场分析

### 2.1 市场规模与增速

| 口径 | 2026 | 远期 | 来源 |
|---|---|---|---|
| 全球 GEO 支出 | ~$1.8B | $13.1B / 2030（CAGR ~64%） | Presenc.ai |
| 全球 GEO 平台市场 | ~$2.7B | $26.9B / 2033 | Coherent Market Insights |
| 美国 GEO 市场 | ~$365M | $6.4B / 2034（CAGR 42.9%） | Dimension Market Research |
| GEO **服务**市场 | $886M / 2024 | 持续扩张 | Global Industry Analysts |

口径虽异（平台 vs 服务 vs 总支出），方向一致：**42–64% 的年复合增速，Gartner 预判 2026 年传统搜索量降 25%**。人力服务是我们主攻的象限——2024 年已是 $886M 的存量市场且增速高于工具层。

### 2.2 需求驱动：企业为什么现在必须花钱（付费动机）

**① 防御性动机——不进 AI 引用名单，等于从渠道里消失**
- AI Overviews 使自然搜索第 1 位 CTR 下降 **58%**（Ahrefs，2025-12 数据）
- Google 零点击率 2024-05 的 56% → 2025-05 的 **69%**；AI 概览出现时高达 **83%**（Similarweb）
- AI 概览覆盖率已达查询量的 26–58%
- → 对依赖自然搜索获客的企业，这是**存量流量保卫战**：被引用的品牌比未被引用的多拿 ~35% 自然点击。

**② 进攻性动机——AI 是增长最快的获客渠道**
- AI 推荐流量到美国零售站点同比 **+805%**（Adobe）；ChatGPT 占 AI 直接引荐的 80–88%
- **B2B SaaS 场景 AI 流量转化率约 2.7%，是 Google 自然搜索（1.4%）的约 2 倍**——高意图问答场景 AI 已经反超
- → 早做 GEO 的企业在这个新渠道里占引用位；AI 答案引用来源数量有限，**先占位者挤占后来者**，有明确的时效窗口。

**③ 组织性动机——比自建便宜，比招聘快**
- 自建 = 1 名懂结构化数据+内容+抓取原理的增长工程师（美国市场 $8–15k/月薪酬）+ 工具订阅 + 学习曲线
- 外包 = 中位价 $6,850/月（FirstPageSage，较 2024 Q1 上涨 66%，比同档 SEO 服务贵 45%——溢价来自稀缺供给）
- → 对没有 GEO 人才的企业，外包是唯一快速上车路径。

**④ 竞争性动机——竞争对手已经在买**
- GEO 代理服务中位价一年涨 66%，说明买方在加码；B2B SaaS 代理合同已到 $10–20k/月
- "竞争对手的 AI 可见性报告"本身就是销售环节最有力的转化材料（我们的竞品对照功能直接服务于此）。

### 2.3 竞品与定价对标（2026 年实价）

**工具层（SaaS 监控）**——我们专业版的直接可比对象：

| 产品 | 定价 | 覆盖 |
|---|---|---|
| Otterly | $29–489/月 | 引擎扩展要加钱（实测可到 ~$638/月） |
| Peec AI | $95–495/月 | 透明按 prompt 计价，代理友好 |
| AthenaHQ | $295/月起 | 9 引擎，credit 制 |
| Profound | 自定义企业报价（入门档 ~$99–399/月） | 企业级标杆 |

**人力服务层**——我们第 ③ 层的直接可比对象：

| 档位 | 行情 | 来源 |
|---|---|---|
| 行业地板 | **$1,500/月以下=贴牌 SEO 假 GEO**（业内公认红线） | Remarkable Agency |
| 中位 | **$6,850/月**（较 2024 Q1 +66%，比 SEO 同档贵 45%） | FirstPageSage |
| 中端市场 | $2,000–8,000/月 | Digital Elevator |
| B2B SaaS 专项 | $10,000–20,000/月（+ 开户费 $2.5k–12k，合同 6–12 个月） | Discovered Labs |
| 企业级 | $10,000–25,000+/月，大项目 $25–50k | Young Company / RevVGrowth / Conductor |

**结论：$1,500–$30,000/月的定价阶梯正好覆盖行情全谱系**，每一档都有真实成交的市场参照，无需教育市场接受价格。

### 2.4 我们的证据（自有数据，可对外引用）

- 首批 21 个真实落地页体检（2026-10-27~11-01）：**90% 缺结构化数据、62% 缺 canonical、48% 脚本占比过高**——缺口普遍且客户自查不可见（已上站 /insights/landing-health-2026-11.html，月更）
- 自吃狗粮：155 页三轮整改全用自家检查器交付（0052c60/af68781/9aa27a0/7b5601c），可收录页满分率 35→43——**交付方法论已在自己生产环境跑通**

## 3. 三层服务体系

```
第①层 访客体检验证层（免费，所有人）      —— 让市场看见缺口
第②层 广告主专业版产品层（AI 增长控制台内，自助订阅）—— 承接自助需求
第③层 人力服务变现层（$1,500–$30,000/月） —— 承接"要结果不要工具"的预算
```

### 第①层：访客免费体检（获客 + 教育层）

- **谁**：所有访客，免注册。粘贴 URL 约 10 秒出分。
- **得到什么**：11 项体检（标题/描述/H1/结构化数据/llms.txt/robots.txt/AI 可读性/canonical 等）+ 与上次分差（整改见效即刻可见）。
- **商业角色**：① 把"AI 可读性"从抽象概念变成一个具体分数——教育成本归零；② 体检报告尾部的"你的页面在同龄人里的位置"（引用自有数据）直接导向第②③层；③ 工具页本身按自家口径满分，是产品力的活演示。
- **已有资产**：/tool/seo-check.html、月更数据报告、IndexNow 推送通道。

### 第②层：广告主专业版（AI 增长控制台内，自助订阅）

- **谁**：已有投放/监控需求的广告主与站长（控制台天然入口：落地页健康页已在投放后台内，巡检自动发生）。
- **得到什么**：
  - 免费档：1 个自有域名 · 每 30 天复检 · diff 报告
  - Pro ¥99/月（已上线）：3 自有 + 2 竞品域名 · 每 7 天复检 · 报告邮件 · 不自动续费
  - **专业版（规划档，定价对齐工具层行情 $49–99/月）**：更多域名 + 每日复检 + AI 可见性月检报告 + 引用监测（数据源规划中，不冒充）+ 整改建议一键生成工单
- **付费动机**：竞品对照（"对手在 AI 答案里的样子 vs 我的"）+ 整改前后获客成本变化可从自己账本验证（健康分→竞价质量度因子 0.9–1.05，eCPM′ 拆解可见）。
- **商业角色**：自助层毛利率 >90%（估算：边际成本=抓取+邮件，每客户每月元级）；是第③层的资格过滤器——绑定监控 ≥1 个月的客户是最精准的服务线索。

### 第③层：人力服务变现层（$1,500–$30,000/月）

按买方成熟度分三档，每档都对齐 §2.3 的真实行情段：

**GEO 基础档 · $1,500–$4,000/月（SMB / 出海初创 / 单站企业）**
- 交付物：全域体检基线 + 每月 ≤8 项整改（结构化数据/canonical/description/llms.txt，用自家整改模板库）+ 月报解读会 + Pro 监控（含）+ 竞品 2 家对照
- 为什么值这个价：贴着行业地板价（$1,500 以下=假 GEO 的红线之上），客户买到的是"有个真懂行的团队每月替我盯着改"；对比自建一名增长工程师（$8–15k/月）省 60%+
- 目标画像：已有 SEO 预算但被 AIO 打掉流量的跨境独立站、SaaS 初创

**GEO 成长档 · $4,000–$12,000/月（中型 B2B SaaS / 品牌站）**
- 交付物：基础档全部 + 每月 ≤20 项整改 + **GEO 内容生产线**（AI 可引用的段落式改写，每月 4–8 篇核心页）+ AI 可见性月检（20 关键问题 × 3 平台提及率）+ 全域结构化数据覆盖（含 FAQ/HowTo/Product schema）+ 季度竞品对标报告
- 为什么值这个价：对齐行业中位数 $6,850——客户买到的是"内容+技术双线并行"；AI 渠道转化 2x 的证据下，每月新增 AI 引荐流量的价值（示例模型：10 万次月自然流量 × AIO 影响 40% × 引用率提升 5pp × CTR 35% 增益 ≈ 数千次高意图访问，按 B2B 转化 2.7% 即数十个 SQL——单 SQL 成本远低于投放渠道，示例假设，按客户实数替换）
- 目标画像：自然流量占获客 30%+ 的中型 SaaS、被投资人问"AI 渠道你们怎么做"的品牌

**GEO 企业档 · $12,000–$30,000/月（B2B SaaS 成长期 / 跨境电商集团 / 多品牌）**
- 交付物：成长档全部 + 多站点/多语言/多品牌全域治理 + 专属体检口径定制 + Agent 渠道适配（agentic 采购层跟踪：OKF/机器可读定价等）+ 季度战略会 + 专属 SLA（报告 T+1、工单 48h 响应）
- 为什么值这个价：对齐 B2B SaaS $10–20k 与企业级 $10–25k 行情；买方要的不是"改页面"而是"AI 渠道的整体存在感"——董事会级 KPI（AI 答案提及率、引用份额）的对外交代
- 目标画像：已完成 A 轮/C 轮、市场团队 10 人以上、多产品线的企业

**定价纪律**：
- 第 ③ 层全部走线下合同（/contracts.html 电子签在位），含 6 个月起约条款（对齐行业惯例）
- 每档下限不破 $1,500（避免掉进"贴牌 SEO"认知区）
- 整改验收=重跑体检分高于开单分自动通过（工单系统在位），交付可量化、纠纷有凭据

### 3.4 同行拆解：$1,500–$30,000/月这个价位上，机构每月真正做什么（2026 实况）

**月度交付循环（各家 playbook 的公约数）**：

| # | 动作 | 说明 | 我们三档覆盖情况 |
|---|---|---|---|
| 1 | **AI 引用份额追踪**（Share of Model / Citation Share） | 维护品牌相关 prompt 库，每周跑 ChatGPT/Gemini/Perplexity 记录品牌被提及/被引用比例，与竞品对比 | 基础在位（llm-sim 提及度时序 + 增长简报第①栏）；真实引擎接入=P2 立项 |
| 2 | **可摘录内容生产与刷新** | 按引文友好格式改写核心页：定义块、数据点、对比表、FAQ；**内容会衰减，引用份额会自然流失→这是 retainer 永续的结构性理由** | 成长档/企业档交付物里（每月 4–8 篇）；自家三轮整改已沉淀模板 |
| 3 | **Digital PR / 赢得媒体** | 行业公认最高杠杆：LLM 强偏好第三方出版物引用；94% CMO 在加 GEO 预算，PR 公司都在建 GEO 实践 | **我们当前空白**——补法：原创数据月更报告 + 客户案例对外分发（xhs/知乎/行业媒体投稿），归入第③层交付与市场费用 |
| 4 | **Reddit / Quora 播种与维护** | 在社区回答里自然植入品牌；业内提醒这只是拼图一块，全网存在感才是本体 | 中文生态对应：知乎/小红书/垂直论坛（已有 xhs 素材流水线可复用） |
| 5 | **真实 schema 落地** | 只做描述内容的结构化数据（FAQ/HowTo/Product/Organization），拒绝"GEO 专用 schema"概念炒作 | ✅ 强项（自家 100 块 JSON-LD 全合法，模板库在位） |
| 6 | **月度报告 + SOV 看板** | 提及率/引用份额/竞品对照/情绪与准确性 + 管道归因 | 增长简报已具备雏形；SOV 看板=visibility-admin（内部版），客户版随专业版档出 |
| 7 | **计价模式创新** | 新兴模式：月费 ÷ 承诺引用量（commit 到 citation 数）；行业预期：引用份额等领先指标 **60–90 天**内可移动 | 可作为基础档的定价选项（"承诺 N 个引用位增量，未达顺延"），增强可感知性 |

**行业水分与我们的口径纪律**（社区公开质疑声，直接决定我们的话术）：
- `llms.txt` 被 Google 官方列入"你不需要做"清单，业界公开提醒"如果代理推荐 llms.txt，先问为什么"——**我们只把它当低权重增强项**（体检器中权重低、话术说"建议补一份"而非"必需"），绝不当卖点吹
- "GEO 专用 schema"是概念炒作——我们只做描述内容的真实结构化数据
- 月月"到底干了啥"是行业普遍质疑点 → **我们的差异化=每一项整改都有工单、有重跑验收、有 before/after 留痕**（透明交付对冲行业信任赤字）
- 企业级项目行情上限可到 $25–50k/月（Hamster Garage：$5k–150k 谱系）——我们的 $30k 上限留出了向上升级空间

### 3.5 客户拿到的结果指标（KPI 树，写进合同附件）

```
北极星：AI 渠道线索数（归因到 AI 引荐会话）
├─ 领先指标（60–90 天内可见移动，对齐行业预期口径）
│   ├─ 提及率 / Share of Model：prompt 库中被提及比例（vs 竞品）
│   ├─ 引用份额：AI 答案里被引用为来源的次数
│   ├─ Prompt 覆盖率：跟踪词库中出现的比例
│   └─ 描述准确性 & 情绪：AI 是否把品牌说对、说好
├─ 中观指标
│   ├─ AI 引荐流量：会话数/来源引擎（埋点 SDK 计量）
│   └─ 健康分趋势（过程指标，支撑动作）
└─ 落地指标
    └─ 线索数 / SQL / 获客成本变化（客户自己的账本）
```

### 3.6 这类客户给 AppLink 带来的价值（不只是月费）

1. **LTV 结构好**：6–12 个月合同 + 引用份额"不维护就衰减"的行业共识=天然续约动力；美元计价毛利更高
2. **案例资产**：每个客户的 before/after 曲线（健康分、提及率、AI 引荐流量）都是下一位客户的销售材料——0 号客户"100 分 > AppLovin 86"就是第一个
3. **数据飞轮**：客户站点体检数据汇入月更行业报告（脱敏聚合），报告被 AI 引用又反哺获客
4. **交叉销售**：第③层客户=广告主画像，天然是 DSP 投放潜在客户（健康分→竞价质量度闭环，两者互相强化：投得越多健康分价值越大）

## 4. 交付流程（第③层 SOP，六步循环，每客户每月）

与自家狗粮是**同一个环**：体检/监控/月报/验收三个环节全自动（产品在位），"整改"环节即人力服务的价值所在，而自家 2026-11 三轮整改沉淀的物料就是交付模板库 v1。

1. 接入建档（代绑定自有+竞品域名，电子签合同）
2. 基线与目标（首检分即起点，目标写入合同附件）
3. 月度检查（自动；异常才进今日待办）
4. 整改建议与工单（月报选域名 → 生成整改清单 → 指派客户或本团队 → 重跑验收）
5. 客户月报（一键 PDF / 邮件，话术模板内置）
6. 续约（Pro/合同到期前 7 天自动推飞书，用 before/after 曲线谈）

产能模型：自动化覆盖建档/巡检/月报/到期提醒/验收 → 交付人只投策略与沟通与整改执行 → 单交付人 10–20 家第③层客户可并行（假设，需首批客户实测；第②层客户不占交付人力）。

## 5. 增长飞轮

```
免费体检（①层）→ 数据报告月更（原创数据=AI 引用率最高的内容）
   → AI 答案引用我们 → 更多访客体检 → 样本更大 → 报告更有引用价值（数据飞轮）
监控绑定（②层）→ 低分客户自动进线索面板（48h 超时告警）→ 第③层销售线索
第③层交付 → 客户 before/after 曲线 → 案例与续约 → 模板库更厚 → 交付边际成本更低
```

获客动作：工具页 SEO/GEO 自证（已满分）；报告数据 xhs/知乎分发；IndexNow 已通（Google/Bing 后台 sitemap 待人工提交，步骤在 docs/SEARCH-CONSOLE-SUBMISSION.md）；AI 可见性月检（20 问 × 3 平台）作为北极星外部指标。

## 6. 风险与对策

| 风险 | 对策 |
|---|---|
| 体检分 ≠ 引用率（代理指标） | 产品内诚实标注"规划中"；引用监测立项后接入；对外话术只讲检查项与所得 |
| 引擎口径快速变化 | 检查项可配置化；月更报告天然跟踪演进 |
| 专业 SEO 巨头（Semrush 等）降维 | 绑定投放质量度闭环是它们没有的锚；不做通用 SEO 全家桶 |
| 人力层交付质量波动 | 模板库+工单验收+重跑留痕；起步阶段每单负责人复核 |
| 汇率/结算（海外客户 $ 计价） | 走线下合同，收款通道单独落实（对公/SWIFT 已在位） |
| 免费工具被脚本薅 | SSRF 防护+5 分钟缓存已在位；按需加验证码 |

## 7. 当前状态（2026-11-02，真实数据）

- 体检档案 22 个去重 URL / 43 次体检；工单 0 单
- **0 号客户已开通（自营 dellai.xyz）**：Pro 30 天 + 竞品对照 2 家。首轮结果即销售素材：**dellai.xyz 100 分（较整改前 +18）> AppLovin 86 > TopOn 66**——"我们比行业标杆更 AI 可读"有了可验证的数字
- 第①层已上线；第②层免费档+Pro 已上线，专业版规划档待定价测试；第③层 SOP/合同/工单/月报在位，未开单

### 7.1 价值送达层（0 号客户的教训，2026-11-02）

**发现**：dellai.xyz 早在 10-26 就绑过监控，但状态 inactive、报告邮箱为空、Pro 从未开通——巡检数据一直在攒（45 条记录），却**没有任何东西主动送达**。用户（服务提供者本人）都"完全没有感知"。结论：**价值的生成是自动的 ≠ 价值被感知；缺的是 push 层**。

- 已修：0 号客户激活 + 首份报告当场送达（走 monitorTick 同一邮件路径）
- 产品的既有节奏从此自动运转：30 分钟一拍的调度器（巡检+监控+LLM 提及度+报表邮件），Pro 客户每 7 天自动收 diff 邮件
- **产品化待办（P1）**：新客户绑定 → 立即首检 → 立即发"开通首报"（当前要等下一拍 ≤30 分钟）；月报固定日期自动送达（不依赖客户来控制台"拉"）
- **销售素材**：0 号客户的"100 > AppLovin 86"对比可直接进提案（口径：同一检查器同一时点，可复跑验证）

## 8. 90 天验证目标

- **30 天**：第②层监控绑定 ≥10 域名（存量投放客户优先）；月更报告第 2 期；第③层 packaging 完成（三档交付物清单+报价单+合同附件）
- **60 天**：第③层首单成交 1–3 家（基础档切入），拿到真实 before/after 获客成本曲线；Pro 付费 ≥3 家
- **90 天**：跑通"月报→续约"完整一轮；交付产能实测；用首批客户数据回填 §2.3 定价与 §4 产能假设，定 2027 Q1 扩张计划

---

## 9. 交付与运维纪律（防再犯清单，随事故滚动补充）

> 每一条后面都是真实踩过的坑（2026-10 ~ 11）。新成员/新会话上工前先读这节。

1. **重启必须验证"真的重启了"**（2026-11-02 事故）：从错误 cwd 调 `_launch8080.bat` 会报"不是内部或外部命令"，**旧进程继续答 health 200**——看起来一切正常，实际带旧代码跑。已加护栏：bat 比对重启前后 PID，相同则 `[FAIL]` 拒绝通过；成功时打印新旧 PID。调用方必须记录 `[ok] ... serving PID` 一行。
2. **重启入口只有一个**：`AI广告/_launch8080.bat`（必须在 AI广告 目录运行）或 `openrtb-bidder` 内 `npm run restart` / `_restart8080.bat`。bat 必须保持纯 ASCII + CRLF（LF 会让 cmd 标签解析失败；中文路径靠 `%~dp0` 规避 GBK 码页）。
3. **并行会话纪律**：工作区常有其他会话的脏文件（models/astro/pub_sdk 等），提交**永远点名文件**，禁止 `git add -A`。
4. **口径变更灰度**：体检器新增/改权重会一次性改变所有存量客户分数——新检查项先"探测不扣分"，灰度后再议入分，并在 growth-geo 检查项表同步标注。
5. **调研结论必须当场落库成文档**（BP_GEO v1 曾丢过一整轮市场调研）；重要数字带引注与复核日期。
6. **对外口径三条**：讲所得不讲引擎机制；不摆冷启动数字；规划中的能力标注"规划中"，不拿代理指标冒充（llms.txt 只当低权重增强项，Google 官方已列"不需要做"清单）。
7. **复验管线选择**：本机回环抓 dellai.xyz 跨洋不稳（超时/重置偶发），静态改动用离线口径复算或源站直查；不要用 `?x=1` 穿透缓存（污染 landing_check 时间序列）。CF 边缘短 TTL（s-maxage=60）已验证，≤90 秒全网生效。
8. **价值交付=push**：数据自动生成 ≠ 客户感知；监控简报（提及率/引荐流量/健康分）必须主动送达，0 也如实报（0 是基线）。

## 引注（市场数据来源）

- GEO 市场规模：[Presenc.ai](https://presenc.ai)（$1.8B→$13.1B/2030）、[Coherent Market Insights](https://coherentmarketinsights.com)（$2.7B→$26.9B/2033）、Dimension Market Research（US $365M→$6.4B/2034）、Global Industry Analysts（服务市场 $886M/2024）
- 代理服务定价：[FirstPageSage](https://firstpagesage.com/seo-blog/geo-aeo-pricing-statistics)（中位 $6,850/月，+66%，比 SEO 贵 45%）、[The Digital Elevator](https://thedigitalelevator.com/blog/aeo-and-geo-pricing-guide)（$2–8k）、[Discovered Labs](https://discoveredlabs.com/blog/aeo-agency-pricing-what-10k-20k-month-buys-you-in-ai-visibility-leads)（B2B SaaS $10–20k）、[Young Company](https://youngcompany.com/knowledge-base/how-much-do-marketing-agencies-charge-for-aio-geo-and-seo-in-2026)（企业 $10–25k+）、[PierView](https://www.pierview.ai/guides/how-to-price-aeo-geo-services)、[RevVGrowth](https://www.revvgrowth.com/geo/geo-agency-pricing)、[Conductor](https://www.conductor.com/academy/seo-aeo-pricing)、[The Remarkable Agency](https://theremarkableagency.com/blog/aeo-geo-agency-cost)（<$1,500=贴牌假 GEO）、[OutreachBloom](https://outreachbloom.com/aeo-geo-pricing-guide)（月费÷承诺引用量计价模式）、[Stackmatix](https://www.stackmatix.com/blog/aeo-services-pricing)、[Hamster Garage](https://www.hamstergarage.com/article/ai-visibility-agency-guide)（$5k–150k 谱系、领先指标 60–90 天）
- 同行交付拆解：[Everything-PR](https://everything-pr.com/every-pr-firm-will-need-a-generative-engine-optimization-practice-by-2027-heres-why)（94% CMO 加预算、Digital PR 最高杠杆）、[ITWire](https://itwire.com/guest-articles/guest-opinion/geo-specialists-are-betting-on-reddit-but-the-playbook-is-still-being-written)（Reddit 只是拼图一块）、[r/LLMTraffic](https://www.reddit.com/r/LLMTraffic/comments/1wbgg75/google_published_a_what_you_dont_need_to_do_list)（Google 官方"不需要做"清单点名 llms.txt）、[DemandDrive GEO Playbook](https://www.demanddrive.com/insight/the-generative-engine-optimization-playbook)、[BrightTail GEO Playbook](https://www.brighttail.com/ebook/ai-search-optimization-geo-playbook)、[Jakob Nielsen GEO 指南](https://jakobnielsenphd.substack.com/p/geo)（引文友好内容结构）、[r/seogrowth 社区质疑](https://www.reddit.com/r/seogrowth/comments/1wxku8d/what_does_a_geo_agency_actually_do_for_you_every)（月度交付信任赤字）
- KPI 体系：[OptimizeGeo](https://www.optimizegeo.ai/blog/ai-share-of-voice)、[Symphonic Digital](https://www.symphonicdigital.com/blog/understanding-share-of-model)（Share of Model）、[Ilya's Marketing Hub](https://ilyasmarketinghub.com/ai-search-visibility-metrics-kpis)（Prompt 覆盖率）、[Backstage SEO](https://backstageseo.com/blog/ai-visibility-metrics)（8 指标框架）、[Cairrot](https://cairrot.com/blog/aeo-reporting-guide-marketing-agencies)（代理报表口径）、[BrandLight](https://brandlight.ai/platform/ai-visibility)（Citation Impact Score）、[Evertune](https://www.evertune.ai/resources/insights-on-ai/how-to-track-brand-share-of-voice-in-ai-search-and-geo-optimization)
- 工具定价：Otterly $29–489、Peec AI $95–495、AthenaHQ $295+、Profound 企业报价（第三方评测汇总，2026-10，实价以官方为准）
- 流量证据：[Ahrefs](https://ahrefs.com/blog/ai-overviews-reduce-clicks-update)（#1 位 CTR -58%）、[Seer Interactive](https://www.seerinteractive.com/insights/aio-impact-on-google-ctr-2026-update)（AIO 查询自然 CTR -61%）、Similarweb（零点击 56%→69%，AIO 场景 83%）、Adobe（AI 引荐零售流量 +805% YoY）、DataDome/Boostability（ChatGPT 占 AI 引荐 80–88%）、Genero/Attrifast（B2B SaaS AI 转化 2.7% vs Google 1.4%）
- ⚠ 以上第三方数字随时间变化频繁，对外引用前逐条复核官方原文；引用我们时注明样本口径
