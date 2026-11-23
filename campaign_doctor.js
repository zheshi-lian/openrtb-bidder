/**
 * CampaignDoctor —— 投放体检 · TCPL 决策树（对标 ads 技能 meta-decision-system）
 * ================================================================
 * 为什么：budget_tuner 只有「ROAS 达标扩 / 不达标止损」一条轴，CPA 飙了它只会说"问题"；
 *   广告主真正问的是「这条计划该杀该留该扩」——那需要一把锚点尺子 + 有序的门，
 *   而不是看哪个指标不顺眼。本模块把决策从"凭感觉"变成"做算术"。
 *
 * 锚点 TCA（target cost per acquisition，单位：元/转化；技能里的 TCPL 在本平台的对应物）：
 *   ① deal-math：有金额回传且计划设了 target_roas → 保本 CPA = AOV / target_roas
 *      （AOV = 近 30 天带金额转化的均值；ROAS=1 时的 CPA 即保本线，除以目标 ROAS 得目标线）
 *   ② history：近 30 天实际 CPA × 0.8（技能口径：靠运营清理自然可拿 20% 改善）
 *   ③ 两者都有取更紧的（更小者）；都没有 → unanchored，只给 WAIT，绝不编一个锚点出来。
 *
 * 门（按序短路，首个触发即下结论——与技能 Stage1→Stage2 顺序一致）：
 *   SPEND_GATE    终身消耗 < 3× anchor → WAIT。3× 门槛 ≈ 95% 置信（2× 有 13% 假阴性，
 *                 5× 白花钱）；"CPA 飙了"先看样本，是提问不是判决。
 *   ZERO_CONV     近 14 天消耗 ≥ 3× anchor 且转化为 0 → KILL（换钩子/视觉重来，别迭代死概念）。
 *   LOW_DELIVERY  终身消耗 ≥ 1× anchor 且近 7 天日均消耗 < 日预算 × 30% → 竞不过拍：
 *                 提出价 / 放宽定向 / 换素材（技能 fair-share 的计划级类比；门槛取 30% 而非
 *                 广告位级的 50%——计划花不动自己预算三成已说明竞价环节在拒绝，别误伤健康小量计划）。
 *   COST          CPA ≤ anchor → SCALE 候选（学习期 gate：近 7 天转化 < 50 → 先攒学习期再扩）；
 *                 CPA ≤ 1.5× anchor → KEEP（正常波动）；> 1.5× anchor → KILL（结构性差，不是噪声）。
 *   ROAS 叠加（有金额回传才参与，阈值与 budget_tuner 完全一致，两边不打架）：
 *                 roas ≥ target×1.2 → SCALE；roas < target×0.7 → STOP_LOSS。
 *
 * 疲劳信号（不短路，只标 flag，技能"其他信号"节）：CTR 环比上周 -20%+；CPM 环比上周 +30%+。
 * 频次带（cold 2.5/4.0）暂缺：bid_win_log 无设备维度，算不出真实频次——设备画像接入后补。
 * 素材密度检查（技能 ad-count ceiling）：ceiling = 日预算×14 / (2×anchor)，
 *   在投素材数超过它 = 每条素材 14 天里喂不到 2× anchor，谁都不会被公平判读 → 标 TEST_STARVED。
 *
 * 纪律：只读不写——本模块不做任何配置修改；KILL/STOP_LOSS 只给建议与深链，
 *   真改预算走 budget-tune（有阶梯护栏 + 审计），真杀计划由广告主在计划页操作。
 */

const WIN_DAYS = 14;          // 主窗口（技能：rolling 14-day data）
const LEARN_CONV_WEEK = 50;   // 学习期出关线：约 50 转化/周（技能 Advantage+ 门槛）

class CampaignDoctor {
  constructor(pool) { this.pool = pool; }

