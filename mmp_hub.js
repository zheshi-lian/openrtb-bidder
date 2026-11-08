/**
 * mmp_hub.js —— 需求①「冷启动·MMP 数据回流」接入引擎
 * ---------------------------------------------------------------
 * 解决的问题（用户原话）：「mmp 目前广告主进来需要额外设置吗，能否接入可用的 mmp 数据回流」。
 * 现状：/api/track/mmp-postback 已能入账（验签/白名单/窗口/去重都在），但对广告主来说：
 *   ① 要自己拼一条带宏的 Postback URL —— 拼错一个宏名就永远收不到回传；
 *   ② 没有任何"我配好了吗"的自检手段 —— 接不通只能靠猜；
 *   ③ 无法按接入方定位（一个 imp_id 回传不匹配时，日志里看不出是谁发的）。
 *
 * 本模块把接入从「读文档自己拼」变成「点生成 → 复制粘贴 → 自检变绿」：
 *   - provision：生成 per-config 的 router_token（URL 内嵌鉴权，实时对账据此定位接入方），
 *     并返回【各家 MMP 可直接粘贴的 Postback URL 模板】（宏交给 MMP 替换）。
 *     为什么用 URL token 而不是强制 HMAC：真实 MMP 后台不会替你算 HMAC-SHA256，
 *     强制验签等于把 90% 的接入挡在门外；token 内嵌 URL 是所有 MMP 都支持的形态，
 *     而 HMAC（secret）与 IP 白名单保留为进阶可选项（对自研 S2S 的客户可用）。
 *   - health：近 24h/7d 入向回传量 + 命中率 + 事件明细 —— "接没接进来"一眼可见。
 *   - tokenLookup：回传端用它反查配置：即便 imp_id 不认识，也能把这条回传
 *     归到具体接入方并落日志（UNKNOWN_IMPRESSION），而不是静默丢掉。
 *
 * 数据返回闭环（写清楚，避免过度承诺）：
 *   MMP 回传 → /api/track/mmp-postback → conv_log → ① 报表 ROAS/CPA ② 在线模型
 *   trainConversion 正样本 ③ creativeAb 素材转化计数 ④ 归因窗口/去重。这就是"可用的
 *   MMP 数据回流"：不是把 MMP 的报表抄过来，而是把转化事实接进出价与报表链路。
 *   拉取 API 适配器（去调 MMP 的 Report API）刻意没做：那需要广告主提供 API Token，
 *   且各家接口不统一，postback 是行业默认且更实时。
 */
const crypto = require('crypto');

