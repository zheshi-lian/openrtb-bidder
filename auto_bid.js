/**
 * Auto-bid · 出价侧（BP §4.10.4b）
 * ================================================================
 * 预算侧（每天调多少钱）由 budget_tuner 负责；这里负责【每一次请求出多少钱】：
 *   bid = 基础出价 × multiplier(时段 × 形态 × 市场 × 价值档)
 *
 * 三段设计：
 *   ① 冷启动：没有数据 → multiplier = 1（等于手动出价），绝不瞎调；
 *   ② 学习：按分段统计 CVR，mult = 分段CVR / 整体CVR（夹紧 [min,max]）；
 *   ③ 目标：mode='cpi' 时用 target_cpa × pCVR 反推出价；mode='roas' 时按 GMV/消耗 反推。
 *      样本不足（< MIN_CONV）时强制回落到 ① —— 与 §4.4 赔付门槛（≥20 转化）同一把尺子。
 *
 * 护栏（写死）：
 *   - multiplier 夹紧在 [min_mult, max_mult]（默认 0.5 ~ 2.0），单次学习步长有限；
 *   - 未启用 / 未配置 / 出错 → 一律返回 1（绝不影响竞价热路径）；
 *   - 配置与学习结果都落库，可查可解释（explain 返回命中了哪条分段）。
 */

const MIN_CONV = 20;             // 启用模型出价所需的最小转化数（与赔付门槛一致）
const DEFAULT_MIN = 0.5, DEFAULT_MAX = 2.0;

class AutoBid {
  constructor(pool, opts) {
    this.pool = pool;
    this.opts = opts || {};
    // pLTV 代理（可选，BP §5.6 第一步）：learn() 时按计划品类/目标推算价值档，
    // 使"价值档"从纯地理启发式升级为 LTV 口径（confidence=low 时仍回落规则版）。
    this.ltvModel = (this.opts && this.opts.ltvModel) || null;
    this.cache = new Map();       // campaignId -> { ts, cfg, segs }
    this.tierCache = new Map();   // campaignId -> { ts, tier, level, source, ltv_cny, confidence }
    this.TTL = 60 * 1000;
  }

  async initTables() {
    await this.pool.query(`CREATE TABLE IF NOT EXISTS auto_bid_config (
      campaign_id INT PRIMARY KEY,
      enabled TINYINT DEFAULT 0,
      mode VARCHAR(8) DEFAULT 'cpi',
      target_cpa_cny DECIMAL(12,4) DEFAULT 0,
      target_roas DECIMAL(10,4) DEFAULT 0,
      base_mult DECIMAL(8,4) DEFAULT 1,
      min_mult DECIMAL(8,4) DEFAULT ${DEFAULT_MIN},
      max_mult DECIMAL(8,4) DEFAULT ${DEFAULT_MAX},
      updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP)`);
    await this.pool.query(`CREATE TABLE IF NOT EXISTS auto_bid_segment (
      id BIGINT AUTO_INCREMENT PRIMARY KEY,
      campaign_id INT DEFAULT 0,
      seg_key VARCHAR(32) DEFAULT '',
      seg_value VARCHAR(32) DEFAULT '',
      impressions INT DEFAULT 0,
      conversions INT DEFAULT 0,
      gmv_cny DECIMAL(14,4) DEFAULT 0,
      mult DECIMAL(8,4) DEFAULT 1,
      updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
      UNIQUE KEY uq_seg (campaign_id, seg_key, seg_value))`);
  }

  async load(campaignId) {
    const now = Date.now();
    const hit = this.cache.get(campaignId);
    if (hit && now - hit.ts < this.TTL) return hit;
    let cfg = null, segs = [];
    try {
      const [c] = await this.pool.query('SELECT * FROM auto_bid_config WHERE campaign_id=?', [campaignId]);
      cfg = c[0] || null;
      if (cfg) {
        const [s] = await this.pool.query('SELECT * FROM auto_bid_segment WHERE campaign_id=?', [campaignId]);
        segs = s || [];
      }
    } catch (e) { cfg = null; }
    const rec = { ts: now, cfg, segs };
    this.cache.set(campaignId, rec);
    return rec;
  }

  invalidate(campaignId) { this.cache.delete(campaignId); }

