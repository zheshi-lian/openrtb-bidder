/**
 * BudgetAutoTuner —— 收益 → 预算自动触发闭环（BP §4.10.4b 的护栏侧）
 * ================================================================
 * 目标：ROAS 达标就扩量、不达标就止损，把"人盯预算"变成无人值守，
 *      同时保证每一笔调整都可解释、可回溯、可回滚。
 *
 * 2026-10-18 重写原因（走查发现的三处硬伤，此前每次运行都在空转）：
 *   ① 营收取自 bid_win_log.amount —— 该表根本没有 amount 列，SQL 必报错，
 *      错误又被 try/catch 吞掉，表现为"定时任务在跑、预算从没动过"；
 *   ② 目标 ROAS 写死 2.0，忽略 adv_campaign.target_roas（每个计划自己的目标）；
 *   ③ 没有审计：调了多少钱、为什么调、依据哪段数据，事后无法回溯，
 *      这与"可对账"的承诺冲突。
 *
 * 口径纪律（写进代码，不允许绕过）：
 *   - 样本不足不动：消耗 < MIN_SPEND_CNY 的计划不参与决策（避免 2 块钱就下结论）；
 *   - 归因延迟补偿：只看 attributionWindowHours 之前的数据（窗口内的转化还没回来）；
 *   - 单次幅度有上限，且预算有硬上下限，防止一个坏样本把预算打飞；
 *   - 每一次调整都落 budget_tune_log，含 before/after/roas/依据/原因。
 */

const MIN_SPEND_CNY = 5;          // 决策所需最小消耗（低于此不判断，避免噪声）
const UP_STEP = 1.10;             // 达标扩量：+10%
const DOWN_STEP = 0.80;           // 不达标止损：-20%
const MAX_STEP_CHANGE = 0.30;     // 单次调整幅度上限（±30%）
const BUDGET_MIN_CNY = 10;        // 预算下限
const BUDGET_MAX_CNY = 100000;    // 预算硬上限（护栏，防止极端样本打飞）
const HISTORY_DAYS = 7;           // 回看窗口（天）

class BudgetAutoTuner {
  constructor(pool, opts) {
    this.pool = pool;
    this.opts = opts || {};
    this.attributionWindowHours = Number(this.opts.attributionWindowHours || 2);
    this.dryRun = !!this.opts.dryRun;
  }

  async initTables() {
    await this.pool.query(`CREATE TABLE IF NOT EXISTS budget_tune_log (
      id BIGINT AUTO_INCREMENT PRIMARY KEY,
      campaign_id INT DEFAULT 0,
      advertiser VARCHAR(128) DEFAULT '',
      budget_before_cny DECIMAL(14,2) DEFAULT 0,
      budget_after_cny DECIMAL(14,2) DEFAULT 0,
      spend_cny DECIMAL(14,2) DEFAULT 0,
      revenue_cny DECIMAL(14,2) DEFAULT 0,
      roas DECIMAL(10,4) DEFAULT 0,
      target_roas DECIMAL(10,4) DEFAULT 0,
      action VARCHAR(24) DEFAULT '',
      reason VARCHAR(255) DEFAULT '',
      dry_run TINYINT DEFAULT 0,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      INDEX idx_camp (campaign_id), INDEX idx_time (created_at)
    )`);
  }

  clampBudget(cny) {
    return Math.max(BUDGET_MIN_CNY, Math.min(BUDGET_MAX_CNY, Math.round(cny)));
  }

  // 单次调整幅度护栏：限制在 ±MAX_STEP_CHANGE 内
  stepTo(currentCny, factor) {
    const raw = currentCny * factor;
    const capped = currentCny * (1 + Math.max(-MAX_STEP_CHANGE, Math.min(MAX_STEP_CHANGE, factor - 1)));
    return this.clampBudget(Math.abs(raw - currentCny) > Math.abs(capped - currentCny) ? capped : raw);
  }

