/**
 * AI 增长看板 · 洞察层（BP §6.9.2① 的"AI"两个字）
 * ================================================================
 * 为什么需要：analytics.html 已经有真实数据（曝光/点击/转化/消耗/GMV），
 * 但它只"把数字摆出来"，没有做三件事：
 *   ① 异常归因：哪个指标掉了、掉在哪个维度上（国家 / 形态 / 时段 / 素材）
 *   ② 建议：给出可执行动作，而不是让人自己看表
 *   ③ 一句结论：把上面的东西压缩成一句话，3 秒能读完
 *
 * 纪律（写死在实现里）：
 *   - 样本不足不下结论：本期曝光 < MIN_IMPR 时返回 insufficient，只说"样本不足"，绝不编造洞察；
 *   - LLM 是可选增强：未配置 / 熔断时全部回落规则结论，页面永不空白；
 *   - 每一条建议都必须带 evidence（依据哪两个数），没有依据的建议不给。
 */

const MIN_IMPR = 100;            // 下结论所需最小曝光
const ANOMALY_PCT = 15;          // 环比跌幅超过 15% 才算异常
const DIMS = { country: 'w.country', ad_format: 'w.ad_format', hour: 'HOUR(w.created_at)' };

class InsightEngine {
  constructor(pool, llm) {
    this.pool = pool;
    this.llm = llm || null;
  }

  // 区间聚合：endOffset/startOffset 为"多少天前"
  async agg(advertiser, endOffset, startOffset, campaignId) {
    const args = [advertiser];
    let extra = '';
    if (campaignId) { extra = ' AND w.campaign_id = ?'; args.push(Number(campaignId)); }
    const [rows] = await this.pool.query(
      `SELECT COUNT(*) AS impressions,
              COALESCE(SUM(w.price_micros),0) AS spend_micros,
              COALESCE(SUM(c.clicks),0) AS clicks,
              COALESCE(SUM(c.conversions),0) AS conversions,
              COALESCE(SUM(c.gmv_micros),0) AS gmv_micros
         FROM bid_win_log w JOIN adv_campaign a ON a.id = w.campaign_id
         LEFT JOIN (SELECT imp_id, SUM(type='click') AS clicks, SUM(type='conversion') AS conversions,
                           SUM(CASE WHEN type='conversion' THEN amount ELSE 0 END) AS gmv_micros
                      FROM conv_log GROUP BY imp_id) c ON c.imp_id = w.imp_id
        WHERE a.advertiser = ? AND w.billable = 1
          AND w.created_at < NOW() - INTERVAL ? DAY
          AND w.created_at >= NOW() - INTERVAL ? DAY` + extra,
      [advertiser, endOffset, startOffset].concat(campaignId ? [Number(campaignId)] : []));
    const r = rows[0] || {};
    const impressions = Number(r.impressions) || 0;
    const clicks = Number(r.clicks) || 0;
    const conv = Number(r.conversions) || 0;
    const spendCny = (Number(r.spend_micros) || 0) / 1e6;
    const gmvCny = (Number(r.gmv_micros) || 0) / 1e6;
    return {
      impressions, clicks, conversions: conv, spend_cny: +spendCny.toFixed(4), gmv_cny: +gmvCny.toFixed(4),
      ctr: impressions ? +(clicks / impressions * 100).toFixed(3) : 0,
      cvr: clicks ? +(conv / clicks * 100).toFixed(3) : 0,
      cpm: impressions ? +(spendCny / impressions * 1000).toFixed(4) : 0,
      ecpi: conv ? +(spendCny / conv).toFixed(4) : 0,
      roas: spendCny ? +(gmvCny / spendCny).toFixed(3) : 0,
    };
  }

