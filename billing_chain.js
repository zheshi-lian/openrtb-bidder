/**
 * billing_chain.js —— 计费链路（2026-10-27 从 server.js 拆出）
 * ---------------------------------------------------------------------------
 * 链路全图（钱的两条流向，共用同一账本 adv_ledger / 余额 adv_balance）：
 *
 *   扣费（出账）：
 *     /ssp/bid 胜出（routes_ssp） ──进程内直调──▶ notifyInternal ─┐
 *     外部 DSP / SDK ──HTTP──▶ /notify · /api/notify ────────────┤
 *                                                                ▼
 *                              notifyCore：HMAC 验签 → (impid,reqid) 幂等 → 胜出行兜底校验
 *                                → 三粒度测试态（零金额）→ CPA-AI（cpa_pending）
 *                                → 余额/预算事务扣减（adv_balance + adv_campaign + daily_spend）
 *                                → checkLowBalance（低余额提醒，绝不阻塞扣费）
 *     转化到达（MMP 回传 / 站内 track/conversion）──▶ cpaChargeHook：cpa_pending → cpa_charged 终态
 *
 *   入账（进账）：
 *     /api/advertiser/recharge（管理员代充，需线下凭证）
 *     /api/admin/recharge-requests/:id/handle（申请单批准，需银行回单号）
 *     routes_recharge_qr（扫码充值，经注入的 creditAdvertiserTx）
 *         └─ 全部收敛到 creditAdvertiserTx：余额与充值流水同一事务，杜绝"凭空多出来的钱"
 *
 * 资金安全不变式（搬运自原实现，改这里的任何一行前先读完）：
 *   ① 先有可被核验的钱，再有库里的余额（入账必须能追到凭证）；
 *   ② 扣费以 adv_ledger (imp_id,req_id) 唯一键幂等，无胜出行 fail-closed（billable=0 隔离）；
 *   ③ 不可偿付行 charge_micros=0 只留 insufficient 标记，应收口径不虚增；
 *   ④ 余额扣减一律事务 + FOR UPDATE，宁少扣不误扣。
 *
 * 挂载纪律（与其他 routes_* 一致）：mountNotify / mountRechargeAdmin / mountRechargeSelf
 * 必须在 server.js 的【原位置】调用，保 Express 注册顺序；mountRechargeAdmin 与
 * mountRechargeSelf 之间夹着 sampleCreativesMod.mount，不可合并成一次挂载。
 * 依赖经 attach() 注入（全是 server.js 的提升声明，挂载点早于首次请求，时序安全）；
 * emitWebhook 是 let 重赋值型，必须走 getter 惰性取。
 */
'use strict';

let pool = null, cache = null, metrics = null, security = null;
let resolveEffectiveTestMode = null, impressionMicros = null, bustPace = null;
let raiseAlert = null, parseJsonCol = null, getEmitWebhook = null;

function attach(d) {
  pool = d.pool; cache = d.cache; metrics = d.metrics; security = d.security;
  resolveEffectiveTestMode = d.resolveEffectiveTestMode; impressionMicros = d.impressionMicros;
  bustPace = d.bustPace; raiseAlert = d.raiseAlert; parseJsonCol = d.parseJsonCol;
  getEmitWebhook = d.getEmitWebhook || (() => null);
  if (!pool || !cache || !security) throw new Error('[billing_chain] attach missing pool/cache/security');
}

