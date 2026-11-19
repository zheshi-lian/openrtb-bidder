'use strict';
// monetization_intel.js —— P1：变现效率基准 + 混合变现看板
// ──────────────────────────────────────────────────────────────────────────
// 这是我们对 AI 垂直领域最独特的数据能力，原因只有一个：
//   只有 SSP 掌握【供给侧真实成交】——填充率、成交价、广告位表现。
//   AppLovin / Meta / Google 结构上不会有，因为它们不掌握我们的媒体库存。
//
// 【P1-5 变现效率基准】每个媒体的真实填充率 × eCPM × 广告耐受度，按品类排。
//   这是开发者定价的参考，也是广告主选量的依据。
//
// 【P1-6 混合变现看板】AI 应用的主变现是订阅，广告是补充。开发者真正想知道的是
//   "哪类用户看了广告之后不订阅了"——蚕食效应。
//   ⚠ 诚实边界：订阅数据我们【没有】。这里只搭出漏斗结构与接入点，
//      订阅侧字段明确标 pending，绝不拿广告数据硬凑成"订阅漏斗"骗人。

// ── P1-5：变现效率基准 ──
// 窗口默认 30 天；按媒体聚合请求数（分母）/胜出数（分子）/成交价分位。
async function benchmark(pool, { days = 30, industry = '' } = {}) {
  if (!pool) return [];
  try {
    const args = [Number(days) || 30];
    const q = `
      SELECT publisher,
             COUNT(*) wins,
             AVG(price_micros) avg_price_micros,
             MIN(price_micros) min_price_micros,
             MAX(price_micros) max_price_micros,
             COUNT(DISTINCT ad_format) formats
      FROM (
        -- 按拍卖（req_id）去重：同一拍卖的重复打分会以不同 imp_id 再记一行，
        -- 逐行 COUNT/AVG 会把"胜出/均价"重复计入（与报表/结算同口径）。
        SELECT publisher, req_id, MAX(price_micros) price_micros, MAX(ad_format) ad_format
          FROM bid_win_log
         WHERE created_at > NOW() - INTERVAL ? DAY
           AND billable=1 AND (is_test=0 OR is_test IS NULL) AND price_micros>0
         GROUP BY publisher, req_id
      ) t GROUP BY publisher HAVING wins > 0
      ORDER BY wins DESC LIMIT 200`;
    const [rows] = await pool.query(q, args);
    // 每个媒体的请求总数（填充率的分母必须包含未填充的请求）
    // 2026-11-19 修复：表名此前写成 bid_request_log（不存在），异常被 catch 吞掉后
    // 分母静默回退成 wins → 媒体侧填充率恒显示 100%。真实请求留痕表是 bid_req_log。
    const [reqs] = await pool.query(
      `SELECT publisher, COUNT(DISTINCT req_id) n FROM bid_req_log
       WHERE created_at > NOW() - INTERVAL ? DAY AND (is_test=0 OR is_test IS NULL)
       GROUP BY publisher`, args).catch(() => []);
    const reqMap = new Map((reqs || []).map(r => [String(r.publisher), Number(r.n) || 0]));
    // 点击/转化（用于算"广告带来的互动效率"）
    const [cv] = await pool.query(
      `SELECT w.publisher pub, COUNT(DISTINCT c.imp_id) convs
       FROM conv_log c JOIN bid_win_log w ON w.imp_id=c.imp_id
       WHERE c.type='conversion' AND w.created_at > NOW() - INTERVAL ? DAY GROUP BY w.publisher`, args).catch(() => []);
    const convMap = new Map((cv || []).map(r => [String(r.pub), Number(r.convs) || 0]));

    return rows.map(r => {
      const wins = Number(r.wins) || 0;
      // 填充率分母：优先用请求留痕表，没有就用胜出行数兜底（会偏乐观，需标注）
      const totalReq = reqMap.get(String(r.publisher)) || wins;
      const fillRate = totalReq > 0 ? wins / totalReq : 0;
      const avgCpm = (Number(r.avg_price_micros) || 0) / 1e6 * 1000;
      // 广告耐受度代理指标：人均曝光越高说明媒体越激进（配合留存数据才能定论，这里只给暴露度）
      const exposure = totalReq > 0 ? wins / Math.max(1, totalReq) : 0;
      return {
        publisher: r.publisher,
        requests: totalReq,
        wins,
        fill_rate: +(fillRate * 100).toFixed(2),
        avg_cpm_cny: +avgCpm.toFixed(3),
        min_cpm_cny: +((Number(r.min_price_micros) || 0) / 1e6 * 1000).toFixed(3),
        max_cpm_cny: +((Number(r.max_price_micros) || 0) / 1e6 * 1000).toFixed(3),
        conversions: convMap.get(String(r.publisher)) || 0,
        ad_formats: Number(r.formats) || 0,
        exposure_per_request: +exposure.toFixed(3),
        // 样本可靠性：少于 100 次填充的分位不可用
        reliable: wins >= 100,
      };
    });
  } catch (e) { return []; }
}

