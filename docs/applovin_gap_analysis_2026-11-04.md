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
