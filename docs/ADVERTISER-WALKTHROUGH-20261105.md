# 广告主链路真实账户走查 × AppLovin 逐页对标（2026-11-05）

> 走查人：AI 会话。账户=**真实广告主** 14363238@qq.com（id=16，ADV「星座」，producing_mode=1，余额 ¥3,688.62，14 条计划 / 99 支素材，全部真实数据非演示）。
> 方式：令牌铸发（ACCOUNT_SECRET，等价登录态）+ 浏览器逐页 GUI 走查（1440×900，DOM+截图双验证），服务为本机 8080 源站。
> 前版：docs/ADVERTISER-WALKTHROUGH-20261030.md（闭环验证+9 修复）；对标基线：docs/applovin_gap_analysis_2026-11-04.md（功能面判定"已可对标"）。
> **本轮定位不同于 11-04 功能对标：逐页面 UI/UX 与数据呈现层对标 AppLovin（Axon Ads Manager），找"页面级"优化空间。**

---

## 结论先行

- 功能面 11-04 已判定"可对标"，本轮**确认页面层无主链路断点**：20 个广告主页全部可用、真实数据渲染正常、诚实口径（演示标注/样本不足不下结论）一以贯之。
- 但本轮抓到 **1 个 P0 越权**（反作弊平台数据对广告主全裸）、**2 个 P1 功能不可用**（API 密钥 tab 空白、付费汇总裸报错）、**1 个 P1 口径污染**（概览累计数含沙箱/测试数据）。
- 对标 AppLovin 的最大页面级差距**不是功能而是呈现**：①列表行内无投放指标 ②全站无时序趋势图 ③素材无缩略图。三者都是"数据已在库、只差 UI"的低成本高感知项。
- 差异化优势（AppLovin 结构性没有、勿动）：AI 六形态、竞价全景透视、交付引擎公式公开、AI 洞察证据链、落地页健康分、dry-run 预算台、Agent 代建计划、无门槛小额充值。

---

## 一、P0：反作弊平台数据对广告主越权暴露（安全）

**现象**：以广告主令牌请求成功：
- `GET /api/anticheat/events` → **全平台**拦截事件流 4,690 条（含任意媒体的 device_id / IP / publisher / campaign_id），支持按 ip/device_id 任意检索；
- `GET /api/anticheat/config` → 反作弊**阈值配置全文**（clickMinGapMs=500、ipReqsMax1m=120、deviceReqsMax1m=30、autoBlacklistThreshold=5…）；
- `GET /api/anticheat/stats`、`GET /api/anticheat/blacklist` 同类。
- 匿名请求被 401 挡住（全局闸），但**任意登录广告主/媒体均 200**。

**根因**：`routes_engine_ops.js:34-46,61-63` 四个 GET 无 `security.requireAuth('admin')`（同文件 PUT/DELETE blacklist、PUT config 都有）。页面 anti-fraud.html 自己标注"（anticheat：事件/黑名单/阈值配置，admin 授权）"，API 层没兑现。

**危害**：①阈值配置=给作弊者校准攻击参数的说明书；②跨租户设备/IP 数据=隐私泄露。AppLovin 此类数据不面向广告主开放。

**修复建议**：四处 GET 补 `requireAuth('admin')`；anti-fraud.html 广告主视图降级为"本账户相关事件"（按 campaign 归属过滤）+静态口径示例（页面本来就有该形态）。

## 二、P1：功能性缺陷（2 项）

**1. adv-account.html「API 密钥」tab 整页空白**——pill 高亮、面板 `display:block`，但其父容器仍 `display:none`（`getBoundingClientRect()`=0×0），页面其余区块全部被 tab 切换隐藏 → 广告主永远看不到也换不了 API Key（库里有 ak_*，接口正常）。Billing/团队等其它 tab 直达 hash 正常，仅此 tab 的容器漏接。AppLovin 账户中心有完整 API Key 管理；dellai openapi.yaml（G5）都已上线，入口却是坏的——**把 G5 的价值锁在门里**。

**2. growth-cohort.html「付费汇总」卡渲染裸错误**：红色文本 `advertiser required` 直接上页面（已登录广告主）。该卡片接口的鉴权/错误处理缺失——要么接口放行广告主、要么前端按"暂无数据（原因）"渲染。同页 cohort 表/再营销受众池/口径说明都正常。

