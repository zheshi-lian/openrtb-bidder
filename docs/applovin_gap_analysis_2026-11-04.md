# AppLovin Ads + MAX 逆向与 dellai 对标复核（2026-11-04）

> 前版：`docs/applovin_gap_analysis_2026-10-27.md`（三面主链路对标 + 5 P2 遗留）。
> 本版两件事：①确认 10-27 遗留 5 个 P2 已全部收口；②补齐 10-27 没深挖的**数据引擎**维度——逆向 AppLovin AXON 2，对照 dellai 数据飞轮 11-04 收口后的真实现状（所有平台数字为当日对本机 MySQL zhuque 库只读实测，非文档转述）。
> 竞品事实来源见文末 Sources。AppLovin 数字来自其公开材料与第三方分析，含宣传成分，取其量级不取其精度。

---

## 结论先行

**功能面：可以对标。** 三面主链路全部在位；10-27 遗留的 5 个 P2（webhooks 测试 / DNS 验证 / ads.txt 自助 / DSP-02 商店填单 / budget_tuner 入口）已全部接线关闭。19 种广告形态（13 经典 + **6 AI 形态 MAX 结构性没有**）、15 维报表（含 network/partner）、MMP 五家、SKAN/MTA/增量归因、三账对账+修账台面均在位。剩余缺口 6 项，全部是"生态/成熟度"级而非"主链路"级。

**数据引擎：机制上可以对标，统计上还不可以。** 学习闭环五环（特征→模型→曝光→反馈→回填）2026-11-04 全部闭合且口径诚实（provenance='real'、决策向量零 skew、fail-closed 计费）；但闭环的下游产物全部卡在样本量门槛——**ml_calibration 0 行、价值塔 n=34、eCPM′ 影子计数 4、v5 特征仅 9 行**。差距不在代码在燃料：8 天 4,281 次胜出、73 条转化 vs AXON 日 150 亿请求。

一句话：**零件全齐且已焊死，等的是让 67 条转化变成 6,700 条的流量规模。**

---

## 〇、竞品逆向摘要

### AppLovin Ads（AppDiscovery → 2025-10 起名 Axon Ads Manager）
- 投放目标 4 类（安装/ROAS/CPE/CPP 类）；**无手动定向**——定向、出价、优化全交 AXON 自动化，广告主只设 KPI 与预算。
- Creative-first 工作流：creative sets 为中心组织后台；Creative Studio（AI 生成素材）+ SparkLabs；电商向 Shopify 集成 + Catalogs 商品目录 + DPA 动态商品广告 + Axon Pixel。
- 自助门槛：官方最低 $10/天，实操建议 ~$500/天（AXON 学习需要量）；2025 年访问需邀请码/排队，2026 年中才全面开放。
- **对比口径**：dellai 的决策层同样是引擎全自动（三塔逐请求打分 / auto_bid 分段乘子 / shading / budget_tuner / Copilot 提案）；「手动」仅指保留了一层**可选的声明式定向约束**（广告主可设可不设的过滤条件，bid_kernel.js:319-406）。AppLovin 连这层约束也取消（人群/兴趣开关都不给），全部交给模型。差异是「要不要约束层」，不是「要不要引擎」；小样本阶段保留约束层反而更稳（不依赖学习量达标）。

### MAX（mediation，流量主面）
- 统一实时一价拍卖，20+ 第三方网络与自有需求同场同权；Auto-CPM 自动调网络底价；Direct Sold 直售线+专项报表；内置 A/B（网络/价格点/地区配置）。
- 报表：实时报表（DAU/RPI/留存/ARPDAU）+ **用户级与曝光级收益数据**（内建报表或 API，可喂 MMP）；Revenue Reporting API。
- Ad Review 自动标记问题广告与竞品广告；Mediation Debugger 一天完成接入质检。
- 格式 6 种（rewarded/app_open/interstitial/MREC/banner/native）；MMP 集成六家（AppsFlyer/Adjust/Singular/Kochava/Tenjin/Branch）；对流量主免费。
- **对比口径**：dellai 19 形态 > 6；审核自动化+媒体拉黑广告主+逐行修账台面 > Ad Review；SDK 6 端（web 2.3.8 / android 1.1.0 / ios·flutter·unity·rn 0.9.0）——端数更多但原生端成熟度低于 AppLovin。

