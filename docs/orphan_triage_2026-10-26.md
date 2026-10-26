# 孤儿端点分类冲刺 · 逐条分诊（2026-10-26）

> 对象：`scripts/orphan_routes_baseline.json` 215 条存量 + 10-26 新增 4 条 = **219 条，逐条已分诊**。结构化数据在 `scripts/orphan_routes_triage.json`；分片源码片段在 `_triage_ctx/`（可删）。
>
> 方法：6 个领域分片，逐条核对处理器源码片段 + public/ 全站前缀引用（含 `'…'+id` 拼接写法）。

## 总览

| 处置 | 条数 | 说明 |
|---|---|---|
| 接线 | 52 | 真正缺入口，本冲刺主战场 |
| 修复 | 1 | 端点活着但有缺陷（多为鉴权/数据源） |
| 下线 | 13 | 演示级或已被替代，建议删除 |
| 标规划中 | 4 | 方向真实但当前是原型 |
| 外部回调 | 11 | S2S/OAuth/打点回调，无需 UI |
| 内部/运维 | 34 | 脚本/运维/内部调用，保留 |
| 审计误报 | 104 | 审计拼接盲区造成的误报，已接线 |
| 合计 | 219 | |

**关键发现：215 条"存量孤儿"里 104 条是审计误报**（页面用 `/api/x/'+id` 拼接调用，精确匹配查不到）；真孤儿约 115 条，其中 52 条值得接线、13 条该下线。建议给 `audit_route_coverage.js` 方向 B 加"前缀引用也算已接线（列出待人工确认）"的宽松档，消灭这类假阳性。

## 本冲刺 P1（6 条，价值最高）

1. **/api/admin/bid-snapshot** → bid-monitor.html 加"竞价快照诊断"卡｜直接解释 no-bid 原因（品类/地域桶缺失），后端现成只差展示
1. **/api/advertiser/settlement** → adv-account.html 账务区加"结算对账"卡｜逐计划花费/GMV/转化真实汇总，仅文档提及无调用
1. **/api/publisher/:domain/review** → review.html 新增媒体审核 tab｜媒体停售/恢复唯一开关，驳回后无运营恢复入口，媒体永久卡死
1. **/api/reward/summary** → pub-account.html 新增激励漏斗卡｜10-26 新建接口，排查看完没拿奖励，尚无页面调用
1. **/api/account/password** → adv-account.html 账号区（及 account.html）加"修改密码"表单｜后端真实；account.html:60 谎称有自助改密入口，实无任何 UI
1. **/api/reports/reconciliation/lines** → console.html 对账区加逐行明细(only=mismatch)｜行级账实核对带问题标签，修复动作的上游视图

## 本冲刺 P2 接线清单（38 条）

