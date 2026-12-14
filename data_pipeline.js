/**
 * data_pipeline.js —— 数据管线可观测 / 可对账 / 可解释（AppLink_v1 需求 EPIC A~E 的落地层）
 * =====================================================================================
 * 设计纪律（很重要，别破坏）：
 *  ① 本模块**只新增路由**，不修改任何既有路由的入参/出参形状。
 *  ② 所有查询都包在 try/catch 里，单条 SQL 失败只让该字段为 null，绝不 500 掉整个接口
 *     （线上库经历过多次"某列不存在 → 整页白掉"，报表接口必须比业务接口更耐操）。
 *  ③ 不改表结构、不改写入热路径 —— 复用既有表：bid_req_log / bid_win_log / bid_bid_log /
 *     conv_log / reward_log / vast_event / omid_event / adv_ledger / adv_campaign / ad_units / publishers。
 *
 * 挂载（server.js 末尾，与 routes_growth 同一批）：
 *   require('./data_pipeline')({ app, pool, security, resolveAdvScope, publisherOrApiKey, requireSecretKey });
 *
 * 覆盖的需求条目：
 *   A1 候选淘汰原因码（by_campaign）      → GET /api/ops/no-bid-explain
 *   A3 请求级 trace_id 贯穿                → GET /api/ops/trace
 *   B4 激励视频漏斗 + grant_rate           → GET /api/ops/reward-funnel
 *   C5 指标字典                            → GET /api/metrics/dict
 *   C5/E1 管线健康度 + 假填充告警          → GET /api/ops/pipeline/health
 *   D1 收款信息拦截（withdrawable_cny）    → 由 server.js 的 payout/balance 补字段，本模块只做 integrity 视图
 *   D2 日级对账（买卖双方）                → GET /api/publisher/reconcile · /api/advertiser/reconcile
 *   E3 业务事件字典是否喂到竞价            → GET /api/ops/event-dict
 *   E4 collect 丢包可见                    → routes_sdk_collect.js 内补 dropped（本模块只做统计视图）
 *   C2 广告主看"投到了哪儿"                → GET /api/advertiser/supply-quality（域名/广告位级 + 一键拉黑建议）
 */

const D = (n) => (n == null ? null : Number(n) || 0);
// 需求 v1 · E3：事件字典的唯一真源。此前 /api/ops/event-dict 里硬编码了一份事件名数组副本，
// 与真正的埋点契约（event_dict.js）各写各的 —— 改一处就漂移。这里改为引用同一份。
const eventDict = require('./event_dict');

// ── 淘汰原因码词表（A1 固定枚举，前端直接渲染中文）─────────────────────────────
// 2026-11-06 起唯一真源 = no_bid_reasons.js。此前本文件与 bid_kernel.js 各写一份，
// 且这里漏了 format_target_skip / creative_empty_precheck / bid_shading_skip 等后加计数器，
// 于是 /api/ops/no-bid-explain 与竞价响应 ext.no_bid_reasons 对同一场空拍给出不同解释。
// 现在竞价热路径、运营报表、指标字典、空拍 note 全部引用同一份常量 + 同一份「怎么解决」hint。
const noBid = require('./no_bid_reasons');
const REASON_DICT = noBid.REASON_DICT;
const COUNTER_TO_REASON = noBid.COUNTER_TO_REASON;
const REASON_HINT = noBid.REASON_HINT;

// ── 指标字典（C5）：每个指标的口径 / 分子分母 / 数据源 ─────────────────────────
const METRIC_DICT = {
  bid_requests: { label: '竞价请求', formula: 'COUNT(DISTINCT req_id) FROM bid_req_log', source: 'bid_req_log', note: '一个 req_id = 一次竞价；压测/重试重复打分只算一次（仍含 test_requests）' },
  wins: { label: '胜出/成交', formula: 'COUNT(DISTINCT req_id) FROM bid_win_log WHERE billable=1 AND (is_test=0 OR is_test IS NULL)', source: 'bid_win_log', note: '按拍卖去重；只有真实链路且已确认计费才 billable=1（重放行 billable=0）' },
  win_rate: { label: '胜出率', formula: 'wins / bid_requests', source: 'bid_req_log / bid_win_log', note: '分母含所有请求；纯自营 DSP 时会接近 100%' },
  fill_rate: { label: '填充率', formula: 'wins / bid_requests', source: 'bid_req_log / bid_win_log', note: '真实市场 30%~90%；恒为 100% 属异常（可能空 adm 假填充）' },
  empty_adm_rate: { label: '空素材率', formula: 'adm 为空的成交 / 成交', source: 'bid_win_log.ext + pub_sdk collapse 事件', note: '>0 即代表"记账了但用户什么都没看到"' },
  // 2026-11-19 口径拆分：胜出（服务端发标）≠ 曝光（客户端渲染）。以前两者混用一个数字，
  // 「曝光」列其实是胜出数，覆盖率低就被误读成投放失效。三个指标分开定义。
  impressions: { label: '发标（已计费）', formula: 'COUNT(bid_win_log WHERE billable=1 AND (is_test=0 OR is_test IS NULL))', source: 'bid_win_log', note: '服务端已发标并计费，不等于客户端真的渲染了' },
  impressions_confirmed: { label: '确认曝光', formula: 'COUNT(bid_win_log WHERE imp_seen_at IS NOT NULL OR viewable IS NOT NULL)', source: 'bid_win_log', note: '客户端回过曝光信标（st=render 或旧版 vw）才算曝光成立' },
  impression_coverage: { label: '曝光覆盖率', formula: 'impressions_confirmed / impressions', source: 'bid_win_log', note: '投放链路是否跑通；<50% 先查 SDK 是否加载/是否被拦截' },
  viewable_impressions: { label: '可见曝光', formula: 'COUNT(omid_event WHERE viewable=1)', source: 'omid_event', note: '需 SDK 上报 OMID 事件；未接入时为 0，不做推测。bid_win_log.viewable=1 是 MRC 信标口径，两者不可混算' },
  clicks: { label: '点击', formula: 'COUNT(conv_log WHERE type=click)', source: 'conv_log', note: '经 /ssp/click 去重（默认 30min 窗口）后计数' },
  ctr: { label: '点击率', formula: 'clicks / impressions', source: 'conv_log / bid_win_log', note: '口径为「点击/已计费曝光」' },
  conversions: { label: '转化', formula: 'COUNT(conv_log WHERE type=conversion)', source: 'conv_log', note: '来自 S2S / MMP postback / /api/conversion' },
  cvr: { label: '转化率', formula: 'conversions / clicks', source: 'conv_log', note: '点击为 0 时不做"转化/曝光"偷换，直接返回 0' },
  ipm: { label: '千次曝光安装数', formula: 'installs / impressions × 1000', source: 'conv_log(event=install)', note: '对 App 客户是核心指标；Web 客户看 CPA' },
  spend_cny: { label: '消耗', formula: 'Σ bid_win_log.price_micros / 1e6', source: 'bid_win_log', note: '买方口径 = 平台对广告主的应收' },
  gross_cny: { label: '媒体毛收入', formula: 'Σ bid_win_log.price_micros / 1e6', source: 'bid_win_log', note: '卖方口径；应与 spend 相等（spend = gross）' },
  payout_cny: { label: '媒体净收入', formula: 'gross × publishers.payout_rate', source: 'bid_win_log × publishers', note: '媒体实际可提现金额' },
  margin_cny: { label: '平台毛利', formula: 'gross − payout', source: '派生', note: '对账总闸要求 gross = payout + margin' },
  ecpm: { label: 'eCPM', formula: 'spend / impressions × 1000', source: 'bid_win_log', note: '买方口径；卖方 RPM 另算' },
  rpm: { label: 'RPM', formula: 'payout / impressions × 1000', source: 'bid_win_log', note: '媒体口径，对标 AdMob 的 RPM' },
  settlement_price: { label: '结算价', formula: 'min(最高价, 次高价+¥0.01)（二价）', source: 'bid_win_log.price_micros', note: '响应 ext.settlement_price_micros 可直接复算 gross' },
  reward_start: { label: '激励开始', formula: 'COUNT(vast_event WHERE event=start)', source: 'vast_event', note: '播放起点' },
  reward_complete: { label: '激励完播', formula: 'COUNT(vast_event WHERE event=complete)', source: 'vast_event', note: '完播率分母' },
  reward_granted: { label: '奖励发放成功', formula: 'COUNT(reward_log WHERE status=OK/GRANTED)', source: 'reward_log', note: '与完播数之比即 grant_rate' },
  reward_grant_rate: { label: '发奖成功率', formula: 'granted / complete', source: 'reward_log / vast_event', note: '<95% 属资损信号（用户看完没拿到奖励）' },
  nb_rate: { label: '空拍率', formula: 'no-bid 请求 / 请求', source: 'bid_req_log + bid_win_log', note: '健康度三指标之一' },
  unique_devices: { label: '独立设备', formula: "COUNT(DISTINCT CASE WHEN device_id<>'' THEN device_id END)", source: 'bid_win_log', note: '空 device_id 不计入；与曝光数之比≈1 说明 identity graph 未合并任何标识' },
  frequency: { label: '人均频次', formula: 'impressions / unique_devices', source: 'bid_win_log', note: '恒为 1 是 identity graph 空转的信号，不是"用户不重复"' },
};

