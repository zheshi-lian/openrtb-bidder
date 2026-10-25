/* routes_activity.js —— 运营活动 API（活动/规则 CRUD · 公开领奖 · 发放 · S2S 确认结算 · 防刷）
 * 2026-10-25 从 server.js 拆出。行为不变：块体逐字节搬运，原位置 mount（Express 注册顺序不变）。 */
'use strict';
const crypto = require('crypto');
const cache = require('./cache');
const security = require('./security');
let app, pool, RW_SECRET, S2S_ENFORCE, fpRisk, safeJson;
function mount(c) {
  app = c.app; pool = c.pool; RW_SECRET = c.RW_SECRET; S2S_ENFORCE = c.S2S_ENFORCE; fpRisk = c.fpRisk; safeJson = c.safeJson;
// ============================================================
// 运营活动模块（业务层，归属运营）：活动 / 奖励规则 / 预算 / 发放 / 参与与防刷
// 管理端接口需管理员；领奖接口对 H5 公开（靠设备指纹 + 用户标识 + 预算 + 频次做防刷，不暴露经营数据）。
// 与竞价/DSP/SSP 引擎解耦：这是独立的业务模块，挂管理后台但归属运营。
// ============================================================

// ── 管理端：活动 CRUD ──
app.post('/api/activity', security.requireAdmin('admin'), async (req, res) => {
  const b = req.body || {};
  const name = String(b.name || '').trim();
  if (!name) return res.status(400).json({ error: 'name required' });
  const budget = Math.max(0, Math.round(Number(b.budget_cny || 0) * 1e6));
  try {
    const [r] = await pool.query(
      'INSERT INTO activity_campaign (name,status,start_at,end_at,budget_micros,owner_role,created_by,note) VALUES (?,?,?,?,?,?,?,?)',
      [name, b.status != null ? Number(b.status) : 0, b.start_at || null, b.end_at || null, budget,
       'operations', String(req.admin || 'admin').slice(0, 64), String(b.note || '').slice(0, 255)]);
    res.json({ ok: true, id: r.insertId });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

app.get('/api/activity', security.requireAdmin('admin'), async (_, res) => {
  try {
    const [rows] = await pool.query('SELECT * FROM activity_campaign ORDER BY id DESC');
    for (const a of rows) {
      const [[s]] = await pool.query('SELECT COUNT(*) n, COALESCE(SUM(reward_micros),0) granted, COALESCE(SUM(status LIKE \'REJECT%\'),0) rejected FROM activity_participation WHERE activity_id=?', [a.id]);
      a.participations = Number(s.n) || 0; a.granted_micros = Number(s.granted) || 0; a.rejected = Number(s.rejected) || 0;
    }
    res.json(rows);
  } catch (e) { res.status(500).json({ error: e.message }); }
});

app.get('/api/activity/:id', security.requireAdmin('admin'), async (req, res) => {
  try {
    const [[a]] = await pool.query('SELECT * FROM activity_campaign WHERE id=?', [Number(req.params.id)]);
    if (!a) return res.status(404).json({ error: 'not found' });
    const [rules] = await pool.query('SELECT * FROM activity_reward_rule WHERE activity_id=? ORDER BY id', [a.id]);
    res.json({ activity: a, rules });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

app.put('/api/activity/:id', security.requireAdmin('admin'), async (req, res) => {
  const b = req.body || {};
  try {
    const sets = []; const vals = [];
    if (b.name != null) { sets.push('name=?'); vals.push(String(b.name)); }
    if (b.status != null) { sets.push('status=?'); vals.push(Number(b.status)); }
    if (b.start_at != null) { sets.push('start_at=?'); vals.push(b.start_at || null); }
    if (b.end_at != null) { sets.push('end_at=?'); vals.push(b.end_at || null); }
    if (b.budget_cny != null) { sets.push('budget_micros=?'); vals.push(Math.max(0, Math.round(Number(b.budget_cny) * 1e6))); }
    if (b.note != null) { sets.push('note=?'); vals.push(String(b.note).slice(0, 255)); }
    if (!sets.length) return res.status(400).json({ error: 'nothing to update' });
    vals.push(Number(req.params.id));
    await pool.query('UPDATE activity_campaign SET ' + sets.join(',') + ' WHERE id=?', vals);
    res.json({ ok: true });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// ── 管理端：奖励规则 CRUD ──
app.post('/api/activity/:id/rule', security.requireAdmin('admin'), async (req, res) => {
  const b = req.body || {};
  const code = String(b.code || '').trim();
  if (!code) return res.status(400).json({ error: 'code required' });
  const reward = Math.max(0, Math.round(Number(b.reward_cny || 0) * 1e6));
  try {
    const [r] = await pool.query(
      'INSERT INTO activity_reward_rule (activity_id,code,title,reward_micros,cap_per_user,daily_cap,conditions,antifraud,status) VALUES (?,?,?,?,?,?,?,?,?)',
      [Number(req.params.id), code, String(b.title || code).slice(0, 128), reward,
       Math.max(1, Number(b.cap_per_user) || 1), Number(b.daily_cap) || 0,
       JSON.stringify(b.conditions || {}), JSON.stringify(b.antifraud || {}), b.status != null ? Number(b.status) : 1]);
    res.json({ ok: true, id: r.insertId });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

app.put('/api/activity/:id/rule/:rid', security.requireAdmin('admin'), async (req, res) => {
  const b = req.body || {};
  try {
    const sets = []; const vals = [];
    if (b.code != null) { sets.push('code=?'); vals.push(String(b.code)); }
    if (b.title != null) { sets.push('title=?'); vals.push(String(b.title).slice(0, 128)); }
    if (b.reward_cny != null) { sets.push('reward_micros=?'); vals.push(Math.max(0, Math.round(Number(b.reward_cny) * 1e6))); }
    if (b.cap_per_user != null) { sets.push('cap_per_user=?'); vals.push(Math.max(1, Number(b.cap_per_user))); }
    if (b.daily_cap != null) { sets.push('daily_cap=?'); vals.push(Number(b.daily_cap)); }
    if (b.conditions != null) { sets.push('conditions=?'); vals.push(JSON.stringify(b.conditions)); }
    if (b.antifraud != null) { sets.push('antifraud=?'); vals.push(JSON.stringify(b.antifraud)); }
    if (b.status != null) { sets.push('status=?'); vals.push(Number(b.status)); }
    if (!sets.length) return res.status(400).json({ error: 'nothing to update' });
    vals.push(Number(req.params.rid), Number(req.params.id));
    await pool.query('UPDATE activity_reward_rule SET ' + sets.join(',') + ' WHERE id=? AND activity_id=?', vals);
    res.json({ ok: true });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// ── 公开：活动信息（H5 拉取活动 + 生效奖励规则）──
app.get('/api/activity/:id/public', async (req, res) => {
  try {
    const [[a]] = await pool.query('SELECT id,name,status,start_at,end_at,budget_micros,spent_micros FROM activity_campaign WHERE id=?', [Number(req.params.id)]);
    if (!a) return res.status(404).json({ error: 'not found' });
    const [rules] = await pool.query('SELECT code,title,reward_micros,cap_per_user,daily_cap,conditions,status FROM activity_reward_rule WHERE activity_id=? AND status=1', [a.id]);
    const now = new Date();
    const active = Number(a.status) === 1 && (!a.start_at || new Date(a.start_at) <= now) && (!a.end_at || new Date(a.end_at) >= now);
    res.json({
      activity: a, active,
      budget_cny: ((Number(a.budget_micros) - Number(a.spent_micros)) / 1e6).toFixed(2),
      rules: rules.map(r => ({ code: r.code, title: r.title, reward_cny: (Number(r.reward_micros) / 1e6).toFixed(4), cap_per_user: r.cap_per_user, daily_cap: r.daily_cap, conditions: safeJson(r.conditions) })),
    });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// ── 公开：领奖（替换原 H5 的 grantReward，调用真实活动接口）──
// 防刷：设备指纹速率 + 每用户/规则上限 + 日上限 + 预算校验 + 同一(user,rule)短窗幂等
app.post('/api/activity/:id/grant', async (req, res) => {
  const b = req.body || {};
  const actId = Number(req.params.id);
  const code = String(b.rule_code || b.code || '').trim();
  const userKey = String(b.user_key || '').trim();
  const fp = String(b.device_fp || '').trim();
  const ratio = Number(b.ratio);
  const remote = req.ip || (req.headers['x-forwarded-for'] || '').split(',')[0].trim() || 'unknown';
  if (!code || !userKey) return res.status(400).json({ ok: false, why: 'MISSING_FIELDS' });
  let conn;
  try {
    conn = await pool.getConnection();
    await conn.beginTransaction();
    const [[a]] = await conn.query('SELECT * FROM activity_campaign WHERE id=? FOR UPDATE', [actId]);
    if (!a) { await conn.rollback(); return res.status(404).json({ ok: false, why: 'ACTIVITY_NOT_FOUND' }); }
    const now = new Date();
    if (Number(a.status) !== 1 || (a.start_at && new Date(a.start_at) > now) || (a.end_at && new Date(a.end_at) < now)) {
      await conn.rollback(); return res.json({ ok: false, why: 'ACTIVITY_INACTIVE' });
    }
    const [[rule]] = await conn.query('SELECT * FROM activity_reward_rule WHERE activity_id=? AND code=? AND status=1 FOR UPDATE', [actId, code]);
    if (!rule) { await conn.rollback(); return res.json({ ok: false, why: 'RULE_DISABLED' }); }
    const fpr = fpRisk(fp);
    if (!fpr.ok) { await conn.rollback(); return res.json({ ok: false, why: fpr.reason, deviceFpCount: fpr.count }); }
    const af = safeJson(rule.antifraud) || {};
    if (af.minRatio && (!isFinite(ratio) || ratio < Number(af.minRatio))) { await conn.rollback(); return res.json({ ok: false, why: 'RATIO_TOO_LOW' }); }
    const [[uc]] = await conn.query('SELECT COUNT(*) n FROM activity_participation WHERE activity_id=? AND rule_id=? AND user_key=? AND status=\'GRANTED\'', [actId, rule.id, userKey]);
    if (Number(uc.n) >= Number(rule.cap_per_user)) { await conn.rollback(); return res.json({ ok: false, why: 'CAP_PER_USER', granted: Number(uc.n) }); }
    if (Number(rule.daily_cap) > 0) {
      const [[dc]] = await conn.query('SELECT COUNT(*) n FROM activity_participation WHERE activity_id=? AND rule_id=? AND user_key=? AND status=\'GRANTED\' AND DATE(created_at)=CURDATE()', [actId, rule.id, userKey]);
      if (Number(dc.n) >= Number(rule.daily_cap)) { await conn.rollback(); return res.json({ ok: false, why: 'DAILY_CAP' }); }
    }
    const reward = Number(rule.reward_micros) || 0;
    if (reward > 0 && Number(a.budget_micros) - Number(a.spent_micros) < reward) { await conn.rollback(); return res.json({ ok: false, why: 'BUDGET_EXHAUSTED' }); }
    const [[dup]] = await conn.query('SELECT id,reward_micros,status FROM activity_participation WHERE activity_id=? AND rule_id=? AND user_key=? AND created_at > NOW()-INTERVAL 5 MINUTE ORDER BY id DESC LIMIT 1', [actId, rule.id, userKey]);
    if (dup) { await conn.rollback(); return res.json({ ok: true, counted: true, dup: true, reward_micros: Number(dup.reward_micros), why: dup.status }); }
    // ===== S2S 强校验模式（与广告激励视频同一套）：客户端领奖只是「信号」，不发放、不扣预算；
    //       必须等媒体服务端 /api/activity/:id/s2s/confirm 回执（持媒体密钥）确认后才真正发放 —— 二次防刷 =====
    if (S2S_ENFORCE) {
      const receipt = crypto.createHmac('sha256', RW_SECRET).update(`${actId}|${rule.id}|${userKey}|${fp}|${reward}`).digest('hex');
      const [ins] = await conn.query('INSERT INTO activity_participation (activity_id,rule_id,user_key,device_fp,reward_micros,status,req_ip) VALUES (?,?,?,?,?,?,?)',
        [actId, rule.id, userKey, fp, reward, 'PENDING_S2S', remote]);
      await conn.commit();
      cache.incr('activity_pending_s2s');
      return res.json({ ok: true, granted: false, pending: 'await_s2s', receipt_id: ins.insertId, receipt, why: 'CLIENT_SIGNAL_ONLY' });
    }
    await conn.query('INSERT INTO activity_participation (activity_id,rule_id,user_key,device_fp,reward_micros,status,req_ip) VALUES (?,?,?,?,?,?,?)',
      [actId, rule.id, userKey, fp, reward, 'GRANTED', remote]);
    if (reward > 0) await conn.query('UPDATE activity_campaign SET spent_micros=spent_micros+? WHERE id=?', [reward, actId]);
    await conn.commit();
    cache.incr('activity_granted');
    res.json({ ok: true, granted: true, reward_micros: reward, reward_cny: (reward / 1e6).toFixed(4) });
  } catch (e) {
    if (conn) await conn.rollback().catch(() => {});
    res.status(500).json({ ok: false, error: e.message });
  } finally { if (conn) conn.release(); }
});

// ===== 活动领奖 S2S 二次防刷（镜像广告 /s2s/reward）=====
// 客户端领奖信号先到 ADX，ADX 仅做「同源中继」转交真实媒体服务端(持 PUB_API_KEY + device_fp + fpRisk)；
// 媒体服务端权威回执后，再持媒体密钥回 ADX /s2s/settle 完成发放。
// 二次防刷 = 媒体端设备农场拦截 + ADX 回执完整性校验（server-authoritative 在媒体服务端）
app.post('/api/activity/:id/s2s/confirm', async (req, res) => {
  const MEDIA = process.env.MEDIA_S2S_BASE || 'http://127.0.0.1:8081';
  const fwd = Object.assign({}, req.body || {});
  delete fwd.media_token;                 // 客户端不得伪造媒体密钥；由媒体服务端注入
  try {
    const r = await fetch(MEDIA + '/api/activity/' + req.params.id + '/s2s/confirm', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(fwd),
    });
    const j = await r.json().catch(() => ({}));
    return res.status(r.status).json(j);
  } catch (e) {
    return res.status(502).json({ ok: false, why: 'MEDIA_S2S_UNREACHABLE', error: e.message });
  }
});

// 服务端到服务端：媒体服务端持媒体密钥回执，是发放唯一权威（对应广告侧 ADX /s2s/reward 的裁决）
app.post('/api/activity/:id/s2s/settle', async (req, res) => {
  const b = req.body || {};
  const actId = Number(req.params.id);
  const receiptId = Number(b.receipt_id);
  const receipt = String(b.receipt || '');
  const fp = String(b.device_fp || '').trim();
  const mt = String(req.headers['x-media-token'] || b.media_token || '');
  const MEDIA_SECRET = process.env.ACCOUNT_SECRET || RW_SECRET;
  if (!MEDIA_SECRET || mt !== MEDIA_SECRET) return res.status(401).json({ ok: false, why: 'MEDIA_AUTH_REQUIRED' });
  if (!receiptId || !receipt) return res.status(400).json({ ok: false, why: 'MISSING_RECEIPT' });
  let conn;
  try {
    conn = await pool.getConnection();
    await conn.beginTransaction();
    const [[p]] = await conn.query('SELECT * FROM activity_participation WHERE id=? AND activity_id=? FOR UPDATE', [receiptId, actId]);
    if (!p) { await conn.rollback(); return res.status(404).json({ ok: false, why: 'RECEIPT_NOT_FOUND' }); }
    if (p.status === 'GRANTED') { await conn.rollback(); return res.json({ ok: true, granted: true, dup: true, reward_micros: Number(p.reward_micros) }); }
    if (p.status !== 'PENDING_S2S') { await conn.rollback(); return res.status(409).json({ ok: false, why: 'RECEIPT_STATE_' + p.status }); }
    if (fp && p.device_fp && fp !== String(p.device_fp)) { await conn.rollback(); return res.status(409).json({ ok: false, why: 'DEVICE_FP_MISMATCH' }); }
    // 回执完整性校验（HMAC 绑定 活动/规则/用户/设备/金额）：防篡改 + 跨设备重放
    const expect = crypto.createHmac('sha256', RW_SECRET).update(`${actId}|${p.rule_id}|${p.user_key}|${String(p.device_fp || '')}|${Number(p.reward_micros)}`).digest('hex');
    if (expect !== receipt) { await conn.rollback(); return res.status(403).json({ ok: false, why: 'BAD_RECEIPT' }); }
    const [[a]] = await conn.query('SELECT budget_micros,spent_micros,status FROM activity_campaign WHERE id=? FOR UPDATE', [actId]);
    if (!a || Number(a.status) !== 1) { await conn.rollback(); return res.status(409).json({ ok: false, why: 'ACTIVITY_INACTIVE' }); }
    const reward = Number(p.reward_micros) || 0;
    if (reward > 0 && Number(a.budget_micros) - Number(a.spent_micros) < reward) { await conn.rollback(); return res.status(409).json({ ok: false, why: 'BUDGET_EXHAUSTED' }); }
    await conn.query("UPDATE activity_participation SET status='GRANTED' WHERE id=?", [receiptId]);
    if (reward > 0) await conn.query('UPDATE activity_campaign SET spent_micros=spent_micros+? WHERE id=?', [reward, actId]);
    await conn.commit();
    cache.incr('activity_granted');
    res.json({ ok: true, granted: true, reward_micros: reward, reward_cny: (reward / 1e6).toFixed(4), settlement: 'server-authoritative' });
  } catch (e) {
    if (conn) await conn.rollback().catch(() => {});
    res.status(500).json({ ok: false, error: e.message });
  } finally { if (conn) conn.release(); }
});

}
module.exports = { mount };