// ── 厂商目录：每家给出可粘贴模板所需的宏名 + 控制台配置步骤 ──────────
// 宏名纪律：不同 MMP / 不同后台版本的宏拼写有差异（如 clickid vs CLICK_ID vs click_id），
// 所以这里给出的模板采用各家文档中的常见拼写，并在 macro_note 里说明；服务端
// MMP_FIELD_MAP 同时识别 impid / imp_id / clickid / click_id 等多种字段名，容错。
const PROVIDERS = {
  appsflyer: {
    label: 'AppsFlyer', skan: true, revenue_currency_param: 'event_currency',
    macro_imp: '[CLICK_ID]', macro_event: '[EVENT_NAME]', macro_revenue: '[EVENT_REVENUE]',
    param: { imp: 'impid', event: 'event_name', amount: 'event_revenue' },
    steps: [
      'AppsFlyer 后台 → 配置 → 合作伙伴（Partner）→ 找到本平台（无则「添加合作伙伴」选 Custom/Agency）',
      '在合作伙伴的「Postback（回传）」页新建 Postback，事件勾选 install + 内购/订阅等关键事件',
      '把生成的 URL 原样粘贴进 Postback 地址栏（勾选点击时间戳等宏可自动填充）',
      '保存后在 AppsFlyer 的「测试」里发一条测试事件 —— 本平台健康检查会在 24h 内显示入向回传',
    ],
    macro_note: 'AppsFlyer 宏为 [方括号] 形态（如 [CLICK_ID]）；若你的后台显示 {clickid}，直接把 URL 里的 [CLICK_ID] 替换即可，服务端两种都认。',
  },
  adjust: {
    label: 'Adjust', skan: true, revenue_currency_param: 'currency',
    macro_imp: '{click_id}', macro_event: '{event}', macro_revenue: '{revenue}',
    param: { imp: 'impid', event: 'event_name', amount: 'event_revenue' },
    steps: [
      'Adjust 后台 → 渠道（Partner）中新增/编辑本平台，渠道归属选「网络」',
      '在「Postback」中新增全局 Postback，选择 All Events（或 install + 关键事件）',
      '粘贴生成的 URL 到 URL 栏；Adjust 会提示参数校验通过',
      '用 Adjust 的「测试控制台」触发一次测试事件验证链路',
    ],
    macro_note: 'Adjust 宏为 {花括号} 形态；部分版本点击 ID 宏名为 {click_id}（旧）/{tracker_click_id}，按后台提示替换。',
  },
  singular: {
    label: 'Singular', skan: true, revenue_currency_param: 'currency',
    macro_imp: '{click_id}', macro_event: '{event_name}', macro_revenue: '{revenue}',
    param: { imp: 'impid', event: 'event_name', amount: 'event_revenue' },
    steps: [
      'Singular 后台 → 合作伙伴配置 → 选择/新增本平台',
      '启用「S2S Postback」，事件选 All Events',
      '粘贴 URL；若 Singular 模板语法用 %{click_id}，保留 % 前缀即可',
      '在 Singular 的 Postback 日志中确认发出成功',
    ],
    macro_note: 'Singular 新版本宏常见 %{click_id}（带 % 前缀）；如后台如此提示，保留 % 前缀不影响服务端识别。',
  },
  kochava: {
    label: 'Kochava', skan: false, revenue_currency_param: 'currency',
    macro_imp: '{click_id}', macro_event: '{event_name}', macro_revenue: '{revenue}',
    param: { imp: 'impid', event: 'event_name', amount: 'event_revenue' },
    steps: [
      'Kochava 后台 → Attribution → Postbacks → 新建',
      '选择事件与目标 URL，粘贴生成的 URL',
      '在 Postback 测试工具中发送样例事件',
    ],
    macro_note: 'Kochava 宏为 {花括号} 形态；部分版本用 ${click_id}，替换宏前缀即可。',
  },
  tenjin: {
    label: 'Tenjin', skan: true, revenue_currency_param: 'currency',
    macro_imp: '{click_id}', macro_event: '{event_name}', macro_revenue: '{revenue}',
    param: { imp: 'impid', event: 'event_name', amount: 'event_revenue' },
    steps: [
      'Tenjin 后台 → Configure → Callbacks → 新建/选择本网络',
      '粘贴 URL，事件选 All Events',
      '用 Tenjin 的 Callback 测试功能验证一次',
    ],
    macro_note: 'Tenjin 宏为 {花括号} 形态，具体宏名以 Callbacks 页面的变量列表为准。',
  },
  branch: {
    label: 'Branch', skan: true, revenue_currency_param: 'currency',
    macro_imp: '{click_id}', macro_event: '{event_name}', macro_revenue: '{revenue}',
    param: { imp: 'impid', event: 'event_name', amount: 'event_revenue' },
    steps: [
      'Branch 后台 → Ads → Postback 管理 → 新增 Postback（本平台作为 Ad Partner）',
      '选择事件（Install + 自定义事件），粘贴 URL',
      '用 Branch 的 Event 测试工具验证',
    ],
    macro_note: 'Branch 宏常见 {click_id} / $click_id 两种前缀写法，按后台变量列表替换。',
  },
  skan: {
    label: 'Apple SKAN 4.0（不经过 MMP）', skan: true, postback_only: true,
    macro_imp: '', macro_event: '', macro_revenue: '',
    param: {},
    steps: [
      'iOS 端在 Info.plist 配置 NSAdvertisingAttributionReportEndpoint = https://dellai.xyz/api/attribution/skan/postback',
      '平台侧回传端点已上线：验签（SKAN_PUBKEY_PEM）→ 解码 CV → 落库 → 弱信号计入报表',
      'SKAN 为聚合延迟数据（24-72h），只作弱信号；实时优化仍走 MMP S2S 回传',
    ],
    macro_note: 'SKAN 由苹果直投本平台，不需要宏，也不需要 MMP —— 适合没有 MMP 的中小广告主，属于"零配置"归因。',
  },
};

