# 开发者链路真实账户走查 × AppLovin MAX 逐页对标（2026-11-05）

> 走查人：AI 会话。账户=**真实开发者** lihuan_3920@163.com（id=44，scope=dellai.xyz「dellai.xyz 免费产品站群」，分成 70%，21 应用 / 52 单元 / 累计胜出 3,537 / 分成 ¥29.02 / 可提 ¥34.84，全部真实数据）。
> 方式：令牌铸发（ACCOUNT_SECRET，等价登录态）+ 浏览器逐页 GUI 走查（1440×900，DOM+截图双验证），服务为本机 8080 源站；鉴权/越权用 curl 对照复验。
> 前版/姊妹篇：docs/ADVERTISER-WALKTHROUGH-20261105.md（同日广告主轮，20 页）；对标基线：docs/applovin_gap_analysis_2026-11-04.md（功能面判定"已可对标"）。
> **本轮定位：逐页面 UI/UX 与数据呈现层对标 AppLovin MAX（publisher 侧），找"页面级"优化空间。**

---

## 结论先行

- **14 个开发者页面全部走通，主链路无断点**；页面层整体成熟度**高于广告主侧**：有真实时序图表、报表行内带指标、未填充诊断带动作列——广告主轮的"页面级三大差距"（无图表/行内无指标/无缩略图）在开发者侧只有"行内指标跨页分离"一条半。
- 抓到 **1 个 P1**（console_top 登录态渲染兜底缺失：已登录用户在 all-formats / lead-runbook 两页头部显示"登录"）+ **5 个 P2**（S2S 拒绝无处置指引、all-formats 静默空台面、单元列表行内无指标、收款断点缺 CTA、测试数据混真实视图）。
- **P0 复验为好消息**：昨天广告主轮的 anticheat 四端点越权**已修复**——开发者令牌与匿名请求均 401（routes_engine_ops.js 已加闸，跨会话协作生效）。
- **生态型差距（非页面问题）**：Waterfall 的"多 Network 对比"表实际只有 1 个需求方（zhuque-dsp，100% 占比）——mediation 叙事受需求侧供给限制，与 11-04 判定的"生态差距=外部买方"同一条。
- 差异化优势确认（AppLovin MAX 结构性没有，勿动）：未填充诊断带动作、no_bid_reasons 竞拍池透视、漏斗×收入联合报表、流量验真透出、意图与隐私合规页、互推网络、Waterfall↔Bidding 中立不锁定承诺、屏蔽广告主热路径生效。

---

## 一、P1：console_top 登录态渲染兜底缺失（2 页受影响）

**现象**：已登录开发者访问 `/all-formats.html`，右上角显示"**登录**"而非账户名（截图 devwalk-shots/07_all_formats.png）；`/lead-runbook.html` 同病。同会话其余 12 页均正常显示 `lihuan_3920@163.com ▾`。

**根因**（已定位到行）：`public/console_top.js` 有两套会话读取——`session()`（:261-280，带 applink_admin 兜底，2026-10-20 专门为"页面没引 admin.js"的场景修过）和 `render()`（:117 `var me = (window.Auth && Auth.get()) || null;`——**只认 admin.js 的 window.Auth，不走兜底**）。`all-formats.html` / `lead-runbook.html` 恰好是仅有的两个"引 console_top.js 但不引 admin.js"的页面 → gate() 放行（用了 session()），render() 却按未登录渲染。10-20 修"三级目录跳登录页"时只修了 gate 没修 render。

**危害**：开发者在验证台页面看到"登录"，第一反应是"我没登录？"→ 点登录 → 死循环感；该页是接入第 4 步的配套工具，正是新开发者最敏感的阶段。

**修复建议**（一行）：`render()` 里 `var me = session()`（或 `(window.Auth && Auth.get()) || session()`），与 gate() 同源。

## 二、P2（5 项，按影响排序）

