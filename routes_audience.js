/**
 * routes_audience.js —— 需求 v1 · E3「按事件建受众」
 * ---------------------------------------------------------------
 * 挂载方式（server.js，一行）：
 *   require('./routes_audience')({ app, pool, security, resolveAdvScope });
 *
 * 需求原文：「埋点后 1 分钟内，该设备的 bid 响应 ext.intent_rt 非空；
 *           /api/advertiser/audience 能按事件建受众。」
 *
 * 这个端点此前根本不存在（全库无 /api/advertiser/audience）—— 受众只能按
 * 「已安装 / 已转化」两个平台写死的枚举（adv_campaign.exclude_audience）排除，
 * 广告主自己的业务事件（看完激励、看到付费墙、提交过任务）完全用不上。
 *
 * 三条纪律：
 *   ① 事件名必须来自 event_dict 的字典，未知事件一律 400（不是在查询时静默返回 0 人）——
 *      拼错一个字母就得到一个永远匹配不到人的受众，广告主会以为"这个人群不存在"。
 *   ② 规模估算只统计【广告主自己 App】的事件（bundles 取自其计划的包名/App ID）。
 *      跨 App 人群要过身份图谱的授权口径，不在这里偷偷做。
 *   ③ 受众能挂到计划上真拦截（adv_campaign.audience_id），不做又一个死配置。
 *
 * 端点：
 *   GET    /api/event-dict                     匿名只读：埋点契约（事件名/标签/是否转化事件）
 *   GET    /api/advertiser/audience            admin / advertiser：列表（含规模与规则）
 *   POST   /api/advertiser/audience            建受众
 *   GET    /api/advertiser/audience/:id        详情（规模超过 10 分钟自动重算）
 *   POST   /api/advertiser/audience/:id        改名/改规则
 *   POST   /api/advertiser/audience/:id/estimate  强制重算规模
 *   DELETE /api/advertiser/audience/:id        删除（并解绑引用它的计划）
 */
const eventDict = require('./event_dict');
// R7（需求定义 v1）：CRM 人群包上传。身份归一复用 identity_graph 的 hashId（同一 HMAC 命名空间，
// 与竞价侧身份解析同源）；平台侧匹配走 identity_node（该 ID 在我们流量里出现过的才有 canonical 归属）。
const identity = require('./identity_graph');

const MAX_AUD_PER_ADV = 50;
const SIZE_FRESH_MS = 10 * 60 * 1000;

