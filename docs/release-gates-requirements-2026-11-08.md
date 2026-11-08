# 放行前置需求与基线治理（2026-11-08）

## 0. 为什么有这份需求

第三轮独立复核的结论是「工程层可安全接流量，模型能力层未就绪」。当时列出的「放行前还差什么」只是文字清单，
没有落成可执行的门禁，因此存在两个具体风险：

1. **未签收即自动切正赛**：`deploy/env_profiles.js` 三档都写了 `NEURAL_ENGINE=1`，而
   `ml.refitCalibration()` 每 30 分钟自动拟合 `neural:ctr / neural:cvr`；一旦真实样本攒到 200 条，
   `calibration.has()` 变 true，`neural_bridge.predict()` 就会返回可出价概率并覆盖 LR，
   而 `model_baseline.js` 仍声明 `neural_v2.bidding=false`。声明与运行时相反，且没有任何闸门。
   **（此风险已由 R1 实现签收闸门消除；此处保留为立项背景，不再列为 blocker）**
2. **门槛可以靠灌数据点亮**：`v5_labeled / focus_conv` 的计数 SQL 没有排除测试、零金额记账、
   无胜出行的孤儿事件。把 mock 事件写进表就能把进度条刷绿，而模型一行真实特征都没学到。

本文件把每条放行条件定义成**有编号、有验收、有代码落点**的需求，并规定基线被推翻后的处理方式。

口径纪律：`CORE 全绿` 只代表工程回归通过，**不等于可以投产**；能否投产以
`GET /api/ml/snapshot → readiness.production_ready` 为唯一运行时判据。

---

## 1. 单一真值源（SSOT）

| 事实 | 唯一来源 | 不允许出现第二套 |
|---|---|---|
| 能力清单 / 是否签收 / 阻断项 | `model_baseline.js` 的 `capabilities` / `blockers` / `production_ready` | 禁止在别处另写一份「已上线」布尔 |
| 运行时是否允许某通道出价 | `release_gate.js` 的 `allow(name)` | 禁止任何模块直接读 env 当放行依据 |
| 门槛进度 | `ml_readiness.js` 的 `GATES` + `feature_store.neuralPairs()` | 禁止自写 SQL 数出第二个样本数 |
| 紧急收紧 | `config/release_gate.override.json`（**只允许关，不允许开**） | 禁止用运行时文件放宽基线 |
| 签收 / 回滚审计 | `docs/baseline_signoff.log`（JSONL，追加） | 禁止口头签收 |

关键约定：**`capabilities[].state === 'active'` 就是签收凭据**。基线文件是代码，改它需要
`护栏 → 重启 → 快照复核 → 审计记录`，天然不可能「悄悄上线」。

---

## 2. 需求

### R1 运行时签收闸门（P0，本轮实现）

**问题**：见 §0.1。

**做法**
- 新增 `release_gate.js`：`allow(name)` = 基线该项 `state==='active'` 且未被紧急收紧。
  热路径零 I/O（进程启动读一次 + 5s 定时刷新，调用点纯内存）。
- 闸门放在**消费点**，不改 `neural_bridge.predict()` 的既有语义：模型照常产出 raw / 校准概率供留痕与自检，
  但 `bid_kernel.js` 只在 `releaseGate.allow('neural_bidding')` 为真时才用 `np.pctr/np.pcvr` 覆盖 LR。
  理由：`verify_neural_calibration.js` 依赖 `predict()` 在有校准器时返回可出价概率，改生产点会破坏既有回归，
  且会切断「留痕 → 拟合校准器」的样本流（死锁复发）。
- `ml.snapshot().neural.bidding` 同步纳入闸门，保证运行时真值不是假真值。
- `routes_engine_ops.js` 的 `channel_drift` 改用该真值：声明未签收却已在出价 → `ok:false` 告警。

**验收**
- A1 基线未签收时 `release_gate.allow('neural_bidding') === false`，四项 gate 全 `allowed:false`。
- A2 即使 `neural:ctr/neural:cvr` 校准器可用（回归里用 stub 模拟，不灌库），
  `ml.snapshot().neural.bidding` 仍为 false，且消费点 `bid_kernel` 有签收闸门断言 → 竞价不会切到神经通道。
- A3 `/api/ml/snapshot` 返回 `neural.bidding=false`、`channel_drift.ok=true`、`declared_bidding=['lr']`。
- A4 `override.json` 写 `{"neural_bidding":true}` 不产生任何放宽效果；写 `false` 时 5s 内收紧生效。

### R2 正赛开关联锁（P0，本轮实现）

**问题**：`delivery_engine.ON.rank`、`category_affinity.APPLY`、`multi_objective.applyLtvPrior(mode=apply)`
都直接读 env，env 一旦被改（或新环境漏配）就绕开了基线签收。

**做法**：三处统一改为 `env 想开 && release_gate.allow(...)`；环境开关只表达意图，基线才表达授权。

**验收**
- A5 `ECPM_PRIME_RANK=1` 但 `ecpm_prime` 未签收 → `ON.rank === false`。
- A6 `CAT_AFFINITY_APPLY=1` 但 `cat_affinity` 未签收 → `isApply() === false`、`affinityOf()` 恒 1。
- A7 `LTV_PRIOR=apply` 但 `pltv` 未签收 → `applyLtvPrior` 只留 `pltvShadow`、不改 `pred.pltv_micros`。
- A8 四个 env 开关在 `deploy/env_profiles.js` 里仍保持默认关闭 / 双跑，不因本需求被改写成开启。

### R3 门槛样本可信，禁止合成样本凑数（P0，本轮实现）

**问题**：见 §0.2。

