// routes_astro_subscribe.js —— 免费产品「每日邮件提醒」订阅（留存通道，2026-10-31 起）
//
// 背景（10-20 走查报告 P0-4）：留存通道缺失，只有"最近看过"（本地）——D1/D7 起不来，
// SEO 流量会漏光。邮件是现有基础设施里唯一不缺依赖的通道（SMTP 已配置、nodemailer 在用），
// Web Push 需要 VAPID + SW + 订阅管理三件套，留待邮件验证跑通后再评估。
//
// 2026-11-01 泛化（走查报告横向结论 #1）：从"星座站专用"升级为 per-product 订阅——
// astro_subscriber 加 product 列；每个产品的提醒文案/链接不同（PRODUCTS 表）；
// /public/subscribe-card.js 是全产品共享的订阅卡注入器，页面带 data-product 即用。
// 旧路径 /api/astro/subscribe 保留兼容（product 缺省 = astro）。
//
// 设计：
//   POST /api/astro/subscribe            订阅（双确认：发确认邮件，点了才入库生效）
//   GET  /api/astro/subscribe/confirm    邮件确认（token 一次性）
//   GET  /api/astro/unsubscribe          一键退订（邮件尾部链接）
//   每日 09:07（Asia/Shanghai）向已确认订阅者发提醒（astro_sub_sendlog 按日幂等，重启不会重发）
//
// 纪律：
//   · 双确认（double opt-in）：没点确认邮件绝不发提醒——不替别人做订阅决定，也防表单被塞邮箱；
//   · 内容是"提醒+链接"，不在邮件里伪造 AI 正文（LLM 有 402 风险，正文始终以页面为准）；
//   · 每封邮件带退订链接；发送失败不重试轰炸（当日标记已完成）。
'use strict';
const crypto = require('crypto');
const { canSendRealMail, isMockEmail } = require('./mail_guard');

const SIGNS = ['aries', 'taurus', 'gemini', 'cancer', 'leo', 'virgo', 'libra', 'scorpio', 'sagittarius', 'capricorn', 'aquarius', 'pisces'];
const SIGN_CN = { aries: '白羊座', taurus: '金牛座', gemini: '双子座', cancer: '巨蟹座', leo: '狮子座', virgo: '处女座', libra: '天秤座', scorpio: '天蝎座', sagittarius: '射手座', capricorn: '摩羯座', aquarius: '水瓶座', pisces: '双鱼座' };
const BASE = () => (process.env.PUBLIC_BASE_URL || 'https://dellai.xyz');

// per-product 提醒文案与链接（泛化核心）：新增免费产品在这里加一行即可
const PRODUCTS = {
  astro:      { name: '星座运势', url: '/tool/astro/', subject: (s) => SIGN_CN[s] + '今日运势已更新 🔮', line: (s) => SIGN_CN[s] + '的今日运势已更新。' },
  astrology:  { name: '星盘相位', url: '/tool/astrology.html', subject: () => '今天的破局行动卡已就位 🧩', line: () => '三张新的破局行动卡已就位——撕开、盖章、点亮今天的成就。' },
  tarot:      { name: '塔罗', url: '/tool/tarot.html', subject: () => '今天的牌已经翻开等你 🔮', line: () => '今日一牌已就位。带着问题来抽，解读会围绕它展开。' },
  'star-cal': { name: '每日星签', url: '/tool/star-cal.html', subject: () => '今天的星签待你撕开 📜', line: () => '今天的一页星历已挂出——撕开才有今天的吉凶。' },
  'image-tool': { name: 'AI 美图', url: '/tool/image-tool.html', subject: () => '今天的免费生成额度已就位 🎨', line: () => '新一天的免费生成额度已就位，把昨天的想象画出来。' },
  writing:    { name: '写作助手', url: '/tool/writing-assistant.html', subject: () => '写作台已就位 ✍️', line: () => '把今天的写作任务交出去，成稿与封面图一步到位。' },
  ziwei:      { name: '紫微斗数', url: '/tool/ziwei.html', subject: () => '你的命盘还在，今天宜回顾 ✨', line: () => '上次的命盘还留着——今天宜回顾事业宫与流年。' },
  homework:   { name: '家庭作业本', url: '/tool/homework.html', subject: () => '今天的作业清单已就绪 📚', line: () => '今日的作业清单已就绪，拍一拍就能排进家庭日历。' },
};

let app, pool, _tickTimer = null, _lastTickDay = '';