### AXON 2 数据引擎（真正护城河）
- 闭环双信号：**MAX 竞价数据**（每条曝光的完整出价风景：谁出价/谁赢/成交价）+ **Adjust 安装后事件**（购买/订阅/关卡通关），历史上还有自家游戏组合与 MoPub 供给、Wurl CTV。
- 机制：深度学习 + 强化学习反馈环（新素材 500 曝光→15 点击→特征放大/削弱→持续自我迭代）；预测目标=用户 LTV 与下游高价值事件，逐曝光预测"哪个广告主最可能达成结果"。
- 量级：日处理 2.5–3.5 PB、日广告请求 150 亿（月 4 万亿）、DAU 14 亿+、每秒 5 亿数据点、网络内活跃应用 200 万+。
- 五环飞轮：更聪明的 AI → 更好 ROI → 更多广告主/开发者 → 更大规模 → 更多数据回流。不买卖第三方数据；冷启动靠情境与临时信号。

---

## 一、广告主投放面对标（vs AppLovin Ads）

| # | AppLovin 能力 | dellai 现状（证据，根目录=openrtb-bidder） | 判定 |
|---|---|---|---|
| A1 | 出价目标 CPM/CPA/ROAS/CPI 类 | 全部在代码：goal_type 分支 bid_kernel.js:509-512；CPA/ROAS 出价公式 ml/multi_objective.js:128-150；oCPI 由 launchpad 折算（launchpad.js:428-441）；tROAS 实际 ROAS 反馈乘子 bid_kernel.js:570-574 | ✅ 对标（注意：CPA/ROAS 现无在投计划，代码在位、燃料待量级） |
| A2 | AXON 全自动出价/优化 | budget_tuner 阶梯调优+审计（budget_tuner.js）；auto_bid 分段乘子热路径（bid_kernel.js:459-469）；pacing/daypart（pacing.js:131-172）；Copilot 提案（copilot.js，灰度） | ✅ 对标（"自动+可解释"双轨；预算调优默认跑全部 active 计划，auto_bid 乘子逐计划 opt-in——MIN_CONV=20 门槛下默认开也无料，诚实设计） |
| A3 | 定向 | AppLovin 无手动定向；dellai 13 维热路径定向（品类图谱/geo/OS/设备/事件受众/CRM 人群包/排除/再营销/兴趣/lookalike，bid_kernel.js:319-406） | ✅ 超对标（差异=是否保留可选约束层，见 〇；决策层同为引擎全自动） |
| A4 | Creative Studio / SparkLabs | AI Creative Studio 生成/DCO/i18n（routes_creative_auto.js）+ creative_batch + t2v 文生视频（wan3.0，routes_t2v.js）+ 创意 A/B Thompson（creative_ab.js） | ✅ 对标；弱项=playable 立体模板（P3 维持） |
| A5 | Shopify/Catalogs/DPA 商品目录 | 无。dellai 的对应打法是 AI 原生形态（答完学会赞助产品=广告即 onboarding），不做电商目录 | ⚠️ 有意不做（AI 原生旗舰路线替代） |
| A6 | 逐曝光预测 + 计划诊断透明 | 三塔逐请求打分（bid_kernel.js:485-494）+ 出价透视 /bid-insight（bid_kernel.js:679-688）+ 计划诊断 60 条 no-bid 原因码（bid_kernel.js:282-313） | ✅ 对标且更透明（AXON 黑盒不给逐请求透视） |
| A7 | Agent/API 入口 | MCP 工具面阶段②（discover_offers + report_outcome，只读真实库存，routes_agent_tools.js:41-114）；Agent 晨报/诊断/审计（routes_agent.js）；REST+API Key 全套。AppLovin 无对外 agent 工具面 | ✅ 超对标（阶段③半自动出价未立项） |
| A8 | 自助门槛 | 无门槛注册+人民币小额可投（实测 ¥0.042 精确扣费闭环） | ✅ 差异优势（AppLovin $10/天官方下限、实操 $500/天、曾邀请制） |

## 二、流量主变现面对标（vs MAX）

