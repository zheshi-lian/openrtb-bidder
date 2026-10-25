# SDK 聚合路线：中立聚合 vs 替代聚合器

> 结论先行：**做「中立聚合」——AppLink 作为一路 demand source 通过 bidding adapter 接入媒体现有的聚合器（MAX / TopOn / TradPlus / AdMob Mediation / LevelPlay），不用 AppLink SDK 去替换它们。**
> 唯一例外见 §5 的重开条件。
>
> 本文里的"现有能力"均为代码核实结果（附文件路径）；工作量是 ≤5 人团队下的量级估算，不是承诺。

---

## 1. 两条路线的技术本质（先把话说准）

| | 中立聚合（推荐） | 替代聚合器（暂不做） |
|---|---|---|
| 客户端长什么样 | App 里装的是 MAX/TopOn 等聚合器 SDK；AppLink 只是其中一个 **custom network adapter**（薄层） | App 里装 **AppLink SDK**，SDK 内部并发调用 N 家网络的 adapter |
| 谁拍卖 | 聚合器做 unified auction / waterfall | 我们做 unified auction / waterfall |
| 谁决定 App 集成 | 聚合器（媒体已在用，勾一路即可） | 我们要说服媒体换 SDK |
| 我们拿到什么数据 | 单次 bid request（含设备/上下文）+ win/loss | 全 App 全流量所有网络的竞价与展示数据 |
| 我们要维护什么 | 每家聚合器一个 adapter（接口随版本演进） | 每个外部网络一个 adapter + 聚合引擎本身 |

一句话区别：**中立聚合是"我们带着买方的钱进别人的场"，替代聚合器是"我们买下这个场"。**
前者的成本是持续适配各家接口，后者的成本是经营一整套 adapter 生态，并连带承接客户 App 的 crash/ANR 面。

---

## 2. 十个维度的具体差异

| # | 维度 | 中立聚合（source） | 替代聚合器（mediation） |
|---|---|---|---|
| 1 | 排序权 | 在聚合器手里；我们只能报价、不能决定谁赢 | 在我们手里 —— 与 BP §4.7「不优待自有需求」的承诺长期处于张力中 |
| 2 | 集成摩擦 | 媒体不改一行 SDK 代码，聚合器后台勾选 custom network 即可 | 每个集成 2–6 周排期（接 SDK、回归、发版），我方蹲服务器 |
| 3 | crash/ANR 面 | 只有一个 thin adapter，且由聚合器隔离 | SDK 内并发打 N 家，任何一家崩都算在我们头上 |
| 4 | 延迟预算 | 由聚合器统一分配（通常 300–800ms 级），我们只需在一次时间内返回 | 我们要自己组织并发、超时、降级 |
| 5 | 数据资产 | 拿到"这一拍"的竞价粒度数据（够训练 pCTR/pCVR） | 拿到 App 级全流量数据（更有价值，但要自建数仓来养） |
| 6 | 收入模型 | 撮合后的净额分成，透明但不厚 | take rate + 各家净额差价；容易变成"赚价差"，与"不赚买卖价差"的定位冲突 |
| 7 | 中立可信性 | 天然成立：我们不排序、不为难任何一方 | 媒体会持续怀疑"我们的网络是不是被优待了" |
| 8 | 切换成本（对我们） | 低：聚合器接口变了改 adapter | 高：一旦媒体把 App 换成我们的 SDK，迁移即粘性 —— 但这也意味着每家上手成本极高 |
| 9 | 合规面 | 聚合器负责 ATT/COPPA/GDPR 信号 collect 与放行；我们只收它转来的信号 | 我们要自己实现各法域信号采集、TCF 字符串解析、儿童标示 |
| 10 | 工程量（量级估） | 3 家聚合器 × adapter ≈ 2–3 人月 + 长期版本跟进 | platform+SDK+N adapter ≈ 15–25 人月起 + perpetual maintenance |

---

## 3. 为什么建议走中立聚合（对齐我们自己的战略）

1. **定位已经决定了答案。** BP 的核心承诺是"不自营、不赚价差、可对账可验证"。一旦成为客户端排序者，"你是不是给自家网络多排了一点"就成了每个媒体必然会问的问题——而在 source 模式下这个问题不存在。
2. **团队现实。** ≤5 人。AppLovin 是先做了近十年游戏垂直变现，才把 MAX 做成行业默认；我们没有这个纵深去做同样的事。
3. **真正的差异化不在这一层。** 我们的差异是 AI 原生位（ai_result / ai_hint / ai_reward …）+ AI 交互特征 + 中立双端账本。这些在任何聚合器里都不存在，做聚合器反而会稀释它。
4. **商业上更快。** 作为 source 接入已有聚合器 = 立刻面对大量已有库存；我们服务端已是标准 OpenRTB 2.6 入站，接入方按协议对接即可上线，不需要我们排期。
5. **还有一个务实的理由：** adapter 模式所需的"硬契约"平台已经具备（见下一节核实清单）——这条路线上最贵的部分其实已经付过了。

---

## 4. 落地：分四步（每步都可清点验收）