**做法（2026-11-08 免费产品数据复核后收紧）**：可信样本谓词的**唯一真源**是
`trusted_sample.js → WIN_FILTER`，四个计数点（`v5_labeled` / `focus_conv` /
`feature_store.neuralPairs()` / `category_affinity.refresh()`）一律用模板变量注入，
禁止各写一份 SQL 条件：
```
WIN_FILTER = COALESCE(w.is_test,0)=0
  AND COALESCE(w.billable,1)=1 AND w.campaign_id>0
  AND COALESCE(w.publisher,'') NOT IN (
        SELECT scope FROM accounts
         WHERE account_class='test' AND scope IS NOT NULL AND scope <> '')
  AND COALESCE(w.publisher,'') NOT LIKE 'demo.%'
  AND COALESCE(w.publisher,'') <> '127.0.0.1:8080'
```
旧三项条件只排除「测试链路 / 零金额 / 无计划」，但 `p1p3-*` 等压测域名在
`accounts.account_class='test'` 里，三项全过 → 7 天 1848 条「可信样本」中
**237 条（12.8%）是压测/演示/回环主体**。`NOT IN` 子查询必须自己排掉 NULL/空 scope，
否则 SQL 三值逻辑会静默丢整行（看起来像「没数据」而不是「条件写错」）。
`/api/ml/snapshot → readiness.sample_policy` 暴露谓词、排除项与修订原因，运维不必翻代码。
`GATES` 每项带 `source` / `excludes` / `sample_note`；`ecpm_shadow` 是内存计数，
标注单 worker 口径、不适用 DB 谓词、不可跨重启累加。

**验收**
- A9 护栏断言三处 SQL 都注入 `WIN_FILTER` / `TRUSTED_WIN` 且源码里没有散落的旧条件；
  `A10_cat_affinity_sql_carries_predicate` 用 mock pool 真跑 `refresh()` 抓 SQL 文本，
  防止「只 require 常量、SQL 没改」这种假修复。
- A10 `readiness.snapshot(true)` 真跑后捕获的 SQL 文本必须含 `account_class='test'` 与 `demo.%`。
- A11 看板 `gates[].excludes` 与 `sample_note` 均来自 SSOT，不出现「可用合成样本」之类话术。

### R4 候选模型训练 / 评估 / 灰度门禁（P1，本轮实现门禁，不伪造训练）

**问题**：`v3_train_19dense` 是 `not_wired`，`ai_signals` 是 `computed_but_ignored`。
放行条件写的是「正式训练并评估 v3/AI 特征权重」，但当前真实带标签样本 3/1000，
**此时去训练就是造假**。所以本轮落地的是「训练产物要上线必须通过哪些门禁」，而不是硬训一个模型。

**做法**：`scripts/verify_release_gates.js` 实现候选权重检查：
- 候选权重必须放在 `models/candidates/`，`NEURAL_MODEL` 不得直接指向它（灰度前）；
- `spec` 形状必须与在线权重严格一致：`nDense / nSparse / fields / denseCols` 逐项比对；
- `provenance` 必须是 `real-db-reallog`；
- 必须配套 `*.eval.json`，且 `AUC(CTR) ≥ 生产基线 0.7629`、`AUC(CVR) ≥ 0.6174`、
  `ECE ≤ 0.03`、`pass === true`，否则拒绝签收；
- 通过后才允许走 R5 签收，且一次只签收一个能力。

**验收**
- A12 形状不一致 / 无 eval / AUC 不达标 / provenance=synthetic 四种候选均被判 `REJECT`。
- A13 `deploy/env_profiles.js` 的 `NEURAL_MODEL` 不指向 `candidates/` 或 `reallog_v3_smoke`。
- A14 当前无候选权重时脚本如实输出 `NO_CANDIDATE`，不算通过也不算失败（未就绪，不是错误）。

### R4b 运行期模型准入闸门（P0，2026-11-09 实现）

**问题**：A12–A14 守的是「候选 → 生产」这条路，但 `NEURAL_MODEL` 允许在启动时直接指向
任意文件，**完全绕开** `models/candidates/`。而 `neural_runtime.load()` 的 provenance 白名单
只回答「这个文件能不能算」，不回答「这段权重是不是在这套特征空间上训的」。

实测反例：把 `ml-pipeline` 的 finetune 产物（3 稠密 + 4 稀疏；在线 `buildRow` 恒输出 9 + 7）
挂上 `NEURAL_MODEL` —— provenance 是 `real-db-reallog`，白名单痛快放行，
`/api/ml/snapshot` 显示 `healthy=true`，而实测 AUC(CTR)=0.5065（随机）、
LogLoss 1.6166（常数基线 0.6885）、ECE 0.3908。**排序整段垮掉，看板全绿** —— 这就是静默降级。

**做法**：`ml/model_gate.js`，在 `neural_bridge.tryInit()` 里、真正打分之前调用：
- 权重 spec 必须与 `models/production.esmm.json` 逐项一致（`nDense / nSparse / fields / denseCols`）；
- `provenance` 必须是 `real-db-reallog`；
- 必须配套 `<权重名>.eval.json`，且 `pass === true`、`AUC(CTR)` / `AUC(CVR)` 不低于生产基线、`ECE ≤ 0.03`；
- 评估产物的 `model` 字段必须指向这份权重本身（防止换了权重沿用旧指标），
  `offset` 必须与生产基线相同（不同留出段的 AUC 不可比，也挡掉「用训练段自评」的虚高）；
- 被拒时**既不出价也不留痕**（错特征空间产出的 raw 分是垃圾，落库会污染 `neural:*` 校准拟合），
  `lastReason = GATE_<code>`，启动日志同时打印期望与实测 spec，60s 后自动重试以支持热替换。
- `scripts/baseline_signoff.js` 的 `checkCandidate` 改为委托 `model_gate.admit`，
  CI 门禁与运行期闸门共用一套判定，拒绝码沿用原字符串。