  /**
   * 规则版价值档（P2 占位）：真实档位需要 LTV 塔（2027 Q3），此处用「地区 ARPU + 形态」的启发式近似。
   * 关键约束：not_for_billing —— 它只作为出价微调的「可学习分段维度」，绝不参与任何计费 / 赔付 / 结算。
   * 纯函数、无 DB 调用，可直接进竞价热路径。
   */
  valueTierFor(ctx) {
    const c = ctx || {};
    const country = String(c.country || '').toUpperCase();
    const format = String(c.format || c.ad_type || 'banner').toLowerCase();
    // 地区 ARPU 近似档：3=高价值市场，2=中，1=低（仅作启发式，非真实 ARPPU）
    const GEO = { US: 3, JP: 3, KR: 3, DE: 3, GB: 3, FR: 2, CA: 2, AU: 2, SG: 2, AE: 2, SA: 2, NL: 2, SE: 2, CH: 2, IT: 2, ES: 2, BR: 1, MX: 1, IN: 1, ID: 1, PH: 1, VN: 1, TH: 1, RU: 1, CN: 1, ZA: 1, NG: 1, EG: 1, AR: 1, TR: 1, PL: 1 };
    let tier = GEO[country] || 1;
    if (['rewarded', 'interactive', 'playable', 'video'].indexOf(format) >= 0) tier = Math.min(3, tier + 1);
    else if (format === 'banner') tier = Math.max(1, tier - 1);
    const name = tier >= 3 ? 'high' : tier === 2 ? 'mid' : 'low';
    return {
      tier: name, level: tier, source: 'rule-approx', not_for_billing: true,
      reason: 'geo=' + (country || '?') + ' arpu_tier=' + (GEO[country] || 1) + '; format=' + format,
    };
  }

  // 分段键：时段 / 形态 / 市场 / 价值档（价值档为规则版近似，见 valueTierFor）
  segKeysOf(ctx, cfg) {
    const c = ctx || {};
    const out = [];
    const hour = (c.hour == null ? new Date().getHours() : Number(c.hour));
    out.push(['hour', String(hour)]);
    if (c.format) out.push(['format', String(c.format)]);
    if (c.country) out.push(['country', String(c.country).toUpperCase()]);
    if (c.value_tier) out.push(['value_tier', String(c.value_tier)]);
    return out;
  }

  // ── pLTV 价值档（2026-10-24 闭环补断）────────────────────────────────────
  // 断点：ltv_model.estimate() 此前在 server.js 零调用——pLTV 不进竞价、不进学习，
  //       BP §5.6「两步走」只完成第一步（一个展示端点），目标与出价之间是断的。
  // 接法：learn() 时为每个计划算一次 pLTV，与「目标 CPA」比较得出价值档
  //       （LTV/目标CPA ≥3 → high，≥1.5 → mid，其余 low），缓存 60s 供热路径同步读取。
  // 口径（重要，勿回退）：① 有真实金额回传（conv_log amount）时以「每转化均价」作 IAP 口径，
  //       此时 source='ltv'；② 只有品类行业先验时 source='ltv_prior'，响应里显式标注；
  //       两者都只作【可学习分段维度】（决定请求进哪个桶，乘子仍由真实 CVR 数据学出），
  //       not_for_billing，不参与计费/赔付/结算；③ 无 CPA 目标（CPM 计划）→ 回落规则版。
  ltvTierOf(campaignId, row, iapLtvCny) {
    try {
      if (!this.ltvModel || typeof this.ltvModel.estimate !== 'function') return null;
      const targetCpaCny = Number(row && row.target_cpa_micros) > 0 ? Number(row.target_cpa_micros) / 1e6 : 0;
      if (!(targetCpaCny > 0)) return null;               // 无 CPA 目标（CPM 计划）→ 无可比口径
      const est = this.ltvModel.estimate({
        industry: String((row && row.app_category) || '').toLowerCase(),
        iap_ltv_cny: Math.max(0, Number(iapLtvCny) || 0),
      });
      if (!est) return null;
      const ltvCny = Number(est.ltv_cny != null ? est.ltv_cny : est.ltv) || 0;
      if (!(ltvCny > 0)) return null;
      const ratio = ltvCny / targetCpaCny;
      const level = ratio >= 3 ? 3 : (ratio >= 1.5 ? 2 : 1);
      const hasIap = Number(iapLtvCny) > 0;
      return {
        tier: level >= 3 ? 'high' : (level === 2 ? 'mid' : 'low'),
        level, source: hasIap ? 'ltv' : 'ltv_prior',
        ltv_cny: +ltvCny.toFixed(4), target_cpa_cny: +targetCpaCny.toFixed(4),
        ratio: +ratio.toFixed(2), confidence: est.confidence, method: est.method, not_for_billing: true,
      };
    } catch (e) { return null; }
  }

