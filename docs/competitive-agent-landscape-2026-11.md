# 竞品 Agent 动作调研（2026-11-03）

> 用途：支撑 BP §0 演进阶梯与 §1 机会论证。全部结论带来源；标注我们的窗口。

## 一、需求侧：投放 Agent 全面上线（红海）

| 玩家 | 动作 | 来源 |
|------|------|------|
| **阿里妈妈 · AI 万相**（2026-03） | 多智能体协同工作流，"一句经营指令管到底"，LMA 大模型底座 | [凤凰科技](https://tech.ifeng.com/c/8sXXjk4GrHe)、[IT之家](https://www.ithome.com/1/019/083.htm) |
| **巨量引擎** | 洞察-策略-内容-投放-复盘全流程 AI 化，服务代理商破局 | [中国日报财经](https://caijing.chinadaily.com.cn/a/202604/23/WS69e9e1daa310942cc49a91d7.html) |
| **腾讯广告** | 全链路营销 Agent："一个主 Agent + 子智能体"架构 | [IT之家](https://www.ithome.com/1/013/905.htm) |
| **AppLovin · Axon.ai** | 自助平台 rebrand 为 Axon（触达 1.5B 移动用户）；2026-03 上线"AI agent 协同网络"自动视频创意——agent 用于自家工作流 | [admanage.ai](https://admanage.ai/blog/best-bulk-applovin-axon-ad-launch-tools)、[hhhypergrowth](https://hhhypergrowth.com/premium-evolution-of-axon-ads) |
| **The Trade Desk**（2026-04） | 首批 AI agents 与 Stagwell 合作：受众规划/激活/优质库存识别；H2 2026 agentic 路线图泄露 | [官方 PR](https://www.thetradedesk.com/press-room/the-trade-desk-launches-ai-agents-with-stagwell-as-client)、[Ad Age](https://adage.com/technology/ai/aa-the-trade-desk-expands-agent-advertising-stagwell-integration) |

**判定**：投放自动化（需求侧 agent）已是行业标配，头部电商/游戏是主战场——**中小 AI 应用不是它们的客户**。此处无我们的位置，也不需要。

## 二、商品侧：AI 购物助手的推荐供给（已开抢）

- **Criteo · Agentic Commerce Recommendation Service**（2026-02-05）：给 AI 购物助手供商品级推荐（宣称相关性 +60%）；CEO 发 2026 agentic commerce 五预测；押注 ChatGPT commerce 广告试点。
- **Google**（2026-01）开放 agentic commerce 标准；OpenAI ACP 并行——协议战场开打。

**判定**：巨头把"商品目录"翻译进 AI 购物流——**翻译层论点被巨头行为验证**。但只翻译商品，不翻译长尾服务/注意力/真人执行。

## 三、协议层：标准已被联盟抢跑（跟随而非对抗）

- **AdCP（Ad Context Protocol）**（2025-10 发布，基于 MCP）：买卖双方 agent 计划/谈判/执行广告交易的开放标准，覆盖 discovery/buying/creative/audience activation；宣称绕过 impression 级拍卖。文档已迭代至 v3.2/3.3-beta（[docs.adcontextprotocol.org](https://docs.adcontextprotocol.org)）。

**判定（重要）**：协议标准已被行业联盟立起来——**我们不自造标准**。RFC（Ads as Tools）立即对齐：MCP 兼容（已是）+ AdCP 术语对齐（discover/report 语义几乎同构）。我们的位置是"**AdCP 生态里最先接通真实长尾供给与真人在环的实现**"，不是标准的竞争者。

## 四、基础层财务验证（对标层）

- AppLovin Axon 2（2023 Q2）以来平台消耗 ×4，游戏客户年化 run-rate 约 $100 亿；web/电商延伸中（[hhhypergrowth](https://hhhypergrowth.com/premium-evolution-of-axon-ads)）。
- 汇量科技 H1 2026 收入 $11.555 亿（+23.2%），AI 广告经营杠杆兑现（[网易](https://www.163.com/dy/article/L7C7MNUR05317SYF.html)）；注：2025-02 曾公告考虑出售 Mintegral（[新浪财经](https://finance.sina.com.cn/stock/relnews/hk/2025-02-28/doc-inenaewz5301615.shtml)）——**二线平台在基础层承压，纯模仿无出路，佐证我们必须长在增长层与 AI 层**。

## 五、缺口结论（我们的窗口，三个"没人做"）

1. **供给侧中立接口无人做**：需求侧 agent 遍地（阿里/巨量/腾讯/TTD/Criteo），商品侧 Criteo+ChatGPT 开抢；但"把长尾媒体库存翻译成 agent 可调用"只有 AdCP 标准没有落地的供给实现——我们是供给侧行走者（五端 SDK 网络）。
2. **真人在环任务无人做**：Criteo 供商品、无人供"真人完成"——ai_task 的 agent 雇佣真人结算（rw_token+HMAC）全球尚无对标。
3. **中小 AI 应用簇无人服务**：三巨头卷头部电商/游戏，长尾 AI 应用的 GEO/增长/验证需求空白（我们孵化器的客户论）。

**策略**：兼容 AdCP/MCP（不自造标准）；供给侧实现 + 真人在环 = 两个"标准之上的落地空位"。
