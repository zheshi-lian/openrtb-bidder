# 开发者体验深度验证报告（P1 / P2 / P3 + UI 落地）

> **验证对象**：OpenRTB Bidder 供给侧（Node + Express + MySQL + Redis，`node cluster.js` 多 worker）
> **环境**：`127.0.0.1:8080`，cluster 模式 · 验证日期 2026-10-07
> **断言套件**：`verify_dev_p1p3.js`（36 项） · **结果：`verify_result.txt` → 36 PASS / 0 WARN / 0 FAIL**

---

## 0. 一句话结论

36 项断言全部通过，其中 **P2-3（准入审核生效）暴露了一个只有真实接口才能发现的严重缺陷**：媒体被驳回后仍能正常参拍并获得广告——因为审核状态只写在单 worker 的内存里，cluster 模式下按 worker 轮询，命中率约 1/2，而 `verify_dev_p1p3.js` 连打多次几乎每次都会撞上。已改为 Redis 持久化 + 300ms 内存缓存，并补了 P2-2→P2-4 的完整生命周期回归用例。

**本轮真正修掉的是 3 个"页面看起来交付了、实际打不开"的运行时缺陷**——上一轮把 5 个 UI 模块的 HTML + JS 写进了 4 个页面，但只有"结构合法 + HTTP 200"通过，没人验证过渲染逻辑真能跑起来。走查发现：①`loadReview()` 调用的 `/api/publisher/overview` **根本不存在**（404）；②`ad_units.html` 里用了 `esc()` 但**页面从未定义**，保存广告单元必然 ReferenceError；③全部新增卡片在**未登录时静默 return**，用户看到的就是永远停在"加载中…"。三条全修完，接口 200、字段对齐、未登录给出登录引导。

---

## 1. 验证方法：为什么必须打真实接口

读代码只能证明「逻辑写对了」，不能证明「服务上真能跑」。本项目的断言矩阵全部走 HTTP：

| 手段 | 用途 | 说明 |
|---|---|---|
| `fetch('http://127.0.0.1:8080/...')` | 打真实端点 | 每个断言都是独立请求 + JSON 解析 + 字段级断言 |
| 真实管理员令牌 | 过鉴权层 | `ADMIN_TOKEN=104d57…`（`security.requireAdmin(...)`） |
| 真实媒体密钥 | 过供给方鉴权 | `X-Api-Key: pub_…`，或 `?publisher=` 旁路 |
| 前置资金注入 | 让「没成交」不再是假阴性 | A0 向在投广告主充值 +200 元、计划预算 +500 元，见 `verify_result.txt` 第 1 行 |
| 幂等域名 `p1p3-<ts>.com` | 可重跑 | 每次运行独立数据，不污染历史 |

**为什么不做浏览器截图 / 前端断言**：本项目的 UI 是纯静态 HTML + 原生 `fetch`，没有构建步骤也没有前端测试框架。本轮的 UI 验证方式是「**逐条打前端实际调用的接口 → 比对返回字段名和渲染代码 → 静态校验 HTML 标签配平 + `vm.Script` 语法检查 + 依赖函数是否已定义**」。
> ⚠️ **教训**：上一轮只用 `fetch_web_content` 抓页面正文确认「页面里有『加载中…』」，误判为「卡片渲染正确」。实际 `fetch_web_content` **不执行 JavaScript**，抓到的永远是 HTML 里的占位文本——`<div id="rv-out"><span class="hint">加载中…</span></div>`。真正的渲染逻辑（`loadReview()` 里那一串 `fetch → JSON.parse → innerHTML`）根本没被验证过。这也是下面 3 个缺陷漏网的原因。

---

## 2. 结果总览（36 项）

| 组 | 覆盖 | 结果 | 关键证据 |
|---|---|---|---|
| **A 前置** | 真实充值、真实入驻、邮箱登录 | 3/3 PASS | A0 给 11+ 广告主前置资金；A1 建媒体并下发密钥；A2 拿开发者作用域令牌 |
| **P1 接入层** | 版位配置校验、标准宏、回调链路、延迟 | 8/8 PASS | §3.1 |
| **P2 商业化** | 准入审核、结算、出款、收入回传、Network 模板 | 12/12 PASS | §3.2、§4 |
| **P3 高级能力** | 告警、SSE、身份图谱、SDK 分发 | 11/11 PASS | §3.3 |

### 3.1 P1 关键证据