**职责边界**：能不能算 → `neural_runtime`（provenance + 特征契约）；能不能用 → `model_gate`。
`eval_harness.js` 走 `neural_runtime` 直连，不受闸门限制 —— 否则「先评一份候选」这件事
会被自己要产出的评估产物卡住（鸡生蛋），而离线评估本来就不该进生产路径。

**验收**（`scripts/verify_release_gates.js`，A18–A24）
- A18 生产权重通过运行期闸门（`ok=true`）。
- A19 真实 finetune 产物被拒，码为 `SHAPE_MISMATCH_nDense`（若 ml-pipeline 不在位则用构造的旧形状权重）。
- A20 同一份权重在 CI 门禁与运行期闸门的判决一致。
- A21 子进程真跑：被拒模型 `healthy=false / admitted=false / pctr=null / raw=null`，
  `reason` 以 `GATE_` 开头 —— 证明是「拒绝采用」而不是「静默降级」。
- A22 换了权重却沿用旧评估产物 → `EVAL_STALE_MODEL`。
- A23 用训练段自评（`offset=0`）→ `EVAL_SPLIT_MISMATCH`。
- A24 正例对照：形状/来源/评估全对齐时必须放行，防止闸门退化成「一律拒绝」。

### R5 基线签收 / 演进 / 回滚（P0，本轮实现）

**做法**：`scripts/baseline_signoff.js`
- `--check <gate>`：签收前全量校验（门槛达标、候选模型门禁、无通道漂移、护栏全绿、对应 blocker 可清空），
  只输出 PASS/FAIL 明细，**不改任何文件**。
- `--plan <gate>`：输出要改 `model_baseline.js` 的精确位置（capability state → active、删对应 blocker、
  所有 blockers 清空后 `production_ready=true`、递增 `baseline_id`、追加 `history`）。
- `--record`：仅当源码里该能力确实已是 `active` 且护栏全绿时，追加一条 JSONL 审计；
  源码没改就写日志 = 假签收，脚本拒绝。
- `--rollback <gate> --apply`：写 `config/release_gate.override.json` 把该 gate 置 `false`，
  **不改源码、5s 内生效**；`--clear` 删除收紧项。
- `--history`：打印审计日志。

`model_baseline.js` 增加 `history` / `supersedes`，把被推翻的基线**保留为记录而不是删掉**。

**验收**
- A15 门槛未达标时 `--check` 返回非零 / FAIL，且不会写审计。
- A16 `--rollback --apply` 后 `release_gate.allow()` 变 false，`--clear` 后恢复（恢复仍受基线签收约束）。
- A17 审计日志每行含 `baseline_id / gate / result / evidence / at`，且 `--record` 在源码未签收时拒绝写入。

### R6 观测与 CORE 护栏（P0，本轮实现）

- `/api/ml/snapshot` 暴露 `release_gate`（四项 gate 的 signed/tightened/allowed/reason）与 `channel_drift`。
- 运营大盘显示签收状态与漂移告警。
- `scripts/verify_model_baseline.js` 增加联锁/漂移/审计断言；
  `scripts/verify_release_gates.js` 作为独立 CORE 套件，把 A1–A17 变成可复跑断言。
- `run_regression.js` 的收尾文案已明确「CORE 全绿 ≠ 可以投产」。

---

## 3. 放行清单（逐项可执行，全部满足才可把 `production_ready` 改 true）

| # | 条件 | 怎么验 | 当前 |
|---|---|---|---|
| 1 | 五个门槛达标 | `GET /api/ml/snapshot → readiness.gates_ok=true` | ❌ 5/200, 3/1000, 0/5000, 0/50, 1/10 |
| 2 | 候选权重形状/来源/评估通过 | `node scripts/verify_release_gates.js` | ❌ NO_CANDIDATE |
| 3 | 签收闸门与四项联锁生效 | 同上 + `/api/ml/snapshot → release_gate` | ✅ 本轮实现（默认全关） |
| 4 | 无通道漂移 | `channel_drift.ok=true` | ✅ |
| 5 | 人工复核并改基线 | `baseline_signoff.js --plan → 改 model_baseline.js → --check → --record` | ❌ 未签收 |
| 6 | CORE 护栏 + 重启 + 快照复核 | `run_regression.js --core` / 重启 / 快照 | ✅ 回归代码已就位 |

纪律：门槛靠**真实客户回流**达标，禁止合成样本；不要为了点亮看板硬开
`ECPM_PRIME_RANK` / `CAT_AFFINITY_APPLY` / `LTV_PRIOR=apply`，也不要把 smoke 权重指向 `NEURAL_MODEL`。

---

## 4. 基线被推翻之后应该怎么处理

### 4.1 先承认：基线不是「选一个最强模型」，而是一份可审计的契约

`applink-prod-0` 被推翻的原因不是效果差，而是**它描述了不存在的东西**：把 LR 的 v4 29 维与神经
ESMM 的 9+7 塞进同一个 `BASELINE` 还断言两者一致，并把不存在的 `models/v6.esmm.json` 当成在线模型。
所以「基线被推翻」的正确处理不是换一个模型名字，而是**换基线的定义方式**：

> 基线 = 一套融合口径 + 各通道/能力的收拢状态 + 融合顺序 + 投产判定 + 阻断项 + 变更历史。

### 4.2 五步流程（每次基线变更都要走，不得跳步）

1. **留痕，不删除**：旧基线在 `BASELINE.history` 里标 `verdict:'rejected'` + 原因 + 日期；
   新基线写 `supersedes` 指向它。禁止把被推翻的版本从代码里抹掉（否则下次没人知道为什么改）。
2. **递增 `baseline_id`**：`models/production.eval.json` 的 `baseline_id` 必须同步，
   否则评测产物和基线会各自漂移（上一轮就是这么错的）。
