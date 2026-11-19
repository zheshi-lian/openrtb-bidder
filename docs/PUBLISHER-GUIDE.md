# 媒体方（Publisher）接入指南

本平台 = **DSP + SSP + ADX**，媒体方（App / 网站开发者）通过以下步骤把广告位流量接入，参与程序化广告分成。

## 1. 入驻并获取 api_key（S2S 密钥）

调用后端接口（或在 `/publisher.html` 页面填写）：

```http
POST /api/publisher
Content-Type: application/json

{
  "domain": "mygame.example.com",   // 你的广告位域名（须与 SDK 上报的 siteDomain 一致）
  "name": "MyGame Studio",
  "contact": "me@x.com",
  "payout_rate": 0.70,              // 你与平台的分成率(0.1~0.95)
  "site_url": "https://mygame.example.com"  // 用于合规供给爬虫补全 cat/geo，提升 eCPM
}
```

返回 `api_key`（如 `pub_xxx`）。**它用于结算回调签名，务必保密，仅在你的服务端使用。**

## 2. 网页端接入（两种方式）

### 2.0 三步接入（R2 2026-10-26：激励视频的推荐路径）

**第 1 步 · 贴代码（零后端）**：到「应用与版位」创建激励单元，生成的埋点代码里 `rewardUrl` 默认就是平台同源中继 `https://dellai.xyz/api/astro/reward`——api_key 由平台服务端代持代签，你的页面**一行后端代码都不用写**，贴上即跑通发奖联调。

**第 2 步 · 联调跑通**：打开页面点按钮 → 看完视频 → 平台回调中继 → 结算入账。到「报表」确认奖励/收益出现，再到 /integrity.html 自检链路。

**第 3 步 · 生产或迁移（按你的量级二选一，2026-10-27 起中继已生产化加固）**：
- **中小媒体直接用中继上生产**：中继已带每媒体限流（30 次/分钟）与日配额（300 次/日）防线，配额内的发奖不需要你写任何后端；到达日配额时 SDK 会收到 `DAILY_CAP_REACHED` 提示。
- **放量或需要自有风控时迁移自建**：把生成代码里的 `rewardUrl` 换成你的服务端地址即可，SDK 与其余代码零改动。复制 [`docs/reward-server-template.js`](./reward-server-template.js) 单文件模板，配 `PUBLISHER_DOMAIN` + `PUB_API_KEY` 两个环境变量即得一个合规的 HMAC 发奖服务（含完播比例裁决位，可接你自己的用户体系）。

### 2.1 声明式（最简单：放个标签，自动渲染）

适合 banner / 信息流这类「贴在页面上」的形态：

```html
<div class="ad-slot" data-ad-unit="au_xxxxxxxx" data-format="banner" data-floor="1.0" data-cat="puzzle" data-geo="US"></div>
<script src="https://dellai.xyz/pub_sdk.js"></script>
```

SDK 自动向 `https://dellai.xyz/ssp/bid` 发起 OpenRTB 竞价，用沙箱 iframe 渲染创意并上报曝光/点击。
参数：`data-ad-unit` 广告单元 ID、`data-floor` 底价(元)、`data-format` 形态、`data-cat` APP 品类、`data-geo` 国家、`data-kw` 关键词（逗号分隔）。
**激励视频（`data-format="rewarded"`）在声明式下不会自动播放**：SDK 先渲染「点击观看」海报，用户点击后才播放、完播后才结算——页面加载就弹完整视频是无效流量政策红线。

### 2.2 指令式（产品用法：看完解锁，对标 AppLovin MAX）

适合「用户点按钮 → 弹全屏视频 → 看完 → 执行解锁」的产品逻辑（激励视频的标准接法，与 AppLovin MAX 的 load/show 分离一致）。
不需要放任何 `div`，整个站点引入一次 SDK：