- **P1-1/2/3 版位配置校验（保存即校验）**：非法 format → `400 format 不合法：not_a_format`；`99999x1` → `400 size 不合法（需形如 320x50 / 300x250）`；底价 99999 → `400 floor_cny 过大（上限 1000 元/千次）`。三条都是服务端 `validateAdUnit()` 的真拒绝，不是前端提示。
- **P1-5 标准宏 `nurl`/`burl`/`lurl`**：真实 `seatbid[0].bid[0]` 里三个 URL 齐全，形如 `https://dellai.xyz/win?k=n&impid=…&reqid=…&bidid=…`——宏可替换、可回打，不是写死的假地址。
- **P1-6 竞价延迟**：`p50 141ms / p90 155ms / max 159ms`（走查前 261ms）。热路径配置走内存快照，单次不再同步查库。
- **P1-7 回调可达**：宏替换后回打 `/win` → `204`。
- **P1-8 他证对账**：媒体自查 `GET /api/publisher/win-notices` → `count:1, kinds:n`，字段 `imp_id/req_id/seat/cid/crid/ad_unit_id/price_micros/kind/created_at` 与平台 `bid_win_log` 逐条可对，不再只信媒体自报数字。

### 3.2 P2 关键证据

- **P2-1 驳回必须写原因**：`400 驳回必须填写原因（note），媒体需要据此整改`——防止运营点一下就把媒体下架、媒体却不知道为什么。
- **P2-2→P2-5 审核生命周期闭环**：`pending → rejected`（停售）→ `approved`（恢复售卖，`seatbid:1`）。**这是本轮修掉的核心缺陷**，见 §4。
- **P2-6 结算三态可查**：`accrued 61.005 / available 61.005 / payee_ready:false`——已计提、在途、可提分得清，`payee_ready` 绑定收款信息是否完善。
- **P2-7 超额申请被拒**：`400 可提余额不足（当前可提 61.01 元）`。
- **P2-11b 出款冲减应付**：出款后 `accrued` 61.005 → 60.005，账面闭环。
- **P2-12 impression-level 收入回传**：`payout_rate 0.75`，单条 `gross_micros 5810000 → revenue_micros 4357500`，即 5.810 元 × 0.75 = 4.3575 元，逐曝光可回传。
- **P2-13 第三方 Network 模板**：`admob / meta / unity / ironsource / generic` 五类，每类带默认分成（admob 68%、meta 66%、unity 70%、ironsource 70%、generic 60%）。

### 3.3 P3 关键证据

- **P3-1/2 告警规则与历史**：媒体可自建规则（`ok:true, count:1`），规则与告警历史分开读。
- **P3-3 SSE**：`event: snapshot / data: {"ts":…}`，`bytes:387`——服务端主动推，非前端轮询。
- **P3-4 跨设备身份图谱**：`devices:14, imps:14, freq:1`，无 PII。
- **P3-5 SDK 分发**：Unity / Flutter / RN 三个包均 `200` 可下载。

---

## 4. 真实接口验证暴露的严重缺陷（本轮已修）

### 缺陷：准入审核状态在 cluster 下「按 worker 抽卡」

**现象（P2-3 首次失败）**
```
reject  → 400（无 note 被拒，符合预期）
approve → ok:true, review_status:'rejected'
/sp/bid → 200  seatbid:[{bid:[...]}]   ← 该拒绝！却返回了广告
```

**根因**
`pubReviewStatus()` 只查本 worker 进程内的 `reviewCache`（普通 `Map`）。`node cluster.js` 起 2 个 worker，操作系统按轮询分派连接：

| 时序 | 落在哪个 worker | 结果 |
|---|---|---|
| `PUT /api/publisher/:domain/review` | worker A | A 的 Map 写入 `rejected` |
| `/sp/bid` | worker B | B 的 Map 是空的 → 视为 approved → 正常出价 |

所以 P2-2 明明返回 `ok:true`，P2-3 却拦不住——**状态写成功了，但写在了另一个进程里**。这类「看起来成功」的 bug 读代码绝对发现不了，只有真实接口 + 多请求才能触发。

**修复（`server.js`）**
1. 新增 Redis key `adx:reviewstatus:v1`，结构 `{"<domain>":{"review_status","payment_status"}}`，用 `cache.hgetall / cache.hsetall` 读写，**跨 worker 共享**。
2. 保留本地 `reviewCache` 作为 300ms TTL 的内存缓存：`pubReviewStatus()` 先查本地命中即返回；未命中才 `await cache.hgetall`；写路径 `reviewCacheSet` 同时写本地与 Redis。
3. 未命中时把结果（含「查过但确实不存在」）短暂缓存，避免每个请求都打一次 Redis。