// ── 扣费核心（与传输方式解耦）：HTTP /notify 与"竞价进程内直调"共用同一套 HMAC 校验
//    + (impid,reqid) 幂等扣费。抽成函数的原因：原先每次胜出都要自环 http 回调（占 p50 大头），
//    改为进程内直调后，扣费事务零网络开销。
async function notifyCore(b, res, opts) {
  const { cid, crid, impid, reqid, price, win = true, test, sig } = b;
  if (!security.verifyNotifySignature(b, sig)) return res.status(401).json({ error: 'invalid_notify_signature' });
  if (!win) return res.json({ ok: true, counted: false });
  const imp = String(impid || '');
  if (!imp || !reqid || !Number(cid)) return res.status(400).json({ error: 'cid, impid, reqid required' });
  // 去重改用复合身份 (impid, reqid)：
  // 仅按 impid 去重会把"不同请求复用了同一 slot 名"误判为重放 → 广告主曝光已投放却不扣费（资金漏洞）
  const reqId = String(reqid || '');
  // 去重以 adv_ledger 为准：/notify 自身只写 adv_ledger（唯一键 uk_imp_req 兜底），查 bid_win_log 会漏判导致重复扣费
  // price 是 CPM micros（OpenRTB & /win 宏口径）；单次曝光应付 = price/1000
  const micros = impressionMicros(price);
  const id = Number(cid) || 0;
  if (!micros) return res.status(400).json({ error: 'price must be positive' });
  // 分段计时（仅 SSP_TIMING=3 时由竞价侧传入 _trace；平时是空操作）
  const _mkN = (k) => { if (opts && opts._trace) opts._trace.mark(k); };
  // opts.conn：调用方（/ssp/bid 成交关键段）已持有的连接 —— 在它上面开事务，不新取、也不释放。
  // 事务边界与语句不变；只换执行连接（原因见 routes_ssp.js「成交关键段复用同一条连接」）。
  const callerConn = (opts && opts.conn) || null;
  // opts.inTxn：调用方已在 opts.conn 上开启事务，并会在拿到结果后自己 COMMIT / ROLLBACK。
  // 此时本函数只执行语句、不碰事务边界（不 BEGIN、不 COMMIT、不 ROLLBACK）。/ssp/bid 成交关键段借此把
  // 「拍卖占位 → 胜出行 → 扣费」放进同一个事务：只等一次提交（落盘一次），且三者原子生效——
  // 账本行与它的胜出行不可能再一有一无。语句与各分支的判定条件完全不变。
  const inCallerTxn = !!(opts && opts.inTxn && callerConn);
  const commit = () => (inCallerTxn ? Promise.resolve() : conn.commit());
  const rollback = () => (inCallerTxn ? Promise.resolve() : conn.rollback());
  let conn;
  try {
    conn = callerConn || await pool.getConnection();
    _mkN('n:conn');
    if (!inCallerTxn) await conn.beginTransaction();
    _mkN('n:begin');
    const [ledger] = await conn.query(
      'INSERT IGNORE INTO adv_ledger (campaign_id,imp_id,req_id,charge_micros,insufficient) VALUES (?,?,?,?,0)',
      [id, imp, reqId, micros]
    );
    _mkN('n:ledger');
    if (!Number(ledger.affectedRows)) {
      const [[existing]] = await conn.query('SELECT charge_micros,insufficient FROM adv_ledger WHERE imp_id=? AND req_id=?', [imp, reqId]);
      await rollback();
      return res.json({ ok: true, counted: true, dup: true,
        charged: Number(existing && existing.charge_micros) || 0,
        insufficient: Number(existing && existing.insufficient) === 1 });
    }
    // P2-9：补取 goal_type / ad_formats / target_cpa_micros —— CPA 延迟计费分支依赖这三个字段
    // （此前漏取导致 CPA-AI 分支永不命中，恒走 CPM 逐曝光扣费）
    const [[crow]] = await conn.query('SELECT advertiser,budget_micros,is_test,goal_type,ad_formats,target_cpa_micros FROM adv_campaign WHERE id=? FOR UPDATE', [id]);
    _mkN('n:crow');
    if (!crow) {
      await rollback();
      return res.status(404).json({ error: 'campaign not found' });
    }
    // 【P0 兜底：无胜出行禁止计费】fail-closed 孤儿防护。
    // 原实现「先插账本行、后验胜出行」，/notify 来自外部 curl / 重复投递 / 日志丢失场景时
    // 账本行已落下、但 bid_win_log 里根本没有匹配行 → 永久孤儿账本（走查发现 ¥175,929 = 总额 3.27 倍）。
    // 现改为：扣费前校验 (imp_id, req_id) 在 bid_win_log 里是否已存在。
    // 因胜出行经内存缓冲批量落库（200ms 窗口），此处做短暂退避重试（最多 ~1s），仍找不到则把账本行直接
    // 标记为 billable=0（隔离而非误扣），杜绝孤儿。真实 SSP 流程里胜出行一定先于 /notify 到达。
    // 【P1 延迟优化】进程内直调（/ssp/bid 自有 DSP 胜出）时，胜出行已在本请求内 await flushLog('win')
    // 同步落库，这里再查一次库纯属多余；外部 /notify 没有这个前提，必须查（孤儿主要来自那里）。
    // 该标记由 notifyInternal 通过 opts 传入，外部 HTTP 请求无法伪造。
    let winFound = 0;
    if (opts && opts.winJustLogged) {
      winFound = 1;
    } else {
      for (let i = 0; i < 5 && !winFound; i++) {
        const [[w1]] = await conn.query(
          'SELECT COUNT(*) n FROM bid_win_log WHERE imp_id=? AND req_id=? AND campaign_id=?', [imp, reqId, id]).catch(() => [{ n: 0 }]);
        winFound = Number(w1 && w1.n) || 0;
        if (!winFound) { await new Promise((r) => setTimeout(r, 200)); }
      }
    }
    if (!winFound) {
      await conn.query('UPDATE adv_ledger SET billable=0 WHERE imp_id=? AND req_id=?', [imp, reqId]);
      await commit();
      cache.incr('charge_orphan_blocked');
      try { metrics.incr('orphan_blocked'); } catch (e2) {}
      console.warn('[notify] BLOCKED charge: no matching bid_win_log for imp=' + imp + ' req=' + reqId + ' cid=' + id + ' (orphan prevented, billable=0)');
      return res.json({ ok: true, counted: true, charged: 0, orphan_blocked: true,
        note: '无对应胜出行：本次扣费被拦截并隔离（billable=0），避免产生孤儿账本。' });
    }
    // 三粒度分级扣费判断（方案 A）：
    //   平台模式 → 账号生产授权 → 计划沙箱 → 请求触发
    //   任一环节为测试态 → 零金额记账（保守默认，宁少扣不误扣）
    const tier = await resolveEffectiveTestMode(crow, Number(test) === 1);
    _mkN('n:tier');
    if (tier.test) {
      await conn.query('UPDATE adv_ledger SET charge_micros=0 WHERE imp_id=? AND req_id=?', [imp, reqId]);
      await commit();
      return res.json({ ok: true, counted: true, charged: 0, test: true,
        tier: tier.reason, platform_mode: tier.platformMode,
        account_producing: tier.accountProducing, campaign_is_test: tier.campaignIsTest,
        note: '测试链路：已记账，但不扣预算与余额（触发原因：' + tier.reason + '）' });
    }
    // P2-9（2026-10-27 排期）：AI 形态 CPA 延迟计费——goal_type=CPA 且计划定向 AI 原生形态时，
    // 胜出不按曝光扣费（billing_mode=cpa_pending, charge_micros=0），等真实转化到达时按
    // target_cpa_micros 一次性结算（cpaChargeHook，MMP 回传/站内转化两个写点都会触发）。
    // 这是「答案赞助按效果计费」的落点：LLM 应用位点击意图强，CPM 计费低估其价值。
    if (String(crow.goal_type || '').toUpperCase() === 'CPA' && /ai_/.test(String(crow.ad_formats || ''))) {
      await conn.query("UPDATE adv_ledger SET billing_mode='cpa_pending', charge_micros=0 WHERE imp_id=? AND req_id=?", [imp, reqId]);
      await commit();
      cache.incr('cpa_pending_win');
      return res.json({ ok: true, counted: true, charged: 0, billing_mode: 'cpa_pending',
        note: 'AI 形态 CPA 计划：胜出暂不扣费，转化到达后按 target_cpa 结算。' });
    }
    // 生产扣费路径：全部三粒度均为生产态
    let account = null;
    if (crow.advertiser) {
      [[account]] = await conn.query('SELECT balance_micros FROM adv_balance WHERE advertiser=? FOR UPDATE', [crow.advertiser]);
    }
    _mkN('n:bal');
    const insufficient = Number(crow.budget_micros) < micros ||
      (crow.advertiser && (!account || Number(account.balance_micros) < micros));
    if (insufficient) {
      // 【P0 兜底：不可偿付行不计入应收】此前 insufficient=1 的行仍保留 charge_micros 原值，
      // 对账口径把它计入 charged → 应收虚增（走查发现账面凭空多钱）。现把 charge_micros 置 0，
      // 仅保留 insufficient 标记与原始金额快照字段（micros）供审计追溯，账实口径回归正确。
      await conn.query('UPDATE adv_ledger SET insufficient=1, charge_micros=0 WHERE imp_id=? AND req_id=?', [imp, reqId]);
      await commit();
      cache.incr('charge_insufficient');
      return res.json({ ok: true, counted: true, charged: 0, requested_micros: micros, insufficient: true,
        note: '预算或余额不足：本次已记账但实际未扣费（charge_micros=0），应收口径不再虚增。' });
    }
    await conn.query('UPDATE adv_campaign SET budget_micros=budget_micros-? WHERE id=?', [micros, id]);
    if (crow.advertiser) {
      await conn.query('UPDATE adv_balance SET balance_micros=balance_micros-? WHERE advertiser=?', [micros, crow.advertiser]);
    }
    await conn.query('INSERT INTO daily_spend (campaign_id,d,micros) VALUES (?,CURDATE(),?) ON DUPLICATE KEY UPDATE micros=micros+VALUES(micros)', [id, micros]);
    _mkN('n:day');
    await commit();
    _mkN('n:commit');
    bustPace(id);
    _mkN('n:pace');
    res.json({ ok: true, counted: true, charged: micros, insufficient: false, production: true });
  } catch (e) {
    // 调用方事务里出错：不在这里回滚，交给调用方统一回滚（它还要一并撤销拍卖占位与胜出行）
    if (conn && !inCallerTxn) await conn.rollback().catch(() => {});
    res.status(500).json({ error: e.message });
  } finally {
    if (conn && !callerConn) conn.release();   // 调用方的连接由调用方自己归还
  }
}

