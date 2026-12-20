# 搜索资源平台提交（Google / Bing / 百度）

更新时间：2026-10-21

## 0. 先看结论

| 平台 | 现在状态 | 还需要做什么 |
|---|---|---|
| IndexNow（Bing / Yandex / Seznam） | **已提交，HTTP 202 Accepted，43 个 URL** | 无需登录；以后有新内容重跑脚本 |
| Google | 未提交 | 必须登录 Google Search Console 验证站点、提交 sitemap |
| Bing Webmaster | 未登录提交 | 可用 Google 导入，或单独验证；IndexNow 已在工作 |
| 百度搜索资源平台 | 未提交 | 登录 `ziyuan.baidu.com` 验证站点、提交 sitemap；有 token 后可用 API |

两个 sitemap：

- `https://dellai.xyz/sitemap.xml`（30 个 URL）
- `https://dellai.xyz/astro/sitemap.xml`（13 个 URL）

IndexNow key 文件：

- `https://dellai.xyz/18cc7714426ceed049aff467f82db344.txt`

以后发新文章 / 新页面，在项目根目录执行：

```powershell
node scripts/submit_search.js
```

如果已经从百度搜索资源平台拿到 token：

```powershell
$env:BAIDU_TOKEN="你的token"
node scripts/submit_search.js
```

> Google 没有面向普通网页的公开“即时收录 API”（Indexing API 只适用于招聘 / 直播等特定页面）。Google 只能走 Search Console。

---

## 1. Google Search Console

入口：<https://search.google.com/search-console>

### 1.1 添加资源

推荐添加 **“域名”资源**：`dellai.xyz`。

- 域名资源会覆盖 `https://dellai.xyz`、`http://dellai.xyz`、`www.dellai.xyz` 等所有子域和协议。
- 需要一条 DNS TXT 记录。域名在 Cloudflare 的话：
  1. Cloudflare Dashboard → 选择 `dellai.xyz` → DNS → Records → Add record
  2. Type: `TXT`
  3. Name: `@`
  4. Content: Google 给出的 `google-site-verification=...`
  5. TTL: Auto
  6. 保存后回 Search Console 点“验证”

如果不想动 DNS，也可以选 **“网址前缀”**：`https://dellai.xyz/`，用 HTML 标记验证：

```html
<meta name="google-site-verification" content="Google 给你的字符串">
```

把这一行放到 `public/home.html` 的 `<head>` 里（以及 `public/astro/index.html`，如果 Google 抓取的是 `/astro/`）。改完后需要部署 / 等 Node 静态文件生效，再回 Search Console 验证。

### 1.2 提交 sitemap

左侧 **索引 → Sitemaps**，依次添加：

```text
sitemap.xml
astro/sitemap.xml
```

完整地址分别是：

```text
https://dellai.xyz/sitemap.xml
https://dellai.xyz/astro/sitemap.xml
```

提交后状态一般先显示“已提交 / 正在处理”，24–72 小时后看“已发现网址”和“已编入索引”。

### 1.3 请求收录重点页面

顶部 **网址检查**，逐个输入：

```text
https://dellai.xyz/free-tools.html
https://dellai.xyz/astro/
https://dellai.xyz/astro/aries.html
https://dellai.xyz/tool/astrology.html
```

点 **测试实际网址** → 通过后点 **请求编入索引**。每天不要超过几十条，先把目录页和 12 星座首页做掉。

### 1.4 看什么

- “网页”报告：已编入索引 / 已发现但尚未编入索引
- “体验”→ Core Web Vitals
- “增强功能”→ 检查 FAQ / ItemList 结构化数据是否被识别
- “链接”报告：看哪些页面开始拿到外链

---

## 2. Bing Webmaster Tools

入口：<https://www.bing.com/webmasters/>

### 最快路径：从 Google 导入

1. 登录 Bing Webmaster Tools
2. 选择 **Import from Google Search Console**
3. 授权 Google 账号
4. 选择 `dellai.xyz`
5. 导入完成后，左侧 **Sitemaps** 添加：

```text
https://dellai.xyz/sitemap.xml
https://dellai.xyz/astro/sitemap.xml
```

### 或者手动验证

添加站点 `https://dellai.xyz/`，可用：

- DNS TXT（推荐，和 Google 类似）
- 导入 GSC
- HTML meta：

```html
<meta name="msvalidate.01" content="Bing 给你的字符串">
```

### IndexNow

Bing 已经通过 IndexNow 收到 43 个 URL。Bing Webmaster 后台的 **IndexNow** 页面可以看到提交记录。以后跑：

