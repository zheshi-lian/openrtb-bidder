/* routes_floor_advisor.js —— 底价自动优化建议器（REQ-G1，2026-11-04，对标 MAX Auto-CPM）
 * ---------------------------------------------------------------------------
 * 挂载方式（server.js，一行）：
 *   require('./routes_floor_advisor').mount({ app, pool, security, metrics, _runScheduler });
 *
 * 定位（与 MAX Auto-CPM 的刻意差异）：
 *   · 只建议不自动改 —— 小样本下全自动调 floor 会震荡；运营在 waterfall 台面一键采纳。
 *   · 只升不降 —— bid_win_log 只含胜出价（低于底价的出价进不了拍卖，数据天然截断），
 *     降底价建议在当前数据面下无证据支撑；等 bid_bid_log 败者价积累后可开放降档。
 *   · 每条建议带证据（win_n / P25 / P50 / P90 / 现底价），>±50% 变动采纳需二次确认。
 *   · 采纳路径：有 waterfall_rules 行 → 同步更新匹配行 floor_cny；无规则行 → 回写 ad_units.floor_cny。
 * 调度：每周一 03:30 全量重算（仅 leader worker）；POST /refresh 可手动触发。
 */
'use strict';
const metrics = require('./metrics');
const priceUnits = require('./price_units');