### Step 1 — 把 SDK 拆成 core + adapter（改动最大但最值得的一件事）
已具备（核实过的现状）：
- `sdk/android/…/AdSdk.kt / AdView.kt / AdCache.kt / RewardedAdSdk.kt`、`Fingerprint.kt`、`EventTracker.kt`；`sdk/ios/AppLinkAnalytics.swift`、`RewardedAdSdk.swift`；Web `public/pub_sdk.js`（41KB）；另有 `sdk/flutter`、`sdk/react-native`、`sdk/unity`。
- **没有 mediation 层**（目录里不存在）——这正是"不确定要不要做"的正确起点：先不要造。

要做：把现有 SDK 拆成 **core（采集/指纹/事件）** 与 **adapter 模块** 两个可独立发布的产物。core 已经能向 `/api/sdk/collect` 上报（`routes_sdk_collect.js`），adapter 只负责"被聚合器调用 → 问价 → 回报价格/素材"。

### Step 2 — 补 adapter 需要的最小服务端契约
已具备（核实）：
- 标准 OpenRTB 入站 `POST /openrtb2/bid`；生产档位下支持 `type='http'` 的真实外部座席询价（模拟座席已在生产关闭）。
- **OpenRTB 2.6 胜出通知 `nurl / burl / lurl` 已实现**（`server.js` §P1 标准胜出通知，`winNoticeUrls()`），宏含 `${AUCTION_ID} ${AUCTION_IMP_ID} ${AUCTION_PRICE} ${AUCTION_CURRENCY} ${AUCTION_TIME}`，`/win?k=n|b|l` 收回调只留痕不改账。
- HMAC 签名的 `/notify` 与 `/api/notify` 等价入口（`notifyCore` 共用）。
- 结算价口径透出：`ext.settlement_price_micros` / `second_price_micros` / `auction_type`（含二价证据）。

还缺（要补）：
1. **竞价凭据收集端点**：adapter 模式的典型链路是「端侧收集信号 → 取短期凭据或直接问价 → 聚合器统一拍卖」。需要一个轻量端点（如 `POST /api/sdk/bid-token`）返回短期 token，或者明确复用现有 `/openrtb2/bid` 把 `bid.price` 交给 adapter 上报——**二选一，不要两套**。
2. **明确 loss 反馈**：已有 burl（计费 URL），但"没赢"目前缺显式 `/win?k=loss` 或等价语义，导致模型学不到负样本。
3. **对外宏口径表**：把"哪个字段是 CPM、哪个是单次曝光"写进 `compliance.html` 的对账章节（当前内部两条口径并存，见下条风险）。

### Step 3 — 先适配三家，不并行开太多
顺序建议：**MAX → TopOn → AdMob Mediation**（覆盖海外+iOS 的主要存量）。每家以官方 adapter 开发文档为准实现接口（各家方法名与版本演进不同，实现时以官方文档为准，不在这份文档里写死签名，避免过期）。

### Step 4 — 自测与可验证
- 每家 adapter 配一个回归（沿用本项目"端点存在性 + 行为契约"的既有纪律）：能收集信号、能问价、能上报 win、能上报 loss。
- 在 `/sdk-guide.html` 增加"接入自检"标签页：列出 SDK 版本、最近 24h `/api/sdk/collect` 事件数（`GET /api/sdk/collect/stats` 已有）、 device 表行数、是否在真实 Console 看到 wins。

---

## 5. 明确不做 + 重开条件

**不做：**
- 不在 AppLink SDK 内实现 waterfall / unified auction / 多网络并发调度。
- 不实现"媒体把自己的其他网络也搬进来由我们排"的功能。

**重开条件（三条同时满足才重评）：**
1. 已有 ≥10 家真实外部媒体，且其中多数**尚未使用任何聚合器**（典型：中小 AI 工具开发者）；
2. 他们明确要求"别让我接两家 SDK"；
3. 团队有专人（≥1 人全职）维护 adapter 与各 OS 版本的兼容性。

在此之前，这些媒体需要的是我们**服务端**已有的能力：媒体侧 Waterfall 自助配置（`GET/POST/PUT/DELETE /api/publisher/waterfall`，scope 隔离）与 OpenRTB 入站——而不是客户端聚合器。

---

## 6. 一个顺手发现的风险（不影响路线选择，但要记下来）

本项目里**金额单位有两种口径并存**：
- 线上 `bid.price` 与胜出宏 `${AUCTION_PRICE}`：**CPM micros**（单次 = price/1000/1e6）；
- 落库 `bid_win_log.price_micros` 与 `adv_ledger.charge_micros`：**单次曝光 micros**（元 = x/1e6，由 `impressionMicros()` 换算）。

两者都由同一套代码正确处理，但**没有一处对外文档写清这条换算**。做 adapter 时这是第一号风险：与下游的价格单位一旦理解不一致，出价会错 1000 倍。建议在 `compliance.html` 的对账章节补一段单位表，并在 adapter 回归里加一条"单位断言"（`case_study.js` 与 `scripts/case_study_data.js` 的头部注释里已标了同一条警告）。