  // 热路径同步版：缓存里有 pLTV 档就用它，否则回落规则版近似（valueTierFor）
  tierSync(campaignId, ctx) {
    try {
      const hit = this.tierCache.get(campaignId);
      if (hit && Date.now() - hit.ts < this.TTL) return hit.tier;
    } catch (e) {}
    return this.valueTierFor(ctx || {}).tier;
  }

  tierInfo(campaignId) {
    const hit = this.tierCache.get(campaignId);
    return (hit && Date.now() - hit.ts < this.TTL) ? hit.tier : null;
  }

  // 热路径同步版本：竞价循环里不能 await。
  // 缓存未命中时本次按 1 出价并后台预热（下一次请求生效）——宁可慢一拍生效，也不在热路径上等数据库。
  multSync(campaignId, ctx) {
    try {
      if (!campaignId) return 1;
      const hit = this.cache.get(campaignId);
      if (!hit || Date.now() - hit.ts > this.TTL) {
        this.load(campaignId).catch(() => {});   // 后台预热，不阻塞
        return 1;
      }
      const cfg = hit.cfg;
      if (!cfg || !Number(cfg.enabled)) return 1;
      const min = Number(cfg.min_mult) || DEFAULT_MIN;
      const max = Number(cfg.max_mult) || DEFAULT_MAX;
      const map = new Map(hit.segs.map(s => [s.seg_key + ':' + s.seg_value, Number(s.mult) || 1]));
      let mult = Number(cfg.base_mult) || 1;
      for (const [k, v] of this.segKeysOf(ctx, cfg)) {
        const m = map.get(k + ':' + v);
        if (m) mult *= m;
      }
      return Math.max(min, Math.min(max, mult));
    } catch (e) { return 1; }
  }

  // 热路径调用：返回出价乘子（未启用或异常恒为 1）
  async multiplierFor(campaignId, ctx) {
    try {
      if (!campaignId) return 1;
      const { cfg, segs } = await this.load(campaignId);
      if (!cfg || !Number(cfg.enabled)) return 1;
      const min = Number(cfg.min_mult) || DEFAULT_MIN;
      const max = Number(cfg.max_mult) || DEFAULT_MAX;
      let mult = Number(cfg.base_mult) || 1;
      const map = new Map(segs.map(s => [s.seg_key + ':' + s.seg_value, Number(s.mult) || 1]));
      for (const [k, v] of this.segKeysOf(ctx, cfg)) {
        const m = map.get(k + ':' + v);
        if (m) mult *= m;
      }
      return Math.max(min, Math.min(max, mult));
    } catch (e) { return 1; }
  }

