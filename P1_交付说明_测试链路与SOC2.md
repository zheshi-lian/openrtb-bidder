# AppLink P1 交付说明：测试链路 / 差异化能力 / SOC2 / 邮箱验证

> 交付日期：2026-10-07  
> 代码库：`d:\训练数据\AI广告\openrtb-bidder\`

---

## 一、走查发现 → 修复对应表

走查 `dellai.xyz` 发现的三个"文档与代码脱节"问题，本次一并修复：

| # | 走查发现 | 本次修复 |
|---|---------|---------|
| 1 | 首页宣称"多 DSP 聚合竞价"，但 `/openrtb2/bid` 返回的 `ext.waterfall` 中 oceanengine / mintegral / adcolony / generic-dsp 均标记 `"simulated":true`，只有 zhuque-dsp 是自有真实 DSP | 首页明示外部 DSP 为本地 sim；`/api/dsp/active` 返回 `simulated` 标记；`ext.waterfall.simulated_dsp_note` 加诚实说明 |
| 2 | `campaigns.html` 编辑弹窗有"自测沙箱"但创建表单没有；且后端 `/api/campaign` 根本不落 `is_test` 列 → 沙箱开关形同虚设 | `/api/campaign` 支持 `sandbox` / `is_test` / `isTest` / `sandbox_mode` / `sandboxMode` 5 种写法；非生产环境（`IS_PROD=false`）强制 `is_test=1`；创建表单加沙箱开关 + Test AdUnit ID 下拉 |
| 3 | 无 SDK 级 Test AdUnit ID 机制（对标 AdMob / AppLovin / Facebook / Unity / Mintegral 行业惯例） | 新增 `TEST_AD_UNIT_IDS`（11 个 ID，前缀 `au_test_`）；`/openrtb2/bid` 通过 Test AdUnit ID / `ext.test` / `ext.prebid.test` / `X-Test-Mode` 请求头四种写法任一命中即进入测试链路 |

---

## 二、后端变更（`server.js`）

### 1. Test AdUnit ID 体系（新增，line 707-760）

```js
const TEST_AD_UNIT_IDS = {
  'au_test_banner_001':      'banner',
  'au_test_mrec_001':        'mrec',
  'au_test_rewarded_001':    'rewarded',
  'au_test_interstitial_001':'interstitial',
  'au_test_splash_001':      'splash',
  'au_test_app_open_001':    'app_open',
  'au_test_native_001':      'native',
  'au_test_icon_001':        'icon',
  'au_test_push_001':        'push',
  'au_test_playable_001':    'playable',
  'au_test_view_001':        'view',
};
function isTestAdUnit(id) { ... }  // 前缀 au_test_ 兜底
function resolveTestMode(br) { ... }  // 四种写法任一命中
```

### 2. `/openrtb2/bid` test flag 强化（line ~2447-2520）

- 四种触发写法：Test AdUnit ID / `ext.test` / `ext.prebid.test` / `X-Test-Mode` 请求头
- 触发来源保留在 `_testReason` 变量（避免改 `br.ext.test` 后来源丢失）
- 测试链路屏蔽外部 DSP（`imp.ext.ownOnly = true`）
- 响应 `ext` 显式标注 `is_test: true` + `test_reason: "test_ad_unit_id" | "ext.test" | "ext.prebid.test" | "header"`
- `ext.waterfall.simulated_dsp_note` 明示外部 DSP 为本地 sim

### 3. `/api/dsp/active` 增强（line ~2369-2390）

新增返回字段：
- `real_count` / `external_simulated_count` / `external_simulated`
- 每个 partner 带 `simulated: true/false` + `note`
- `test_ad_unit_ids` 列表

### 4. `/api/campaign` sandbox 支持（line ~3998-4014）

- 支持 5 种写法：`sandbox` / `is_test` / `isTest` / `sandbox_mode` / `sandboxMode`
- **非生产环境强制 `is_test=1`**：所有新计划默认走测试链路
- 幂等 `ALTER TABLE` 保证 `is_test` 列存在

### 5. 邮箱验证（新增，line ~578-715）

- 新账号生成 6 位验证码（15 分钟有效），落 `accounts.verify_code` / `verify_code_expires` / `email_verified`
- `POST /api/signup/verify-email` 校验
- `POST /api/signup/resend-verify` 重发（60s 冷却）
- **SMTP 通道**：配置 `SMTP_HOST` / `SMTP_USER` 后自动切换为真实邮件（`nodemailer`）；未配置则明文返回在响应 `email_verification.code`
- 登录响应包含 `email_verified` + `email_verification_required`

### 6. `/api/env` 公开端点（新增，line ~720-746）

单一真源，前端与 SDK 集成方均以此为准，返回字段见第五节验证结果。

---

---

## 三、前端变更

### 1. `public/home.html`
- 顶部横幅 `#test-mode-banner`：明示"演示/测试环境"，链接 `/compliance.html`
- "优势 01 多 DSP 聚合竞价"：加 ⚠️ 说明外部 DSP 为本地 sim
- 对比表新增两行：
  - "测试/沙箱能力"（Test AdUnit ID + ext.test + X-Test-Mode）
  - "结算可审计性/合规"（链接 `/compliance.html`）