| # | MAX 能力 | dellai 现状 | 判定 |
|---|---|---|---|
| B1 | 统一拍卖 | /ssp/bid 统一拍卖多需求同场；**二价清算**（刻意不一致，宏/结算/对账全按二价设计，10-27 已裁决） | ✅ 对标（模式刻意不同） |
| B2 | Auto-CPM 自动底价 | 分国家底价在位（waterfall_rules floor_cny，server.js:1898-1909）；**自动调 floor 闭环仍无**（P3 维持：建议做"周级 floor 建议器"只建议不改） | ⚠️ 唯一明确功能缺口 |
| B3 | Direct Sold + 专项报表 | waterfall sequential 模式 + ad_units network/bid_strategy/waterfall_priority 列在位；无直售专项报表 | ⚠️ 部分（P3：有直售需求再做） |
| B4 | 内置 A/B | 创意级 Thompson A/B 在位；waterfall/配置级 A/B 无 | ⚠️ 部分（统一拍卖下价值有限，维持 P3） |
| B5 | 用户级+曝光级收益 API | 曝光级 bid_win_log 全量在库（对账以它为准）；15 维 publisher 报表含 network/partner（routes_advertiser_console.js:15-38）；**缺面向 MMP 的 user-level ad revenue 标准 API** | ⚠️ 部分（曝光级已有，用户级 API 缺） |
| B6 | Ad Review | 三级审核+规则引擎 auto-all+brand-safety+媒体拉黑广告主（bid_kernel.js:243-259） | ✅ 超对标 |
| B7 | Mediation Debugger | pub_sdk 2.3.8 空拍 toast 自诊+SDK 六端+自助验证闭环（webhooks 测试/DNS TXT/ads.txt 三件已接线，本次确认收口） | ✅ 对标 |
| B8 | 格式 | 19 形态（13 经典+6 AI）vs MAX 6 形态 | ✅ 超对标 |
| B9 | MMP 集成 | 五家 S2S 宏模板+provision/health/self-test/postback-log（mmp_hub.js，routes_mmp.js） | ✅ 对标（少 Branch 一家，P3） |
| B10 | 需求生态 | 生产仅自有 DSP（EXTERNAL_DSP_HTTP 未配）；适配器包 5 个+Pangle/AppLovin 私有协议入向适配（protocol/）；MAX 是 20+ 网络生态 | ⚠️ 真差距=外部需求方生态（与 MCP 战略"差三步"同口径） |
| B11 | 报表粒度 | hour 已验证；country 维度拆分维持 P3 | ⚠️ P3 维持 |

## 三、数据透明度（vs MAX S2S/结算）

| # | 能力 | 判定 |
|---|---|---|
| C1 | S2S 宏回传（8 宏+他证对账） | ✅ 对标且口径更严 |
| C2 | 三账核对+修账台面 | ✅ 超对标（recon CSV 10-04~11-02 连续 24 份；孤儿隔离+repair-wins 补记补扣） |
| C3 | 审计 | ✅ 超对标（全局审计钩子+agent_action_log+budget_tune_log+insight_apply_log） |
| C4 | MMP/SKAN/MTA/增量 | ✅ 骨架对标；**SKAN ECDSA 验签未启用**（无 SKAN_PUBKEY_PEM）、CONV_REQUIRE_AUTH 在攒数据未切——iOS 转化可信度打折 |
| C5 | 开放 API | ⚠️ REST+API Key+scope 全在；无机器可读 OpenAPI 契约（openapi.html 是手写页） |

## 四、数据引擎专章（AXON 2 vs dellai 数据飞轮）

### 4.1 机制层：五环同构，dellai 已闭合（2026-11-04 收口）

| 环节 | AXON 2 | dellai 现状 | 判定 |
|---|---|---|---|
| 信号采集 | MAX 竞价全景+Adjust 事件 | **bid_bid_log 竞价全景含败者出价**（每请求逐条落 partner+price+won，routes_ssp.js:688-695）+ bid_win_log 赢家带 feat_ml 上下文（imp_id 可 join 全景）+ app_event/sdk_event（777 条）+ AI 交互信号（bid_win_ai_feature 156 行） | ✅ 同构且视角更全（拍卖主持人天然看全景；MAX 只见接入自己的网络） |
| 特征 | 大规模稀疏+行为 | v4 29 维在线/v5 35 维双写；决策向量=落库向量零 skew；PSI 漂移监控>0.25 告警 | ✅ 同构+口径诚实 |
| 模型 | 深度学习+RL | 三塔 LR（pCTR/pCVR/pLTV）在线 SGD+计划塔冷启动融合+神经先验覆盖热路径 | ⚠️ 表达力低一代（有意：小样本下 LR 是正确选择；升级骨架 registry/灰度已在） |
| 曝光反馈 | RL 特征放大环 | onWin 每胜出必学负样本不采样；onClick/onConversion 六处接线（含 rewarded_complete） | ✅ 闭合 |
| 回填/校准 | 持续自迭代 | 标签回填+存量修复已跑（labeled 2,511/3,304，bias 校准到真实基率 0.9%）；**校准器 refit 因 <200 样本从未产出（ml_calibration 0 行）** | ⚠️ 回填闭合、校准断料 |

