/* routes_demo.js —— 演示模块：演示账号 / 演示控制台 / 演示页数据源（2026-10-24 从 server.js 拆出）
 *
 * 定位（拆分口径）：演示能力与平台主链路【低耦合】，只为验证"平台数据闭环真的跑得通"而存在。
 *   - 演示账号（Fix-01）：服务端按开关受控开通，login.html 据此渲染真实凭据；
 *   - 演示控制台：admin 一键跑 verify_*.js 回归 + 实时状态聚合；
 *   - /api/reward/demo-complete：平台代签完播（明确演示专用，不进生产语义）；
 *   - /api/demo/report · /api/demo/win：Prebid 演示页的公共只读数据源与保底填充（is_test=1）。
 * 行为不变：所有路由路径/鉴权/响应形状与拆分前逐字节一致；仅物理位置变化。
 * 纪律：沿用 routes_seo_check.js 的工厂挂载模式——server.js 在原位置调用 mount*()，
 *   Express 注册顺序与拆分前一致（顺序即语义）。依赖经工厂注入，模块自身不 require 业务对象。
 */
'use strict';

// 由 mount*() 注入（启动播种 init() 在文件末尾才执行，晚于所有挂载，无时序问题）
let app, pool, security, genAccountCode, publisherOrApiKey, s2sSign, enqueueLog, impressionMicros;

// ===== Fix-01 演示账号：服务端开通，前端按真实凭据渲染（杜绝"按钮写着 demo123 却登不上"）=====
// 背景：login.html 曾硬编码 demobrand/demomedia + demo123，而服务端早已删除演示账号 → 按钮点了必然 401，
// 走查报告把它列为"用户按页面引导操作会卡死"的头号问题。
// 现在：演示账号由服务端按开关显式开通并把口令对齐到 DEMO_PASSWORD；
// 前端改为从 /api/demo/accounts 拉真实凭据后再渲染按钮，开关关闭时按钮不出现 —— 页面上不会再有登不上的演示账号。
const DEMO_PASSWORD = process.env.DEMO_PASSWORD || 'demo123';
function demoAccountsEnabled() {
  if (process.env.DISABLE_DEMO_ACCOUNTS === '1' || process.env.ENABLE_DEMO_ACCOUNTS === '0') return false;
  // 生产默认关闭；演示环境（非生产）默认开启
  return !security.IS_PROD || process.env.ENABLE_DEMO_ACCOUNTS === '1';
}
const DEMO_DEFS = [
  { username: 'demobrand', type: 'advertiser', scope: 'DemoBrand', display: '演示广告主', label: '广告主演示账号' },
  { username: 'demomedia', type: 'publisher', scope: 'demo.dellai.xyz', display: '演示媒体', label: '媒体演示账号' },
];
// 幂等开通；已存在则把口令/作用域/启用状态强制对齐（演示账号专用，不影响任何真实账号）
async function ensureDemoAccounts() {
  if (!demoAccountsEnabled()) return [];
  const out = [];
  for (const d of DEMO_DEFS) {
    try {
      const [[row]] = await pool.query('SELECT id,account_code FROM accounts WHERE type=? AND username=?', [d.type, d.username]);
      if (row && row.id) {
        await pool.query('UPDATE accounts SET pass_hash=?, scope=?, display=?, status=1 WHERE id=?',
          [security.hashPwd(DEMO_PASSWORD), d.scope, d.display, row.id]);
        out.push(Object.assign({}, d, { account_code: row.account_code }));
      } else {
        const code = genAccountCode(d.type);
        await pool.query('INSERT INTO accounts (type,username,pass_hash,scope,display,account_code,created_by) VALUES (?,?,?,?,?,?,?)',
          [d.type, d.username, security.hashPwd(DEMO_PASSWORD), d.scope, d.display, code, 'demo-seed']);
        out.push(Object.assign({}, d, { account_code: code }));
      }
      // 演示账号必须"跑得通"：广告主要有余额账户（否则建完计划也参不了竞），
      // 媒体要有 publishers 记录（否则收益报表/集成自检报 invalid api_key or domain）。
      if (d.type === 'advertiser') {
        await pool.query('INSERT IGNORE INTO adv_balance (advertiser,balance_micros) VALUES (?,?)', [d.scope, 50000000]).catch(() => {});
        // 演示账号的开户赠送也要留流水：否则审计时这笔钱"凭空出现"（数值对，来源查不到）。
        // 只在该主体【完全没有任何流水】时记一次，避免重复执行 ensureDemoAccounts 造成重复计数。
        const [[hasRec]] = await pool.query('SELECT id FROM adv_recharge WHERE advertiser=? LIMIT 1', [d.scope]).catch(() => [[]]);
        if (!hasRec) {
          await pool.query('INSERT INTO adv_recharge (advertiser,amount_micros,operator,note,source) VALUES (?,?,?,?,?)',
            [d.scope, 50000000, 'system', '演示账号开户赠送额度', 'demo_grant']).catch(() => {});
        }
      } else {
        const [[p]] = await pool.query('SELECT domain FROM publishers WHERE domain=?', [d.scope]).catch(() => [[]]);
        if (!p) {
          await pool.query('INSERT INTO publishers (domain,name,contact,payout_rate) VALUES (?,?,?,?)', [d.scope, d.display, 'demo@dellai.xyz', 0.70]).catch(() => {});
        }
      }
    } catch (e) { console.warn('[demo] 演示账号 ' + d.username + ' 开通失败：' + e.message); }
  }
  return out;
}

