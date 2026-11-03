/* routes_reward.js —— 激励视频/积分经济 API（S2S 完播结算 · 发放/余额/兑换/消费 · VAST 事件 · 积分流水）
 * 2026-10-25 从 server.js 拆出。行为不变：块体逐字节搬运，原位置 mount（Express 注册顺序不变）。
 * rwVerify/s2sSign/advertiserOfImp/fpRisk 等引擎函数由 server.js 注入（保持同一实例）。 */
'use strict';
const crypto = require('crypto');
const security = require('./security');
const ml = require('./ml');   // 数据飞轮（2026-11-04）：完播=conv_log 里的转化事实（占全平台转化 ~46%），
                              // 此前只喂 bidModel/creativeAb，多目标塔收不到这批正样本 → CVR 学习断流

let app, pool, PORT, S2S_ENFORCE, S2S_TTL_MS, RW_MIN_RATIO, RW_MAX_RATIO, s2sSign, rwVerify,
  advertiserOfImp, fpRisk, bidModel, creativeAb, retarget, demoMod, astroRelayMod, publisherOrApiKey, normalizeDomain;
function mount(c) {
  app = c.app; pool = c.pool; PORT = c.PORT; S2S_ENFORCE = c.S2S_ENFORCE; S2S_TTL_MS = c.S2S_TTL_MS;
  RW_MIN_RATIO = c.RW_MIN_RATIO; RW_MAX_RATIO = c.RW_MAX_RATIO; s2sSign = c.s2sSign; rwVerify = c.rwVerify;
  advertiserOfImp = c.advertiserOfImp; fpRisk = c.fpRisk; bidModel = c.bidModel; creativeAb = c.creativeAb;
  retarget = c.retarget; demoMod = c.demoMod; astroRelayMod = c.astroRelayMod; publisherOrApiKey = c.publisherOrApiKey;
  normalizeDomain = c.normalizeDomain;
// ===== S2S 服务端回调：媒体/App 服务端用 api_key 签名上报观看结果，是结算唯一权威 =====
app.post('/s2s/reward', async (req, res) => {
  const { impid, cid, publisher, watchedMs, durationMs, ts, sig, rewardResult, device_fp } = req.body || {};
  const pub = String(publisher || '');
  const watched = Number(watchedMs) || 0, dur = Number(durationMs) || 0;
  const fp = String(device_fp || '');
  const remote = req.ip || (req.headers['x-forwarded-for'] || '').split(',')[0].trim() || 'unknown';
  const audit = (status, ratio) =>
    pool.query('INSERT INTO reward_log (imp_id,campaign_id,publisher,watched_ms,duration_ms,ratio,status,remote,device_fp) VALUES (?,?,?,?,?,?,?,?,?)',
      [String(impid || ''), cid ? Number(cid) : null, pub, watched, dur, Number((ratio || 0).toFixed(3)), status, remote, fp]).catch(() => {});
  const deny = (why, code = 403) => { audit('S2S_REJECT_' + why, 0); return res.status(code).json({ ok: false, why, deviceFp: fp }); };

  if (!impid || !pub) return deny('MISSING_FIELDS', 400);
  const age = Math.abs(Date.now() - Number(ts || 0));
  if (!ts || age > S2S_TTL_MS) return deny('TIMESTAMP_EXPIRED');
  const [[pu]] = await pool.query('SELECT api_key FROM publishers WHERE domain=?', [pub]).catch(() => [[]]);
  if (!pu || !pu.api_key) return deny('UNKNOWN_PUBLISHER');
  if (s2sSign(pu.api_key, impid, cid, watchedMs, durationMs, ts) !== sig) return deny('BAD_S2S_SIGNATURE');
  const [[win]] = await pool.query('SELECT campaign_id FROM bid_win_log WHERE imp_id=?', [String(impid)]).catch(() => [[]]);
  if (!win) return deny('NO_IMPRESSION', 400);
  const [[tk]] = await pool.query('SELECT used, device_fp FROM rw_token WHERE imp_id=?', [String(impid)]).catch(() => [[]]);
  // 【P2 加固】S2S_ENFORCE=1 时必须是"真实激励曝光"才结算：没有 rw_token 说明这次曝光
  // 根本不是激励广告（或是伪造 impid），直接拒绝，避免拿普通曝光去套激励奖励。
  if (S2S_ENFORCE && !tk) return deny('NO_REWARD_TOKEN', 403);
  if (tk && Number(tk.used) === 1) return deny('TOKEN_ALREADY_SETTLED');
  // ② 设备指纹绑定：令牌签发设备与结算设备不一致 → 跨设备重放（农场化）直接拒绝
  if (tk && tk.device_fp && fp && String(tk.device_fp) !== fp) return deny('DEVICE_FP_MISMATCH');
  // ③ 设备级风控：单设备窗口内领奖超阈值 → 设备农场嫌疑
  const fpr = fpRisk(fp);
  if (!fpr.ok) return deny(fpr.reason, 429);
  if (!dur || dur <= 0) return deny('BAD_DURATION', 400);
  const ratio = watched / dur;
  if (ratio < RW_MIN_RATIO) return deny('INCOMPLETE_WATCH', 400);
  if (ratio > RW_MAX_RATIO) return deny('IMPOSSIBLE_WATCH', 400);
  if (rewardResult === 'skipped' || rewardResult === 'abandoned') return deny('MEDIA_REPORTED_ABANDONED', 400);

  await pool.query('UPDATE rw_token SET used=1, used_at=NOW() WHERE imp_id=?', [String(impid)]).catch(() => {});
  let counted = false;
  try {
    const [dupRows] = await pool.query("SELECT 1 FROM conv_log WHERE type='conversion' AND imp_id=?", [String(impid)]);
    if (!dupRows.length) {
      await pool.query("INSERT INTO conv_log (type,campaign_id,publisher,imp_id,amount,event_name) VALUES ('conversion',?,?,?,?,?)", [cid ? Number(cid) : null, pub, String(impid), 0, 'rewarded_complete']);
      bidModel.trainConversion(String(impid)).catch(() => {});
      creativeAb.bump(String(impid), 'conversions').catch(() => {});
      ml.onConversion(String(impid), 0).catch(() => {});   // 数据飞轮：完播转化进塔（amount=0，价值塔按 >0 金额门槛跳过，只教 CVR）
      // 排除受众回填（2026-10-24）：S2S 完播=转化，设备进"已转化"集合
      try {
        const [[srow]] = await pool.query('SELECT device_id FROM bid_win_log WHERE imp_id=?', [String(impid)]).catch(() => [[]]);
        const sAdv = await advertiserOfImp(String(impid));
        if (srow && srow.device_id && sAdv) retarget.observeConverted(sAdv, srow.device_id, 'conversion');
      } catch (e) {}
      counted = true;
    }
  
  } catch (e) {}
  // 必须 await：audit 是异步写库，若 fire-and-forget，紧随其后调用 /api/reward/grant 时会查不到
  // 这条完播记录（竞态）→ 积分发不出去，且现象是"时好时坏"极难复现。
  await audit('S2S_GRANTED', ratio);
  res.json({ ok: true, granted: true, counted, ratio: Number(ratio.toFixed(3)), settlement: 'server-authoritative', deviceFp: fp, deviceFpCount: fpr.count });
});

// ===== 媒体自营站点发奖中继（/astro/ 用）——已拆至 routes_astro_relay.js =====
// cache/metrics：R3b 中继生产化加固（限流/日配额/告警计数）需要
astroRelayMod.mountReward({ app, pool, normalizeDomain, s2sSign, PORT,
  cache: require('./cache'), metrics: require('./metrics') });

// ══════════ 激励广告积分闭环：看完广告得积分 → 积分换大模型使用额度 ══════════
// 为什么平台要管积分：积分是"开发者给用户的承诺"，必须由【服务端权威事件】驱动，
// 否则用户可以自己伪造"我看完了"刷积分 —— 那激励广告的转化数据也没法给广告主交代。
// 双证据才发积分：① /ssp/reward 的 S2S_GRANTED 完播记录（服务端验签 + 完播比例 + 设备指纹）
//              ② rw_token.used=1（该次曝光确实是激励位、且已结算）
// 隐私纪律：只认 subject_hash（用户标识的加盐哈希），绝不接收原始用户 ID。
const RW_CREDITS_PER_VIEW = Math.round(Number(process.env.REWARD_CREDITS_PER_VIEW || 10) * 1e6);  // 看完一次 = 10 积分（micros 记账）
const CREDITS_PER_CNY = Number(process.env.CREDITS_PER_CNY || 100);   // 100 积分 = ¥1 大模型额度
(async () => {
  try {
    await pool.query(`CREATE TABLE IF NOT EXISTS app_credits (
      domain VARCHAR(128) NOT NULL, subject_hash VARCHAR(80) NOT NULL,
      credits_micros BIGINT DEFAULT 0, earned_total BIGINT DEFAULT 0, exchanged_total BIGINT DEFAULT 0,
      updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
      PRIMARY KEY (domain, subject_hash))`);
    await pool.query(`CREATE TABLE IF NOT EXISTS credit_ledger (
      id BIGINT AUTO_INCREMENT PRIMARY KEY, domain VARCHAR(128) DEFAULT '', subject_hash VARCHAR(80) DEFAULT '',
      kind VARCHAR(24) DEFAULT '', credits_micros BIGINT DEFAULT 0, imp_id VARCHAR(64) DEFAULT '',
      note VARCHAR(255) DEFAULT '', created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      INDEX idx_dom_subj (domain, subject_hash), INDEX idx_imp (imp_id))`);
  } catch (e) { console.error('[credits] 建表失败:', e.message); }
  // spent_total：已消耗的大模型额度（积分等值）。没有它就只能"换"不能"用"，
  // 闭环断在最后一环——用户看不到"看完广告→额度→真的用上了 AI"。幂等：列已存在时忽略报错。
  try { await pool.query('ALTER TABLE app_credits ADD COLUMN spent_total BIGINT DEFAULT 0'); } catch (e) {}
})();
async function creditBalance(dom, subj) {
  const [[r]] = await pool.query('SELECT credits_micros,earned_total,exchanged_total,spent_total FROM app_credits WHERE domain=? AND subject_hash=?', [dom, subj]).catch(() => [[]]);
  return { balance: Number((r && r.credits_micros) || 0), earned: Number((r && r.earned_total) || 0),
    exchanged: Number((r && r.exchanged_total) || 0), spent: Number((r && r.spent_total) || 0) };
}
// 发放积分（内部）：imp 维度幂等，同一曝光只会发一次
async function grantCredits(dom, subj, impid, micros, note) {
  const [[dup]] = await pool.query("SELECT id FROM credit_ledger WHERE imp_id=? AND kind='REWARD_GRANT'", [String(impid)]);
  if (dup) return { ok: true, duplicate: true, granted: 0 };
  await pool.query('INSERT INTO app_credits (domain,subject_hash,credits_micros,earned_total) VALUES (?,?,?,?) ' +
    'ON DUPLICATE KEY UPDATE credits_micros=credits_micros+VALUES(credits_micros), earned_total=earned_total+VALUES(earned_total)',
    [dom, subj, micros, micros]);
  await pool.query("INSERT INTO credit_ledger (domain,subject_hash,kind,credits_micros,imp_id,note) VALUES (?,?,'REWARD_GRANT',?,?,?)",
    [dom, subj, micros, String(impid), String(note || '').slice(0, 255)]);
  const b = await creditBalance(dom, subj);
  return { ok: true, duplicate: false, granted: micros, balance: b.balance };
}
// 激励广告看完 → 发积分（媒体侧调用；平台先用双证据校验，再入账）
app.post('/api/reward/grant', publisherOrApiKey, async (req, res) => {
  const b = req.body || {};
  const dom = (req.account && req.account.t === 'publisher') ? req.account.s : String(b.publisher || '').trim();
  const subj = String(b.subject_hash || b.subject || '').trim().slice(0, 80);
  const impid = String(b.imp_id || b.impid || '').trim();
  if (!dom || !subj || !impid) return res.status(400).json({ error: 'publisher / subject_hash / imp_id 必填' });
  try {
    // 证据①：必须有服务端已认可的完播记录（/ssp/reward 的 S2S_GRANTED）
    const [[rl]] = await pool.query("SELECT status FROM reward_log WHERE imp_id=? AND status='S2S_GRANTED' ORDER BY id DESC LIMIT 1", [impid]).catch(() => [[]]);
    if (!rl) return res.status(403).json({ error: 'NO_COMPLETED_WATCH', note: '该曝光没有服务端完播记录：先完成 /ssp/reward 的 S2S 回调（完播比例达标）' });
    // 证据②：该次曝光确实是激励位且已结算（rw_token.used=1）
    const [[tk]] = await pool.query('SELECT used FROM rw_token WHERE imp_id=?', [impid]).catch(() => [[]]);
    if (!tk || Number(tk.used) !== 1) return res.status(403).json({ error: 'REWARD_NOT_SETTLED', note: '激励令牌未结算：非激励位或尚未完播' });
    const out = await grantCredits(dom, subj, impid, RW_CREDITS_PER_VIEW, '看完激励广告');
    res.json({ ok: true, granted_credits: (out.granted || 0) / 1e6, balance_credits: (out.balance || 0) / 1e6, duplicate: !!out.duplicate });
  } catch (e) { res.status(500).json({ error: e.message }); }
});
// 积分余额
app.get('/api/reward/balance', publisherOrApiKey, async (req, res) => {
  const dom = (req.account && req.account.t === 'publisher') ? req.account.s : String(req.query.publisher || '').trim();
  const subj = String(req.query.subject_hash || '').trim();
  if (!dom || !subj) return res.status(400).json({ error: 'publisher / subject_hash 必填' });
  try {
    const b = await creditBalance(dom, subj);
    const [rows] = await pool.query('SELECT kind,credits_micros,imp_id,note,created_at FROM credit_ledger WHERE domain=? AND subject_hash=? ORDER BY id DESC LIMIT 20', [dom, subj]);
    // 额度分两个口径，不许混：
    //   llm_quota_cny      = 当前积分还能换多少额度（潜力）
    //   quota_available_cny= 已经换好、可以立刻用的额度（余额）
    res.json({ domain: dom, subject_hash: subj, balance_credits: b.balance / 1e6, earned_total: b.earned / 1e6,
      exchanged_total: b.exchanged / 1e6, spent_total: b.spent / 1e6,
      credits_per_cny: CREDITS_PER_CNY, llm_quota_cny: +(b.balance / 1e6 / CREDITS_PER_CNY).toFixed(4),
      quota_available_cny: +((b.exchanged - b.spent) / 1e6 / CREDITS_PER_CNY).toFixed(4), ledger: rows });
  } catch (e) { res.status(500).json({ error: e.message }); }
});
// 积分换大模型使用额度
app.post('/api/reward/exchange', publisherOrApiKey, async (req, res) => {
  const b = req.body || {};
  const dom = (req.account && req.account.t === 'publisher') ? req.account.s : String(b.publisher || '').trim();
  const subj = String(b.subject_hash || b.subject || '').trim().slice(0, 80);
  const want = Math.round(Number(b.credits || 0) * 1e6);   // 要扣的积分（元→micros）
  if (!dom || !subj || want <= 0) return res.status(400).json({ error: 'publisher / subject_hash / credits 必填' });
  try {
    const bal = await creditBalance(dom, subj);
    if (bal.balance < want) return res.status(403).json({ error: 'INSUFFICIENT_CREDITS', balance_credits: bal.balance / 1e6 });
    await pool.query('UPDATE app_credits SET credits_micros=credits_micros-?, exchanged_total=exchanged_total+? WHERE domain=? AND subject_hash=?', [want, want, dom, subj]);
    await pool.query("INSERT INTO credit_ledger (domain,subject_hash,kind,credits_micros,note) VALUES (?,?,'EXCHANGE_LLM',?,?)",
      [dom, subj, -want, '兑换大模型使用额度']);
    const after = await creditBalance(dom, subj);
    res.json({ ok: true, spent_credits: want / 1e6, llm_quota_cny: +(want / 1e6 / CREDITS_PER_CNY).toFixed(4),
      balance_credits: after.balance / 1e6, quota_total_cny: +(after.balance / 1e6 / CREDITS_PER_CNY).toFixed(4) });
  } catch (e) { res.status(500).json({ error: e.message }); }
});
// 用额度（App 真的调用一次 AI 生成就扣一次）
// 这是"变现→额度→继续创作"闭环的最后一环：没有它，积分只能换不能花，闭环是断的。
// 语义上等价于「先按需要兑换，再立即消耗」，一次请求完成，避免前端两次调用中间态。
app.post('/api/reward/spend', publisherOrApiKey, async (req, res) => {
  const b = req.body || {};
  const dom = (req.account && req.account.t === 'publisher') ? req.account.s : String(b.publisher || '').trim();
  const subj = String(b.subject_hash || b.subject || '').trim().slice(0, 80);
  const quotaCny = Number(b.quota_cny || 0);
  const want = Math.round(quotaCny * CREDITS_PER_CNY * 1e6);   // 需要的积分（micros）
  if (!dom || !subj || want <= 0) return res.status(400).json({ error: 'publisher / subject_hash / quota_cny 必填' });
  try {
    const bal = await creditBalance(dom, subj);
    // 两个池子别混：积分池(credits_micros) 与 额度池(exchanged_total - spent_total)。
    // exchange 时积分已经扣过一次了，这里只动额度池，否则同一笔钱被扣两遍。
    const quotaLeft = bal.exchanged - bal.spent;
    if (quotaLeft < want) {
      // 额度池不够：如果积分池还有，就自动兑换差额再用（等价于"先换后花"），仍然一次请求完成
      const gap = want - quotaLeft;
      if (bal.balance < gap) {
        return res.status(403).json({ error: 'INSUFFICIENT_CREDITS', balance_credits: bal.balance / 1e6,
          quota_available_cny: quotaLeft / 1e6 / CREDITS_PER_CNY, need_credits: want / 1e6,
          note: '额度不足：去看一次激励广告得 ' + (RW_CREDITS_PER_VIEW / 1e6) + ' 积分即可继续' });
      }
      await pool.query('UPDATE app_credits SET credits_micros=credits_micros-?, exchanged_total=exchanged_total+? WHERE domain=? AND subject_hash=?',
        [gap, gap, dom, subj]);
    }
    await pool.query('UPDATE app_credits SET spent_total=spent_total+? WHERE domain=? AND subject_hash=?',
      [want, dom, subj]);
    await pool.query("INSERT INTO credit_ledger (domain,subject_hash,kind,credits_micros,note) VALUES (?,?,'SPEND_LLM',?,?)",
      [dom, subj, -want, '消耗大模型额度 ' + quotaCny.toFixed(3) + ' 元']);
    const after = await creditBalance(dom, subj);
    res.json({ ok: true, spent_quota_cny: +quotaCny.toFixed(4), spent_credits: want / 1e6,
      balance_credits: after.balance / 1e6, quota_available_cny: +((after.exchanged - after.spent) / 1e6 / CREDITS_PER_CNY).toFixed(4) });
  } catch (e) { res.status(500).json({ error: e.message }); }
});
// 积分口径（前端展示用）
app.get('/api/reward/config', (_, res) => res.json({
  credits_per_view: RW_CREDITS_PER_VIEW / 1e6, credits_per_cny: CREDITS_PER_CNY,
  note: '看完一次激励广告得积分，积分按比例兑换大模型使用额度；发放以服务端完播记录为准',
}));
// 激励漏斗汇总（媒体侧，2026-10-26）：发放/总数/各类拒绝原因分布 —— 用于排查"看完没拿到奖励"的体验问题
app.get('/api/reward/summary', publisherOrApiKey, async (req, res) => {
  const dom = (req.account && req.account.t === 'publisher') ? req.account.s : String(req.query.publisher || '').trim();
  if (!dom) return res.status(400).json({ error: 'publisher 必填（或由令牌自动推断）' });
  try {
    const [[agg]] = await pool.query(
      "SELECT COUNT(*) total, SUM(status LIKE '%GRANTED%') granted, SUM(status LIKE 'REJECT%' OR status LIKE 'S2S_REJECT%') rejected FROM reward_log WHERE publisher=?", [dom]);
    const [reasons] = await pool.query(
      'SELECT status, COUNT(*) n FROM reward_log WHERE publisher=? GROUP BY status ORDER BY n DESC', [dom]);
    res.json({
      publisher: dom,
      total: Number(agg.total) || 0, granted: Number(agg.granted) || 0, rejected: Number(agg.rejected) || 0,
      by_status: reasons.map(function (r) { return { status: r.status, n: Number(r.n) }; }),
    });
  } catch (e) { res.status(500).json({ error: e.message }); }
});
// ══ 演示控制台 + 演示账号——已拆至 routes_demo.js ══
// 注：演示账号挂载点从原 635 区块移到此位置——pool 在其后才创建，原位置传入会 TDZ；
//     /api/demo/accounts 路径唯一且免鉴权，注册顺序变化无行为影响。
demoMod.mountConsole({ app, pool, security, publisherOrApiKey, s2sSign });
// VAST 视频事件上报：曝光/播放进度/完播由播放器按 XML 中的 tracking URL 回调（行业标准度量）
// ★ POST 兼容（2026-10-26）：SDK 的 beaconAll/sendBeacon 统一发 POST，原生位 impTrackers 也是 POST。
//   原先只注册 GET → 实测 POST /vast/track = 404，曝光与 start/quartile/complete 全部丢失，
//   动态里只看到“播放器调了打点”，库里一条 vast_event 都没有。
app.all('/vast/track', async (req, res) => {
  const qy = req.query || {};
  const impid = String(qy.impid || '');
  const cid = qy.cid ? Number(qy.cid) : null;
  const ev = String(qy.event || 'unknown');
  await pool.query('INSERT INTO vast_event (imp_id,campaign_id,event) VALUES (?,?,?)', [impid, cid, ev]).catch(() => {});
  res.status(204).end();
});

// OMID / 可见性测量上报：由 VAST 中 AdVerifications 的 JavaScriptResource（omsdk/本演示 shim）回传
// 事件：omid_session_start / viewable / not_viewable / omid_not_executed（反作弊加分项）
app.post('/vast/omid', async (req, res) => {
  const { impid, cid, event, viewable, durationMs } = req.body || {};
  await pool.query('INSERT INTO omid_event (imp_id,campaign_id,event,viewable,duration_ms) VALUES (?,?,?,?,?)',
    [String(impid || ''), cid ? Number(cid) : null, String(event || 'unknown'), viewable ? 1 : 0, Number(durationMs) || 0]).catch(() => {});
  res.status(204).end();
});
app.get('/vast/omid', async (req, res) => {
  const qy = req.query || {};
  const impid = String(qy.impid || '');
  const cid = qy.cid ? Number(qy.cid) : null;
  const ev = String(qy.event || 'unknown');
  await pool.query('INSERT INTO omid_event (imp_id,campaign_id,event,viewable,duration_ms) VALUES (?,?,?,?,?)',
    [impid, cid, ev, qy.viewable === '1' ? 1 : 0, Number(qy.durationMs) || 0]).catch(() => {});
  res.status(204).end();
});

// ===== 激励视频完播上报：服务端校验令牌后才发放奖励（前端无法自证完播）=====
app.post('/ssp/reward', async (req, res) => {
  const { impid, cid, publisher, rw, watchedMs, durationMs, device_fp } = req.body || {};
  const pub = String(publisher || 'unknown');
  const fp = String(device_fp || '');
  const remote = req.ip || (req.headers['x-forwarded-for'] || '').split(',')[0].trim() || 'unknown';
  const watched = Number(watchedMs) || 0, dur = Number(durationMs) || 0;
  const audit = (status, ratio) =>
    pool.query('INSERT INTO reward_log (imp_id,campaign_id,publisher,watched_ms,duration_ms,ratio,status,remote,device_fp) VALUES (?,?,?,?,?,?,?,?,?)',
      [String(impid || ''), cid ? Number(cid) : null, pub, watched, dur, Number((ratio || 0).toFixed(3)), status, remote, fp]).catch(() => {});
  const deny = (why, code = 403) => { audit('REJECT_' + why, 0); return res.status(code).json({ ok: false, why, deviceFp: fp }); };

  if (!impid) return deny('MISSING_IMPID', 400);
  // ① 必须对应一次真实曝光（bid_win_log 由竞价成功后落库）
  let winRows = [];
  try { [winRows] = await pool.query('SELECT campaign_id, price_micros FROM bid_win_log WHERE imp_id=?', [String(impid)]); } catch (e) { return deny('DB_ERROR', 500); }
  if (!winRows.length) return deny('NO_IMPRESSION', 400);
  // ② 令牌签名校验（HMAC 绑定 impid+cid+publisher+时间戳）
  const v = rwVerify(rw, impid, cid, pub);
  if (!v.ok) return deny(v.why);
  // ③ 令牌未被兑换过（防重放：同一 impid 只能领一次）
  const [[tk]] = await pool.query('SELECT used, device_fp FROM rw_token WHERE imp_id=?', [String(impid)]).catch(() => [[]]);
  if (tk && Number(tk.used) === 1) return deny('TOKEN_REPLAYED');
  // ③b 设备指纹绑定：令牌签发设备与结算设备不一致 → 跨设备重放直接拒绝
  if (tk && tk.device_fp && fp && String(tk.device_fp) !== fp) return deny('DEVICE_FP_MISMATCH');
  // ③c 设备级风控：单设备窗口内领奖超阈值 → 设备农场嫌疑
  const fpr = fpRisk(fp);
  if (!fpr.ok) return deny(fpr.reason, 429);
  // ④ 完播证据合理性：时长有效 + 观看比例在合法区间
  if (!dur || dur <= 0) return deny('BAD_DURATION', 400);
  const ratio = watched / dur;
  if (ratio < RW_MIN_RATIO) return deny('INCOMPLETE_WATCH', 400);
  if (ratio > RW_MAX_RATIO) return deny('IMPOSSIBLE_WATCH', 400);
  // ⑤ S2S 强校验模式：客户端上报只是「信号」，不计入结算，须等媒体服务端 /s2s/reward 回调
  if (S2S_ENFORCE) {
    audit('CLIENT_CLAIM_AWAITING_S2S', ratio);
    return res.json({ ok: true, granted: false, pending: 'await_s2s', why: 'CLIENT_SIGNAL_ONLY', ratio: Number(ratio.toFixed(3)) });
  }
  // ⑥ 客户端直结模式（H5 演示用；生产应设 S2S_ENFORCE=1）
  await pool.query('UPDATE rw_token SET used=1, used_at=NOW() WHERE imp_id=?', [String(impid)]).catch(() => {});
  let counted = false;
  try {
    const [dupRows] = await pool.query("SELECT 1 FROM conv_log WHERE type='conversion' AND imp_id=?", [String(impid)]);
    if (!dupRows.length) {
      await pool.query("INSERT INTO conv_log (type,campaign_id,publisher,imp_id,amount,event_name) VALUES ('conversion',?,?,?,?,?)", [cid ? Number(cid) : null, pub, String(impid), 0, 'rewarded_complete']);
      bidModel.trainConversion(String(impid)).catch(() => {});
      creativeAb.bump(String(impid), 'conversions').catch(() => {});
      ml.onConversion(String(impid), 0).catch(() => {});   // 数据飞轮：完播转化进塔（amount=0，价值塔按 >0 金额门槛跳过，只教 CVR）
      // 排除受众回填（2026-10-24）：完播=转化，设备进"已转化"集合（与其它转化入账点同一口径）
      try {
        const [[rrow]] = await pool.query('SELECT device_id FROM bid_win_log WHERE imp_id=?', [String(impid)]).catch(() => [[]]);
        const rAdv = await advertiserOfImp(String(impid));
        if (rrow && rrow.device_id && rAdv) retarget.observeConverted(rAdv, rrow.device_id, 'conversion');
      } catch (e) {}
      counted = true;
    }
  
  } catch (e) {}
  audit('GRANTED', ratio);
  return res.json({ ok: true, granted: true, counted, ratio: Number(ratio.toFixed(3)), campaignId: winRows[0].campaign_id, priceMicros: winRows[0].price_micros, deviceFp: fp, deviceFpCount: fpr.count });
});

// 激励视频审计日志：既看发放成功，也看每一次被拒绝的原因（反作弊可追溯）
// 全平台发放流水属运营数据，2026-10-27 补管理员鉴权（此前裸注册可匿名拉取）
app.get('/api/reward/log', security.requireAuth('admin'), async (req, res) => {
  const limit = Math.min(100, Number(req.query.limit) || 20);
  try {
    const [rows] = await pool.query('SELECT imp_id,campaign_id,publisher,watched_ms,duration_ms,ratio,status,created_at FROM reward_log ORDER BY id DESC LIMIT ' + limit);
    const [[agg]] = await pool.query("SELECT SUM(status='GRANTED') AS granted, COUNT(*) AS total FROM reward_log");
    res.json({ rows, agg });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

}
module.exports = { mount };
