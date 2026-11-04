# AppLovin 对标缺口 → 需求定义（2026-11-04）

> 来源：`docs/applovin_gap_analysis_2026-11-04.md` §五。每条需求=可排期单元，给出现状证据、范围边界、验收标准、预估工时与触发条件。排期原则沿用 [[楔子优先]]：优先做能推商业化与数据飞轮的件。
> 状态三类：**可立即排** / **待触发**（有前置条件）/ **待拍板**（等用户裁定参数）。

## 汇总

| ID | 需求 | 优先级 | 预估 | 状态 | 一句话验收 |
|---|---|---|---|---|---|
| REQ-G1 | 底价自动优化建议器（MAX Auto-CPM 等价） | P2 | 1.5–2 天 | ✅ 已实现 2026-11-04 | 建议有证据、一键采纳、>50% 变动二次确认 |
| REQ-G2 | SKAN ECDSA 验签启用 | P1 | 0.5 天 | ✅ 已实现 2026-11-04（16/16 测试；真钥待 Apple 开发者账号——用户暂未注册，触发条件=接 iOS 流量时办理；⚠11-04 追加收敛：无钥期未验证回传已封闭不写 conv_log，只留痕 skan_postback） | 无效签名被拒留痕、有效签名入库、无密钥不 crash |
| REQ-G3 | 归因回传凭据强校验切换（CONV_REQUIRE_AUTH） | P2 | 0.5 天+观察周 | 待触发（11-04 实测 5 天 18 笔 < 50 门槛、匿名占比 50%，端点已有 routes_conv_auth.js，继续观测） | 阈值达标才切、切换后转化无损、可一键回滚 |
| REQ-G4 | user-level ad revenue API（对标 MAX User-Level API） | P1 | 1–1.5 天 | ✅ 已实现 2026-11-04 | 曝光级→用户级标准接口，MMP 可直连，对账与 bid_win_log 一致 |
| REQ-G5 | OpenAPI 机器契约（openapi.yaml） | P1 | 1.5–2 天 | ✅ 已实现 2026-11-04 | yaml 通过校验器、抽查端点与实现一致、MCP tools 同源 |
| REQ-G6 | MMP 集成补 Branch | P3 | 0.5 天 | 待触发 | self-test 过、test-event 端到端 |
| REQ-G7a | MCP 阶段③「agent 半自动出价」（create_campaign+get_report） | P1（战略） | 2–3 天 | ✅ 护栏落地 2026-11-04（用户拍板：零门槛+单 agent 日预算帽 ¥50/天+仅 AI 原生位；mcp/server.js 三工具已由并行会话包装 928f4be，护栏参数校验前置，env 旋钮 APPLINK_AGENT_DAILY_CAP / APPLINK_ALLOWED_FORMATS） | 外部 agent 可带预算上限开户投放、逐笔可对账 |
| REQ-G7b | 外部流量配套（BD 动作，非单点开发） | — | — | BD | 目标 N 家外部媒体上线（指标，非交付物） |

开发总量（G1–G6）：约 5.5–7.5 天。G7a 是生态解锁件，与其余无代码依赖，仅 G5 是其前置。
**2026-11-04 实施记录**：G1/G2/G4/G5 当日全部落地并重启验证（`_test_skan_verify.js` 16/16、`_audit_openapi.js` 0 error、`verify_real_loop.js` 18/18；G4 与 publisherReport 聚合口径逐分对齐 3504 行/41004388 micros）。G1 台面=waterfall.html 第⑤卡（管理员可见，媒体账号 403 自动隐藏）；G1 裁决修正：ad_unit_id 全链为字符串（au_*）非 INT。

---

## REQ-G1 底价自动优化建议器（floor-advisor）

**对标缺口**：MAX Auto-CPM 按网络实测 CPM 自动调底价；dellai 的 `waterfall_rules` 分国家底价（floor_cny，server.js:1898-1909）纯手工维护。10-27 起 P3 维持，本条升格为需求（工程小、是流量主价值点）。

