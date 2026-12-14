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
// B. 预算阶梯式平滑（工业级）：扩/止损不再固定 ±10/20%，而是按「达标幅度」选阶梯档位，
//    并用日粒度 ROAS 的变异系数(CV=std/mean)衡量稳定性——不稳定时只走最小档，避免短期震荡误判。
const LADDER_UP = [1.10, 1.25, 1.50];    // 扩量阶梯：+10% / +25% / +50%
const LADDER_DOWN = [0.90, 0.80, 0.70];  // 止损阶梯：-10% / -20% / -30%
const MAX_STEP_CHANGE = 0.50;     // 单次调整硬上限（±50%）：允许阶梯最大档，又防极端样本打飞
const STABILITY_CV = 0.5;         // 日 ROAS 变异系数阈值：> 0.5 视为不稳定（收紧到最小档）
const BUDGET_MIN_CNY = 10;        // 预算下限
const BUDGET_MAX_CNY = 100000;    // 预算硬上限（护栏，防止极端样本打飞）
const HISTORY_DAYS = 7;           // 回看窗口（天）

class BudgetAutoTuner {
  constructor(pool, opts) {
    this.pool = pool;
    this.opts = opts || {};
    this.attributionWindowHours = Number(this.opts.attributionWindowHours || 24);  // C. 归因时延补偿：只看 24h 之前的数据（窗口内转化还没回来）
    // 2026-11-06：默认预览，不再默认实跑。此前定时任务 budgetTuner.run() 与 admin 路由
    // 不带 dry_run 就真的 UPDATE adv_campaign.budget_micros，而调优台前端却写着
    //「预览 → 确认执行」—— 承诺与实现不一致：无人值守 ≠ 无人确认。
    // 现在任何未显式声明的调用都是只读预演；实跑必须同时 dryRun:false + confirm:true。
    this.dryRun = this.opts.dryRun === undefined ? true : !!this.opts.dryRun;
    // pLTV 代理（可选，BP §5.6 第一步）：只用于【信息展示与口径提示】，不参与调优决策
    // （规则版代理 not_for_billing；决策必须等真实金额回传或 LTV 塔）。见 run() 里 pltv 字段。
    this.ltvModel = this.opts.ltvModel || null;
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

  // B. 日粒度 ROAS 稳定性：变异系数 CV = std/mean。样本 < 3 天视为「不稳定」（不放大短期波动）。
  //    与归因窗口同一口径（只用 attributionWindowHours 之前的数据），避免把还没回来的转化当噪声。
  async dailyRoas(campaignId) {
    const win = HISTORY_DAYS, lat = this.attributionWindowHours;
    const [sp] = await this.pool.query(
      'SELECT DATE(created_at) d, COALESCE(SUM(price_micros),0)/1e6 v FROM bid_win_log ' +
      // 消耗只认计费行：billable=0 是重放留痕，is_test=1 是沙箱——算进来会让 ROAS 分母虚高、
      // 把达标的计划误判成"不赚钱"从而缩预算（与报表/结算同口径，2026-11-19）。
      'WHERE campaign_id=? AND billable=1 AND (is_test=0 OR is_test IS NULL) AND created_at >= NOW() - INTERVAL ? DAY AND created_at < NOW() - INTERVAL ? HOUR GROUP BY d',
      [campaignId, win, lat]);
    const [rv] = await this.pool.query(
      "SELECT DATE(created_at) d, COALESCE(SUM(amount),0) v FROM conv_log " +
      "WHERE campaign_id=? AND type='conversion' AND created_at >= NOW() - INTERVAL ? DAY AND created_at < NOW() - INTERVAL ? HOUR GROUP BY d",
      [campaignId, win, lat]);
    const spendBy = {}, revBy = {};
    (sp || []).forEach(r => { spendBy[String(r.d).slice(0, 10)] = Number(r.v) || 0; });
    (rv || []).forEach(r => { revBy[String(r.d).slice(0, 10)] = Number(r.v) || 0; });
    const series = Object.keys(spendBy).filter(d => spendBy[d] > 0).map(d => (revBy[d] || 0) / spendBy[d]);
    if (series.length < 3) return { days: series.length, cv: null, stable: false };
    const mean = series.reduce((a, b) => a + b, 0) / series.length;
    const std = Math.sqrt(series.reduce((a, b) => a + (b - mean) * (b - mean), 0) / series.length);
    const cv = mean > 0 ? std / mean : null;
    return { days: series.length, mean, std, cv, stable: cv != null && cv <= STABILITY_CV };
  }

  async run(opts) {
    const requestedDry = opts && opts.dryRun != null ? !!opts.dryRun : this.dryRun;
    // 硬闸：实跑必须显式确认。任何新调用方漏传 confirm 都自动降级为预览，
    // 绝不允许「一次 POST 就改了客户预算」以任何默认路径重新出现。
    const confirmed = !!(opts && (opts.confirm === true || opts.apply === true));
    const dryRun = requestedDry || !confirmed;
    const forcedPreview = !requestedDry && !confirmed;
    const onlyAdv = (opts && opts.advertiser) ? String(opts.advertiser) : '';   // 广告主自助：只能调自己的计划
    // 只执行/预览指定计划：调优台里客户逐条勾选，确认时回传同样的清单，
    // 避免「预览勾选 2 条、点确认却把全部建议都执行」的口径不一致。
    const onlyRaw = opts && (opts.onlyCampaigns || opts.campaign_ids);
    const onlySet = Array.isArray(onlyRaw) && onlyRaw.length
      ? new Set(onlyRaw.map(x => Number(x)).filter(n => n > 0)) : null;
    const out = {
      ran_at: new Date().toISOString(), dry_run: dryRun,
      mode: dryRun ? 'preview' : 'applied', confirmed,
      forced_preview: forcedPreview,
      only_campaigns: onlySet ? Array.from(onlySet) : null,
      checked: 0, changed: 0, skipped: [], changes: [],
    };
    if (forcedPreview) out.note = '实跑请求缺少显式确认，已按预览处理（未修改任何预算）。先预览建议，再带 confirm=true 执行。';
    // 2026-12-04 P0：作用域硬闸。此前「不传 advertiser = 全表」是静默默认，
    // 任何漏传作用域的调用都会扫到别人的计划（走查实测：14 条计划的账号被检查 19 条、
    // 跳过名单出现 #44/#122/#123/#181）。运营/定时任务必须显式 allowAllAdvertisers=true。
    if (!onlyAdv && !(opts && opts.allowAllAdvertisers === true)) {
      throw new Error('advertiser scope required（运营全表调用请显式传 allowAllAdvertisers=true）');
    }
    if (onlyAdv) out.advertiser = onlyAdv;
    console.log('[BudgetTuner] run start (mode=' + out.mode + (forcedPreview ? ', forced_preview=1' : '')
      + (onlyAdv ? ', advertiser=' + onlyAdv : '') + ')');
    try {
      // 2026-12-04 P0：对齐 /api/campaigns 与 /api/advertiser/me 的计划口径 ——
      // 排除已归档（deleted=1）与沙箱（is_test=1），否则「检查 19 条」里混进不属于
      // 当前账号在投清单的计划，跳过原因还看不出归属。
      const campaignSql = 'SELECT id, advertiser, budget_micros, target_roas, goal_type, app_category FROM adv_campaign '
        + (onlyAdv
          ? 'WHERE status = 1 AND advertiser = ? AND COALESCE(deleted,0)=0 AND (is_test=0 OR is_test IS NULL)'
          : 'WHERE status = 1 AND COALESCE(deleted,0)=0 AND (is_test=0 OR is_test IS NULL)');
      const [campaigns] = await this.pool.query(campaignSql, onlyAdv ? [onlyAdv] : []);

      const picked = onlySet ? campaigns.filter(c => onlySet.has(Number(c.id))) : campaigns;
      for (const c of picked) {
        out.checked++;
        const currentCny = Number(c.budget_micros || 0) / 1e6;
        const targetRoas = Number(c.target_roas) > 0 ? Number(c.target_roas) : 2.0;

        // 消耗：bid_win_log（成交价，micros）；营收：conv_log 的转化金额（元）+ 转化数（口径判定用）
        const [spendRows] = await this.pool.query(
          // 同上：只算真实计费消耗（billable=1 且非测试），否则重放行会把"已花"抬高、触发提前缩量。
          'SELECT COALESCE(SUM(price_micros),0)/1e6 AS spent_cny FROM bid_win_log ' +
          'WHERE campaign_id = ? AND billable=1 AND (is_test=0 OR is_test IS NULL) ' +
          'AND created_at >= NOW() - INTERVAL ? DAY ' +
          'AND created_at < NOW() - INTERVAL ? HOUR',
          [c.id, HISTORY_DAYS, this.attributionWindowHours]);
        const [revRows] = await this.pool.query(
          "SELECT COALESCE(SUM(amount),0) AS revenue_cny, COUNT(*) AS conv_n FROM conv_log " +
          "WHERE campaign_id = ? AND type = 'conversion' AND created_at >= NOW() - INTERVAL ? DAY " +
          'AND created_at < NOW() - INTERVAL ? HOUR',
          [c.id, HISTORY_DAYS, this.attributionWindowHours]);

        const spend = Number(spendRows[0] && spendRows[0].spent_cny || 0);
        const revenue = Number(revRows[0] && revRows[0].revenue_cny || 0);
        const convN = Number(revRows[0] && revRows[0].conv_n || 0);

        // pLTV 代理信息（2026-10-24）：有留存/品类信号时给出量级参考，confidence=low 明确标注。
        // 纪律：只展示、不参与决策（规则版代理 not_for_billing；赔付与自动调优决策须等真实金额或 LTV 塔）。
        let pltvInfo = null;
        if (this.ltvModel && typeof this.ltvModel.estimate === 'function') {
          try {
            const est = this.ltvModel.estimate({ industry: String(c.app_category || '').toLowerCase(), iap_ltv_cny: 0 });
            pltvInfo = est ? { ltv_cny: est.ltv_cny != null ? est.ltv_cny : (est.ltv || null), method: est.method, confidence: est.confidence, not_for_billing: true } : null;
          } catch (e) {}
        }

        if (spend < MIN_SPEND_CNY) {
          out.skipped.push({ campaign_id: c.id, advertiser: c.advertiser || '', reason: '样本不足（消耗 ¥' + spend.toFixed(2) + ' < ¥' + MIN_SPEND_CNY + '）', pltv: pltvInfo });
          continue;
        }
        // 【2026-10-24 口径保护】有转化但无金额回传 → ROAS 口径不成立，不据此调预算。
        // 典型场景：激励视频完播转化的 amount 恒 0（没有商品金额），若不拦，ROAS=0 会触发
        // SCALE_DOWN 把跑得好的激励计划砍掉 —— "越投越准"反过来变成"越投越少"。
        // 修复路径：接入 /api/ltv/revenue-event 或让回传带 amount，届时自动恢复决策。
        // 2026-12-04 P1：旧判据只看「有转化但无金额」。一条转化都没有时 revenue=0 →
        // roas=0 → 直接 SCALE_DOWN，等于用「没回传」当成「效果差」砍预算。
        // Postback 未打通之前一律不做 ROAS 决策：无金额回传就是口径不成立。
        if (revenue <= 0) {
          out.skipped.push({ campaign_id: c.id, advertiser: c.advertiser || '',
            reason: convN > 0
              ? '有转化但无金额回传（ROAS 口径不成立），不据此调预算；接入 /api/ltv/revenue-event 或回传 amount 后恢复'
              : '近 ' + HISTORY_DAYS + ' 天无带金额的转化回传（Postback 未打通时 ROAS=0 不代表效果差），已禁用 ROAS 自动调优',
            pltv: pltvInfo });
          continue;
        }
        const roas = spend > 0 ? revenue / spend : 0;
        const stab = await this.dailyRoas(c.id);   // B. 日粒度稳定性（CV）
        const margin = targetRoas > 0 ? roas / targetRoas : 0;   // 达标倍数

        let action = 'HOLD', factor = 1, reason = '';
        if (roas > targetRoas * 1.2) {
          action = 'SCALE_UP';
          // 阶梯：超标越多档位越高；不稳定时压到最小档（+10%），不把噪声当趋势放大
          const rung = margin >= 2 ? 2 : (margin >= 1.5 ? 1 : 0);
          factor = stab.stable ? LADDER_UP[rung] : LADDER_UP[0];
          reason = `ROAS ${roas.toFixed(2)} = 目标×${margin.toFixed(2)} → 扩量 ${(factor).toFixed(2)}×` +
            (stab.stable ? `（稳定 CV=${stab.cv.toFixed(2)}）` : `（不稳定 CV=${stab.cv == null ? '样本<3天' : stab.cv.toFixed(2)}，仅最小档）`);
        } else if (roas < targetRoas * 0.7) {
          action = 'SCALE_DOWN';
          const deficit = roas > 0 ? targetRoas / roas : 99;   // 差多少倍
          const rung = deficit >= 2 ? 2 : (deficit >= 1.5 ? 1 : 0);
          factor = stab.stable ? LADDER_DOWN[rung] : LADDER_DOWN[0];   // 不稳定时也只小砍，防误杀潜伏期
          reason = `ROAS ${roas.toFixed(2)} < 目标×0.7 → 止损 ${(factor).toFixed(2)}×` +
            (stab.stable ? `（稳定 CV=${stab.cv.toFixed(2)}）` : `（不稳定 CV=${stab.cv == null ? '样本<3天' : stab.cv.toFixed(2)}，仅最小档，避免误杀）`);
        } else {
          reason = `ROAS ${roas.toFixed(2)} 在目标区间内 → 不动`;
        }

        const nextCny = action === 'HOLD' ? currentCny : this.stepTo(currentCny, factor);
        if (action !== 'HOLD' && Math.abs(nextCny - currentCny) >= 0.5) {
          if (!dryRun) {
            await this.pool.query('UPDATE adv_campaign SET budget_micros = ? WHERE id = ?',
              [Math.round(nextCny * 1e6), c.id]);
            out.changed++;
          }
          out.changes.push({ campaign_id: c.id, advertiser: c.advertiser, action, from: currentCny, to: nextCny, roas: +roas.toFixed(3), target_roas: targetRoas, spend_cny: +spend.toFixed(2), revenue_cny: +revenue.toFixed(2), factor: +factor.toFixed(3), cv: stab.cv == null ? null : +stab.cv.toFixed(3), stable: stab.stable, reason, pltv: pltvInfo });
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
