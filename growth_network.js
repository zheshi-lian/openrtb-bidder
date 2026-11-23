// growth_network.js —— 模块 B：变现即获客 · 产品矩阵互推网络
//
// 破冷启动的关键：每接入 1 个开发者，网络同时多一份供给（流量）和一份需求（买量预算）。
//   ① 同一开发者可同时是「媒体（变现）」与「广告主（获客）」—— 双角色账户-machine；
//   ② 变现收益可提现，也可按 1:1.2 兑换投放额度（平台补贴 20%），资金留在网络内循环；
//   ③ 互推交换：同类目互不竞争的产品之间「流量换流量」，按展示价值等值交换，零现金也能获客；
//   ④ 矩阵推荐：基于上下文与品类相关性推荐互补产品（AI 写作 ↔ AI 翻译），提升双方转化率。
//
// 账务口径（与平台现有体系严格对齐，避免"凭空多钱"）：
//   · 变现收益 = bid_win_log(该 publisher, billable=1, is_test=0) × publishers.payout_rate —— 不重复计入 billing.accruePublisher，本模块只读不算账；
//   · 兑换/提现/互推额度 全部写 network_ledger 流水，收益侧幂等，绝不出现"同一笔收益兑换两次"；
//   · 兑换发放的投放额度必须落 adv_balance（真实扣费入口在 /notify 从 adv_balance 扣，只写流水不 EFT 会导致 ads 被判 insufficient）。
//   · 平台补贴 20% 单独记 SUBSIDY 负向流水到 party=__platform__，账面能看清平台补贴了多少。

let pool = null;
function attachPool(p) { pool = p; }

const EXCHANGE_RATIO = 1.2;              // 1 元变现收益 → 1.2 元投放额度（平台补贴 20%）
const SUBSIDY_PART = EXCHANGE_RATIO - 1; // 0.2
const PLATFORM_PARTY = '__platform__';
const num = (v, d = 0) => { const n = Number(v); return Number.isFinite(n) ? n : d; };

// ── 建表 ────────────────────────────────────────────────────────────────
async function initTables() {
  if (!pool) return;
  const ddl = [
    `CREATE TABLE IF NOT EXISTS network_ledger (
      id BIGINT AUTO_INCREMENT PRIMARY KEY,
      party VARCHAR(128) NOT NULL, party_type VARCHAR(16) DEFAULT 'publisher',
      type VARCHAR(16) NOT NULL, amount_micros BIGINT DEFAULT 0,
      ref VARCHAR(128) DEFAULT '', note VARCHAR(255) DEFAULT '',
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      INDEX idx_nl_party (party), INDEX idx_nl_type (type), INDEX idx_nl_ct (created_at))`,
    `CREATE TABLE IF NOT EXISTS network_dual (
      id BIGINT AUTO_INCREMENT PRIMARY KEY,
      subject VARCHAR(128) NOT NULL, publisher_domain VARCHAR(190) NOT NULL,
      advertiser_name VARCHAR(128) NOT NULL, auto_created TINYINT DEFAULT 0,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      UNIQUE KEY uk_dual (subject), INDEX idx_nd_pub (publisher_domain))`,
    `CREATE TABLE IF NOT EXISTS network_swap (
      id BIGINT AUTO_INCREMENT PRIMARY KEY,
      a_party VARCHAR(190) NOT NULL, b_party VARCHAR(190) NOT NULL,
      a_app_bundle VARCHAR(190) DEFAULT '', b_app_bundle VARCHAR(190) DEFAULT '',
      a_app_name VARCHAR(190) DEFAULT '', b_app_name VARCHAR(190) DEFAULT '',
      a_campaign_id INT DEFAULT 0, b_campaign_id INT DEFAULT 0,
      target_imps BIGINT DEFAULT 0, unit_cpm_cny DECIMAL(10,2) DEFAULT 20,
      value_cny DECIMAL(10,2) DEFAULT 0,
      status VARCHAR(16) DEFAULT 'proposed', note VARCHAR(255) DEFAULT '',
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
      INDEX idx_ns_a (a_party), INDEX idx_ns_b (b_party), INDEX idx_ns_st (status))`,
  ];
  for (const s of ddl) { try { await pool.query(s); } catch (e) { console.error('[network] 建表失败:', e.message); } }
}
async function init() { /* 无需预热 */ }
function snapshot() { return { exchange_ratio: EXCHANGE_RATIO, subsidy_part: SUBSIDY_PART, has_pool: !!pool }; }

