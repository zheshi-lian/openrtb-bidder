# 广告主侧全链路走查报告（2026-10-30）

账号：14363238@qq.com（accounts id=16，ADV-MHFMAM「星座」，余额 ¥1097.65，producing_mode=1）
方法：真实 API 走查（广告主令牌）+ 浏览器逐页点按（IAB）+ DB 三账核对（bid_win_log / adv_ledger / adv_balance）
结论：**商业化闭环端到端跑通**（建素材→建计划→审核→竞价胜出→精确扣费→点击→转化→防重放→报表对账），本轮发现并修复 6 个阻断级 bug + 3 个演示页缺陷；遗留 8 项闭环缺口见 §5。

---

## 1. 已修复（本轮提交 4034c4c + supervisor 修复）

| # | 问题 | 根因 | 修复 |
|---|------|------|------|
| 1 | **生产宕机循环**（走查开始时发现线上 8080 无监听） | supervisor8080.ps1:15 被 10-30 会话改坏：`$env:TRUST_PROXY_HOPS` 丢 `$env` 成 `:TRUST_PROXY_HOPS`（PowerShell label 语法静默跳过）→ server fail-fast 拒启 → 30s 重启死循环 | 改回 `$env:TRUST_PROXY_HOPS='1'`，重启 dellai8080svc 任务，40s 恢复。**教训：常驻 supervisor 改完必须重启任务才生效** |
| 2 | **CTA 逃生门永久失效**（`cta_policy:'warn'` 传了照样 400） | routes_advertiser_console.js:342 把 `{promotion_type:...}` 对象当 policy 传入，`String(policy)`='[object Object]'≠'warn' | 改传 `cta_policy`（同文件 430/664 两处本来就对） |
| 3 | **计划诊断 100% 500**（页面点「🔍诊断」无声失败） | routes_campaign_diag.js:151 残留 `campaignRow = campaignRow || null;`，变量未声明 → ReferenceError | 删残留行。修后 #44 诊断 7 项全过 |
| 4 | **概览 clicks 混入转化**（1点击+1转化 → clicks=2、CTR=200%） | server.js overview：`SELECT COUNT(*) clicks` 数了 conv_log 全部行 | 改 `SUM(type='click')`；**同类 bug** 在 perfFactor（竞价性能因子）一并修复 |
| 5 | **演示页沙盒填充率恒 0%**（旗舰演示对每个访客都是坏的） | advertiser-demo.html 沙盒 `bidfloor:1000`（=¥1000 CPM 底价）→ 全部 BELOW_FLOOR | 改 bidfloor:1；实测 20/20 胜出、填充 100%、均价 ¥6 |
| 6 | **演示页瀑布流假数学**（eCPM′=¥657，与同页模块①公式矛盾 ~700 倍，损害"可解释"卖点） | simWaterfall 硬编码幻觉数字；publisher 还是旧域名 zheshi-lian.github.io | 按同页公式复算（DSP-B=¥0.92 等）+ 域名改 demo.dellai.xyz |
| 7 | **演示页文案滞后**：16 种/5 种 AI 原生（实际 19 种/6 种） | — | 两处改 19/6 |

## 2. 商业化闭环验证证据（真实计费）

```
素材 #88-106（19形态×1）→ POST /api/creatives 全部 201（pending）
计划 #44 星座-激励视频-真实投放1030（CPM¥12→编辑提价¥16，target_units=9激励位，is_test=0）
计划 #47 星座-全形态沙箱1030（CPM¥8，target_units=13演示位，is_test=1，cta_policy:'warn'）
审核：规则引擎判人工 → admin 审核台 19/19 过审 → 计划 auto-approved
竞价：/ssp/bid（非测试 id）→ #44 WIN ¥16 CPM（先负于自营 #3 ¥15，提价后胜出——竞争逻辑正确）
计费：bid_win_log#620 price=16000 micros → adv_ledger#263202 charge=16000 → 余额 1,097,666,443→1,097,650,443（精确 -¥0.016）
点击：/ssp/click → 302 落地页(带 imp/cid/pub 归因参数) → conv_log click + creative.clicks+1
转化：POST /api/conversion(Bearer) → ok；重放 → FUNNEL_INARIANT_VIOLATED 拒绝 ✓
报表：overview 1imp/1click/1conv/¥0.016（修复后）；performance 13 维度；statement 与账本一致
沙箱：13/13 演示单元 WIN（12 个 #47 + 1 个负于 ¥9 演示计划——竞价正确）；19/19 形态服务端全胜
```