  async metricsByDays(cid, days, offsetDays) {
    const [rows] = await this.pool.query(
      `SELECT COUNT(*) AS impressions, COALESCE(SUM(w.price_micros),0)/1e6 AS spend_cny
         FROM bid_win_log w WHERE w.campaign_id=? AND w.billable=1 AND (w.is_test=0 OR w.is_test IS NULL)
           AND w.created_at < NOW() - INTERVAL ? DAY
           AND w.created_at >= NOW() - INTERVAL ? DAY`,
      [cid, offsetDays + days, offsetDays]);
    const [ev] = await this.pool.query(
      `SELECT SUM(type='click') AS clicks, SUM(type='conversion') AS conv_n,
              COALESCE(SUM(CASE WHEN type='conversion' THEN amount ELSE 0 END),0) AS revenue_cny,
              SUM(type='conversion' AND amount > 0) AS conv_with_amount
         FROM conv_log WHERE campaign_id=?
           AND created_at < NOW() - INTERVAL ? DAY
           AND created_at >= NOW() - INTERVAL ? DAY`,
      [cid, offsetDays + days, offsetDays]);
    const r = rows[0] || {}, e = ev[0] || {};
    return {
      impressions: Number(r.impressions) || 0,
      spend_cny: Number(r.spend_cny) || 0,
      clicks: Number(e.clicks) || 0,
      conversions: Number(e.conv_n) || 0,
      revenue_cny: Number(e.revenue_cny) || 0,
      conv_with_amount: Number(e.conv_with_amount) || 0,
    };
  }

  async lifetime(cid) {
    const [rows] = await this.pool.query(
      `SELECT COALESCE(SUM(price_micros),0)/1e6 AS spend_cny, MIN(created_at) AS first_ts
         FROM bid_win_log w WHERE w.campaign_id=? AND w.billable=1 AND (w.is_test=0 OR w.is_test IS NULL)`, [cid]);
    const r = rows[0] || {};
    const days = r.first_ts ? Math.max(1, Math.ceil((Date.now() - new Date(r.first_ts).getTime()) / 86400000)) : 0;
    return { spend_cny: Number(r.spend_cny) || 0, age_days: days };
  }

  // 锚点解析：deal-math 与 history 取更紧者；都不可得则 unanchored
  async resolveAnchor(c) {
    const win30 = await this.metricsByDays(c.id, 30, 0);
    const candidates = [];
    if (win30.conv_with_amount > 0 && Number(c.target_roas) > 0) {
      const aov = win30.revenue_cny / win30.conv_with_amount;
      const t = Number(c.target_roas);
      if (aov > 0 && t > 0) candidates.push({ method: 'deal_math', value: aov / t,
        note: `保本 CPA = AOV ¥${aov.toFixed(2)} / 目标ROAS ${t}` });
    }
    if (win30.conversions > 0 && win30.spend_cny > 0) {
      candidates.push({ method: 'history', value: (win30.spend_cny / win30.conversions) * 0.8,
        note: `近30天 CPA ¥${(win30.spend_cny / win30.conversions).toFixed(2)} × 0.8` });
    }
    if (!candidates.length) return { value: 0, method: 'unanchored', note: '既无金额回传+目标ROAS，也无足够转化史——先接通回传或积累转化' };
    candidates.sort((a, b) => a.value - b.value);
    return { value: +candidates[0].value.toFixed(2), method: candidates[0].method, note: candidates[0].note };
  }