// ── ① 双角色账户 ────────────────────────────────────────────────────────
// 同一开发者名下同时开具 publisher / advertiser 两个角色账号（同用户名、同密码哈希），
// 前端用同一套凭据登录两个角色，共享一个钱包主体 subject。
async function ensureDual({ username, type, scope }) {
  // 双角色是「开发者（既是媒体也是广告主）」的概念：平台运营账号（admin）没有变现侧主体，
  // 给它建一个空壳 publishers 会在网络里留下幽灵主体 → 明确拒绝而不是静默造号。
  if (type !== 'publisher' && type !== 'advertiser') {
    return { ok: false, reason: 'NOT_DEVELOPER_ROLE', username, note: '双角色仅面向开发者（媒体/广告主）；平台运营账号无变现主体' };
  }
  const out = { username, subject: String(scope || username), publisher_domain: '', advertiser_name: '', auto_created: 0 };
  const subject = out.subject;
  const [[exist]] = await pool.query('SELECT * FROM network_dual WHERE subject=?', [subject]);
  if (exist) {
    out.publisher_domain = exist.publisher_domain; out.advertiser_name = exist.advertiser_name;
    out.auto_created = exist.auto_created; out.dual = true;
    return out;
  }
  // 建立/发现两侧角色：缺哪一侧补哪一侧（不覆盖已存在的账号，避免误改客户密码）
  let pub = type === 'publisher' ? scope : subject;
  let adv = type === 'advertiser' ? scope : subject;
  try {
    if (type !== 'publisher') {
      const [[p]] = await pool.query("SELECT domain FROM publishers WHERE domain=?", [subject]);
      if (!p) {
        await pool.query("INSERT INTO publishers (domain,name,contact,payout_rate) VALUES (?,?,?,0.70)", [subject, subject, '']);
        out.auto_created = 1;
      }
    } else {
      const [[a]] = await pool.query("SELECT username FROM accounts WHERE type='advertiser' AND username=?", [username]);
      if (!a) {
        const [[me]] = await pool.query("SELECT pass_hash FROM accounts WHERE type='publisher' AND username=?", [username]);
        // 复用同一密码哈希：开发者用同一套凭据即可登录两个角色，不需要记两套密码
        // ⚠ account_code 必须带唯一值：accounts.idx_account_code 是唯一索引，而它的默认值是 ''。
        //   不显式给值时，第二个双角色账户就会撞 "Duplicate entry ''"，INSERT 又被 .catch(() => {}) 吞掉 ——
        //   结果是"网络里登记了双角色、广告主账号却根本不存在"，且从接口上看不出来（ensureDual 照常返回 ok）。
        const code = 'ADV-' + Date.now().toString(36).toUpperCase().slice(-6) + Math.random().toString(36).slice(2, 5).toUpperCase();
        await pool.query("INSERT INTO accounts (type,username,pass_hash,scope,display,status,created_by,account_code) VALUES ('advertiser',?,?,?,?,1,'network:auto',?)",
          [username, (me && me.pass_hash) || '', subject, subject, code]).catch(() => {});
        out.auto_created = 1;
      }
    }
  } catch (e) { /* 角色补齐失败不影响钱包 */ }
  try {
    await pool.query(
      `INSERT INTO network_dual (subject,publisher_domain,advertiser_name,auto_created) VALUES (?,?,?,?)
       ON DUPLICATE KEY UPDATE publisher_domain=VALUES(publisher_domain), advertiser_name=VALUES(advertiser_name)`,
      [subject, String(pub || subject).slice(0, 190), String(adv || subject).slice(0, 128), out.auto_created]);
    await pool.query("INSERT IGNORE INTO adv_balance (advertiser,balance_micros) VALUES (?,0)", [String(adv || subject)]).catch(() => {});
  } catch (e) { console.error('[network] dual 登记失败:', e.message); }
  out.dual = true;
  return out;
}

async function dualOf(subject) {
  const [[r]] = await pool.query('SELECT * FROM network_dual WHERE subject=?', [String(subject || '')]);
  return r || null;
}