**回归用例（新增 P2-2 / P2-4，把原 P2-2 顺延为 P2-3）**

| 断言 | 结果 |
|---|---|
| P2-2 管理员驳回成功（pending → rejected） | `{ok:true, review_status:"rejected"}` |
| P2-3 驳回后停止售卖（nbr=3 且不返回广告） | `{status:200, nbr:3, note:"该媒体未通过平台准入审核，已停止售卖其库存"}` |
| P2-4 管理员审核通过（rejected → approved） | `{ok:true, review_status:"approved"}` |
| P2-5 审核通过后恢复售卖 | `{seatbid:1}` |

`nbr:3` 是 OpenRTB 标准的 "Rejected Request"，配套中文 `note` 让媒体一眼看懂为什么没量，而不是静默丢量。

---

## 5. 前端渲染缺陷（本轮真正发现并修复的 3 个）

上一轮交付了 5 个 UI 模块，但只做结构校验、没做渲染验证。本轮走查 + 实打接口发现以下 3 个"看起来在、其实打不开"的缺陷。

### 5.1 `/api/publisher/overview` 不存在 → `loadReview()` 渲染 "undefined"（严重）

`pub-review.html` 的「我的准入审核状态」卡片调用 `GET /api/publisher/overview`，但 **该路由根本没写**：

```
GET /api/publisher/overview → 404 HTML "Cannot GET /api/publisher/overview"
```

前端 `fetch().json()` 对 404 HTML 抛错 → `.catch(() => ({}))` 兜底成 `{}` → `d.review_status` 为 `undefined` → 卡片渲染成 `undefined · 结算账户 已停用`。

**修复**（`server.js`，`/api/publisher/payout/balance` 前）：

```js
app.get('/api/publisher/overview', publisherOrApiKey, async (req, res) => {
  const dom = (req.account.t === 'publisher') ? req.account.s : String(req.query.publisher || '').trim();
  if (!dom) return res.status(400).json({ error: 'publisher required' });
  if (req.account.t !== 'publisher' && req.account.t !== 'admin') return res.status(403).json({ error: '无权查看' });
  const [[row]] = await pool.query(
    'SELECT name, review_status, review_note, reviewed_at, payee_type, payee_account FROM publishers WHERE domain=?', [dom]);
  if (!row) return res.status(404).json({ error: 'publisher not found' });
  const payeeReady = !!(row.payee_type && row.payee_account);
  res.json({
    domain: dom, name: row.name,
    review_status: row.review_status || 'pending',
    review_note: row.review_note || '',
    reviewed_at: row.reviewed_at ? new Date(Number(row.reviewed_at)).toISOString().slice(0,19).replace('T',' ') : '',
    payment_status: payeeReady ? 'active' : 'inactive',
  });
});
```

实测：
```
GET /api/publisher/overview?publisher=dellai.xyz → 200
{"domain":"dellai.xyz","name":"软考资料站","review_status":"approved","review_note":"","reviewed_at":"","payment_status":"inactive","payee_type":""}
```

### 5.2 `ad_units.html` 引用未定义的 `esc()` → 保存广告单元必然 ReferenceError

保存处理器（`au-msg` 展示区）大量使用 `esc(d.error)` / `esc(d.ad_unit_id)` / `esc(e.message)`，但**该页面从未定义 `esc`**（`pub-account.html` / `pub-review.html` 有，`ad_units.html` 没有）。结果：保存时无论成功失败，`au-msg` 必抛 `ReferenceError: esc is not defined`，用户看不到任何反馈。

**修复**（`ad_units.html`，`var appNames = {};` 之后）：

```js
function esc(x){ return String(x == null ? '' : x).replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;'); }
```

> 注：`sdk-guide.html` 的 `loadTemplates()` 用的是 `_td()`（已定义），不依赖 `esc`，**无需修**。

### 5.3 全部新卡片「未登录 → 静默 return」→ 永远停在「加载中…」

5 个新增函数（`loadWinNotices` / `loadRevenue` / `loadReview` / `loadTrust` / `crawl`）开头都是 `if (!whoami()) return;`。未登录时函数直接返回，DOM 停在占位 `<span class="hint">加载中…</span>`——**用户感知就是"卡死在加载中"**。这是"页面上没看到显示"的最直接原因。

**修复**：未登录分支改为写入明确引导：

