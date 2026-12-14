'use strict';
/**
 * adv_kpi.js —— 广告主 KPI 单一事实源（SSOT）
 * -------------------------------------------------------------------
 * 背景（2026-12-04 P0）：同一个账号「近 7 天」在四个页面出现四个值
 * （报表 9 / 概览 12 / 数据台 16 / 洞察 19），根因是四个端点各自写了一份
 * SQL：窗口（自然日 vs 滚动 24h）、曝光计数（COUNT(*) vs DISTINCT imp_id）、
 * 测试/内部流量过滤（is_test、traffic_class）、作用域（LIKE vs =）、金额字段
 * （price_micros vs adv_ledger.charge_micros）五处独立漂移。
 *
 * 纪律：任何页面要显示「曝光 / 花费 / 点击 / 转化 / GMV / CTR / ROAS」，
 * 必须走本模块，不再在新端点里复制聚合 SQL。
 *
 * 口径（与历史 /api/advertiser/performance 对齐，它是走查最严的那一份）：
 *   窗口     最近 N 个自然日（含今天，截至 NOW()），offset_days=0；
 *   曝光     COUNT(DISTINCT imp_id)，防 DUPLICATE_AUCTION 重复行放大；
 *   花费     SUM(bid_win_log.price_micros)/1e6（成交价口径）；
 *   去污     billable=1 AND is_test=0 AND traffic_class NOT IN ('unknown','internal')；
 *   作用域   adv_campaign.advertiser = ?（精确，不用 LIKE，防 %/_ 通配越域）；
 *   转化     conv_log 按 imp_id 关联，amount 元 ×1e6 对齐 micros。
 * internal 流量仍计费，但单独由 /api/advertiser/performance 的 internal_spend 透出，
 * 不混进主口径 —— 消耗结构透明与口径纯净两头都要。
 */
const DEFAULT_DAYS = 7;
const MAX_DAYS = 90;

function normalizeDays(v, def, max) {
  const n = Number(v);
  const d = Number.isFinite(n) && n > 0 ? Math.floor(n) : (def || DEFAULT_DAYS);
  return Math.min(max || MAX_DAYS, Math.max(1, d));
}

function normalizeOffset(v) {
  const n = Number(v);
  return Math.min(180, Math.max(0, Number.isFinite(n) ? Math.floor(n) : 0));
}

/**
 * 最近 days 个自然日窗口。days/offset 都是服务端钳制后的整数，可安全内插。
 * offset=0 时 INTERVAL -1 DAY 表示「明天 00:00」的上界（MySQL 支持负 interval），
 * 保持与历史 performance/overview/trend 完全一致，避免改窗口边界造成新差异。
 */
function windowWhere(days, offset, alias) {
  const d = normalizeDays(days), o = normalizeOffset(offset), w = alias || 'w';
  return `${w}.created_at >= CURDATE() - INTERVAL ${d - 1 + o} DAY\n` +
    `    AND ${w}.created_at < CURDATE() - INTERVAL ${o - 1} DAY\n` +
    `    AND ${w}.created_at <= NOW()`;
}

/** 胜出行主口径过滤片段。返回 {clause, args}，args[0] 恒为广告主。 */
function winWhere(advertiser, days, offset, alias, campAlias, skipAdv) {
  const w = alias || 'w', a = campAlias || 'a';
  const o = normalizeOffset(offset);
  // allAdvertisers=true 只用于「大盘基准」聚合；其余调用一律带精确广告主作用域。
  let clause = (skipAdv ? '' : `${a}.advertiser = ? AND `) +
    `${w}.billable = 1 AND ${w}.is_test = 0\n` +
    `    AND ${w}.traffic_class NOT IN ('unknown','internal')`;
  if (o > 0 || days != null) clause += '\n    AND ' + windowWhere(days == null ? DEFAULT_DAYS : days, o, w);
  return { clause, args: skipAdv ? [] : [String(advertiser || '')] };
}