**1. S2S 回执/奖励漏斗缺"你可以做什么"（真实收益受损）**：分成口径下激励完播发奖率仅 **16.8%**（34/202），拒绝原因 Top1 = `S2S_REJECT_BAD_S2S_SIGNATURE × 101（50%）`。publisher_report 的"回执状态"表和 pub-account 的"奖励漏斗"卡都把这笔真实被拒的钱摆出来了，但**没有像"未填充诊断"那样的动作列**（该表每行都有"你可以做什么"，唯独回执表没有）。媒体视角这 101 笔=用户看完视频没拿到奖励=流失。建议补动作列：BAD_SIGNATURE→"检查你服务端 HMAC 算法与 api_key（附文档锚点）"；TIMESTAMP_EXPIRED→"检查服务器时间同步/重试间隔"；TOKEN_ALREADY_SETTLED→"正常：同一回执重复提交，无需处理"。

**2. all-formats.html 静默空台面**：页面用 `location.hostname` 调 `/api/publisher/boot`（:57）——经 127.0.0.1 / 局域网 IP / 任何非 canon 域访问时 boot 404 `publisher not found`，页面**只渲染说明文字，版位网格全空且无任何错误提示**（截图 07）。生产 dellai.xyz 域访问正常，但这是"换个入口就静默坏"的典型。另注意：该页 PLACEMENTS 硬编码的是 dellai.xyz 自有版位键（site_interstitial/mystic_native/homework_banner…），**第三方开发者访问会看到 dellai 自己的单元台面**，应改读会话 scope 的单元或明确标注"平台自有媒体演示台"。boot 对未知域返回 404 不自动建档（已实测），无污染风险。

**3. 单元列表行内无投放指标**（广告主轮差距①的镜像）：`ad_units.html` 单元表 10 列全是配置（id/格式/底价/策略/Geo/审核/状态/7 个操作按钮），**没有任何 胜出/收益/填充率**；要看指标必须跳 publisher_report 的"细分下钻"表。AppLovin MAX 的 Ad Units 列表行内即有 revenue/eCPM/requests。数据在 `/api/publisher/report` 的 by_ad_unit 里现成（本轮 curl 验证），加 2-3 个迷你列即可。另：行内操作 7 按钮（复制代码/自检/预览/复制 ID/编辑/暂停/删）换行堆两层，建议主操作+kebab；"策略/需求源"列显示 `bidding · bidding · P1` 值重复疑为拼接 bug。

**4. 收款断点在报表页缺 CTA**：真实账户当前 卡在"可提 ¥34.84 < 最低提现 ¥100 + 收款未填 + 邮箱未验证"三重阻断（integrity 页 ✗、pub-account 页有诚实横幅 ✅），但 publisher_report 的"可申请出款 ¥34.8446"数字旁**没有"去补填收款"链接**，也没有 ¥34.84/¥100 进度提示。新开发者第一笔钱到账后的下一步动作应在数字旁就地给出（适配 MAX 的"First payment"引导习惯）。

**5. 测试/演示数据混真实视图**（广告主轮口径污染的开发者侧版本）：互推交换列表 10 条 `partner-demo.com` proposed 测试行（#6-15）；应用表 `smoke.test SmokeApp` ×2（id 36/37）；`homework` 应用与"家庭作业本"单元仍在接入指南单元下拉/应用数据表可选（产品已撤下，仅应保留历史报表）；细分下钻出现 `(未知)` 版位（465 请求 ¥1.37 收益，307 次曝光未归因同源）。建议：互推给"删除/归档测试行"入口或按 is_test 隔离；smoke.test 应用合并清理；homework 单元从新建入口隐藏。

## 三、P3（记录备查，不阻塞）