| 端点 | 挂到哪 | 为什么 |
|---|---|---|
| `/api/admin/ai-quota` | account.html 账号卡加 AI 额度直接调整入口 | 后端可用；页面只有申请审批流，缺运营直接调额入口 |
| `/api/admin/ai-usage` | account.html 额度卡内展示该广告主用量 | 运营查单广告主 AI 用量无入口，与 ai-quota 一并挂 |
| `/api/admin/disputes/:id` | tickets.html 申诉工单卡加处理/结论入口 | 申诉后端链路完整但处理端点无 UI；dispute.html 仍是 localStorage 演示 |
| `/api/admin/invoice-requests/:id/handle` | ops_console.html 财务卡加开票审批（通过填发票号/驳回） | 开票涉及真金白银却无 UI |
| `/api/admin/payout-request/:id` | ops_console.html 财务卡加出款审批（approve/reject/paid） | 媒体出款审批涉及真实付款却无 UI |
| `/api/admin/review/batch` | review.html 待审列表加多选+批量通过/驳回 | 批量人工审核能力独有，后端现成 |
| `/api/admin/verify/resend` | ops_console.html 账户卡加"重发验证码"按钮 | 与人工核销互补，冷却逻辑已处理，只缺按钮 |
| `/api/admin/campaigns/auto-review` | review.html 待审计划卡加"批量自动过审"按钮 | 10-26 新增积压清理兜底，有合规门槛+审计，尚无入口 |
| `/api/creative-auto/loop/learnings` | creative-auto.html"最近运行"表旁加沉淀经验卡 | 真查 creative_learning 表；runs 已展示 learnings 无入口，闭环缺一环 |
| `/api/advertiser/audience/:id` | growth-insights.html 受众卡行点击看详情 | 真实查库含10分钟自动重算，页面只调列表未调详情 |
| `/api/advertiser/audience/:id/estimate` | growth-insights.html 受众卡加"重估规模"按钮 | 真实重算并落库 size_est，前台无触发入口 |
| `/api/advertiser/bid-landscape` | campaigns.html 计划出价区加"竞价环境"参考 | 真实库计算带越权校验，全站无入口 |
| `/api/advertiser/experiments/:id` | growth-workbench.html 实验卡加 ICE 评分编辑 | ICE 打分真实落库，但全站无实验管理 UI |
| `/api/analytics/reach` | analytics.html 加"触达&频次"卡 | reachFrequency 真实计算带越权校验，无前端入口 |
| `/api/attrib/events` | adv-attribution.html 加"事件明细"卡 | 事件流水查询，页面只调了漏斗/对账/用量 |
| `/api/audience/overview` | ops_console.html 加人群资产聚合卡 | admin 级身份聚合真实数据，管理端无入口 |
| `/api/incrementality/:id/analyze` | advanced.html 增量实验卡加"分析"按钮 | 真实 lift 计算，页面仅建/列实验无结果查看 |
| `/api/incrementality/:id/stop` | advanced.html 实验卡加"停止"按钮 | 实验生命周期管理缺失，后端已就绪 |
| `/api/ltv/revenue-summary` | growth-cohort.html LTV 视角加付费汇总卡 | 付费用户/流水真实聚合，仅 revenue-event 被调 |
| `/api/anticheat/blacklist` | anti-fraud.html 新增黑名单管理卡 | 黑名单竞价真实生效，页面全静态无任何 API |
| `/api/anticheat/config` | anti-fraud.html 新增阈值配置卡 | 引擎配置真实可读写，运营无入口 |
| `/api/anticheat/events` | anti-fraud.html 新增事件流表格 | 反作弊事件真实入库，页面无数据面 |
| `/api/publisher/:domain/crawl` | pub-review.html 新增 AI 供给画像按钮 | LLM 供给标签真实回填 DB，现仅管理员 curl |
| `/api/publisher/block-advertiser` | pub-account.html 新增屏蔽广告主卡 | 竞价真实生效（server.js:3050）但媒体无自助入口 |
| `/api/reward/log` | ops_console.html 新增激励监控卡 | 无鉴权暴露全平台奖励日志；先加 requireAuth 再接 |
| `/api/agent/action-log` | console.html W6 运营日报旁加"Agent 动作审计"列表 | agent 留痕已落库，admin 无查看入口 |
| `/api/webhooks/:id/test` | pub-account.html AppLink 回调列表行加"测试"按钮 | 回调配置界面已存在（创建/列表），连通性测试按钮缺失 |
| `/api/console/alerts` | console.html 总览区加告警面板 | 后端真实查 alerts 表，运营台无任何告警入口 |
| `/api/console/report/attribution` | reports.html 加归因日报卡 | 真库聚合曝光/点击/转化，媒体域自动收窄 |
| `/api/console/report/campaigns` | reports.html 加计划表现表 | 真库计划级表现，支持广告主自见作用域 |
| `/api/console/slo` | console.html 总览区加 SLO 卡片 | 真实 fill/p99 断言，控制台看不到 SLO 状态 |
| `/api/family-live/pull` | tool/homework.html 作业列表区加"同步作业"按钮 | pull 无任何调用方，作业事件无刷新入口 |
| `/api/report/advertiser` | console.html 广告主聚合卡 | 管理员全站聚合；advertiser/performance 是广告主自看，非替代 |
| `/api/reports/demand-quality` | reports.html 加需求方质量表 | 真库出价/胜率/CPM 聚合，报表中心缺需求侧视图 |
| `/api/reports/reconciliation/csv` | console.html 对账区加导出 CSV 按钮 | 真实对账 CSV 导出，运维归档需要 |
| `/api/reports/reconciliation/repair` | console.html 对账区加干跑/执行按钮 | 孤儿账本隔离，已有 dry-run 与 50% 闸门，适合挂台面 |
| `/api/reports/reconciliation/repair-wins` | console.html 对账区加补记按钮 | 漏记收入补记，dry-run+apply，运营动作该有 UI |
| `/api/smb/industry-index` | smb-growth.html 加行业指数面板 | 后端 industryIndex 已实现且注释确认补挂了路由，页面缺入口 |