// P2-9：AI 形态 CPA 延迟结算——转化到达（MMP 回传 / 站内 track/conversion）时触发。
// 幂等三重：① UPDATE ... WHERE billing_mode='cpa_pending' 的 affectedRows 闸门（并发只放行一个）；
// ② 同 imp 已有 cpa_charged 行直接跳过；③ 事务内 FOR UPDATE 锁余额。失败终态 cpa_insufficient 不再重试
// （转化已发生但没钱可扣——与曝光 insufficient 同一口径：宁少扣不误扣）。
async function cpaChargeHook(imp, convRef) {
  const [[pend]] = await pool.query("SELECT campaign_id FROM adv_ledger WHERE imp_id=? AND billing_mode='cpa_pending' LIMIT 1", [String(imp || '')]).catch(() => [[]]);
  if (!pend) return { ok: true, skipped: 'no_pending' };
  const [[done]] = await pool.query("SELECT COUNT(*) n FROM adv_ledger WHERE imp_id=? AND billing_mode='cpa_charged'", [String(imp)]).catch(() => [{ n: 0 }]);
  if (Number(done && done.n)) return { ok: true, skipped: 'already_charged' };
  const id = Number(pend.campaign_id) || 0;
  const [[crow]] = await pool.query('SELECT advertiser,budget_micros,target_cpa_micros FROM adv_campaign WHERE id=?', [id]).catch(() => [[]]);
  if (!crow) return { ok: true, skipped: 'no_campaign' };
  const charge = Math.max(0, Math.min(Number(crow.target_cpa_micros) || 0, Number(crow.budget_micros) || 0));
  if (!charge) return { ok: true, skipped: 'no_target_cpa' };
  let conn;
  try {
    conn = await pool.getConnection();
    await conn.beginTransaction();
    const [gate] = await conn.query(
      "UPDATE adv_ledger SET charge_micros=?, billing_mode='cpa_charged' WHERE imp_id=? AND billing_mode='cpa_pending'",
      [charge, String(imp)]);
    if (!Number(gate.affectedRows)) { await conn.rollback(); return { ok: true, skipped: 'race_lost' }; }
    let account = null;
    if (crow.advertiser) {
      [[account]] = await conn.query('SELECT balance_micros FROM adv_balance WHERE advertiser=? FOR UPDATE', [crow.advertiser]);
    }
    const insufficient = Number(crow.budget_micros) < charge ||
      (crow.advertiser && (!account || Number(account.balance_micros) < charge));
    if (insufficient) {
      await conn.query("UPDATE adv_ledger SET charge_micros=0, billing_mode='cpa_insufficient' WHERE imp_id=? AND billing_mode='cpa_charged'", [String(imp)]);
      await conn.commit();
      cache.incr('cpa_charge_insufficient');
      return { ok: true, charged: 0, insufficient: true };
    }
    await conn.query('UPDATE adv_campaign SET budget_micros=budget_micros-? WHERE id=?', [charge, id]);
    if (crow.advertiser) {
      await conn.query('UPDATE adv_balance SET balance_micros=balance_micros-? WHERE advertiser=?', [charge, crow.advertiser]);
    }
    await conn.query('INSERT INTO daily_spend (campaign_id,d,micros) VALUES (?,CURDATE(),?) ON DUPLICATE KEY UPDATE micros=micros+VALUES(micros)', [id, charge]);
    await conn.commit();
    bustPace(id);
    try { console.log('[cpa-charge] imp=' + String(imp).slice(0, 40) + ' ref=' + String(convRef || '').slice(0, 40) + ' charged=' + charge); } catch (e2) {}
    return { ok: true, charged: charge };
  } catch (e) {
    if (conn) await conn.rollback().catch(() => {});
    try { console.error('[cpa-charge] error', e.message); } catch (e2) {}
    return { ok: false, error: e.message };
  } finally {
    if (conn) conn.release();
  }
}

