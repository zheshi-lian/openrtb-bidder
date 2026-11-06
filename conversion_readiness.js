/**
 * conversion_readiness.js —— 转化信号前置自检（只读，不写库）
 * ===========================================================================
 * 2026-11-06 按「不改口径、把实现做实」落地。要解决的是链路【顺序】问题：
 *   竞品（AppLovin / Google Ads）把 Pixel / tracking / MMP / Pixel Helper 验证放在
 *   「建计划」之前；本平台此前把归因安排在投后，于是 ROAS 与自动调优必须等投了两周、
 *   客户发现报表恒为 0 之后才补 —— 「按效果计费 / 越投越准」在第一天并不成立。
 *
 *   budget_tuner.js 已有护栏：convN>0 && revenue<=0 时「有转化但无金额回传（ROAS 口径
 *   不成立），不据此调预算」。那条护栏是对的，但它是事后兜底；本模块把同一口径前置成
 *   「开投前就能自检的清单」，让客户在写第一笔预算前就知道要回传带金额的收入事件。
 *
 * 纪律：
 *   · 只读。自检本身绝不制造假转化、假金额（那会把 ROAS 口径污染得更彻底）。
 *   · 区分【配置就绪 preflight】（建计划前就应齐）与【实收数据 observed】（投后才能有）。
 *     新账户没有转化不是失败，把它判成"阻塞投放"就是另一种口径错误。
 *   · 单条 SQL 失败只让该字段为 null，不 500；但要在 check 里如实标 unavailable，
 *     不把"查不到"静默当成"没配置"。
 *   · 金额单位：attrib_event.value_cny 与 conv_log.amount 都是【元】（不是 micros）。
 */
'use strict';

const WINDOW_DAYS = 30;

async function q(pool, sql, params) {
  try {
    const [rows] = await pool.query(sql, params);
    return { rows: rows || [], ok: true };
  } catch (e) { return { rows: [], ok: false, error: e.message }; }
}

// 收入事件名取自归因模块的事件字典（唯一真源），不在这里抄一份
function revenueEventsOf() {
  try {
    const ED = require('./growth_attrib').EVENT_DICT || {};
    // EVENT_DICT 是 { version, updated_at, events:{...}, note } 包装结构，
    // 真正的事件表在 .events 里；直接遍历外层会把 version / note 当成事件名，
    // 导致收入事件清单恒为空 →「ROAS 契约」被误报成缺失。
    const src = (ED.events && typeof ED.events === 'object') ? ED.events : ED;
    const list = Array.isArray(src)
      ? src
      : Object.keys(src).map(k => Object.assign({ event: k }, src[k] || {}));
    return list.filter(e => e && (e.roas === true || e.roas === 1))
      .map(e => String(e.event || e.name || '').trim()).filter(Boolean);
  } catch (e) { return []; }
}

