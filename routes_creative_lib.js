/**
 * routes_creative_lib.js —— 素材库「管理」能力 + 素材 ⇄ 计划 多对多
 * ---------------------------------------------------------------
 * 挂载方式（server.js，一行）：
 *   require('./routes_creative_lib')({ app, pool, security });
 *
 * 为什么要有这个文件（用户反馈："素材库很重要，但很难管理"）：
 *   ① 素材与计划原来是【单值从属】creatives.campaign_id —— 一支素材只能属于一条计划，
 *      既不能跨计划复用，也让"素材库"退化成"某条计划的附属品"，而不是资产库。
 *      AppLovin Media Library / 汇量创意库 / Google Asset library 都是【全局资产 + 引用】模型。
 *   ② 缺少管理动作：没有标签/分组、没有批量停用与删除、看不出哪些素材是闲置的。
 *
 * 改造策略（可回滚）：
 *   新增 campaign_creative(campaign_id, creative_id) 关联表实现多对多；
 *   历史数据一次性迁移（INSERT IGNORE，幂等）；
 *   读取一律【关联表优先，没有就回退 creatives.campaign_id 旧逻辑】—— 关联表为空时行为与改造前完全一致。
 *
 * 端点（admin / advertiser，广告主只看自己名下素材）：
 *   GET  /api/creative-lib/usage   素材被哪些计划引用（含闲置识别）
 *   GET  /api/creative-lib/tags    已用标签列表
 *   POST /api/creative-lib/bulk    批量动作：pause / resubmit / delete / tag
 */