## 三、P1：数据口径（1 项，10-30 遗留缺口 D 仍未修）

**概览累计口径被沙箱/测试数据污染**：growth-overview「我的概览」显示 曝光 142 / 点击 55 / 转化 52（隐含 CTR≈39%、CVR≈94%），与实时数据台（近 7 天：曝光 133/点击 4/转化 3）和分维度报表（近 7 天：点击 1）严重互相矛盾。来源即 10-30 记录的"statement/performance 混沙箱曝光"缺口 + 真实账户列表仍挂着测试计划 **#181 R1TEST-ascii-sandbox-del**（含 sandbox 计划 #122/123 advwalk-*）。广告主第一眼看到 CVR 94% 会直接失去对平台数据的信任。**建议**：overview/statement 默认 `is_test=0` 且排除 sandbox 单元，测试行加"测试"徽标可筛选。

## 四、逐页对标表（20 页）

图例：✅=可对标/超对标 ⚠️=有差距（括号=优化动作）。

| # | 页面 | 现状（实测） | AppLovin 对应 | 优化空间 |
|---|---|---|---|---|
| 1 | campaigns.html 计划列表+建计划 | AI 代建入口、开投清单、20+ 字段长表单、列表 9 个行内操作按钮 | Axon 广告系列列表+分步建厂（objective→budget→creative→review） | ⚠️ 列表行内无投放指标（加 今日花费/曝光/CTR/转化迷你列）；9 按钮→主操作+kebab；长表单进阶项折叠分组 |
| 2 | adv-media.html 素材库 | 99 支、单素材数据、AI 文案优化建议、7 筛选维 | Creative sets 网格（缩略图+每素材花费/安装） | ⚠️ 卡片无缩略图（视频首帧/HTML 快照）；徽标"进价"→"进阶"（错字） |
| 3 | creative-auto.html 创意自动化 | 能力自检（文案/图/视频/ffmpeg✅）、主路径清晰 | Creative Studio | ✅ 对标+透明 |
| 4 | creative-batch.html 批量生产 | 5 步流水线、版式配额、内容角度×心理钩子矩阵 | 无对应 | ✅ 超对标 |
| 5 | adv-attribution.html 归因 | 双路径分叉+4 步向导+健康度（真实 not_configured） | MMP 接入一屏 | ✅ 对标更清楚 |
| 6 | adv-report.html 分维度报表 | 11 维交叉、CSV、频次分布、疲劳标注 | 维度报表+保存报表+定时邮件+日期对比+图表 | ⚠️ 缺日期对比/保存报表/订阅邮件/图表视图 |
| 7 | campaign-report.html 计划明细 | 学习期徽标+出价透视公式 | 列表即有 delivery 指标 | ✅（学习期透明度超对标） |
| 8 | bid-monitor.html 竞价监控 | 诚实标注"模拟探测" | 无对应（黑盒） | ✅ 差异化；进阶=把 bid_bid_log 真实竞拍全景做成"我的计划输赢回放" |
| 9 | competitor-benchmark.html 竞品对标 | 账户 vs 平台基准（真实聚合） | 无对应 | ⚠️ 平台基准 CVR 显示 190%（>100% 不可能）→基准指标加最小样本门；"低于 60.5%"措辞改"比大盘低 60.5%" |
| 10 | growth-overview.html 我的概览 | Agent 晨报+一句话结论+9 工具入口（含 API 来源） | 首页 dashboard | ⚠️ 累计口径被污染（见三）；入口卡直接印 API 路径，主流广告主无感——收进"开发者"折叠 |
| 11 | advertiser-dashboard.html 实时数据台 | KPI 卡+分形态对比+多触点归因速览 | 图表优先（趋势线+日期对比） | ⚠️ **全页 0 图表**——加 7/30 天花费/曝光/转化趋势线是单点最高感知优化；CTR 3.008%→3.01% 格式收敛 |
| 12 | growth-insights.html AI 洞察 | 结论+建议+证据+试运行执行 | 无对应（AXON 黑盒） | ✅ 超对标；⚠️ 环比全 +100%（0→2 噪声）应吃同一样本门槛，与"样本不足不下结论"纪律对齐 |
| 13 | delivery-engine.html 交付引擎 | eCPM' 公式全公开+影子标注+沙箱试算 | 无对应 | ✅ 超对标 |
| 14 | growth-workbench.html 目标工作台 | dry_run 默认+跳过原因+审计回执+auto-bid 分层 | 自动化黑盒 | ✅ 超对标 |
| 15 | creative-experiments.html 创意实验 | 判胜出/暂停尾部预演/繁殖+ICE 假设库 | 内置 A/B（配置级） | ✅ 对标 |
| 16 | growth-cohort.html LTV/留存 | cohort 表+口径解释+受众池 | 留存报表 | ⚠️ 付费汇总裸报错（见二-2） |
| 17 | growth-correlation.html 深度→转化 | 空态规范（门槛+口径） | 无对应 | ✅ |
| 18 | growth-geo.html 落地页健康 | 巡检+评分+质量度因子联动 | 无对应 | ✅ 超对标；⚠️ 127.0.0.1 回环 landing_url 应标"无效 URL"而非"未体检" |
| 19 | adv-account.html 账号与服务 | 11 区、充值半自动（≤¥10 自动入账）、流水/开票 | 账户中心 | ⚠️ API 密钥 tab 空白（见二-1）；线下转账文案把运营邮箱写死成 14363238@qq.com（=该广告主登录邮箱，:379/:464）；EVALREPLAY01 等测试凭证混在真实充值流水 |
| 20 | dispute/csm/anti-fraud/ai-usage/checklist | 申诉 48h SLA+HMAC 举证；CSM 诚实标注示例；反作弊实时面板（越权，见一）；AI 配额页规范；开投清单三步进度 | 分散在 AM 人工服务 | ✅ 结构对标；⚠️ 反作弊越权必须收口；开投清单素材卡预览黑块（同 #2 缩略图） |