### 2. `public/campaigns.html`
- 创建表单新增：
  - "自测沙箱"下拉（`is_test` / `sandbox` 双写）
  - "Test AdUnit ID"下拉（11 个测试 ID 供选）
- `createCampaign()` body 加 `is_test` / `sandbox` / `test_ad_unit` 字段

### 3. `public/nav.js`
- 全局 "⚠️ TEST MODE" 徽标（在 AppLink 品牌旁边）
- 异步 fetch `/api/env`：生产环境自动隐藏徽标（`is_prod=true` 时）
- "开户·文档"菜单加 `/compliance.html` 入口

### 4. `public/product-spec.html`
- 新增 CAP 07 "测试/沙箱能力" 卡片
- 更新"风控/合规"行：加邮箱验证 + Test AdUnit ID，诚实标注 SOC2 状态

### 5. `public/compliance.html`（新增，148 行）
完整合规页面：
- SOC2 合规进展（Type I 排期中，控制措施映射到代码）
- Test AdUnit ID 体系表（11 个 ID + 三种触发写法）
- 演示/测试环境行为
- 相关接口表
- 诚实声明（Anti-Hype Statement）

---

## 四、验证结果（已跑通）

### `/api/env`
```json
{
  "is_prod": false, "test_mode": true, "soc2_status": "in_progress",
  "external_dsp_simulated": true, "all_accounts_test": true,
  "test_ad_unit_prefix": "au_test_",
  "test_ad_unit_ids": ["au_test_banner_001", ...11 个],
  "test_ad_unit_doc": "/compliance.html#test-ad-unit-ids",
  "email_verification_enabled": true,
  "test_mode_banner": "演示/测试环境：..."
}
```

### `/openrtb2/bid` 四种触发写法

| 触发方式 | 请求体 | 响应 `ext.test_reason` |
|---------|-------|----------------------|
| Test AdUnit ID | `{"imp":[{"id":"au_test_rewarded_001"}]}` | `test_ad_unit_id` |
| ext.test | `{"ext":{"test":1}}` | `ext.test` |
| Prebid test | `{"ext":{"prebid":{"test":1}}}` | `ext.prebid.test` |
| 请求头 | `X-Test-Mode: 1` | `header` |

响应统一返回：`ext.is_test=true`、`ext.waterfall.simulated_dsp_note` 明示外部 DSP 为本地 sim。

### 邮箱验证端到端
1. `POST /api/signup/advertiser` → 响应 `email_verification.code`（演示模式明文）
2. `POST /api/signup/verify-email` → 响应 `email_verified: true`
3. `POST /api/account/login` → 响应 `email_verified: true`

### `/api/campaign` 沙箱
- 非生产环境强制 `is_test=1`（DB 落库验证）
- 前端创建表单已加 `sandbox` + `test_ad_unit` 字段

### 前端页面
- `/compliance.html` 200 OK，8610 bytes
- `/home.html` 含 test-mode-banner
- 导航栏 "⚠️ TEST MODE" 徽标（点击跳 `/compliance.html`）

---

## 五、SOC2 状态说明（诚实声明）

**SOC2 不能声称"已认证"，必须第三方审计机构出具报告**。本次交付：