const ZERO = {
  impressions: 0, human_impressions: 0, human_share: 0,
  spend_micros: 0, spend_cny: 0, clicks: 0, conversions: 0,
  gmv_micros: 0, gmv_cny: 0,
  ctr: 0, cvr: 0, cvr_clicks: 0, cpc_cny: 0, cpa_cny: 0, cpm_cny: 0, roas: 0,
};

/** 统一聚合。allTime=true 时去掉时间窗口（生命周期累计，供 /api/advertiser/me 使用）。 */
async function kpiOf(pool, opts) {
  const o = opts || {};
  const days = normalizeDays(o.days);
  const offset = normalizeOffset(o.offset);
  const adv = String(o.advertiser || '').trim();
  const base = Object.assign({}, ZERO, {
    advertiser: adv, days, offset_days: offset,
    window: o.allTime ? 'lifetime' : 'natural_days',
  });
  const allAdv = !!o.allAdvertisers;
  if (!pool || (!adv && !allAdv)) return base;

  const wf = winWhere(adv, o.allTime ? null : days, offset, 'w', 'a', allAdv);
  let extra = '';
  const args = wf.args.slice();
  if (o.campaignId) { extra = ' AND w.campaign_id = ?'; args.push(Number(o.campaignId)); }
  const [[r]] = await pool.query(`
    SELECT COUNT(DISTINCT w.imp_id) AS impressions,
           COALESCE(SUM(w.traffic_class='human'),0) AS human_impressions,
           COALESCE(SUM(w.price_micros),0) AS spend_micros,
           COALESCE(SUM(c.clicks),0) AS clicks,
           COALESCE(SUM(c.conversions),0) AS conversions,
           COALESCE(SUM(c.gmv_micros),0) AS gmv_micros
    FROM bid_win_log w FORCE INDEX (idx_cover_wins)
    JOIN adv_campaign a ON a.id = w.campaign_id
    LEFT JOIN (
      SELECT imp_id,
             SUM(type='click') AS clicks,
             SUM(type='conversion') AS conversions,
             SUM(CASE WHEN type='conversion' THEN amount*1000000 ELSE 0 END) AS gmv_micros
      FROM conv_log GROUP BY imp_id
    ) c ON c.imp_id = w.imp_id
    WHERE ${wf.clause}${extra}`, args);

  const imp = Number(r && r.impressions) || 0;
  const human = Number(r && r.human_impressions) || 0;
  const spendM = Number(r && r.spend_micros) || 0;
  const gmvM = Number(r && r.gmv_micros) || 0;
  const clicks = Number(r && r.clicks) || 0;
  const conv = Number(r && r.conversions) || 0;
  const spend = spendM / 1e6, gmv = gmvM / 1e6;
  return Object.assign(base, {
    impressions: imp, human_impressions: human,
    human_share: imp ? +(human / imp * 100).toFixed(2) : 0,
    spend_micros: spendM, spend_cny: +spend.toFixed(4),
    clicks, conversions: conv,
    gmv_micros: gmvM, gmv_cny: +gmv.toFixed(4),
    ctr: imp ? +(clicks / imp * 100).toFixed(3) : 0,
    cvr: imp ? +(conv / imp * 100).toFixed(3) : 0,
    cvr_clicks: clicks ? +(conv / clicks * 100).toFixed(2) : 0,
    cpc_cny: clicks ? +(spend / clicks).toFixed(4) : 0,
    cpa_cny: conv ? +(spend / conv).toFixed(4) : 0,
    cpm_cny: imp ? +(spend / imp * 1000).toFixed(4) : 0,
    roas: spend ? +(gmv / spend).toFixed(4) : 0,
  });
}

module.exports = { normalizeDays, normalizeOffset, windowWhere, winWhere, kpiOf, DEFAULT_DAYS, MAX_DAYS };
