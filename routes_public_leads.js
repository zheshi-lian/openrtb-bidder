/**
 * routes_public_leads.js —— 公共（免登录）接口域：营销漏斗 / 留资 / 通用转化 / 验证事件
 * 2026-11-01 从 server.js 拆出（路由外置收尾·批D）。行为不变：块体逐字节搬运。
 * 覆盖 11 条：
 *   POST /api/public/advertiser-open     开户旧入口 410 桩（指向统一开户 /api/signup/advertiser）
 *   POST /api/public/ruankao-lead        软考留资（惰性建表 ruankao_lead/landing_view/followup）
 *   GET|POST /api/public/conv            通用转化回传（handleConv；convAuth 由 ctx 注入，与
 *                                        留驻的 /api/track/conversion 共用同一份实现）
 *   GET  /api/public/landing-view        落地页到达 1×1 像素
 *   GET  /api/public/verify              OMID 自有验证脚本事件接收
 *   GET  /api/verification/status        验证就绪状态（admin）
 *   GET  /api/leads/ruankao              运营读线索（admin，联系方式打码）
 *   GET  /s/ruankao                      短链跳转
 *   GET  /landing/ruankao/share          二维码分享页
 * 挂载（server.js，原 advertiser-open 注册位）：
 *   require('./routes_public_leads')({ app, pool, security, convAuth, rateHit, maskContact });
 */
'use strict';
const cache = require('./cache');
const metrics = require('./metrics');
const ml = require('./ml');
const bidModel = require('./bid_model');
const creativeAb = require('./creative_ab');
const retarget = require('./retarget');
const brandSafety = require('./brand_safety');

