# 跨产品投放矩阵 · Sites 发布 · 运维残留 — 根因分析与优化建议

> 2026-10-30 · 基于 DB 实查（zhuque 库）+ 引擎代码（campaign_store.js / bid_kernel.js）+ 全站脚本核实

## A. 跨产品投放矩阵

### A1. 你的实测结果正常吗？——方向正常，程度不正常

**XSELL-WRITING-01 在塔罗页胜出是设计内行为**：该计划的 target_units 白名单就是塔罗-原生位 + 紫微-原生位 + 星盘相位-原生位（写作助手广告投到别的产品页 = 跨产品互推）。但深挖发现真正的问题：

| 计划 | status | 10 天胜出 | 最后胜出 | 说明 |
|---|---|---|---|---|
| XSELL-TAROT-01 | **0** | 161 | 10-29 05:28 | 定向星座/作业本/写作的原生横幅位 |
| XSELL-WRITING-01 | **0** | **1** | 10-29 05:22 | 你实测看到的就是这唯一一次 |
| REWARDED-FILL-01 | **0** | 36 | 10-29 06:55 | 8 产品激励位兜底 |
| REALSET-24~28 | 1 | 266 | 10-29 16:26 | 唯一在投（真实素材五件套） |

**引擎快照只加载 `status=1 AND review_status='approved'`**（campaign_store.js 的 WHERE 子句）——四条自营计划当前**完全没在投放**，你在塔罗页现在看到的全是 REALSET。被谁置 0 无法溯源：adv_campaign 表连 created_at/update_time 都没有，状态变更也不进 admin_audit。这四条是 10-29 上午之后被停的（最后胜出时间可证），时间窗内只有走查/清理操作。

**覆盖薄的量化**：8 产品只有塔罗/写作两套 XSELL 素材；塔罗-原生位 14 天仅 14 次请求、XSELL-WRITING 只赢 1 次（被 REALSET-NATIVE 的 13 次压住）；其余 6 产品只有 REWARDED-FILL 的通用激励素材兜底，没有产品化素材。

### A2. 自循环没被彻底排除——机制坐实

定向过滤在 `campaign_store.js getCandidates()`：
```js
if (reqUnit && c.target_units) { ... 白名单过滤 ... }
```
**请求不带 ad_unit_id 时，白名单完全不生效**（注释自述"没有 unitId 时不做单元过滤"）。而 bid_req_log 近 14 天有 **278 条空 ad_unit_id 请求**——其中塔罗页 167 条（product_key=tarot 但无单元 ID）。这些请求上任何计划都能赢，包括"塔罗广告落塔罗页"的自循环。双重代价：绕过白名单 + 单元归因丢失（对账只能按 product_key 粗分）。

好消息：现有 XSELL 计划的**白名单本身没有含自家单元**（塔罗案投星座/作业本/写作，写作案投塔罗/紫微/星座）——静态配置层面自循环是排掉的；漏的是"空单元请求绕过白名单"这条动态缝。

### A3. 「落地页体检-激励位」零需求 0 填充根因

两个体检位（激励位 au_mvr3hxndj8rvn6 / 原生位 au_mvr3hxpg1thj0v，product_key=seo-check）**请求是有的**（14 天 10+4 次），但：
1. 8 条计划没有任何一条把这两个 ID 挂进 target_units；
2. 唯一可能兜底的 REALSET-REWARDED 品类是 `astrology,tools,education`——seo-check 不在品类桶、知识图谱也无邻接边 → 严格匹配空 + 邻接降级不到 → no-bid。

结论：不是没有需求，是**定向从未接上 + 四条自营计划又全停了**。

### A4. 都是 LinkOS 驱动的吗？——是

近 10 天全部胜出（含 REALSET 与 XSELL）都落 bid_win_log（/openrtb2/bid → bid_kernel eCPM′ 单一拍卖），未发现绕开引擎的直投路径。注意：play-next.js 星门（实测挂载 30 个页面）是**自然导流组件**，发 product_click 埋点、不参与竞价——它与广告矩阵是两条互补链路，不存在重复或冲突。

### A5. 优化建议（按优先级）

| # | 级别 | 建议 |
|---|---|---|
| 1 | P0 | 恢复四条自营计划 status=1；同时**给 adv_campaign 补 created_at/updated_at 列 + 状态变更写 admin_audit**——这次"被停无法溯源"就是欠账 |
| 2 | P0 | 堵自循环双保险：① 页面侧修空单元请求源头（塔罗/星座站 boot 单元把 ad_unit_id 传进 imp.ext，278 条空请求里至少塔罗 167 条要归位）；② 引擎侧收紧——`if (c.target_units && !reqUnit) continue`（带白名单的计划必须在带单元 ID 的请求上参战），并把"XSELL 类自动排除落地产品自身单元"做成规则，不再靠手维护白名单 |
| 3 | P1 | 体检位接需求：把两个体检位 ID 挂进 REWARDED-FILL 的 target_units（一行 SQL），或把 seo-check 加入 REALSET 品类/知识图谱邻接边 |
| 4 | P1 | 素材覆盖补齐：美图/紫微/作业本/星座站各出一套产品化素材；XSELL-WRITING 在共享位出价竞争力上调（或提高意图匹配权重），否则跨互推矩阵名存实亡 |
| 5 | P2 | play-next 30 页覆盖已达标；把星门点击与广告胜出做同源归因（product_click ↔ bid_win_log），互推效果与广告矩阵在同一张报表可比 |

## B. Sites 发布阻塞（确认属实，等你拍板）

实查：`package.json` = next **14.2.4** / react **18.2.0**，无 @opennextjs。升级建议：

1. **不建议为 Sites 动主站 Next 大版本**。主站 app/ 承载 C 端工具与埋点（apps/telemetry 等），14→15 要同步 React 19、next.config 与路由行为核对——风险与收益不对称。
2. **建议把 Sites 做成独立子应用**（单独 package.json / 单独构建产物，如 sites/ 目录），它才有升级自由度；主站保持 14.2.4 不动。
3. sites_list 为空说明 Sites 功能从未有真实数据——先跑通"创建 1 个站点→发布→访问"的最小闭环再谈适配器。
4. 若必须用 OpenNext：路径 = 新子应用内 next@15.5.x + react@19 + @opennextjs/cloudflare，与主站隔离演进。

## C. 运维侧

1. **TRUST_PROXY_HOPS**：确认 `start_stack.ps1:45` 有兜底注入（`if (-not $env:TRUST_PROXY_HOPS) { $env:TRUST_PROXY_HOPS='1' }`）。手工 `node server.js` 必现 BOT_SIG_INVALID_IP（server.js:96 默认 TRUST_HOPS=0，全部按 127.0.0.1 处理）。**建议 fail-fast**：NODE_ENV=production 且未显式设置 TRUST_PROXY_HOPS 时拒绝启动，把这条坑焊死在代码里，而不是靠人记。
2. **QA 残留**：bid_win_log 中未搜到 qa-rwbid 行（对应计划已删，行可能随之清理或在 adv_ledger 侧）；同意"结算涉及政策和钱只标记不删账"的边界。建议：QA 流量统一走 is_test=1 通道（引擎已有测试/真实隔离），从源头保证 QA 不再产生计费行。
