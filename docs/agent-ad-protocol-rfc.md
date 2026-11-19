# RFC · Agent 工具面广告协议（Ads as Tools）

> 状态：**已立项 · 设计阶段**（2026-11-01）。只设计不实现，实现排期见文末。
> 第一步落地（2026-11-20）：AI 编程环境作为发布方接入已跑通纯 API 路径（`/ssp/bid` native JSON）——终端 coding 工具即「卖方 agent」的最简形态。见 `docs/AI-ENV-PUBLISHER-PLAYBOOK-20261120.md` 与 `sdk/cli-demo/agent-cli-demo.js`。
> 关联：BP 第四段「Agent 市场」（PPT P11）、dellai Agent M1（copilot 深链 ?copilot=）、结算与信用层。
> 结论先行：把广告位定义成 **agent 可调用的工具**，结算从 CPC 升级为**效果分账**；
> 平台不自己当买方，做所有 agent 的交易所——控制撮合层与结算层才有 AI-native 时代的定价权。

## 1. 为什么做

- 用户的下一次提问发生在 ChatGPT / 各类 agent 里，不在任何网站上。"在答案里出现"正在取代"在页面上出现"。
- Perplexity 2026-02 放弃广告转向订阅：**独立答案引擎卖广告的模型已被证伪**；但 agent 决策链里的推荐/撮合需求真实存在——缺的是中立供给层，巨头在做自家闭环商城，不会为第三方 agent 做中立的广告供给协议。
- OpenAI 2025 起在 40+ 国家按 CPM/CPC 卖答案内广告，新广告位不到 200 天到 ~10 亿美元年化 run-rate：付费需求已被验证，形态还没有标准。
- 平台已有资产：OpenRTB 2.6 内核、OpenAPI 文档与沙盒、HMAC S2S 结算权威、双端账本逐笔对账、Agent M1 的工具面实践。

## 2. 核心设计：广告位即工具（Ads as Tools）

### 2.1 工具面 schema（MCP 兼容）

把三类能力注册成 agent 可发现、可调用的工具（MCP tool 描述 + 平台扩展字段）：

```
applink.discover_offers        # agent 替用户找商品/服务时的结构化候选集
  in:  { intent, budget_range, category[], region, user_consents }
  out: { offers: [{ offer_id, title, landing, price_hint, ad_label, disclosure }],
         auction_meta: { req_id, expires_at } }        # 秒级过期，防转售

applink.report_outcome         # agent 回传推荐结果（曝光/点击/成交意图）
  in:  { req_id, offer_id, outcome: shown|clicked|converted, value_hint? }
  out: { receipt_id }                               # 回执进双端账本

applink.bid_status             # 只读：广告主 agent 查自己的参竞/消耗/对账（M1 已有雏形）
```

规则：
- 每个响应**必须**带 `ad_label`（明示广告）与 `disclosure`（排序依据摘要）——合规是入场券不是优化项；
- `discover_offers` 返回即竞价的产物（结构同 OpenRTB，仅形态换了外壳），`req_id` 复用拍卖幂等键；
- agent 身份 = 授权白名单实体（不是匿名调用方）：注册 → 发 `agent_key` → 限额/频控/结算账户三件套。

### 2.2 OpenRTB agent 扩展

不另起协议，在现有 `/openrtb2/bid` 上加 `ext.agent`：

```
request.ext.agent  = { agent_key, on_behalf_of?, capabilities[], max_cpm? }
response.seatbid[].bid.ext.agent = { disclosure, offer_ttl_ms, settlement: 'cpc'|'cpa'|'revenue_share' }
```

### 2.3 结算：从 CPC 到效果分账

| 阶段 | 结算单位 | 依托 |
|---|---|---|
| 沙盒期 | 零计费（沙盒流量，is_test 隔离） | 现有 resolveTestMode 体系 |
| 只读期 | 无扣费，agent 看自己的竞价数据 | 双端账本只读视图（Trust Portal） |
| 半自动出价期 | CPC 起步 | 现有 notify 扣费事务 + (imp_id, req_id) 幂等 |
| agent 市场期 | CPA / revenue_share（成交分账） | conv_log 回流 + rw_token 一次性凭证同款防重放设计 |

分账风控直接复用已验证的三件套：**HMAC 双端账本（唯一结算权威）+ 一次性凭证（防重放）+ 设备/实体频控**。

## 3. 授权、限额与频控（平台裁决，不让 agent 裸奔）

- 买方 agent：带预算进撮合层 → 授权额度 + 单次出价上限 + 频控（对齐 anticheat 配置体系）；
- 卖方 agent：媒体侧自动定价/接量 → 白名单 + 结算兜底（收益仍走月结 S2S HMAC，agent 不碰钱）；
- 平台角色：不下场当买方；撮合层与结算层归平台——这是与"超级入口自营广告"的根本差异，也是中立性卖点的边界。

## 4. 三阶段落地节奏（对齐 BP P11，不承诺开市时点）

| 阶段 | 内容 | 前置 |
|---|---|---|
| ① 沙盒（~4 周） | discover/report 两个工具的 mock 实现 + MCP 描述文件进 openapi；Agent M1 作为第一个客户端 | 无（零生产风险） |
| ② 只读（+4 周） | bid_status 真数据（Trust Portal 对账视图复用）；外部 agent 可注册 agent_key | 结算信用层最小版（账户+限额） |
| ③ 半自动（2027 H2） | discover_offers 真竞价、CPC 结算起步 | 真实流水跑通 + 归因回传完整度（D 因子）达标 |

## 5. 风险与不做清单

- **不做** agent 匿名调用（必须注册实体）、**不做**无 disclosure 的结果混排、**不做**平台自营买方；
- 计费安全：agent 通道全部走 is_test/沙箱隔离起步，生产计费只在 ③ 阶段白名单开放；
- 依赖声明：效果分账依赖 conv_log 回流质量 → 与 MMP 回传（D 因子）排期绑定，样本不到不上线。