const DEFAULT_BASE = 'https://' + (process.env.INTEL_OUR_DOMAIN || 'dellai.xyz');

function newToken() { return 'rt_' + crypto.randomBytes(16).toString('hex'); }

/** 表结构：router_token 是本模块引入的（per-config 接入指纹） */
async function ensureTables(pool) {
  await pool.query("ALTER TABLE mmp_configs ADD COLUMN router_token VARCHAR(64) DEFAULT ''").catch(() => {});
  await pool.query('ALTER TABLE mmp_configs ADD UNIQUE KEY uk_router_token (router_token)').catch(() => {});
  // mmp_postback_log 已在 server.js 建表；这里补齐查询常用索引（幂等）
  await pool.query('ALTER TABLE mmp_postback_log ADD INDEX idx_inbound (inbound, advertiser, created_at)').catch(() => {});
}

function providerList() {
  return Object.keys(PROVIDERS).map(k => Object.assign({ key: k }, PROVIDERS[k]));
}

function buildPostbackUrl(provider, token, base) {
  const p = PROVIDERS[provider];
  if (!p || p.postback_only) return '';
  const b = String(base || DEFAULT_BASE).replace(/\/+$/, '');
  const q = p.param;
  const parts = [
    'provider=' + provider,
    'rt=' + token,
    q.imp + '=' + encodeURIComponent(p.macro_imp),
    q.event + '=' + encodeURIComponent(p.macro_event),
    q.amount + '=' + encodeURIComponent(p.macro_revenue),
  ];
  return b + '/api/track/mmp-postback?' + parts.join('&');
}

/** 自检 URL：把宏换成真实样例值 + test=1（走合成曝光分支，不要求真实曝光即可验证全链路） */
function buildSelfTestUrl(provider, token, base) {
  const p = PROVIDERS[provider];
  if (!p || p.postback_only) return '';
  const b = String(base || DEFAULT_BASE).replace(/\/+$/, '');
  const parts = [
    'test=1',
    'provider=' + provider,
    'rt=' + token,
    'impid=' + encodeURIComponent('imp_test_' + Date.now()),
    'event_name=install',
    'event_revenue=9.9',
  ];
  return b + '/api/track/mmp-postback?' + parts.join('&');
}

/**
 * 生成接入包（幂等；rotate=1 时轮换 token——泄露/换人时用）
 * 返回对象里每一样都是复制即用的：postback_url 给 MMP 后台，self_test 命令给联调。
 */