// /notify（历史路径，SDK 已在使用）与 /api/notify（文档/前端写法）等价，均走 HMAC 校验
function handleNotify(req, res) { return notifyCore(req.body || {}, res); }

// 竞价热路径专用：进程内直调（零网络）。sink 只收集结果对象，不产生 HTTP 响应。
// trace（可选）：竞价侧的分段计时句柄（SSP_TIMING=3 诊断用），不参与签名、不影响结果。
// conn（可选）：竞价侧为本请求持有的连接 —— 扣费事务在它上面执行（不新取连接）。
// inTxn（可选，需与 conn 同传）：该连接上已有调用方开启的事务，提交/回滚由调用方负责。
function notifyInternal(body, trace, conn, inTxn) {
  const sink = { _r: {}, _s: 200, status(n) { this._s = n; return this; }, json(o) { this._r = o; return this; } };
  // winJustLogged：调用方已在本请求内把胜出行写进库（同事务或已提交）→
  // notifyCore 可跳过"查 bid_win_log 确认胜出行存在"那次查询（该校验对外部 /notify 仍然保留）。
  return notifyCore(body, sink, { winJustLogged: true, _trace: trace || null, conn: conn || null, inTxn: !!inTxn })
    .then(() => Object.assign({ _status: sink._s }, sink._r))
    .then(out => {
      // 低余额提醒：扣费成功后才检查（不看广告不扣钱的账户没必要提醒），24h 冷却一次。
      // 只写通知与告警，绝不阻塞扣费主链路——提醒失败不能影响成交。
      // inTxn 时余额要等调用方提交后才生效：由调用方在提交之后调用 checkLowBalance，这里不查。
      try { if (!inTxn && Number(body && body.cid) > 0) checkLowBalance(Number(body.cid)); } catch (e) {}
      return out;
    })
    .catch(e => ({ ok: false, _status: 500, error: String((e && e.message) || e) }));
}