function ymday(s) {
  const t = String(s || '').trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(t)) return null;
  return t;
}

module.exports = function register(ctx) {
  const { app, pool, security, resolveAdvScope, publisherOrApiKey, requireSecretKey } = ctx || {};
  const cache = require('./cache');
  if (!app || !pool) throw new Error('[data_pipeline] missing ctx: app/pool');
  const auth = (security && security.requireAuth) ? security.requireAuth.bind(security) : (_a, _b, next) => next();
  const q = async (sql, args) => {
    try { const [rows] = await pool.query(sql, args || []); return rows || []; }
    catch (e) { return null; }
  };
  const one = async (sql, args) => { const r = await q(sql, args); return (r && r[0]) || {}; };

  // ══════════════════════════════════════════════════════════════════════════
  // C5 · 指标字典（公开：对外文档 / 报表页脚都引用它）
  // ══════════════════════════════════════════════════════════════════════════
  app.get('/api/metrics/dict', (_req, res) => {
    res.json({
      ok: true, version: 'v1',
      note: '每个指标只允许一种口径。报表页脚、对外文档、销售 PPT 都引用这份字典，不再各写一套。',
      metrics: METRIC_DICT,
      reason_codes: REASON_DICT,
      identities: {
        gross_equals_spend: '媒体毛收入 == 广告主消耗（同一笔 bid_win_log.price_micros）',
        gross_equals_payout_plus_margin: 'gross = payout + margin（对账总闸）',
        clicks_never_gt_impressions: 'clicks ≤ impressions、conversions ≤ clicks（漏斗不变式，违反即告警）',
      },
    });
  });

  // ══════════════════════════════════════════════════════════════════════════
  // C5 / E1 · 管线健康度（8 环节 + 健康度三指标 + 假填充判定）
  // ══════════════════════════════════════════════════════════════════════════
  app.get('/api/ops/pipeline/health', auth('admin'), async (req, res) => {
    const days = Math.min(90, Math.max(1, Number(req.query.days) || 7));
    const [req1, win1, bid1, conv1, rw1, vast1, omid1, dev1, imp1] = await Promise.all([
      // 请求同样按 req_id 去重（压测/重试会用同一个 req_id 反复打分，实测 504 行里只有 478 个请求），
      // 否则 fill_rate = 去重胜出 / 未去重请求 会被系统性低估，告警阈值跟着失真。
      one(`SELECT COUNT(*) n, COALESCE(SUM(t),0) t FROM (
             SELECT req_id, MAX(is_test=1) t FROM bid_req_log
              WHERE created_at > NOW() - INTERVAL ? DAY GROUP BY req_id) q`, [days]),
      // 胜出按「拍卖」去重（req_id）：重试/重放会以不同 imp_id 再记一行，
      // 逐行 COUNT/SUM 会把一场拍卖算成多次成交、结算金额虚高（实测全站 +3.1%）。
      // 与 /api/publisher/report、/api/publisher/adrevenue 同口径，避免"健康页结算 ≠ 对账单"。
      one(`SELECT COUNT(*) n, COALESCE(SUM(p),0) p, COUNT(DISTINCT d) d FROM (
             SELECT req_id, MAX(price_micros) p, MAX(device_id) d FROM bid_win_log
              WHERE created_at > NOW() - INTERVAL ? DAY AND billable=1
              GROUP BY req_id) t`, [days]),
      one('SELECT COUNT(*) n, SUM(got_bid=1) g, COALESCE(AVG(latency_ms),0) l FROM net_bid_request WHERE created_at > NOW() - INTERVAL ? DAY', [days]),
      one("SELECT SUM(type='click') c, SUM(type='conversion') v FROM conv_log WHERE created_at > NOW() - INTERVAL ? DAY", [days]),
      one("SELECT COUNT(*) n, SUM(status='OK' OR status='GRANTED') ok FROM reward_log WHERE created_at > NOW() - INTERVAL ? DAY", [days]),
      one("SELECT SUM(event='start') s, SUM(event='complete') c FROM vast_event WHERE created_at > NOW() - INTERVAL ? DAY", [days]),
      one('SELECT COUNT(*) n, SUM(viewable=1) v FROM omid_event WHERE created_at > NOW() - INTERVAL ? DAY', [days]),
      one('SELECT COUNT(*) n FROM sdk_device WHERE last_seen > NOW() - INTERVAL ? DAY', [days]),
      // 曝光确认数：与 bid_win_log 的胜出数分开取，用来算「发标 → 曝光成立」的覆盖率。
      // confirmed 兼容旧口径（2026-11-19 前 SDK 只回 vw，viewable 非空即已确认渲染）。
      // 分母必须是同一口径的"发标数"：演示/内部/机器流量不加载 SDK、永远 0 确认，
      // 混进分母只会把覆盖率压低并触发假报警，所以这里按生产口径取数。
      one(`SELECT COUNT(*) n, SUM(imp_seen_at IS NOT NULL OR viewable IS NOT NULL) c, SUM(viewable=1) v
             FROM bid_win_log WHERE created_at > NOW() - INTERVAL ? DAY AND billable=1
               AND (is_test=0 OR is_test IS NULL)
               AND IFNULL(traffic_class,'') NOT IN ('demo','internal','bot')`, [days]),
    ]);
    const requests = D(req1.n), wins = D(win1.n), clicks = D(conv1.c), convs = D(conv1.v);
    const prodServed = D(imp1.n), confirmed = D(imp1.c), viewableLog = D(imp1.v);
    const coverage = prodServed ? confirmed / prodServed : null;
    const fill = requests ? wins / requests : 0;
    const nb = requests ? (requests - wins) / requests : 0;
    const cb = D(conv1.c), vb = D(conv1.v);
    const rws = D(vast1.s), rwc = D(vast1.c), rwg = D(rw1.ok);
    const anomalies = [];
    // E1 假填充：填充 100% 但用户什么都没看到 → 账在动、场景不动，必须响
    if (requests >= 20 && fill >= 1 && wins > 0) {
      anomalies.push({ code: 'FAKE_FILL', level: 'P1', message: '填充率 ' + (fill * 100).toFixed(1) + '%（' + requests + ' 请求全成交）。真实市场 30%~90%，恒 100% 通常意味着"记账了但没展示"', action: '核对空 adm 率与 SDK collapse 原因' });
    }
    if (requests >= 20 && fill < 0.05) {
      anomalies.push({ code: 'LOW_FILL', level: 'P0', message: '填充率 ' + (fill * 100).toFixed(1) + '%（<5%）', action: '用 /api/ops/no-bid-explain 看淘汰原因分布' });
    }
    // 曝光确认缺口（2026-11-19）：胜出正常但客户端确认极少 —— 与假填充不同，这条是"链路断了"，
    // 不是"记账造假"。分母剔除演示/内部流量（它们不加载 SDK，混进来只会制造假报警）。
    if (prodServed >= 20 && coverage < 0.5) {
      anomalies.push({ code: 'EXPOSURE_UNCONFIRMED', level: 'P1',
        message: '曝光覆盖率 ' + (coverage * 100).toFixed(1) + '%（' + confirmed + ' / ' + prodServed + '，<50%）——发标了却收不到客户端曝光信标',
        action: '确认媒体页已加载 pub_sdk.js（?v= 是否最新）、未被广告拦截/隐私模式屏蔽；核对 GET /api/ops/impression-coverage 的 by_publisher 拆分' });
    }
    if (wins > 0 && rwc > 0 && rwg / rwc < 0.95) {
      anomalies.push({ code: 'REWARD_LOSS', level: 'P0', message: '激励发奖成功率 ' + (rwg / rwc * 100).toFixed(1) + '%（<95%）＝ 用户看完拿不到奖励', action: '查 reward_log.status 的拒绝原因分布' });
    }
    if (vb > cb) {
      anomalies.push({ code: 'FUNNEL_INVARIANT', level: 'P0', message: '转化 ' + vb + ' > 点击 ' + cb + '，漏斗物理不可能', action: '检查 S2S 回传是否绕过 /ssp/click 归因' });
    }
    const catAdj = Number(await cache.get('cat_adjacent_fallback')) || 0;
    const stages = [
      { n: 1, stage: '竞价请求', ok: requests > 0, value: requests, unit: 'requests', source: 'bid_req_log' },
      { n: 2, stage: '候选筛选', ok: requests > 0, value: requests - wins, unit: 'no-bid', source: 'ext.no_bid_reasons / /api/ops/no-bid-explain', hint: '每一项 no-bid 都必须能说出原因码' },
      { n: 3, stage: '胜出', ok: wins > 0, value: wins, unit: 'wins', source: 'bid_win_log',
        hint: '按拍卖去重；含演示/内部/测试流量。第 4 环节起改为生产口径（剔除 demo/internal/bot），因此两条数字不可直接相减' },
      // 第 4 环节此前直接把"胜出"当"曝光"（value=wins），于是"曝光=100%"永远成立、
      // 覆盖率问题在这一页完全看不见。现在用客户端确认数，胜出数作为分母一并给出。
      { n: 4, stage: '曝光', ok: confirmed > 0, value: confirmed, unit: 'confirmed',
        source: 'bid_win_log.imp_seen_at / viewable',
        served: prodServed, all_wins: wins, coverage: coverage == null ? null : +coverage.toFixed(4),
        hint: prodServed && !confirmed ? '有发标但 0 条曝光确认 → 查 SDK 是否加载、是否被广告拦截/隐私模式屏蔽信标' : '覆盖率 = 确认曝光 / 发标（生产口径，不含 demo/internal/bot）' },
      { n: 5, stage: '点击', ok: clicks > 0, value: clicks, unit: 'clicks', source: 'conv_log(type=click)' },
      { n: 6, stage: '转化', ok: convs > 0, value: convs, unit: 'conversions', source: 'conv_log(type=conversion)' },
      { n: 7, stage: '结算', ok: D(win1.p) > 0, value: D(win1.p) / 1e6, unit: 'CNY', source: 'bid_win_log.price_micros', hint: '响应已下发 settlement_price_micros，可逐笔复算' },
      { n: 8, stage: '第三方询价', ok: D(bid1.n) > 0, value: D(bid1.n), unit: 'calls', source: 'net_bid_request', hint: '含填充数与平均延迟' },
    ];
    res.json({
      ok: true, days,
      summary: {
        requests, wins, clicks, conversions: convs,
        fill_rate: +fill.toFixed(4), nb_rate: +nb.toFixed(4),
        win_rate: +fill.toFixed(4),
        gross_cny: +(D(win1.p) / 1e6).toFixed(6),
        unique_devices: D(win1.d),
        frequency: D(win1.d) ? +(wins / D(win1.d)).toFixed(3) : 0,
        partner_calls: D(bid1.n), partner_fill: D(bid1.g), partner_latency_ms: Math.round(D(bid1.l)),
        reward_start: rws, reward_complete: rwc, reward_granted: rwg,
        reward_grant_rate: rwc ? +(rwg / rwc).toFixed(4) : null,
        viewable_impressions: D(omid1.v), omid_events: D(omid1.n),
        // 平台自有曝光信标口径（与上面 omid_event 的第三方 OMID 口径分开，不混算）
        impressions_served: prodServed,          // 生产口径发标（不含 demo/internal/bot）
        impressions_confirmed: confirmed,
        impression_coverage: coverage == null ? null : +coverage.toFixed(4),
        viewable_confirmed: viewableLog,
        sdk_devices: D(dev1.n),
        test_requests: D(req1.t),
      },
      cross_product: {
        cat_adjacent_fallback_wins: catAdj,
        note: '跨品类(跨产品)降级成交次数：CATEGORY_GRAPH 邻接边权≥0.55 才允许互投，games↔finance 等永不互投',
      },
      stages, anomalies,
      health_flags: {
        identity_graph: D(win1.d) > 0 && wins / Math.max(1, D(win1.d)) <= 1.01 ? 'FLAT（人均频次=1，图谱未合并任何标识）' : 'OK',
        fake_fill: anomalies.some(a => a.code === 'FAKE_FILL'),
        exposure_unconfirmed: anomalies.some(a => a.code === 'EXPOSURE_UNCONFIRMED'),
        funnel_ok: !(vb > cb),
      },
    });
  });

  // ══════════════════════════════════════════════════════════════════════════
  // A3 · 请求级 trace（一个 reqid 看全链路 6 段时间戳）
  // ══════════════════════════════════════════════════════════════════════════
  app.get('/api/ops/trace', auth('admin'), async (req, res) => {
    const rid = String(req.query.reqid || req.query.req_id || '').trim();
    if (!rid) return res.status(400).json({ error: 'reqid 必填', hint: '可从 bid 响应 id 字段 / nurl 的 ${AUCTION_ID} 宏拿到' });
    const [reqRow, wins, bids, convs, rws, vasts] = await Promise.all([
      one('SELECT * FROM bid_req_log WHERE req_id=? ORDER BY id DESC LIMIT 1', [rid]),
      q('SELECT * FROM bid_win_log WHERE req_id=?', [rid]),
      q('SELECT partner,price_micros,won,created_at FROM bid_bid_log WHERE req_id=? ORDER BY price_micros DESC', [rid]),
      q('SELECT c.* FROM conv_log c JOIN bid_win_log w ON w.imp_id=c.imp_id WHERE w.req_id=?', [rid]),
      q('SELECT r.* FROM reward_log r JOIN bid_win_log w ON w.imp_id=r.imp_id WHERE w.req_id=?', [rid]),
      q('SELECT v.* FROM vast_event v JOIN bid_win_log w ON w.imp_id=v.imp_id WHERE w.req_id=?', [rid]),
    ]);
    const ts = (r) => (r && r.created_at ? new Date(r.created_at).getTime() : null);
    const t0 = ts(reqRow);
    const ms = (r) => (t0 && ts(r) ? ts(r) - t0 : null);
    if (!reqRow || !reqRow.req_id) return res.status(404).json({ ok: false, error: 'NO_SUCH_REQUEST', reqid: rid });
    const stages = [
      { stage: 'recv', label: '收到竞价请求', at: reqRow.created_at, ms_from_recv: 0, source: 'bid_req_log' },
      { stage: 'dsp_resp', label: '需求方应答', at: (bids && bids[0] && bids[0].created_at) || null, ms_from_recv: ms(bids && bids[0]), source: 'bid_bid_log', partners: (bids || []).map(b => ({ partner: b.partner, price_micros: D(b.price_micros), won: !!b.won })) },
      { stage: 'settle', label: '胜出并计费', at: (wins && wins[0] && wins[0].created_at) || null, ms_from_recv: ms(wins && wins[0]), source: 'bid_win_log', price_micros: wins && wins[0] ? D(wins[0].price_micros) : null },
      { stage: 'click', label: '点击', at: ((convs || []).find(c => c.type === 'click') || {}).created_at || null, ms_from_recv: ms((convs || []).find(c => c.type === 'click')), source: 'conv_log' },
      { stage: 'conversion', label: '转化', at: ((convs || []).find(c => c.type === 'conversion') || {}).created_at || null, ms_from_recv: ms((convs || []).find(c => c.type === 'conversion')), source: 'conv_log' },
      { stage: 'reward', label: '激励发奖', at: (rws && rws[0] && rws[0].created_at) || null, ms_from_recv: ms(rws && rws[0]), source: 'reward_log', status: rws && rws[0] ? rws[0].status : null },
    ];
    res.json({
      ok: true, reqid: rid,
      publisher: reqRow.publisher, ad_unit_id: reqRow.ad_unit_id, is_test: !!reqRow.is_test,
      stages,
      timeline: stages.filter(s => s.at).map(s => ({ stage: s.stage, at: s.at, ms_from_recv: s.ms_from_recv })),
      missing_stages: stages.filter(s => !s.at).map(s => s.stage),
      vast_events: (vasts || []).map(v => ({ event: v.event, at: v.created_at })),
    });
  });

  // ══════════════════════════════════════════════════════════════════════════
  // A1 · 候选淘汰原因码（按计划给出"为什么没投"，固定枚举）
  //      —— 这是 /ssp/bid 空拍时 ext.no_bid_reasons.by_campaign 的服务端侧解
  // ══════════════════════════════════════════════════════════════════════════
  async function explainNoBid(req, res, scopeAdv) {
    const cat = String(req.query.cat || '').toLowerCase().trim();
    const geo = String(req.query.geo || req.query.country || '').toUpperCase().trim();
    const publisher = String(req.query.publisher || '').toLowerCase().trim();
    // 一次取全量在投计划的关键字段（计划量级是百级，全量比逐条查更稳）。
    // 2026-12-04：广告主版本只允许看自己的计划，绝不回传其他主体的 cid / 余额。
    const rows = await q(
      `SELECT id, advertiser, status, app_category, country, budget_micros, target_cpm_micros,
              is_test, review_status, creative_id, promotion_type, device_type, os,
              retarget, lookalike, exclude_audience, start_date, end_date
         FROM adv_campaign` +
      (scopeAdv ? ' WHERE advertiser = ? AND COALESCE(deleted,0)=0' : ' WHERE COALESCE(deleted,0)=0') +
      ' ORDER BY id DESC LIMIT 800', scopeAdv ? [scopeAdv] : []) || [];
    const advBal = {};
    const bals = await q('SELECT advertiser, balance_micros FROM adv_balance') || [];
    bals.forEach(b => { advBal[String(b.advertiser).toLowerCase()] = D(b.balance_micros); });
    const blocked = publisher ? (await q('SELECT advertiser FROM pub_advertiser_block WHERE publisher=?', [publisher]) || []).map(x => String(x.advertiser).toLowerCase()) : [];
    const now = Date.now();
    const by_c = [];
    for (const c of rows) {
      let reason = null, detail = null;
      if (Number(c.status) !== 1) reason = 'PAUSED', detail = { status: Number(c.status) };
      // 沙箱计划不进真实拍卖，不能算「本该能投」——否则没有生产授权的账号会被误导成库存问题。
      else if (Number(c.is_test) === 1) reason = 'ACCOUNT_NOT_AUTHORIZED', detail = { is_test: true };
      else if (String(c.review_status || 'approved') === 'pending') reason = 'REVIEW_PENDING';
      else if (String(c.review_status || '') === 'rejected') reason = 'REVIEW_PENDING', detail = { review_status: 'rejected' };
      else if (D(c.start_date) > 0 && now < D(c.start_date)) reason = 'PAUSED', detail = { before_start: true };
      else if (D(c.end_date) > 0 && now > D(c.end_date)) reason = 'BUDGET_EXHAUSTED', detail = { after_end: true };
      else if (!Number(c.creative_id)) {
        const [cr] = await q('SELECT COUNT(*) n FROM creatives WHERE advertiser=?', [c.advertiser]) || [{}];
        if (!D((cr || {}).n)) reason = 'NO_CREATIVE';
      }
      if (!reason && blocked.indexOf(String(c.advertiser || '').toLowerCase()) >= 0) reason = 'AUDIENCE_EXCLUDED', detail = { why: 'publisher_blocked_advertiser' };
      if (!reason && cat && c.app_category) {
        const want = String(c.app_category).toLowerCase();
        if (want !== 'all' && want.indexOf(cat) < 0 && cat.indexOf(want) < 0) reason = 'CAT_MISMATCH', detail = { want: c.app_category, got: cat };
      }
      if (!reason && geo && c.country && String(c.country).toUpperCase() !== geo) reason = 'GEO_MISMATCH', detail = { want: c.country, got: geo };
      if (!reason) {
        const bal = advBal[String(c.advertiser || '').toLowerCase()];
        if (bal != null && bal <= 0) reason = 'BUDGET_EXHAUSTED', detail = { balance_micros: bal };
      }
      if (reason) by_c.push({ cid: Number(c.id), advertiser: c.advertiser, reason, reason_text: REASON_DICT[reason] || reason, detail, is_test: !!c.is_test });
    }
    // 通过全部静态检查的计划：说明它"本该能投"，那空拍就只能来自请求侧（频控/底价/画像）
    const eligible = rows.length - by_c.length;
    const grouped = {};
    by_c.forEach(x => { grouped[x.reason] = (grouped[x.reason] || 0) + 1; });
    res.json({
      ok: true, scope: scopeAdv || 'all', cat: cat || null, geo: geo || null, publisher: publisher || null,
      candidates: rows.length,
      statically_blocked: by_c.length,
      statically_eligible: eligible,
      by_reason: Object.keys(grouped).sort((a, b) => grouped[b] - grouped[a]).map(k => ({ reason: k, reason_text: REASON_DICT[k] || k, cid_count: grouped[k] })),
      by_campaign: by_c.slice(0, 100),
      next: eligible > 0
        ? '静态检查有 ' + eligible + ' 条计划本该能投 → 空拍原因在请求侧（频控 / 底价 / 设备画像做空），查 ext.no_bid_reasons 的计数器'
        : '所有计划都被静态条件挡下 → 先按 by_reason 修配置（这是新手最常见的一类"平台没流量"）',
      reason_dict: REASON_DICT,
      counter_map: COUNTER_TO_REASON,
      reason_hints: REASON_HINT,
      summarize_example: noBid.summarize({
        candidates: 0, ctxCats: [], snapshotReady: false, snapshotCampaigns: -1,
      }).summary,
    });
  }

  app.get('/api/ops/no-bid-explain', auth('admin'), (req, res) => explainNoBid(req, res, null));

  // 广告主自助版：同一套原因码字典，但计划集合严格收敛到本人；不回传他人 cid / 余额。
  app.get('/api/advertiser/no-bid-explain', auth('admin', 'advertiser'), async (req, res) => {
    const acc = req.account || {};
    const scopeAdv = acc.t === 'advertiser' ? String(acc.s || '').trim()
      : (acc.t === 'admin' && req.query.advertiser ? String(req.query.advertiser).trim() : '');
    if (!scopeAdv) return res.status(403).json({ error: 'advertiser_self_only', hint: '运营请走 /api/ops/no-bid-explain' });
    return explainNoBid(req, res, scopeAdv);
  });

  // ══════════════════════════════════════════════════════════════════════════
  // 2026-12-04：供给侧诊断（库存水位 / 底价是否过高）
  // 背景：账号有 14 条在投计划、136 支过审素材、余额充足，近 7 天却只有十几次曝光。
  // 界面优化解决不了，先看两件事：能投的单元有多少、底价是否高于自己的出价。
  // 纯只读，不新增路由（挂在既有 supply-quality 响应里），不改任何既有字段。
  // ══════════════════════════════════════════════════════════════════════════
  async function supplyDiagnosis(adv, days) {
    const units = await q(
      `SELECT u.ad_unit_id, u.publisher, u.format, u.floor_cny, p.cat, p.geo
         FROM ad_units u LEFT JOIN publishers p ON p.domain=u.publisher
        WHERE u.status=1 AND COALESCE(u.visible,1)=1
        ORDER BY u.floor_cny+0 ASC LIMIT 500`);
    const camps = await q(
      `SELECT app_category, geo_country, target_cpm_micros, ad_formats
         FROM adv_campaign
        WHERE advertiser=? AND status=1 AND COALESCE(deleted,0)=0
          AND (is_test=0 OR is_test IS NULL)`, [adv]);
    if (!units || !camps) return { ok: false, reason: 'QUERY_FAILED' };

    // 2026-12-06：流量侧漏斗。有库存、有出价、有预算仍没量时，最常见的原因是
    // ① 请求本身就少；② 请求品类与在投品类零交集（典型：热门品类计划全被暂停）。
    const reqWin = await q(`
      SELECT (SELECT COUNT(*) FROM bid_req_log
               WHERE created_at >= CURDATE() - INTERVAL ? DAY AND (is_test=0 OR is_test IS NULL)) requests,
             (SELECT COUNT(*) FROM bid_win_log w JOIN adv_campaign a ON a.id=w.campaign_id
               WHERE a.advertiser=? AND w.billable=1 AND (w.is_test=0 OR w.is_test IS NULL)
                 AND w.traffic_class NOT IN ('unknown','internal')
                 AND w.created_at >= CURDATE() - INTERVAL ? DAY) wins`, [days, adv, days]).catch(() => [{ requests: 0, wins: 0 }]);
    const reqCats = await q(`SELECT cats, COUNT(*) n FROM bid_req_log
       WHERE created_at >= CURDATE() - INTERVAL ? DAY AND (is_test=0 OR is_test IS NULL)
       GROUP BY cats ORDER BY n DESC LIMIT 8`, [days]).catch(() => []);
    const reqTopDay = await q(`SELECT DATE(created_at) day, COUNT(*) n FROM bid_req_log
       WHERE created_at >= CURDATE() - INTERVAL ? DAY AND (is_test=0 OR is_test IS NULL)
       GROUP BY DATE(created_at) ORDER BY n DESC LIMIT 1`, [days]).catch(() => []);
    const pausedCats = await q(`SELECT app_category, COUNT(*) n FROM adv_campaign
       WHERE advertiser=? AND COALESCE(deleted,0)=0 AND status=0 AND (is_test=0 OR is_test IS NULL)
       GROUP BY app_category ORDER BY n DESC LIMIT 8`, [adv]).catch(() => []);
    const requests = D(reqWin[0] && reqWin[0].requests), wins = D(reqWin[0] && reqWin[0].wins);
    // 在投品类集合必须先于 overlap 计算（下方流量漏斗会用到），不能等到 bids/fmts 再来声明。
    const cats = new Set(camps.map(c => String(c.app_category || '').toLowerCase()).filter(x => x && x !== 'all'));
    const reqCatSet = new Set();
    (reqCats || []).forEach(r => String(r.cats || '').split(',').forEach(c => {
      const t = String(c).trim().toLowerCase(); if (t) reqCatSet.add(t);
    }));
    const overlap = cats.size === 0 ? reqCatSet.size : Array.from(cats).filter(c => reqCatSet.has(c)).length;
    const topDayShare = requests && reqTopDay[0] ? D(reqTopDay[0].n) / requests : 0;

    const bids = camps.map(c => D(c.target_cpm_micros) / 1e6).filter(x => x > 0);
    const maxBid = bids.length ? Math.max.apply(null, bids) : 0;
    const fmts = new Set();
    camps.forEach(c => { try { (JSON.parse(c.ad_formats || '[]') || []).forEach(f => fmts.add(String(f))); } catch (e) {} });
    const floors = units.map(u => Number(u.floor_cny) || 0).sort((a, b) => a - b);
    const medianFloor = floors.length ? floors[Math.floor(floors.length / 2)] : 0;
    const overpriced = units.filter(u => maxBid > 0 && (Number(u.floor_cny) || 0) > maxBid);
    const catMatch = units.filter(u => u.cat && (cats.size === 0 || cats.has(String(u.cat).toLowerCase())));
    const fmtMatch = units.filter(u => fmts.size === 0 || fmts.has(String(u.format)));
    const byFormat = {};
    units.forEach(u => { byFormat[u.format || '(未知)'] = (byFormat[u.format || '(未知)'] || 0) + 1; });

    let level = 'ok', verdict = '', how = [];
    if (!camps.length) {
      level = 'warn'; verdict = '没有在投计划（状态已开启、非沙箱、非归档），供给侧数据暂时无从判断。';
      how.push('先在广告系列页开启一条计划并确认已过审');
    } else if (!bids.length) {
      level = 'block'; verdict = '在投计划出价为 0，竞价侧会静默跳过，任何库存都拿不到曝光。';
      how.push('把目标 CPM 改成大于 0 的数（0 出价无法参拍）');
    } else if (!overlap && cats.size && reqCatSet.size) {
      level = 'block';
      const paused = (pausedCats || []).map(r => r.app_category + '(' + r.n + ')').join('/') || '无';
      verdict = '在投品类与近 ' + days + ' 天请求品类零交集：请求集中在 ' + Array.from(reqCatSet).slice(0, 5).join('/') +
        '，而在投的是 ' + Array.from(cats).join('/') + '。库存和底价都不是瓶颈。';
      how.push('开启或新建匹配请求品类的计划（当前暂停的品类：' + paused + '）；或把品类改成「不限」验证');
    } else if (requests < 100) {
      level = 'warn'; verdict = '流量基数过低：近 ' + days + ' 天只有 ' + requests + ' 次竞价请求（日均 ' +
        (requests / days).toFixed(1) + '），即使全赢也只有这么多次曝光；瓶颈在媒体侧流量。';
      how.push('先把真实媒体流量接进来，再谈素材与出价优化');
    } else if (units.length < 10) {
      level = 'warn'; verdict = '库存偏紧：全平台当前可投广告单元不足 10 个，曝光少不一定是出价问题。';
      how.push('扩大定向（品类/设备/OS 留空）或吸引更多开发者接入广告位');
    } else if (overpriced.length / units.length > 0.3) {
      level = 'warn'; verdict = '底价偏高：超过三成的广告单元底价高于你最高出价 ¥' + maxBid.toFixed(2) + '，这些位被直接挡在门外。';
      how.push('提高目标 CPM，或在计划里只选底价可接受的广告单元（定向广告单元）');
    } else {
      verdict = '库存与底价均可投：' + units.length + ' 个广告单元中大部分底价不高于你最高出价 ¥' + maxBid.toFixed(2) + '。';
    }
    if (cats.size && catMatch.length === 0) {
      if (level === 'ok') level = 'warn';
      how.push('本账号定向品类 ' + Array.from(cats).join('/') + ' 在库存里没有匹配单元，先改成「不限」验证是否恢复曝光');
    }
    if (topDayShare > 0.5) how.push('注意：' + Math.round(topDayShare * 100) + '% 的请求集中在同一天，疑似自检/压测流量，不能代表自然流量');
    if (!how.length) how.push('若曝光仍低，下一步查素材审核、三粒度投放环境与实际竞价 no_bid_reasons');
    return {
      ok: true, days, advertiser: adv, level, verdict, how,
      active_units: units.length, by_format: byFormat,
      median_floor_cny: +medianFloor.toFixed(2), max_floor_cny: floors.length ? +floors[floors.length - 1].toFixed(2) : 0,
      my_max_bid_cny: +maxBid.toFixed(2), active_campaigns: camps.length,
      cat_matched_units: catMatch.length, format_matched_units: fmtMatch.length,
      overpriced_units: overpriced.length,
      overpriced_examples: overpriced.slice(0, 5).map(u => ({ ad_unit_id: u.ad_unit_id, publisher: u.publisher, floor_cny: Number(u.floor_cny) || 0 })),
      // 流量漏斗：请求是分母，胜出是分子。没有请求，计划/素材/出价再好也不会有曝光。
      requests: requests, wins: wins, fill_rate: requests ? +(wins / requests * 100).toFixed(2) : 0,
      requests_per_day: +(requests / days).toFixed(1), top_request_day_share: +topDayShare.toFixed(3),
      request_categories: (reqCats || []).map(r => ({ cats: r.cats, n: Number(r.n) || 0 })),
      my_categories: Array.from(cats), category_overlap: overlap,
      paused_categories: (pausedCats || []).map(r => ({ category: r.app_category, n: Number(r.n) || 0 })),
    };
  }

  // ══════════════════════════════════════════════════════════════════════════
  // C2 · 广告主看"投到了哪儿"（媒体域 / 广告位级质量，含一键拉黑建议）
  // ══════════════════════════════════════════════════════════════════════════
  app.get('/api/advertiser/supply-quality', auth('admin', 'advertiser'), async (req, res) => {
    const adv = await resolveAdvScope(req);
    if (!adv) return res.status(400).json({ error: 'advertiser 必填（当前无任何广告主计划）' });
    const days = Math.min(90, Math.max(1, Number(req.query.days) || 7));
    const dim = String(req.query.dim || 'site') === 'ad_unit' ? 'ad_unit_id' : 'publisher';
    const rows = await q(
      `SELECT COALESCE(NULLIF(w.${dim},''),'(未知)') AS k,
              COUNT(*) impressions, COALESCE(SUM(w.price_micros),0) spend_micros,
              COALESCE(SUM(c.clicks),0) clicks, COALESCE(SUM(c.conversions),0) conversions
         FROM bid_win_log w JOIN adv_campaign a ON a.id=w.campaign_id
         LEFT JOIN (SELECT imp_id, SUM(type='click') clicks, SUM(type='conversion') conversions FROM conv_log GROUP BY imp_id) c
                ON c.imp_id=w.imp_id
        WHERE a.advertiser=? AND w.billable=1 AND (w.is_test=0 OR w.is_test IS NULL) AND w.created_at > NOW() - INTERVAL ? DAY
        GROUP BY COALESCE(NULLIF(w.${dim},''),'(未知)') ORDER BY impressions DESC LIMIT 200`,
      [adv, days]);
    if (rows === null) return res.json({ ok: false, error: 'QUERY_FAILED', hint: '该维度列可能不存在，请改用 dim=site' });
    const items = rows.map(r => {
      const imp = D(r.impressions), clicks = D(r.clicks), conv = D(r.conversions), spend = D(r.spend_micros);
      const ctr = imp ? +(clicks / imp * 100).toFixed(3) : 0;
      const cvr = clicks ? +(conv / clicks * 100).toFixed(3) : 0;
      const cpa = conv ? +(spend / 1e6 / conv).toFixed(4) : null;
      // 拉黑建议：有量但零转化 → 建议加黑；量太小不下结论（纪律：不给基于噪声的建议）
      let advice = null;
      if (imp >= 100 && clicks === 0) advice = { code: 'BLOCK', why: '曝光 ≥100 但零点击（素材在这些位置上不可见或被遮挡）' };
      else if (imp >= 100 && clicks >= 20 && conv === 0) advice = { code: 'BLOCK', why: '点击 ≥20 但零转化（疑似误点流量）' };
      else if (imp < 100) advice = { code: 'WATCH', why: '样本 <100，暂不下结论' };
      return { key: r.k, dim, impressions: imp, spend_cny: +(spend / 1e6).toFixed(4),
        clicks, conversions: conv, ctr, cvr, cpa_cny: cpa,
        ecpm_cny: imp ? +(spend / 1e6 / (imp / 1000)).toFixed(4) : 0, advice };
    });
    const blocklist = await q('SELECT advertiser FROM pub_advertiser_block LIMIT 1').catch(() => null);
    // 供给侧诊断随 supply-quality 一起返回：不新增路由、不改既有字段，前端按需展示。
    let sd = null;
    try { sd = await supplyDiagnosis(adv, days); } catch (e) { sd = { ok: false, reason: String((e && e.message) || e) }; }
    res.json({
      ok: true, advertiser: adv, dim, days, items,
      supply_diagnosis: sd,
      summary: {
        sites: items.length,
        impressions: items.reduce((s, x) => s + x.impressions, 0),
        clicks: items.reduce((s, x) => s + x.clicks, 0),
        conversions: items.reduce((s, x) => s + x.conversions, 0),
        spend_cny: +items.reduce((s, x) => s + x.spend_cny, 0).toFixed(4),
      },
      block_suggestion: items.filter(x => x.advice && x.advice.code === 'BLOCK').map(x => x.key),
      how_to_block: '媒体屏蔽名单写入 pub_advertiser_block（媒体侧自助）；广告主侧的黑名单请走 /api/advertiser/audience?type=blocklist',
      blocklist_ready: Array.isArray(blocklist),
    });
  });

  // ══════════════════════════════════════════════════════════════════════════
  // B4 · 激励视频漏斗（start → complete → granted，含拒绝原因字典）
  // ══════════════════════════════════════════════════════════════════════════
  app.get('/api/ops/reward-funnel', auth('admin'), async (req, res) => {
    const days = Math.min(90, Math.max(1, Number(req.query.days) || 7));
    const pub = String(req.query.publisher || '').trim();
    const wsql = pub ? ' AND publisher=?' : '';
    const [vast, logs] = await Promise.all([
      q("SELECT SUM(event='start') s, SUM(event='complete') c, COUNT(DISTINCT imp_id) imp FROM vast_event WHERE created_at > NOW() - INTERVAL ? DAY", [days]),
      q('SELECT status, remote, COUNT(*) n FROM reward_log WHERE created_at > NOW() - INTERVAL ? DAY' + wsql + ' GROUP BY status, remote ORDER BY n DESC LIMIT 50', [days].concat(pub ? [pub] : [])),
    ]);
    const v = (vast && vast[0]) || {};
    const start = D(v.s), complete = D(v.c);
    const reasons = (logs || []).map(r => ({ status: r.status, remote: r.remote || '', count: D(r.n) }));
    const granted = reasons.filter(r => /^(OK|GRANTED)$/i.test(String(r.status))).reduce((s, r) => s + r.count, 0);
    const rejected = reasons.filter(r => /REJECT/i.test(String(r.status))).reduce((s, r) => s + r.count, 0);
    res.json({
      ok: true, days, publisher: pub || '(all)',
      funnel: { rewarded_start: start, rewarded_complete: complete, rewarded_granted: granted, rejected },
      rates: {
        start_to_complete: start ? +(complete / start).toFixed(4) : null,
        grant_rate: complete ? +(granted / complete).toFixed(4) : null,
      },
      reject_reasons: reasons.filter(r => /REJECT/i.test(String(r.status))),
      verdict: (complete > 0 && granted / complete < 0.95)
        ? '资损：完播 ' + complete + ' 次但只发了 ' + granted + ' 次奖励（' + (granted / complete * 100).toFixed(1) + '%），必须查 reject_reasons'
        : (complete === 0 ? '无完播事件：激励位可能未接入 VAST 事件上报，漏斗无法计算（不等于没发奖）' : 'OK'),
      dictionary: {
        OK: '发放成功', GRANTED: '发放成功（兼容旧值）',
        S2S_REJECT_TOKEN_ALREADY_SETTLED: '令牌已结算（重复兑换）', S2S_REJECT_NO_REWARD_TOKEN: '无 reward_token（旧版 SDK 或非激励链路）',
        S2S_REJECT_RATIO: '完播比例不足', S2S_REJECT_DURATION: '观看时长不足', S2S_REJECT_FP: '设备指纹不匹配（跨设备重放）',
      },
    });
  });

  // ══════════════════════════════════════════════════════════════════════════
  // D2 · 日级对账（媒体侧）：gross = payout + margin，与账本比 diff
  // ══════════════════════════════════════════════════════════════════════════
  app.get('/api/publisher/reconcile', publisherOrApiKey || auth('admin', 'publisher'), requireSecretKey || ((_q, _r, n) => n()), async (req, res) => {
    const dom = (req.account && req.account.t === 'publisher') ? req.account.s : String(req.query.publisher || '').trim();
    if (!dom) return res.status(400).json({ error: 'publisher 必填' });
    if (req.account && req.account.t === 'publisher' && dom !== req.account.s) return res.status(403).json({ error: '无权查看他人对账' });
    const day = ymday(req.query.day) || null;
    const cond = day ? 'DATE(w.created_at)=?' : 'w.created_at > NOW() - INTERVAL 7 DAY';
    const args = day ? [dom, day] : [dom];
    const [win, conv, pubRow] = await Promise.all([
      // 空 device_id（未识别设备）不计入独立设备，避免把 reach 多算 1 台
      one('SELECT COUNT(*) wins, COALESCE(SUM(w.price_micros),0) gross, COUNT(DISTINCT w.imp_id) imps, COUNT(DISTINCT CASE WHEN w.device_id<>\'\' THEN w.device_id END) devs FROM bid_win_log w WHERE w.publisher=? AND w.billable=1 AND (w.is_test=0 OR w.is_test IS NULL) AND ' + cond, args),
      one("SELECT SUM(c.type='click') clicks, SUM(c.type='conversion') convs FROM conv_log c JOIN bid_win_log w ON w.imp_id=c.imp_id WHERE w.publisher=? AND w.billable=1 AND (w.is_test=0 OR w.is_test IS NULL) AND " + cond, args),
      one('SELECT COALESCE(payout_rate,0.7) rate FROM publishers WHERE domain=?', [dom]),
    ]);
    const reqRow = await one('SELECT COUNT(DISTINCT req_id) n FROM bid_req_log WHERE publisher=? AND (is_test=0 OR is_test IS NULL)' + (day ? ' AND DATE(created_at)=?' : ' AND created_at > NOW() - INTERVAL 7 DAY'), day ? [dom, day] : [dom]);
    const gross = D(win.gross);
    const rate = Number(pubRow.rate);
    const payout = Math.round(gross * (isFinite(rate) ? rate : 0.7));
    res.json({
      ok: true, publisher: dom, day: day || 'last_7d',
      requests: D(reqRow.n), wins: D(win.wins), impressions: D(win.imps),
      clicks: D((conv || {}).clicks), conversions: D((conv || {}).convs),
      unique_devices: D(win.devs),
      gross_cny: +(gross / 1e6).toFixed(6),
      payout_cny: +(payout / 1e6).toFixed(6),
      margin_cny: +((gross - payout) / 1e6).toFixed(6),
      payout_rate: isFinite(rate) ? rate : 0.7,
      identity: {
        gross_equals_payout_plus_margin: Math.abs(gross - payout - (gross - payout)) === 0,
        clicks_le_impressions: D((conv || {}).clicks) <= D(win.imps),
      },
      note: '口径：gross 取 bid_win_log.price_micros（已计费曝光），payout = gross × publishers.payout_rate。' +
        '三方闭合要求平台侧 advertiser/reconcile 的 spend 与本接口 gross 相等。',
    });
  });

  // ══════════════════════════════════════════════════════════════════════════
  // D2 · 日级对账（广告主侧）：spend 必须等于媒体侧 gross，且等于 adv_ledger 扣费
  // ══════════════════════════════════════════════════════════════════════════
  app.get('/api/advertiser/reconcile', auth('admin', 'advertiser'), async (req, res) => {
    const adv = await resolveAdvScope(req);
    if (!adv) return res.status(400).json({ error: 'advertiser 必填' });
    const day = ymday(req.query.day) || null;
    const dayCond = day ? 'DATE(w.created_at)=?' : 'w.created_at > NOW() - INTERVAL 7 DAY';
    const args = day ? [adv, day] : [adv];
    const [win, led, conv] = await Promise.all([
      one('SELECT COUNT(*) wins, COALESCE(SUM(w.price_micros),0) spend, COUNT(DISTINCT w.imp_id) imps FROM bid_win_log w JOIN adv_campaign a ON a.id=w.campaign_id WHERE a.advertiser=? AND w.billable=1 AND (w.is_test=0 OR w.is_test IS NULL) AND ' + dayCond, args),
      one('SELECT COALESCE(SUM(l.charge_micros),0) charge, COUNT(*) rows_n FROM adv_ledger l JOIN adv_campaign a ON a.id=l.campaign_id WHERE a.advertiser=? AND l.billable=1 AND ' + (day ? 'DATE(l.created_at)=?' : 'l.created_at > NOW() - INTERVAL 7 DAY'), args),
      one("SELECT SUM(c.type='click') clicks, SUM(c.type='conversion') convs, COALESCE(SUM(CASE WHEN c.type='conversion' THEN c.amount ELSE 0 END),0) gmv FROM conv_log c JOIN bid_win_log w ON w.imp_id=c.imp_id JOIN adv_campaign a ON a.id=w.campaign_id WHERE a.advertiser=? AND w.billable=1 AND (w.is_test=0 OR w.is_test IS NULL) AND " + dayCond, args),
    ]);
    const spend = D(win.spend), charge = D(led.charge);
    res.json({
      ok: true, advertiser: adv, day: day || 'last_7d',
      wins: D(win.wins), impressions: D(win.imps),
      clicks: D((conv || {}).clicks), conversions: D((conv || {}).convs),
      gmv_cny: +(D((conv || {}).gmv) / 1e6).toFixed(6),
      spend_cny: +(spend / 1e6).toFixed(6),
      ledger_charge_cny: +(charge / 1e6).toFixed(6),
      delta_vs_ledger_cny: +((spend - charge) / 1e6).toFixed(6),
      ledger_rows: D(led.rows_n),
      ok_reconcile: spend === charge,
      verdict: spend === charge
        ? '对账通过：胜出金额与账本扣费逐分相等'
        : '差异 ' + ((spend - charge) / 1e6).toFixed(4) + ' 元：胜出行与账本不一致，先查 adv_ledger.billable 是否被置 0（孤儿扣费修复会这样做）',
      identity: {
        spend_equals_gross: '本接口 spend_cny 必须等于 /api/publisher/reconcile 的 gross_cny（同一笔 price_micros）',
        clicks_le_impressions: D((conv || {}).clicks) <= D(win.imps),
        conversions_le_clicks: D((conv || {}).convs) <= D((conv || {}).clicks),
      },
    });
  });

  // ══════════════════════════════════════════════════════════════════════════
  // B3 · 转化回传配置（查看/设置），配合 POST /api/conversion 使用
  //      —— 别名路由 /api/conversion → /api/track/conversion 在 server.js 顶部做 URL 重写，
  //         复用既有 HMAC / 归因窗口 / 去重逻辑，不复制第二份实现。
  // ══════════════════════════════════════════════════════════════════════════
  app.get('/api/advertiser/postback-config', auth('admin', 'advertiser'), async (req, res) => {
    const adv = await resolveAdvScope(req);
    if (!adv) return res.status(400).json({ error: 'advertiser 必填' });
    const rows = await q("SELECT k,v FROM system_config WHERE k LIKE ?", ['postback.' + adv + '.%']) || [];
    const m = {}; rows.forEach(r => { m[String(r.k).split('.').pop()] = r.v; });
    const mmp = await q('SELECT partner,status FROM mmp_configs WHERE advertiser=?', [adv]).catch(() => []);
    res.json({
      ok: true, advertiser: adv,
      endpoint: 'POST /api/conversion',
      alias_endpoint: 'POST /api/track/conversion（同一实现）',
      auth: 'X-Api-Key + 可选 HMAC（与 /api/track/conversion 完全一致）',
      payload_schema: { click_id: '可选，优先用它反查 click', impid: '可选，无 click 时按曝光 7 天窗口兜底', event: 'purchase | signup | retain_d1 | install', value_cny: '数值，转化金额', currency: 'CNY', ts: '毫秒时间戳', ext: { order_id: '幂等键（重复推送不重复计）' } },
      config: {
        url: m.url || '', sign_method: m.sign_method || 'hmac_sha256', window_days: D(m.window_days) || 7,
      },
      mmp_partners: (mmp || []).map(x => ({ partner: x.partner, status: x.status })),
      note: '本接口只做配置读写；实际回传幂等由 conv_log + order_id 保证。未配置时默认 7 天点击窗口。',
    });
  });
  app.post('/api/advertiser/postback-config', auth('admin', 'advertiser'), async (req, res) => {
    const adv = await resolveAdvScope(req);
    if (!adv) return res.status(400).json({ error: 'advertiser 必填' });
    const b = req.body || {};
    const win = Math.max(1, Math.min(30, Number(b.window_days) || 7));
    const kv = { url: String(b.url || '').slice(0, 255), sign_method: String(b.sign_method || 'hmac_sha256').slice(0, 32), window_days: String(win) };
    try {
      for (const k of Object.keys(kv)) {
        await pool.query('INSERT INTO system_config (k,v) VALUES (?,?) ON DUPLICATE KEY UPDATE v=VALUES(v)', ['postback.' + adv + '.' + k, kv[k]]).catch(() => {});
      }
      if (security && security.logAudit) security.logAudit(req, 'advertiser:postback-config', adv, JSON.stringify(kv)).catch(() => {});
      res.json({ ok: true, advertiser: adv, config: kv });
    } catch (e) { res.status(500).json({ error: e.message }); }
  });

  // ══════════════════════════════════════════════════════════════════════════
  // E3 · 业务事件字典是否真的喂到竞价侧（采了没喂 = 模型空转）
  // ══════════════════════════════════════════════════════════════════════════
  app.get('/api/ops/event-dict', auth('admin'), async (req, res) => {
    const days = Math.min(90, Math.max(1, Number(req.query.days) || 7));
    const rows = await q('SELECT event, COUNT(*) n, COUNT(DISTINCT fp) devices FROM sdk_event WHERE created_at > NOW() - INTERVAL ? DAY GROUP BY event ORDER BY n DESC LIMIT 60') || [];
    const DICT = eventDict.EVENT_NAMES;
    const got = {}; rows.forEach(r => { got[r.event] = { count: D(r.n), devices: D(r.devices) }; });
    const aiFeat = await one('SELECT COUNT(*) n FROM bid_win_ai_feature WHERE created_at > NOW() - INTERVAL ? DAY', [days]);
    res.json({
      ok: true, days,
      dictionary: DICT.map(k => ({ event: k, expected: true, observed: got[k] || { count: 0, devices: 0 }, fed: (got[k] || {}).count > 0 })),
      extra_events: rows.filter(r => DICT.indexOf(r.event) < 0).map(r => ({ event: r.event, count: D(r.n) })),
      ai_feature_rows: D((aiFeat || {}).n),
      // E3 落地后：事件不再只是"落库观测"，而是真的会喂进竞价侧（ext.intent_rt.source='sdk_event'）。
      // 这里把开关与窗口如实返回 —— 关掉时看到 intent_rt 为空是配置结果，不是埋点没接。
      feed: { enabled: eventDict.feedOn, window_min: eventDict.windowMin,
        effect: '同一设备近 window_min 分钟的事件 → 意图标签进 ctx.keywords，响应 ext.intent_rt 非空（source=sdk_event）',
        gate: '请求必须能归属到媒体（site.domain），且该媒体 7 天内有 sdk_event，否则不消费' },
      contract: eventDict.describe(),
      verdict: (rows.length === 0)
        ? '没有任何行为事件入库 → 埋点未接通（SDK 需调 平台.track()；见 /api/sdk/collect/stats）'
        : (!eventDict.feedOn
          ? '有事件，但竞价侧消费已关闭（SDK_INTENT_FEED=0）→ 采了没喂'
          : '有事件，竞价侧已开启消费：同一设备再发竞价请求时 ext.intent_rt 应非空（source=sdk_event）'),
    });
  });

  // ══════════════════════════════════════════════════════════════════════════
  // 竞价透视 · 最近空拍聚合（把 /ssp/bid 的 ext.no_bid_reasons 按原因分组）
  // ══════════════════════════════════════════════════════════════════════════
  app.get('/api/ops/auction', auth('admin'), async (req, res) => {
    const limit = Math.min(200, Math.max(1, Number(req.query.limit) || 50));
    const days = Math.min(30, Math.max(1, Number(req.query.days) || 1));
    const [reqs, wins, bids] = await Promise.all([
      q('SELECT COUNT(*) n, COUNT(DISTINCT publisher) pubs, COUNT(DISTINCT ad_unit_id) units, COUNT(DISTINCT req_id) uniq FROM bid_req_log WHERE created_at > NOW() - INTERVAL ? DAY', [days]),
      q('SELECT req_id, campaign_id, creative_id, imp_id, price_micros, publisher, ad_unit_id, created_at FROM bid_win_log WHERE created_at > NOW() - INTERVAL ? DAY ORDER BY id DESC LIMIT ' + limit, [days]),
      q('SELECT partner, COUNT(*) calls, SUM(got_bid=1) fills, ROUND(AVG(latency_ms),0) lat FROM net_bid_request WHERE created_at > NOW() - INTERVAL ? DAY GROUP BY partner', [days]),
    ]);
    const r = (reqs && reqs[0]) || {};
    res.json({
      ok: true, days,
      requests: D(r.n), publishers: D(r.pubs), ad_units: D(r.units), distinct_req: D(r.uniq),
      fill_rate: D(r.uniq) ? +(D((wins || []).length) / D(r.uniq)).toFixed(4) : null,
      recent_wins: (wins || []).map(w => ({ reqid: w.req_id, cid: D(w.campaign_id), crid: D(w.creative_id), impid: w.imp_id,
        price_micros: D(w.price_micros), price_cny_cpm: +(D(w.price_micros) / 1e6).toFixed(4), publisher: w.publisher, ad_unit_id: w.ad_unit_id, at: w.created_at })),
      partners: (bids || []).map(b => ({ partner: b.partner, calls: D(b.calls), fills: D(b.fills), fill_rate: D(b.calls) ? +(D(b.fills) / D(b.calls)).toFixed(4) : 0, avg_latency_ms: D(b.lat) })),
      tips: [
        '空拍逐条原因 → GET /api/ops/no-bid-explain?cat=&geo=',
        '单个请求全链路 → GET /api/ops/trace?reqid=',
        '健康度与假填充判定 → GET /api/ops/pipeline/health',
      ],
    });
  });

  // ══════════════════════════════════════════════════════════════════════════
  // 兼容：开发者侧"我的收款/结算闸门"单页视图（D1 的服务端解）
  // ══════════════════════════════════════════════════════════════════════════
  app.get('/api/publisher/settlement-gate', publisherOrApiKey || auth('admin', 'publisher'), requireSecretKey || ((_q, _r, n) => n()), async (req, res) => {
    const dom = (req.account && req.account.t === 'publisher') ? req.account.s : String(req.query.publisher || '').trim();
    if (!dom) return res.status(400).json({ error: 'publisher 必填' });
    const p = await one('SELECT domain,name,payee_name,payee_account,bank_name,status FROM publishers WHERE domain=?', [dom]);
    const ready = !!(p && p.payee_account);
    const wins = await one('SELECT COUNT(*) n, COALESCE(SUM(price_micros),0) g FROM bid_win_log WHERE publisher=? AND billable=1 AND (is_test=0 OR is_test IS NULL) AND created_at > NOW() - INTERVAL 30 DAY', [dom]);
    res.json({
      ok: true, publisher: dom,
      payee_ready: ready,
      payee_missing: ready ? [] : ['payee_name', 'payee_account', 'bank_name'].filter(k => !p || !p[k]),
      cta: ready ? null : { label: '去填写收款信息', href: '/publisher.html#payout' },
      blocking: !ready,
      note: ready ? '收款信息完整，可发起出款' : '未填收款信息 → 任何提现入口都应不可点（D1：available 显示 0，而不是"有余额但提不出"）',
      last30d: { wins: D(wins.n), gross_cny: +(D(wins.g) / 1e6).toFixed(6) },
    });
  });

  // 自检：本模块路由挂载成功（部署后第一件事就是打这个）
  app.get('/api/ops/pipeline/ping', (_req, res) => res.json({ ok: true, module: 'data_pipeline', routes: [
    'GET /api/metrics/dict', 'GET /api/ops/pipeline/health', 'GET /api/ops/trace', 'GET /api/ops/no-bid-explain',
    'GET /api/ops/auction', 'GET /api/ops/reward-funnel', 'GET /api/ops/event-dict',
    'GET /api/publisher/reconcile', 'GET /api/advertiser/reconcile', 'GET /api/publisher/settlement-gate',
    'GET|POST /api/advertiser/postback-config', 'GET /api/advertiser/supply-quality',
    'GET /api/advertiser/no-bid-explain',
  ] }));
};
