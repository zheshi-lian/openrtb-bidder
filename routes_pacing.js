/* routes_pacing.js —— Pacing 时段/频控/预算节奏 API
 * 2026-10-25 从 server.js 拆出。行为不变：块体逐字节搬运，原位置 mount。 */
'use strict';
const security = require('./security');

let app, pacing, assertCampaignOwner, normTimezone, normalizeFreqCap;
function mount(c) {
  app = c.app; pacing = c.pacing; assertCampaignOwner = c.assertCampaignOwner;
  normTimezone = c.normTimezone; normalizeFreqCap = c.normalizeFreqCap;
// ===== Pacing：时段 / 频控 / 预算节奏（已加鉴权：原先无鉴权，任何人可读写任意计划节奏）=====
app.get('/api/pacing/:cid', security.requireAuth('admin', 'advertiser'), async (req, res) => {
  const own = await assertCampaignOwner(req, Number(req.params.cid));
  if (!own.ok) return res.status(own.code).json({ error: own.msg });
  try { res.json(await pacing.delivery(Number(req.params.cid))); }
  catch (e) { res.status(500).json({ error: e.message }); }
});
app.post('/api/pacing/:cid', security.requireAuth('admin', 'advertiser'), async (req, res) => {
  const own = await assertCampaignOwner(req, Number(req.params.cid));
  if (!own.ok) return res.status(own.code).json({ error: own.msg });
  const b = req.body || {};
  // 入参归一化：freqCap 走同一套 {count,windowSec|windowHours,scope}，timezone 只认合法 IANA 名
  const patch = {
    mode: b.mode,
    daypart: b.daypart,
    timezone: b.timezone !== undefined ? normTimezone(b.timezone) : undefined,
  };
  if (b.freqCap !== undefined) patch.freqCap = normalizeFreqCap(b.freqCap);
  try { res.json(await pacing.save(Number(req.params.cid), patch)); }
  catch (e) { res.status(500).json({ error: e.message }); }
});

}
module.exports = { mount };
