# 广告主投放单元 × AppLovin Ads 对标审查（2026-10-30 · 二次复核版）

> **复核说明**：初版判了 5 个缺口，用户质疑"应该都开发过"后逐项重查——**1 项错判**（A/B 优选可视化已开发于 creative-experiments.html，初版漏看）、**1 项定性修正**（"广告类型"下拉不是少选项，而是幽灵字段）、**3 项维持**。以下为修正后结论。

范围：campaigns.html 建计划/管理单元 + POST/PUT /api/campaign 契约 + bid_kernel 参拍链 + 报表/诊断/通知面。
参照系：AppLovin AppDiscovery（广告主侧 UA 产品）——其设计哲学是 **AXON 全托管、极简控制**（建单约 10 个字段）；dellai 的定位是**可控 + 可解释**（决策留痕/公式公开/逐 bid 可诊断）。按"是否齐全"与"是否该抄"两个维度分别判定。

## TL;DR（修正后）

- **字段完整度 ~95%**：创建表单 45 字段、编辑 46 字段，全字段有引擎消费点；AppLovin 刻意只暴露 ~10 字段（AXON 全托管），dellai 超出属定位差异。
- **链路完整度 ~95%**：创建→审核→投放→计费→点击→转化→对账→报表→诊断 全闭环实测走通。
- **修正后的真缺口 3 项**：P0 计划无删除/归档；P0 多国定向（单市场阶段可延后）；P1 学习期徽标不透出。另有 1 项 UI 债（幽灵下拉）需要处置。

## ① 模块覆盖矩阵

| 模块 | AppLovin AppDiscovery | dellai 现状 | 判定 |
|------|----------------------|------------|------|
| 建计划入口 | 表单向导（~10字段） | 表单 45 字段 + Agent 代建（一句话生成整单）+ CSV 批量导入 + Web 工具模板 | **超出** |
| 推广对象 | 只支持 App（Store 选 app） | Web/App 双轨；App 支持商店链接粘贴自动解析（App Store/Google Play）+ SKAN Store ID | **超出**（Web 是 AppLovin 弱项） |
| 出价目标 | Install(CPI) / Event(CPA) / Value(tROAS) / Retention | CPM / CPA / oCPI / ROAS 四种 bid_strategy；Retention 可用「conversion_event=return_d1 + CPA」组合达成 | **齐全**（多 CPM，少文档说明） |
| 预算 | campaign 日预算（无总预算） | 总预算 + 日预算 + 预算预估换算 + 预算耗尽自动状态 | **超出** |
| 地域 | 多选国家 | **单值 geo_country**（竞价侧 equality 匹配） | **缺口 P0**（出海即卡） |
| 设备/OS | 无暴露 | 设备类型多选 + OS 多选（服务端自动采集） | **超出** |
| OS 版本下限 | 无 | 无 | 平齐（Mintegral 有，非必抄） |
| 定向单元/版位 | 无概念（AXON 全托管） | target_units 多选（31 个可投单元）+ 计划级 ad_formats | **超出**（对标 MAX 的版位线条） |
| 受众 | Audience（CSV/SDK 上传名单） | 再营销池自动采集 + Lookalike + 排除已安装/已转化（窗口可配） | **路线不同**（隐私立场：零名单上传）；缺手动名单入口按立场豁免 |
| 频控 | 不暴露（AXON 自管） | 完整暴露：次数/窗口/四种维度（campaign_delivery 表 + 引擎 FREQ_CAP 闸） | **超出**（需搭配疲劳度可视化，见 P1-3） |
| 时段/节奏 | 无 dayparting | 投放时段预设 + 精细时段（星期/小时）+ 9 时区 + Pacing 三档（引擎 PACING_HOLD 闸） | **超出** |
| 创意 | Video/Playable/Native/MREC/Banner 上传 | 素材库 19 形态 + AI 创意工作台（生成/可玩/图转视频/DCO/i18n）+ 多素材 A/B Thompson 优选 + 疲劳度降权 | **超出**（能力面；呈现面见 P1） |
| 计划状态机 | enabled/paused + 学习期自动 | 驳回/待审核/预算耗尽/已暂停/待完善(缺素材)/投放中 六态单真源 + 沙箱⇄生产三粒度 | **超出**（多审核/沙箱语义）；缺归档 |
| 计划操作 | 编辑/暂停/恢复 | + 复制（连素材副本）/诊断七项/LLM 重抽/改绑定/批量暂停启用/草稿自动保存恢复 | **超出**；缺删除/归档 |
| 出价辅助 | 无（黑盒） | eCPM′ 打分器 + bid-landscape API + 大盘分位（P50/P75） | **超出** |
| 排障 | 帮助文档 | 参拍诊断七项检查（审核/开关/余额/三粒度/出价底价/素材/品类地域）+ no-bid 逐计划原因 | **超出** |
| 报表 | country/app/creative/site/ad type + Cohort | 13 维度（creative/campaign/geo/device/os/model/unit/ad_unit/site/format/publisher/hour/day）+ 触达频次 + Cohort D1/D7/D28 + LTV + AI 洞察 + 双通道对账 | **超出** |
| 通知 | 邮件/平台通知 | 站内通知中心 + 低余额/充值入账/开票 webhook + 飞书运营侧 | **齐全** |
| 事件回传 | 自家归因闭环 | MMP 六家 + 第一方 S2S + 事件字典 + 多触点归因 + 对账差异守卫 | **超出** |
| 组合预算 Campaign Groups | 有（portfolio 预算池） | 无 | 缺口 P2（多计划大户才需要） |

## ② 字段级对照（创建表单）

