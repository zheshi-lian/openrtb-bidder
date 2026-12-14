/* routes_product_events.js —— 免费产品埋点平台化（2026-10-27）
 *
 * 为什么替换 routes_ops.js 的 JSONL 方案：
 *   旧方案（/api/track/event → data/analytics/*.jsonl）是"产品自己的账本"，
 *   平台后台看不到、开发者后台看不到，无法验证"注册应用 → 创建版位 → 变现 → 产品数据"的闭环。
 *   新方案把产品事件并入平台主库（MySQL app_event 表），与应用注册（/api/apps）、
 *   版位（ad_units.app_id）、产品键（product_key）挂在同一套媒体身份下：
 *   页面用 publishable_key（pk_，本就设计为"只可埋点"的公开钥匙）上报，
 *   开发者与管理员在平台报表里直接看 漏斗 × 收入。
 *
 * 端点：
 *   GET  /api/apps/telemetry/config?domain=&app=   公开：下发 publishable_key + 应用解析/自动注册
 *   POST /api/apps/telemetry/events                批量上报（X-Api-Key: pk_）
 *   GET  /api/apps/telemetry/report?days=7         媒体（Bearer/服务端密钥）与管理员的漏斗×收入报表
 *
 * 事件口径（funnel 分类，跨产品统一）：
 *   view     page_view / return_visit / *_boot / *_open
 *   generate generate_* / t2v_generate / *_submitted
 *   unlock   unlock_* / rewarded_* / *_deep_unlocked / *_ad_* / ad_fallback
 *   share    share*
 *   engage   card_flip / actions_done / streak_*（互动·完成·回访信号，2026-10-28 星座重构新增）
 *   outbound outbound_click / product_click / cta_click
 *   other    其余
 *
 * 隐私：不存原始 IP（sha256 前 16 位），props 只收扁平字符串/数字，单值截断 200 字符。
 */
'use strict';

const crypto = require('crypto');
const aiRef = require('./ai_ref_sources');

const APP_RE = /^[a-z0-9][a-z0-9_-]{1,47}$/;
const EVENT_RE = /^[a-z0-9_]{1,48}$/;
const MAX_BATCH = 40;
const MAX_BODY = 16 * 1024;
const WINDOW = 60 * 1000;
const MAX_PER_WINDOW = 240;

// 产品键 → 应用名（与 routes_astro_relay.js 的 PLACEMENTS pk 对齐；pk=image 即文生视频）
const PK_TO_APP = {
  image: 't2v', astrology: 'astrology', astrology_seo: 'astrology-seo',
  ziwei: 'ziwei', tarot: 'tarot', writing: 'writing', homework: 'homework',
  'seo-check': 'seo-check', 'app-report': 'app-report', ecpm: 'ecpm-score',
};

function funnelOf(event) {
  const e = String(event || '');
  if (/^publish_/.test(e)) return 'share';   // 2026-10-28 写作助手发布台：publish_copy/image/open/mail 归分享桶（须先于 _open$ 的 view 规则）
  if (e === 'page_view' || e === 'return_visit' || /_boot$|_open$/.test(e)) return 'view';
  if (/^generate_|^t2v_generate|_submitted$/.test(e)) return 'generate';
  if (/^unlock|_deep_unlocked$|^rewarded_|_ad_fallback$|^t2v_ad_|^seochk_unlock|^homework_unlock|^writing_unlock|^compat_/.test(e)) return 'unlock';
  if (/^share/.test(e)) return 'share';
  if (e === 'card_flip' || e === 'actions_done' || /^streak_/.test(e)) return 'engage';
  if (e === 'outbound_click' || e === 'product_click' || e === 'cta_click') return 'outbound';
  return 'other';
}

function ipOf(req) {
  const xf = String(req.headers['x-forwarded-for'] || '').split(',')[0].trim();
  return xf || req.ip || (req.socket && req.socket.remoteAddress) || 'unknown';
}

function deviceOf(ua) {
  const s = String(ua || '').toLowerCase();
  const mobile = /iphone|android|ipad|mobile/.test(s);
  const browser = /edg\//.test(s) ? 'edge' : /chrome\//.test(s) ? 'chrome'
    : /safari\//.test(s) ? 'safari' : /firefox\//.test(s) ? 'firefox' : 'other';
  return { device: mobile ? 'mobile' : 'desktop', browser };
}

