# 数据策略需求排期（2026-10-27）

> 依据 2026-10-27 数据策略讨论裁决（MCP/实时数据后置、先让内部数据流起来、素材库喂饱不重建、知识库首批=口径卡、代理治理最小包）。本文件是排期与验收口径，完成后在条目标 ✅ 并注 commit。

## P0（本周，阻断数据飞轮第一圈）

### P0-1 核心表心跳巡检 ✅
- **需求**：核心业务表"有历史数据但停止写入"必须告警。起因：埋点平台化上线后 `app_event` 全库 0 条且无任何机制发现（外部走查暴露）。
- **实现**：`data_heartbeat.js`，7 张登记表（bid_req_log/bid_win_log/conv_log/app_event/attrib_event/reward_log/webhook_delivery），每表 stale 阈值（2h~168h），告警落 `alerts` 表（kind=data_freshness，12h 去重）+ pushAlertWebhook 外推；server.js 每 10 分钟调度。
- **验收**：人为静默的表在 console.html 告警面板出现 `data_freshness` 条目；0 行新表不误报。

### P0-2 修通 telemetry 埋点链路 ✅
- **需求**：tool 页 alTrack 事件必须落 `app_event`。诊断结论：config/注册/页面加载全部正常，断点在 `POST /api/apps/telemetry/events` 只认 `x-api-key` 头/query.key，而 track.js 按契约定金放 `body.key` → 每批 401。
- **实现**：events 端点三处取值兼容（header/query/body）。
- **验收**：模拟 pk 上报一条 → app_event 出现行；tool 页真实访问后 unlock_click 可计数。
- **遗留**：`app_event` 目前 0 条是历史空窗（链路修复前无数据），观察 24-48h 确认真实流量落库（心跳巡检会兜底告警）。

## P1（本月）

### P1-3 语料自动回流 ✅
- **需求**：素材库（creative_ground_input）从"人工录入"变"投放长出来的"。管道已通（收割/grounding/learnings），差 promoted 变体回灌一步。
- **实现**：creative_loop tick 每轮先跑 `harvestPromotedToGround`：verdict=promoted 且有内容的变体 → 语料库（kind='winning'，source_url='creative-auto:promoted:<id>' 指纹幂等，单轮限 50 条）。
- **验收**：产生 promoted 变体后下一轮 tick，ground-inputs 列表出现来源为 creative-auto 的条目；重复 tick 不重复灌。

### P1-4 口径卡首批 + 数据源登记 ✅
- **需求**：copilot/新人检索用的口径事实卡（这轮踩的 CPM 单位、二价清算、三本账坑全部成卡）；数据源登记表（owner/口径/写入方/消费方/新鲜度）。
- **实现**：`docs/caliber-cards.md`（12 张）+ `docs/data-sources.md`。后续 copilot 检索挂这两个文件；卡片超过 30 张再考虑结构化/向量检索。
- **验收**：每张卡含代码锚点（文件:行），与代码互相可校验。

## Deferred（有触发条件再启动，勿提前排期）

| 项 | 触发条件 | 最小包 |
|---|---|---|
| MCP 数据接入 | 有客户要求 copilot 读他们系统 | 单个 MCP server 试点（商店数据优先），验证回答质量提升 |
| 物理世界实时信号 | 日曝光 > 10 万、模型欠拟合 | 一信号一决策消费者（如天气×品类出价系数） |
| 代理业务数据治理 | 签下第一个代运营客户 | 四件套：单一口径出口 / 审计完整性 / 对账写 SLA / 数据保留脱敏 |
| 向量检索/知识库基建 | 口径卡 > 30 张或 copilot 检索不满意 | 先 MySQL 全文，再议 |
| 报表 country 维度媒体侧 UI | 媒体询向 | dims=country 已支持（routes_reconciliation.js:375），只差页面下拉 |

## 附：本次连带修复
- telemetry events 端点鉴权契约错位（track.js body.key 被拒）——埋点平台化的上线断点，P0-2。