- publisher_report KPI 卡"点击 42"**重复出现两次**（第一行第 4 卡与第二行第 2 卡），其中一张疑应为 CTR/展示。
- pub-apps 解锁率 `100%`（n=1）无最小样本门——与广告主轮"基准 CVR 190%"同款问题，应统一加样本门槛（n<10 显示"—"）。
- pub-review 的"AI 供给画像"管理员卡对开发者渲染出"请用管理员账号登录"提示卡——应按角色隐藏而非渲染占位。
- `GET /api/publisher/floor-suggest` 的 `by_ad_unit[].note` 字段返回 GBK 乱码字节（curl 中文坑第四次应验；UI 侧域名级建议文案正常）。
- growth-network 兑换/提现输入框**默认预填 100**（> 余额 29.03，直接点必报错）；资金流水表"暂无流水"与钱包 ¥29.03 不同源（ACCRUE 计提不进该流水账，建议加一行口径说明或并入计提流水）。
- 互推网络大盘"双角色主体 0 个"与本账户实际双角色并存（绑定动作未做时的口径歧义）。
- "我的 eCPM ¥11.72"=成交流水/胜出数×1000（胜出当曝光用），与 MAX 的 impression 级 eCPM 口径不同（SDK 回报曝光 554 << 胜出 3404，view_rate 32%）——建议加脚注防误读。
- pub-review 供给链自查显示 ads.txt/app-ads.txt "未抓取/未知"（真实状态；自助生成/校验按钮在位——与 10-31 遗留"app-ads.txt 空 seller"项呼应，待运营侧补抓取）。
- integrity 页"收款信息已填写 ✗"与 pub-review"结算账户 已停用"措辞不一致（同为未填收款，统一叫法）。

## 四、逐页对标表（14 页）

图例：✅=可对标/超对标 ⚠️=有差距（括号=优化动作）。