  async run(opts) {
    const dryRun = opts && opts.dryRun != null ? !!opts.dryRun : this.dryRun;
    const out = { ran_at: new Date().toISOString(), dry_run: dryRun, checked: 0, changed: 0, skipped: [], changes: [] };
    console.log('[BudgetTuner] run start (dry_run=' + dryRun + ')');
    try {
      const [campaigns] = await this.pool.query(
        'SELECT id, advertiser, budget_micros, target_roas, goal_type FROM adv_campaign WHERE status = 1');

      for (const c of campaigns) {
        out.checked++;
        const currentCny = Number(c.budget_micros || 0) / 1e6;
        const targetRoas = Number(c.target_roas) > 0 ? Number(c.target_roas) : 2.0;

        // 消耗：bid_win_log（成交价，micros）；营收：conv_log 的转化金额（元）
        const [spendRows] = await this.pool.query(
          'SELECT COALESCE(SUM(price_micros),0)/1e6 AS spent_cny FROM bid_win_log ' +
          'WHERE campaign_id = ? AND created_at >= NOW() - INTERVAL ? DAY ' +
          'AND created_at < NOW() - INTERVAL ? HOUR',
          [c.id, HISTORY_DAYS, this.attributionWindowHours]);
        const [revRows] = await this.pool.query(
          "SELECT COALESCE(SUM(amount),0) AS revenue_cny FROM conv_log " +
          "WHERE campaign_id = ? AND type = 'conversion' AND created_at >= NOW() - INTERVAL ? DAY " +
          'AND created_at < NOW() - INTERVAL ? HOUR',
          [c.id, HISTORY_DAYS, this.attributionWindowHours]);

        const spend = Number(spendRows[0] && spendRows[0].spent_cny || 0);
        const revenue = Number(revRows[0] && revRows[0].revenue_cny || 0);

        if (spend < MIN_SPEND_CNY) {
          out.skipped.push({ campaign_id: c.id, reason: '样本不足（消耗 ¥' + spend.toFixed(2) + ' < ¥' + MIN_SPEND_CNY + '）' });
          continue;
        }
        const roas = spend > 0 ? revenue / spend : 0;

        let action = 'HOLD', factor = 1, reason = '';
        if (roas > targetRoas * 1.2) {
          action = 'SCALE_UP'; factor = UP_STEP;
          reason = 'ROAS ' + roas.toFixed(2) + ' > 目标 ' + targetRoas + ' × 1.2 → 扩量';
        } else if (roas < targetRoas * 0.7) {
          action = 'SCALE_DOWN'; factor = DOWN_STEP;
          reason = 'ROAS ' + roas.toFixed(2) + ' < 目标 ' + targetRoas + ' × 0.7 → 止损';
        } else {
          reason = 'ROAS ' + roas.toFixed(2) + ' 在目标区间内 → 不动';
        }

        const nextCny = action === 'HOLD' ? currentCny : this.stepTo(currentCny, factor);
        if (action !== 'HOLD' && Math.abs(nextCny - currentCny) >= 0.5) {
          if (!dryRun) {
            await this.pool.query('UPDATE adv_campaign SET budget_micros = ? WHERE id = ?',
              [Math.round(nextCny * 1e6), c.id]);
            out.changed++;
          }
          out.changes.push({ campaign_id: c.id, advertiser: c.advertiser, action, from: currentCny, to: nextCny, roas: +roas.toFixed(3), target_roas: targetRoas, spend_cny: +spend.toFixed(2), revenue_cny: +revenue.toFixed(2), reason });
        }

        // 审计：每一次判断都落库（HOLD 也记，便于事后证明"看过但没动"）
        try {
          await this.pool.query(
            'INSERT INTO budget_tune_log (campaign_id, advertiser, budget_before_cny, budget_after_cny, spend_cny, revenue_cny, roas, target_roas, action, reason, dry_run) ' +
            'VALUES (?,?,?,?,?,?,?,?,?,?,?)',
            [c.id, c.advertiser || '', +currentCny.toFixed(2), +nextCny.toFixed(2), +spend.toFixed(2), +revenue.toFixed(2),
             +roas.toFixed(4), targetRoas, action, reason, dryRun ? 1 : 0]);
        } catch (e) { /* 审计失败不影响主流程，但要留痕 */ console.warn('[BudgetTuner] audit failed:', e.message); }
      }
      console.log('[BudgetTuner] done: checked=' + out.checked + ' changed=' + out.changed);
      return out;
    } catch (e) {
      console.error('[BudgetTuner] run error:', e.message);
      return Object.assign(out, { error: e.message });
    }
  }
}

module.exports = BudgetAutoTuner;
