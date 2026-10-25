# 免费产品目录 · 上线记录（2026-10-21）

## 统一入口

**https://dellai.xyz/free-tools.html**

媒体注册 / 广告合作时，优先提交这个 URL：它把所有免费产品、使用方式、隐私说明和合作联系方式放在一页。

## 产品清单

| 产品 | URL | 状态 | 说明 |
|---|---|---|---|
| AI 星座运势 · 互动版 | https://dellai.xyz/tool/astrology.html | 200 | Next/Vercel；选星座与周期生成，分享解锁，最近看过 |
| AI 星座运势 · 12 星座站 | https://dellai.xyz/astro/ | 200 | Node 静态 SEO 站；12 个独立星座页 + 分享卡片 |
| AI 美图工具 | https://dellai.xyz/tool/image-tool.html | 200 | 画面方案 + 英文提示词，不假装直接出图 |
| 家庭作业本 · 家庭日历 | https://dellai.xyz/tool/homework.html | 200 | 作业拆解、家庭日历、角色分工；登录后同步班级群 |
| AI 写作助手 | https://dellai.xyz/tool/writing-assistant.html | 200 | 小红书 / 公众号 / 邮件 / 口播 / 报告 |
| App 情报查询 | https://dellai.xyz/app-report.html | 200 | 输入包名，实时抓 app-ads.txt / 商店信息 |
| eCPM′ 打分器 | https://dellai.xyz/tool/ecpm-score.html | 200 | 统一排序分与区间；真实 lead 提交 |
| AI 落地页体检 | https://dellai.xyz/tool/seo-check.html | 200 | SEO / GEO 体检（额外入口） |

## 本轮修复

- 新增 `/free-tools.html`：8 个入口、ItemList + FAQ 结构化数据、1200×630 OG 图、媒体合作区块。
- 导航新增“Resources · 免费产品”分组；顶栏恢复中英文双语，下拉项统一为左侧中文、右侧英文；所有产品页补上 `/sitemap.js`，修复顶栏此前不渲染的问题。
- 首页主 CTA 改为“打开免费产品目录”，从 4 个竞争 CTA 降到 2 个。
- 12 个星座页生成独立 OG 图（`/astro/og-<sign>.png`），分享时不再全部用同一张图。
- 消费者产品页隐藏广告交易系统的 `TEST MODE` 徽标；在目录媒体区块明确披露交易系统仍在内测。
- 站点联系邮箱统一为 `14363238@qq.com`（用户确认此邮箱真实可用）；`sellers.json` 同步更新。
- `sellers.json` 过滤测试 / 演示媒体；保留自有媒体与交易所身份。
- 隐私政策补充 `al_sid` 匿名会话标识、第一方事件字段与 90 天留存说明。
- 家庭作业本匿名访问不再请求 `/api/family/*`，消除控制台 401；登录后功能不变。
- 家庭作业本支持用 `；` 分隔多个任务；`周五交阅读` 按本周五一次性截止处理，`每周三` 才按重复任务处理。
- `/api/track/event` 增加 `product_click`，可看目录 → 产品的点击漏斗。
- 主 sitemap 加入目录与落地页体检；`llms.txt` 重写，加入全部免费产品。
- 恢复首页被误删的基础主题 CSS（`:root`、`body`、`.wrap`、标题、表格等），首页不再丢样式；主 CTA 仍保留“免费产品目录优先”的 2 个主按钮。
- 恢复登录 / 注册页被误删的基础 CSS；登录卡片恢复 420px，广告主为默认角色，管理员 / 广告主 / 媒体三个角色按钮均可切换。
- 新增 `scripts/submit_search.js` 与 `docs/SEARCH-CONSOLE-SUBMISSION.md`，并完成 IndexNow 提交。

## 媒体注册资料

- 站点名称：AppLink
- 站点 URL：https://dellai.xyz/free-tools.html
- 类目：AI 工具 / 生活娱乐 / 出海情报
- 内容：12 个星座页 + 6 个工具页
- 流量来源：搜索、社交分享、直接访问（新站，真实数据从 0 开始）
- 广告位：展示、原生、激励视频（可接测试）
- 联系：14363238@qq.com
- 合规页：/privacy.html、/terms.html、/compliance.html、/ads.txt、/sellers.json

## 仍未解决

1. **无广告需求**：`/openrtb2/bid` 仍返回空 seatbid（`nbr: 2`），需要外部 demand 或自有 house campaign 决策。
2. **app-ads.txt 无卖方记录**：需要真实媒体账号 ID；当前只有注释头。
3. **留存渠道**：还没有邮件 / Web Push / 微信触达，D1/D7 只能先看自然回访。
4. **广告交易系统仍在内测**：对外合作以免费产品流量与测试广告位为主，不宣称真实 demand。

## 搜索提交状态（2026-10-21）

- IndexNow：已提交 43 个 URL，HTTP `202 Accepted`；key 文件 `https://dellai.xyz/18cc7714426ceed049aff467f82db344.txt`。
- Google / Bing / 百度：需要在各平台登录后验证站点并提交 sitemap；具体步骤见 `docs/SEARCH-CONSOLE-SUBMISSION.md`。
- 以后新增内容，执行 `node scripts/submit_search.js` 即可重新推 IndexNow；百度 token 通过 `BAIDU_TOKEN` 环境变量传入。

## 上线后 14 天动作

1. 向搜索引擎提交 `/free-tools.html`、`/astro/`、`/astro/sitemap.xml`。
2. 每天发 1 条星座内容，落地到对应 `/astro/<sign>.html`。
3. 观察 `/api/track/stats`：`page_view → generate_success → share_success → product_click`。
4. 对目录首屏与星座分享 CTA 做 A/B（文案 / 按钮位置）。
5. 第 7 天复盘：激活率、生成成功率、分享率、回访率；再决定是否加留存渠道。
