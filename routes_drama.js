'use strict';
/* routes_drama.js —— 短剧发行方接入模板 · 服务端剧集权益（2026-11-19）
 * ------------------------------------------------------------------
 * 职责：把"激励完播"变成**服务端剧集权益**——谁(sid)/哪部剧/哪一集/防重放，
 *       发行方剧站照此形状接入即可获得与平台账本一致的解锁工作流。
 * 口径纪律：
 *   · sid = 页面侧会话标识（demo 用 track sid / uuid；正式接入发行方换自己的 user_id）
 *   · impid 必须能在 bid_win_log 里对上一笔 rewarded 真实胜出（伪造解锁需要先真实扣费，经济上自限）
 *   · uk_impid 防重放（一个完播只能解锁一集）；uk_sid_ep 幂等（同集重复解锁返回 already）
 *   · 不做剧库/推荐/内容管理——那是发行方自己的系统
 */
module.exports = function register(ctx) {
  const { app, pool } = ctx || {};
  if (!app || !pool) throw new Error('[routes_drama] missing ctx: app/pool');

  async function ensureTables() {
    await pool.query(`CREATE TABLE IF NOT EXISTS drama_unlocks (
      id BIGINT AUTO_INCREMENT PRIMARY KEY,
      sid VARCHAR(64) NOT NULL DEFAULT '',
      publisher VARCHAR(190) NOT NULL DEFAULT 'dellai.xyz',
      drama_id VARCHAR(64) NOT NULL DEFAULT '',
      episode_id INT NOT NULL,
      impid VARCHAR(64) NOT NULL,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      UNIQUE KEY uk_impid (impid),
      UNIQUE KEY uk_sid_ep (sid, drama_id, episode_id),
      INDEX idx_sid (sid, drama_id)
    )`).catch(e => { if (!/already exists/i.test(e.message)) throw e; });
  }

  // POST /api/drama/unlock  { sid, drama_id, episode_id, impid, publisher? }
  app.post('/api/drama/unlock', async (req, res) => {
    try {
      await ensureTables();
      const b = req.body || {};
      const sid = String(b.sid || '').trim().slice(0, 64);
      const dramaId = String(b.drama_id || '').trim().slice(0, 64);
      const publisher = String(b.publisher || 'dellai.xyz').trim().slice(0, 190);
      const ep = Number(b.episode_id);
      const impid = String(b.impid || '').trim().slice(0, 64);
      if (!sid || !dramaId || !impid) return res.status(400).json({ ok: false, error: 'sid/drama_id/impid 必填' });
      if (!Number.isInteger(ep) || ep < 1 || ep > 999) return res.status(400).json({ ok: false, error: 'episode_id 需为 1..999' });
      // ① impid 对账：必须是真实 rewarded 胜出（防伪造——伪造成本=一次真实完播扣费）
      const [[win]] = await pool.query(
        "SELECT id, campaign_id FROM bid_win_log WHERE imp_id=? AND ad_format='rewarded' AND created_at > NOW() - INTERVAL 1 DAY ORDER BY id DESC LIMIT 1", [impid]);
      if (!win) return res.status(403).json({ ok: false, error: 'impid 未对上近 24h 的激励胜出记录', code: 'IMPID_NOT_FOUND' });
      // ② 落权益（uk_impid 防重放 / uk_sid_ep 幂等）
      try {
        await pool.query(
          'INSERT INTO drama_unlocks (sid, publisher, drama_id, episode_id, impid) VALUES (?,?,?,?,?)',
          [sid, publisher, dramaId, ep, impid]);
        return res.json({ ok: true, unlocked: true, already: false, episode_id: ep, campaign_id: win.campaign_id });
      } catch (e) {
        if (/ Duplicate entry/.test(e.message) || /ER_DUP_ENTRY/.test(e.code || '')) {
          const [[dup]] = await pool.query('SELECT episode_id FROM drama_unlocks WHERE impid=? LIMIT 1', [impid]);
          if (dup) return res.status(409).json({ ok: false, error: '该完播已用于解锁', code: 'IMPID_REPLAY', episode_id: dup.episode_id });
          return res.json({ ok: true, unlocked: true, already: true, episode_id: ep });
        }
        throw e;
      }
    } catch (e) { return res.status(500).json({ ok: false, error: e.message }); }
  });

  // GET /api/drama/state?sid=&drama_id=  → { ok, unlocked:[集数] }（幂等读，刷新/换设备恢复进度用）
  app.get('/api/drama/state', async (req, res) => {
    try {
      await ensureTables();
      const sid = String(req.query.sid || '').trim().slice(0, 64);
      const dramaId = String(req.query.drama_id || '').trim().slice(0, 64);
      if (!sid || !dramaId) return res.status(400).json({ ok: false, error: 'sid/drama_id 必填' });
      const [rows] = await pool.query(
        'SELECT episode_id, created_at FROM drama_unlocks WHERE sid=? AND drama_id=? ORDER BY episode_id ASC', [sid, dramaId]);
      return res.json({ ok: true, sid, drama_id: dramaId, unlocked: rows.map(r => r.episode_id), records: rows });
    } catch (e) { return res.status(500).json({ ok: false, error: e.message }); }
  });
};
