'use strict';
/**
 * category_affinity.js —— 品类亲和度（数据驱动，替代 CATEGORY_GRAPH 的人工边权）
 * ---------------------------------------------------------------------------
 * 为什么必须有这个模块：
 *   CATEGORY_GRAPH 里的 0.30 / 0.45 / 0.70 / 0.92 全是按语义拍的先验，没有任何真实
 *   成交/转化数据支撑，却曾经被直接乘进排序分（bid_kernel 的 catEdge）。用户质疑得对：
 *   「没有依据的数字不该决定谁赢」。
 *
 * 现在的分工（一句话）：【准入靠规则，排序靠引擎】
 *   · CATEGORY_GRAPH 的数值只在 server.js 的 catAdjacency() 里被折算一次成
 *     「允许邻接 / 不允许邻接」的 0|1，不再流向排序；它是可审计的业务约束
 *     （游戏广告不投金融资讯），不是权重。
 *   · 排序不再乘任何品类权重：cold start 一律中性 1.0，完全由出价 / eCPM′ / 相关性决定。
 *   · 只有积累了足够真实样本、且显式 CAT_AFFINITY_APPLY=1 时，才用本模块从
 *     bid_win_log × conv_log 统计出来的经验 lift 参与排序——那是数据说话，不是人说话。
 *
 * 数据来源（唯一）：近 30 天可信胜出行，谓词统一取 trusted_sample.WIN_FILTER
 *   （真实/计费/非压测主体），按请求侧生效品类并集(r.cats) × 计划品类(c.app_category)
 *   统计曝光与转化。⚠ 这里曾自己写三条 COALESCE 条件，7 天 223 条 p1p3-* 压测流量
 *   被算进「真实曝光」，与门槛看板口径不一致；禁止再复制谓词。
 *   以全局基率做贝叶斯平滑，样本 < SAMPLE_MIN 的品类对一律不采纳。
 * 热路径零 I/O：pair() 只读内存 Map；refresh() 由定时任务 / 快照端点触发。
 */
const SAMPLE_MIN = 200;      // 单个品类对至少 200 次真实曝光才允许用经验值
const PRIOR = 20;            // 平滑先验强度（单位是"等效曝光数"，不是权重系数）
const TTL_MS = 5 * 60 * 1000;
const DAYS = 30;
// 放行闸门（需求 R2）：env 只表达「想开」，基线签收才表达「授权开」。
// 两道缺一不可：品类对样本达标（pair() 的 ready 判定）+ 基线把 cat_affinity 签成 active。
const releaseGate = require('./release_gate');
const { WIN_FILTER } = require('./trusted_sample');
const APPLY = process.env.CAT_AFFINITY_APPLY === '1' && releaseGate.allow('cat_affinity');

let pool = null;
let pairs = new Map();       // 'ctx|camp' -> { imp, conv, affinity }
let stat = { refreshed_at: 0, impressions: 0, conversions: 0, base_cvr: 0, pairs: 0, ready_pairs: 0, source: 'none' };
let refreshing = null;

function attachPool(p) { pool = p; }
function isApply() { return APPLY; }

function pairKey(a, b) { return String(a) + '|' + String(b); }

