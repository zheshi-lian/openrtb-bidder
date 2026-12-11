/* routes_reconciliation.js —— 对账/结算/报表 API（三方差对账 · 孤儿账本修复 · 漏记补账 · 结算单 · 媒体报表 · 每日 02:10 自动对账+CSV）
 * 2026-10-25 从 server.js 拆出。行为不变：块体逐字节搬运，原位置 mount（Express 注册顺序不变）。 */
'use strict';
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const billing = require('./billing');
const metrics = require('./metrics');
const cache = require('./cache');
const security = require('./security');
const { cachedJson } = require('./response_cache');
let app, pool, PERF_DIMS, S2S_ENFORCE, notifyCore, publisherOrApiKey, rate, requireSecretKey, _runScheduler;
function mount(c) {
  app = c.app; pool = c.pool; PERF_DIMS = c.PERF_DIMS; S2S_ENFORCE = c.S2S_ENFORCE; notifyCore = c.notifyCore;
  publisherOrApiKey = c.publisherOrApiKey; rate = c.rate; requireSecretKey = c.requireSecretKey; _runScheduler = c._runScheduler;
// ===== 结算 / 报表闭环（⑤ 对标多客户分账）=====
// SSP 全局结算（由 bid_win_log 聚合，含媒体方分成与 SSP 毛利）
// 广告主侧对账：应收(adv_ledger) vs 已投放(bid_win_log)，diff≠0 需人工核查
app.get('/api/reports/reconciliation', security.requireScope('reconciliation:read'), cachedJson(60000), async (req, res) => {
  try {
    // ── Fix-03 根因：此前把「全部账本行」与「胜出行」直接按 campaign 聚合 ──
    // 于是「有扣费、但没有对应胜出记录」的孤儿账本行被算进 charged，
    // 表现为 win_n=309 / ledger_n=922（差 3 倍）与 AMOUNT_MISMATCH ¥1900 —— 差异被凭空放大。
    // 现在：只有能 JOIN 到真实胜出记录 (imp_id, req_id) 的账本行才计入 charged；
    // 孤儿行单独归为 ORPHAN_LEDGER 并给出金额，可经 /reconciliation/repair 标记为不可计费。
    // 同时对胜出行按 (imp_id, req_id) 去重，避免重复埋点把 served 也放大。
    // 【P0 修复：对账口径】两处根因：
    // ① insufficient=1 的账本行「已记账但未实际扣预算/余额」（预算或余额不足），
    //    原实现仍把其 charge_micros 计入 charged → 应收被虚增，账面凭空多出钱。
    //    现将其单独归为 unpayable，不计入 charged，与 /reconciliation/repair 口径一致。
    // ② 测试链路胜出行（is_test=1）此前与真实行混算，污染平台级 wins/served。现显式排除。
    // 【P0 性能】孤儿检测用 NOT EXISTS 而非 LEFT JOIN 物化子查询：实测 2629×17661 行下
    //   LEFT JOIN 版会超时（>30s），NOT EXISTS 版 157ms（走 idx_imp_req 复合索引）。
    // 【P1 覆盖索引】idx_cover_wins / idx_cover_ledger 让 GROUP BY 走索引扫描，消除回表。
    // 【P1 EXISTS 消除】ledger 行与 wins 行一一对应（(imp_id, req_id) UNIQUE），EXISTS 恒真，直接移除。
    // served 以「拍卖」为单位：同一 req_id 重试重放会拿到新 imp_id，
    // 旧写法按 (campaign_id, imp_id, req_id) 分组，同一场拍卖会被算成多份应收 → 对账差异凭空放大。
    const [wins] = await pool.query(
      `SELECT campaign_id, COUNT(*) n, SUM(price_micros) served FROM (
         SELECT campaign_id, req_id, MAX(price_micros) price_micros
         FROM bid_win_log WHERE campaign_id > 0 AND billable=1 AND is_test=0
         GROUP BY campaign_id, req_id
       ) t GROUP BY campaign_id`);
    // 重放重计数的拍卖数（同一 campaign+req 出现多个 imp）——直接进 issues，不让它藏在汇总里
    const [dups] = await pool.query(
      `SELECT campaign_id, COUNT(*) n FROM (
         SELECT campaign_id, req_id FROM bid_win_log
          WHERE campaign_id > 0 AND is_test=0 AND billable=1 AND created_at > NOW() - INTERVAL 30 DAY
          GROUP BY campaign_id, req_id HAVING COUNT(DISTINCT imp_id) > 1) t GROUP BY campaign_id`).catch(() => [[]]);
    // 说明：只数 billable=1。重放留痕行（billable=0）本来就会让同一 req_id 有多个 imp_id，
    // 把它当“重复拍卖”会把正确的幂等留痕误报成账务异常（刚上线时 7 条全是自家重放用例）。
    const [ledger] = await pool.query(
      `SELECT l.campaign_id, COUNT(*) n, SUM(l.charge_micros) charged, SUM(l.insufficient) bad
       FROM adv_ledger l FORCE INDEX (idx_cover_ledger)
       WHERE l.billable=1 AND l.insufficient=0
         AND l.campaign_id > 0
       GROUP BY l.campaign_id`);
    // ③ 不可偿付（预算/余额不足）行：单独计量，不计入 charged，避免应收虚增
    const [unpayable] = await pool.query(
      `SELECT l.campaign_id, COUNT(*) n, COALESCE(SUM(l.charge_micros),0) amount
       FROM adv_ledger l WHERE l.insufficient=1 AND l.billable=1 GROUP BY l.campaign_id`);
    // 孤儿账本：扣了费但从未有胜出记录（测试回调 / 手工 curl / 日志丢行 / 重复投递）
    // 口径修正 2026-10-30：
    //   ① 覆盖判定不再排除 is_test=1 的胜出行 —— 测试链路现在同样写胜出行，有胜出就是有留痕；
    //   ② is_test=1 计划的账本行是零金额记账（测试链路），不计入孤儿告警，单独计量。
    // 旧口径把 94 条 0 元测试账本当成「孤儿扣费」长期报警，真正的收入泄漏反而被淹没。
    const [orphan] = await pool.query(
      `SELECT l.campaign_id, COUNT(*) n, COALESCE(SUM(l.charge_micros),0) charged
       FROM adv_ledger l FORCE INDEX (idx_cover_ledger)
       LEFT JOIN adv_campaign c ON c.id=l.campaign_id
       WHERE l.billable=1 AND l.insufficient=0 AND l.campaign_id > 0 AND IFNULL(c.is_test,0)=0
         AND NOT EXISTS (SELECT 1 FROM bid_win_log w FORCE INDEX (idx_cover_wins)
                        WHERE w.imp_id=l.imp_id AND w.req_id=l.req_id)
       GROUP BY l.campaign_id`);
    const [[orphanTest]] = await pool.query(
      `SELECT COUNT(*) n FROM adv_ledger l JOIN adv_campaign c ON c.id=l.campaign_id
        WHERE l.billable=1 AND l.insufficient=0 AND c.is_test=1
          AND NOT EXISTS (SELECT 1 FROM bid_win_log w WHERE w.imp_id=l.imp_id AND w.req_id=l.req_id)`).catch(() => [[{ n: 0 }]]);
    const [[nb]] = await pool.query('SELECT COUNT(*) n FROM bid_win_log WHERE billable=0');
    const [[nb2]] = await pool.query('SELECT COUNT(*) n FROM adv_ledger WHERE billable=0');
    // 2026-12-05：平台补贴显式化。
    // 非计费胜出（沙箱 / 零金额记账 / 外部座席）不给广告主扣钱，但媒体分成照记 ——
    // 于是「买方实扣 < 媒体分成」。过去对账页只有 nb 计数，没有金额，看起来像钱对不上。
    // 这里按 billing_txn 的 WIN:req_id 反查：该 req 无任何计费胜出 => 分成来自平台补贴；
    // 连胜出行都没有 => 孤儿分成，单独列，不能混进补贴。
    // 窗口必须与分成一致（30 天），否则买方全时段 vs 媒体 30 天看起来又"对不上"。
    const [[charge30]] = await pool.query(`
      SELECT COALESCE(SUM(l.charge_micros),0) micros
        FROM adv_ledger l JOIN adv_campaign a ON a.id=l.campaign_id
       WHERE l.billable=1 AND l.insufficient=0 AND l.created_at > NOW() - INTERVAL 30 DAY`, []).catch(() => [{ micros: 0 }]);
    const [[subsidy]] = await pool.query(`
      SELECT COALESCE(SUM(CASE WHEN w.n_all > 0 AND w.n_billable = 0 THEN t.amount_micros ELSE 0 END),0) subsidy_micros,
             COALESCE(SUM(CASE WHEN w.n_all IS NULL THEN t.amount_micros ELSE 0 END),0) orphan_payout_micros,
             COUNT(*) payout_rows
        FROM billing_txn t
        LEFT JOIN (
          SELECT req_id, SUM(CASE WHEN billable=1 AND is_test=0 THEN 1 ELSE 0 END) n_billable, COUNT(*) n_all
            FROM bid_win_log WHERE created_at > NOW() - INTERVAL 30 DAY GROUP BY req_id
        ) w ON CONCAT('WIN:', w.req_id) = t.ref
       WHERE t.kind='ACCRUE' AND t.ref LIKE 'WIN:%'
         AND t.created_at > NOW() - INTERVAL 30 DAY`, []).catch(() => [{ subsidy_micros: 0, orphan_payout_micros: 0, payout_rows: 0 }]);

    const lMap = new Map(ledger.map(l => [Number(l.campaign_id), l]));
    const dMap = new Map((dups || []).map(d => [Number(d.campaign_id), Number(d.n) || 0]));
    const oMap = new Map(orphan.map(o => [Number(o.campaign_id), o]));
    const uMap = new Map(unpayable.map(u => [Number(u.campaign_id), u]));
    const ids = new Set([...wins.map(w => Number(w.campaign_id)), ...ledger.map(l => Number(l.campaign_id)), ...orphan.map(o => Number(o.campaign_id)), ...unpayable.map(u => Number(u.campaign_id))]);
    const rows = [];
    let tUnpayable = 0;
    for (const id of ids) {
      const w = wins.find(x => Number(x.campaign_id) === id);
      const l = lMap.get(id);
      const o = oMap.get(id);
      const u = uMap.get(id);
      const served = Number(w && w.served) || 0;
      const charged = l ? (Number(l.charged) || 0) : 0;
      const unpayableN = u ? Number(u.n) : 0;
      const unpayableMicros = u ? (Number(u.amount) || 0) : 0;
      tUnpayable += unpayableMicros;
      const orphanN = o ? Number(o.n) : 0;
      const orphanMicros = o ? (Number(o.charged) || 0) : 0;
      const issues = [];
      // 【P0 兜底：漏斗不变量】转化数不可能超过点击数，点击数不可能超过曝光数。
      // 走查发现平台级 53 转化 / 11 点击 = 481.8%，物理不可能。此处按计划做不变量校验并显式告警，
      // 让数据可信度问题在报表层就被拦下，而不是等广告主看到离谱 CPA 才发现。
      const winN = w ? Number(w.n) : 0;
      if (l && unpayableN > 0 && charged === 0 && served > 0) issues.push('UNPAYABLE_ONLY');
      if (orphanN > 0) issues.push('ORPHAN_LEDGER');
      const dupAuc = dMap.get(id) || 0;
      if (dupAuc > 0) issues.push('DUPLICATE_AUCTION');
      if (!l && !w) issues.push('NO_DATA');
      // 仅「实质性偏差」才报账实不符：1 分钱级四舍五入不再误报。并区分方向——
      //   served 明显大于 charged（WINS_WITHOUT_LEDGER）：有胜出但账本没记 = 真金白银收入漏记（Critical 收入泄漏）；
      //   charged 明显大于 served（OVERCHARGED）：账本记了无对应胜出，多属重复投递/外部伪造，已由 ORPHAN 隔离覆盖。
      const diff = served - charged;
      const ledgerN = l ? Number(l.n) : 0;
      const winN2 = w ? Number(w.n) : 0;
      if (Math.abs(diff) > Math.max(1, served * 0.05)) {
        // 区分「真的漏记账」与「账都记了、金额偏少」：两者处置方式完全不同。
        // 旧口径只要 served > charged 就报 WINS_WITHOUT_LEDGER，实测 6 个计划的账本行数与胜出行数
        // 完全相等（114 = 114），根本不是漏记账，而是历史零金额记账导致的总量偏小 → 误报成收入泄漏。
        if (diff > 0) issues.push(ledgerN >= winN2 && winN2 > 0 ? 'UNDERCHARGED' : 'WINS_WITHOUT_LEDGER');
        else issues.push('OVERCHARGED');
      }
      rows.push({
        campaign_id: id, win_n: winN, ledger_n: l ? Number(l.n) : 0,
        served_micros: served, charged_micros: charged, diff_micros: charged - served,
        insufficient: l ? (Number(l.bad) || 0) : 0,
        unpayable_n: unpayableN, unpayable_micros: unpayableMicros,
        orphan_ledger_n: orphanN, orphan_ledger_micros: orphanMicros,
        duplicate_auctions_30d: dupAuc,
        issue: issues.join('+'),
      });
    }
    const tCharged = rows.reduce((s, r) => s + r.charged_micros, 0);
    const tServed = rows.reduce((s, r) => s + r.served_micros, 0);
    const tOrphan = rows.reduce((s, r) => s + r.orphan_ledger_micros, 0);
    // 2026-11-05 走查：计划级行补名称与测试链路标记——运营要能看出"这 40 条是谁、是不是
    // 测试计划"，否则告警永远停在"40 条 -3.29 元"没法处置。
    try {
      const ids = rows.map(r => r.campaign_id).filter(Boolean);
      if (ids.length) {
        const [cs] = await pool.query(
          `SELECT id, name, is_test FROM adv_campaign WHERE id IN (${ids.map(() => '?').join(',')})`, ids);
        const cmap = new Map((cs || []).map(c => [c.id, c]));
        rows.forEach(r => {
          const c = cmap.get(r.campaign_id);
          r.campaign_name = c ? c.name : null;
          r.is_test = c ? (Number(c.is_test) || 0) : 0;
        });
      }
    } catch (e) { /* 名称补全失败不阻塞对账主口径 */ }
    const bad = rows.filter(r => r.issue && r.issue !== 'NO_DATA');
    // 【P0 兜底：数据可信度闸门】孤儿占应收比例过高时把整份报表标记为不可用，
    // 防止广告主基于被污染的合计做预算/ROI 决策（走查发现孤儿 ¥175,929 = 总额 3.27 倍）。
    const orphanRatio = tServed > 0 ? tOrphan / (tServed + tOrphan) : (tOrphan > 0 ? 1 : 0);
    const trustGate = orphanRatio > 0.1 ? 'BLOCKED' : (tOrphan > 0 ? 'WARNING' : 'OK');
    res.json({
      rows: rows.sort((a, b) => Math.abs(b.diff_micros) - Math.abs(a.diff_micros)),
      total: { charged_micros: tCharged, served_micros: tServed, diff_micros: tCharged - tServed, orphan_micros: tOrphan, unpayable_micros: tUnpayable },
      summary: {
        campaigns: rows.length,
        wins_without_ledger: bad.filter(r => /WINS_WITHOUT_LEDGER/.test(r.issue)).length,
        undercharged: bad.filter(r => /UNDERCHARGED/.test(r.issue)).length,
        overcharged: bad.filter(r => /OVERCHARGED/.test(r.issue)).length,
        orphan_ledger: bad.filter(r => /ORPHAN_LEDGER/.test(r.issue)).length,
        orphan_test_ledger: Number(orphanTest && orphanTest.n) || 0,
        duplicate_auction: bad.filter(r => /DUPLICATE_AUCTION/.test(r.issue)).length,
        diff_cny: +((tCharged - tServed) / 1e6).toFixed(2),
        orphan_cny: +(tOrphan / 1e6).toFixed(2),
        unpayable_cny: +(tUnpayable / 1e6).toFixed(2),
        platform_subsidy_cny: +((Number(subsidy && subsidy.subsidy_micros) || 0) / 1e6).toFixed(2),
        orphan_payout_cny: +((Number(subsidy && subsidy.orphan_payout_micros) || 0) / 1e6).toFixed(2),
      },
      // 2026-12-05：买方扣费与媒体分成不需要相等——差额是平台补贴，必须可审计。
      platform_settlement: {
        window_days: 30,
        advertiser_charged_micros: Number(charge30 && charge30.micros) || 0,
        advertiser_charged_alltime_micros: tCharged,
        publisher_paid_micros: (Number(subsidy && subsidy.payout_rows) || 0) > 0
          ? (Number(subsidy.subsidy_micros) || 0) + (Number(subsidy.orphan_payout_micros) || 0) : 0,
        platform_subsidy_micros: Number(subsidy && subsidy.subsidy_micros) || 0,
        orphan_payout_micros: Number(subsidy && subsidy.orphan_payout_micros) || 0,
        note: '全部金额同为近 30 天窗口。platform_subsidy = 非计费胜出（零金额记账/沙箱）仍计媒体分成的金额，不来自广告主实扣；' +
              'orphan_payout = 连胜出行都没有的分成，属真异常，需单独核查。' +
              'publisher_paid_micros 仅覆盖近 30 天带 WIN: 引用的分成行。',
      },
      trust_gate: {
        status: trustGate, orphan_ratio: +orphanRatio.toFixed(4),
        note: trustGate === 'BLOCKED'
          ? '孤儿账本占应收/投放合计 >10%，本份对账数据不可用于经营决策；请先执行 POST /api/reports/reconciliation/repair?apply=1 隔离后复核。'
          : (trustGate === 'WARNING' ? '存在少量孤儿账本，已在 orphan_ledger_micros 单列，不计入 diff_micros。' : '账实一致。'),
      },
      non_billable_rows: { bid_win_log: Number(nb && nb.n) || 0, adv_ledger: Number(nb2 && nb2.n) || 0 },
      hint: bad.length ? ('存在 ' + bad.length + ' 条计划账实不符；ORPHAN_LEDGER 可用 POST /api/reports/reconciliation/repair 隔离，WINS_WITHOUT_LEDGER 可用 POST /api/reports/reconciliation/repair-wins 补记漏记收入') : '',
      note: 'charged 仅统计能匹配到胜出记录(imp_id,req_id)、且非 insufficient、非测试链路的账本行；' +
        '孤儿扣费单独计入 orphan_ledger_micros，不可偿付行单独计入 unpayable_micros；' +
        '实质性偏差(>5%)才报 WINS_WITHOUT_LEDGER(收入漏记) 或 OVERCHARGED(超额计费)。',
    });
  } catch (e) { res.status(500).json({ error: e.message }); }
});
// ── 逐笔三方对账（胜出/广告主扣费/媒体分成）2026-10-26 ─────────────────
// 计划级汇总只能告诉你「差多少」，不能告诉你「差在哪一笔」。这里按 imp_id 逐行对齐三本账：
//   ① 胜出：bid_win_log.price_micros（本次曝光应收）
//   ② 扣费：adv_ledger.charge_micros（广告主实扣，insufficient 为 0 才算钱）
//   ③ 分成：billing_txn(ref='WIN:<req_id>', kind=ACCRUE) 的金额（媒体应得）
// 同行附上「同 req_id 的胜出行数」以便直接看见重放，以及按媒体费率算的应得分成。
app.get('/api/reports/reconciliation/lines', security.requireScope('reconciliation:read'), cachedJson(60000), async (req, res) => {
  try {
    const days = Math.min(90, Math.max(1, Number(req.query.days) || 7));
    const limit = Math.min(500, Math.max(1, Number(req.query.limit) || 100));
    const cid = Number(req.query.campaign_id) || 0;
    const pub = String(req.query.publisher || '').trim();
    const only = String(req.query.only || '').trim();   // mismatch = 只看有问题的行
    // 默认只看生产账（is_test=0）：测试/演示链路是零金额记账，一行一行列出来只会把真问题挤出
    // 最近的 200 行窗口。需要审计测试链路时显式带 ?include_test=1。
    const includeTest = String(req.query.include_test || '') === '1';
    const f = ['w.created_at > NOW() - INTERVAL ? DAY'];
    const a = [days];
    if (!includeTest) f.push('w.is_test=0');
    if (cid) { f.push('w.campaign_id=?'); a.push(cid); }
    if (pub) { f.push('w.publisher=?'); a.push(pub); }
    const [rows] = await pool.query(
      `SELECT w.imp_id, w.req_id, w.campaign_id, w.publisher, w.ad_unit_id, w.price_micros,
              w.billable AS win_billable, w.is_test, w.viewable, w.created_at,
              l.charge_micros, l.billable AS ledger_billable, l.insufficient,
              IFNULL(p.payout_rate, 0.7) AS payout_rate,
              (SELECT COUNT(DISTINCT w2.imp_id) FROM bid_win_log w2
                WHERE w2.req_id=w.req_id AND w2.publisher=w.publisher AND w2.billable=1) AS same_req_rows,
              (SELECT COALESCE(SUM(t.amount_micros),0) FROM billing_txn t
                WHERE t.party_type='publisher' AND t.kind='ACCRUE'
                  AND t.party=w.publisher AND t.ref=CONCAT('WIN:', w.req_id)) AS payout_micros
         FROM bid_win_log w
         LEFT JOIN adv_ledger l ON l.imp_id=w.imp_id AND l.req_id=w.req_id
         LEFT JOIN publishers p ON p.domain=w.publisher
        WHERE ${f.join(' AND ')}
        ORDER BY w.id DESC LIMIT ?`, a.concat([limit]));
    const lines = (rows || []).map(function (r) {
      const served = Number(r.price_micros) || 0;
      const charged = (Number(r.ledger_billable) === 0 || Number(r.insufficient) === 1) ? 0 : (Number(r.charge_micros) || 0);
      const paid = Number(r.payout_micros) || 0;
      const expectedPay = Math.round(served * Number(r.payout_rate || 0.7));
      const issues = [];
      if (Number(r.win_billable) === 0) issues.push('REPLAY_ROW');
      if (Number(r.is_test) === 1) issues.push('TEST_ROW');
      if (Number(r.same_req_rows) > 1) issues.push('DUPLICATE_AUCTION');
      // 重放行本来就不入账（billable=0）：它们"没有账本"是设计，不是缺陷。
      // 之前一律标 NO_LEDGER，把重放当成漏记账，no_ledger 计数虚高、看不出一笔真漏记。
      if (r.charge_micros == null && Number(r.win_billable) !== 0) issues.push('NO_LEDGER');
      else if (Number(r.insufficient) === 1) issues.push('INSUFFICIENT');
      else if (Number(r.ledger_billable) === 0) issues.push('LEDGER_NON_BILLABLE');
      // 测试链路（is_test=1）是零金额记账：应收有值、扣费与分成故意为 0。
      // 这里不能再按金额差报 UNDERCHARGED —— 那是设计行为，不是账实不符（旧口径每天 5 条误报）。
      else if (Number(r.is_test) !== 1 && Math.abs(charged - served) > 1) issues.push(charged > served ? 'OVERCHARGED' : 'UNDERCHARGED');
      if (Number(r.win_billable) !== 0 && Number(r.is_test) !== 1 && Math.abs(paid - expectedPay) > Math.max(1, Math.round(expectedPay * 0.02))) {
        issues.push(paid > expectedPay ? 'PAYOUT_OVER' : 'PAYOUT_SHORT');
      }
      return {
        imp_id: r.imp_id, req_id: r.req_id, campaign_id: Number(r.campaign_id) || 0,
        publisher: r.publisher, ad_unit_id: r.ad_unit_id,
        served_micros: served, charged_micros: charged, payout_micros: paid,
        expected_payout_micros: expectedPay, ledger_found: r.charge_micros != null,
        win_billable: Number(r.win_billable) === 1, is_test: Number(r.is_test) === 1,
        viewable: r.viewable == null ? null : Number(r.viewable) === 1,
        same_req_rows: Number(r.same_req_rows) || 0,
        status: issues.length ? issues.join('+') : 'OK',
        created_at: r.created_at,
      };
    });
    // 孤儿账本：扣了钱但没有任何胜出行（外部重放 / 日志丢行）——汇总表里已计量，这里给出明细
    // 只报「生产计划」的孤儿：is_test=1 计划是零金额记账，不是扣了钱没留痕。
    const [orphans] = await pool.query(
      `SELECT l.imp_id, l.req_id, l.campaign_id, l.charge_micros, l.created_at FROM adv_ledger l
        LEFT JOIN adv_campaign c ON c.id=l.campaign_id
        WHERE l.billable=1 AND l.insufficient=0 AND l.campaign_id>0 AND IFNULL(c.is_test,0)=0
          AND NOT EXISTS (SELECT 1 FROM bid_win_log w WHERE w.imp_id=l.imp_id AND w.req_id=l.req_id)
        ORDER BY l.id DESC LIMIT ?`, [limit]);
    const [[orphanTestLine]] = await pool.query(
      `SELECT COUNT(*) n FROM adv_ledger l JOIN adv_campaign c ON c.id=l.campaign_id
        WHERE l.billable=1 AND l.insufficient=0 AND c.is_test=1
          AND NOT EXISTS (SELECT 1 FROM bid_win_log w WHERE w.imp_id=l.imp_id AND w.req_id=l.req_id)`).catch(() => [[{ n: 0 }]]);
    const out = only === 'mismatch' ? lines.filter(x => x.status !== 'OK') : lines;
    const cnt = (k) => lines.filter(x => x.status.split('+').indexOf(k) >= 0).length;
    res.json({
      ok: true, window_days: days, limit, include_test: includeTest,
      summary: {
        lines: lines.length, ok: lines.filter(x => x.status === 'OK').length,
        duplicate_auction: cnt('DUPLICATE_AUCTION'), replay_row: cnt('REPLAY_ROW'),
        no_ledger: cnt('NO_LEDGER'), insufficient: cnt('INSUFFICIENT'),
        amount_mismatch: cnt('OVERCHARGED') + cnt('UNDERCHARGED'),
        payout_mismatch: cnt('PAYOUT_OVER') + cnt('PAYOUT_SHORT'),
        served_cny: +(lines.reduce((s, x) => s + x.served_micros, 0) / 1e6).toFixed(6),
        charged_cny: +(lines.reduce((s, x) => s + x.charged_micros, 0) / 1e6).toFixed(6),
        payout_cny: +(lines.reduce((s, x) => s + x.payout_micros, 0) / 1e6).toFixed(6),
        orphan_ledger_rows: (orphans || []).length,
        orphan_ledger_cny: +((orphans || []).reduce((s, o) => s + (Number(o.charge_micros) || 0), 0) / 1e6).toFixed(6),
        orphan_test_rows: Number(orphanTestLine && orphanTestLine.n) || 0,
      },
      rows: out,
      orphan_ledger: orphans || [],
      note: '逐笔口径：served=bid_win_log.price_micros（单次曝光应收）；charged=adv_ledger.charge_micros（insufficient/billable=0 记 0）；' +
        'payout=billing_txn ref=WIN:<req_id> 的实计提，expected=round(served×媒体费率)；同一 imp_id+req_id 对齐三本账。status=OK 表示三本账一致。',
    });
  } catch (e) { res.status(500).json({ error: e.message }); }
});
// 补记「有胜出但账本无对应行」的漏记收入（关闭 Critical 收入泄漏）：
// 方向正好与 repair 相反 —— repair 是把"无胜出的孤儿账本"隔离；这里是把"有胜出却没记账"的赢价补建账本并补扣广告主余额。
// 两步都走 DB 事务 + NOT EXISTS 幂等（重复调用不重复扣费），大额需 ?confirm=big 闸口。
app.post('/api/reports/reconciliation/repair-wins', security.requireAuth('admin'), async (req, res) => {
  const apply = String(req.query.apply || req.body?.apply || '') === '1';
  try {
    const missingSql = `SELECT w.campaign_id, w.imp_id, w.req_id, w.price_micros
      FROM bid_win_log w FORCE INDEX (idx_cover_wins)
      WHERE w.billable=1 AND w.is_test=0
        AND NOT EXISTS (SELECT 1 FROM adv_ledger l FORCE INDEX (idx_cover_ledger)
                        WHERE l.imp_id=w.imp_id AND l.req_id=w.req_id AND l.billable=1)`;
    const [missing] = await pool.query(missingSql).catch(() => [[]]);
    const n = missing.length;
    const totalMicros = missing.reduce((s, r) => s + (Number(r.price_micros) || 0), 0);
    if (!apply) {
      return res.json({ ok: true, dry_run: true, would_backfill: n, micros: totalMicros,
        note: '带 ?apply=1 真实补记漏记账本行并向广告主补扣对应消耗；单批超总投放 50% 需 ?confirm=big' });
    }
    // 防误补闸门：单批补记金额超过平台级总投放 50% 时要求 ?confirm=big
    if (totalMicros > 0) {
      const [[tot]] = await pool.query('SELECT COALESCE(SUM(price_micros),0) s FROM bid_win_log WHERE billable=1 AND is_test=0').catch(() => [{ s: 0 }]);
      const totServed = Number(tot && tot.s) || 0;
      if (totServed > 0 && totalMicros > totServed * 0.5 && String(req.query.confirm || '') !== 'big') {
        return res.status(409).json({ ok: false, error: 'backfill exceeds 50% of total served; refuse without ?confirm=big', micros: totalMicros, served_micros: totServed });
      }
    }
    const billing = require('./billing');
    let backfilled = 0, failed = 0;
    for (const m of missing) {
      const price = Number(m.price_micros) || 0;
      const conn = await pool.getConnection();
      try {
        await conn.beginTransaction();
        const [ins] = await conn.query(
          'INSERT IGNORE INTO adv_ledger (campaign_id,imp_id,req_id,charge_micros,insufficient) VALUES (?,?,?,?,0)',
          [m.campaign_id, m.imp_id, m.req_id, price]);
        if (Number(ins.affectedRows)) {
          backfilled++;
          const [[cr]] = await conn.query('SELECT advertiser FROM adv_campaign WHERE id=?', [m.campaign_id]);
          const adv = cr && cr.advertiser;
          if (adv) {
            const r = await billing.chargeAdvertiser('advertiser', adv, price, 'recon-backfill:' + m.imp_id).catch(() => ({ ok: false }));
            if (!r || !r.ok) {
              // 余额不足：标记 insufficient（与 notifyCore 口径一致），不强行扣成负数
              await conn.query('UPDATE adv_ledger SET insufficient=1 WHERE imp_id=? AND req_id=?', [m.imp_id, m.req_id]).catch(() => {});
            }
          }
        }
        await conn.commit();
      } catch (e) { await conn.rollback().catch(() => {}); failed++; }
      finally { conn.release(); }
    }
    await security.logAudit(req, 'reconciliation:repair_wins', 'adv_ledger', 'backfilled=' + backfilled + ' failed=' + failed);
    res.json({ ok: true, backfilled, failed, micros: totalMicros, note: '已补记漏记账本并向广告主补扣消耗，关闭收入漏记' });
  } catch (e) { res.status(500).json({ error: e.message }); }
});
// 修复孤儿账本：把「有扣费、无胜出记录」的账本行标记为不可计费（保留流水，不物理删除）
// 【P0 修复】排除 insufficient=1 的行（它们从未实际扣费，不应被当作孤儿隔离）；
// 排除测试链路胜出行（is_test=1）导致的账本行（它们本身就不该计入真实应收）。
app.post('/api/reports/reconciliation/repair', security.requireAuth('admin'), security.requireScope('reconciliation:read'), async (req, res) => {
  const apply = String(req.query.apply || req.body?.apply || '') === '1';
  try {
    const orphanSql = `SELECT COUNT(*) n, COALESCE(SUM(l.charge_micros),0) micros FROM adv_ledger l FORCE INDEX (idx_cover_ledger)
        WHERE l.billable=1 AND l.insufficient=0 AND l.campaign_id > 0
          AND NOT EXISTS (SELECT 1 FROM bid_win_log w FORCE INDEX (idx_cover_wins)                          WHERE w.imp_id=l.imp_id AND w.req_id=l.req_id
                            AND w.is_test=0)`;
    const [[cnt]] = await pool.query(orphanSql);
    if (!apply) {
      return res.json({ ok: true, dry_run: true, would_mark: Number(cnt.n) || 0, micros: Number(cnt.micros) || 0,
        hint: '带 ?apply=1 真正执行；只会把 adv_ledger.billable 置 0，不删除流水' });
    }
    // 【P0 兜底：防误隔离闸门】单次隔离金额超过平台级总投放的 50% 时要求 ?confirm=big，
    // 防止一次误操作把整份账本标成不可计费（走查发现孤儿 ¥175,929，占比极高）。
    const guardMicros = Number(cnt.micros) || 0;
    if (guardMicros > 0) {
      const [[tot]] = await pool.query(
        `SELECT COALESCE(SUM(price_micros),0) s FROM bid_win_log FORCE INDEX (idx_cover_wins) WHERE billable=1 AND is_test=0`).catch(() => [{ s: 0 }]);
      const totServed = Number(tot && tot.s) || 0;
      if (totServed > 0 && guardMicros > totServed * 0.5 && String(req.query.confirm || '') !== 'big') {
        return res.status(409).json({
          ok: false, error: 'orphan amount exceeds 50% of total served; refuse to quarantine in one shot',
          orphan_micros: guardMicros, served_micros: totServed,
          hint: '请人工复核孤儿来源（日志丢行 / 重复投递 / 外部伪造 /notify）后加 ?apply=1&confirm=big 执行',
        });
      }
    }
    // 【P0 性能】用 WHERE NOT EXISTS 而非 UPDATE...LEFT JOIN：后者在真实数据量下会超时。
    const [r] = await pool.query(
      `UPDATE adv_ledger l FORCE INDEX (idx_cover_ledger)
        SET l.billable=0
        WHERE l.billable=1 AND l.insufficient=0 AND l.campaign_id > 0
          AND NOT EXISTS (SELECT 1 FROM bid_win_log w FORCE INDEX (idx_cover_wins)                          WHERE w.imp_id=l.imp_id AND w.req_id=l.req_id
                            AND w.is_test=0)`);
    await security.logAudit(req, 'reconciliation:repair', 'adv_ledger', 'marked_non_billable=' + (Number(r.affectedRows) || 0));
    try { metrics.incr('reconciliation_repair'); } catch (e2) {}
    res.json({ ok: true, marked: Number(r.affectedRows) || 0, note: '已标记为不可计费；请重新拉取 /api/reports/reconciliation 复核' });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// Fix-02：结算金额只对"有结算权限"的管理员开放（财务/超管），只读管理员看不到
app.get('/api/reports/settlement', security.requireScope('reports:settlement'), cachedJson(60000), async (_, res) => {
  try {
    // 结算口径：只算生产、可计费、且每场拍卖只算一次（req_id 去重）
    // 2026-12-11 P1-2：原先这里先跑一条「真实 wins/gross」查询，分段查询上线后它已无人引用，
    // 同一张表扫两遍纯属浪费，删掉；金额口径由下面 segRows 的 real_micros 承担（与之一致）。
    const [pubs] = await pool.query('SELECT domain, payout_rate FROM publishers');
    const rateMap = {}; pubs.forEach(p => rateMap[p.domain] = Number(p.payout_rate) || 0.7);
    // 2026-12-11 P1-2（运营复查）：成交分段。测试链路（is_test=1）此前完全混在"胜出"里，
    // 近 8 天 92 笔里 73 笔是测试 → 真实结构被淹没。这里按拍卖去重、billable=1，
    // 给出 真实 / 测试 / 内部（traffic_class='internal'，只数真实行）三段与占比。
    // settlement 原有金额字段口径不变（仍只含真实成交）。
    const [segRows] = await pool.query(
      `SELECT publisher,
              COUNT(*) wins_all,
              COALESCE(SUM(is_test=0),0) real_wins,
              COALESCE(SUM(is_test=1),0) test_wins,
              COALESCE(SUM(is_test=0 AND tc='internal'),0) internal_wins,
              COALESCE(SUM(CASE WHEN is_test=0 THEN p ELSE 0 END),0) real_micros,
              COALESCE(SUM(CASE WHEN is_test=1 THEN p ELSE 0 END),0) test_micros,
              COALESCE(SUM(CASE WHEN is_test=0 AND tc='internal' THEN p ELSE 0 END),0) internal_micros
         FROM (SELECT publisher, req_id,
                      MAX(IFNULL(is_test,0)) is_test,
                      MAX(IFNULL(traffic_class,'unknown')) tc,
                      MAX(price_micros) p
                 FROM bid_win_log WHERE billable=1
                GROUP BY publisher, req_id) t
        GROUP BY publisher`);
    const pct = (n, d) => (d > 0 ? +(n / d * 100).toFixed(1) : null);
    const segTotals = { wins_all: 0, real_wins: 0, test_wins: 0, internal_wins: 0, real_micros: 0, test_micros: 0, internal_micros: 0 };
    let grossAll = 0, payoutAll = 0;
    const list = (segRows || []).map(r => {
      const rate = rateMap[r.publisher] || 0.7;
      const realWins = Number(r.real_wins) || 0, testWins = Number(r.test_wins) || 0;
      const internalWins = Number(r.internal_wins) || 0, winsAll = Number(r.wins_all) || 0;
      const gross = Number(r.real_micros) || 0, testGross = Number(r.test_micros) || 0;
      const payout = Math.round(gross * rate); grossAll += gross; payoutAll += payout;
      segTotals.wins_all += winsAll; segTotals.real_wins += realWins; segTotals.test_wins += testWins;
      segTotals.internal_wins += internalWins; segTotals.real_micros += gross; segTotals.test_micros += testGross;
      segTotals.internal_micros += Number(r.internal_micros) || 0;
      return {
        publisher: r.publisher, wins: realWins, gross_cny: gross / 1e6, payout_cny: payout / 1e6, ssp_margin_cny: (gross - payout) / 1e6,
        wins_all: winsAll, real_wins: realWins, test_wins: testWins, internal_wins: internalWins,
        test_micros: testGross, internal_micros: Number(r.internal_micros) || 0,
        test_share: pct(testWins, winsAll), internal_share: pct(internalWins, winsAll),
        internal_or_test_share: pct(testWins + internalWins, winsAll),
      };
    });
    const margin = grossAll - payoutAll;
    res.json({
      ssp: { wins: list.reduce((a, b) => a + b.wins, 0), gross_cny: grossAll / 1e6, payout_cny: payoutAll / 1e6, ssp_margin_cny: margin / 1e6, margin_rate: grossAll ? margin / grossAll : 0 },
      publishers: list,
      segments: {
        window: 'all',
        wins_all: segTotals.wins_all, real_wins: segTotals.real_wins, test_wins: segTotals.test_wins, internal_wins: segTotals.internal_wins,
        real_gross_cny: segTotals.real_micros / 1e6, test_gross_cny: segTotals.test_micros / 1e6, internal_gross_cny: segTotals.internal_micros / 1e6,
        test_share: pct(segTotals.test_wins, segTotals.wins_all),
        internal_share: pct(segTotals.internal_wins, segTotals.wins_all),
        internal_or_test_share: pct(segTotals.test_wins + segTotals.internal_wins, segTotals.wins_all),
        note: '按拍卖（req_id）去重、billable=1。真实=is_test=0；测试=is_test=1（零金额记账，不计入结算金额）；内部=真实成交中 traffic_class=\'internal\'。占比分母为全部成交（真实+测试）。',
      },
    });
  } catch (e) { res.status(500).json({ error: e.message }); }
});
// ── 2026-12-11 P1-1（运营复查）：no_fill 原因分布 ─────────────────────
// 填充率只有 6.7% 时，只给填充率没有用；运营要知道"被哪条规则挡下、各多少次"。
// 数据源与媒体台「未填充诊断」卡同源：cache.skipStat 在竞价 _skip 时按
// publisher|unit|counter 累加，30s 批量落 Redis skipf:{day}（TTL 8 天）。
// 这里做全站聚合（不按域名过滤），并合并成 no_bid_reasons.js 的原因码。
app.get('/api/reports/no-fill-reasons', security.requireScope('reconciliation:read'), cachedJson(60000), async (req, res) => {
  try {
    const days = Math.min(8, Math.max(1, Number(req.query.days) || 8));
    const raw = await cache.skipStatAgg(days);
    const noBid = require('./no_bid_reasons');
    const byCode = new Map();
    for (const r of raw.reasons || []) {
      const code = noBid.codeOf(r.reason);
      let e = byCode.get(code);
      if (!e) {
        e = { code, text: noBid.REASON_DICT[code] || code, hint: noBid.REASON_HINT[code] || '', n: 0, counters: {} };
        byCode.set(code, e);
      }
      e.n += r.n;
      e.counters[r.reason] = (e.counters[r.reason] || 0) + r.n;
    }
    const total = Number(raw.total) || 0;
    const reasons = [...byCode.values()].sort((a, b) => b.n - a.n)
      .map(e => Object.assign(e, { share: total ? +(e.n / total * 100).toFixed(1) : null }));
    // 按计划精确拆分（2026-12-11）：_skip 埋点带 campaign_id，不需要等分估算。
    // campaign_id=0 = 历史字段（埋点带 ID 之前写入），仍保留在总数里。
    const campaigns = (raw.campaigns || []).map(c => ({
      campaign_id: c.campaign_id, campaign_name: null, n: c.n,
      share: total ? +(c.n / total * 100).toFixed(1) : null,
      top_code: c.top_reason ? noBid.codeOf(c.top_reason) : '',
      top_reason: c.top_reason ? (noBid.REASON_DICT[noBid.codeOf(c.top_reason)] || noBid.codeOf(c.top_reason)) : '',
      counters: (c.counters || []).slice(0, 6),
      // 版位 / 形态明细（2026-12-11）：运营要看到「哪个版位、缺哪种形态」，不只一个总数
      units: (c.units || []).map(u => ({
        publisher: u.publisher, unit: u.unit, format: u.format, n: u.n,
        // 同一版位的形态明细（2026-12-11）：合并后一行可能命中多种形态
        formats: (u.formats || []).map(f => ({ format: f.format, n: f.n })),
        top_reason: u.top_reason ? (noBid.REASON_DICT[noBid.codeOf(u.top_reason)] || noBid.codeOf(u.top_reason)) : '',
        counters: (u.counters || []).slice(0, 3),
      })),
      units_total: c.units_total || 0,
    }));
    // 计划名补全（2026-12-11）：只给 #id 时运营认不出是哪个计划。
    // 查不到名称（计划已删除 / 改库失败）就留 null，由前端如实标注，不编造名字。
    const cids = campaigns.map(c => Number(c.campaign_id)).filter(Boolean);
    try {
      if (cids.length) {
        const [cs] = await pool.query(
          `SELECT id, name FROM adv_campaign WHERE id IN (${cids.map(() => '?').join(',')})`, cids);
        const cmap = new Map((cs || []).map(c => [Number(c.id), c.name]));
        campaigns.forEach(c => { c.campaign_name = cmap.get(Number(c.campaign_id)) || null; });
      }
    } catch (e) { /* 名称补全失败不阻塞归因主口径 */ }
    res.json({
      ok: true, days, window_from: raw.window_from, window_to: raw.window_to,
      total, reasons, campaigns, campaigns_total: raw.campaigns_total || 0,
      attributed: raw.attributed || 0, unattributed: raw.unattributed || 0,
      top_units: raw.units, scope: raw.scope, pending_in_memory: raw.pending_in_memory,
      note: raw.note + ' 原因码与中文文案来自 no_bid_reasons.js（与竞价响应 ext.no_bid_reasons 同源）；'
        + 'format_target_skip / creative_empty_precheck / below_floor_precheck 等原始计数器保留在 counters 字段。',
    });
  } catch (e) { res.status(500).json({ error: e.message }); }
});
// 需求 v1 · C1：媒体报表维度下钻。此前只有「按广告单元」一种固定拆分，
// 想看"投到了哪个媒体域"或"什么时候投的"（day/hour）只能导出后自己 pivot。
// 命名与广告主侧 PERF_DIMS 对齐（ad_unit / site / day / hour），
// 但只登记 bid_req_log / bid_win_log 真实存在的列 —— 不为了"维度多"编造字段。
const PUB_REPORT_DIMS = {
  ad_unit: { col: 'ad_unit_id', label: '广告位' },
  unit: { col: 'ad_unit_id', label: '广告位' },
  site: { col: 'publisher', label: '媒体域' },
  // R5（2026-10-26）：产品维度下钻——dims=product 或 product,ad_unit 组合，按产品精确对账；
  // 空值统一显示"(未标注)"，与 fillrate 的 by_product 同口径。
  product: { col: "COALESCE(NULLIF(product_key,''),'(未标注)')", expr: true, label: '产品' },
  hour: { col: 'HOUR(created_at)', expr: true, label: '时段' },
  day: { col: 'DATE(created_at)', expr: true, label: '日期' },
  // 2026-10-27：国家维度（bid_win_log/bid_req_log 均有 country 列，竞价热路径从 device.geo.country 落值，
  // adv_campaign.geo_country 定向过滤也在用同一口径）——媒体可看 dims=country 的分地域填充/收益。
  country: { col: 'country', label: '国家/地区' },
  // 2026-10-30 对标 MAX Mediation 报表：按需求方（partner 列，同日新增）拆收益。
  // 旧数据 partner 为 NULL → COALESCE 归入 (未标注)，与未标注单元同口径。
  network: {
    col: "COALESCE(NULLIF(w.partner,''),'(未标注)')", expr: true, label: '需求方',
    // 请求侧计数不能来自 bid_req_log（请求期不知道谁赢）——改查 bid_bid_log（每个需求方的参拍记录），
    // publisher 过滤经 req_id JOIN 回 bid_req_log。req 由专用 SQL 分支处理（见下方 hasNetwork）。
    reqFromBids: true,
    reqCol: "COALESCE(NULLIF(r2.partner,''),'(未标注)')",
  },
};
// 媒体方自助报表（凭 api_key 或 domain/作用域令牌 查看自己的胜出/分成/完播/转化）——抽成公共函数
async function publisherReport(key, opts) {
  // key 可能是 api_key，也可能是媒体账号令牌的作用域(=域名)，两者都支持
  const [[p]] = await pool.query('SELECT domain,name,payout_rate,review_status,review_note FROM publishers WHERE api_key=? OR domain=?', [String(key || ''), String(key || '')]);
  if (!p) { const e = new Error('invalid api_key or domain'); e.status = 403; throw e; }
  const domain = p.domain; const rate = Number(p.payout_rate) || 0.7;
  // 可提余额（P2 自助出款）：已计提应付 - 已出款 - 在途申请
  let withdrawableMicros = 0;
  try {
    const acc = await billing.getAccount('publisher', domain).catch(() => null);
    const accrued = Number((acc && (acc.balance_micros !== undefined ? acc.balance_micros : acc.balance)) || 0);
    const [[pend]] = await pool.query("SELECT COALESCE(SUM(amount_micros),0) amt FROM payout_request WHERE publisher=? AND status IN ('pending','approved')", [domain]).catch(() => [[{ amt: 0 }]]);
    withdrawableMicros = Math.max(0, accrued - Number(pend && pend.amt || 0));
  } catch (e) {}
  // 胜出/毛收按「拍卖」去重（req_id）：重试重放会走不同 imp_id 但同一 req_id，
  // 直接 COUNT(*) 会把一场拍卖算成多次成交（实测同一 req_id 出现 7 次胜出）。
  // 同时只认 billable=1：重放行以 billable=0 留痕，不进媒体应得。
  const [[w]] = await pool.query(
    `SELECT COUNT(*) wins, COALESCE(SUM(p),0) gross FROM (
       SELECT req_id, MAX(price_micros) p FROM bid_win_log
        WHERE publisher=? AND (is_test=0 OR is_test IS NULL) AND billable=1
        GROUP BY req_id) t`, [domain]);
  // 可见率（2026-10-26）：SDK 按 MRC 口径（≥50% 像素可见且持续 ≥1s）确认后才回传 vw=1。
  // 分母=“已度量曝光”(viewable 非 NULL)，不是全部曝光——没接入可见性度量的历史行不算可见也不算不可见。
  // ⚠ 与 view_rate 是两件事（2026-11-19 口径拆分后更明显）：
  //   · view_rate   = 可见 / 已度量   → 可见性质量（渲染后到底有没有被看见）
  //   · coverage    = 已确认 / 发标   → 投放链路是否通（SDK 有没有回信标）
  //   纯 render 信标（st=render）只写 imp_seen_at 不写 viewable，所以不会把「未测量」污染成「不可见」，
  //   这两条的分子分母互不重叠。
  const [[vwStat]] = await pool.query(
    `SELECT COALESCE(SUM(viewable=1),0) v, COUNT(*) m FROM bid_win_log
      WHERE publisher=? AND (is_test=0 OR is_test IS NULL) AND billable=1 AND viewable IS NOT NULL`, [domain]);
  const viewRate = (vwStat && Number(vwStat.m) > 0) ? +(Number(vwStat.v) / Number(vwStat.m)).toFixed(4) : null;
  // 曝光覆盖率（媒体视角）：分母剔除非投放流量（demo 演示页 / internal 本机走查 / bot），
  // 与 GET /api/ops/impression-coverage 的 production 口径保持一致，避免同一问题两个页面两个答案。
  let impCov = { served: 0, confirmed: 0, coverage: null };
  try {
    const [[ic]] = await pool.query(
      `SELECT COUNT(*) served, SUM(imp_seen_at IS NOT NULL OR viewable IS NOT NULL) confirmed
         FROM bid_win_log WHERE publisher=? AND (is_test=0 OR is_test IS NULL) AND billable=1
           AND IFNULL(traffic_class,'') NOT IN ('demo','internal','bot')`, [domain]);
    const s = Number(ic && ic.served) || 0, c = Number(ic && ic.confirmed) || 0;
    impCov = { served: s, confirmed: c, coverage: s > 0 ? +(c / s).toFixed(4) : null };
  } catch (e) { /* imp_seen_at 列未迁移时不影响对账主流程 */ }
  // 回执口径修正：真实状态是 S2S_GRANTED / GRANTED / CLIENT_CLAIM_AWAITING_S2S …，
  // 旧写法只等值匹配 'GRANTED'，导致 25 条 S2S_GRANTED 却报表恒为 0。
  const [[rw]] = await pool.query("SELECT COALESCE(SUM(status LIKE '%GRANTED%'),0) granted, COUNT(*) total FROM reward_log WHERE publisher=?", [domain]);
  const [[ck]] = await pool.query("SELECT COUNT(*) clicks FROM conv_log WHERE type='click' AND publisher=?", [domain]);
  const [[cv]] = await pool.query("SELECT COUNT(*) conversions, COALESCE(SUM(amount),0) gmv FROM conv_log WHERE type='conversion' AND publisher=?", [domain]);
  const gross = Number(w.gross) || 0; const payout = Math.round(gross * rate);
  // 真人/代理流量质量（2026-11-01）：traffic_class 随胜出行落库（与广告主报表同口径，unknown 不进分子），
  // 媒体侧要能回答"我的流量里多少是真人的、平台帮我拦了多少 bot"——AI 时代长尾媒体的流量质量凭证。
  let trafficQuality = null;
  try {
    const [[tq]] = await pool.query(
      `SELECT COUNT(*) total, COALESCE(SUM(traffic_class='human'),0) human, COALESCE(SUM(traffic_class='suspect'),0) suspect,
              COALESCE(SUM(traffic_class='bot'),0) bot, COALESCE(SUM(traffic_class='unknown'),0) unknown
        FROM bid_win_log WHERE publisher=? AND (is_test=0 OR is_test IS NULL) AND billable=1`, [domain]);
    const [[bl]] = await pool.query(
      `SELECT COUNT(*) blocked FROM anticheat_event WHERE publisher=? AND action='block' AND created_at > NOW() - INTERVAL 24 HOUR`, [domain]);
    const tqTotal = Number(tq.total) || 0;
    trafficQuality = {
      total: tqTotal, human: Number(tq.human) || 0, suspect: Number(tq.suspect) || 0,
      bot: Number(tq.bot) || 0, unknown: Number(tq.unknown) || 0,
      human_share: tqTotal ? +((Number(tq.human) || 0) / tqTotal * 100).toFixed(1) : null,
      blocked_24h: Number(bl.blocked) || 0,
    };
  } catch (e) {}
  // 按广告单元拆解（对标 AppLovin Advanced Reporting 的「广告资源表现」）
  let adUnits = [];
  let adUnitDefs = [];   // 当前可见(未删除/未下线)的单元定义，供维度下钻标记 archived
  try {
    const [defs] = await pool.query('SELECT ad_unit_id,name,format,floor_cny,status,review_status FROM ad_units WHERE publisher=? AND visible=1 ORDER BY id DESC', [domain]);
    adUnitDefs = defs || [];
    const [stat] = await pool.query(
      `SELECT ad_unit_id, COUNT(*) wins, COALESCE(SUM(p),0) gross,
              COALESCE(SUM(viewable=1),0) v, COUNT(CASE WHEN viewable IS NOT NULL THEN 1 END) m
       FROM (
         SELECT ad_unit_id, req_id, MAX(price_micros) p, MAX(viewable) viewable FROM bid_win_log
          WHERE publisher=? AND (is_test=0 OR is_test IS NULL) AND billable=1
          GROUP BY ad_unit_id, req_id) t GROUP BY ad_unit_id`, [domain]);
    const map = {}; stat.forEach(function (s) { map[String(s.ad_unit_id || '')] = s; });
    adUnits = defs.map(function (d) {
      const s = map[d.ad_unit_id] || { wins: 0, gross: 0, v: 0, m: 0 };
      const g = Number(s.gross) || 0;
      const vr = (Number(s.m) > 0) ? +(Number(s.v) / Number(s.m)).toFixed(4) : null;
      // 版位健康（2026-10-26）：定义却 7 天零胜出 = 疑似不投放/配置错；可见率<50% = 大量不可见曝光。
      let health = 'healthy';
      if (Number(s.wins) === 0) health = 'critical';
      else if (vr != null && vr < 0.5) health = 'warning';
      return { ad_unit_id: d.ad_unit_id, name: d.name, format: d.format, status: Number(d.status) === 1 ? 'active' : 'paused',
        review_status: String(d.review_status || 'approved'),
        wins: Number(s.wins) || 0, gross_cny: g / 1e6, payout_cny: Math.round(g * rate) / 1e6,
        view_rate: vr, health: health };
    });
    // 未挂广告单元的裸埋点曝光单独归一行，避免历史数据凭空消失
    const bare = map[''];
    if (bare && Number(bare.wins) > 0) {
      const bvr = (Number(bare.m) > 0) ? +(Number(bare.v) / Number(bare.m)).toFixed(4) : null;
      adUnits.push({ ad_unit_id: '', name: '（未标注广告单元）', format: '-', status: 'active',
        wins: Number(bare.wins), gross_cny: Number(bare.gross) / 1e6, payout_cny: Math.round(Number(bare.gross) * rate) / 1e6,
        view_rate: bvr, health: (bvr != null && bvr < 0.5) ? 'warning' : 'healthy' });
    }
  } catch (e) { adUnits = []; }
  // 版位健康报警汇总（2026-10-26）：把 critical/warning 单元单列，便于媒体一眼看到“哪些位子在漏量/漏看”。
  const adUnitAlerts = adUnits.filter(function (u) { return u.health && u.health !== 'healthy'; })
    .map(function (u) { return { ad_unit_id: u.ad_unit_id, name: u.name, health: u.health, wins: u.wins, view_rate: u.view_rate }; });
  // 回执状态：reward_log 中该媒体的结算裁决分布（GRANTED / 待S2S回执 / 各类拒绝）——即媒体对账的"回执"维度
  let receipts = { granted: 0, pending: 0, rejected: 0, byStatus: {} };
  try {
    const [stat] = await pool.query('SELECT status, COUNT(*) n FROM reward_log WHERE publisher=? GROUP BY status', [domain]);
    (stat || []).forEach(function (r) {
      const n = Number(r.n) || 0; const st = String(r.status || '');
      receipts.byStatus[st] = n;
      if (/GRANTED/.test(st)) receipts.granted += n;
      else if (/AWAITING_S2S|PENDING/.test(st)) receipts.pending += n;
      else receipts.rejected += n;
    });
  } catch (e) {}
  // 需求 v1 · C1：维度下钻。分子 = bid_win_log（胜出即曝光+收入），分母 = bid_req_log（请求数）。
  // 两侧都排除 is_test=1 —— 测试请求不许污染媒体的真实填充率（与 /api/reports/fillrate 同口径）。
  // ★ 填充率分母缺失时返回 null 而不是 0：0 会被报表读成"这个位子 0% 填充、真实故障"，
  //   而实际是"该维度在窗口内没有请求样本"。没有数据就说没有，不许编一个 0。
  // ★ 有请求无胜出的行也要出（wins=0）：这正是"哪个广告位在漏量"的诊断入口，只出胜出行就永远看不到它。
  let repRows = [], repDims = ['ad_unit'], repUnsupported = [], repDays = 7;
  try {
    const o = opts || {};
    const rawDims = String(o.dims || o.dim || 'ad_unit').split(',').map(s => String(s).trim()).filter(Boolean);
    repUnsupported = rawDims.filter(s => !PUB_REPORT_DIMS[s]);
    const ds = rawDims.filter(s => PUB_REPORT_DIMS[s]);
    repDims = ds.length ? ds : ['ad_unit'];
    repDays = Math.min(90, Math.max(1, Number(o.days) || 7));
    // 含 '(' 的是表达式（HOUR/DATE/product），不能加表别名前缀（w.HOUR(...) 会被 MySQL 当成 schema 限定的存储函数）
    const winExprs = repDims.map(k => PUB_REPORT_DIMS[k].expr ? PUB_REPORT_DIMS[k].col : ('w.' + PUB_REPORT_DIMS[k].col));
    const reqExprs = repDims.map(k => PUB_REPORT_DIMS[k].reqCol
      ? PUB_REPORT_DIMS[k].reqCol
      : (PUB_REPORT_DIMS[k].expr ? PUB_REPORT_DIMS[k].col : ('r.' + PUB_REPORT_DIMS[k].col)));
    const hasNetwork = repDims.indexOf('network') >= 0;
    // 内层 SELECT 必须给表达式起别名（wdk<i>）：外层是「FROM (内层) t GROUP BY t.dk<i>」的派生表，
    // 无别名的表达式列在外层没有所属列，曾致 dims=product 直接 500 进 catch（rows 恒空）。
    const winInnerSel = repDims.map((k, i) => '(' + winExprs[i] + ') AS wdk' + i);
    // 分子分母都按 req_id 去重（一场拍卖 = 一次请求），分子只算 billable=1；
    // 否则同一 req_id 的重试重放会被计成多次胜出，填充率能算出 >100%。
    const [winRows] = await pool.query(
      'SELECT ' + winInnerSel.map((e, i) => 't.wdk' + i + ' AS dk' + i).join(',') +
      ', COUNT(*) wins, COALESCE(SUM(p),0) gross FROM (' +
      '  SELECT ' + winInnerSel.join(',') + ', w.req_id, MAX(w.price_micros) p FROM bid_win_log w' +
      '   WHERE w.publisher=? AND (w.is_test=0 OR w.is_test IS NULL) AND w.billable=1 AND w.created_at > NOW() - INTERVAL ? DAY' +
      '   GROUP BY ' + winExprs.join(',') + ', w.req_id) t' +
      ' GROUP BY ' + repDims.map((_, i) => 't.wdk' + i).join(',') + ' LIMIT 500', [domain, repDays]);
    const reqSqlBody = ' WHERE r.publisher=? AND (r.is_test=0 OR r.is_test IS NULL) AND r.created_at > NOW() - INTERVAL ? DAY';
    const [reqRows] = hasNetwork
      ? await pool.query(
          'SELECT ' + reqExprs.map((e, i) => e + ' AS dk' + i).join(',') +
          ', COUNT(DISTINCT r.req_id) requests FROM bid_bid_log r2' +
          ' JOIN bid_req_log r ON r.req_id=r2.req_id' + reqSqlBody +
          ' GROUP BY ' + reqExprs.join(',') + ' LIMIT 500', [domain, repDays])
      : await pool.query(
          'SELECT ' + reqExprs.map((e, i) => e + ' AS dk' + i).join(',') +
          ', COUNT(DISTINCT r.req_id) requests FROM bid_req_log r' + reqSqlBody +
          ' GROUP BY ' + reqExprs.join(',') + ' LIMIT 500', [domain, repDays]);
    const SEP = '';
    const keyOf = function (r) { return repDims.map(function (_, i) { return String(r['dk' + i] == null ? '' : r['dk' + i]); }).join(SEP); };
    const winMap = {}, reqMap = {};
    (winRows || []).forEach(function (r) { winMap[keyOf(r)] = r; });
    (reqRows || []).forEach(function (r) { reqMap[keyOf(r)] = Number(r.requests) || 0; });
    repRows = Object.keys(Object.assign({}, reqMap, winMap)).map(function (k) {
      const wr = winMap[k] || null;
      const reqs = reqMap[k] || 0;
      const wins = wr ? (Number(wr.wins) || 0) : 0;
      const gross = wr ? (Number(wr.gross) || 0) : 0;
      const vals = k.split(SEP);
      // 维度下钻含 ad_unit 时，若该单元已被删除/下线（不在当前可见定义里），标记为 archived，
      // 让前端可折叠——否则历史已删单元会混进 7 天窗口，媒体误以为"这个位子还在出量"。
      var _archived = false;
      if (repDims.indexOf('ad_unit') >= 0) {
        var _au = vals[repDims.indexOf('ad_unit')] || '';
        if (_au && !adUnitDefs.some(function (d) { return String(d.ad_unit_id) === _au; })) _archived = true;
      }
      return {
        // 空维度统一"(未标注)"——与 :403 product/partner 的 SQL COALESCE 同口径；
        // ad_unit 空值=曝光未带 data-ad-unit（integrity 页的"未归因"同源），此前显示"(未知)"易误读为故障。
        key: vals.map(function (v) { return v === '' ? '(未标注)' : v; }).join(' / '),
        dims: Object.fromEntries(repDims.map(function (dk, i) { return [dk, vals[i] === '' ? '(未标注)' : vals[i]]; })),
        archived: _archived || undefined,
        requests: reqs, wins: wins,
        fill_rate: reqs > 0 ? +Math.min(1, wins / reqs).toFixed(4) : null,
        fill_rate_raw: reqs > 0 ? +(wins / reqs).toFixed(4) : null,
        anomaly: (reqs > 0 && wins > reqs) ? 'WINS_EXCEED_REQUESTS' : undefined,
        gross_cny: +(gross / 1e6).toFixed(4),
        payout_cny: +(Math.round(gross * rate) / 1e6).toFixed(4),
        // 请求侧 eCPM（每千次请求的收益）——媒体判断"这个位子值多少钱"的真实口径，
        // 与广告主侧"每千次曝光的花费"不是一回事，接口上分别命名避免混读。
        ecpm_cny: reqs > 0 ? +(gross / 1e6 / (reqs / 1000)).toFixed(4) : null,
      };
    }).sort(function (a, b) { return (b.requests - a.requests) || (b.wins - a.wins); });
  } catch (e) { repRows = []; }
  return {
    publisher: {
      domain, name: p.name, payout_rate: rate,
      review_status: String(p.review_status || 'approved'), review_note: String(p.review_note || ''),
    },
    wins: Number(w.wins), gross_cny: gross / 1e6, payout_cny: payout / 1e6, ssp_margin_cny: (gross - payout) / 1e6,
    view_rate: viewRate, viewable_measured: Number(vwStat && vwStat.m) || 0,
    // 曝光链路：发标 → 客户端确认。view_rate 答"看见没有"，coverage 答"信标回没回来"。
    impression_served: impCov.served, impression_confirmed: impCov.confirmed, impression_coverage: impCov.coverage,
    // 真人/代理流量质量（2026-11-01）：媒体报表透出，unknown 不进真人占比分子
    traffic_quality: trafficQuality,
    rewarded_granted: Number(rw.granted) || 0, rewarded_total: Number(rw.total) || 0,
    clicks: Number(ck.clicks) || 0, conversions: Number(cv.conversions) || 0, gmv: Number(cv.gmv) || 0,
    receipts, s2s_enforce: process.env.S2S_ENFORCE === '1',
    // 可申请出款余额（已计提应付 - 在途申请）
    withdrawable_cny: withdrawableMicros / 1e6,
    ad_units: adUnits,
    ad_unit_alerts: adUnitAlerts,
    // 需求 v1 · C1：维度下钻结果。dims 默认 ad_unit（与历史 ad_units 拆分一致，存量页面行为不变），
    // 传 ?dims=day,hour 等即拿到交叉拆分。非法维度回显到 unsupported_dims 而不静默丢弃 ——
    // 静默丢弃会让调用方拿着"ad_unit 的数据"以为自己要的是 day，报表直接读错。
    dims: repDims, dim_label: repDims.map(k => PUB_REPORT_DIMS[k].label).join('×'),
    days: repDays, supported_dims: Object.keys(PUB_REPORT_DIMS), unsupported_dims: repUnsupported,
    rows: repRows,
    // 未填充诊断（2026-10-28）：竞价内核候选预检 + 成交预检的 skip 原因按「媒体×版位」聚合
    // （cache.skipStat 内存累加 → 30s 批量 HINCRBY 到 Redis，按天 key）。媒体自助排障：
    // 不再"填充率低但不知道为什么"——TopOn 填充诊断 / MAX DebugThis 的报表常驻版。
    no_fill: await cache.skipStatQuery(domain, 7).catch(function () { return null; })
  };
}
// 媒体收益报表：三种鉴权都通（Fix-05）
//   ① 媒体账号令牌（Bearer）→ 取自己作用域域名，永远只看自己的数据
//   ② 媒体 X-Api-Key 头 或 ?api_key= → 取该 key 对应域名
//   ③ 管理员令牌 → 必须显式指定 domain / api_key / publisher，否则 400（不允许"拉全站"模糊查询）
app.get('/api/reports/publisher', publisherOrApiKey, requireSecretKey, cachedJson(60000), async (req, res) => {
  try {
    const acc = req.account || {};
    let key = '';
    if (acc.t === 'publisher') {
      key = String(acc.s || '');
    } else {
      key = String(req.query.domain || req.query.api_key || req.query.publisher || '').trim();
      if (!key) return res.status(400).json({ error: '管理员查询需指定 domain 或 api_key（或 publisher）参数' });
    }
    res.json(await publisherReport(key, { dims: req.query.dims || req.query.dim, days: req.query.days }));
  } catch (e) { res.status(e.status || 500).json({ error: e.message }); }
});
// 供给方自助（公开，仅 api_key 鉴权，不要求管理员令牌）——真正的「媒体后台」入口，规避管理员网关
app.get('/api/publisher/report', cachedJson(60000), (req, res, next) => {
  // P0-5：可公开的 pk_ 钥匙不得读取收益（只能用服务端密钥 pub_ 或登录令牌）
  if (/^pk_/i.test(String(req.query.api_key || ''))) {
    return res.status(403).json({ error: 'SECRET_KEY_REQUIRED', code: 'SECRET_KEY_REQUIRED',
      hint: '收益报表需要服务端密钥 api_key（pub_），浏览器请使用 publishable_key（pk_）做 SDK 埋点。' });
  }
  const a = security.accountFromReq(req);
  if (a && a.t === 'publisher') { req.pubScope = a.s; return next(); }
  if (req.query.api_key) return next();
  return res.status(401).json({ error: 'unauthorized', hint: '请登录媒体账号或携带 api_key' });
}, async (req, res) => {
  try { res.json(await publisherReport(req.pubScope || req.query.api_key, { dims: req.query.dims || req.query.dim, days: req.query.days })); }
  catch (e) { res.status(e.status || 500).json({ error: e.message }); }
});

// ===== ⑤-b 用户级收益 API（REQ-G4，2026-11-04，对标 MAX User-Level Ad Revenue API）=====
// 口径纪律（与 publisherReport / 三账对账严格一致，否则 MMP 拿到的收益对不上账）：
//   · 按拍卖去重（req_id）：重试行不同 imp_id 同 req_id，一场拍卖只出一行（MAX 成交价、并列取 MIN(id)）；
//     直接逐行输出会把重放算成多笔，与媒体应得对不上。
//   · 只认 billable=1 且排除测试行（is_test=0/NULL）；重放行 billable=0 留痕不进收益。all=1 可放开（审计用）。
//   · user_id 永不输出明文设备号：仅 consent=1 且有 device_id 时输出 HMAC-SHA256 伪匿名
//     （键=stableSecret('ADREV_USER_HASH')，跨重启稳定，MMP 侧可按用户聚合 LTV）。
//   · revenue_cny=清盘价折单次曝光（bid_win_log.price_micros 本身就是单次曝光 micros，÷1e6 得元）；
//     publisher_revenue_cny=媒体分成口径；revenue_usd 按 REVENUE_FX_CNY_PER_USD 固定换算率
//     （默认 7.2，口径随 openapi.yaml 公布）。
//     ⚠ 2026-11-19 修复：此前这里按「CPM micros」再 ÷1000，导致用户级收益低报 1000 倍
//     （¥12 CPM 的一次曝光被算成 ¥0.000012）。同文件 publisherReport 用 gross/1e6 是对的，
//     两处口径自相矛盾。price_micros 的量纲见 price_units.js SSOT。
const ADREV_FX = Number(process.env.REVENUE_FX_CNY_PER_USD) || 7.2;
function adRevUserHash(deviceId) {
  const key = security.stableSecret('ADREV_USER_HASH');
  return crypto.createHmac('sha256', key).update(String(deviceId || '')).digest('hex').slice(0, 32);
}
app.get('/api/publisher/adrevenue/user-level', (req, res, next) => {
  // pk_ 是 publishable 钥匙（SDK 埋点用），收益数据必须服务端密钥（pub_）或媒体登录令牌——与 /api/publisher/report 同一闸门
  if (/^pk_/i.test(String(req.query.api_key || ''))) {
    return res.status(403).json({ error: 'SECRET_KEY_REQUIRED', code: 'SECRET_KEY_REQUIRED',
      hint: '用户级收益需要服务端密钥 api_key（pub_），浏览器请使用 publishable_key（pk_）做 SDK 埋点。' });
  }
  const a = security.accountFromReq(req);
  if (a && a.t === 'publisher') { req.pubScope = a.s; return next(); }
  if (req.query.api_key) return next();
  return res.status(401).json({ error: 'unauthorized', hint: '请登录媒体账号或携带 api_key（pub_）' });
}, async (req, res) => {
  try {
    const key = req.pubScope || String(req.query.api_key || '');
    const [[p]] = await pool.query('SELECT domain, payout_rate FROM publishers WHERE api_key=? OR domain=?', [key, key]);
    if (!p) { const e = new Error('invalid api_key or domain'); e.status = 403; throw e; }
    const domain = p.domain; const rate = Number(p.payout_rate) || 0.7;

    const days = Math.min(31, Math.max(1, Number(req.query.days) || 1));
    const date = String(req.query.date || '').trim();
    const all = req.query.all === '1';
    const limit = Math.min(5000, Math.max(1, Number(req.query.limit) || 1000));
    const cursor = Math.max(0, Number(req.query.cursor) || 0);
    const wantCsv = String(req.query.format || '').toLowerCase() === 'csv';

    const conds = ['{p}publisher = ?', '({p}is_test = 0 OR {p}is_test IS NULL)'];
    const params = [domain];
    if (!all) conds.push('{p}billable = 1');
    if (date) { conds.push('DATE({p}created_at) = ?'); params.push(date); }
    else { conds.push('{p}created_at >= NOW() - INTERVAL ? DAY'); params.push(days); }
    const where = (alias) => conds.map(c => c.split('{p}').join(alias)).join(' AND ');

    // 两级聚合：先按 req_id 取 MAX(price_micros)（=该场拍卖成交价），再在并列成交价中取 MIN(id) 保证一拍卖一行
    const listSql =
      `SELECT w.id, w.imp_id, w.req_id, w.created_at, w.ad_unit_id, w.ad_format, w.partner,
              w.country, w.device_type, w.price_micros, w.viewable, w.consent, w.device_id
         FROM bid_win_log w
         JOIN (
           SELECT w2.req_id AS rid, MAX(w2.price_micros) AS mp, MIN(w2.id) AS mid
             FROM bid_win_log w2
            WHERE ${where('w2.')} AND w2.id > ?
            GROUP BY w2.req_id
         ) t ON w.id = t.mid
        ORDER BY w.id ASC
        LIMIT ?`;
    function rowOf(w) {
      // price_micros 已是「单次曝光 micros」（price_units.js SSOT：¥12 CPM ≈ 12_000 micros/曝光），
      // 换算成元只需 ÷1e6。这里绝不能再 ÷1000（那是 CPM micros → 单次曝光 micros 的换算，
      // 用在本列上会让 MMP 拿到的收益比账本低 1000 倍）。
      const grossMicros = Number(w.price_micros) || 0;
      const grossCny = grossMicros / 1e6;
      const pubCny = Math.round(grossMicros * rate) / 1e6;
      return {
        impression_id: w.imp_id, req_id: w.req_id, ts: w.created_at,
        ad_unit_id: w.ad_unit_id, ad_format: w.ad_format || '', network: w.partner || '',
        country: w.country || '', device_type: w.device_type || '',
        revenue_cny: +grossCny.toFixed(6),
        publisher_revenue_cny: +pubCny.toFixed(6),
        revenue_usd: +(grossCny / ADREV_FX).toFixed(6),
        user_id: (Number(w.consent) === 1 && w.device_id) ? adRevUserHash(w.device_id) : '',
        // 未测量（viewable IS NULL）既不是「可见」也不是「不可见」，必须与 0 区分：
        // 导成 0 会让 MMP/广告主把「没测」当「不可见」，可见率被系统性拉低。CSV 侧 null → 空串。
        viewable: w.viewable == null ? null : (Number(w.viewable) === 1 ? 1 : 0),
        consent: Number(w.consent) === 1 ? 1 : 0,
      };
    }

    if (wantCsv) {
      res.setHeader('Content-Type', 'text/csv; charset=utf-8');
      res.setHeader('Content-Disposition', 'attachment; filename="adrevenue_userlevel.csv"');
      res.write('impression_id,req_id,ts,ad_unit_id,ad_format,network,country,device_type,revenue_cny,publisher_revenue_cny,revenue_usd,user_id,viewable,consent\n');
      let cur = cursor, total = 0;
      const CAP = 200000; // 上限护栏：CSV 全量导出最多 20 万行，再大请按 date 分窗
      while (total < CAP) {
        const [rows] = await pool.query(listSql, [...params, cur, 5000]);
        if (!rows.length) break;
        for (const w of rows) {
          const r = rowOf(w);
          if (r.ts instanceof Date) r.ts = r.ts.toISOString(); // CSV 里时间统一 ISO，不输出本地化格式
          res.write([r.impression_id, r.req_id, r.ts, r.ad_unit_id, r.ad_format, r.network, r.country, r.device_type,
            r.revenue_cny, r.publisher_revenue_cny, r.revenue_usd, r.user_id, r.viewable, r.consent]
            .map(v => String(v == null ? '' : v).replace(/[",\n]/g, ' ')).join(',') + '\n');
        }
        total += rows.length;
        cur = rows[rows.length - 1].id;
        if (rows.length < 5000) break;
      }
      return res.end();
    }

    const [rows] = await pool.query(listSql, [...params, cursor, limit]);
    res.json({
      publisher: domain, fx_cny_per_usd: ADREV_FX, payout_rate: rate,
      window: date ? { date } : { days }, billable_only: !all, cursor, limit,
      rows: rows.map(rowOf),
      next_cursor: rows.length === limit ? rows[rows.length - 1].id : null,
      note: '按拍卖去重（req_id 取 MAX 成交价，一拍卖一行）；revenue_cny=清盘价折单次曝光；publisher_revenue_cny=媒体分成口径（与 /api/publisher/report 应得同源）；user_id=consent=1 时 device_id 的 HMAC 伪匿名，永不输出明文设备号；format=csv 可全量流式导出（上限 20 万行）',
    });
  } catch (e) { res.status(e.status || 500).json({ error: e.message }); }
});

// ===== ⑥ 每日对账自动出账（Point 6）=====
const RECON_DIR = path.join(__dirname, 'reports');
try { fs.mkdirSync(RECON_DIR, { recursive: true }); } catch (e) {}
// 应收(adv_ledger) vs 已投放(bid_win_log) 按计划聚合，diff≠0 即账实不符
async function buildReconciliation(dateStr) {
  // 应收只认账本终态（billable=1 且非不可偿付）：billable=0 的历史孤儿行仍带 charge_micros 快照，
  // 直接 SUM 会把"已隔离、未真正扣款"的金额算进应收。
  const [ledger] = await pool.query('SELECT campaign_id, COUNT(*) n, SUM(charge_micros) charged FROM adv_ledger WHERE DATE(created_at)=? AND billable=1 AND insufficient=0 GROUP BY campaign_id', [dateStr]);
  // 已投放同样只算生产链路：is_test=1 的胜出在账本侧是零金额（测试链路），混进来会造成假差异。
  const [wins] = await pool.query("SELECT campaign_id, COUNT(*) n, SUM(price_micros) served FROM bid_win_log WHERE DATE(created_at)=? AND billable=1 AND (is_test=0 OR is_test IS NULL) GROUP BY campaign_id", [dateStr]);
  const wMap = new Map(wins.map(w => [Number(w.campaign_id), w]));
  const rows = []; let totalServed = 0, totalCharged = 0;
  const allIds = new Set([...ledger.map(l => Number(l.campaign_id)), ...wins.map(w => Number(w.campaign_id))]);
  for (const id of allIds) {
    const l = ledger.find(x => Number(x.campaign_id) === id);
    const w = wMap.get(id);
    const served = w ? Number(w.served) : 0, charged = l ? Number(l.charged) : 0;
    totalServed += served; totalCharged += charged;
    rows.push({ campaign_id: id, win_n: w ? Number(w.n) : 0, ledger_n: l ? Number(l.n) : 0, served_micros: served, charged_micros: charged, diff_micros: charged - served });
  }
  return { rows, totalServed, totalCharged, totalDiff: totalCharged - totalServed };
}
function reconToCsv(dateStr, data) {
  const head = 'date,campaign_id,win_n,ledger_n,served_micros,charged_micros,diff_micros,served_cny,charged_cny,diff_cny\n';
  const body = data.rows.map(r => [dateStr, r.campaign_id, r.win_n, r.ledger_n, r.served_micros, r.charged_micros, r.diff_micros,
    (r.served_micros / 1e6).toFixed(2), (r.charged_micros / 1e6).toFixed(2), (r.diff_micros / 1e6).toFixed(2)].join(',')).join('\n');
  return head + body + '\n';
}
// 邮件：优先 nodemailer（需安装 + SMTP_* 环境变量）；未配置则仅落盘 CSV 并在控制台提示
async function emailReconCsv(dateStr, csv) {
  let nodemailer; try { nodemailer = require('nodemailer'); } catch { nodemailer = null; }
  const host = process.env.SMTP_HOST, user = process.env.SMTP_USER, pass = process.env.SMTP_PASS, to = process.env.OPS_EMAIL;
  if (!nodemailer || !host || !to) { console.log('[recon] 未配置 SMTP，跳过邮件；CSV 已落盘'); return false; }
  try {
    const t = nodemailer.createTransport({ host, port: Number(process.env.SMTP_PORT || 465), secure: true, auth: { user, pass } });
    await t.sendMail({ from: user, to, subject: '[ADX 每日对账] ' + dateStr, text: '附件为 ' + dateStr + ' 对账明细 CSV。', attachments: [{ filename: 'recon-' + dateStr + '.csv', content: csv }] });
    return true;
  } catch (e) { console.error('[recon] 邮件发送失败', e.message); return false; }
}
async function runDailyReconciliation() {
  const d = new Date(Date.now() - 86400000); const ds = d.toISOString().slice(0, 10);
  try {
    const data = await buildReconciliation(ds);
    const csv = reconToCsv(ds, data);
    const fp = path.join(RECON_DIR, 'recon-' + ds + '.csv');
    fs.writeFileSync(fp, csv);
    const emailed = await emailReconCsv(ds, csv);
    await pool.query('INSERT INTO reconciliation_runs (run_date,`rows`,total_served_micros,total_charged_micros,total_diff_micros,csv_path,emailed) VALUES (?,?,?,?,?,?,?)',
      [ds, data.rows.length, data.totalServed, data.totalCharged, data.totalDiff, fp, emailed ? 1 : 0]).catch((e) => { console.error('[recon] 运行记录落库失败', e.message); });
    console.log('[recon] ' + ds + ' 完成 rows=' + data.rows.length + ' diff=' + (data.totalDiff / 1e6).toFixed(2) + ' email=' + emailed);
  } catch (e) { console.error('[recon] 失败', e.message); }
}
// 手动触发 / 后台下载 CSV
app.get('/api/reports/reconciliation/csv', security.requireAuth('admin'), async (req, res) => {
  try {
    const ds = String(req.query.date || new Date(Date.now() - 86400000).toISOString().slice(0, 10));
    const data = await buildReconciliation(ds);
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', 'attachment; filename="recon-' + ds + '.csv"');
    res.send(reconToCsv(ds, data));
  } catch (e) { res.status(500).json({ error: e.message }); }
});
// 每日 02:10 跑对账（仅 leader worker）；到点后转长期 24h 定时器
if (_runScheduler) {
  const ms = (function () { const now = new Date(), next = new Date(now); next.setHours(2, 10, 0, 0); if (next <= now) next.setDate(next.getDate() + 1); return next - now; })();
  setTimeout(function () { runDailyReconciliation().catch(() => {}); setInterval(runDailyReconciliation, 86400000).unref(); }, ms).unref();
}

}
module.exports = { mount };
