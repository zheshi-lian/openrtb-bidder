# C/D 档开发需求定义（2026-11-01 · 待开发清单 PRD）

> 范围：上一轮盘点中 C 档「明确未开发」的 7 项，逐项定义到可排期粒度（背景/依赖/范围/数据与接口变更/验收/工作量）。
> 优先序原则：**先喂模型（R-A/R-B）→ 再建类目与塔（R-D/R-C）→ 最后开新面（R-E/R-F/R-G）**。D 档（真实付费客户）不设开发项，由公域推广（docs/utm-playbook.md）+ 自有广告主自证承担。

---

## R-A · AI 交互特征进训练特征集（P0 · R10 模型护城河的对策主体）【数据面 ✅ 2026-11-01 完成：ai_signals 透传 + v5 双写落库；剩余=等样本→离线训 v5 权重→灰度切在线】

**背景**：9 个 AI 交互信号（session_turn_count 等）SDK 全栈采集、落 `bid_win_ai_feature` 表，但**没有进 ESMM 特征向量**（ml/feature_store FEATURES 不含）——采集了没喂模型，R10（模型优势被追平）的对策等于没开工。

**依赖**：bid_win_ai_feature 有足够带标签样本（真实回流≥2 周后收益显现）；无其他硬依赖。

**范围**：
1. feature_store 新增 v5 特征版：把 6 个可用信号（session_turn_count / task_completion_depth / content_generation_engagement / session_duration_sec / retry_count / tool_invocation_count）做分桶/哈希并入 FEATURES；generated_units_bucket / edit_ratio / modality 视样本量二期；
2. 竞价热路径写入点（routes_ssp.js:886 ml.onImpression 的 ctx）透传 ai_signals（已有 `imp.ext.ai_signals`，接线而非新采）；
3. 特征版本切换走灰度：v4 基线留存，v5 先 shadow（provenance='real' 双写）对比 AUC 再切。

**验收**：同一留出集上 v5 特征 AUC(CTR) ≥ v4 + 0.01，或 AI 簇内 AUC 提升 ≥0.02；无回归则全量切 v5 并更新 ml_feature_ref 基线。
**工作量**：特征定义+接线 2–3 天；shadow 对比窗口 1–2 周（跑在真实流量上）。

## R-B · D 因子完整版（MMP 归因回传 · P1）【✅ 2026-11-01 存量核实：inbound postback/HMAC 验签/防重放/mmp_postback_log/attribOf/外发 click 宏模板（postback_url 兼 {impid}{clickid}{cid}{publisher}）全部已在——本项无需开发，直接配置广告主即可】

**背景**：D 因子已用 mmp_hub.attribOf 真实化（attribution_partner 兜底），但与 Adjust/AppsFlyer 的**站外 postback 对接未做**——回传完整度 attribRate 的分子仍偏小。

**范围**：
1. 新增 inbound postback 端点（/api/mmp/postback/<provider>），HMAC/回传签名校验，落 mmp_postback 表（provider, advertiser, device_id/oaids 匹配, event, ts）；
2. attribRate 口径升级：匹配率 = postback 命中数 / 应回传曝光数（7d 窗口）；
3. 出站 click/impression 外发（Adjust/AppsFlyer 的 click URL 模板，advertiser 配置页填 tracker URL）。

**不做**：SKAN 深度对接（已有 SKAN 4.0 基础实现）；Meta/GA4（2027）。
**验收**：沙盒环境模拟 postback → attribRate 从兜底值变为真实值；bid_kernel primeScoreOf 的 D 因子随回传完整度变化可复算。
**工作量**：3–4 天（签名校验复用 security.js 既有工具）。

## R-C · LTV 塔（pLTV 第二步 · P2）

**背景**：pLTV 规则版已上线（价值档标签前置出价）；真塔需要价值标签积累。

**依赖**：**真实付费客户的 GMV 回流 ≥ 数百条带金额转化**（当前 conv_log 有 purchase 但量小）——这是"等数据"项，代码可先行。
**范围**：value 回归头挂 ESMM 第三塔（结构已在，缺训练管线：label_value_micros → 分位数分桶 → 加权回归）；训练管线 + 评估（价值分位区分度 ≥0.6）；oROAS 赔付门保持 ≥20 转化。
**验收**：留出集价值分位 top20% 用户贡献 GMV ≥50%；赔付门自动开。
**工作量**：训练管线 3–4 天；达标看数据积累（预计 2026 Q4–2027 Q1）。

## R-D · AI 应用专属类目（P1 · 低成本高显示度）【✅ 2026-11-01 完成：taxonomy+CATEGORY_GRAPH 强邻接+campaigns 下拉四类目；存量 tools 计划迁移向导待做】

**背景**：BP 承诺 AI 应用单独建类目（ai_assistant/ai_writing/ai_image/ai_coding），现暂落通用 tools（评分最低档）——孵化器客户进来会被误伤。