## 3. 19 形态覆盖矩阵

| 形态 | 上传UI | 服务端胜出 | 真实库存 | 备注 |
|------|--------|-----------|---------|------|
| banner/mrec/native/icon/push/float/view/interactive/playable | ✓ | ✓ | banner×2 mrec×1 有真实位 | 其余只有演示路径 |
| interstitial/splash/app_open | ✓ | ✓ | 仅 app0 旧塔罗位（interstitial）/无 | 真实站群无位 |
| rewarded | ✓ | ✓ | ×9 真实激励位 | 主变现形态 |
| ai_result/ai_hint/ai_task/ai_inline/ai_followup/ai_reward | ✓ | ✓ | result×5 hint×1 task×4 | inline/followup/reward 无真实位 |

- 素材上传 UI：**19/19 全支持**（adv-media.html crFormat 下拉）
- 计划创建 UI「广告类型」：**仅 11 项**，push/float/view/icon/splash/app_open/mrec/banner/ai_task 无专选项（缺口 E）
- 服务端：19/19 WIN（13 走单元位 + 6 走演示合成单元）

## 4. 走查中确认的体验亮点（保持）

- 建计划页预检清单（对标 Google Ads Review）：CTA 可点、落地页、定向收窄提示逐项给结论
- no-bid 返回逐计划原因（FORMAT_TARGET_SKIP/BELOW_FLOOR...）+ 可操作 hint——比 AppLovin 黑盒强
- 参拍诊断七项检查（修后）直接回答"为什么没量"
- 沙箱/生产三粒度判定 + 页面内明示（计划表格"投放环境"列）
- 小额充值（≤¥10）凭证上传即自动入账 + 每日1单防滥用

## 5. 遗留闭环缺口（按优先级）

| # | 缺口 | 影响 | 建议 |
|---|------|------|------|
| A | **CTA 预检对"容器管点击"形态过宽**：push/splash/app_open/ai_task 结构上无 `<a href>`，默认阻断逼广告主把通知文案包假链接或走 warn | 4/19 形态创建受阻 | detectCreativeClickIssues 按 format 白名单豁免（push/splash/app_open/ai_task/playable） |
| B | **建计划 INSERT 后才跑 CTA/合规校验** → 400 时留下孤儿计划（实测 #45/#46） | 脏数据 + 广告主"建失败了却又出现在列表"困惑 | 校验前置到 INSERT 前 |
| C | **create-campaign 的 creative_ids 不写 campaign_creative 关联表**（只有绑定端点写） | 计划快照读关联表，API 直建的 advertise 可能 0 候选 | create 路径补 INSERT IGNORE campaign_creative（或复用绑定端点逻辑） |
| D | **statement/performance 混沙箱曝光**（total_impressions=14 = 1真实+13沙箱，花费只算真实） | 对账单口径混乱 | 报表默认过滤 is_test=1（或独立沙箱分区列） |
| E | **计划创建「广告类型」仅 11/19**，且与 target_units 选择的单元形态无联动校验 | 19 形态卖点在广告主侧断一半 | 下拉补齐 19 项；或按所选单元形态自动推导 |
| F | **素材 pending 无原因无 ETA**（规则引擎判人工后 review_note 空） | "审核中"变黑盒 | 判人工时写明"规则未命中，等待人工复核，通常 1 个工作日" |
| G | **前端会话只认 localStorage，不认后端 adm cookie**；浏览器同站双角色登录有串身份风险（本次实测 admin 残留令牌覆盖广告主视图） | 登录态口径分裂 | 前端 fetch 层统一 token 解析顺序 + 切角色时强制清 localStorage |
| H | **/api/advertiser/key 返回 ak_ 前缀密钥，但 convAuth 只认 pub_/tk_/Bearer** | 广告主拿到的密钥无法用于回传 | 统一密钥体系或文档标明 ak_ 用途 |

