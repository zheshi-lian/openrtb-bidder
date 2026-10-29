/**
 * 报表与观测路由（P0/P1 补齐，2026-10-19）
 * ---------------------------------------------------------------
 * 背景：官网/BP 曾宣称「填充率实时监控（/ssp/bid → Redis → /api/reports/fillrate → analytics.html）」，
 * 但走查实测该端点从未存在（带令牌 404，git 全历史零记录），填充率只能靠 /api/publisher/integrity
 * 的单点数字。这里把缺口补上——数据底座本来就够（bid_req_log=分母、bid_win_log=分子）。
 *
 * 覆盖：
 *   ① 填充率时序  GET /api/reports/fillrate        （媒体实时监控 / 运营总览；管理员可看全站或按域名）
 *   ② Bid Landscape GET /api/advertiser/bid-landscape（同品类成交清盘价分布 → 不同出价的估算胜率）
 *   ③ 动态底价建议 GET /api/publisher/floor-suggest（只读展示热路径正在应用的 EMA 建议底价）
 *
 * 挂载（server.js）：
 *   require('./routes_reports')({ app, pool, security, publisherOrApiKey, resolveAdvScope, pubFloor });
 *
 * 口径纪律：
 *   - 填充率 = 胜出次数 / 竞价请求次数（同一时间窗、同一过滤条件；is_test=0 的真实胜出参与分子）。
 *   - Bid Landscape 是基于「同品类历史成交清盘价」的近似估算（API 响应里显式标注，不参与计费/赔付）。
 *   - 底价建议只读，不写任何配置；热路径的自动底价逻辑保持不变（媒体显式底价永远优先）。
 */