3. **护栏先行**：`node scripts/verify_model_baseline.js` + `verify_release_gates.js`；
   任何一条 FAIL 都不许重启。护栏守护「恰好一个出价通道」「未收拢能力必须如实声明」「签收闸门存在」。
4. **重启 + 运行时复核**：按端口 PID 精确重启 `start_stack.ps1`；
   `GET /api/ml/snapshot` 复核 `neural.bidding / channel_drift / release_gate / readiness`，
   **代码声明与运行时不一致就等于没改完**。
5. **写审计**：`node scripts/baseline_signoff.js --record` 追加 JSONL。

**五步不是流程文档，是机器可校验的约束**（`verify_release_gates.js` 的 M 段）：

| 机制 | 约束 | 断言 |
|---|---|---|
| ① 留痕不删除 | `history` 必须含 rejected、末条 active、id 唯一、`supersedes` 指向前一条 | `M1_history_chain_intact` |
| ② 五步不可跳 | `plan()` 覆盖改能力 / 删 blocker / 改投产位 / 追加 history / 同步 eval / 护栏 / 重启复核 / 写审计；`--check` 拿不到运行时快照一律 fail-closed；`--record` 必须带**重启后**快照证据（服务端 gate `allowed` + 本进程 `allow()` + `baseline_id` 一致 + 无漂移） | `M2_plan_covers_all_five_governance_steps` / `M2_check_fails_closed_without_runtime_snapshot` / `M2_record_requires_restarted_runtime_evidence` / `M2_cli_record_passes_runtime_ctx` |
| ③ 一次一个能力 | 同时 `active` 的 gate 能力 ≤1；`production_ready=true` 必须先清空 blockers；非神经 gate 不被候选权重门禁误挡 | `M3_only_one_capability_signed_at_a_time` / `M3_production_ready_requires_empty_blockers` / `M3_non_neural_gate_does_not_require_candidate` |
| ④ 秒级回滚且只能收紧 | override 写 `true` 一律忽略；删除 override 后必须清掉残留的 `last_error`，否则运维误判仍在收紧 | `M4_rollback_only_tightens` / `M4_stale_override_error_cleared_when_file_removed` |
| ⑤ 口径分离 | CORE 文案区分「发布代码」与「投产」；`publisher` 是域名级、`product_key` 才是产品级；A_internal 自营互换不等于外部付费客户增量；广告位由 `/api/publisher/boot` 下发、零硬编码单元 ID；快照暴露 `sample_policy / product_axis` | `M5_release_wording_separates_code_from_production` / `M5_free_tool_data_not_external_increment` / `M5_cross_product_axis_declared` / `M5_audit_checks_platform_issued_units` / `M5_sample_policy_visible_in_readiness_snapshot` |

② 的实现要点：签收改的是**源码**，服务没重启时运行时仍是旧基线。
`runtimeCtx()` 同时读服务端 `/api/ml/snapshot` 的 `release_gate.gates[name].allowed` 与 CLI 进程的
`gate.allow(name)`，两者都真且 `baseline_id` 一致才允许 `--record` —— 否则就是「纸上签收」。

### 4.3 一次只签收一个能力，且可秒级回滚

- 签收粒度是 `capabilities[].key`，不是「整条基线一键上线」；
- `production_ready` 是**人工签收位**，五个门槛全达标也不会自动变绿（避免「数据够了就自动上线」）；
- 回滚不改代码：写 `config/release_gate.override.json` 把该 gate 置 `false`，5s 内运行时收紧；
  之后再由人工决定是回退基线文件还是保留声明等待修复。

### 4.4 明确不做的事

- 不因为「看板难看」放宽门槛或灌假样本；
- 不因为某次离线 AUC 好看就把 smoke 权重直接指向 `NEURAL_MODEL`；
- 不在 BP / PPT 里把 `shadow_only` / `computed_but_ignored` 写成「已上线」；
  （路演材料按用户安排后面统一改，本轮不动。）

---

## 5. 本轮验收记录（2026-11-08 实跑）

| 检查 | 结果 |
|---|---|
| `node --check`（本轮改动/新建 js） | 全部通过 |
| `scripts/check_inline_js.js` | 112 页 / 162 块全过 |
| `scripts/verify_routes_parity.js` | PASS（`server.js` 内联路由 = 0） |
| `read_lints` | 0 |
| `scripts/verify_model_baseline.js` | **62 PASS / 0 FAIL**（第二轮追加 6 条 SSOT / 历史链断言） |
| `scripts/verify_release_gates.js` | **59 PASS / 0 FAIL**（第二/三/四轮追加 A9/A10/A11、M1–M5、产品维度与反过时断言） |
| `scripts/run_regression.js --core` | **24/24 套件 · 883 PASS / 0 FAIL** |
| 签收回滚 CLI 五条命令 | 全路径实测，见下 |
| 重启后 `/api/ml/snapshot` | 生产档位 + 闸门真值复核一致 |

### 关键实测

- `--check neural_bidding` → `ok:false`、退出码 1、fail-closed 三条失败（门槛未达标 /
  候选权重未过门禁 / 基线源码未签收），`passed` 为「基线护栏全绿」「无通道漂移」。
- `--record neural_bidding` → `REFUSED ... 禁止假签收`，审计日志 `docs/baseline_signoff.log` 保持 `[]`。
- `--rollback neural_bidding --apply` → 写 override 且 `allow=false`；`--clear --apply` → `{}`；
  测试文件已删除，`override_exists=false`。
- **A3 反证**：把 `neural:ctr/neural:cvr` 校准器 stub 为可用且 `NEURAL_ENGINE=1`，
  `neural.bidding` 仍为 `false`、`baseline_signoff=false` → 自动切正赛已堵住。
- `ECPM_PRIME_RANK=1` / `CAT_AFFINITY_APPLY=1` / `LTV_PRIOR=apply` 三种「env 想开」场景，
  真跑结果分别是关闭 / 中性 / shadow（A5/A6/A7）。