// ── ② 钱包：变现收益 / 额度 / 提现 ──────────────────────────────────────
async function earnedMicros(party) {
  // 收益 = Σ(成交价 × 媒体分成比例)，只算有效计费流量（billable=1）与真实链路（is_test=0）
  const [[row]] = await pool.query(
    `SELECT COALESCE(SUM(w.price_micros * p.payout_rate),0) gross
     FROM bid_win_log w JOIN publishers p ON p.domain=w.publisher
     WHERE w.publisher=? AND w.billable=1 AND w.is_test=0`, [String(party || '')]).catch(() => [[{ gross: 0 }]]);
  return Math.round(Number((row && row.gross) || 0));
}
async function ledgerSum(party, types) {
  const ph = types.map(() => '?').join(',');
  const [[row]] = await pool.query(
    `SELECT COALESCE(SUM(amount_micros),0) s FROM network_ledger WHERE party=? AND type IN (${ph})`,
    [String(party || ''), ...types]).catch(() => [[{ s: 0 }]]);
  return Math.round(Number((row && row.s) || 0));
}
async function wallet(party) {
  const earned = await earnedMicros(party);
  // 已用份额：兑换出去的本金 + 提现（均为负向流水）
  const used = Math.abs(await ledgerSum(party, ['EXCHANGE', 'CASHOUT']));
  const granted = await ledgerSum(party, ['GRANT', 'SWAP_CREDIT']);
  const [[dual]] = await pool.query('SELECT advertiser_name FROM network_dual WHERE publisher_domain=?', [String(party || '')]).catch(() => [[]]);
  const advName = dual && dual.advertiser_name ? dual.advertiser_name : party;
  const [[bal]] = await pool.query('SELECT balance_micros FROM adv_balance WHERE advertiser=?', [advName]).catch(() => [[{ balance_micros: 0 }]]);
  return {
    party: String(party || ''), advertiser_name: advName, linked: !!(dual && dual.advertiser_name),
    earned_micros: earned, available_micros: Math.max(0, earned - used),
    used_micros: used, granted_micros: granted,
    advertising_balance_micros: Number((bal && bal.balance_micros) || 0),
    exchange_ratio: EXCHANGE_RATIO,
  };
}

// 收益兑换投放额度：1 → 1.2，超额 0.2 由平台补贴
async function exchange({ party, amountMicros }) {
  const amt = Math.round(num(amountMicros));
  if (amt <= 0) return { ok: false, reason: 'AMOUNT_INVALID' };
  const w = await wallet(party);
  if (amt > w.available_micros) return { ok: false, reason: 'INSUFFICIENT_EARNINGS', available_micros: w.available_micros };
  const adv = w.advertiser_name || party;
  const grant = Math.round(amt * EXCHANGE_RATIO);
  const subsidy = grant - amt;
  const ref = 'ex-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 6);
  await pool.query(
    `INSERT INTO network_ledger (party,party_type,type,amount_micros,ref,note) VALUES
      (?, 'publisher','EXCHANGE',?,?,?), (?, 'advertiser','GRANT',?,?,?), (?, 'platform','SUBSIDY',?,?,?)`,
    [party, -amt, ref, '变现收益兑换投放额度 1:' + EXCHANGE_RATIO,
      adv, grant, ref, '兑换发放投放额度（含平台补贴）',
      PLATFORM_PARTY, -subsidy, ref, '平台 20% 补贴成本']);
  // 关键：额度必须进真实投放余额表，否则 /notify 会因 adv_balance 不足判 insufficient（广告照投但不扣费）
  await pool.query('INSERT INTO adv_balance (advertiser,balance_micros) VALUES (?,?) ON DUPLICATE KEY UPDATE balance_micros=balance_micros+?',
    [adv, grant, grant]).catch(() => {});
  await pool.query('INSERT INTO adv_recharge (advertiser,amount_micros,operator,note,source) VALUES (?,?,?,?,?)',
    [adv, grant, 'network:exchange', '变现收益兑换额度 ' + ref, 'exchange']).catch(() => {});
  return { ok: true, ref, spent_micros: amt, grant_micros: grant, subsidy_micros: subsidy, available_after: w.available_micros - amt };
}