  async groupBy(advertiser, dim, endOffset, startOffset) {
    const expr = DIMS[dim];
    if (!expr) return [];
    const [rows] = await this.pool.query(
      `SELECT ${expr} AS k, COUNT(*) AS impressions,
              COALESCE(SUM(w.price_micros),0) AS spend_micros,
              COALESCE(SUM(c.clicks),0) AS clicks,
              COALESCE(SUM(c.conversions),0) AS conversions
         FROM bid_win_log w JOIN adv_campaign a ON a.id = w.campaign_id
         LEFT JOIN (SELECT imp_id, SUM(type='click') AS clicks, SUM(type='conversion') AS conversions
                      FROM conv_log GROUP BY imp_id) c ON c.imp_id = w.imp_id
        WHERE a.advertiser = ? AND w.billable = 1
          AND w.created_at < NOW() - INTERVAL ? DAY
          AND w.created_at >= NOW() - INTERVAL ? DAY
        GROUP BY ${expr} ORDER BY impressions DESC LIMIT 50`,
      [advertiser, endOffset, startOffset]);
    return rows.map(r => ({ key: String(r.k == null ? '-' : r.k), impressions: Number(r.impressions) || 0,
      clicks: Number(r.clicks) || 0, conversions: Number(r.conversions) || 0,
      spend_cny: +((Number(r.spend_micros) || 0) / 1e6).toFixed(4) }));
  }

  pct(cur, prev) {
    if (!prev) return cur > 0 ? 100 : 0;
    return +(((cur - prev) / prev) * 100).toFixed(1);
  }

  // 找某个指标下降时，贡献最大的维度值
  async attribute(advertiser, dim, metric, endOffset, startOffset) {
    const [cur, prev] = await Promise.all([
      this.groupBy(advertiser, dim, endOffset, startOffset),
      this.groupBy(advertiser, dim, startOffset, startOffset * 2),
    ]);
    const pm = new Map(prev.map(r => [r.key, r[metric] || 0]));
    const out = [];
    for (const c of cur) {
      const p = pm.get(c.key) || 0;
      out.push({ dim, value: c.key, cur: c[metric] || 0, prev: p, delta: (c[metric] || 0) - p });
    }
    const totalDrop = out.filter(x => x.delta < 0).reduce((s, x) => s + Math.abs(x.delta), 0);
    out.forEach(x => { x.contribution_pct = totalDrop ? +(Math.abs(x.delta) / totalDrop * 100).toFixed(1) : 0; });
    return out.sort((a, b) => a.delta - b.delta).slice(0, 3)
      .map(x => ({ dim, value: x.value, cur: x.cur, prev: x.prev, delta_pct: this.pct(x.cur, x.prev), contribution_pct: x.contribution_pct }));
  }

  rules(k, cur, prev) {
    const d = {
      impressions: this.pct(cur.impressions, prev.impressions),
      clicks: this.pct(cur.clicks, prev.clicks),
      conversions: this.pct(cur.conversions, prev.conversions),
      spend_cny: this.pct(cur.spend_cny, prev.spend_cny),
      ctr: this.pct(cur.ctr, prev.ctr),
      cvr: this.pct(cur.cvr, prev.cvr),
      cpm: this.pct(cur.cpm, prev.cpm),
      roas: this.pct(cur.roas, prev.roas),
    };
    const anomalies = [];
    const push = async (metric, delta, severity, why, fix) => {
      if (delta <= -ANOMALY_PCT) anomalies.push({ metric, delta_pct: delta, severity, why, fix });
    };
    push('impressions', d.impressions, 'high', '拿到的曝光变少（竞争力或预算下降）', '提高出价或放宽定向；检查预算是否提前花完');
    push('ctr', d.ctr, 'high', '点击率下降（素材疲劳或相关性变差）', '开 A/B 变体并裁掉尾部素材（素材库「效果优选闭环」）');
    push('cvr', d.cvr, 'high', '转化率下降（落地页或受众不匹配）', '检查落地页可达性与加载速度；收紧到高意图受众');
    push('conversions', d.conversions, 'high', '转化量下降', '结合 CTR/CVR 定位：点击掉看出价，点击不掉看落地页');
    push('roas', d.roas, 'high', '投入产出比下降', '对 ROAS 低于目标的计划降档（预算自动调优每日 03:00 已自动执行）');
    return { deltas: d, anomalies };
  }

