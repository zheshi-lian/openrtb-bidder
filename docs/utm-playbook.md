# 公域推广 UTM 分发手册（2026-11-01）

> 用途：自有免费产品矩阵开始公域推广时的渠道参数规范与监控入口。
> 原理：track.js 解析 `?utm_*` 首触点落 app_event（跨会话保留），渠道报表按「首次触点」归因——**同一访客后续所有事件都归到第一次来的渠道**，不重复计数。
> 铁律：**一个渠道一个 utm_source；一次活动一个 utm_campaign；上线后不改名**——改名 = 归因断档。

## 一、渠道参数约定

| 渠道 | utm_source | utm_medium | utm_campaign 示例 |
|------|-----------|-----------|------------------|
| 小红书 | `xhs` | `social` | `tarot-daily-1101` |
| 知乎 | `zhihu` | `content` | `astrology-phase-1101` |
| 抖音 | `douyin` | `video` | `t2v-demo-1101` |
| 百度/SEO | `baidu` | `cpc` / `organic` | `ziwei-brand-1101` |
| 微信（群/公众号） | `wechat` | `social` | `homework-parents-1101` |
| Email | `email` | `newsletter` | `weekly-1101` |
| V2EX/即刻/社区 | `v2ex` / `jike` | `community` | `launch-1101` |

utm_content 可选，放素材位区分（如 `card-a` / `video-15s`）。

## 二、落地 URL 模板（7 个 REAL 计划对应落地页）

模板：`https://dellai.xyz/<落地页>?utm_source=<渠道>&utm_medium=<媒介>&utm_campaign=<活动名>&utm_content=<素材位>`

| 产品 | 落地页 |
|------|--------|
| 塔罗每日一抽 | `https://dellai.xyz/landing/tarot-daily/` |
| 星盘相位 | `https://dellai.xyz/tool/astrology.html` |
| 紫微命盘 | `https://dellai.xyz/tool/ziwei.html` |
| 12 星座站 | `https://dellai.xyz/tool/astro/` |
| 写作助手 | `https://dellai.xyz/tool/writing-assistant.html` |
| 家庭作业本 | `https://dellai.xyz/tool/homework.html` |
| 文生视频 | `https://dellai.xyz/tool/image-tool.html` |

示例（小红书发塔罗）：
```
https://dellai.xyz/landing/tarot-daily/?utm_source=xhs&utm_medium=social&utm_campaign=tarot-daily-1101&utm_content=card-a
```

**与广告闭环的衔接**：公域带来的自然流量走 app_event 漏斗（首次触点归因）；自家广告位带来的点击自带 impid，转化回传 `/api/track/conversion` 已验证逐笔挂到曝光（purchase 19/20、rewarded_complete 16/16、generate_success 5/5 命中胜出行）。两条线在同一张渠道报表里可比。

## 三、监控入口（每日自检三条命令）

```bash
# ① 渠道来源：哪个 utm_source 带来了会话/注册/生成成功（近 7 天）
curl -s -H "x-admin-token: $ADMIN_TOKEN" "http://127.0.0.1:8080/api/apps/telemetry/report?days=7" | python -m json.tool | grep -A6 channels

# ② 自有计划效果：REAL 计划消耗/CTR/转化 + 真人曝光占比
#    浏览器开 /adv-report.html（广告主账号登录），或：
curl -s -H "x-admin-token: $ADMIN_TOKEN" "http://127.0.0.1:8080/api/advertiser/performance?dims=campaign&days=7" | python -m json.tool | head -40

# ③ 平台健康：影子巡检 / PSI / 创意环状态（异常会自动进 alerts，无需每日手动）
```

**看什么**：
- 渠道报表 `channels`：sessions 涨、signups 涨 = 渠道有效；sessions 高 signups 零 = 落地页承接问题，先修页再放量；
- 广告主报表 `human_share`：公域放量后真人占比应稳定——骤降说明渠道有刷量，先停该渠道；
- 转化事件 `generate_success / signup` 进 conv_log 且 imp_id 命中 = 闭环健康（上面已验证）。

## 四、上线前检查单（每次开新渠道过一遍）

1. URL 参数拼写与本文档一致（utm_source 全小写）；
2. 落地页在手机浏览器打开 ≤3s（此前已修 HTML 缓存+悬停预取；CF Browser TTL 待改 Respect origin）；
3. 发出 1 条测试链接 → 30 秒后渠道报表能看到该 source 的 session；
4. 大流量渠道先小预算试 24h，看 human_share 与 signups 再放量。
