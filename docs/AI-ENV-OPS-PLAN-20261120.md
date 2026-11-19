# AI-ENV 运营方案（优化版 · 2026-11-20）

> 定位：AI 编程环境发布方程序（coding-as-publisher）跑起来之后的**运营节奏与判定门**。
> 工程侧已全闭环（接入/供广告/计费/发奖/归因/对账，见 AI-ENV-PUBLISHER-PLAYBOOK-20261120.md 落地记录）；
> 本文档回答「接下来两周谁在什么时候做什么、看到什么数字就做什么动作」。

## 一、北极星与判定门

**北极星**：两周内拿到「AI-ENV 库存真实成交漏斗」完整数据 + **≥1 家外部 AI 编程环境进入实质谈判**。

| 门 | 时点 | 通过条件 | 通过后 | 未通过 |
| --- | --- | --- | --- | --- |
| W1 数据门 | 11-27 | #305/#306 累计曝光 ≥50、点击 ≥3、转化链路（跳剧→解锁）持续有数 | 进入 BD 密集触达 | 检查素材疲劳/底价/填充率，调优再跑一周 |
| W2 BD 门 | 12-04 | 发出 ≥3 份触达、≥1 家回复 | 按试点条款（PLAYBOOK §二）走接入 | 换触达渠道（GitHub Discussions / 邮件→社区）再一轮 |
| W4 决策门 | 12-18 | 外部发布方 ≥1 家接入 or 自投漏斗 CTR/CVR 证明库存价值 | 扩量：放开日帽、真片源替换、谈短剧片方 | 归档证据链，回到自增长主线（BD 拒绝原因归类） |

## 二、每日 5 分钟节奏（健康三查）

登录星座账户 + 发布方报表，按顺序看三个数字，异常才深挖：

1. **填充率**（publisher_report 漏斗：请求 → 有报价 → 胜出）：连续两日 <80% → 查 no-fill 原因（nbr=2 抬价/品类、nbr=3 反作弊）
2. **成交与消耗**（#305/#306 spend）：单日消耗 >¥5 或 =0 连续两日 → 异常（=0 先查余额与计划 status）
3. **余额跑道**（星座 balance）：按实际日耗（当前 ≈¥0.05–0.15/日）跑道充足；**理论日帽合计 ¥110/日 = 33 天跑道**，外部买方进来前不上调日帽

工具：`node _verify_aienv_funnel.js`（全链路回归，随时可跑）；`/api/campaign/:id/bid-insight`（单计划深查）。

## 三、每周复盘节奏（每周一，15 分钟）

- [ ] **A/B 判优**：`GET /api/campaign/305/creatives` 看四条文案（#2760 直给 / #2761 场景钩子 / #2762 利益钩子 / #2763 好奇钩子）的曝光与 CTR。**规则：累计 ≥200 曝光或 7 天后做相对比较**，CTR 显著低于均值 50% 以上的下架，按弱项钩子方向写新变体（诚实口径：只说事实，不编社会证明）
- [ ] **收录检查**：`site:dellai.xyz ai-env-publisher` / `guide/ai-tool-monetization`（Bing + Google）——已 IndexNow 全量提交（93 URLs, 200），AI 引擎引用按周观察
- [ ] **反作弊阈值评估**：anticheat IP_FREQ 当前 8000（自测期上调）——**外部 sid 占比 >50% 时评估收回 5000**（真实流量起来后收紧）
- [ ] **BD 跟进**：触达台账 +1（发了谁、走哪个渠道、几天了）——7 天无回复跟进一次，两次无回复换渠道

## 四、素材运营

| 素材 | 类型 | 钩子 | 状态 |
| --- | --- | --- | --- |
| #2760 | native 文字 | 直给（前 3 集免费） | 在投（基线） |
| #2761 | native 文字 | 场景（编译等待的 60 秒） | 在投 |
| #2762 | native 文字 | 利益（0 元解锁） | 在投 |
| #2763 | native 文字 | 好奇（这 3 集免费看） | 在投 |
| #2642 | rewarded 视频 | 兜底占位（image-tool 片） | 在投，真片源到位后替换 |

