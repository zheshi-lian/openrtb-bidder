# 全平台模块「位置与权限」审计 × AppLovin 对标（2026-11-05）

> 用户命题：①首页文案已检查过、不改（术语统一除外——并行会话的术语统一切换已随 99aa16c 落地）；②SMB 与平台隔离，第二曲线入口移入免费产品组（**已执行**）；③全平台模块对标竞品检查「是否都需要透出给客户」「位置与权限是否正确」。
> 方法：sitemap 注册表全量倒出（19 域 54 页 + nav.js 5 公共组 + PENDING）→ 222 条无鉴权中间件路由全扫 → 34 条可疑端点访客实弹验证（GET 17 + POST 18，无凭据 curl）→ /api/env 与 /api/openapi/routes 内容审读 → 浏览器验证导航变更。
> 竞品锚点：AppLovin 公开面 = 产品营销页 + 文档/支持站 + 法务页 + 状态页；**不公开**：定价（sales-led）、任何运营/内部台、逐笔对账明细。

---

## 一、结论先行

**权限面：基本干净。** 34 条可疑端点实测 30 条返回 401/404/410（大量路由的鉴权在 handler 内手动做，静态扫描会误报）；4 条开放端点逐一定性：2 条设计如此（领奖/免费工具）、1 条引擎调试口建议限流、1 条弱敏感建议加归属校验。**未发现新的越权数据洞**（10-30 走查 P0 anticheat 越权修复后无复发）。

**位置面：已执行 1 项 + 待拍板 6 项。** SMB/第二曲线已按裁定移出平台导航入免费产品组；其余发现集中在「内部状态透出给访客」（/api/env、/api/openapi/routes）与「竞品不自证」（product-spec 竞品锚点）。

---

## 二、权限审计明细

### 2.1 实测开放端点定性（访客无凭据）