function mountAccounts(c) {
  app = c.app; pool = c.pool; security = c.security; genAccountCode = c.genAccountCode;
app.get('/api/demo/accounts', async (req, res) => {
  if (!demoAccountsEnabled()) {
    return res.json({ enabled: false, items: [], note: '演示账号未启用（生产默认关闭；需演示请设 ENABLE_DEMO_ACCOUNTS=1 与强 DEMO_PASSWORD）' });
  }
  try {
    const items = (await ensureDemoAccounts()).map((i) => ({
      username: i.username, password: DEMO_PASSWORD, type: i.type, label: i.label,
      account_code: i.account_code, scope: i.scope,
    }));
    // 超级管理员登录按钮只在「口令真的能对上」时才返回 —— 先拿候选口令去 verifyPwd 校验，
    // 校验不过就不出现在页面上（宁可不显示，也不给一个点了必然 401 的按钮）。
    const adminUser = process.env.ADMIN_USER || 'admin';
    const adminPwd = process.env.DEMO_ADMIN_PASSWORD || 'admin123';
    if (!security.IS_PROD) {
      const [[a]] = await pool.query("SELECT account_code,pass_hash FROM accounts WHERE type='admin' AND username=?", [adminUser]).catch(() => [[]]);
      if (a && a.pass_hash && security.verifyPwd(adminPwd, a.pass_hash)) {
        items.unshift({ username: adminUser, password: adminPwd, type: 'admin', label: '超级管理员演示账号', account_code: a.account_code, scope: '*' });
      }
    }
    res.json({ enabled: items.length > 0, items, note: '演示环境账号，仅供体验；生产环境自动关闭' });
  } catch (e) { res.status(500).json({ error: e.message }); }
});
}