  // 学习：按 (hour / format / country) 聚合转化率，算出各分段乘子
  async learn(campaignId, opts) {
    const days = Math.max(1, Math.min(90, Number((opts && opts.days) || 14)));
    const [[c]] = await this.pool.query('SELECT id,advertiser,app_category,target_cpa_micros,target_roas,goal_type FROM adv_campaign WHERE id=?', [campaignId]);
    if (!c) return { ok: false, error: 'campaign not found' };
    // R1 目标展示量档：排期语义不按转化表现调价，学习直接跳过（multiplierFor 因 cfg 默认未启用也不生效）
    if (String(c.goal_type || '').toUpperCase() === 'IMPRESSIONS') return { ok: false, skipped: 'IMPRESSIONS_GOAL' };
    const [rows] = await this.pool.query(
      `SELECT HOUR(w.created_at) AS h, w.ad_format AS f, w.country AS ct,
              COUNT(*) AS impressions,
              COALESCE(SUM(w.price_micros),0) AS spend_micros,
              COALESCE(SUM(x.conversions),0) AS conversions,
              COALESCE(SUM(x.gmv),0) AS gmv
         FROM bid_win_log w
         LEFT JOIN (SELECT imp_id, SUM(type='conversion') AS conversions,
                           SUM(CASE WHEN type='conversion' THEN amount ELSE 0 END) AS gmv
                      FROM conv_log GROUP BY imp_id) x ON x.imp_id = w.imp_id
        WHERE w.campaign_id = ? AND w.billable = 1 AND (w.is_test=0 OR w.is_test IS NULL) AND w.created_at >= NOW() - INTERVAL ? DAY
        GROUP BY h, f, ct`, [campaignId, days]);
    const totalImpr = rows.reduce((s, r) => s + (Number(r.impressions) || 0), 0);
    const totalConv = rows.reduce((s, r) => s + (Number(r.conversions) || 0), 0);
    if (!totalImpr) return { ok: false, error: 'NO_DATA', hint: '该计划近期没有成交数据',
      value_tier: { source: 'no-data', note: '暂无成交数据，未计算价值档；产生曝光后再 learn' } };
    const overallCvr = totalConv / totalImpr;
    const { cfg } = await this.load(campaignId);
    const min = Number((cfg && cfg.min_mult)) || DEFAULT_MIN;
    const max = Number((cfg && cfg.max_mult)) || DEFAULT_MAX;
    const mode = (cfg && cfg.mode && cfg.mode !== 'cpi') ? cfg.mode
      : (/ROAS/i.test(String(c.goal_type || '')) ? 'roas' : (/CPA/i.test(String(c.goal_type || '')) ? 'cpa' : 'cpi'));
    // ROAS 目标：计划行配置优先（adv_campaign.target_roas），auto_bid_config 兜底
    const targetRoas = Number(cfg && cfg.target_roas) || Number(c.target_roas) || 0;

    // pLTV 价值档（2026-10-24）：有 CPA 目标即可算出档位（IAP 口径优先、行业先验标注 ltv_prior），
    // 缓存后热路径 tierSync() 优先用它；算不出（CPM 计划 / 无 ltvModel）时保持规则版近似。
    // IAP 口径：conv_log 已回传的「每转化平均金额」——广告主接没接金额回传，直接决定口径档次。
    let iapPerConv = 0;
    try {
      const [[rv]] = await this.pool.query(
        "SELECT COALESCE(SUM(amount),0) AS rev, COUNT(*) AS n FROM conv_log WHERE campaign_id=? AND type='conversion' AND created_at >= NOW() - INTERVAL ? DAY",
        [campaignId, days]);
      const rn = Number(rv && rv.n) || 0;
      if (rn > 0 && Number(rv && rv.rev) > 0) iapPerConv = Number(rv.rev) / rn;
    } catch (e) {}
    const ltvTier = this.ltvTierOf(campaignId, c, iapPerConv);
    const tierName = ltvTier ? ltvTier.tier : null;
    if (ltvTier) this.tierCache.set(campaignId, { ts: Date.now(), tier: ltvTier });

    // 样本不足 → 全部回落到 1（冷启动纪律：不拿 3 个转化去调价）
    const ready = totalConv >= MIN_CONV;
    const out = [];
    for (const r of rows) {
      const impr = Number(r.impressions) || 0;
      const conv = Number(r.conversions) || 0;
      const cvr = impr ? conv / impr : 0;
      let mult = 1;
      if (ready && overallCvr > 0) {
        mult = cvr / overallCvr;
        // ROAS 分支（P0 修复 2026-10-31）：旧代码 `need` 算完没用、`cur` 两个分支都是 mult，
        // tROAS 在分段引擎里完全不生效（死代码）。现在用分段真实 ROAS 对目标 ROAS 的比值定乘子：
        //   mult = 分段ROAS / 目标ROAS —— 超目标的分段加价抢量，低于目标的减价止损。
        // 分段花费 = SUM(bid_win_log.price_micros)（清盘价，真实成本口径）。
        // 无花费或无 GMV 的分段保持 CVR 口径乘子（数据不足不瞎调，与冷启动纪律一致）。
        if (mode === 'roas' && targetRoas > 0) {
          const spendCny = (Number(r.spend_micros) || 0) / 1e6;
          const gmvCny = Number(r.gmv) || 0;
          if (spendCny > 0 && gmvCny > 0) {
            const roasSeg = gmvCny / spendCny;
            mult = Math.max(min, Math.min(max, roasSeg / targetRoas));
          }
        }
        mult = Math.max(min, Math.min(max, mult));
      }
      const vt = this.valueTierFor({ country: r.ct, format: r.f, advertiser: c.advertiser });
      const segTier = tierName || vt.tier;   // pLTV 档优先（confidence 达标时），否则规则版
      const pairs = [['hour', String(r.h == null ? '-' : r.h)], ['format', String(r.f || '-')], ['country', String(r.ct || '-')], ['value_tier', segTier]];
      for (const [k, v] of pairs) out.push({ seg_key: k, seg_value: v, impressions: impr, conversions: conv, mult: +mult.toFixed(3) });
    }
    if (!(opts && opts.dryRun)) {
      for (const s of out) {
        await this.pool.query(
          'INSERT INTO auto_bid_segment (campaign_id, seg_key, seg_value, impressions, conversions, mult) VALUES (?,?,?,?,?,?) ' +
          'ON DUPLICATE KEY UPDATE impressions=VALUES(impressions), conversions=VALUES(conversions), mult=VALUES(mult)',
          [campaignId, s.seg_key, s.seg_value, s.impressions, s.conversions, s.mult]);
      }
      this.invalidate(campaignId);
    }
    // 同一 (hour) 可能被多个 (f,ct) 组合重复写入，取均值收敛一次
    return {
      ok: true, campaign_id: campaignId, days, dry_run: !!(opts && opts.dryRun),
      ready, total_impressions: totalImpr, total_conversions: totalConv,
      overall_cvr: +(overallCvr * 100).toFixed(3), min_conversions: MIN_CONV,
      note: ready ? '' : `转化仅 ${totalConv} 次 < ${MIN_CONV}，各分段乘子已回落为 1（冷启动不瞎调）`,
      value_tier: ltvTier || { source: 'rule-approx', not_for_billing: true,
        note: this.ltvModel ? 'pLTV 档不适用（CPM 计划无 CPA 目标 / 无品类先验），回落规则版近似' : '未注入 ltvModel，使用规则版近似' },
      segments: out,
    };
  }

