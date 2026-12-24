/**
 * routes_platform_meta.js —— 平台状态域（健康/指标/环境快照/平台模式切换/SDK 失败遥测）
 * 2026-11-01 从 server.js 拆出（零路由收官·批G）。行为不变：块体逐字节搬运，仅 /api/env 两行
 * 引导态引用改为 ctx 注入（EXTERNAL_DSP_ON 传值、DEMAND_PARTNERS 经 listPartners() 取引用，
 * 与 routes_dsp 同款 —— let 数组整体重赋值时回调式注入才不丢）。
 * 覆盖 9 条：
 *   GET|POST /api/platform/mode   平台模式读/切换（切生产有密码确认 + 数据可信度闸门）
 *   GET /api/env                  前端环境快照（演示/测试标记、SOC2、短信/SMTP 能力位）
 *   GET /health                   健康检查（_launch8080.bat 用）
 *   GET /api/health               健康检查别名（容器编排 / 网关探针惯例路径）
 *   GET /metrics                  Prometheus 文本端点
 *   GET /api/metrics              JSON 实时大盘（含 cache_counters 合并）
 *   GET /api/ads/config           站点展示广告开关（发布商 ID + CMP 齐全才启用）
 *   all /sdk/error                SDK 失败遥测 beacon
 * 挂载（server.js，EXTERNAL_DSP_ON 等引导态符号声明之后）：
 *   require('./routes_platform_meta')({ app, pool, getPlatformMode, setPlatformMode,
 *     EXTERNAL_DSP_ON, listPartners: () => DEMAND_PARTNERS, TEST_AD_UNIT_IDS, TEST_DEVICE_IDS });
 * getPlatformMode/setPlatformMode 留守 server.js：与 _platformModeCache 同生命周期，多域 ctx 注入。
 */
'use strict';
const security = require('./security');
const metrics = require('./metrics');
const cache = require('./cache');
const { smsStatus } = require('./routes_phone_auth');   // 短信能力位单一事实源，避免两处 env 判断漂移

