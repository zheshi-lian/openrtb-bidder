/**
 * 创意生成 · 用量记账与配额（防"碎钞机"）
 * ---------------------------------------------------------------
 * 背景：模型密钥由平台持有、成本平台承担；文生视频最贵且最易被刷，所以必须记账 + 限额。
 * 规则（2026-10-21 与业务确认）：
 *   - 文生视频 video：按广告主【累计总量】上限（默认 20 条），不按月/日重置；超额 402。
 *   - 文生图 image：【不限制】（2026-10-21 确认）。仍记账、仍可在用量页看到用了多少，但不拦截。
 *   - 文案 text：按月重置（默认 500/月），超额 402。
 *   - 每次生成成功记账到 creative_gen_usage（广告主 + 类型 + 天），可追"谁花了多少"。
 * 纪律：配额只拦不闷杀——超额返回 402 + 明确额度信息，前端可直接提示"联系平台升级"。
 * 额度语义：-1 = 不限（不拦截，仍记账）；0 = 关闭（该能力未开通）；>0 = 有上限。
 */
const UNLIMITED = -1;
const DEFAULT_QUOTA = { video_total: 20, image_month: UNLIMITED, text_month: 500 };
// 估算单价（元/次），仅用于成本看板与内部核算，不参与对客计费
const UNIT_COST = { video: 1.5, image: 0.3, text: 0.01 };