async function provision(pool, opts) {
  const o = opts || {};
  const advertiser = String(o.advertiser || '').trim();
  if (!advertiser) return { ok: false, error: 'advertiser 必填' };
  const provider = String(o.provider || '').trim().toLowerCase();
  const p = PROVIDERS[provider];
  if (!p) return { ok: false, error: 'provider 需为 ' + Object.keys(PROVIDERS).join(' / ') };
  const base = String(o.base_url || DEFAULT_BASE).replace(/\/+$/, '');
  try {
    await ensureTables(pool);
    const [[exist]] = await pool.query('SELECT * FROM mmp_configs WHERE advertiser=? AND provider=? LIMIT 1',
      [advertiser, provider]).catch(() => [[null]]);
    const wantRotate = o.rotate === 1 || o.rotate === true;
    let token = exist && exist.router_token ? String(exist.router_token) : '';
    if (!token || wantRotate) token = newToken();
    const appId = String(o.app_id || (exist && exist.app_id) || '').trim().slice(0, 128);
    if (exist) {
      await pool.query('UPDATE mmp_configs SET router_token=?, app_id=?, enabled=1 WHERE id=?', [token, appId, exist.id]);
    } else {
      await pool.query(
        'INSERT INTO mmp_configs (advertiser,provider,app_id,router_token,enabled) VALUES (?,?,?,?,1)',
        [advertiser, provider, appId, token]);
    }
    // 入向回传 URL（给 MMP 后台粘贴）；skan 是"零配置"路径，没有 URL
    const postback_url = buildPostbackUrl(provider, token, base);
    // 自检 URL：test=1 走合成曝光分支（无需真实曝光即可验证全链路，含 token 校验）
    const self_test_url = p.postback_only
      ? base + '/api/attribution/skan/postback'
      : buildSelfTestUrl(provider, token, base);
    return {
      ok: true, advertiser, provider, provider_label: p.label,
      router_token: token, rotated: !!(wantRotate && (!exist || token !== (exist.router_token || ''))),
      app_id: appId,
      postback_url,
      self_test_url,
      instructions: p.steps,
      macro_note: p.macro_note,
      skan: p.skan ? {
        supported: true,
        note: provider === 'skan'
          ? 'Apple 直投本平台，无需 MMP 后台配置。'
          : 'MMP 侧开启 SKAN（Conversion Studio / SKAN 配置）即可，回传由苹果直投本平台端点，无需额外粘贴 URL。',
        endpoint: base + '/api/attribution/skan/postback',
      } : { supported: false },
      outbound_note: '反方向（点击 → MMP）：把平台点击通知配置在你 MMP 后台的「网络点击回调」，URL 用 {impid} 宏，' +
        '平台每次点击会带真实 imp_id 调用它；MMP 存下该 click id 后，转化回传时用 [CLICK_ID]/{click_id} 带回，形成闭环。',
      health_url: '/api/mmp/health',
      created_note: 'URL 里的 rt=<token> 是本配置的接入指纹，请勿公开；轮换（rotate=1）后旧 URL 立刻失效。',
    };
  } catch (e) { return { ok: false, error: e.message }; }
}

/** 回传端反查：用 rt token 定位配置（imp_id 不认识时也能定位接入方） */
async function tokenLookup(pool, token) {
  const t = String(token || '').trim().slice(0, 64);
  if (!t) return null;
  try {
    const [[row]] = await pool.query('SELECT * FROM mmp_configs WHERE router_token=? AND enabled=1 LIMIT 1', [t]).catch(() => [[null]]);
    return row || null;
  } catch (e) { return null; }
}