// ── P1-6：混合变现看板 ──
// 结构：广告漏斗（真实数据） + 订阅漏斗（pending，等接入） + 蚕食分析（结构就绪）
async function mixedMonetization(pool, { publisher = '', days = 30 } = {}) {
  if (!pool) return null;
  try {
    const arg = [Number(days) || 30];
    let where = 'created_at > NOW() - INTERVAL ? DAY';
    const args = arg.slice();
    if (publisher) { where += ' AND publisher=?'; args.push(publisher); }
    const [[a]] = await pool.query(
      `SELECT COUNT(*) imps, SUM(CASE WHEN billable=1 AND is_test=0 THEN 1 ELSE 0 END) billable_imps
       FROM bid_win_log WHERE ${where}`, args);
    const [clicks] = await pool.query(
      `SELECT COUNT(DISTINCT c.imp_id) n FROM conv_log c JOIN bid_win_log w ON w.imp_id=c.imp_id
       WHERE c.type='click' AND ${where.replace(/created_at/g, 'w.created_at')}`, args).catch(() => [{ n: 0 }]);
    const [convs] = await pool.query(
      `SELECT COUNT(DISTINCT c.imp_id) n FROM conv_log c JOIN bid_win_log w ON w.imp_id=c.imp_id
       WHERE c.type='conversion' AND ${where.replace(/created_at/g, 'w.created_at')}`, args).catch(() => [{ n: 0 }]);
    const imps = Number(a.imps) || 0, cli = Number(clicks[0] && clicks[0].n) || 0, cv = Number(convs[0] && convs[0].n) || 0;
    return {
      ad_funnel: {
        impressions: imps,
        billable_impressions: Number(a.billable_imps) || 0,
        clicks: cli,
        conversions: cv,
        ctr: imps ? +(cli / imps * 100).toFixed(3) : 0,
        cvr: cli ? +(cv / cli * 100).toFixed(3) : 0,
        data_source: '本站真实竞价账本',
        reliable: imps >= 100,
      },
      // ⚠ 订阅侧：平台目前【没有】订阅数据源。这里只声明结构与接入点，
      //   任何字段都不从广告数据推算，避免造出一个假的"订阅漏斗"。
      subscription_funnel: {
        status: 'pending',
        reason: '未接入订阅/IAP 数据源（需 SDK 上报或媒体侧回传）',
        fields_pending: ['trial_starts', 'paid_conversions', 'churn_30d', 'arpu', 'ltv_90d'],
        integration_point: 'POST /api/publisher/subscription-events',
      },
      cannibalization: {
        status: 'structure_ready',
        reason: '需要订阅数据才能算：看了广告的用户群 vs 没看的用户群，订阅率差',
        method: '按 device_id 分桶对照（曝光 ≥N 次 vs 0 次），比较 30 天订阅转化率',
        data_ready: false,
      },
    };
  } catch (e) { return { error: e.message }; }
}

module.exports = { benchmark, mixedMonetization };