```powershell
node scripts/submit_search.js
```

---

## 3. 百度搜索资源平台

入口：<https://ziyuan.baidu.com/>

### 3.1 添加网站

1. 登录后进入 **用户中心 → 站点管理 → 添加网站**
2. 填写 `https://dellai.xyz`
3. 选择验证方式：
   - **HTML 标记**：百度给一行
     ```html
     <meta name="baidu-site-verification" content="code-xxxxxxxx">
     ```
     放到 `public/home.html` 的 `<head>`。
   - **DNS**：在 Cloudflare 加一条 TXT / CNAME（按百度提示）
   - **文件验证**：下载百度给的文件，放到 `public/` 根目录
4. 回百度点“完成验证”

> 如果百度提示站点不合规 / 无法验证，先检查域名是否完成 **ICP 备案**、网站是否有明显空壳页。国内广告平台（百度联盟、穿山甲、优量汇）对备案和内容合规的要求比搜索收录更严。

### 3.2 提交 sitemap

**普通收录 → sitemap**，提交：

```text
https://dellai.xyz/sitemap.xml
https://dellai.xyz/astro/sitemap.xml
```

百度 sitemap 提交后不会立刻全部抓取，通常 1–7 天开始有“抓取成功 / 索引量”变化。

### 3.3 API 推送（可选，拿到 token 后）

百度 **普通收录 → API 提交** 页面会给一个 token。不要把它写进代码仓库，只放环境变量：

```powershell
$env:BAIDU_TOKEN="你的token"
node scripts/submit_search.js
```

脚本会读取两个 sitemap，向：

```text
http://data.zz.baidu.com/urls?site=dellai.xyz&token=***
```

推送 URL 列表。百度返回 JSON，重点看 `success`、`remain`、`not_same_site`。

### 3.4 抓取诊断

**普通收录 → 抓取诊断**，输入：

```text
https://dellai.xyz/free-tools.html
https://dellai.xyz/astro/
```

看百度蜘蛛是否能拿到 200、页面标题 / 正文是否正常。如果显示“抓取失败”，优先检查：

- Cloudflare 是否对百度蜘蛛触发挑战
- Node / Vercel 是否有地区限制
- `/astro/` 是否被正确路由到 Node 8080

---

## 4. 验证标签怎么加

如果用户在三个平台拿到了验证码，可以把三行一起加到 `public/home.html` 的 `<head>`：

```html
<meta name="google-site-verification" content="...">
<meta name="msvalidate.01" content="...">
<meta name="baidu-site-verification" content="code-...">
```

同时加到 `public/astro/index.html`（如果验证的是 `/astro/` 路径）。加完需要：

1. 确认 Node 静态页已更新（`https://dellai.xyz/home.html` 查看源代码能看到 meta）
2. 回平台点验证
3. 验证通过后再提交 sitemap

不要编造验证码；没有验证码时，只能由账号持有人登录后台操作。

---

## 5. 建议的执行顺序

1. **今天**：Google Search Console 加域名资源 + DNS 验证；提交两个 sitemap；对 `free-tools.html`、`/astro/` 请求收录。
2. **今天**：Bing Webmaster 从 GSC 导入；确认 IndexNow 记录。
3. **今天**：百度搜索资源平台加站点；能 DNS 验证就 DNS，不能就 HTML meta；提交两个 sitemap。
4. **明天开始**：每天发 1 篇星座内容，链到对应 `/astro/<sign>.html`；发完跑一次 `node scripts/submit_search.js`。
5. **第 3 天**：看 Google“已发现 / 已编入索引”、百度“索引量”、Bing“已编入索引”；没收录的页面用 URL 检查补提交。
6. **第 7 天**：看 `page_view → generate_success → share_success → product_click`，再决定是否加邮件 / Web Push 留存。

---

## 6. 当前不能替用户完成的部分

以下步骤必须登录账号，当前环境没有 Google / Bing / 百度的账号 Cookie 或验证码：

- Google Search Console 添加资源、DNS / HTML 验证
- Bing Webmaster 登录、导入 GSC
- 百度搜索资源平台登录、站点验证、token 获取

可以替用户完成的部分已经完成：

- 两个 sitemap 可公开访问
- IndexNow key 文件可公开访问
- IndexNow 已提交 43 个 URL，返回 202
- 提交脚本 `scripts/submit_search.js` 已写好
- 页面没有假的验证 meta，避免平台验证失败

---

## 4. 2026-11-28 执行追记

**百度搜索资源平台：已完成（验证 + 推送通道打通）**

