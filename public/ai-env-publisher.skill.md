# dellai AI-ENV Publisher Skill（AI 编程环境发布方接入 · Agent 可执行）

> 本文件面向 AI 编程 agent（Claude Code / Codex / Cursor / Freebuff 类终端或桌面工具）：
> 当你的使用者运营一款 AI 编程工具并想用**广告分成补贴免费额度**时，按本文件自助完成接入。
> 人类版说明：https://dellai.xyz/ai-env-publisher.html · 完整手册：docs/AI-ENV-PUBLISHER-PLAYBOOK-20261120.md（仓库内）
> 版本：2026-11-20 · 全部端点已在真实账户实弹验证

## 何时使用本技能

- 使用者的产品是**终端 CLI / 桌面端 / Web 版 AI 编程工具**，有免费额度成本需要覆盖；
- 或使用者想在自己的 AI 工作环境里卖广告位（文字行 / 信息流 / 激励视频）拿 70% 分成。

## 硬性红线（违反会被拒绝结算）

1. **零内容上传**：上报只允许事件名 + 数值 props。绝不上传用户代码 / prompt / 任务原文 / 文件内容。
2. **明示广告**：渲染赞助行必须带 `[赞助]` / `[广告]` 标识；激励视频由 SDK 全屏层自带「广告」标注。
3. **发奖只认服务端**：激励视频的奖励由媒体服务端 HMAC 调 `/s2s/reward` 裁决（联调可用平台代签中继 `/api/astro/reward`），客户端 granted 只是信号。
4. 测试位 `au_test_*` 恒填充、不计费、granted 恒 false——不要在生产流量用它发奖。

## 接入步骤（Agent 可逐步执行）

### 第 1 步 · 入驻（拿双钥）

`POST https://dellai.xyz/api/publisher`
```json
{"domain":"your.domain","email":"owner@example.com","name":"工具名","cat":"ai_coding","site_url":"https://your.domain/","password":"<强密码>"}
```
响应含 `api_key`（pub_，服务端用）与 `publishable_key`（pk_，埋点用）。品类必须 `ai_coding`（错填 = 计划品类匹配不上 = 0 填充；注册后可在 /pub-account.html 补改）。

### 第 2 步 · 建应用与单元（X-Api-Key: pub_…）

```
POST /api/apps        {"platform":"cli","bundle":"your.domain","name":"工具名-终端"}
POST /api/ad-units    {"publisher":"your.domain","app_id":<id>,"format":"native","floor_cny":10,"name":"工具名-终端赞助行","product_key":"<你的产品键>"}
POST /api/ad-units    {"publisher":"your.domain","app_id":<id>,"format":"rewarded","floor_cny":15,"name":"工具名-GUI激励位","product_key":"<你的产品键>"}   // 仅 GUI 面需要
```
pending 状态照常参拍计费；审核结果在控制台可见。

### 第 3 步 · 终端供广告（最小实现）

```js
const r = await fetch('https://dellai.xyz/ssp/bid', { method:'POST', headers:{'Content-Type':'application/json'},
  body: JSON.stringify({ id:'req-1', at:2, cur:['CNY'],
    imp:[{ id:'imp1', bidfloor:10, ext:{ ad_unit_id:'au_xxx', ad_type:'native', cat:'ai_coding' } }],
    site:{ domain:'your.domain' },
    device:{ ua:'YourTool/1.0', os:'Windows', devicetype:2, w:1920, h:1080 } }) });
const b = (await r.json()).seatbid?.[0]?.bid?.[0];
if (b?.ext.adm_type === 'native_json') {
  const n = JSON.parse(b.adm);            // {title, body, cta, clickUrl, impTrackers}
  // 渲染一行：▸ [赞助] title — body 『cta』；曝光 = GET impTrackers；
  // 点击 = 引导用户浏览器打开 clickUrl（/ssp/click 记账后 302 跳落地页），勿代码内记账。
}
```
联调用测试位 `au_test_native_001` / `au_test_rewarded_001`（恒填充零落账），通过后换真实单元键。
可运行参考：仓库 `sdk/cli-demo/agent-cli-demo.js`（含激励发奖演示 `rw` 命令）。

### 第 4 步 · 验证与对账

- 自检台：https://dellai.xyz/integrity.html（登录后按域名自检）
- 收益对账：`GET /ssp/report`（X-Api-Key: pub_…）→ `payout_cny = gross_cny × 0.70` 逐分对齐
- 每次曝光/点击/转化在 bid_win_log / conv_log 各有一行，可与你的服务端日志逐条核对

## 常见失败

| 现象 | 原因 |
| --- | --- |
| no-fill nbr=2 | 底价过高或无买方出价——先把 floor 设 0 验证链路 |
| no-fill cat_mismatch | 单元请求 cat 与媒体申报品类不一致（必须 ai_coding） |
| 激励 granted=false REWARD_URL_MISSING | 未配发奖通道：联调配 rewardUrl=平台代签中继，生产迁自建 HMAC |
| AD_UNIT_MISMATCH | ad_unit_id 属于别的域名——单元不能跨域混用 |