## 下线（演示级/被替代）（13 条）

| 端点 | 理由 |
|---|---|
| `/api/admin/bind-remaining-creatives` | 一次性回填脚本，兜底已被 campaigns/auto-review 替代 |
| `/api/admin/review` | 单条过审已被 /api/campaign/:id/approve 替代（review.html 在用） |
| `/api/admin/review/pending` | 待审列表已被 /api/campaigns/review 替代（review.html 在用） |
| `/api/advertiser/payment/status` | 与 /api/advertiser/balance 重复，payment_methods 仍空占位 |
| `/api/advertiser/producing/apply` | 已被 /api/campaign/authorize 取代，页面已改调新端点 |
| `/api/billing/topup` | 充值已被 admin-recharge 流程替代，并行账本易混 |
| `/api/campaign/:id/freqcap` | 被 /api/pacing/:cid（读）与计划编辑 freq_cap 字段（写）替代 |
| `/api/campaign/:id/tags` | 被计划创建/编辑 intent_tags 字段（campaigns.html:1575）替代 |
| `/api/creative/:id/auto-review` | 被 /api/admin/review/auto-all 批量预审替代（review.html:386 已接同函数） |
| `/api/disputes` | dispute.html 已直连 /api/tickets 申诉，disputes 表无人读 |
| `/api/public/advertiser-open` | 已 410 下线占位，被 /api/signup/advertiser 替代，可留作引导 |
| `/api/publisher/ads-txt/verify` | pub-review 已用 trust/crawl+status 覆盖同能力 |
| `/api/reports/publisher` | 被 /api/publisher/report 替代，publisher_report.html 已在用 |

## 标规划中（原型）（4 条）

| 端点 | 理由 |
|---|---|
| `/api/admin/data-coop/aggregate` | 数据合作社默认关闭的原型，UI 展示须标规划中 |
| `/api/admin/data-coop/exit` | 数据合作社默认关闭的原型，UI 展示须标规划中 |
| `/api/admin/data-coop/join` | 数据合作社默认关闭的原型，UI 展示须标规划中 |
| `/api/auto-bid/value-tier` | 规则版价值分层原型，自述不参与计费；可挂 bid-monitor 标规划中 |

## 外部回调（天生无 UI，保留）（11 条）

| 端点 | 理由 |
|---|---|
| `/api/activity/:id/s2s/settle` | 媒体服务 8081 凭 x-media-token 回调结算，无需 UI |
| `/api/demand/kuaishou/callback` | 快手转化回传验签接收（real 模式外部调用） |
| `/api/demand/kuaishou/oauth-callback` | 快手 OAuth 重定向回调（KS_REDIRECT_URI 指向），无 UI 正常 |
| `/api/demand/oceanengine/callback` | 巨量转化回传验签接收 |
| `/api/demand/oceanengine/oauth-callback` | 巨量 OAuth 重定向回调（OE_REDIRECT_URI），无 UI 正常 |
| `/api/intent-rt/resolve` | 意图 token 兑换解析 API，供外部免登录用，verify 已覆盖 |
| `/api/notify` | 成交扣费 HMAC 回调（docs.html 已文档化）；进程内 notifyInternal 直调 |
| `/api/public/conv` | 落地页转化回传（convAuth 凭据），retarget/受众链路消费 |
| `/api/public/landing-view` | 落地页 1x1 GIF 到达打点，<img> 直埋不阻塞渲染 |
| `/api/public/verify` | public/omid_verify.js SDK 可见度验证上报直调 |
| `/api/skan/postback` | Apple SKAdNetwork S2S 回传，ECDSA 验签去重 |