// 演示控制台 + 代签完播：从原位置挂载（mountAccounts 在同位置先调用，保持账号路由先注册）
function mountConsole(c) {
  app = c.app; pool = c.pool; security = c.security;
  publisherOrApiKey = c.publisherOrApiKey; s2sSign = c.s2sSign;
// ══════════ 演示控制台：一键跑真实回归（把"能跑通"变成"当场看得见"）══════════
// 白名单 + admin 鉴权 + 90s 超时 + 输出截断；只读执行 verify_*.js，不接受任意命令。
const DEMO_VERIFY_SCRIPTS = {
  reward: { file: 'verify_reward_loop.js', title: '激励广告 → 积分 → 换额度（13 项）' },
  category: { file: 'scripts/verify_category_fallback.js', title: '品类知识图谱降级投放（5 项）' },
  loop: { file: 'verify_real_loop.js', title: '真实数据闭环总回归（18 项）' },
  v3: { file: '../ml-pipeline/verify_v3_features.js', title: 'AI 交互特征 train/serve 同构（16 项）' },
  spend: { file: 'scripts/verify_reward_spend.js', title: '激励→积分→换额度→消耗额度（12 项）' },
  // 2026-10-18 新增：端点是否存在只能靠回归发现（曾出现 9 条路由被删、线上却因旧进程"看起来正常"）
  creative: { file: 'verify_creative_auto.js', title: 'AI 创意自动化 / A/B 闭环 / pLTV / 预算调优（19 项）' },
  // 2026-10-20 新增：需求 v5 五条链路（导入解析/提升区间/MMP 接入/创意闭环/SDK 采集）静态+单测
  v5growth: { file: 'verify_v5_growth.js', title: 'v5 五链路：CSV 导入 / 增长留资 / MMP 向导 / 创意自动迭代 / SDK 采集' },
  // 2026-10-24 新增：创意闭环单独一套端到端。v5growth 里它是五分之一且活体段需 BASE，
  // 演示控制台起子进程不带 BASE → 那六个端点从未在控制台被断言过；本脚本默认跑活体。
  cloop: { file: 'verify_creative_loop.js', title: '创意自动迭代闭环：行为契约 + 六个端点（46 项）' },
};
app.get('/api/demo/verify/:name', security.requireAuth('admin'), async (req, res) => {
  const name = String(req.params.name || '');
  const item = DEMO_VERIFY_SCRIPTS[name];
  if (!item) return res.status(404).json({ error: 'unknown verify', available: Object.keys(DEMO_VERIFY_SCRIPTS) });
  const { spawn } = require('child_process');
  const path = require('path');
  const file = path.join(__dirname, item.file);
  if (!require('fs').existsSync(file)) return res.status(500).json({ error: 'script missing: ' + item.file });
  const child = spawn(process.execPath, [file], { cwd: path.dirname(file), env: process.env });
  let out = '', killed = false;
  const timer = setTimeout(() => { killed = true; try { child.kill('SIGKILL'); } catch (e) {} }, 90000);
  child.stdout.on('data', (d) => { out += d.toString(); if (out.length > 24000) out = out.slice(-24000); });
  child.stderr.on('data', (d) => { out += d.toString(); if (out.length > 24000) out = out.slice(-24000); });
  child.on('close', (code) => { clearTimeout(timer); res.json({ ok: !killed && code === 0, code, killed, title: item.title, output: out }); });
  child.on('error', (e) => { clearTimeout(timer); res.status(500).json({ error: e.message }); });
});
// 演示控制台用的实时数据源：把散在各处的真实状态一次拿全（广告主侧 + 开发者侧 + 数据闭环）
app.get('/api/demo/state', security.requireAuth('admin'), async (req, res) => {
  try {
    const [env] = await pool.query("SELECT v FROM system_config WHERE k='platform_mode'").catch(() => [[]]);
    const [accounts] = await pool.query(
      "SELECT type,scope,account_class,producing_mode FROM accounts WHERE account_class IN ('A_internal','B_external') ORDER BY scope,type");
    const [balances] = await pool.query('SELECT advertiser,balance_micros FROM adv_balance WHERE balance_micros>0 ORDER BY balance_micros DESC LIMIT 12');
    const [campaigns] = await pool.query(
      "SELECT id,advertiser,name,app_category,status,review_status,is_test,bid_value,creative_id,budget_micros FROM adv_campaign WHERE status=1 ORDER BY id DESC LIMIT 12");
    const [creatives] = await pool.query('SELECT advertiser,format,title,creative_status,impressions,clicks,spend_micros FROM creatives ORDER BY id DESC LIMIT 12');
    const [pubs] = await pool.query('SELECT domain,name,payout_rate,api_key FROM publishers ORDER BY domain DESC LIMIT 8');
    const [units] = await pool.query('SELECT ad_unit_id,publisher,name,format,floor_cny,status FROM ad_units ORDER BY id DESC LIMIT 16');
    const [[wins]] = await pool.query('SELECT COUNT(*) n, COALESCE(SUM(price_micros),0) s FROM bid_win_log WHERE billable=1 AND is_test=0');
    const [[charged]] = await pool.query('SELECT COUNT(*) n, COALESCE(SUM(charge_micros),0) s FROM adv_ledger WHERE billable=1 AND insufficient=0');
    const [[aiFeat]] = await pool.query('SELECT COUNT(*) n, COUNT(DISTINCT moment) moments FROM bid_win_ai_feature');
    // 转化数单独取（用 try/catch 兜底，避免单条查询失败把整个控制台数据源打挂）
    let conv = { n: 0, s: 0 };
    try { const c = await demoConvCount(); if (c && c[0]) conv = c[0]; } catch (e) { console.error('[demo/state] conv 查询失败: ' + e.message); }
    const [[credits]] = await pool.query("SELECT COUNT(*) n, COALESCE(SUM(credits_micros),0) s FROM app_credits");
    const [netLedger] = await pool.query("SELECT type, COUNT(*) n, COALESCE(SUM(amount_micros),0) s FROM network_ledger GROUP BY type");
    const [recharge] = await pool.query('SELECT id,advertiser,amount_micros,note,created_at FROM adv_recharge ORDER BY id DESC LIMIT 6');
    res.json({
      platform_mode: (env[0] && env[0].v) || 'test',
      accounts, balances, campaigns, creatives, publishers: pubs.map(p => ({ ...p, api_key: p.api_key ? String(p.api_key).slice(0, 12) + '…' : '' })),
      ad_units: units,
      totals: {
        wins: Number(wins.n) || 0, wins_cny: Number(wins.s) / 1e6,
        charged_n: Number(charged.n) || 0, charged_cny: Number(charged.s) / 1e6,
        ai_feature_rows: Number(aiFeat.n) || 0, ai_moments: Number(aiFeat.moments) || 0,
        conversions: Number(conv.n) || 0,
        credit_accounts: Number(credits.n) || 0, credits: Number(credits.s) / 1e6,
      },
      network_ledger: netLedger.map(r => ({ type: r.type, n: Number(r.n), cny: Number(r.s) / 1e6 })),
      recharges: recharge.map(r => ({ ...r, cny: Number(r.amount_micros) / 1e6 })),
    });
  } catch (e) { console.error('[demo/state] ' + (e && e.stack ? e.stack.split('\n').slice(0, 4).join(' | ') : e)); res.status(500).json({ error: e.message }); }
});
// 演示控制台数据源：转化数（单独抽成函数，避免与主查询耦合）
async function demoConvCount() {
  const [[r]] = await pool.query("SELECT COUNT(*) n, COALESCE(SUM(amount),0) s FROM conv_log WHERE type='conversion'");
  return [r];
}
// 【演示专用】代签完播回调：生产上 /ssp/reward 必须由【媒体自己的服务端】用 api_key 签名后调用
// （客户端不可信——用户自己伪造"看完了"就能刷积分，激励广告的转化数据也会失真）。
// 这里为演示平台提供一个"平台代签"入口：仍走完整校验链（签名/完播比例/设备指纹/防重放），
// 只是签名这一步由平台替媒体做，省去演示者自建服务端。明确标注，避免误用到生产。
app.post('/api/reward/demo-complete', publisherOrApiKey, async (req, res) => {
  const b = req.body || {};
  const dom = (req.account && req.account.t === 'publisher') ? req.account.s : String(b.publisher || '').trim();
  const impid = String(b.imp_id || '').trim();
  if (!dom || !impid) return res.status(400).json({ error: 'publisher / imp_id 必填' });
  try {
    const [[pu]] = await pool.query('SELECT api_key FROM publishers WHERE domain=?', [dom]).catch(() => [[]]);
    if (!pu || !pu.api_key) return res.status(403).json({ error: 'UNKNOWN_PUBLISHER' });
    const watchedMs = Number(b.watched_ms) || 0, durationMs = Number(b.duration_ms) || 0;
    const ts = Date.now();
    // 两步结算（S2S_ENFORCE=1 下的正确链路）：
    //   ① POST /ssp/reward 带 rw 令牌 —— 客户端"声称看完"，只登记信号，不结算
    //   ② POST /s2s/reward 带媒体 api_key 的 HMAC 签名 —— 媒体服务端回执，才是发放唯一权威
    // 演示里"媒体服务端"由平台代签，所以两步都走，第二步用 api_key 现签。
    const port = Number(process.env.PORT || 8080);
    const clientBody = { impid, cid: b.cid ? Number(b.cid) : 0, publisher: dom, rw: b.rw || null, watchedMs, durationMs, ts, device_fp: String(b.device_fp || '') };
    const r1 = await fetch('http://127.0.0.1:' + port + '/ssp/reward', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(clientBody),
    });
    const j1 = await r1.json().catch(() => ({}));
    if (!j1.ok) { res.status(r1.status).json(Object.assign({ demo_signed: true, stage: 'client_signal' }, j1)); return; }
    const s2sBody = { impid, cid: b.cid ? Number(b.cid) : 0, publisher: dom, watchedMs, durationMs, ts, device_fp: String(b.device_fp || '') };
    s2sBody.sig = s2sSign(pu.api_key, impid, s2sBody.cid, watchedMs, durationMs, ts);
    const r2 = await fetch('http://127.0.0.1:' + port + '/s2s/reward', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(s2sBody),
    });
    const j2 = await r2.json().catch(() => ({}));
    res.status(r2.status).json(Object.assign({ demo_signed: true, stage: 's2s_settled', client_signal: j1 }, j2));
  } catch (e) {
    // 已发过响应就不能再发（ERR_HTTP_HEADERS_SENT 会直接把进程打崩）
    if (!res.headersSent) res.status(500).json({ error: e.message });
    else console.error('[reward/demo-complete] 响应后异常: ' + e.message);
  }
});
}