**范围**：brandSafety/brandPol 类目表 + 品类图谱节点扩 4 类；LR 相关性打分按新类目匹配；**存量 tools 计划迁移向导**（不自动改，给映射表+一键脚本）。
**验收**：ai_writing 计划在写作场景库存竞得率显著高于迁移前（对照 7 天）；9 品类三层评分扩展为 13 类目出基准。
**工作量**：2 天（图谱/评分表都是配置型）。

## R-E · Agent 广告协议沙盒（P2 · RFC 落第一步）【✅ 2026-11-01 完成：/api/agent/tools/mcp 描述 + discover_offers（is_test 库存，实测出 2 offers）+ report_outcome 回执 + agent_tool_log 审计 + TOOLS 注册表同步；M1 客户端联调与 openapi 挂描述待做】

**依赖**：docs/agent-ad-protocol-rfc.md（已立项）。
**范围**：discover_offers / report_outcome 两个 MCP 工具的 **mock 实现**（零计费、is_test 隔离、强制 ad_label/disclosure）+ openapi 挂 MCP 描述文件 + Agent M1 作第一个客户端走通 discover→展示→report。
**不做**：真竞价、真结算、外部 agent 注册（全部 ②③ 阶段）。
**验收**：沙盒内 M1 完成一次 discover→展示→report 回执闭环；所有响应带 disclosure；回归网全绿。
**工作量**：4–5 天。

## R-F · 留存策略包规则版（触发式立项 · 非排期项）

**触发**：retarget 验证剧本（docs/retarget-verify-plan.md）pass **且** 孵化器 ≥10 家提出留存诉求。
**范围**：频次衰减预警（同一 canonical_id 访问间隔拉长即预警）→ rewarded 召回计划自动建议（deep link 到流失风险页）→ 效果归因（召回转化 vs 自然回流 holdout）。
**验收**：第一条"预警→召回→回流"真实链路跑通；holdout 增量 ≥0。
**工作量**：3–4 天（retarget/身份图谱/rewarded 全部现成，纯组合）。

## R-G · 走查余项（随迭代窗口清）

| 项 | 内容 | 工作量 |
|----|------|--------|
| G2 清尾 | 演示页 sim 座席存余清理（沙箱重构后核余量） | 0.5 天 |
| G6 | 互补矩阵 app-ads.txt 批量回填脚本化（当前一次性已回 413 条） | 1 天 |
| G8 | SOC2 Type I 启动评估（外部顾问，12 个月内） | 管理项 |
| G9 | 品类图谱扩产业类目（安防/消防等，与 SMB 联动） | 2 天（2027 前不做亦可） |

---

## R-H · 智能体流量计费与 agent 友好面（2026-11-02 新增 · BP §3.6 方向②③）

**背景**：下一波访客是替人跑腿的智能体。Cloudflare pay-per-crawl 已开"按爬取收费"先例；站群 llms.txt/llms-full 已上线（方向①已就位），识别层已在（traffic_class + UA 系谱）——**计费层是缺口**。

**范围**：
1. **识别**：traffic_class 扩展 agent 子类（已知 agent UA 系谱：GPTBot/ClaudeBot/PerplexityBot 及通用 agent 网关），标记进 app_event / 爬取日志；
2. **计量**：per-agent × per-domain 取用计数（页面爬取 / llms.txt 与 llms-full 命中 / 摘要 API 调用），Redis 日累计 + 落表；
3. **计费**：免费额度 + 超额计价（定价设计中），账单走结算层账本逐笔可验；未注册/无牌爬虫 402 + robots 策略拒绝；
4. **agent 友好面**：各免费产品页补 FAQ/Product schema 进 llms-full；只读摘要 API（复用 discover_offers 沙盒的 schema 约定）；
5. **报表**：agent 流量看板（来源 agent / 取用量 / 计费额 / 被拒量），并入媒体与平台报表。

**不做**：不做爬虫围堵对抗（我们卖接入不卖墙）；不做训练数据授权谈判（2027 结算信用层后评估）。

**验收**：一个真实 agent 爬虫被识别→计量→出账单（金额可为 0 的沙盒账单）；llms-full 命中率可在报表看到；未注册爬虫被 402 且留痕。

**工作量**：识别 1 天 / 计量 2 天 / 计费+报表 2–3 天（识别与结算层全部复用既有件）。

---

## R-I · 商业化收款配套（2026-11-03 收缩：月报/对账存量已有，只剩支付）

**存量核实（2026-11-03）**：GEO 月报链路**已存在**（routes_geo_services.js：客户档案 monitor_domains / 月报数据 /api/admin/geo/report / 邮件发送 /api/admin/geo/report/email / 工单 / 到期提醒，服务费走线下合同）；对账视图对内已有（buildReconciliation CSV+邮件）与媒体侧回执卡。**唯一缺口=订阅自助收款**。