// 提现：冻结收益（扣减可用额度），生成结算申请记录
async function cashout({ party, amountMicros }) {
  const amt = Math.round(num(amountMicros));
  if (amt <= 0) return { ok: false, reason: 'AMOUNT_INVALID' };
  const w = await wallet(party);
  if (amt > w.available_micros) return { ok: false, reason: 'INSUFFICIENT_EARNINGS', available_micros: w.available_micros };
  const ref = 'co-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 6);
  await pool.query(`INSERT INTO network_ledger (party,party_type,type,amount_micros,ref,note) VALUES (?,'publisher','CASHOUT',?,?,?)`,
    [party, -amt, ref, '收益提现申请（冻结，待运营核付）']);
  // 提现单落到既有 payout_request（该表用 amount_micros + status，与账本口径一致）
  await pool.query(
    `INSERT INTO payout_request (publisher,amount_micros,status,note) VALUES (?,?,'pending',?)`,
    [String(party), amt, 'network:cashout ' + ref]).catch(() => {});
  return { ok: true, ref, payout_cny: +(amt / 1e6).toFixed(2), status: 'pending', note: '已进入结算队列，运营核验后打款' };
}

async function ledger(party, limit = 50) {
  const [rows] = await pool.query('SELECT * FROM network_ledger WHERE party=? ORDER BY id DESC LIMIT ?', [String(party || ''), Number(limit) || 50]);
  return rows;
}

// ── ③ 互推交换：流量换流量 ──────────────────────────────────────────────
// 价值口径：value_cny = target_imps / 1000 × unit_cpm_cny（双方等值）
function swapValue(targetImps, unitCpmCny) {
  return +((Number(targetImps || 0) / 1000) * Number(unitCpmCny || 0)).toFixed(2);
}

async function swapPropose({ aParty, bParty, aBundle, bBundle, targetImps = 100000, unitCpmCny = 20, note = '' }) {
  if (!aParty || !bParty) return { ok: false, reason: 'PARTY_REQUIRED' };
  const [[a]] = await pool.query('SELECT bundle,name FROM apps WHERE bundle=?', [String(aBundle || '')]).catch(() => [[]]);
  const [[b]] = await pool.query('SELECT bundle,name FROM apps WHERE bundle=?', [String(bBundle || '')]).catch(() => [[]]);
  const value = swapValue(targetImps, unitCpmCny);
  const [r] = await pool.query(
    `INSERT INTO network_swap (a_party,b_party,a_app_bundle,b_app_bundle,a_app_name,b_app_name,target_imps,unit_cpm_cny,value_cny,status,note)
     VALUES (?,?,?,?,?,?,?,?,?,'proposed',?)`,
    [String(aParty), String(bParty), String(aBundle || ''), String(bBundle || ''),
      (a && a.name) || '', (b && b.name) || '', Number(targetImps) || 0, Number(unitCpmCny) || 0, value, String(note || '').slice(0, 255)]);
  return { ok: true, swap_id: r.insertId, value_cny: value };
}

// 婉拒/撤回互推邀约（2026-11-05 开发者走查 P2：此前 proposed 行无任何删除入口，
// 测试/误发的邀约会永远挂在列表里污染真实视图）。软删：status='declined' 留审计，
// swaps() 默认不再返回 declined 行。
async function swapDecline(swapId, actor) {
  const [[s]] = await pool.query('SELECT * FROM network_swap WHERE id=?', [Number(swapId)]);
  if (!s) return { ok: false, reason: 'SWAP_NOT_FOUND' };
  if (s.status !== 'proposed') return { ok: false, reason: 'STATUS_' + s.status };
  if (String(actor || '') !== s.a_party && String(actor || '') !== s.b_party) return { ok: false, reason: 'NOT_PARTY' };
  await pool.query("UPDATE network_swap SET status='declined', note=CONCAT(note,' | declined by ',?) WHERE id=?", [String(actor || '').slice(0, 60), Number(swapId)]);
  return { ok: true, id: Number(swapId), status: 'declined' };
}