### 4.2 产物层：卡在样本门槛的四个下游（全部"代码就绪、等数据"）

| 产物 | 门槛 | 现状 | 解锁条件 |
|---|---|---|---|
| 校准器（吸收幻影负例+神经过自信） | refit 需 ≥200 conv 样本 | 67 条 → 0 行 | 转化 ×3 |
| 价值塔（ROAS 出价燃料） | — | n=34 | 有真实金额回传的转化 |
| eCPM′ 排序切正赛 | 双跑 ≥5,000 样本+一致率 | 影子计数 4（重启清零），ECPM_FACTOR_LOG 未开 | 流量 ×10^3 |
| v5 35 维灰度 | 离线 AUC 达标 | 9 行 v5 | 流量+时间 |

### 4.3 量级层：唯一真正的护城河差距

- dellai：8 天 4,281 胜出 / 73 转化 / 21 媒体 / 31 计划（CPM 30 + IMPRESSIONS 1，CPA/ROAS 0）。
- AXON：日 150 亿请求 / 14 亿 DAU / 200 万应用——差 **9 个数量级**。
- 这一项不是代码能解决的，解法就是 MCP 战略的"差三步"：外部买方、外部流量、agent 入口。**数据引擎的一切下游升级都是流量解锁的自动过程，唯一手动前置=把流量做进来。**

### 4.4 对标判定标准（供后续复验）

说"数据引擎可以对标"要同时满足四条，当前 2/4：
1. ✅ 机制完备：五环闭合、口径诚实、fail-closed；
2. ✅ 工程质量：零 skew、PSI、审计、幂等；
3. ❌ 统计成熟：校准器产出、价值塔 n 达标、auto_bid MIN_CONV=20 按计划可达；
4. ❌ 效果验证：eCPM′ 切正赛、v5 灰度、AUC 对比有真实留出集结论。

---

## 五、缺口清单（本版全量）

**功能缺口（按优先级）**
1. ⚠️ Auto-CPM 等价物：底价自动优化建议器 → **已实现 2026-11-04**（REQ-G1，routes_floor_advisor.js + waterfall.html 第⑤卡）
2. ⚠️ SKAN 验签启用（SKAN_PUBKEY_PEM）→ **已实现 fail-closed 机制**（REQ-G2；真钥待配 SKAN_PUBKEY_FILE）
3. ⚠️ user-level ad revenue API → **已实现 2026-11-04**（REQ-G4，/api/publisher/adrevenue/user-level）
4. ⚠️ OpenAPI 机器契约 → **已实现 2026-11-04**（REQ-G5，/openapi.yaml + _audit_openapi.js）
5. ~~报表 country 维度拆分~~ → **核查后撤销此缺口**：10-27 已收口（PERF_DIMS.geo=country 列 + publisher report 独立 country 维，routes_reconciliation.js:407-409）——判缺失前先 grep 的教训再次应验
6. ⚠️ MMP 集成补 Branch（P3，待触发）
7. ⚠️ CONV_REQUIRE_AUTH 切换（运营动作：11-04 实测 5 天 18 笔 < 50 门槛，继续观测）

**生态差距（非本仓单点可解）**
7. 外部需求方/外部流量/agent 投放入口——与 [[MCP 战略]]"差三步"同一条，是 MAX"20+ 网络"与 AXON 燃料的共同缺口。

**刻意不一致（勿再立项）**
- 一价 vs 二价；约束层取舍（AppLovin 取消定向约束 vs dellai 保留 13 维可选约束、决策层都是引擎自动）；电商 DPA 路线 vs AI 原生形态路线；first-price 双模式（10-27 砍决）。

**刻意不追的"超对标"幻觉**
- 14 亿 DAU / PB 级管道等 AXON 量级数字不作为对标目标；dellai 的对标位是"机制完备+透明可对账"，量级靠生态三步。

---