  async diagnose(c) {
    const [lt, w14, w7, prev7, anchor] = await Promise.all([
      this.lifetime(c.id),
      this.metricsByDays(c.id, WIN_DAYS, 0),
      this.metricsByDays(c.id, 7, 0),
      this.metricsByDays(c.id, 7, 7),
      this.resolveAnchor(c),
    ]);
    const budgetCny = Number(c.budget_micros || 0) / 1e6;
    const cpa = w14.conversions > 0 ? w14.spend_cny / w14.conversions : 0;
    const ctr = w14.impressions ? w14.clicks / w14.impressions * 100 : 0;
    const prevCtr = prev7.impressions ? prev7.clicks / prev7.impressions * 100 : 0;
    const cpm = w14.impressions ? w14.spend_cny / w14.impressions * 1000 : 0;
    const prevCpm = prev7.impressions ? prev7.spend_cny / prev7.impressions * 1000 : 0;

    const out = {
      campaign_id: c.id, name: c.name || ('计划 #' + c.id), status: c.status,
      age_days: lt.age_days, budget_cny: +budgetCny.toFixed(2),
      anchor, window: { days: WIN_DAYS, impressions: w14.impressions, clicks: w14.clicks,
        conversions: w14.conversions, spend_cny: +w14.spend_cny.toFixed(2), cpa: +cpa.toFixed(2), ctr: +ctr.toFixed(3), cpm: +cpm.toFixed(4) },
      lifetime_spend_cny: +lt.spend_cny.toFixed(2),
      verdict: 'WAIT', action: '', reason: '', fix: '', link: '', link_text: '',
      flags: [],
    };

    // 疲劳 / 密度 flag（不短路）
    if (prevCtr > 0 && (ctr - prevCtr) / prevCtr <= -0.20) out.flags.push({ key: 'FATIGUE_CTR',
      msg: `CTR ${ctr.toFixed(2)}% 较上周 ${prevCtr.toFixed(2)}% 掉 ${(Math.abs((ctr - prevCtr) / prevCtr) * 100).toFixed(0)}%（≥20% 预警线）——素材疲劳，准备换执行不打概念` });
    if (prevCpm > 0 && (cpm - prevCpm) / prevCpm >= 0.30) out.flags.push({ key: 'FATIGUE_CPM',
      msg: `CPM ¥${cpm.toFixed(2)} 较上周 ¥${prevCpm.toFixed(2)} 涨 ${((cpm - prevCpm) / prevCpm * 100).toFixed(0)}%（≥30% 领先指标，CTR 还没掉它先动）` });

    if (anchor.value > 0) {
      const nAds = Number(c.active_creatives) || 0;
      const ceiling = budgetCny > 0 && anchor.value > 0 ? Math.floor(budgetCny * 14 / (2 * anchor.value)) : 0;
      if (ceiling > 0 && nAds > ceiling) out.flags.push({ key: 'TEST_STARVED',
        msg: `在投素材 ${nAds} 条 > 密度上限 ${ceiling}（=日预算¥${budgetCny.toFixed(0)}×14 / 2×锚点¥${anchor.value}）：每条素材都喂不饱，谁都得不到公平判读——先杀再上新` });
    }

    // ── 决策门（按序短路）──
    if (anchor.value <= 0) {
      out.verdict = 'WAIT';
      out.reason = '锚点未建立（无金额回传+目标ROAS，也无 30 天转化史）';
      out.action = '先让决策有尺子：接通带金额的转化回传，或设 target_roas；期间只看 CTR/CVR 趋势别动预算';
      out.link = '/adv-attribution.html'; out.link_text = '去接通归因回传 →';
    } else if (lt.spend_cny < 3 * anchor.value) {
      out.verdict = 'WAIT';
      out.reason = `数据门未过：终身消耗 ¥${lt.spend_cny.toFixed(2)} < 3×锚点 ¥${(3 * anchor.value).toFixed(2)}（3× ≈ 95% 置信，提前判会放大假阳性）`;
      out.action = '继续投放攒样本，期间不改素材不改预算';
      out.link = '/growth-monitor.html'; out.link_text = '去投放监控盯进度 →';
    } else if (w14.spend_cny >= 3 * anchor.value && w14.conversions === 0) {
      out.verdict = 'KILL';
      out.reason = `近 ${WIN_DAYS} 天花 ¥${w14.spend_cny.toFixed(2)}（≥3×锚点）零转化——5% 概率事件没发生，概念本身有问题`;
      out.action = '换钩子/视觉重来（别迭代死概念）；新钩子从语料库评论里的真实异议找';
      out.link = '/creative-batch.html'; out.link_text = '去批量产新钩子 →';
    } else if (lt.spend_cny >= anchor.value && budgetCny > 0 && (w7.spend_cny / 7) < budgetCny * 0.3) {
      out.verdict = 'LOW_DELIVERY';
      out.reason = `花得动过（终身 ≥1×锚点）但近 7 天日均 ¥${(w7.spend_cny / 7).toFixed(2)} < 日预算 ¥${budgetCny.toFixed(2)} 的 30%——竞价环节在拒绝你`;
      out.action = '提出价 / 放宽定向 / 换素材竞争力；确认不是预算被同时段计划分走';
      out.link = '/campaigns.html?edit=' + c.id; out.link_text = '去调出价与定向 →';
    } else if (cpa > 0 && cpa <= anchor.value) {
      const conv7 = w7.conversions;
      if (conv7 < LEARN_CONV_WEEK) {
        out.verdict = 'SCALE_READY';
        out.reason = `CPA ¥${cpa.toFixed(2)} ≤ 锚点 ¥${anchor.value}（达标），但近 7 天转化 ${conv7} < ${LEARN_CONV_WEEK}（学习期未出关）`;
        out.action = `别大扩：先攒到周转化 ${LEARN_CONV_WEEK}；期间预算最多 +20%/5天`;
        out.link = '/growth-workbench.html'; out.link_text = '去预算调优台小步扩 →';
      } else {
        out.verdict = 'SCALE';
        out.reason = `CPA ¥${cpa.toFixed(2)} ≤ 锚点，且周转化 ${conv7} ≥ ${LEARN_CONV_WEEK}（学习期已出关）`;
        out.action = '+20% 每 5 天扩量（单次 ≤+20%，绝不 +30%+）；扩后 CPA > 1.5×锚点立即回撤 20–30%';
        out.link = '/growth-workbench.html'; out.link_text = '去预算调优台扩量 →';
      }
    } else if (cpa > 0 && cpa <= 1.5 * anchor.value) {
      out.verdict = 'KEEP';
      out.reason = `CPA ¥${cpa.toFixed(2)} 在 1–1.5× 锚点带内（正常波动区间，¥${anchor.value}–¥${(1.5 * anchor.value).toFixed(2)}）`;
      out.action = '再观察一周；同时准备 2–3 条迭代素材候补（换杀不空窗）';
      out.link = '/creative-experiments.html'; out.link_text = '去实验台备迭代 →';
    } else if (cpa <= 0) {
      // 窗口零转化但窗口消耗没到 3× 锚点（消耗是旧账）：还不够判死，先怀疑回传
      out.verdict = 'WATCH';
      out.reason = `近 ${WIN_DAYS} 天窗口内零转化（窗口消耗 ¥${w14.spend_cny.toFixed(2)}，未达 3×锚点 ¥${(3 * anchor.value).toFixed(2)}，不够判死）`;
      out.action = '先查转化回传是否接通、消耗速度是否正常；别急着杀也别急着扩';
      out.link = '/adv-attribution.html'; out.link_text = '去检查归因回传 →';
    } else {
      out.verdict = 'KILL';
      out.reason = `CPA ¥${cpa.toFixed(2)} > 1.5× 锚点 ¥${(1.5 * anchor.value).toFixed(2)}——结构性差，不是噪声`;
      out.action = '暂停并换角度；预算挪给达标计划而不是让僵尸继续烧';
      out.link = '/campaigns.html?edit=' + c.id; out.link_text = '去暂停计划 →';
    }

    // ROAS 叠加（口径保护与 budget_tuner 一致：有转化但无金额 → 不参与）
    const targetRoas = Number(c.target_roas) > 0 ? Number(c.target_roas) : 0;
    if (targetRoas > 0 && w14.spend_cny > 0) {
      const roas = w14.revenue_cny / w14.spend_cny;
      out.roas = +roas.toFixed(3); out.target_roas = targetRoas;
      if (w14.revenue_cny > 0) {
        if (roas >= targetRoas * 1.2) out.flags.push({ key: 'ROAS_SCALE',
          msg: `ROAS ${roas.toFixed(2)} ≥ 目标 ${targetRoas}×1.2——预算调优台会按阶梯扩，无需手动` });
        else if (roas < targetRoas * 0.7) out.flags.push({ key: 'ROAS_STOP_LOSS',
          msg: `ROAS ${roas.toFixed(2)} < 目标 ${targetRoas}×0.7——预算调优台会阶梯止损；若连续两周 <0.5×，直接杀计划` });
      } else if (w14.conversions > 0) {
        out.flags.push({ key: 'ROAS_NO_AMOUNT', msg: '有转化但无金额回传，ROAS 口径不成立（激励完播类转化 amount=0）——接 /api/ltv/revenue-event 后恢复判断' });
      }
    }
    return out;
  }