// 余额低于阈值时提醒：提醒阈值与开关来自广告主自己的 /api/advertiser/settings
// （notification_prefs.balance）。此前这个字段只被保存，从未被读取 → "低余额提醒"是空头承诺。
async function checkLowBalance(cid) {
  try {
    const [[c]] = await pool.query('SELECT advertiser FROM adv_campaign WHERE id=?', [cid]).catch(() => [[]]);
    const adv = c && c.advertiser; if (!adv) return;
    if (await cache.get('lowbal:' + adv).catch(() => null)) return;   // 24h 冷却：刷屏式提醒等于没有提醒
    const [[b]] = await pool.query('SELECT balance_micros FROM adv_balance WHERE advertiser=?', [adv]).catch(() => [[]]);
    const [[s]] = await pool.query('SELECT low_balance_threshold_cny, notification_prefs FROM advertiser_settings WHERE advertiser=?', [adv]).catch(() => [[]]);
    const bal = Number(b && b.balance_micros) || 0;
    const thr = Math.max(0, Number(s && s.low_balance_threshold_cny) || 100) * 1e6;
    const prefs = parseJsonCol(s && s.notification_prefs, { balance: true });
    if (!prefs || prefs.balance === false) return;                  // 客户关掉了，就不要打扰
    if (bal >= thr) return;
    await cache.set('lowbal:' + adv, 1, 24 * 3600 * 1000).catch(() => {});
    const emitWebhook = getEmitWebhook();
    try { if (emitWebhook) emitWebhook('advertiser', adv, 'balance.low', { advertiser: adv, balance_cny: +(bal / 1e6).toFixed(4), threshold_cny: +(thr / 1e6).toFixed(2) }); } catch (e) {}
    await raiseAlert({
      level: 'warn', kind: 'low_balance', advertiser: adv,
      // 2026-11-20 走查 P3：触发条件是 bal < thr（含相等边界上一档），bal==thr 时原文案
      // "¥100 已低于阈值 ¥100" 数值自相矛盾；改为"已降至告警阈值"覆盖等于/低于两种情况。
      msg: '广告主 ' + adv + ' 余额 ¥' + (bal / 1e6).toFixed(2) + ' 已降至告警阈值 ¥' + (thr / 1e6).toFixed(2) + ' 或更低，继续投放将暂停参拍',
      metric: { advertiser: adv, balance_cny: +(bal / 1e6).toFixed(4), threshold_cny: +(thr / 1e6).toFixed(2) },
    });
    // 站内通知（SMTP 未配置时，站内与 webhook 是真实可达的两条通道）
    await pool.query('INSERT INTO notification (recipient_type, recipient, kind, title, body) VALUES (?,?,?,?,?)',
      ['advertiser', adv, 'low_balance',
        '账户余额不足（¥' + (bal / 1e6).toFixed(2) + '）',
        '余额已低于你设置的 ¥' + (thr / 1e6).toFixed(2) + ' 提醒线；余额为 0 时计划将停止参拍。请通过「账户与结算 → 线下合同充值」补足。']).catch(() => {});
  } catch (e) {}
}

// ── 入账：线下合同 · 管理员充值（接支付网关前的正式入账通道）────────────────────
// 为什么是这个形态：平台目前没有支付网关，钱是对公/线下转账来的。
// 那么在 wiring 上唯一诚实的做法就是——【先有可被核验的钱，再有库里的余额】：
// 客户把钱打过来并给出合同号/汇款流水 → 运营拿银行回单核对 → 批准时入账。
// 库里的每一分余额都必须能追到一张凭证，这正是"明年接了支付网关也不会返工"的账务底座。
//
// 0) 广告主漏斗事件（极简自建表）：只记账务侧动作；竞价侧以 bid_win_log 为准，不在竞价热路径埋点。
//    原则：埋点绝不影响主链路 —— 写失败静默跳过，表结构自建自愈。
let funnelTableReady = null;
function ensureFunnelTable() {
  if (!funnelTableReady) {
    funnelTableReady = pool.query(`CREATE TABLE IF NOT EXISTS adv_funnel_event (
      id BIGINT AUTO_INCREMENT PRIMARY KEY,
      advertiser VARCHAR(128) NOT NULL DEFAULT '',
      event VARCHAR(32) NOT NULL DEFAULT '',
      props JSON NULL,
      day DATE NOT NULL,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      INDEX idx_afe_adv_day (advertiser, day),
      INDEX idx_afe_event_day (event, day))`)
      .then(() => {}).catch(e => { funnelTableReady = null; throw e; });
  }
  return funnelTableReady;
}
async function logFunnelEvent(advertiser, event, props) {
  try {
    if (!advertiser || !event) return;
    await ensureFunnelTable();
    await pool.query('INSERT INTO adv_funnel_event (advertiser,event,props,day) VALUES (?,?,?,CURDATE())',
      [String(advertiser).slice(0, 128), String(event).slice(0, 32), props ? JSON.stringify(props) : null]);
  } catch (e) { /* 埋点失败不影响账务 */ }
}

// 1) 入账与充值流水必须在同一事务：先加余额后写流水，中途失败会变成
//    "余额多了却没有充值记录"，对账时对不上，而且是凭空多出来的钱。
async function creditAdvertiserTx(adv, micros, operator, note, source) {
  const conn = await pool.getConnection();
  try {
    await conn.beginTransaction();
    await conn.query('INSERT INTO adv_balance (advertiser,balance_micros) VALUES (?,?) ON DUPLICATE KEY UPDATE balance_micros=balance_micros+VALUES(balance_micros)', [adv, micros]);
    await conn.query('INSERT INTO adv_recharge (advertiser,amount_micros,operator,note,source) VALUES (?,?,?,?,?)', [adv, micros, operator || '', String(note || '').slice(0, 200), source || 'admin_credit']);
    await conn.commit();
    logFunnelEvent(adv, 'recharge_paid', { source: source || 'admin_credit', operator: operator || '', amount_cny: +(micros / 1e6).toFixed(2) });
    const [[row]] = await conn.query('SELECT balance_micros FROM adv_balance WHERE advertiser=?', [adv]);
    // 事件外发：订阅了 recharge.credited 的客户系统能实时拿到入账通知（无订阅则静默跳过）
    const emitWebhook = getEmitWebhook();
    try { if (emitWebhook) emitWebhook('advertiser', adv, 'recharge.credited', { advertiser: adv, amount_cny: micros / 1e6, balance_cny: (Number(row && row.balance_micros) || 0) / 1e6, operator: operator || '' }); } catch (e) {}
    return Number(row && row.balance_micros) || 0;
  } catch (e) {
    await conn.rollback().catch(() => {});
    throw e;
  } finally { conn.release(); }
}

