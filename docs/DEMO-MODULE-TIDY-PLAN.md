# 演示模块整理方案（演示 × SEO 页）

> 2026-10-19 · 状态：阶段一、阶段二均已执行（二轮记录见 §六）。
> 关联本轮三件事：旧词全站统一 / 交付引擎归位「报表」/ SEO 样板页 —— 执行记录见 §三。

## 一、演示模块现状（10 页）

| # | 文件 | 页面标题 | 定位 | 导航入口（Demo 组） |
|---|------|----------|------|----------------------|
| 1 | ai-app-demo.html | App 变现实景 · AI 写作助手 & 家庭作业本 | 平台实景总览（价值链 + 两个真实 App 的实景体验） | 平台实景 · 价值链（组 home） |
| 2 | advertiser-demo.html | 广告主演示 · eCPM′ 竞价 + S2S 结算 + 实时效果 | 广告主侧演示 | 广告主演示平台 |
| 3 | media-demo.html | 开发者演示 · 16 种广告形态（含 5 种 AI 原生）· eCPM′ 排序 · 收益可视化 | 开发者侧形态总演示 | 开发者演示平台 |
| 4 | reward-demo.html | 激励广告变现演示 · 看完广告得积分 → 换大模型使用额度 | 激励视频单形态深演示（积分闭环） | 激励广告 · 积分闭环 |
| 5 | index.html | Prebid.js 端到端竞价演示 · AppLink 作为 Bidder 接入 | 浏览器端 Header Bidding 实跑 | Prebid.js 端到端竞价（本轮补挂） |
| 6 | ecpm_demo.html | 广告库存位 · eCPM′ 价值竞价演示（广告品类版） | 排序算法可解释演示 | eCPM′ 价值竞价演示（本轮改名） |
| 7 | ai-native-demo.html | AI 应用原生广告位 · 预览 | AI 原生位渲染预览 | AI 原生广告演示台 |
| 8 | demo-console.html | 演示控制台 · 广告主 × 开发者 全链路实跑 | 双角色全链路回归台 | 回归控制台（深一层） |
| 9 | family-homework.html | 家庭作业本 · 班级群作业自动变家庭日历（MCP × 钉钉） | 演示中的用户角色（一个普通人做的 App，既是广告主也是开发者） | 家庭作业本 · 用户视角 |
| 10 | rewarded-video.html | 激励视频广告（Rewarded Video）· 开发者变现高价值形态 | SEO 形态页（样张，批量后共 5 页） | —（SEO 页不进导航，走 sitemap + 形态互链） |

> SEO 形态页（不进导航）共 5 个：rewarded-video / interstitial-ad / native-ad / app-open-ad / ai-native-ad——独立 title/description/canonical/OG + FAQPage JSON-LD + sitemap 登记 + 与演示页双向互链。

## 二、发现的问题与处置

| # | 问题 | 状态 |
|---|------|------|
| 1 | index.html（Prebid 实跑）全站无导航入口——孤儿页记录早已写明应挂 Demo 组，实际漏挂 | ✅ 本轮已补进 Demo 组 |
| 2 | 标签三套叫法：nav「媒体演示平台」/ 页脚「平台演示」/ 首页「形态演示」 | ✅ 先统一为「媒体演示平台」；二轮随用户口径改为「开发者演示平台」（nav / 页脚 / 首页 / 页内链 / index 页注 / SEO 页引用），短称「开发者演示」 |
| 3 | eCPM' 与 eCPM′ 两套写法（演示页标题、正文、工具页） | ✅ 本轮全站统一为 eCPM′（10 文件、85 处） |
| 4 | 演示页彼此互链零散，没有「还有哪些演示」的统一入口条 | ✅ 已建成 demo-map.js「演示地图」胶囊条，挂 9 个演示页（见 §六-1） |
| 5 | SEO 形态页与演示页未建立双向链接（目前仅 reward-demo → rewarded-video 一条回链） | ✅ 已完成：media-demo 形态卡加「独立说明页 →」+ 各 SEO 页相关形态互链行 + 演示回链 |
| 6 | 双页脚：product-spec.html / compliance.html 手写页脚与 footer.js 重复渲染成两条 | ✅ 本轮已修（各收敛为一条） |
| 7 | 演示页正文「媒体」作为角色名词大量出现 | ✅ 入口名已统一「开发者入驻」；正文名词保留（与后台「媒体收益」口径一致） |