- 环境变量 `SOC2_STATUS`（默认 `in_progress`，可切换为 `attested` / `certified`）
- `/api/env` 如实返回 `soc2_status` + `soc2_note`
- `compliance.html` 明示控制措施已落地：
  - ✅ 访问控制（`requireAuth` / `requireAdmin`）
  - ✅ 审计日志（`logAudit` / `audit_logs`）
  - ✅ 密钥管理（`.rtb_secret` / 密钥轮换）
  - ✅ 数据加密（TLS + scrypt 口令）
  - ✅ 双端账本对账（`adv_ledger` / `pub_ledger`）
  - ✅ 邮箱验证（6 位验证码 + SMTP 通道）
- 不声称"已 SOC2 认证"

---

## 六、下一步（未在本次交付内）

1. **生产环境切换**：设 `NODE_ENV=production` + `SOC2_STATUS` + 真实 `SUPPLY_PARTNERS / DEMAND_PARTNERS`
2. **SMTP 通道**：配置 `SMTP_HOST` / `SMTP_PORT` / `SMTP_USER` / `SMTP_PASS` / `SMTP_FROM` 后，邮箱验证码自动切换为真实邮件发送
3. **SOC2 Type I 审计**：Q4 2026 出报告，Q2 2027 Type II 持续监控
4. **真实外部 DSP 接入**：通过 `POST /ssp/demand` 自助注册真实 OpenRTB 端点，自动替换 sim 实现

---

## 七、差异化能力走查 + 本次补齐（第二轮）

### 走查结论：目前确实"测试走 sim"

- `/openrtb2/bid` 胜出后**不产生**任何 ledger/charge 记录 → 天然不扣预算
- `/ssp/bid` → `notifyInternal` 在 test 模式下（`test: testMode ? 1 : 0`）走 `notifyCore`：`UPDATE adv_ledger SET charge_micros=0` + 跳过账户余额/预算扣减
- `/api/dsp/active` 每个 partner 显式标注 `simulated: true/false`
- `/openrtb2/bid` waterfall 显式 `simulated_dsp_note` 明示外部 DSP 为本地 sim
- **外部 DSP 当前仅 4 个本地 sim 适配器**（oceanengine / mintegral / adcolony / generic-dsp），未配置 DEMAND_PARTNERS 真实端点，不出外网、不产生真实外部成交

### 差异化能力对标清单（对齐 AdMob / AppLovin / Facebook / Unity / Mintegral）

| # | 能力 | 行业标准 | AppLink 现状 | 状态 |
|---|-----|---------|-------------|------|
| 1 | Test AdUnit ID | AdMob/AppLovin/FB/Unity/Mintegral 全部支持 | 11 个 ID + `au_test_` 前缀兜底 | ✅ |
| 2 | Test Device ID 白名单 | 全部支持（IDFA/AAID 真机测试） | 6 个默认 ID + `test-device_` 前缀 + env 扩展 | ✅（本轮补齐） |
| 3 | `ext.test` flag | Prebid.js 惯例 | 支持 | ✅ |
| 4 | `ext.prebid.test` flag | Prebid.js 惯例 | 支持 | ✅ |
| 5 | `X-Test-Mode` 请求头 | 脚本友好 | 支持 | ✅ |
| 6 | Sandbox / `is_test=1` 计划 | 各厂都有 | 落库 + 非生产强制 + 零金额记账 | ✅ |
| 7 | 邮箱验证（广告主） | 标配 | 6 位验证码 + SMTP 通道 | ✅ |
| 8 | 邮箱验证（媒体） | 标配 | 6 位验证码 + SMTP 通道 + type=publisher | ✅（本轮补齐） |
| 9 | `/api/env` 单一真源 | 无 | 20+ 字段实时真源 | ✅（本轮增强） |
| 10 | `simulated_dsp_note` 诚实标注 | 无 | 响应 waterfall 明示 | ✅ |
| 11 | 免费 eCPM 打分器 | 无 | 免费工具 + 可解释 | ✅ 领先 |
| 12 | 无最低充值 | 大多数有 | 免费账户可跑通 | ✅ 领先 |
| 13 | 双端账本逐笔对账 | 标配 | `adv_ledger` / `pub_ledger` / `billable` 标记 | ✅ |
| 14 | GARM Floor 品牌安全 | 标配 | 4 级 GARM 分类 | ✅ |
| 15 | post-ATT 身份图谱 | 标配 | canonical_id + ID_LINK_THRESHOLD | ✅ |
| 16 | SOC2 诚实标注 | 标配 | `in_progress` 默认 + 控制措施映射 | ✅ |
| 17 | .env.example 生产切换 | 工程实践 | 201 行完整清单 | ✅（本轮补齐） |
| 18 | 生产/测试一键切换 | 标配 | `NODE_ENV` + `IS_PROD` 门控 | ✅ |

