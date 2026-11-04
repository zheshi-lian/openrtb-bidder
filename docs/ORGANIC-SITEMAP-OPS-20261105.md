# Sitemap 补全 × 收录运营手册（2026-11-05）

> 用户命题：sitemap 不完整，补充更多 sitemap，提供更多运营方式。
> 本轮：主 sitemap 41→47 条（删 4 死条目、补 10 缺席页）、新增内容管线分段 sitemap ×2、
> robots.txt 五源声明、llms.txt/llms-full.txt 增补、astro 克隆站 canonical 收敛、
> **IndexNow 实弹推送 73 URLs → 200 OK**。

---

## 一、收录拓扑（五源 + 两档 llms）

| 文件 | 条数 | 覆盖 | 运营用途 |
|---|---|---|---|
| /sitemap.xml | 47 | 平台营销页 + 免费工具 + 演示 + toys + guides + insights（全站正主集） | GSC/Bing 主提交源 |
| /sitemap-guides.xml | 5 | guide/ai-* ×4 + ai-native-guide.html | **内容管线轨道**：每新增一篇指南进这里，GSC 分段看收录 |
| /sitemap-insights.xml | 2 | insights/ 数据报告（月更） | 同上——月度报告的专属轨道 |
| /tool/astro/sitemap.xml | 13 | 12 星座站（正主） | 垂直站运营 |
| /en/horoscope/sitemap.xml | 13 | 英文站 12 星座（en 转正） | 英文 SEO |
| /llms.txt + /llms-full.txt | — | AI 引擎结构化摘要（GEO） | AI 引擎（ChatGPT/Perplexity/豆包等）引用面 |

robots.txt 已声明全部 5 个 sitemap；llms.txt 头部标注更新日期，改动记得同步。

## 二、本轮修正明细

**死条目移除（4）**：/tool/homework.html（11-02 已撤下）、/ai-native-demo.html、/register.html、/sdk-guide.html（后三者页面自身 noindex——sitemap 必须尊重页面 robots，否则 GSC 报"已提交未收录"假警报）。

**缺席页补入（10）**：ai-native-guide（旗舰接入指南，最高价值）、geo-subscribe（GEO 自助开通，商业化页）、data-caliber（演示页引用的口径页）、openapi、operations-demo、prebid-demo、ecpm_demo、privacy、terms、attributions。

**重复内容收敛（12 页）**：root /astro/ 是 /tool/astro/ 的完整克隆（内容 diff 仅路径差），两边各自 self-canonical 互抢关键词；且克隆站半截工程——hub 已 noindex 而 12 星座页 index,follow。按 10-30「地址统一：星座站=/tool/astro/」裁定，克隆 12 页 canonical 已收敛 → /tool/astro/*（页面继续可用、权重归一、入口零销毁）；astro/sitemap.xml 不再提交（文件保留防 GSC 手动提交报错）。

**llms 增补**：llms.txt 新增「接入指南与内容」段（5 条）+ GEO 段补 geo-subscribe；llms-full.txt 同步。

## 三、三条收录管道（运营方式）

### 管道一：sitemap → GSC / Bing（周级，人工）
1. GSC（Search Console）提交/更新 5 个 sitemap（分段 sitemap 的价值=每簇独立的收录报告，内容管线每簇可单独追踪）。
2. Bing Webmaster Tools 同步（Bing 也吃 IndexNow，双保险）。
3. 每次新增页面：先进对应 sitemap 分段 → 跑管道三 → GSC 手动"请求编入索引"重点页。

### 管道二：IndexNow → Bing/Yandex/Seznam（即时，已自动化）
```
node scripts/submit_search.js
```
- 脚本自动合并 5 个 sitemap 源去重推送（当前 73 URLs）；BAIDU_TOKEN 环境变量存在时同步推百度 API。
- **每次改版/新增页面后跑一次**；200 OK 即完成（本轮实测 73 URLs → 200）。
- ⚠ 脚本源已从 astro/sitemap.xml（root 克隆，已收敛）换为 tool/astro + en + guides + insights 五源。

### 管道三：llms.txt → AI 引擎（GEO，人工维护）
- AI 引擎（Perplexity/ChatGPT/豆包）引用靠 llms.txt 的可摘录性与可信度（信源三道门）。
- 新增内容页（指南/报告）必须同步进 llms.txt 对应段 + llms-full.txt；每期 insights 报告发布后更新 llms.txt 的报告链接与更新日期。
- 百度：无备案被动收录，不主动投（自然流量打法裁定：AI 引擎 > Google > 知乎）。

### 站外（既有体系，勿重建）
- 知乎 3 篇 + 目录提交包就绪（流量批产第一轮 cba96ec）；小红书限流约束下低优先。
- 每周喂输入节奏（平台调研轮裁定）：每周 1 篇 insights/指南 → 进分段 sitemap → 管道二推送 → llms 同步 → GSC 请求收录。

## 四、遗留与裁定项

1. **astro/sitemap.xml（root）**：已不再提交。若 GSC 里手动提交过它，建议删除该提交（文件保留中，防报错；最终可删）。
2. **/astro/ 克隆 12 页**：canonical 已收敛，若确认无直链流量，后续可 301 到 /tool/astro/（更彻底，需用户拍板——涉及已发出链接的兼容）。
3. **sdk-guide.html 的 noindex**：接入文档类页面 noindex 是否刻意？请内容审查轮确认；若是误标，恢复 index 后补回 sitemap。
4. **新内容管线**：每周 1 篇的选题池在「平台调研资产」（app-report/seo-check/竞品情报），勿重建资产、按周喂输入。