## 内部/运维（保留，基线注明原因）（34 条）

| 端点 | 理由 |
|---|---|
| `/api/admin/alert-test` | 告警链路自检，curl 验证飞书推送，无需 UI |
| `/api/admin/budget-tune/log` | 每日03:00 定时调优日志查看口，内部运维保留 |
| `/api/admin/budget-tune/run` | 定时任务手动触发/预演（dry_run 护栏），广告主另有自助版 |
| `/api/admin/creative-workshop` | 注释明确仅留代客操作/抽查；广告主版已接 creative-auto.html |
| `/api/agent/diagnose` | 由 copilot 经 ctx.diagnose 内部调用（server.js:6844），HTTP 供外部 agent |
| `/api/agent/tools` | agent 工具注册表自描述，供 openapi/外部 agent 发现 |
| `/api/ai-tool/health` | AI 工具健康自检，基础设施巡检用途 |
| `/api/billing/account` | 真实 billing 域仅冒烟脚本用，POST 无鉴权需收紧 |
| `/api/billing/aging` | 账龄报表仅 smoke_test.js 调用，无 UI |
| `/api/billing/close-period` | 账期结算仅脚本用，无鉴权勿对外暴露 |
| `/api/billing/invoice` | 开票真实但无 UI，发票账期 recharge 流程未覆盖 |
| `/api/billing/invoice/:no` | 账单查询仅脚本用 |
| `/api/billing/pay` | 收款登记仅脚本用 |
| `/api/config/llm` | LLM 配置/热路径状态自检，基础设施巡检用途 |
| `/api/demand/generic/status` | DSP 状态自检；聚合 /api/demand/status 已在 index.html 接线 |
| `/api/demand/kuaishou/auth` | real 模式授权跳转入口，运营人工访问，sim 模式返回说明 |
| `/api/demand/kuaishou/buy` | 买量联调入口；真实买量由竞价引擎直连 adapter，非 HTTP |
| `/api/demand/kuaishou/status` | DSP 状态自检，聚合端点已覆盖（同 oceanengine/status） |
| `/api/demand/oceanengine/auth` | real 模式授权跳转入口，运营人工访问 |
| `/api/demand/oceanengine/buy` | 买量联调入口；真实买量走竞价引擎直连 |
| `/api/demand/oceanengine/status` | DSP 状态自检，聚合端点已覆盖 |
| `/api/incrementality/:id/record` | 实验单元分组数据回灌，S2S/脚本喂入，无需 UI |
| `/api/leads/growth.csv` | 运营 CSV 导出仅 verify_v5_growth.js 用 |
| `/api/leads/growth/:id` | 跟进状态更新仅脚本用，无线索列表页 |
| `/api/leads/ruankao` | 留资线索查看，运营 curl/群发用 |
| `/api/ml/calibrate` | 运维重训触发，无页面；无鉴权需补 requireAdmin |
| `/api/ml/model` | 模型注册/晋升脚本用；无鉴权需补 requireAdmin |
| `/api/ml/models` | 模型清单查询，脚本/运维用；无鉴权需补 |
| `/api/ml/shadow-drift` | 每日04:10 漂移巡检+手动触发，控制台/脚本用 |
| `/api/publishers` | 管理员媒体清单无页面用；account 页手输域名可改用 |
| `/api/skan/aggregate` | SKAN 聚合对账，无 UI；可并入后续归因对账页 |
| `/api/skan/schema` | SKAN 转化值 schema 版本管理，脚本配置用 |
| `/api/skan/schema/:cid` | schema 查询，配合 POST /schema 使用 |
| `/api/verification/status` | brandSafety 引擎自检，内部探活用 |