/** 接入健康度：接没接进来、匹配率多少、都收到了什么 */
async function health(pool, advertiser) {
  const adv = String(advertiser || '').trim();
  const out = {
    ok: true, advertiser: adv, status: 'not_configured',
    configs: [], inbound: { h24: 0, d7: 0, ok_h24: 0, ok_d7: 0, match_rate_h24: null, match_rate_d7: null },
    attributed: { conv_d7: 0, revenue_d7_cny: 0 },
    last_events: [], checklist: [],
  };
  try {
    await ensureTables(pool);
    const [cfgs] = await pool.query('SELECT * FROM mmp_configs WHERE advertiser=? ORDER BY id DESC', [adv]).catch(() => [[]]);
    out.configs = (cfgs || []).map(c => ({
      id: c.id, provider: c.provider, enabled: !!c.enabled,
      has_router_token: !!String(c.router_token || '').trim(),
      token_preview: c.router_token ? (String(c.router_token).slice(0, 7) + '…') : '',
      app_id: c.app_id || '', postback_url_set: !!String(c.postback_url || '').trim(),
      has_secret: !!String(c.secret || '').trim(), ip_allow_set: !!String(c.ip_allow || '').trim(),
    }));
    const count = async (sql, args) => { try { const [[r]] = await pool.query(sql, args); return Number(r.n) || 0; } catch (e) { return 0; } };
    out.inbound.h24 = await count("SELECT COUNT(*) n FROM mmp_postback_log WHERE advertiser=? AND inbound=1 AND created_at >= NOW() - INTERVAL 24 HOUR", [adv]);
    out.inbound.d7 = await count("SELECT COUNT(*) n FROM mmp_postback_log WHERE advertiser=? AND inbound=1 AND created_at >= NOW() - INTERVAL 7 DAY", [adv]);
    out.inbound.ok_h24 = await count("SELECT COUNT(*) n FROM mmp_postback_log WHERE advertiser=? AND inbound=1 AND ok=1 AND created_at >= NOW() - INTERVAL 24 HOUR", [adv]);
    out.inbound.ok_d7 = await count("SELECT COUNT(*) n FROM mmp_postback_log WHERE advertiser=? AND inbound=1 AND ok=1 AND created_at >= NOW() - INTERVAL 7 DAY", [adv]);
    if (out.inbound.h24 > 0) out.inbound.match_rate_h24 = +(out.inbound.ok_h24 / out.inbound.h24).toFixed(3);
    if (out.inbound.d7 > 0) out.inbound.match_rate_d7 = +(out.inbound.ok_d7 / out.inbound.d7).toFixed(3);
    out.attributed.conv_d7 = await count(
      "SELECT COUNT(*) n FROM conv_log c JOIN adv_campaign a ON a.id=c.campaign_id WHERE a.advertiser=? AND c.provider<>'' AND c.created_at >= NOW() - INTERVAL 7 DAY", [adv]);
    try {
      const [[rev]] = await pool.query(
        "SELECT COALESCE(SUM(c.amount),0) s FROM conv_log c JOIN adv_campaign a ON a.id=c.campaign_id WHERE a.advertiser=? AND c.provider<>'' AND c.created_at >= NOW() - INTERVAL 7 DAY", [adv]);
      out.attributed.revenue_d7_cny = +(Number(rev.s) || 0).toFixed(2);
    } catch (e) {}
    const [last] = await pool.query(
      "SELECT provider,imp_id,event,ok,amount_cny,sig_ok,url,created_at FROM mmp_postback_log WHERE advertiser=? AND inbound=1 ORDER BY id DESC LIMIT 10", [adv]).catch(() => [[]]);
    out.last_events = last || [];

    // 状态机 + 勾选清单（前端向导照此渲染红/绿）
    const anyToken = out.configs.some(c => c.has_router_token && c.enabled);
    const anyInbound = out.inbound.d7 > 0;
    out.status = anyInbound ? 'live' : (anyToken ? 'waiting' : 'not_configured');
    out.checklist = [
      { key: 'config', label: '已在平台生成接入包（router_token）', ok: anyToken, hint: '在「归因 & 事件」点「生成 MMP 接入包」' },
      { key: 'paste', label: 'Postback URL 已粘贴进 MMP 后台', ok: anyInbound, hint: '复制接入包里的 URL 到对应 MMP 的 Postback 配置' },
      { key: 'received', label: '收到过 MMP 入向回传', ok: anyInbound, hint: '在 MMP 后台发一条测试事件；或用接入包里的自检 URL 验证平台侧' },
      { key: 'matched', label: '回传成功匹配到曝光（命中率）', ok: (out.inbound.match_rate_d7 != null && out.inbound.match_rate_d7 > 0), hint: '命中率低通常是因为 outbound 点击回调没配（imp_id 未带进 MMP）' },
      { key: 'attributed', label: '转化已进入报表 / 模型', ok: out.attributed.conv_d7 > 0, hint: '回传成功即自动写入 conv_log 并回流出价模型' },
    ];
  } catch (e) { out.error = e.message; }
  return out;
}