// 演示页公共数据源：从原 8610 附近位置挂载
function mountDemoPages(c) {
  app = c.app; pool = c.pool; enqueueLog = c.enqueueLog; impressionMicros = c.impressionMicros;
// Prebid 演示页专用的公共只读报表（/report 需 admin；此接口形状对齐 index.html 期望，避免匿名访问 401/undefined）
app.get('/api/demo/report', async (_, res) => {
  try {
    // 2026-12-06 收口：只取演示计划（is_test=1）。此前取任意在跑计划，会把真实广告主的
    // 预算/名称公开给匿名访客；prebid-demo.html 消费的本来就是 is_test=1 的演示计划。
    const [[c]] = await pool.query('SELECT * FROM adv_campaign WHERE status=1 AND is_test=1 ORDER BY id DESC LIMIT 1');
    // 【P0 修复：报表口径】原实现把「全表 bid_win_log」的 wins/spent 套在一个具体计划上（无 WHERE），
    // 造成"平台级合计被标注成某计划"的误读（走查发现：计划 GMV=0 却平台级 ¥5.4万，漏斗 481%）。
    // 现按计划作用域 + 排除测试/不可计费行；无对应胜出行时如实返回 0，绝不拿全局合计冒充单计划。
    let wins = 0, spentMicros = 0;
    if (c && Number(c.id) > 0) {
      const [[agg]] = await pool.query(
        "SELECT COUNT(*) wins, COALESCE(SUM(price_micros),0) spent FROM bid_win_log WHERE campaign_id=? AND billable=1 AND is_test=0",
        [Number(c.id)]);
      wins = agg ? Number(agg.wins) : 0;
      spentMicros = agg ? Number(agg.spent) : 0;
    }
    res.json({
      campaign: c ? { id: c.id, name: c.name, budget: c.budget_micros, app_category: c.app_category || '' } : { id: 0, name: 'demo', budget: 0, app_category: '' },
      wins, spent_cny: spentMicros / 1e6,
      note: '按该计划作用域统计（已排除测试链路与非计费行）；平台级合计请用 /api/reports/settlement。'
    });
  } catch (e) { res.status(500).json({ error: e.message }); }
  });

  // ── 实景演示数据源（2026-10-25 演示链路升级）────────────────────────────
  // 定位：演示从"模拟数据"升级为"实景"——9 个免费产品（dellai.xyz 站群）本身已跑通
  // 「开发者变现 × 广告主投放 × 平台运营」闭环，这里把真实数据聚合成一张可核对的总览。
  // 纪律：公开只读、不含任何密钥/设备标识；每个数字可溯源（SQL 口径写在响应里）；
  //   历史流量打在已下线的旧单元 ID 上，无法按产品精确归因——如实只给"接入事实 + 平台级数据"，
  //   不按产品硬拆流量（不编造）。前端 demo.html 的实景区消费本端点。
  const SHOWCASE_PUB = 'dellai.xyz';
  const SHOWCASE_PRODUCTS = [
    { key: 'astro',    name: 'AI 星座运势 · 互动版', url: '/tool/astrology.html',    match: ['星座站'],   scene: '12 星座日运 + 速配合盘，看完广告解锁当日深度解读' },
    { key: 'aspect',   name: '星盘相位',            url: '/tool/astrology.html',    match: ['星盘相位'], scene: '本命盘相位深挖，激励位解锁「为什么 + 破局」' },
    { key: 'ziwei',    name: 'AI 紫微斗数',          url: '/tool/ziwei.html',        match: ['紫微斗数'], scene: '命盘排盘，激励位解锁格局定性 + 转运指南' },
    { key: 't2v',      name: 'AI 文生视频',          url: '/tool/image-tool.html',   match: ['美图工具'], scene: '文生视频/图片工具，激励位换生成额度' },
    { key: 'writing',  name: 'AI 写作助手',          url: '/tool/writing-assistant.html', match: ['写作助手'], scene: 'AI 文案引擎，激励位解锁多版本成稿' },
    { key: 'seochk',   name: 'AI 落地页体检',        url: '/tool/seo-check.html',    match: ['落地页体检'], scene: 'SEO/GEO 打分，激励位解锁深度整改方案' },
    { key: 'appintel', name: 'App 技术栈情报',       url: '/app-report.html',        match: ['App情报'],  scene: '查任意 App 接了哪些广告平台，横幅位变现' },
    { key: 'ecpm',     name: "eCPM′ 打分器",        url: '/tool/ecpm-score.html',   match: ['eCPM打分器'], scene: '投放前估出价，中矩形位变现' },
  ];
  app.get('/api/demo/showcase', async (_, res) => {
    try {
      const days = 7;
      // ① 单元接入事实（在跑产品 × 各自单元，全部经运营审核；家庭作业本已撤下不再列入）
      const [units] = await pool.query(
        'SELECT id, ad_unit_id, name, format, status, review_status FROM ad_units WHERE publisher=? ORDER BY id', [SHOWCASE_PUB]).catch(() => [[]]);
      const unitRows = units || [];
      const products = SHOWCASE_PRODUCTS.map(p => {
        const us = unitRows.filter(u => p.match.some(m => String(u.name || '').indexOf(m) === 0));
        return {
          key: p.key, name: p.name, url: p.url, scene: p.scene,
          units: us.map(u => ({ name: u.name, format: u.format, status: Number(u.status), review_status: u.review_status || '' })),
          units_total: us.length,
          formats: [...new Set(us.map(u => u.format))],
        };
      });
      const unmatched = unitRows.filter(u => !SHOWCASE_PRODUCTS.some(p => p.match.some(m => String(u.name || '').indexOf(m) === 0)));
      // ② 平台级真实数据（7 天 + 全史，billable 且排除测试链路——与结算报表同口径）
      const winWhere = "publisher=? AND billable=1 AND (is_test=0 OR is_test IS NULL)";
      const [[w7]] = await pool.query(
        `SELECT COUNT(*) wins, COALESCE(SUM(price_micros),0) spend FROM bid_win_log WHERE ${winWhere} AND created_at>=NOW()-INTERVAL ? DAY`, [SHOWCASE_PUB, days]).catch(() => [[]]);
      const [[wall]] = await pool.query(
        `SELECT COUNT(*) wins, COALESCE(SUM(price_micros),0) spend, MIN(created_at) first_win, MAX(created_at) last_win
           FROM bid_win_log WHERE ${winWhere}`, [SHOWCASE_PUB]).catch(() => [[]]);
      const [[pub]] = await pool.query('SELECT payout_rate FROM publishers WHERE domain=?', [SHOWCASE_PUB]).catch(() => [[]]);
      const payout = Number(pub && pub.payout_rate) || 0.70;
      // ③ 需求侧：在投计划数（真实广告主在 9 产品流量上投放）
      const [[camp]] = await pool.query('SELECT COUNT(*) n FROM adv_campaign WHERE status=1').catch(() => [[]]);
      // ④ 转化事件构成（7 天，按 event_name——深度事件是免费产品的优化语言）
      const [conv] = await pool.query(
        `SELECT COALESCE(NULLIF(c.event_name,''),'(未记录)') event_name, COUNT(*) n
           FROM conv_log c WHERE c.type='conversion' AND c.created_at>=NOW()-INTERVAL ? DAY
          GROUP BY event_name ORDER BY n DESC LIMIT 10`, [days]).catch(() => [[]]);
      // ⑤ AI 特征覆盖率（引擎评估的数据底座，与晨报巡检同口径）
      let aiCover = null;
      try {
        const [[cv]] = await pool.query(
          `SELECT COUNT(*) wins, COALESCE(SUM(f.imp_id IS NOT NULL),0) covered
             FROM bid_win_log w LEFT JOIN bid_win_ai_feature f ON f.imp_id=w.imp_id
            WHERE w.billable=1 AND (w.is_test=0 OR w.is_test IS NULL) AND w.created_at>=NOW()-INTERVAL ? DAY`, [days]);
        if (cv && Number(cv.wins) > 0) aiCover = { wins: Number(cv.wins), covered: Number(cv.covered), rate: +(Number(cv.covered) / Number(cv.wins) * 100).toFixed(1) };
      } catch (e) {}
      // ⑥ 分形态实景（2026-11-03 真实运营轮）：AI 原生位 vs 传统形态的真实成交对比。
      // 此前 showcase 只有平台级聚合——开发者演示页"AI 原生有什么不一样"只能靠文字叙事，
      // 页面上拿不出数字。这里是公开只读聚合（billable 且排除测试，与结算报表同口径）。
      const [byfmt] = await pool.query(
        `SELECT ad_format, COUNT(*) wins, COALESCE(SUM(price_micros),0) spend,
                COALESCE(SUM(traffic_class='human'),0) human_wins, MAX(created_at) last_win
           FROM bid_win_log WHERE ${winWhere} AND created_at>=NOW()-INTERVAL ? DAY
          GROUP BY ad_format ORDER BY wins DESC LIMIT 24`, [SHOWCASE_PUB, days]).catch(() => [[]]);
      const spend7 = (Number(w7 && w7.spend) || 0) / 1e6;   // price_micros → 元
      res.json({
        ok: true,
        generated_at: new Date().toISOString(),
        products, unmatched_units: unmatched.map(u => u.name),
        platform: {
          units_total: unitRows.length,
          units_live: unitRows.filter(u => Number(u.status) === 1).length,
          campaigns_active: Number(camp && camp.n) || 0,
          wins_7d: Number(w7 && w7.wins) || 0,
          spend_7d_cny: +spend7.toFixed(4),
          publisher_revenue_7d_cny: +(spend7 * payout).toFixed(4),
          payout_rate: payout,
          wins_total: Number(wall && wall.wins) || 0,
          spend_total_cny: +((Number(wall && wall.spend) || 0) / 1e6).toFixed(4),
          loop_days: (wall && wall.first_win) ? Math.max(1, Math.ceil((Date.now() - new Date(wall.first_win).getTime()) / 86400000)) : 0,
          first_win: wall && wall.first_win, last_win: wall && wall.last_win,
          conv_events_7d: (conv || []).map(r => ({ event_name: r.event_name, n: Number(r.n) })),
          ai_feature_cover: aiCover,
          by_format_7d: (byfmt || []).map(r => ({
            format: r.ad_format, wins: Number(r.wins) || 0,
            spend_cny: +((Number(r.spend) || 0) / 1e6).toFixed(4),
            human_wins: Number(r.human_wins) || 0, last_win: r.last_win,
          })),
        },
        caliber: {
          wins: 'bid_win_log billable=1 且排除 is_test（与结算报表同口径）',
          publisher_revenue: '消耗 × payout_rate（developers 结算分成口径）',
          conv_events: 'conv_log type=conversion 按 event_name 分组（event_name 于 2026-10-25 起落库）',
          note: '历史流量打在已下线的旧单元 ID 上，无法按产品精确归因——产品卡只展示接入事实，流量数据只给平台级，不编造',
        },
      });
    } catch (e) { res.status(500).json({ error: e.message }); }
  });

  // 演示保底填充：官方演示页（index.html 等）在无真实需求时也写一条 win 到 bid_win_log，
  // 让「分媒体方明细（SSP 全局）」与 /api/demo/report（两者都读 bid_win_log）口径一致，避免空表。
  app.post('/api/demo/win', async (req, res) => {
  try {
  const b = req.body || {};
  // 不传来源 = 没打标 = unknown（2026-11-17）：这是演示保底填充，不是竞价赢来的，
  // 绝不能标 real-db-reallog —— 那正是 2026-11-12 那次“合成数据冒充真实回流”的形状。
  enqueueLog('win', [Number(b.cid) || 1, Number(b.crid) || 1, String(b.impid || ('demo-' + Date.now())),
    String(b.reqid || ('req-' + Date.now())), impressionMicros(b.price_micros || 1000000), 'dellai.xyz',
    String(b.consent || ''), String(b.feat || ''), null /* feat_ml */, String(b.ad_unit_id || ''), String(b.device_type || ''),
    String(b.country || ''), String(b.ad_format || 'banner'), String(b.os || ''), String(b.device_model || ''), String(b.device_id || ''), 1, 1, String(b.product_key || '').slice(0, 64),
    null /* partner */, null /* traffic_class */, null /* nn_ctr_raw */, null /* nn_cvr_raw */]); // is_test=1 + billable=1：demo 保底填充，不计入真实收入/曝光报表
  res.json({ ok: true });
  } catch (e) { res.status(500).json({ error: e.message }); }
  });
}

module.exports = { mountAccounts, mountConsole, mountDemoPages, demoAccountsEnabled, ensureDemoAccounts };