## 审计误报（实际已接线）（104 条）

| 端点 | 理由 |
|---|---|
| `/api/ab/experiments/:id` | strategy.html:123 实验启停已接（真写库），审计误报 |
| `/api/account/members/:id/status` | adv-account.html:566 拼接调用，审计误报 |
| `/api/account/producing/:id` | account.html:197 拼接 POST 已接线；GET 为冗余读 |
| `/api/accounts/:id/password` | account.html:214 拼接调用（管理员重置密码），审计误报 |
| `/api/activity/:id` | activity_admin.html:107/127 拼接调用，审计误报 |
| `/api/activity/:id/grant` | applink-activity.html:124 拼接调用，真实发奖 |
| `/api/activity/:id/public` | applink-activity.html:97 拼接调用，审计误报 |
| `/api/activity/:id/rule` | activity_admin.html:136 拼接调用，审计误报 |
| `/api/activity/:id/rule/:rid` | activity_admin.html:141 拼接调用，审计误报 |
| `/api/activity/:id/s2s/confirm` | applink-activity.html:134 调用，转发媒体 8081 |
| `/api/ad-units/:id` | ad_units.html:366 行内启停已接，审计误报 |
| `/api/admin/ad-units/:id/review` | review.html 单元审核已调用（拼接），审计误报 |
| `/api/admin/app-sdk-intel` | ops-intel.html SDK 情报页已接线，审计误报 |
| `/api/admin/app-sdk-intel/leads` | ops-intel.html BD 线索视图已接线，审计误报 |
| `/api/admin/audit` | ops_console.html 审计查询已接线（含 CSV 导出） |
| `/api/admin/contract-templates/:id` | contracts.html delTpl 已调用删除 |
| `/api/admin/cross-link` | ops-intel.html 跨端关联已接线，审计误报 |
| `/api/admin/intent-recommend` | ops-lab.html 意图匹配实验台已接线，审计误报 |
| `/api/admin/llm/usage` | ops_console.html LLM 用量已接线，审计误报 |
| `/api/admin/market-intel` | ops-intel.html 市场情报已接线，审计误报 |
| `/api/admin/monetization/benchmark` | ops-lab.html 变现基准已接线，审计误报 |
| `/api/admin/mvp-sandbox` | ops-lab.html MVP 沙箱已接线，审计误报 |
| `/api/admin/recharge-orders/:id/handle` | admin-recharge.html/ops_console 凭证审单已调用，审计误报 |
| `/api/admin/recharge-requests/:id/handle` | admin-recharge.html 入账审批已调用，审计误报 |
| `/api/admin/review-rules/:id` | review.html 规则启停 toggleRule 已调用，审计误报 |
| `/api/advertiser/attribution` | adv-attribution.html/晨报卡已调，审计误报 |
| `/api/advertiser/cohort` | growth-overview/growth-cards.js 已调，审计误报 |
| `/api/advertiser/correlation` | growth-overview/growth-cards.js 已调，审计误报 |
| `/api/advertiser/creative-task/:id/generate` | creative-batch.html 拼接接线，审计误报 |
| `/api/advertiser/creative-task/:id/images` | creative-batch.html 拼接接线（两处），审计误报 |
| `/api/advertiser/creative-task/:id/ingest` | creative-batch.html 拼接接线，审计误报 |
| `/api/advertiser/creative-task/:id/launched` | creative-batch.html 拼接接线，审计误报 |
| `/api/advertiser/insights/apply/log` | growth-workbench.html 已调，审计误报 |
| `/api/advertiser/landing-meta` | creative-batch.html 已调，审计误报 |
| `/api/advertiser/overview` | 晨报卡/adv-report/growth-overview 已调，审计误报 |
| `/api/advertiser/performance` | adv-report/adv-media/growth 多页已调，审计误报 |
| `/api/advertiser/statement.csv` | adv-account.html 账单下载已调，审计误报 |
| `/api/apps/:id` | ad_units.html:295 拼接 DELETE，审计误报 |
| `/api/attrib/funnel` | adv-attribution.html 已调，审计误报 |
| `/api/attrib/plan-usage` | adv-attribution.html 已调，审计误报 |
| `/api/attrib/reconcile` | adv-attribution.html 已调，审计误报 |
| `/api/bs/blacklist/:id` | strategy.html:138 拼接调用，审计误报 |
| `/api/campaign/:id/approve` | review.html 行内+批量、adv-media.html 已接 |
| `/api/campaign/:id/bid-insight` | campaign-report.html:82 出价透视/学习期进度已接 |
| `/api/campaign/:id/creatives` | campaigns.html:1643 等多页绑定素材弹窗已接 |
| `/api/campaign/:id/diagnose` | campaigns.html:2174 行内"参拍诊断"弹窗已接 |
| `/api/campaign/:id/duplicate` | campaigns.html:2205 行内复制（连素材副本）已接 |
| `/api/campaign/:id/pause` | campaigns.html:2113 行内启停+2149 批量暂停已接 |
| `/api/campaign/:id/reject` | review.html:216 驳回（强制填原因）已接 |
| `/api/campaign/:id/resubmit` | campaigns.html:1697 重提审核已接 |
| `/api/campaign/:id/resume` | campaigns.html:2113、creative-batch.html:882 批量启动已接 |
| `/api/campaign/authorize` | 已接线（10-26） |
| `/api/campaign/deauthorize` | 已接线（10-26） |
| `/api/campaigns/import/template` | campaigns.html:2311 下载 CSV 导入模板已接 |
| `/api/campaigns/review` | review.html:175 待审列表已接 |
| `/api/contracts/:id` | contracts.html:104 拼接调用，审计误报 |
| `/api/contracts/:id/sign` | contracts.html:116 电子签已接 |
| `/api/creative-auto/loop/runs` | creative-auto.html:571、adv-media.html:975 最近运行表已接 |
| `/api/creative/:id/approve` | review.html:317 行内+339 批量已接 |
| `/api/creative/:id/reject` | review.html:324 行内+348 批量已接 |
| `/api/creative/allocation/:campaignId` | creative-experiments.html:171 目标vs实际份额表已接 |
| `/api/creatives/:id/diagnosis` | adv-media.html:562 素材诊断卡已接（原孤儿已补入口） |
| `/api/delivery/factors/:campaignId` | delivery-engine.html:148 交付因子解释已接 |
| `/api/demo/verify/:name` | demo-console.html:300 拼接调用，审计误报 |
| `/api/ecpm/catalog` | ecpm_demo.html 已调用（静态 SKU 目录页） |
| `/api/intent-extract/:id` | campaigns.html:1653 拼接接线，审计误报 |
| `/api/intent-rt/explain/:id` | intent-privacy.html:136 拼接接线，审计误报 |
| `/api/launchpad/report/:runId` | launchpad.html:174 拼接接线，审计误报 |
| `/api/mmp/config/:id` | adv-attribution.html 启停开关已调(PUT)，审计误报 |
| `/api/mmp/postback-log` | adv-account.html 归因区已调，审计误报 |
| `/api/network/ledger` | growth-network.html:106 已接，审计误报 |
| `/api/network/matrix/recommend` | growth-network.html:135 已接 |
| `/api/network/swap/:id/accept` | growth-network.html:169 接受按钮已接 |
| `/api/network/swap/:id/settle` | growth-network.html:169 结算已接 |
| `/api/network/wallet` | growth-network.html:100 已接 |
| `/api/osint/fetch-log` | smb-growth.html:782 直接调用，审计误报 |
| `/api/osint/opportunities` | smb-growth.html:422 直接调用，审计误报 |
| `/api/osint/zone-brief` | smb-growth.html:405 直接调用，审计误报 |
| `/api/pacing/:cid` | campaigns.html:1531 编辑弹窗、advanced.html:155 已接 |
| `/api/publisher/:domain/key` | account.html:277 拼接读取密钥，审计误报 |
| `/api/publisher/:domain/key/rotate` | account.html:304 轮换按钮已接 |
| `/api/publisher/boot` | tool 站/app-report/pub-kit 广泛调用，审计误报 |
| `/api/publisher/identity/overview` | publisher_report.html:188 已接 |
| `/api/publisher/waterfall/:id` | publisher.html:503 拼接调用，审计误报 |
| `/api/reports/supply-quality` | 已接线（10-26） |
| `/api/reward/balance` | reward-demo/ai-app-demo 已接，审计误报 |
| `/api/seo-check` | tool/seo-check.html、growth-geo 等已接，审计误报 |
| `/api/smb-event/ai-usage` | smb-growth.html:678 已调用，审计误报 |
| `/api/smb-event/events` | smb-growth.html:632/645 已调用，审计误报 |
| `/api/smb/chain-rank` | smb-growth.html:543 直接调用，审计误报 |
| `/api/smb/channel-desk` | smb-growth.html:448 直接调用，审计误报 |
| `/api/smb/channel-score` | smb-growth.html:499 直接调用，审计误报 |
| `/api/smb/peer` | smb-growth.html:360 直接调用，审计误报 |
| `/api/t2v/boot` | tool/image-tool.html:520 拼接接线，审计误报 |
| `/api/t2v/history` | tool/image-tool.html:451 拼接接线，审计误报 |
| `/api/t2v/reward` | image-tool.html:501 rewardUrl 拼接给 SDK s2s，审计误报 |
| `/api/t2v/task/:task_id` | tool/image-tool.html:285 拼接轮询，审计误报 |
| `/api/tickets/:id` | tickets.html:98 状态更新已接 |
| `/api/tickets/:id/replies` | tickets.html:80、help.html:119 已接 |
| `/api/tickets/:id/reply` | tickets.html:92 已接 |
| `/api/trust/crawl/:domain` | pub-review.html:172 已接，审计误报 |
| `/api/trust/status/:domain` | pub-review.html:153 已接 |
| `/api/voc/topics` | smb-growth.html:830 直接调用，审计误报 |
| `/api/waterfall/:id` | waterfall.html:156、strategy.html:98 已接 |