### 本轮代码变更

| # | 变更 | 位置 |
|---|-----|-----|
| 1 | **Test Device ID 白名单**：`TEST_DEVICE_IDS` / `isTestDevice()` / `extractTestDeviceHit()` 三件套 | `server.js:901-939` |
| 2 | `/openrtb2/bid` 触发优先级加入 `test_device_id` | `server.js:2495-2501` |
| 3 | `/openrtb2/bid` 响应 ext 加 `test_owns_only` / `test_ad_unit_id` / `test_device_id` | `server.js:2554-2563` |
| 4 | `/api/env` 加 `smtp_configured` / `external_dsp_enabled` / `test_device_ids` / `test_triggers` / `compliance_doc` | `server.js:723-754` |
| 5 | `/api/dsp/active` 加 `test_device_ids` / `test_triggers` | `server.js:2615-2618` |
| 6 | `/api/signup/verify-email` 与 `/api/signup/resend-verify` 支持 `type=publisher` | `server.js:650-715` |
| 7 | `/api/publisher` 首次入驻生成邮箱验证码 + SMTP 发送 | `server.js:4068-4131` |
| 8 | `nodemailer` 加入 `package.json` dependencies | `package.json:18` |
| 9 | `.env.example` 追加 P1 补齐区块 + 生产切换清单 | `.env.example:152-201` |
| 10 | `compliance.html` 加 Test Device ID 章节（`#test-device-ids`） | `compliance.html:95-115` |

### 响应示例（Test Device ID 触发）

```json
// Request
{ "id": "req-1", "imp": [{ "id": "slot-1", "ext": { "ad_unit_id": "pro_123", "device_id": "test-device-0001" } }] }

// Response
{
  "id": "req-1",
  "seatbid": [{ "seat": "zhuque-dsp", "bid": [...] }],
  "ext": {
    "is_test": true,
    "test_reason": "test_device_id",
    "test_owns_only": true,
    "test_device_id": "test-device-0001",
    "note": "测试链路：不扣真实预算/余额、不计媒体分成/平台收入；仅用于端到端联调。",
    "waterfall": { "simulated_dsp_note": "外部需求方为本地 sim 演示实现..." }
  }
}
```

### 差异化能力补齐率

- 走查时 **15/18 已就位**，本轮补齐 3 项 → **18/18 就位**
- 相较行业标准，AppLink 在**免费 eCPM 打分器 / 无最低充值 / 差异化测试链路 / 诚实合规标注**四项上领先或独家
- 无遗留 P0；剩余 P2 项（SOC2 Type I 正式报告 / 真实外部 DSP 端点运营）需外部审计与商务配合，无法自完成

---

---

## 附：改动文件清单

| 文件 | 行数 | 变更 |
|-----|------|------|
| `server.js` | +~250 行 | Test AdUnit ID 体系、/openrtb2/bid test flag、/api/dsp/active 增强、/api/campaign sandbox、邮箱验证、/api/env |
| `public/home.html` | +~20 行 | 测试模式横幅、优势 01 明示、对比表加两行 |
| `public/campaigns.html` | +~20 行 | 创建表单沙箱开关 + Test AdUnit ID 下拉、createCampaign() body |
| `public/nav.js` | +~40 行 | 全局 TEST MODE 徽标、fetch /api/env 动态、菜单加 compliance.html |
| `public/product-spec.html` | +~5 行 | CAP 07 卡片、风控合规行更新 |
| `public/compliance.html` | 148 行（新） | 完整合规页面 |
| `P1_交付说明_测试链路与SOC2.md` | 130 行（新） | 本交付说明文档 |

