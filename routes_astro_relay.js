/* routes_astro_relay.js —— /astro/ 自营演示站支撑（2026-10-24 从 server.js 拆出）
 *
 * 定位（拆分口径）：/astro/ 是验证"媒体侧数据闭环"的自营演示站；这两个端点是它的服务端胶水，
 *   与平台主链路低耦合，故独立成文件：
 *   - POST /api/astro/reward   发奖中继：浏览器不持密钥，签名复用 /s2s/reward 同一套（s2sSign）；
 *   - GET  /api/publisher/boot 公开启动配置：只返回页面本就要用的公开信息，绝不返回 api_key。
 * 行为不变：逐字节搬运，鉴权/域名校验/缓存头与拆分前一致。
 */
'use strict';
const sdkVersion = require('./sdk_version');

let app, pool, normalizeDomain, s2sSign, PORT, cache, metrics;

function mountReward(c) {
  app = c.app; pool = c.pool; normalizeDomain = c.normalizeDomain; s2sSign = c.s2sSign; PORT = c.PORT;
  cache = c.cache; metrics = c.metrics;
// ===== 媒体自营站点发奖中继（/astro/ 用）=====
// 背景：以前 /astro/app.js 里直接放 api_key 做 rewardDemo，等于把服务端密钥交给全网。
// 现在浏览器只调用本端点；密钥从 publishers 表读取，签名与 /s2s/reward 完全同一套。
// 只允许「本站域名 + 真实存在的 imp_id」：避免被别站拿来当免费签名机。
// R2（2026-10-26）中继升级为全媒体官方联调通道：
//   · 来源校验泛化——不再只认 dellai.xyz 自营页；Origin/Referer 必须是「该 publisher 自己
//     的已入驻域名」（或就是 dellai.xyz 本站），冒用别家 publisher 的第三方页面仍然 403；
//   · 加 CORS 回显（仅放行校验通过的来源）——第三方页面跨域调用才能拿到 JSON 响应；
//   · 防滥用锚点不变：imp_id 必须是【该 publisher 自己的真实成交】，伪造/转借 imp_id 仍被拒。
// CORS 预检：第三方页面的跨域 POST 会先发 OPTIONS，必须应答否则 fetch 直接失败
app.options('/api/astro/reward', (req, res) => {
  const origin = String(req.headers.origin || '');
  const host = normalizeDomain(req.headers['x-forwarded-host'] || req.headers.host || '');
  const o = normalizeDomain(origin.replace(/^https?:\/\//i, '').split(/[/:?#]/)[0] || '');
  const pub = normalizeDomain(((req.query && req.query.publisher) || '') || host);
  const ok = !o || o === host || (pub && (o === pub || o.endsWith('.' + pub)));
  if (origin && ok) {
    res.set('Access-Control-Allow-Origin', origin);
    res.set('Vary', 'Origin');
    res.set('Access-Control-Allow-Headers', 'Content-Type');
    res.set('Access-Control-Allow-Methods', 'POST, OPTIONS');
    res.set('Access-Control-Max-Age', '86400');
  }
  res.status(204).end();
});
// R3b（2026-10-27）中继生产化加固：此前中继只做"来源+真实成交"校验，没有量级防线。
// 三道闸（env 可调）：
//   ① 每 publisher 滑动窗限流 RELAY_RPM（默认 30 次/分钟）——防脚本轰击/前端死循环重试；
//   ② 每 publisher 日发奖配额 RELAY_DAILY_CAP（默认 300 次/日）——防刷量套取平台代签；
//   ③ 超限计数进 metrics（relay_rate_limited / relay_daily_capped），运营侧可观测、可封禁。
// 口径结论：加防后中继可支撑中小媒体【直接生产使用】（≤日配额）；放量或需自有风控时，
// 用 docs/reward-server-template.js 一键迁移自建 HMAC 服务（见 PUBLISHER-GUIDE §2.0）。
const RELAY_RPM = Number(process.env.RELAY_RPM || 30);
const RELAY_DAILY_CAP = Number(process.env.RELAY_DAILY_CAP || 300);
const _relayWin = new Map();   // pub -> 最近 60s 时间戳数组（单 worker 粒度；多 worker 各自限流，总量≈N×worker，可接受）
function relayRateAllow(pub) {
  const now = Date.now();
  const arr = (_relayWin.get(pub) || []).filter(t => now - t < 60000);
  if (arr.length >= RELAY_RPM) { _relayWin.set(pub, arr); return false; }
  arr.push(now); _relayWin.set(pub, arr);
  if (_relayWin.size > 5000) _relayWin.clear();   // 防长期驻留膨胀
  return true;
}
async function relayDailyAllow(pub) {
  const day = new Date().toISOString().slice(0, 10);
  const k = 'relay:daily:' + pub + ':' + day;
  const cur = Number(await cache.get(k)) || 0;
  if (cur >= RELAY_DAILY_CAP) return false;
  await cache.set(k, cur + 1, 90000).catch(() => {});
  return true;
}
app.post('/api/astro/reward', async (req, res) => {
  try {
    const b = req.body || {};
    const host = normalizeDomain(req.headers['x-forwarded-host'] || req.headers.host || '');
    const pub = normalizeDomain(b.publisher || host);
    const impid = String(b.impid || '').trim();
    if (!pub || !impid) return res.status(400).json({ ok: false, granted: false, reason: 'MISSING_FIELDS' });
    // 量级防线在最前面：无论后续校验成败，先挡住频次（攻击者最便宜的成本就是重放）
    if (!relayRateAllow(pub)) {
      try { metrics.incr('relay_rate_limited'); } catch (e) {}
      console.warn('[relay] rate-limited publisher=' + pub + ' rpm=' + RELAY_RPM);
      return res.status(429).json({ ok: false, granted: false, reason: 'RATE_LIMITED', retry_after_ms: 60000 });
    }
    if (!(await relayDailyAllow(pub))) {
      try { metrics.incr('relay_daily_capped'); } catch (e) {}
      console.warn('[relay] daily cap reached publisher=' + pub + ' cap=' + RELAY_DAILY_CAP + '——请迁移自建 HMAC 服务（docs/reward-server-template.js）');
      return res.status(429).json({ ok: false, granted: false, reason: 'DAILY_CAP_REACHED',
        hint: '该媒体当日发奖已达平台代签配额（' + RELAY_DAILY_CAP + ' 次）。放量请迁移自建发奖服务：docs/reward-server-template.js' });
    }
    // 跨站调用必须声明 publisher，且调用来源（Origin/Referer）必须是该 publisher 自己的域名
    const _originRaw = String(req.headers.origin || req.headers.referer || '');
    const origin = normalizeDomain(_originRaw.replace(/^https?:\/\//i, '').split(/[/:?#]/)[0] || '');
    const originOk = !origin || origin === host || origin === pub ||
      origin.endsWith('.' + pub) || pub.endsWith('.' + origin) || origin === ('www.' + pub);
    if (!originOk) return res.status(403).json({ ok: false, granted: false, reason: 'DOMAIN_MISMATCH' });
    if (host && pub !== host && pub !== origin) return res.status(403).json({ ok: false, granted: false, reason: 'DOMAIN_MISMATCH' });
    // CORS：只给通过来源校验的调用方回显（否则第三方页面的 fetch 读不到响应 JSON）
    if (origin && req.headers.origin) {
      res.set('Access-Control-Allow-Origin', req.headers.origin);
      res.set('Vary', 'Origin');
      res.set('Access-Control-Allow-Headers', 'Content-Type');
      res.set('Access-Control-Allow-Methods', 'POST, OPTIONS');
    }
    const [[p]] = await pool.query('SELECT api_key FROM publishers WHERE domain=?', [pub]);
    if (!p || !p.api_key) return res.status(404).json({ ok: false, granted: false, reason: 'UNKNOWN_PUBLISHER' });
    const [[win]] = await pool.query('SELECT campaign_id FROM bid_win_log WHERE imp_id=? AND publisher=? LIMIT 1', [impid, pub]).catch(() => [[]]);
    if (!win) return res.status(403).json({ ok: false, granted: false, reason: 'NO_IMPRESSION' });
    const cid = Number(b.cid || win.campaign_id || 0);
    const watchedMs = Math.max(0, Math.floor(Number(b.watchedMs) || 0));
    const durationMs = Math.max(0, Math.floor(Number(b.durationMs) || 0));
    const ts = Date.now();
    const sig = s2sSign(p.api_key, impid, cid, watchedMs, durationMs, ts);
    const base = process.env.INTERNAL_BASE || ('http://127.0.0.1:' + PORT);
    const r = await fetch(base + '/s2s/reward', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ impid, cid, publisher: pub, watchedMs, durationMs, ts, sig,
        device_fp: String(b.device_fp || '') }),
    });
    const d = await r.json().catch(() => ({}));
    return res.status(r.status).json({
      ok: !!d.granted, granted: !!d.granted,
      reason: d.why || d.reason || (d.granted ? 'GRANTED' : 'S2S_REJECTED'),
      ratio: d.ratio, settlement: 'server-authoritative',
    });
  } catch (e) {
    return res.status(500).json({ ok: false, granted: false, reason: 'RELAY_ERROR', detail: e.message });
  }
});
}

function mountBoot(c) {
  app = c.app; pool = c.pool; normalizeDomain = c.normalizeDomain;
// ===== P0：媒体公开启动配置（给 /astro/ 这类自有站点用）=====
// 只返回“本来就会出现在页面里”的公开信息：publishable_key、审核状态、启用中的广告单元。
// 绝不返回 api_key / 收款信息；页面不再需要把密钥硬编码进 app.js。
// ── placement 注册表（2026-10-25 二版）：数据引擎驱动埋点的核心 ──
// 页面只报「placement 名」，绝不持单元 ID；单元由平台按 placement→(名称,形态) 解析下发。
// 换单元/重建单元只动平台侧，页面零改动——杜绝页面硬编码假 ID 造成的对账黑洞。
// hint 必须是单元名的唯一子串（用全名最稳）。
// pk（R5 2026-10-26）：产品键，与 /free-tools.html 的 data-product 对齐——boot 下发给页面，
// 页面/SDK 透传进竞价请求 imp.ext.product_key，胜出流水按它归因，彻底取代"单元名称模糊匹配"。
const PLACEMENTS = {
  // ── AI 原生位（2026-10-27）：答案赞助 / 生成提示 / 任务奖励 ──
  // ai_result：AI 结果尾部"赞助推荐"卡（答案下方、可关闭、明示广告）——LLM 应用最黄金的位；
  // ai_hint：生成等待页的一行赞助提示（不遮挡进度，阶段触发 generating）；
  // ai_task：任务奖励位——广告主 1 道轻互动题，点选即结算发奖（S2S 令牌，与激励视频同一权威）。
  astro_ai_result:      { hint: '星座互动版-AI答案赞助位', format: 'ai_result', pk: 'astrology' },
  ziwei_ai_result:      { hint: '紫微-AI答案赞助位',       format: 'ai_result', pk: 'ziwei' },
  ziwei_task:           { hint: '紫微-任务奖励位',         format: 'ai_task',   pk: 'ziwei' },
  tarot_ai_result:      { hint: '塔罗-AI答案赞助位',       format: 'ai_result', pk: 'tarot' },
  tarot_task:           { hint: '塔罗-任务奖励位',         format: 'ai_task',   pk: 'tarot' },
  writing_ai_result:    { hint: '写作助手-AI答案赞助位',   format: 'ai_result', pk: 'writing' },
  writing_task:         { hint: '写作助手-任务奖励位',     format: 'ai_task',   pk: 'writing' },
  // homework_ai_result 已于 2026-11-03 移除：作业本页面撤下（noindex 保留），死条目无消费方
  t2v_ai_result:        { hint: '文生视频-AI答案赞助位',   format: 'ai_result', pk: 'image' },
  t2v_ai_hint:          { hint: '文生视频-AI生成提示位',   format: 'ai_hint',   pk: 'image' },
  t2v_task:             { hint: '文生视频-任务奖励位',     format: 'ai_task',   pk: 'image' },
  astro_deep_unlock:    { hint: '星盘相位-激励位', format: 'rewarded', pk: 'astrology' },
  astro_native:         { hint: '星盘相位-原生位', format: 'native',    pk: 'astrology' },
  mystic_deep_unlock:   { hint: '星座站-激励位',     format: 'rewarded', pk: 'astrology' },
  mystic_compat_unlock: { hint: '速配激励位',        format: 'rewarded', pk: 'astrology' },
  mystic_native:        { hint: '星座站-原生位',     format: 'native',    pk: 'astrology' },
  ziwei_deep_unlock:    { hint: '紫微斗数-激励位',   format: 'rewarded', pk: 'ziwei' },
  ziwei_native:         { hint: '紫微斗数-原生位',   format: 'native',    pk: 'ziwei' },  tarot_deep_unlock:    { hint: '塔罗-激励位',       format: 'rewarded', pk: 'tarot' },
  tarot_native:         { hint: '塔罗-原生位',       format: 'native',   pk: 'tarot' },
  // 2026-10-29：站内「玩一下」位置 —— 卡片式试玩（广告主自己的 HTML5 小游戏），
  // 只在解牌结果出来后请求，不打断抽牌。
  tarot_playable:       { hint: '塔罗-试玩位',       format: 'playable', pk: 'tarot' },
  t2v_credit:           { hint: '美图工具-激励位',   format: 'rewarded', pk: 'image' },
  t2v_native:           { hint: '美图工具-原生位',   format: 'native',    pk: 'image' },
  writing_deep_unlock:  { hint: '写作助手-激励位',   format: 'rewarded', pk: 'writing' },
  writing_native:       { hint: '写作助手-原生位',   format: 'native',    pk: 'writing' },
  homework_tutor_unlock:{ hint: '家庭作业本-激励位', format: 'rewarded', pk: 'homework' },
  homework_banner:      { hint: '家庭作业本-横幅位', format: 'banner',    pk: 'homework' },
  seochk_deep_unlock:   { hint: '落地页体检-激励位', format: 'rewarded', pk: 'seo-check' },
  seochk_native:        { hint: '落地页体检-原生位', format: 'native',    pk: 'seo-check' },
  appreport_banner:     { hint: 'App情报-横幅位',    format: 'banner',    pk: 'app-report' },
  ecpm_mrec:            { hint: 'eCPM打分器-中矩形', format: 'mrec',      pk: 'ecpm' },
  // 2026-10-30：小红书引流页（/xhs/）首个变现位 —— 站群外部流量入口，产品归因 pk=xhs
  xhs_native:           { hint: '小红书引流页-原生位', format: 'native',   pk: 'xhs' },
  // 2026-10-30：站内全形态覆盖（演示 19 形式 → dellai.xyz 真实单元），pk=site；
  // 验证页 /all-formats.html 引擎驱动逐格式请求，作为媒体侧的"全形式自检台"。
  site_interstitial:    { hint: '站内-全屏插屏位',     format: 'interstitial', pk: 'site' },
  site_ai_inline:       { hint: '站内-AI对话流内嵌位', format: 'ai_inline',    pk: 'site' },
  site_ai_followup:     { hint: '站内-AI追问建议位',   format: 'ai_followup',  pk: 'site' },
  site_ai_reward:       { hint: '站内-AI自愿激励位',   format: 'ai_reward',    pk: 'site' },
  site_splash:          { hint: '站内-开屏位',         format: 'splash',       pk: 'site' },
  site_app_open:        { hint: '站内-应用打开位',     format: 'app_open',     pk: 'site' },
  site_float:           { hint: '站内-浮标位',         format: 'float',        pk: 'site' },
  site_interactive:     { hint: '站内-互动广告位',     format: 'interactive',  pk: 'site' },
  site_view:            { hint: '站内-应用内View位',   format: 'view',         pk: 'site' },
  site_icon:            { hint: '站内-图标下载位',     format: 'icon',         pk: 'site' },
  site_push:            { hint: '站内-推送位',         format: 'push',         pk: 'site' },
  // ── 美图 / 今日星历（2026-10-31 新增免费工具产品，publisher=dellai.xyz=lihuan_3920）──
  t2i_credit:           { hint: '美图-激励位',         format: 'rewarded',     pk: 't2i' },
  t2i_native:           { hint: '美图-信息流位',       format: 'native',       pk: 't2i' },
  starcal_unlock:       { hint: '星历-激励位',         format: 'rewarded',     pk: 'starcal' },
  starcal_native:       { hint: '星历-信息流位',       format: 'native',       pk: 'starcal' },
  // ── 楔子 A 每日运势合并页（/tool/fortune.html，2026-12-25）──
  // 专用单元「每日运势-原生位 / 每日运势-激励位」由 scripts/seed-fortune-units.js
  // 幂等创建（或媒体后台手工建同名单元）；seed 未跑之前 fallbackHint 复用塔罗单元
  // 保证有填充，pk=fortune 单独归因，页面零改动。
  fortune_native:       { hint: '每日运势-原生位', fallbackHint: '塔罗-原生位', format: 'native',   pk: 'fortune' },
  fortune_deep_unlock:  { hint: '每日运势-激励位', fallbackHint: '塔罗-激励位', format: 'rewarded', pk: 'fortune' },
};
app.get('/api/publisher/boot', async (req, res) => {
  try {
    const dom = normalizeDomain(req.query.domain || req.headers['x-forwarded-host'] || req.headers.host || '');
    if (!dom) return res.status(400).json({ error: 'domain required' });
    const [[p]] = await pool.query('SELECT domain,name,publishable_key,review_status,review_note,cat FROM publishers WHERE domain=?', [dom]);
    if (!p) return res.status(404).json({ error: 'publisher not found', domain: dom, hint: '先到 /register.html#publisher 入驻' });
    const [units] = await pool.query("SELECT ad_unit_id,name,format,floor_cny,size,app_id,product_key,review_status FROM ad_units WHERE publisher=? AND status=1 AND visible=1 AND review_status<>'rejected' ORDER BY id DESC", [dom]);
    // 每种格式取一个，供页面免硬编码。默认“最新创建”；但一个域名下挂多款产品时
    // （dellai.xyz 站群：星座/紫微/美图/写作…各一个原生位），按“最新”会把紫微的位
    // 发给星座页 → 曝光归因到错误的产品。因此支持 ?unit_name= 提示：带提示时优先取
    // 名称包含提示词的位（如 unit_name=星座 → 星座站-原生位 + 星座互动版-激励位），无命中再回落最新。
    const hint = String(req.query.unit_name || '').trim();
    const byFormat = {};
    const pick = (list) => {
      if (!list.length) return null;
      if (hint) { const m = list.find(u => String(u.name || '').indexOf(hint) >= 0); if (m) return m; }
      return list[0];
    };
    for (const f of ['native', 'rewarded', 'banner', 'mrec', 'interstitial', 'ai_result', 'ai_hint', 'ai_task']) {
      const u = pick(units.filter(x => String(x.format) === f));
      if (u) byFormat[f] = u;
    }
    // ── placement 解析（数据引擎驱动）：?placements=a,b,c → 每个直接给单元实体 ──
    const placements = {};
    const reqPlacements = String(req.query.placements || '').split(',').map(s => s.trim()).filter(Boolean);
    for (const key of reqPlacements) {
      const def = PLACEMENTS[key];
      if (!def) continue;
      const u = units.find(x => String(x.format) === def.format && String(x.name || '').indexOf(def.hint) >= 0)
        || (def.fallbackHint ? units.find(x => String(x.format) === def.format && String(x.name || '').indexOf(def.fallbackHint) >= 0) : null);
      if (u) placements[key] = { ad_unit_id: u.ad_unit_id, format: u.format, name: u.name,
        floor_cny: Number(u.floor_cny) || 0, app_id: u.app_id || 0,
        product_key: def.pk || String(u.product_key || '') };   // R5：产品键随 placement 下发，SDK 透传进竞价请求
    }
    res.set('Cache-Control', 'public, max-age=30');
    res.json({
      ok: true, domain: p.domain, name: p.name || p.domain,
      cat: p.cat || '',              // 媒体申报品类：SDK 在页面没写 data-cat 时用它兜底
      publishable_key: p.publishable_key || '',
      review_status: p.review_status || 'approved',
      review_note: (p.review_status === 'rejected') ? (p.review_note || '') : '',
      // SDK 版本走唯一真源（sdk_version.js 读 pub_sdk.js 的 VERSION），不再硬编码
      sdk: { version: sdkVersion.VERSION, min_version: '2.1.2', url: sdkVersion.STABLE_URL },
      units: units.map(u => ({ ad_unit_id: u.ad_unit_id, name: u.name, format: u.format,
        floor_cny: Number(u.floor_cny) || 0, size: u.size || '', app_id: u.app_id || 0,
        product_key: String(u.product_key || ''),   // R5：单元级产品键（媒体后台可绑定），未绑定为 ''
        review_status: String(u.review_status || 'approved') })),
      by_format: byFormat,
      placements,
    });
  } catch (e) { res.status(500).json({ error: e.message }); }
});
}

module.exports = { mountReward, mountBoot };