module.exports = function register(ctx) {
  const { app, pool, security, convAuth, rateHit, maskContact } = ctx || {};
  if (!app || !pool || !security || typeof convAuth !== 'function' || typeof rateHit !== 'function' || typeof maskContact !== 'function')
    throw new Error('[routes_public_leads] missing ctx: app/pool/security/convAuth/rateHit/maskContact');

  // 需求侧开户已统一到 /api/signup/advertiser（唯一实现）。
// 原 /api/public/advertiser-open 是第二套开户实现：账号作用域取「邮箱」而非「广告主名称」，
//   与 advertiser_signup.html / 广告主控制台的口径不一致（同一主体两个 scope，数据互相看不见）。
//   按「一个角色=一个开户接口=一个作用域口径」收敛后，此处仅保留明确提示，不再重复建账号。
app.post('/api/public/advertiser-open', (req, res) => {
  res.status(410).json({
    error: '该开户入口已下线',
    hint: '请改用统一开户接口 POST /api/signup/advertiser（字段：username/password/advertiser/display，作用域=广告主名称）',
    ui: '/register.html#advertiser'
  });
});


// 软考留资闭环（landing/ruankao/index.html 提交邮箱/微信时回传）：免登录、纯联系方式，无敏感数据
// 这是"访客→拿到资料包"闭环里唯一真正存下联系方式的一环（之前只记了广告转化，没存人）
// 惰性建表：不依赖 init() 启动时序，端点首次被调用时自动建表（幂等），保证冷启动也稳
let _ruankaoLeadReady = false;
async function ensureRuankaoLeadTable() {
  if (_ruankaoLeadReady) return;
  // 线索表（含归因字段：把线索回连到 imp/计划/创意/媒体方，闭成 loop）
  await pool.query(`CREATE TABLE IF NOT EXISTS ruankao_lead (
    id BIGINT AUTO_INCREMENT PRIMARY KEY,
    contact VARCHAR(128),
    channel VARCHAR(32) DEFAULT 'direct',
    source VARCHAR(128) DEFAULT '',
    ip VARCHAR(64) DEFAULT '',
    delivered TINYINT DEFAULT 0,
    imp_id VARCHAR(64) DEFAULT '',
    campaign_id INT DEFAULT 0,
    creative_id INT DEFAULT 0,
    publisher VARCHAR(128) DEFAULT '',
    converted TINYINT DEFAULT 0,
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    INDEX(channel), INDEX(created_at), INDEX(imp_id), INDEX(campaign_id))`);
  // 兼容已存在表：补齐归因列（幂等）
  for (const col of [
    "ALTER TABLE ruankao_lead ADD COLUMN imp_id VARCHAR(64) DEFAULT ''",
    'ALTER TABLE ruankao_lead ADD COLUMN campaign_id INT DEFAULT 0',
    'ALTER TABLE ruankao_lead ADD COLUMN creative_id INT DEFAULT 0',
    "ALTER TABLE ruankao_lead ADD COLUMN publisher VARCHAR(128) DEFAULT ''",
    'ALTER TABLE ruankao_lead ADD COLUMN converted TINYINT DEFAULT 0',
  ]) await pool.query(col).catch(() => {});
  // 落地页到达埋点（点击≠到达：算到达率 / 落地页质量）
  await pool.query(`CREATE TABLE IF NOT EXISTS landing_view (
    id BIGINT AUTO_INCREMENT PRIMARY KEY,
    imp_id VARCHAR(64) DEFAULT '',
    campaign_id INT DEFAULT 0,
    publisher VARCHAR(128) DEFAULT '',
    channel VARCHAR(32) DEFAULT 'direct',
    ip VARCHAR(64) DEFAULT '',
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    INDEX(imp_id), INDEX(campaign_id), INDEX(created_at))`);
  // 线索跟进（运营闭环：新线索→已联系→成交/流失）
  // operator：原名 by 是 MySQL 保留字 → 建表即语法错误（此前 // 注释还被写进 SQL 串里，
  // 同样导致建表失败、留资接口整体 500 —— MySQL 只认 # / -- / /* */ 注释）。
  await pool.query(`CREATE TABLE IF NOT EXISTS ruankao_followup (
    id BIGINT AUTO_INCREMENT PRIMARY KEY,
    lead_id BIGINT NOT NULL,
    stage VARCHAR(32) DEFAULT '',
    note VARCHAR(512) DEFAULT '',
    operator VARCHAR(64) DEFAULT '',
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    INDEX(lead_id))`);
  _ruankaoLeadReady = true;
}

// 软考留资闭环 + 归因回流：免登录、纯联系方式（无敏感数据）。
// SDK 点击时已把 imp/cid/pub 透传到落地页 URL；留资时带回来，服务端以 bid_win_log 为唯一事实源归因，
// 并把"留资=转化"回写 conv_log + 喂 多目标模型(ml) / 在线出价模型(bidModel) / 创意 A/B(creativeAb)。
app.post('/api/public/ruankao-lead', async (req, res) => {
  if (rateHit(String(req.headers['x-forwarded-for'] || req.ip || '').split(',')[0].trim())) return res.status(429).json({ error: 'rate limited' });
  const b = req.body || {};
  const contact = String(b.contact || '').trim();
  if (!contact || contact.length > 120) return res.status(400).json({ error: 'contact 必填（120 字内）' });
  const channel = String(b.channel || 'direct').slice(0, 32);
  const source = String(b.source || '').slice(0, 128);
  const ip = String(req.headers['x-forwarded-for'] || req.ip || '').split(',')[0].trim().slice(0, 64);
  const imp = String(b.imp || '').slice(0, 64);
  const valueCny = Math.max(0, Number(b.value) || 0);   // 可选：单条线索价值（元），用于 pLTV 回流
  // 留资即转化：event_name 默认 'lead'（此处此前引用了 handleConv 里的 convEventName ——
  // 未定义变量，命中有效曝光时 ReferenceError → 整个请求 500，线索直接丢失）。
  const convEventName = String(b.event || 'lead').slice(0, 64);
  let campaign_id = 0, creative_id = 0, publisher = String(b.pub || '').slice(0, 128), converted = 0, convDup = false;
  try {
    await ensureRuankaoLeadTable();
    let win = null;
    if (imp) {
      const [rows] = await pool.query(
        'SELECT campaign_id, creative_id, publisher FROM bid_win_log WHERE imp_id=? LIMIT 1', [imp]).catch(() => [[]]);
      win = rows[0] || null;
    }
    if (win) { campaign_id = win.campaign_id || 0; creative_id = win.creative_id || 0; publisher = win.publisher || publisher; }
    if (imp && win) {
      const [[dup]] = await pool.query("SELECT 1 FROM conv_log WHERE type='conversion' AND imp_id=?", [imp]);
      convDup = !!dup;
      if (!convDup) {   // 同一 imp 不重复计转化（去重以 conv_log 为准）
        await pool.query('INSERT INTO conv_log (type,campaign_id,publisher,imp_id,amount,event_name) VALUES (?,?,?,?,?,?)',
          ['conversion', campaign_id, publisher, imp, valueCny, convEventName]).catch(() => {});
        ml.onConversion(imp, Math.round(valueCny * 1e6)).catch(() => {});
        bidModel.trainConversion(imp).catch(() => {});
        creativeAb.bump(imp, 'conversions').catch(() => {});
      }
      converted = 1;
    }
    const [r] = await pool.query(
      'INSERT INTO ruankao_lead (contact,channel,source,ip,imp_id,campaign_id,creative_id,publisher,converted) VALUES (?,?,?,?,?,?,?,?,?)',
      [contact, channel, source, ip, imp, campaign_id, creative_id, publisher, converted]);
    res.json({
      ok: true, id: r.insertId,
      conv: converted === 1 && !convDup, dup: convDup,
      campaign_id, publisher,
      msg: '已记录。资料包也可直接用页内百度云提取码立即领取。',
    });
  } catch (e) { res.status(500).json({ error: e.message }); }
});


// 通用转化回传（开发者链路闭环 · 全站落地页通用）：任意落地页凭 impid 归因转化。
// 与 /ssp/click 共用 bid_win_log 事实源 + conv_log 去重/归因窗口，并回流 ml/bidModel/creativeAb。
async function handleConv(b, ip, auth) {
  const imp = String(b.imp || '').slice(0, 64);
  // 事件名透传（2026-10-25 口径补全，与 /api/track/conversion 同步）：conv_log.event_name
  const convEventName = String(b.event || b.event_name || '').slice(0, 64);
  // B3：记录本次写入的凭据类型。匿名写入的 ROAS 不可用于结算或对账；
  // 有这个计数才能判断什么时候可以安全地把 CONV_REQUIRE_AUTH 打开（先观测再切）。
  try { cache.incr('conv_auth_' + String((auth && auth.mode) || 'anon')); } catch (e) {}
  if (!imp) return { status: 400, body: { error: 'imp required' } };
  const pub = String(b.pub || '').slice(0, 128);
  const amount = Math.max(0, Number(b.amount) || Number(b.value) || 0);
  const project = String(b.project || 'direct').slice(0, 32);
  const contact = String(b.contact || '').trim().slice(0, 128);
  let campaign_id = 0, creative_id = 0, publisher = pub, converted = 0, convDup = false, win = null;
  try {
    const [rows] = await pool.query('SELECT campaign_id, creative_id, publisher, device_id FROM bid_win_log WHERE imp_id=? LIMIT 1', [imp]).catch(() => [[]]);
    win = rows[0] || null;
    if (win) { campaign_id = win.campaign_id || 0; creative_id = win.creative_id || 0; publisher = win.publisher || pub; }
    if (win) {
      const [[dup]] = await pool.query("SELECT 1 FROM conv_log WHERE type='conversion' AND imp_id=?", [imp]);
      convDup = !!dup;
      if (!convDup) {
        await pool.query('INSERT INTO conv_log (type,campaign_id,publisher,imp_id,amount,event_name) VALUES (?,?,?,?,?,?)',
          ['conversion', campaign_id, publisher, imp, amount, convEventName]).catch(() => {});
        metrics.incr('conv'); ml.onConversion(imp, Math.round(amount * 1e6)).catch(() => {});
        bidModel.trainConversion(imp).catch(() => {});
        creativeAb.bump(imp, 'conversions').catch(() => {});
        // 排除受众集合回填（2026-10-24）：与 /api/track/conversion 同一套口径，
        // 落地页通用回传（/api/public/conv）也要喂"已转化/已安装"，否则排除受众只有一半数据源。
        if (win.device_id && campaign_id) {
          try {
            const [[cr]] = await pool.query('SELECT advertiser, conversion_event FROM adv_campaign WHERE id=?', [campaign_id]).catch(() => [[]]);
            const cAdv = (cr && cr.advertiser) || '';
            if (cAdv) {
              retarget.observeConverted(cAdv, win.device_id, 'conversion');
              const cev = String((cr && cr.conversion_event) || '').toLowerCase();
              if (cev === 'install' || cev === 'app_install' || /install/.test(cev)) retarget.observeConverted(cAdv, win.device_id, 'install');
            }
          } catch (e) {}
        }
      }
      converted = 1;
    }
    if (contact) {
      await pool.query('INSERT INTO leads (project,contact,imp_id,campaign_id,publisher,amount,ip) VALUES (?,?,?,?,?,?,?)',
        [project, contact, imp, campaign_id, publisher, amount, ip]).catch(() => {});
    }
    return { status: 200, body: { ok: true, attributed: !!win, conv: converted === 1 && !convDup, dup: convDup, campaign_id, publisher,
      auth_mode: String((auth && auth.mode) || 'anon') } };
  } catch (e) { return { status: 500, body: { error: e.message } }; }
}
// 需求 v1 · B3：同上，公开转化端点也要求凭据（无凭据是否放行由 CONV_REQUIRE_AUTH 决定）。
app.post('/api/public/conv', convAuth, async (req, res) => {
  const ip = String(req.headers['x-forwarded-for'] || req.ip || '').split(',')[0].trim().slice(0, 64);
  if (rateHit(ip)) return res.status(429).json({ error: 'rate limited' });
  const o = await handleConv(req.body || {}, ip, req.convAuth);
  res.status(o.status).json(o.body);
});
app.get('/api/public/conv', convAuth, async (req, res) => {
  const ip = String(req.headers['x-forwarded-for'] || req.ip || '').split(',')[0].trim().slice(0, 64);
  if (rateHit(ip)) return res.status(429).json({ error: 'rate limited' });
  const o = await handleConv(req.query || {}, ip, req.convAuth);
  res.status(o.status).json(o.body);
});


// 落地页到达埋点：SDK 点击→落地页；落地页 onload 时打一次（1×1 透明 GIF，供 <img> 直埋，不阻塞渲染）
app.get('/api/public/landing-view', async (req, res) => {
  try {
    await ensureRuankaoLeadTable();
    const imp = String(req.query.imp || '').slice(0, 64);
    const channel = String(req.query.channel || 'direct').slice(0, 32);
    const ip = String(req.headers['x-forwarded-for'] || req.ip || '').split(',')[0].trim().slice(0, 64);
    let campaign_id = 0, publisher = String(req.query.pub || '').slice(0, 128);
    if (imp) {
      const [rows] = await pool.query('SELECT campaign_id, publisher FROM bid_win_log WHERE imp_id=? LIMIT 1', [imp]).catch(() => [[]]);
      const w = rows[0];
      if (w) { campaign_id = w.campaign_id || 0; publisher = w.publisher || publisher; }
    }
    await pool.query('INSERT INTO landing_view (imp_id,campaign_id,publisher,channel,ip) VALUES (?,?,?,?,?)',
      [imp, campaign_id, publisher, channel, ip]).catch(() => {});
    res.set('Content-Type', 'image/gif');
    res.set('Cache-Control', 'no-store');
    res.end(Buffer.from('R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7', 'base64')); // 1×1 透明像素
  } catch (e) { res.status(204).end(); }
});


// ===== 验证事件接收（OMID 自有验证脚本上报）=====
app.get('/api/public/verify', async (req, res) => {
  try {
    const event = String(req.query.event || '').slice(0, 32);
    const eventId = String(req.query.event_id || '').slice(0, 64);
    const imp = String(req.query.imp || '').slice(0, 64);
    const ts = Number(req.query.ts) || Date.now();
    const visible = String(req.query.visible || '');
    const ratio = Number(req.query.ratio) || 0;
    const sdk = String(req.query.sdk || '').slice(0, 32);

    // 查询关联的 campaign_id
    let campaign_id = 0, publisher = '';
    if (imp && imp !== 'unknown') {
      const [rows] = await pool.query('SELECT campaign_id, publisher FROM bid_win_log WHERE imp_id=? LIMIT 1', [imp]).catch(() => [[]]);
      const w = rows[0];
      if (w) { campaign_id = w.campaign_id || 0; publisher = w.publisher || ''; }
    }

    // 写入验证事件表
    await pool.query(`CREATE TABLE IF NOT EXISTS verification_event (
      id BIGINT AUTO_INCREMENT PRIMARY KEY,
      event_type VARCHAR(32), event_id VARCHAR(64), imp_id VARCHAR(64),
      campaign_id BIGINT DEFAULT 0, publisher VARCHAR(128),
      visible VARCHAR(8), ratio DECIMAL(5,2), sdk VARCHAR(32),
      viewport VARCHAR(32), dpr VARCHAR(8), sample INT DEFAULT 0,
      ts BIGINT, created_at BIGINT DEFAULT 0
    )`).catch(() => {});
    await pool.query(`INSERT INTO verification_event
      (event_type, event_id, imp_id, campaign_id, publisher, visible, ratio, sdk, viewport, dpr, sample, ts, created_at)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      [event, eventId, imp, campaign_id, publisher, visible, ratio, sdk,
       String(req.query.viewport || '').slice(0, 32), String(req.query.dpr || '').slice(0, 8),
       Number(req.query.sample) || 0, ts, Date.now()]).catch(() => {});

    res.set('Content-Type', 'image/gif');
    res.set('Cache-Control', 'no-store');
    res.end(Buffer.from('R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7', 'base64'));
  } catch (e) { res.status(204).end(); }
});

// 验证就绪状态查询（供后台仪表盘调用）
app.get('/api/verification/status', security.requireAuth('admin'), async (_, res) => {
  res.json(brandSafety.verificationStatus());
});


// 运营侧读软考线索（只看，导出/批量导入邮件群发工具用）
app.get('/api/leads/ruankao', security.requireAuth('admin'), async (req, res) => {
  try {
    await ensureRuankaoLeadTable();
    const [rows] = await pool.query('SELECT id,contact,channel,source,ip,delivered,created_at FROM ruankao_lead ORDER BY id DESC LIMIT 200');
    res.json(rows.map(function (r) { r.contact = maskContact(r.contact); return r; }));
  } catch (e) { res.status(500).json({ error: e.message }); }
});



// ── 短链接跳转：/s/ruankao → 落地页（方便在微信/QQ/贴吧/私信里分享短链）──
app.get('/s/ruankao', (req, res) => res.redirect('/landing/ruankao/'));

// ── 二维码分享页：/landing/ruankao/share → 供微信/QQ群截图转发 ──
app.get('/landing/ruankao/share', (req, res) => {
  const html = `<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>扫码领取软考高项冲刺精华</title>
<style>
*{margin:0;padding:0;box-sizing:border-box}
body{background:#060b18;color:#e6edf7;font:15px/1.65 -apple-system,BlinkMacSystemFont,"PingFang SC","Microsoft YaHei",sans-serif;min-height:100vh;display:flex;flex-direction:column;align-items:center;padding:40px 20px}
.logo{font-size:12px;letter-spacing:.14em;color:#22d3ee;border:1px solid #1c2942;border-radius:999px;padding:4px 14px;margin-bottom:22px}
h1{font-size:24px;font-weight:700;margin-bottom:6px;text-align:center}
h1 b{background:linear-gradient(92deg,#3b82f6,#22d3ee);-webkit-background-clip:text;background-clip:text;color:transparent}
.sub{font-size:13px;color:#8ea0bd;margin-bottom:28px;text-align:center}
.qr-box{background:#fff;padding:20px;border-radius:16px;margin-bottom:18px;box-shadow:0 8px 40px rgba(0,0,0,.3)}
.qr-box img{display:block;border-radius:6px}
.url-bar{background:#0e1626;border:1px solid #1c2942;border-radius:10px;padding:10px 18px;font-size:13px;color:#22d3ee;margin-bottom:24px;word-break:break-all;text-align:center}
.tips{background:#0e1626;border:1px solid #1c2942;border-radius:14px;padding:16px 20px;font-size:13px;color:#8ea0bd;line-height:2;max-width:420px;text-align:left}
.tips b{color:#e6edf7;display:block;margin-bottom:6px;font-size:14px}
.tips li{list-style:none;padding-left:4px}
.tips li::before{content:"📌 ";font-size:12px}
footer{margin-top:32px;font-size:11px;color:#4d5c78;text-align:center}
</style>
</head>
<body>
<div class="logo">2025 软考高项 · 冲刺精华</div>
<h1>软考高项 <b>冲刺精华</b></h1>
<p class="sub">68 个高频考点 + 12 套真题解析 · 电子版免费领</p>
<div class="qr-box">
  <img src="https://api.qrserver.com/v1/create-qr-code/?size=300x300&data=https://dellai.xyz/landing/ruankao/" width="300" height="300" alt="扫码领取">
</div>
<div class="url-bar">https://dellai.xyz/landing/ruankao/</div>
<div class="tips">
  <b>使用方法</b>
  <li>微信/QQ 扫上方二维码 → 直接进入领取页</li>
  <li>截图保存后转发到微信群/QQ群/朋友圈</li>
  <li>填写姓名 + 手机号 → 获取百度网盘提取码</li>
</div>
<footer>Powered by AppLink · dellai.xyz</footer>
</body>
</html>`;
  res.set('Content-Type', 'text/html; charset=utf-8');
  res.send(html);
});

};