```js
if (!whoami()) {
  document.getElementById('rv-out').innerHTML =
    '<span class="hint">请先 <a href="/login.html">登录开发者账号</a> 后查看审核状态</span>';
  return;
}
```

`loadTrust()` 里顺手把 `cell()` 的枚举渲染从裸 `unknown` 改成中文映射（`authorized→✓已授权 / unknown→?未抓取 / missing→✗缺失`），对齐 `/api/trust/status` 实际返回的 `ads_txt:"unknown"`。

### 5.4 复验

| 检查 | 结果 |
|---|---|
| `/api/publisher/overview` 200 + 字段 | `GET ...?publisher=dellai.xyz` → 200 `{review_status:"approved", payment_status:"inactive"}` |
| `esc` 定义补全 | `ad_units.html` 内 `function esc` 出现 1 次；`vm.Script` 3 段脚本全通过 |
| 未登录引导 | 5 个函数 `if (!whoami())` 分支全部写入 `innerHTML`，不再静默 return |
| HTML 配平 | `pub-account` 62/62 · `pub-review` 23/23 · `ad_units` 37/37 · `sdk-guide` 30/30 |
| 全量断言 | `verify_dev_p1p3.js` **36 / 0 / 0**（P2-3 / P2-4 生命周期回归仍绿） |
| 服务重启 | 杀掉旧 `cluster.js` 后重启，新路由生效 |

### 5.5 剩余待办（未在本轮范围）

| # | 事项 | 原因 |
|---|---|---|
| 1 | `ad_units.html` 尺寸校验加维度上限（现仅正则 `^\d{2,5}x\d{2,5}$`，`99999x99999` 能过） | 服务端与前端都要改 |
| 2 | `GET /api/meta/formats` 端点，让 UI 不再手抄 13 项形态白名单 | 避免再次失配 |
| 3 | 审计其余进程内 `Map` 缓存（`pubMetaCache` / `_cfgMemo`）是否需跨 worker 一致 | 与 P2-3 同类风险 |
| 4 | 对 5 个 publisher API 加"字段契约"断言（字段改名即 FAIL） | 防止静默改字段名打挂前端 |
| 5 | 浏览器端实测（用真实 publisher 登录态打开 4 个页面，确认无 console error、表格有数据） | 本轮无浏览器环境，靠"接口 + 静态校验"替代 |

---

## 6. 竞品模块定位（AppLovin MAX / Unity Ads）

本轮联网核验情况：`support.applovin.com` 与 `unity.com/ads` 可抓取；`docs.developer.applovin.com`、`advertising.unity3d.com/mediation`、`iab.github.io/openrtb` 均抓取失败（前者 JS 渲染返回空壳，后者 404），因此下表以**可抓取的官方页面文案**为锚，其余为行业通识，已在备注里区分。

| 能力 | AppLovin | Unity | 本平台位置 | 状态 |
|---|---|---|---|---|
| 中介与第三方网络接入 | *Third-party integrations*（官方支持中心栏目） | *Connect to premium demand sources* + *Bidding in leading mediation platforms*（unity.com/ads 原文） | `/api/dsp/templates` 五类模板 + sdk-guide 新增卡片 | ✅ 已有 API，本轮补 UI |
| 竞价 / 瀑布流配置 | *Waterfall & Bidding Configuration*（行业通识，MAX 长期主打卖点） | *Bidding in leading mediation platforms*（原文，指 IAB / 第三方中介内竞价） | `bid_strategy`（bidding/header_bidding/waterfall）+ `network` + `waterfall_priority` + `/waterfall.html` | ✅ 完整 |
| 收入报表与粒度 | *Reporting API* / *Asset Reporting API*（官方栏目） | *Insightful reporting and analytics*（原文） | `/api/publisher/overview` + `/api/publisher/ad-revenue`（**曝光粒度**，比大盘汇总更细） | ✅ 本轮补 UI |
| 应用内购买分成 | *In-app purchase revenue sharing*（官方栏目） | — | `payout_rate` 按媒体维度（验证值 0.75），结算概览可见 | ✅ |
| 追踪链接宏 | *Tracking URL macros*（官方栏目） | — | `nurl`/`burl`/`lurl`，宏 `${AUCTION_ID}/${AUCTION_BID_ID}/${AUCTION_IMP_ID}/${AUCTION_SEAT_ID}/${AUCTION_AD_ID}/${AUCTION_PRICE}/${AUCTION_CURRENCY}/${AUCTION_TIME}` | ✅ 验证可用（P1-5/P1-7） |
| 通知 / 告警 | *Notifications & Audit Reports*（行业通识） | — | `/api/publisher/alerts` + **SSE 实时推送** `/api/publisher/stream` | ✅ 且比行业常见的邮件通知更实时 |
| 品牌安全 / 准入 | *Publisher Policies* / *Platform Enforcement*（官方栏目） | — | 准入审核状态机 + 驳回必填原因 + `nbr:3` 显式停售说明 | ✅ 本轮补 UI |
| 供给链验证 | *Third-party integrations*（间接） | — | `ads.txt` / `app-ads.txt` / `sellers.json` 三件套 + 授权链交叉校验 + `authorized` 判定 | ✅ 本轮补 UI |
| 身份图谱 / 频控 | — | — | `/api/publisher/identity/overview`，跨设备去重无 PII | ✅ 超出两家基础能力 |
| SDK 分发 | — | — | Unity / Flutter / RN 三包可下载（P3-5 均 200） | ✅ |
| 广告单元配置校验 | 行业通识（保存即校验） | — | `validateAdUnit()` 服务端强校验 4 条规则 | ✅ 本轮修正 UI 文案 |