| # | 页面 | 现状（实测） | AppLovin MAX 对应 | 优化空间 |
|---|---|---|---|---|
| 1 | publisher_report.html 收益报表 | KPI 8 卡+**真实双轴趋势图**（请求/胜出/填充率，6h 粒度）+基准对照+身份图谱+流量质量+回执状态+未填充诊断（带动作列）+细分下钻 6 维（广告位/产品/日期/时段/国家/需求方）+CSV+收益邮件订阅+SSE 实时看板 | MAX Home + Reports（revenue trend/saved reports/scheduled email/country split） | ⚠️ 缺**收益趋势线**（图表只画量不画钱，MAX 首屏即 revenue by day）；缺日期对比/保存报表；回执表无动作列（见二-1）；KPI 重复卡（见三） |
| 2 | growth-network.html 互推网络 | 双角色钱包（收益↔额度 1:1.2 补贴 20%）+矩阵互推推荐+流量换流量清算+网络大盘 | 无对应（MAX 无 publisher 互推/换量） | ✅ 差异化；⚠️ 测试行 10 条污染（二-5）、预填 100（三）、流水与余额不同源（三） |
| 3 | ad_units.html 应用/单元 | 6 步进度+应用表 21 行+建单元表单（19 形态、推荐值预填、**底价建议"¥0.50 样本 2000"带"用建议值"**、保存即校验）+单元表 52 行 7 操作 | MAX Ad Units（行内 revenue/eCPM/CTR）+ App settings | ⚠️ 行内无投放指标（二-3）；SmokeApp 重复、homework 残留（二-5）；按钮 7 个堆两层 |
| 4 | pub-apps.html 应用数据 | 漏斗×收入联合表（PV/会话/生成/解锁/分享/…/广告收入/单会话收入，14 应用）+注册自动登记 | MAX User metrics（仅收入与用户指标，**无产品漏斗联合**） | ✅ 超对标；⚠️ 解锁率无样本门（三）、无单应用趋势图 |
| 5 | publisher.html 接入指南 | 6 步唯一真源+按单元生成真实代码+分站点类型贴码指引（静态/WP/React/App）+品类未申报警示+实时收益摘要 | MAX SDK docs / Get started | ✅ 对标更贴身（代码片段按登录单元自动实例化，MAX 做不到）；SDK 地址随 location.origin 正确（已验） |
| 6 | sdk-intel.html App 情报申报 | 单个+整条产品线批量申报、41 SDK 勾选（广告/归因/分析）、自动补商店元数据与 app-ads.txt 抓取 | MAX 无对等自助（靠接入时检测） | ✅ 差异化；品类填充直接进竞价匹配 |
| 7 | integrity.html 集成自检 | 8 项真实检查（入驻/准入/收款/单元/请求 4162/胜出 3622/曝光归因缺口 307 条 ¥2.16）+发真实竞价（不伪造胜出）+"生产模式拒绝测试胜出"口径 | MAX Mediation Debugger（真机） | ✅ 对标且 web 化更实用；⚠️ 曝光未归因 307 条虽有解释，可在报表"(未知)"行加同源跳转 |
| 8 | unit-preview.html 版位预览 | 真实竞价诊断（HTTP 200·121ms·nbr 人话版+**no_bid_reasons 全透视**：池 36 计划/20 在投/5 sandbox/品类分布/零余额 20 家+原始响应）+真实 SDK 渲染+接入代码 | MAX Ad preview & diagnosis | ✅ **超对标**（MAX 黑盒，dellai 把整个落选原因池给开发者看）；自动化点击需 dom_cua（工具侧） |
| 9 | all-formats.html 全形式验证台 | 引擎 19 位中 14 位真实单元台面+逐个/全部请求+真实竞价回显 | 无对应 | ❌ **P1 头部登录态（一）+ P2 静默空台面+硬编码自有版位键（二-2）**——本轮唯一整页级问题 |
| 10 | waterfall.html Waterfall 配置 | 规则 CRUD（并行/串行/层级/底价/超时）+诚实空态+策略教育卡+**多 Network 真实报价对比**（询价/填充/胜率/eCPM/延迟）+解读指引 | MAX Mediation waterfalls + A/B testing + Auto-CPM | ⚠️ 需求方只有 1 家（生态差距，非页面问题）；MAX Auto-CPM=持续自动调底价，dellai 开发者侧仅创建时静态建议（运营侧 G1 采纳流开发者不可见）→ **建议把"当前底价 vs 建议"透出到单元列表行内（低成本逼近 Auto-CPM）**；"加载中…"残留 |
| 11 | pub-review.html 素材/广告审核 | 准入状态+品牌安全创意池（真实 approved 创意逐条可见）+广告主屏蔽入口+**供给链收录自查**（sellers.json/ads.txt/app-ads.txt/授权链+自助生成/校验） | MAX Ad content filtering（类目级）；sellers.json 自查 MAX 无 | ✅ 创意池透明度超对标；⚠️ AI 画像管理员卡对开发者渲染（三）、ads.txt 未抓取待补（三） |
| 12 | intent-privacy.html 意图与隐私 | 8 条红线带证据+意图推理试验台+端侧上报+OneID 授权/撤回+数据净室+按 req_id 可审计流水（真实数据） | 无对应（MAX 无 publisher 面向的合规自查页） | ✅ 纯差异化，对外出示级 |
| 13 | pub-account.html 账户/结算 | 两把钥匙常驻可见+轮换政策说明+收款表单（跨境 SWIFT/W-8BEN/FATCA）+**三重阻断诚实横幅**+月结单自助下载+激励奖励漏斗+Webhook（HMAC 签名+测试）+屏蔽广告主（热路径生效）+DNS TXT 验证 | MAX Account/Payment（monthly statement/tax interview/payment method） | ✅ 结构对标全覆盖；⚠️ 奖励漏斗无动作列（二-1）；税表仅 URL 字段无上传 |
| 14 | register.html#publisher 开发者入驻 | 角色三 tab+幂等复用提示+裸域名作用域说明+22 品类"成交开关"解释+两把钥匙自动发放说明 | MAX Get started（app activation） | ✅ 对标；品类警示文案是同类最佳 |