- 四类不合格候选权重（形状不符、无 eval、AUC 低于基线、provenance=synthetic）全部 REJECT；
  对齐的候选 ACCEPT；当前 `NO_CANDIDATE` 判为「未就绪」而非失败。

### 运行时真值（第四轮重启后 PID 16056，`is_prod=true` / `platform_mode=production`）

```
neural.bidding=false
bidding_gate={engine_enabled:true, cal_neural_ctr:false, cal_neural_cvr:false, baseline_signoff:false}
release_gate: 四项全部 allowed:false / reason=NOT_SIGNED_OFF_IN_BASELINE
              / override_exists=false / last_error=null
channel_drift={ok:true, runtime_neural_bidding:false, declared_bidding:['lr']}
readiness={production_ready:false, verdict:cold_start, gates_ok:false,
           requires_baseline_signoff:true, bidding_channel:lr}
gates: 5/200 · 3/1000 · 0/5000 · 0/50 · 1/10（5 项均带 source/excludes/sample_note）
readiness.sample_policy: predicate=trusted_sample.WIN_FILTER / 6 条 excludes
                        / product_axis（publisher 域名级 vs product_key 产品级）/ revised_at=2026-11-08
blockers=10（5 条能力缺口 + 5 条未达标门槛；「没有签收闸门」一条已由 R1 修好并删除）
```

### 已知回归适配（非功能回退）

`scripts/verify_ltv_prior.js` 原本测「apply 模式下来源闸/单位闸是否按预期拒绝」。
新增第 4 道闸（基线签收）会把 apply 降级为 shadow，导致 8 条用例假红。
已在该脚本里把签收态 stub 为已签收（58 PASS / 0 FAIL），
「未签收必须降级」的覆盖交给 `scripts/verify_release_gates.js` 的 A7 真跑。

### 第二 / 三 / 四轮追加验收（五机制 + 数据复核 + 口径修正 + 过时原则清理）

| 项 | 结果 |
|---|---|
| `trusted_sample.WIN_FILTER` 真正接入 SQL | `ml_readiness`（2 处）/ `feature_store.neuralPairs` / `category_affinity.refresh`；护栏用 mock pool 真跑抓 SQL 文本，杜绝「只 require 常量」 |
| 五条机制 M1–M5 | 14 条断言全绿，含 `--record` 必须带**重启后**运行时证据 |
| `release_gate` 残留错误 | 删除 override 文件后 `last_error=null`（M4 反证），运行时复核亦为 null |
| `node --check` / `read_lints` | 改动文件全过 / 0 诊断 |
| `verify_routes_parity.js` | 745 端点无丢失无重复，`server.js` 内联路由 = 0 |
| `check_inline_js.js` | 112 页 / 162 块全过 |
| 两道护栏 + CORE | 62/0 · 59/0 · CORE 24/24 · 883 PASS/0 FAIL |
| CLI 复测 | `--check` 退出码 1（3 条 fail-closed + 2 条 passed）；`--record` REFUSED；审计日志与 override 文件均不存在 |
| `scripts/audit_free_product_data.js` | 只读实跑：7 天 2230 请求 / 1886 胜出 / 旧可信 1848 → 新可信 1611（剔除 237，12.8%） |
| 临时文件 | `scripts/_tmp_free_audit.js` 已删，由正式只读审计脚本取代 |
| 第三轮口径复核 | 23 个接 SDK 的页面全部由 `/api/publisher/boot` 下发单元、硬编码 `au_xxx` 单元 ID 0 个；12 个有值 `product_key` / 26 组「产品 × 广告主」/ B_external 胜出 271 次 |
| 两处误判修正 | 撤销「免费工具页广告待决策」与「全部是自己投自己」；`trusted_sample.NOTE / PRODUCT_NOTE`、审计脚本与 §6 同步，跨产品交叉确认有价值 |
| 第四轮过时原则清理 | 删除 / 改写「免费工具页不预埋广告」「深度档免费直接展开」「分享解锁」「先不接广告」「交易系统仍在内测」「非自营开发者仍建议深度免费展开」「demo 自投不算跨主体」等 13 处现行说明；`model_baseline` 删掉已修好的「没有签收闸门」blocker（11→10），护栏改为断言闸门已实现且默认全关；BP / PPT 按此前约定后面统一改，本轮未动 |

---

## 6. 免费产品运营数据分层结论（2026-11-08 复核）

用户问「运营了几天、数据少，按前面的描述这些数据是不是也没用了」。答案是**不是全没用，但不能混用**。
复核脚本：`node scripts/audit_free_product_data.js`（只读、可复跑、不写库、不改页面）。

### 6.1 库内事实（近 7 天）

| 项 | 实测 | 说明 |
|---|---|---|
| 竞价请求 / 胜出 | 2230 / 1886（复核时点，实时递增） | 成交 ¥22.8533（`price_micros/1e6` 单次曝光口径） |
| 旧谓词「可信」 | 1848 条 / ¥22.4495 | 只排 `is_test / billable / campaign_id` |
| 新 SSOT 可信 | 1611 条 / ¥20.4315 | 剔除 237 条（12.8%） |
| `account_class='test'` 主体 | 25 个 | 旧谓词把它们当真实客户 |
| 神经 raw 分（7d） | 38 条，全部可信 | 门槛 200；raw 行数 ≠ `neuralPairs().mature`（还要求 48h 窗口闭合），两种口径别混 |
| v5 有标签行 | 3 | 门槛 1000 |
| 聚焦簇可信转化 / 在投计划 | 0 / 0 | 门槛 50 |
| `conv_log` | 76 条（35 click + 41 conversion） | 全部挂得上可信胜出行；`publisher` 全部 `dellai.xyz`（域名级） |
| `attrib_event` | 6 条，全部 `landing / unmapped / conversion=0 / roas=0` | 转化字典不认，不喂 ROAS / pLTV |
| `product_key` 分布 | 12 个有值 + 1 个空值桶：tarot 651 / astrology 349 / site 187 / ziwei 124 / writing 74 / starcal 26 / t2i 20 / homework 11 …，空值 372 | **产品级维度**；publisher 只有一个域名 |
| 产品 × 广告主组合 | 26 组 | 买方含「免费产品自营/运营」(A_internal)、「星座」(B_external)、test 主体；跨产品交叉真实存在 |
| 按产品拆的转化 | `rewarded_complete` 分布在 starcal / astrology / tarot / ziwei / t2i | 16 条 purchase 的 `product_key` 为空 = 产品归因缺口 |