**范围**：
- IN：周级 cron 建议器（**只建议不自动改**）；输入=publisher report 按 network×country×format 聚合的实测 CPM/win 率（bid_win_log）；输出落 `floor_suggestion` 表（现值/建议值/近 7 天 win%/eCPM 证据条目）；waterfall.html 台面列表+一键采纳（写 waterfall_rules+审计日志）；默认 dry-run。
- OUT：全自动改 floor（刻意不做：MAX 全自动在小样本下会震荡）；A/B 瀑布（维持砍决）。

**验收**：
1. 每条建议带证据字段（win%、现 floor、样本量），非黑盒；
2. 采纳动作写审计（沿用 budget_tune_log 模式）；
3. 建议 >±50% 变动标黄+二次确认；
4. 样本不足时明确显示"不建议"而非空白；
5. 幂等可重跑（沿用 recon 批任务纪律）。

**风险**：当前 8 天 4,281 胜出的样本量下建议多为"不建议"——属预期，需求本身必须先在位才能随量自动变有用。

---

## REQ-G2 SKAN ECDSA 验签启用

**对标缺口**：AppLovin SKAN 原生 turnkey；dellai 验签代码已在（attribution/skan.js 含 ECDSA P-256 验签），但 `.env` 无 `SKAN_PUBKEY_PEM`，实测 0 命中——iOS 转化可信度打折，直接影响飞轮标签质量。

**范围**：纯配置+护栏+可观测，**不是新功能**：①配置 `SKAN_PUBKEY_PEM`（文档给 App Store Connect 取证路径+轮换说明）；②验签 fail-closed 可配（默认 reject+落 skan_postback 留痕，不静默丢弃）；③指标透出 verify_pass/reject 计数（进现有 metrics 面）；④无 PEM 时行为=现状（不 crash）。

**验收**：
1. 无效签名 postback 被拒且留痕；
2. 有效签名正常入库（skan_postback/skan_schema）；
3. 未配置密钥时启动与处理行为与现状完全一致；
4. 验签计数在 metrics 可见。

---

## REQ-G3 归因回传凭据强校验切换（CONV_REQUIRE_AUTH）

**对标缺口**：AppLovin 侧凭据强校验是默认态；dellai 校验逻辑已在（server.js:129-138 凭据校验+URL 重写），conv_auth_stat.js 在攒统计数据，未切。

**范围**：运营动作+看板，非开发项。①阈值看板（凭据命中率/误拒率）；②达标（建议：连续 N 天命中率 ≥95% 且误拒 <1%）翻 env 开关；③一周观察窗（对比前后 conv_log 量）；④一键回滚。

**验收**：切换当天 conv_log 无断崖；回滚演练一次留痕。

**触发**：统计达标前不动（防误拒吞真实转化——宁可晚切不可错杀，与 fail-closed 计费同一纪律）。

---

## REQ-G4 user-level ad revenue API（对标 MAX User-Level Ad Revenue API）

**对标缺口**：MAX 提供"用户级+曝光级收益数据"标准接口喂 MMP（AppsFlyer/Adjust 等）；dellai 曝光级 bid_win_log 全量在库（且是唯一对账真源），publisher 鉴权/scope 体系在（security.js:132），缺标准输出接口。

**范围**：
- 端点：`GET /api/publisher/adrevenue/user-level`（日窗口+分页+CSV 流式）；
- 字段对齐 MAX 口径：ad_unit_id / ad_format / network / country / impression_id / user_id（**默认脱敏 hash**，明文设备号需 consent 标记，缺省不落）/ revenue（cny 原币+固定换算率 usd）/ timestamp；
- 鉴权：pub_ key + 新 scope `adrevenue:userlevel`（沿用 requireScope）；按 publisher 只读自己行；
- 契约：与 REQ-G5 同步进 openapi.yaml。

**验收**：
1. 跨 publisher 取数 403；2. 默认无明文设备号；3. 大表分页可拉完（按现有 report 翻页纪律）；4. 抽查行金额与 bid_win_log 逐笔一致（对账纪律）；5. 进 openapi 契约。

**定位**：P1——它是 REQ-G7a（agent 生态）与 MMP 生态的共同前置件。

