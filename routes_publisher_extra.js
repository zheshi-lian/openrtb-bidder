/**
 * routes_publisher_extra.js —— 媒体域补充路由（从 server.js 外置）
 * ---------------------------------------------------------------------------
 * 挂载方式（server.js，一行）：
 *   require('./routes_publisher_extra')({ app, pool, security, publisherOrApiKey, requireSecretKey,
 *     sseClients: _sseClients, rate, getPlatformMode, enqueueLog, impressionMicros });
 *
 * 覆盖 13 条：win-notices / alerts(GET|PUT) / stream(SSE) / key / creatives /
 *             integrity(GET|POST) / test-win / waterfall(GET|POST|PUT|DELETE)
 *
 * 依赖纪律：
 *   ① 不复制 server.js 的辅助函数 —— 用【同名局部别名】承接 ctx 注入的引用
 *      （_sseClients / rate / getPlatformMode / enqueueLog / impressionMicros），
 *      这样 handler 代码可以逐字搬过来，改标识符是"放错内容"的主要来源，能不改就不改。
 *   ② 只把真正本域私有、且确认无外部引用的东西随迁：publisherIntegrity、pubWfScope。
 *   ③ _sseClients 必须注入不能随迁：server.js 的 checkAlerts 巡检也往它推送告警。
 *
 * ⚠ 顺带修掉一个既存 bug：normWfMode 定义在 routes_dsp.js 并已导出，但 server.js 里
 *   既没有定义也没有引入（只有两处调用）→ POST/PUT /api/publisher/waterfall 一调用就是
 *   ReferenceError 500。这里显式 require('./routes_dsp').normWfMode 引入。
 */
const { normWfMode } = require('./routes_dsp');