module.exports = function register(ctx) {
  const { app, pool, security } = ctx || {};
  if (!app || !pool || !security) throw new Error('[routes_creative_lib] missing ctx: app/pool/security');

  const AUTH = security.requireAuth('admin', 'advertiser');

  // ── 表与迁移（幂等，失败不影响主流程）─────────────────────────────────
  async function ensureTables() {
    try {
      await pool.query(`CREATE TABLE IF NOT EXISTS campaign_creative (
        id INT AUTO_INCREMENT PRIMARY KEY,
        campaign_id INT NOT NULL,
        creative_id INT NOT NULL,
        advertiser VARCHAR(128) DEFAULT '',
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        UNIQUE KEY uk_cc (campaign_id, creative_id),
        INDEX idx_creative (creative_id),
        INDEX idx_campaign (campaign_id)
      )`);
    } catch (e) { console.warn('[creative_lib] campaign_creative:', e.message); }
    try { await pool.query("ALTER TABLE creatives ADD COLUMN tag VARCHAR(64) DEFAULT ''"); } catch (e) {}
    // 历史数据迁移：把"素材归属某计划"的旧关系写进关联表（IGNORE 保证重复执行无副作用）
    try {
      await pool.query('INSERT IGNORE INTO campaign_creative (campaign_id, creative_id, advertiser) '
        + 'SELECT campaign_id, id, advertiser FROM creatives WHERE campaign_id > 0');
    } catch (e) {}
  }
  ensureTables();

  function advOf(req) {
    return (req.account && req.account.t === 'advertiser') ? String(req.account.s || '') : String((req.query && req.query.advertiser) || '').trim();
  }

  // ── 素材被哪些计划引用（含"闲置"识别）────────────────────────────────
  app.get('/api/creative-lib/usage', AUTH, async (req, res) => {
    const adv = advOf(req);
    try {
      const [byLink] = await pool.query(
        'SELECT cc.creative_id, GROUP_CONCAT(cc.campaign_id) cids, COUNT(*) n '
        + 'FROM campaign_creative cc JOIN creatives c ON c.id = cc.creative_id '
        + (adv ? 'WHERE c.advertiser = ? ' : '') + 'GROUP BY cc.creative_id', adv ? [adv] : []).catch(() => [[]]);
      const map = {};
      (byLink || []).forEach(r => {
        map[Number(r.creative_id)] = {
          campaigns: String(r.cids || '').split(',').map(Number).filter(x => x > 0),
          n: Number(r.n) || 0, source: 'link'
        };
      });
      // 回退：关联表里没有的素材，按旧的 creatives.campaign_id 单值关系补一条（兼容未迁移/手工写入的数据）
      const [rows] = await pool.query(
        'SELECT id, campaign_id FROM creatives ' + (adv ? 'WHERE advertiser = ? ' : '') + 'ORDER BY id DESC LIMIT 500',
        adv ? [adv] : []).catch(() => [[]]);
      (rows || []).forEach(c => {
        const id = Number(c.id);
        if (map[id]) return;
        const cid = Number(c.campaign_id) || 0;
        map[id] = { campaigns: cid ? [cid] : [], n: cid ? 1 : 0, source: 'legacy' };
      });
      res.json({ ok: true, advertiser: adv, usage: map });
    } catch (e) { res.status(500).json({ error: e.message }); }
  });

  // ── 已用标签（供素材库筛选下拉）───────────────────────────────────────
  app.get('/api/creative-lib/tags', AUTH, async (req, res) => {
    const adv = advOf(req);
    try {
      const [rows] = await pool.query(
        "SELECT DISTINCT tag FROM creatives WHERE tag <> '' " + (adv ? 'AND advertiser = ? ' : '') + 'ORDER BY tag LIMIT 100',
        adv ? [adv] : []).catch(() => [[]]);
      res.json({ ok: true, tags: (rows || []).map(r => r.tag).filter(Boolean) });
    } catch (e) { res.status(500).json({ error: e.message }); }
  });

  // ── 批量动作：暂停 / 重新送审 / 删除 / 打标签 ──────────────────────────
  // 素材一多，"逐支点删除"不可能用；批量动作必须带确认与结果计数（成功/失败分开报）。
  app.post('/api/creative-lib/bulk', AUTH, async (req, res) => {
    const b = req.body || {};
    const ids = Array.isArray(b.ids) ? b.ids.map(Number).filter(x => x > 0) : [];
    const action = String(b.action || '').toLowerCase();
    if (!ids.length) return res.status(400).json({ error: 'ids 必填（至少 1 支素材）' });
    if (!['pause', 'resubmit', 'delete', 'tag'].includes(action)) {
      return res.status(400).json({ error: 'action 只能是 pause / resubmit / delete / tag' });
    }
    const adv = advOf(req);
    try {
      // 归属过滤：广告主只能动自己的素材
      const [mine] = await pool.query('SELECT id FROM creatives WHERE id IN (?) ' + (adv ? 'AND advertiser = ?' : ''),
        adv ? [ids, adv] : [ids]).catch(() => [[]]);
      const okIds = (mine || []).map(m => Number(m.id));
      if (!okIds.length) return res.status(403).json({ error: '没有可操作的素材（可能不属于当前广告主）' });

      let affected = 0;
      if (action === 'pause') {
        const [r] = await pool.query("UPDATE creatives SET creative_status='paused' WHERE id IN (?)", [okIds]);
        affected = r.affectedRows || 0;
      } else if (action === 'resubmit') {
        const [r] = await pool.query("UPDATE creatives SET creative_status='pending' WHERE id IN (?)", [okIds]);
        affected = r.affectedRows || 0;
      } else if (action === 'delete') {
        await pool.query('DELETE FROM campaign_creative WHERE creative_id IN (?)', [okIds]).catch(() => {});
        const [r] = await pool.query('DELETE FROM creatives WHERE id IN (?)', [okIds]);
        affected = r.affectedRows || 0;
      } else {
        const tag = String(b.tag || '').trim().slice(0, 64);
        const [r] = await pool.query('UPDATE creatives SET tag = ? WHERE id IN (?)', [tag, okIds]);
        affected = r.affectedRows || 0;
      }
      await security.logAudit(req, 'creative:bulk', action, 'ids=' + okIds.join(',') + (b.tag ? (' tag=' + b.tag) : '')).catch(() => {});
      res.json({ ok: true, action, requested: ids.length, affected, skipped: ids.length - okIds.length });
    } catch (e) { res.status(500).json({ error: e.message }); }
  });
};