async function readiness(pool, adv) {
  const advertiser = String(adv || '').trim();
  if (!advertiser || !pool) {
    return { ok: false, error: 'advertiser required', preflight: { ready: false, checks: [] }, roas_ready: false };
  }

  const appR = await q(pool,
    "SELECT COUNT(*) n FROM attrib_app WHERE advertiser=? AND enabled=1 AND track_key<>''", [advertiser]);
  const mmpR = await q(pool,
    'SELECT COUNT(*) n FROM mmp_configs WHERE advertiser=? AND enabled=1', [advertiser]);
  const evR = await q(pool,
    'SELECT COUNT(*) n, COALESCE(SUM(value_cny),0) amt, SUM(CASE WHEN roas=1 THEN 1 ELSE 0 END) roas_n ' +
    'FROM attrib_event WHERE advertiser=? AND created_at >= NOW() - INTERVAL ? DAY', [advertiser, WINDOW_DAYS]);
  const convR = await q(pool,
    "SELECT COUNT(*) n, COALESCE(SUM(cl.amount),0) amt, " +
    "SUM(CASE WHEN cl.provider<>'' THEN 1 ELSE 0 END) mmp_n " +
    'FROM conv_log cl JOIN adv_campaign ac ON ac.id=cl.campaign_id ' +
    "WHERE ac.advertiser=? AND cl.type='conversion' AND cl.created_at >= NOW() - INTERVAL ? DAY",
    [advertiser, WINDOW_DAYS]);
  const clickR = await q(pool,
    'SELECT COUNT(*) n FROM attrib_click WHERE advertiser=? AND created_at >= NOW() - INTERVAL ? DAY',
    [advertiser, WINDOW_DAYS]);

  const n = (r, key) => {
    const row = (r.rows && r.rows[0]) || {};
    return Number(row[key]) || 0;
  };
  const revenueEvents = revenueEventsOf();

  // ── 配置就绪：建计划前就该齐（不要求已有转化）──────────────────────────────
  const checks = [];
  const push = (key, label, ok, how, extra) => checks.push(Object.assign({
    key, label, ok: !!ok, how: how || '',
  }, extra || {}));

  push('track_app', '已登记归因应用与埋点密钥',
    appR.ok && n(appR, 'n') > 0,
    appR.ok ? '去「归因 / 对接」注册应用获得 track_key，服务端回传在请求头带 X-Track-Key'
      : '归因应用表暂不可查（' + (appR.error || 'unknown') + '），请联系平台运营核对',
    { value: appR.ok ? n(appR, 'n') : null, href: '/adv-attribution.html', blocking: true });

  push('revenue_event_contract', '收入事件契约（回传必须带金额）',
    revenueEvents.length > 0,
    revenueEvents.length
      ? '事件字典已定义带金额的收入事件：' + revenueEvents.join(' / ') + '；回传时 value + currency 必填，否则 ROAS 恒为 0'
      : '事件字典未加载到收入事件，请联系平台运营',
    { value: revenueEvents, href: '/api/attrib/spec', blocking: false });

  push('postback_channel', '至少一条回传通道已配置',
    (appR.ok && n(appR, 'n') > 0) || (mmpR.ok && n(mmpR, 'n') > 0),
    '站内埋点（X-Track-Key）或 MMP postback 至少配一条；两条都配可走 /api/attrib/reconcile 双通道对账',
    {
      value: { track_apps: appR.ok ? n(appR, 'n') : null, mmp_configs: mmpR.ok ? n(mmpR, 'n') : null },
      href: '/adv-attribution.html', blocking: true,
    });

  const blocking = checks.filter(c => c.blocking && !c.ok);
  const preflight = {
    ready: blocking.length === 0,
    checks,
    blocking_failed: blocking.map(c => c.key),
    note: blocking.length
      ? '开投前还差 ' + blocking.length + ' 项转化信号配置：第一条转化将无法计入 ROAS'
      : '转化信号管道已就绪：第一条带金额的转化回来就能算 ROAS',
  };

  // ── 实收数据：投后才有，不知道就是 0，不编数字 ─────────────────────────────
  const conversions = convR.ok ? n(convR, 'n') : 0;
  const revenueCny = +(Math.max(convR.ok ? n(convR, 'amt') : 0, evR.ok ? n(evR, 'amt') : 0)).toFixed(2);
  const observed = {
    window_days: WINDOW_DAYS,
    conversions_30d: conversions,
    revenue_cny_30d: revenueCny,
    site_events_30d: evR.ok ? n(evR, 'n') : 0,
    revenue_events_30d: evR.ok ? n(evR, 'roas_n') : 0,
    mmp_conversions_30d: convR.ok ? n(convR, 'mmp_n') : 0,
    clicks_30d: clickR.ok ? n(clickR, 'n') : 0,
    unavailable: [appR, mmpR, evR, convR, clickR].filter(r => !r.ok).length,
  };
  const roasReady = observed.conversions_30d > 0 && observed.revenue_cny_30d > 0;

  let verdict, nextActions = [];
  if (!preflight.ready) {
    verdict = '转化信号未就绪：ROAS 口径在第一天不成立，预算自动调优会因「有转化但无金额回传」跳过';
    nextActions = checks.filter(c => !c.ok).map(c => ({ key: c.key, action: c.how, href: c.href || '' }));
  } else if (!roasReady) {
    verdict = '管道已就绪，近 ' + WINDOW_DAYS + ' 天还没有带金额的转化回传（新账户属正常）；首条转化回来后 ROAS 即可计算';
    nextActions = [{ key: 'first_conversion', action: '跑一轮投放后，按事件字典回传带 value + currency 的收入事件（purchase / subscribe / renew）', href: '/api/attrib/spec' }];
  } else {
    verdict = 'ROAS 口径成立：近 ' + WINDOW_DAYS + ' 天 ' + observed.conversions_30d + ' 笔转化 / ¥' + revenueCny.toFixed(2) + ' 回传金额';
  }

  return {
    ok: true, advertiser,
    stage: observed.conversions_30d > 0 ? 'live' : 'before_launch',
    preflight, observed, roas_ready: roasReady,
    // 与 budget_tuner.js 的护栏同一口径：让客户知道"没金额"会连带影响什么
    budget_tune_impact: roasReady
      ? '有真实金额回传，预算自动调优可按 ROAS 决策'
      : '无金额回传时 budget_tuner 会跳过 ROAS 决策（防止把跑得好的激励计划误砍）',
    verdict, next_actions: nextActions,
    links: { console: '/adv-attribution.html', spec: '/api/attrib/spec', reconcile: '/api/attrib/reconcile' },
  };
}

module.exports = { readiness, revenueEventsOf, WINDOW_DAYS };