| 端点 | 实测 | 判定 | 建议 |
|---|---|---|---|
| POST /api/activity/:id/grant | 200（无活动） | **设计如此**：终端用户领奖页（applink-activity）公开入口，六层防刷在位（设备指纹风险+每用户/日上限+预算校验+5 分钟幂等+S2S 强校验模式） | 无需改 |
| GET /api/activity/:id/public | 200/404 | 同上（领奖页取活动信息） | 无需改 |
| POST /api/t2v|t2i/generate | 400 BAD_SID | **设计如此**：免费工具按 sid+额度体系限流 | 无需改 |
| POST /api/ai-tool | 400 UNKNOWN_TOOL | 设计如此（免费工具网关）；**tools 列表仍含已撤下的 homework** | P3：下线 homework 注册 |
| GET/POST /api/skan/schema（+GET /:cid） | 200 返回任意 campaign_id 的 SKAN 配置 | **弱敏感**：广告主转化事件映射可被任意枚举（245 返回空 schema，属未配置） | P3：加 campaign 归属校验（仅本人/运营可读） |
| GET /api/skan/aggregate | 200 聚合统计 | 同上弱敏感（聚合+噪声口径，危害低） | 随上条一并收 |
| POST /api/anticheat/debug | 200 返回引擎判定（reasons 明细） | **勘误（修复轮复核）**：该端点**刻意不鉴权是有记录的设计决定**（注释：冷启动开发者的第一触点）且已有 clientIp 级限流 10 次/分钟（server.js antiProbeOk）+ 响应只回"是否被拦+原因码+字段检查"，不回内部状态或名单——**维持原设计，无需改** | 无 |
| POST /api/advertiser/preflight | 200（threshold=60、issue codes） | 设计如此（落地页预检 API，公开工具属性）；threshold 泄露危害低 | 可选：issue 文案不给码只给动作 |
| GET /api/platform/mode | 200（production） | 设计如此（模式徽标用） | 无需改 |
| GET /api/env | ~~200 内容过宽~~ **已收窄（修复轮）** | ~~向访客公开 ecpm_prime_rank:false / supply_real / SOC2 进度等~~ → 实测 4 个零消费字段（ecpm_prime_rank/supply_real/demand_real/external_dsp_http_count）全站无公共引用，已从公开响应移除；页面徽标所需字段（is_prod/test_mode/platform_mode/soc2_status/external_dsp_enabled）保留 | ✅ 已修（routes_platform_meta.js） |
| GET /api/openapi/routes | ~~200 枚举 756 条路由~~ **已分层（修复轮）** | ~~全量路由地图（含 /api/admin/*）公开~~ → 访客只回 openapi.yaml 声明的开放 API 实测 44 条（0 条 admin 路径泄漏），管理员登录后仍见全量 757 条（openapi.html 管理员视角不变） | ✅ 已修（routes_platform_ops.js，security.resolveAccount 判 admin） |

### 2.2 实测已闸端点（抽查 30 条，全部 401/404/410）

/api/billing/*、/api/admin/*（pending-verifications、verify/*、visibility、change-email、publisher/merge）、/api/agent/*（diagnose/brief/action-log/ops-digest/morning-report）、/api/publisher/report、/api/publisher/adrevenue/user-level、/api/attribution、/api/identity/*、/api/incrementality/*、/api/creative-auto/generate——**全部 401 且 hint 指向正确登录方式**。10-30 修的 P0（anticheat 四 GET）无复发。

### 2.3 页面层（壳 vs 数据）

- 19 个 admin 域页面 nav 正确（role=admin 不给访客渲染）；直接 URL 访问得到页面壳 + 401（数据不落地）——**位置与权限正确**。体验缺口：壳上没有统一「此区域仅平台运营可见」的明示，访客看到的是空白/加载失败（P3：统一登录墙文案）。
- 广告主/开发者域页面（reports.html 访客样例、pub-review 访客引导等）的公开部分均为**刻意设计**（演示路线/获客动线，数据三档标注），与「演示模块访客可见原则」一致。

---

## 三、位置审计（对标 AppLovin：什么该透出给客户）

### 3.1 公共导航 5 组逐组判定

| 组 | 内容 | AppLovin 对照 | 判定 |
|---|---|---|---|
| Advertiser/Publisher 两组 | 链路入口 + 域页 | AppLovin 有 ADVERTISE/MAX 双入口，控制台不给访客 | ✅ 设计一致（获客动线） |
| Product & Docs（12 项） | 定价/说明书/接入文档/SDK/DSP/openapi/帮助/状态/法务 | AppLovin 公开文档+法务+状态；**不公开定价**；不公开竞品分析 | ✅ 大体一致；2 项待拍板（见 3.2） |
| Resources · 免费产品（12 项） | 免费工具目录 + **新增 SMB 第二曲线入口** | AppLovin 无免费工具矩阵 | ✅ 刻意差异化（获客主入口），维持 |
| Demo 组 | 三条链路演示 + 专项 | AppLovin 无公开可跑演示 | ✅ 独有优势（可当场验证），维持 |

### 3.2 待拍板项（位置/透出）

1. **定价公开**（P1 决策，维持需确认）：AppLovin 不公布定价（sales-led）；dellai 全公开（无门槛+70% 分成+GEO ¥99）是 SMB 自助模式的刻意选择。**建议维持**——这是「无门槛自助」定位的证据链一环；若未来切大客销售线再收窄。
2. **product-spec#competitors「竞品分析 · 行业经验 Benchmarks」在公共导航**（P2）：AppLovin 不公开竞品分析；对外讲「行业基准」可以，逐家点名对标是自证姿势且暴露研究视角。建议：导航项改「行业基准 Benchmarks」，页内逐家对标段落收进内部或改写为匿名基准。
3. **/api/env 与 /api/openapi/routes 收窄**（P2，见 2.1）。
4. **admin 域空壳统一登录墙**（P3）：访客直进 admin URL 给一句「此区域仅平台运营可见」。
5. **ai-tool homework 清理 / skan schema 归属校验 / anticheat debug 限流**（P3/P2，见 2.1）。

### 3.3 已执行（本轮）