- **真片源接线就绪**：片源到位 → 放 `./_drama_clips/`（可带 `_18s.mp4` 时长后缀）→ `node _upload_drama_clips.js --dry` 预检 → 去掉 --dry 一条命令（上传/建素材/审批/绑 #306 全自动，保留 #2642 兜底）
- **⚠ 改绑生效即时性（2026-11-20 实测修复）**：`creative_ab.bust(cid)` 此前只删 `cid` 键、漏删 `cid:format` 格式键——改绑素材后最长 30s 仍轮旧名单（实测 10/10 命中旧素材，窗口过期自愈）。已修复（bust 清全部格式键）；**运营纪律：改绑素材后立刻发 3-5 笔测试竞价确认新素材在轮**（换 device_fp 防粘性误导）
- **绑定口径**：多素材绑定必须走 `POST /api/campaign/:id/creatives`（关联表唯一真源，ab_mode:true）；`PUT /api/campaign/:id {creative_ids}` 只写旧直绑列——而 pickCreative/variants 都关联表优先，直绑列改动会被关联表遮蔽（本轮实测踩坑）
- 素材规格：mp4 · 15–60s · ≤8MB（creative_spec 口径）；竖版 9:16 优先
- **文案红线**：只说事实（免费/无需下载/明示广告）；不编造「开发者都在追」类社会证明；CLI 渲染是一行字，title 控制在 20 字内

## 五、BD 触达序列（用户按键，材料已备齐）

**目标画像**：有免费额度成本的 AI 编程工具（终端 agent / 桌面 IDE 助手）。触达渠道优先级：官方 advertising/contact 邮箱 > GitHub Discussions > Discord/社区。

**B1 邮件模板（Freebuff 优先——它同时是潜在发布方与 B 路渠道）**：

> Subject: Programmatic ads for your terminal text-ad slots
>
> Hi Freebuff team — I run AppLink (dellai.xyz), an OpenRTB ad exchange with an AI-environment publisher program: your CLI/desktop/web surfaces can serve programmatic text lines & rewarded video, with 70% rev-share, per-impression dual-ledger settlement, and a revenue API you can audit to the cent. Zero user-content upload (no prompt/code targeting — event-level signals only).
>
> We have paying demand in the AI/entertainment verticals (¥18 CPM real fills) and an integration that's two API calls: reference implementation at github.com/zheshi-lian/openrtb-bidder (sdk/cli-demo), docs at dellai.xyz/ai-env-publisher.html. Worth a 20-min call? We can also start with a small test budget on your side.

**跟进节奏**：发出 → 7 天无回复跟进一次 → 两次无回复换渠道（GitHub Discussions 公开帖）。每次触达记台账（日期/渠道/对象/回复）。

**附带材料**：落地页链接 + `/ssp/report` 收益截图（¥0.09 gross / ¥0.063 payout 实跑）+ 夹具演示（`node sdk/cli-demo/agent-cli-demo.js`，30 秒演完）。

## 六、风险与运维项

| 项 | 现状 | 动作触发 |
| --- | --- | --- |
| 反作弊 IP_FREQ 阈值 8000 | 自测期上调（原 5000） | 外部流量占比 >50% 时收回 |
| 发奖中继日配额 300 | 远够 | 单日发奖 >200 时迁自建 HMAC（模板现成） |
| 「SDK 回报曝光 0」 | CLI 发布方无 pub_sdk 遥测，属预期 | P2 backlog：报表漏斗为 API 发布方加 impTrackers 信标口径 |
| 素材疲劳 | 4 条 native 轮换 | CTR 周环比降 >30% 时上新钩子 |
| 余额 | ¥3680（实际日耗 ¥0.05–0.15） | 外部买方进来前不动日帽；扣费异常（单日 >¥5）即查 |

## 七、与 30 天自增长冲刺的联动

- AI-ENV 的发布方获客 = 开发者触达，与自增长冲刺的**内容渠道共用弹药**：知乎/掘金发「免费 AI 工具怎么赚钱」类内容时，文末挂指南页链接（/guide/ai-tool-monetization.html 已备，FAQ 直击开发者顾虑）
- Bing 验证、目录提交等自增长按键照旧推进——AI-ENV 页面已进 sitemap（93 URLs）随 IndexNow 走
- **AI 引擎渠道**（未验证渠道）：指南页是给 AI 答案引擎引用造的定义页——收录后观察 AI 引擎引荐，验证渠道纪律照旧（非自测口径）

## 八、分工表

| 谁 | 事项 |
| --- | --- |
| 用户（按键） | B1 邮件发出、BD 触达台账、真片源获取、知乎/掘金内容发布 |
| 平台（已自动） | 双计划在投、A/B 轮换、转化归因、收益计提、对账台账、收录提交 |
| 代理（随叫随到） | 每周复盘代跑（数据拉取+判优建议）、素材变体批量创建、触达材料迭代、异常排查 |