## 横切风险（分诊中发现的系统性问题）

1. **鉴权缺口（P1 级修复）**：`routes_engine_ops.js` 的 `/api/ml/model`、`/api/ml/calibrate`（可变更模型状态）、`/api/reward/log`（全平台奖励日志）、billing 变更端点（`/api/billing/pay`、`close-period` 等）裸注册无鉴权，可匿名调用。修法：统一补 `requireAdmin`。
2. **审计脚本拼接盲区**：方向 B 只认整路径字面量，`fetch('/api/x/'+id)` 全部误报孤儿（本次 219 条里 104 条属此类）。建议加"前缀引用=宽松已接线"档。
3. **dispute.html 是纯 localStorage 演示页**，与真实申诉后端（routes_disputes.js + /api/admin/disputes/:id）完全脱节——属 D 类"演示级伪装成产品能力"。
4. **demand 域演示闭环是断的**：快手/巨量 oauth-callback 成功页引导"返回 media-demo.html 测试买量"，但全站无任何 /api/demand/* 前端调用。11 条建议整体按 OPS/CALLBACK 保留为联调能力。
5. **批量缺口**：campaigns.html 批量启停是前端 for-loop 逐条打 /pause、/resume（C 类手工 cliff），量大时该加批量端点。

---

# 执行记录（2026-10-27 冲刺落地）

按本文档分诊结果执行了第一批修复，全部已上线 8080 并冒烟验证。

## 已完成

**鉴权加固（裸注册写端点补 requireAuth）**：`/api/ml/model`、`/api/ml/calibrate`、`/api/ml/shadow-drift`(POST)、`/api/anticheat/blacklist`(POST/DELETE)、`/api/anticheat/config`(PUT)、`/api/brand-safety/:cid`(PUT)、`/api/reward/log`、`/api/billing/account|topup|invoice|close-period|pay`(POST)、`/api/billing/invoice/:no`(GET，补主体校验)。无令牌全部 401，smoke_test 自铸令牌不受影响。

**P1 六条接线**：
1. `/api/publisher/:domain/review` → review.html 新增「④ 媒体准入审核」分组（通过/驳回/退回待审；`/api/publishers` 补 review_status/review_note 字段）
2. `/api/account/password` → account.html 新增「⑦ 修改我的登录密码」卡；adv-account.html ① 账户信息内嵌改密块（兑现 ③ 文案的承诺）
3. `/api/advertiser/settlement` → adv-account.html 新增「②-B 结算对账」面板（总消耗/GMV/ROAS + 逐计划表）
4. `/api/admin/bid-snapshot` → bid-monitor.html 新增「⑦ 竞价快照诊断」（品类/地域桶 + 候选池 ids）
5. `/api/reward/summary` → pub-account.html 新增「激励视频奖励漏斗」卡（发放/拒绝分布）
6. `/api/reports/reconciliation/lines` → console.html 新增「对账明细」分区：三账逐行核对 + 异常标签 + 孤儿账本表 + CSV 导出 + 孤儿隔离/补记漏记按钮（默认 dry-run，确认后才 apply，服务端 50% 闸门保留）

**重复端点下线（7 处，全仓引用核查后删除）**：`/api/advertiser/producing/apply`（被 campaign/authorize 严格替代）、`/api/campaign/:id/tags`、`/api/campaign/:id/freqcap`(GET+POST)、`/api/admin/bind-remaining-creatives`、`/api/creative/:id/auto-review`、`/api/admin/review`(POST)、`/api/admin/review/pending`。删除后验证均 404，保留面（campaigns/review、review/batch 等）回归正常。

**核查后改判（原标 OFFLINE，实际有调用方，保留）**：`payment/status`（bench/walkthrough 脚本用→OPS）、`reports/publisher`（文档+verify 用→已接线）、`billing/topup`（smoke_test 用→OPS）、`disputes`（申诉入口→OPS，与 tickets 的产品合并另议）、`ads-txt/verify`（ads.txt 自助流程第二步→改判 WIRE P2）。

**审计脚本两盲区修复**（scripts/audit_route_coverage.js）：
1. 引用捕获不再要求闭合引号紧跟路径——修复 `fetch('/api/x?days='+n)` 查询串同字面量写法整条引用丢失的问题（仍要求起始引号，散文不计）。
2. 新增「宽松已接线」档：前缀引用（拼接写法 `'/api/x/'+id`）按边界规则覆盖（≥2 段引用可覆盖子路径；1 段带尾斜杠仅覆盖 `:param` 子路径；`/api`、`/api/` 永不覆盖），单独列出供人工复核。
   效果：孤儿从 216 条 → **54 条真孤儿**（基线重建为 54 条），审计 PASS。

## 剩余待办（下一批）

- **WIRE P2 共 46 条**（见 `scripts/orphan_routes_triage.json` action=WIRE）：反作弊三件套接 anti-fraud.html、财务审批三件套挂 ops_console、reports.html 报表四件套、pub-account 域名 DNS 验证步（domain-verify ×3）、ads.txt 自助卡等
- **FIX 1 条**：`/api/reward/log` 已加鉴权，P2 挂 ops_console 激励监控卡
- **GitHub OAuth ×3**：其他会话新功能，OPS 保留，待其自带入口
- 审计宽松档 85 条建议抽查（输出里有明细）
