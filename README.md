# AppLink · AI 原生广告聚合平台

实时竞价（OpenRTB 2 兼容）+ AI 原生广告位 + 双端账本对账的广告基础设施。
线上站点：[dellai.xyz](https://dellai.xyz) · [免费 AI 工具矩阵](https://dellai.xyz/free-tools.html)

## 核心能力

- **竞价引擎**：SSP/DSP 双侧，OpenRTB 2 协议接入，eCPM′ 排序（质量度 × 折算出价，逐 bid 可解释）
- **AI 原生广告位**：答案赞助（ai_result）/ 对话流内嵌（ai_inline）/ 任务奖励（ai_task）等六形态，广告即 onboarding
- **双端账本**：广告主消费与媒体分成逐笔对账（HMAC 签名 + 事务台账），对账告警自动外露
- **反作弊**：设备指纹 + 频控 + 流量验真（traffic_class 落库，human/bot 分列）
- **GEO 信源体系**：llms.txt + FAQPage JSON-LD + AI 爬虫来访台账（ai_crawler_hit）

## 免费产品（免注册，网页直接用）

| 工具 | 链接 |
|---|---|
| 🔮 AI 塔罗（每日一抽 / 三牌阵） | [dellai.xyz/tool/tarot.html](https://dellai.xyz/tool/tarot.html) |
| 📜 每日星签（撕页式吉凶签） | [dellai.xyz/tool/star-cal.html](https://dellai.xyz/tool/star-cal.html) |
| ☾ 12 星座运势（今日/本周/本月） | [dellai.xyz/tool/astro/](https://dellai.xyz/tool/astro/) |
| ☯ AI 紫微斗数排盘 | [dellai.xyz/tool/ziwei.html](https://dellai.xyz/tool/ziwei.html) |
| ✎ AI 写作助手（6 场景） | [dellai.xyz/tool/writing-assistant.html](https://dellai.xyz/tool/writing-assistant.html) |
| ◈ AI 美图（一句话生成插画） | [dellai.xyz/tool/image-tool.html](https://dellai.xyz/tool/image-tool.html) |
| 🔍 AI 落地页体检（SEO/GEO） | [dellai.xyz/tool/seo-check.html](https://dellai.xyz/tool/seo-check.html) |
| 📖 塔罗 22 张牌义大全 | [dellai.xyz/guide/tarot/index.html](https://dellai.xyz/guide/tarot/index.html) |

## 接入

- **开发者（媒体侧）**：[接入指南](https://dellai.xyz/publisher.html) · Web SDK / iOS / Android / Unity / Flutter，或纯 API（`POST /ssp/bid`，终端与 CLI 环境适用）
- **广告主（需求侧）**：[注册建计划](https://dellai.xyz/register.html) · 支持 CPM 目标 / oCPI / ROAS 出价
- **AI Agent**：MCP 工具面 + OpenAPI（50 路径）沙盒

## 结构

```
openrtb-bidder/
├── server.js          # 主服务（8080）：竞价/账本/归因/审计
├── routes_*.js        # 路由模块（按域拆分：campaign/ssp/reward/geo/...）
├── public/            # 全部页面与静态资源（免费工具/控制台/文档）
├── scripts/           # 构建与运维脚本（build_*_guides.js / submit_search.js / verify_*.js）
└── docs/              # 运营与走查文档
```

## 口径声明

- 演示页与报表页的数据口径逐页标注（真实账本 / 公开端点聚合 / 流程示意三档），见 [数据口径说明](https://dellai.xyz/data-caliber.html)
- 免费产品的塔罗/星签/运势解读仅供娱乐与自我觉察，不构成任何决策建议
- 账务以平台服务器记录与双方对账为准

---

*AppLink · dellai.xyz — 广告主增长 · 开发者变现 · 逐笔可复算*
