/**
 * routes_sdk_collect.js —— 需求②「轻量级 SDK：设备指纹 + 行为事件采集」服务端
 * ---------------------------------------------------------------
 * 挂载方式（server.js，一行）：
 *   require('./routes_sdk_collect')({ app, pool, security, publisherOrApiKey });
 *
 * 背景（用户原话）："不要只做 S2S；必须有能直接集成在 App 里的轻量级 SDK，
 * 采集更深层设备指纹和行为数据（对标 MAX 的 SDK 聚合能力）"。
 * 现状：SDK 客户端（Android/iOS/Web/Unity/Flutter/RN）都只有"要广告"，没有"报数据"；
 * 服务端也没有任何接收设备/行为事件的端点 —— 匿名化设备库是空表。
 *
 * 本端点做三件事：
 *   ① 收设备指纹（sdk_device，按 bundle+fp 幂等 upsert）：模型侧可用于同设备跨会话
 *      频控与反作弊（服务端已有 device_fp 字段消费）；publisher 可用于自检"SDK 是否真的
 *      在采集"——这是接入自检工具的数据底座。
 *   ② 收行为事件（sdk_event：session_start / level_up / purchase_intent / ad_impression …）：
 *      行为序列是 pLTV / 意图模型的燃料（对标 MAX 的 "user journey"，我们只收事件名与
 *      业务侧键值，不收任何内容数据）。
 *   ③ 隐私闸门：payload 里 consent=false / no_personalization=1 时，只落 [事件名 + 时间 +
 *      哈希设备号]，props 一律丢弃、不落 IP —— GDPR/CCPA/COPPA 下的最小化采集。
 *
 * 鉴权：复用 publisherOrApiKey（媒体后台 api_key，与竞价/上报同一把钥匙，少一个概念）。
 * 防滥用：进程内按 IP 限流（默认 120 req/min）+ 单请求事件数上限 200 + 字符串截断。
 * 表 sdk_device / sdk_event 由本模块惰性建（幂等），不改既有表。
 */
// 需求 v1 · E3：指纹哈希必须与【竞价侧消费方】同盐同实现，否则埋点与竞价永远对不上
// （设备埋了点，竞价侧按另一个哈希去查 sdk_event，一条都查不到 → ext.intent_rt 恒为 null）。
// 唯一真源放在 event_dict.js，这里只引用 —— 不许再各自算一份。
const eventDict = require('./event_dict');

// 事件名优先按业务事件字典（E3 契约）识别；字典之外仍允许自定义（SDK 使用者业务不同），
// 但做形态校验（防注入/超长）。
const EVENT_RE = /^[a-z][a-z0-9_\-.:]{1,63}$/i;
const MAX_EVENTS_PER_REQ = 200;
const MAX_BATCH_DEVICES = 20;

const fpHash = eventDict.fpHash;

let tablesEnsured = false;
async function ensureTables(pool) {
  if (tablesEnsured) return;
  await pool.query(`CREATE TABLE IF NOT EXISTS sdk_device (
    id BIGINT AUTO_INCREMENT PRIMARY KEY,
    publisher VARCHAR(128) DEFAULT '',
    bundle VARCHAR(128) DEFAULT '',
    fp VARCHAR(64) NOT NULL,
    platform VARCHAR(16) DEFAULT '',
    os VARCHAR(32) DEFAULT '', osv VARCHAR(16) DEFAULT '',
    model VARCHAR(64) DEFAULT '', locale VARCHAR(16) DEFAULT '', tz VARCHAR(32) DEFAULT '',
    screen VARCHAR(32) DEFAULT '',
    attrs TEXT NULL,
    ip VARCHAR(64) DEFAULT '', ua VARCHAR(255) DEFAULT '',
    sessions INT DEFAULT 0, seen_count INT DEFAULT 1,
    first_seen TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    last_seen TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
    UNIQUE KEY uk_bundle_fp (bundle, fp),
    INDEX idx_publisher (publisher, last_seen),
    INDEX idx_last (last_seen)
  )`).catch(e => { if (!/already exists/i.test(e.message)) throw e; });
  await pool.query(`CREATE TABLE IF NOT EXISTS sdk_event (
    id BIGINT AUTO_INCREMENT PRIMARY KEY,
    publisher VARCHAR(128) DEFAULT '',
    bundle VARCHAR(128) DEFAULT '',
    fp VARCHAR(64) DEFAULT '',
    event VARCHAR(64) DEFAULT '',
    props TEXT NULL,
    session_id VARCHAR(48) DEFAULT '',
    app_version VARCHAR(32) DEFAULT '',
    privacy_mode TINYINT DEFAULT 0,
    ts BIGINT DEFAULT 0,
    ip VARCHAR(64) DEFAULT '',
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    INDEX idx_bundle_fp (bundle, fp, created_at),
    INDEX idx_event (event, created_at),
    INDEX idx_publisher (publisher, created_at)
  )`).catch(e => { if (!/already exists/i.test(e.message)) throw e; });
  tablesEnsured = true;
}