- 站点已在此前验证通过：`https://dellai.xyz/` 与 `https://www.dellai.xyz/` 均在账号 Dellaleezheshi 的站点管理里可正常进入后台；首页 `<head>` 内已有两条 `baidu-site-verification` meta（`codeva-7cvQUCmL5D`、`codeva-9YGJoWbhI0`）。
- API 准入密钥：`Ldq1VsECF1K7VrRR`（已写入同目录 `baidu-push.env`，请自行粘贴进项目根 `.env` 的 `BAIDU_TOKEN=`）。
- 实弹推送结果：2026-11-28 分两批推送 10 条，接口均 200：
  - 首批 2 条 → `{"remain":8,"success":2}`
  - 次批 8 条 → `{"remain":0,"success":8}`
  - 当日配额已用尽（remain 0），配额按日重置。
- **sitemap 提交入口当前不可用**：普通收录 → sitemap 显示「今日提交上限 0 / 余额 0」，输入框与提交按钮 disabled。原因是站点未填「主体备案号」且未「关联主体」（站点属性页两项均为空/未关联）；按平台提示，填写备案号才能提高每日提交上限。域名无 ICP 备案时该入口无法开通 —— 与 11-05 的裁定一致（百度走 API 主动推送，不依赖 sitemap 通道）。
- 因此百度的"提交"用 API 推送完成：配额虽小（10 条/天），但已覆盖最高优先级页面；后续每天可反复调用同一 token 继续推剩余 URL。

**Google Search Console：本次无法执行（网络限制，非账号或权限问题）**

- `search.google.com`、`www.google.com`、`accounts.google.com` 在浏览器与沙箱内均为 `ERR_TIMED_OUT` / `curl: (28)`，本机网络无法直连 Google，因此无法登录 GSC、无法添加资源、无法提交 sitemap。
- 待网络可访问 Google 后按本文第 1 节执行即可；届时若用「网址前缀」方式验证，需在 `public/home.html` 的 `<head>` 加 `google-site-verification` meta 并部署。

---

## 5. 2026-12-20 执行追记（Google Search Console 已打通）

**资源已验证**：按第 1 节以「网域」资源 `dellai.xyz` 验证通过。apex 现有一条 TXT 记录 `google-site-verification=Eijoq…ME58`（Cloudflare 权威 NS 查询已确认）。此前卡点是本机网络到不了 Google，已解除。

**提交入口与 1.2 节写法不同**：网域资源没有默认主机名，「站点地图」输入框里预填的 `sitemap.xml` 只是占位文字，直接点提交会报 `Invalid sitemap address`，必须填完整 URL。

**一律提交 www 主机的地址**（apex 会 301 到 www，多一跳、`Couldn't fetch` 概率更高）。现行 5 个 sitemap 与 robots.txt 同口径：

```text
https://www.dellai.xyz/sitemap.xml
https://www.dellai.xyz/tool/astro/sitemap.xml
https://www.dellai.xyz/en/horoscope/sitemap.xml
https://www.dellai.xyz/sitemap-guides.xml
https://www.dellai.xyz/sitemap-insights.xml
```

合计 148 条、103 个不重复地址，全部指向 `https://www.dellai.xyz`，源站逐个访问全部 200。

**`Couldn't fetch` 的结论（当晚后续实测已修正本段）**：文件本身合法（XML 解析通过、无重复地址、lastmod 合规、官方 XSD 校验通过）。当时判断为「apex 301 + Cloudflare 不缓存致跨境回源超时」，**该判断已被推翻**：从 8 个境外节点和本机 30 次连续抓取全部完整且 0.4–1.0 秒，gzip/br/zstd/identity 四种编码下内容一致；URL Inspection 实时测试 Page fetch: Successful；Cloudflare 24h 安全事件无拦截。GSC 详情的真实报错是解析失败「Sitemap could not be read」（0 页），只针对 80 条的主 sitemap，4 个子地图同时段均 Success。去注释、移除后重新添加均无效，**根因未明**，处置见第 7 节（拆成索引 + 小分片）。Cloudflare Cache Rule 对解析失败不是对症解，暂不加。

**同日清理（`public/sitemap.xml`）**：移除 12 个已 301 的 `/astro/<星座>.html` 旧地址（规范地址 `/tool/astro/…` 保留）；首页条目由 `/home.html` 改为规范地址 `/`（其 canonical 指向 `/`）。主 sitemap 现为 80 条。`public/astro/sitemap.xml` 是未被 robots.txt 登记的旧文件，仍含旧地址，不影响抓取，待后续清理。