/** 入向回传日志（对账用） */
async function postbackLog(pool, opts) {
  const o = opts || {};
  const limit = Math.max(1, Math.min(500, Number(o.limit) || 100));
  const args = [];
  let where = 'inbound=1';
  if (o.advertiser) { where += ' AND advertiser=?'; args.push(String(o.advertiser)); }
  if (o.ok === '1' || o.ok === '0') { where += ' AND ok=?'; args.push(Number(o.ok)); }
  args.push(limit);
  const [rows] = await pool.query(
    `SELECT id,provider,advertiser,imp_id,event,url,ok,amount_cny,sig_ok,created_at FROM mmp_postback_log WHERE ${where} ORDER BY id DESC LIMIT ?`, args);
  return rows || [];
}

// ── P0-1（2026-10-27 排期）：D 因子归因完整度真实化 ─────────────────────────
// 此前 bid_kernel 写死 attribRate=0.8/0.6（配了 MMP 就算 0.8），BP 承诺的
// "回传完整度直接进排序公式"没有兑现。现在按广告主滚动计算：近 7 天 inbound
// 回传中 ok=1 的比例（UNKNOWN_IMPRESSION / 验签失败都算不完整）。
// 口径：有配置且 7 天零回传 = 0.55（"配了没通"略差于无配置中性 0.6）；
// 无配置 = 0.6 兜底；结果 clamp(0.3~1) 与 deliveryFactor.attrib 的取值域一致。
// 进程内缓存 5 分钟：竞价热路径只查 Map，绝不做每请求 SQL。
const ATTRIB_TTL_MS = 5 * 60 * 1000;
const _attribCache = new Map();   // advertiser -> { v: {hasMmp, attribRate}, exp }

/** 同步读缓存：竞价热路径只走这里，miss 返回 null 由调用方异步补热，绝不 await SQL。 */
function attribPeek(advertiser) {
  const adv = String(advertiser || '').trim();
  if (!adv) return { hasMmp: false, attribRate: 0.6 };
  const hit = _attribCache.get(adv);
  return hit && hit.exp > Date.now() ? hit.v : null;
}

async function attribOf(pool, advertiser) {
  const adv = String(advertiser || '').trim();
  if (!adv) return { hasMmp: false, attribRate: 0.6 };
  const hit = _attribCache.get(adv);
  if (hit && hit.exp > Date.now()) return hit.v;
  let v = { hasMmp: false, attribRate: 0.6 };
  try {
    const [[cfg]] = await pool.query('SELECT COUNT(*) n FROM mmp_configs WHERE advertiser=? AND enabled=1', [adv]).catch(() => [[{ n: 0 }]]);
    const hasMmp = Number(cfg && cfg.n) > 0;
    if (hasMmp) {
      const [[r]] = await pool.query(
        'SELECT COUNT(*) total, COALESCE(SUM(ok=1),0) ok FROM mmp_postback_log WHERE advertiser=? AND inbound=1 AND created_at >= NOW() - INTERVAL 7 DAY', [adv]).catch(() => [[{ total: 0, ok: 0 }]]);
      const total = Number(r && r.total) || 0, ok = Number(r && r.ok) || 0;
      const rate = total > 0 ? (ok / total) : 0.55;
      v = { hasMmp, attribRate: Math.max(0.3, Math.min(1, +rate.toFixed(4))) };
    }
  } catch (e) { /* 查询失败保持兜底值，热路径绝不能挂 */ }
  _attribCache.set(adv, { v, exp: Date.now() + ATTRIB_TTL_MS });
  return v;
}

module.exports = { PROVIDERS, providerList, ensureTables, provision, tokenLookup, health, postbackLog, attribOf, attribPeek, buildPostbackUrl, buildSelfTestUrl, newToken, DEFAULT_BASE };