// 2) 线下收款信息（system_config 持久化，运营可在控制台改；未配置时不展示，避免客户打错账户）
const RECHARGE_INFO_KEYS = ['payee_name', 'payee_bank', 'payee_account', 'payee_swift', 'payee_addr',
  'contract_email', 'min_cny', 'invoice_note', 'eta_note', 'method_note'];
async function readRechargeInfo() {
  const [rows] = await pool.query('SELECT k,v FROM system_config WHERE k IN (' + RECHARGE_INFO_KEYS.map(() => '?').join(',') + ')',
    RECHARGE_INFO_KEYS.map(k => 'recharge.' + k)).catch(() => [[]]);
  const m = {}; (rows || []).forEach(r => { m[String(r.k).replace('recharge.', '')] = r.v; });
  m.min_cny = Number(m.min_cny) > 0 ? Number(m.min_cny) : 1000;      // 默认最低 ¥1000（线下合同的最小颗粒度）
  m.configured = !!(m.payee_name && m.payee_account);
  return m;
}
async function writeRechargeInfo(obj) {
  for (const k of RECHARGE_INFO_KEYS) {
    if (obj[k] === undefined) continue;
    await pool.query('INSERT INTO system_config (k,v) VALUES (?,?) ON DUPLICATE KEY UPDATE v=VALUES(v)', ['recharge.' + k, String(obj[k])]);
  }
}

// 3) 充值申请单扩展列（幂等）：payment_ref=客户填的合同号/汇款流水，verify_ref=运营核到的银行回单号
function ensureRechargeRequestCols() {
  pool.query("ALTER TABLE adv_recharge_request ADD COLUMN payment_ref VARCHAR(64) DEFAULT ''").catch(() => {});
  pool.query("ALTER TABLE adv_recharge_request ADD COLUMN verify_ref VARCHAR(64) DEFAULT ''").catch(() => {});
  pool.query("ALTER TABLE adv_recharge_request ADD COLUMN invoice_needed TINYINT DEFAULT 0").catch(() => {});
}

// 4) 邮箱验证门禁：资金类动作必须已完成邮箱验证
async function emailVerifiedOf(username, type) {
  if (!username) return false;
  const [[a]] = await pool.query('SELECT email_verified FROM accounts WHERE username=? AND type=? LIMIT 1', [username, type]).catch(() => [[]]);
  return Number(a && a.email_verified) === 1;
}

// ── 路由挂载（三段，必须在 server.js 原位置调用保 Express 注册顺序）──────────────

// 第一段：/notify 扣费入口（原 server.js 3760-3941 位置）
function mountNotify(ctx) {
  const app = ctx.app;
  app.post('/notify', handleNotify);
  app.post('/api/notify', handleNotify);
}

// 第二段：管理员代充 + 收款信息（原 5828-5870 位置；其后是 sampleCreativesMod.mount，不可换序）
function mountRechargeAdmin(ctx) {
  const app = ctx.app, sec = ctx.security || security;
  ensureRechargeRequestCols();
  app.post('/api/advertiser/recharge', sec.requireAuth('admin'), async (req, res) => {
    const b = req.body || {};
    const adv = (req.account.t === 'advertiser') ? req.account.s : String(b.advertiser || '').trim();
    const amountCny = Number(b.amount_cny) || 0;
    const paymentRef = String(b.payment_ref || b.contract_no || '').trim();  // 线下合同号 / 汇款流水号
    const note = String(b.note || '').trim();
    const micros = Math.round(amountCny * 1e6);
    if (!adv) return res.status(400).json({ error: 'advertiser 必填' });
    if (micros <= 0 || amountCny > 1e6) return res.status(400).json({ error: 'amount_cny 必须在 (0, 1000000] 范围内' });
    if (paymentRef.length < 4) return res.status(400).json({ error: '请填写线下合同号或汇款流水号（payment_ref，至少 4 位）' });
    // 【资金安全】主体必须先存在：此前任意字符串都会被 creditAdvertiserTx 静默 INSERT 成一条新余额，
    // 打错一个字母就把钱充进一个谁也不认识的空主体里 —— 客户看不到、对账对不上，且没有任何报错。
    // 这里要求 advertiser 必须是已登记的广告主账号（accounts.type='advertiser'）或其 profile 主体。
    try {
      const [[ex]] = await pool.query('SELECT id FROM accounts WHERE type=? AND scope=? LIMIT 1', ['advertiser', adv]).catch(() => [[null]]);
      if (!ex) {
        const [prof] = await pool.query('SELECT advertiser FROM advertiser_profile WHERE advertiser=? LIMIT 1', [adv]).catch(() => [[]]);
        if (!prof || !prof.length) {
          return res.status(400).json({ error: '广告主主体不存在：' + adv + '。请从下拉里选择（/admin-recharge.html 已改为下拉选择，不要手输）' });
        }
      }
    } catch (e) { /* 校验失败不阻断入账（避免库抖动时挡住正常充值），但下方仍按凭证记账 */ }
    try {
      const bal = await creditAdvertiserTx(adv, micros, req.account.u || '',
        ('线下到账入账 · 凭证[' + paymentRef + ']' + (note ? ' · ' + note : '')));
      await sec.logAudit(req, 'advertiser:recharge', adv, 'amount_cny=' + (micros / 1e6) + ' ref=' + paymentRef);
      res.json({ ok: true, advertiser: adv, balance_cny: bal / 1e6, payment_ref: paymentRef });
    } catch (e) { res.status(500).json({ error: e.message }); }
  });
  // 广告主可见的线下充值指引：收款账户 / 最低金额 / 开票与到账说明。
  // 没有这个接口，"线下转账"就只是一句口号——客户根本不知道钱打给谁、打多少、多久到账。
  app.get('/api/advertiser/recharge-info', sec.requireAuth('advertiser', 'admin'), async (req, res) => {
    try {
      if (req.account && req.account.t === 'advertiser') logFunnelEvent(req.account.s, 'recharge_viewed', { via: 'offline_info' });
      res.json(await readRechargeInfo());
    }
    catch (e) { res.status(500).json({ error: e.message }); }
  });
  app.put('/api/admin/recharge-info', sec.requireAuth('admin'), async (req, res) => {
    const b = req.body || {};
    try {
      await writeRechargeInfo(b);
      await sec.logAudit(req, 'admin:recharge_info', '*', Object.keys(b).join(','));
      res.json({ ok: true, info: await readRechargeInfo() });
    } catch (e) { res.status(500).json({ error: e.message }); }
  });
}