  buildSuggestions(cur, prev, anomalies, attribution) {
    const s = [];
    const add = (priority, title, action, reason, evidence) => s.push({ priority, title, action, reason, evidence });
    for (const a of anomalies) {
      const attr = (attribution[a.metric] || [])[0];
      const where = attr ? `（主要集中在 ${attr.dim}=${attr.value}，贡献 ${attr.contribution_pct}%）` : '';
      add('P0', a.why, a.fix, `${a.metric} 环比 ${a.delta_pct}%${where}`, `本期 ${cur[a.metric]} vs 上期 ${prev[a.metric]}`);
    }
    // 无异常时给"机会"而非"问题"
    if (!anomalies.length) {
      if (cur.roas >= 1 && cur.impressions > 0) {
        add('P1', '表现稳定，可以放量', '提高预算或开启自动出价（Auto-bid）', `ROAS ${cur.roas}，单位经济为正`, `近 ${cur.impressions} 次曝光，ROAS ${cur.roas}`);
      } else {
        add('P1', '样本或转化不足', '先积累转化样本（≥20 转化）再谈优化', '样本未达判定门槛，任何调整都可能是噪声', `转化 ${cur.conversions} 次`);
      }
    }
    if (cur.cvr === 0 && cur.clicks > 50) {
      add('P0', '有点击没转化', '检查转化回传是否接通（MMP / S2S）', '点击 > 50 但转化为 0，通常是回传断点而不是投放问题', `点击 ${cur.clicks}，转化 ${cur.conversions}`);
    }
    return s;
  }

  async build(opts) {
    const advertiser = String(opts.advertiser || '').trim();
    const days = Math.max(1, Math.min(30, Number(opts.days || 7)));
    const cid = Number(opts.campaign_id || 0) || 0;
    if (!advertiser) return { ok: false, error: 'advertiser required' };

    const cur = await this.agg(advertiser, 0, days, cid);
    const prev = await this.agg(advertiser, days, days * 2, cid);

    if (cur.impressions < MIN_IMPR) {
      return {
        ok: true, advertiser, days, insufficient: true, kpis: cur, deltas: {},
        anomalies: [], attribution: {}, suggestions: [{
          priority: 'P2', title: '样本不足，暂不下结论',
          action: `累计曝光达到 ${MIN_IMPR} 后再看洞察`,
          reason: '样本太小时任何环比都是噪声，看了反而会误导决策',
          evidence: `本期曝光 ${cur.impressions} < ${MIN_IMPR}`,
        }],
        conclusion: `近 ${days} 天曝光 ${cur.impressions} 次，未达洞察门槛（${MIN_IMPR}），暂不给出结论。`,
        source: 'rule',
      };
    }

    const { deltas, anomalies } = await this.rules(cur, prev);
    // 只对真正异常的指标做归因（控制查询量）
    const attribution = {};
    for (const a of anomalies.slice(0, 3)) {
      const metric = a.metric === 'cvr' ? 'conversions' : (a.metric === 'ctr' ? 'clicks' : a.metric);
      const dims = ['country', 'ad_format'];
      const acc = [];
      for (const d of dims) acc.push(...(await this.attribute(advertiser, d, metric, 0, days)));
      attribution[a.metric] = acc.sort((x, y) => y.contribution_pct - x.contribution_pct).slice(0, 3);
    }
    const suggestions = this.buildSuggestions(cur, prev, anomalies, attribution);

    let conclusion = '', source = 'rule';
    const ruleLine = anomalies.length
      ? `${anomalies.map(a => `${a.metric} 环比 ${a.delta_pct}%`).join('、')}；首要动作：${suggestions[0].action}`
      : `各项指标稳定（CTR ${cur.ctr}%、CVR ${cur.cvr}%、ROAS ${cur.roas}），建议：${suggestions[0].action}`;
    if (this.llm && this.llm.ENABLED && typeof this.llm.chat === 'function') {
      try {
        const sys = '你是增长分析师，只输出一句中文结论（不超过 60 字），不要解释、不要列表。';
        const user = `本期: ${JSON.stringify(cur)}；环比: ${JSON.stringify(deltas)}；异常: ${JSON.stringify(anomalies.map(a => a.metric + ' ' + a.delta_pct + '%'))}`;
        const r = await this.llm.chat(sys, user, false);
        if (r && String(r).trim()) { conclusion = String(r).trim().slice(0, 120); source = 'llm'; }
      } catch (e) { /* 熔断 → 回落规则 */ }
    }
    if (!conclusion) conclusion = ruleLine;

    return {
      ok: true, advertiser, days, campaign_id: cid || null, insufficient: false,
      kpis: cur, prev_kpis: prev, deltas, anomalies, attribution, suggestions,
      conclusion, rule_conclusion: ruleLine, source,
    };
  }
}

module.exports = InsightEngine;