  // limit：单次体检的计划数上限。控制台全量体检用默认 50；
  // Copilot 快照传 10（每条约 8 个聚合查询，对话高频场景别打满）。
  async run(advertiser, limit) {
    const adv = String(advertiser || '').trim();
    if (!adv) return { ok: false, error: 'advertiser required' };
    const cap = Math.max(1, Math.min(50, Number(limit) || 50));
    const [camps] = await this.pool.query(
      `SELECT c.id, c.name, c.budget_micros, c.target_roas, c.status,
              (SELECT COUNT(*) FROM creatives cr WHERE cr.campaign_id=c.id AND cr.creative_status='approved') AS active_creatives
         FROM adv_campaign c WHERE c.advertiser=? AND c.status=1 ORDER BY c.id LIMIT ?`, [adv, cap]);
    const results = [];
    for (const c of (camps || [])) {
      try { results.push(await this.diagnose(c)); }
      catch (e) { results.push({ campaign_id: c.id, name: c.name, error: e.message }); }
    }
    const count = (v) => results.filter(r => r.verdict === v).length;
    return {
      ok: true, advertiser: adv, campaigns: results,
      summary: {
        total: results.length,
        scale: count('SCALE') + count('SCALE_READY'),
        keep: count('KEEP'), kill: count('KILL'), wait: count('WAIT') + count('LOW_DELIVERY'),
      },
      source: 'campaign_doctor / meta-decision-system',
    };
  }
}

module.exports = CampaignDoctor;