function mount(c) {
  const app = c.app, pool = c.pool, security = c.security, _runScheduler = c._runScheduler;
  if (!app || !pool || !security) throw new Error('[routes_floor_advisor] missing ctx: app/pool/security');

  const MIN_WIN_N = 30;        // 样本门槛：低于此不出建议（诚实"不建议"状态）
  const WIN_DAYS = 14;         // 观测窗口
  const MIN_LIFT = 1.10;       // 建议至少比现底价高 10%，否则不值得动
  const MAX_LIFT = 2.0;        // 建议封顶现底价 2 倍（防野值）
  const CONFIRM_OVER = 1.5;    // 建议超现底价 50% → 采纳需 confirm=true（二次确认）
  const MIN_CPM = 1;           // P25 < 1 元 CPM 的位噪声太大，不建

  async function ensureTables() {
    await pool.query(`CREATE TABLE IF NOT EXISTS floor_suggestion (
      id INT AUTO_INCREMENT PRIMARY KEY, round_date DATE NOT NULL,
      scope VARCHAR(128) DEFAULT '*', ad_unit_id VARCHAR(64) NOT NULL, country VARCHAR(8) NOT NULL,
      current_floor DECIMAL(10,2) DEFAULT 0, suggested_floor DECIMAL(10,2) DEFAULT 0,
      win_n INT DEFAULT 0, p25 DECIMAL(10,4) DEFAULT 0, p50 DECIMAL(10,4) DEFAULT 0, p90 DECIMAL(10,4) DEFAULT 0,
      status VARCHAR(16) DEFAULT 'pending', evidence TEXT,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP, adopted_at TIMESTAMP NULL,
      UNIQUE KEY uk_round (round_date, ad_unit_id, country))`).catch(() => {});
    // 老库补齐：ad_unit_id 全链是字符串（au_*），首版误建 INT 的就地修正
    await pool.query('ALTER TABLE floor_suggestion MODIFY COLUMN ad_unit_id VARCHAR(64) NOT NULL').catch(() => {});
  }

  function pct(sorted, q) { // sorted 升序数组
    if (!sorted.length) return 0;
    const idx = Math.min(sorted.length - 1, Math.max(0, Math.floor(q * sorted.length)));
    return sorted[idx];
  }

  // ── 计算：按 (ad_unit_id, country) 聚合近 14 天胜出 CPM（拍卖去重 = req_id 取 MAX，与对账口径同源）──
  async function runAdvisor() {
    await ensureTables();
    const round = new Date().toISOString().slice(0, 10);
    // 一拍卖一行：MAX(price_micros)；bid_win_log.price_micros 是【单次曝光 micros】，
    // 底价用「元 CPM」→ 必须 ÷1e3（2026-11-16 修复：此前 ÷1e6 得到 0.012 元，
    // 被 MIN_CPM=1 全量过滤，137 行建议全是 0 / no_data）。
    const [rows] = await pool.query(
      `SELECT w.ad_unit_id, w.country, w.price_micros
         FROM bid_win_log w
         JOIN (
           SELECT req_id, MAX(price_micros) mp, MIN(id) mid
             FROM bid_win_log
            WHERE billable=1 AND (is_test=0 OR is_test IS NULL)
              AND IFNULL(traffic_class,'') <> 'demo'
              AND created_at >= NOW() - INTERVAL ? DAY
            GROUP BY req_id
         ) t ON w.id = t.mid
        WHERE w.ad_unit_id IS NOT NULL AND w.country IS NOT NULL AND w.country <> ''`,
      [WIN_DAYS]);
    // 分组
    const groups = new Map();
    for (const r of rows) {
      const k = String(r.ad_unit_id) + '|' + String(r.country);
      if (!groups.has(k)) groups.set(k, []);
      groups.get(k).push(priceUnits.winMicrosToCpmCny(r.price_micros)); // 成交价 → 元 CPM
    }
    // 现底价：waterfall_rules 匹配行（scope='*' 或域名，ad_unit_id 精确或 ''，country 精确或 '*'）取最大；无规则行回退 ad_units.floor_cny
    // ⚠ ad_unit_id 全链是字符串（au_* 形态的公共 id），不是 ad_units.id 的 INT——bid_win_log/waterfall_rules/adopt 全按字符串匹配
    const [rules] = await pool.query('SELECT id,scope,ad_unit_id,country,demand_source,floor_cny FROM waterfall_rules WHERE enabled=1');
    const [units] = await pool.query('SELECT id, ad_unit_id, floor_cny FROM ad_units');
    const unitFloor = new Map(units.map(u => [String(u.ad_unit_id), Number(u.floor_cny) || 0]));

    let made = 0, skipped = 0;
    for (const [k, arr] of groups) {
      const [adUnitId, country] = k.split('|');
      const winN = arr.length;
      const sorted = arr.slice().sort((a, b) => a - b);
      const p25 = pct(sorted, 0.25), p50 = pct(sorted, 0.5), p90 = pct(sorted, 0.9);
      const matching = rules.filter(r =>
        String(r.ad_unit_id) === String(adUnitId) &&
        (String(r.country) === country || String(r.country) === '*'));
      const currentFloor = matching.length
        ? Math.max(...matching.map(r => Number(r.floor_cny) || 0))
        : (unitFloor.get(String(adUnitId)) || 0);
      // 建议值：P25 且封顶 P50；护栏（只升不降 / 至少 +10% / 封顶 2×）
      let suggested = 0;
      if (winN >= MIN_WIN_N && p25 >= MIN_CPM) {
        suggested = Math.min(p25, p50);
        suggested = Math.min(MAX_LIFT * Math.max(currentFloor, 0.5), suggested);
        suggested = Math.round(suggested * 2) / 2; // 0.5 元步进
        if (currentFloor > 0 && suggested < currentFloor * MIN_LIFT) suggested = 0; // 提升幅度不足，不动
        if (currentFloor === 0 && suggested < MIN_CPM) suggested = 0;
      }
      const evidence = JSON.stringify({
        days: WIN_DAYS, min_win_n: MIN_WIN_N, rule_ids: matching.map(r => r.id),
        rule_scope: matching.length ? matching[0].scope : 'ad_units.floor_cny',
        note: '数据面=胜出价（截断分布）：低于底价的出价进不了拍卖，故只升不降；建议=P25 且封顶 P50',
      });
      if (suggested > 0) made++; else skipped++;
      await pool.query(
        `INSERT INTO floor_suggestion (round_date,scope,ad_unit_id,country,current_floor,suggested_floor,win_n,p25,p50,p90,status,evidence)
         VALUES (?,?,?,?,?,?,?,?,?,?,?,?)
         ON DUPLICATE KEY UPDATE current_floor=VALUES(current_floor), suggested_floor=VALUES(suggested_floor),
           win_n=VALUES(win_n), p25=VALUES(p25), p50=VALUES(p50), p90=VALUES(p90), evidence=VALUES(evidence),
           status=IF(status='adopted','adopted', IF(status='dismissed','dismissed','pending'))`,
        [round, '*', String(adUnitId), country, currentFloor, suggested, winN,
         +p25.toFixed(4), +p50.toFixed(4), +p90.toFixed(4), suggested > 0 ? 'pending' : 'no_data', evidence]);
    }
    metrics.incr('floor_suggest_rounds');
    metrics.incr('floor_suggest_made', made);
    return { ok: true, round, units_seen: groups.size, suggestions: made, no_data: skipped,
      note: `门槛 win_n>=${MIN_WIN_N} / P25>=${MIN_CPM} 元 / 只升不降（胜出价截断分布）` };
  }

  // ── 台面端点 ──
  app.get('/api/ops/floor/suggestions', security.requireScope('reports:settlement'), async (req, res) => {
    try {
      await ensureTables();
      const [rows] = await pool.query('SELECT * FROM floor_suggestion ORDER BY round_date DESC, suggested_floor>0 DESC, win_n DESC LIMIT 200');
      res.json({ ok: true, rows });
    } catch (e) { res.status(500).json({ error: e.message }); }
  });

  app.post('/api/ops/floor/suggestions/refresh', security.requireScope('reports:settlement'), async (req, res) => {
    try { res.json(await runAdvisor()); }
    catch (e) { res.status(500).json({ error: e.message }); }
  });

  app.post('/api/ops/floor/suggestions/:id/adopt', security.requireScope('reports:settlement'), async (req, res) => {
    try {
      const [[s]] = await pool.query('SELECT * FROM floor_suggestion WHERE id=?', [Number(req.params.id) || 0]);
      if (!s) return res.status(404).json({ error: 'suggestion not found' });
      if (s.status === 'adopted') return res.json({ ok: true, already: true });
      const suggested = Number(s.suggested_floor) || 0;
      const current = Number(s.current_floor) || 0;
      const ratio = current > 0 ? suggested / current : Infinity;
      if (ratio > CONFIRM_OVER && !(req.body && req.body.confirm)) {
        return res.status(400).json({ error: 'confirm_required',
          hint: `建议 ${suggested} 元是现底价 ${current} 元的 ${(ratio * 100).toFixed(0)}%（>50%）。确认执行请带 body {"confirm":true}` });
      }
      // 采纳路径：有 waterfall_rules 行 → 更新匹配行；无 → 回写 ad_units.floor_cny
      const [upd] = await pool.query(
        'UPDATE waterfall_rules SET floor_cny=? WHERE enabled=1 AND ad_unit_id=? AND (country=? OR country=\'*\')',
        [suggested, String(s.ad_unit_id), String(s.country)]);
      if (upd.affectedRows > 0) {
        await pool.query('UPDATE floor_suggestion SET status=?, adopted_at=NOW() WHERE id=?', ['adopted', s.id]);
        metrics.incr('floor_suggest_adopted');
        await security.logAudit(req, 'floor:adopt', 'waterfall_rules#' + s.ad_unit_id + '/' + s.country,
          `${current} → ${suggested} 元（${upd.affectedRows} 行）`);
        return res.json({ ok: true, target: 'waterfall_rules', rows: upd.affectedRows, from: current, to: suggested });
      }
      const [u2] = await pool.query('UPDATE ad_units SET floor_cny=? WHERE ad_unit_id=?', [suggested, String(s.ad_unit_id)]);
      if (u2.affectedRows === 0) return res.status(404).json({ error: 'ad_unit not found: ' + s.ad_unit_id });
      await pool.query('UPDATE floor_suggestion SET status=?, adopted_at=NOW() WHERE id=?', ['adopted', s.id]);
      metrics.incr('floor_suggest_adopted');
      await security.logAudit(req, 'floor:adopt', 'ad_units#' + s.ad_unit_id, `${current} → ${suggested} 元`);
      res.json({ ok: true, target: 'ad_units.floor_cny', rows: u2.affectedRows, from: current, to: suggested });
    } catch (e) { res.status(500).json({ error: e.message }); }
  });

  app.post('/api/ops/floor/suggestions/:id/dismiss', security.requireScope('reports:settlement'), async (req, res) => {
    try {
      await pool.query("UPDATE floor_suggestion SET status='dismissed' WHERE id=?", [Number(req.params.id) || 0]);
      metrics.incr('floor_suggest_dismissed');
      res.json({ ok: true });
    } catch (e) { res.status(500).json({ error: e.message }); }
  });

  // ── 周级调度：每周一 03:30（仅 leader worker；与 recon 02:10 错峰）──
  if (_runScheduler) {
    (function scheduleWeekly() {
      const now = new Date(), next = new Date(now);
      const day = now.getDay(); // 0 日 1 一
      next.setHours(3, 30, 0, 0);
      let add = (1 - day + 7) % 7;         // 距下一个周一的天数
      if (add === 0 && next <= now) add = 7;
      next.setDate(next.getDate() + add);
      setTimeout(function () {
        runAdvisor().catch(() => {});
        setInterval(function () { runAdvisor().catch(() => {}); }, 7 * 86400000).unref();
      }, Math.max(1000, next - now)).unref();
    })();
  }

  return { runAdvisor };
}

module.exports = { mount };