- **SMB/第二曲线移出平台导航**（99aa16c）：sitemap 删 curve2 平台域 → admin 控制台顶栏 8 tab 收为 7（总览/客户与服务/审核与风控/结算与合同/引擎配置/研究台/增长服务）；nav.js 免费产品组加「SMB 增长实验 · 第二曲线」（引子页访客可见、noindex 保留；工作台登录门禁不进公共导航、PENDING 登记防孤儿）；_bump_versions 全量刷 94 页 ?v=（immutable 缓存纪律）。
- **/api/env 收窄**（修复轮）：4 个零消费引擎内部字段从公开响应移除，实测访客响应无泄漏。
- **/api/openapi/routes 分层**（修复轮）：访客 44 条开放 API（0 admin 泄漏）/ admin 757 全量，浏览器与 curl 双验。
- **ai-tool homework 下线**（P3 修复轮）：TOOLS/MODES 移除（11-02 已撤下的产品不再透出），实测工具表已更新。
- 首页文案未动 ✅；术语统一确认进行中（并行会话的 1:1.2 删除、imp_id→唯一编号 等切换随 99aa16c 一并落地）。

### 3.4 修复轮勘误

- **anticheat/debug 撤销立项**：修复轮读码发现该端点已有 IP 级限流（10 次/分钟，server.js antiProbeOk）+ 响应范围刻意收窄，且代码注释记录了「故意不鉴权」的冷启动权衡——审计时未读实现误报为 P2。教训入档：**端点级审计结论必须先读 handler 实现**（中间件扫描会双误报：漏 handler 内鉴权，也漏已有限流）。

### 3.5 修复轮二（164ba54 + 92da0aa）——gate 层两处真问题

浏览器实测发现审计报告 2.3 的「访客直进 admin 域=空壳」表述不准：**console_top.gate() 一直在跑且访客会被跳登录页**。实测揪出两个真问题并修复：

1. **reports.html 访客模式被 gate 误杀（回归）**：演示路线第④站的「公开对账样例」是 10-30 刻意设计（演示模块访客可见原则），但 gate 把访客踢到登录页——设计能力实际已死。修复：sitemap 该 links 加 `public: true`（PAGE_ROLE 构建器跳过 public 项）+ 构建器补「域父页被 public 链接指到时同样豁免」（reports.html 即域父页，只改链接不生效的坑）。实测：访客可见公开样例 + 16 行结算表。
2. **admin 域只查登录不查角色**：gate 条件 `req !== 'admin' && ...` 短路了 admin 页的角色检查——广告主/开发者账号撞运营台直接放行（看到整页空壳 + 满屏 401）。修复：admin 域要求 `me.type==='admin'`，其他角色走 blockCross 说明层（讲清链路隔离 + 回工作台/切换账号按钮）。实测：publisher 撞 /console.html 出说明层，admin 正常。

另：**skan/schema + aggregate 补 requireAuth('admin','advertiser')**——ROLE_PREFIXES 前缀守卫没盖到 /api/skan/*（同域 incrementality/identity 都被拦），任意 campaign_id 可读；Apple 回传走 POST /api/skan/postback（ECDSA 验签）不受影响。

**缓存注意**：HTML 仍是 60s+SWR 的刻意缓存策略（10-30 目录页点击速度优化），改完验证要用 cache-buster 或等 ≤15 分钟传播；本次验证全程用 `?_=ts` 穿透。

---

## 四、对标小结（AppLovin 会公开什么，我们公开什么）

| 维度 | AppLovin | dellai 现状 | 判定 |
|---|---|---|---|
| 产品营销页 | 有 | 有（home+product-spec） | ✅ |
| 文档/接入 | support 站 | docs/sdk-guide/dsp/openapi | ✅ |
| 定价 | 不公开 | 全公开 | ⚠️ 逆竞品选择（SMB 自助定位的有意为之，建议维持） |
| 免费工具矩阵 | 无 | 10+ 件 | ✅ 独有获客面 |
| 可跑的公开演示 | 无 | 三链路+主干+专项（三档数据标注） | ✅ 独有信任面 |
| 运营/内部台 | 不可见 | nav 正确隐藏+API 全闸+页面壳 | ✅（壳文案待统一） |
| 引擎内部状态 | 不公开 | /api/env 部分公开 | ❌ 待收窄 |
| 全量路由枚举 | 不公开 | /api/openapi/routes 公开 | ❌ 待收窄 |
