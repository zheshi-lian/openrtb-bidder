# AI 编程环境发布方接入手册（coding-as-publisher）

> 2026-11-20 · 用途：把 AI 编程环境（终端 CLI / 桌面端 / 带 GUI 的编程工具）接成本平台发布方，向其供广告并跑通「广告收入补贴对方免费额度」的 Freebuff 式闭环。
> 背景实证：make.fun 付费购买 Freebuff 终端文字广告（点击令牌 bfcid = 签名 JWT，含 campaign/keyword/iat 字段）——**「AI 工作环境广告」已有真实买方在跑**。本手册是 dellai 站供给侧的对应解法：不为单一环境定制，任何 AI 工具照此形状接入即变成 dellai 的新库存品类。
> 关联：docs/agent-ad-protocol-rfc.md（Agent 工具面，设计阶段）、docs/DRAMA-OPC-PILOT-PLAYBOOK-20261119.md（落地页 /drama/ 与短剧买方计划先例）。

## 一、定位与边界

- **dellai 供给侧**：AI 编程环境 = 新发布方品类（品类枚举已有 `ai_coding`「AI 编程」）。dellai 向其供广告（文字行 / 信息流 / 激励视频），对方拿 70% 分成（publishers.payout_rate）。
- **对方侧**：用广告分成补贴自己的免费 AI 额度（Freebuff 模式由对方自己跑）；dellai 不碰对方的产品与用户数据——只收广告请求与回传事件。
- **买方侧（首发）**：短剧发行方/自有短剧试点——开发者受众触达，点击跳 `/drama/` 剧页，全漏斗归因（曝光→点击→跳剧→解锁剧集）。
- **不做**：不建 C 端短剧产品；不替对方托管模型/额度；不改对方代码以外的东西。归因纪律：只允许事件名与数值 props，绝不上传用户任务原文/代码内容（与 AI 信号红线同源）。

## 二、两种接入形态