module.exports = function createQuota(pool) {
  const T_USAGE = `CREATE TABLE IF NOT EXISTS creative_gen_usage (
    id INT AUTO_INCREMENT PRIMARY KEY,
    advertiser VARCHAR(128) NOT NULL,
    kind VARCHAR(16) NOT NULL,
    day DATE NOT NULL,
    count INT DEFAULT 0,
    cost_est_cny DECIMAL(12,4) DEFAULT 0,
    source VARCHAR(16) DEFAULT 'platform',
    updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
    UNIQUE KEY uq_adv_kind_day (advertiser, kind, day),
    KEY idx_adv (advertiser)
  )`;
  const T_QUOTA = `CREATE TABLE IF NOT EXISTS creative_gen_quota (
    advertiser VARCHAR(128) PRIMARY KEY,
    video_total INT DEFAULT 20,
    image_month INT DEFAULT -1,
    text_month INT DEFAULT 500,
    updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
  )`;
  // 超额后的出口：广告主提交申请 → 管理员下发（有据可查，避免口头加额度）
  const T_REQ = `CREATE TABLE IF NOT EXISTS creative_quota_request (
    id INT AUTO_INCREMENT PRIMARY KEY,
    advertiser VARCHAR(128) NOT NULL,
    kind VARCHAR(16) NOT NULL,
    request_count INT DEFAULT 0,
    reason VARCHAR(500),
    status VARCHAR(16) DEFAULT 'pending',
    granted_count INT DEFAULT 0,
    handled_by VARCHAR(128),
    handled_note VARCHAR(500),
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    handled_at TIMESTAMP NULL,
    KEY idx_status (status),
    KEY idx_adv (advertiser)
  )`;

  function today() { return new Date().toISOString().slice(0, 10); }
  function monthStart() { const d = new Date(); return new Date(d.getFullYear(), d.getMonth(), 1).toISOString().slice(0, 10); }

  async function initTables() {
    if (!pool) return;
    await pool.query(T_USAGE).catch(() => {});
    await pool.query(T_QUOTA).catch(() => {});
    await pool.query(T_REQ).catch(() => {});
  }

  async function getQuota(adv) {
    const q = Object.assign({}, DEFAULT_QUOTA);
    if (!pool || !adv) return q;
    const [[r]] = await pool.query('SELECT video_total,image_month,text_month FROM creative_gen_quota WHERE advertiser=?', [adv]).catch(() => [[null]]);
    if (r) {
      q.video_total = Number(r.video_total) || 0;
      q.image_month = Number(r.image_month) || 0;
      q.text_month = Number(r.text_month) || 0;
    }
    return q;
  }

  async function setQuota(adv, patch) {
    const cur = await getQuota(adv);
    // -1 = 不限。注意不能把 -1 夹成 0（0 是"关闭"，语义相反）
    function num(x, d) {
      if (x == null) return d;
      const n = Number(x);
      if (!isFinite(n)) return d;
      if (n < 0) return UNLIMITED;
      return Math.floor(n);
    }
    const v = {
      video_total: num(patch.video_total, cur.video_total),
      image_month: num(patch.image_month, cur.image_month),
      text_month: num(patch.text_month, cur.text_month),
    };
    if (pool && adv) {
      await pool.query(`INSERT INTO creative_gen_quota (advertiser,video_total,image_month,text_month) VALUES (?,?,?,?)
        ON DUPLICATE KEY UPDATE video_total=VALUES(video_total),image_month=VALUES(image_month),text_month=VALUES(text_month)`,
        [adv, v.video_total, v.image_month, v.text_month]).catch(() => {});
    }
    return v;
  }

  // 用量：video=累计总量（不重置）；image/text=本月
  async function usedFor(adv) {
    const out = { video: { used: 0 }, image: { used: 0 }, text: { used: 0 }, cost_total_cny: 0 };
    if (!pool || !adv) return out;
    const [rows] = await pool.query('SELECT kind, day, count, cost_est_cny FROM creative_gen_usage WHERE advertiser=?', [adv]).catch(() => [[]]);
    const arr = Array.isArray(rows) ? rows : [];
    const ms = monthStart();
    let cost = 0;
    arr.forEach(function (r) {
      cost += Number(r.cost_est_cny) || 0;
      const c = Number(r.count) || 0;
      const d = String(r.day || '').slice(0, 10);
      if (r.kind === 'video') out.video.used += c;
      else if (r.kind === 'image') { if (d >= ms) out.image.used += c; }
      else if (r.kind === 'text') { if (d >= ms) out.text.used += c; }
    });
    out.cost_total_cny = Math.round(cost * 10000) / 10000;
    return out;
  }

  async function checkQuota(adv, kind, n) {
    n = Math.max(1, Number(n) || 1);
    const q = await getQuota(adv);
    const u = await usedFor(adv);
    let limit, used, resetNote, label;
    if (kind === 'video') { limit = q.video_total; used = u.video.used; resetNote = '累计总量，不按月/日重置'; label = '文生视频'; }
    else if (kind === 'image') { limit = q.image_month; used = u.image.used; resetNote = '按月重置'; label = '文生图'; }
    else { limit = q.text_month; used = u.text.used; resetNote = '按月重置'; label = '文案 / A·B 变体'; }
    // -1 = 不限：不拦截，但仍按次记账（用量页看得到）
    if (limit === UNLIMITED) {
      return { allowed: true, unlimited: true, kind, label, used: used, limit: null, remain: null,
        reset: '不限制（仍计入用量统计）' };
    }
    if (limit <= 0) {
      return { allowed: false, reason: 'QUOTA_DISABLED', kind, label, used: used, limit: limit, reset: resetNote,
        message: label + ' 未开放额度，请联系平台开通' };
    }
    if (used + n > limit) {
      return { allowed: false, reason: 'QUOTA_EXCEEDED', kind, label, used: used, limit: limit, reset: resetNote,
        message: '已超出' + label + '额度（' + used + '/' + limit + '，' + resetNote + '），请联系平台升级额度' };
    }
    return { allowed: true, kind, label, used: used, limit: limit, remain: limit - used, reset: resetNote };
  }

  async function recordUsage(adv, kind, n, source) {
    n = Math.max(1, Number(n) || 1);
    source = source || 'platform';
    if (!pool || !adv) return;
    const cost = (UNIT_COST[kind] || 0) * n;
    await pool.query(`INSERT INTO creative_gen_usage (advertiser,kind,day,count,cost_est_cny,source) VALUES (?,?,?,?,?,?)
      ON DUPLICATE KEY UPDATE count=count+VALUES(count), cost_est_cny=cost_est_cny+VALUES(cost_est_cny), source=VALUES(source)`,
      [adv, kind, today(), n, cost, source]).catch(() => {});
  }

  async function getSummary(adv) {
    const q = await getQuota(adv);
    const u = await usedFor(adv);
    const imgUnlimited = q.image_month === UNLIMITED;
    return {
      ok: true, advertiser: adv, quota: q,
      usage: {
        video: { used: u.video.used, limit: q.video_total, reset: '累计总量（不按月/日重置）', unit: '条' },
        image: { used: u.image.used, limit: imgUnlimited ? null : q.image_month, unlimited: imgUnlimited,
          reset: imgUnlimited ? '不限制（仍计入用量统计）' : '按月重置', unit: '张' },
        text: { used: u.text.used, limit: q.text_month, reset: '按月重置', unit: '次' },
      },
      cost_est_cny: u.cost_total_cny,
      note: '模型由平台提供并承担费用。文生视频为累计总量额度、文生图不限制；超额时生成接口返回 402，不产生调用。'
    };
  }

  // ── 额度申请 / 管理员下发 ────────────────────────────────────────────
  const KIND_LABEL = { video: '文生视频', image: '文生图', text: '文案 A·B 变体' };
  const KIND_FIELD = { video: 'video_total', image: 'image_month', text: 'text_month' };

  async function createRequest(adv, kind, count, reason) {
    kind = KIND_LABEL[kind] ? kind : 'video';
    count = Math.max(1, Math.min(100000, Number(count) || 10));
    if (!pool || !adv) return { ok: false, error: 'no pool/advertiser' };
    const [r] = await pool.query(
      'INSERT INTO creative_quota_request (advertiser,kind,request_count,reason) VALUES (?,?,?,?)',
      [adv, kind, count, String(reason || '').slice(0, 500)]);
    return { ok: true, id: r.insertId, advertiser: adv, kind, request_count: count, label: KIND_LABEL[kind] };
  }

  async function listRequests(opt) {
    opt = opt || {};
    if (!pool) return { ok: true, requests: [] };
    let sql = 'SELECT * FROM creative_quota_request';
    const args = [];
    const w = [];
    if (opt.advertiser) { w.push('advertiser=?'); args.push(opt.advertiser); }
    if (opt.status) { w.push('status=?'); args.push(opt.status); }
    if (w.length) sql += ' WHERE ' + w.join(' AND ');
    sql += ' ORDER BY (status=? ) DESC, id DESC LIMIT 200';
    args.push('pending');
    const [rows] = await pool.query(sql, args).catch(() => [[]]);
    return { ok: true, requests: (rows || []).map(function (r) {
      return Object.assign({}, r, { label: KIND_LABEL[r.kind] || r.kind });
    }) };
  }

  // 通过：按申请量（或管理员改后的量）叠加额度，一次操作同时留痕
  async function approveRequest(id, by, grantCount, note) {
    if (!pool) return { ok: false, error: 'no pool' };
    const [[r]] = await pool.query('SELECT * FROM creative_quota_request WHERE id=?', [id]).catch(() => [[null]]);
    if (!r) return { ok: false, error: '申请不存在' };
    if (r.status !== 'pending') return { ok: false, error: '已处理（' + r.status + '）' };
    const grant = Math.max(1, Math.min(100000, Number(grantCount) || Number(r.request_count) || 1));
    const cur = await getQuota(r.advertiser);
    const field = KIND_FIELD[r.kind] || 'video_total';
    const patch = {};
    // 文生图当前为"不限"时保持不限，不把它改成有限数字
    patch[field] = (cur[field] === UNLIMITED) ? UNLIMITED : (Number(cur[field]) || 0) + grant;
    const q = await setQuota(r.advertiser, patch);
    await pool.query('UPDATE creative_quota_request SET status=?, granted_count=?, handled_by=?, handled_note=?, handled_at=NOW() WHERE id=?',
      ['approved', grant, String(by || ''), String(note || '').slice(0, 500), id]).catch(() => {});
    return { ok: true, id: id, advertiser: r.advertiser, kind: r.kind, label: KIND_LABEL[r.kind] || r.kind, granted_count: grant, quota: q };
  }

  async function rejectRequest(id, by, note) {
    if (!pool) return { ok: false, error: 'no pool' };
    const [r] = await pool.query('UPDATE creative_quota_request SET status=?, handled_by=?, handled_note=?, handled_at=NOW() WHERE id=? AND status=?',
      ['rejected', String(by || ''), String(note || '').slice(0, 500), id, 'pending']).catch(() => [{}]);
    if (!(r && r.affectedRows)) return { ok: false, error: '申请不存在或已处理' };
    return { ok: true, id: id, status: 'rejected' };
  }

  return { initTables, checkQuota, recordUsage, getSummary, getQuota, setQuota,
    createRequest, listRequests, approveRequest, rejectRequest,
    DEFAULT_QUOTA, UNIT_COST, UNLIMITED, KIND_LABEL };
};