## 三、本轮执行记录

1. **旧词全站统一**：`自助开户 / 自助入驻 / 自助注册` 家族 → 「广告主开户 / 开发者入驻」；register.html 页名从「自助注册」改为「开户与入驻」（title / H1 / AUTH_TITLE / 子文案）。覆盖：footer.js、login、register、docs、pricing、product-spec、publisher、media-demo、competitor-benchmark、nav.js 注释。
   留存的「自助」均为非入口语义：DSP「自助注册」（协议开放接入的专业概念，5 处）、login 页「自助邮件找回」（功能描述）、nav.js 历史注释（2 处）。
2. **交付引擎 → 「报表 Reports」**（选项 B）：sitemap.js 落位为「分维度报表 → 计划明细 → 交付引擎 → 竞价监控 → 竞品对标」，PENDING 清空留档；归因域注释同步改写。
3. **联系邮箱 14363238@qq.com**：footer.js 全站页脚（接入组同步改名）、首页页脚合规行、首页留资表单脚注、SEO 样张 CTA。
4. **SEO 样张** rewarded-video.html：独立 title/description/canonical/OG + FAQPage JSON-LD + 三步接入 + 双演示入口 + 开发者入驻 CTA；已登记 sitemap.xml；reward-demo 顶部已加回链。
5. **eCPM′ 全站统一** + index 补挂 + 双页脚修复（见 §二 表）。

## 四、阶段二提案（待拍板）

1. **演示地图横条**（P1）：10 个演示页在导航下插一条统一胶囊条（复用 design.css 的 `.toc` 样式）：
   `平台实景 · 广告主演示 · 媒体演示 · 激励闭环 · eCPM′ · AI 原生 · 回归控制台 · Prebid`
   —— 不加的话，从搜索/外链进入任一演示页的访客看不到还有另外 9 个演示。✅ 已执行（二轮，落地为 demo-map.js 独立组件，形态见 §六-1）。
2. **SEO 形态页批量**（P1，样张已就绪）：每页一个形态，独立 title/meta/canonical/FAQ JSON-LD + 对应实况演示入口；media-demo 的形态卡加「独立说明页」链接，形成双向链。

   | 形态 | URL（建议） | 状态 |
   |------|-------------|------|
   | 激励视频 | /rewarded-video.html | ✅ 样张已建 |
   | 插屏 | /interstitial-ad.html | ✅ 已建（二轮批量） |
   | 原生 | /native-ad.html | ✅ 已建（二轮批量） |
   | 开屏 | /app-open-ad.html | ✅ 已建（二轮批量） |
   | AI 原生位 | /ai-native-ad.html | ✅ 已建（二轮批量） |

3. **（可选）标签微调**：family-homework 经用户澄清为「演示中的用户角色」（既是广告主也是开发者，服务演示叙事，不是"示例 App"）——落定为「家庭作业本 · 用户视角」；其余标签不动。

## 五、未动项（说明）