**请求编入索引**：每日额度约 10 条，优先各分区入口页，长尾页交给 sitemap：

```text
https://www.dellai.xyz/
https://www.dellai.xyz/free-tools.html
https://www.dellai.xyz/tool/astro/
https://www.dellai.xyz/en/horoscope/
https://www.dellai.xyz/guide/tarot/index.html
https://www.dellai.xyz/guide/ai-tool-monetization.html
https://www.dellai.xyz/ai-native-guide.html
https://www.dellai.xyz/toys/
https://www.dellai.xyz/insights/ai-answer-presence-2026-11.html
https://www.dellai.xyz/guide/ai-astrology.html
```

**未完成 / 未验证**：以 apex 地址提交的记录仍留在 GSC 列表里（无法删除，属正常）；`https://dellai.xyz/sitemap.xml` 当时仍显示 `Couldn't fetch`，需改用 www 地址重新提交后复查。「网页」「效果」报告要等几天才有数据。

---

## 6. 2026-12-20 Bing 侧核对与运营数据快照

**Bing 现状（已验证）**

- `BingSiteAuth.xml`（www 与 apex）与 IndexNow 密钥文件均 200。
- Bingbot 近 30 天来访：robots.txt 38 次、`/sitemap.xml` 16 次、两个子 sitemap 各 12 次，内容页只有 4–5 个（`ai_crawler_hit` 表）。它知道站点、定期读 sitemap，但几乎不进内容页——瓶颈是抓取优先级，不是可访问性。
- **`site:` 查询不能作为 Bing 收录依据**：用 curl 抓 bing.com 的 HTML 或 RSS，`site:dellai.xyz`、`site:www.dellai.xyz` 返回的全是无关结果；对照 `site:vercel.com` 同样返回无关结果，说明该通道不执行 site: 限定。收录量只能看 Bing Webmaster 后台或其 API。
- IndexNow 全量推送 103 个地址（2026-12-20，HTTP 200；首次请求因 Content-Type 写错返回 415，已重发并记入 `logs/submit_search.log`）。上一次全量是 11-05。

**Bing 还要做的（账号侧）**

1. Bing Webmaster 里确认站点是 `https://www.dellai.xyz/`（apex 自 12-12 起 301 到 www；若只登记了 apex，需补 www 并用同一个 BingSiteAuth.xml 验证）。
2. 用「Import from Google Search Console」导入，或在 Sitemaps 里提交第 5 节列的 5 个 www 地址。
3. 用 URL Submission 每天提交第 5 节的优先页面。
4. 如需程序化读取 Bing 数据，在 Bing Webmaster → Settings → API access 生成密钥，存入 `.env`（勿提交）。

**运营数据快照（近 30 天，`app_event` / `alerts` / `accounts` 等表）**

- 访问：164 个访问标识、312 次页面浏览；其中桌面版 Chrome 占 86%（本机各会话的自动化走查），手机 Safari 约 21 个；140 个访客只看一个页面。
- 漏斗：generate_start 1、generate_success 1、product_click 1、cta_click 1；带 utm 来源的访问只有自测的 chatgpt，没有任何外部渠道带来可追踪访问。
- 账号与收入：近 15 天无新注册；充值记录全部是内部/测试加款；广告竞价、胜出、转化三张表最新写入为 6–7 天前（`data_freshness` 告警）。
- LLM：`llm_down` 告警 168 条，30 天里 27 天出现（恢复后自动回执）；核对时未回执数为 0。
- 爬虫：PerplexityBot 12-19 首次来访 9 个地址；ClaudeBot 12-07~09 抓了 241 个地址；GPTBot 仅 2 次；`AI_CRAWLERS` 名单未含常规 Googlebot，Google 抓取无记录。
- 时间戳注意：本机时钟在 2026-12-20 20:30（北京时间）之前慢 12 小时 19 分，此前的数据库时间戳都要加回这个偏差才是真实时间。

---

## 7. 2026-12-20 根站点地图改用索引 + 分片（绕过 Google 读不出 sitemap.xml）

**现象**：`https://www.dellai.xyz/sitemap.xml`（80 条）在 GSC 始终「Couldn't fetch / Sitemap could not be read / 已发现 0 页」，移除后重新添加、去掉全部 XML 注释均无效；同一时段 4 个子地图均为 Success。已排除：内容（官方 XSD 校验通过、字节级 UTF-8 校验、地址纯 ASCII）、Cloudflare 拦截（24h 安全事件无记录、Bot Fight Mode 关闭）、robots、可达性（URL Inspection 实时测试 Page fetch: Successful）、传输（gzip/br/zstd/identity 四种编码、30 次连续抓取、8 国探测均完整）。**根因未明。**

