/* routes_astro_relay.js —— /astro/ 自营演示站支撑（2026-10-24 从 server.js 拆出）
 *
 * 定位（拆分口径）：/astro/ 是验证"媒体侧数据闭环"的自营演示站；这两个端点是它的服务端胶水，
 *   与平台主链路低耦合，故独立成文件：
 *   - POST /api/astro/reward   发奖中继：浏览器不持密钥，签名复用 /s2s/reward 同一套（s2sSign）；
 *   - GET  /api/publisher/boot 公开启动配置：只返回页面本就要用的公开信息，绝不返回 api_key。
 * 行为不变：逐字节搬运，鉴权/域名校验/缓存头与拆分前一致。
 */
'use strict';

let app, pool, normalizeDomain, s2sSign, PORT;

function mountReward(c) {
  app = c.app; pool = c.pool; normalizeDomain = c.normalizeDomain; s2sSign = c.s2sSign; PORT = c.PORT;
// ===== 媒体自营站点发奖中继（/astro/ 用）=====
// 背景：以前 /astro/app.js 里直接放 api_key 做 rewardDemo，等于把服务端密钥交给全网。
// 现在浏览器只调用本端点；密钥从 publishers 表读取，签名与 /s2s/reward 完全同一套。
// 只允许「本站域名 + 真实存在的 imp_id」：避免被别站拿来当免费签名机。
app.post('/api/astro/reward', async (req, res) => {
  try {
    const b = req.body || {};
    const host = normalizeDomain(req.headers['x-forwarded-host'] || req.headers.host || '');
    const pub = normalizeDomain(b.publisher || host);
    const impid = String(b.impid || '').trim();
    if (!pub || !impid) return res.status(400).json({ ok: false, granted: false, reason: 'MISSING_FIELDS' });
    // 跨站调用必须显式声明本站域名，且该域名必须已入驻；不允许替任意 publisher 签名
    if (host && pub !== host) return res.status(403).json({ ok: false, granted: false, reason: 'DOMAIN_MISMATCH' });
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
const PLACEMENTS = {
  astro_deep_unlock:    { hint: '星盘相位-激励位',   format: 'rewarded' },
  astro_native:         { hint: '星盘相位-原生位',   format: 'native' },
  mystic_deep_unlock:   { hint: '星座站-激励位',     format: 'rewarded' },
  mystic_compat_unlock: { hint: '速配激励位',        format: 'rewarded' },
  mystic_native:        { hint: '星座站-原生位',     format: 'native' },
  ziwei_deep_unlock:    { hint: '紫微斗数-激励位',   format: 'rewarded' },
  ziwei_native:         { hint: '紫微斗数-原生位',   format: 'native' },
  t2v_credit:           { hint: '美图工具-激励位',   format: 'rewarded' },
  t2v_native:           { hint: '美图工具-原生位',   format: 'native' },
  writing_deep_unlock:  { hint: '写作助手-激励位',   format: 'rewarded' },
  writing_native:       { hint: '写作助手-原生位',   format: 'native' },
  homework_tutor_unlock:{ hint: '家庭作业本-激励位', format: 'rewarded' },
  homework_banner:      { hint: '家庭作业本-横幅位', format: 'banner' },
  seochk_deep_unlock:   { hint: '落地页体检-激励位', format: 'rewarded' },
  seochk_native:        { hint: '落地页体检-原生位', format: 'native' },
  appreport_banner:     { hint: 'App情报-横幅位',    format: 'banner' },
  ecpm_mrec:            { hint: 'eCPM打分器-中矩形', format: 'mrec' },
};
app.get('/api/publisher/boot', async (req, res) => {
  try {
    const dom = normalizeDomain(req.query.domain || req.headers['x-forwarded-host'] || req.headers.host || '');
    if (!dom) return res.status(400).json({ error: 'domain required' });
    const [[p]] = await pool.query('SELECT domain,name,publishable_key,review_status,review_note FROM publishers WHERE domain=?', [dom]);
    if (!p) return res.status(404).json({ error: 'publisher not found', domain: dom, hint: '先到 /register.html#publisher 入驻' });
    const [units] = await pool.query("SELECT ad_unit_id,name,format,floor_cny,size,app_id,review_status FROM ad_units WHERE publisher=? AND status=1 AND visible=1 AND review_status<>'rejected' ORDER BY id DESC", [dom]);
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
    for (const f of ['native', 'rewarded', 'banner', 'mrec', 'interstitial']) {
      const u = pick(units.filter(x => String(x.format) === f));
      if (u) byFormat[f] = u;
    }
    // ── placement 解析（数据引擎驱动）：?placements=a,b,c → 每个直接给单元实体 ──
    const placements = {};
    const reqPlacements = String(req.query.placements || '').split(',').map(s => s.trim()).filter(Boolean);
    for (const key of reqPlacements) {
      const def = PLACEMENTS[key];
      if (!def) continue;
      const u = units.find(x => String(x.format) === def.format && String(x.name || '').indexOf(def.hint) >= 0);
      if (u) placements[key] = { ad_unit_id: u.ad_unit_id, format: u.format, name: u.name,
        floor_cny: Number(u.floor_cny) || 0, app_id: u.app_id || 0 };
    }
    res.set('Cache-Control', 'public, max-age=30');
    res.json({
      ok: true, domain: p.domain, name: p.name || p.domain,
      publishable_key: p.publishable_key || '',
      review_status: p.review_status || 'approved',
      review_note: (p.review_status === 'rejected') ? (p.review_note || '') : '',
      sdk: { version: '2.1.2', min_version: '2.1.2', url: '/pub_sdk.js?v=2.1.2' },
      units: units.map(u => ({ ad_unit_id: u.ad_unit_id, name: u.name, format: u.format,
        floor_cny: Number(u.floor_cny) || 0, size: u.size || '', app_id: u.app_id || 0,
        review_status: String(u.review_status || 'approved') })),
      by_format: byFormat,
      placements,
    });
  } catch (e) { res.status(500).json({ error: e.message }); }
});
}

module.exports = { mountReward, mountBoot };
