# AppLink OS 引擎架构总览（2026-11-08）

> 定位：这份文档是**引擎侧唯一的架构入口**。全部结论来自当日只读代码盘点 + 本轮实跑，
> 不引用记忆、不写规划中能力为已上线。路径如未特别说明，均相对
> `d:/训练数据/AI广告/openrtb-bidder/`。
>
> 读法：先看 §2 仓库边界（决定「什么能单独部署」），再看 §4 竞价主链路与 §5 模型层
> （决定「谁真的在出价」），最后看 §9 发布闸门（决定「什么才叫投产」）。

---

## 1. 一句话架构与分层

AppLink OS 是**一个进程内的广告竞价引擎 + 一组外置路由 + 一条离线训练产物链**：

```
  [ 对客层 ]  public/*.html  ── sitemap.js(SSOT) ── console_top / nav / domainnav
                    │  根相对 URL / ?v= 内容哈希 / CF 分层缓存
                    ▼
  [ 接入层 ]  server.js（Express + 全局中间件 + 93 个 routes_*.js）
              /openrtb2/bid (quote-only)   /ssp/bid (真实热路径)
                    │
                    ▼
  [ 决策层 ]  bid_kernel.makeKernel(__K) ── scoreOwnDemand
              候选池 → 定向 → 打分 → 排序 → 二价 → seatbid
              ├─ 主通道：ml/feature_store(v4 29维) → ml/multi_objective(LR)
              ├─ shadow：神经 ESMM / eCPM′ / 品类亲和 / pLTV / v5 35维
              └─ 闸门：release_gate.allow()（四项默认全关）
                    │
                    ▼
  [ 账务层 ]  bid_win_log → flushLog('win') → notifyInternal → adv_ledger / adv_balance
              二价清算(routes_ssp) · 媒体分成(billing_txn) · 对账(routes_reconciliation)
                    │
                    ▼
  [ 数据层 ]  conv_log ↔ attrib_event ↔ user_revenue_event
              export_reallog.js ──► data/reallog_*.csv ──► ml-pipeline（独立仓库）
                                                          │ 训练 / 评测
                                                          ▼
                                              models/candidates/ → checkCandidate
                                                          → baseline_signoff 签收
                                                          → models/production.esmm.json
```

**最重要的一句话**：当前真正参与出价的只有 **LR（v4 / 29 维）一条通道**；神经 ESMM、
eCPM′、pLTV、品类亲和度、v5 35 维全部是 shadow / 估算 / 留痕，任何一项要转正都必须
过 `release_gate` 签收，而四个 gate 默认全关。

---

## 2. 仓库边界与部署单元（本轮收口重点）

三个目录各自独立（bidder 是独立 git 仓库，`ml-pipeline` 有自己的 `.git`，
`d:/训练数据` 还套着父仓库），`marketing-agent` 是第三个实现所在目录。

| 目录 | 职责 | 是否进生产镜像 |
| --- | --- | --- |
| `openrtb-bidder/` | 在线竞价、账务、归因、前端、发布闸门 | **是，且必须能单独跑** |
| `ml-pipeline/` | 离线预训练 / 微调 / 特征预处理 / pLTV head / 训练产物 | 否（离线工具 + 只读产物） |
| `marketing-agent/agent-core/model/` | 历史神经推理实现 `neural_cvr.js` | 否（已被 bidder 内运行时取代） |

### 2.1 收口前的错误边界

```
ml/neural_bridge.js:21  →  ../../marketing-agent/agent-core/model/neural_cvr
neural_cvr.js:10        →  ../../../ml-pipeline/core/ml
```

这是**运行时** require 跨两个独立仓库。单仓库部署时 `neural_bridge.js:22-24` 的
try/catch 只打一条 warn 就回落 LR，看板仍显示「影子留痕正常」——静默失效，最难发现。
另外还有 6 个离线脚本写死 `d:/训练数据/AI广告/...` 绝对路径，
`eval_harness.js` 的默认神经路径也是其中之一，ubuntu runner 上必然 `MODULE_NOT_FOUND`。

### 2.2 收口后的边界（现行）