## 五、AppLovin 视角的"低成本高感知"优化清单（按 ROI 排序）

1. **列表行内投放指标**（campaigns.html 每行加 今日花费/曝光/CTR/转化）——数据在 bid_win_log/overview 接口现成，AppLovin 广告主最依赖的"一屏看盘"习惯。
2. **实时数据台加趋势图**（7/30 天 花费·曝光·点击·转化 折线，SVG 即可）——当前全站无时序图，是页面层与 AppLovin 最大视觉差距。
3. **素材缩略图**（视频首帧/HTML 渲染快照）——素材库与开投清单两处复用，creative-first 体验的门面。
4. **报表日期对比 + 保存报表**——AppLovin 报表基本盘。
5. **基准/环比样本门槛**——修 CVR 190% 与 +100% 噪声，保住"数据可信"卖点（透明是差异化，脏基准反噬）。
6. **测试数据隔离收口**——概览口径 + R1TEST 计划清理 + 充值流水测试凭证标注。

## 六、走查方法与环境备注（可复现）

- 服务恢复：机器 01:50 重启致 8080 掉线、dellai8080svc 看门狗 02:00:11 自愈（PID 20448，health 200）。
- 登录态：`NODE_ENV=production ACCOUNT_SECRET=<.env>` 下 `security.issueToken()` 铸真实账户令牌（等价登录，未动账户数据），浏览器注入 `applink_admin` 会话后全程 GUI 操作。
- 反作弊越权用 curl 复验（匿名 401 / 广告主 200 对照），非仅页面观察。
- 截图证据：`C:\Users\Administrator\.zcode\cli\artifacts\sess_c122eaec-…\`（每页 1-3 张，本文结论均有一致 DOM+截图双证据）。
- 遗留观察（不阻塞）：adv-account 页 pill 在自动化点击下超时（疑似 sticky 头遮挡判定），真人点击待复验 1 次。

---

## 七、修复记录（同日第二轮，用户拍板"修掉以上问题"后执行）

| 问题 | 修复 | 验证 | Commit |
|---|---|---|---|
| P0 anticheat 越权 | `routes_engine_ops.js` 四个 GET 补 `requireAuth('admin')` | 广告主 401×4 / admin 200×4 / 匿名 401 | 7aad4e7 |
| P0 配套 | `anti-fraud.html` 非 admin 整面板降级为指引（认 Auth.api 抛错的文案，因 401/403 是抛错不是 Response） | 广告主打开该页显示"平台运营专属"卡片，黄条消失 | 7aad4e7 |
| P1 付费汇总裸报错 | 根因=`req.account.scope`（令牌 payload 属性是 `s`）恒 undefined → 一律 400；`routes_ltv.js`×2 + `routes_creative_auto.js` 改 `s\|\|scope` | revenue-summary 返回诚实 NO_REVENUE_EVENTS+回传指引 | f483b89 |
| P1 概览口径污染 | **真因比走查判断更深**：me/settlement 聚合的 JOIN 扇出乘法（bid_win_log 百行×conv 子查询一行 → SUM 被胜出行数放大，1点击×44胜出=44点击）+ 无 is_test 过滤。改为双子查询各自聚到计划粒度再 JOIN + 子查询内 is_test=0 + 排除 deleted | me.stats 点击4/转化4 与账本精确一致（修复前 56/96，CVR≈94%）；概览行"计划数10/曝光142/点击4/转化4" | f0a5ff0 |
| P1 API密钥 tab 空白 | 根因=billing 面板**漏两个 `</div>`**（内容层+面板层），把 ③~⑦ 全吞进去；补闭合 + `domainnav.js` activate() 保祖先 panel 链（防御同款嵌套） | #sec-keys 直达/点击均显示密钥+重新生成按钮；billing tab=billing+结算+通知；默认=账户信息+常显三节 | 91fb6a3 |
| 环比 +100% 噪声 | `insights.js rules()` 基线门控（上期≤0→null，前端已有 null 不画箭头）+ ctr/cvr 2 位精度 | insights KPI 无箭头，CTR 1.48% | f0a5ff0 |
| 运营邮箱硬编码 | adv-account 两处 14363238@qq.com（=该广告主登录邮箱）改为 CSM/争议申诉入口 | billing 页新文案+链接渲染 | 91fb6a3 |
| R1TEST #181 | 核库发现**已被归档**（deleted=1，并行会话或既有操作），deleted 过滤后列表/概览均不再出现 | campaigns 列表 10 行无 R1TEST | — |

**延期项**：竞品对标 CVR 190% 基线门控（competitor-benchmark.html 有并行会话在制品，按文件域分工避让）；素材缩略图/趋势图/列表行内指标=功能建设项（报告第五节）。
**修复后回归**：campaigns 表单+列表正常、billing/keys/默认三种 tab 组合全验、cohort 卡诚实渲染、反作弊降级、洞察无箭头、服务 health 200。

---

## 八、功能建设落地（同日第三轮："延期项"三件全部实现）

报告第五节"低成本高感知"清单的前三项当日落地并验证：

| 项 | 实现 | 验证 | Commit |
|---|---|---|---|
| **趋势图**（全站 0 时序图→有） | `/api/advertiser/trend`（逐日序列，与概览同口径 is_test=0，缺数日补零，双子查询防扇出）+ dashboard 内联 SVG 三线图（曝光面积/点击/转化）+图例+诚实空态，零依赖；⚠mysql2 把 DATE() 返回本地零点 Date，键须本地时区格式化否则合并全空（实测踩坑） | 11-04 峰值 135 曝光曲线正确渲染 | 1b84526 |
| **列表行内指标** | `/api/advertiser/campaign-metrics`（7 日/计划，双子查询防扇出）+ campaigns.html 照 decorateLearning 模式异步装饰「剩余预算」格："7日: ¥0.20 · 17曝光 · CTR 2.27%"，无量诚实显示"暂无投放"；5 分钟缓存 | 10/10 行装饰正确 | dca39b2 |
| **素材缩略图** | `creative-thumb.js`（新共享模块）：渐进增强——html(c) 出占位字符串（保持 adv-media 回归脚本的 Node 抽源语义），enhance() IntersectionObserver 可见时挂载视频首帧（`<video #t=0.5>`，失败回落🎬）与 HTML 沙箱快照（`sandbox=allow-scripts srcdoc`，与抽屉同款）；前 8 个立即挂载兜底（⚠IAB 后台标签渲染帧挂起→IO 永不触发，实测踩坑）。素材库 90 卡 + 开投准备 6 卡全接 | 紫色星座卡/玩具站白卡等真实渲染；视频 mp4 readyState=4；开投页黑块全灭 | cf023ca |

