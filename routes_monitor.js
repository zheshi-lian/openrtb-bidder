/**
 * routes_monitor.js —— R2 注册制持续监控（订阅制）
 * ---------------------------------------------------------------
 * 挂载（server.js，一行）：
 *   require('./routes_monitor')({ app, pool, security, resolveAdvScope });
 *
 * 产品口径（与产品阶梯一致，不虚报）：
 *   free 档：绑定 1 个自有域名，每 30 天自动复检一次，控制台看 diff 报告；
 *   pro  档：¥99/月（从 adv_balance 扣费），3 个自有域名 + 最多 2 个竞品域名，每 7 天复检，
 *            每次 diff 报告可发邮件（配置了 SMTP 才发；发不了不阻塞，报告永远在控制台可看）。
 *
 * 纪律：
 *   - 体检结果统一落 landing_check（source=monitor，与 R1 同一时间序列），不另建平行表；
 *   - 订阅不做自动扣费：到期即回落 free 档，续费 = 手动再点一次（诚实，不偷偷扣钱）；
 *   - 扣费走 adv_balance SELECT FOR UPDATE 同款事务纪律，余额不足直接拒绝；
 *   - 巡检节拍由 server.js 的 30 分钟 tick 驱动，本模块只判断 stale 与档位间隔。
 */
'use strict';
const landingHealth = require('./landing_health');

const { canSendRealMail } = require('./mail_guard');
const PRO_PRICE_YUAN = 99;
const PRO_PRICE_MICROS = PRO_PRICE_YUAN * 1e6;
const PLAN = {
  free: { own: 1, comp: 0, intervalDays: 30 },
  pro:  { own: 3, comp: 2, intervalDays: 7 },
};

async function ensureTables(pool) {
  await pool.query(`CREATE TABLE IF NOT EXISTS monitor_domains (
    id BIGINT AUTO_INCREMENT PRIMARY KEY,
    advertiser VARCHAR(128) NOT NULL,
    domain VARCHAR(255) NOT NULL,
    role VARCHAR(16) DEFAULT 'own',
    report_email VARCHAR(128) DEFAULT '',
    status VARCHAR(16) DEFAULT 'active',
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    UNIQUE KEY uk_adv_domain (advertiser, domain),
    INDEX idx_adv (advertiser)
  )`).catch(e => { if (!/already exists/i.test(e.message)) throw e; });
  await pool.query(`CREATE TABLE IF NOT EXISTS monitor_subscriptions (
    id BIGINT AUTO_INCREMENT PRIMARY KEY,
    advertiser VARCHAR(128) NOT NULL,
    plan VARCHAR(16) DEFAULT 'pro',
    price_micros BIGINT DEFAULT 0,
    starts_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    expires_at DATETIME NULL,
    status VARCHAR(16) DEFAULT 'active',
    note VARCHAR(255) DEFAULT '',
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    INDEX idx_adv (advertiser, expires_at)
  )`).catch(e => { if (!/already exists/i.test(e.message)) throw e; });
  await pool.query("ALTER TABLE monitor_subscriptions ADD COLUMN reminded_at DATETIME NULL").catch(() => {});
}