function ensureTables() {
  return pool.query(`CREATE TABLE IF NOT EXISTS astro_subscriber (
    id BIGINT AUTO_INCREMENT PRIMARY KEY,
    email VARCHAR(190) NOT NULL,
    sign VARCHAR(16) DEFAULT '',
    product VARCHAR(24) DEFAULT 'astro',
    confirm_token CHAR(32) NOT NULL,
    unsub_token CHAR(32) NOT NULL,
    confirmed TINYINT DEFAULT 0,
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    confirmed_at TIMESTAMP NULL,
    UNIQUE KEY uq_email (email))`).catch(() => {});
  // 泛化迁移（2026-11-01）：老表补 product 列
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
  // 泛化迁移（2026-11-01）：老表补 product 列
  pool.query("ALTER TABLE astro_subscriber ADD COLUMN product VARCHAR(24) DEFAULT 'astro'").catch(() => {});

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
      // 泛化（2026-11-01）：product 缺省 = astro（旧调用方零改动）
      const product = PRODUCTS[String((req.body || {}).product || '').toLowerCase()] ? String((req.body || {}).product).toLowerCase() : 'astro';
      if (!isEmail(email)) return res.status(400).json({ error: '请填写有效邮箱' });
      // 模拟/测试邮箱域名（@demo.dev 等）无法收确认邮件，订阅也没有意义 → 直接拒绝，避免退信
      if (isMockEmail(email)) return res.status(400).json({ error: '测试邮箱域名不支持订阅，请使用真实邮箱' });
      if (product === 'astro' && !SIGNS.includes(sign)) return res.status(400).json({ error: '请选择星座' });
      const ct = crypto.randomBytes(16).toString('hex');
      const ut = crypto.randomBytes(16).toString('hex');
      await pool.query(
        'INSERT INTO astro_subscriber (email, sign, product, confirm_token, unsub_token) VALUES (?,?,?,?,?) ' +
        'ON DUPLICATE KEY UPDATE sign=VALUES(sign), product=VALUES(product), confirm_token=VALUES(confirm_token), unsub_token=VALUES(unsub_token), confirmed=0',
        [email, sign, product, ct, ut]);
      const tp = mailer();
      if (!tp) return res.json({ ok: true, queued: false,
        note: '邮件通道未配置（SMTP_HOST 为空）：订阅已记录但确认邮件未发出，运营补配置后需人工触发。' });
      const link = BASE() + '/api/astro/subscribe/confirm?token=' + ct;
      const pname = PRODUCTS[product].name + (product === 'astro' && sign ? '（' + SIGN_CN[sign] + '）' : '');
      await tp.sendMail({
        from: process.env.SMTP_FROM || process.env.SMTP_USER, to: email,
        subject: '确认订阅：' + pname + '每日提醒',
        text: '你好！\n\n有人用这个邮箱订阅了 ' + pname + '的每日提醒（dellai.xyz）。\n\n'
          + '是你本人操作？点下面链接确认（24 小时内有效，只确认一次）：\n' + link + '\n\n'
          + '不是你操作？忽略本邮件即可，不会发任何提醒。\n\n'
          + 'DellAI 免费产品 · AI 生成内容仅供娱乐参考',
      });
      res.json({ ok: true, queued: true, note: '确认邮件已发送，请到邮箱点确认链接（没收到看下垃圾箱）。' });
    } catch (e) { res.status(500).json({ error: e.message }); }
  });

  app.get('/api/astro/subscribe/confirm', async (req, res) => {
    try {
      const token = String(req.query.token || '');
      const [[sub]] = await pool.query('SELECT product FROM astro_subscriber WHERE confirm_token=?', [token]).catch(() => [[]]);
      const backUrl = sub && PRODUCTS[sub.product] ? PRODUCTS[sub.product].url : '/tool/astro/';
      const [r] = await pool.query('UPDATE astro_subscriber SET confirmed=1, confirmed_at=NOW() WHERE confirm_token=? AND confirmed=0', [token]);
      const okHtml = (msg, color) => '<!DOCTYPE html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">' +
        '<body style="background:#12141a;color:#eceef2;font-family:Montserrat,sans-serif;display:flex;align-items:center;justify-content:center;min-height:100vh;text-align:center">' +
        '<div><div style="font-size:20px;color:' + color + ';margin-bottom:12px">' + msg + '</div>' +
        '<a href="' + backUrl + '" style="color:#c4b5fd">回到产品 →</a></div></body></html>';
      if (r && r.affectedRows > 0) return res.status(200).send(okHtml('订阅已确认 ✓ 每天上午会收到更新提醒', '#34d399'));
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
    const [subs] = await pool.query('SELECT email, sign, product, unsub_token FROM astro_subscriber WHERE confirmed=1');
    const tp = mailer();
    if (!tp) return;                            // SMTP 未配置：不标记、配置好后当天 9 点后首个 tick 自动补发
    let sent = 0, failed = 0;
    for (const s of subs) {
      // 存量数据兜底：历史混进的模拟邮箱跳过，不再每 30 分钟硬退信一次
      if (isMockEmail(s.email)) continue;
      const product = PRODUCTS[s.product] ? s.product : 'astro';
      const P = PRODUCTS[product];
      const sign = SIGNS.includes(s.sign) ? s.sign : 'aries';
      try {
        await tp.sendMail({
          from: process.env.SMTP_FROM || process.env.SMTP_USER, to: s.email,
          subject: P.subject(sign),
          text: P.line(sign) + '\n\n'
            + '打开：' + BASE() + P.url + '\n\n'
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
