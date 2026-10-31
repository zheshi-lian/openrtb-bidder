# 回归网说明（2026-11-01 全量体检修订）

一键入口：`node scripts/run_regression.js`（`--core` 只跑 CORE，`--list` 只列清单）

## 为什么分层

回归脚本此前散在仓库根目录，没有统一入口、也没有"谁必须绿"的定义，造成两个后果：

1. **脚本失效表现为「跑不到」而不是「跑红」。** `verify_media_lib` 就是这样静默失效的：
   P2 规格预校验改造后页面新增 `var CR_SPEC`（在脚本抽取起点之前），Node 里抛
   `ReferenceError`，27 项一项没跑——而它看起来"没报错"是因为没人单独去看它。
2. **依赖外部条件的失败和真 bug 混在一起。** 一堆依赖外网抓取、管理员凭据、真实投放态的
   脚本与纯本地断言同级，红灯时无法判断"代码坏了"还是"今天环境没那个条件"。

## 分层纪律

| 层 | 定义 | 失败处理 |
|---|---|---|
| **CORE** | 纯本地 / 只读断言，不依赖外网、管理员凭据、"当前有真实主体在投" | 任一 FAIL **禁止发布**（退出码 1） |
| **OPTIONAL** | 依赖外网 / admin 登录 / producing=1 主体在投 / 特定环境变量 | 只告警，不影响退出码 |

新增脚本必须声明自己属于哪一层，且 CORE 层不得引入外部依赖。

## CORE 现状（14 套件，509 PASS / 0 FAIL）

| 脚本 | 断言数 | 备注 |
|---|---|---|
| `scripts/check_inline_js.js` | 打印型 | 98 页 / 134 块，以「全部通过」结案，用 `okPattern` 判定 |
| `scripts/verify_nav_ssot.js` | 71 | 导航 SSOT |
| `scripts/verify_dirnav_render.js` | 15 | 三级目录真渲染 |
| `scripts/verify_media_lib.js` | 27 | 素材库（本轮修复） |
| `scripts/verify_campaign_list.js` | 31 | 计划列表 |
| `scripts/verify_supply_trust.js` | 28 | 供给与信任闸门 |
| `scripts/verify_attrib.js` | 25 | 归因基建只读段（`--write` 才写库） |
| `scripts/verify_creative_report.js` | 18 | 素材表现报表 |
| `verify_creative_auto.js` | 24 | **慢，约 110s** |
| `verify_creative_loop.js` | 41 | |
| `verify_growth_p1.js` | 42 | |
| `verify_ltv.js` | 34 | 纯计算 |
| `verify_p2.js` | 18 | |
| `verify_v5_growth.js` | 135 | |

## OPTIONAL 现状与未通过原因

| 脚本 | 状态 | 未通过原因 |
|---|---|---|
| `verify_offline_recharge_auth.js` | ✅ 修复后 PASS | 脚本强制要求显式 `NODE_ENV`，入口已注入 |
| `verify_rule_learning.js` | ❌ 真实断言失败 | 修好模型路径后能跑了：AUC 0.4842 / Bayes 上限 0.7734，达成率 −5.8%，「未学到该规则」 |
| `eval_harness.js` | ❌ 真实断言失败 | ECE(CTR)=0.0856 超过 0.03 门槛（**校准未达标**）；AUC 0.8531/0.8693 达标、provenance=real-db-reallog |
| `smoke_test.js` | ⚠️ 可跑但自身有 bug | 注入 `NODE_ENV`+`TRUST_PROXY_HOPS` 后启动成功；`/api/pacing` 报 campaign not found，且末尾读 `null.hist` 崩溃（smoke_test.js:137） |
| `verify_p0_release.js` | ❌ 凭据 | 第一条「管理员登录 401」，后续 18 条全部是 401 连锁 |
| `verify_real_loop.js` | ❌ 环境态 | 17/1：竞价赢家是 `免费产品运营`（producing=0）→ 三粒度不达标 → charge=0 |
| `verify_reward_loop.js` | ❌ 环境态 | 12/1：同上 |
| `verify_dev_p1p3.js` | ❌ 资金态 | 24/7：A0 前置资金未生效，后续成交 / 出款单 / 收入回传连带为空 |
| `verify_modules_abcd.js` | ❌ 外网 | A 段第 3 步 `UND_ERR_HEADERS_TIMEOUT`（商店元数据抓取） |

## 明确不纳入（破坏性 / 产出型 / 外部付费 / 一次性迁移）

`reset_accounting.js`（重置账务）、`migrate_*`（改表结构）、`accumulate_reallog.js` / `gen_reallog_rule.js`
/ `tag_creatives.js`（灌数据）、`apply_calibration.js`（写校准）、`run_chain.js` / `run_ecpm_demo.js` /
`admin_close_loop.js`（写库）、`export_reallog.js` / `bayes_ceiling.js` / `build_bp*` / `build_bp_deck*`
（产出型）、`scaling_curve.js`（触发 finetune 训练）、`walk_online_live.js`（打公网）、
`walkthrough_prod.js`（打生产且写库）、`walkthrough_test.js`（非断言式）、`e2e_*`（灌数据）、
`bench_bid.js`（含公网压测）、`_check_upstream.js` / `_*_videos.js`（外部服务）、
`intent_agent*.js`（LLM 付费调用）。

## 本轮修复记录

1. `verify_media_lib.js` 补 `var CR_SPEC={}` 桩（提交 `b346f02`）。
2. `verify_rule_learning.js` / `eval_harness.js` / `scaling_curve.js`：模型路径改为「本地副本优先，
   不存在则回退 `../ml-pipeline/models/`」——此前写死 `models/reallog_finetuned.esmm.json`，
   该文件实际由 `finetune` 输出到 ml-pipeline，脚本一启动就 ENOENT 崩。
3. `run_regression.js` 支持 `okPattern`，兼容打印型脚本。
4. OPTIONAL 层按需注入 `NODE_ENV` / `TRUST_PROXY_HOPS`。