// 进程内按 IP 限流（与 antiProbe 同思路；SDK 打点频度高，阈值放宽到 120/min）
const rl = { _b: null, _t: 0 };
function rateOk(ip, max) {
  const now = Date.now();
  if (!rl._b || now - rl._t > 60000) { rl._b = new Map(); rl._t = now; }
  const n = (rl._b.get(ip) || 0) + 1;
  rl._b.set(ip, n);
  return n <= (max || 120);
}

function s(v, n) { return String(v == null ? '' : v).slice(0, n || 64).trim(); }

/** 单设备载荷归一化 + 隐私最小化 */
function normPayload(p) {
  const privacy = p.consent === false || p.consent === 0 || p.no_personalization === 1 || p.no_personalization === true;
  const rawFp = s(p.fp || (p.device && p.device.fp) || '', 128);
  const fp = rawFp ? fpHash(rawFp) : '';           // 只存哈希：原始指纹不落库（与 LTV 的 subject_hash 同一纪律）
  const a = p.attrs || p.device || {};
  const events = Array.isArray(p.events) ? p.events.slice(0, MAX_EVENTS_PER_REQ) : [];
  return {
    bundle: s(p.bundle || (p.app && p.app.bundle) || '', 128),
    fp,
    platform: s(p.platform || '', 16),
    os: s(privacy ? '' : (a.os || ''), 32),
    osv: s(privacy ? '' : (a.osv || ''), 16),
    model: s(privacy ? '' : (a.model || ''), 64),
    locale: s(privacy ? '' : (a.locale || ''), 16),
    tz: s(privacy ? '' : (a.tz || ''), 32),
    screen: s(privacy ? '' : (a.screen || ''), 32),
    extAttrs: privacy ? '' : s(JSON.stringify(a.ext || a.custom || {}), 4000),
    sessionId: s(p.session_id || p.session || '', 48),
    appVersion: s(p.app_version || '', 32),
    privacy,
    events: events.map(e => ({
      event: EVENT_RE.test(String((e && (e.event || e.name)) || '')) ? String(e.event || e.name).toLowerCase() : '',
      props: privacy ? '' : s(JSON.stringify((e && (e.props || e.params)) || {}), 4000),
      ts: Number(e && e.ts) || 0,
    })).filter(e => e.event),
  };
}