function cleanProps(p) {
  const out = {};
  if (!p || typeof p !== 'object' || Array.isArray(p)) return out;
  let n = 0;
  for (const k of Object.keys(p)) {
    if (n >= 20) break;
    if (!/^[a-zA-Z0-9_]{1,32}$/.test(k)) continue;
    const v = p[k];
    if (typeof v === 'number' && Number.isFinite(v)) out[k] = v;
    else if (typeof v === 'boolean') out[k] = v;
    else if (typeof v === 'string') out[k] = v.slice(0, 200);
    else continue;
    n += 1;
  }
  return out;
}

function dayStr(d) { return new Date(d || Date.now()).toISOString().slice(0, 10); }

/* 批次重试幂等键（2026-11-11）：track.js 发送失败时保留整批重试，若服务端已落库但
 * 响应丢失，重试会把同一批事件再插一遍。故每个事件带稳定 eid（重试复用同一对象），
 * 服务端据此算出 event_key 走唯一约束；老客户端无 eid 时用 sid|ts|event|path 回落，
 * 两者皆无则不去重（保持旧行为，不误伤真实重复行为）。 */
function eventKeyOf(publisher, appName, sid, ev) {
  const eid = String((ev && ev.eid) || '');
  if (/^[a-z0-9_-]{6,64}$/.test(eid)) {
    return crypto.createHash('md5').update(publisher + '|' + eid).digest('hex');
  }
  const ts = String((ev && ev.ts) || '');
  if (!ts) return null;
  return crypto.createHash('md5').update([
    publisher, appName, sid, ts,
    String((ev && ev.event) || ''), String((ev && ev.path) || ''),
  ].join('|')).digest('hex');
}

// ── 自有获客渠道归因（2026-10-30）──────────────────────────────────────
// 缺口：此前平台能帮广告主把 UTM 归因做得很细（attrib_click），但 dellai.xyz 自己的
// 官网/工具页落地时既不产生也不落库 UTM —— 公域投放后答不了「哪个渠道带来了注册」。
// track.js 现在解析 ?utm_* 并以「首次触点」随每批上报带出，这里落进 app_event。
const UTM_FIELDS = ['utm_source', 'utm_medium', 'utm_campaign', 'utm_term', 'utm_content'];
function pickUtm(u) {
  const o = { utm_source: '', utm_medium: '', utm_campaign: '', utm_term: '', utm_content: '' };
  if (u && typeof u === 'object' && !Array.isArray(u)) {
    for (const k of UTM_FIELDS) {
      const v = String(u[k] || '').trim();
      if (v) o[k] = v.slice(0, 64);
    }
  }
  return o;
}