| 形态 | 适合 | 协议 | 渲染 |
| --- | --- | --- | --- |
| **A · CLI/终端（纯 API）** | 终端编程 agent、CLI 工具 | `POST /ssp/bid`（无鉴权、无 SDK），native 胜出 `ext.adm_type='native_json'` | 单行文字：`▸ [赞助] 标题 — 正文 『CTA』` + 完整 clickUrl |
| **B · GUI（Web SDK 全形态）** | 桌面 GUI、Web 版、内置浏览器面板 | pub_sdk.js（`?v=stable` 稳定指针） | 全形态：banner/native/插屏/**激励视频**（VAST，短剧切片） |

### 形态 A 最小样例（参考实现：sdk/cli-demo/agent-cli-demo.js）

```bash
curl -s http://<host>/ssp/bid -H 'Content-Type: application/json' -d '{
  "id":"cli-1","at":2,"cur":["CNY"],
  "imp":[{"id":"imp1","bidfloor":1,
          "ext":{"ad_unit_id":"au_xxx","ad_type":"native","cat":"ai_coding","device_fp":"cli-1"}}],
  "site":{"domain":"your.domain","page":"https://your.domain/"},
  "device":{"ua":"YourAgent/1.0 (terminal)","os":"Windows","devicetype":2,"w":1920,"h":1080,"geo":{"country":"CN"}},
  "user":{"id":""}}'
```

- ⚠ `bidfloor` 单位 = **元/千次**（不是 micros）；⚠ `cat` 必须与媒体申报品类一致，否则非「不限」计划不投（cat_mismatch 0 填充）。
- 胜出响应 `seatbid[0].bid[0]`：`adm` = native JSON 字符串，自带 `clickUrl`（含 cid/imp/pub，**无需自行拼参**）与 `impTrackers`。
- **曝光** = GET `impTrackers`（或 `nurl` 宏替换）；**点击** = 引导用户浏览器 GET `clickUrl` → `/ssp/click` 记账 + 302 跳落地页（代码内直接 GET 只会 204 记账、不跳转）。
- 无填充：`seatbid:[]` + `nbr` 与 `ext.hint`（nbr 语义见 pub-kit.js NBR 表）。
- 联调用平台测试位 `au_test_native_001`（恒填充·不计费·不落账），上线前换真实单元。

### 形态 B 要点（复用 Web 接入，PUBLISHER-GUIDE 第 2 章全适用）

- 激励视频（短剧切片素材）走 `createRewardedAd({adUnit, floor, cat:'ai_coding', placement})`；发奖必须服务端 HMAC 调 `/s2s/reward`（联调期可用平台同源中继 `/api/astro/reward`）。
- 桌面端 WebView 内直接用 pub_sdk；归因域双声明（`boot?domain` + `site.domain`，c611c6f 教训）。

## 三、经济账（BD 谈判用）

| 维度 | 对方自营直销广告（Freebuff 现状） | 接入 dellai |
| --- | --- | --- |
| 需求方 | 自己谈、单一或少数直销 | 竞价多买方（首发：短剧买方 CPM ¥18 实证成交） |
| 分成 | 100% 自营（但要养销售/系统） | 70% 分成，平台包撮合+反作弊+对账 |
| 对账 | 自建 | 双边逐笔台账 + 收益 API + 对账红条（现成） |
| 形态 | 文字为主 | 文字行 + 信息流 + 激励视频（eCPM 档位更高） |
| 额度补贴 | 广告收入→模型成本 | 同一逻辑，分成直接进对方账 |

演示夹具每次曝光自投成本 ≈¥0.018 量级（#304 口径），日帽兜底。

## 四、BD 话术（需求访谈，不销售）

**开场（30 秒）**：你们给开发者免费提供 AI 能力，成本靠广告或订阅扛。我们在做广告交换的透明结算层——你们的终端/界面里可以接一个竞价广告位，逐笔台账、收益 API 可核。想先弄清楚你们现在的钱怎么流。

1. **钱与账**：现在的广告/变现收入怎么结算？有没有逐笔明细？对不上的账最后怎么解决？
2. **形态与位置**：终端里能接受什么形态？（一行文字 / 启动横幅 / 任务间隙插播）GUI 面有没有？
3. **试点意愿**：接入两个 API 调用就能试（我们有零依赖演示夹具），分成 70%、T+N 结算写进条款——什么条件下你们会试？

纪律：只问不卖；记原话；≥1 家愿意试点才动工程（走通清单见下）。

## 五、走通清单（签约后工程 ≤1 天，全配置级零代码）

1. 发行方入驻：`POST /api/publisher`（cat='ai_coding'）→ 拿 pub_/pk_ 密钥
2. `POST /api/apps`（platform='cli' 或 'desktop'，自由字符串）→ `POST /api/ad-units`×2（native 文字行 + rewarded GUI 面）
3. 买方计划定向：`app_category='ai_coding'` 计划 + `creative_ids` 绑素材（rewarded 必须，native 文字素材另配）；落地页=对方或 /drama/
4. 夹具验活：`sdk/cli-demo/agent-cli-demo.js --unit au_xxx --publisher 对方域` 先测试位后真实单元（chkreal- 前缀验真实落账）
5. 归因链：点击 → `/drama/?imp=` → 解锁 → `drama_deep_unlocked` 回传 `/api/track/conversion`
6. 收益对账演示：报表按对方视角包装 + 收益 API 逐分对齐

## 六、判定门

- **≥1 家 AI 编程环境愿意接入** → 上表 1 天走通，产出第一份「AI 工作环境广告」真实双边对账案例（截图+流水），进 GEO/BP 证据链。
- **3 家全拒** → 拒绝原因归类归档；若原因是「没流量可卖」→ 痛点在供给侧，回自增长主线。
- 冻结纪律延续：不做 C 端产品、不自建 AI 编程助手、不动反自投规则。

## 七、B 路决策材料（以买方身份投 Freebuff 类广告——待拍板，本节只备料不承诺预算）

**调研结论（2026-11-20）**：
- Freebuff 广告形态：纯文字广告，插在 agent 回合之间（CLI/桌面/Web），卖方为开发者工具类赞助商；**定价未公开，需直谈**（官网有 advertising 页，评测确认无公开 CPM）。
- 追踪体系：bfcid 签名 JWT（campaign/keyword/iat 三键）——支持关键词级追踪，说明可按意图词投放。
- 量级现状：30 天搜索热度 "freebuff" ≈4/100（对比 opencode 74），但相关查询 +70%/月增长——**受众精准但盘子小**。
- 隐私代价：Freebuff 用 Prompt/Project Data 做广告定向（其隐私政策明示）——**用它的广告位的买方广告会出现在「用户代码被分析」的产品里**；dellai 的 AI-ENV 接入方案恰以「零内容上传」为卖点，B 路投放不冲突但叙事上需注意。

**拍板框架（建议）**：
| 选项 | 动作 | 成本 | 判定 |
| --- | --- | --- | --- |
| B1 最小试探 | 给 Freebuff 发 BD 邮件问价（不承诺预算） | 0 | 有报价且 CPI/CPM 可接受 → 试 ¥百级一周 |
| B2 暂缓 | 等 A 路自投漏斗数据（一周后） | 0 | 若 ai_coding 库存数据好看 → B 路作为「给 Freebuff 看的需求侧证据」再谈 |

**建议**：先 B1（一封邮件零成本），报价到手再决定是否花预算；无论 B1/B2，A 路证据链都是谈判筹码。

**BD 落地页（2026-11-20 上线）**：`https://dellai.xyz/ai-env-publisher.html` ——对外单页（为什么现在/两种接入形态/与直销差异/真实收益 API 响应/接入三步/适配检查单），已登记 sitemap + llms.txt + llms-full.txt。BD 直接发此链接；页面含「零内容上传 vs 分析 prompt 定向」差异化卖点。

## 八、落地记录

**2026-11-20 · 接入包建成 + 实弹全链路通过（配置级+文档）**：

| 交付物 | 路径 / ID | 状态 |
| --- | --- | --- |
| CLI 演示夹具（零依赖纯 API） | `sdk/cli-demo/agent-cli-demo.js` | ✅ 测试位 + 真实单元实弹均通过 |
| 本手册 | `docs/AI-ENV-PUBLISHER-PLAYBOOK-20261120.md` | ✅ |
| pub-kit API-only 样例（PubKit.apiSnippet） | `public/pub-kit.js` | ✅ |
| PUBLISHER-GUIDE §2.4 纯 API 章节 | `docs/PUBLISHER-GUIDE.md` | ✅ |
| RFC 状态注记（第一步落地） | `docs/agent-ad-protocol-rfc.md` | ✅ |
| 剧页转化回传（`drama_deep_unlocked`） | `public/drama/index.html` | ✅ |
| 演示发布方 | **cli.dellai.xyz**（cat=ai_coding，密钥在 `_aienv_keys.json.secret`，gitignore 内） | ✅ |
| 应用 | **app #178**「AI编程环境-终端演示」（platform=cli） | ✅ |
| 广告单元 ×2 | **au_mwntfbz84ohj4t**（native 文字行，floor ¥10）+ **au_mwntfc07glp9an**（rewarded GUI 面，floor ¥15），均 approved | ✅ |
| native 文字素材 | **#2760**「短剧前3集免费看」（买方=星座） | ✅ approved |
| 买方计划 ×2 | **#305**（native，cat=ai_coding）+ **#306**（rewarded，素材 #2642），均 ¥18 CPM · 日帽 ¥30 · is_test=0 · 投放中 | ✅ |

**实弹记录（2026-11-20）**：`/ssp/bid`（chkreal- 前缀 + 夹具 cli- 前缀均走真实链路）→ **#305 以 ¥18 CPM 胜出，crid=2760**，native JSON 返回完整 clickUrl/impTrackers；点击 GET `/ssp/click` → **302 → `/drama/?imp=…&cid=305&pub=cli.dellai.xyz`**（归因参数透传）；曝光信标 204；rewarded 单元 **#306 VAST4 返回**（素材 #2642）。bid-insight 口径：`impressions_30d=2, clicks_30d=1`，冷启动学习开跑（rel_score 0.988）。反自投零阻挡（ownKeyOf 仅匹配 /tool|/landing，落地页 /drama/ 与 site.domain=cli.dellai.xyz 均不在其列）。

**实弹补充（2026-11-20 续轮，`_verify_aienv_funnel.js` 七项全绿）**：rewarded S2S 发奖端到端走平台代签中继——真实成交 → `POST /api/astro/reward`（Origin=发布方自己域名）→ `granted:true, settlement:'server-authoritative'`；**重放拒**（TOKEN_ALREADY_SETTLED）、**冒名域拒**（DOMAIN_MISMATCH）；drama 服务端权益（impid=近24h rewarded 真实胜出）解锁 ok + 重放 409 IMPID_REPLAY；`POST /api/track/conversion` 接受 `drama_deep_unlocked`；**发布方收益 API `/ssp/report` 逐分对齐：cli.dellai.xyz wins=5 · gross ¥0.09 · payout ¥0.063（精确 70%）· margin ¥0.027**——BD 案例的「收益逐分可核」证据成立。夹具新增 `rw` 命令（激励发奖演示，真实结算配 `--rwunit` 真实单元）。

**真实浏览器走查（2026-11-20 续轮，IAB 第四层 QA）**：带归因参数打开 `dellai.xyz/drama/?imp=…&cid=305&pub=cli.dellai.xyz`——track.js 捕获 `al_attr={imp,cid,pub}` 完整（CLI 广告归因参数穿透 CF 公网链路）、`alTrack`/pub_sdk 就绪；触发解锁回传接线后 **bid-insight #305 `conversions_30d: 0→1`**——「AI 编程环境广告曝光→点击→跳剧→深度转化」全漏斗**逐环实测归因到计划**。⚠自动化环境怪癖：IAB 合成点击缺手势标志时 pub_sdk `show()` 挂起（无覆盖层无报错，与 2026-11-05 记忆的 IAB 输入桥怪癖同源）——激励视频真实播放+结算链路以 11-19 人工走查与本轮 `rw` 服务端结算为准；人工走查时此项不受影响。

**遗留**：①外部 AI 编程环境签约（BD 动作，话术见四，夹具+收益 API 即谈判道具）；②真片源到位仅换素材文件（#2642/#2760 占位口径不变）；③放量时中继迁移自建 HMAC（docs/reward-server-template.js，日配额 300 上限口径）。
