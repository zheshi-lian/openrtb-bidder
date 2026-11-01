const fs = require('fs');
let n = 0;
function rep(f, a, b, tag) {
  let s = fs.readFileSync(f, 'utf8').replace(/\r\n/g, '\n');
  if (s.includes(b)) { console.log('skip(idempotent)', tag); return; }
  if (!s.includes(a)) { console.error('MISS ' + tag + ' in ' + f); process.exit(1); }
  s = s.split(a).join(b);
  fs.writeFileSync(f, s);
  n++;
}

// ── A. routes_audience.js：成员表 + 上传端点 + DELETE 清理 ──
rep('routes_audience.js',
`const eventDict = require('./event_dict');`,
`const eventDict = require('./event_dict');
// R7（需求定义 v1）：CRM 人群包上传。身份归一复用 identity_graph 的 hashId（同一 HMAC 命名空间，
// 与竞价侧身份解析同源）；平台侧匹配走 identity_node（该 ID 在我们流量里出现过的才有 canonical 归属）。
const identity = require('./identity_graph');`, 'identity-req');

rep('routes_audience.js',
`    ensured = true;
  }`,
`    // R7：CRM 名单成员表。canonical_id=经身份图谱解析出的平台设备（空=名单里有、平台还没见过）。
    await pool.query(\`CREATE TABLE IF NOT EXISTS adv_crm_member (
      id BIGINT AUTO_INCREMENT PRIMARY KEY,
      audience_id INT NOT NULL,
      advertiser VARCHAR(128) DEFAULT '',
      id_hash VARCHAR(96) DEFAULT '',
      id_type VARCHAR(24) DEFAULT '',
      canonical_id VARCHAR(80) DEFAULT '',
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      INDEX idx_aud (audience_id), INDEX idx_canon (canonical_id)
    )\`).catch(e => { if (!/already exists/i.test(e.message)) throw e; });
    ensured = true;
  }`, 'crm-table');

rep('routes_audience.js',
`  app.delete('/api/advertiser/audience/:id', AUTH, async (req, res) => {`,
`  // ── R7：CRM 人群包上传。两步：① 每行一个 ID → 分类归一（邮箱/手机/IDFA/GAID/OAID/AndroidID）
  // → hashId HMAC 化（不存明文）；② 对 identity_node 做平台侧匹配 → canonical 归属回填。
  // 产出 adv_audience 行（rules=[{type:'crm_upload'}]）+ 成员表，挂计划的 audience_id 后真拦截
  // （matchAudience 的 crm 分支按设备身份解析查成员表）。匹配率 = 名单里能对上平台已知设备的比例。
  app.post('/api/advertiser/audience/upload', AUTH, async (req, res) => {
    try {
      await ensureTables();
      const adv = await resolveAdvScope(req);
      if (!adv) return res.status(400).json({ error: 'advertiser 必填' });
      const name = String((req.body && req.body.name) || '').trim().slice(0, 128) || ('CRM 人群包 ' + new Date().toISOString().slice(0, 10));
      const raw = String((req.body && req.body.list) || '');
      const tokens = raw.split(/[\\s,;，；]+/).map(t => t.trim()).filter(Boolean);
      if (!tokens.length) return res.status(400).json({ error: '名单为空：每行一个 ID（IDFA/GAID/OAID/AndroidID/邮箱/手机号）' });
      if (tokens.length > 100000) return res.status(400).json({ error: '单次最多 10 万行，请分批上传' });
      const seen = new Set();
      const entries = [];          // [id_hash, id_type]
      const tokCount = tokens.length;
      let invalid = 0;
      for (const t of tokens) {
        let pairs = [];
        if (/^[^\\s@]+@[^\\s@]+\\.[^\\s@]+$/.test(t)) pairs = [['email_sha', t]];
        else if (/^\\+?\\d[\\d\\-]{6,17}$/.test(t)) pairs = [['phone_sha', t]];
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

  app.delete('/api/advertiser/audience/:id', AUTH, async (req, res) => {`, 'upload-route');

rep('routes_audience.js',
`      const [u] = await pool.query('UPDATE adv_campaign SET audience_id=0 WHERE audience_id=?', [id]);`,
`      const [u] = await pool.query('UPDATE adv_campaign SET audience_id=0 WHERE audience_id=?', [id]);
      await pool.query('DELETE FROM adv_crm_member WHERE audience_id=?', [id]).catch(() => {}); // R7：名单成员随受众一起清`, 'delete-clean');

