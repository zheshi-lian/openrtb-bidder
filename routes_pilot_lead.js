/**
 * 首投包 P1 · 试投落地页留资（面霸垂类试投）
 * ---------------------------------------------------------------
 * 为什么独立成表而不复用 app_event/conv_log：
 *   · app_event 是媒体侧(publisher 维度)的产品埋点表，装不下"求职者留资"这个主体；
 *   · conv_log 只记 click/conversion 计数，没有联系人与需求字段——leads 的价值恰恰是"可联系的人"。
 * 归因链：落地页带 ?imp=<bid_win_log.imp_id> → 这里 join 出 campaign/publisher/advertiser，
 *   再写一条 attrib 事件（event=lead，走 hub.ingestEvent 同一条规范链路，imp→bid_win_log 归因），
 *   平台侧 adv_funnel_event 同步记 lead_submitted，漏斗与归因两本账都闭环。
 * 防滥用：蜜罐字段 + 联系方式最短校验 + 单 IP 每小时 5 条上限；写失败不掩盖（留资是本链路的目的本身）。
 */
const crypto = require('crypto');
const hub = require('./growth_attrib');

module.exports = function register(ctx) {
  const { app, pool, security, logFunnelEvent } = ctx || {};
  if (!app || !pool || !security) throw new Error('[routes_pilot_lead] missing ctx');

  let tableReady = null;
  function ensureTable() {
    if (!tableReady) {
      tableReady = pool.query(`CREATE TABLE IF NOT EXISTS pilot_leads (
        id BIGINT AUTO_INCREMENT PRIMARY KEY,
        advertiser VARCHAR(128) NOT NULL DEFAULT '',
        campaign_id INT NOT NULL DEFAULT 0,
        imp_id VARCHAR(64) NOT NULL DEFAULT '',
        publisher VARCHAR(128) NOT NULL DEFAULT '',
        name VARCHAR(32) NOT NULL DEFAULT '',
        contact VARCHAR(64) NOT NULL DEFAULT '',
        stage VARCHAR(24) NOT NULL DEFAULT '',
        target_company VARCHAR(64) NOT NULL DEFAULT '',
        target_role VARCHAR(64) NOT NULL DEFAULT '',
        timeline VARCHAR(16) NOT NULL DEFAULT '',
        ip16 CHAR(16) NOT NULL DEFAULT '',
        ua VARCHAR(255) NOT NULL DEFAULT '',
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        INDEX idx_pl_adv (advertiser),
        INDEX idx_pl_cid (campaign_id),
        INDEX idx_pl_ip_day (ip16, created_at))`)
        .then(() => {}).catch(e => { tableReady = null; throw e; });
    }
    return tableReady;
  }
  ensureTable().catch(() => {});

  function ip16(req) {
    return String((req.headers['x-forwarded-for'] || req.ip || '')).split(',')[0].trim().slice(0, 16);
  }

  app.post('/api/pilot/lead', async (req, res) => {
    try {
      const b = req.body || {};
      if (String(b.website || '').trim()) return res.json({ ok: true });  // 蜜罐：机器人静默吞掉
      const contact = String(b.contact || '').trim();
      if (contact.length < 5 || contact.length > 50) return res.status(400).json({ ok: false, error: '请填写有效的微信号或手机号' });
      const stage = String(b.stage || '').trim().slice(0, 24);
      if (!stage) return res.status(400).json({ ok: false, error: '请选择你的身份' });
      const ip = ip16(req);
      await ensureTable();
      const [[dup]] = await pool.query('SELECT COUNT(*) n FROM pilot_leads WHERE ip16=? AND created_at > NOW() - INTERVAL 1 HOUR', [ip]);
      if (Number(dup && dup.n) >= 5) return res.status(429).json({ ok: false, error: '提交过于频繁，请稍后再试' });

      // 归因解析：imp → bid_win_log → 计划/广告主/媒体（无 imp 的自然流量也收，campaign 记 0）
      const impId = String(b.imp_id || '').slice(0, 64);
      let campaignId = Number(b.campaign_id) || 0, advertiser = '', publisher = String(b.publisher || '').slice(0, 128);
      if (impId) {
        const [[w]] = await pool.query(
          'SELECT w.campaign_id, w.publisher, c.advertiser FROM bid_win_log w LEFT JOIN adv_campaign c ON c.id=w.campaign_id WHERE w.imp_id=? LIMIT 1', [impId]).catch(() => [[null]]);
        if (w) {
          campaignId = campaignId || Number(w.campaign_id) || 0;
          publisher = publisher || String(w.publisher || '');
          advertiser = String(w.advertiser || '');
        }
      }
      const [ins] = await pool.query(
        'INSERT INTO pilot_leads (advertiser,campaign_id,imp_id,publisher,name,contact,stage,target_company,target_role,timeline,ip16,ua) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)',
        [advertiser, campaignId, impId, publisher,
          String(b.name || '').trim().slice(0, 32), contact.slice(0, 64), stage,
          String(b.target_company || '').trim().slice(0, 64), String(b.target_role || '').trim().slice(0, 64),
          String(b.timeline || '').trim().slice(0, 16), ip, String(req.headers['user-agent'] || '').slice(0, 255)]);
      const leadId = ins && ins.insertId;
      // 归因事件（event=lead，未映射事件仅警告不入 ROAS 金额口径）：imp 直接 join bid_win_log
      if (impId && advertiser) {
        hub.ingestEvent(pool, { event: 'lead', imp_id: impId, event_key: ('lead_' + leadId).slice(0, 64), subject_id: ('lead_' + leadId) },
          { advertiser: advertiser }).catch(() => {});
      }
      if (logFunnelEvent && advertiser) logFunnelEvent(advertiser, 'lead_submitted', { campaign_id: campaignId, lead_id: leadId, publisher: publisher.slice(0, 64) });
      security.logAudit({ ip: ip, headers: req.headers, originalUrl: req.originalUrl }, 'pilot:lead', String(campaignId || 0), 'lead=' + leadId).catch(() => {});
      res.json({ ok: true, lead_id: leadId });
    } catch (e) { res.status(500).json({ ok: false, error: e.message }); }
  });

  // ── 互推落地归因（公开端点，对标 /imp 像素的公开性）────────────────────────
  // 互推/外投点击经 openLanding 带 ?imp=&cid=&pub= 进站；pub_sdk 检测到参数即回传此处。
  // 为什么不用 hub.ingestEvent：它会为每条事件写 conv_log type='conversion'——落地 PV
  // 每页一条会把转化数灌水。这里直写 attrib_event（event=landing，不做 ROAS 口径）+
  // 漏斗事件，24h 同 imp 去重。无 PII，限频与留资同思路。
  app.post('/api/public/landing-attrib', async (req, res) => {
    try {
      const b = req.body || {};
      const impId = String(b.imp_id || b.impid || '').slice(0, 64);
      const clickId = String(b.click_id || '').slice(0, 48);
      if (!impId && !clickId) return res.status(400).json({ ok: false, error: 'imp_id required' });
      const ip = ip16(req);
      await ensureTable();
      const [[rl]] = await pool.query("SELECT COUNT(*) n FROM pilot_leads WHERE ip16=? AND created_at > NOW() - INTERVAL 1 HOUR", [ip]).catch(() => [[{ n: 0 }]]);
      if (Number(rl && rl.n) > 60) return res.status(429).json({ ok: false, error: 'rate limited' });
      let campaignId = Number(b.campaign_id) || 0, advertiser = '', publisher = String(b.publisher || '').slice(0, 128);
      if (impId) {
        const [[w]] = await pool.query(
          'SELECT w.campaign_id, w.publisher, c.advertiser FROM bid_win_log w LEFT JOIN adv_campaign c ON c.id=w.campaign_id WHERE w.imp_id=? LIMIT 1', [impId]).catch(() => [[null]]);
        if (w) { campaignId = campaignId || Number(w.campaign_id) || 0; publisher = publisher || String(w.publisher || ''); advertiser = String(w.advertiser || ''); }
      }
      if (!advertiser) return res.json({ ok: true, skipped: true, reason: 'imp 未匹配到在投计划' });
      const [[dup]] = await pool.query(
        "SELECT id FROM attrib_event WHERE event='landing' AND imp_id=? AND created_at > NOW() - INTERVAL 24 HOUR LIMIT 1", [impId]).catch(() => [[null]]);
      if (dup) return res.json({ ok: true, dedup: true });
      // tier 不再硬编码 unmapped：landing 已登记进 growth_attrib.EVENT_DICT（conversion=false，
      // PV 不灌转化数），由字典判为 'dict'。SSOT 断言守护字典不被复制走。
      const landingTier = (function () {
        try { return require('./growth_attrib').validateEvent({ event: 'landing' }).tier || 'unmapped'; }
        catch (e) { return 'unmapped'; }
      })();
      await pool.query(
        "INSERT INTO attrib_event (advertiser,event_key,event,tier,click_id,imp_id,campaign_id,publisher,value_cny,currency,conversion,roas,props,consent,source,occurred_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,NOW())",
        [advertiser, ('land_' + (impId || clickId)).slice(0, 64), 'landing', landingTier, clickId, impId, campaignId, publisher, 0, 'CNY', 0, 0,
          JSON.stringify({ path: String((req.headers.referer || '')).slice(0, 200) }).slice(0, 2000), 1, 'pub_sdk']);
      if (logFunnelEvent) logFunnelEvent(advertiser, 'landing_attrib', { campaign_id: campaignId, publisher: publisher.slice(0, 64) });
      res.json({ ok: true, advertiser: advertiser, campaign_id: campaignId });
    } catch (e) { res.status(500).json({ ok: false, error: e.message }); }
  });

  app.get('/api/admin/pilot/leads', security.requireAuth('admin'), async (req, res) => {
    try {
      const lim = Math.min(200, Number(req.query.limit) || 50);
      const [rows] = await pool.query('SELECT * FROM pilot_leads ORDER BY id DESC LIMIT ?', [lim]);
      res.json({ ok: true, count: rows.length, items: rows });
    } catch (e) { res.status(500).json({ error: e.message }); }
  });

  app.get('/api/advertiser/pilot/leads', security.requireAuth('advertiser'), async (req, res) => {
    try {
      const adv = String(req.account.s || '');
      const [rows] = await pool.query('SELECT id,campaign_id,imp_id,publisher,name,contact,stage,target_company,target_role,timeline,created_at FROM pilot_leads WHERE advertiser=? ORDER BY id DESC LIMIT 100', [adv]);
      res.json({ ok: true, count: rows.length, items: rows });
    } catch (e) { res.status(500).json({ error: e.message }); }
  });
};