- 服务端 / 内部 JS（server.js、ecpm_engine.js、delivery_engine.js 等）注释里的 eCPM' 未动（非对外文案；server.js 按约定不碰）。
- docs/*.md 历史记录中的旧词未动（历史留档，改了反而失真）。
- 归因域保持纯父页（0 三级）——2026-10-19 用户再确认「状态是服务于内容的」，0 三级定案，不再补。

## 六、二轮执行记录（2026-10-19 下午）

1. **演示地图（demo-map.js）**：独立组件、自含内联样式；挂 `#applink-nav`（无则 `#ctop`）之后，当前页按 pathname 高亮实心胶囊。路线：① 平台实景（总览）→ ② 广告主演示平台 → ③ 开发者演示平台 → ④ 家庭作业本 · 用户视角；专项 ghost 胶囊：激励闭环 / eCPM′ 排序 / AI 原生位 / Prebid 端到端 / 回归控制台。已挂 9 个演示页（ai-app-demo、advertiser-demo、media-demo、reward-demo、index、ecpm_demo、ai-native-demo、demo-console、family-homework）；SEO 形态页不挂。family-homework 借机补齐 `#applink-nav` + sitemap.js/nav.js/demo-map.js（原为导航死胡同）。
2. **SEO 形态页批量**：interstitial-ad / native-ad / app-open-ad / ai-native-ad 按样张规范建成（独立 title/description/canonical/OG + FAQPage JSON-LD + 三步接入 + 双演示入口 + 入驻 CTA + 相关形态互链）；media-demo 形态卡加「独立说明页 →」（9 张卡）；sitemap.xml 登记 4 条新 URL（累计 22 条）。
3. **GEO 机读文件**：`llms.txt` + `pricing.md`（给 AI 助手与生成式搜索的结构化摘要；口径与页面一致，含联系邮箱）。
4. **命名成对收口**：「媒体演示平台」→「开发者演示平台」全站成对（nav / footer / home / index / adv-media / advertiser-demo / media-demo / rewarded-video / ai-app-demo / llms.txt）；「家庭作业本 · 用户视角」词序统一（demo-map / llms.txt / ai-native-ad）；首页 tagline 成对改「广告主增长 · 开发者变现 · 实时竞价引擎」（footer.js / home.html）。
5. **引号治理**：5 个 SEO 页可见文本直引号清零（全角 “ ”）、JSON-LD 全部可解析；复查脚本 verify_q2.js 通过（visible-quotes=0 × 5）。
6. **待用户复核**：register 页名「开户与入驻」、SEO URL 命名、「涂鸦文案」指代。

## 七、三轮执行记录（2026-10-19 晚 · 注册改名 + SEO URL 定案 + 演示中心）

1. **register 页名定案「注册」**（用户拍板：register=注册，跟竞品一样）：入口层全站统一改「注册」——register.html（title/H1/AUTH_TITLE/选项卡「广告主注册 / 开发者注册」/按钮/成功与失败文案）、login.html、nav.js（入口项 + 锁定弹窗「注册开发者账号 / 注册广告主账号」）、footer.js（接入组链接 + 页脚注「注册与合作咨询均可直接来邮」）、home.html（hero CTA / STEP / CTA 行）、index.html、pricing / docs / ad_units / integrity / pub-review / pub-account / publisher_report / adv-account / campaigns / publisher / product-spec / demo-console / console_top.js / sitemap.js 相关入口、5 个 SEO 形态页 CTA、media-demo（⓪ 接入与注册 / ① 开发者注册 / 「统一登录 / 注册页」）、ai-app-demo、advertiser-demo、competitor-benchmark、tool/ecpm-score（申请开户→免费注册）、onboarding.js、console/compliance 提示语。**保留**：流程内行业表述（销售导向开户 / 开户审核 / 开户行 / 「5 分钟开户」对照行 / 行业经验警示段）与 developer-test-report.md 历史留档（§五 原则）。
2. **SEO URL 定案：保留现有 slug**（rewarded-video / interstitial-ad / native-ad / app-open-ad / ai-native-ad）——关键词精确、族内一致、sitemap 与内链已登记（无需重定向），不改动。
3. **演示中心新页 `/demo.html`**：全部演示的总入口——推荐路线四站（① 平台实景 · 价值链 → ② 广告主演示平台 → ③ 开发者演示平台 → ④ 家庭作业本 · 用户视角，约 15 分钟）+ 专项演示五卡（eCPM′ 价值竞价 / 激励积分闭环 / AI 原生位 / Prebid 端到端 / 全链路回归控制台）；已登记 sitemap.xml（23 条）、llms.txt、footer.js 产品组、nav Demo 组 home。
4. **演示地图重排（demo-map.js）**：新增首胶囊「演示中心」；① 改名「平台实景 · 价值链」（消与「演示中心」命名冲突；ai-app-demo 的 title/H1 同步为「平台实景 · …」）；sep 后新增「专项」分组标签；提示语「先总览，再按角色，最后用户视角」。三处同步规则持续有效：nav.js Demo 组清单 / demo-map.js PILLS / demo.html 卡片。
5. **入口互链**：ai-app-demo「再往下看一层」、advertiser-demo sub、media-demo 底部、home 直播演示 note、index note 均加演示中心指向，并标注所在推荐路线第 N 站。
6. **验证**：sitemap.xml 23 条（XML 解析通过）；demo.html / register / login / home 可见文本直引号 = 0；6 个 JS（nav / footer / demo-map / sitemap / console_top / onboarding）语法检查通过；浏览器实测 demo.html、register、ai-app-demo、family-homework（演示地图当前页高亮正确），home / login / publisher / media-demo 等以页内 fetch 逐项内容断言；关键 URL 全部 200。
7. **并行改动记录**：19:36–19:50 检测到非本轮的并行写入——family-homework（19:36）、competitor-benchmark / adv-report / delivery-engine / sitemap.js（19:49–19:50）。其中 competitor-benchmark 被重写为控制台版（title「竞品对标 · 报表 · AppLink」），新版不再含「开户/入驻」字样：本轮改名在该文件上已无适用对象（无需操作）；若需保留其旧版面向访客的注册 CTA 空白态，请先与并行工作线核对。

---

## 八、五轮调整（2026-10-19 晚 · 导航瘦身 + 一级组合并 + 命名与专项入口）

1. **Demo 组下拉只列 ①②③**（用户反馈：回归控制台等专项「既然在演示里有链接，一级目录的下级菜单不需要展现」；并追加「一级菜单里只保留 123，4 跟其他类别不一样」）。Demo 组标题本身即 `/demo.html` 链接（nav.js 对带 `home` 的组渲染 `<a class="glabel">`），下拉 3 项：① 平台实景 · 价值链 / ② 广告主演示平台 / ③ 开发者演示平台。④ 家庭作业本（用户视角）与专项演示保留两处入口：演示地图（demo-map.js PILLS）与演示中心页（demo.html 卡片）。同步口径——一级菜单 = ①②③；演示地图与演示中心 = ①～④ + 专项（两处同步）。
2. **一级目录合并 Docs + Trust → 「Docs · 文档与参考」**（用户提问「产品、免费工具、文档、合规……是否需要合并」）。合并后一级目录 6 组：广告主投放 / 开发者变现 / 产品 / 免费工具 / 文档与参考（接入文档、SDK、DSP、竞品分析、合规与测试说明）/ 演示与示例。产品与免费工具保持独立：前者是商务入口（定价 / 说明书），后者是免注册获客工具，均不与文档混放。
3. **全站链接体检（10 个演示页，静态 + 动态渲染链接）**：全部目标 200。`/register.html#publisher` 为页面 JS 处理 hash（切换「开发者注册」选项卡），非死链；`/ads.txt`、`/app-ads.txt`、`/sellers.json`、`/health` 为 server.js 动态路由（真实服务器 200）。用户所述「专项死链」已定位为演示地图里的「｜专项」分组标签（灰色、不可点，视觉上像死链），并非 404；已改为可点击的「专项演示 →」，指向 `/demo.html#special`（演示中心的专项索引）。
4. **演示地图注释同步**：demo-map.js 顶部维护说明改为「一级菜单只列 ①②③ / 演示地图与演示中心两处同步 ①～④ + 专项」。
5. **创意模块命名回正：AI Creative Studio（二级）+ 素材库 / 创意自动化（三级）**（用户反馈：「创意工作坊」有歧义；竞品都用 AI Creative Studio 而不是 AI Studio；中文译成素材库更好理解，但担心二级、三级重名）。落地：sitemap.js 的二级域标签由「创意工坊 AI Studio」改为「AI Creative Studio」，三级仍为「素材库 / 创意自动化」——产品名在上、功能名在下，两级不重名。竞品口径：AppLovin 把 creative 单列为一级能力；Mintegral 的创意线是 Mindworks / Playturbo；Google Ads 的素材入口叫 Asset library（素材库）。共同点都是产品名在上、功能名在下。同步清理：adv-media 页头、首页 #growth 步骤 02、native-ad FAQ / JSON-LD、product-spec 对比表与 Q3 更新、demo-console 素材库标题均不再出现「创意工坊 / 创意工作坊」；竞品 Mindworks「创意工坊」为对方产品名，保留。
6. **demo-console「三级目录」核查**：线上与本地差异仅为 Cloudflare 脚本；demo-map 在 demo-console / ai-app-demo / demo.html 上同源同样式（同一份 demo-map.js、同一套 `.dm-*` 规则），未发现格式差异。用户所指「格式不一样」待确认：若指页面内的 5 个页签（① 广告主链路…⑤ 真实账户与账务）与演示地图的胶囊样式 / 编号重复，或指该页应改用后台的 ctop + dirnav，再按确认口径统一。
