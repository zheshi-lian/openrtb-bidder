# 角色链路 × AppLovin / Pangle 对齐矩阵（2026-10-28）

> 前提：本次全站静态走查 142 页 **0 死链 / 0 死锚点 / 0 装饰按钮**（verify_page_links.js）+ 接线冒烟 124 页 0 缺陷——"链路是否可点通"层面全站干净，本矩阵只回答"流程与体验是否对齐基准"。
> 基准口径：AppLovin（MAX 变现 + AppDiscovery 投放 + Adjustment 归因）；Pangle/穿山甲（CSJ SDK+GroMore 托管聚合，广告主侧走巨量引擎独立产品）。
> 判定：✅ 已对齐 · 🟡 有能力但有差距 · ⛔ 刻意不做（有裁决）· ❌ 缺失。

## 一、广告主链路（vs AppLovin AppDiscovery / vs 巨量引擎）

| 环节 | dellai 现状 | AppLovin | Pangle/巨量 | 判定 |
|---|---|---|---|---|
| 开户 | register.html + 邮箱验证 + 域名/生产授权（campaign/authorize readiness 闸门） | 邮箱+结算账户 | 巨量引擎开户资质审核 | ✅（Pangle 需资质审核，dellai 是 readiness 自助——更轻，代理客户可后置资质） |
| 充值/预算 | 扫码充值→运营核验→入账；计划预算+日预算 | 绑卡自动扣费 | 预充值+账户余额 | 🟡 体验差距：无自动扣费/信用卡通道（支付通道是产品级工程，MVP 期扫码+核验可接受，已在 admin-recharge 有审批台面） |
| 建计划 | campaigns.html：目标 CPM/CPA/oCPI/ROAS + 国家/品类/意图标签 + CSV 导入 + Agent 代建 | AppDiscovery 按 CPI/CPA/ROAS 目标 | 巨量：定向包+出价方式 | ✅ 三家对齐度最高的环节 |
| 竞价参考 | bid-landscape（品类清盘价分布→胜率 50/70/90% 出价）| AppLovin 无公开等价物（黑盒 AXON） | 无 | ✅ 反超（可解释性是卖点） |
| 素材 | creative-batch（AI 批量生成+语料 grounding）+ creative-auto 闭环（自动优选）+ learnings | SparkLabs（playable/视频模板，行业最强） | 巨量创意（模板+程序化） | 🟡 闭环齐但无 playable/视频模板——deferred 已记录 |
| 审核 | 三级审核台 + 规则引擎 + 批量自动过审 | 秒级自动（黑盒） | 机审+人审 | ✅（自动化程度可见可配，优于黑盒信任） |
| 投放优化 | pacing/budget_tuner（每日自动调价）+ 诊断 + Agent 晨报 | AXON 全自动 | GroMore 仅媒体侧自动瀑布 | ✅（广告主侧自动调价在位） |
| 报表 | adv-report（分维度含地域/时段）+ campaign-report + 触达频次 + 增长工作台 | 维度齐 + cohort + LTV | 巨量报表齐 | ✅ 主链路齐；🟡 无留存 cohort（D1/D7/D28 有 growth-cohort 但依赖转化回传量） |
| 结算/对账 | settlement 逐计划账 + statement.csv + 三账对账透明 | 月账单，自助对账弱 | 平台账单 | ✅ 反超（差异化卖点） |

**广告主链路 MVP 判定：已对齐**。剩余差距是支付通道（工程级）与素材模板（量级触发），不是流程缺失。

## 二、流量主/媒体链路（vs MAX / vs Pangle SDK+GroMore）

