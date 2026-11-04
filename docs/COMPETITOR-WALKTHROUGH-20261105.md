# 竞品走查 × 平台优化建议（2026-11-05）

> 走查对象与口径：本轮走的是既有功能对标矩阵（docs/applovin_gap_analysis_2026-11-04.md，A/B/G 系已覆盖）**没覆盖的旅程/DX 层**——开发者真实接入体验、广告主获客面、AI 原生竞态现状。走查面：AppLovin MAX 文档 + 官网、TopOn 中文官网 + help.toponad.net（快速接入 + 测试工具）、AdMob 测试体系（Google 直连被墙，经搜索核实）、AI 原生广告 2026 现状。全部为公开面，未注册任何竞品账号。

## 一、走查发现（按竞品）

### AppLovin MAX 文档（Unity 接入页实测）
- **旅程断裂**：接入页只覆盖「装 SDK→初始化」一段——无建应用/建广告位步骤、无测试模式说明、「start loading ads」注释无跳转链接；完整链路要跨多页拼装。
- **代码不可直接运行**：仅 4 行初始化片段，无任何广告格式的加载/展示代码，回调为空占位。
- 亮点①**工具链自动化**：插件自动写 Info.plist/依赖注册表；Integration Manager GUI 一键填 key、迁移适配器。
- 亮点②**解释为什么**：要求启动即初始化时给出理由（mediated networks 需要时间缓存视频素材）。

### AppLovin 官网（获客面）
- 首屏是**受众规模叙事**（"Over a billion people play mobile games every day"）而非机制叙事；广告主/开发者双自助入口（ads.applovin.com 注册 + MAX 后台）+ 销售双轨（Book a strategy call）。
- 首页零客户案例数字、零 ROI 数字——只有一条规模陈述。

### TopOn（中文直接竞品）
- 官网偏品牌宣传：无规模数据、无广告形态明细、**SDK 获取藏在登录墙后**（portal.toponad.com/login）。
- 文档站（help.toponad.net）三个高价值 DX 设计：
  1. **SDK 下载中心动态生成配置**——勾选广告平台后自动生成 Podfile/SKAdNetwork IDs/依赖清单，减少手抄出错；
  2. **`integrationChecking()` 一键验证**——SDK 内置集成检查，日志逐项输出各广告网络集成状态；
  3. **App 内 Test Tool 调试器**——`showDebuggerUI()` 拉起三模块（基础信息/隐私设置/集成检查），设备维度 Debug 锁（测试设备所有广告位只请求指定网络测试源），可对第三方网络做测试广告加载。
- 配套：四层错误码体系（code/desc/platformCode/platformMSG + FAQ 映射）。
- 缺口：快速接入页无测试广告位 ID、无 Swift 示例、无端到端最小示例（止于 init）、文档与站外工具强耦合。

### AdMob（全球默认项，测试体系是黄金标准）
- **通用测试 App ID + 按形态的官方测试广告位 ID 全表**（banner `…/6300978111`、rewarded `…/5224354917` 等），测试广告带 "Test Ad" 标签；真实 ID 开发期须登记测试设备。开发者第一天就能**确定性**看到广告，零账号风险。

### AI 原生广告竞态（2026-11 现状）
- ChatGPT Ads：2026-02 上线美国，数周内年化 $100M，**2026-08 已扩至 31 国**（free/Go 档，明示 sponsored）。
- Google：广告渗入 **~25.5% 的 AI 生成结果**；2026-05 GML 发布四种 AI Mode 广告格式（Conversational Discovery / Highlighted Answers / AI Shopping / Business profiles）。
- Perplexity：2026-02 官宣放弃广告转订阅——dellai 旗舰页「打断式广告失败离场」叙事被再次验证。
- 共同点：**巨头全部封闭生态（自家 AI 应用自有广告位），无一对外开放给第三方 AI 应用接入**。

## 二、映射到 dellai 的优化建议

> 先说结论：dellai 在「透明度/诊断」层已**反超全部竞品**（no_bid_reasons 全透视、web 版集成自检、回执动作列），这三项竞品都没有对等物。真正的差距集中在**开发者首日确定性**与**可带走的工具**上。

