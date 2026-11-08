'use strict';
/**
 * ml_readiness.js —— 模型/数据门槛看板（让「等数据」变成可观测进度条）
 * ---------------------------------------------------------------------------
 * 只读 + 60s 缓存，挂在既有 /api/ml/snapshot 上，不新增端点、不动路由基线。
 * 所有 SQL 都 fail-soft：看板查不动绝不拖垮快照端点，更不影响竞价热路径。
 */
const cache = require('./cache');
const baseline = require('./model_baseline');
const catTax = require('./category_taxonomy');
const affinity = require('./category_affinity');
const featureStore = require('./ml/feature_store');

const TTL_MS = 60 * 1000;
let pool = null, cached = null, cachedAt = 0, running = null;
function attachPool(p) {
  pool = p;
  // 神经校准样本必须和 /api/ml/calibrate 用同一个函数，不能各写一条 SQL 数出两个数。
  try { featureStore.attachPool(p); } catch (e) {}
}

// 可信样本谓词（需求 R3）：单一事实源在 trusted_sample.js，四个计数点共用，禁止各写一份。
// 2026-11-08 数据复核补：p1p3-* 压测域名在 accounts 里都是 account_class='test'，
// 却全过旧的三项条件 → 7 天 223 条压测流量曾被算成可信样本（1848 条里的 12%）。
const trustedSample = require('./trusted_sample');
const TRUSTED_WIN = trustedSample.WIN_FILTER;

// 排除清单与口径说明只从 SSOT 取，禁止在各 gate 里手写第二份。
const SAMPLE_EXCLUDES = trustedSample.EXCLUDES.join('；');

const GATES = [
  { key: 'neural_pairs', label: '神经校准成熟样本', need: 200,
    how: '与 /api/ml/calibrate 同源（feature_store.neuralPairs，14 天窗 / 48h 闭合）；不要用合成样本凑数',
    source: 'feature_store.neuralPairs()（胜出行直读，与校准器同源，SQL 用 WIN_FILTER）',
    excludes: SAMPLE_EXCLUDES, sample_note: trustedSample.NOTE },
  { key: 'v5_labeled', label: 'v5 有标签训练行', need: 1000,
    how: '带 ai_signals 的真实曝光产生转化回流后自然累积',
    source: 'ml_feature_log 按 imp_id JOIN bid_win_log + WIN_FILTER',
    excludes: SAMPLE_EXCLUDES, sample_note: trustedSample.NOTE },
  { key: 'ecpm_shadow', label: 'eCPM′ 影子双跑样本', need: 5000,
    how: 'ECPM_PRIME_RANK 保持 0 双跑；按天 HINCRBY 累计到 Redis（8 天 TTL），多 worker / 重启不归零',
    source: 'cache.shadowStatQuery(ecpm_prime_shadow_same + diff)：Redis 已落盘累计 + 本进程未刷缓冲',
    excludes: '计数器无主体/曝光维度，不适用 DB 可信谓词；Redis 未就绪时回落单 worker 内存视图，快照标 scope=memory_only，不可当全站结论',
    sample_note: trustedSample.NOTE },
  { key: 'focus_conv', label: '聚焦簇可信转化', need: 50,
    how: '把单集解锁 / 激励完播 / 次日留存接进 conv_log 事件字典后由真实客户回流',
    source: 'conv_log JOIN bid_win_log JOIN adv_campaign + WIN_FILTER',
    excludes: SAMPLE_EXCLUDES, sample_note: trustedSample.NOTE },
  { key: 'cat_affinity_ready', label: '品类亲和度可用对', need: 10,
    how: '每个品类对需 ≥200 次真实曝光；不够时排序保持中性 1.0',
    source: 'category_affinity.refresh()（bid_req_log.cats × app_category，SQL 用 WIN_FILTER）',
    excludes: SAMPLE_EXCLUDES + '；空品类 / 样本 <200 的对', sample_note: trustedSample.NOTE },
];

async function one(sql, params) {
  if (!pool) return 0;
  try {
    const [rows] = await pool.query(sql, params || []);
    return Number(rows && rows[0] && rows[0].n) || 0;
  } catch (e) { return 0; }
}