## 六、2026-11-08 补记：现在就能做的追赶动作（按「零风险 → 需流量」排序）

> 起因三问：聚焦簇换成漫剧/短剧、意图强度进竞价会不会拖速度、v4/v5/v6 版本线。以下动作都不需要新增模型塔，也不需要等外部客户。

### 6.1 速度实测（本机 8080 `/openrtb2/bid`，400 请求并发 10，同批交错 on/off）

| 项 | 实测 |
|----|----|
| `aiInteraction.analyze()` 纯内存单次 | **2.6–6.7 μs**（10 万次循环） |
| 分组 ABBA 首轮 | OFF p50 64.8ms / p95 357.6ms；ON p50 44.4ms / p95 123.2ms（**OFF 反而慢 31%~66%**） |
| 交错复测 | OFF p50 63.1ms / p95 252.0ms / p99 327.2ms；ON p50 78.1ms / p95 260.0ms / p99 333.9ms（ON 慢 23.8% / 3.2% / 2.1%） |

**判读**：两轮差异**方向反转** → 差异来自引擎 DB/IO 抖动，不是 `ai_signals`。纯函数 6.7 μs 相对 60ms 量级 <0.02%，不构成拖累。当前 p50 约 60ms 远高于历史本地 6–10ms 基准，热路径里真正的 I/O 是：`blockedAdvertisersOf()`（每请求）、`mmpAttrib()` + `landingHealth.pageQualityFor()` + 全量 `primeScoreOf()`（每候选，且 `ECPM_PRIME_RANK=0` 关掉正赛时**照样跑**）。

### 6.2 结论：意图强度不应该进竞价

代码事实：`intent_strength` 只算出来、回传给开发者、随 `feat_ml` 落训练特征；不进 `score`、不进 `bidMicros`、不进 eCPM′。实际进热路径的是 `interruption_cost`（eCPM′ 的 UX_cost，shadow）与 `categoryBoost`（相关性最多 +0.25，真实影响出价）。把 `intent_strength` 再塞进排序公式 = 逐曝光多一个没有标签校准的乘子，既增加不可解释性又增加博弈面，**这才是「差异化变拖累」的唯一现实路径**。AXON 的做法是把逐曝光深特征放离线/近线、在线只做查表打分——交互特征的正确位置是训练特征集（v5 shadow）与标签，不是实时公式。

### 6.3 现在就能做（零风险，按优先级）

| # | 动作 | 为什么排这里 | 状态 |
|---|------|-------------|------|
| 1 | 聚焦簇切到漫剧/短剧：两个枚举 + 图谱准入 + 建计划下拉 + eCPM 目录 + Agent 关键词 | 换簇不改引擎，是最快的「缩小样本空间」动作；同簇买量与变现结构同构 | ✅ 已落盘 |
| 2 | 把单集解锁 / 激励完播 / 次日留存接进 `conv_log` 事件字典 | 唯一能缩小与 AXON 差距的是**可信标签**，不是换更深网络 | ✅ 已落盘（`growth_attrib` 1.1 + `event_dict` 同名） |
| 3 | 影子观测的两次 await DB 从热路径挪走 | p50 抖动主因；正赛未开时这些因子只喂影子分数 | ✅ 已落盘（同步 peek + fire-and-forget 补热） |
| 4 | 三根版本轴收敛成**一条基线** | 避免把 v4/v5 误判成「模型回退」、把 v3 训练 spec 当线上权重 | ✅ 已落盘（`model_baseline.js` + CORE 护栏） |
| 5 | 门槛看板 | 让「等数据」变成可观测进度条，而不是一句口头话 | ✅ 已落盘（`/api/ml/snapshot.readiness` + `dashboard.html`） |
| 6 | **竞价核心去人工先验**（用户追问后加做） | `CATEGORY_GRAPH` 的 0.30/0.45/0.70 无数据依据却乘进排序分；`categoryBoost` / `interruption_cost` 是无标签校准的实时乘子 | ✅ 已落盘，见 6.5 |
| 7 | 数据驱动品类亲和度 | 不是删掉权重就完事，要给出「权重从哪来」的答案 | ✅ 已落盘（`category_affinity.js`，默认中性关闭） |
| 8 | 不做：换更深网络 / 用 Kaggle 竞赛权重 / 合成样本凑 200 门槛 | production ESMM 已达 Bayes 上限 99.8% / 97.2%，差距在燃料不在结构；竞赛权重 provenance 不合规 | ❌ 明确不做 |