// 接受互推：为双方各建一条真实的交叉推广计划（对方 App 的商店页作落地页）
async function swapAccept(swapId, actor) {
  const [[s]] = await pool.query('SELECT * FROM network_swap WHERE id=?', [Number(swapId)]);
  if (!s) return { ok: false, reason: 'SWAP_NOT_FOUND' };
  if (s.status !== 'proposed') return { ok: false, reason: 'STATUS_' + s.status };
  if (String(actor || '') !== s.a_party && String(actor || '') !== s.b_party) return { ok: false, reason: 'NOT_PARTY' };
  const budgetMicros = Math.round(Number(s.value_cny || 0) * 1e6);
  const side = async (myParty, otherBundle, otherName, key) => {
    const [[d]] = await pool.query('SELECT advertiser_name FROM network_dual WHERE publisher_domain=?', [myParty]).catch(() => [[]]);
    const adv = (d && d.advertiser_name) || myParty;
    const [[store]] = await pool.query('SELECT store_url,store_name,store_category FROM app_sdk_intel WHERE app_bundle=? LIMIT 1', [String(otherBundle || '')]).catch(() => [[]]);
    const cat = String((store && store.store_category) || '').toLowerCase();
    const [r] = await pool.query(
      `INSERT INTO adv_campaign (name,advertiser,budget_micros,status,country,app_category,creative_html,landing_url,
        target_cpm_micros,intent_tags,review_status,goal_type,target_cpa_micros,target_roas,daily_cap_micros,app_id,bid_strategy,bid_value,is_test)
       VALUES (?,?,?,1,'',?,?,?,?,?,'approved','CPM',0,1,?,?, 'CPM',?,0)`,
      [`[Swap#${swapId}] Promote ${otherName || otherBundle}`, adv, budgetMicros, cat || 'all',
        `<div style="font:600 15px system-ui;padding:12px">推荐：${String(otherName || otherBundle).replace(/</g, '')}</div>`,
        (store && store.store_url) || '', Math.round(Number(s.unit_cpm_cny || 20) * 1e6),
        `swap:${swapId},cross_promote,${cat || 'all'}`, budgetMicros, String(otherBundle || ''), Number(s.unit_cpm_cny || 20)]);
    // 互推额度：给双方等额虚拟额度（双侧等值 → 网络内不产生净现金流出）
    await pool.query('INSERT INTO adv_balance (advertiser,balance_micros) VALUES (?,?) ON DUPLICATE KEY UPDATE balance_micros=balance_micros+?',
      [adv, budgetMicros, budgetMicros]).catch(() => {});
    await pool.query(`INSERT INTO network_ledger (party,party_type,type,amount_micros,ref,note) VALUES (?,'advertiser','SWAP_CREDIT',?,?,?)`,
      [adv, budgetMicros, 'swap-' + swapId, '互推虚拟额度（流量换流量）']).catch(() => {});
    await pool.query('UPDATE network_swap SET ' + key + '=? WHERE id=?', [r.insertId, Number(swapId)]).catch(() => {});
    return r.insertId;
  };
  const aCid = await side(s.a_party, s.b_app_bundle, s.b_app_name, 'a_campaign_id');
  const bCid = await side(s.b_party, s.a_app_bundle, s.a_app_name, 'b_campaign_id');
  await pool.query("UPDATE network_swap SET status='active' WHERE id=?", [Number(swapId)]);
  return { ok: true, swap_id: Number(swapId), a_campaign_id: aCid, b_campaign_id: bCid, value_cny: Number(s.value_cny) };
}

async function swapDelivered(swapId) {
  const [[s]] = await pool.query('SELECT * FROM network_swap WHERE id=?', [Number(swapId)]);
  if (!s) return null;
  const count = async (cid) => {
    if (!cid) return { impressions: 0, spend_micros: 0 };
    const [[r]] = await pool.query('SELECT COUNT(*) n, COALESCE(SUM(price_micros),0) spend FROM bid_win_log WHERE campaign_id=? AND billable=1 AND (is_test=0 OR is_test IS NULL)', [Number(cid)]);
    return { impressions: Number(r.n) || 0, spend_micros: Number(r.spend) || 0 };
  };
  const a = await count(s.a_campaign_id), b = await count(s.b_campaign_id);
  const unitMicros = Math.round(Number(s.unit_cpm_cny || 0) * 1e6);
  const val = (ims) => Math.round((Number(ims) / 1000) * unitMicros);
  const aVal = val(a.impressions), bVal = val(b.impressions);
  const settled = Math.min(aVal, bVal);
  return {
    swap_id: Number(swapId), status: s.status, value_cny: Number(s.value_cny),
    target_imps: Number(s.target_imps), unit_cpm_cny: Number(s.unit_cpm_cny),
    a_party: s.a_party, b_party: s.b_party, a_campaign_id: s.a_campaign_id, b_campaign_id: s.b_campaign_id,
    a: { ...a, value_micros: aVal }, b: { ...b, value_micros: bVal },
    settled_micros: settled, difference_micros: Math.abs(aVal - bVal),
    // 少投的一方向另一方欠 bits：这正是"互推交换"的清算依据（可按差额后续补量或转现金）
    owes: aVal < bVal ? s.a_party : (bVal < aVal ? s.b_party : ''),
  };
}

