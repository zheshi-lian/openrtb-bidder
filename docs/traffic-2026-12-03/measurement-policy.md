# Measurement 口径（2026-12-03 · 诚实版）

> 触发原因：用户质疑「号称提供 GEO 服务，但自己信源都没搞清楚」。走查发现三处把代理指标当真实效果：① 提及率混算 57%；② AI 引荐会话把 bot/自测算进去；③ 健康分说成已真实影响竞价。本文档是修正后的唯一口径，对外材料与周报以此为准。

## 1. AI 引荐流量：三层口径，不许只报第一层

数据源 `app_event`，按 `sid` 去重计会话（不是事件行数）。三层：

| 层 | 定义 | 用途 |
|---|---|---|
| 原始命中 raw | `ref`/`utm_source` 命中 AI 来源词表 | 只用于检测器验活，**不可对外** |
| 去机器人 human | 再加 `traffic_class='human'`（服务端按 UA 分类） | 内部诊断 |
| 保守 conservative | 再剔除 `utm_campaign` 含 verify/test/demo/selfcheck | **唯一可对外引用** |

附加两条必须同时呈现：

- **集中度告警**：单一 sid 贡献 >10 条事件或跨多天驻留，疑似固定测试设备。真实自然量无法从当前埋点单独分离。
- **来源不明**：referrer 与 utm 都为空的会话单列，不判为「非 AI」，因为 AI 助手 App 内打开普遍 `noreferrer`。

周报实现：`routes_monitor.js` 的 `buildGrowthBrief()` ② 板块。

## 2. 品牌词归因（知乎不放链接的对应方案）

知乎回答不带站外链接 → `utm_source=zhihu` 天然为 0。解决方式不是塞链接，而是单独归类品牌词搜索：

- `ai_ref_sources.js` 的 `brandFromRef()`：referrer 是传统搜索引擎且查询词（`wd`/`q`/`query`/`keyword`/`word`）含 `applink`/`dellai`/`app link` → `utm_source='brand_search'`。
- 判定一篇知乎回答是否有效，看**品牌词搜索量增量**，不是知乎直接引荐数（后者长期为 0，是平台规则决定，不是内容失败）。
- 搜索引擎常裁剪 query（HTTPS / 隐私模式），`brand_search=0` **不等于没人搜**，不能据此否定内容。

## 3. GEO 提及度：两口径，禁止混算

`ai_visibility_log.context_source` 字段：

- `knowledge_only`：纯知识口径，**可跨域横比**。当前 dellai.xyz 为 0/12（0%）。
- `llms_injected`：把官方 `llms.txt` 注入上下文后采样，**自述喂养口径，非真实引擎引用**。当前 16/16（100%）。

旧报道把两者混算成 57%，是假象，已废弃。两者都是 **LLM 模拟答案引擎（llm-sim）代理指标**，不是 ChatGPT/Perplexity 的真实引用率。样本量小，只当方法论看。

## 4. 页面健康分：影子模式

健康分来自真实抓取体检（title/desc/H1/Schema.org/alt/canonical/robots/llms 探测、脚本占比、时间序列 diff），这是**真实交付能力**。

但 `page_quality` 因子在生产 `ECPM_PRIME_RANK=0` 下**只算不选**，不改变真实竞价赢家或获客成本。生效会另行公告。对外只能说「已接入计算，当前影子模式」。

## 5. 对外可说 / 不可说

**可说**：
- 免费体检：贴 URL 约 10 秒出报告，逐项可执行整改建议。
- 持续监控：自有/竞品域名、自动复检、时间序列 diff、整改前后验收、月报与邮件。
- LLM 模拟提及度是代理指标，分注入/纯知识两口径，样本量小。
- 健康分当前影子模式，只算不选。
- AI 引荐按三层口径报，保守值含疑似自测。

**不可说**：
- 「提升 AI 引用率」「引用份额追踪」当作已交付能力（真实引擎引用监测未接入）。
- 「整改直接降低获客成本」「健康分真实进入竞价排序」（影子模式）。
- 把 29% / 57% 当真实 AI 引用率。
- 把 AI 引荐会话数当可规模化自然流量证据。
- 把搜索引擎裁剪导致的 `brand_search=0` 说成「没人搜」。

## 6. 当前实测快照（2026-12-03，随时会变，引用前重跑）

近 30 天 AI 引荐：按 sid 去重 **3 个会话**，其中 `traffic_class` 分布为 bot 1 / human 2；事件行里 50 条中最新的数十条都来自同一个固定 sid，属历史手工测试遗留。另有 utm_source=`chatgpt.com` 的 1 个会话，同为测试来源。**真实自然量极低，不能对外宣称 AI 渠道已跑出量。**

复现：`node scripts/verify_ai_ref.js`（验活、自清理）、`node scripts/check_indexation.js --extra`（索引自检）。