### 6.5 竞价核心应该怎么改（2026-11-08 第二轮，已实施）

用户追问：「不是为了 15ms 噪声改竞价核心，而是竞价核心应该怎么改」「与游戏 0.30–0.45 这些数据是什么依据」。

**诚实回答：0.30 / 0.45 / 0.70 / 0.92 全部是按语义拍的人工先验，没有任何真实成交或转化数据支撑**。它们此前做了两件事：① `catEdge` 直接乘进 `_rankOf()` 的排序分；② 缺失时还用 `CAT_ADJACENT_MIN=0.55` 兜底再乘一次。这等于让一个没依据的常数决定谁赢，正是「差异化变拖累」的结构原因。

改完的分工：**准入靠规则，排序靠引擎**。

| 位置 | 原来 | 现在 |
|----|----|----|
| `server.js catAdjacency()` | 返回人工边权数值 | 只在这里折算一次成 `0\|1`（准入/不准入），`CAT_ADJACENT_MIN` 变成准入线而非权重下限 |
| `bid_kernel._rankOf()` | `* (Number(x.catEdge) \|\| 0.55)` | `* (Number(x.catAffinity) \|\| 1)`，默认恒 1 = 排序完全由出价 / eCPM′ / 相关性决定 |
| `bid_kernel.score` | `rel.score + categoryBoost(cge*0.25)`，经 `bidAdjust=(1+0.5*score)` 真实改出价 | `rel.score` 只由 LR 相关性决定；boost 降为 `cand.aiCategoryBoost` 影子字段 |
| `primeScoreOf.interruptionCost` | `_ai.interruption_cost`（人工时刻系数 × uxCost 0.30） | 恒 0，降为 `cand.aiInterruptionCost` 影子字段 |
| MMP / 落地页健康 | 每候选 `await` 两次 SQL | 同步 `attribPeek` / `pageQualityPeek` + fire-and-forget 补热，热路径零 await |

`category_affinity.js` 回答「那权重应该从哪来」：近 30 天 `bid_win_log.cats × adv_campaign.app_category` 曝光 + `conv_log` 转化，按全局基率做贝叶斯平滑，单个品类对 ≥200 次真实曝光才采信；`CAT_AFFINITY_APPLY=1` 才参与排序，默认关闭（冷启动中性 1.0）。**没有数据时不编差异，有数据时由数据说话，人不再填系数。**

边界：LR 相关性向量是在线模型先验（有 `production.eval.json` 门禁与 Bayes 上限验证）；`delivery_engine` 的参数表仍在 shadow，切正赛另有 5000 影子样本门槛。这次移除的是「无数据依据且我按语义拍的品类边权 + AI 交互乘子」，不是把所有模型参数都删掉。

### 6.4 与 AXON 的差距没变，但路径更短了

AXON 的护城河是「MAX 全景出价 + Adjust 安装后事件 + 逐曝光 LTV 出价」的**量级**（日 150 亿请求量级），本平台是 8 天 4,281 胜出 / 73 转化。换一个聚焦簇不会缩小量级差，但会把有限转化集中在**同一个可复用的价值模型**里（单集付费 / 会员 / 激励完播），让 LTV 塔的标签更早达标。这就是现在唯一有意义的「追赶」：不是追模型，是追**同簇可信标签密度**。

### 6.6 生产就绪复核（2026-11-08 第三轮）：答案是「还没有」

用户问「不追求 AXON 的规模和深度，但目前是否真的完全准备好投入生产」「各版本优势是否都收拢到基线」。独立复核后必须把两件事分开：

| 层 | 判定 | 证据 |
|----|----|----|
| 工程层（不崩、不编数、可回滚、可观测） | ✅ 基本就绪 | CORE 23/23、798 PASS / 0 FAIL；所有新模块 fail-soft；门槛看板如实显示未达标 |
| 模型能力层（宣称的优势是否兑现） | ❌ **未就绪** | 见下 |

复核查出的四个硬事实（都是上一轮"一条基线"结论里被掩盖的）：

