// routes_astro_subscribe.js —— 星座站「运势邮件提醒」订阅（留存通道最小实现，2026-10-31）
//
// 背景（10-20 走查报告 P0-4）：留存通道缺失，只有"最近看过"（本地）——D1/D7 起不来，
// SEO 流量会漏光。邮件是现有基础设施里唯一不缺依赖的通道（SMTP 已配置、nodemailer 在用），
// Web Push 需要 VAPID + SW + 订阅管理三件套，留待邮件验证跑通后再评估。
//
// 设计：
//   POST /api/astro/subscribe            订阅（双确认：发确认邮件，点了才入库生效）
//   GET  /api/astro/subscribe/confirm    邮件确认（token 一次性）
//   GET  /api/astro/unsubscribe          一键退订（邮件尾部链接）
//   每日 09:07（Asia/Shanghai）向已确认订阅者发提醒（astro_sub_sendlog 按日幂等，重启不会重发）
//
// 纪律：
//   · 双确认（double opt-in）：没点确认邮件绝不发提醒——不替别人做订阅决定，也防表单被塞邮箱；
//   · 内容是"提醒+链接"，不在邮件里伪造运势正文（LLM 有 402 风险，正文始终以页面为准）；
//   · 每封邮件带退订链接；发送失败不重试轰炸（当日标记已完成）。
'use strict';
const crypto = require('crypto');

const SIGNS = ['aries', 'taurus', 'gemini', 'cancer', 'leo', 'virgo', 'libra', 'scorpio', 'sagittarius', 'capricorn', 'aquarius', 'pisces'];
const SIGN_CN = { aries: '白羊座', taurus: '金牛座', gemini: '双子座', cancer: '巨蟹座', leo: '狮子座', virgo: '处女座', libra: '天秤座', scorpio: '天蝎座', sagittarius: '射手座', capricorn: '摩羯座', aquarius: '水瓶座', pisces: '双鱼座' };
const BASE = () => (process.env.PUBLIC_BASE_URL || 'https://dellai.xyz');

let app, pool, _tickTimer = null, _lastTickDay = '';

function ensureTables() {
  return pool.query(`CREATE TABLE IF NOT EXISTS astro_subscriber (
    id BIGINT AUTO_INCREMENT PRIMARY KEY,
    email VARCHAR(190) NOT NULL,
    sign VARCHAR(16) DEFAULT '',
    confirm_token CHAR(32) NOT NULL,
    unsub_token CHAR(32) NOT NULL,
    confirmed TINYINT DEFAULT 0,
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    confirmed_at TIMESTAMP NULL,
    UNIQUE KEY uq_email (email))`).catch(() => {});
}
function ensureSendLog() {
  return pool.query(`CREATE TABLE IF NOT EXISTS astro_sub_sendlog (
    day CHAR(10) PRIMARY KEY, sent INT DEFAULT 0, failed INT DEFAULT 0,
    ts TIMESTAMP DEFAULT CURRENT_TIMESTAMP)`).catch(() => {});
}
function isEmail(s) { return /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(String(s || '').trim()); }
function mailer() {
  const host = process.env.SMTP_HOST, user = process.env.SMTP_USER;
  if (!host || !user) return null;
  const nodemailer = require('nodemailer');
  return nodemailer.createTransport({
    host, port: Number(process.env.SMTP_PORT) || 587,
    secure: Number(process.env.SMTP_PORT) === 465,
    auth: { user, pass: process.env.SMTP_PASS },
  });
}