### 6.2 分层判定

1. **运营 / 工程证据 —— 有效，保留。** 2230 次真实请求、1886 次胜出、41 次站内转化
   （激励完播 19 / purchase 16 / generate_success 6）证明竞价 → 展示 → 回流链路跑通，可对外说「已运营」。
2. **旧口径「可信计费曝光」 —— 有错，已修。** 1848 条里 237 条是压测 / 演示 / 回环主体。
   此前按 1848 写进报告、BP、看板说明的数字一律按 1611 重算；`WIN_FILTER` 是唯一谓词。
3. **跨产品交叉 —— 真实存在、有冷启动价值（修正上一轮误判）。**
   `conv_log.publisher` 全是 `dellai.xyz` **只是域名级归并**，不等于「平台自己投自己」：
   Vercel 星座互动版经 `zodiac_mount.js` 反代到 `ai-zodiac-app.vercel.app`、12 星座静态站、
   塔罗 / 紫微 / 写作 / 美图 / 星历等，都挂在同一个对外域名下，产品身份在
   `ad_units.product_key` → `bid_win_log.product_key`。按 `product_key × advertiser` 拆出
   12 个有值产品、26 组组合（B_external 主体胜出 271 次），B_external「星座」与 A_internal「免费产品自营/运营」互相投放，
   这就是互推网络 / 变现即获客的实际落地，是有价值的交叉证据。
4. **主体归属要分层，不能一把算成外部客户。** A_internal 内部互换 = 冷启动闭环证据；
   A_internal ↔ B_external = 跨主体互换，可对外讲；`account_class='test'` 的买方
   （ops1102adv 等）不算外部客户。所以「有交叉」≠「已有外部付费客户增量」，
   后者仍需独立客户与真钱回流举证。
5. **转化事件通道 —— 两套不是一回事。** `conv_log` 有转化，`attrib_event` 6 条全是
   `unmapped` 且 `conversion/roas=0`；事件字典侧没接上，ROAS 与 pLTV 拿不到这些事件。
   且部分转化 `product_key` 为空，产品级归因仍有缺口。要变成门槛样本必须先补字典并真实回流。
6. **模型投产依据 —— 不足，且不只是「数据少」。** 38/200、3/1000、0/50 全部未达标，
   `production_ready` 仍是人工签收位；把整批数据全算上也不够，更不能拿曝光数冒充训练标签。

结论：**数据没有作废**，工程 / 运营证据与跨产品交叉证据都可用；但「外部付费客户增量」
与「模型放行」是另外两件事：前者按 `account_class` 分层举证，后者看五个门槛与人工签收。

### 6.3 广告接入方式核实（原「口径冲突待决策」作废）

用户口径：看激励视频解锁深度内容没问题，只要广告位是**平台预埋下发**的，不是页面硬编码自己埋的。
核实结果**符合**：

- 页面只声明 `data-placement` 名字（如 `astro_deep_unlock`），
  `ad_unit_id / format / floor / product_key / publishable_key` 由
  `GET /api/publisher/boot?domain=&placements=` 查 `publishers` + `ad_units` 下发；
  `平台.showRewarded` 的激励单元也取自 boot 返回的 `PLACEMENTS`。
- `public/tool/` 下接入 SDK 的页面（含 12 星座页经共享 `astro/app.js` 间接下发）均为 boot 驱动，
  **硬编码 `au_xxx` 单元 ID 的页面 0 个**；只读审计脚本会列出任何例外。
- 激励解锁在 `no_fill / network_error / REWARD_URL_MISSING` 时免费展开，不把深度内容锁死。
- 发奖走同源中继 `/api/astro/reward`（api_key 只在服务端），不是客户端自发奖。

因此**无需移除广告链路**。上一轮把它判成「与 2026-10-23 无广告口径冲突、待产品决策」是误判：
那一轮只按「页面里有没有 `pub_sdk / showRewarded` 字符串」扫描，没有区分
「硬编码单元 ID」与「平台配置下发」。判断标准改为：**是否由 `/api/publisher/boot` 下发单元 +
是否零硬编码 ID**，已写进只读审计脚本（`toolAdAudit()`）与 M5 护栏。

---

## 7. 非规模接线补齐（2026-11-08 第四轮）

用户指令：「除了依赖数据规模的，其他都进行修复和优化，将模型能力层准备好」。
本轮把「代码 / 脚本 / 契约」层面能补的断点全部补齐；**默认档位、四个 gate 与
`production_ready` 一律未动**——接线完成不等于能力签收。

### 7.1 判定口径

「不依赖数据规模」= 不需要真实流量、不需要训练权重、不需要离线评估产物就能验证正确性。
反之（v5 AUC 达标、神经侧新权重、候选 eval、五个门槛）属于数据 / 评估依赖，
本轮只把入口、门禁、护栏和脚本准备好，**绝不伪造权重或指标**。

### 7.2 已落地清单

**① AI 交互特征在线接线（原先只双写留痕、不进在线输入）**

