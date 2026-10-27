# 浏览器级走查报告与回归协议（2026-10-28）

> 方法：真实浏览器（In-app Browser）逐页打开 + 点击关键按钮 + 截图存档。
> 截图：`qa_screenshots/2026-10-28/`（01-13，全流程留档）。
> 本报告与 `verify_page_links.js`（142 页静态全量）、`verify_wiring_smoke.js`（124 页作用域）、`audit_route_coverage.js`（端点覆盖）共同构成四层 QA 网。

## 一、走查范围（12 页 × 关键动作）

| 页面 | 验证点 | 结果 |
|---|---|---|
| home.html | 导航完整性、**真实竞价演示按钮** | ✅ 渲染完整；⚠️ 发现 #1 |
| console.html | KPI、生产模式卡、Agent 日报、**告警+SLO 卡**、对账明细分区 | ✅；⚠️ 发现 #3（已修） |
| ops_console.html | **财务审批 tab**（出款/开票） | ✅ 函数全局✓ 表格渲染✓；⚠️ 发现 #2（已清） |
| review.html | 顶部五格徽标（含媒体准入 0）、批量自动过审按钮、媒体 tab | ✅ |
| anti-fraud.html | **引擎实时面板**（24h 拦截 5/警告 1,491/事件流 30 行/Redis） | ✅ 真实数据 |
| adv-account.html | 修改密码卡、结算对账卡（¥0 空态）、隐私卡归属 | ✅ |
| pub-account.html | 域名验证/隐私删除/邮箱验证/出款四卡 | ✅ 结构在位；⚠️ 发现 #4 |
| campaigns.html | 编辑弹窗 + **查竞价环境**（样本 1220，胜率 50/70/90% → ¥0.008/0.0107/0.012） | ✅ 真实数据 |
| reports.html | 结算汇总 + 五表（计划表现/需求方/媒体明细/A/B/创意 TOP100） | ✅ 全部真实数据渲染 |
| tool/seo-check | 漏斗页可达 | ✅ |

## 二、发现与处置

| # | 发现 | 定级 | 处置 |
|---|---|---|---|
| 1 | 首页竞价演示在 127.0.0.1 访问时 nbr=2 无出价（site.domain=127.0.0.1 不在计划白名单；dellai.xyz 域名访问正常） | 低（环境性） | 记录：建议演示页 fallback site.domain=dellai.xyz |
| 2 | 上日 actor 测试残留的开票单抬头乱码未清净 | 测试残留 | 当场清理（invoice_no=ACTOR-TEST-001） |
| 3 | SLO 卡 bid_p99=198ms 判"未达标"，实为 5 分钟仅 2-5 条样本的冷启动噪声 | 中（误导运营） | **已修**：SLO 加小样本门（req_5m<10 显示"样本不足，p99 判定暂缓"），实测生效 |
| 4 | 媒体页在 admin 登录态访问时各卡停留"加载中…"无提示 | 低（体验） | 记录：各 load 函数补 else 提示"请以媒体账号登录"（P3） |

## 三、回归协议（防复发的反应机制）

**每次发布后必跑（约 3 分钟，全部退出码可判）：**

```bash
node scripts/audit_route_coverage.js    # 端点覆盖：新增孤儿/回归断链必须 FAIL
node scripts/verify_wiring_smoke.js     # 124 页：内联 onclick 函数全局可解析 + 引用 id 存在
node scripts/verify_page_links.js       # 142 页：死链/死锚点/装饰按钮 = 0
node scripts/verify_customer_journey.js # 21 条业务断言
```

**每周 / 大改后（约 30 分钟）**：按本报告第一节清单做一轮真实浏览器走查（12 页 × 关键按钮 + 截图存 `qa_screenshots/<日期>/`），重点回归当周新接线的页面。

**四层 QA 网分工：**
1. `audit_route_coverage` — 端点层：能力都有人调、没有断链（含 410 退役桩识别）；
2. `verify_wiring_smoke` — 页面层：按钮的函数真的能执行（拦"写完=完成"）；
3. `verify_page_links` — 链接层：每个链接点下去有去处；
4. 浏览器走查 + 截图 — 体验层：真实渲染、真实数据、真实交互。

## 四、遗留观察项

- app_event 真实流量累积（心跳兜底）；
- SLO 小样本门在流量上来后自动退出（req_5m≥10 恢复正常判定）；
- bid-landscape 建议值偏低是"品类不限混样"的数据现状（品类字段填写率提升后自然改善）。