async function refresh(force) {
  if (!pool) return stat;
  if (refreshing) return refreshing;
  if (!force && stat.refreshed_at && Date.now() - stat.refreshed_at < TTL_MS) return stat;
  refreshing = (async () => {
    // ⚠ cats（请求侧生效品类并集）在 bid_req_log，不在 bid_win_log（后者固定 23 列无此列）。
    // 第一版直接写 w.cats → SQL 报错被 catch 吞掉 → 亲和度永远空壳，实测 impressions=0。
    // 经 req_id 关联请求日志取品类，才是真实的「这次流量的品类 × 哪个品类的计划赢了」。
    const [rows] = await pool.query(`
      SELECT r.cats AS ctx_cats, c.app_category AS camp_cat,
             COUNT(*) AS imp,
             SUM(CASE WHEN v.imp_id IS NULL THEN 0 ELSE 1 END) AS conv
        FROM bid_win_log w
        JOIN bid_req_log r ON r.req_id = w.req_id
        JOIN adv_campaign c ON c.id = w.campaign_id
        LEFT JOIN (SELECT DISTINCT imp_id FROM conv_log
                    WHERE type = 'conversion' AND imp_id IS NOT NULL AND imp_id <> '') v
               ON v.imp_id = w.imp_id
       WHERE w.created_at >= NOW() - INTERVAL ${DAYS} DAY
         AND ${WIN_FILTER}
         AND r.cats IS NOT NULL AND r.cats <> ''
         AND c.app_category IS NOT NULL AND c.app_category <> ''
       GROUP BY r.cats, c.app_category`).catch(() => [[]]);

    const acc = new Map();
    let totImp = 0, totConv = 0;
    const split = s => String(s || '').toLowerCase().split(',')
      .map(x => x.trim()).filter(x => x && x !== 'all');
    for (const r of (rows || [])) {
      const imp = Number(r.imp) || 0, conv = Number(r.conv) || 0;
      if (!imp) continue;
      totImp += imp; totConv += conv;
      for (const q of split(r.ctx_cats)) {
        for (const c of split(r.camp_cat)) {
          const k = pairKey(q, c);
          const cur = acc.get(k) || { imp: 0, conv: 0 };
          cur.imp += imp; cur.conv += conv;
          acc.set(k, cur);
        }
      }
    }
    const base = totImp > 0 ? totConv / totImp : 0;
    const next = new Map();
    let ready = 0;
    for (const [k, v] of acc) {
      // 平滑后的相对转化 lift；base=0（尚无转化）时一律中性，绝不编造差异
      const lift = base > 0
        ? (v.conv + PRIOR * base) / (v.imp + PRIOR) / base
        : 1;
      const affinity = Math.max(0.5, Math.min(2, +lift.toFixed(4)));
      const ok = v.imp >= SAMPLE_MIN;
      if (ok) ready++;
      next.set(k, { imp: v.imp, conv: v.conv, affinity, ready: ok });
    }
    pairs = next;
    stat = {
      refreshed_at: Date.now(), impressions: totImp, conversions: totConv,
      base_cvr: +base.toFixed(6), pairs: next.size, ready_pairs: ready,
      source: 'bid_req_log.cats x adv_campaign.app_category x conv_log（经 req_id，近 30 天，trusted_sample.WIN_FILTER 可信样本谓词）',
    };
    return stat;
  })().catch(() => stat).finally(() => { refreshing = null; });
  return refreshing;
}

/**
 * 同步读取一对品类的经验亲和度。热路径只走这里，绝不查库。
 * 默认（CAT_AFFINITY_APPLY!=1）恒返回 1 —— 排序完全交给引擎。
 */
function pair(ctxCats, campCat) {
  if (!APPLY || !pairs.size) return { affinity: 1, source: 'engine_only', samples: 0 };
  const qs = ctxCats instanceof Set ? Array.from(ctxCats)
    : (Array.isArray(ctxCats) ? ctxCats : String(ctxCats || '').split(','));
  const cs = String(campCat || '').toLowerCase().split(',').map(s => s.trim()).filter(s => s && s !== 'all');
  let best = { affinity: 1, source: 'default', samples: 0 };
  for (const q0 of qs) {
    const q = String(q0 || '').toLowerCase().trim();
    if (!q || q === 'all') continue;
    for (const c of cs) {
      const p = pairs.get(pairKey(q, c)) || pairs.get(pairKey(c, q));
      if (!p || !p.ready) continue;
      if (p.affinity > best.affinity) best = { affinity: p.affinity, source: 'empirical', samples: p.imp };
    }
  }
  return best;
}

function affinityOf(ctxCats, campCat) { return pair(ctxCats, campCat).affinity; }

function snapshot() {
  return Object.assign({
    apply: APPLY, sample_min: SAMPLE_MIN, prior_impressions: PRIOR, window_days: DAYS,
    note: APPLY
      ? '已启用经验 lift：仅样本达标的品类对参与排序，其余保持中性 1.0'
      : '默认关闭：排序不乘任何品类权重，完全由引擎（出价 / eCPM′ / 相关性）决定；此处只做观测',
  }, stat);
}

module.exports = { attachPool, refresh, pair, affinityOf, isApply, snapshot, SAMPLE_MIN, PRIOR };