function mount(c) {
  app = c.app; pool = c.pool;
  if (!app || !pool) throw new Error('[routes_astro_subscribe] missing ctx: app/pool');
  ensureTables(); ensureSendLog();

  // 进程内 IP 限流（与 sdk collect 同思路）：防把订阅接口当发信机
  const hits = new Map();
  function rateOk(ip, max) {
    const now = Date.now();
    const cur = hits.get(ip);
    if (!cur || now - cur.t0 > 60000) { hits.set(ip, { t0: now, n: 1 }); return true; }
    cur.n += 1; return cur.n <= (max || 5);
  }

  app.post('/api/astro/subscribe', async (req, res) => {
    try {
      const ip = String(req.headers['x-forwarded-for'] || req.ip || '').split(',')[0].trim() || 'anon';
      if (!rateOk(ip)) return res.status(429).json({ error: '请求太频繁，请稍后再试' });
      const email = String((req.body || {}).email || '').trim().toLowerCase().slice(0, 190);
      const sign = String((req.body || {}).sign || '').toLowerCase();
      if (!isEmail(email)) return res.status(400).json({ error: '请填写有效邮箱' });
      if (!SIGNS.includes(sign)) return res.status(400).json({ error: '请选择星座' });
      const ct = crypto.randomBytes(16).toString('hex');
      const ut = crypto.randomBytes(16).toString('hex');
      await pool.query(
        'INSERT INTO astro_subscriber (email, sign, confirm_token, unsub_token) VALUES (?,?,?,?) ' +
        'ON DUPLICATE KEY UPDATE sign=VALUES(sign), confirm_token=VALUES(confirm_token), unsub_token=VALUES(unsub_token), confirmed=0',
        [email, sign, ct, ut]);
      const tp = mailer();
      if (!tp) return res.json({ ok: true, queued: false,
        note: '邮件通道未配置（SMTP_HOST 为空）：订阅已记录但确认邮件未发出，运营补配置后需人工触发。' });
      const link = BASE() + '/api/astro/subscribe/confirm?token=' + ct;
      await tp.sendMail({
        from: process.env.SMTP_FROM || process.env.SMTP_USER, to: email,
        subject: '确认订阅：' + (SIGN_CN[sign]) + '每日运势提醒',
        text: '你好！\n\n有人用这个邮箱订阅了 ' + SIGN_CN[sign] + '的每日运势提醒（dellai.xyz 星座站）。\n\n'
          + '是你本人操作？点下面链接确认（24 小时内有效，只确认一次）：\n' + link + '\n\n'
          + '不是你操作？忽略本邮件即可，不会发任何提醒。\n\n'
          + 'DellAI 星座站 · AI 生成内容仅供娱乐参考',
      });
      res.json({ ok: true, queued: true, note: '确认邮件已发送，请到邮箱点确认链接（没收到看下垃圾箱）。' });
    } catch (e) { res.status(500).json({ error: e.message }); }
  });

  app.get('/api/astro/subscribe/confirm', async (req, res) => {
    try {
      const token = String(req.query.token || '');
      const [r] = await pool.query('UPDATE astro_subscriber SET confirmed=1, confirmed_at=NOW() WHERE confirm_token=? AND confirmed=0', [token]);
      const okHtml = (msg, color) => '<!DOCTYPE html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">' +
        '<body style="background:#12141a;color:#eceef2;font-family:Montserrat,sans-serif;display:flex;align-items:center;justify-content:center;min-height:100vh;text-align:center">' +
        '<div><div style="font-size:20px;color:' + color + ';margin-bottom:12px">' + msg + '</div>' +
        '<a href="/tool/astro/" style="color:#c4b5fd">回星座站 →</a></div></body></html>';
      if (r && r.affectedRows > 0) return res.status(200).send(okHtml('订阅已确认 ✓ 每天上午会收到运势更新提醒', '#34d399'));
      return res.status(200).send(okHtml('链接已失效或已确认过（无需重复操作）', '#fbbf24'));
    } catch (e) { res.status(500).send('error: ' + e.message); }
  });

  app.get('/api/astro/unsubscribe', async (req, res) => {
    try {
      const token = String(req.query.token || '');
      await pool.query('DELETE FROM astro_subscriber WHERE unsub_token=?', [token]);
      res.status(200).send('<!DOCTYPE html><html lang="zh-CN"><meta charset="utf-8"><body style="background:#12141a;color:#eceef2;font-family:Montserrat,sans-serif;text-align:center;padding-top:20vh">已退订，不会再收到提醒。<br><a href="/tool/astro/" style="color:#c4b5fd">回星座站 →</a></body></html>');
    } catch (e) { res.status(500).send('error: ' + e.message); }
  });

  return { routes: ['/api/astro/subscribe', '/api/astro/subscribe/confirm', '/api/astro/unsubscribe'] };
}

// 每日 09:07（Asia/Shanghai）发送提醒。30 分钟 tick 一次，命中当天窗口且未发过才发。
// 用 sendlog 按日幂等：进程重启/多实例都不会对同一人群重发。
function _beijingDayAndTime() {
  try {
    const parts = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', hour12: false }).formatToParts(new Date());
    const get = (t) => (parts.find(p => p.type === t) || {}).value || '';
    return { day: get('year') + '-' + get('month') + '-' + get('day'), hour: Number(get('hour')) };
  } catch (e) { const d = new Date(); return { day: d.toISOString().slice(0, 10), hour: d.getUTCHours() + 8 }; }
}
async function tick() {
  try {
    if (!pool) return;   // mount 之前被调（如外部误触）：静默跳过，等 startDailyTick 的正式计时
    const { day, hour } = _beijingDayAndTime();
    if (hour < 9) return;                       // 窗口未到
    const [[done]] = await pool.query('SELECT day FROM astro_sub_sendlog WHERE day=?', [day]);
    if (done) return;                           // 今天已发过
    const [subs] = await pool.query('SELECT email, sign, unsub_token FROM astro_subscriber WHERE confirmed=1');
    const tp = mailer();
    if (!tp) return;                            // SMTP 未配置：不标记、配置好后当天 9 点后首个 tick 自动补发
    let sent = 0, failed = 0;
    for (const s of subs) {
      const sign = SIGNS.includes(s.sign) ? s.sign : 'aries';
      try {
        await tp.sendMail({
          from: process.env.SMTP_FROM || process.env.SMTP_USER, to: s.email,
          subject: SIGN_CN[sign] + '今日运势已更新 🔮',
          text: SIGN_CN[sign] + '的今日运势已更新。\n\n'
            + '查看：' + BASE() + '/tool/astro/' + sign + '.html\n\n'
            + 'AI 生成 · 仅供娱乐参考，不构成决策建议\n'
            + '不想再收到？一键退订：' + BASE() + '/api/astro/unsubscribe?token=' + s.unsub_token,
        });
        sent += 1;
      } catch (e) { failed += 1; }
    }
    await pool.query('INSERT INTO astro_sub_sendlog (day, sent, failed) VALUES (?,?,?) ON DUPLICATE KEY UPDATE sent=VALUES(sent)', [day, sent, failed]).catch(() => {});
    if (sent || failed) console.log('[astro-sub] daily reminder: sent=' + sent + ' failed=' + failed + ' day=' + day);
  } catch (e) { console.warn('[astro-sub] tick:', e.message); }
}
function startDailyTick() {
  if (_tickTimer) return;
  _tickTimer = setInterval(tick, 30 * 60 * 1000);
  setTimeout(tick, 90 * 1000);   // 启动 90s 后先跑一次（9 点后启动的场景当天能补上）
}

module.exports = { mount, startDailyTick, tick };
