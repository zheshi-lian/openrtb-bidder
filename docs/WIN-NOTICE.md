# Win Notice 接入文档（SSP-07 · nurl / burl / lurl + /win 调试）

> 适用对象：外部 DSP / 媒体服务端接入方。
> 平台侧实现：`GET /win`（server.js）+ `WIN_MACROS`（OpenRTB 2.6 标准宏）。
> 调试：竞价响应里带出的 nurl/burl/lurl 直接 curl 或浏览器访问即可，落库 `win_notice` 表可查留痕。

## 1. 三种回执

| 类型 | 宏名 | 触发时机 | 用途 |
|---|---|---|---|
| nurl（中标通知） | `k=n` | 竞价胜出 | 对账：DSP 核对自己赢了哪些拍卖、以什么价 |
| burl（计费通知） | `k=b` | 计费时点 | 账单：DSP 侧计费凭证 |
| lurl（曝光/落地） | `k=l` | 曝光发生 | 曝光留痕；点击跳转场景平台会 302 到落地页 |

## 2. 请求参数（query string）

```
GET /win?k=n                          必填，回执类型 n/b/l
       &impid=imp_xxx                 必填，平台曝光 ID
       &price=0.0245                  ${AUCTION_PRICE} 宏替换后的中标价（CPM · 元）
       &reqid=&bidid=&seat=           OpenRTB 请求/出价/席位 ID（留痕用）
       &cid=&crid=                    计划 / 素材 ID
       &pub=&au=                      媒体域名 / 广告单元 ID
       &fmt=gif                       可选：返回 1x1 透明 GIF（供 <img src> 信标用）
```

宏替换：接入方必须在返回给平台的竞价响应里放 nurl/burl 模板（含 `${AUCTION_PRICE}` 等宏），
平台胜出后会替换宏再回调。**若 `price` 参数原样携带 `${...}`（未替换）**，平台按 0 记账并在
`win_notice` 留痕——这是"接入方没做宏替换"的显式信号，排查时先看这个。

## 3. 钱的口径（重要，别算错）

平台内部**两套刻意区分的口径**（见 server.js「统一口径」注释）：

| 口径 | 单位 | 字段 |
|---|---|---|
| **报价（CPM）** | CPM · 元（微元表示） | 竞价响应 `price`、`second_price_micros`、`bid_bid_log`、`target_cpm_micros` |
| **钱（单次曝光）** | 单次曝光 · 微元 | `bid_win_log.price_micros`、`adv_ledger.charge_micros`、`win_notice.price_micros` |

换算：`单次曝光 micros = CPM元 × 1e6 ÷ 1000`（即 CPM ¥1 = 单次曝光 ¥0.001）。
`/win` 的 `price` 参数按 **CPM · 元** 传；平台落库时自动换算为单次曝光 micros。
对外报表同时透出 `price_cpm_cny`（CPM 口径）与 `price_micros`（结算口径），`settle_unit: 'CPM(元/千次)'`。

## 4. 调试方法

```bash
# 1) 模板（放进竞价响应 ext.win / nurl 字段，价格宏留给平台替换）
nurl = "https://your-dsp.example/win?k=n&impid=${AUCTION_IMP_ID}&price=${AUCTION_PRICE}"

# 2) 直接 curl 验证平台侧留痕（模拟已替换宏的回调）
curl "https://dellai.xyz/win?k=n&impid=imp_test_1&price=0.025&cid=61&crid=88&pub=dellai.xyz&au=au_xxx"

# 3) 查留痕（管理员）
SELECT * FROM win_notice ORDER BY id DESC LIMIT 20;
# price=0 且带 ${ 的行 = 接入方未做宏替换
```

## 5. 激励视频发奖：rewardDemo 已废弃（仅限联调）

`pub_sdk.configure({ rewardDemo: { apiKey } })` 会把 **api_key 暴露在浏览器里**，只允许本地联调。
生产接入必须走「同源中继」：`configure({ rewardUrl: '/your/relay' })`，api_key 只存在于你的服务端，
由服务端做 HMAC-SHA256 签名回调平台 `/s2s/reward`（唯一发奖权威）。
平台托管模板：`/api/astro/reward`（星座工具同源中继，可直接复用）。
浏览器侧配置请改用 `publishable_key`（`pk_` 前缀，仅用于行为事件采集鉴权）。

## 6. 相关文档

- OpenRTB 2.6 nurl/burl/lurl 语义：IAB 规范 §7.4
- 平台二价清算说明：docs/PUBLISHER-GUIDE.md、首页「看一次真实竞价」演示
- `win_notice` 表结构：server.js 建表迁移段（imp_id/req_id/bid_id/kind/seat/cid/crid/publisher/ad_unit_id/price_micros）