| 文件 | 改动 |
| --- | --- |
| `ml/feature_store.js` | `V5_ONLINE`（`ML_FEATURE_V5_ONLINE=1`）/ `FEATURE_VERSION` / `ACTIVE_FEATURES` / `DIM` / `NAMES` 跟随档位；`normalize()` 保留 `aiSignals`（此前丢掉，是第一处断点）；`computeV5()` 在 35 维档位直接返回 `compute(ctx)`，不再拼成 41 维；导出 `V5_ONLINE / ACTIVE_FEATURES / BASE_DIM` |
| `bid_kernel.js` | 决策上下文 `mlCtx` 带 `aiSignals: imp.ext.ai_signals`（`_ai` 是阶段判定结果，字段名不同不能替代）；缺失时 6 维全 0，冷启动中性 |
| `ml/multi_objective.js` | `load()` 支持 v4↔v5 维度迁移：只认 `BASE_DIM`(29) 与 `BASE_DIM+AI_DIM`(35) 两种已知形状，前缀保留、新段补 0、回退截断，切档不再丢弃在线 SGD 成果 |
| `ml/registry.js` | `ensureDefaults()` 版本跟随 `fs.FEATURE_VERSION` 并刷新库里旧 `v4` 登记；`register()` 的 UPSERT 同步 `version / feature_version`，消除登记表与运行时漂移 |

默认 `ML_FEATURE_V5_ONLINE=0`：决策向量仍是 v4 / 29 维，`checkCandidate` 与基线断言不受影响。

**② 事件 / 归因 / 产品键双向桥**

- `routes_auction.js`：MMP postback 入账也继承胜出行 `product_key`，并按事件字典
  `validateEvent()` 判定 `tier / conversion / roas` 后调 `mirrorToAttrib()`；合成曝光 test 分支
  明确不镜像（无真实胜出行，避免污染双通道对账）。加上此前的站内入口，两个入账入口都接了反向桥。
- `growth_attrib.js`：新增 `productKeyOf(pool, impId)`，`/api/attrib/event` 写 `conv_log` 时同样继承
  产品键（查不到返回空串，绝不猜产品）；`roas` 事件继续由 `mirrorRevenue()` 写
  `user_revenue_event`（带 `imp_id`）。
- `export_reallog.js`：修正「`user_revenue_event` 没有 imp_id」的过时口径，按 `imp_id` 并入
  LTV 标签。**双计纪律**：`mirrorRevenue()` 与 `insertConversion()` 是同一笔收入的两个落点，
  因此只在 `conv_log` 没有可信金额的曝光上补入，补充行数单独计数写进导出日志。CSV 列结构不变。
- `routes_sdk_collect.js`：判定为**不该接镜像**——SDK 行为事件没有 `imp_id`、没有服务端归因窗口
  与去重裁决，直接落转化会造出「没有曝光的幽灵转化」。改为按事件字典回显
  `conversion_events` + `conversion_note`，只观察不写库，并把判断固化进护栏。
- `scripts/backfill_conv_product_key.js`（新）：历史转化按 `imp_id` 精确回填 `product_key`，
  默认只读预览、`APPLY=1` 才写；只填空值、只处理 `type='conversion'`、幂等。

**③ eCPM′ 影子计数跨 worker / 跨重启**

`cache.js` 新增 `shadowStat()` / `shadowStatQuery()`：热路径仍只做内存累加，
与 `skipStat` 共用 30s Redis pipeline 批量 `HINCRBY` 到 `shadowf:{day}`（8 天 TTL）。
查询侧 = Redis 已落盘累计（所有 worker / 历史重启）+ 本进程未刷缓冲，**刻意不叠加
`M.counters`**（那是单 worker 视图，加了会重复计数）；Redis 查询 800ms 超时保护，
不挂住 `/api/ml/snapshot`。`ml_readiness.js` 的 `ecpm_shadow` gate 改用该口径，
并在 `diagnostics.shadow_counter.scope` 标注 `redis_shared / memory_only`——
未就绪时不把单 worker 视图冒充全站样本。

**④ 候选权重入栏 producer**

`scripts/promote_candidate.js`（新）：R4 门禁规则早已实现，但仓库里没有
`models/candidates/`，也没有脚本写产物，`--check neural_bidding` 的 `candidate_ok` 永远 false。
本脚本只把**真实训练 + 评测产物**搬进候选目录：入栏前跑完整 `checkCandidate()`
（形状 / `provenance=real-db-reallog` / `eval.pass` / AUC / ECE），REJECT 不写；落盘后复跑一次；
默认 DRY RUN；不改 production 权重 / eval、不写签收审计、不改 gate；拒绝把 production
权重自身当候选。

**⑤ 基线与护栏同步**

`model_baseline.js`：`channels.lr` 增加 `feature_schema_switch / weight_migration`；
`capabilities` 更新 `v5_ai_35` 并新增 `v5_online_wiring / event_contract_bridge /
ecpm_shadow_shared_counter / candidate_pipeline`；删除过时的「交互特征未进入任何在线模型输入」
blocker，改为如实写明「已接线但开关默认关、AUC 未达标、未签收」；`aliases.v5` 同步；
`checks()` 新增 8 条源码级断言盯住每一处接线。`history` 链与 `production_ready=false` 不动。

护栏新增断言：`verify_contract_ssot.js` [5] 段（9 条）、`verify_model_baseline.js` 第 8 段（7 条，
含 `computeV5()` 真跑 35 维）、`verify_release_gates.js` R7 段（9 条）。

### 7.3 刻意未做（数据 / 评估依赖）

