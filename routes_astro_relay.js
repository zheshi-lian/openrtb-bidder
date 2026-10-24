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
app.get('/api/publisher/boot', async (req, res) => {
  try {
    const dom = normalizeDomain(req.query.domain || req.headers['x-forwarded-host'] || req.headers.host || '');
    if (!dom) return res.status(400).json({ error: 'domain required' });
    const [[p]] = await pool.query('SELECT domain,name,publishable_key,review_status,review_note FROM publishers WHERE domain=?', [dom]);
    if (!p) return res.status(404).json({ error: 'publisher not found', domain: dom, hint: '先到 /register.html#publisher 入驻' });
    const [units] = await pool.query("SELECT ad_unit_id,name,format,floor_cny,size,app_id,review_status FROM ad_units WHERE publisher=? AND status=1 AND visible=1 AND review_status<>'rejected' ORDER BY id DESC", [dom]);
    // 每种格式取“最新创建”的一个：页面只关心 native/rewarded/banner 各用哪个 ID，避免再硬编码
    const byFormat = {};
    for (const u of units) { if (!byFormat[u.format]) byFormat[u.format] = u; }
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
    });
  } catch (e) { res.status(500).json({ error: e.message }); }
});
}

module.exports = { mountReward, mountBoot };