AppLovin 字段集（Application / Name / Type / Goal / Bid / Budget / Countries / Creative）dellai 全部有对应物；dellai 多出的 35 个字段中，除「计划国家（报表分组）」「兜底 HTML」外全部有真实引擎消费点（grep bid_kernel 逐项核对：geo/device/os/cat/format/floor/budget/freq/daypart/pacing/retarget/lookalike/intent/exclude 各有其闸）。**没有发现"表单字段进了库但引擎不消费"的幽灵字段**。

字段缺陷（复核后）：
1. ~~定向国家是单选文本框~~ **维持**：normGeo 单值（A3→A2 归一），竞价侧单值 equality 匹配——多国需建多条计划。当前单市场（CN）阶段够用，出海前必须改（P0 但可排期）。
2. ~~广告类型仅 11/19~~ **定性修正**：这个下拉整个是**幽灵字段**——表单提交 `ad_type`（代码注释还写着"⭐ 新增"），但 POST /api/campaign 的契约、INSERT 列表、引擎全部无人接收，11 个选项选了等于没选。而**真实的形态定向机制早已完整**：绑定什么形态的过审素材就投什么形态（campaign_store.formatsOf 从 campaign_creative JOIN creatives 取集合，引擎 FORMAT_TARGET_SKIP 闸消费）+ target_units 单元选择器（每项自带形态标注）。所以正确动作不是"补 8 个选项"，而是**删掉这个下拉**（避免误导）**或接通**到计划级 ad_formats 白名单（列已存在、引擎的 creative_format_mismatch 预检已预留消费点）。
3. oCPI/CPA 选择引导文案缺失。P2 文案项。

## ③ 链路完整性（生命周期 + 数据流）

已实测走通：**建计划（含 Agent 代建/CSV/模板）→ 合规预检 → 审核（规则引擎+人工台）→ 绑定素材 A/B → 竞价胜出（12 道闸可诊断）→ 计费扣款 → 点击 302 归因 → 转化回传（漏斗不变量守卫）→ 报表 13 维 → 对账 → 诊断**。

链路缺口两处：
1. **计划无删除/归档**：列表只增不减（走查一日就产生了 8 条计划），AppLovin 有 archive。P0——加"归档"（deleted=1 软删，列表默认过滤，报表保留）即可。
2. **编辑无学习期语义**：改出价/换素材后 A/B 优选与诊断窗口不会重置，AppLovin 每次大改回到 learning。P1——最小实现：编辑 bid_value 变动 >20% 时在 review_note 写一行"已重新进入观察期"，并在诊断 window 判断使用 updated_at。

## ④ 体验差距（复核后收敛为两项）

1. **学习期徽标**（维持）：campaign-doctor 已有 WAIT/学习期判定与锚点方法，但计划列表不显示——AppLovin 每条计划有 Learning 状态点。数据都有，纯前端。
2. ~~A/B 优选结果可视化~~ **错判收回**：`creative-experiments.html`（325 行）就是完整的 A/B 实验分析页——按 `[AB-G1]/[AB-G2]` 标题前缀分组判胜出、样本门（≥200 次才下结论，不足如实标 INSUFFICIENT）、暂停尾部、胜出组繁殖下一代、实验记录导出，且与素材库「🧪 做A/B实验」互链、走 /api/advertiser/experiments 真实接口。初版审查看到导航未点开，误判缺失。剩余的只是 P2 润色：引擎侧 Thompson 实时优选（creativeAb 每次曝光自动调权）与疲劳度降权的"当下决策"没有叙事化透出（实验页是人工分析闭环，两者定位不同、并不缺功能）。
3. **频次→动作闭环**（维持 P2）：报表有触达&频次卡，缺"频次过高→一键开频控"动作链接。
4. **报表实时性**（维持 P2）：广告主报表手动刷新（媒体侧已有 SSE 自动推送，广告主侧没有）。

## ⑤ 建议清单（复核后）

| 级 | 项 | 工作量 | 复核状态 |
|----|----|--------|---------|
| P0 | 计划归档（软删 + 列表过滤 + 状态筛选加"已归档"） | 小 | **维持**（全仓无删除/归档端点） |
| P0 | 定向国家多选（geo_country 存逗号串 + 引擎改集合匹配 + 表单多选组件） | 中 | **维持**（normGeo 单值 equality；单市场阶段可延后） |
| P0→处置 | "广告类型"幽灵下拉：删除或接通 ad_formats 白名单（引擎预检已预留消费点） | 小 | **新定性**（幽灵字段，比"少选项"更需处理） |
| P1 | 学习期徽标（doctor verdict → 列表状态点）+ 编辑大改重置观察期 | 小 | **维持** |
| ~~P1~~ | ~~A/B 优选结果卡~~ | — | **收回**（creative-experiments.html 已实现，初版漏看） |
| P2 | Campaign Groups 组合预算 | 大 | 维持 |
| P2 | 频次卡→"开频控"动作链接；报表 SSE 实时化；oCPI/CPA 选择引导文案 | 小 | 维持 |

## ⑥ 刻意保持的差异化（不要"补齐"成 AppLovin）

- 不做人口属性定向（性别/年龄）——AppLovin 同样不给，dellai 的设备级自动采集立场更彻底。
- 不做黑盒托管-only：保留频控/底价/单元定向等手动控制 + 决策日志，这正是"可解释"卖点与 AXON 的分界。
- 不做受众名单上传：以零打扰设备画像替代，合规叙事更强。

—— 审查方法：源码逐字段核对（routes_advertiser_console.js 建删改契约 / bid_kernel.js 12 道闸 / campaigns.html 45 字段 DOM）+ 浏览器实测（App 分支渲染、编辑弹窗 46 字段）+ 2026-10-30 两轮走查的闭环证据链。