// ── B. event_dict.js：matchAudience 的 crm_upload 分支 ──
rep('event_dict.js',
`async function matchAudience(audId, fpHashVal, publisher) {`,
`async function matchAudience(audId, fpHashVal, publisher, idReq) {`, 'sig');
rep('event_dict.js',
`    let rules = row.rules;
    if (typeof rules === 'string') { try { rules = JSON.parse(rules); } catch (e) { rules = []; } }
    const v = validateRules(rules, row.match_mode || 'all');`,
`    let rules = row.rules;
    if (typeof rules === 'string') { try { rules = JSON.parse(rules); } catch (e) { rules = []; } }
    // R7 CRM 人群包分支：rules=[{type:'crm_upload'}] → 当前请求设备的身份哈希解析出 canonical
    // → 成员表命中才放行。设备完全无可用标识 = 不命中（CRM 定向语义 = 只投名单内的人）；
    // 表缺失/查询异常按既有纪律 fail-open（不拦），绝不因受众故障拖垮竞价。
    if ((Array.isArray(rules) ? rules : []).some(r => r && r.type === 'crm_upload')) {
      try {
        if (!_crmTableReady) {
          await _pool.query(\`CREATE TABLE IF NOT EXISTS adv_crm_member (
            id BIGINT AUTO_INCREMENT PRIMARY KEY, audience_id INT NOT NULL,
            advertiser VARCHAR(128) DEFAULT '', id_hash VARCHAR(96) DEFAULT '', id_type VARCHAR(24) DEFAULT '',
            canonical_id VARCHAR(80) DEFAULT '', created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
            INDEX idx_aud (audience_id), INDEX idx_canon (canonical_id))\`).catch(() => {});
          _crmTableReady = true;
        }
        const hashes = [];
        const ids = (idReq && idReq.ids) || {};
        const pairs = [['idfa', ids.idfa], ['gaid', ids.gaid], ['ifa', ids.ifa], ['oaid', ids.oaid], ['android_id', ids.android_id], ['login_id', ids.login_id]];
        if (ids.email) pairs.push(['email_sha', ids.email]);
        if (ids.phone) pairs.push(['phone_sha', ids.phone]);
        pairs.forEach(([t, vv]) => { const h = identity.hashId(t, vv); if (h) hashes.push(h); });
        if (!hashes.length) { _set(_audMatch, ck, false); return false; }
        const [ih] = await _pool.query('SELECT canonical_id FROM identity_node WHERE id_hash IN (' + hashes.map(() => '?').join(',') + ') LIMIT 20', hashes).catch(() => [[]]);
        const cans = (ih || []).map(x => x.canonical_id).filter(Boolean);
        if (!cans.length) { _set(_audMatch, ck, false); return false; }
        const [mm] = await _pool.query('SELECT 1 AS hit FROM adv_crm_member WHERE audience_id=? AND canonical_id IN (' + cans.map(() => '?').join(',') + ') LIMIT 1', [id].concat(cans)).catch(() => [[]]);
        val = !!(mm && mm.length);
      } catch (e) { val = true; }
      _set(_audMatch, ck, val);
      return val;
    }
    const v = validateRules(rules, row.match_mode || 'all');`, 'crm-branch');
rep('event_dict.js',
`const eventDict = {};`,
`const eventDict = {};
// R7：CRM 人群包匹配复用 identity_graph 的 hashId（同一 HMAC 命名空间）；表就绪标记
const identity = require('./identity_graph');
let _crmTableReady = false;`, 'identity-req');

// ── C. bid_kernel.js：把请求身份传进 matchAudience；受众评估不再依赖 _sdkFp ──
rep('bid_kernel.js',
`      if (Number(c.audience_id) > 0 && _sdkFp && !(await eventDict.matchAudience(c.audience_id, _sdkFp, _sdkPub))) { _skip('audience_mismatch'); continue; }`,
`      // R7：传 idReq 供 CRM 人群包按设备身份（IDFA/GAID/邮箱哈希→canonical）匹配；
      // 事件受众在 fp 为空时 matchAudience 内部原样放行，行为不变
      if (Number(c.audience_id) > 0 && !(await eventDict.matchAudience(c.audience_id, _sdkFp, _sdkPub, idReq))) { _skip('audience_mismatch'); continue; }`, 'bid-pass');

fs.writeFileSync('_r7_done.txt', 'ok');
console.log('patched:', n);