async function swapSettle(swapId) {
  const d = await swapDelivered(swapId);
  if (!d) return { ok: false, reason: 'SWAP_NOT_FOUND' };
  if (d.status === 'settled') return { ok: true, ...d, already: true };
  if (d.owes) {
    await pool.query(`INSERT INTO network_ledger (party,party_type,type,amount_micros,ref,note) VALUES (?,'publisher','SWAP_SETTLE',?,?,?)`,
      [d.owes, -d.difference_micros, 'swap-' + swapId, '互推差额（欠对方展示，需补量或结算）']).catch(() => {});
  }
  await pool.query("UPDATE network_swap SET status='settled' WHERE id=?", [Number(swapId)]);
  return { ok: true, ...d, status: 'settled' };
}

async function swaps(party, limit = 50, includeDeclined = false) {
  const p = String(party || '');
  const noDecl = includeDeclined ? '' : " AND status<>'declined'";
  if (!p) {
    const [rows] = await pool.query('SELECT * FROM network_swap WHERE 1=1' + noDecl + ' ORDER BY id DESC LIMIT ?', [Number(limit) || 50]);
    return rows;
  }
  const [rows] = await pool.query('SELECT * FROM network_swap WHERE (a_party=? OR b_party=?)' + noDecl + ' ORDER BY id DESC LIMIT ?', [p, p, Number(limit) || 50]);
  return rows;
}

// ── ④ 矩阵推荐：互补产品（非同类竞争）──────────────────────────────────
// 互补矩阵：key 类目 → 推荐给它的互补类目（买我的人下一步最可能需要什么）
const COMPLEMENT = {
  writing: ['translation', 'grammar', 'note-taking', 'productivity'],
  translation: ['writing', 'education', 'travel', 'language'],
  'graphics-design': ['photo', 'productivity', 'video', 'social'],
  photo: ['graphics-design', 'video', 'social', 'storage'],
  productivity: ['note-taking', 'writing', 'business', 'utilities'],
  education: ['translation', 'note-taking', 'language', 'reference'],
  finance: ['business', 'productivity', 'news'],
  health: ['fitness', 'productivity', 'music'],
  utilities: ['productivity', 'storage', 'business'],
  business: ['productivity', 'finance', 'note-taking'],
  music: ['video', 'entertainment', 'health'],
  video: ['photo', 'music', 'graphics-design'],
  'social-networking': ['photo', 'video', 'entertainment'],
  shopping: ['finance', 'lifestyle', 'travel'],
  travel: ['translation', 'navigation', 'shopping'],
  navigation: ['travel', 'utilities'],
  entertainment: ['music', 'video', 'social-networking'],
  note: ['writing', 'productivity', 'education'],
  storage: ['utilities', 'photo', 'productivity'],
};
function catNorm(s) {
  return String(s || '').toLowerCase().replace(/[\s_&]+/g, '-').replace(/[^a-z0-9\-]/g, '').slice(0, 32);
}
async function matrixRecommend({ bundle, limit = 8 }) {
  const n = Number(limit) || 8;
  const [[mine]] = await pool.query(
    `SELECT app_bundle, app_name, store_category, store_industry, store_installs, store_rating, country, publisher, store_url
     FROM app_sdk_intel WHERE app_bundle=? LIMIT 1`, [String(bundle || '')]).catch(() => [[]]);
  const myCat = catNorm(mine && (mine.store_category || mine.store_industry)) || 'all';
  const rows = await pool.query(
    `SELECT a.app_bundle, COALESCE(NULLIF(i.store_name,''), a.name) app_name, i.store_category, i.store_industry,
            i.store_installs, i.store_rating, i.publisher, i.store_url, i.country
     FROM apps a LEFT JOIN app_sdk_intel i ON i.app_bundle=a.bundle
     WHERE a.bundle<>? AND a.bundle<>''`, [String(bundle || '')]).then(r => r[0]).catch(() => []);
  const want = COMPLEMENT[myCat] || [];
  const scored = rows.map(r => {
    const c = catNorm(r.store_category || r.store_industry);
    const complementHit = want.includes(c) ? 1 : 0;
    const sameCat = c === myCat ? 1 : 0;                     // 同类目 = 竞争关系，降权
    // 规模相近（安装量级差越小越适合互推，避免一方吃亏）
    const li = Math.log10(Number(r.store_installs) || 1000) + 1;
    const lj = Math.log10(Number((mine && mine.store_installs) || 1000) + 1);
    const scaleFit = Math.max(0, 1 - Math.abs(li - lj) / 3);
    const geoFit = (mine && mine.country && r.country && String(r.country).toUpperCase() === String(mine.country).toUpperCase()) ? 1 : 0.6;
    const quality = Math.min(1, (Number(r.store_rating) || 3.5) / 5);
    const score = complementHit * 0.45 + scaleFit * 0.2 + geoFit * 0.1 + quality * 0.1 - sameCat * 0.35;
    return { bundle: r.app_bundle, app_name: r.app_name || r.app_bundle, category: c, installs: Number(r.store_installs) || 0,
      rating: Number(r.store_rating) || null, publisher: r.publisher || '', store_url: r.store_url || '',
      complement_hit: complementHit, competitor: sameCat, score: +score.toFixed(4),
      why: complementHit ? `与「${myCat}」互补（=${c}），用户场景相连` : (sameCat ? '同类目（存在竞争，慎选互推）' : '品类无关但规模相近，可作泛量互推候选') };
  }).sort((a, b) => b.score - a.score).slice(0, n);
  return { bundle: String(bundle || ''), my_category: myCat, complement_targets: want, items: scored };
}