| 环节 | dellai 现状 | AppLovin MAX | Pangle/GroMore | 判定 |
|---|---|---|---|---|
| 接入 | sdk-guide（多端 SDK 下载+版本校验/升级判定）+ 接入向导 6 步 + 域名 DNS TXT 验证 + ads.txt 自助（生成→校验）+ webhooks 管理 | 5 分钟接入+测试广告位 | SDK 一键+GroMore 自动配置 | ✅（最后一步"测试按钮/验证"已补齐；Pangle 的自动配置是 GroMore 托管层的，dellai 自建 SSP 无此负担） |
| 广告位管理 | ad_units（多形态：原生/插屏/激励/开屏/横幅）+ 底价 + 产品键 + 审核 | ad unit+floor 按国家 | 广告位+代码位+模板渲染 | ✅ 对齐（含分国家底价 waterfall） |
| 广告格式 | 全形态 + 竖屏激励（pub_sdk R8）+ 模板渲染素材 | 全形态+MREC | 全形态+模板 | ✅ |
| 流量分组/定向屏蔽 | 屏蔽广告主（竞价生效）+ 品类品牌安全 + 频控 | 应用/国家分组 | 流量分组 | ✅ 基本对齐；🟡 无"流量分组×底价"组合策略（P3） |
| 变现优化 | waterfall 规则（分国家底价）+ pacing；**无自动调底价** | Auto-CPM 自动瀑布 | GroMore AI 瀑布（核心卖点） | ❌ 唯一实质差距：底价自动优化建议器（roadmap P3：周级建议器，量级触发） |
| 报表 | publisher_report（趋势/下钻 dims 含国家/时段/产品）+ 实时 SSE + 未填充诊断 + 回执对账 | MAX 报表齐 | GroMore 报表+ADN API | ✅ 对齐（未填充诊断 dellai 更强） |
| 结算/提现 | 收款信息+自助提现（审批流）+ 邮箱验证门禁 + 隐私删除 + 域名验证 | 月付（Net-30 级别） | 平台结算周期 | ✅（自助提现+审批留痕对齐；无自动打款——支付通道同上） |
| SDK 数据回传 | user-level ad-revenue API + S2S 宏回传 | impression-level revenue API | ADN Reporting API | ✅ 对齐 |

**媒体链路 MVP 判定：已对齐**，唯一实质差距 = 底价自动优化（等量级），与 AppLovin 对标结论一致。

## 三、运营/平台链路（vs 两家内部后台——均不对外，dellai 反而透明化）

| 环节 | dellai 现状 | 判定 |
|---|---|---|
| 审核（计划/单元/素材三级）+ 规则引擎 + 批量自动过审 | review.html 全量 | ✅ |
| 财务审批（出款/开票/充值核验） | ops_console 财务 tab | ✅ |
| 风控 | 反作弊引擎实时面板（事件/黑名单/阈值）+ 品牌安全 | ✅ |
| 对账修复 | 三账逐行 + 孤儿隔离/补记（dry-run 闸门）+ CSV | ✅ 反超（两家均无同等自助透明度） |
| 健康监控 | KPI + 业务告警 + SLO 断言 + 数据链路心跳（9 表） | ✅ |
| 情报/研究 | ops-intel（SDK 指纹/商店）+ ops-lab（基准/实验） | ✅（AppLovin 对应内部研究，dellai 台面化） |

## 四、C 端免费工具漏斗（dellai 特有获客面，两家无对应物）

free-tools 目录 → 各工具（seo-check/homework/astrology/tarot/ziwei/image-tool）→ unlock 激励（看广告解锁）→ 埋点漏斗（PV→生成→解锁→分享）→ 留资 leads。**判读**：链路代码全通（本次走查确认埋点落库），但漏斗数字（unlock 率/分享率）需 24-48h 真实流量积累后才可评估——这是"待数据"不是"待开发"。

## 五、结论与剩余动作清单

**MVP 对齐判定：三大角色链路均已对齐**（广告主 ✅ / 媒体 ✅ / 运营 ✅ 且对账透明度反超两家）。剩余全部是"量级触发"项，无流程级缺失：

1. 底价自动优化建议器（媒体侧唯一实质差距，P3，量级触发）
2. 支付通道（信用卡/自动扣费，广告主体验最大差距，产品级工程，融资/付费客户出现时立项）
3. playable/视频素材模板（素材量级触发）
4. 流量分组×底价组合策略（P3）

参考：[MAX Monetization](https://www.applovin.com/en/monetization) · [GroMore 一站式变现](https://www.csjplatform.com/supportcenter/28537) · [Pangle global](https://www.pangleglobal.com) · [CSJ Platform](https://www.csjplatform.com)
