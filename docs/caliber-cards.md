# 口径卡（Caliber Cards）

> 用途：copilot / 新人 / 对客材料的口径事实卡。每张卡必须有代码锚点——口径与代码互相校验，
> 代码改了卡要跟着改（数据策略 P1-4）。卡片按"一句话定义 + 单位 + 常见坑"格式写。

## 1. 钱的双口径（最重要，错一次差 1000 倍）
- **定义**：平台同时存在两种 micros，混用即错。
  - **钱口径（单次曝光 micros）**：`bid_win_log.price_micros`、`adv_ledger.charge_micros`、`daily_spend` —— 换算元 = **/1e6**。
  - **报价口径（CPM micros）**：竞价响应 `price`、`second_price_micros`、`bid_bid_log`、`adv_campaign.target_cpm_micros` —— 换算 CPM 元 = **/1e6**。
- **换算桥**：单次曝光 micros × 1000 = CPM micros。响应里报价 CPM 价落在账本时 **÷1000**（/win 回执用 `cpm*1e6/1000`）。
- **坑**：`CPM(元) = bid_win_log.price_micros / 1000 / 1e6`（= price_micros/1e9）——直接 /1e6 会把"单次曝光"当成"千次曝光"。
- **锚点**：server.js:842-846（双口径声明）、server.js:3410（单次曝光实收 = price/1000 元）。

## 2. 二价清算（second-price）
- **定义**：胜出价按第二高出价（+底价）清算；`bid_win_log` 记应收（served），`adv_ledger` 记实扣（charged），二者可不同。
- **坑**：报表把 served 当 charged、或对账把二者差异当 bug——差异本身是二价的正常产物；异常是 `OVERCHARGED/UNDERCHARGED` 标签。
- **锚点**：routes_reconciliation.js:236（三账口径 note）。

## 3. 对账三本账
- **定义**：同一 imp_id+req_id 对齐三本账：① served=bid_win_log.price_micros（应收）② charged=adv_ledger.charge_micros（实扣，insufficient/billable=0 记 0）③ payout=billing_txn ref='WIN:<req_id>'（媒体计提，expected=round(served×payout_rate)）。
- **锚点**：routes_reconciliation.js:158-240（lines 端点）。
- **坑**：孤儿账本（有扣费无胜出）与漏记（有胜出无扣费）方向相反，修复分别是 repair 与 repair-wins，别混。

## 4. 填充率去重口径
- **定义**：fill = 去重 req_id 的胜出数 ÷ 去重 req_id 的请求数；重放/重试会换 imp_id，按行计数会 >100%。
- **坑**：分子只算 billable=1；有请求无胜出的行必须出（wins=0 是"漏量诊断入口"，不是脏数据）。
- **锚点**：routes_reconciliation.js:478-491。

## 5. country 字段来源
- **定义**：`bid_win_log.country` / `bid_req_log.country` ← 竞价热路径取 `device.geo.country`；`adv_campaign.geo_country` 定向（空=不限）在同一 ctx 上比对（geo_mismatch 过滤）。
- **坑**：定向是"空=全球"，不是"空=中国"；媒体报表 dims=country 已支持。
- **锚点**：bid_kernel.js:112/329-330、server.js:1799/1852、routes_reconciliation.js:375。

## 6. CPM 出价目标 ↔ 竞价策略
- **定义**：adv_campaign.goal ∈ CPM/CPA/OCPI/ROAS，bid_strategy ∈ MAX/TARGET_CPM/TARGET_CPA/AUTO；budget_tuner 每日 03:00 按目标自适应调价。
- **坑**：编辑表单 goal 曾写 OCPV 静默回落 CPM（已修），改 goal 枚举必须前后端同批。
- **锚点**：campaigns.html:215/462、server.js:6828（BudgetAutoTuner）。

## 7. 激励视频发奖口径
- **定义**：完播 → ratio 校验（RW_MIN/MAX）→ S2S 签名发奖；`reward_log.status`=GRANTED / REJECT* / S2S_REJECT*，一次解锁同发 rewarded_granted 与 *_deep_unlocked 两条事件（去重按 sid）。
- **坑**：漏斗按事件数算解锁率会 >100%；媒体报表的完播率用 vast_event 的 quartile。
- **锚点**：routes_reward.js、routes_product_events.js:226。

## 8. 媒体分成与出款
- **定义**：媒体应付（billing_account party_type=publisher）按 ACCRUE 正计提；出款 paid 时负计提冲减（ref='PAYOUT:<id>'）。
- **坑**：出款状态机 pending→approve→paid→终态，重复 paid 已被 409 拦（2026-10-27）；accrue 失败不再静默。
- **锚点**：routes_payout.js:160-190、billing.js accruePublisher。

## 9. 账号作用域 scope
- **定义**：scope 是**数据作用域不是登录名**——广告主=名称、媒体=域名、admin=*；子账号继承父 scope。
- **坑**：把邮箱当 scope 或把 scope 当登录名，是历史开户数据混乱的根源；admin 查询下游数据必须显式指定 domain（不允许拉全站）。
- **锚点**：routes_account_auth.js、routes_reconciliation.js:552-567。

## 10. 归因身份
- **定义**：用户身份用 subject_hash（hash 脱敏，不存明文设备号）；点击链路 al_click → click_id → MMP 回传匹配。
- **坑**：跨端 identity 图谱（identity/:canonical）是设备簇，与 subject_hash 是两层，别在报表混用。
- **锚点**：growth_attrib.js:905（listEvents）、identity 相关 routes。

## 11. 测试链路隔离
- **定义**：三粒度判定任一为测试即整体测试：平台模式（platform_mode）→ 账号 producing_mode（campaign/authorize 开通）→ 计划 is_test。测试行 is_test=1 **不进任何钱报表**。
- **坑**：billing/topup 造的数、demo 计划、沙箱计划都会污染口径——对账与媒体报表必须带 is_test=0 / billable=1 过滤。
- **锚点**：server.js:275-283（resolveEffectiveTestMode）、routes_campaign_env.js。

## 12. 时区与时间窗
- **定义**：日志表时间列 = 服务器本地时间（中国 UTC+8）；dims=hour/day 用 MySQL HOUR/DATE 按**服务器时区**切。
- **坑**：与广告主沟通"今天"时先确认时区；跨时区报表用 adv-report.html 的时区选择（前端换算）。
- **锚点**：adv-report.html perfTz、routes_reconciliation.js dims 表。