module.exports = function register(ctx) {
  const { app, pool, security, publisherOrApiKey, requireSecretKey } = ctx || {};
  if (!app || !pool || !security || !publisherOrApiKey || !requireSecretKey) {
    throw new Error('[routes_publisher_extra] missing ctx: app/pool/security/publisherOrApiKey/requireSecretKey');
  }
  // 同名别称承接注入，handler 内代码保持原样
  const _sseClients = ctx.sseClients;
  const rate = ctx.rate;
  const getPlatformMode = ctx.getPlatformMode;
  const enqueueLog = ctx.enqueueLog;
  const impressionMicros = ctx.impressionMicros;
  if (!_sseClients) throw new Error('[routes_publisher_extra] missing ctx: sseClients');
  if (!rate) throw new Error('[routes_publisher_extra] missing ctx: rate');

  // 媒体自查：我回调过的成交（与平台 bid_win_log 对照即完成对账）
  app.get('/api/publisher/win-notices', publisherOrApiKey, requireSecretKey, async (req, res) => {
    const dom = (req.account.t === 'publisher') ? req.account.s : String(req.query.publisher || '').trim();
    if (!dom) return res.status(400).json({ error: 'publisher required' });
    if (req.account.t !== 'publisher' && req.account.t !== 'admin') return res.status(403).json({ error: '无权查看' });
    try {
      const [rows] = await pool.query('SELECT imp_id,req_id,seat,cid,crid,ad_unit_id,price_micros,kind,created_at FROM win_notice WHERE publisher=? ORDER BY id DESC LIMIT 200', [dom]);
      res.json({ publisher: dom, count: rows.length, items: rows });
    } catch (e) { res.status(500).json({ error: e.message }); }
  });

  // 媒体：查看/配置自己的告警规则（含历史）
  app.get('/api/publisher/alerts', publisherOrApiKey, async (req, res) => {
    const dom = (req.account.t === 'publisher') ? req.account.s : String(req.query.publisher || '').trim();
    if (!dom) return res.status(400).json({ error: 'publisher 必填' });
    if (req.account.t === 'publisher' && dom !== req.account.s) return res.status(403).json({ error: '无权查看他人告警' });
    try {
      const [rules] = await pool.query('SELECT id,kind,op,threshold,window_minutes,channel,webhook,enabled FROM alert_rule WHERE scope=? ORDER BY id DESC', [dom]);
      const [hist] = await pool.query('SELECT id,level,kind,msg,metric,acknowledged,created_at FROM alerts WHERE publisher=? ORDER BY id DESC LIMIT 50', [dom]);
      res.json({ publisher: dom, rules, history: hist, kinds: [
        { kind: 'fill_rate', label: '填充率低于阈值', unit: '0~1' },
        { kind: 'ecpm', label: 'eCPM 低于阈值', unit: '元/千次' },
        { kind: 'no_fill', label: '窗口内胜出数低于阈值', unit: '次' },
      ] });
    } catch (e) { res.status(500).json({ error: e.message }); }
  });
  app.put('/api/publisher/alerts', publisherOrApiKey, async (req, res) => {
    const dom = (req.account.t === 'publisher') ? req.account.s : String((req.body || {}).publisher || '').trim();
    if (!dom) return res.status(400).json({ error: 'publisher 必填' });
    if (req.account.t === 'publisher' && dom !== req.account.s) return res.status(403).json({ error: '无权配置他人告警' });
    const rules = ((req.body || {}).rules) || [];
    if (!Array.isArray(rules)) return res.status(400).json({ error: 'rules 必须是数组' });
    try {
      await pool.query('DELETE FROM alert_rule WHERE scope=?', [dom]);
      for (const r of rules.slice(0, 20)) {
        const kind = String(r.kind || '');
        if (['fill_rate', 'ecpm', 'no_fill'].indexOf(kind) < 0) continue;
        await pool.query('INSERT INTO alert_rule (scope,kind,op,threshold,window_minutes,channel,webhook,enabled) VALUES (?,?,?,?,?,?,?,?)',
          [dom, kind, String(r.op) === '>' ? '>' : '<', Number(r.threshold) || 0,
           Math.min(1440, Math.max(5, Number(r.window_minutes) || 30)), String(r.channel || 'webhook').slice(0, 16),
           String(r.webhook || '').slice(0, 512), r.enabled === false ? 0 : 1]);
      }
      await security.logAudit(req, 'publisher:alerts', dom, rules.length + ' 条规则');
      res.json({ ok: true, count: rules.length });
    } catch (e) { res.status(500).json({ error: e.message }); }
  });

  // 实时看板推送（SSE）：替代"前端 5 秒整表重拉"，服务端主动推快照与告警
  app.get('/api/publisher/stream', publisherOrApiKey, requireSecretKey, async (req, res) => {
    const dom = (req.account.t === 'publisher') ? req.account.s : String(req.query.publisher || '').trim();
    if (!dom) return res.status(400).json({ error: 'publisher 必填' });
    if (req.account.t === 'publisher' && dom !== req.account.s) return res.status(403).json({ error: '无权订阅他人数据' });
    res.writeHead(200, {
      'Content-Type': 'text/event-stream; charset=utf-8', 'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive', 'X-Accel-Buffering': 'no',
    });
    res.write('retry: 5000\n\n');
    const send = (event, data) => { try { res.write('event: ' + event + '\ndata: ' + JSON.stringify(data) + '\n\n'); } catch (e) {} };
    const snap = async () => {
      try {
        const [[rate]] = await pool.query('SELECT payout_rate FROM publishers WHERE domain=?', [dom]);
        // 口径与 /api/reports/fillrate、/api/publisher/report 对齐（2026-11-19）：
        //   · 请求按 req_id 去重（重试/刷新会重复打分，逐行计数会把填充率算成 >100%）
        //   · 胜出按拍卖去重且只认 billable=1（重放行 billable=0 留痕，不是收入）
        // 此前这里 COUNT(*)/SUM(price_micros) 直接扫行，实时面板的数字比报表页高 3% 左右。
        const [[w]] = await pool.query(
          `SELECT COUNT(*) wins, COALESCE(SUM(mp),0) gross FROM (
             SELECT req_id, MAX(price_micros) mp FROM bid_win_log
              WHERE publisher=? AND created_at > NOW()-INTERVAL 30 MINUTE
                AND (is_test=0 OR is_test IS NULL) AND billable=1
              GROUP BY req_id) t`, [dom]);
        const [[rq]] = await pool.query(
          'SELECT COUNT(DISTINCT req_id) c FROM bid_req_log WHERE publisher=? AND created_at > NOW()-INTERVAL 30 MINUTE AND (is_test=0 OR is_test IS NULL)', [dom]);
        const r = Number(rate && rate.payout_rate) || 0.7;
        const requests = Number(rq.c) || 0, wins = Number(w.wins) || 0, gross = Number(w.gross) || 0;
        send('snapshot', {
          ts: Date.now(), publisher: dom, window_minutes: 30,
          requests, wins, fill_rate: requests ? +(wins / requests).toFixed(4) : 0,
          gross_cny: +(gross / 1e6).toFixed(4), payout_cny: +((gross * r) / 1e6).toFixed(4),
          ecpm_cny: requests ? +((gross / 1e6) / (requests / 1000)).toFixed(4) : 0,
        });
      } catch (e) {}
    };
    snap();
    const iv = setInterval(snap, 5000);
    const client = { dom, send };
    _sseClients.add(client);
    req.on('close', () => { clearInterval(iv); _sseClients.delete(client); });
  });

  // 媒体自服务：查看自己的接入密钥（仅本域；运营支持可带 domain）
  app.get('/api/publisher/key', publisherOrApiKey, requireSecretKey, async (req, res) => {
    try {
      const dom = (req.account.t === 'publisher') ? req.account.s : String(req.query.domain || '').trim();
      if (!dom) return res.status(400).json({ error: 'domain 必填' });
      if (req.account.t === 'publisher' && dom !== req.account.s) return res.status(403).json({ error: '无权查看他人密钥' });
      const [[row]] = await pool.query('SELECT api_key,publishable_key FROM publishers WHERE domain=?', [dom]);
      if (!row) return res.status(404).json({ error: 'publisher not found' });
      res.json({ ok: true, domain: dom, api_key: row.api_key || '', publishable_key: row.publishable_key || '' });
    } catch (e) { res.status(500).json({ error: e.message }); }
  });

  // 媒体自服务：品牌安全创意池（平台已审核通过的创意才可投到你的库存；只读子集，对标 AppLovin Ad Review）
  app.get('/api/publisher/creatives', publisherOrApiKey, requireSecretKey, async (req, res) => {
    try {
      const [rows] = await pool.query("SELECT id,advertiser,campaign_id,format,title,landing_url,creative_status FROM creatives WHERE creative_status='approved' ORDER BY id DESC LIMIT 200");
      res.json(rows || []);
    } catch (e) { res.status(500).json({ error: e.message }); }
  });

  // ===== 集成自检：回答"为什么我的广告位没广告" =====
  async function publisherIntegrity(req, res) {
    try {
      const auid = String((req.query && req.query.ad_unit_id) || (req.body && req.body.ad_unit_id) || '').trim();
      const dom = (req.account.t === 'publisher') ? req.account.s : String((req.query && req.query.domain) || (req.body && req.body.domain) || '').trim();
      if (!dom) return res.status(400).json({ error: 'domain required' });
      const checks = [];
      const [[p]] = await pool.query('SELECT domain,name,payout_rate,payee_account,review_status,review_note FROM publishers WHERE domain=?', [dom]);
      checks.push({ item: '媒体已入驻', ok: !!p, hint: p ? (p.domain + '（分成 ' + p.payout_rate + '）') : '未入驻，请先自助开户取 api_key' });
      const rev = String((p && p.review_status) || 'approved');
      checks.push({ item: '平台准入审核', ok: rev !== 'rejected',
        hint: rev === 'approved' ? '已通过' : (rev === 'pending' ? '待审核（pending 仍可正常投放，不用等）'
          : ('已驳回：' + ((p && p.review_note) || '请到「账户 / 结算」查看原因并整改'))) });
      checks.push({ item: '收款信息已填写', ok: !!(p && p.payee_account), hint: (p && p.payee_account) ? '已填写' : '未填写 → 有收益也无法结算' });
      let unitReview = '';
      let unitReviewNote = '';
      if (auid) {
        const [[u]] = await pool.query('SELECT ad_unit_id,name,format,status,review_status,review_note,visible FROM ad_units WHERE ad_unit_id=? AND publisher=? AND visible=1', [auid, dom]);
        checks.push({ item: '广告单元存在且归属本媒体', ok: !!u, hint: u ? (u.name + '（' + u.format + '）') : 'ad_unit_id 不存在、不属于你，或已被运营下架' });
        if (u) {
          checks.push({ item: '广告单元已启用', ok: Number(u.status) === 1, hint: Number(u.status) === 1 ? '启用中' : '已暂停 → 不会参拍' });
          unitReview = String(u.review_status || 'approved');
          unitReviewNote = String(u.review_note || '');
          checks.push({ item: '广告单元审核', ok: unitReview !== 'rejected',
            hint: unitReview === 'approved' ? '已通过' : (unitReview === 'pending'
              ? '待审核（pending 仍可正常投放；审核通过后结算更顺）'
              : '已驳回：' + (unitReviewNote || '请修改后重新提交审核')) });
        }
      } else {
        const [us] = await pool.query('SELECT COUNT(*) n FROM ad_units WHERE publisher=? AND visible=1', [dom]);
        checks.push({ item: '已创建广告单元', ok: Number((us[0] || {}).n) > 0, hint: '共 ' + Number((us[0] || {}).n) + ' 个（指定 ad_unit_id 可精确诊断）' });
      }
      const rqArgs = auid ? [dom, auid] : [dom];
      const [rq] = await pool.query('SELECT COUNT(*) n, COALESCE(SUM(CASE WHEN is_test=1 THEN 1 ELSE 0 END),0) test_n, MAX(created_at) last FROM bid_req_log WHERE publisher=?' + (auid ? ' AND ad_unit_id=?' : ''), rqArgs);
      const totalReqN = Number((rq[0] || {}).n) || 0;
      const testReqN = Number((rq[0] || {}).test_n) || 0;
      const reqN = Math.max(0, totalReqN - testReqN);
      checks.push({ item: '近期收到竞价请求（SDK 已接入）', ok: totalReqN > 0,
        hint: totalReqN > 0
          ? ('真实 ' + reqN + ' 次 · 测试 ' + testReqN + ' 次，最近 ' + (rq[0] || {}).last)
          : '未收到请求 → 检查页面是否贴了 pub_sdk.js 与 data-ad-unit' });
      // 胜出/收入统一按「拍卖」去重且只认 billable=1 —— 与 /api/publisher/report 同一口径，
      // 否则媒体自检页说"收入 ¥48.59"、报表页说 ¥47.12，差的正是重放行。
      const [wn] = await pool.query(
        `SELECT COUNT(*) n, COALESCE(SUM(mp),0) gross FROM (
           SELECT req_id, MAX(price_micros) mp FROM bid_win_log
            WHERE publisher=?` + (auid ? ' AND ad_unit_id=?' : '') + `
              AND (is_test=0 OR is_test IS NULL) AND billable=1
            GROUP BY req_id) t`, rqArgs);
      const winN = Number((wn[0] || {}).n) || 0;
      checks.push({ item: '有胜出（真的填充了广告）', ok: winN > 0,
        hint: winN > 0 ? (winN + ' 次，收入 ' + (Number((wn[0] || {}).gross) / 1e6).toFixed(4) + ' 元')
          : (reqN > 0 ? '有真实请求但无胜出 → 通常底价过高或该品类暂无匹配需求'
            : (testReqN > 0 ? '已收到测试请求，但还没有生产胜出 → 继续观察或检查底价' : '—')) });
      // 未归因曝光：请求没带广告位标识（老 SDK、或第三方只发 OpenRTB 标准 imp[].tagid）时，
      // 胜出行的 ad_unit_id 为空 → 这部分收入在分版位报表里挂在「未归因」下，媒体看不出是哪个位赚的。
      // 本次实测：未归因一度占到媒体报表收入的 34%，却没有任何提示。
      // 未归因口径同上：按拍卖去重 + billable=1，避免把重放行算成"未归因收入"。
      const [un] = await pool.query(
        `SELECT COUNT(*) n, COALESCE(SUM(mp),0) gross FROM (
           SELECT req_id, MAX(price_micros) mp FROM bid_win_log
            WHERE publisher=? AND (ad_unit_id IS NULL OR ad_unit_id='')
              AND (is_test=0 OR is_test IS NULL) AND billable=1
            GROUP BY req_id) t`, [dom]);
      const unN = Number((un[0] || {}).n) || 0;
      const unGross = Number((un[0] || {}).gross) || 0;
      if (unN > 0) {
        checks.push({ item: '曝光已归因到具体广告位', ok: false,
          hint: unN + ' 次曝光没有广告位标识（收入 ¥' + (unGross / 1e6).toFixed(4) + '）→ 它们在分版位报表里显示为「未归因」。' +
            '请检查页面是否传了 data-ad-unit；第三方接入若只发 imp[].tagid，现已兼容' });
      }
      res.json({ domain: dom, ad_unit_id: auid || '', requests: reqN, test_requests: testReqN, total_requests: totalReqN,
        wins: winN, fill_rate: rate(winN, reqN),
        unattributed: { wins: unN, gross_cny: Math.round(unGross / 1e4) / 100 },
        review_status: rev, review_note: (rev === 'rejected' ? ((p && p.review_note) || '') : ''),
        ad_unit_review_status: unitReview, ad_unit_review_note: unitReviewNote, checks });
    } catch (e) { res.status(500).json({ error: e.message }); }
  }
  app.get('/api/publisher/integrity', publisherOrApiKey, requireSecretKey, publisherIntegrity);
  app.post('/api/publisher/integrity', publisherOrApiKey, requireSecretKey, publisherIntegrity);

  // 集成自检「主动触发」：媒体点「加载一支测试广告」时，给自己的域名/广告单元写一条 demo win，
  // 让自检的「有胜出」从被动等待变成可主动触发（同时与报表/结算口径统一，都读 bid_win_log）。
  app.post('/api/publisher/test-win', publisherOrApiKey, async (req, res) => {
    try {
      const dom = (req.account.t === 'publisher') ? req.account.s : String(req.body.publisher || '').trim();
      if (!dom) return res.status(400).json({ error: 'domain required' });
      // 【诚实口径】这条路由会往 bid_win_log 写一条"假胜出"（campaign_id=1，is_test=1），
      // 目的是让集成自检的「有胜出」变绿 —— 但它是编出来的，不是竞价赢来的。
      // 生产模式下它会混进真实曝光流水，一旦某处报表漏掉 is_test 过滤，媒体看到的收益就是虚的。
      // 因此生产模式直接拒绝，并引导走真实竞价自检。
      let mode = 'test';
      try { mode = String((await getPlatformMode()) || 'test'); } catch (e) { mode = 'test'; }
      if (mode === 'production') {
        return res.status(403).json({
          error: '生产模式不允许写入测试胜出：它会污染曝光与收益口径。请用真实竞价自检（/unit-preview.html 或版位列表「自检」按钮，发的都是真实竞价，不会伪造胜出）',
          code: 'TEST_WIN_FORBIDDEN_IN_PROD',
        });
      }
      const auid = String(req.body.ad_unit_id || '').trim();
      // 不传来源 = 没打标 = unknown（2026-11-17）：这条胜出是编的，不是竞价赢来的，
      // 标签一旦被当成 real-db-reallog，媒体自检就会变成训练样本里的“真实”行。
      enqueueLog('win', [1, 1, 'test-' + Date.now(), 'test-req-' + Date.now(), impressionMicros(1000000), dom, '', '', null /* feat_ml */, auid || '', '', '', 'banner', '', '', '', 1, 1, String(req.body.product_key || '').slice(0, 64), null, null, null, null]); // 媒体自检测试胜出：显式 is_test=1（billable=1 但报表按 is_test 排除）
      res.json({ ok: true, fake: true, note: '这是一条 is_test=1 的测试胜出，不参与真实结算；仅用于验证报表链路是否连通。' });
    } catch (e) { res.status(500).json({ error: e.message }); }
  });

  // ===== P2 媒体侧 Waterfall：publisher 自助配置（与 /api/waterfall 同表 waterfall_rules，scope=媒体域名）=====
  // 设计：复用同一张表与同一套热路径过滤（scope IN (publisher,'*')），媒体创建的配置只作用于自己域名，
  // 与运营后台的全局配置（scope='*'）互不干扰。管理员可带 ?scope= 代媒体配置/查看。
  function pubWfScope(req) {
    if (req.account && req.account.t === 'admin') {
      const s = String((req.query && req.query.scope) || (req.body && req.body.scope) || '').trim();
      if (s) return s;
    }
    return String((req.account && (req.account.s || req.account.scope)) || '').trim() || '*';
  }
  app.get('/api/publisher/waterfall', security.requireAuth('admin', 'publisher'), async (req, res) => {
    try {
      const scope = pubWfScope(req);
      const [rows] = await pool.query('SELECT * FROM waterfall_rules WHERE scope=? ORDER BY country, position, id', [scope]);
      res.json({ ok: true, scope, rows });
    } catch (e) { res.status(500).json({ error: e.message }); }
  });
  app.post('/api/publisher/waterfall', security.requireAuth('admin', 'publisher'), async (req, res) => {
    const b = req.body || {};
    const scope = pubWfScope(req);
    if (scope === '*') return res.status(400).json({ error: 'publisher scope required (media cannot edit global)' });
    if (!String(b.demand_source || '').trim()) return res.status(400).json({ error: 'demand_source 必填' });
    try {
      const [r] = await pool.query('INSERT INTO waterfall_rules (scope,ad_unit_id,country,demand_source,position,floor_cny,enabled,mode,timeout_ms) VALUES (?,?,?,?,?,?,?,?,?)',
        [scope, String(b.ad_unit_id || '').trim(), String(b.country || '*').trim(), String(b.demand_source).trim(),
         Number(b.position) || 0, Number(b.floor_cny) || 0, 1, normWfMode(b.mode), Number(b.timeout_ms) || 0]);
      res.json({ ok: true, id: r.insertId, scope });
    } catch (e) {
      try {
        const [r2] = await pool.query('INSERT INTO waterfall_rules (scope,ad_unit_id,country,demand_source,position,floor_cny,enabled) VALUES (?,?,?,?,?,?,?)',
          [scope, String(b.ad_unit_id || '').trim(), String(b.country || '*').trim(), String(b.demand_source).trim(), Number(b.position) || 0, Number(b.floor_cny) || 0, 1]);
        return res.json({ ok: true, id: r2.insertId, scope, note: 'mode/timeout_ms 未写入（表未升级）' });
      } catch (e2) { return res.status(500).json({ error: e.message }); }
    }
  });
  app.put('/api/publisher/waterfall/:id', security.requireAuth('admin', 'publisher'), async (req, res) => {
    const id = +req.params.id; const b = req.body || {}; const scope = pubWfScope(req);
    try {
      const [[own]] = await pool.query('SELECT scope FROM waterfall_rules WHERE id=?', [id]);
      if (!own) return res.status(404).json({ error: 'not found' });
      if (scope !== '*' && own.scope !== scope) return res.status(403).json({ error: 'forbidden: not your rule' });
      const set = [], val = [];
      ['ad_unit_id', 'country', 'demand_source'].forEach(k => { if (b[k] != null) { set.push(k + '=?'); val.push(String(b[k]).trim()); } });
      if (b.position != null) { set.push('position=?'); val.push(Number(b.position)); }
      if (b.floor_cny != null) { set.push('floor_cny=?'); val.push(Number(b.floor_cny)); }
      if (b.enabled != null) { set.push('enabled=?'); val.push(Number(b.enabled) ? 1 : 0); }
      if (b.mode != null) { set.push('mode=?'); val.push(normWfMode(b.mode)); }
      if (b.timeout_ms != null) { set.push('timeout_ms=?'); val.push(Number(b.timeout_ms) || 0); }
      if (!set.length) return res.status(400).json({ error: '无可更新字段' });
      val.push(id);
      try { await pool.query('UPDATE waterfall_rules SET ' + set.join(',') + ' WHERE id=?', val); }
      catch (e) {
        const keep = [], keepVal = [];
        set.forEach((s, i) => { if (!/^(mode|timeout_ms)=/.test(s)) { keep.push(s); keepVal.push(val[i]); } });
        keepVal.push(id);
        if (!keep.length) return res.status(500).json({ error: e.message });
        await pool.query('UPDATE waterfall_rules SET ' + keep.join(',') + ' WHERE id=?', keepVal);
      }
      res.json({ ok: true });
    } catch (e) { res.status(500).json({ error: e.message }); }
  });
  app.delete('/api/publisher/waterfall/:id', security.requireAuth('admin', 'publisher'), async (req, res) => {
    const id = +req.params.id; const scope = pubWfScope(req);
    try {
      const [[own]] = await pool.query('SELECT scope FROM waterfall_rules WHERE id=?', [id]);
      if (!own) return res.status(404).json({ error: 'not found' });
      if (scope !== '*' && own.scope !== scope) return res.status(403).json({ error: 'forbidden: not your rule' });
      await pool.query('DELETE FROM waterfall_rules WHERE id=?', [id]);
      res.json({ ok: true });
    } catch (e) { res.status(500).json({ error: e.message }); }
  });
};