```html
<script async src="https://dellai.xyz/pub_sdk.js"></script>
<button id="unlock" disabled>看一段视频，解锁深度解析</button>
<script>
  // ① 预载：用户点击前就竞价好，点击即播（避免点完等 2 秒）
  var rwAd = 平台.createRewardedAd({
    adUnit: 'au_xxxxxxxx',             // 激励广告位 ID
    floor: 5,                          // 底价（元）
    placement: 'unlock_deep_parse',    // 埋点位置：随竞价上报，报表按此拆分
    aiSignals: { turn: 9, depth: 0.9 } // 端侧 AI 交互信号（可选，只传数值/枚举）
  });
  平台.configure({ rewardUrl: 'https://你的服务端/reward' });  // ② 发奖中继
  rwAd.load().then(function (ready) { if (ready) document.getElementById('unlock').disabled = false; });

  // ③ 点击 → 弹全屏视频 → 完播 → 服务端裁决 → 解锁
  document.getElementById('unlock').onclick = function () {
    rwAd.show().then(function (r) {
      if (r.granted) unlockDeepParse();          // 服务端说发，才发
      else console.log('未发奖：', r.reason);    // no_fill / ABANDONED / INCOMPLETE_WATCH / REWARD_URL_MISSING…
    });
  };
</script>
```

低频入口可一步式（不预载）：`平台.showRewarded({ adUnit: 'au_xxx' }).then(function (r) { ... })`。

### 2.3 发奖中继（你的服务端，api_key 只留在这里）

SDK 完播后把观看证据 POST 到 `rewardUrl`；由你的服务端校验自己的业务（登录态/资格/每日上限），
用 `api_key` 做 HMAC 回调平台 `POST /s2s/reward`——**唯一发奖权威**：

```js
const crypto = require('crypto');
const PUB_API_KEY = process.env.PUB_API_KEY;   // 入驻时签发的媒体 api_key，绝不下发浏览器

app.post('/reward', express.json(), async (req, res) => {
  const { impid, cid, publisher, watchedMs, durationMs, device_fp } = req.body || {};
  if (!req.session.user) return res.status(401).json({ granted: false, reason: 'NO_SESSION' });
  const ts = Date.now();
  const sig = crypto.createHmac('sha256', PUB_API_KEY)
    .update([impid, cid || 0, watchedMs, durationMs, ts].join('|')).digest('hex');
  const r = await fetch('https://dellai.xyz/s2s/reward', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ impid, cid, publisher, watchedMs, durationMs, ts, sig, device_fp }),
  });
  const verdict = await r.json();
  if (verdict.ok && verdict.granted) grantRewardToUser(req.session.user, impid);  // 平台说发才发
  res.json({ granted: !!(verdict.ok && verdict.granted), reason: verdict.why || '' });
});
```

平台校验：签名 → 完播比例 ≥95% → 设备指纹绑定 → 防重放（同一 impid 只能结算一次）。

**纪律（客户端不可信）**：浏览器里的一切都可伪造，SDK 只上报观看证据、**绝不自行判定发奖**；
未配置 `rewardUrl` 时返回 `granted:false` + `REWARD_URL_MISSING`，不会假装成功。
联调期没有自有服务端，可临时 `平台.configure({ rewardDemo: { apiKey, subjectHash } })` 走平台代签
（内部完成 /ssp/reward + /s2s/reward 两步；api_key 会暴露在浏览器里，仅限联调）。

### 2.4 纯 API 接入（桌面 / CLI / AI 编程环境，2026-11-20）

终端编程 agent、CLI 工具、桌面应用没有浏览器，不需要 SDK：一次 `POST /ssp/bid` 即完成供广告。
native 胜出时 `ext.adm_type='native_json'`，`adm` JSON 自带完整 `clickUrl`（含 cid/imp/pub）与 `impTrackers`。