async function build() {
  const aff = await affinity.refresh().catch(() => affinity.snapshot());
  // eCPM′ 影子双跑：改用 Redis 共享计数器（跨 worker / 跨重启累计）。
  // 旧口径只读单进程 M.counters —— cluster 多 worker 各记一份且重启清零，
  // 看板 0/5000 无法区分「没流量」与「刚重启」。查询失败 fail-soft 记 0，绝不拖垮快照。
  let shadow = 0, shadowScope = 'unavailable';
  try {
    const sc = await cache.shadowStatQuery(['ecpm_prime_shadow_same', 'ecpm_prime_shadow_diff'], 7);
    shadow = Number(sc && sc.total) || 0;
    shadowScope = (sc && sc.scope) || 'unavailable';
  } catch (e) { shadowScope = 'unavailable'; }

  // 与校准器同源：直接调 neuralPairs()。第一版自己写 SQL（强制 48h 前闭合）数出 0，
  // 而 /api/ml/calibrate 显示 5 —— 同一指标两个数，正是生产基线要消灭的口径漂移。
  let neural = 0;
  try { neural = Number((await featureStore.neuralPairs()).mature) || 0; } catch (e) { neural = 0; }
  const v5 = await one(`SELECT COUNT(*) n FROM ml_feature_log f
       JOIN bid_win_log w ON w.imp_id = f.imp_id
      WHERE f.feature_version = 'v5' AND f.label_conv IS NOT NULL AND ${TRUSTED_WIN}`);
  const focusCats = (catTax.FOCUS_CLUSTER || []);
  const likeSql = focusCats.length
    ? focusCats.map(() => 'c.app_category LIKE ?').join(' OR ') : '1=0';
  const focusConv = focusCats.length ? await one(
    `SELECT COUNT(*) n FROM conv_log v
       JOIN bid_win_log w ON w.imp_id = v.imp_id
       JOIN adv_campaign c ON c.id = w.campaign_id
      WHERE v.type = 'conversion' AND v.created_at >= NOW() - INTERVAL 30 DAY
        AND ${TRUSTED_WIN} AND (${likeSql})`, focusCats.map(c => '%' + c + '%')) : 0;

  // 媒体自报 cat 诊断：请求侧品类为空的比例。只报 IAB 一级类会让内容型品类
  // 走邻接降级而非严格匹配，这是"计划全就绪却 0 曝光"最常见的隐性原因。
  const reqTotal = await one('SELECT COUNT(*) n FROM bid_req_log WHERE created_at >= NOW() - INTERVAL 7 DAY');
  const reqNoCat = await one(`SELECT COUNT(*) n FROM bid_req_log
      WHERE created_at >= NOW() - INTERVAL 7 DAY AND (cats IS NULL OR cats = '')`);

  const now = {
    neural_pairs: neural, v5_labeled: v5, ecpm_shadow: shadow,
    focus_conv: focusConv, cat_affinity_ready: Number(aff && aff.ready_pairs) || 0,
  };
  const gates = GATES.map(g => Object.assign({}, g, {
    now: now[g.key], ok: now[g.key] >= g.need,
    pct: Math.min(100, Math.round(now[g.key] / g.need * 100)),
  }));
  const base = baseline.checks();
  const bidding = Object.keys(base.baseline.channels).filter(k => base.baseline.channels[k].bidding);
  const missed = gates.filter(g => !g.ok).map(g => `${g.label} ${g.now}/${g.need}`);
  return {
    ok: true,
    verdict: gates.every(g => g.ok) ? 'ready' : (gates.some(g => g.ok) ? 'accumulating' : 'cold_start'),
    // 「安全可运行」≠「能力已就绪」。CORE 全绿只证明前者，不能拿它当投产结论。
    // ⚠ 这里不会因数据达标自动变绿：base.baseline.production_ready 是 model_baseline.js 的
    // 人工签收位。切通道/换权重必须先在基线里把 capabilities 状态改成 active、清空 blockers，
    // 再跑 CORE 护栏复核；否则数据再多也恒为 false（避免「数据够了就自动上线」）。
    production_ready: base.baseline.production_ready && gates.every(g => g.ok),
    gates_ok: gates.every(g => g.ok),
    requires_baseline_signoff: !base.baseline.production_ready,
    blockers: [...base.baseline.blockers, ...missed],
    bidding_channel: bidding[0] || 'lr',
    gates,
    // 数据复核留痕（2026-11-08）：快照里就能看到「这个数排除了什么」，而不是只看进度条。
    // 旧谓词把 p1p3-* 压测域名算成可信样本（7 天 223/1848 条，约占 12%）。
    sample_policy: {
      predicate: 'trusted_sample.js → WIN_FILTER',
      excludes: trustedSample.EXCLUDES,
      note: trustedSample.NOTE,
      product_axis: trustedSample.PRODUCT_NOTE,
      applies_to: ['v5_labeled', 'focus_conv', 'neural_pairs', 'cat_affinity_ready'],
      not_applies_to: ['ecpm_shadow（Redis 共享计数器，无主体/曝光维度；Redis 未就绪时回落单 worker 内存视图）'],
      revised_at: '2026-11-08',
      reason: '免费产品/压测复盘发现 account_class=test 的 p1p3-* 与 demo.* 主体满足旧三项条件',
    },
    baseline: {
      id: base.baseline.id, ok: base.ok, fusion: base.baseline.fusion,
      channels: base.baseline.channels, capabilities: base.baseline.capabilities,
      production_ready: base.baseline.production_ready,
    },
    cat_affinity: affinity.snapshot(),
    diagnostics: {
      shadow_counter: {
        scope: shadowScope, window_days: 7,
        how: 'redis_shared = Redis 已落盘累计 + 本进程未刷缓冲；memory_only = Redis 未就绪，只本 worker 视图',
      },
      cat_self_report: {
        requests_7d: reqTotal, missing_cat_7d: reqNoCat,
        missing_pct: reqTotal ? +(reqNoCat / reqTotal * 100).toFixed(1) : null,
        how: '媒体/SDK 在 imp.ext.cat 或 publishers.cat 自报具体品类（如 cat=short_drama）；只报 IAB 一级类会走邻接降级',
      },
    },
    note: '门槛未达标时引擎自动走安全回落（LR + 中性亲和度 + shadow 双跑）。五个门槛全达标也需人工复核 model_baseline.js 并清空 blockers 才能转可投产；不要为了点亮看板放宽门禁或灌假样本。',
  };
}

async function snapshot(force) {
  if (running) return running;
  if (!force && cached && Date.now() - cachedAt < TTL_MS) return cached;
  running = build().then(r => { cached = r; cachedAt = Date.now(); return r; })
    .catch(() => cached || { ok: false, error: 'readiness_unavailable' })
    .finally(() => { running = null; });
  return running;
}

module.exports = { attachPool, snapshot, GATES };