---

## REQ-G5 OpenAPI 机器契约（openapi.yaml）

**对标缺口**：AppLovin 有正式 API 文档与报表 API 契约；dellai 是 REST+API Key 全在但无机器可读契约（openapi.html 手写页，10-30 已补 ai_task 段）。

**范围**：openapi.yaml v1 覆盖公共面 30–50 端点（广告主计划/素材/报表、publisher 单元/报表、agent tools/MCP、track 回传）；挂 `/openapi.yaml` 公网+docs.html 链接；**MCP tools/list 描述引用同一契约（单一事实源，防两处漂移）**；`_audit_all` 加契约 lint（yaml 路径与实现存在性互查，沿用误报豁免纪律）。

**验收**：1. yaml 过 swagger 校验器；2. 抽查 path/method 与实现一致；3. MCP tools 描述与契约同源；4. 公网可拉取；5. lint 进现有审计脚本可复跑。

**定位**：P1——REQ-G7a 的前置，也是 Agent 交易所叙事的工程兑现。

---

## REQ-G6 MMP 集成补 Branch

**范围**：按 mmp_hub.js 既有模板模式补 Branch 宏集，catalog/provision/self-test/postback-log 全链过一遍（照抄五家模式，纯增量）。
**验收**：self-test 过、test-event 端到端、catalog 出现 branch。
**触发**：有媒体实际用 Branch 再排（现无需求方，防过度工程——P3）。

---

## REQ-G7 生态三步（最大缺口，与 [[dellai-mcp-strategy]] "差三步"同一条）

### G7a MCP 阶段③「agent 半自动出价」（待拍板）
- 内容：`create_campaign` 工具（agent 鉴权+**必填预算上限**+单 agent 日预算 cap+计费复用 billing_chain 闭环）+`get_report` 工具（bid_win_log 逐笔对账）。现工具面=discover_offers+report_outcome（阶段②只读零计费）。
- **待拍板参数**（用户已有此悬项）：agent 开户门槛（零门槛 vs 首投包）、单 agent 日预算上限、AI 原生位是否为 agent 专属库存。
- 前置：REQ-G5。
- 首个 demo（沿 MCP 战略）：外部 agent 自主在 AI 原生位投放，agent 给 agent 打广告，逐笔可对账。

### G7b 外部流量（BD 动作）
- 平台侧配套已在位（ads.txt/app-ads.txt/sellers.json 三件套+自助验证闭环+pub-kit）；需求=BD 目标（N 家外部媒体上线），不是开发交付物。

### G7c 外部买方
- G7a 即入口；叠加 AI 原生位作为 agent 竞价库存（已就绪，ai_result/ai_task 已与激励视频同量级）。

---

## 模拟数据边界（2026-11-04 裁决，随本需求档固化）

**判定：模拟数据不进学习闭环。** 燃料问题（校准 0 行/价值塔 n=34/eCPM′ 影子/v5=9 行）不用合成数据解。

- **允许**：①QA 接线验证（e2e_sim、demo_ 前缀测试隔离，既有模式）；②方法论工具（bayes_ceiling 对合成/半合成 CSV 估 AUC 天花板，不进决策）；③演示环境隔离跑模拟（虚拟设备值守演示先例），绝不喂产线权重/报表。
- **禁止**：合成转化/点击进 ml_feature_log、校准器、塔权重、任何对账与报表指标——违反 provenance='real' 契约，且平台有两次前科（自检负例污染"1/62"、SIM 参拍链路已整体删除 dc158af）。
- **替代**：如需在真量到达前预验证校准管道，用**真实日志回放**（reallog_v3.csv 为真实导出数据）：一次性、标 `provenance='replay'`、只验证管道产出形态、不进产线校准/出价决策。
- 燃料解锁唯一路径=真实流量（REQ-G7），下游四产物随量自动解锁。

---

## 刻意不做（延续 10-27/11-04 裁决，勿因本档复活）

一价双模式；电商 DPA/商品目录路线（AI 原生旗舰替代）；first-price；waterfall A/B（等直售需求）；AXON 量级数字作对标目标。