| 依赖类型 | 处理方式 | 代表文件 |
| --- | --- | --- |
| 在线推理内核 | **逐字 vendor** 进 bidder，SHA256 护栏盯漂移 | `ml/esmm_core.js` ← `ml-pipeline/core/ml.js` |
| 特征归一契约 | **收成仓库内 SSOT**，训练侧逐列比对 | `ml/feature_contract.js` |
| 在线推理封装 | 仓库内，接口与旧实现一致 | `ml/neural_runtime.js` |
| 标量先验产物 | vendor 进 bidder（不含权重，保持物理隔离） | `models/ltv_prior.game.json` |
| 训练器 / 训练产物 | **仅离线工具**只读，仓库外缺位时 SKIP 并标注 | `scripts/verify_ltv_head.js`、`verify_ltv_value_effect.js` |
| 训练 → 生产权重 | 显式 CLI + 门禁，禁止直写 | `scripts/promote_candidate.js` → `baseline_signoff.js` |

原则：**训练与在线分仓库是合理的**（依赖重、数据大、不该进生产镜像）；
**在线推理跨仓库是不合理的**（部署单元 ≠ 代码单元，且无版本锁）。本轮只收后者，不合并仓库。

---

## 3. 启动与装配

- `start_stack.ps1`：等 3306 → `node --check` 预检 → `public/_bump_versions.js` 刷版本戳
  → 拉起 `server.js`(8080) 与 `sdk/media-server/appServer.js`(8081) → `scripts/watchdog.ps1`
  → 可选 `sites/` 的 `next start -p 8442` → 主进程兜底重启。
- **`cluster.js` 已移除**（`start_stack.ps1:39-40`），多实例走 `deploy/ecosystem.config.js` + PM2；
  `server.js` 里 `MODE=worker` / `WORKER_INDEX` 分支是残留兼容。
- `server.js` 装配顺序：`.env` → 模块 require → Express/trust proxy → 全局中间件 →
  `scoreOwnDemand = require('./bid_kernel').makeKernel({...})`（`:429-470`）→ 自有 DSP 注册
  （`:493`）→ 外置路由挂载 → `init()` 内 `CAP_MODULES`（`:2328-2354`）→
  `campaignStore.start` → `express.static('public')` → `app.listen`。
- **23 个 CAP_MODULES** 统一按 `attachPool → initTables → init` 生命周期逐个独立 try/catch，
  单点失败不拖垮其它模块；`ltvModel` 是纯计算模块，循环自动跳过。
- **路由外置已收官**：`server.js` 内联 `app.get/post/...` = **0**，93 个 `routes_*.js` 用
  `.mount(ctx)` 或 `register(ctx)` 工厂注入 ctx，`app.use` 只用于中间件与静态挂载。
  `scripts/verify_routes_parity.js` 与基线清单比对，防丢失/重复。
- 生产档位：`NODE_ENV=production`、`TRUST_PROXY_HOPS=1`（未设则 `server.js` 直接 exit 1）、
  `ENABLE_EXTERNAL_DSP=1`（旧 `ENABLE_EXTERNAL_DSP_SIM` 已删）、`WORKERS=4` 仅对 PM2 生效。
  三档 SSOT 在 `deploy/env_profiles.js`。

---

## 4. 竞价主链路

两个入口语义**不同**，不要混用：

| 入口 | 文件 | 语义 |
| --- | --- | --- |
| `POST /openrtb2/bid` | `routes_auction.js:163` | DSP 报价入口，**不扣预算/余额**（quote-only） |
| `POST /ssp/bid` | `routes_ssp.js:145` | 媒体真实热路径：多 DSP 并发拍卖 + 二价 + 胜出落库扣费 |

`bid_kernel.makeKernel(__K)` 在 `:25-76` 按值解构依赖 —— **新增依赖必须同步
`server.js:429-470` 传参**，否则热路径 ReferenceError 会表现为「全站 no-bid」。

`scoreOwnDemand`（`bid_kernel.js:101`）的完整步骤：

1. 容量/超时（`bidEng.shouldProcess`，`OPENRTB_DEADLINE_MS=300`）→ 请求归一
   （`category_taxonomy.normalizeCat/iabToCats`）→ 身份（`identity.fromOpenRTB`）→
   实时意图（`intent_privacy.resolveToken`）→ AI 交互（`ai_interaction.analyze/observe`）。
2. **候选池**：`campaign_store.getCandidates()`（快照约 3s TTL，启动后需预热）。
3. **定向过滤**：屏蔽广告主 → `no_bid_reasons` 计数 → `category_affinity.affinityOf` →
   geo/格式/素材 → `lrRelevance` → `pacing.gate` → `intent_privacy.logTargeting`。
   每道闸的拒绝原因进 `ext.no_bid_reasons`，避免「0 曝光只能靠猜」。
