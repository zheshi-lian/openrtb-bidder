# 一鱼三吃分发方案 + 索引自检闭环（2026-12-03）

## 1. 分发矩阵

同一篇母稿（见 `zhihu-drafts.md`）改写成平台适配版，不是复制粘贴。

| 平台 | 改写角度 | 链接策略 | UTM | 发布节奏 |
|---|---|---|---|---|
| 知乎 | 完整回答，先答问题再带一句品牌词 | **不放外链**，只写品牌词（知乎对站外导流折叠/删链） | 无链接可用 → 走品牌词归因（见 §3） | 12:00–13:00 或 21:00–22:30 |
| 豆瓣广播 | 把结论压成 3 条短句 + 一个提问 | 可放链接，但正文别堆 | `utm_source=douban` | 与知乎错开 1 天 |
| 即刻 | 口语化，标题直接抛出反常识结论 | 可放链接 | `utm_source=jike` | 与知乎同日或次日 |
| 微博 | 一句话结论 + 话题标签 | 可放链接 | `utm_source=weibo` | 流量峰 12:00 / 21:00 |
| CSDN / 掘金 | 转成技术文，补代码/配置片段与口径说明 | 文末「参考」放链接 | `utm_source=csdn` / `juejin` | 工作日 20:00–22:00 |

**UTM 统一格式**：
```
utm_source=<平台>&utm_medium=content&utm_campaign=<产品线>&utm_content=<稿件标识>
```
`utm_campaign` 取值：`astro` / `monetization` / `geo-live`。示例：
```
https://dellai.xyz/tool/seo-check.html?utm_source=jike&utm_medium=content&utm_campaign=geo-live&utm_content=llms-txt-20261203
```

**硬约束**：知乎线不写「提升引用率」「降低获客成本」「真实进入竞价排序」；GEO 线必须同时给出「LLM 模拟提及度是代理指标」和「page_quality 当前影子模式」两条边界。

## 2. 索引自检闭环（每次发布后固定跑）

1. 把发布出去的 URL 逐行写入 `docs/traffic-2026-12-03/published-urls.txt`（`#` 开头为注释）。
2. 跑自检：
   ```powershell
   node scripts/check_indexation.js --extra
   ```
   检查 HTTP 状态、`X-Robots-Tag`、`meta robots`、`canonical`、是否在 sitemap。
3. 出现 `NOT_IN_SITEMAP` → 把页面加进 `public/sitemap.xml` 再跑一次。
4. 出现 `META_NOINDEX` / `X_ROBOTS_NOINDEX` → 确认是否有意（`geo-report.html` 是交付凭证页，故意不索引）；非预期必须修。
5. 推送：
   ```powershell
   node scripts/submit_search.js
   ```
   IndexNow 自动走；百度需 `.env` 里的 `BAIDU_TOKEN`，若持续 `over quota` 先去 ziyuan.baidu.com 查站点验证状态与日配额。
6. 7 天后在百度资源平台 / Bing Webmaster 后台人工查收录——**脚本不查真实收录量**，site: 查询无稳定公开 API 且普遍反爬，别拿脚本输出当收录证据。

## 3. 为什么知乎来源必须走品牌词归因

知乎回答不放链接 → `utm_source=zhihu` 天然拿不到。解决方式不是破坏知乎规则去塞链接，而是：

- 回答末尾只留品牌词（如「AppLink 免费工具」「AppLink 塔罗」），让用户自己搜。
- 搜索到达的会话用品牌词维度单独归类（`utm_source=brand_search` + 落地页记录 `ref`），在周报里与「直接访问」分开。
- 判断一篇知乎回答是否有效，看**品牌词搜索量的增量**，而不是知乎直接引荐数；后者长期会是 0，这是平台规则决定的，不是内容失败。

## 4. 能力边界（别自欺）

- 脚本只能证明「页面可抓取 + 已进 sitemap + 已推送」，不能证明「已被收录」。
- LLM 模拟提及度是代理指标，不是真实 AI 引用率；注入口径与纯知识口径必须分开报。
- AI 引荐会话里混有 bot / 自测流量，真实自然量要单独剔除后再对外说。