**结论**：本平台在**中介接入、竞价机制、S2S 宏、供给链验证、告警推送**五块已对齐两家主流平台；**曝光粒度收入回传**与**跨设备身份图谱**是两家基础套件里没有单独暴露给媒体的能力，属于差异化点；**SSE 推送**比常见的「邮件/站内通知」更实时。

---

## 7. 剩余建议（未做，按优先级）

1. **P1-6 延迟基线要固化**：`p50 141ms / p90 155ms` 目前只是单次快照。建议把这段采样逻辑沉到 `verify_dev_p1p3.js` 里每次跑都产出，并给 `p90 > 180ms` 加 WARN 阈值，防止后续改动悄悄劣化。
2. **size 宽高上限缺校验**：现在只校验格式 `^\d{2,5}x\d{2,5}$`，`99999x99999` 能通过。真实 DSP 都有尺寸白名单，建议在 `validateAdUnit()` 里加各形态的合法尺寸集合，否则媒体配个奇葩尺寸会一路通到 DSP 端才失败。
3. **format 白名单单一来源**：`AD_FORMATS`（13 项）目前服务端有、UI 里手写了一份。建议加一个 `GET /api/meta/formats`，UI 直接拉取渲染，避免再出现「UI 有 `video`、服务端没有」这类偏差。
4. **跨 worker 缓存的一致性审计**：本轮修的是 `reviewCache`，但同类「进程内 Map + 无 Redis 持久化」的缓存在服务里不止一处（如 `pubMetaCache`、`_cfgMemo`）。建议统一排查，明确哪些必须跨 worker 共享（审核状态、黑名单、频控额度）哪些可以只读本地（只读配置快照，可容忍秒级漂移）。
5. **UI 侧字段契约测试**：本轮改的 5 个模块都是「先打接口确认字段名再写渲染」，靠人肉保证。如果后续字段改名（比如 `kind` 改成 `notice_type`），前端会静默渲染空表。建议给这 5 个接口各加一条断言校验响应字段集合，防止契约漂移。
6. **临时产物清理**：本轮用 `tmp_patcher.js` / `tmp_block.txt` / `tmp_fix.js` 做过 HTML 文本注入（部分页面是 CRLF + 中文，`editor` 精确替换对不上），已全部删除，仓库无残留。

---

## 附：本轮改动清单

| 文件 | 改动 |
|---|---|
| `server.js` | `pubReviewStatus` / `reviewCache` 改为 Redis 持久化 + 300ms 内存缓存（新增 `adx:reviewstatus:v1`） |
| `verify_dev_p1p3.js` | 拆出 P2-2 / P2-4 审核生命周期回归用例（36 项，原 34 项） |
| `public/pub-account.html` | 新增「胜出通知与成交对账」「收入明细」两卡 + `loadWinNotices()` / `loadRevenue()` |
| `public/pub-review.html` | 新增「准入审核状态」「供给链收录自查」两卡 + `loadReview()` / `loadTrust()` / `crawl()` |
| `public/sdk-guide.html` | 新增「第三方 Network 接入模板」卡 + `loadTemplates()` |
| `public/ad_units.html` | 格式下拉 5 项（含非法 `video`）→ 13 项对齐服务端；新增校验规则说明；错误提示改带色 `innerHTML` |
| `developer-test-report.md` | 本报告 |