### P1-1 建立测试广告位体系（AdMob/TopOn 双标准，首日体验真空）
- 现状缺口：dellai 无官方测试广告位（全库仅一个未文档化的 opsdemo 单元）；库存薄（全平台日 22 次胜出）意味着新开发者接完 SDK 大概率**看到零填充**——三家竞品都能让开发者第一天确定性看到广告，dellai 不能。
- 建议：①种子一批 `test_*` 前缀测试单元（每形态一支：native/banner/rewarded/mrec/ai_result），由内部兜底计划保证 100% 填充，创意带「TEST」水印（curve2 的 SIMULATED 水印模式可复用）；②publisher.html/sdk-guide 接入页首屏挂测试单元全表（AdMob 式）；③设备/Key 级测试锁（TopOn 式：测试 Key 只出测试源，绝不污染真实曝光计费）；④自助验证闭环 = 测试单元 + integrity 页一键检查。
- 工作量：单元种子+兜底计划半天，水印复用半天，文档 1 小时。

### P1-2 SDK 内诊断 `平台.diagnose()`（TopOn integrationChecking 的 web 版）
- 现状缺口：integrity.html 是**服务端**自检页，但开发者调试时人在**自己的页面**里；pub_sdk.js 无任何页内诊断出口。
- 建议：pub_sdk.js 暴露 `平台.diagnose()` 返回结构化状态（SDK 版本/初始化状态/单元有效性/最近一次竞价结果/no_bid 原因/console 级日志开关），控制台打印人话结论+修复链接；`?debug=1` 开启日志模式（TopOn 的 setNetworkLogDebug 对应物，上线前关闭提醒同款）。
- 工作量：1 天内。

### P1-3 可带走的端到端 Demo 工程（TopOn GitHub Demo 模式）
- 现状缺口：按单元生成代码片段已有（强项），但没有「复制即跑」的完整最小工程。
- 建议：web 先行——单文件 `demo.html`（引 SDK→建激励位→展示→S2S 回调说明，测试单元键预填）放 /sdk-demo.html + 下载版；原生端各给一个最小仓库。单文件版半天。

### P2-4 错误码总表页（TopOn 四层体系）
- 回执表动作列已覆盖 Top 拒绝原因；补一个 docs.html#errors 总表：错误码 → 人话原因 → 动作 → 常见问锚点，第三方 DSP 错误透传列（platformCode 口径）。半天。

### P2-5 旗舰页 2026 数据刷新 + 格式路线图对标段
- ai-native-ad.html 现引用的数据（$10 亿年化等）已过时：更新为 ChatGPT $100M 年化→31 国、Google ~25.5% 渗透 + 四格式；并加一段「四格式 ↔ dellai 六形态」对照（Conversational Discovery≈ai_followup、Highlighted Answers≈ai_result、AI Shopping≈ai_inline、Business profiles≈品牌位），强化「巨头封闭 vs 我们开放交换」的空位论证。半天。

### P2-6 首页补「真实自有流量」叙事段
- 学 AppLovin 的受众规模叙事，但遵守「不摆冷启动数字」纪律的边界在于：**自有免费产品（星座/塔罗/写作）的真实流量数据是可披露的真实数字**，可放首页案例区替代抽象机制描述；双自助入口已有。半天文案。

### P3-7 文档 why-notes
- 学 AppLovin：给关键步骤补「为什么」（如：为什么开投前必须绑定品类——品类是成交开关，不填只匹配空品类流量）。文案级，随手做。

## 三、竞品做法明确不学的

- TopOn 把 SDK 藏登录墙后（dellai 的 docs/sdk-guide 公开 + MCP tools 匿名可读是对的，继续坚持）。
- AppLovin 文档旅程断裂（dellai 6 步完整旅程是强项，保持）。
- 巨头封闭生态（dellai 开放交换是定位本身）。

## Sources

- [AppLovin MAX Unity Integration](https://support.applovin.com/en/max/unity/overview/integration)
- [AppLovin 官网](https://www.applovin.com/)
- [TopOn 中文官网](https://www.toponad.com/zh-cn)
- [TopOn 快速接入（help.toponad.net）](https://help.toponad.net/cn/docs/ji-cheng)
- [TopOn 测试工具文档](https://help.toponad.net/docs/How-to-test-ads)
- [AdMob Test Ads（Android）](https://developers.google.com/admob/android/test-ads)
- [OpenAI 广告声明](https://openai.com/index/our-approach-to-advertising-and-expanding-access)
- [Google Marketing Live 2026（AI Mode 广告）](https://blog.google/products/ads-commerce/google-marketing-live-search-ads)
- [AI 搜索广告竞态综述](https://www.digitalapplied.com/blog/ai-search-advertising-chatgpt-google-perplexity-2026)
- [Google AI Mode 四格式](https://presenc.ai/research/google-ai-mode-ad-formats-2026)
- [Perplexity 放弃广告](https://www.brafton.com/blog/paid-search-blog/perplexity-ads)
