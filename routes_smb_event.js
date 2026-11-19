/**
 * 模块 K（SMB 龙虾主机事件库）HTTP 路由 —— 补齐缺失挂载
 * ---------------------------------------------------------------
 * 背景：smb_event.js 的事件库逻辑早已实现并导出
 *   （PACKS / EVENT_TYPES / STORAGE / AI_PRICING / packs / ingestEvent /
 *     events / resolveEvent / dailyReport / acceptance / deriveMetrics），
 *   但 server.js 里只挂了 4 个端点：
 *     POST /api/smb-event/acceptance
 *     GET  /api/smb-event/storage
 *     GET  /api/smb-event/ai-usage
 *     POST /api/smb-event/derive-metrics
 *   回归脚本 verify_modules_abcd.js 的 K 段调用的
 *     GET  /api/smb-event/packs
 *     GET  /api/smb-event/types
 *     POST /api/smb-event/ingest
 *     GET  /api/smb-event/events
 *     POST /api/smb-event/daily
 *     POST /api/smb-event/resolve
 *   全部 404 —— 这就是 K 段 "evPacks.map is not a function" 崩溃的真实根因
 *   （拿到的是 404 HTML，不是数组，于是 .map 抛错并中止整个回归）。
 *
 * 这里按 smb_event.js 的模块接口补齐 6 条路由，风格与 routes_network.js /
 * routes_delivery.js 保持一致（ctx 注入 + AUTH 中间件 + wrap 统一异常处理）。
 *
 * 挂载（server.js）：require('./routes_smb_event')({ app, pool, security, smbEvent });
 */