```js
// Node 18+ 零依赖。纪律：bidfloor 单位=元/千次（不是 micros）；cat 必须与媒体申报品类一致；
// 曝光=GET impTrackers；点击=浏览器打开 clickUrl（302 跳落地页），勿代码内记账（只 204）。
const r = await fetch('https://dellai.xyz/ssp/bid', { method: 'POST', headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({ id: 'cli-1', at: 2, cur: ['CNY'],
    imp: [{ id: 'imp1', bidfloor: 1, ext: { ad_unit_id: 'au_xxx', ad_type: 'native', cat: 'ai_coding' } }],
    site: { domain: 'your.domain' },
    device: { ua: 'YourAgent/1.0', os: 'Windows', devicetype: 2, w: 1920, h: 1080 } }) });
const j = await r.json();
const b = (j.seatbid || [])[0] && j.seatbid[0].bid[0];
if (!b) return console.log('no-fill', j.nbr, j.ext && j.ext.hint);
if (b.ext.adm_type === 'native_json') {
  const n = JSON.parse(b.adm);            // {title, body, cta, clickUrl, impTrackers}
  console.log('▸ [赞助·广告]', n.title, '—', n.body, '『' + n.cta + '』');
  (n.impTrackers || []).forEach(u => fetch(u).catch(() => {}));
  // 点击：用系统浏览器打开 n.clickUrl
} else {
  console.log('[TEST] 测试位接入成功（au_test_* 恒填充不计费，上线前换真实单元）');
}
```

- 联调用平台测试位 `au_test_native_001`（恒填充·不计费·不落账）；`/ad_units.html` 每个单元都有「纯 API 样例」可复制（PubKit.apiSnippet）。
- GUI 面（桌面 WebView / Web 版）直接用本章 2.0–2.3 全套（含激励视频短剧切片）。
- 产品埋点（可选）：非网页客户端可直接 `POST /api/apps/telemetry/events`（`X-Api-Key: pk_…`），只带事件名与数值 props，**绝不上传用户任务原文/代码内容**。
- 完整手册（经济账/BD 话术/走通清单）：`docs/AI-ENV-PUBLISHER-PLAYBOOK-20261120.md`；可运行参考实现：`sdk/cli-demo/agent-cli-demo.js`。

## 3. 移动端接入（Android / iOS SDK）

SDK 默认指向 `https://dellai.xyz`（可传 `adxBase` 覆盖）。**客户端不可信**：SDK 只负责「竞价→播放→上报观看证据」，
发奖由你的**服务端**用 `api_key` 签名后回调平台 `/s2s/reward` 裁决。

### Android
```kotlin
val cfg = RewardedAdSdk.Config(
    adxBase = "https://dellai.xyz",
    siteDomain = "mygame.example.com",          // 必须与入驻 domain 一致
    appServerRewardUrl = "https://你的服务端/reward" // 由它做 S2S 签名回调
)
RewardedAdSdk.load(cfg, "休闲游戏,激励视频") { ad ->
    RewardedAdSdk.show(videoView, ad) { reward -> /* 发道具 */ }
}
```

### iOS
```swift
let cfg = RewardedAdSdk.Config(
    adxBase: "https://dellai.xyz",
    siteDomain: "mygame.example.com",
    appServerRewardUrl: "https://你的服务端/reward")
RewardedAdSdk.shared.load(cfg: cfg, keywords: "休闲游戏,激励视频") { result in
    if case .success(let ad) = result { RewardedAdSdk.shared.show(from: self, ad: ad) { granted, _ in } }
}
```

### 你的服务端 S2S 回调（发奖裁决）
```http
POST /s2s/reward
Content-Type: application/json

{
  "impid": "<ADX 返回的 impid>", "cid": "<campaign id>", "publisher": "mygame.example.com",
  "watchedMs": 52000, "durationMs": 52000, "ts": 1690000000000,
  "sig": "HMAC_SHA256(api_key, \"impid|cid|watchedMs|durationMs|ts\")",
  "device_fp": "<设备指纹>"
}
```
平台校验签名 + 完播阈值(≥95%) + 设备指纹绑定后返回 `{ok:true, granted:true}`，你据此下发奖励。

## 4. 查看你的收益报表

- 页面：打开 `https://dellai.xyz/publisher_report.html`，填入你的 `api_key`。
- 接口：`GET /api/reports/publisher?api_key=pub_xxx` → 返回胜出/分成/完播发奖/点击/转化/GMV。

## 5. 上传广告素材（让你的广告位展示真实创意）

广告主/运营在 `https://dellai.xyz/creative.html` 上传多形态素材（banner/rewarded/interstitial/splash/native/icon/push），
竞价时优先使用素材库真实创意（优于系统合成占位）。