## 6. 对标竞品的链路建议（AppLovin / Mintegral）

**已具备差异化优势**（保持并放大）：eCPM′ 公式公开可解释、S2S 逐笔对账、no-bid 原因透出、参拍诊断、无最低充值、自助开户。

**建议补齐（按投入产出排序）**：
1. **素材学习期状态透出**（对标 AppLovin "Learning" 徽标）：新素材/新计划前 N 次曝光给"学习中"标签，避免广告主把冷启动当"没量"——当前 WAIT 判定在 campaign-doctor 里有，缺前端呈现。
2. **规格预检前置到上传瞬间**（creative_spec 已三处共用，但上传表单未逐字段实时校验）：对标 Mintegral 上传即报"尺寸/体积/时长"红绿，减少审核驳回往返。
3. **A/B 优选结果可视**：campaign_creative 多素材 Thompson 优选引擎在跑，但广告主看不到"素材B CTR高38%→预算倾斜"这类决策日志（演示页有故事，控制台没有）——把 creative_learning / ab_exposure 数据画进 adv-report。
4. **转化事件字典联动出价**：创建表单已列 20+ 事件，但选 CPA/ROAS 时未按所选事件自动带出该事件的历史 P50 成本作参考出价（bid landscape API 已有，接进表单即可）。
5. **充值→首投引导闭环**：开户清单已好，缺"充值到账 → 自动建议首条计划（auto-starter API 已存在）→ 5 分钟出第一笔曝光"的主动引导（对标 AppLovin 首投 onboarding）。

## 7. advertiser-demo.html 专项（19 形态创建闭环）

**结论：演示页讲对了"系统代管"的故事，但 19 形态在广告主侧的创建闭环只体现了 11/19**（计划表单广告类型选项数）。三段式现状：
- **能讲**：投放流程演示（30s 时间线）、eCPM′ 计算器（公式与引擎一致）、S2S 对账、沙盒（本轮修复后 100% 填充）
- **断点**：①计划创建表单无 push/float/view/icon/splash/app_open/mrec/banner/ai_task 专选项；②19 形态在 publisher-demo 有渲染演示、adv-media 有上传支持，但**没有一条"广告主为该形态建计划→在演示库存看到自己的广告"的端到端路径**；③ai_task 创建需要 JSON 任务格式，表单无结构化输入（现在是塞 content 文本框，广告主不知道格式）
- **建议**（让 19 形态创建体现真实闭环）：
  1. 建计划表单广告类型补齐 19 项（后端 AD_FORMATS/creative_spec 均已支持，纯前端工作）
  2. advertiser-demo「从演示到上手」五步清单后加第六步："在演示库存试投你的 19 形态"——链路已通（本轮 13 单元实测 WIN），只差把 demo.dellai.xyz 沙箱入口与广告主自己的 is_test 计划接起来（演示页沙盒 Campaign ID 框填自己的沙箱计划 id 即可命中，补一句提示文案）
  3. ai_task/ai_result 等 AI 形态在 adv-media 上传表单加结构化表单（题干/选项2-6/奖励文案），服务端 validTaskJson 校验已存在，前端补表单即可
  4. 演示页能力矩阵"AI 素材生成 ✓16形态"改为与实物一致的"19 形态上传支持 / 11 形态计划直投 / 6 形态随演示库存开放"，把边界讲诚实

## 8. 环境事实（下次走查直接用）

- 铸广告主令牌必须吃 `.env` 的 `ACCOUNT_SECRET`（否则 HMAC 不一致全 401；.rtb_secret 只覆盖 RW_SECRET/ADMIN_TOKEN）
- 本机 IAB 浏览器 localStorage 有历史管理员令牌残留，走查前 `localStorage.clear()`；控制台前端只认 applink_admin localStorage，不认 adm cookie
- /ssp/bid 请求 id 前缀 `walk` 会触发测试隔离（walk/test/demo_/probe_/qa-）；bidfloor 单位是元（内部 ×1e6）
- 走查产物：D:\训练数据\_walk_adv\（step1_create.js / tok.txt / campaign_ids.json）