const { cachedJson } = require('./response_cache');
module.exports = function register(ctx) {
  const { app, pool, security, publisherOrApiKey, resolveAdvScope, pubFloor } = ctx || {};
  if (!app || !pool || !security || !publisherOrApiKey) throw new Error('[routes_reports] missing ctx: app/pool/security/publisherOrApiKey');

  const clampInt = (v, lo, hi, d) => {
    const n = Number(v); if (!Number.isFinite(n)) return d;
    return Math.min(hi, Math.max(lo, Math.round(n)));
  };
  // 填充率 = 至少成交一次的拍卖 / 竞价请求。分子分母都按 req_id 去重、分子只算 billable=1：
  // 旧口径用行数相除，重试重放会把同一场拍卖计成多次胜出 → 实测 7 个版位填充率 103%~164%（物理不可能）。
  // 口径修正后仍可能出现胜出>请求（请求日志丢行），此时封顶 100% 并在 raw 字段里保留真实比值 + 异常标记，
  // 既不编造 >100% 的填充率，也不把数据不一致藏起来。
  const fillRaw = (wins, reqs) => (reqs > 0 ? +(wins / reqs).toFixed(4) : null);
  const fillRate = (wins, reqs) => {
    const r = fillRaw(wins, reqs);
    return r == null ? null : +Math.min(1, r).toFixed(4);
  };
  const localLabel = (epochSec) => {
    const d = new Date(epochSec * 1000);
    const p = (x) => String(x).padStart(2, '0');
    return p(d.getMonth() + 1) + '-' + p(d.getDate()) + ' ' + p(d.getHours()) + ':' + p(d.getMinutes());
  };

  // ── ① 填充率时序 ────────────────────────────────────────────────────
  app.get('/api/reports/fillrate', publisherOrApiKey, cachedJson(60000), async (req, res) => {
    try {
      const hours = clampInt(req.query.hours, 1, 168, 24);
      // 桶粒度自适应：≤2h 用 5 分钟、≤24h 用 60 分钟、>24h 用 6 小时，避免前端画 168 个点
      const bucketMin = clampInt(req.query.bucket_min, 1, 360, hours <= 2 ? 5 : (hours <= 24 ? 60 : 360));
      const bucketSec = bucketMin * 60;
      // 媒体账号强制只看自己域名；管理员可指定域名，不指定=全站
      let domain = '';
      if (req.account && req.account.t === 'publisher') domain = String(req.account.s || '').trim();
      else domain = String(req.query.domain || '').trim();
      const auid = String(req.query.ad_unit_id || '').trim();

      const filters = [];
      const args = [];
      if (domain) { filters.push('publisher=?'); args.push(domain); }
      if (auid) { filters.push('ad_unit_id=?'); args.push(auid); }
      const where = filters.length ? (' AND ' + filters.join(' AND ')) : '';

      const [rq] = await pool.query(
        `SELECT FLOOR(UNIX_TIMESTAMP(created_at)/(?))*(?) AS b, COUNT(DISTINCT req_id) n
           FROM bid_req_log WHERE created_at >= NOW() - INTERVAL ? HOUR AND (is_test=0 OR is_test IS NULL)${where}
          GROUP BY b ORDER BY b`, [bucketSec, bucketSec, hours, ...args]);
      const [wn] = await pool.query(
        `SELECT FLOOR(UNIX_TIMESTAMP(created_at)/(?))*(?) AS b, COUNT(DISTINCT req_id) n
           FROM bid_win_log WHERE created_at >= NOW() - INTERVAL ? HOUR AND (is_test=0 OR is_test IS NULL) AND billable=1${where}
          GROUP BY b ORDER BY b`, [bucketSec, bucketSec, hours, ...args]);

      const reqMap = new Map((rq || []).map(x => [Number(x.b), Number(x.n) || 0]));
      const winMap = new Map((wn || []).map(x => [Number(x.b), Number(x.n) || 0]));
      const nowSec = Math.floor(Date.now() / 1000);
      const endBucket = Math.floor(nowSec / bucketSec) * bucketSec;
      const startBucket = endBucket - (Math.ceil(hours * 3600 / bucketSec) - 1) * bucketSec;
      const buckets = [];
      let totReq = 0, totWin = 0;
      for (let b = startBucket; b <= endBucket; b += bucketSec) {
        const r = reqMap.get(b) || 0, w = winMap.get(b) || 0;
        totReq += r; totWin += w;
        buckets.push({ ts: b, t: localLabel(b), requests: r, wins: w, fill_rate: fillRate(w, r) });
      }
      // 近 5 分钟快照 + 告警口径（与 checkAlerts 的「req>20 且 fill<5%」基线保持一致）
      const [[r5]] = await pool.query(`SELECT COUNT(DISTINCT req_id) n FROM bid_req_log WHERE created_at > NOW() - INTERVAL 5 MINUTE AND (is_test=0 OR is_test IS NULL)${where}`, args);
      const [[w5]] = await pool.query(`SELECT COUNT(DISTINCT req_id) n FROM bid_win_log WHERE created_at > NOW() - INTERVAL 5 MINUTE AND (is_test=0 OR is_test IS NULL) AND billable=1${where}`, args);
      const req5 = Number(r5.n) || 0, win5 = Number(w5.n) || 0;
      const fill5 = fillRate(win5, req5);
      const alert = (req5 >= 20 && fill5 != null && fill5 < 0.05)
        ? { level: 'warn', reason: '近 5 分钟填充率 ' + (fill5 * 100).toFixed(1) + '%（阈值 5%，请求 ' + req5 + ' 次）' }
        : { level: 'ok', reason: '' };

      // 广告位明细（媒体自查哪个位没量）
      const [au] = await pool.query(
        `SELECT ad_unit_id,
                (SELECT COUNT(DISTINCT r.req_id) FROM bid_req_log r WHERE r.ad_unit_id = w.ad_unit_id AND r.created_at >= NOW() - INTERVAL ? HOUR AND (r.is_test=0 OR r.is_test IS NULL)${domain ? ' AND r.publisher=?' : ''}) AS requests2,
                COUNT(DISTINCT w.req_id) AS wins
           FROM bid_win_log w
          WHERE w.created_at >= NOW() - INTERVAL ? HOUR AND (w.is_test=0 OR w.is_test IS NULL) AND w.billable=1${where}
          GROUP BY ad_unit_id ORDER BY wins DESC LIMIT 20`, [hours, ...(domain ? [domain] : []), hours, ...args]);
      const byAdUnit = (au || []).map(x => {
        const rq = Number(x.requests2) || 0, wn = Number(x.wins) || 0;
        return {
          ad_unit_id: x.ad_unit_id || '(未标注)',
          requests: rq,
          wins: wn,
          fill_rate: fillRate(wn, rq),
          fill_rate_raw: fillRaw(wn, rq),
          // 胜出多于请求 = 请求日志丢行或仍有重放漏网，报表必须自己招认，而不是给出 164% 的“填充率”
          anomaly: (rq > 0 && wn > rq) ? 'WINS_EXCEED_REQUESTS' : undefined,
        };
      });

      const out = {
        ok: true, generated_at: new Date().toISOString(),
        window: { hours, bucket_min: bucketMin, from: localLabel(startBucket), to: localLabel(endBucket) },
        scope: { domain: domain || '(全站)', ad_unit_id: auid || '' },
        summary: {
          requests: totReq, wins: totWin, fill_rate: fillRate(totWin, totReq),
          fill_rate_raw: fillRaw(totWin, totReq),
          anomaly: (totReq > 0 && totWin > totReq) ? 'WINS_EXCEED_REQUESTS' : undefined,
          requests_last_5m: req5, wins_last_5m: win5, fill_rate_5m: fill5, alert,
          // 品类库存健康（2026-10-27）：窗口内无任何品类上下文的请求占比——
          // 这部分流量在广告主收窄品类定向时必然 nbr=2。媒体侧改善抓手=注册/单元页申报品类。
          cat_missing_rate: await (async () => {
            try {
              const [[cm]] = await pool.query(
                `SELECT COUNT(*) t, SUM(cats='') m FROM bid_req_log
                  WHERE created_at >= NOW() - INTERVAL ? HOUR AND (is_test=0 OR is_test IS NULL)${where}`,
                [hours, ...args]);
              return (cm && Number(cm.t) > 0) ? +(Number(cm.m) / Number(cm.t)).toFixed(4) : null;
            } catch (e) { return null; }
          })(),
        },
        buckets, by_ad_unit: byAdUnit,
        note: '填充率 = 成交拍卖数(bid_win_log,is_test=0,billable=1,按 req_id 去重) / 竞价请求数(bid_req_log,is_test=0,按 req_id 去重)；同一场拍卖的重试/重放只算一次，重放行以 billable=0 留痕不计入分子。填充率封顶 100%，真实比值见 fill_rate_raw，胜出>请求时标 anomaly=WINS_EXCEED_REQUESTS。告警口径：近5分钟请求≥20 且填充率<5%',
      };
      // R5（2026-10-26）产品维度分组：product_key 从请求/单元透传落库后，媒体可按产品
      // 精确对账（一个域名多款产品不再共享"(未标注)"）。历史行 product_key='' 显示为"(未标注)"。
      const [prq] = await pool.query(
        `SELECT COALESCE(NULLIF(product_key,''),'(未标注)') pk, COUNT(DISTINCT req_id) n
           FROM bid_req_log WHERE created_at >= NOW() - INTERVAL ? HOUR AND (is_test=0 OR is_test IS NULL)${where}
          GROUP BY pk ORDER BY n DESC LIMIT 30`, [hours, ...args]);
      const [prw] = await pool.query(
        `SELECT COALESCE(NULLIF(product_key,''),'(未标注)') pk, COUNT(DISTINCT req_id) n
           FROM bid_win_log WHERE created_at >= NOW() - INTERVAL ? HOUR AND (is_test=0 OR is_test IS NULL) AND billable=1${where}
          GROUP BY pk ORDER BY n DESC LIMIT 30`, [hours, ...args]);
      const _pwMap = new Map((prw || []).map(x => [String(x.pk), Number(x.n) || 0]));
      out.by_product = (prq || []).map(x => {
        const r = Number(x.n) || 0, w = _pwMap.get(String(x.pk)) || 0;
        return { product_key: x.pk, requests: r, wins: w, fill_rate: fillRate(w, r) };
      });
      // 管理员不带域名时附全站 top 媒体（媒体账号永远拿不到别家数据）
      if (!domain) {
        const [bd] = await pool.query(
          `SELECT publisher, COUNT(DISTINCT req_id) n FROM bid_req_log WHERE created_at >= NOW() - INTERVAL ? HOUR AND (is_test=0 OR is_test IS NULL) GROUP BY publisher ORDER BY n DESC LIMIT 10`, [hours]);
        const [bw] = await pool.query(
          `SELECT publisher, COUNT(DISTINCT req_id) n FROM bid_win_log WHERE created_at >= NOW() - INTERVAL ? HOUR AND (is_test=0 OR is_test IS NULL) AND billable=1 GROUP BY publisher`, [hours]);
        const wmap = new Map((bw || []).map(x => [String(x.publisher), Number(x.n) || 0]));
        out.by_domain = (bd || []).map(x => {
          const r = Number(x.n) || 0, w = wmap.get(String(x.publisher)) || 0;
          return { publisher: x.publisher, requests: r, wins: w, fill_rate: fillRate(w, r) };
        });
      }
      res.json(out);
    } catch (e) { res.status(500).json({ error: 'Internal server error', message: e.message }); }
  });

  // ── ①b 品类库存覆盖（2026-10-27）：广告主收窄品类前的"真实库存"预检 ─────────
  // 此前预检是纯前端规则（"你收窄了什么"），不知道平台上到底有没有这个品类的流量。
  // 现在基于 bid_req_log.cats（竞价匹配实际用的品类并集，bid_kernel 同口径）回答：
  //   近 7 天该品类有多少竞价请求、来自多少家媒体、占全站比例、以及未申报品类的请求占比。
  // 广告主侧用途：选定品类时实时提示"该品类有没有量"；0 请求 → 强提示改回「不限」。
  // 媒体侧用途：cat_missing_rate 高 = 你的流量没申报品类，广告主收窄时你的量会被整段排除。
  app.get('/api/advertiser/cat-coverage', security.requireAuth('admin', 'advertiser'), async (req, res) => {
    try {
      const days = clampInt(req.query.days, 1, 30, 7);
      const cat = String(req.query.cat || '').trim().toLowerCase();
      if (!cat || cat === 'all') {
        return res.json({ ok: true, cat: cat || 'all', note: '品类「不限」始终可投全部库存，无需覆盖预检' });
      }
      const [[tot]] = await pool.query(
        `SELECT COUNT(DISTINCT req_id) n FROM bid_req_log
          WHERE created_at > NOW() - INTERVAL ? DAY AND (is_test=0 OR is_test IS NULL)`, [days]);
      const [[hit]] = await pool.query(
        `SELECT COUNT(DISTINCT req_id) n, COUNT(DISTINCT publisher) pubs
           FROM bid_req_log
          WHERE created_at > NOW() - INTERVAL ? DAY AND (is_test=0 OR is_test IS NULL)
            AND CONCAT(',', cats, ',') LIKE ?`, [days, '%,' + cat + ',%']);
      const [[miss]] = await pool.query(
        `SELECT COUNT(*) t, SUM(cats='') m FROM bid_req_log
          WHERE created_at > NOW() - INTERVAL ? DAY AND (is_test=0 OR is_test IS NULL)`, [days]);
      const reqs = Number(hit.n) || 0, total = Number(tot.n) || 0;
      res.json({
        ok: true, cat, days,
        requests_7d: reqs,
        publishers_7d: Number(hit.pubs) || 0,
        total_requests_7d: total,
        share: total > 0 ? +(reqs / total).toFixed(4) : null,
        cat_missing_rate: (miss && Number(miss.t) > 0) ? +(Number(miss.m) / Number(miss.t)).toFixed(4) : null,
        verdict: reqs > 0 ? 'ok' : 'empty',
        note: '口径：bid_req_log.cats = 竞价匹配实际使用的品类并集（imp.ext.cat + site.cat + 媒体申报），与 bid_kernel 同源。requests_7d=0 表示近 ' + days + ' 天没有任何该品类流量——收窄到此品类大概率 0 曝光。',
      });
    } catch (e) { res.status(500).json({ error: e.message }); }
  });

  // ── ② Bid Landscape：不同出价 → 估算胜率（基于同品类成交清盘价分布）────
  app.get('/api/advertiser/bid-landscape', security.requireAuth('admin', 'advertiser'), async (req, res) => {
    try {
      const days = clampInt(req.query.days, 1, 90, 7);
      const cid = Number(req.query.campaign_id) || 0;
      let cat = String(req.query.app_category || '').trim();
      let ownRow = null;
      if (cid) {
        const [[row]] = await pool.query('SELECT id,advertiser,name,app_category,target_cpm_micros FROM adv_campaign WHERE id=?', [cid]);
        if (!row) return res.status(404).json({ error: 'campaign not found' });
        if (req.account && req.account.t === 'advertiser' && row.advertiser !== req.account.s) {
          return res.status(403).json({ error: '越权：该计划不属于当前广告主' });
        }
        ownRow = row;
        if (!cat) cat = String(row.app_category || '').trim();
      } else if (req.account && req.account.t === 'advertiser' && !cat && resolveAdvScope) {
        // 广告主没给品类：用其最近计划兜底（至少给一个真实上下文，而不是全站混样）
        try {
          const [mine] = await pool.query("SELECT app_category FROM adv_campaign WHERE advertiser=? AND app_category<>'' ORDER BY id DESC LIMIT 1", [req.account.s]);
          if (mine && mine[0]) cat = String(mine[0].app_category).trim();
        } catch (e) {}
      }
      const args = [days];
      let catWhere = '';
      if (cat) { catWhere = ' AND c.app_category=?'; args.push(cat); }
      const [rows] = await pool.query(
        `SELECT w.price_micros FROM bid_win_log w JOIN adv_campaign c ON c.id = w.campaign_id
          WHERE w.billable=1 AND w.is_test=0 AND w.created_at > NOW() - INTERVAL ? DAY${catWhere}`, args);
      const vals = (rows || []).map(x => Number(x.price_micros) || 0).filter(x => x > 0).sort((a, b) => a - b);
      const n = vals.length;
      const quantile = (p) => (n ? +(vals[Math.min(n - 1, Math.floor(p * n))] / 1e6).toFixed(4) : null);
      const probes = [0.5, 1, 1.5, 2, 3, 5, 8, 12, 20, 30];
      const curve = probes.map(p => {
        const micros = p * 1e6;
        let lo = 0, hi = n;
        while (lo < hi) { const m = (lo + hi) >> 1; if (vals[m] <= micros) lo = m + 1; else hi = m; }
        return { bid_cny: p, est_win_rate: n ? +(lo / n).toFixed(4) : null };
      });
      let own = null;
      if (cid) {
        const [[o]] = await pool.query('SELECT COUNT(*) w, COALESCE(AVG(price_micros),0) avgp FROM bid_win_log WHERE campaign_id=? AND billable=1 AND is_test=0', [cid]);
        own = { wins: Number(o.w) || 0, avg_clear_cny: +(Number(o.avgp) / 1e6).toFixed(4) };
      }
      res.json({
        ok: true, days, campaign_id: cid, category: cat || '(不限，全站混样)',
        sample_size: n, insufficient: n < 20,
        percentiles: { p25: quantile(0.25), p50: quantile(0.50), p75: quantile(0.75), p90: quantile(0.90) },
        curve,
        suggested: { win_rate_50_bid_cny: quantile(0.50), win_rate_70_bid_cny: quantile(0.70), win_rate_90_bid_cny: quantile(0.90) },
        own, target_cpm_cny: ownRow ? +(Number(ownRow.target_cpm_micros) / 1e6).toFixed(4) : null,
        note: '估算口径：出价 X 时胜率 ≈ 同品类近 ' + days + ' 天历史成交清盘价 ≤ X 的比例（二价近似）。样本 <20 时仅供参考；不参与计费/赔付/结算。',
      });
    } catch (e) { res.status(500).json({ error: 'Internal server error', message: e.message }); }
  });

  // ── ③ 动态底价建议（只读）────────────────────────────────────────────
  app.get('/api/publisher/floor-suggest', publisherOrApiKey, async (req, res) => {
    try {
      const dom = (req.account && req.account.t === 'publisher') ? String(req.account.s || '').trim()
        : String(req.query.domain || '').trim();
      if (!dom) return res.status(400).json({ error: 'domain required' });
      const emaMicros = (pubFloor && typeof pubFloor.get === 'function') ? (Number(pubFloor.get(dom)) || 0) : 0;
      const [rows] = await pool.query(
        `SELECT price_micros FROM bid_win_log WHERE publisher=? AND billable=1 AND is_test=0
           AND created_at > NOW() - INTERVAL 7 DAY ORDER BY id DESC LIMIT 500`, [dom]);
      const vals = (rows || []).map(x => Number(x.price_micros) || 0).filter(x => x > 0).sort((a, b) => a - b);
      const avg = vals.length ? vals.reduce((s, x) => s + x, 0) / vals.length : 0;
      const median = vals.length ? vals[Math.floor(vals.length / 2)] : 0;
      const emaFloorCny = emaMicros > 0 ? Math.max(0.5, +(emaMicros * 0.9 / 1e6).toFixed(4)) : 0;
      const fallbackCny = median > 0 ? +(Math.max(0.5, median * 0.9 / 1e6)).toFixed(4) : 0;
      res.json({
        ok: true, domain: dom,
        suggested_floor_cny: emaFloorCny > 0 ? emaFloorCny : fallbackCny,
        source: emaFloorCny > 0 ? 'ema_clearing_price' : (fallbackCny > 0 ? 'win7d_median' : 'none'),
        comparator: {
          ema_cny: emaMicros > 0 ? +(emaMicros / 1e6).toFixed(4) : null,
          win7d_avg_cny: vals.length ? +(avg / 1e6).toFixed(4) : null,
          win7d_median_cny: vals.length ? +(median / 1e6).toFixed(4) : null,
          sample_size: vals.length,
        },
        applied_note: '当广告位未显式设置底价时，竞价入口会自动应用「EMA 建议底价 ×0.9（下限 ¥0.5）」作为该媒体流量的 imp.bidfloor；媒体在广告位配置的显式底价永远优先。本端点只读展示，不写入任何配置。',
      });
    } catch (e) { res.status(500).json({ error: 'Internal server error', message: e.message }); }
  });

  return {
    routes: ['/api/reports/fillrate', '/api/advertiser/bid-landscape', '/api/publisher/floor-suggest'],
  };
};