function hostOf(v) {
  let s = String(v || '').trim().toLowerCase();
  s = s.replace(/^https?:\/\//, '').replace(/^www\./, '').split(/[/?#]/)[0];
  return /^[a-z0-9.-]+\.[a-z]{2,}$/.test(s) ? s : '';
}
function validEmail(v) { return /^[^\s@]+@[^\s@]+\.[a-z]{2,}$/i.test(String(v || '').trim()); }

async function activePlan(pool, adv) {
  const [[row]] = await pool.query(
    "SELECT id, expires_at FROM monitor_subscriptions WHERE advertiser=? AND status='active' AND expires_at > NOW() ORDER BY id DESC LIMIT 1", [adv]).catch(() => [[null]]);
  return row ? { plan: 'pro', expires_at: row.expires_at } : { plan: 'free', expires_at: null };
}

/** 监控巡检一轮：按档位间隔补检绑定域名（own+competitor），出 diff，能发邮件就发 */
async function monitorTick(pool, runCheck, opts) {
  const o = opts || {};
  try {
    await ensureTables(pool);
    // Pro 到期前 7 天提醒（reminded_at 去重：每天最多一次），推给交付团队——续约是收入动作
    if (typeof o.notify === 'function') {
      const [exp] = await pool.query(
        "SELECT advertiser, expires_at FROM monitor_subscriptions WHERE status='active' AND expires_at IS NOT NULL " +
        "AND expires_at > NOW() AND expires_at <= NOW() + INTERVAL 7 DAY AND (reminded_at IS NULL OR reminded_at < NOW() - INTERVAL 20 HOUR)").catch(() => [[]]);
      for (const r of (exp || [])) {
        try {
          o.notify({ level: 'warn', kind: 'monitor_expiry',
            msg: 'Pro 订阅 7 天内到期：' + r.advertiser + '（' + new Date(r.expires_at).toLocaleDateString() + '）——续约跟进，证据用服务台 before/after 曲线' });
          await pool.query('UPDATE monitor_subscriptions SET reminded_at=NOW() WHERE advertiser=? AND expires_at=?', [r.advertiser, r.expires_at]);
        } catch (e) { /* 提醒失败不影响巡检 */ }
      }
    }
    const [doms] = await pool.query(
      "SELECT advertiser, domain, role, report_email FROM monitor_domains WHERE status='active'").catch(() => [[]]);
    if (!doms || !doms.length) return { ok: true, checked: 0 };
    // 按 advertiser 聚合（竞品域名跟随其主人的档位）
    const byAdv = {};
    for (const d of doms) (byAdv[d.advertiser] = byAdv[d.advertiser] || []).push(d);
    let checked = 0, mailed = 0;
    for (const adv of Object.keys(byAdv)) {
      const plan = (await activePlan(pool, adv)).plan;
      const intervalMs = PLAN[plan].intervalDays * 86400 * 1000;
      for (const d of byAdv[adv]) {
        const url = 'https://' + d.domain;
        const latest = await landingHealth.latestOf(pool, url).catch(() => null);
        if (latest && (Date.now() - new Date(latest.checked_at).getTime()) < intervalMs) continue;
        let res;
        try { res = await runCheck(url); } catch (e) { continue; }
        if (!res || typeof res.finalScore !== 'number') continue;
        await landingHealth.recordCheck(pool, { url, score: res.finalScore, findings: res, source: 'monitor', advertiser: adv });
        checked++;
        // diff 报告（最近两次对比）；邮箱可用且配置了 SMTP 才发
        const [hist] = await pool.query(
          'SELECT score, findings, checked_at FROM landing_check WHERE url_hash=? ORDER BY id DESC LIMIT 2',
          [landingHealth.hashOf(url)]).catch(() => [[]]);
        const cur = hist && hist[0], prev = hist && hist[1];
        const diff = (cur && prev) ? Number(cur.score) - Number(prev.score) : null;
        if (d.report_email && canSendRealMail(d.report_email)) {
          try {
            const nodemailer = require('nodemailer');
            const transporter = nodemailer.createTransport({
              host: process.env.SMTP_HOST,
              port: Number(process.env.SMTP_PORT) || 587,
              secure: Number(process.env.SMTP_PORT) === 465,
              auth: { user: process.env.SMTP_USER, pass: process.env.SMTP_PASS },
            });
            const lines = await buildGrowthBrief(pool, d.domain, plan, res, diff);
            await transporter.sendMail({
              from: process.env.SMTP_FROM || 'no-reply@applink.demo',
              to: d.report_email,
              subject: '【AppLink 增长简报】' + d.domain + ' · 健康分 ' + res.finalScore + (diff != null ? ('（' + (diff >= 0 ? '+' : '') + diff + '）') : ''),
              text: lines.join('\n'),
            });
            mailed++;
          } catch (e) { /* 邮件失败不阻塞巡检 */ }
        }
      }
    }
    return { ok: true, checked, mailed };
  } catch (e) { return { ok: false, error: e.message, checked: 0 }; }
}

/* 增长简报（2026-11-02）：客户买的是获客与增长，健康分只是过程指标。
 * 简报按客户货币排序：① AI 推荐感知（提及度时序）② AI 引荐流量（可计量域名才显示，0 也是基线要如实报）
 * ③ 健康分与整改（支撑动作放最后）。口径纪律：提及度=LLM 模拟答案引擎的代理指标，如实标注；
 * 无数据就写"尚未积累"，不编数。 */
// 2026-11-12：词表收敛到 ai_ref_sources.js（SSOT），与埋点落库端同源。
// 旧词表只有 8 个英文关键词，漏掉豆包/Kimi/通义等中文 AI 与 share 链接的 utm 形态。
const AI_REF_RE = require('./ai_ref_sources').SQL_REGEXP;
async function buildGrowthBrief(pool, domain, plan, res, diff) {
  const lines = [];
  // ① AI 推荐感知
  try {
    const [vis] = await pool.query(
      "SELECT mentioned, cited_domains, prompt, ran_at, COALESCE(context_source,'knowledge_only') context_source FROM ai_visibility_log WHERE target_domain=? ORDER BY ran_at DESC LIMIT 50", [domain]).catch(() => [[]]);
    const rows = vis || [];
    if (rows.length) {
      const mentioned = rows.filter(r => r.mentioned).length;
      lines.push('━━ ① AI 推荐感知（' + domain + ' · LLM 提及度 · 模拟答案引擎口径）━━');
      // 2026-12-02：分口径展示——注入 llms.txt 与纯知识不再混算成一个百分比。
      const injected = rows.filter(r => r.context_source === 'llms_injected');
      const knowledge = rows.filter(r => r.context_source !== 'llms_injected');
      const rate = a => a.length ? Math.round(a.filter(r => r.mentioned).length / a.length * 100) : null;
      if (injected.length && knowledge.length) {
        lines.push('近期 ' + rows.length + ' 个推荐类问题（按口径拆开，勿相加）：');
        lines.push('  · 注入官方 llms.txt：' + injected.length + ' 题，提及 ' + injected.filter(r => r.mentioned).length + ' 次（' + rate(injected) + '%）—— 自述喂养口径，非真实引擎引用');
        lines.push('  · 纯知识口径：' + knowledge.length + ' 题，提及 ' + knowledge.filter(r => r.mentioned).length + ' 次（' + rate(knowledge) + '%）—— 可跨域横比');
      } else if (injected.length) {
        lines.push('近期 ' + rows.length + ' 个推荐类问题，' + domain + ' 被提及 ' + mentioned + ' 次（' + rate(injected) + '%）');
        lines.push('口径备注：全部为「注入官方 llms.txt」口径，属自述喂养结果，非真实引擎引用率；纯知识口径暂无样本，不能据此横比。');
      } else {
        lines.push('近期 ' + rows.length + ' 个推荐类问题，' + domain + ' 被提及 ' + mentioned + ' 次（' + rate(knowledge) + '%）');
        lines.push('口径备注：全部为「纯知识」口径，可跨域横比。');
      }
      const withCited = rows.find(r => r.cited_domains);
      if (withCited && !mentioned) {
        let cited = [];
        try { cited = JSON.parse(withCited.cited_domains).slice(0, 4); } catch (e) {}
        if (cited.length) lines.push('本轮被引用的域名：' + cited.join('、') + '。0 提及的技术根因是页面缺少可被直接引用的段落式正文与答案型结构化数据，不是「引用位被抢完」；整改动作见 ③。');
      }
    } else {
      lines.push('━━ ① AI 推荐感知（' + domain + '）━━');
      // 2026-11-19：正文必须点名域名——监控含竞品域，收件人曾多次把竞品简报误读成"自己的数据是空的"
      if (domain === 'dellai.xyz') {
        lines.push('提及度时序尚未积累到本域名（月频采样中），下期简报开始呈现。');
      } else {
        lines.push('竞品域暂无提及度采样记录（已纳入采样，30 天周期分批补跑），下期简报开始呈现。');
      }
    }
  } catch (e) { lines.push('（提及度数据暂不可用）'); }
  lines.push('');
  // ② AI 引荐流量：只对有平台埋点的域名可计量（当前=自有站群）
  lines.push('━━ ② AI 引荐流量（' + domain + ' · 近 30 天）━━');
  try {
    if (domain === 'dellai.xyz') {
      // 2026-12-03 口径收紧：raw → human → conservative 三层。
      // 此前只报一个 n，把机器人与手工自测会话算进「AI 引荐」，真实自然量被高估。
      const aiCond = '(ref REGEXP ? OR utm_source REGEXP ?)';
      const [tr] = await pool.query(
        "SELECT " +
        "COUNT(DISTINCT CASE WHEN " + aiCond + " THEN sid END) raw_n, " +
        "COUNT(DISTINCT CASE WHEN " + aiCond + " AND traffic_class='human' THEN sid END) human_n, " +
        "COUNT(DISTINCT CASE WHEN " + aiCond + " AND traffic_class='human' " +
        "  AND utm_campaign NOT REGEXP 'verify|test|demo|selfcheck' THEN sid END) conservative_n, " +
        "COUNT(DISTINCT CASE WHEN utm_source='brand_search' THEN sid END) brand_n, " +
        "COUNT(DISTINCT sid) total, " +
        "COUNT(DISTINCT CASE WHEN (ref IS NULL OR ref='') AND (utm_source IS NULL OR utm_source='') THEN sid END) opaque " +
        "FROM app_event WHERE created_at >= NOW() - INTERVAL 30 DAY",
        [AI_REF_RE, AI_REF_RE, AI_REF_RE, AI_REF_RE, AI_REF_RE, AI_REF_RE]).catch(() => [[null]]);
      const r = tr && tr[0] ? tr[0] : null;
      if (!r || r.raw_n == null) {
        lines.push('流量数据暂不可用。');
      } else {
        const raw = Number(r.raw_n), human = Number(r.human_n), conservative = Number(r.conservative_n);
        lines.push('来自 AI 助手的引荐会话（按 sid 去重，三层口径，勿只报第一层）：');
        lines.push('  · 原始命中：' + raw + ' 个（含机器人与自测）');
        lines.push('  · 去机器人 UA：' + human + ' 个');
        lines.push('  · 再剔除显式自测（utm_campaign 含 verify/test/demo）：' + conservative + ' 个 ← 保守口径');
        // 集中度告警：单一 sid 长期驻留会制造「有量」的假象，必须点出来。
        const [conc] = await pool.query(
          "SELECT sid, COUNT(*) events, COUNT(DISTINCT day) days FROM app_event " +
          "WHERE created_at >= NOW() - INTERVAL 30 DAY AND " + aiCond + " " +
          "GROUP BY sid ORDER BY events DESC LIMIT 1", [AI_REF_RE, AI_REF_RE]).catch(() => [[]]);
        const top = conc && conc[0] ? conc[0] : null;
        if (top && Number(top.events) > 10) {
          lines.push('  · 集中度告警：单个 sid 贡献 ' + Number(top.events) + ' 条事件、跨 ' + Number(top.days) +
            ' 天，疑似固定测试设备/长期驻留会话；真实自然量无法从当前埋点单独分离。');
        }
        lines.push('品牌词搜索进入：' + Number(r.brand_n || 0) + ' 个会话（知乎等不放外链的平台只能走这一路；搜索引擎裁剪 query 时会漏计，0 不等于没量）。');
        lines.push('来源不明（referrer 与 utm 均为空）：' + Number(r.opaque || 0) + ' 个 —— 无法排除 AI 助手 App 内打开，不计入「非 AI」。');
        lines.push('对外口径：' + conservative + ' 个/30 天且含疑似自测，不得称「AI 渠道已带来可规模化自然量」；验活跑 node scripts/verify_ai_ref.js（自清理）。');
        if (conservative === 0) lines.push('检测器尚未验活：0 不能当作「AI 渠道没量」的结论，先跑验活脚本确认能计到 1 个会话。');
      }
    } else {
      lines.push('竞品域不接入本平台埋点（埋点仅覆盖自有站群），AI 引荐流量对竞品不可计量——竞品对比看 ① 提及度与 ③ 落地页健康。');
    }
  } catch (e) { lines.push('（流量数据暂不可用）'); }
  lines.push('');
  // ③ 健康分与整改（过程指标放最后）
  lines.push('━━ ③ 落地页健康（' + domain + '）━━');
  lines.push('健康分：' + res.finalScore + '/100' + (diff != null ? ('（较上次 ' + (diff >= 0 ? '+' : '') + diff + '）') : '（首次检查）') + ' · ' + (plan === 'pro' ? 'Pro 周检' : '免费月检'));
  lines.push('本次建议：');
  lines.push(...(res.suggestions || []).slice(0, 4).map(s => '· ' + s));
  if (res.portalProbeNote) lines.push('· ' + res.portalProbeNote);
  lines.push('');
  lines.push('整改后重跑验收：https://dellai.xyz/tool/seo-check.html');
  lines.push('完整趋势与整改清单：https://dellai.xyz/growth-geo.html');
  lines.push('行业基线报告（月更）：https://dellai.xyz/insights/landing-health-2026-11.html');
  // 如实标注：page_quality 因子已接通计算，但生产配置 ECPM_PRIME_RANK=0 是影子模式（只算不选），
  // 尚不改变真实竞价赢家与获客成本。此前「整改直接反映在获客成本上」是未兑现的承诺。
  lines.push('（健康分已接入 eCPM′ 的 page_quality 因子计算；当前生产为影子模式，只算不选，暂不改变真实竞价结果或获客成本）');
  return lines;
}

module.exports = function register(ctx) {
  const { app, pool, security, resolveAdvScope } = ctx || {};
  if (!app || !pool || !security) throw new Error('[routes_monitor] missing ctx: app/pool/security');
  const seoCheckMod = require('./routes_seo_check');
  const ADV = security.requireAuth('admin', 'advertiser');

  // ── 监控总览：订阅状态 + 绑定域名（最新分/档位间隔/下次检查预估）──────
  app.get('/api/advertiser/monitor', ADV, async (req, res) => {
    try {
      await ensureTables(pool);
      const adv = await resolveAdvScope(req);
      if (!adv) return res.status(400).json({ ok: false, error: '当前账户没有广告主计划' });
      const sub = await activePlan(pool, adv);
      const [doms] = await pool.query(
        'SELECT domain, role, report_email, created_at FROM monitor_domains WHERE advertiser=? AND status=\'active\' ORDER BY role, id', [adv]).catch(() => [[]]);
      const list = [];
      for (const d of (doms || [])) {
        const url = 'https://' + d.domain;
        const latest = await landingHealth.latestOf(pool, url).catch(() => null);
        const intervalDays = PLAN[sub.plan].intervalDays;
        list.push({
          domain: d.domain, role: d.role, report_email: d.report_email,
          score: latest ? Number(latest.score) : null,
          checked_at: latest ? latest.checked_at : null,
          next_check_due: latest ? new Date(new Date(latest.checked_at).getTime() + intervalDays * 86400 * 1000) : null,
        });
      }
      res.json({
        ok: true, advertiser: adv, plan: sub.plan, expires_at: sub.expires_at,
        limits: PLAN[sub.plan], price_yuan: PRO_PRICE_YUAN, domains: list,
        note: '免费档：1 个自有域名 · 30 天一检；Pro ¥' + PRO_PRICE_YUAN + '/月：3 个自有域名 + 2 个竞品 · 7 天一检 + 邮件报告。到期自动回落免费档，续费手动。',
      });
    } catch (e) { res.status(500).json({ ok: false, error: e.message }); }
  });

  // ── 绑定域名（own=自有 / competitor=竞品；限额随档位）────────────────
  app.post('/api/advertiser/monitor/bind', ADV, async (req, res) => {
    try {
      await ensureTables(pool);
      const adv = await resolveAdvScope(req);
      if (!adv) return res.status(400).json({ ok: false, error: '当前账户没有广告主计划' });
      const b = req.body || {};
      const domain = hostOf(b.domain);
      if (!domain) return res.status(400).json({ ok: false, error: '请填有效域名（如 example.com）' });
      const role = b.role === 'competitor' ? 'competitor' : 'own';
      const email = String(b.report_email || '').trim();
      if (email && !validEmail(email)) return res.status(400).json({ ok: false, error: '报告邮箱格式不对' });
      let reportEmail = email;
      if (!reportEmail) {
        const [[pf]] = await pool.query('SELECT alert_email FROM advertiser_profile WHERE advertiser=?', [adv]).catch(() => [[null]]);
        reportEmail = (pf && pf.alert_email) || '';
      }
      const sub = await activePlan(pool, adv);
      const lim = PLAN[sub.plan];
      const [rows] = await pool.query('SELECT role, COUNT(*) n FROM monitor_domains WHERE advertiser=? AND status=\'active\' GROUP BY role', [adv]).catch(() => [[]]);
      const byRole = {}; for (const r of (rows || [])) byRole[r.role] = Number(r.n) || 0;
      if ((byRole[role] || 0) >= lim[role === 'own' ? 'own' : 'comp']) {
        return res.status(400).json({ ok: false,
          error: (sub.plan === 'free' ? '免费档限 1 个自有域名。升级 Pro（¥' + PRO_PRICE_YUAN + '/月）可绑 3 个自有 + 2 个竞品。' : 'Pro 档' + (role === 'own' ? '自有域名' : '竞品域名') + '上限 ' + lim[role === 'own' ? 'own' : 'comp'] + ' 个已满。') });
      }
      await pool.query(
        `INSERT INTO monitor_domains (advertiser,domain,role,report_email) VALUES (?,?,?,?)
         ON DUPLICATE KEY UPDATE status='active', role=VALUES(role), report_email=VALUES(report_email)`,
        [adv, domain, role, reportEmail]);
      // 绑定即首检（fire-and-forget）：意愿最高的时刻立刻拿到基线分，不等巡检 tick
      (async () => {
        try {
          // 2026-11-20 走查 P1-2：与巡检/手动体检同一自有域名映射（客户/竞品域名不在清单，零影响）
          const data = await seoCheckMod.runSeoCheck('https://' + domain, seoCheckMod.selfSiteOverride());
          await landingHealth.recordCheck(pool, { url: 'https://' + domain, score: data.finalScore, findings: data, source: 'monitor', advertiser: adv });
        } catch (e) { /* 首检失败留给巡检补 */ }
      })();
      res.json({ ok: true, domain, role, report_email: reportEmail, plan: sub.plan,
        note: '已绑定，正在立即首检（约 10 秒后刷新可见基线分），之后按档位间隔自动复检。' });
    } catch (e) { res.status(500).json({ ok: false, error: e.message }); }
  });

  // ── 解绑 ────────────────────────────────────────────────────────────
  app.post('/api/advertiser/monitor/unbind', ADV, async (req, res) => {
    try {
      const adv = await resolveAdvScope(req);
      if (!adv) return res.status(400).json({ ok: false, error: '当前账户没有广告主计划' });
      const domain = hostOf((req.body || {}).domain);
      if (!domain) return res.status(400).json({ ok: false, error: 'domain 必填' });
      await pool.query("UPDATE monitor_domains SET status='inactive' WHERE advertiser=? AND domain=?", [adv, domain]);
      res.json({ ok: true, domain });
    } catch (e) { res.status(500).json({ ok: false, error: e.message }); }
  });

  // ── 订阅 Pro：¥99/月，从 adv_balance 扣费（不做自动续费扣款）──────────
  app.post('/api/advertiser/monitor/subscribe', ADV, async (req, res) => {
    const conn = await pool.getConnection();
    try {
      await ensureTables(pool);
      const adv = await resolveAdvScope(req);
      if (!adv) { conn.release(); return res.status(400).json({ ok: false, error: '当前账户没有广告主计划' }); }
      await conn.beginTransaction();
      const [[bal]] = await conn.query('SELECT balance_micros FROM adv_balance WHERE advertiser=? FOR UPDATE', [adv]);
      const cur = bal ? Number(bal.balance_micros) : 0;
      if (cur < PRO_PRICE_MICROS) {
        await conn.commit();
        conn.release();
        return res.status(400).json({ ok: false, error: '余额不足（需 ¥' + PRO_PRICE_YUAN + '，当前 ¥' + (cur / 1e6).toFixed(2) + '）。先到「财务」充值。', need_recharge: true });
      }
      await conn.query('UPDATE adv_balance SET balance_micros=balance_micros-? WHERE advertiser=?', [PRO_PRICE_MICROS, adv]);
      const expires = new Date(Date.now() + 30 * 86400 * 1000);
      // 已有未到期 Pro → 续费顺延 30 天，否则新开 30 天
      const [[cur2]] = await conn.query("SELECT id, expires_at FROM monitor_subscriptions WHERE advertiser=? AND status='active' AND expires_at > NOW() ORDER BY id DESC LIMIT 1", [adv]);
      let finalExpiry = expires;
      if (cur2 && cur2.expires_at) {
        finalExpiry = new Date(new Date(cur2.expires_at).getTime() + 30 * 86400 * 1000);
        await conn.query('UPDATE monitor_subscriptions SET expires_at=? WHERE id=?', [finalExpiry, cur2.id]);
      } else {
        await conn.query("INSERT INTO monitor_subscriptions (advertiser,plan,price_micros,expires_at,note) VALUES (?,'pro',?,?,?)",
          [adv, PRO_PRICE_MICROS, finalExpiry, '落地页健康 Pro：周检+竞品对照+邮件报告']);
      }
      await conn.commit();
      conn.release();
      res.json({ ok: true, plan: 'pro', expires_at: finalExpiry, charged_yuan: PRO_PRICE_YUAN,
        note: '已开通/顺延 30 天。未做自动续费扣款——到期前我们会提醒，续费需手动确认。' });
    } catch (e) {
      await conn.rollback().catch(() => {});
      conn.release();
      res.status(500).json({ ok: false, error: e.message });
    }
  });

  // ── diff 报告：某域名最近两次体检对比 ─────────────────────────────────
  app.get('/api/advertiser/monitor/report', ADV, async (req, res) => {
    try {
      const adv = await resolveAdvScope(req);
      if (!adv) return res.status(400).json({ ok: false, error: '当前账户没有广告主计划' });
      const domain = hostOf(req.query.domain);
      if (!domain) return res.status(400).json({ ok: false, error: 'domain 必填' });
      const [[owned]] = await pool.query('SELECT id FROM monitor_domains WHERE advertiser=? AND domain=? AND status=\'active\'', [adv, domain]).catch(() => [[null]]);
      if (!owned) return res.status(403).json({ ok: false, error: '该域名未绑定到当前账户' });
      const [hist] = await pool.query(
        'SELECT score, findings, source, checked_at FROM landing_check WHERE url_hash=? ORDER BY id DESC LIMIT 2',
        [landingHealth.hashOf('https://' + domain)]).catch(() => [[]]);
      const cur = hist && hist[0] || null, prev = hist && hist[1] || null;
      const parse = (r) => { try { return JSON.parse(r.findings || '{}'); } catch (e) { return {}; } };
      const curF = cur ? parse(cur) : {}, prevF = prev ? parse(prev) : {};
      const curSug = curF.suggestions || [], prevSug = prevF.suggestions || [];
      res.json({
        ok: true, domain,
        latest: cur ? { score: Number(cur.score), checked_at: cur.checked_at, source: cur.source } : null,
        previous: prev ? { score: Number(prev.score), checked_at: prev.checked_at } : null,
        diff: (cur && prev) ? Number(cur.score) - Number(prev.score) : null,
        new_issues: curSug.filter(s => prevSug.indexOf(s) < 0).slice(0, 8),
        resolved_issues: prevSug.filter(s => curSug.indexOf(s) < 0).slice(0, 8),
        remaining_issues: curSug.slice(0, 8),
      });
    } catch (e) { res.status(500).json({ ok: false, error: e.message }); }
  });

};

// 导出放模块层（勿放 register 内）：server.js 巡检 IIFE 在 mount 之前就 require 本模块，
// 属性必须加载即可用，不依赖 register 何时被调。
module.exports.monitorTick = monitorTick;
module.exports.activePlan = activePlan;
module.exports.PLAN = PLAN;
module.exports.ensureTables = ensureTables;
module.exports.buildGrowthBrief = buildGrowthBrief;
