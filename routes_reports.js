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
const priceUnits = require('./price_units');   // 成交价（单次曝光 micros）↔ 元 CPM 的唯一换算入口
module.exports = function register(ctx) {
  const { app, pool, security, publisherOrApiKey, resolveAdvScope, pubFloor, rate } = ctx || {};
  if (!app || !pool || !security || !publisherOrApiKey) throw new Error('[routes_reports] missing ctx: app/pool/security/publisherOrApiKey');
  // ⚠ rate 是 server.js 的共享助手（payout/reconciliation 亦用，单一实现经 ctx 注入）——
  //   批C 外置时挂载行已传、本端漏接，supply/demand-quality 一调用就 ReferenceError→500
  //   （2026-11-02 全网走查端点探针抓获；这两条不在 real_loop/core 覆盖内）。
  if (typeof rate !== 'function') throw new Error('[routes_reports] missing ctx: rate（server.js 挂载行须传共享助手 rate）');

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

      // 口径对齐（P0 修复 2026-10-31）：bid_bid_log / sdk_event 自身没有 is_test、publisher 列，
      // 直接和 bid_req_log / bid_win_log 的行数相除会算出 164% 的假填充率。
      //   响应段 = bid_bid_log JOIN bid_req_log（借请求表的 is_test/publisher/ad_unit_id 过滤）
      //   曝光段 = sdk_event(event=ad_impression) 的 props.imp_id JOIN bid_win_log.imp_id（pub_sdk 曝光打点带 imp_id，两表贯通）
      const filters = [];
      const rFilters = [];
      const wFilters = [];
      const args = [];
      if (domain) { filters.push('publisher=?'); rFilters.push('r.publisher=?'); wFilters.push('w.publisher=?'); args.push(domain); }
      if (auid) { filters.push('ad_unit_id=?'); rFilters.push('r.ad_unit_id=?'); wFilters.push('w.ad_unit_id=?'); args.push(auid); }
      const where = filters.length ? (' AND ' + filters.join(' AND ')) : '';
      const rWhere = rFilters.length ? (' AND ' + rFilters.join(' AND ')) : '';
      const wWhere = wFilters.length ? (' AND ' + wFilters.join(' AND ')) : '';

      const [rq] = await pool.query(
        `SELECT FLOOR(UNIX_TIMESTAMP(created_at)/(?))*(?) AS b, COUNT(DISTINCT req_id) n
           FROM bid_req_log WHERE created_at >= NOW() - INTERVAL ? HOUR AND (is_test=0 OR is_test IS NULL)${where}
          GROUP BY b ORDER BY b`, [bucketSec, bucketSec, hours, ...args]);
      const [wn] = await pool.query(
        `SELECT FLOOR(UNIX_TIMESTAMP(created_at)/(?))*(?) AS b, COUNT(DISTINCT req_id) n
           FROM bid_win_log WHERE created_at >= NOW() - INTERVAL ? HOUR AND (is_test=0 OR is_test IS NULL) AND billable=1${where}
          GROUP BY b ORDER BY b`, [bucketSec, bucketSec, hours, ...args]);
      // 响应段：有报价的拍卖数（同窗、口径同请求段）
      const [rs] = await pool.query(
        `SELECT FLOOR(UNIX_TIMESTAMP(b.created_at)/(?))*(?) AS b, COUNT(DISTINCT b.req_id) n
           FROM bid_bid_log b JOIN bid_req_log r ON r.req_id = b.req_id
          WHERE b.created_at >= NOW() - INTERVAL ? HOUR AND (r.is_test=0 OR r.is_test IS NULL)${rWhere}
         GROUP BY b ORDER BY b`, [bucketSec, bucketSec, hours, ...args]).catch(() => [null]);
      // 曝光段：SDK ad_impression 打点（props.imp_id）关联到非测试成交行才算——
      // 关联不上的曝光（隐私模式被剥离 props / 打点丢失）不虚构进漏斗，见 note 说明。
      const [im] = await pool.query(
        `SELECT FLOOR(UNIX_TIMESTAMP(e.created_at)/(?))*(?) AS b, COUNT(DISTINCT e.imp_id) n
           FROM (SELECT created_at, JSON_UNQUOTE(JSON_EXTRACT(props,'$.imp_id')) imp_id FROM sdk_event
                  WHERE event='ad_impression' AND created_at >= NOW() - INTERVAL ? HOUR) e
          WHERE e.imp_id <> '' AND EXISTS (
            SELECT 1 FROM bid_win_log w WHERE w.imp_id = e.imp_id AND (w.is_test=0 OR w.is_test IS NULL)${wWhere})
         GROUP BY b ORDER BY b`, [bucketSec, bucketSec, hours, ...args]).catch(() => [null]);

      const reqMap = new Map((rq || []).map(x => [Number(x.b), Number(x.n) || 0]));
      const winMap = new Map((wn || []).map(x => [Number(x.b), Number(x.n) || 0]));
      const respMap = new Map((rs || []).map(x => [Number(x.b), Number(x.n) || 0]));
      const impMap = new Map((im || []).map(x => [Number(x.b), Number(x.n) || 0]));
      const nowSec = Math.floor(Date.now() / 1000);
      const endBucket = Math.floor(nowSec / bucketSec) * bucketSec;
      const startBucket = endBucket - (Math.ceil(hours * 3600 / bucketSec) - 1) * bucketSec;
      const buckets = [];
      let totReq = 0, totWin = 0, totResp = 0, totImp = 0;
      for (let b = startBucket; b <= endBucket; b += bucketSec) {
        const r = reqMap.get(b) || 0, w = winMap.get(b) || 0;
        const rp = respMap.get(b) || 0, ip = impMap.get(b) || 0;
        totReq += r; totWin += w; totResp += rp; totImp += ip;
        buckets.push({ ts: b, t: localLabel(b), requests: r, responses: rp, wins: w, impressions: ip, fill_rate: fillRate(w, r) });
      }
      // 近 5 分钟快照 + 告警口径（与 checkAlerts 的「req>20 且 fill<5%」基线保持一致）
      const [[r5]] = await pool.query(`SELECT COUNT(DISTINCT req_id) n FROM bid_req_log WHERE created_at > NOW() - INTERVAL 5 MINUTE AND (is_test=0 OR is_test IS NULL)${where}`, args);
      const [[w5]] = await pool.query(`SELECT COUNT(DISTINCT req_id) n FROM bid_win_log WHERE created_at > NOW() - INTERVAL 5 MINUTE AND (is_test=0 OR is_test IS NULL) AND billable=1${where}`, args);
      const req5 = Number(r5.n) || 0, win5 = Number(w5.n) || 0;
      const fill5 = fillRate(win5, req5);
      const alert = (req5 >= 20 && fill5 != null && fill5 < 0.05)
        ? { level: 'warn', reason: '近 5 分钟填充率 ' + (fill5 * 100).toFixed(1) + '%（阈值 5%，请求 ' + req5 + ' 次）' }
        : { level: 'ok', reason: '' };

      // 广告位明细（媒体自查哪个位没量）：从请求侧出发（此前从胜出侧出发，0 成交的位整行消失，
      // 恰恰是最需要被看到的位），响应/曝光按 req_id / imp_id 关联进漏斗。
      const [arq] = await pool.query(
        `SELECT ad_unit_id, COUNT(DISTINCT req_id) n FROM bid_req_log
          WHERE created_at >= NOW() - INTERVAL ? HOUR AND (is_test=0 OR is_test IS NULL)${where}
         GROUP BY ad_unit_id ORDER BY n DESC LIMIT 20`, [hours, ...args]);
      const [ars] = await pool.query(
        `SELECT r.ad_unit_id, COUNT(DISTINCT b.req_id) n
           FROM bid_bid_log b JOIN bid_req_log r ON r.req_id = b.req_id
          WHERE b.created_at >= NOW() - INTERVAL ? HOUR AND (r.is_test=0 OR r.is_test IS NULL)${rWhere}
         GROUP BY r.ad_unit_id`, [hours, ...args]).catch(() => [null]);
      const [aw] = await pool.query(
        `SELECT ad_unit_id, COUNT(DISTINCT req_id) n FROM bid_win_log
          WHERE created_at >= NOW() - INTERVAL ? HOUR AND (is_test=0 OR is_test IS NULL) AND billable=1${where}
         GROUP BY ad_unit_id`, [hours, ...args]);
      const [aim] = await pool.query(
        `SELECT w.ad_unit_id, COUNT(DISTINCT e.imp_id) n
           FROM (SELECT JSON_UNQUOTE(JSON_EXTRACT(props,'$.imp_id')) imp_id FROM sdk_event
                  WHERE event='ad_impression' AND created_at >= NOW() - INTERVAL ? HOUR) e
           JOIN bid_win_log w ON w.imp_id = e.imp_id AND (w.is_test=0 OR w.is_test IS NULL)${wWhere}
          WHERE e.imp_id <> '' GROUP BY w.ad_unit_id`, [hours, ...args]).catch(() => [null]);
      const _awMap = new Map((aw || []).map(x => [String(x.ad_unit_id || ''), Number(x.n) || 0]));
      const _asMap = new Map((ars || []).map(x => [String(x.ad_unit_id || ''), Number(x.n) || 0]));
      const _aiMap = new Map((aim || []).map(x => [String(x.ad_unit_id || ''), Number(x.n) || 0]));
      const byAdUnit = (arq || []).map(x => {
        const rq = Number(x.n) || 0;
        const key = String(x.ad_unit_id || '');
        const rp = _asMap.get(key) || 0, wn = _awMap.get(key) || 0, ip = _aiMap.get(key) || 0;
        return {
          ad_unit_id: x.ad_unit_id || '(未标注)',
          requests: rq,
          responses: rp,
          wins: wn,
          impressions: ip,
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
          requests: totReq, responses: totResp, wins: totWin, impressions: totImp,
          fill_rate: fillRate(totWin, totReq),
          fill_rate_raw: fillRaw(totWin, totReq),
          response_rate: totReq > 0 ? +Math.min(1, totResp / totReq).toFixed(4) : null,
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
        note: '漏斗口径（2026-10-31 对齐）：请求=bid_req_log(is_test=0)；响应=bid_bid_log JOIN bid_req_log（口径同请求，is_test 从请求表取）；成交=bid_win_log(is_test=0,billable=1,按 req_id 去重)；曝光=sdk_event(ad_impression) 的 props.imp_id 关联到非测试成交行（隐私模式被剥离 imp_id 的曝光不计入，属下限）。同一场拍卖的重试/重放只算一次，重放行以 billable=0 留痕不计入分子。填充率封顶 100%，真实比值见 fill_rate_raw，胜出>请求时标 anomaly=WINS_EXCEED_REQUESTS。告警口径：近5分钟请求≥20 且填充率<5%',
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
          WHERE w.billable=1 AND w.is_test=0 AND IFNULL(w.traffic_class,'') <> 'demo'
            AND w.created_at > NOW() - INTERVAL ? DAY${catWhere}`, args);
      const vals = (rows || []).map(x => Number(x.price_micros) || 0).filter(x => x > 0).sort((a, b) => a - b);
      const n = vals.length;
      // 量纲（P0 修复 2026-11-16）：bid_win_log.price_micros 是【单次曝光 micros】，
      // probes 是「元 CPM」出价 → 元 CPM 要 ×1e3 才与成交价同量纲。
      // 此前按 CPM micros（÷1e6 / ×1e6）比较：p50 显示成 0.0135 元、任何 ≥0.5 元的出价胜率恒 100%，整张曲线无效。
      const quantile = (p) => (n ? +priceUnits.winMicrosToCpmCny(vals[Math.min(n - 1, Math.floor(p * n))]).toFixed(4) : null);
      const probes = [0.5, 1, 1.5, 2, 3, 5, 8, 12, 20, 30];
      const curve = probes.map(p => {
        const micros = priceUnits.cpmCnyToWinMicros(p);
        let lo = 0, hi = n;
        while (lo < hi) { const m = (lo + hi) >> 1; if (vals[m] <= micros) lo = m + 1; else hi = m; }
        return { bid_cny: p, est_win_rate: n ? +(lo / n).toFixed(4) : null };
      });
      let own = null;
      if (cid) {
        const [[o]] = await pool.query('SELECT COUNT(*) w, COALESCE(AVG(price_micros),0) avgp FROM bid_win_log WHERE campaign_id=? AND billable=1 AND is_test=0', [cid]);
        own = { wins: Number(o.w) || 0, avg_clear_cny: +priceUnits.winMicrosToCpmCny(Number(o.avgp)).toFixed(4) };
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
  // P1-5（2026-10-31）：从「一个域名一个建议值」升级为 (domain, ad_unit_id) 维度——
  // rewarded 与 banner 的价值差被域名口径抹平，是旧版最大的失真。同时补填充率约束：
  // 用历史成交价分布估各候选底价的填充损耗，在「预估填充率跌幅 ≤ max_fill_drop」的
  // 候选里取预估 eCPM 最大的一档（防"底价一提、填充率暴跌"没有护栏）。
  app.get('/api/publisher/floor-suggest', publisherOrApiKey, async (req, res) => {
    try {
      const dom = (req.account && req.account.t === 'publisher') ? String(req.account.s || '').trim()
        : String(req.query.domain || '').trim();
      if (!dom) return res.status(400).json({ error: 'domain required' });
      const maxFillDrop = Math.min(0.9, Math.max(0, Number(req.query.max_fill_drop) || 0.2));
      // 观测窗口可调（默认 7 天）：低流量媒体 7 天内按位样本常常 <20，运营可传 days=14/30
      // 拿到按位建议；口径与 routes_floor_advisor（14 天）同源。
      const days = clampInt(req.query.days, 1, 30, 7);
      const SAMPLE_MIN = 20;
      const emaMicros = (pubFloor && typeof pubFloor.get === 'function') ? (Number(pubFloor.get(dom)) || 0) : 0;
      const [rows] = await pool.query(
        `SELECT ad_unit_id, price_micros FROM bid_win_log WHERE publisher=? AND billable=1 AND is_test=0
           AND IFNULL(traffic_class,'') <> 'demo'
           AND created_at > NOW() - INTERVAL ? DAY ORDER BY id DESC LIMIT 2000`, [dom, days]);
      // 各单元近 N 日请求量（算当前填充率用）
      // 分母必须与分子同口径：上面成交已排除 demo，这里若仍把演示页请求算进来，
      // 填充率会被系统性低估（演示页从不产生真实成交），进而让「提价会不会掉量」的
      // 估计偏保守、把底价锁在 hold。bid_req_log 没有 traffic_class，用与落库同一条
      // 演示判定（req_id 前缀 pdemo-）剔除。
      const [rreq] = await pool.query(
        `SELECT ad_unit_id, COUNT(DISTINCT req_id) n FROM bid_req_log
          WHERE publisher=? AND created_at > NOW() - INTERVAL ? DAY AND (is_test=0 OR is_test IS NULL)
            AND req_id NOT LIKE 'pdemo-%'
         GROUP BY ad_unit_id`, [dom, days]).catch(() => [null]);
      const reqMap = new Map((rreq || []).map(x => [String(x.ad_unit_id || ''), Number(x.n) || 0]));

      const vals = (rows || []).map(x => Number(x.price_micros) || 0).filter(x => x > 0).sort((a, b) => a - b);
      const avg = vals.length ? vals.reduce((s, x) => s + x, 0) / vals.length : 0;
      const median = vals.length ? vals[Math.floor(vals.length / 2)] : 0;
      // 量纲（P0 修复 2026-11-16）：上面取的是 bid_win_log.price_micros＝【单次曝光 micros】，
      // 而底价（ad_units.floor_cny / waterfall_rules）是「元 CPM」→ 必须 ÷1e3 而不是 ÷1e6。
      // 此前 ÷1e6 把 ¥12 CPM 算成 ¥0.012，再被 Math.max(0.5) 抬成 0.5 —— 页面看起来"正常"，
      // 实际候选底价恒 0.5、F*1e6 又高于所有成交价 → 跌幅 100% → 全部回落 domain_fallback。
      const emaFloorCny = emaMicros > 0 ? Math.max(0.5, +priceUnits.winMicrosToCpmCny(emaMicros * 0.9).toFixed(4)) : 0;
      const fallbackCny = median > 0 ? +Math.max(0.5, priceUnits.winMicrosToCpmCny(median * 0.9)).toFixed(4) : 0;

      // ── 按广告位的约束搜索 ──────────────────────────────────────────
      // 候选底价 = 该单元近 N 日（默认 7，可传 days）成交价的分位数 ×0.9；对每个候选 F：
      //   est_fill = 当前填充率 × P(成交价 ≥ F)   （清盘价低于 F 的拍卖会被底价打掉）
      //   est_ecpm = (avg(成交价 | ≥F) 换算成元 CPM) × est_fill
      // 取满足「填充跌幅 ≤ max_fill_drop」的候选中 est_ecpm 最大者；都不满足则回落域名 EMA 建议。
      // 注：字段名仍是 wins_7d / requests_7d（兼容旧消费方），实际窗口见 window_days。
      const byUnitRows = (rows || []).filter(x => String(x.ad_unit_id || '').trim());
      const grouped = new Map();
      for (const x of byUnitRows) {
        const k = String(x.ad_unit_id);
        if (!grouped.has(k)) grouped.set(k, []);
        grouped.get(k).push(Number(x.price_micros) || 0);
      }
      const q = (arr, p) => (arr.length ? arr[Math.min(arr.length - 1, Math.floor(p * arr.length))] : 0);
      // 现底价（2026-11-16）：成交价分布被现底价【截断】——低于底价的拍卖根本不会成交，
      // 所以历史成交价分位只能用来论证「提价会不会掉量」，不能用来论证「降价更好」。
      // 因此按位建议只允许 ≥ 现底价；现底价缺失(0)时按未设底价处理。
      let floorMap = new Map();
      try {
        const _auids = Array.from(grouped.keys());
        if (_auids.length) {
          const [fr] = await pool.query('SELECT ad_unit_id, floor_cny FROM ad_units WHERE ad_unit_id IN (?)', [_auids]).catch(() => [[]]);
          for (const r0 of fr || []) floorMap.set(String(r0.ad_unit_id || ''), Number(r0.floor_cny) || 0);
        }
      } catch (e) { floorMap = new Map(); }
      const byAdUnit = [];
      for (const [auid, prices0] of grouped) {
        const prices = prices0.filter(x => x > 0).sort((a, b) => a - b);
        const wins7d = prices.length;
        const reqs7d = reqMap.get(auid) || 0;
        const fillNow = reqs7d > 0 ? Math.min(1, wins7d / reqs7d) : null;
        const floorNow = floorMap.get(String(auid)) || 0;
        if (wins7d < SAMPLE_MIN) {
          // 样本不足时也给"按位 + 只升不降"的建议：域名级 EMA 可能低于该位现底价，
          // 直接回落等于建议降价（与截断口径矛盾），所以取 max(现底价, 域名建议)。
          const sugIns = Math.max(floorNow, emaFloorCny > 0 ? emaFloorCny : fallbackCny);
          byAdUnit.push({
            ad_unit_id: auid, wins_7d: wins7d, requests_7d: reqs7d,
            window_wins: wins7d, window_requests: reqs7d, floor_now_cny: floorNow,
            fill_rate_now: fillNow,
            suggested_floor_cny: sugIns,
            source: (floorNow > 0 && sugIns <= floorNow + 1e-9) ? 'hold_current_floor' : 'domain_fallback',
            insufficient: true,
            note: '样本 <' + SAMPLE_MIN + '（' + days + ' 天），先用域名级建议（EMA ×0.9）且不低于现底价；跑出量后再回来按位优化',
          });
          continue;
        }
        // 候选分位（P1 修复 2026-11-16）：原来只从 P30 起，默认 max_fill_drop=0.2 下
        // 最低一档往往已把填充打掉 23%~30%（实测 14 天 13 个 ≥20 胜的位里 3 个拿不到有效候选）。
        // 下探到 P5 才能表达"小幅提价"这一档；上探 P90 保留激进档。
        const rawCands = [0.05, 0.10, 0.15, 0.20, 0.30, 0.40, 0.50, 0.60, 0.70, 0.80, 0.90]
          .map(p => +Math.max(0.5, priceUnits.winMicrosToCpmCny(q(prices, p) * 0.9)).toFixed(4));
        // 只保留 ≥ 现底价的候选：截断分布下"降价"没有任何证据支持，建议降价只会白丢收入。
        const cands = [...new Set(rawCands)].filter(f => f >= floorNow - 1e-9).sort((a, b) => a - b);
        const evaluated = cands.map(F => {
          const Fm = priceUnits.cpmCnyToWinMicros(F);   // 元 CPM → 成交价同量纲（×1e3，不是 ×1e6）
          let keep = 0, sum = 0;
          for (const p of prices) { if (p >= Fm) { keep++; sum += p; } }
          const keepRatio = keep / wins7d;
          const estFill = fillNow != null ? fillNow * keepRatio : keepRatio;
          const avgKeep = keep > 0 ? sum / keep : 0;
          return { floor_cny: F, est_fill_rate: +estFill.toFixed(4), est_fill_drop: +(1 - keepRatio).toFixed(4),
                   est_ecpm_cny: +(priceUnits.winMicrosToCpmCny(avgKeep) * estFill).toFixed(4) };
        });
        const ok = evaluated.filter(x => x.est_fill_drop <= maxFillDrop);
        const best = ok.length ? ok.reduce((a, b) => (b.est_ecpm_cny > a.est_ecpm_cny ? b : a)) : null;
        // 没有任何候选能在跌幅约束内跑赢现底价 → 如实"维持现底价"，不再回落域名级建议
        // （域名级 EMA 可能低于该位现底价，回落等于在建议降价，与截断口径矛盾）。
        const hold = !best && floorNow > 0;
        byAdUnit.push({
          ad_unit_id: auid, wins_7d: wins7d, requests_7d: reqs7d,
          window_wins: wins7d, window_requests: reqs7d, floor_now_cny: floorNow,
          fill_rate_now: fillNow,
          suggested_floor_cny: best ? best.floor_cny
            : (hold ? floorNow : (emaFloorCny > 0 ? emaFloorCny : fallbackCny)),
          source: best ? 'constrained_ecpm_search' : (hold ? 'hold_current_floor' : 'domain_fallback'),
          insufficient: false,
          est: best || null,
          candidates: evaluated,
          note: best
            ? ('候选底价中预估 eCPM 最大且填充率跌幅 ≤ ' + (maxFillDrop * 100).toFixed(0) + '% 的一档（现底价 ¥' + floorNow.toFixed(2) + '，只升不降）')
            : (hold
              ? ('所有候选都会把填充率打掉超过 ' + (maxFillDrop * 100).toFixed(0) + '%，且现底价 ¥' + floorNow.toFixed(2) + ' 已在最优区间：维持现底价。注意成交价被现底价截断，历史分布无法证明"降价能增量"。')
              : ('所有候选都会把填充率打掉超过 ' + (maxFillDrop * 100).toFixed(0) + '%，回落域名级 EMA 建议')),
        });
      }
      // 竞价热路径正在应用的 EMA 底价（域名级）保留在最前，兼容旧消费方（ad_units / publisher_report）
      // 字段别名（2026-11-16）：窗口可调后 wins_7d / win7d_* 已名不副实，新增 window_* 同值字段；
      // 旧字段保留一版避免老前端/脚本断掉，前端已切到 window_*。
      res.json({
        ok: true, domain: dom,
        suggested_floor_cny: emaFloorCny > 0 ? emaFloorCny : fallbackCny,
        source: emaFloorCny > 0 ? 'ema_clearing_price' : (fallbackCny > 0 ? 'win7d_median' : 'none'),
        comparator: {
          ema_cny: emaMicros > 0 ? +priceUnits.winMicrosToCpmCny(emaMicros).toFixed(4) : null,
          win7d_avg_cny: vals.length ? +priceUnits.winMicrosToCpmCny(avg).toFixed(4) : null,
          win7d_median_cny: vals.length ? +priceUnits.winMicrosToCpmCny(median).toFixed(4) : null,
          window_avg_cny: vals.length ? +priceUnits.winMicrosToCpmCny(avg).toFixed(4) : null,
          window_median_cny: vals.length ? +priceUnits.winMicrosToCpmCny(median).toFixed(4) : null,
          sample_size: vals.length,
          window_days: days,
        },
        by_ad_unit: byAdUnit,
        window_days: days,
        constraint: {
          max_fill_drop: maxFillDrop, sample_min: SAMPLE_MIN, window_days: days,
          only_raise: true,
          note: '填充约束口径：est_fill = 当前填充率 × P(历史成交价 ≥ 候选底价)；est_ecpm = 条件均价（元 CPM）× est_fill。候选底价只取 ≥ 现底价（成交价被现底价截断，历史分布不能论证降价）。全部为历史分布估算，不参与计费/赔付/结算。',
        },
        applied_note: '当广告位未显式设置底价时，竞价入口会自动应用「EMA 建议底价 ×0.9（下限 ¥0.5）」作为该媒体流量的 imp.bidfloor；媒体在广告位配置的显式底价永远优先。本端点只读展示，不写入任何配置。',
      });
    } catch (e) { res.status(500).json({ error: 'Internal server error', message: e.message }); }
  });


  // ── 2026-11-01 路由外置收尾·批C 并入：报表三件套 / 填充率·需求质量 / 真频次（块体逐字节搬运）──

app.get('/report', async (_, res) => {
  try {
    const [rows] = await pool.query('SELECT id,name,budget_micros,status FROM adv_campaign');
    const [[agg]] = await pool.query(
      `SELECT COUNT(*) wins, COALESCE(SUM(p),0) spent FROM (
         SELECT req_id, MAX(price_micros) p FROM bid_win_log
          WHERE billable=1 AND is_test=0 GROUP BY req_id) t`);
    res.json({ campaigns: rows.map(c => ({ ...c, budget_cny: c.budget_micros / 1e6 })), wins: agg.wins, spent_cny: Number(agg.spent) / 1e6 });
  } catch (e) { res.status(500).json({ error: e.message }); }
});
// 多广告主隔离报表：按 advertiser 聚合曝光/花费/GMV（对标 AppLuck 多客户分账）
app.get('/api/report/advertiser', security.requireAuth('admin'), async (_, res) => {
  try {
    // 【P0 性能修复】原 LEFT JOIN 版：bid_win_log(266k) × conv_log(306k) 按 campaign_id 做
    //   笛卡尔积——每计划有 43k wins × 30k conversions = 1.3亿行中间结果，直接超时。
    //   且 SUM 被重复放大 N×M 倍，GMV 虚增上万倍。
    // 现改为先各自 GROUP BY campaign_id 聚合成子查询，再做 LEFT JOIN（1:1 关系）。
    // 同时排除测试链路（is_test=0）与非计费行（billable=1）。
    const [rows] = await pool.query(`
      SELECT a.advertiser,
        COALESCE(b.impressions,0) impressions,
        COALESCE(b.spent_micros,0)/1e6 spent_cny,
        COALESCE(c.gmv,0) gmv
      FROM adv_campaign a
      LEFT JOIN (
        SELECT campaign_id, COUNT(*) impressions, COALESCE(SUM(p),0) spent_micros FROM (
          SELECT campaign_id, req_id, MAX(price_micros) p FROM bid_win_log
           WHERE billable=1 AND is_test=0 AND campaign_id > 0 GROUP BY campaign_id, req_id) x
        GROUP BY campaign_id
      ) b ON b.campaign_id=a.id
      LEFT JOIN (
        SELECT campaign_id, COALESCE(SUM(amount),0) gmv
        FROM conv_log WHERE type='conversion' AND campaign_id > 0
        GROUP BY campaign_id
      ) c ON c.campaign_id=a.id
      GROUP BY a.advertiser, b.impressions, b.spent_micros, c.gmv`);
    res.json(rows);
  } catch (e) { res.status(500).json({ error: e.message }); }
});
// SSP 结算报表：由 bid_win_log（含 publisher 维度）实时聚合，重启不丢、按媒体方归因
// 媒体可用（收益报表需要），但必须按自己的域名隔离：媒体只看自己那一行的收益。
// 【修复】原先挂在 ADMIN_PREFIXES 下，媒体访问必 401；移出前缀后在此做角色+作用域隔离。
app.get('/ssp/report', publisherOrApiKey, async (req, res) => {
  const isPub = req.account.t === 'publisher';
  const myDomain = req.account.s;
  try {
    const [rows] = await pool.query(
      isPub
        ? 'SELECT publisher, COUNT(*) wins, COALESCE(SUM(p),0) gross FROM (SELECT publisher, req_id, MAX(price_micros) p FROM bid_win_log WHERE billable=1 AND is_test=0 AND publisher=? GROUP BY publisher, req_id) t GROUP BY publisher'
        : 'SELECT publisher, COUNT(*) wins, COALESCE(SUM(p),0) gross FROM (SELECT publisher, req_id, MAX(price_micros) p FROM bid_win_log WHERE billable=1 AND is_test=0 GROUP BY publisher, req_id) t GROUP BY publisher',
      isPub ? [myDomain] : []);
    const [pubs] = await pool.query('SELECT domain, payout_rate FROM publishers');
    const rateMap = {}; pubs.forEach(p => rateMap[p.domain] = Number(p.payout_rate) || 0.7);
    let grossAll = 0, payoutAll = 0;
    const list = rows.map(r => {
      const rate = rateMap[r.publisher] || 0.7; const gross = Number(r.gross);
      const payout = Math.round(gross * rate); grossAll += gross; payoutAll += payout;
      return { publisher: r.publisher, wins: Number(r.wins), gross_cny: gross / 1e6, payout_cny: payout / 1e6, ssp_margin_cny: (gross - payout) / 1e6 };
    });
    const margin = grossAll - payoutAll;
    res.json({ ssp: { wins: list.reduce((a, b) => a + b.wins, 0), gross_cny: grossAll / 1e6, payout_cny: payoutAll / 1e6, ssp_margin_cny: margin / 1e6, margin_rate: grossAll ? margin / grossAll : 0 }, publishers: list });
  } catch (e) { res.status(500).json({ error: e.message }); }
});


// ===== ① 填充率 / 胜率（对标 AppLovin Advanced Reporting）=====
app.get('/api/reports/supply-quality', publisherOrApiKey, async (req, res) => {
  try {
    const acc = req.account;
    const w = ' WHERE (is_test=0 OR is_test IS NULL)' + ((acc.t === 'publisher') ? ' AND publisher=?' : '');
    const args = (acc.t === 'publisher') ? [acc.s] : [];
    // 填充率按拍卖（req_id）去重：重试重放会换 imp_id，按行计数会把同一场拍卖算成多次胜出（>100%）。
    // 分子只算 billable=1（重放行以 billable=0 留痕），分母是真实请求数。
    const [reqs] = await pool.query('SELECT publisher, ad_unit_id, COUNT(DISTINCT req_id) reqs, MAX(created_at) last_req FROM bid_req_log' + w + ' GROUP BY publisher, ad_unit_id', args);
    const [wins] = await pool.query('SELECT publisher, ad_unit_id, COUNT(DISTINCT req_id) wins, COALESCE(SUM(price_micros),0) gross FROM bid_win_log' + w + ' AND billable=1 GROUP BY publisher, ad_unit_id', args);
    const map = {}; wins.forEach(x => { map[x.publisher + '|' + (x.ad_unit_id || '')] = x; });
    res.json(reqs.map(r => {
      const x = map[r.publisher + '|' + (r.ad_unit_id || '')] || { wins: 0, gross: 0 };
      const rq = Number(r.reqs), wn = Number(x.wins);
      return { publisher: r.publisher, ad_unit_id: r.ad_unit_id, requests: rq,
        wins: wn, fill_rate: rq > 0 ? +Math.min(1, wn / rq).toFixed(4) : null,
        fill_rate_raw: rate(wn, rq), anomaly: (rq > 0 && wn > rq) ? 'WINS_EXCEED_REQUESTS' : undefined,
        gross_cny: Number(x.gross) / 1e6, last_request_at: r.last_req };
    }));
  } catch (e) { res.status(500).json({ error: e.message }); }
});
app.get('/api/reports/demand-quality', security.requireAuth('admin'), async (req, res) => {
  try {
    const [rows] = await pool.query("SELECT partner, COUNT(*) bids, COALESCE(SUM(won),0) wins, ROUND(AVG(price_micros)/1e6,4) avg_cpm_cny FROM bid_bid_log GROUP BY partner ORDER BY bids DESC");
    res.json(rows.map(r => ({ partner: r.partner, bids: Number(r.bids), wins: Number(r.wins),
      win_rate: rate(Number(r.wins), Number(r.bids)), avg_cpm_cny: Number(r.avg_cpm_cny) || 0 })));
  } catch (e) { res.status(500).json({ error: e.message }); }
});


// 真频次(reach/frequency)：基于 bid_win_log.device_id（canonical 设备标识，无原始 PII）聚合
// reach=去重设备数，frequency=人均曝光数；同时给出频次分布（1/2-3/4-5/6+ 次），支撑频次上限决策。
async function reachFrequency({ campaignId, publisher, days = 7 } = {}) {
  if (!pool) return { reach: 0, impressions: 0, frequency: 0, dist: {} };
  const where = []; const params = [];
  // 真频次只算真实投放（2026-11-19）：重放行（billable=0）、测试链路、演示/内部/机器流量
  // 都不是"人看到了几次"——混进来会把 reach 与 frequency 同时算错，频次上限据此设定会伤真实用户。
  where.push('billable=1', '(is_test=0 OR is_test IS NULL)', "IFNULL(traffic_class,'') NOT IN ('demo','internal','bot')");
  if (campaignId) { where.push('campaign_id=?'); params.push(Number(campaignId)); }
  if (publisher) { where.push('publisher=?'); params.push(String(publisher)); }
  if (days > 0) { where.push('created_at >= NOW() - INTERVAL ? DAY'); params.push(Number(days)); }
  const wsql = where.length ? 'WHERE ' + where.join(' AND ') + ' AND device_id<>\'\'' : "WHERE device_id<>''";
  const [[agg]] = await pool.query(
    `SELECT COUNT(*) impressions, COUNT(DISTINCT device_id) reach FROM bid_win_log ${wsql}`, params).catch(() => [[]]);
  const impressions = Number(agg && agg.impressions) || 0;
  const reach = Number(agg && agg.reach) || 0;
  const dist = {};
  if (reach > 0) {
    const [buckets] = await pool.query(
      `SELECT CASE WHEN c<=1 THEN '1' WHEN c<=3 THEN '2-3' WHEN c<=5 THEN '4-5' ELSE '6+' END b,
              COUNT(*) devices FROM (
        SELECT device_id, COUNT(*) c FROM bid_win_log ${wsql} GROUP BY device_id
      ) t GROUP BY b`, params).catch(() => [[]]);
    buckets.forEach(r => { dist[r.b] = Number(r.devices); });
  }
  return { impressions, reach, frequency: reach ? +(impressions / reach).toFixed(3) : 0, dist };
}
app.get('/api/analytics/reach', security.requireAuth('admin', 'advertiser', 'publisher'), async (req, res) => {
  const acc = req.account || {};
  const cid = Number(req.query.campaign_id) || 0;
  const pub = req.query.publisher ? String(req.query.publisher) : (acc.t === 'publisher' ? acc.s : '');
  const days = Math.min(365, Math.max(1, Number(req.query.days) || 7));
  // 广告主只能看自己的计划
  if (acc.t === 'advertiser' && cid) {
    const [[c]] = await pool.query('SELECT advertiser FROM adv_campaign WHERE id=?', [cid]).catch(() => [[]]);
    if (!c || c.advertiser !== acc.s) return res.status(403).json({ error: 'forbidden' });
  }
  try { res.json(await reachFrequency({ campaignId: cid || null, publisher: pub || null, days })); }
  catch (e) { res.status(500).json({ error: e.message }); }
});


// ── 曝光覆盖率（2026-11-19 口径拆分）──────────────────────────────────
// 胜出（服务端发标）≠ 曝光（客户端确认渲染）。此前只有一个 viewable 列，
// 把「没渲染」与「渲染了但没被看见」混成同一个数字，覆盖率长期 ~40% 被误读成"投放失效"。
// 现在三层独立计数：
//   served        = bid_win_log 行数（billable=1、is_test=0）—— 发标数
//   confirmed     = imp_seen_at 非空 或 旧口径 viewable 非空（客户端回过曝光信标）—— 曝光成立
//   viewable      = viewable=1（MRC ≥50% 像素、连续 ≥1s）—— 可见曝光
//   coverage      = confirmed / served        （投放链路是否跑通）
//   viewable_rate = viewable / confirmed      （可见性质量，分母用确认曝光而非发标）
// 演示流量（traffic_class='demo'）单列：它是运营预览，不是媒体投放，混进媒体口径会系统性拉低覆盖率。
app.get('/api/ops/impression-coverage', security.requireAuth('admin'), async (req, res) => {
  try {
    const days = clampInt(req.query.days, 1, 90, 7);
    // is_test 可空：历史行有 NULL（列是后续 ALTER 加的）。NULL 不是"测试"，与对账/管线健康同口径。
    const BASE = 'FROM bid_win_log WHERE billable=1 AND (is_test=0 OR is_test IS NULL) AND created_at > NOW() - INTERVAL ? DAY';
    // confirmed 必须兼容旧数据：2026-11-19 之前 SDK 只在测量完成时回 vw（写 viewable），
    // 没有 imp_seen_at。若只认 imp_seen_at，历史行会永久显示 0 确认、口径在切换日断层。
    // viewable 非空 = 客户端确实收到过曝光信标（渲染已发生），与 imp_seen_at 同义。
    const AGG = 'COUNT(*) served, SUM(imp_seen_at IS NOT NULL OR viewable IS NOT NULL) confirmed, SUM(viewable=1) viewable, SUM(viewable=0) not_viewable';
    const shape = (r) => {
      const served = Number(r && r.served) || 0;
      const confirmed = Number(r && r.confirmed) || 0;
      const viewable = Number(r && r.viewable) || 0;
      return {
        served, confirmed, viewable,
        not_viewable: Number(r && r.not_viewable) || 0,
        missing: Math.max(0, served - confirmed),
        coverage: served > 0 ? +(confirmed / served).toFixed(4) : null,
        viewable_rate: confirmed > 0 ? +(viewable / confirmed).toFixed(4) : null,
      };
    };
    const [[tot]] = await pool.query('SELECT ' + AGG + ' ' + BASE, [days]).catch(() => [[null]]);
    const [cls] = await pool.query(
      "SELECT COALESCE(NULLIF(traffic_class,''),'unknown') k, " + AGG + ' ' + BASE + ' GROUP BY k ORDER BY served DESC', [days]).catch(() => [[]]);
    const [pubs] = await pool.query(
      'SELECT publisher k, ' + AGG + ' ' + BASE + ' GROUP BY publisher ORDER BY served DESC LIMIT 50', [days]).catch(() => [[]]);
    const [fmts] = await pool.query(
      "SELECT COALESCE(NULLIF(ad_format,''),'(未知)') k, " + AGG + ' ' + BASE + ' GROUP BY k ORDER BY served DESC', [days]).catch(() => [[]]);
    // 生产口径 = 剔除平台自己产生的流量（demo=演示预览、internal=本机走查、bot=机器判定）。
    // 这三类都不加载 SDK / 不产生真实曝光，留在分母里会把覆盖率结构性压低。
    // unknown 保留：它是分类上线前的历史行，多数是真实流量。
    const prodAgg = (cls || []).filter(x => ['demo', 'internal', 'bot'].indexOf(String(x.k)) < 0)
      .reduce((a, x) => ({ served: a.served + (Number(x.served) || 0), confirmed: a.confirmed + (Number(x.confirmed) || 0),
        viewable: a.viewable + (Number(x.viewable) || 0), not_viewable: a.not_viewable + (Number(x.not_viewable) || 0) }),
        { served: 0, confirmed: 0, viewable: 0, not_viewable: 0 });
    const demo = (cls || []).find(x => String(x.k) === 'demo');
    res.json({
      ok: true, days,
      overall: shape(tot),
      production: shape(prodAgg),
      demo: demo ? shape(demo) : shape({}),
      by_traffic_class: (cls || []).map(x => Object.assign({ traffic_class: x.k }, shape(x))),
      by_publisher: (pubs || []).map(x => Object.assign({ publisher: x.k }, shape(x))),
      by_ad_format: (fmts || []).map(x => Object.assign({ ad_format: x.k }, shape(x))),
      note: 'coverage = 客户端确认收到曝光 / 发标数；viewable_rate = 可见曝光 / 确认曝光（MRC 口径）。' +
        'production 口径剔除 demo（演示预览）/ internal（本机走查）/ bot（机器判定），它们不加载 SDK、不产生真实曝光。' +
        'confirmed 兼容旧口径：2026-11-19 之前 SDK 只回 vw（viewable 非空即视为已确认渲染），因此历史与新增数据可比。',
    });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

  return {
    routes: ['/api/reports/fillrate', '/api/advertiser/bid-landscape', '/api/publisher/floor-suggest', '/report', '/api/report/advertiser', '/ssp/report', '/api/reports/supply-quality', '/api/reports/demand-quality', '/api/analytics/reach', '/api/ops/impression-coverage'],
  };
};