1. **v5 切在线**：需 v5 AUC 达标 + 基线签收，开关默认关；本轮只保证「切了不会丢权重、不会维度错乱」。
2. **神经侧 `ai_*` 列**：路径已重新核实——`ml-pipeline/preprocess.js:122 normDense` 是训练侧；
   `marketing-agent/agent-core/model/neural_cvr.js` 属于另一个仓库（marketing-agent），
   **不是 bidder 的在线神经通道**。bidder 在线是 `ml/neural_bridge.js` +
   `models/production.esmm.json`（v2 spec：7 稀疏 + 9 稠密，无 `ai_` 列）。
   要让 `ai_signals_buildRow` 生效必须训练新权重、产出 eval、走 R4 门禁；
   擅自改 `spec.denseCols` 会让现有 production 权重加载失败。`capabilities` 里该项仍如实为
   `computed_but_ignored`。
3. **候选入栏**：脚本已备好，当前无合格真实产物，不伪造权重 / eval / AUC。
4. **五个门槛**：`neural_pairs` / `v5_labeled` / `ecpm_shadow` / `focus_conv` /
   `cat_affinity_ready` 仍须真实流量累积；本轮只修计数口径，不改门槛数值。

### 7.4 数据库动作（本轮实跑）

- 预览 `backfill_conv_product_key.js` 时发现 `conv_log.product_key` 列**尚未迁移** →
  `convLog.ensure()` 幂等补列 `VARCHAR(64) NOT NULL DEFAULT ''`。这也修掉了写入侧
  `insertConversion()` 因探测不到列而一直走旧 INSERT、产品键根本落不了库的问题。
- `APPLY=1` 精确回填 **47 行**历史转化（astrology 14 / starcal 11 / ziwei 7 / tarot 7 /
  t2i 6 / astro 1 / homework 1）；2 行无胜出行保持空、不猜产品；复核「仍为空但可对齐 = 0」，
  重跑幂等。
- 未执行 `promote_candidate.js --apply`：没有真实候选；防护已实测（production 权重被拒、缺参拒绝）。

### 7.5 验收记录

| 检查 | 结果 |
| --- | --- |
| `node --check`（16 个改动 JS） | 0 错 |
| `read_lints`（16 个文件） | 0 diagnostics |
| `scripts/verify_contract_ssot.js` | 18 PASS / 0 FAIL |
| `scripts/verify_model_baseline.js` | 69 PASS / 0 FAIL |
| `scripts/verify_release_gates.js` | 67 PASS / 0 FAIL |
| `scripts/verify_routes_parity.js` | 745 注册 / 745 唯一，无丢失 / 重复 / 新增；`server.js` 内联 0 |
| `scripts/verify_revenue_ingest.js` | 17 PASS / 0 FAIL |
| `scripts/run_regression.js --core` | **24/24 套件，899 PASS / 0 FAIL** |
| `backfill_conv_product_key.js` DRY RUN + APPLY | 见 7.4 |
| `promote_candidate.js` 防护实测 | production 权重被拒、缺参拒绝 |

顺带修掉一处**上一轮遗留的护栏漂移**：`EXTRA_COLUMNS` 扩出 `product_key` 后，
`verify_revenue_ingest.js` 的 A8 仍写死 `v.length === 3`，导致 CORE 恒红。
已改为断言四个必需列齐全，并增加 A8b 校验 `product_key` 的安全默认值（空串，不猜产品）。
这是护栏没跟业务演进同步，不是产品缺陷。

### 7.6 重启后必须复核的不变式

- `ML_FEATURE_V5_ONLINE` 未设 → `FEATURE_VERSION=v4` / `DIM=29`，唯一出价通道仍是 `lr`。
- `release_gate.gates` 四项 `allowed=false`；`readiness.production_ready=false`，`blockers` 仍 5 条。
- `readiness.sample_policy.product_axis` 存在；`diagnostics.shadow_counter.scope` 存在。
- `baseline.channels.lr.feature_schema_switch` 与 `capabilities.v5_online_wiring` 可见。

### 7.7 重启后运行时复核（8080，本轮实跑）

- 按端口 `OwningProcess` 精确停 PID 16056 → `start_stack.ps1` 幂等重启（脚本内 `node --check`
  预检通过）→ 新 PID 4528，`/health` ok；8081 媒体端与 8442 未受影响。
- `/api/env`：`is_prod=true` / `test_mode=false` / `platform_mode=production`；
  `/api/dsp/active`：`count=1, real_count=1`（无模拟座席）。
- `/api/ml/snapshot`（HTTP 200，admin）：`production_ready=false`、
  `requires_baseline_signoff=true`、`gates_ok=false`、`blockers=10`（5 基线 + 5 未达标门槛）、
  `bidding_channel=lr`、`baseline.ok=true`、`channel_drift.ok=true`、
  `release_gate.baseline_id=applink-prod-1`、四个 gate `allowed=false`。
- `readiness.baseline.channels.lr` = v4 / 29 维且 `feature_schema_switch` 可见；
  `capabilities` 13 项含本轮新增的 `v5_online_wiring / event_contract_bridge /
  ecpm_shadow_shared_counter / candidate_pipeline`。
- `sample_policy.predicate=trusted_sample.js → WIN_FILTER`、`product_axis` 存在；
  `diagnostics.shadow_counter.scope=redis_shared`（共享计数已生效）。
- `ecpm_shadow=0/5000`：共享计数是本轮才引入的，重启前 Redis 无历史累计，这是**真实起点**；
  此后每 30s 刷盘，跨 worker / 跨重启累加，不再因重启归零。不得拿它当成「链路又坏了」。
- 重启后 `verify_routes_parity.js` 仍 PASS（745/745 注册与唯一端点一致，`server.js` 内联 0）。

**结论**：非规模接线已全部补齐并有护栏盯住；模型能力层的剩余缺口是数据 / 评估 / 人工签收，
不是代码缺口。CORE 全绿只代表「可以发布代码」，投产判定仍以
`/api/ml/snapshot` 的 `readiness.production_ready` 为准（当前 false）。

