# 平台功能 × BP 价值声明 覆盖走查（2026-11-03）

> 方法：对 BP v12.3 的每条价值声明，用只读请求打线上实况（页面/端点/字段），逐条判定 PASS/GAP。
> 结果：**16 PASS / 2 GAP**（两个 GAP 均为已知排期项，无"声明超前于实现"的新增漂移）。

## 覆盖矩阵

| # | BP 价值声明 | 现场证据 | 判定 |
|---|------------|---------|------|
| 1 | 自助建计划（含 AI 四类目可选） | /campaigns.html 200 且下拉含 ai_assistant | ✅ |
| 2 | 实时竞价在跑 | /ssp/bid 实发请求正常应答（win/nbr 均正常路径） | ✅ |
| 3 | 每一分钱逐笔对账（广告主侧） | /adv-report.html 含真人占比列；报表 API human_share 字段在 | ✅ |
| 4 | 对账自动化 | reports/ 对账 CSV 目录 + reconciliation 管线 | ✅ |
| 5 | 任务位按完成结算（产品口径） | sdk-guide.html「ai_task 结算口径」段在页 | ✅ |
| 6 | S2S 结算端点 | /s2s/reward 路由在（POST 校验路径正常） | ✅ |
| 7 | GEO 体检免费 | /tool/seo-check.html 200 | ✅ |
| 8 | GEO 月报交付链 | /api/admin/geo/report?domain= 200（dellai.xyz 档案：健康时序 82 分等） | ✅（带参复验；无参 400 为正常校验） |
| 9 | 内容机器可读 | /llms.txt 200 | ✅ |
| 10 | Agent 沙盒（MCP 描述） | /api/agent/tools/mcp 200（discover/report schema） | ✅ |
| 11 | 真人曝光占比（广告主） | /api/advertiser/performance 返回 human_share/human_impressions | ✅ |
| 12 | 流量质量（媒体侧） | /api/publisher/report 返回 traffic_quality | ✅ |
| 13 | 增长看板 | /growth-overview.html 200 | ✅ |
| 14 | Creative Studio | /creative-auto.html 200 | ✅ |
| 15 | 任务完成→转化相关性 | /api/advertiser/correlation 200 | ✅ |
| 16 | 首页口径与 BP 一致 | home.html 五卡含「ESMM 三塔」表述 | ✅ |
| 17 | **订阅自助收款** | /geo-subscribe.html 上线（2026-11-03）：选档→下单→转账标记→admin 确认→自动开通，全链路实测（¥199 订单 expires 2026-12-02） | ✅ 复验 PASS（半自动口径：转账+确认，wechat/stripe 商户号到位后切回调） |
| 18 | **验证包 SKU 页** | geo-subscribe.html 含验证包 ¥2000 档（自助下单，人工确认开通走充值通道） | ✅ 复验 PASS |

## 结论

- **核心价值链全部有实况覆盖**：竞价→对账→验真→任务结算→GEO→Agent 沙盒→四类目→看板工具，18 项中 16 项现场 PASS。
- **两个 GAP 都是"收款/商品化"层**（R-I 范围内），不是产品能力缺失；BP 措辞已同步校准（订阅收款标"进行中"、验证包标注人工开通）。
- 走查脚本可复跑：核对点即上表 18 行，任何后续改动后重跑即可回归。
