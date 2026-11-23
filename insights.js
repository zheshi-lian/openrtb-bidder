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
const MIN_CONV = 20;             // 下结论所需最小转化（与 §4.4 赔付门槛同一把尺子）
const ANOMALY_PCT = 15;          // 环比跌幅超过 15% 才算异常
const DIMS = { country: 'w.country', ad_format: 'w.ad_format', hour: 'HOUR(w.created_at)' };
// 金额事件白名单（2026-10-25 目标感知口径）：只有这类转化事件的计划才用 GMV/ROAS 评判。
// 免费产品/AI 工具计划的转化事件是产品内深度事件（page_view/deep_unlock/generate_success/t2v_generate…），
// 天然无金额——用 ROAS 去评判会输出"转化未带来收入"的误导结论（走查实测踩中）。
// 口径判定 = 计划配置 + 实际金额双保险：配置全是产品内事件 → engagement；配置了金额事件 → monetary。
const VALUE_EVENTS = new Set(['purchase', 'roe']);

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
                           -- conv_log.amount 口径是【元】（列注释与所有写入方一致），换算成 micros 与 price_micros 对齐：
                           -- 此前直接把元当 micros 再 /1e6，GMV/ROAS 被缩小 100 万倍（2026-10-25 走查实测 ¥26.3 显示为 ¥0）。
                           SUM(CASE WHEN type='conversion' THEN amount*1000000 ELSE 0 END) AS gmv_micros
                      FROM conv_log GROUP BY imp_id) c ON c.imp_id = w.imp_id
        WHERE a.advertiser = ? AND w.billable = 1
          AND (w.is_test = 0 OR w.is_test IS NULL)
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
      ctr: impressions ? +(clicks / impressions * 100).toFixed(2) : 0,
      cvr: clicks ? +(conv / clicks * 100).toFixed(2) : 0,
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
          AND (w.is_test = 0 OR w.is_test IS NULL)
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

  // 目标感知口径：本广告主（或单计划）的在投计划里，转化事件是金额类还是产品内深度类。
  // 查询失败不阻塞洞察（回落 unknown，按旧口径处理）。
  async goalMix(advertiser, campaignId) {
    try {
      const [rows] = await this.pool.query(
        `SELECT conversion_event, COUNT(*) n FROM adv_campaign WHERE advertiser=? AND status=1${campaignId ? ' AND id=?' : ''} GROUP BY conversion_event`,
        campaignId ? [advertiser, Number(campaignId)] : [advertiser]);
      let monetary = 0, engagement = 0;
      (rows || []).forEach(r => {
        const ev = String(r.conversion_event || '').toLowerCase();
        if (VALUE_EVENTS.has(ev)) monetary += Number(r.n) || 0;
        else engagement += Number(r.n) || 0;
      });
      return { goal_type: monetary > 0 ? 'monetary' : (engagement > 0 ? 'engagement' : 'unknown'),
        monetary_campaigns: monetary, engagement_campaigns: engagement };
    } catch (e) { return { goal_type: 'unknown', monetary_campaigns: 0, engagement_campaigns: 0 }; }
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

  rules(cur, prev, engagement) {
    // 2026-11-05 环比基线门控：上期值≤0 时环比无意义（0→N 恒被 pct() 记为 +100%，纯采样噪声）。
    // 返回 null → 前端不画箭头（growth-cards.js loadInsights 对 null 已有处理）。
    // 与"样本不足不下结论"同一条纪律：没有基线就没有环比。
    const pctGated = (c, p) => (Number(p) > 0 ? this.pct(c, p) : null);
    const d = {
      impressions: pctGated(cur.impressions, prev.impressions),
      clicks: pctGated(cur.clicks, prev.clicks),
      conversions: pctGated(cur.conversions, prev.conversions),
      spend_cny: pctGated(cur.spend_cny, prev.spend_cny),
      ctr: pctGated(cur.ctr, prev.ctr),
      cvr: pctGated(cur.cvr, prev.cvr),
      cpm: pctGated(cur.cpm, prev.cpm),
      roas: pctGated(cur.roas, prev.roas),
    };
    const anomalies = [];
    const push = async (metric, delta, severity, why, fix) => {
      if (delta <= -ANOMALY_PCT) anomalies.push({ metric, delta_pct: delta, severity, why, fix });
    };
    push('impressions', d.impressions, 'high', '拿到的曝光变少（竞争力或预算下降）', '提高出价或放宽定向；检查预算是否提前花完');
    push('ctr', d.ctr, 'high', '点击率下降（素材疲劳或相关性变差）', '开 A/B 变体并裁掉尾部素材（素材库「效果优选闭环」）');
    push('cvr', d.cvr, 'high', '转化率下降（落地页或受众不匹配）', '检查落地页可达性与加载速度；收紧到高意图受众');
    push('conversions', d.conversions, 'high', '转化量下降', '结合 CTR/CVR 定位：点击掉看出价，点击不掉看落地页');
    // ROAS 异常只对金额口径计划生效：产品内深度事件计划 ROAS 恒为 0（无金额回传），不是异常
    if (!engagement) push('roas', d.roas, 'high', '投入产出比下降', '对 ROAS 低于目标的计划降档（预算自动调优每日 03:00 已自动执行）');
    return { deltas: d, anomalies };
  }

  // 建议 → 可执行入口（2026-10-24 闭环补断）：洞察层以前只给"动作文字"，
  // 广告主读完还得自己去找那个页面 —— "洞察出不来"的最后一公里。
  // 现在每条建议带 link/link_text 深链到控制台对应工作台（campaign_id 已知时带 ?edit= 直达计划）。
  // 纪律：只做深链与预填，不代替广告主自动改任何投放配置（改配置必须本人确认）。
  linkOf(metric, cid) {
    const edit = cid ? ('?edit=' + cid) : '';
    const L = {
      impressions: ['/campaigns.html' + edit, '去调整计划（出价/定向/预算）→'],
      clicks: ['/campaigns.html' + edit, '去调整计划 →'],
      ctr: ['/creative-experiments.html', '去创意实验台换素材 →'],
      cvr: ['/adv-attribution.html', '去检查归因回传 →'],
      conversions: ['/campaigns.html' + edit, '去调整计划 →'],
      spend_cny: ['/campaigns.html' + edit, '去调整计划 →'],
      roas: ['/campaigns.html' + edit, '去调整预算/出价 →'],
      scale: ['/campaigns.html' + edit, '去提高预算 →'],
      sample: ['/growth-checklist.html', '去完成开投准备 →'],
      tracking: ['/adv-attribution.html', '去接通转化回传 →'],
    };
    return L[metric] || ['/growth-insights.html', '查看增长洞察 →'];
  }

  buildSuggestions(cur, prev, anomalies, attribution, cid, engagement) {
    const s = [];
    // apply_action（2026-10-24 写回路）：建议带 apply_action=budget_tune 时，前端可出
    // "预览执行"按钮走 POST /api/advertiser/insights/apply（默认 dry_run + 审计）。
    // 只有"调预算能解决"的指标才标记；ctr/cvr/sample/tracking 属于素材/回传问题，
    // 自动调预算帮不上忙，保持纯深链，不硬造按钮。
    const BUDGETABLE = new Set(['roas', 'spend_cny', 'scale', 'impressions', 'conversions']);
    const add = (priority, title, action, reason, evidence, linkKey) => {
      const it = { priority, title, action, reason, evidence };
      if (linkKey) {
        const [link, link_text] = this.linkOf(linkKey, cid);
        it.link = link; it.link_text = link_text;
        if (BUDGETABLE.has(linkKey)) it.apply_action = 'budget_tune';
      }
      s.push(it);
    };
    for (const a of anomalies) {
      const attr = (attribution[a.metric] || [])[0];
      const where = attr ? `（主要集中在 ${attr.dim}=${attr.value}，贡献 ${attr.contribution_pct}%）` : '';
      add('P0', a.why, a.fix, `${a.metric} 环比 ${a.delta_pct}%${where}`, `本期 ${cur[a.metric]} vs 上期 ${prev[a.metric]}`, a.metric);
    }
    // 无异常时给"机会"而非"问题"（口径按 goal_type 分流：engagement 计划看转化量，不拿 ROAS 说事）
    if (!anomalies.length) {
      if (engagement) {
        if (cur.conversions > 0 || cur.clicks > 0) {
          add('P1', '深度事件在积累，可以放量', '提高预算或开启自动出价（Auto-bid）', `转化事件 ${cur.conversions} 次、点击 ${cur.clicks} 次，漏斗在转`, `近 ${cur.impressions} 次曝光，转化事件 ${cur.conversions} 次`, 'scale');
        } else {
          add('P1', '样本或转化不足', '先积累转化样本（≥20 转化）再谈优化', '样本未达判定门槛，任何调整都可能是噪声', `转化事件 ${cur.conversions} 次`, 'sample');
        }
      } else if (cur.roas >= 1 && cur.impressions > 0) {
        add('P1', '表现稳定，可以放量', '提高预算或开启自动出价（Auto-bid）', `ROAS ${cur.roas}，单位经济为正`, `近 ${cur.impressions} 次曝光，ROAS ${cur.roas}`, 'scale');
      } else {
        add('P1', '样本或转化不足', '先积累转化样本（≥20 转化）再谈优化', '样本未达判定门槛，任何调整都可能是噪声', `转化 ${cur.conversions} 次`, 'sample');
      }
    }
    if (cur.cvr === 0 && cur.clicks > 50) {
      add('P0', '有点击没转化', '检查转化回传是否接通（MMP / S2S）', '点击 > 50 但转化为 0，通常是回传断点而不是投放问题', `点击 ${cur.clicks}，转化 ${cur.conversions}`, 'tracking');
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
      const [insLink, insLinkText] = this.linkOf('sample', cid);
      const mix0 = await this.goalMix(advertiser, cid);
      return {
        ok: true, advertiser, days, insufficient: true, kpis: cur, deltas: {},
        goal_type: mix0.goal_type,
        anomalies: [], attribution: {}, suggestions: [{
          priority: 'P2', title: '样本不足，暂不下结论',
          action: `累计曝光达到 ${MIN_IMPR} 后再看洞察`,
          reason: '样本太小时任何环比都是噪声，看了反而会误导决策',
          evidence: `本期曝光 ${cur.impressions} < ${MIN_IMPR}`,
          link: insLink, link_text: insLinkText,
        }],
        conclusion: `近 ${days} 天曝光 ${cur.impressions} 次，未达洞察门槛（${MIN_IMPR}），暂不给出结论。`,
        source: 'rule',
      };
    }

    const mix = await this.goalMix(advertiser, cid);
    const engagement = mix.goal_type === 'engagement';
    const { deltas, anomalies } = await this.rules(cur, prev, engagement);
    // 只对真正异常的指标做归因（控制查询量）
    const attribution = {};
    for (const a of anomalies.slice(0, 3)) {
      const metric = a.metric === 'cvr' ? 'conversions' : (a.metric === 'ctr' ? 'clicks' : a.metric);
      const dims = ['country', 'ad_format'];
      const acc = [];
      for (const d of dims) acc.push(...(await this.attribute(advertiser, d, metric, 0, days)));
      attribution[a.metric] = acc.sort((x, y) => y.contribution_pct - x.contribution_pct).slice(0, 3);
    }
    const suggestions = this.buildSuggestions(cur, prev, anomalies, attribution, cid, engagement);

    let conclusion = '', source = 'rule';
    // 口径分流：engagement 计划的结论句不用 ROAS/GMV（它们恒为 0/无意义），
    // 改用"转化事件量 + 单事件成本"——免费产品的优化语言（走查反馈：别把拉活跃说成没收入）。
    const ruleLine = anomalies.length
      ? `${anomalies.map(a => `${a.metric} 环比 ${a.delta_pct}%`).join('、')}；首要动作：${suggestions[0].action}`
      : engagement
        ? `各项指标稳定（CTR ${cur.ctr}%、转化事件 ${cur.conversions} 次${cur.conversions ? '、单事件成本 ¥' + cur.ecpi : ''}），建议：${suggestions[0].action}`
        : `各项指标稳定（CTR ${cur.ctr}%、CVR ${cur.cvr}%、ROAS ${cur.roas}），建议：${suggestions[0].action}`;
    if (this.llm && this.llm.ENABLED && typeof this.llm.chat === 'function') {
      try {
        const sys = '你是增长分析师，只输出一句中文结论（不超过 60 字），不要解释、不要列表。';
        // 口径提示必须进 prompt：engagement 计划（产品内深度事件）拿 ROAS/GMV 说事就是误导
        const caliberHint = engagement
          ? '\n注意：该广告主的转化目标是产品内深度事件（无金额），GMV/ROAS 不适用——结论用转化事件量/CTR/单事件成本表述。'
          : '';
        const user = `本期: ${JSON.stringify(cur)}；环比: ${JSON.stringify(deltas)}；异常: ${JSON.stringify(anomalies.map(a => a.metric + ' ' + a.delta_pct + '%'))}${caliberHint}`;
        const r = await this.llm.chat(sys, user, false);
        if (r && String(r).trim()) { conclusion = String(r).trim().slice(0, 120); source = 'llm'; }
      } catch (e) { /* 熔断 → 回落规则 */ }
    }
    if (!conclusion) conclusion = ruleLine;

    return {
      ok: true, advertiser, days, campaign_id: cid || null, insufficient: false,
      goal_type: mix.goal_type,
      goal_mix: { monetary_campaigns: mix.monetary_campaigns, engagement_campaigns: mix.engagement_campaigns },
      caliber_note: engagement
        ? '口径：转化目标为产品内深度事件（无金额）——按转化量/CVR/单事件成本评判，GMV/ROAS 不适用'
        : null,
      // 事件级回传解释：page_view/深度事件按曝光归因且可多次触发，转化数>点击数是正常现象，不是数据坏了
      cvr_note: cur.conversions > cur.clicks
        ? '转化事件按曝光归因且可多次触发（事件级回传），转化数可以大于点击数——CVR(点击口径) 此时可能 >100%'
        : null,
      kpis: Object.assign({}, cur, { goal_type: mix.goal_type }),
      prev_kpis: prev, deltas, anomalies, attribution, suggestions,
      conclusion, rule_conclusion: ruleLine, source,
    };
  }

  /**
   * AI 任务完成深度 → 广告转化率 相关性（BP §6.9.2① 模块3 的核心：帮开发者优化产品路径）
   * 口径：只统计"有 AI 交互特征"的胜出曝光，按 task_completion_depth 分桶算 CVR，
   *   并算 depth 与"是否转化"的 Pearson 相关 r。
   * 纪律：样本不足（曝光 < MIN_IMPR 或转化 < MIN_CONV）时 insufficient，绝不拿 20 个样本讲趋势。
   */
  async correlation(advertiser, days) {
    const adv = String(advertiser || '').trim();
    const d = Math.max(1, Math.min(90, Number(days || 30)));
    if (!adv) return { ok: false, error: 'advertiser required' };
    let rows = [];
    try {
      [rows] = await this.pool.query(
        `SELECT a.task_completion_depth AS depth, (c.imp_id IS NOT NULL) AS converted
           FROM bid_win_log w
           JOIN adv_campaign ca ON ca.id = w.campaign_id
           JOIN bid_win_ai_feature a ON a.imp_id = w.imp_id
           LEFT JOIN (SELECT DISTINCT imp_id FROM conv_log WHERE type='conversion') c ON c.imp_id = w.imp_id
          WHERE ca.advertiser = ? AND w.billable = 1 AND (w.is_test=0 OR w.is_test IS NULL) AND a.task_completion_depth IS NOT NULL
            AND w.created_at >= NOW() - INTERVAL ? DAY`, [adv, d]);
    } catch (e) { return { ok: false, error: e.message }; }
    const pts = (rows || []).map(r => ({ depth: Number(r.depth) || 0, conv: Number(r.converted) ? 1 : 0 }));
    const totalImp = pts.length;
    const totalConv = pts.reduce((s, p) => s + p.conv, 0);
    const B = 5, buckets = [];
    for (let i = 0; i < B; i++) {
      const lo = i / B, hi = (i + 1) / B;
      const inb = pts.filter(p => p.depth >= lo && (i === B - 1 ? p.depth <= hi + 1e-9 : p.depth < hi));
      const cv = inb.reduce((s, p) => s + p.conv, 0);
      buckets.push({ range: lo.toFixed(1) + '–' + hi.toFixed(1), mid: +((lo + hi) / 2).toFixed(2), impressions: inb.length, conversions: cv, cvr: inb.length ? +((cv / inb.length) * 100).toFixed(2) : 0 });
    }
    let r = null;
    if (totalImp >= 2) {
      const mx = pts.reduce((s, p) => s + p.depth, 0) / totalImp;
      const my = totalConv / totalImp;
      let num = 0, dx = 0, dy = 0;
      for (const p of pts) { const a = p.depth - mx, b = p.conv - my; num += a * b; dx += a * a; dy += b * b; }
      const den = Math.sqrt(dx * dy);
      r = den > 0 ? +(num / den).toFixed(3) : 0;
    }
    const insufficient = totalImp < MIN_IMPR || totalConv < MIN_CONV;
    let conclusion;
    if (insufficient) {
      conclusion = `有 AI 交互特征的胜出曝光仅 ${totalImp} 次、转化 ${totalConv} 次，未达相关性门槛（曝光≥${MIN_IMPR} 且转化≥${MIN_CONV}），暂不下结论。`;
    } else {
      const dir = r > 0.15 ? '正相关' : (r < -0.15 ? '负相关' : '无明显相关');
      conclusion = `AI 任务完成深度与广告转化率呈${dir}（Pearson r=${r}）：` +
        (r > 0.15 ? '任务做得越深的用户越容易转化，建议把广告位放在任务中后段、先引导用户用起来再曝光。'
          : r < -0.15 ? '任务越深转化反而越低，需检查深进度场景的广告是否打扰了核心任务（可下调该阶段频次或换位）。'
            : '深度与转化无稳定关系，优先看国家 / 形态维度的差异。');
    }
    return {
      ok: true, advertiser, days: d, insufficient,
      total_impressions: totalImp, total_conversions: totalConv,
      min_impressions: MIN_IMPR, min_conversions: MIN_CONV,
      buckets, correlation: { r, method: 'pearson', variables: ['task_completion_depth', 'converted'] },
      conclusion, source: 'rule',
      readme: 'task_completion_depth 来自 imp.ext.ai_signals（0=刚进入，1=任务完成）；converted=该曝光是否产生 conversion。仅统计有 AI 特征的胜出曝光；样本不足不下结论。',
    };
  }
}

module.exports = InsightEngine;