4. **打分**：`ml.fs.compute(mlCtx)`（v4 29 维）→ `ml.mo.predict` → `ml.mo.applyLtvPrior` →
   `neuralBridge.predict`（只产 raw 留痕）→ 只有 `releaseGate.allow('neural_bidding')` 为真
   才用神经分覆盖 → `ml.mo.bidFor` → `delivery_engine.primeScoreOf`（eCPM′ 影子排序）。
   ⚠ `anticheat` **不在内核**，入口门禁在 `routes_ssp.js:312-380`。
5. **二价清算不在内核**：`routes_ssp.js:722-725`
   `winMicros = min(best.micros, second + 10000)`（CPM micros 口径）→
   `grossMicros = impressionMicros(winMicros)`（单次曝光 micros 口径）。
6. **胜出 → 扣费强顺序**：`enqueueLog('win')` → **`await flushLog('win')`** →
   构造 notifyBody → 进程内 `notifyInternal` → `billing_chain.notifyCore` →
   `INSERT IGNORE adv_ledger`（`uk_imp_req` 幂等）→ 校验胜出行存在（否则 `billable=0` 拦孤儿）
   → 事务扣 `budget_micros / adv_balance / daily_spend`。
   **胜出行必须先于扣费落库**，否则广告照投但永不扣费。

---

## 5. 模型层：谁在出价

| 通道 | 实现 | 状态 |
| --- | --- | --- |
| **LR v4 / 29 维** | `ml/feature_store.js` + `ml/multi_objective.js` + `ml/calibration.js` | **唯一 `bidding=true`** |
| 神经 ESMM（7 稀疏 + 9 稠密） | `ml/neural_bridge.js` → `ml/neural_runtime.js` → `ml/esmm_core.js` | shadow / 留痕；需 `NEURAL_ENGINE=1` + 两条 `neural:*` 校准曲线 + `release_gate` 四者同时成立 |
| v5 / 35 维（+6 AI 特征） | `ml/feature_store.js` 的 `ML_FEATURE_V5_ONLINE` | 代码已接线，**默认关**，切在线须 AUC 达标并签收 |
| eCPM′ 排序 | `delivery_engine.primeScoreOf` | shadow 双跑（Redis 共享计数，`0/5000`） |
| pLTV | `ltv_model.js`（规则版）+ `ml/ltv_prior.js`（标量先验） | `estimation_only`，**禁用于账单/赔付** |
| 品类亲和 | `category_affinity.js` | shadow，须 `cat_affinity_ready` 门槛 |

**闸门三者关系**：
`model_baseline.js` 是声明式 SSOT（channels / capabilities / blockers / `production_ready=false`）；
`release_gate.js` 是运行时唯一放行点（override 5s 刷新，**只准收紧不准放宽**）；
`scripts/baseline_signoff.js` 是签收 / 回滚 CLI（`checkCandidate` 校验形状、
`provenance=real-db-reallog`、`eval.pass`、AUC、ECE）。

`ml_readiness.js` 把 5 道门槛（`neural_pairs 200 / v5_labeled 1000 / ecpm_shadow 5000 /
focus_conv 50 / cat_affinity_ready 10`）与 blockers 汇入 `/api/ml/snapshot`
（`routes_engine_ops.js:94-109`）。**CORE 全绿只代表可以发布代码；
模型能否投产以 `readiness.production_ready` 为准**，两者不是一回事。

---

## 6. 数据闭环

```
imp.ext.ai_signals ──► ai_interaction ──► bid_win_ai_feature ─┐
胜出行 ──► bid_win_log ─────────────────────────────────────┤
转化 ──► conv_log ⇄ attrib_event（INSERT IGNORE，绝不双计） ─┤
收入 ──► user_revenue_event ──► pLTV 标签 ───────────────────┤
                                                              ▼
                                            export_reallog.js → data/reallog_real.csv
                                                              ▼
                                   ml-pipeline：preprocess / finetune / eval / ltv_head
                                                              ▼
                                   models/candidates/<name>.json + .eval.json
                                   （scripts/promote_candidate.js，带门禁）
                                                              ▼
                                   baseline_signoff --record（人工签收）
                                                              ▼
                                   models/production.esmm.json
```