module.exports = function register(ctx) {
  const { app, pool, security, resolveAdvScope } = ctx || {};
  if (!app || !pool || !security || !resolveAdvScope) throw new Error('[routes_audience] missing ctx: app/pool/security/resolveAdvScope');

  const AUTH = security.requireAuth('admin', 'advertiser');

  let ensured = false;
  async function ensureTables() {
    if (ensured) return;
    await pool.query(`CREATE TABLE IF NOT EXISTS adv_audience (
      id INT AUTO_INCREMENT PRIMARY KEY,
      advertiser VARCHAR(128) DEFAULT '',
      name VARCHAR(128) DEFAULT '',
      rules JSON,
      match_mode VARCHAR(8) DEFAULT 'all',
      bundles TEXT,
      status TINYINT DEFAULT 1,
      size_est INT DEFAULT 0,
      size_at TIMESTAMP NULL,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
      INDEX idx_adv (advertiser, status)
    )`).catch(e => { if (!/already exists/i.test(e.message)) throw e; });
    // R7：CRM 名单成员表。canonical_id=经身份图谱解析出的平台设备（空=名单里有、平台还没见过）。
    await pool.query(`CREATE TABLE IF NOT EXISTS adv_crm_member (
      id BIGINT AUTO_INCREMENT PRIMARY KEY,
      audience_id INT NOT NULL,
      advertiser VARCHAR(128) DEFAULT '',
      id_hash VARCHAR(96) DEFAULT '',
      id_type VARCHAR(24) DEFAULT '',
      canonical_id VARCHAR(80) DEFAULT '',
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      INDEX idx_aud (audience_id), INDEX idx_canon (canonical_id)
    )`).catch(e => { if (!/already exists/i.test(e.message)) throw e; });
    ensured = true;
  }
  // 计划侧挂载点：既能建受众又能把它挂到计划上，才不是死配置。
  pool.query('ALTER TABLE adv_campaign ADD COLUMN audience_id INT DEFAULT 0').catch(() => {});

  /** 广告主自己的 App 包名集合（受众规模只在这些 bundle 上估，不跨 App） */
  async function bundlesOf(adv) {
    const out = new Set();
    try {
      const [rows] = await pool.query(
        'SELECT app_id, android_package_name, ios_bundle_id FROM adv_campaign WHERE advertiser=? AND advertiser<>""', [adv]);
      (rows || []).forEach(r => {
        [r.app_id, r.android_package_name, r.ios_bundle_id].forEach(v => {
          const s = String(v || '').trim();
          if (s) out.add(s);
        });
      });
    } catch (e) {}
    return Array.from(out).slice(0, 50);
  }

  function havingOf(rules, match) {
    const parts = rules.map(r => {
      const c = Math.max(0, Number(r.count) || 0);
      if (r.op === 'never') return "SUM(event='" + r.event + "') = 0";
      if (r.op === 'eq') return "SUM(event='" + r.event + "') = " + c;
      if (r.op === 'lte') return "SUM(event='" + r.event + "') <= " + c;
      return "SUM(event='" + r.event + "') >= " + c;
    });
    return parts.join(match === 'any' ? ' OR ' : ' AND ');
  }

  /**
   * 规模估算。只统计广告主自己 bundle 的事件，返回去重设备数。
   * bundles 为空时返回 0 并明确说明原因 —— 不拿全站设备数冒充"人群规模"。
   */
  async function estimate(rules, match, bundles) {
    const bs = (Array.isArray(bundles) ? bundles : []).map(s => String(s || '').trim()).filter(Boolean).slice(0, 50);
    if (!bs.length) return { size: 0, note: '该广告主名下没有可识别的 App 包名（计划未填 app_id / 包名），无法估算；受众仍可保存，但挂载到计划后不会拦截任何人' };
    const days = rules.reduce((a, r) => Math.max(a, r.days), 1);
    const having = havingOf(rules, match);
    if (!having) return { size: 0, note: '无有效规则' };
    try {
      const [[row]] = await pool.query(
        'SELECT COUNT(*) n FROM (SELECT fp FROM sdk_event WHERE created_at > NOW() - INTERVAL ? DAY AND bundle IN (' +
        bs.map(() => '?').join(',') + ') GROUP BY fp HAVING ' + having + ') t',
        [days].concat(bs));
      return { size: Number(row && row.n) || 0, days, bundles: bs.length };
    } catch (e) { return { size: 0, error: e.message }; }
  }

  function normalizeRow(r) {
    let rules = r.rules;
    if (typeof rules === 'string') { try { rules = JSON.parse(rules); } catch (e) { rules = []; } }
    let bundles = r.bundles;
    if (typeof bundles === 'string') { try { bundles = JSON.parse(bundles); } catch (e) { bundles = []; } }
    return {
      id: Number(r.id), name: String(r.name || ''), advertiser: String(r.advertiser || ''),
      rules: Array.isArray(rules) ? rules : [], match: String(r.match_mode || 'all'),
      bundles: Array.isArray(bundles) ? bundles : [],
      status: Number(r.status) === 1 ? 1 : 0,
      size_est: Number(r.size_est) || 0,
      size_at: r.size_at || null,
      human: (Array.isArray(rules) ? rules : []).map(x => {
        const d = eventDict.defOf(x.event) || {};
        const opTxt = { gte: '≥', lte: '≤', eq: '=', never: '从未' }[x.op] || '≥';
        return (d.label || x.event) + ' ' + (x.op === 'never' ? '从未发生' : (opTxt + ' ' + x.count + ' 次')) + ' / 近 ' + x.days + ' 天';
      }).join((String(r.match_mode || 'all') === 'any' ? ' 或 ' : ' 且 ')),
    };
  }

  // ── 埋点契约（匿名只读）：SDK 接入方与前端选择器共用，杜绝各处复制事件名 ──
  app.get('/api/event-dict', async (req, res) => {
    res.json({
      ok: true, version: '1.0',
      events: eventDict.describe(),
      ops: Object.keys(eventDict.OPS),
      ops_label: { gte: '不少于', lte: '不多于', eq: '恰好', never: '从未发生' },
      match_modes: ['all', 'any'],
      note: '事件名必须严格取自本字典；未知事件在 /api/advertiser/audience 会被拒绝（400 UNKNOWN_EVENT）。',
      feed: { enabled: eventDict.feedOn, window_min: eventDict.windowMin,
        effect: 'SDK 埋点后，同一设备的竞价响应 ext.intent_rt 会带上由事件折算的意图标签（source=sdk_event）' },
    });
  });

  app.get('/api/advertiser/audience', AUTH, async (req, res) => {
    try {
      await ensureTables();
      const adv = await resolveAdvScope(req);
      const isAdv = !!req.account && req.account.t === 'advertiser';
      const where = (isAdv && adv) ? 'WHERE advertiser=?' : '';
      const args = (isAdv && adv) ? [adv] : [];
      const [rows] = await pool.query('SELECT * FROM adv_audience ' + where + ' ORDER BY id DESC LIMIT 200', args);
      res.json({ ok: true, advertiser: adv || '(all)', count: rows.length, items: rows.map(normalizeRow),
        supported_events: eventDict.EVENT_NAMES });
    } catch (e) { res.status(500).json({ error: e.message }); }
  });

  app.post('/api/advertiser/audience', AUTH, async (req, res) => {
    try {
      await ensureTables();
      const adv = await resolveAdvScope(req);
      if (!adv) return res.status(400).json({ error: 'advertiser 必填（当前无任何广告主计划）' });
      const b = req.body || {};
      const v = eventDict.validateRules(b.rules, b.match);
      if (!v.ok) {
        return res.status(400).json({ error: 'INVALID_RULES', code: 'INVALID_RULES',
          errors: v.errors, supported_events: eventDict.EVENT_NAMES });
      }
      const name = String(b.name || '').trim().slice(0, 128);
      if (!name) return res.status(400).json({ error: 'name 必填', code: 'MISSING_FIELD' });
      const [[cnt]] = await pool.query('SELECT COUNT(*) n FROM adv_audience WHERE advertiser=?', [adv]);
      if (Number(cnt && cnt.n) >= MAX_AUD_PER_ADV) {
        return res.status(400).json({ error: '每个广告主最多 ' + MAX_AUD_PER_ADV + ' 个人群', code: 'LIMIT_EXCEEDED' });
      }
      const bundles = Array.isArray(b.bundles) && b.bundles.length ? b.bundles.slice(0, 50) : await bundlesOf(adv);
      const est = await estimate(v.rules, v.match, bundles);
      const [r] = await pool.query(
        'INSERT INTO adv_audience (advertiser,name,rules,match_mode,bundles,size_est,size_at) VALUES (?,?,?,?,?,?,NOW())',
        [adv, name, JSON.stringify(v.rules), v.match, JSON.stringify(bundles), est.size || 0]);
      if (security.logAudit) security.logAudit(req, 'advertiser:audience-create', adv, name).catch(() => {});
      res.json({ ok: true, id: Number(r.insertId), name, rules: v.rules, match: v.match,
        bundles, size_est: est.size || 0, note: est.note || '' });
    } catch (e) { res.status(500).json({ error: e.message }); }
  });

  app.get('/api/advertiser/audience/:id', AUTH, async (req, res) => {
    try {
      await ensureTables();
      const id = Number(req.params.id) || 0;
      const [rows] = await pool.query('SELECT * FROM adv_audience WHERE id=?', [id]);
      if (!rows.length) return res.status(404).json({ error: 'audience not found' });
      const isAdv = !!req.account && req.account.t === 'advertiser';
      if (isAdv && String(rows[0].advertiser || '') !== String((req.account.s || ''))) {
        return res.status(403).json({ error: '只能查看自己的人群' });
      }
      const a = normalizeRow(rows[0]);
      // 规模超过 10 分钟自动重算：广告主看着"0 人"会以为人群没建起来，
      // 实际只是埋点刚接上、估算还没跑。
      const stale = !a.size_at || (Date.now() - new Date(a.size_at).getTime() > SIZE_FRESH_MS);
      if (stale) {
        const est = await estimate(a.rules, a.match, a.bundles);
        a.size_est = est.size || 0;
        await pool.query('UPDATE adv_audience SET size_est=?, size_at=NOW() WHERE id=?', [a.size_est, id]).catch(() => {});
        a.reestimated = true;
        if (est.note) a.note = est.note;
      }
      res.json({ ok: true, audience: a });
    } catch (e) { res.status(500).json({ error: e.message }); }
  });

  app.post('/api/advertiser/audience/upload', AUTH, async (req, res) => {
    try {
      await ensureTables();
      const adv = await resolveAdvScope(req);
      if (!adv) return res.status(400).json({ error: 'advertiser 必填' });
      const name = String((req.body && req.body.name) || '').trim().slice(0, 128) || ('CRM 人群包 ' + new Date().toISOString().slice(0, 10));
      const raw = String((req.body && req.body.list) || '');
      const tokens = raw.split(/[\s,;，；]+/).map(t => t.trim()).filter(Boolean);
      if (!tokens.length) return res.status(400).json({ error: '名单为空：每行一个 ID（IDFA/GAID/OAID/AndroidID/邮箱/手机号）' });
      if (tokens.length > 100000) return res.status(400).json({ error: '单次最多 10 万行，请分批上传' });
      const seen = new Set();
      const entries = [];          // [id_hash, id_type]
      const tokCount = tokens.length;
      let invalid = 0;
      for (const t of tokens) {
        let pairs = [];
        if (/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(t)) pairs = [['email_sha', t]];
        else if (/^\+?\d[\d\-]{6,17}$/.test(t)) pairs = [['phone_sha', t]];
        else if (/^[0-9A-Fa-f]{8}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{12}$/.test(t)) pairs = [['idfa', t], ['ifa', t]];
        else if (/^[0-9A-Fa-f]{32}$/.test(t)) pairs = [['gaid', t], ['oaid', t]];
        else if (/^[0-9A-Fa-f]{16}$/.test(t)) pairs = [['android_id', t]];
        else { invalid++; continue; }
        for (const [ty, v] of pairs) {
          const h = identity.hashId(ty, v);
          if (h && !seen.has(h)) { seen.add(h); entries.push([h, ty]); }
        }
        if (entries.length > 300000) break;
      }
      if (!entries.length) return res.status(400).json({ error: '没有可识别的 ID（支持 IDFA/GAID/OAID/AndroidID/邮箱/手机号）' });
      // 平台侧匹配：identity_node 出现过 = 该设备在我们流量里见过
      const hashes = entries.map(e => e[0]);
      const matchedCanon = new Set();
      for (let i = 0; i < hashes.length; i += 500) {
        const chunk = hashes.slice(i, i + 500);
        const [nd] = await pool.query('SELECT id_hash, canonical_id FROM identity_node WHERE id_hash IN (' + chunk.map(() => '?').join(',') + ')', chunk).catch(() => [[]]);
        (nd || []).forEach(x => { if (x.canonical_id) matchedCanon.add(String(x.canonical_id)); });
      }
      const rules = JSON.stringify([{ type: 'crm_upload', source: 'crm_csv' }]);
      const [ar] = await pool.query(
        'INSERT INTO adv_audience (advertiser,name,rules,match_mode,bundles,size_est,size_at) VALUES (?,?,?,?,?,?,NOW())',
        [adv, name, rules, 'all', '[]', matchedCanon.size]);
      const audId = ar.insertId;
      for (let i = 0; i < entries.length; i += 500) {
        const chunk = entries.slice(i, i + 500);
        const vals = chunk.map(() => '(?,?,?,?)').join(',');
        const ps = [];
        chunk.forEach(([h, ty]) => ps.push(audId, adv, h, ty));
        await pool.query('INSERT INTO adv_crm_member (audience_id,advertiser,id_hash,id_type) VALUES ' + vals, ps).catch(() => {});
      }
      for (let i = 0; i < hashes.length; i += 500) {
        const chunk = hashes.slice(i, i + 500);
        await pool.query('UPDATE adv_crm_member m JOIN identity_node n ON n.id_hash=m.id_hash SET m.canonical_id=n.canonical_id WHERE m.audience_id=? AND m.id_hash IN (' + chunk.map(() => '?').join(',') + ')',
          [audId].concat(chunk)).catch(() => {});
      }
      res.json({ ok: true, audience_id: audId, name,
        total_lines: tokCount, valid_ids: entries.length, invalid_lines: invalid,
        matched_devices: matchedCanon.size,
        match_rate: tokCount ? +(matchedCanon.size / tokCount * 100).toFixed(1) : 0,
        note: '匹配率 = 名单里能对上平台已知设备的比例（未匹配部分保留，设备出现后重传可提升）。定向：建/编辑计划 → 受众 ID 填 ' + audId + '，引擎按设备身份真拦截。' });
    } catch (e) { res.status(500).json({ error: e.message }); }
  });

  app.post('/api/advertiser/audience/:id', AUTH, async (req, res) => {
    try {
      await ensureTables();
      const id = Number(req.params.id) || 0;
      const [rows] = await pool.query('SELECT * FROM adv_audience WHERE id=?', [id]);
      if (!rows.length) return res.status(404).json({ error: 'audience not found' });
      const isAdv = !!req.account && req.account.t === 'advertiser';
      if (isAdv && String(rows[0].advertiser || '') !== String((req.account.s || ''))) {
        return res.status(403).json({ error: '只能修改自己的人群' });
      }
      const b = req.body || {};
      const name = String(b.name || rows[0].name || '').trim().slice(0, 128);
      let rules = rows[0].rules, match = rows[0].match_mode || 'all', bundles = rows[0].bundles;
      if (b.rules !== undefined || b.match !== undefined) {
        const v = eventDict.validateRules(b.rules !== undefined ? b.rules : rules, b.match !== undefined ? b.match : match);
        if (!v.ok) return res.status(400).json({ error: 'INVALID_RULES', code: 'INVALID_RULES', errors: v.errors, supported_events: eventDict.EVENT_NAMES });
        rules = v.rules; match = v.match;
      }
      if (typeof bundles === 'string') { try { bundles = JSON.parse(bundles); } catch (e) { bundles = []; } }
      if (Array.isArray(b.bundles) && b.bundles.length) bundles = b.bundles.slice(0, 50);
      const est = await estimate(rules, match, bundles);
      await pool.query('UPDATE adv_audience SET name=?, rules=?, match_mode=?, bundles=?, size_est=?, size_at=NOW() WHERE id=?',
        [name, JSON.stringify(rules), match, JSON.stringify(bundles || []), est.size || 0, id]);
      // 规则变了，热路径缓存必须立刻失效：否则改了定向 60s 内还在按老规则拦人。
      eventDict.invalidateAudience(id);
      res.json({ ok: true, id, name, rules, match, size_est: est.size || 0, note: est.note || '' });
    } catch (e) { res.status(500).json({ error: e.message }); }
  });

  app.post('/api/advertiser/audience/:id/estimate', AUTH, async (req, res) => {
    try {
      await ensureTables();
      const id = Number(req.params.id) || 0;
      const [rows] = await pool.query('SELECT * FROM adv_audience WHERE id=?', [id]);
      if (!rows.length) return res.status(404).json({ error: 'audience not found' });
      const a = normalizeRow(rows[0]);
      const est = await estimate(a.rules, a.match, a.bundles);
      await pool.query('UPDATE adv_audience SET size_est=?, size_at=NOW() WHERE id=?', [est.size || 0, id]);
      res.json({ ok: true, id, size_est: est.size || 0, days: est.days || 0, note: est.note || '', error: est.error || '' });
    } catch (e) { res.status(500).json({ error: e.message }); }
  });

  // ── R7：CRM 人群包上传。两步：① 每行一个 ID → 分类归一（邮箱/手机/IDFA/GAID/OAID/AndroidID）
  // → hashId HMAC 化（不存明文）；② 对 identity_node 做平台侧匹配 → canonical 归属回填。
  // 产出 adv_audience 行（rules=[{type:'crm_upload'}]）+ 成员表，挂计划的 audience_id 后真拦截
  // （matchAudience 的 crm 分支按设备身份解析查成员表）。匹配率 = 名单里能对上平台已知设备的比例。

  app.delete('/api/advertiser/audience/:id', AUTH, async (req, res) => {
    try {
      await ensureTables();
      const id = Number(req.params.id) || 0;
      const [rows] = await pool.query('SELECT advertiser FROM adv_audience WHERE id=?', [id]);
      if (!rows.length) return res.status(404).json({ error: 'audience not found' });
      const isAdv = !!req.account && req.account.t === 'advertiser';
      if (isAdv && String(rows[0].advertiser || '') !== String((req.account.s || ''))) {
        return res.status(403).json({ error: '只能删除自己的人群' });
      }
      // 解绑引用它的计划：留着 audience_id 会指向不存在的人群，
      // 热路径 matchAudience 查不到行时返回 true（不拦），但这属于脏数据，顺手清掉。
      const [u] = await pool.query('UPDATE adv_campaign SET audience_id=0 WHERE audience_id=?', [id]);
      await pool.query('DELETE FROM adv_crm_member WHERE audience_id=?', [id]).catch(() => {}); // R7：名单成员随受众一起清
      await pool.query('DELETE FROM adv_audience WHERE id=?', [id]);
      eventDict.invalidateAudience(id);
      res.json({ ok: true, id, unbound_campaigns: Number(u && u.affectedRows) || 0 });
    } catch (e) { res.status(500).json({ error: e.message }); }
  });
  // ── 2026-11-01 批F 并入：受众采集总览（平台级跨设备聚合，admin）──

// ===== 受众自动采集概览（OS/机型/兴趣/地域，均为服务端零打扰采集）=====
// 平台级：跨设备聚合（管理端看数，验证"受众信号自动采集"已生效）
app.get('/api/audience/overview', security.requireAuth('admin'), async (req, res) => {
  try { res.json(await identity.audienceAggregate()); }
  catch (e) { res.status(500).json({ error: e.message }); }
});

};
