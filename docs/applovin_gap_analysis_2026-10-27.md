# AppLovin 对标差异分析（2026-10-27）

> 对标对象：AppLovin 三大产品面 —— 广告主投放（AppDiscovery / Advertiser 自助）、流量主变现（MAX Mediation）、数据透明度（S2S 回传 / 结算对账）。
> 方法：每条"差异"先 grep 仓库核实 dellai 现状再下结论（backlog 二审的教训：凭印象判缺失错了 4 次）。所有"已有"均给出现位证据。
> 结论先行：**三大面的主链路 dellai 已对标齐**（统一拍卖、底价、出价目标、S2S、对账、激励、审核自动化全部在位且多数据面真实落库），真正缺口是 5 个小项 + 3 个刻意不做项，没有需要立项的大工程。

---

## 〇、一个必须先说清的口径差异（不是缺陷）

AppLovin MAX 是 **统一一价拍卖**（unified first-price，见 [Auction Dynamics](https://support.applovin.com/en/max/demand-partners/auction-dynamics)）；dellai 刻意采用**二价清算**（报价=CPM micros、扣费=曝光 micros 双口径，宏/结算/对账全部按二价设计）。2026-10-27 backlog 二审已正式砍掉 first-price 双模式（牵动宏/结算/对账/赔付，零收益）。对标时这一条记为"刻意不一致"，不再作为差异项出现。

---

## 一、广告主投放流（vs AppLovin AppDiscovery / Advertiser 自助）

| # | AppLovin 能力 | dellai 现状（证据） | 差异判定 |
|---|---|---|---|
| A1 | 出价目标：CPM / CPA / oCPI / tROAS 自助选择 | **已有**：campaigns.html:215 创建表单 goal 下拉（CPM/CPA/OCPI/ROAS）+ bid_strategy（TARGET_CPA），编辑弹窗同口径（:462 注释还记录了 OCPV→OCPI 的修坑史）；引擎侧 pacing/budget_tuner 按目标自适应 | ✅ 无缺口 |
| A2 | 智能自动调价（AXON 自动优化出价） | **已有（后台版）**：budget_tuner 每日 03:00 自动调优 + 广告主自助触发端点（P2 待接 ops 台面） | ✅ 主链路齐；前端入口在孤儿清单 P2 |
| A3 | 批量建计划 / API 代投 | CSV 导入模板（campaigns.html:2311 已接线）+ Agent brief-plan→apply 两段式代建（M1 已上线） | ✅ 无缺口 |
| A4 | 素材自动化（SparkLabs： playable/视频模板） | creative-batch（任务→生成→ ingest→launched 全链已接线）+ creative-auto loop/runs/learnings；playable 字样在 ad_units/compliance/creative-auto 有覆盖；**视频生成在独立 tool 站（t2v/image-tool）不进广告主闭环** | ⚠️ 差异：素材生成是"语料库+批量"路线，无 playable 立体交互模板。量级未到前不立项；若做，接 t2v 产出进 creative-task ingest 即可（管道已通） |
| A5 | 受众定向与人群资产 | audience 列表+详情+重估（分诊 P2 已排）、intent-rt/intent-privacy、retarget、growth-cohort/correlation（已接线） | ✅ 主链路齐；缺"人群包上传（CRM onboarding）"，AppLovin 也弱化此能力，P3 观望 |
| A6 | 审核时效体验 | review.html 三级审核+批量+规则引擎 auto-all（已接线）；auto-review 兜底（10-26 交付，入口 P2） | ✅ 无缺口；建议 P3 给广告主侧展示"平均过审时长"指标（对方后台无此卡） |
| A7 | 商店元数据自动填单（DSP-02） | launchpad.js parseAppUrl 已写好未接入 campaigns.html —— backlog 二审已采纳 | 🔧 可排小项（唯一采纳的新增项） |

## 二、流量主变现流（vs AppLovin MAX Mediation）

| # | MAX 能力 | dellai 现状（证据） | 差异判定 |
|---|---|---|---|
| B1 | Unified first-price auction | /ssp/bid 统一拍卖，多需求方同场参拍（zhuque 自有 + 外部 DSP），bid_kernel scoreOwnDemand 统一评分 | ✅ 主链路齐（拍卖模式差异见 〇） |
| B2 | 分国家底价（country floors） | **已有**：waterfall_rules 表含 country+floor_cny 字段（server.js:6379-6386 注册+查询），waterfall.html/strategy.html 在用 | ✅ 无缺口（此前误判缺失，已纠正） |
| B3 | Auto-CPM（自动调底价/瀑布自动优化） | routes_reports.js 有 auto_floor 相关实现痕迹；waterfall 模式字段（mode/timeout_ms）在位 | ⚠️ 唯一真缺口：**底价自动优化闭环**（按网络实测 CPM 自动调 floor）。建议 P3：量级起来后做一个"周级 floor 建议器"（只建议不自动改，运营一键采纳），比 MAX 的全自动更稳 |
| B4 | 瀑布 A/B 测试 | creative 级 A/B（creative-experiments + Thompson 优选）已有；**waterfall 级 split-test 无** | ⚠️ P3 观望：MAX 的 waterfall A/B 服务于"人肉瀑布"时代；dellai 统一拍卖下价值有限，等有直售 line item 需求再说 |
| B5 | 接入体验（5 分钟接入 + 自助验证） | sdk-guide + pub-sdk + boot 免配置调用 + R6 域名 DNS TXT 自动验证（已交付，env 门控休眠）+ ads.txt 自助流程（GET 生成→POST verify，接线 P2） | ⚠️ 差在"最后一步确认"：webhooks 测试按钮、DNS 验证步、ads.txt 卡全在孤儿清单 P2 —— **接完这批，接入闭环即对标 MAX** |
| B6 | 收益报表粒度（ad unit × country × hour） | publisher_report 支持 dims（hour 已验证）；对账以 bid_win_log 为准（记忆口径） | ⚠️ P3：补 country 维度拆分（bid_win_log 未存 country 的话需在竞价日志补列，量力而行） |
| B7 | 广告格式齐备 | native / interstitial / rewarded / 开屏 / 视频各页 + pub_sdk（R8 竖屏主体已交付） | ✅ 无缺口；rewarded-video 演示页竖屏+真机走查在 backlog 可排项里 |
| B8 | 反作弊 / 品牌安全 | anticheat 引擎（真实生效）+ brand-safety 策略 + trust/crawl 供给画像；**前端接入在孤儿清单 P2（anti-fraud.html 静态页接数据面）** | ✅ 能力在位；P2 接线即齐 |

## 三、数据透明度（vs MAX S2S / 结算体系）

| # | AppLovin 能力 | dellai 现状（证据） | 差异判定 |
|---|---|---|---|
| C1 | S2S 收益回传（可对账） | /win nurl/burl/lurl + 8 个标准宏（OpenRTB 2.6 惯例，server.js WIN_MACROS）+ 他证对账（不信媒体自报） | ✅ 已对标且口径更严 |
| C2 | 双边结算对账 | 广告主侧 settlement（10-27 接线，逐计划花费/GMV）+ 运营侧 reconciliation 三账逐行核对 + 孤儿隔离/补记（dry-run 闸门）+ CSV 导出（10-27 接线） | ✅ **已超过 AppLovin 自助透明度**（MAX 不给运营逐行修账台面）；这是 dellai 的差异化卖点，建议写进给客户的材料 |
| C3 | 出账 / 发票 | billing 域（账户/账期/账龄/收款）+ 开票申请状态机 + admin 审批（ops_console 接线 P2） | ✅ 主链路齐；缺媒体侧月结单 PDF 下载（P3，财务量级未到） |
| C4 | 归因（MMP / SKAN） | MMP 对接（config/postback-log 已接线）+ SKAN 全套（postback ECDSA 验签/aggregate/schema）+ attrib 漏斗/事件/对账（已接线） | ✅ 无缺口（AppLovin 靠收购 Adjustment 得到这块，dellai 是自建） |
| C5 | 数据导出 / 开放 API | statement.csv、reconciliation/csv、leads CSV + openapi.html / docs.html 文档 + agent/tools 自描述 | ✅ 无缺口 |
| C6 | 异议处理 | tickets 工单（已接线）+ disputes 申诉入口（保留） | ✅ 无缺口 |

---

## 汇总：真正要做的只有 7 件

**可排小项（P2，多数已在孤儿清单/backlog 里，不新增工作量）**
1. 接入闭环收尾三件：webhooks 测试按钮（pub-account）、DNS TXT 验证步（domain-verify ×3）、ads.txt 自助卡（pub-review）——都在 `orphan_routes_triage.json` action=WIRE
2. DSP-02 商店 URL 自动填单（parseAppUrl 接入 campaigns.html）——backlog 已采纳
3. anti-fraud.html 接反作弊数据面（三端点已备）
4. 运营财务审批台面（payout/invoice/disputes 处理挂 ops_console/tickets）——资金合规刚需
5. budget_tuner / auto-review 的运营入口挂台面（后端全在）

**P3 观望（量级触发再做，现不立项）**
6. 底价自动优化建议器（周级、只建议不自动改）
7. 报表 country 维度拆分、素材 playable 模板、月结 PDF、waterfall A/B —— 全部记录在案不排期

**刻意不做（已有裁决，勿重复立项）**
- first-price 双模式（backlog 砍决）；双口径单位统一（砍决）；GitHub OAuth / DNS TXT 强制启用（R6 交付但 env 门控休眠）

**给商务的一句话**：对账透明度（C2）和审核自动化（A6）是 dellai 相对 AppLovin 自助层的两个真实差异化点，竞价与底价能力（B1/B2）已达同一代际；差距全部集中在接入体验的"最后一步"（B5），接完孤儿清单 P2 即抹平。

Sources: [MAX Monetization](https://www.applovin.com/en/monetization) · [Auction Dynamics](https://support.applovin.com/en/max/demand-partners/auction-dynamics) · [Create an Ad Unit（bid floors）](https://support.applovin.com/en/max/max-dashboard/ad-units/create-an-ad-unit) · [MAX Getting Started（Auto-CPM）](https://support.applovin.com/en/max/getting-started)