口径纪律：
- `conv_log_schema.js` 是转化写入 SSOT；`EXTRA_COLUMNS = ['currency','fx_source','source','product_key']`。
- `product_key` 从胜出行继承（站内 / MMP / 归因三个入口一致），历史行由
  `scripts/backfill_conv_product_key.js` 按 `imp_id` 精确回填。
- `roas=true` 事件由 `growth_attrib.mirrorRevenue()` 写 `user_revenue_event`；
  `export_reallog.js` 按 `imp_id` 补入 LTV 标签时**与 conv_log 去重**（同一笔收入两处落点，
  叠加会让 pLTV 翻倍）。
- `routes_sdk_collect.js` 的 SDK 行为事件**刻意不镜像**转化：没有 `imp_id`、没有服务端归因
  窗口与去重裁决，落了就是「没有曝光的幽灵转化」。
- 训练产物**禁止直写** `models/production.esmm.json`（`package.json` 的 `finetune:real`
  已改到 `models/candidates/`，`verify_feature_contract.js` C22/C23 盯住）。

---

## 7. 账务与信任层

- **两套金额口径必须分清**：报价 / `target_cpm_micros` / 胜出宏 = **CPM micros**；
  `bid_win_log.price_micros` / `adv_ledger.charge_micros` / `daily_spend` = **单次曝光 micros**。
  `impressionMicros(p) = max(1, round(p/1000))`（`server.js:682-686`）。
  对外 adapter 读错口径会差 1000 倍。
- 三本账：`bid_win_log`（胜出事实）、`adv_ledger`（广告主扣费，唯一键幂等）、
  `billing_txn`（媒体分成计提）。`routes_reconciliation.js` 做应收 vs 已投放 vs 分成三方对账，
  孤儿行单列 `ORPHAN_LEDGER`。
- 反作弊在 `routes_ssp.js` 入口（`anticheat.check` → human/suspect/bot/internal），
  win 行带 `acVerdict`。
- 归因入向：`routes_mmp.js`（MMP 向导 + secret/ip_allow）、`routes_auction.js` 的
  `/api/track/mmp-postback`（以 `bid_win_log` 为唯一事实源，无曝光直接拒）、
  `routes_attribution_console.js` 的 SKAN postback（Apple 无令牌，凭据是 ECDSA 签名）。
- 双通道对账：`routes_attrib.js` 对比站内埋点与 MMP 回传，按 `imp_id` 求
  both / site_only / mmp_only。

---

## 8. 前端与静态层

- `public/sitemap.js` 是导航**唯一事实源**（一级角色面 / 二级域 / 三级 links），
  三个渲染器只读它：`console_top.js`（控制台顶栏）、`nav.js`（官网顶栏 + Demo 目录）、
  `domainnav.js`（三级 pill，一律一横排）。
- `design.css` 是全站设计系统（CSS 变量唯一令牌源）；`growth.css` 是增长看板 5 个三级页共用。
- 缓存分层：带 `?v=` 内容哈希的 JS/CSS → 一年 immutable；HTML → 短 TTL + SWR；
  `/openrtb2/bid`、`/notify` 等热端点 → `no-store`。
  `public/_bump_versions.js`（启动前实际执行）与 `scripts/ui_version.js`（离线工具）刷哈希；
  `?v=stable` 走 302 指针，只缓存 1 小时。
- 运维事实：HTML 改动即时生效；JS/CSS 被 CF 边缘缓存，普通刷新可能拿到旧版，
  验证要 Ctrl+F5 或 purge。

---

## 9. 发布闸门与投产判定

```
改代码 → node --check → verify_routes_parity → CORE 回归 → 重启 8080
   → /api/ml/snapshot 复核（production_ready / blockers / gates / sample_policy）
                                    │
                                    ▼  仅当数据门槛达标 + 人工签收
                         baseline_signoff --record（需重启后运行时证据）
                                    ▼
                         release_gate.allow(name) = true（一次只签一个能力）
```

不变式：`production_ready=false` 直到 `blockers` 为空；四个 gate 默认 `allowed=false`；
rollback 只准收紧；一次只签收一个能力。`scripts/verify_release_gates.js` 与
`scripts/verify_model_baseline.js` 把这些规则做成源码级断言。

---

## 10. 关键不变式与护栏位置