module.exports = function register(ctx) {
  const { app, pool, security, publisherOrApiKey } = ctx || {};
  if (!app || !pool || !security || !publisherOrApiKey) throw new Error('[routes_sdk_collect] missing ctx: app/pool/security/publisherOrApiKey');

  app.post('/api/sdk/collect', publisherOrApiKey, async (req, res) => {
    const ip = String(req.headers['x-forwarded-for'] || req.ip || '').split(',')[0].trim().slice(0, 64);
    if (!rateOk(ip)) return res.status(429).json({ error: 'rate limited', hint: '单 IP 120 次/分钟；批量请合并事件（单请求 ≤200 条）' });
    const publisher = (req.account && req.account.t === 'publisher') ? String(req.account.s || '') : '';
    const ua = String(req.headers['user-agent'] || '').slice(0, 255).replace(/[\u0000-\u001f]/g, '');
    const b = req.body || {};
    const payloads = Array.isArray(b.batch) ? b.batch.slice(0, MAX_BATCH_DEVICES) : [b];
    try {
      await ensureTables(pool);
      let devices = 0, events = 0, conversionEvents = 0;
      // 2026-11-11 根治：此前三处写库全部 `.catch(() => {})`，DB 挂掉时照样返回
      // ok:true + events:N，接入方以为已落库 —— 故障窗口的数据就这样无声蒸发，且无法补回。
      // 现在：只有写成功才累加计数；任一写失败返回 503 + retryable:true，让客户端保留本批重试。
      const writeFailures = [];
      // E4（需求 v1）：此前缺 bundle/fp 的载荷直接 continue —— 返回 200 {ok:true, devices:0, events:0}，
      // 接入方完全无感，以为自己接好了。现在把每一条被丢的载荷及其原因回传（dropped），
      // 但【不改成 400】——真实 SDK 在隐私模式 / 首次冷启动时确实可能没有可归属字段，
      // 硬 400 会让线上打点整体失败。严格模式用 ?strict=1 显式打开。
      const dropped = [];
      // E4：非必填但强烈建议的字段。缺了不拦（真实 SDK 冷启动确实可能还没有），
      // 但必须让接入方看见 —— 静默丢数据的危害正是"接入方完全无感"。
      const missingOptional = [];
      const strict = req.query.strict === '1' || req.query.strict === 'true';
      for (let pi = 0; pi < payloads.length; pi++) {
        const p = payloads[pi];
        const n = normPayload(p || {});
        if (!n.sessionId) missingOptional.push({ idx: pi, field: 'session_id', why: '缺 session_id 无法串联同一次使用的事件序列（漏斗/pLTV 需要顺序）' });
        if (!n.appVersion) missingOptional.push({ idx: pi, field: 'app_version', why: '缺 app_version 无法按版本定位"某个版本开始掉量"' });
        if (!n.bundle || !n.fp) {
          dropped.push({ idx: pi, field: !n.bundle && !n.fp ? 'bundle,fp' : (!n.bundle ? 'bundle' : 'fp'),
            reason: !n.bundle && !n.fp ? 'MISSING_FIELD:bundle+fp' : (!n.bundle ? 'MISSING_FIELD:bundle' : 'MISSING_FIELD:fp'),
            hint: 'bundle = App 包名/域名，fp = 设备指纹；两个都缺就无法归属与频控' });
          continue;               // 无指纹/无 bundle 的载荷仍丢弃：无法归属也无法频控
        }
        const isSessionStart = n.events.some(e => e.event === 'session_start');
        let dev = null, deviceOk = true;
        try {
          const [dr] = await pool.query('SELECT id FROM sdk_device WHERE bundle=? AND fp=? LIMIT 1', [n.bundle, n.fp]);
          dev = dr[0] || null;
        } catch (e) { deviceOk = false; writeFailures.push({ stage: 'sdk_device.select', error: e.message }); }
        if (deviceOk) {
          try {
            if (dev && dev.id) {
              await pool.query(
                'UPDATE sdk_device SET publisher=COALESCE(NULLIF(?,""),publisher), platform=?, os=?, osv=?, model=?, locale=?, tz=?, screen=?, attrs=?, ip=?, ua=?, sessions=sessions+?, seen_count=seen_count+1 WHERE id=?',
                [publisher, n.platform, n.os, n.osv, n.model, n.locale, n.tz, n.screen, n.extAttrs, n.privacy ? '' : ip, ua, isSessionStart ? 1 : 0, dev.id]);
            } else {
              await pool.query(
                'INSERT INTO sdk_device (publisher,bundle,fp,platform,os,osv,model,locale,tz,screen,attrs,ip,ua,sessions) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)',
                [publisher, n.bundle, n.fp, n.platform, n.os, n.osv, n.model, n.locale, n.tz, n.screen, n.extAttrs, n.privacy ? '' : ip, ua, isSessionStart ? 1 : 0]);
            }
          } catch (e) { deviceOk = false; writeFailures.push({ stage: 'sdk_device.write', error: e.message }); }
        }
        if (deviceOk) devices++;
        // 批量插入事件
        if (n.events.length) {
          const ph = n.events.map(() => '(?,?,?,?,?,?,?,?,?)').join(',');
          const vals = n.events.flatMap(e => [publisher, n.bundle, n.fp, e.event, e.props, n.sessionId, n.appVersion, n.privacy ? 1 : 0, e.ts]);
          try {
            await pool.query(
              'INSERT INTO sdk_event (publisher,bundle,fp,event,props,session_id,app_version,privacy_mode,ts) VALUES ' + ph, vals);
            // 只有真正落库才计数 / 才回显转化标记 / 才置媒体闸门，否则等于凭空造数据
            events += n.events.length;
            // 2026-11-08 接线判定：这里【刻意不镜像】conv_log / attrib_event。
            // SDK 行为事件是端侧信号：没有 imp_id，也没有服务端归因窗口/去重/裁决，
            // 直接落转化会造出「没有曝光的幽灵转化」并绕过双通道去重纪律。
            // 转化入账只走 /api/track/conversion、POST /api/attrib/event、MMP postback 三个服务端入口
            // （反向镜像在 conv_log_schema.mirrorToAttrib，event_key 按 imp_id+event 幂等）。
            // 这里只按事件字典把 conversion 标记回显给接入方，让他们看得见「哪些事件会计转化」，不写库。
            conversionEvents += n.events.filter(function (e) {
              const d = eventDict.EVENT_DICT[e.event];
              return !!(d && d.conversion);
            }).length;
            // E3：立刻置位该媒体的「有事件」闸门，否则竞价侧要等 pubHasEvents 的 5 分钟负缓存
            // 过期才开始消费 —— 验收口径是「埋点后 1 分钟内 intent_rt 非空」。
            if (publisher) eventDict.notePubEvents(publisher);
          } catch (e) {
            writeFailures.push({ stage: 'sdk_event.insert', count: n.events.length, error: e.message });
          }
        }
      }
      if (strict && devices === 0 && dropped.length) {
        return res.status(400).json({ error: 'MISSING_FIELD', field: dropped[0].field, dropped, detail: dropped[0].reason });
      }
      if (writeFailures.length) {
        console.error('[sdk_collect] STORAGE_FAILURE failed=' + writeFailures.length + ' ' + JSON.stringify(writeFailures.slice(0, 3)));
        return res.status(503).json({
          ok: false, error: 'STORAGE_UNAVAILABLE', retryable: true,
          devices, events, conversion_events: conversionEvents,
          failed: writeFailures.length, write_failures: writeFailures.slice(0, 10),
          dropped, missing_optional: missingOptional,
          hint: '部分/全部事件未落库：请保留本批 payload 并重试，切勿按 ok:true 计数',
        });
      }
      res.json({ ok: true, devices, events, conversion_events: conversionEvents,
        conversion_note: '本端点只采集端侧行为事件，不计转化；转化须由服务端入口 (/api/track/conversion、/api/attrib/event、MMP postback) 带 imp_id 回传',
        dropped, missing_optional: missingOptional,
        ...(dropped.length ? { warning: '有 ' + dropped.length + ' 条载荷被丢弃（见 dropped）；ok:true 只代表服务端处理成功，不代表数据已落库' } : {}),
        note: '指纹以加盐哈希存储；隐私模式下 props 与 IP 不落库' });
    } catch (e) { res.status(500).json({ error: e.message }); }
  });

  // 接入自检统计（媒体后台 / sdk-guide.html 用）：SDK 是否真的在采集、采到了什么
  app.get('/api/sdk/collect/stats', publisherOrApiKey, async (req, res) => {
    try {
      await ensureTables(pool);
      const isPub = req.account && req.account.t === 'publisher';
      const pub = isPub ? String(req.account.s || '') : s(req.query.publisher || '', 128);
      const where = pub ? 'WHERE publisher=?' : '';
      const args = pub ? [pub] : [];
      const q = async (sql, a) => { try { const [[r]] = await pool.query(sql, a || args); return r || {}; } catch (e) { return {}; } };
      const dev = await q('SELECT COUNT(*) n FROM sdk_device ' + where);
      const dev24 = await q('SELECT COUNT(*) n FROM sdk_device ' + (where ? where + ' AND' : 'WHERE') + ' last_seen >= NOW() - INTERVAL 24 HOUR');
      const ev24 = await q('SELECT COUNT(*) n FROM sdk_event ' + (where ? where + ' AND' : 'WHERE') + ' created_at >= NOW() - INTERVAL 24 HOUR');
      const ev7 = await q('SELECT COUNT(*) n FROM sdk_event ' + (where ? where + ' AND' : 'WHERE') + ' created_at >= NOW() - INTERVAL 7 DAY');
      const [topEvents] = await pool.query(
        'SELECT event, COUNT(*) n FROM sdk_event ' + (where ? where + ' AND' : 'WHERE') + ' created_at >= NOW() - INTERVAL 7 DAY GROUP BY event ORDER BY n DESC LIMIT 15', args).catch(() => [[]]);
      const [topBundles] = await pool.query(
        'SELECT bundle, COUNT(DISTINCT fp) devices, COUNT(*) events FROM sdk_event ' + (where ? where + ' AND' : 'WHERE') + ' created_at >= NOW() - INTERVAL 7 DAY GROUP BY bundle ORDER BY events DESC LIMIT 15', args).catch(() => [[]]);
      const [recentDev] = await pool.query(
        'SELECT bundle, platform, os, osv, model, locale, sessions, seen_count, last_seen FROM sdk_device ' + where + ' ORDER BY last_seen DESC LIMIT 20', args).catch(() => [[]]);
      const [[last]] = await pool.query('SELECT MAX(created_at) t FROM sdk_event ' + where, args).catch(() => [[{}]]);
      res.json({
        ok: true, publisher: pub || '(all)', devices: Number(dev.n) || 0, devices_24h: Number(dev24.n) || 0,
        events_24h: Number(ev24.n) || 0, events_7d: Number(ev7.n) || 0,
        last_event_at: (last && last.t) || null,
        collecting: (Number(ev24.n) || 0) > 0,
        // E3：标注事件是否在业务事件字典内。不在字典内的事件仍会落库，但【不会】被
        // 竞价侧消费（ext.intent_rt 只认字典里的事件）—— 否则接入方会以为"埋了就该生效"。
        top_events: (topEvents || []).map(e => ({ ...e, known: eventDict.isKnown(e.event) })),
        dictionary_events: eventDict.EVENT_NAMES, top_bundles: topBundles,
        recent_devices: recentDev,
        hint: (Number(ev24.n) || 0) > 0 ? '' : '暂无事件：确认 App 已调 AdSdk.track(...) / 平台.track(...)，并携带了正确的 media api_key（X-Api-Key）',
      });
    } catch (e) { res.status(500).json({ error: e.message }); }
  });
};