## 五、AppLovin MAX 视角的"低成本高感知"优化清单（按 ROI 排序）

1. **console_top render() 会话兜底**（一行修，消灭 2 页"假未登录"，P1）。
2. **S2S 回执/奖励漏斗补动作列**（101 笔 BAD_SIGNATURE 是真钱，数据与文案骨架照抄"未填充诊断"即可）。
3. **ad_units 行内迷你指标列**（今日胜出/收益/填充率，数据在 /api/publisher/report by_ad_unit 现成；顺手修 `bidding · bidding · P1` 重复显示）。
4. **收益趋势线进 publisher_report 图表**（现图表只有量没有钱；复用同一 SVG 双轴画法加一条分成/6h 线即可，补齐与 MAX 的最大视觉差）。
5. **报表页"可申请出款"旁加补填收款 CTA + ¥34.84/¥100 进度条**。
6. **底价建议从"创建时一次性"升级为"单元列表行内 当前 vs 建议 + 采纳"**（把已建成的 G1 引擎从运营侧透出到开发者侧，诚实版 Auto-CPM）。
7. **测试数据隔离**（互推 partner-demo 行、smoke.test 应用 ×2、homework 单元入口、(未知) 版位归因修复）。
8. **all-formats 域名兜底**（boot 404 时显示入驻引导而非空白；PLACEMENTS 改读会话 scope 或标注"平台演示台"）。

## 六、与广告主轮（同日）合并结论

- 广告主侧三差距在开发者侧的对应状态：**趋势图 ✅ 已有**（且为真实图表）、**行内指标 ⚠️ 跨页分离**（报表行内有、配置列表没有）、**缩略图 N/A**（开发者侧无素材卡场景）。
- 广告主轮 P0（anticheat 越权）已修复（开发者令牌实测 401），跨会话协作闭环一次正向验证。
- 两轮共同确认的系统性项：**测试/沙箱数据混真实视图**（广告主=概览口径+R1TEST 计划；开发者=互推行/SmokeApp/homework）——建议列为独立专项一次收口。
- 自动化坑（两轮一致，工具侧记录）：IAB 截图对滚动有一拍滞后（滚动与截图分两调用）、sticky 头下 Playwright locator actionability 超时（dom_cua 节点路径可点）、截图偶发 30s 超时（重开标签页恢复）。

## 七、走查方法与环境备注（可复现）