**技术坑存档（三件都有）**：①mysql2 DATE() 键格式化 ②IO 在后台标签不触发→首屏立即挂载兜底 ③Node 回归脚本抽源码→缩略图必须保持"占位字符串+运行时增强"分层。
**剩余延期**：竞品对标 CVR 190% 基线门控（避让并行会话）；报表日期对比/保存报表（第五节 #4）。

---

## 九、走查漏检复盘：归因页"多个步骤4"（用户发现）+ 日期对比/保存报表补齐（2026-11-05 第四轮）

### 9.1 问题与根因

用户在 adv-attribution.html 发现**三张"步骤 4"**（双通道对账/投放漏斗/归因事件明细）与两张"步骤 3"（UTM 规范/事件字典）。根因：10-30 改版把"步骤"从卡片编号升级为**阶段编号**（顶部步骤条 ①-④，双路径 App/MMP 走 1→2→4、Web 走 3→4），但阶段内多张附属卡仍保留"步骤 N ·"前缀——阶段语义下合法，序列阅读时就是同号混乱。讽刺的是页面自己的注释还批评过旧版"①/①.1/③.1 打补丁式编号"。

### 9.2 全站同类排查（脚本化）

`scripts/verify_step_numbering.js`（新增，QA 第五层·信息架构层）：扫 public/*.html 的 h3/summary，同号步骤 >1 且全部无消歧标记（子编号/seg 徽标/路径/可选/附件字样）即报警，接发布前三脚本。**全站扫描结论：序列级混乱仅 attribution 一处**；另修 adv-account 常显三节字母序与 DOM 序不一致（③-B/③-D 对调、③-C 通知随计费 tab 改 ②-C）。demo 类页面（advertiser-demo 等）的①②③是"每条产品线各自编号"，属有意设计不误报。

### 9.3 修复（88ab26b）

步骤 4 → 子编号 4-1/4-2/4-3 + 验收主用徽标（App/MMP 主用/Web 主用/两路通用）；步骤 3 双卡加路径徽标；步骤 2 附件命名 + 主卡补路径徽标。顶部步骤条阶段语义与 dimMap 置灰逻辑不变。

### 9.4 为什么走查没查出——方法复盘（诚实记录）

1. **检查维度缺失**：走查以"页面级功能对标"为单位（功能面/数据真实/口径诚实/AppLovin 差距），"标题序列一致性"从不在检查清单里。attribution 页当时的结论"双路径分叉+4 步引导结构清晰 ✅"——结构**存在**被当成了结构**可读**。
2. **采样密度不足**：每页 1-3 张截图+DOM 快照，截的是首屏分叉卡与步骤 1；三个"步骤 4"在页面下部，需要把 8 张卡的标题连成序列读才暴露。DOM 快照验证的是"元素存在/数据正确"，跨卡片的信息架构矛盾不在断言里。
3. **看起来像有意设计**：编号分段+徽标本是 10-30 有意改版，默认通过率天然高——"像一个决定"的缺陷比"明显坏了"的缺陷（如 keys tab 空白）更容易漏检。
4. **对策已固化**：① IA 层检查进 QA 网（本节脚本）②本轮起长页面走查加"标题连读"动作。此为第二次被用户发现走查漏检（第一次=创意 A/B 页没点开导航），教训同向：**页面级走查必须穷举滚动+连读，不能靠代表性截图推断全页**。

### 9.5 报表日期对比 + 保存报表（第五节 #4 补齐，2a968da）

- **日期对比**：performance 端点加 `?offset_days=N`（窗口整体前移），adv-report「环比上一周期」勾选并行拉上期并排算 Δ——合计+曝光/点击/转化/花费四列带 ↑↓%；**Δ 纪律与 insights 同款**（上期=0 显示"新增"不给 +100% 噪声）；"上期有量本期消失 N 行"提示。验证：昨天 75 曝光 vs 今天 22 两窗口正确，浏览器 Δ 渲染全绿。
- **保存报表**：`adv_saved_report` 表（advertiser+name 唯一、同名覆盖）+ GET/POST/DELETE；存**视图参数**（dims/days/compare/tz）取回按当下数据重拉，计划下钻不入预设。验证：浏览器保存→下拉→套用（dims/days/compare 全还原）→删除全流程通过。