1. **`models/v6.esmm.json` 根本不存在**。它只是 `production.eval.json` 里一个悬空的 `model` 字段名。所谓"把 v6 设成基线"是误解——设的是 `models/production.esmm.json`（文件内 `version: 1`，**v2 形状 7 稀疏+9 稠密**）。
2. **在线是两个打分器，不是一个**。`bid_kernel` 先算 LR（29 维 v4）再用神经 ESMM 覆盖；覆盖前提是 `neural:ctr/neural:cvr` 两条校准曲线都在。实测 `CAL_KEYS=ctr:0,cvr:0`，`neural:*` 缺失 → **神经分不参与出价，`neural.enabled=true` 是命名误导**，已加 `neural.bidding` 区分。
3. **v5 / v3 / ai_signals 的优势确实没收拢**。`buildRow` 算了 12 个 `ai_*` 字段，但 `neural_cvr.translateRow` 严格按权重 `spec.fields/denseCols` 取值，生产权重是 v2 形状 → **全被丢弃**；`ml-pipeline/models/reallog_v3_smoke.json` 是唯一 v3 权重（1 epoch、未评估、未上线）。`verify_v3_features.js` 只校验字段名/归一规则同构，**不校验生产权重吃不吃这些字段**，校验通过容易误读成"已接通"。
4. **上一版 `model_baseline.js` 是假绿**：把 LR 的 29 维和神经的 9 稠密放进同一个 `BASELINE` 并同时断言两者"一致"，9 项全绿其实是两个不相干模型各对了一半。

已修：`model_baseline.js` 重写为 `channels`（LR / neural_v2，各带 `bidding`）+ `capabilities`（逐项 `active / shadow_only / not_wired / computed_but_ignored / evaluation_only`）+ `production_ready=false` + `blockers`；`/api/ml/snapshot` 增加 `neural.bidding` 与 `readiness.production_ready / blockers / bidding_channel`；`dashboard.html` 标题区分「可投产」与「达标进度」；`verify_model_baseline.js` 增加"未收拢项必须如实声明""恰好一个通道出价""v6 不是权重文件""smoke 权重不得上线"等断言。

**现在能对外说什么**：可以接真实流量、账务与竞价不会因模型改动出错；**不能**宣称神经模型/AI 交互特征/eCPM′ 正赛已带来效果，也不能用 `production.eval.json` 的 AUC 代表含 v3 AI 特征的下一代模型。

**距离投产还差什么（不是换更深网络，是补燃料与接线）**：① `neural:*` 校准样本 5→200（等 48h 窗口真实回流，禁止合成凑数）② 用 v3 spec 正式训练 + 评估 + 灰度，把 AI 特征真正接进权重（当前 smoke 权重不可直接切）③ eCPM′ 影子 0→5000 再评估切正赛 ④ 聚焦簇可信转化 0→50 ⑤ 品类亲和度 1→10 对达标后才考虑 `CAT_AFFINITY_APPLY=1`。

---

## Sources

- [AppLovin Monetization（MAX 产品页）](https://www.applovin.com/en/monetization)
- [MAX Auction Dynamics](https://support.applovin.com/en/max/demand-partners/auction-dynamics)
- [MAX Auto-CPM](https://support.applovin.com/en/max/max-dashboard/networks/auto-cpm)
- [MAX Getting Started](https://support.applovin.com/en/max/getting-started)
- [MAX Reporting APIs（含 User-Level Ad Revenue API）](https://support.applovin.com/ko/max/max-dashboard/reports/reporting-apis)
- [About AppLovin's Axon AI（法务页技术口径）](https://legal.applovin.com/about-applovins-axon-ai)
- [How we drive value and handle data（AppLovin 官方博客）](https://www.applovin.com/en/archived-blog/how-we-drive-value-and-handle-data)
- [Klover.ai：AXON 2.0 与数据飞轮分析（2.5–3.5 PB/日、150 亿请求/日、14 亿 DAU 等）](https://www.klover.ai/applovin-ai-strategy-analysis-of-dominance-in-advertising)
- [Axon Ads Manager 自助上线与预算门槛](https://creatify.ai/blog/axon-applovin-ads-manager-setting-up-your-first-video-ad-campaign) · [DiscoverMyBusiness（$10/天）](https://discovermybusiness.co/applovin-ads-advertising-platform-pricing) · [WKND（$500/天建议）](https://wkndagency.com/applovin-axon-services)
- [AppLovin Ads 全面开放](https://www.applovin.com/en/blog/applovin-ads-now-open)
- [Creative-first flow（AppLovin Support）](https://support.applovin.com/en/growth/promoting-your-apps/welcome-to-applovin/creative-first-flow)
