# retarget 再营销真实验证剧本（B 档 · 用真实账号跑通）

> 目的：retarget 基建（retarget.js：曝光/转化双向观察 + `campaign_retarget_pool` 受众池 + campaign 级参竞开关）从未被真实流量验证过。本剧本用两个真实账号把「曝光→入池→建 retarget 计划→只对看过广告的设备参竞→结算」全链路跑一遍。
> 账号分工（建议）：**lihuan_3920@163.com = 广告主**（建 retarget 计划、看受众池）；**14363238@qq.com = 媒体**（挂广告位跑量）。两个身份都是真实使用，符合"双角色自证"。
> 全程零额外成本：预算用最小值（¥5–10），跑在自家流量上。

## 前置（5 分钟）

- [ ] 两个账号都能登录 dellai.xyz 对应控制台；
- [ ] 媒体账号（qq）至少有 1 个 approved 广告单元且页面已埋 SDK（现有工具页任一）；
- [ ] 广告主账号（163）至少 1 条 approved 素材（复用 REAL 计划素材即可）。

## 步骤 1 · 先造"看过广告"的设备（163 广告主）

1. 建一条**普通计划**（retarget=0，¥12 CPM，预算 ¥5），投放自家媒体位，正常跑 1–2 小时；
2. 期间用手机/浏览器正常访问挂位页面数次（制造真实曝光）。

**验证点 A（受众池开始进人）**：
```bash
# 广告主登录态或 admin 令牌
curl -s -H "x-admin-token: $ADMIN_TOKEN" \
  "http://127.0.0.1:8080/api/advertiser/retarget-pool?advertiser=<163的广告主名>"
# 预期：pool_size ≥ 1；d1/d3/d7 窗口计数出现数字
```
底层表核对（管理侧）：
```sql
SELECT advertiser, COUNT(*) pool, MAX(last_seen) latest
FROM campaign_retarget_pool GROUP BY advertiser;
```
- ✅ pass：pool ≥ 1 且 last_seen 是刚才的时间
- ❌ 失败排查：`observeExposure` 只在竞价胜出时记录（routes_ssp.js:849）——胜出行有了但池子空 → 查 canonical_id 是否为空（identity_graph 未命中设备），换真实手机浏览器再试

## 步骤 2 · 建 retarget 计划（163 广告主）

1. 复制步骤 1 的计划，打开 **再营销开关（retarget=1）**，窗口默认 7 天；
2. 预算 ¥5，同样投自家媒体位。

**验证点 B（计划配置落库）**：
```sql
SELECT id,name,retarget,retarget_window_days,exclude_audience
FROM adv_campaign WHERE advertiser='<163的广告主名>' ORDER BY id DESC LIMIT 2;
```
- ✅ pass：新计划 retarget=1

## 步骤 3 · 验证"只对看过广告的设备参竞"

1. 用**之前看过广告的设备**（步骤 1 用过的手机/浏览器）刷新挂位页面数次；
2. 再用**一台从没看过广告的设备/无痕窗口**刷新同一页面。

**验证点 C（竞价日志分辨）**：
```sql
-- retarget 计划的参竞只应出现在看过广告的设备上
SELECT w.campaign_id, COUNT(*) wins
FROM bid_win_log w
JOIN adv_campaign c ON c.id=w.campaign_id
WHERE c.retarget=1 AND w.created_at > NOW() - INTERVAL 1 DAY
GROUP BY w.campaign_id;
-- 辅助：无痕设备的请求行里，retarget 计划应无胜出（req 级联查 no_bid 原因更直观，走 /api/publisher/report 未填充诊断）
```
- ✅ pass：retarget 计划竞得 ≥1 次，且竞得对应请求来自旧设备；无痕设备请求无该计划胜出
- ❌ 失败排查：若全站都不竞得 → 查该计划是否 review approved、预算/底价；若"谁都竞得" → retarget 过滤失效（inPool 判定 bug），**这是本验证最可能抓到的真 bug，抓到立刻报修**

## 步骤 4 · 验证转化回填与结算

1. 在旧设备上完成一次转化（页面 generate_success 或任一解锁行为）；
2. 次日看两笔账：广告主扣费明细 vs 媒体收益（两侧应逐笔对上）。

**验证点 D**：
```sql
-- 转化回流挂曝光
SELECT imp_id, campaign_id FROM conv_log
WHERE created_at > NOW() - INTERVAL 1 DAY AND type='conversion' ORDER BY id DESC LIMIT 5;
-- 每条 imp_id 应能命中 bid_win_log 胜出行（此前全站关联率 19/20、16/16）
```
- ✅ pass：转化 imp_id 命中胜出行 + 双端账本该日 diff=0

## Pass 总门

A+B+C+D 全绿 = retarget 从"未验证基建"转正为"已验证基建"，留存策略包规则版（§6.3）随之具备立项条件。
任何一步红 → 按排查点定位后修复重跑，**剧本可无限次重复**（每次清 `campaign_retarget_pool` 中测试设备行即可）。