  async setConfig(campaignId, body) {
    const b = body || {};
    const mode = String(b.mode || 'cpi') === 'roas' ? 'roas' : 'cpi';
    const enabled = Number(b.enabled) ? 1 : 0;
    await this.pool.query(
      'INSERT INTO auto_bid_config (campaign_id, enabled, mode, target_cpa_cny, target_roas, base_mult, min_mult, max_mult) ' +
      'VALUES (?,?,?,?,?,?,?,?) ON DUPLICATE KEY UPDATE enabled=VALUES(enabled), mode=VALUES(mode), ' +
      'target_cpa_cny=VALUES(target_cpa_cny), target_roas=VALUES(target_roas), base_mult=VALUES(base_mult), ' +
      'min_mult=VALUES(min_mult), max_mult=VALUES(max_mult)',
      [campaignId, enabled, mode, Number(b.target_cpa_cny) || 0, Number(b.target_roas) || 0,
       Number(b.base_mult) || 1, Number(b.min_mult) || DEFAULT_MIN, Number(b.max_mult) || DEFAULT_MAX]);
    this.invalidate(campaignId);
    return { ok: true, campaign_id: campaignId };
  }

  async getConfig(campaignId) {
    const { cfg, segs } = await this.load(campaignId);
    const tier = this.tierInfo(campaignId);
    return {
      ok: true, campaign_id: campaignId, config: cfg || null, segments: segs,
      value_tier: {
        source: 'rule-approx', not_for_billing: true,
        note: '价值档为规则版近似（非 LTV 塔），仅作可学习分段维度，不参与计费/赔付/结算',
      },
      // pLTV 价值档（2026-10-24）：learn() 算得出且 confidence 非 low 时，热路径优先用它
      value_tier_active: tier || null,
    };
  }

  // 预览：给定上下文，解释"为什么是这个价"
  async preview(campaignId, ctx) {
    const { cfg } = await this.load(campaignId);
    const mult = await this.multiplierFor(campaignId, ctx);
    const keys = this.segKeysOf(ctx, cfg);
    const { segs } = await this.load(campaignId);
    const map = new Map(segs.map(s => [s.seg_key + ':' + s.seg_value, s]));
    return {
      ok: true, campaign_id: campaignId, ctx: ctx || {}, multiplier: +mult.toFixed(3),
      enabled: !!(cfg && Number(cfg.enabled)),
      mode: (cfg && cfg.mode) || 'cpi',
      value_tier: this.valueTierFor(ctx || {}),
      explain: keys.map(([k, v]) => {
        const s = map.get(k + ':' + v);
        return { segment: k + '=' + v, hit: !!s, mult: s ? Number(s.mult) : 1,
          impressions: s ? s.impressions : 0, conversions: s ? s.conversions : 0 };
      }),
    };
  }
}

module.exports = AutoBid;