**处理**：不再依赖 80 条的单文件，按体量拆成与成功子地图相当的小文件，robots.txt 改为登记索引与子地图。

| 文件 | 条数 | 内容 |
|---|---|---|
| `sitemap-index.xml` | 7 个子地图 | 索引，引用下列全部 |
| `sitemap-core.xml` | 19 | 平台页（首页到 app-report） |
| `sitemap-pages.xml` | 20 | 工具页、ai-tool-monetization、数据/合规/演示页、about/contact/help |
| `sitemap-toys.xml` | 6 | /toys/ |
| `sitemap-guides.xml` | 28 | 原有（含 ai-native-guide 与塔罗；不含 ai-tool-monetization） |
| `sitemap-insights.xml` | 4 | 原有 |
| `tool/astro/sitemap.xml`、`en/horoscope/sitemap.xml` | 13 + 13 | 原有 |

- 7 个子地图合计恰好覆盖原 103 个地址，无重复无遗漏（生成脚本自检，不一致即退出码 2）。
- 分片由 `scripts/build_sitemap_split.js` 从 `sitemap.xml` 按**行序位置**派生。新增页面：先加进 `sitemap.xml` 对应位置，再按分组范围调整脚本里的位置数组并重跑。
- `sitemap.xml` 原样保留：`scripts/baidu_push_core.js` 与 `scripts/check_indexation.js` 硬编码读它，且前者当时有其他会话的未提交改动。等那处提交后，可把这两个脚本的清单换成新分片，并考虑让 `/sitemap.xml` 直接成为索引。
- robots.txt 不再登记 `sitemap.xml`。
- GSC 操作：提交 `https://www.dellai.xyz/sitemap-index.xml`（展开为 7 个子地图并分别显示状态），或分别提交 3 个新分片；原来那条失败的 `sitemap.xml` 可移除。
- 若某个分片仍失败：问题落在那 20 条以内的某批地址上，继续对半拆即可定位。

---

## 8. 2026-12-20 运营侧配套改动（按当日复核的优化建议）

| 项 | 改动 | 生效条件 |
|---|---|---|
| LLM 备用通道 | `.env` 新增 `DASHSCOPE_API_KEY`（与 `VLM_API_KEY` 是同一个百炼密钥）。主通道 custom/星火 Xing4.1-Preview 熔断、限流或额度耗尽时，`llm.js` 自动回退到阿里百炼 `qwen-plus` | **重启** |
| 告警推送降噪 | `pushAlertWebhook` 加名单过滤：error 级必推；其余只推 `llm_down`、`fill_rate`、`fake_impression`、`openrtb_deadline`、`recharge_pending`；info 级不推（`test` 除外）。`ALERT_PUSH_KINDS` 可覆盖名单，填 `*` 为全推 | **重启** |
| Google 抓取记录 | `AI_CRAWLERS` 加入常规 `Googlebot`，`ai_crawler_hit` 开始记录 Google 抓了哪些页 | **重启** |
| 自测流量打标 | 无代码改动，机制早已存在：走查用的浏览器访问一次 `https://www.dellai.xyz/?internal=1`，之后该浏览器的上报全部记为 `traffic_class='internal'`（`?internal=0` 取消）。**以后在这台电脑上走查站点前先做这一步** | 立即 |
| 时间同步 | `w32time` 改为自动启动，时间服务器改为 `ntp.aliyun.com`、`ntp.tencent.com`、`time.asia.apple.com`；已同步，与外部时间差 1 秒内 | 已生效 |
| Bing | IndexNow 全量推送 103 个地址（见第 6 节） | 已生效 |

**验证记录**：百炼后备通道实测 `qwen-plus` 返回 200（921 ms，带与主通道相同的 `LLM_EXTRA_BODY_JSON`）；告警过滤用真实函数源码跑了 10 种情形，全部符合预期；`POST /api/admin/alert-test` 返回 `webhook_configured:true`（飞书机器人已配置）。

**未验证**：重启后的实际效果（双通道回退、Googlebot 记录、告警降噪）；飞书是否真的收到测试消息；知乎回答的外链是否存活（未登录抓取全部 403）。

**后台配置的局限**：`PUT /api/admin/llm/config` 一次只给「当前主供应商」注入密钥，切换供应商时会撤销其他家的运行时密钥，所以不能用它单独加后备；后备密钥只能走 `.env` 并重启。