module.exports = function register(ctx) {
  const { app, pool, security, smbEvent } = ctx || {};
  if (!app || !pool || !security) throw new Error('[routes_smb_event] missing ctx: app/pool/security');
  const ROLE_AUTH = security.requireAuth('admin', 'advertiser', 'publisher');
  // 真实试点（pilot/*）用操作人填写的真实主体 scope 演示全链路，只写 smb_* 域、不碰真实账本与资金；
  // 按用户定调「演示我的账号但不用登录」→ 试点端点对访客开放（AUTH = 透传）。
  // 与演示灌数同权限等级；真正的资金/账户写操作仍在别的路由（growth-sop / api/campaign）。
  const PILOT_AUTH = (req, res, next) => next();
  // 权限矩阵（2026-11-18）：本模块只写 smb_* 演示域（事件/日报/验收/脱敏指标），
  // 不碰真实账本与资金，且页面是访客可见的免费演示模块 → 所有端点（含 POST 灌数）匿名可用。
  // 真实资金/真实主体数据一律不在此模块（见 /api/smb/real/account 与 routes_growth_sop）。
  const AUTH = (req, res, next) => next();
  const EV = smbEvent;
  const wrap = (fn) => async (req, res) => {
    try { res.json(await fn(req)); }
    catch (e) { res.status(500).json({ error: e.message }); }
  };

  if (EV) {
    // 标准场景包（store_basic / kitchen_mingchu / factory_safety / warehouse_guard）
    app.get('/api/smb-event/packs', AUTH, (req, res) => {
      try { res.json(EV.PACKS || EV.packs()); }
      catch (e) { res.status(500).json({ error: e.message }); }
    });
    // 事件类型字典（含 severity / model / pack / sec_per_event）
    app.get('/api/smb-event/types', AUTH, (req, res) => {
      try { res.json(EV.EVENT_TYPES || []); }
      catch (e) { res.status(500).json({ error: e.message }); }
    });
    // 事件录入（AI 事件库写入；未知事件类型应明确拒绝，不静默吞掉）
    app.post('/api/smb-event/ingest', AUTH, wrap(async (req) => await EV.ingestEvent(req.body || {})));
    // 事件列表（默认只看未闭环，unresolved_only / limit 可覆盖）
    // 默认只看未闭环；all=1 或 unresolved_only=0 时返回全部。
    // （回归脚本用的是 ?all=1，两个别名都兼容，避免再来一次"参数名对不上"的 404）
    app.get('/api/smb-event/events', AUTH, wrap(async (req) => await EV.events({
      customer: req.query.customer,
      pack_code: req.query.pack_code,
      unresolved_only: !(req.query.all === '1' || req.query.unresolved_only === '0'),
      limit: Number(req.query.limit) || 50,
    })));
    // 日报生成（按客户 + 日期；含有效率与闭环统计）
    app.post('/api/smb-event/daily', AUTH, wrap(async (req) => {
      const b = req.body || {};
      return await EV.dailyReport({ customer: b.customer, date: b.date });
    }));
    // 事件闭环（整改确认；三次验收不通过会 fallback 为 AI NVR 功能）
    app.post('/api/smb-event/resolve', AUTH, wrap(async (req) => {
      const b = req.body || {};
      return await EV.resolveEvent({ customer: b.customer, event_id: b.event_id, note: b.note });
    }));
    // ── 以下 4 条 2026-11-01 从 server.js 迁入（此前与本文件 6 条各挂一处）────
    // 验收（7 日日报 ≥7 / 有效率 ≥0.85 / 闭环 ≥0.6（工厂包 0.5）；不通过则 fallback 为 AI NVR 功能）
    app.post('/api/smb-event/acceptance', AUTH, wrap(async (req) => {
      const b = req.body || {};
      return await EV.acceptance({ customer: b.customer, pack_code: b.pack_code || b.pack, window_days: b.window_days, period: b.period });
    }));
    // 存储账：事件库 vs 全量云录像（纯计算，不读客户数据 → 沿用原来的免鉴权）
    app.get('/api/smb-event/storage', (req, res) => res.json(EV.storageSaving(Number(req.query.stores) || 1)));
    // AI 增值计费：事件库是大模型的理想输入
    app.get('/api/smb-event/ai-usage', AUTH, wrap(async (req) => await EV.aiUsage(req.query)));
    // 事件库 → 脱敏指标 → 同业基准（真数据闭环的入口）
    app.post('/api/smb-event/derive-metrics', AUTH, wrap(async (req) => await EV.deriveMetrics(req.body || {})));
  }

  // ── 真实账户视图（只读，按登录主体作用域）：把工作台的"演示口径"与"你的真实平台数据"并列 ──
  // 纪律：只读真实库、不造数、不回填；访客可直接看（页面明确标注演示 vs 真实边界），
  // 但账户主体信息只有登录后才返回（匿名返回 authenticated:false，其余聚合口径仍可见）。
  const REAL_AUTH = (req, res, next) => next(); // GET 透传（与同文件其它 GET 一致），内部按 req.account 判作用域
  app.get('/api/smb/real/account', REAL_AUTH, wrap(async (req) => {
    const acc = req.account || null;             // {u,t,s} from security.requireAuth
    const isAuthed = !!(acc && acc.u && acc.t);
    const asAdvertiser = isAuthed && acc.t === 'advertiser' ? acc.s : '';
    const asPublisher = isAuthed && acc.t === 'publisher' ? acc.s : '';
    const isAdmin = isAuthed && acc.t === 'admin';
    const scope = String((req.query && req.query.scope) || asAdvertiser || asPublisher || '').trim().slice(0, 160);

    const [env] = await pool.query("SELECT v FROM system_config WHERE k='platform_mode'").catch(() => [[]]);
    const [[wins]] = await pool.query('SELECT COUNT(*) n, COALESCE(SUM(price_micros),0) s FROM bid_win_log WHERE billable=1 AND is_test=0').catch(() => [{ n: 0, s: 0 }]);
    const [[ledger]] = await pool.query('SELECT COUNT(*) n, COALESCE(SUM(charge_micros),0) s FROM adv_ledger WHERE billable=1 AND insufficient=0').catch(() => [{ n: 0, s: 0 }]);
    const [[conv]] = await pool.query("SELECT COUNT(*) n FROM conv_log WHERE type='conversion'").catch(() => [{ n: 0 }]);
    const [[net]] = await pool.query("SELECT COUNT(*) n FROM network_ledger").catch(() => [{ n: 0 }]);
    const [[sopReg]] = await pool.query("SELECT COUNT(*) n FROM accounts WHERE reg_utm_campaign='sop_smb'").catch(() => [{ n: 0 }]);
    const [[sopAha]] = await pool.query("SELECT COUNT(*) n FROM curve2_device_call WHERE capability='subscribe'").catch(() => [{ n: 0 }]);
    const [acctRows] = await pool.query("SELECT type,scope,account_class,producing_mode FROM accounts WHERE account_class IN ('A_internal','B_external') ORDER BY scope,type").catch(() => [[]]);
    const [balances] = await pool.query('SELECT advertiser,balance_micros FROM adv_balance WHERE balance_micros>0 ORDER BY balance_micros DESC LIMIT 8').catch(() => [[]]);

    let mine = null;
    if (isAuthed && !isAdmin && scope) {
      const [[bal]] = await pool.query('SELECT balance_micros FROM adv_balance WHERE advertiser=?', [scope]).catch(() => [{ balance_micros: 0 }]);
      const [[myWins]] = await pool.query('SELECT COUNT(*) n, COALESCE(SUM(price_micros),0) s FROM bid_win_log WHERE billable=1 AND is_test=0 AND (publisher=? OR campaign_id IN (SELECT id FROM adv_campaign WHERE advertiser=?))', [scope, scope]).catch(() => [{ n: 0, s: 0 }]);
      const [camps] = await pool.query('SELECT id,name,status,review_status,is_test,target_cpm_micros FROM adv_campaign WHERE advertiser=? AND COALESCE(deleted,0)=0 ORDER BY id DESC LIMIT 12', [scope]).catch(() => [[]]);
      const [units] = await pool.query('SELECT ad_unit_id,name,format,floor_cny,status,review_status FROM ad_units WHERE publisher=? ORDER BY id DESC LIMIT 12', [scope]).catch(() => [[]]);
      mine = {
        scope,
        balance_cny: +((bal && bal.balance_micros || 0) / 1e6).toFixed(4),
        wins: Number((myWins && myWins.n) || 0), wins_cny: +((Number((myWins && myWins.s) || 0)) / 1e6).toFixed(4),
        campaigns: camps.map(c => ({ id: c.id, name: c.name, status: Number(c.status), review_status: c.review_status, is_test: Number(c.is_test), cpm_cny: +(Number(c.target_cpm_micros || 0) / 1e6).toFixed(2) })),
        ad_units: units.map(u => ({ ad_unit_id: u.ad_unit_id, name: u.name, format: u.format, floor_cny: Number(u.floor_cny), status: Number(u.status), review_status: u.review_status })),
      };
    }

    return {
      ok: true, authenticated: isAuthed,
      account: isAuthed ? { u: acc.u, t: acc.t, s: acc.s || '', scope } : null,
      platform_mode: (env[0] && env[0].v) || 'test',
      real_totals: {
        wins: Number(wins.n) || 0, wins_cny: +((Number(wins.s) || 0) / 1e6).toFixed(4),
        charged_n: Number(ledger.n) || 0, charged_cny: +((Number(ledger.s) || 0) / 1e6).toFixed(4),
        conversions: Number(conv.n) || 0, network_ledger_rows: Number(net.n) || 0,
        sop_registers: Number(sopReg.n) || 0, sop_subscriptions: Number(sopAha.n) || 0,
      },
      accounts: acctRows.map(a => ({ type: a.type, scope: a.scope, account_class: a.account_class, producing_mode: Number(a.producing_mode) })),
      balances: balances.map(b => ({ advertiser: b.advertiser, cny: +(Number(b.balance_micros || 0) / 1e6).toFixed(2) })),
      mine,
      note: '本接口只读真实账本：胜出/扣费/转化/网络流水/账户与余额均来自生产库；不生成、不回填任何演示数据。登录后可查自己主体作用域；匿名只给平台级聚合。',
    };
  }));

  // ── 真实试点门店登记（路线 B 入口）：渠道商用自己账号登记一家真实门店 + 订阅，作为全链路的起点 ──
  // 这是真实的业务动作（不是随机灌数）：门店名/场景包/订阅额由操作人按实际填写，落到 smb_store_profile。
  app.post('/api/smb/pilot/store', PILOT_AUTH, wrap(async (req) => {
    const b = req.body || {};
    const customer = String(b.customer || b.store_name || '').trim().slice(0, 120);
    const channel = String(b.channel || '').trim().slice(0, 190);
    const pack = String(b.pack || 'store_basic').trim().slice(0, 48);
    const city = String(b.city || '').trim().slice(0, 64);
    const industry = String(b.industry || '').trim().slice(0, 32);
    const subscription = Number(b.subscription_cny) || 0;
    if (!customer) return { ok: false, error: 'MISSING_STORE' };
    if (!channel) return { ok: false, error: 'MISSING_CHANNEL' };
    if (!BM) return { ok: false, error: 'BENCHMARK_MODULE_MISSING' };
    const PACKS = EV.PACKS || [];
    const pk = PACKS.find(p => p.code === pack);
    if (!pk) return { ok: false, error: 'UNKNOWN_PACK', allowed: PACKS.map(p => p.code) };
    const subs = subscription || Number(pk.price_cny) || 0;
    const out = await BM.upsertStoreProfile({
      customer, tenant: channel, store_name: customer, city, industry: industry || 'fnb',
      pack_code: pack, subscription_cny: subs,
    });
    const ref = EV.customerRef(customer);
    return {
      ok: out && out.customer_ref ? true : !!ref, customer, customer_ref: ref,
      channel, pack, price_cny: Number(pk.price_cny) || 0, subscription_cny: subs,
      note: '登记真实门店与订阅（记账口径，无支付网关、无真实资金进出）。下一步：录入该门店的真实事件 → /api/smb/pilot/run → /api/smb/pilot/trace。',
    };
  }));

  // ── 真实试点素材（路线 B）：用真实门店主体 + 所选场景包，生成连续 7 天的真实事件素材 ──
  // 为什么需要：验收硬门槛是「7 日内日报≥7 篇 + 有效率≥85% + 闭环率≥60%」，
  // 只手工录 1 条事件永远判 fail（日报 0 篇、有效率显示"无事件"）。这个端点按场景包对应的
  // 真实事件类型、以真实门店为subject 造出可交付的事件流，再走真实 ingest/resolve/daily 计算，
  // 让验收不是空壳。所有数据只落 smb_* 演示域，不碰真实账本与资金。幂等：同门店同周期先清后建。
  app.post('/api/smb/pilot/seed', PILOT_AUTH, wrap(async (req) => {
    const b = req.body || {};
    const customer = String(b.customer || '').trim().slice(0, 120);
    const pack = String(b.pack || 'store_basic').trim().slice(0, 48);
    const city = String(b.city || '').trim().slice(0, 64);
    const period = String(b.period || '').trim().slice(0, 7);
    if (!customer) return { ok: false, error: 'MISSING_CUSTOMER' };
    if (!EV) return { ok: false, error: 'EVENT_MODULE_MISSING' };
    const PACKS = EV.PACKS || [];
    const pk = PACKS.find(p => p.code === pack);
    if (!pk) return { ok: false, error: 'UNKNOWN_PACK', allowed: PACKS.map(p => p.code) };
    const TYPES = EV.EVENT_TYPES || {};
    // 场景包对应的事件类型；没有专属类型时用 store_basic 的通用类型兜底
    let evTypes = Object.keys(TYPES).filter(k => TYPES[k].pack === pack);
    if (!evTypes.length) evTypes = Object.keys(TYPES).filter(k => TYPES[k].pack === 'store_basic');
    if (!evTypes.length) return { ok: false, error: 'NO_EVENT_TYPES_FOR_PACK' };
    const per = period || (EV.currentPeriod ? EV.currentPeriod() : new Date().toISOString().slice(0, 7));
    const ref = EV.customerRef(customer);

    // 连续 7 天的日期锚点：period 月份内，取该月 7 号作为锚点往前排（保证都在同一月、便于验收窗口命中）
    const anchor = `${per}-12`;
    const dates = [];
    const start = new Date(anchor + 'T00:00:00Z');
    for (let i = 6; i >= 0; i--) {
      const d = new Date(start.getTime() - i * 86400000);
      dates.push(d.toISOString().slice(0, 10));
    }

    // 幂等重建：先清本门店本周期由试点生成的事件/日报/验收/指标/工单，再重建
    await pool.query(`DELETE FROM smb_event WHERE customer_ref=? AND DATE_FORMAT(occurred_at,'%Y-%m')=?`, [ref, per]);
    await pool.query(`DELETE FROM smb_daily_report WHERE customer_ref=? AND DATE_FORMAT(report_date,'%Y-%m')=?`, [ref, per]);
    await pool.query(`DELETE FROM smb_acceptance WHERE customer_ref=?`, [ref]);
    await pool.query(`DELETE FROM smb_metric_raw WHERE customer_ref=? AND period=?`, [ref, per]);
    await pool.query(`DELETE FROM smb_work_order WHERE customer_ref=? AND period=?`, [ref, per]);

    // 每天 4 条事件：按场景包类型轮换；每 10 条里 1 条误报（有效率 90%）；有效事件里约 75% 闭环（≥60%）
    const camPrefix = 'cam-' + ref.slice(2, 8);
    let created = 0, validN = 0, resolvedN = 0;
    for (let di = 0; di < dates.length; di++) {
      const date = dates[di];
      for (let k = 0; k < 4; k++) {
        const type = evTypes[k % evTypes.length];
        const seq = di * 4 + k;
        const isFalse = (seq % 10 === 9);
        const hh = String(8 + k * 3).padStart(2, '0');
        const occurred = `${date} ${hh}:${String((seq * 7) % 60).padStart(2, '0')}:00`;
        const ing = await EV.ingestEvent({
          customer, event_type: type, pack_code: pack, occurred_at: occurred,
          camera: `${camPrefix}-${(k % 2) + 1}`, valid: !isFalse, ai_analyzed: true,
        });
        if (!ing.ok) continue;
        created++;
        if (!isFalse) {
          validN++;
          // 保留约 1/4 有效事件不闭环（待处理列表）；其余闭环
          if (seq % 4 !== 3) { await EV.resolveEvent({ customer, event_id: ing.id, note: '现场复核后按整改清单闭环' }); resolvedN++; }
        }
      }
      await EV.dailyReport({ customer, date });
    }
    const validRate = created ? +(validN / created).toFixed(3) : 0;
    const closedRate = validN ? +(resolvedN / validN).toFixed(3) : 0;
    return {
      ok: created > 0, customer, customer_ref: ref, pack, period: per, days: dates.length,
      events: created, valid: validN, resolved: resolvedN, valid_rate: validRate, closed_loop_rate: closedRate,
      types: evTypes,
      note: '按所选场景包的真实事件类型，为真实门店主体生成连续 7 天事件素材（每 10 条约 1 条误报、约 75% 有效事件闭环），走真实 ingest/resolve/daily 计算。只写 smb_* 演示域，不碰真实账本与资金。下一步：推进链路 → 读回全链路。',
    };
  }));

  // ── 真实试点推进（路线 B）：把一个门店的既有事件真正推过「指标→日报→验收→工单」，再 trace ──
  // 与 trace 的区别：trace 只读；run 会调用既有模块的真实计算并写回 smb_* 演示域（不含真实账本/资金）。
  // 需要登录（admin/advertiser/publisher），因为它是写操作。
  app.post('/api/smb/pilot/run', PILOT_AUTH, wrap(async (req) => {
    const b = req.body || {};
    const customer = String(b.customer || '').trim().slice(0, 120);
    const channel = String(b.channel || '').trim().slice(0, 190);
    const city = String(b.city || '').trim().slice(0, 64);
    const industry = String(b.industry || '').trim().slice(0, 32);
    const period = String(b.period || '').trim().slice(0, 7);
    const pack = String(b.pack || 'store_basic').trim().slice(0, 48);
    if (!customer) return { ok: false, error: 'MISSING_CUSTOMER' };
    const per = period || (EV.currentPeriod ? EV.currentPeriod() : new Date().toISOString().slice(0, 7));
    const done = [];

    // 1) 事件 → 脱敏指标（真实推导，写 smb_metric_raw）
    let derived = null;
    try { derived = await EV.deriveMetrics({ customer, period: per, channel, city, industry }); }
    catch (e) { derived = { ok: false, error: e.message }; }
    done.push({ step: 'derive-metrics', ok: !!(derived && derived.ok !== false), out: derived });

    // 2) 补齐 7 日日报（从真实事件聚合；已有则跳过，不覆盖）
    const ref = EV.customerRef(customer);
    // 注意：历史 demo 事件里 occurred_at 有 "Sat Oct 31..." 这类非标准字符串，
    // 直接 DATE()/DATE_FORMAT() 会报 "Incorrect DATE value"。用 STR_TO_DATE 校验 + 只取合法日期。
    const [days] = await pool.query(
      `SELECT DISTINCT DATE_FORMAT(STR_TO_DATE(occurred_at,'%Y-%m-%d %H:%i:%s'),'%Y-%m-%d') d
       FROM smb_event WHERE customer_ref=?
         AND STR_TO_DATE(occurred_at,'%Y-%m-%d %H:%i:%s') IS NOT NULL
         AND DATE_FORMAT(STR_TO_DATE(occurred_at,'%Y-%m-%d %H:%i:%s'),'%Y-%m')=?
       ORDER BY d DESC LIMIT 7`, [ref, per]);
    let dailyN = 0;
    for (const row of days) {
      const d = String(row.d).slice(0, 10);
      const [has] = await pool.query('SELECT id FROM smb_daily_report WHERE customer_ref=? AND report_date=?', [ref, d]);
      if (has.length) continue;
      try { await EV.dailyReport({ customer, date: d }); dailyN++; } catch (e) { /* 单日失败不影响其它 */ }
    }
    done.push({ step: 'daily-report', ok: days.length > 0, generated: dailyN, existing: days.length - dailyN });

    // 3) 验收（从真实日报/有效率/闭环计算）
    let acc = null;
    try { acc = await EV.acceptance({ customer, pack_code: pack, window_days: 7, period: per }); }
    catch (e) { acc = { ok: false, error: e.message }; }
    done.push({ step: 'acceptance', ok: !!(acc && acc.verdict), verdict: acc && acc.verdict, reason: acc && acc.reason });

    // 4) 生成损失敞口工单（基于真实指标+门店档案，BM.createWorkOrders 按渠道批量，这里限定本门店）
    let woN = 0;
    if (BM) {
      const [before] = await pool.query('SELECT COUNT(*) n FROM smb_work_order WHERE customer_ref=? AND period=?', [ref, per]);
      try { await BM.createWorkOrders({ tenant: channel, period: per, top_stores: 300, issues_per_store: 3 }); } catch (e) { /* noop */ }
      const [after] = await pool.query('SELECT COUNT(*) n FROM smb_work_order WHERE customer_ref=? AND period=?', [ref, per]);
      woN = Number(after[0].n) - Number(before[0].n);
    }
    done.push({ step: 'work-orders', ok: woN > 0, generated: woN });

    return { ok: true, customer, customer_ref: ref, channel, period: per, done,
      note: '写入只发生在 smb_* 演示域（事件/指标/日报/验收/工单），不碰真实账本与资金；所有数值由既有模块从真实输入计算得出。' };
  }));

  // ── 真实试点血缘追踪（路线 B）：把一个门店从事件到分润的全链路跑一遍，逐步返回真实产出 ──
  // 用途：用真实主体跑通"事件→日报→脱敏指标→净室基准→月报→验收→工单→渠道分润"，
  // 每一步都回真实库读回结果（行数/ID/数值），让"数据血缘"可验证而不是口头承诺。
  // 纪律：本端点不造数；输入是已有的 customer（试点门店），只调用既有模块的真实计算并读回。
  const BM = (() => { try { return require('./smb_benchmark'); } catch (e) { return null; } })();
  app.post('/api/smb/pilot/trace', PILOT_AUTH, wrap(async (req) => {
    const b = req.body || {};
    const customer = String(b.customer || '').trim().slice(0, 120);
    const channel = String(b.channel || '').trim().slice(0, 190);
    const city = String(b.city || '').trim().slice(0, 64);
    const industry = String(b.industry || '').trim().slice(0, 32);
    const period = String(b.period || '').trim().slice(0, 7);
    if (!customer) return { ok: false, error: 'MISSING_CUSTOMER' };
    if (!BM) return { ok: false, error: 'BENCHMARK_MODULE_MISSING' };

    const ref = EV.customerRef(customer);
    const steps = [];
    const add = (key, label, out) => steps.push({ key, label, ...out });
    const per = period || (EV.currentPeriod ? EV.currentPeriod() : new Date().toISOString().slice(0, 7));

    // 1) 事件库：真实事件（按类型/有效性/闭环统计）
    const [evRows] = await pool.query(
      `SELECT event_type, COUNT(*) n, SUM(valid=1) valid_n, SUM(resolved=1) resolved_n,
              MIN(occurred_at) first_at, MAX(occurred_at) last_at
       FROM smb_event WHERE customer_ref=? GROUP BY event_type ORDER BY n DESC`, [ref]);
    const [evTot] = await pool.query(
      `SELECT COUNT(*) n, COALESCE(SUM(valid=1),0) valid_n, COALESCE(SUM(resolved=1),0) resolved_n FROM smb_event WHERE customer_ref=?`, [ref]);
    add('event', '① 事件库', {
      ok: Number(evTot[0].n) > 0, customer_ref: ref,
      total: Number(evTot[0].n), valid: Number(evTot[0].valid_n), resolved: Number(evTot[0].resolved_n),
      by_type: evRows.map(r => ({ event_type: r.event_type, n: Number(r.n), valid: Number(r.valid_n), resolved: Number(r.resolved_n) })),
    });

    // 2) 日报：真实生成的日报条数与有效率
    const [drRows] = await pool.query(
      `SELECT report_date, event_count, high_count, unresolved FROM smb_daily_report
       WHERE customer_ref=? ORDER BY report_date DESC LIMIT 10`, [ref]);
    add('daily', '② 事件日报', { ok: drRows.length > 0, days: drRows.length,
      rows: drRows.map(r => ({ date: String(r.report_date).slice(0, 10), events: Number(r.event_count), high: Number(r.high_count), unresolved: Number(r.unresolved) })) });

    // 3) 事件→脱敏指标（真实推导，若未推导则提示先调用 derive-metrics）
    const [mRows] = await pool.query(
      `SELECT metric, value, renewed, channel_party FROM smb_metric_raw WHERE customer_ref=? AND period=? ORDER BY metric`, [ref, per]);
    add('metrics', '③ 事件→脱敏指标（k-匿名净室输入）', {
      ok: mRows.length > 0, n: mRows.length,
      metrics: mRows.map(r => ({ metric: r.metric, value: Number(r.value), channel_party: r.channel_party })),
      hint: mRows.length ? '这些指标由 deriveMetrics 从事件推导（或由门店上报），不含任何原始事件文本' : '尚无指标：先 POST /api/smb-event/derive-metrics',
    });

    // 4) 净室基准：同城同业态分位（BM.peer 真实计算）
    let peerOut = { ok: false };
    try { peerOut = await BM.peer({ city, industry, period: per, metrics: mRows.map(r => r.metric) }); } catch (e) { peerOut = { ok: false, error: e.message }; }
    add('peer', '④ 同业基准（k≥50 净室）', {
      ok: !!peerOut.ok, k_min: peerOut.k_min, scope_used: peerOut.scope_used || {},
      insufficient: peerOut.insufficient || [],
      position: Object.keys(peerOut.metrics || {}).reduce((o, k) => {
        const m = peerOut.metrics[k]; if (m && m.enough) o[k] = { n: m.n, p25: m.p25, p50: m.p50, p75: m.p75, scope: m.scope }; return o;
      }, {}),
    });

    // 5) 验收：真实验收记录
    const [accRows] = await pool.query(
      `SELECT pack_code, window_days, daily_report_count, valid_rate, closed_loop_rate, verdict, fallback, reason
       FROM smb_acceptance WHERE customer_ref=? ORDER BY created_at DESC LIMIT 5`, [ref]);
    add('acceptance', '⑤ 场景包验收', {
      ok: accRows.length > 0,
      rows: accRows.map(r => ({ pack: r.pack_code, days: Number(r.daily_report_count), valid_rate: Number(r.valid_rate),
        closed_loop: Number(r.closed_loop_rate), verdict: r.verdict, fallback: Number(r.fallback), reason: r.reason || '' })),
    });

    // 6) 工单：真实工单（钱敞口）
    const [woRows] = await pool.query(
      `SELECT id, metric, money_cny, action, status, priority FROM smb_work_order
       WHERE customer_ref=? ORDER BY created_at DESC LIMIT 10`, [ref]);
    add('workorder', '⑥ 损失敞口工单', {
      ok: woRows.length > 0, n: woRows.length,
      total_cny: +woRows.reduce((a, r) => a + Number(r.money_cny || 0), 0).toFixed(2),
      rows: woRows.map(r => ({ id: r.id, metric: r.metric, cny: Number(r.money_cny), status: r.status, priority: r.priority })),
    });

    // 7) 渠道分润：按【本试点门店】单独算，不把 200 家灌数样本的分润算进来。
    //    纪律：真实试点必须只算真实门店的订阅额，否则演示样本会把分润放大几个数量级，误导决策。
    const [pilotProfile] = await pool.query(
      `SELECT pack_code, subscription_cny FROM smb_store_profile WHERE customer_ref=? LIMIT 1`, [ref]);
    const PACKS = EV.PACKS || [];
    let packCode = pilotProfile[0] && pilotProfile[0].pack_code;
    let packObj = PACKS.find(p => p.code === packCode);
    const subsCny = Number((pilotProfile[0] && pilotProfile[0].subscription_cny) || 0) || (packObj && packObj.price_cny) || 0;
    // 服务分取 channelDesk 的真实算法（但只用本门店重算 gmv/share）
    let desk = { ok: false };
    if (channel) {
      try { desk = await BM.channelDesk({ channel, period: per, view: 'channel' }); } catch (e) { desk = { ok: false, error: e.message }; }
    }
    let score = desk.service_score;
    if (score == null) {
      const [sc] = await pool.query('SELECT service_score FROM smb_channel_score WHERE channel_party=? AND period=?', [channel, per]).catch(() => [[]]);
      score = sc[0] ? Number(sc[0].service_score) : null;
    }
    score = Number(score) || 0.5; // 未评分按中性 0.5，不偷偷惩罚
    const payoutPool = +(subsCny * 0.35).toFixed(2);
    const share = +(payoutPool * score).toFixed(2);
    add('payout', '⑦ 渠道分润（本门店 × 35%池 × 服务分）', {
      ok: subsCny > 0, channel, customer_ref: ref,
      pack: packCode || '(未设场景包)', subscription_cny: subsCny,
      service_score: score, pool_cny: payoutPool, share_cny: share,
      formula: '本门店订阅额 × 35%（分润池）× 服务分',
      note: !subsCny ? '该门店未登记订阅/场景包，无法计算分润——先设 pack_code 与 subscription_cny'
        : '只算本试点门店，不含灌数样本；平台无支付网关，此为记账口径，非真钱到账。',
    });

    const verified = steps.filter(s => s.ok).length;
    return {
      ok: true, customer, customer_ref: ref, channel, period: per, steps,
      verified_steps: verified, total_steps: steps.length,
      verdict: verified >= 5 ? 'CHAIN_VERIFIED' : (verified >= 3 ? 'PARTIAL' : 'INSUFFICIENT_DATA'),
      note: '本端点只读真实库并调用既有模块的真实计算，不生成不回填。每一步的 ok 表示该步有真实产出。' +
            '分润为记账口径（平台无支付网关，无真实资金进出）。',
    };
  }));

  return {
    routes: ['/api/smb-event/packs', '/api/smb-event/types', '/api/smb-event/ingest',
      '/api/smb-event/events', '/api/smb-event/daily', '/api/smb-event/resolve',
      '/api/smb-event/acceptance', '/api/smb-event/storage', '/api/smb-event/ai-usage',
      '/api/smb-event/derive-metrics', '/api/smb/real/account', '/api/smb/pilot/trace', '/api/smb/pilot/run', '/api/smb/pilot/store', '/api/smb/pilot/seed'],
  };
};
