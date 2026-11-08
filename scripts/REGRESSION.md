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

## CORE 现状（22 套件，762 PASS / 0 FAIL，2026-11-08 实测）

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
| `scripts/verify_routes_parity.js` | 打印型 | 端点丢失/重复注册 |
| `scripts/verify_growth_correctness.js` | 61 | 增长口径与确认闸 |
| `scripts/verify_ltv_head.js` | 74 | pLTV 独立 head / 金额标签 / 均值校正解码 |
| `scripts/verify_revenue_ingest.js` | 16 | 收入回传可信标签守门 |
| `scripts/verify_ltv_prior.js` | 58 | 价值塔冷启动先验与来源/单位闸（默认关闭） |
| `scripts/verify_ltv_value_effect.js` | 11 | 价值预估口径与真实金额有效性（DB 段不可达时 SKIP） |
| `verify_neural_calibration.js` | 23 | 神经塔校准闸门 |

## 价值预估有效性实测（2026-11-08，对标 Axon 的价值建模）

同一份 game 分组留出集（n=2001，866 付费者，group_leakage=0）上四种解码口径：

| 口径 | MAE | 均值偏差 | Spearman | 结论 |
|---|---|---|---|---|
| Tweedie mean | 5.067 | 1.212× | 0.8223 | **唯一“期望值”可用口径**（出价乘 E[LTV]） |
| ZILN mean | 18.956 | 4.369× | 0.7886 | 重尾上 exp(σ²/2) 爆炸，比常数 baseline 还差 → 禁用于出价 |
| ZILN median | 3.860 | 0.697× | 0.8228 | MAE/排序最好，但 E[value] 被压低 30% → 只用于排序/报表 |
| ZILN calibrated | 5.887 | 1.392× | 0.8228 | 训练集近期 10% 拟合均值校正：偏差 0.70→1.39，MAE 仍优于 baseline |

均值校正必须用**近期窗口**：全训练集拟合 c=4.24 → 留出偏差 2.96×、MAE 12.46（劣于 baseline 7.07）；
近 5%~20% 拟合 c≈1.9~2.0 → 偏差 1.33~1.39、MAE 5.65~5.88。差异来自时间漂移（训练集前半段均值 ¥15.0，
最近窗口 ¥5.5，留出集 ¥4.75）。证据脚本：`ml-pipeline/_exp_value_scale.js`。

真实回流侧（DB 实测）：82 条转化中**可信金额标签只有 1 条（¥6.60）**，其余 81 条来源未标记/联调。
因此 `pLTV` 塔到底层仍只能用先验，ROAS 出价继续被 `roas_gate` 标 `prior_not_model` 并需管理员确认——
这是数据问题，不是模型问题；先攒可信金额标签，再谈第三塔上线。

### 单位闸（2026-11-08 新增）

`pred.pltv_micros` 的语义是**每次转化的期望金额**；游戏先验给的是**每玩家 180 天终身价值**
（$20/player → ¥144）。前者 ¥4.95、后者 ¥144，量纲差 29 倍。即便把游戏先验伪造成
`real-db-reallog`，`ml/ltv_prior.js` 现在也会以 `UNIT_NOT_VALUE_PER_CONVERSION` 拒绝 apply，
只留 shadow 痕迹（`verify_ltv_prior.js` E0a~E0d）。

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
5. **运行期模型准入闸门（2026-11-09）**：新增 `ml/model_gate.js`，在 `neural_bridge.tryInit()` 里
   于打分之前校验「形状 / 来源 / 配套留出评估」。此前 `NEURAL_MODEL` 可以直指任意文件，
   provenance 白名单只回答「能不能算」——实测把 `ml-pipeline` 的 finetune 产物（3 稠密 + 4 稀疏）
   挂上去，是 `real-db-reallog`、白名单放行、快照 `healthy=true`，而 AUC(CTR)=0.5065（随机）、
   LogLoss 1.6166、ECE 0.3908，排序整段垮掉却没有任何告警。现在被拒即【不出价也不留痕】
   （垃圾 raw 分会污染 `neural:*` 校准拟合），`lastReason=GATE_<code>`，启动日志打印期望/实测 spec。
   `baseline_signoff.checkCandidate` 同步改为委托 `model_gate.admit`，CI 门禁与运行期门禁同一套口径。
   验收 A18–A24 在 `scripts/verify_release_gates.js`（67 → 74 条断言）：形状不一致 /
   评估与权重不符（`EVAL_STALE_MODEL`）/ 用训练段自评（`EVAL_SPLIT_MISMATCH`）均被拒，
   同时保留一条正例对照，防止闸门退化成「一律拒绝」。
   闸门同时认两种评估产物命名：`<name>.eval.json`（promote_candidate 写法）与
   `<basename 去掉 .esmm>.eval.json`（eval_harness 的 `--json` 默认值，production 就是这对）。
6. **重训升级包对齐（2026-11-09）**：错位的不是代码 —— `ml-pipeline/preprocess.js` 的 reallog spec
   早已是 v2（9 稠密 + 7 稀疏），真正过时的是 `models/reallog_finetuned.esmm.json`（10 月 10 日的旧档位产物）。
   新增 `scripts/verify_feature_contract.js` 的 C32/C32b 跨仓库断言：训练侧**默认档位**产出的 spec
   必须与线上生产权重逐项一致（含槽位顺序、embedDim、hidden），ml-pipeline 不在位时明确 SKIP。
   据此重训一份候选（训练 0–54000 / 留出 54000–60000，与生产同一留出段、不重训不改权重）：
   `AUC(CTR) 0.7640 / AUC(CVR|click) 0.6316 / ECE 0.0229 / LogLoss 0.5761`
   vs 基线 `0.7629 / 0.6174 / 0.03 / 0.6882` → `model_gate.admit = OK`，
   `promote_candidate.js` dry-run = ACCEPT。产物 `models/candidates/reallog_v2.json`
   仅作证据，未签收，`NEURAL_MODEL` 仍指向 production 权重。
