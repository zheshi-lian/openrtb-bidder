/**
 * routes_console_reports.js —— 控制台报表域（运营/admin 看板只读面）
 * 2026-11-01 从 server.js 拆出（路由外置收尾·批B）。行为不变：块体逐字节搬运。
 * 覆盖 7 条：
 *   GET /api/console/overview            平台总览（计划预算/双边账本/激励经济）
 *   GET /api/console/report/attribution  归因日报（媒体作用域收敛到自己的域）
 *   GET /api/console/report/creatives    素材报表
 *   GET /api/console/report/ab           A/B 实验报表
 *   GET /api/console/report/campaigns    计划报表（广告主只看自己）
 *   GET /api/console/alerts              告警列表
 *   GET /api/console/slo                 SLO 断言（fill_rate / bid p99）
 * 挂载（server.js，原 console/overview 注册位）：
 *   require('./routes_console_reports')({ app, pool, security, metrics, publisherOrApiKey });
 */
'use strict';
const security = require('./security');
const metrics = require('./metrics');

module.exports = function register(ctx) {
  const { app, pool, publisherOrApiKey } = ctx || {};
  if (!app || !pool || !publisherOrApiKey) throw new Error('[routes_console_reports] missing ctx: app/pool/publisherOrApiKey');

// ===== 控制台：广告主充值 + 双边看板 =====
// 计划预算由广告主自行管理（campaigns.html 建/改计划时设 budget_cny）；管理员只负责账户余额入账（见 /api/advertiser/recharge）。
// 原「管理员给计划加预算」POST /api/campaign/:id/topup 已按职责分离移除：它越权改广告主的单条计划上限，且易与"真实扣费的账户余额"混淆。

app.get('/api/console/overview', security.requireAuth('admin'), async (_, res) => {
  try {
    // 注意：这里返回的是「计划预算 budget_micros」，不是账户充值余额(adv_balance)。
    // 曾用名 balance_micros 会让运营误以为看到的是钱包余额——已正名，前端列名同步改为「计划预算(元)」。
    // （别在 SQL 模板串里写 // 注释：MySQL 不认 //，会直接语法报错。）
    const [advRows] = await pool.query(`
      SELECT c.id, c.name, c.advertiser, c.app_category, c.review_status, c.status, c.is_test,
             c.budget_micros,
             COALESCE(t.filled_micros,0) AS spend_micros,
             COALESCE(t.impressions,0) AS impressions,
             COALESCE(k.clicks,0) AS clicks,
             COALESCE(v.conversions,0) AS conversions
      FROM adv_campaign c
      LEFT JOIN (SELECT campaign_id, SUM(p) filled_micros, COUNT(*) impressions FROM (
                   SELECT campaign_id, req_id, MAX(price_micros) p FROM bid_win_log
                    WHERE billable=1 AND (is_test=0 OR is_test IS NULL) GROUP BY campaign_id, req_id) x GROUP BY campaign_id) t ON t.campaign_id=c.id
      LEFT JOIN (SELECT campaign_id, COUNT(*) clicks FROM conv_log WHERE type='click' GROUP BY campaign_id) k ON k.campaign_id=c.id
      LEFT JOIN (SELECT campaign_id, COUNT(*) conversions FROM conv_log WHERE type='conversion' GROUP BY campaign_id) v ON v.campaign_id=c.id
      ORDER BY c.id DESC LIMIT 50`);
    // 曝光/应收按拍卖（req_id）去重：重试重放会换 imp_id，按行计数会把一场拍卖算成多次
    const [[tot]] = await pool.query(
      `SELECT COALESCE(SUM(p),0) AS gross_micros, COUNT(*) AS impressions FROM (
         SELECT req_id, MAX(price_micros) p FROM bid_win_log WHERE billable=1 AND (is_test=0 OR is_test IS NULL) GROUP BY req_id) t`);
    const [[conv]] = await pool.query("SELECT COALESCE(SUM(type='conversion'),0) AS conversions, COALESCE(SUM(type='click'),0) AS clicks FROM conv_log");
    // S2S_GRANTED / GRANTED / CLIENT_CLAIM_... 都算数：旧写法只等值匹配 'GRANTED'，报表恒为 0
    const [[rw]] = await pool.query("SELECT COALESCE(SUM(status LIKE '%GRANTED%'),0) AS granted, COALESCE(SUM(status LIKE 'REJECT%'),0) AS rejected, COUNT(*) AS total FROM reward_log");
    // 2026-11-05 走查：媒体清单带账户分类（account.html 的 A·自有/B·客户/demo/test）——
    // 运营台的"隐藏测试/演示"过滤与徽标都靠它；同一域名的多账号取最新一条分类。
    const [pubRows] = await pool.query(`
      SELECT p.domain, p.name, p.payout_rate, p.cat, p.geo,
             (SELECT a.account_class FROM accounts a
               WHERE a.type='publisher' AND a.scope=p.domain AND a.account_class IS NOT NULL
               ORDER BY a.id DESC LIMIT 1) AS acct_class
      FROM publishers p ORDER BY p.domain DESC LIMIT 50`);
    const [todayRows] = await pool.query(
      `SELECT COUNT(*) AS impressions, COALESCE(SUM(p),0) AS gross_micros FROM (
         SELECT req_id, MAX(price_micros) p FROM bid_win_log
          WHERE billable=1 AND (is_test=0 OR is_test IS NULL) AND DATE(created_at)=CURDATE() GROUP BY req_id) t`);
    // SSP 全局账本 + 分媒体账本：改为从 DB 实时聚合。
    // 原先用进程内对象 sspLedger/pubLedger —— 重启即清零、与 DB 数字对不上，本质是"内存假账"。
    const [sspAgg] = await pool.query(`
      SELECT COUNT(*) wins, COALESCE(SUM(w.price_micros),0) gross,
             COALESCE(SUM(ROUND(w.price_micros * COALESCE(p.payout_rate,0.7))),0) payout
      FROM (SELECT publisher AS pub, req_id, MAX(price_micros) price_micros FROM bid_win_log
             WHERE billable=1 AND (is_test=0 OR is_test IS NULL) GROUP BY publisher, req_id) w
      LEFT JOIN publishers p ON p.domain=w.pub`);
    const ssp = { wins: Number(sspAgg[0].wins) || 0, grossMicros: Number(sspAgg[0].gross) || 0, payoutMicros: Number(sspAgg[0].payout) || 0 };
    const [pubAgg] = await pool.query(`
      SELECT w.publisher domain, COUNT(*) wins,
             COALESCE(SUM(w.price_micros),0) gross,
             COALESCE(SUM(ROUND(w.price_micros * COALESCE(p.payout_rate,0.7))),0) payout,
             COALESCE(k.clicks,0) clicks, COALESCE(v.conversions,0) conversions
      FROM (SELECT publisher, req_id, MAX(price_micros) price_micros FROM bid_win_log
             WHERE billable=1 AND (is_test=0 OR is_test IS NULL) GROUP BY publisher, req_id) w
      LEFT JOIN publishers p ON p.domain=w.publisher
      LEFT JOIN (SELECT w2.publisher publisher, COUNT(*) clicks FROM conv_log c JOIN bid_win_log w2 ON w2.imp_id=c.imp_id WHERE c.type='click' GROUP BY w2.publisher) k ON k.publisher=w.publisher
      LEFT JOIN (SELECT w3.publisher publisher, COUNT(*) conversions FROM conv_log c3 JOIN bid_win_log w3 ON w3.imp_id=c3.imp_id WHERE c3.type='conversion' GROUP BY w3.publisher) v ON v.publisher=w.publisher
      GROUP BY w.publisher, k.clicks, v.conversions`);
    const publishers = {};
    pubAgg.forEach(r => {
      publishers[r.domain] = { wins: Number(r.wins) || 0, grossMicros: Number(r.gross) || 0,
        payoutMicros: Number(r.payout) || 0, clicks: Number(r.clicks) || 0, conversions: Number(r.conversions) || 0 };
    });
    res.json({
      platform: {
        grossMicros: Number(tot.gross_micros), impressions: Number(tot.impressions),
        conversions: Number(conv.conversions), clicks: Number(conv.clicks),
        todayImpressions: Number(todayRows[0].impressions), todayGrossMicros: Number(todayRows[0].gross_micros),
        ssp, publishers
      },
      reward: { granted: Number(rw.granted) || 0, rejected: Number(rw.rejected) || 0, total: Number(rw.total) || 0 },
      advertisers: advRows, publisherList: pubRows
    });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// ===== 运营台趋势（2026-11-05 走查 P2：运营台此前 0 张时序图，广告主侧 trend 端点同款思路）=====
// 生产链路（billable=1 且 is_test 非测）按日聚合：胜出次数 / 消耗 / 分成 / 平台毛利 / 点击 / 转化。
// 供给端组织口径与 /api/console/overview 的 ssp 聚合一致（req_id 去重、payout 按 publisher 费率）。
app.get('/api/console/trend', security.requireAuth('admin'), async (req, res) => {
  try {
    const days = Math.min(30, Math.max(1, Number(req.query.days) || 14));
    const [wins] = await pool.query(`
      SELECT DATE(w.created_at) d, COUNT(*) wins, COALESCE(SUM(w.price_micros),0) gross,
             COALESCE(SUM(ROUND(w.price_micros * COALESCE(p.payout_rate,0.7))),0) payout
      FROM (SELECT publisher, req_id, MAX(price_micros) price_micros, MAX(created_at) created_at
             FROM bid_win_log WHERE billable=1 AND (is_test=0 OR is_test IS NULL)
               AND created_at > NOW() - INTERVAL ? DAY
             GROUP BY publisher, req_id, DATE(created_at)) w
      LEFT JOIN publishers p ON p.domain=w.publisher
      GROUP BY DATE(w.created_at)`, [days]);
    const [clk] = await pool.query(`
      SELECT DATE(c.created_at) d, COALESCE(SUM(c.type='click'),0) clicks, COALESCE(SUM(c.type='conversion'),0) conv
      FROM conv_log c WHERE c.created_at > NOW() - INTERVAL ? DAY GROUP BY DATE(c.created_at)`, [days]);
    // mysql2 把 DATE() 返回成本地零点 Date——必须本地时区格式化，否则键错位图表全空
    // （2026-11-05 广告主侧 trend 端点实测踩过同一坑，见 routes_advertiser_console.js 注释）。
    const dkey = (d) => {
      if (d instanceof Date) return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
      return String(d).slice(0, 10);
    };
    const wMap = new Map((wins || []).map(r => [dkey(r.d), r]));
    const cMap = new Map((clk || []).map(r => [dkey(r.d), r]));
    const series = [];
    for (let i = days - 1; i >= 0; i--) {
      const dt = new Date(Date.now() - i * 86400000);
      const key = dt.getFullYear() + '-' + String(dt.getMonth() + 1).padStart(2, '0') + '-' + String(dt.getDate()).padStart(2, '0');
      const w = wMap.get(key) || {}, c = cMap.get(key) || {};
      const gross = Number(w.gross) || 0, payout = Number(w.payout) || 0;
      series.push({
        date: key,
        wins: Number(w.wins) || 0,
        cost_cny: +(gross / 1e6).toFixed(4),
        payout_cny: +(payout / 1e6).toFixed(4),
        margin_cny: +((gross - payout) / 1e6).toFixed(4),
        clicks: Number(c.clicks) || 0,
        conversions: Number(c.conv) || 0,
      });
    }
    res.json({ days, series });
  } catch (e) { res.status(500).json({ error: e.message }); }
});


// ===== ④ 可观测报表（闭环数据可见：归因 / 创意 / A·B / 预算建议）=====
app.get('/api/console/report/attribution', publisherOrApiKey, async (req, res) => {
  try {
    const days = Math.min(60, Math.max(1, +req.query.days || 7));
    // 作用域收敛：媒体只能看自己的归因数据（不传 publisher 时按登录域强制收窄，管理员可看全站）
    let pub = String(req.query.publisher || '').trim();
    if (req.account && req.account.t === 'publisher') pub = req.account.s;
    const cond = pub ? ' WHERE publisher=? AND created_at > NOW()-INTERVAL ? DAY' : ' WHERE created_at > NOW()-INTERVAL ? DAY';
    const params = pub ? [pub, days] : [days];
    const [imp] = await pool.query('SELECT DATE(created_at) d, COUNT(DISTINCT req_id) wins, COALESCE(SUM(price_micros),0) gross FROM bid_win_log' + cond + ' AND billable=1 AND (is_test=0 OR is_test IS NULL) GROUP BY DATE(created_at) ORDER BY d', params);
    const [clk] = await pool.query("SELECT DATE(created_at) d, COALESCE(SUM(type='click'),0) clicks, COALESCE(SUM(type='conversion'),0) conv, COALESCE(SUM(amount),0) amt FROM conv_log" + cond + ' GROUP BY DATE(created_at) ORDER BY d', params);
    res.json({ days, publisher: pub || 'all', impressions: imp, conversions: clk });
  } catch (e) { res.status(500).json({ error: e.message }); }
});
app.get('/api/console/report/creatives', security.requireAuth('admin'), async (req, res) => {
  try {
    const [rows] = await pool.query(`SELECT c.id, c.campaign_id, c.format, c.title,
      COALESCE(cr.imps,0) impressions, COALESCE(cr.clicks,0) clicks, COALESCE(cr.conversions,0) conversions
      FROM creatives c LEFT JOIN (
        SELECT bwl.creative_id AS creative_id, COUNT(*) imps,
          COALESCE(SUM(ck.cnt),0) clicks,
          COALESCE(SUM(cv.cnt),0) conversions
        FROM bid_win_log bwl
        LEFT JOIN (SELECT imp_id, COUNT(*) cnt FROM conv_log WHERE type='click' GROUP BY imp_id) ck ON ck.imp_id=bwl.imp_id
        LEFT JOIN (SELECT imp_id, COUNT(*) cnt FROM conv_log WHERE type='conversion' GROUP BY imp_id) cv ON cv.imp_id=bwl.imp_id
        WHERE bwl.billable=1 AND (bwl.is_test=0 OR bwl.is_test IS NULL)
        GROUP BY bwl.creative_id
      ) cr ON cr.creative_id=c.id ORDER BY impressions DESC LIMIT 100`);
    res.json(rows.map(r => ({ id: r.id, campaign_id: r.campaign_id, format: r.format, title: r.title,
      impressions: Number(r.impressions), clicks: Number(r.clicks), conversions: Number(r.conversions),
      ctr: r.impressions ? +(r.clicks / r.impressions).toFixed(4) : 0,
      cvr: r.clicks ? +(r.conversions / r.clicks).toFixed(4) : 0 })));
  } catch (e) { res.status(500).json({ error: e.message }); }
});
app.get('/api/console/report/ab', security.requireAuth('admin'), async (req, res) => {
  try {
    const [rows] = await pool.query(`SELECT e.id exp_id, e.name, e.kind, v.variant_key,
      COUNT(v.imp_id) exposures, COALESCE(SUM(v.won),0) wins, COALESCE(SUM(v.price_micros),0) gross
      FROM ab_experiments e LEFT JOIN ab_exposure v ON v.exp_id=e.id
      GROUP BY e.id, e.name, e.kind, v.variant_key ORDER BY e.id`);
    res.json(rows);
  } catch (e) { res.status(500).json({ error: e.message }); }
});
app.get('/api/console/report/campaigns', security.requireAuth('admin', 'advertiser'), async (req, res) => {
  try {
    const acc = req.account;
    const where = acc.t === 'advertiser' ? ' WHERE advertiser=?' : '';
    const wp = acc.t === 'advertiser' ? [acc.s] : [];
    const [rows] = await pool.query(`SELECT c.id, c.name, c.advertiser, c.status, c.budget_micros,
      COALESCE(w.imps,0) impressions, COALESCE(w.clicks,0) clicks, COALESCE(w.conv,0) conversions, COALESCE(w.spend,0) spend_micros
      FROM adv_campaign c LEFT JOIN (
        SELECT bwl.campaign_id AS campaign_id, COUNT(*) imps,
          COALESCE(SUM(ck.cnt),0) clicks,
          COALESCE(SUM(cv.cnt),0) conv,
          COALESCE(SUM(bwl.price_micros),0) spend
        FROM bid_win_log bwl
        LEFT JOIN (SELECT imp_id, COUNT(*) cnt FROM conv_log WHERE type='click' GROUP BY imp_id) ck ON ck.imp_id=bwl.imp_id
        LEFT JOIN (SELECT imp_id, COUNT(*) cnt FROM conv_log WHERE type='conversion' GROUP BY imp_id) cv ON cv.imp_id=bwl.imp_id
        WHERE bwl.billable=1 AND (bwl.is_test=0 OR bwl.is_test IS NULL)
        GROUP BY bwl.campaign_id
      ) w ON w.campaign_id=c.id` + where, wp);
    res.json(rows.map(r => {
      const cpa = r.conversions ? (r.spend_micros / 1e6) / r.conversions : null;
      return { id: r.id, name: r.name, advertiser: r.advertiser, status: r.status,
        impressions: Number(r.impressions), clicks: Number(r.clicks), conversions: Number(r.conversions),
        spend_cny: +(r.spend_micros / 1e6).toFixed(2),
        cpa_cny: cpa ? +cpa.toFixed(2) : null,
        suggestion: cpa && r.budget_micros ? (cpa > (r.budget_micros / 1e6) ? 'CPA 超预算，建议提底价/收窄定向' : '健康') : '样本不足' };
    }));
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// ===== ⑤ 业务告警 + SLO（异常/作弊/业务风险预警；SLO 可断言）=====
app.get('/api/console/alerts', security.requireAuth('admin'), async (req, res) => {
  try { const [rows] = await pool.query('SELECT id,level,kind,msg,metric,created_at,acknowledged FROM alerts ORDER BY id DESC LIMIT 100'); res.json(rows); }
  catch (e) { res.status(500).json({ error: e.message }); }
});
app.get('/api/console/slo', security.requireAuth('admin'), async (req, res) => {
  try {
    const [fr] = await pool.query('SELECT COUNT(*) c FROM bid_req_log WHERE created_at > NOW()-INTERVAL 5 MINUTE AND (is_test=0 OR is_test IS NULL)');
    const [fw] = await pool.query('SELECT COUNT(*) c FROM bid_win_log WHERE created_at > NOW()-INTERVAL 5 MINUTE AND (is_test=0 OR is_test IS NULL)');
    const fill = fr[0].c > 0 ? fw[0].c / fr[0].c : 1;
    const m = metrics.snapshot();
    const bid = (m.hist && m.hist.bid) ? m.hist.bid : null;
    const bidP99 = bid ? bid.p99 : null;
    const breaches = [];
    if (fill < 0.05 && fr[0].c > 20) breaches.push('fill_rate');
    if (bidP99 != null && bidP99 > 10) breaches.push('bid_p99');   // 竞价 p99 SLO 真正参与断言
    res.json({
      targets: { bid_p99_ms: 10, fill_rate_min: 0.05, error_rate_max: 0.01 },
      current: { fill_rate_5m: +fill.toFixed(4), bid_req_5m: Number(fr[0].c),
        bid_p99_ms: bidP99, bid_n: bid ? bid.n : 0,
        throttled_5m: (m.counters && m.counters.throttled) || 0 },
      status: breaches.length ? 'breached' : 'ok',
      breaches
    });
  } catch (e) { res.status(500).json({ error: e.message }); }
});
};