**范围（仅）**：微信 Native / Stripe 任一先通——GEO 订阅（¥99–399/月）扫码支付 → 自动开通 → 到期提醒（复用 monitor_domains 到期提醒件）。

**不做**：月报生成（已有）；对账视图（已有）；发票/合同自动化（线下合同已够）；多币种。

**验收**：一个外部客户扫码付款 → 订阅生效 → 下一周期自动收到月报邮件，全程无人工。

**工作量**：1 天。

## 排期建议（两能力档）

| 周 | 内容 |
|----|------|
| W1 | R-A 特征定义与接线（2–3 天）→ R-D 类目（2 天） |
| W2 | R-B postback（3–4 天）→ R-E 沙盒启动 |
| W1 | **R-I 订阅自助收款（1 天，P0——第一桶金的卡点）** |
| W3+ | R-A shadow 对比窗口（真实流量）；R-C 管线先行；R-F 等触发；R-H 三步走（识别先上） |

**口径纪律**：R-C/R-F/R-H 在验收门未过前，BP 中一律保持"规划中"标注；R-A 影子对比期间禁止宣称模型已升级。

**2026-11-01 实施进度更新**：R-A 数据面 ✅（ai_signals 透传 + v5 双写）、R-B ✅（存量核实已实现）、R-D ✅（四类目+图谱+下拉）、R-E ✅（沙盒三端点实测）；R-C 维持等数据；R-F 触发式；R-H 待开发。

---

## 补记 · 2026-11-08 聚焦簇切换为「漫剧 / 短剧」（口径变更，非新增开发项）

`BP_AI_ERA_v11.2_full.md` §3.2 / §5.3 的第一批双边客户簇由「AI 创作/文本工具」改为「漫剧 / 短剧」。沿用 R-D 的既有范式：**一个簇 = 多个枚举 + 图谱强邻接边**，不新增大杂烩类目。

| 文件 | 改动 |
|----|----|
| `category_taxonomy.js` | `FOCUS_CLUSTER=['short_drama','comic_drama']`；两枚举进 `WEB_CATEGORIES`（排最前）、`LABELS`、10 个别名、`IAB_HINT`；导出 `FOCUS_CLUSTER` |
| `public/campaigns.html` | 新增「★ 聚焦簇」optgroup（`data-surface="web"` 必须保留，`applyCatSurface()` 依赖）+ `CAT_IAB_HINT` 两条 |
| `server.js` | `CATEGORY_GRAPH` 两节点：互相 0.92，娱乐 0.70 / 拍摄剪辑 0.60 / 虚拟商品 0.55 / 游戏 ≤0.45（不互投）；`AD_SKU_CATALOG` 两条**冷启动占位**（无真实样本，不得对外引用） |
| `routes_agent.js` | `CAT_HINTS` 关键词放最前，Agent 代建计划优先落聚焦簇 |

**纪律**：① 刻意不改 `IAB_BASE.iab1`——把 `short_drama` 塞进 IAB1 兜底会让所有娱乐流量把短剧计划判成严格匹配，绕过邻接降级 = 错配；与 `astrology` 同口径，内容型品类要求媒体自报 `cat`。② 切换的只是**交易闭环第一阶段**的双边客户，工具线（GEO / Agent 化改造）仍面向 AI 应用。③ 簇年流水不编数，等 `bid_win_log` + `conv_log` 自有回流实测校准。

**验收**：`node --check` 四个改动 JS；`category_taxonomy.normalizeCatList('short_drama,comic_drama,manju,duanju')` 归一到两个枚举；`catAdjacency('short_drama','comic_drama')=0.92 ≥ CAT_ADJACENT_MIN`；CORE 回归不新增 FAIL。

---

## R-J · Agent 化改造服务交付工具（2026-11-03 新增 · BP §5.0 L2，P1 小活）

**背景**：AdCP/agentic commerce 标准落地（Criteo/Google/OpenAI 全在推），AI 应用与商家需要"让自己的服务被 agent 调用"——改造服务是 BP §5.0 L2 线性收入线，交付工具化才能 1 人服务 N 家。

**范围**：
1. llms.txt / llms-full 生成器（输入产品 URL → 抓取 → 输出结构化摘要，复用站群已有格式）；
2. schema 检查器：FAQ/Product/Service 结构化数据体检（并入现有 seo-check 体检项）；
3. AdCP 就绪报告：按 AdCP 术语逐项打勾（discover 语义/offer 字段/disclosure），给"改造前 vs 后"对比。

**不做**：代客户运营 agent（咨询交付即可）；自动改客户页面（出报告与素材，客户自改或走代运营）。

**验收**：一个真实客户 URL 走完 URL→llms.txt→schema 报告→AdCP 就绪报告，10 分钟内出全套装交付物。

**工作量**：llms 生成器 0.5 天（复用站群脚本）/ schema 检查并入 seo-check 0.5 天 / AdCP 报告 1 天。