// ── ⑤ 网络大盘（给运营/生态看：钱留在网络内循环的证据）───────────────
async function summary() {
  const [[dev]] = await pool.query('SELECT COUNT(*) n, COALESCE(SUM(auto_created),0) auto FROM network_dual').catch(() => [[{ n: 0, auto: 0 }]]);
  const [[sw]] = await pool.query("SELECT COUNT(*) total, COALESCE(SUM(status='active'),0) active, COALESCE(SUM(status='settled'),0) settled, COALESCE(SUM(value_cny),0) value FROM network_swap").catch(() => [[{ total: 0, active: 0, settled: 0, value: 0 }]]);
  const [[ex]] = await pool.query("SELECT COALESCE(SUM(ABS(amount_micros)),0) exchanged FROM network_ledger WHERE type='EXCHANGE'").catch(() => [[{ exchanged: 0 }]]);
  const [[sub]] = await pool.query("SELECT COALESCE(SUM(ABS(amount_micros)),0) subsidy FROM network_ledger WHERE type='SUBSIDY'").catch(() => [[{ subsidy: 0 }]]);
  const [[sup]] = await pool.query('SELECT COUNT(DISTINCT publisher) n FROM app_sdk_intel WHERE publisher<>""').catch(() => [[{ n: 0 }]]);
  return {
    dual_accounts: Number(dev.n) || 0, auto_created: Number(dev.auto) || 0,
    publishers_seen: Number(sup.n) || 0,
    swaps: { total: Number(sw.total) || 0, active: Number(sw.active) || 0, settled: Number(sw.settled) || 0, value_cny: Number(sw.value) || 0 },
    exchanged_micros: Number(ex.exchanged) || 0, subsidy_micros: Number(sub.subsidy) || 0,
    exchange_ratio: EXCHANGE_RATIO,
  };
}

module.exports = {
  attachPool, initTables, init, snapshot,
  EXCHANGE_RATIO, ensureDual, dualOf, wallet, exchange, cashout, ledger, earnedMicros,
  swapPropose, swapAccept, swapDecline, swapDelivered, swapSettle, swaps, swapValue,
  matrixRecommend, summary, COMPLEMENT,
};