| 不变式 | 护栏 |
| --- | --- |
| 路由零丢失 / 零重复 | `scripts/verify_routes_parity.js` |
| 导航 SSOT 一致性 / 一横排 | `verify_nav_ssot.js`、`verify_dirnav_render.js` |
| 唯一出价通道 / 无人工先验乘子 | `scripts/verify_model_baseline.js` |
| 签收闸门 / 四项开关联锁 / 可信样本 / 候选门禁 | `scripts/verify_release_gates.js` |
| **特征契约 / vendor 快照 / 零跨仓库运行时依赖** | **`scripts/verify_feature_contract.js`** |
| 事件字典两本一致 / 金额双口径 | `scripts/verify_contract_ssot.js` |
| 胜出日志 23 列形状 | `scripts/verify_win_log_shape.js` |
| 神经校准与影子留痕 | `verify_neural_calibration.js` |
| 内联 JS 语法（全站） | `scripts/check_inline_js.js` |

`scripts/run_regression.js --core` 汇总 25 个套件；CI（`.github/workflows/ci.yml`）
跑语法体检 + 四个纯本地护栏，`model-gate.yml` 跑特征契约护栏 + 离线评测门禁。

---

## 11. 本轮架构收口清单（before → after）

| 问题 | before | after |
| --- | --- | --- |
| 在线神经推理位置 | 跨 `marketing-agent` + `ml-pipeline` 两个仓库 require，缺位静默回落 LR | `ml/neural_runtime.js` + `ml/esmm_core.js`（逐字 vendor）+ `ml/feature_contract.js`，全在 bidder |
| 稠密特征归一 | 在线 `normDense` 只认 `bid/hour/crowd`，**6 列恒 0**（生产权重 9 稠密） | 契约 19 列归一，训练侧与在线侧逐列比对；`verify_feature_contract.js` C15 真跑断言后 6 列非 0 |
| 生产权重写入 | `npm run finetune:real` 直接 `--out models/production.esmm.json`，绕过门禁与签收 | 输出到 `models/candidates/`，须走 `promote_candidate.js` + `checkCandidate` + 签收 |
| 本机绝对路径 | 6+ 处 `d:/训练数据/AI广告/...`（含 CI 会跑的 `eval_harness.js`） | 全部改 `__dirname` 相对 / env 可覆盖；C29 断言清零（归档镜像除外） |
| CI 触发路径 | `model-gate.yml` 的 `paths: ml-pipeline/**` 在 bidder 仓库永不命中 | 改为 `ml/**` / `models/**` / 评测器 / 候选脚本，并新增 standalone 契约护栏步骤 |
| CORE 跨仓库绑定 | `verify_ltv_head.js` 缺 `ml-pipeline` 就 `exit(2)`；`verify_neural_calibration.js` require 仓库外；`verify_ltv_prior.js` 直读仓库外产物 | `verify_neural_calibration` 改本地运行时；标量先验 vendor 进 `models/`；`verify_ltv_head` 双模式（`STANDALONE_SKIP` 显式标注，runner 汇总提示「SKIP ≠ 全绿认证」） |
| 基线运行时读仓库外源码 | `model_baseline.js` 在 `/api/ml/snapshot` 读 `../ml-pipeline/preprocess.js` | 改读仓库内 `ml/feature_contract.js`，单仓库部署不再恒红 |

**刻意没有做**（保持合理分离）：不合并三个仓库；不把训练器 / 训练权重拷进在线仓库
（只搬标量先验与逐字推理内核快照）；不改默认档位、不开任何 gate、不动 `production_ready`。

---

## 12. 已知风险与下一步

按风险排序：

1. **钱口径双轨 + 胜出/扣费强顺序**（`server.js:676-686`、`routes_ssp.js:840-858`）：
   任何单位或顺序回归都会直接造成账实不符，是唯一「一改就出事故」的地方。
2. **放行真值分散**在 `model_baseline` 签收、`release_gate` override、`NEURAL_ENGINE`、
   两条 `neural:*` 校准曲线、`ml_readiness` 五道门槛之间，容易出现「声明未开、运行时悄悄开」。
   建议把 `ml/index.js:204-207` 的 `neural.bidding` 判定收敛成单一函数并加运行时断言。
3. **训练侧与在线侧仍是两份源码**：契约已收进 bidder，但 `ml-pipeline/preprocess.js`
   仍是独立实现，靠 C25/C26 静态文本比对 + C27 哈希快照盯漂移。
   长期应让训练侧直接 require 契约包（或发布 npm 私有包），把文本比对升级为版本化校验。
