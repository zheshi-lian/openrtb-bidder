# 30 天自增长冲刺 · 周报第 0 期（基线）

> 日期：2026-11-19 · 窗口：11-04→11-18（14 日）· 数据：`_walk_ops/ops_data_pull.js` 四线一屏
> 冲刺裁定背景：工程冻结 2-3 周；成功标准 =「内容→发布→数据→调整」循环连转 4 周，非流量数字。

## 一、基线（不加修饰）

**流量**：14 日 215 page_view，衰减曲线 93→74→8→20→52→41→39→15→5→21→12→**1（11-18 全天 1 个事件）**。
**来源**：direct 55 UV（≈全部为本人）；"chatgpt" 3 UV = 自测验活（已勘误，非真实渠道）；微信 ref 19；**外部引荐 ref = 0**。
**落地 Top**：/ 29 UV、home 8、tool/astro 5、tarot 5。
**投放（全部自投）**：#248 胜出 134 / ¥3.35、#245 胜出 101 / ¥1.41、#243/#246 = 0。
**留资**：0。
**爬虫**：app_event 无记录（爬虫不执行 JS，属预期——收录看 Bing/Google 后台）。

结论：外部真人触达 = 0。这就是第 0 期的"之前"，四周后对照。

## 二、KPI（第 30 天判定门）

| # | 指标 | 数据源 | 基线 |
| --- | --- | --- | --- |
| 1 | 搜索引擎曝光列 | Bing Webmaster（GSC 大陆不可达已降级） | 0（后台刚接通） |
| 2 | 外部会话（非本人） | app_event utm/ref 区分 | 0 |
| 3 | 自吃狗粮简报可对外 | 本简报每周一期 | 第 0 期=本篇 |

三个数动了两个 → 能力成立，再谈客户；全不动 → 届时讨论换法。

## 三、渠道状态

| 渠道 | 状态 |
| --- | --- |
| Bing Webmaster | ✅ 验证文件部署并入库（215df69，边缘 200）；sitemap 后台提交待按键 |
| Google 收录 | ✅ 10 页在库（Googlebot 墙外照常）；GSC 注册降级为"有代理环境顺手做" |
| IndexNow | ✅ 90 URL 全量重推 200（11-19）；robots 五源声明齐 |
| AI 引擎采样 | ✅ 管道活：自有 29% 提及（0→29% 对比成立）；竞品基线入库 AppLovin 4/4、TopOn 1/6 |
| 知乎 | ✅ 4 篇 publish-ready（3 安防 + 1 GEO 实测），承接页全部 200 已验 |
| 目录提交 | 包就绪（11-05），待按键 |
| aig123 | 9 字段已填，仅剩滑块（人工步骤边界，不绕） |

## 四、你本周按键清单（按序，合计 <1 小时）

1. **Bing 后台 → Sitemaps → Submit**：`https://dellai.xyz/sitemap.xml`（10 秒）
2. **知乎发布 ×4**（时序见第五节；个人实名号、优先答老问题、链接只放文末参考）
3. **掘金/V2EX 发布 ×1**（`docs/juejin-article-sdk-2026-11.md` 全文可直接贴发；掘金标签：前端/AI 应用/变现，V2EX 节点 /t/programmer；发布备注见文内）
4. **目录提交包**（11-05 就绪包，逐站提交）
5. **aig123 滑块**（人工步骤，验证文件/凭据回传即部署）

## 五、知乎发布时序（4 篇）

| 序 | 文件/主题 | 目标问题（知乎搜索框直接搜） | 承接页（已验 200） |
| --- | --- | --- | --- |
| 1 | zhihu-answers-ai-guard-2026-11.md 答案① | 「餐饮店监控存储费用太高怎么办」 | second-curve.html?utm_content=zhihu-01 |
| 2 | 同上 答案③ | 「监控误报太多很烦」 | 同上 zhihu-03 |
| 3 | 同上 答案② | 「AI 监控值守多少钱」 | 同上 zhihu-02 |
| 4 | zhihu-article-geo-live-2026-11.md | 「GEO 生成式引擎优化怎么做」「AI 搜索里怎么让网站被推荐」 | growth-geo.html（utm_content=zhihu-04） |

顺序理由：①③是刚需痛点（受众最宽、先养号），②购买意向最高（压轴），④面向站长/开发者（与①-③受众不同，是 GEO 产品的第一篇公开实测）。

发布后 24h 回看：**content 源进账读数 = 两条 SQL（tab9 是 SOP 专用漏斗，白名单只有 sop_smb，不覆盖内容文渠道——冻结期不改漏斗定义，改读数口径）**：
```sql
-- ① 内容触达（阅读量）：app_event 首触 utm
SELECT utm_content, COUNT(*) AS pv, COUNT(DISTINCT sid) AS sessions
FROM app_event WHERE utm_source='content'
  AND created_at >= '发布日' GROUP BY utm_content;
-- ② 内容转化（注册）：reg_utm 首触
SELECT reg_utm_content, COUNT(*) regs FROM accounts
  WHERE reg_utm_source='content' AND created_at >= '发布日'
  GROUP BY reg_utm_content;
```
每篇回答链接登记回原草稿文件末尾追记。

## 六、我下周交付（第 1 期周报内容）

1. Bing Webmaster 首批数据（收录条数/曝光查询词）——你提交 sitemap 后 24-48h 出
2. ~~第 2 篇 publish-ready（掘金/V2EX 口径，面向开发者）~~ ✅ 已交付（c95fd8d，docs/juejin-article-sdk-2026-11.md 全文含真实代码；引用锚点 998347a 已修）
3. ~~insights 原创数据报告 1 篇（AI 引擎最爱引用形态）~~ ✅ 已交付（a02b077 上站 /insights/ai-answer-presence-2026-11.html；bc661c7 进 llms 语料；sitemap 91 URL + IndexNow 200）
4. 周数据复盘（对照本期基线逐项 diff）——等你按键后满一周执行

## 七、口径纪律（所有对外内容通用）

- 提及度 = LLM 模拟答案引擎代理指标，如实标注；本域注入官方 llms.txt、竞品纯知识口径，不可直接横比
- "chatgpt 引荐"已勘误为自测污染，任何报表不得再用作渠道证据
- 讲所得不讲引擎机制（对产品页）；知乎技术分享可讲机制但必须带口径备注
- sid 粘滞归因 bug（首触 utm 永久绑定会话）冻结期不动，重启后修——修复前周报的 utm 归因按"首触口径"读
