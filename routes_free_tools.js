/* routes_free_tools.js —— 免费工具模块：对外免注册的营销工具接口（2026-10-24 从 server.js 拆出）
 *
 * 定位（拆分口径）：与平台经营数据低耦合的"钩子型"免费工具，用于获客与数据闭环验证；
 *   /api/seo-check（AI 落地页体检）已是独立模块 routes_seo_check.js，本文件承接 /api/public/ecpm-score。
 * 共同纪律：纯计算/只读、不碰敏感数据、刻意不挂鉴权（免注册工具）；拿不到的数据明说，不编造。
 */
'use strict';
const ecpm = require('./ecpm_engine'); // 与平台同款 eCPM' 引擎（Node 模块缓存保证同实例）
const growthLead = require('./growth_lead');

function mount({ app, pool }) {
app.get('/api/public/ecpm-score', async (req, res) => {
  const q = req.query || {};
  const num = (v, d) => (v === undefined || v === '' ? d : Number(v));
  const sku = {
    skuId: 'tool-' + Date.now(),
    bidType: String(q.bidType || 'CPM').toUpperCase(),
    objective: String(q.objective || (String(q.bidType || 'CPM').toUpperCase() === 'CPM' ? 'brand' : 'performance')),
    industry: String(q.industry || ''),
    bid: num(q.bid, 1000),              // CPM=元/千次 · CPC=元/次 · CPA=元/商机
    ltvFactor: num(q.ltv, 1.0),         // 价值预测：LTV 信号（游戏/ROAS）
    gmvFactor: num(q.gmv, 1.0),         // 价值预测：GMV 信号（电商/即时转化）
    svcFactor: num(q.svc, 1.0),         // 服务可信度（SLA/赔付，仅微调 0.9~1.1）
    nSamples: num(q.nSamples, 0),       // 已回流归因样本数（T+30）
    successes: num(q.successes, 0),
    failures: num(q.failures, 0),
    l1: num(q.l1, 0.5), l2: num(q.l2, 0.5), l3: num(q.l3, 0.5), // 三层评测分
  };
  if (q.evalScore !== undefined && q.evalScore !== '') sku.evalScore = Number(q.evalScore); // 直接给合成评测分则优先
  const slot = { ctr: num(q.ctr, 0.12), leadRate: num(q.leadRate, 0.10) };
  const ranked = ecpm.rankCandidates({ cat: q.cat || '' }, [sku], slot, { deterministic: true });
  const r = ranked[0] || {};
  // 【单位修复】ecpm_engine 内部按「每次曝光」计算（bid/1000），但本工具与页面口径是
  // 「元 / 千次曝光」。之前直接透传，导致 CPM 12 元被显示成 0.012 元/千次（差 1000 倍）。
  const unified = (Number(r.unifiedEcpm) || 0) * 1000;
  const prime = (Number(r.ecpmPrime) || 0) * 1000;
  res.json({
    ok: true,
    ecpmPrime: +prime.toFixed(4),         // 排序分 = 质量度(自适应) × 折算出价（元/千次）
    pEffect: r.pEffect,                   // 效果预测（贝叶斯融合，冷启动先验+行为数据）
    quality: r.quality,                   // 自适应质量度（效果×价值×可信度，无量纲）
    value: r.value,                       // 价值预测（按目标/行业，品牌=1）
    trust: r.trust,                       // 服务可信度（微调 0.9~1.1）
    unifiedEcpm: +unified.toFixed(4),     // 折算到"每千次曝光"的期望收入
    alpha: +ecpm.alpha(sku.nSamples).toFixed(3), // 先验权重：样本越多，真实效果越接管
    coldStart: !!r.cold,
    estRange: [+(unified * 0.8).toFixed(3), +(unified * 1.25).toFixed(3)],
    note: "eCPM' = 质量度(效果预测×价值预测×服务可信度) × 折算出价；质量度按出价目标与行业自适应（与平台同款引擎，纯预估，非收益承诺）。",
  });
});

// 真实胜出价分位（打分器结果页的"同品类分位"钩子）：公开只读，来自 bid_win_log 真实竞胜记录。
// 样本不足时 thin=true，页面不得显示分位对比——拿不到的数据明说，不编造。
app.get('/api/public/ecpm-benchmark', async (req, res) => {
  try {
    const b = await growthLead.formatBenchmark(pool, (req.query || {}).format);
    res.json({ ok: true, ...b,
      disclaimer: (b && b.thin)
        ? '该形态近 ' + (b.window_days || 90) + ' 天竞胜样本不足，暂不提供分位对比。'
        : '来自平台近 ' + (b.window_days || 90) + ' 天真实竞胜记录（不含测试流量）；样本仍在积累，仅供参考，不是收益承诺。' });
  } catch (e) { res.status(500).json({ ok: false, error: e.message }); }
});
}

module.exports = { mount };