- 服务：本机 8080 源站（health 200）；登录态=`NODE_ENV=production ACCOUNT_SECRET=<.env>` 下 `security.issueToken({username,type:'publisher',scope})` 铸令牌，注入 `applink_admin`（localStorage+sessionStorage 双写），浏览器全程 GUI 操作；未动账户数据。
- 鉴权对照（curl）：跨租户强制本域（win-notices ?publisher=他人域名仍返回 dellai.xyz）✅；pk_ 键读收益被拒 ✅；匿名 401 ✅；test-win 生产模式 403+诚实文案 ✅；anticheat/debug 有意匿名+IP 限流+注释声明（返回仅"你会不会被拦"）✅；`/api/publisher/boot` 未知域 404 不建档 ✅。
- 截图证据：`C:\Users\Administrator\devwalk-shots\`（02_report_top/trend/s2s/mid、03_growth_network、04_ad_units_list、05_pub_apps、06_unit_preview_bid、07_all_formats 等）。
- 数据快照：胜出 3,537 / 毛流水 ¥41.4564 / 分成 ¥29.0195 / 可提 ¥34.84 / 近 7 日请求 3,849→成交 3,404→SDK 曝光 554（填充率 88.4%）/ 真人占比 11.8% / 发奖率 16.8%。
- 遗留观察（不阻塞）：all-formats 与 unit-preview 的 Playwright 点击超时为工具侧误报（按钮几何未遮挡、dom_cua 可点），与广告主轮 adv-account pill 同源，真人操作不受影响。

---

## 八、修复轮（同日，走查报告发布后）

P1+P2+可顺手 P3 全部收口，逐项浏览器复验通过（截图 devwalk-shots/fix_*.png）：

| 项 | 修复 | 验证 |
|---|---|---|
| P1 console_top 假未登录 | `render()` 改 `window.Auth \|\| session()` 兜底（console_top.js:115-119），全站 60 页引用刷至 `?v=caadd2bca0` | all-formats 头部显示 lihuan_3920 ✓ |
| P2-1 回执无动作列 | publisher_report 回执表新增「你可以做什么」列（BAD_S2S_SIGNATURE 给出真实算法 `sig=HMAC-SHA256(api_key, impid\|cid\|watchedMs\|durationMs\|ts)`+sdk-guide#s2s 链接）+补齐 S2S_REJECT_BAD_S2S_SIGNATURE/TIMESTAMP_EXPIRED 等人话名；pub-account 奖励漏斗 chips 逐条挂动作+尾部总结提示 | 表头四列 ✓、Top1 拒绝动作=签名算法 ✓、chips 带提示 ✓ |
| P2-2 all-formats 静默空台面 | boot 404/非 ok 时渲染「台面加载失败」卡（原因+从 dellai.xyz 访问+去单元页自检的指引）；修复 .render flex 布局把文本打散的二次问题 | 127.0.0.1 访问显示完整错误卡 ✓ |
| P2-3 单元行内无指标 | ad_units 表新增「近7日胜出/近7日分成¥」两列（数据=/api/publisher/report?dims=ad_unit，与下钻同源）；`bidding · bidding · P1` 去重为 `bidding · P1`；创建表单归属应用隐藏已撤下的 homework | 表头 12 列 ✓、首行 `bidding · P1` ✓、下拉无 homework ✓ |
| P2-4 收款断点 CTA | publisher.html 可申请出款旁接 /api/publisher/payout/balance 的 block_reason/block_hint/available_cny：「💰 账面已计提 ¥34.8446（最低提现 ¥100，还差 ¥65.1554）——请先填写收款信息…去补填收款信息 →」 | 实测文案精确 ✓ |
| P2-5 测试数据 | network_swap 15 条 partner-demo proposed→declined（走新增 swapDecline 代码路径，备份 `_改前备份_devwalk20261105_swap_smoke.json`）；SmokeApp 空 dup（id36，0 单元）删除、id37 带 1 单元保留；homework 不再进创建下拉 | DB 状态 declined ✓（列表过滤待重启生效，见下） |
| P3 批 | ①报表 KPI 重复「点击」→改「可见率 32.1%」②pub-review「结算账户 已停用」→「收款信息 未填写（去补填）」③AI 供给画像卡非管理员整卡隐藏④pub-apps 解锁率样本门（n<10 出"—"+title 样本量）⑤基准对照补 eCPM 口径脚注（胜出当曝光 vs MAX 回报曝光口径）⑥下钻空维度「(未知)」→「(未标注)」与 product/partner 同口径 | 全部实测 ✓ |

**勘误（走查报告两条误报，撤回）**：①互推"兑换/提现预填 100"实为 placeholder（ARIA 快照将占位符显示为值），非真实预填，未修；②floor-suggest `note` "乱码"是我方终端管道显示伪象——API 返回字节为合法 UTF-8（node 解析复验 `所有候选都会把填充率打掉超过 20%`），未修。

**待重启生效（2 处，后端）**：`growth_network.js`/`routes_network.js` 的 `POST /api/network/swap/:id/decline`（自助婉拒端点+列表默认过滤 declined）与 `routes_reconciliation.js` 的"(未标注)"标签。修复轮**有意不重启**：并行会话 routes_advertiser_console.js 有未提交在制品（+63 行），此刻重启会连带上线；两处改动已 node --check 通过，下次任意重启自然生效（数据清理本身已即时生效）。