module.exports = function register(ctx) {
  const { app, pool, security, publisherOrApiKey, requireSecretKey, normalizeDomain } = ctx || {};
  if (!app || !pool) throw new Error('[routes_product_events] missing ctx');
  const anticheat = require('./anticheat');

  let tableReady = null;
  function ensureTable() {
    if (!tableReady) {
      tableReady = pool.query(`CREATE TABLE IF NOT EXISTS app_event (
        id BIGINT AUTO_INCREMENT PRIMARY KEY,
        publisher VARCHAR(128) NOT NULL DEFAULT '',
        app VARCHAR(64) NOT NULL DEFAULT '',
        app_id INT NOT NULL DEFAULT 0,
        event VARCHAR(48) NOT NULL DEFAULT '',
        funnel VARCHAR(16) NOT NULL DEFAULT '',
        sid VARCHAR(48) NOT NULL DEFAULT '',
        path VARCHAR(200) NOT NULL DEFAULT '',
        ref VARCHAR(200) NOT NULL DEFAULT '',
        device VARCHAR(12) NOT NULL DEFAULT '',
        browser VARCHAR(12) NOT NULL DEFAULT '',
        ip16 CHAR(16) NOT NULL DEFAULT '',
        props JSON NULL,
        day DATE NOT NULL,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        event_key CHAR(32) NULL DEFAULT NULL,
        UNIQUE KEY uk_pe_event_key (event_key),
        INDEX idx_pe_pub_day (publisher, day),
        INDEX idx_pe_pub_app_day (publisher, app, day),
        INDEX idx_pe_sid (sid)
      )`).then(() => ensureUtmCols()).then(() => {}).catch(e => { tableReady = null; throw e; });
    }
    return tableReady;
  }
  // app_event 补 UTM 列（幂等 ALTER：老库没有这几列也不报错，加过就忽略 duplicate column）
  let utmReady = null;
  function ensureUtmCols() {
    if (!utmReady) {
      const cols = [
        ['utm_source', "VARCHAR(64) NOT NULL DEFAULT ''"],
        ['utm_medium', "VARCHAR(64) NOT NULL DEFAULT ''"],
        ['utm_campaign', "VARCHAR(64) NOT NULL DEFAULT ''"],
        ['utm_term', "VARCHAR(64) NOT NULL DEFAULT ''"],
        ['utm_content', "VARCHAR(64) NOT NULL DEFAULT ''"],
        ['landing', "VARCHAR(200) NOT NULL DEFAULT ''"],
        // 真人/代理流量分类（2026-11-01）：服务端按 UA 轻量判定（anticheat.classifyUaTraffic），
        // 与竞价侧 bid_win_log.traffic_class 同名同口径；机器流量过半时代，媒体/平台侧也需要看到真人占比。
        ['traffic_class', "VARCHAR(16) NOT NULL DEFAULT 'unknown'"],
        // 幂等键：前端失败重试会整批重发，服务端必须能认出「同一条事件」。
        // 历史行 event_key 全为 NULL，MySQL 唯一索引允许多个 NULL，老数据不受影响。
        ['event_key', 'CHAR(32) NULL DEFAULT NULL']
      ];
      utmReady = (async () => {
        for (const [c, ddl] of cols) await pool.query(`ALTER TABLE app_event ADD COLUMN ${c} ${ddl}`).catch(() => {});
        await pool.query('ALTER TABLE app_event ADD INDEX idx_pe_utm (publisher, utm_source, day)').catch(() => {});
        await pool.query('ALTER TABLE app_event ADD UNIQUE INDEX uk_pe_event_key (event_key)').catch(() => {});
      })();
    }
    return utmReady;
  }
  ensureTable().catch(e => console.warn('[product_events] init table:', e.message));

  // ── 应用解析：注册过的直接用；没注册的自动落一行（status=1，platform=web），
  //    保证页面先上线也不会丢数据；开发者后台 /pub-apps.html 里能看到并补全信息。
  async function resolveApp(pub, appName) {
    const [[row]] = await pool.query('SELECT id,name,status FROM apps WHERE publisher=? AND name=? LIMIT 1', [pub, appName]);
    if (row) return row;
    try {
      const [r] = await pool.query("INSERT INTO apps (publisher,platform,bundle,name,status) VALUES (?,'web',?, ?,1)",
        [pub, pub + ':' + appName, appName]);
      return { id: r.insertId, name: appName, status: 1 };
    } catch (e) {
      const [[again]] = await pool.query('SELECT id,name,status FROM apps WHERE publisher=? AND name=? LIMIT 1', [pub, appName]);
      if (again) return again;
      throw e;
    }
  }

  // ── ① 公开配置：页面拿 publishable_key（只可埋点），顺带确认应用归属 ──
  app.get('/api/apps/telemetry/config', async (req, res) => {
    try {
      const rawHost = String(req.query.domain || req.headers['x-forwarded-host'] || req.headers.host || '');
      let dom = normalizeDomain(rawHost);
      // 2026-11-20 走查修复：本机地址（127.0.0.1/localhost）没有 publisher 记录 → pk_ 永远
      // 拿不到（retry 3 次后静默放弃）→ 本机走查/验证流量的事件从未落库——app_event 里
      // internal 流量长期全缺失，"埋点已平台化"的走查验证一直是假象。本机地址回退到
      // 自有主域（PUBLIC_BASE，事件记到自有站点名下）：走查数据自此可见，线上域名不受影响。
      const SELF_DOMAIN = normalizeDomain(process.env.PUBLIC_BASE || 'https://dellai.xyz');
      if (/^(127\.0\.0\.1|localhost|\[::1\]|::1|0\.0\.0\.0)(:\d+)?$/i.test(rawHost.trim())) dom = SELF_DOMAIN;
      const appName = String(req.query.app || '').toLowerCase();
      if (!dom) return res.status(400).json({ ok: false, error: 'domain required' });
      if (!APP_RE.test(appName)) return res.status(400).json({ ok: false, error: 'bad app name' });
      const [[p]] = await pool.query('SELECT domain,publishable_key FROM publishers WHERE domain=?', [dom]);
      if (!p) return res.status(404).json({ ok: false, error: 'publisher not found', domain: dom });
      const a = await resolveApp(p.domain, appName);
      res.set('Cache-Control', 'public, max-age=60');
      res.json({ ok: true, domain: p.domain, app: appName, app_id: a.id, publishable_key: p.publishable_key || '' });
    } catch (e) { res.status(500).json({ ok: false, error: e.message }); }
  });

  // ── ② 批量上报：pk_ 鉴权（publishable_key 本就出现在页面里，泄露无害）──
  const buckets = new Map();
  function rateOk(ip) {
    const now = Date.now();
    let b = buckets.get(ip);
    if (!b || b.reset <= now) { b = { n: 0, reset: now + WINDOW }; buckets.set(ip, b); }
    b.n += 1;
    if (buckets.size > 20000) for (const [k, v] of buckets) if (v.reset <= now) buckets.delete(k);
    return b.n <= MAX_PER_WINDOW;
  }

  app.post('/api/apps/telemetry/events', async (req, res) => {
    try {
      // 2026-10-27 修：track.js（平台化版）把 publishable_key 放在 body.key 批量上报，本端点此前只认
      // x-api-key 头 / query.key → 每一批发送都被 401，app_event 永远空表且无任何告警。
      // 三处都收（body 优先级最后，避免与既有调用方冲突）——这是埋点平台化的上线断点。
      const b0 = req.body || {};
      const key = String(req.headers['x-api-key'] || req.query.key || b0.key || '').trim();
      if (!/^pk_/.test(key)) return res.status(401).json({ ok: false, error: 'publishable_key required (pk_)' });
      const ip = ipOf(req);
      if (!rateOk(ip)) return res.status(429).json({ ok: false, error: 'too many requests' });

      const b = b0;
      if (Buffer.byteLength(JSON.stringify(b)) > MAX_BODY) return res.status(413).json({ ok: false, error: 'body too large' });
      const appName = String(b.app || '').toLowerCase();
      if (!APP_RE.test(appName)) return res.status(400).json({ ok: false, error: 'bad app name' });
      const events = Array.isArray(b.events) ? b.events.slice(0, MAX_BATCH) : [];
      if (!events.length) return res.status(400).json({ ok: false, error: 'empty batch' });

      const [[p]] = await pool.query('SELECT domain FROM publishers WHERE publishable_key=? LIMIT 1', [key]);
      if (!p) return res.status(401).json({ ok: false, error: 'unknown publishable_key' });
      const a = await resolveApp(p.domain, appName);

      const dev = deviceOf(req.headers['user-agent']);
      // 2026-12-05：自测/内部流量打标优先于 UA 判定。track.js 带 ?internal=1 的浏览器
      // 与服务端看来完全正常的 Chrome 无法区分（实测 30 天 488 PV 中 318 来自一个这样的
      // 浏览器），只能由前端显式声明。内部流量不进「真人流量」分子。
      const trafficClass = b.internal === true ? 'internal' : anticheat.classifyUaTraffic(req.headers['user-agent']);
      const ip16 = crypto.createHash('sha256').update((process.env.TRACK_SALT || 'applink-ops-v1') + '|' + ip).digest('hex').slice(0, 16);
      const sid = String(b.sid || '').slice(0, 48);
      const today = dayStr();
      const ft = pickUtm(b.utm);                       // 首次触点（track.js 批次级带出）
      const ftRef = String(b.ft_ref || '').slice(0, 200);  // 首次触点 referrer（track.js 批次级带出）
      const landing = String(b.landing || '').slice(0, 200);
      // 2026-11-12 修：AI 助手外链常带 rel=noreferrer 或经中转，逐事件 document.referrer 为空，
      // 但 track.js 把首次触点 referrer 存进了批次级 ft_ref。以前服务端只取 b.landing、不落 ft_ref，
      // 首触来源就此丢失 → 周报「AI 引荐会话」结构性恒为 0。这里做两件事：
      //   ① ref 列在逐事件 ref 为空时用 ft_ref 兜底；
      //   ② utm_source 为空时按 referrer 反推 AI 来源（ai:xxx），无法判定则留空，绝不编造。
      const rows = [];
      for (const ev of events) {
        const name = String((ev && ev.event) || '').toLowerCase();
        if (!EVENT_RE.test(name)) continue;
        const evRef = String((ev && ev.ref) || '').slice(0, 200);
        const refFinal = evRef || ftRef;
        const utmSourceFinal = ft.utm_source || aiRef.aiUtmFromRef(refFinal);
        rows.push([p.domain, appName, a.id, name, funnelOf(name), sid,
          String((ev && ev.path) || '').slice(0, 200),
          refFinal,
          dev.device, dev.browser, ip16,
          JSON.stringify(cleanProps(ev && ev.props)), today,
          utmSourceFinal, ft.utm_medium, ft.utm_campaign, ft.utm_term, ft.utm_content, landing, trafficClass,
          eventKeyOf(p.domain, appName, sid, ev)]);
      }
      if (!rows.length) return res.json({ ok: true, accepted: 0 });
      await ensureTable();
      // 重复批次只跳过、不报错：客户端收到 ok:true 才出队；其它写入错误仍抛 500 触发重试。
      const [ins] = await pool.query(
        'INSERT INTO app_event (publisher,app,app_id,event,funnel,sid,path,ref,device,browser,ip16,props,day,' +
        'utm_source,utm_medium,utm_campaign,utm_term,utm_content,landing,traffic_class,event_key) VALUES ?' +
        ' ON DUPLICATE KEY UPDATE event_key=event_key',
        [rows]);
      // accepted 保持旧语义＝本批合法事件数（重试命中唯一键时不新增行，但请求确实被处理了）。
      // db_affected 仅供诊断：MySQL 对 no-op 的 ON DUPLICATE KEY UPDATE 计数口径随版本而异，
      // 绝不能拿它当「新增行数」对外报，否则又是一个会漂移的假数字。
      res.json({ ok: true, accepted: rows.length, db_affected: Number(ins.affectedRows) || 0 });
    } catch (e) { res.status(500).json({ ok: false, error: e.message }); }
  });

  // ── ③ 报表：媒体看自己（Bearer / 服务端密钥），管理员可带 ?publisher= 看任意媒体 ──
  app.get('/api/apps/telemetry/report', publisherOrApiKey, requireSecretKey, async (req, res) => {
    try {
      const isAdmin = req.account && req.account.t === 'admin';
      const pub = isAdmin
        ? String(req.query.publisher || '').trim()
        : (req.account.t === 'publisher' ? req.account.s : String(req.query.publisher || '').trim());
      if (!pub) return res.status(400).json({ ok: false, error: 'publisher required' });
      const days = Math.min(90, Math.max(1, parseInt(req.query.days, 10) || 7));
      const appFilter = String(req.query.app || '').toLowerCase();

      const since = new Date(Date.now() - days * 86400000).toISOString().slice(0, 10);
      const cond = appFilter
        ? 'WHERE publisher=? AND day>=? AND app=?'
        : 'WHERE publisher=? AND day>=?';
      const args = appFilter ? [pub, since, appFilter] : [pub, since];

      // 报表口径（2026-12-05）：自测/内部流量（traffic_class='internal'）不进任何对外读数。
      // 目前只靠前端显式 ?internal=1 打标；历史行没有标记，所以历史均值仍含自测，看趋势要看标记之后。
      const condReal = cond + " AND traffic_class<>'internal'";
      // rewarded_granted 与 *_deep_unlocked 两条事件，按事件数会把解锁率算成 >100%。
      const [funnel] = await pool.query(`
        SELECT app,
          SUM(event='page_view') pv,
          COUNT(DISTINCT CASE WHEN event='page_view' THEN sid END) sessions,
          COUNT(DISTINCT CASE WHEN funnel='generate' THEN sid END) gen_start,
          COUNT(DISTINCT CASE WHEN funnel='generate' AND (event='generate_success' OR event='t2v_generate_success') THEN sid END) gen_ok,
          -- 2026-10-27 修：报表统计字面量 unlock_click，而页面真实埋点是 seochk_unlock_click/homework_unlock_click
          -- → 解锁率恒为空。三个字面量都计入（保留裸 unlock_click 兼容潜在旧埋点）。
          COUNT(DISTINCT CASE WHEN event IN ('unlock_click','seochk_unlock_click','homework_unlock_click') THEN sid END) unlock_click,
          COUNT(DISTINCT CASE WHEN event='rewarded_granted' OR event='unlock_success' OR event LIKE '%\\_deep\\_unlocked' THEN sid END) unlock_ok,
          COUNT(DISTINCT CASE WHEN funnel='share' THEN sid END) share_click,
          COUNT(DISTINCT CASE WHEN funnel='share' AND (event='share_success' OR event='share') THEN sid END) share_ok,
          -- 2026-10-28 星座重构：互动深度口径（翻牌/行动卡完成/连续打卡），按去重会话
          COUNT(DISTINCT CASE WHEN event='card_flip' THEN sid END) flip_sess,
          COUNT(DISTINCT CASE WHEN event='actions_done' THEN sid END) done_sess,
          COUNT(DISTINCT CASE WHEN event='streak_day' THEN sid END) streak_sess,
          COUNT(*) events
        FROM app_event ${condReal} GROUP BY app ORDER BY pv DESC`, args);

      // 日级活跃（趋势）
      const [daily] = await pool.query(`
        SELECT day, app, COUNT(DISTINCT CASE WHEN event='page_view' THEN sid END) sessions,
          SUM(funnel='generate' AND (event='generate_success' OR event='t2v_generate_success')) gen_ok
        FROM app_event ${condReal} GROUP BY day, app ORDER BY day DESC, app`, args).catch(() => [[]]);

      // 广告收入：按产品键（bid_win_log）→ 映射回应用名
      const [rev] = await pool.query(`
        SELECT product_key, SUM(price_micros) micros, COUNT(*) wins
        FROM bid_win_log
        WHERE publisher=? AND billable=1 AND (is_test=0 OR is_test IS NULL) AND product_key<>'' AND created_at>=?
        GROUP BY product_key`, [pub, since + ' 00:00:00']);
      const revByApp = {};
      for (const r of rev) {
        const appName2 = PK_TO_APP[String(r.product_key)] || String(r.product_key);
        revByApp[appName2] = (revByApp[appName2] || 0) + Number(r.micros || 0);
      }

      // 应用清单（注册状态）
      const [apps] = await pool.query('SELECT id,name,platform,bundle,status,created_at FROM apps WHERE publisher=? ORDER BY id', [pub]);

      // ── R5（2026-10-30）：星门 → 广告 同源漏斗 ─────────────────────────
      // play-next 星门点击（product_click，props.product=落地产品键）之后 30 分钟内，
      // 该产品广告位的计费胜出行数。口径是【方向性漏斗】不是强归因：同产品、同时间窗，
      // 不做跨设备/用户级匹配——目的是让"自然互推效果"与"广告矩阵"在同一张表可比。
      // props 里没有 product 的历史行归入 '(未标注)'，不丢弃（宁可见到再修埋点）。
      const [stargate] = await pool.query(`
        SELECT COALESCE(JSON_UNQUOTE(JSON_EXTRACT(props,'$.product')),'(未标注)') pk,
          COUNT(*) clicks,
          SUM(EXISTS(SELECT 1 FROM bid_win_log w
            WHERE w.product_key = COALESCE(JSON_UNQUOTE(JSON_EXTRACT(app_event.props,'$.product')),'')
              AND w.publisher = app_event.publisher
              AND w.is_test = 0 AND w.billable = 1
              AND w.created_at BETWEEN app_event.created_at AND app_event.created_at + INTERVAL 30 MINUTE)) win30
        FROM app_event
        WHERE event='product_click' AND publisher=? AND created_at>=? AND traffic_class<>'internal'
        GROUP BY pk ORDER BY clicks DESC`, [pub, since + ' 00:00:00']).catch(() => []);

      // ── 站内推广位（house ad）读数（2026-12-05）────────────────────────
      // 口径：一个版位同时渲染 2 条创意，house_ad_view 按创意计，所以 exposures 会约等于
      // 版位曝光 × 2；做 CTR 分母用 exp_unique（同 sid+path+product 只算一次），
      // 否则一页两次曝光把 CTR 压成一半。clicks 只认 props.from='house-ad'，
      // 不和 play-next / tool-cta 的门点击混算。
      const [ha] = await pool.query(`
        SELECT app,
          SUM(event='house_ad_view') exposures,
          COUNT(DISTINCT CASE WHEN event='house_ad_view'
            THEN CONCAT(sid,'|',path,'|',COALESCE(JSON_UNQUOTE(JSON_EXTRACT(props,'$.product')),'')) END) exp_unique,
          SUM(event='product_click' AND JSON_UNQUOTE(JSON_EXTRACT(props,'$.from'))='house-ad') clicks
        FROM app_event ${condReal} GROUP BY app HAVING exposures>0 OR clicks>0`, args).catch(() => [[]]);

      const rows = funnel.map(f => {
        const micros = revByApp[f.app] || 0;
        const cny = micros / 1e6;
        const sessions = Number(f.sessions) || 0;
        return {
          app: f.app, pv: Number(f.pv) || 0, sessions,
          gen_start: Number(f.gen_start) || 0, gen_ok: Number(f.gen_ok) || 0,
          unlock_click: Number(f.unlock_click) || 0, unlock_ok: Number(f.unlock_ok) || 0,
          share_click: Number(f.share_click) || 0, share_ok: Number(f.share_ok) || 0,
          flip_sess: Number(f.flip_sess) || 0, done_sess: Number(f.done_sess) || 0,
          streak_sess: Number(f.streak_sess) || 0,
          events: Number(f.events) || 0,
          ad_revenue_cny: Math.round(cny * 10000) / 10000,
          rev_per_session_cny: sessions ? Math.round(cny / sessions * 10000) / 10000 : 0,
        };
      });
      // ── 渠道维度（2026-10-30）：公域投放后要能回答「哪个渠道/哪条计划带来了注册」 ──
      // 口径说明：utm_* 是【首次触点】（track.js 存 localStorage，跨会话保留），
      // 所以同一访客后续所有事件都归到第一次来的渠道上，不重复计数。
      const [chan] = await pool.query(`
        SELECT COALESCE(NULLIF(utm_source,''),'(direct)') src,
          COALESCE(NULLIF(utm_medium,''),'(none)') med,
          COALESCE(NULLIF(utm_campaign,''),'(none)') camp,
          COUNT(DISTINCT CASE WHEN event='page_view' THEN sid END) sessions,
          SUM(event='signup') signups,
          SUM(funnel='generate' AND (event='generate_success' OR event='t2v_generate_success')) gen_ok
        FROM app_event ${condReal}
        GROUP BY src, med, camp ORDER BY sessions DESC, signups DESC LIMIT 50`, args).catch(() => [[]]);

      res.json({ ok: true, publisher: pub, days, since, apps, rows,
        channels: (chan || []).map(c => ({
          utm_source: c.src, utm_medium: c.med, utm_campaign: c.camp,
          sessions: Number(c.sessions) || 0,
          signups: Number(c.signups) || 0,
          gen_ok: Number(c.gen_ok) || 0
        })),
        stargate: (stargate || []).map(s => ({ product: s.pk, clicks: Number(s.clicks) || 0, ad_wins_30m: Number(s.win30) || 0 })),
        house_ad: (ha || []).map(h => {
          const uniq = Number(h.exp_unique) || 0, clicks = Number(h.clicks) || 0;
          return {
            app: h.app, exposures: Number(h.exposures) || 0, exp_unique: uniq, clicks,
            // 样本门：曝光 <20 不出比率，1/1 也是 100%
            ctr: uniq >= 20 ? Math.round(clicks / uniq * 1000) / 1000 : null
          };
        }),
        daily: (daily || []).map(d => ({ day: d.day, app: d.app, sessions: Number(d.sessions) || 0, gen_ok: Number(d.gen_ok) || 0 })) });
    } catch (e) { res.status(500).json({ ok: false, error: e.message }); }
  });
};

// 供回归断言复用纯函数（不改变 register 的默认导出）
module.exports.eventKeyOf = eventKeyOf;