let app, pool, getPlatformMode, setPlatformMode, EXTERNAL_DSP_ON, listPartners, TEST_AD_UNIT_IDS, TEST_DEVICE_IDS;
function mount(c) {
  app = c.app; pool = c.pool; getPlatformMode = c.getPlatformMode; setPlatformMode = c.setPlatformMode;
  EXTERNAL_DSP_ON = c.EXTERNAL_DSP_ON; listPartners = c.listPartners; TEST_AD_UNIT_IDS = c.TEST_AD_UNIT_IDS; TEST_DEVICE_IDS = c.TEST_DEVICE_IDS;
  if (typeof getPlatformMode !== 'function' || typeof setPlatformMode !== 'function' || typeof listPartners !== 'function')
    throw new Error('[routes_platform_meta] missing ctx: getPlatformMode/setPlatformMode/listPartners');

// ===== 平台模式 API（管理员可切换）=====
app.get('/api/platform/mode', async (_, res) => {
  const mode = await getPlatformMode();
  res.json({ ok: true, mode, label: mode === 'production' ? '生产模式' : '测试模式',
    note: mode === 'production' ? '新计划默认真实投放、真实扣费' : '新计划默认沙箱、不扣真实预算/余额',
    env: process.env.NODE_ENV || 'development', is_prod: security.IS_PROD });
});
app.post('/api/platform/mode', security.requireAdmin('platform:mode'), async (req, res) => {
  const { mode, password } = req.body || {};
  const m = mode === 'production' ? 'production' : 'test';
  // 二次确认：切换生产模式要求输入管理员密码（仅当 accounts 表存在 admin 账号时强制）
  if (m === 'production') {
    const [[hasAdmin]] = await pool.query('SELECT COUNT(*) n FROM accounts WHERE type="admin" AND status=1').catch(() => [{ n: 0 }]);
    if ((Number(hasAdmin.n) || 0) > 0 && !password) {
      return res.status(400).json({ error: '切换到生产模式需输入管理员密码确认' });
    }
  }
  if (m === 'production') {
    // 校验密码
    const [[admin]] = await pool.query('SELECT * FROM accounts WHERE type="admin" AND status=1 LIMIT 1').catch(() => [[]]);
    if (admin) {
      if (!security.verifyPwd(String(password), admin.pass_hash)) {
        return res.status(401).json({ error: '管理员密码错误，无法切换到生产模式' });
      }
    } else if (!password) {
      // 无 admin 账号时：已由 ADMIN_TOKEN 完成管理员鉴权（requireAdmin），
      // 密码二次确认跳过——否则 platforms 永远无法进入生产模式。
      // 若未来创建了 admin 账号，密码校验自动恢复。
    } else {
      return res.status(401).json({ error: '管理员密码错误，无法切换到生产模式' });
    }
    // 【P0 兜底：生产入驻前数据可信度闸门】走查发现孤儿 ¥175,929 = 总额 3.27 倍、
    // 53 转化 / 11 点击 = 481.8% 物理不可能漏斗。若带着被污染的账本直接开生产，
    // 新广告主首屏 CPA/ROAS 全部离谱。切到生产前强制要求：
    //   ① 孤儿账本占应收/投放 ≤ 10%（否则先跑 /reconciliation/repair?apply=1&confirm=big）
    //   ② 无未偿付（insufficient）行（否则先充值补足，或人工标 billable=0）
    //   ③ 近 7 天转化数 ≤ 曝光数（漏斗不变量）
    // 任一项不通过 → 409 拒绝切换，并给出修复指引。
    const [[orphanAgg]] = await pool.query(
      `SELECT COALESCE(SUM(l.charge_micros),0) o FROM adv_ledger l
       WHERE l.billable=1 AND l.insufficient=0 AND l.campaign_id > 0
         AND NOT EXISTS (SELECT 1 FROM bid_win_log w FORCE INDEX (idx_cover_wins)                         WHERE w.imp_id=l.imp_id AND w.req_id=l.req_id
                           AND w.is_test=0)`);
    const [[servedAgg]] = await pool.query(
      'SELECT COALESCE(SUM(price_micros),0) s FROM bid_win_log FORCE INDEX (idx_cover_wins) WHERE billable=1 AND is_test=0');
    const orphanMicros = Number(orphanAgg && orphanAgg.o) || 0;
    const servedMicros = Number(servedAgg && servedAgg.s) || 0;
    const orphanRatio = (servedMicros + orphanMicros) > 0 ? orphanMicros / (servedMicros + orphanMicros) : 0;
    const [[insAgg]] = await pool.query('SELECT COUNT(*) n FROM adv_ledger WHERE insufficient=1 AND billable=1');
    const insufficientN = Number(insAgg && insAgg.n) || 0;
    // 【2026-11-02 闸门口径修正】原不变式 conv>clicks 对留资型平台不成立：
    //   ① 留资即转化（ruankao/表单）与激励/浏览归因的转化【本来就没有 click 行】——真实业务合法地 conv>clicks；
    //   ② MMP 合成/走查回传（provider 行、campaign_id=0）混进计数——它们不属于任何真实计划。
    // 闸门的本意是抓"转化声称的点击链路比实际点击还多"这类归因造假（10-19 的 481.8% 漏斗）。
    // 修正：只对【真实计划(is_test=0) 且 imp_id 确实存在对应 click 行】的转化做不变式断言；
    //   留资/浏览归因转化单独透出（conv_lead_view）不计入断言，合成/散事件（无计划归属）整体排除。
    const [[funnel]] = await pool.query(
      "SELECT COALESCE(SUM(v.type='conversion'),0) conv," +
      " COALESCE(SUM(v.type='conversion' AND v.campaign_id>0 AND c.is_test=0 AND v.imp_id IN" +
      "   (SELECT imp_id FROM conv_log WHERE type='click' AND created_at > NOW()-INTERVAL 7 DAY)),0) conv_via_click," +
      " COALESCE(SUM(v.type='conversion' AND NOT (v.campaign_id>0 AND c.is_test=0)),0) conv_lead_view," +
      " COALESCE(SUM(v.type='click' AND v.campaign_id>0 AND c.is_test=0),0) clicks," +
      " COALESCE(SUM(v.type='impression'),0) imps" +
      " FROM conv_log v LEFT JOIN adv_campaign c ON c.id=v.campaign_id WHERE v.created_at > NOW()-INTERVAL 7 DAY");
    const convN = Number(funnel && funnel.conv) || 0;
    const convViaClickN = Number(funnel && funnel.conv_via_click) || 0;
    const convLeadViewN = Number(funnel && funnel.conv_lead_view) || 0;
    const clicksN = Number(funnel && funnel.clicks) || 0;
    const impsN = Number(funnel && funnel.imps) || 0;
    const blockers = [];
    if (orphanRatio > 0.1) blockers.push('orphan_ratio_' + (+orphanRatio.toFixed(4)));
    if (insufficientN > 0) blockers.push('unpayable_' + insufficientN);
    if (convViaClickN > clicksN) blockers.push('funnel_conv_via_click_' + convViaClickN + '_gt_clicks_' + clicksN);
    if (impsN > 0 && convN > impsN) blockers.push('funnel_conv_' + convN + '_gt_imps_' + impsN);
    if (blockers.length) {
      return res.status(409).json({
        error: '数据可信度闸门未通过，禁止切换到生产模式',
        blockers: blockers,
        detail: {
          orphan_ratio_7d: +orphanRatio.toFixed(4), orphan_cny: +(orphanMicros / 1e6).toFixed(2),
          served_cny: +(servedMicros / 1e6).toFixed(2),
          insufficient_unpayable_rows: insufficientN,
          funnel_7d: { conversions: convN, conversions_via_click: convViaClickN, conversions_lead_view: convLeadViewN, clicks: clicksN, impressions: impsN,
            note: '断言口径=真实计划(is_test=0)且有点击链路的转化 ≤ 点击；留资/浏览归因转化不含点击行，合法地单独透出' },
        },
        hint: '先执行 POST /api/reports/reconciliation/repair?apply=1&confirm=big 隔离孤儿；补足广告主余额/预算后再切换。'
      });
    }
  }
  await setPlatformMode(m, req.admin ? String(req.admin) : 'unknown');
  // 审计日志
  await security.logAudit(req, 'platform:mode_change', m, 'by=' + (req.admin || 'unknown'));
  res.json({ ok: true, mode: m, note: m === 'production' ? '已切换到生产模式：新计划默认真实投放' : '已切换到测试模式：新计划默认沙箱' });
});


app.get('/api/env', async (_, res) => {
  const SOC2_STATUS = process.env.SOC2_STATUS || 'in_progress';  // in_progress / attested / certified
  const SMTP_CONFIGURED = !!(process.env.SMTP_HOST && process.env.SMTP_USER);
  const sms = smsStatus();
  const platformMode = await getPlatformMode();
  res.json({
    is_prod: security.IS_PROD,
    test_mode: platformMode === 'test',  // 平台模式驱动（不再只看 NODE_ENV）
    platform_mode: platformMode,
    platform_mode_label: platformMode === 'production' ? '生产模式' : '测试模式',
    soc2_status: SOC2_STATUS,
    soc2_note: SOC2_STATUS === 'certified'
      ? '已通过 SOC2 Type I/II 认证，报告可应要求获取'
      : (SOC2_STATUS === 'attested'
        ? '已完成 SOC2 自评估（Attestation），正式 Type I/II 审计排期中'
        : 'SOC2 Type I 审计进行中；当前控制措施已落地：HMAC 签名 / 双端账本 / 审计日志 / 密钥轮换 / 访问控制 / 数据加密'),
    // 2026-10-27：sim 需求方已删除，external_dsp_simulated/sim_enabled 字段随之移除
    // （nav.js 等前端对缺字段按 falsy 处理，不会报错）。外部需求方只剩 type=http 真实询价一种形态。
    external_dsp_enabled: !!EXTERNAL_DSP_ON,
    // 2026-11-05 IA/权限审计 P2 收窄：以下引擎内部字段全站 0 个公共消费方，且对访客暴露
    // 引擎真实状态（ecpm_prime_rank=false 等于公开"质量度排序未生效"），从公开响应移除。
    // 若管理台将来要用，挂到 requireAdmin 的端点，勿加回公开 /api/env：
    //   external_dsp_http_count / ecpm_prime_rank / supply_real / demand_real
    all_accounts_test: !security.IS_PROD,   // 非生产环境：所有账号默认测试身份
    test_ad_unit_prefix: 'au_test_',
    test_ad_unit_ids: Object.keys(TEST_AD_UNIT_IDS),
    test_ad_unit_doc: '/compliance.html#test-ad-unit-ids',
    // Test Device ID 白名单（行业标准必备）—— 见 compliance.html#test-device-ids
    test_device_prefix: 'test-device_',
    test_device_ids: TEST_DEVICE_IDS,
    test_device_doc: '/compliance.html#test-device-ids',
    test_triggers: ['test_ad_unit_id', 'test_device_id', 'ext.test', 'ext.prebid.test', 'header (X-Test-Mode/X-Sandbox-Mode)'],
    email_verification_enabled: true,
    smtp_configured: SMTP_CONFIGURED,
    // 手机号登录与短信验证码能力（前端据此决定显示哪些登录方式；未配置就不渲染，避免假按钮）
    phone_login: true,
    sms_configured: sms.configured,
    sms_provider: sms.provider,
    sms_demo: sms.demo,
    sms_note: sms.demo ? '演示短信模式：验证码不真实发送，在 /api/sms/send 响应中回显；生产必须配置真实短信服务商'
      : (sms.configured ? '短信服务商已配置，验证码经真实网关发送'
        : '未配置短信服务商：手机号可用密码登录/注册，验证码登录入口不显示；配置 SMS_ALIYUN_* 或 SMS_TENCENT_* 后自动开启'),
    smtp_note: SMTP_CONFIGURED ? 'SMTP 已配置，验证码经真实邮件发送'
      : 'SMTP 未配置：验证码不会在接口里回显（生产强制），需由运营在控制台核对身份后代为置为已验证；配置 SMTP_HOST/SMTP_USER 后自动切换为邮件自助验证',
    // 当前演示 / 测试环境的关键标记：所有账号默认走测试链路、不扣真实预算/余额
    test_mode_banner: security.IS_PROD ? null : '演示/测试环境：供给与需求当前均为测试数据，外部 DSP 为模拟展示；所有账号默认测试身份，不产生真实资金扣减。',
    compliance_doc: '/compliance.html',
  });
});

// 健康检查端点：浏览器/监控直接 GET 即可确认服务与隧道全链路通
app.get('/health', (_, res) => res.json({ ok: true, ts: Date.now() }));
// 别名：容器编排 / 云负载均衡探针习惯打 /api/health，与 /health 共用同一轻量响应（不查库、不鉴权）
app.get('/api/health', (_, res) => res.json({ ok: true, ts: Date.now() }));

// Prometheus 抓取端点（Grafana 接入）：多 worker 部署时请直连各 worker 端口（如 :8090/metrics），
// 经 LB(:8080/metrics) 仅反映单 worker 视图。复用 metrics.js 的 counter/hist/summary/gauges。
// 2026-12-06 鉴权收口：Prometheus 文本端点暴露全站计数器/QPS/直方图（业务量级侦察面），
// 全站无前端消费方。抓取方改用 X-Admin-Token / Bearer 即可。
app.get('/metrics', security.requireAdmin('metrics'), (req, res) => {
  const m = metrics.snapshot();
  const L = [];
  const esc = (s) => String(s).replace(/[^a-zA-Z0-9_]/g, '_');
  for (const [k, v] of Object.entries(m.counters || {})) {
    const name = 'openrtb_' + esc(k);
    L.push(`# HELP ${name} 累计计数`); L.push(`# TYPE ${name} counter`); L.push(`${name} ${v}`);
  }
  for (const [k, v] of Object.entries(m.qps || {})) {
    const name = 'openrtb_' + esc(k);
    L.push(`# HELP ${name} 近10s QPS`); L.push(`# TYPE ${name} gauge`); L.push(`${name} ${v}`);
  }
  for (const [k, v] of Object.entries(m.hist || {})) {
    const name = 'openrtb_' + esc(k);
    L.push(`# HELP ${name} 延迟分布(ms)`); L.push(`# TYPE ${name} summary`);
    L.push(`${name}_count ${v.n}`); L.push(`${name}_sum ${+(v.avg * v.n).toFixed(3)}`);
    L.push(`${name}{quantile="0.5"} ${v.p50}`); L.push(`${name}{quantile="0.9"} ${v.p90}`);
    L.push(`${name}{quantile="0.95"} ${v.p95}`); L.push(`${name}{quantile="0.99"} ${v.p99}`);
  }
  for (const [k, v] of Object.entries(m.gauges || {})) {
    const name = 'openrtb_' + esc(k);
    L.push(`# HELP ${name} 瞬时值`); L.push(`# TYPE ${name} gauge`); L.push(`${name} ${v}`);
  }
  res.set('Content-Type', 'text/plain; version=0.0.4; charset=utf-8');
  res.send(L.join('\n') + '\n');
});

// JSON 版实时指标（管理后台「实时大盘」页消费）：上面的 /metrics 是 Prometheus 文本，
// 页面原来直接对它 .json() → 解析必抛异常 → 整个大盘除指标外全部空白（用户报"实时指标加载失败"）。
// 这里返回 metrics.snapshot() 原结构（counters/hist/qps/gauges），并标注 backend 便于多 worker 定位。
// ⚠ 多 worker 部署时快照是【单个 worker】的视图（与 /metrics 同口径），响应里带 pid 不冒充全局。
app.get('/api/metrics', security.requireAuth('admin'), (req, res) => {
  try {
    const m = metrics.snapshot();
    // cache.js 计数器并入（2026-11-01）：delivery_engine 的注释一直承诺"运营在 /metrics 看
    // ecpm_prime_shadow_diff/same 比例"，但 cache.incr 写的是 cache.js 的内存计数，
    // 与 metrics.js 是两套——承诺从未兑现。这里以 cache_counters 单独带出（不混入 Prometheus 口径），
    // eCPM′ shadow 双跑评估与 _shadow_report.js 都从这里取数。
    let cacheCounters = {};
    try { cacheCounters = (cache.snapshot().counters) || {}; } catch (e2) {}
    res.json({
      ok: true,
      backend: 'pid=' + process.pid + (process.env.MODE === 'worker' ? ' worker#' + (process.env.WORKER_ID || '?') : ' single'),
      counters: m.counters || {},
      cache_counters: cacheCounters,
      hist: m.hist || {},
      qps: m.qps || {},
      gauges: m.gauges || {},
      ts: m.ts || Date.now(),
      note: '单 worker 内存视图（重启归零）；多 worker 时各 worker 分别计数，Prometheus 抓取见 /metrics'
    });
  } catch (e) { res.status(500).json({ ok: false, error: e.message }); }
});

// 站点自有展示广告（Google AdSense）公开配置：无敏感信息。
// 发布商 ID 与 Google CMP ID 都配置后才 enabled=true；前端 /ads.js 据此加载，否则不请求任何广告脚本。
app.get('/api/ads/config', (_, res) => {
  const pub = String(process.env.GOOGLE_ADSENSE_PUB_ID || '').trim();
  const pubOk = /^pub-\d{16}$/.test(pub);
  const cmp = String(process.env.GOOGLE_CMP_ID || '').trim();
  res.json({
    enabled: !!(pubOk && cmp),
    client: pubOk ? 'ca-' + pub : null,
    cmp_script_url: cmp ? 'https://fundingchoicesmessages.google.com/i/' + encodeURIComponent(cmp) + '?ers=1' : null,
    reason: !pubOk ? 'missing GOOGLE_ADSENSE_PUB_ID' : (!cmp ? 'missing GOOGLE_CMP_ID' : null),
  });
});

// SDK 失败遥测：pub_sdk.js 用 new Image() beacon 上报（GET /sdk/error?slot=..&pub=..）。
// 后端此前根本没有这条路由 → 404 被 beacon 静默吞掉，SDK 失败率数据全丢且无人知晓。
// app.all：beacon() 走 sendBeacon → POST；只注册 GET 时失败遥测实际全是 404（2026-10-26 修正）
app.all('/sdk/error', (req, res) => {
  try { console.error('[sdk-error]', 'slot=' + String(req.query.slot || ''), 'pub=' + String(req.query.pub || '')); } catch (e) {}
  res.setHeader('Content-Type', 'image/gif');
  res.end(Buffer.from('R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7', 'base64'));
});


}

module.exports = { mount };
