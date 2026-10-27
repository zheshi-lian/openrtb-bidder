# 数据源登记表（Data Source Registry）

> 纪律（数据策略 P1-4）：每张核心表一行——owner、口径、谁写入、谁消费、新鲜度要求。
> 新增核心表必须同批登记（与"新增端点必须登记分诊"同一逻辑）。
> 心跳巡检见 `data_heartbeat.js` 的 TABLES 数组（新增表要同步加巡检条目）。

| 表 | 口径一句话 | 写入方 | 消费方 | 新鲜度阈值 |
|---|---|---|---|---|
| `bid_req_log` | 每次拍卖请求一行（req_id 唯一去重口径），含 country/device_type/ad_format | 竞价热路径 server.js | 填充率报表、demand-quality、publisher dims 下钻、reconciliation 分母 | 2h（数据策略 P0） |
| `bid_win_log` | 胜出行（**钱=单次曝光 micros**），billable=0 留痕重放行 | 竞价热路径 | 结算/对账三本账之"应收"、settlement、媒体报表 | 2h |
| `adv_ledger` | 广告主实扣账本（**钱=单次曝光 micros**），insufficient=1 未扣钱 | 计费链路（billing_chain） | 对账三本账之"实扣"、广告主账单 | 2h |
| `billing_txn` | 媒体应付/账户流水（ref='WIN:<req_id>' 为计提指纹） | billing.js accrue/charge | 媒体分成、出款冲减、对账三本账之"计提" | 随出款节奏 |
| `conv_log` | 转化/点击事件（type='click'/'conversion'，amount=GMV） | /win 回执、MMP、SDK | 转化报表、CPA/ROAS、retarget 池 | 72h |
| `app_event` | 产品埋点（tool 页 alTrack → pk_ 批量上报），app×day 聚合入库 | /api/apps/telemetry/events | telemetry 报表（漏斗 PV→生成→解锁→分享）、pub-apps.html | 24h |
| `attrib_event` | 归因事件（MMP/站内归因，subject_hash 脱敏） | growth_attrib ingest | adv-attribution 漏斗/事件明细、多触点 | 72h |
| `reward_log` | 激励视频发放/拒绝（status=GRANTED/REJECT*） | /s2s/reward 链路 | 奖励漏斗、激励审计、反作弊 | 72h |
| `creative_learning` | 素材变体实验结论（verdict=promoted/rejected，delta=ΔCTR） | creative_loop 闭环 | learnings 卡、语料回流源 | 随闭环运行 |
| `creative_ground_input` | 素材语料库（人工录入 + promoted 自动回流） | routes_creative_batch + creative_loop harvest | creative-batch generate（attachGrounding） | 无（语料非时序） |
| `alerts` | 运营告警（fill_rate/cvr_spike/budget_anomaly/data_freshness…） | 各巡检/阈值检查 | console.html 告警面板 + pushAlertWebhook 外推 | 实时 |
| `admin_audit` | 管理操作留痕（**actor 只认 req.admin**，requireAuth 路由需手动补） | security.logAudit → server.js attachAudit | ops_console 审计 tab、合规 | 实时 |
| `ab_exposure`/`ab_experiments` | A/B 变体曝光与实验定义 | 创意 A/B 链路 | creative-experiments.html、console/report/ab | 随投放 |

## 登记纪律
1. 新表入库 PR 必须带：建表语句（ALTER...catch 迁移惯例）+ 本表登记行 + 心跳条目（如属时序业务表）。
2. 口径变化（尤其钱字段）必须同步改 `docs/caliber-cards.md` 对应卡。
3. 表被弃用不删数据：登记行标 DEPRECATED + 指明替代者（照孤儿端点分诊惯例）。