4. v3 AI 特征权重（`9 稀疏 + 19 稠密`）与生产权重（`7+9`）形状不同，
   `ai_signals_buildRow` 仍 `computed_but_ignored`；转正需要真实 reallog 训练 + eval + 签收，
   属数据/评估依赖，不是代码缺口。
5. `cluster.js` 已移除但 `server.js` 仍有 worker 分支残留；`sites/`(8442) 是独立站点，
   与 8080 引擎无运行时耦合，但启动脚本会顺带拉起，排障时要区分。

---

## 13. 验收记录（2026-11-08）

| 检查 | 结果 |
| --- | --- |
| `node --check`（19 个改动 JS） | 0 错 |
| `scripts/verify_feature_contract.js` | 31 PASS / 0 FAIL（含在线推理真跑、后 6 列非 0、内核哈希一致、单仓库 SKIP 分支真跑） |
| `scripts/verify_model_baseline.js` | 69 PASS / 0 FAIL |
| `scripts/verify_release_gates.js` | 67 PASS / 0 FAIL |
| `scripts/verify_routes_parity.js` | 745 注册 / 745 唯一，无丢失 / 重复；`server.js` 内联 0 |
| `verify_neural_calibration.js`（改用本地运行时后） | 26 PASS / 0 FAIL |
| `scripts/run_regression.js --core`（完整布局） | **25/25 套件，930 PASS / 0 FAIL** |
| 模拟单仓库 CORE（`LTV_HEAD_STANDALONE=1`） | 25/25 套件，861 PASS / 0 FAIL；`verify_ltv_head` 显式 `STANDALONE_SKIP`，runner 汇总提示「SKIP 不等于全绿认证」 |
| `read_lints`（20 个改动文件） | 0 diagnostics |
| 重启后 `/api/ml/snapshot` | 见 §13.1 |

### 13.1 重启复核（本轮实跑）

- 按端口 `OwningProcess` 精确停 PID 4528 → `start_stack.ps1` 幂等重启（脚本内
  `node --check` 预检通过）→ 新 PID 12552，`/health` ok；8081 媒体端 / 8442 未受影响。
- `/api/env`：`is_prod=true` / `platform_mode=production` / `test_mode=false`。
- `/api/ml/snapshot`（HTTP 200，admin）：`production_ready=false`、`blockers=10`、
  `gates_ok=false`、`bidding_channel=lr`、`baseline.ok=true`、`channel_drift.ok=true`、
  `release_gate` 四项 `allowed=false`、`sample_policy.product_axis` 存在、
  `diagnostics.shadow_counter.scope=redis_shared`、`channels.lr = v4 / 29 维`。
- **本轮最关键的一条运行时证据**：
  `d.neural = { enabled:true, traceable:true, healthy:true, bidding:false,
  bidding_gate:{ engine_enabled:true, cal_neural_ctr:false, cal_neural_cvr:false,
  baseline_signoff:false } }` —— 换成仓库内 `neural_runtime` 后，8080 里神经塔**真的加载
  成功**（`healthy=true`，不再是静默回落 LR），但仍严格 shadow、不参与出价。
  启动日志出现 `[neural_bridge] 离线预训练权重已接入在线出价: ...models/production.esmm.json`，
  `server_8080.err` 无 `Error / MODULE_NOT_FOUND / Cannot find`。日志里的中文乱码是
  PowerShell 5.1 按 GBK 读 UTF-8 日志的显示问题，不是内容错误。
- ⚠ 日志措辞「已接入在线出价」由 `NEURAL_ENGINE=1` 触发，但 `release_gate` 全关时
  `bid_kernel.js:521` 不会采纳神经分。**判断是否出价只看 `neural.bidding`**，
  快照自带的 `last_reason_note` 也写明「`last_reason` 只是诊断码」。
  这正是 §12 风险 2「放行真值分散、声明与运行时措辞容易误读」的实测例子。
- 重启后 `scripts/verify_routes_parity.js` 仍 PASS（745/745 注册与唯一端点一致，
  `server.js` 内联 0）；`read_lints` 对 20 个改动文件 0 diagnostics。

**结论**：P0/P1 收口已落地并有护栏盯住；默认档位、四个 gate 与
`production_ready` 一律未动。CORE 全绿只代表「可以发布代码」，投产判定仍以
`/api/ml/snapshot` 的 `readiness.production_ready` 为准（当前 false）。
