# AI 时代平台调整需求（2026-11-01）

> 背景：机器流量已过半（Cloudflare Radar 2026-06：自动化请求占 HTML 流量 57.5%），Perplexity 2026-02
> 放弃广告转向订阅，Cloudflare pay-per-crawl 2026-09 起对新域名强制计费。开放 web 的"卖曝光"在退潮，
> 平台的重心从**卖曝光**转向：**为真实人类注意力出具凭证、为 agent 商务提供中立供给**。
> 本文档把四个机会逐条落成需求（背景 → 平台要调整什么 → 验收标准 → 依赖/排期），是本轮的正式需求交付物。

---

## 机会一 · 真人注意力验真（本位已落地，继续深化）

**背景**：AI 爬虫可骗过 bot 校验，广告主最怕为机器流量付费；"这是真实人类"成为可溢价出售的凭证。
ai_task / rewarded 的"真人主动完成动作"是平台现有最强验真资产。

**平台要调整什么**
- ✅ 已落地（2026-11-01）：`bid_win_log.traffic_class`（human/suspect/bot/unknown，反作弊门禁副产品）；
  广告主报表新增「真人曝光占比」（API human_share + adv-report.html 列 + CSV）；
  埋点 app_event 同步落 traffic_class（服务端 UA 判定，与竞价侧同口径）。
- 待办 1：`anticheat_event` 与 traffic_class 的口径打通（block 级信号在测试链路放行时标 bot，已实现；生产被拦请求本就不产生胜出行，无需处理）。
- 待办 2：真人占比进入 **Trust Portal 页面**与媒体侧 /ssp/report，作为平台级质量指标公开。
- 待办 3：ai_task S2S 令牌结算包装为对外产品语言（已完成：docs/ai-task-product.md + sdk-guide.html 结算口径说明）。

**验收标准**：广告主在报表任何维度下都能看到真人曝光占比；媒体能在 Trust Portal 看到平台级真人流量占比；判定细节不对外暴露（讲所得不讲机制）。
**依赖/排期**：待办 2 属小改（半天）；Trust Portal 版本随企业阶梯一起上。

## 机会二 · 效果排序替代纯竞价（eCPM′ 切正赛）

**背景**：eCPM′ = (Q质量度 × 折算出价) × D交付 × C合规 − UX_cost，已实现，默认 shadow 双跑
（真实赢家仍由纯价格产生，同时记录"按 eCPM′ 排序赢家是否会不同"）。效果排序把排序权变成定价权：
质量度高/体验好的候选可以以更低出价胜出 → 平台从"价高者得"升级为"效果定价"。

**当前数据（_shadow_report.js，2026-11-01）**
- 近 14 天真实计费胜出 1324 条（约 330/天，10-27 起有数）；delivery_factor_log 未开启（rows=0）。
- 双跑计数在进程内存，旧进程未暴露 cache_counters → **重启后开始积累**（新 /api/metrics 已带出）。

**平台要调整什么（不改线上行为）**
- 重启服务（/api/metrics 合并 cache_counters 上线）→ shadow 计数开始积累；
- **先开 ECPM_FACTOR_LOG=1** 3-7 天：没有因子明细，分歧案例无法归因；
- 样本门：当前量级（~330 胜出/天）下建议先按 **2000 样本**出第一份判读（≈6 天），5000 样本出正式结论；
- 判读阈值（_shadow_report.js 内置）：一致率 ≥85% 按垂类灰度切换；60-85% 归因后再定；<60% 查 UX_cost/质量度异常。

**验收标准**：一致率报告可复跑（node _shadow_report.js --out 生成归档）；切换前置条件全部满足后才评估 ECPM_PRIME_RANK=1（本轮**不设**该变量）。
**依赖/排期**：重启即生效；factor log 建议本周开启；第一份判读 T+7 天。
**裁定（2026-11-01 用户）**：竞价闭环跑通前**不切正赛**——真实竞价数据还不够，eCPM′ 的 D/C 因子与垂类参数在没有真实流水时复杂度大于收益。切换顺延条件 = 真实付费广告主闭环（竞价→扣费→归因→结算）持续运行 + factor log 归因样本齐备，两者缺一不评估。

## 机会三 · Agent 中立供给层（协议立项）

**背景**：agent 替用户比价/选品/下单，商品信息必须结构化、可验证、可机器比较才能进候选集；
巨头做自家闭环，不会为第三方 agent 做中立广告供给协议——这是中间层的空位。

**平台要调整什么**
- ✅ 已立项：docs/agent-ad-protocol-rfc.md（Ads as Tools：MCP 工具面 schema + OpenRTB ext.agent 扩展 + 效果分账结算 + 三阶段节奏）。
- 待办：沙盒阶段（~4 周）实现 discover_offers / report_outcome 两个工具的 mock + MCP 描述文件进 openapi；Agent M1 作第一个客户端。

**验收标准**：沙盒里 agent 能完成 discover → 展示 → report 闭环（零计费）；所有响应带 ad_label/disclosure。
**依赖/排期**：实现排期随引擎迭代窗口定，不阻塞本轮回；② 只读阶段依赖结算信用层最小版。

## 机会四 · 长尾媒体 AI 时代变现包

**背景**：AI 绕过网站最先饿死的是中小内容/工具站的展示收入（pay-per-crawl 只救内容授权，救不了变现）；
平台自己是免费工具站出身，最懂这类站点，且已有 sellers.json/app-ads.txt 供给侧基建。

**平台要调整什么**
- ✅ 待办 1 已完成（2026-11-01）：媒体报表 /api/publisher/report 新增 traffic_quality（真人占比+分类计数+24h bot 拦截量，与广告主侧同口径），publisher_report.html 新增「流量质量」卡；
- 待办 2：ai_hint / ai_result / ai_task 三个 AI 原生位打包成"AI 时代变现包"对外话术（同一接入、三种形态），作为长尾媒体入驻默认推荐配置；
- 待办 3：调研类 pay-per-crawl 供给接口（AI 爬虫识别 + 准入计费）作为二期——本期只做识别与报表，不做计费。

**验收标准**：媒体后台能回答"我的流量里多少是真人的、bot 拦了多少、AI 原生位帮我多赚了多少"。
**依赖/排期**：待办 1 复用 traffic_class（1 天）；待办 2 纯文案（半天）；待办 3 二期调研，不排期。

---

## 本轮已交付清单

| 交付物 | 位置 |
|---|---|
| bid_win_log.traffic_class + win 行写入 + 报表透出 | server.js / routes_ssp.js / adv-report.html |
| app_event.traffic_class（服务端 UA 判定） | anticheat.js classifyUaTraffic / routes_product_events.js |
| /api/metrics 合并 cache_counters（修观测缺口） | server.js |
| eCPM′ shadow 报告脚本（可重跑） | _shadow_report.js |
| ai_task 产品语言 | docs/ai-task-product.md + public/sdk-guide.html |
| Agent 广告协议 RFC | docs/agent-ad-protocol-rfc.md |
| 本需求文档 | docs/ai-era-platform-requirements.md |

## 风险提示

- shadow 计数是**单 worker 内存视图**，重启清零——评估期内避免无谓重启；多 worker 时需分别抓取汇总。
- 真人占比的分子只认 traffic_class='human'，历史行/未判定行为 unknown 不进分子——上线初期占比偏低是口径使然，不是流量变差，报表口径注释已写明。
- ECPM_PRIME_RANK 本轮保持关闭；任何切换以 _shadow_report.js 判读为准，回滚=去掉变量重启。