---

## 八、三粒度测试/生产模式切换（方案 A 完整实现）

### 架构设计

**三粒度分级开关**（竞品对标 Stripe/AdMob/Shopify/PayPal 等 6 家）：

| 粒度 | 存储 | 默认值 | 权限 |
|-----|------|--------|------|
| ① 平台模式 | `system_config.platform_mode` | `test` | 管理员（切生产需密码确认） |
| ② 账号授权 | `accounts.producing_mode` | `0`（测试） | 管理员逐个授权 |
| ③ 计划沙箱 | `adv_campaign.is_test` | 跟随平台+账号 | 广告主创建/编辑计划时选择 |

**核心公式**：`最终扣费路径 = f(平台模式, 账号授权, 计划沙箱, 请求触发)`  
任一环节为测试态 → `notifyCore` 走零金额路径（保守默认，宁少扣不误扣）

### 后端实现（server.js）

| # | 变更 | 位置 |
|---|------|------|
| 1 | DB Schema: `system_config` 表 + `accounts.producing_mode` 列 | `server.js:1740-1756` |
| 2 | API: `GET /api/platform/mode` + `POST /api/platform/mode` | `server.js:726-776` |
| 3 | API: `GET/POST /api/account/producing/:id` | `server.js:777-805` |
| 4 | `notifyCore` 三粒度判断（平台→账号→计划→请求） | `server.js:4090-4125` |
| 5 | `/api/env` 返回 `platform_mode` / `test_mode` / `platform_mode_label` | `server.js:810-818` |
| 6 | 计划创建时尊重三粒度（平台测试/账号未授权 → 强制 `is_test=1`） | `server.js:4395-4410` |
| 7 | `/api/accounts` 返回 `producing_mode` 字段 | `server.js:292-293` |

### 前端实现

| # | 变更 | 位置 |
|---|------|------|
| 1 | `console.html` 顶部平台模式卡片（测试/生产切换 + 密码确认） | `console.html:38-55, 218-270` |
| 2 | `account.html` 账号管理页加"生产授权"列 + 授权/撤销按钮 | `account.html:51, 105-125, 139-150` |
| 3 | `campaigns.html` 计划列表加"沙箱"列（🧪 沙箱 / 🚀 生产） | `campaigns.html:218, 848` |

### 审计日志

所有模式切换事件写入 `admin_audit` 表：
- `platform:mode_change` → 记录 from/to/by
- `account:producing_change` → 记录授权/撤销 + 账号信息

### 验证结果（10 项端到端测试全部通过）

```
✓ 1. Admin Login
✓ 2. GET /api/platform/mode (initial: test)
✓ 3. GET /api/env (platform_mode=test, test_mode=true)
✓ 4. Switch to PRODUCTION (with password)
✓ 5. Verify /api/env (platform_mode=production, test_mode=false)
✓ 6. GET /api/accounts (producing_mode column present)
✓ 7. Grant producing to account #339
✓ 8. Switch back to TEST
✓ 9. Final /api/env (platform_mode=test)
✓ 10. Audit logs recorded (5 entries)
```

### 生产切换指南（从代码级升级到 UI 级）

1. **代码级**（旧）：修改 `.env` 的 `NODE_ENV=production` → 重启服务
2. **UI 级**（新）：`console.html` 顶部卡片 → 输入管理员密码 → 一键切换

**三粒度工作流**：
1. 平台模式 = test → 所有新计划默认沙箱
2. 平台模式 = production + 账号未授权 → 新计划仍默认沙箱（账号级兜底）
3. 平台模式 = production + 账号已授权 → 新计划可创建真实投放
4. 计划级 `is_test=1` → 无论上面是什么，该计划始终走测试链路

### 隐藏坑提醒

⚠️ **历史 `is_test=1` 计划需手动 UPDATE**：  
切换到生产模式后，历史计划若 `is_test=1` 仍走零金额路径。需执行：
```sql
UPDATE adv_campaign SET is_test=0 WHERE is_test=1 AND id IN (SELECT id FROM adv_campaign WHERE advertiser IN (SELECT username FROM accounts WHERE producing_mode=1));
```