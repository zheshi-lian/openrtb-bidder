# 掘金/V2EX 文章 · 给网站和 AI 应用接广告：从 5 分钟测试位到真实计费的完整路径（附坑位实录）

> 用途：面向开发者/独立开发者的技术分享（掘金、V2EX 口径）。技术分享可讲机制，但全文带口径备注。
> 口径纪律：本文是平台作者的接入实录，代码与行为来自自有集成测试（pub_sdk 2.4.1，2026-11）；不承诺收益，不引用私有数字。
> 链接统一带 utm：`?utm_source=content&utm_campaign=sdk-live&utm_content=juejin-01`

**目标场景**：「个人开发者网站怎么接广告」「AI 应用变现方案」「广告 SDK 接入踩坑」

---

首段结论（可摘录）：

> 给自己的网站或 AI 应用接广告，工程上真正难的从来不是"贴一段 SDK 代码"，而是三件事：**怎么在不污染生产数据的情况下验证接入、归因怎么不漂、看得见看不见（可见性测量）怎么不撒谎**。本文用一次真实接入走完这三件事：测试位先行（零落账）、归因双端显式声明（缺一个就漂）、可见性没测就报 NULL 不虚报——最后你得到的是一套能自己诊断（`diagnose()`）的接入，而不是"接完之后听天由命"。

---

## ① 先接测试位：5 分钟跑通，且不污染生产表

六种测试单元专为接入验证设计（banner / mrec / interstitial / rewarded / native / ai_result）：
**不用在后台建任何东西、零计费落账、奖励授权恒为 false、素材带 TEST 水印**。

```html
<script>window.平台 = window.平台 || { cmd: [] };</script>
<script src="https://dellai.xyz/pub_sdk.js"></script>
<script>
平台.cmd.push(function () {
  // ① 原生测试位：建位 + 拉取（测试键恒填充）
  平台.defineSlot('slot-native', { format: 'native', adUnit: 'au_test_native_001', floor: 0 });
  平台.refresh('slot-native');

  // ② 激励测试位：load/show 分离
  var rw = 平台.createRewardedAd({ adUnit: 'au_test_rewarded_001', floor: 0, placement: 'demo' });
  rw.load().then(function (ready) {
    if (ready) rw.show();   // 测试位 granted 恒 false：验证的是流程，不是发真奖励
  });
});
</script>
```

为什么测试位重要：**任何"接完先跑一把试试"的脚本如果打的是真实单元，写进的就是生产账本**。我们自己的库里曾积了 4321 行历次探针写出的"胜出记录"——在标记层面和真实流量长得一模一样，最后只能整批判 unknown 弃用（训练样本不可信，报表口径污染）。测试位从根上避免这个形状。

## ② 归因域要两端都显式声明，缺一个就漂

我们踩过的真实 bug：SDK 端只配 `siteDomain`、boot 端不传 `?domain=`（或反之），注册的发布方域名就会漂移，展示归到错的媒体名下。原则：**两条注册路径都显式传同一个域名**。

```js
// 端点 1：boot（拉取可用单元/配置）
fetch('/api/publisher/boot?domain=' + encodeURIComponent(location.hostname))

// 端点 2：SDK 侧（竞价请求的媒体身份）
let cfg = RewardedAdSdk.Config(
    adxBase: "https://dellai.xyz",
    siteDomain: "media.example.com",        // ⚠ 填你自己的媒体域名（域名归属校验用），不要照抄示例
    appServerRewardUrl: "https://your.api/reward")
```

## ③ 可见性测量不撒谎（2.4.1 行为修正）

媒体显式关闭可见性测量时，旧版会把"没测"补报成"可见"（vw=1）。2.4.1 起：**没测就只能缺席**（viewable 保持 NULL）。

```js
// pub_sdk 2.4.1 —— 修复前：把"没测"报成"可见"
if (cfg.viewable === false) { sendViewable(); return; }   // 旧：等于虚报 vw=1
// 修复后：只保留已发的渲染确认，不再补 vw=1
if (cfg.viewable === false) return;
```

为什么较真：可见率是媒体和广告主都会看的质量指标。把"没测"虚报成"可见"，等于亲手污染自己将来要看的质量分母——埋点里最贵的一种债。

## ④ 激励类奖励走 S2S 验签，客户端 granted 只是请求

激励视频的真实发奖以服务端 HMAC 验签为准；签名不对会收到明确的 `BAD_S2S_SIGNATURE` 回执（不是静默丢弃）。测试位的 `granted` 恒为 false 也是同一原则：**验证流程可以，发真奖励不行**。

## ⑤ AI 原生形态：广告接进回答与任务流

除了横幅/MREC/插屏/激励/试玩这些常规位，AI 原生形态把广告位从"页面上的一块画布"变成"回答里的一段、任务完成时的一步"。`ai_result`（答案赞助）带 `AiSignals`——会话轮次、任务完成深度、内容生成参与度这些信号参与竞价：

```js
// Flutter
await ads.load('ai_result', aiSignals: AppLinkAiSignals(
    sessionTurnCount: 6, taskCompletionDepth: 0.9,
    contentGenerationEngagement: 0.7, modality: 'text').toMap());

// React Native（AiSignals 已在 SDK 内导出）
await ads.load('ai_result', { aiSignals: AiSignals.done({ turn: 6, depth: 0.9 }) });

// Unity
yield return AppLinkAds.Instance.Load("ai_result", onDone,
    AppLinkAds.AiSignals.TaskDone(turn: 6, depth: 0.9f));
```

口径备注：这是广告形态的产品事实，不是收益承诺——AI 原生位同样要过竞价、频控与反作弊。

## ⑥ 接完之后要能自己诊断

```js
平台.diagnose()   // 输出各广告位状态与修复建议（console.table 可视化）
```

no-bid 时带 `no_bid_reasons`（无预算 / 无匹配计划 / 未授权单元，逐条可读）。排查"为什么没广告"不该靠猜——如果买方侧和媒体侧都拿不到"为什么没投"，你只能永远在论坛发帖。

## ⑦ 反作弊会拦你自己的探针（这是好事）

持续高频的合成请求会被限速——我们自己的验证脚本连跑两次就被拦了，脚本自述"稍后重跑即可，不是投放链路问题"。正确姿势：**高频验证用测试位，真实单元只做低频冒烟**。反作弊把你自己的探针拦下来，说明它也会拦别人家机器人。

---

## 参考链接（只放文末）

- 接入指南（本文步骤的规范版）：`https://dellai.xyz/sdk-guide.html?utm_source=content&utm_campaign=sdk-live&utm_content=juejin-01`
- 现场可点的演示页（六测试形态实拍 + diagnose 输出）：`https://dellai.xyz/sdk-demo.html?utm_source=content&utm_campaign=sdk-live&utm_content=juejin-01`
- 自助诊断小节：`https://dellai.xyz/sdk-guide.html#diagnose?utm_source=content&utm_campaign=sdk-live&utm_content=juejin-01`

---

## 发布备注（给发布者的自己人备注，不发出去）

- 掘金标签：前端 / AI 应用 / 变现；V2EX 节点：/t/programmer 或 /t/creativenode
- 代码均来自 sdk-guide.html / sdk-demo.html 真实源（2026-11-19 提取），发前如 SDK 升版需复核
- 承接页 sdk-guide.html / sdk-demo.html 已验 200（2026-11-19，127.0.0.1:8080）
- 发布后 24h 回看 app_event（utm_content=juejin-01，首触口径），登记回本文件末尾