// 第三段：自助充值 + 充值申请单 + 审批（原 5878-5973 位置）
function mountRechargeSelf(ctx) {
  const app = ctx.app, sec = ctx.security || security;
  // ── 广告主自助充值（对标 AppLovin / Mintegral「自助加款」：广告主自己在后台充值，立即入账）──
  // 区别于 /api/advertiser/recharge（管理员代充，需线下凭证）与 /api/advertiser/recharge-request（提交后等运营审批）。
  // 本接口面向广告主本人：校验本人身份后直接入账并写充值流水，无需管理员介入、无需等待审批。
  app.post('/api/advertiser/self-recharge', sec.requireAuth('advertiser'), async (req, res) => {
    const b = req.body || {};
    const adv = req.account.s;
    // 生产默认禁用「自助即时到账」：无真实支付网关时落袋=凭空发钱，与真实账务不一致；
    // 充值必须走「申请充值 → 运营核验到账 → 批准入账」流程。置 ALLOW_SELF_RECHARGE=1 才开放。
    if (process.env.ALLOW_SELF_RECHARGE !== '1') {
      return res.status(403).json({ error: '自助即时充值已禁用，请使用「申请充值」走运营核验入账', code: 'SELF_RECHARGE_DISABLED' });
    }
    const amountCny = Number(b.amount_cny) || 0;
    if (!(amountCny > 0) || amountCny > 1000000) return res.status(400).json({ error: 'amount_cny 必须在 (0, 1000000] 范围内' });
    try {
      const micros = Math.round(amountCny * 1e6);
      await pool.query('INSERT INTO adv_balance (advertiser,balance_micros) VALUES (?,?) ON DUPLICATE KEY UPDATE balance_micros=balance_micros+VALUES(balance_micros)', [adv, micros]);
      await pool.query('INSERT INTO adv_recharge (advertiser,amount_micros,operator,note,source) VALUES (?,?,?,?,?)', [adv, micros, adv, ('自助充值 ¥' + amountCny).slice(0, 200), 'self_credit']);
      const [[row]] = await pool.query('SELECT balance_micros FROM adv_balance WHERE advertiser=?', [adv]);
      await sec.logAudit(req, 'advertiser:self_recharge', adv, 'amount_cny=' + amountCny);
      res.json({ ok: true, advertiser: adv, credited_cny: amountCny, balance_cny: Number(row.balance_micros) / 1e6 });
    } catch (e) { res.status(500).json({ error: e.message }); }
  });

  // ── 充值申请单（补上广告主流程第②步「充值」：此前只能线下口头申请，线上按钮不发请求）──
  // 广告主在线提交申请 → 运营核验到账 → 批准时真正入账并写充值流水。
  app.post('/api/advertiser/recharge-request', sec.requireAuth('advertiser'), async (req, res) => {
    const b = req.body || {};
    const adv = req.account.s;
    const amountCny = Number(b.amount_cny) || 0;
    const paymentRef = String(b.payment_ref || '').trim();       // 汇款流水号 / 合同号（客户侧证据）
    const invoiceNeeded = Number(b.invoice_needed) ? 1 : 0;
    const note = String(b.note || '').trim();
    if (!(amountCny > 0) || amountCny > 1000000) return res.status(400).json({ error: 'amount_cny 必须在 (0, 1000000] 范围内' });
    // 资金类动作必须已完成邮箱验证：否则任何人用任意邮箱注册即可灌充值单，运营侧全是噪音甚至欺诈面
    if (!(await emailVerifiedOf(req.account.u, 'advertiser')))
      // 邮件不可达（邮箱不存在 / 被退信）时用户拿不到验证码又无处求助，充值链路彻底卡死。
      // 拒绝必须同时给出可走的路：重发、验证页入口、运营人工核验。
      return res.status(403).json({
        error: '请先完成邮箱验证后再提交充值申请', code: 'EMAIL_NOT_VERIFIED',
        resend_endpoint: '/api/signup/resend-verify', verify_endpoint: '/api/signup/verify-email',
        entry: '/adv-account.html#sec-email-verify',
        help: '收不到验证邮件（邮箱不存在或被退信）时，可联系运营人工核验后继续',
      });
    const info = await readRechargeInfo().catch(() => ({ min_cny: 1000 }));
    const _min = info.min_cny || 1000;
    if (amountCny < _min)
      // 此前只抛一句"不得低于 ¥1000"：新广告主想先投几百块验证效果时会被直接挡回，
      // 且看不出还有什么别的路可走（平台其实有扫码通道 ¥1 起）。拒单必须给出可走的替代路径。
      return res.status(400).json({
        error: '线下转账 / 合同入账单笔不低于 ¥' + _min + '；¥' + amountCny + ' 属于小额，请改用「扫码支付」（¥1 起）',
        code: 'BELOW_MIN', min_cny: _min, amount_cny: amountCny,
        alternatives: [{ channel: 'qr', label: '扫码支付', min_cny: 1, entry: '/adv-account.html#sec-billing',
          note: '上传付款凭证后由运营核对入账，无最低金额要求' }],
      });
    if (paymentRef.length < 4) return res.status(400).json({ error: '请填写转账后的汇款流水号或已签合同号（payment_ref，至少 4 位）' });
    try {
      const [r] = await pool.query('INSERT INTO adv_recharge_request (advertiser,amount_cny,note,payment_ref,invoice_needed,status) VALUES (?,?,?,?,?,"pending")',
        [adv, amountCny, note.slice(0, 200), paymentRef.slice(0, 64), invoiceNeeded]);
      await sec.logAudit(req, 'advertiser:recharge_request', adv, 'amount_cny=' + amountCny + ' ref=' + paymentRef);
      res.json({ ok: true, id: r.insertId, advertiser: adv, amount_cny: amountCny, payment_ref: paymentRef,
        status: 'pending', next: '运营核验银行到账后入账，通常 ' + (info.eta_note || '1 个工作日内') });
    } catch (e) { res.status(500).json({ error: e.message }); }
  });
  app.get('/api/advertiser/recharge-requests', sec.requireAuth('admin', 'advertiser'), async (req, res) => {
    try {
      const isAdv = req.account.t === 'advertiser';
      const [rows] = await pool.query(
        isAdv ? 'SELECT * FROM adv_recharge_request WHERE advertiser=? ORDER BY id DESC LIMIT 50'
              : 'SELECT * FROM adv_recharge_request ORDER BY id DESC LIMIT 200',
        isAdv ? [req.account.s] : []);
      res.json(rows);
    } catch (e) { res.status(500).json({ error: e.message }); }
  });
  // 运营处理：approve=核验到账并入账；reject=驳回（必须填原因，广告主可见）
  app.post('/api/admin/recharge-requests/:id/handle', sec.requireAuth('admin'), async (req, res) => {
    const id = +req.params.id; const b = req.body || {};
    const action = String(b.action || '') === 'reject' ? 'rejected' : 'approved';
    const handleNote = String(b.note || '').trim();
    const verifyRef = String(b.verify_ref || '').trim();   // 运营侧证据：银行回单号 / 流水后几位
    if (action === 'rejected' && !handleNote) return res.status(400).json({ error: '驳回必须填写原因' });
    // 批准=真金白银入账，必须有"客户这笔钱确实到了"的证据。没有回单号就批准，等于闭着眼睛发钱。
    if (action === 'approved' && verifyRef.length < 4)
      return res.status(400).json({ error: '批准入账必须填到账核验凭证（银行回单号 / 流水号，verify_ref，至少 4 位）' });
    try {
      const [[r]] = await pool.query('SELECT id,advertiser,amount_cny,status,payment_ref FROM adv_recharge_request WHERE id=?', [id]);
      if (!r) return res.status(404).json({ error: 'request not found' });
      if (r.status !== 'pending') return res.status(400).json({ error: '该申请已处理（' + r.status + '），不可重复处理' });
      if (action === 'approved') {
        const micros = Math.round(Number(r.amount_cny) * 1e6);
        await creditAdvertiserTx(r.advertiser, micros, req.account.u || '',
          ('充值申请#' + id + ' 批准入账 · 客户凭证[' + (r.payment_ref || '-') + '] · 核验回单[' + verifyRef + ']'));
      }
      await pool.query('UPDATE adv_recharge_request SET status=?, handler=?, handle_note=?, verify_ref=?, handled_at=NOW() WHERE id=?',
        [action, req.account.u || '', handleNote.slice(0, 200), verifyRef.slice(0, 64), id]);
      await sec.logAudit(req, 'admin:recharge_' + action, r.advertiser,
        'req#' + id + ' amount_cny=' + r.amount_cny + ' cust_ref=' + (r.payment_ref || '-') + ' verify_ref=' + verifyRef);
      res.json({ ok: true, id, status: action, verify_ref: verifyRef });
    } catch (e) { res.status(500).json({ error: e.message }); }
  });
}

module.exports = { attach, notifyCore, cpaChargeHook, notifyInternal, checkLowBalance,
  creditAdvertiserTx, logFunnelEvent, readRechargeInfo, writeRechargeInfo,
  mountNotify, mountRechargeAdmin, mountRechargeSelf };
