/* routes_t2v.js —— 2C 文生视频（tool/image-tool.html）服务端
 *
 * 定位：把免费工具页升级成「极简 2C 文生视频产品」：免注册、匿名 sid 记额度、
 *   看完一条激励视频 +1 次生成额度，模型走已配置的 wan3.0-video（gen_config / genClient）。
 *
 * 端点（全部公开、免登录，靠 sid + IP 频控兜底）：
 *   GET  /api/t2v/boot?sid=          启动：建账本（首访送 1 次免费额度，按 IP 限送）、返回余额
 *   POST /api/t2v/generate           生成：原子扣 1 额度 → 提交 wan3 任务（任务制，前端轮询）
 *   GET  /api/t2v/task/:task_id      轮询：透传上游状态；成功下载视频落 /uploads；失败自动退额度
 *   GET  /api/t2v/history?sid=       最近生成（页面刷新后恢复结果区 / 作品墙）
 *   POST /api/t2v/reward?sid=        发奖中继：验 imp → s2sSign 回调 /s2s/reward → granted 后 +1 额度
 *
 * 设计口径：
 *   - 模型与密钥一律从 gen_config 读（管理后台可配、热生效），本文件不碰 GEN_*；
 *   - 额度是产品承诺，必须服务端权威：扣减用条件 UPDATE（credits>0），广告发奖只认
 *     /s2s/reward 的 granted（与 /api/astro/reward 同一套签名），imp_id 唯一约束防一广多领；
 *   - wan3 的 video_url 是带 Expires 的 OSS 签名链接：任务 SUCCEEDED 时立刻下载落
 *     public/uploads（与 genClient.saveToUploads 同构），历史记录里存本地永久链接；
 *   - 生成失败（上游 FAILED / 15 分钟超时）自动退 1 额度，绝不让用户为废片买单；
 *   - 防刷：sid 首访免费额度按 IP+天限送（共享 NAT 有余量、清 localStorage 刷不动）、
 *     生成按 IP 频控、广告额度每 sid 每日封顶、prompt 长度上限。
 */
'use strict';

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const genClient = require('./creative/genClient');

// ── 产品参数（可用环境变量覆盖，默认值即上线口径）──────────────────────
const FREE_CREDITS = Math.max(0, Number(process.env.T2V_FREE_CREDITS || 1));      // 首访免费次数
const FREE_IP_DAILY = Math.max(1, Number(process.env.T2V_FREE_IP_DAILY || 5));    // 同 IP 每天最多送几个新 sid
const AD_CREDIT = Math.max(1, Number(process.env.T2V_AD_CREDIT || 1));            // 看完一条激励视频 +1 次
const AD_DAILY_CAP = Math.max(1, Number(process.env.T2V_AD_DAILY_CAP || 10));     // 每 sid 每日广告额度封顶
const MAX_PROMPT = 500;             // wan3 上限 1500，产品侧收紧控制成本
const RATIOS = ['16:9', '9:16', '1:1'];
// 风格芯片的受控键集合（前端 data-key）；落库只收这些，未知一律 ''，避免脏数据
const STYLE_KEYS = ['illust', 'anime', 'ghibli', '3d', 'clay', 'pixel', 'ink', 'cyber', 'comic'];
const JOB_TTL_MS = 15 * 60 * 1000;  // 超过即判超时退额度（wan3 常规 1-5 分钟）

// IP 频控（内存桶，与 routes_ai_tool 同款；生成是花钱操作，窗口收紧）
const buckets = new Map();
const GEN_RATE_MAX = 6;        // 每分钟提交数 / IP
const GEN_RATE_WINDOW = 60 * 1000;
function ipOf(req) {
  const xf = String(req.headers['x-forwarded-for'] || '').split(',')[0].trim();
  return xf || req.ip || (req.socket && req.socket.remoteAddress) || 'unknown';
}
function rateOk(req, max, win) {
  const ip = ipOf(req);
  const now = Date.now();
  let b = buckets.get(ip);
  if (!b || b.reset <= now) { b = { count: 0, reset: now + win }; buckets.set(ip, b); }
  b.count += 1;
  if (buckets.size > 5000) for (const [k, v] of buckets) if (v.reset <= now) buckets.delete(k);
  return b.count <= max;
}

function cleanSid(v) {
  const s = String(v == null ? '' : v).trim();
  return /^[A-Za-z0-9_-]{6,64}$/.test(s) ? s.slice(0, 64) : '';
}
function clean(v, max) { return String(v == null ? '' : v).replace(/\u0000/g, '').trim().slice(0, max); }
function todayYmd() { const d = new Date(); const p = n => String(n).padStart(2, '0'); return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate()); }

// 与 genClient.saveToUploads 同构：OSS 链接会过期，成功即落本地
function saveVideoToUploads(buf) {
  const dir = path.join(__dirname, 'public', 'uploads');
  fs.mkdirSync(dir, { recursive: true });
  const fname = 'gen_' + crypto.randomBytes(8).toString('hex') + '.mp4';
  fs.writeFileSync(path.join(dir, fname), buf);
  return '/uploads/' + fname;
}

const TBL_CREDIT = `CREATE TABLE IF NOT EXISTS t2v_credit (
  sid VARCHAR(64) PRIMARY KEY,
  credits INT NOT NULL DEFAULT 0,
  free_granted TINYINT NOT NULL DEFAULT 0,
  ip_day VARCHAR(80) NOT NULL DEFAULT '',
  ad_earned_date DATE DEFAULT NULL,
  ad_earned_today INT NOT NULL DEFAULT 0,
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  KEY idx_ip_day (ip_day)
)`;
const TBL_JOB = `CREATE TABLE IF NOT EXISTS t2v_job (
  id BIGINT AUTO_INCREMENT PRIMARY KEY,
  sid VARCHAR(64) NOT NULL,
  task_id VARCHAR(128) NOT NULL,
  prompt VARCHAR(600) NOT NULL DEFAULT '',
  ratio VARCHAR(8) NOT NULL DEFAULT '16:9',
  style_tag VARCHAR(40) NOT NULL DEFAULT '',
  status VARCHAR(16) NOT NULL DEFAULT 'pending',
  video_url VARCHAR(512) NOT NULL DEFAULT '',
  err VARCHAR(300) NOT NULL DEFAULT '',
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  KEY idx_sid (sid, id),
  UNIQUE KEY uk_task (task_id)
)`;
// 一条激励曝光只能换一次额度（发奖中继幂等的落点）
const TBL_REWARD = `CREATE TABLE IF NOT EXISTS t2v_reward (
  imp_id VARCHAR(64) PRIMARY KEY,
  sid VARCHAR(64) NOT NULL,
  credited INT NOT NULL DEFAULT 0,
  ts TIMESTAMP DEFAULT CURRENT_TIMESTAMP
)`;

async function ensureRow(pool, sid, req) {
  // 首访送免费额度：新 sid 才有机会写 free_granted=1；同 IP 当天新 sid 超限则送 0（只建账本）
  let ipDay = '';
  try { ipDay = crypto.createHash('sha1').update(ipOf(req) + '|' + todayYmd()).digest('hex').slice(0, 16); } catch (e) {}
  const [cnt] = await pool.query('SELECT COUNT(*) n FROM t2v_credit WHERE ip_day=?', [ipDay]).catch(() => [[{ n: 0 }]]);
  const overCap = Number((cnt[0] || {}).n || 0) >= FREE_IP_DAILY;
  const grant = overCap ? 0 : FREE_CREDITS;
  await pool.query(
    'INSERT INTO t2v_credit (sid, credits, free_granted, ip_day) VALUES (?,?,?,?) ON DUPLICATE KEY UPDATE sid=sid',
    [sid, grant, grant > 0 ? 1 : 0, ipDay]).catch(() => {});
}

// mysql2 的 DATE 列默认返回 Date 对象：String() 出来不是 YYYY-MM-DD，必须先归一（否则懒重置每天误清零）
function dateStr(v) {
  if (v instanceof Date) { const p = n => String(n).padStart(2, '0'); return v.getFullYear() + '-' + p(v.getMonth() + 1) + '-' + p(v.getDate()); }
  return String(v == null ? '' : v).slice(0, 10);
}

async function balanceOf(pool, sid) {
  const [[row]] = await pool.query('SELECT credits, free_granted, ad_earned_today, ad_earned_date FROM t2v_credit WHERE sid=?', [sid]).catch(() => [[]]);
  if (!row) return { credits: 0, free_granted: 0, ad_earned_today: 0, ad_earned_date: null };
  // 跨天清零广告计数（懒重置，无需定时任务）
  const today = todayYmd();
  if (dateStr(row.ad_earned_date) !== today && row.ad_earned_today) {
    await pool.query('UPDATE t2v_credit SET ad_earned_today=0, ad_earned_date=? WHERE sid=?', [today, sid]).catch(() => {});
    row.ad_earned_today = 0;
  }
  return row;
}

module.exports = function register(ctx) {
  const { app, pool, normalizeDomain, s2sSign, PORT } = ctx || {};
  if (!app || !pool) throw new Error('[routes_t2v] missing ctx.app/pool');

  (async () => {
    await pool.query(TBL_CREDIT).catch(() => {});
    await pool.query(TBL_JOB).catch(() => {});
    await pool.query("ALTER TABLE t2v_job ADD COLUMN style_tag VARCHAR(40) NOT NULL DEFAULT ''").catch(() => {});
    await pool.query(TBL_REWARD).catch(() => {});
  })();

  /* ── 启动：建账本 + 余额 ─────────────────────────────────────────── */
  app.get('/api/t2v/boot', async (req, res) => {
    try {
      const sid = cleanSid(req.query.sid);
      if (!sid) return res.status(400).json({ ok: false, error: 'BAD_SID' });
      await ensureRow(pool, sid, req);
      const bal = await balanceOf(pool, sid);
      const [jobs] = await pool.query('SELECT task_id, prompt, ratio, status, video_url, created_at FROM t2v_job WHERE sid=? AND status=\'succeeded\' ORDER BY id DESC LIMIT 12', [sid]).catch(() => [[]]);
      res.set('Cache-Control', 'no-store');
      res.json({
        ok: true, sid, credits: Number(bal.credits) || 0,
        ad_credit: AD_CREDIT, ad_daily_cap: AD_DAILY_CAP, ad_earned_today: Number(bal.ad_earned_today) || 0,
        max_prompt: MAX_PROMPT, ratios: RATIOS,
        history: (jobs || []).map(j => ({ task_id: j.task_id, prompt: j.prompt, ratio: j.ratio, status: j.status, video_url: j.video_url, ts: j.created_at })),
      });
    } catch (e) { res.status(500).json({ ok: false, error: 'BOOT_ERROR', message: e.message }); }
  });

  /* ── 灵感墙（2026-10-27）：广告主已审核视频创意 → 文生视频产品的内容供给与激励闸门素材 ──
   * 只回「已审核 + 真视频」的创意，字段裁剪到可公开的范围（不给 landing_url / 广告主身份）。
   * 页面侧：预览卡免费看缩略；「看完整版 +1 次生成」走 平台.showRewarded 真实竞价——
   * 激励位素材本身就是广告主创意（rw_media_source=advertiser_vast/media），曝光计费走 dellai 正常链路，
   * 绝不在这里做绕过竞价的免费完整播放。 */
  let inspCache = { ts: 0, items: [] };
  app.get('/api/t2v/inspiration', async (req, res) => {
    try {
      if (Date.now() - inspCache.ts > 60000) {
        // 两路来源：① 广告主已审核视频创意（type='ad'）② 全站网友成功生成作品（type='user'，
        // 匿名展示 prompt 首句，作品墙性质）。合让灵感墙永远有内容，不再只剩演示占位片。
        const [rows] = await pool.query(
          "SELECT id, title, media_url, duration_sec FROM creatives " +
          "WHERE creative_status='approved' AND media_url <> '' AND (type='vast' OR media_url REGEXP '[.](mp4|m3u8|webm|mov)$') " +
          "ORDER BY id DESC LIMIT 6").catch(() => [[]]);
        const [jobs] = await pool.query(
          "SELECT prompt, video_url, ratio, COUNT(*) OVER (PARTITION BY prompt) AS reuse " +
          "FROM t2v_job WHERE status='succeeded' AND video_url <> '' " +
          "ORDER BY reuse DESC, id DESC LIMIT 10").catch(() => [[]]);
        const [statRows] = await pool.query(
          "SELECT style_tag, COUNT(*) AS n FROM t2v_job " +
          "WHERE status='succeeded' AND style_tag <> '' GROUP BY style_tag ORDER BY n DESC LIMIT 9").catch(() => [[]]);
        const ads = (rows || []).map(r => ({
          id: 'ad' + r.id, type: 'ad', title: String(r.title || '广告主创意').slice(0, 30),
          media_url: String(r.media_url || ''), duration: Number(r.duration_sec) || 0,
        }));
        const works = (jobs || []).map((r, i) => ({
          id: 'w' + i, type: 'user', title: String(r.prompt || '').split(/[，。,]/)[0].slice(0, 24) || '网友作品',
          media_url: String(r.video_url || ''), duration: 0, reuse: Number(r.reuse) || 0,
        }));
        const styleStats = (statRows || []).map(r => ({ style: String(r.style_tag), n: Number(r.n) || 0 }));
        // 按 media_url 去重：广告主素材优先展示（网友作品同片不重复占位）
        const seen = new Set();
        const merged = [];
        for (const x of ads.concat(works)) {
          if (!x.media_url || seen.has(x.media_url)) continue;
          seen.add(x.media_url);
          merged.push(x);
        }
        inspCache = { ts: Date.now(), items: merged.slice(0, 12), styleStats: styleStats };
      }
      res.set('Cache-Control', 'public, max-age=60');
      res.json({ ok: true, items: inspCache.items, styleStats: inspCache.styleStats || [] });
    } catch (e) { res.status(500).json({ ok: false, error: 'INSPIRATION_ERROR', message: e.message }); }
  });

  /* ── 生成：原子扣额度 → 提交 wan3 任务 ──────────────────────────── */
  app.post('/api/t2v/generate', async (req, res) => {
    try {
      if (!rateOk(req, GEN_RATE_MAX, GEN_RATE_WINDOW)) {
        res.setHeader('Retry-After', '60');
        return res.status(429).json({ ok: false, error: 'RATE_LIMIT', message: '提交太频繁，请 1 分钟后再试' });
      }
      const b = req.body || {};
      const sid = cleanSid(b.sid);
      const prompt = clean(b.prompt, MAX_PROMPT + 100);
      const ratio = RATIOS.indexOf(b.ratio) >= 0 ? b.ratio : '16:9';
      const styleTag = STYLE_KEYS.indexOf(b.style_tag) >= 0 ? b.style_tag : '';
      if (!sid) return res.status(400).json({ ok: false, error: 'BAD_SID' });
      if (!prompt || prompt.length < 2) return res.status(400).json({ ok: false, error: 'EMPTY_PROMPT', message: '先写一句你想看到的画面' });
      if (prompt.length > MAX_PROMPT) return res.status(400).json({ ok: false, error: 'PROMPT_TOO_LONG', message: '描述请控制在 ' + MAX_PROMPT + ' 字以内' });

      // 原子扣减：credits>0 才扣得动 → 天然防并发超扣/负数
      const [ded] = await pool.query('UPDATE t2v_credit SET credits=credits-1 WHERE sid=? AND credits>0', [sid]);
      if (!ded.affectedRows) {
        const bal = await balanceOf(pool, sid);
        return res.status(402).json({ ok: false, error: 'NO_CREDIT', message: '生成额度用完了：看一条视频广告即可 +1 次', credits: Number(bal.credits) || 0 });
      }

      // 提交任务（wait=false，官方任务制；resolution/duration 走 gen_config 配置）
      const sub = await genClient.submitVideoTask({ prompt, ratio });
      if (!sub.ok) {
        await pool.query('UPDATE t2v_credit SET credits=credits+1 WHERE sid=?', [sid]).catch(() => {});
        const map = {
          NO_GEN_CONFIG: '生成模型未配置，请联系管理员',
          NO_API_KEY: '生成模型密钥未配置，请联系管理员',
        };
        return res.status(502).json({ ok: false, error: sub.reason || 'SUBMIT_FAILED', message: map[sub.reason] || ('提交生成失败：' + (sub.reason || '')) });
      }

      await pool.query('INSERT INTO t2v_job (sid, task_id, prompt, ratio, style_tag, status) VALUES (?,?,?,?,?,\'pending\')', [sid, sub.task_id, prompt, ratio, styleTag]);
      const bal = await balanceOf(pool, sid);
      res.json({ ok: true, task_id: sub.task_id, task_status: sub.task_status, prompt, ratio, credits: Number(bal.credits) || 0 });
    } catch (e) { res.status(500).json({ ok: false, error: 'GEN_ERROR', message: e.message }); }
  });

  /* ── 轮询：透传上游状态；成功落本地；失败/超时退额度 ─────────────── */
  app.get('/api/t2v/task/:task_id', async (req, res) => {
    try {
      const sid = cleanSid(req.query.sid);
      const taskId = clean(req.params.task_id, 128);
      if (!sid || !taskId) return res.status(400).json({ ok: false, error: 'BAD_REQUEST' });
      const [[job]] = await pool.query('SELECT * FROM t2v_job WHERE task_id=? AND sid=?', [taskId, sid]).catch(() => [[]]);
      if (!job) return res.status(404).json({ ok: false, error: 'NOT_FOUND' });
      // 终态直接回（本地链接永续，不必再打上游）
      if (job.status === 'succeeded') return res.json({ ok: true, status: 'succeeded', video_url: job.video_url, prompt: job.prompt, ratio: job.ratio });
      if (job.status === 'failed' || job.status === 'refunded') return res.json({ ok: true, status: job.status, err: job.err, refunded: job.status === 'refunded' });

      const expired = Date.now() - new Date(job.created_at).getTime() > JOB_TTL_MS;
      const t = expired ? { failed: true, status: 'TIMEOUT' } : await genClient.getVideoTask(taskId);
      if (t && t.done && t.video_url) {
        // OSS 链接带 Expires：立刻下载落本地（失败则回退远程链接，本轮先用）
        let local = '';
        try {
          const r = await fetch(t.video_url);
          if (r.ok) local = saveVideoToUploads(Buffer.from(await r.arrayBuffer()));
        } catch (e) { /* 下载失败不阻塞：回退远程短链 */ }
        const url = local || t.video_url;
        await pool.query('UPDATE t2v_job SET status=\'succeeded\', video_url=? WHERE task_id=?', [url, taskId]);
        return res.json({ ok: true, status: 'succeeded', video_url: url, prompt: job.prompt, ratio: job.ratio, usage: t.usage || null });
      }
      if (t && (t.failed === true || (t.done === false && t.pending === false))) {
        // 上游明确失败 → 退额度（只退一次：status 置 refunded）
        const reason = t.status || 'FAILED';
        await pool.query('UPDATE t2v_job SET status=\'refunded\', err=? WHERE task_id=? AND status IN (\'pending\',\'running\')', [String(reason).slice(0, 300), taskId]);
        await pool.query('UPDATE t2v_credit SET credits=credits+1 WHERE sid=?', [sid]).catch(() => {});
        return res.json({ ok: true, status: 'refunded', err: reason, refunded: true, message: '这次生成失败了，额度已退回' });
      }
      const st = t && t.status ? t.status : 'RUNNING';
      if (st !== job.status) await pool.query('UPDATE t2v_job SET status=? WHERE task_id=?', [String(st).toLowerCase().slice(0, 16), taskId]).catch(() => {});
      res.set('Cache-Control', 'no-store');
      res.json({ ok: true, status: 'pending', upstream: st, prompt: job.prompt, ratio: job.ratio });
    } catch (e) { res.status(500).json({ ok: false, error: 'TASK_ERROR', message: e.message }); }
  });

  /* ── 最近生成（作品墙 / 刷新恢复）───────────────────────────────── */
  app.get('/api/t2v/history', async (req, res) => {
    try {
      const sid = cleanSid(req.query.sid);
      if (!sid) return res.status(400).json({ ok: false, error: 'BAD_SID' });
      const [jobs] = await pool.query('SELECT task_id, prompt, ratio, status, video_url, created_at FROM t2v_job WHERE sid=? AND status=\'succeeded\' ORDER BY id DESC LIMIT 12', [sid]).catch(() => [[]]);
      res.json({ ok: true, items: (jobs || []).map(j => ({ task_id: j.task_id, prompt: j.prompt, ratio: j.ratio, status: j.status, video_url: j.video_url, ts: j.created_at })) });
    } catch (e) { res.status(500).json({ ok: false, error: 'HISTORY_ERROR', message: e.message }); }
  });

  /* ── 发奖中继：与 /api/astro/reward 同一套 s2s 签名，granted 后 +1 额度 ── */
  // 浏览器不持密钥；sid 由页面拼在 rewardUrl 查询串上（SDK POST 证据体不含业务字段）。
  app.post('/api/t2v/reward', async (req, res) => {
    try {
      const b = req.body || {};
      const sid = cleanSid(req.query.sid);
      const host = normalizeDomain(req.headers['x-forwarded-host'] || req.headers.host || '');
      const pub = normalizeDomain(b.publisher || host);
      const impid = String(b.impid || '').trim();
      if (!pub || !impid) return res.status(400).json({ ok: false, granted: false, reason: 'MISSING_FIELDS' });
      if (host && pub !== host) return res.status(403).json({ ok: false, granted: false, reason: 'DOMAIN_MISMATCH' });
      if (!sid) return res.status(400).json({ ok: false, granted: false, reason: 'BAD_SID' });
      const [[p]] = await pool.query('SELECT api_key FROM publishers WHERE domain=?', [pub]);
      if (!p || !p.api_key) return res.status(404).json({ ok: false, granted: false, reason: 'UNKNOWN_PUBLISHER' });
      const [[win]] = await pool.query('SELECT campaign_id FROM bid_win_log WHERE imp_id=? AND publisher=? LIMIT 1', [impid, pub]).catch(() => [[]]);
      if (!win) return res.status(403).json({ ok: false, granted: false, reason: 'NO_IMPRESSION' });
      const cid = Number(b.cid || win.campaign_id || 0);
      const watchedMs = Math.max(0, Math.floor(Number(b.watchedMs) || 0));
      const durationMs = Math.max(0, Math.floor(Number(b.durationMs) || 0));
      const ts = Date.now();
      const sig = s2sSign(p.api_key, impid, cid, watchedMs, durationMs, ts);
      const base = process.env.INTERNAL_BASE || ('http://127.0.0.1:' + PORT);
      const r = await fetch(base + '/s2s/reward', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ impid, cid, publisher: pub, watchedMs, durationMs, ts, sig, device_fp: String(b.device_fp || '') }),
      });
      const d = await r.json().catch(() => ({}));
      if (!d.granted) {
        return res.status(r.status).json({
          ok: false, granted: false,
          reason: d.why || d.reason || 'S2S_REJECTED', settlement: 'server-authoritative',
        });
      }
      // 平台已裁决 granted：这里落额度账。imp_id 唯一约束 = 一条广告只能领一次（幂等）
      await pool.query('INSERT IGNORE INTO t2v_credit (sid, credits, free_granted, ip_day) VALUES (?,0,0,\'\')', [sid]).catch(() => {});
      const [ins] = await pool.query('INSERT IGNORE INTO t2v_reward (imp_id, sid, credited) VALUES (?,?,?)', [impid, sid, AD_CREDIT]).catch(() => [{ affectedRows: 0 }]);
      let credited = 0, reason = 'GRANTED';
      if (ins.affectedRows) {
        const bal = await balanceOf(pool, sid);
        const today = todayYmd();
        if (Number(bal.ad_earned_today) >= AD_DAILY_CAP) {
          reason = 'DAILY_CAP';
          await pool.query('UPDATE t2v_reward SET credited=0 WHERE imp_id=?', [impid]).catch(() => {});
        } else {
          await pool.query('UPDATE t2v_credit SET credits=credits+?, ad_earned_today=ad_earned_today+1, ad_earned_date=? WHERE sid=?', [AD_CREDIT, today, sid]);
          credited = AD_CREDIT;
        }
      } else {
        reason = 'ALREADY_CREDITED'; // 重复回调：广告侧 granted 成立，但额度只发一次
      }
      const bal2 = await balanceOf(pool, sid);
      res.json({
        ok: true, granted: true, credited, reason, credits: Number(bal2.credits) || 0,
        settlement: 'server-authoritative', ratio: d.ratio,
      });
    } catch (e) {
      res.status(500).json({ ok: false, granted: false, reason: 'RELAY_ERROR', detail: e.message });
    }
  });

  /* ── 健康检查（运维/回归用，不泄密钥）───────────────────────────── */
  app.get('/api/t2v/health', async (req, res) => {
    const cfg = await genClient.getConfig().catch(() => null);
    res.json({
      ok: true, model: cfg && cfg.ok ? (cfg.model || '') : '', provider: cfg ? cfg.provider : '',
      wan3: !!(cfg && cfg.wan3), video_ready: !!(cfg && cfg.ok && cfg.hasKey && cfg.wan3),
      params: cfg ? cfg.video : null,
      free_credits: FREE_CREDITS, ad_credit: AD_CREDIT, ad_daily_cap: AD_DAILY_CAP,
    });
  });

  /* ══════════════════════════════════════════════════════════════
   * /api/t2i/* —— 2C 文生图（tool/image-tool.html 美图产品）公开端点
   * 与 t2v 同套「免费额度 + 看广告 +1 + 服务端权威」模式；模型走 gen_config.image_*
   * （已配 SiliconFlow Kolors）。图片同步返回（秒级），无需任务轮询；失败自动退额度。
   * 设计同 t2v：额度扣减用条件 UPDATE(credits>0) 防超扣；发奖只认 /s2s/reward 的 granted。
   * ══════════════════════════════════════════════════════════════ */
  const TBL_CREDIT_2I = `CREATE TABLE IF NOT EXISTS t2i_credit (
    sid VARCHAR(64) PRIMARY KEY,
    credits INT NOT NULL DEFAULT 0,
    free_granted TINYINT NOT NULL DEFAULT 0,
    ip_day VARCHAR(80) NOT NULL DEFAULT '',
    ad_earned_date DATE DEFAULT NULL,
    ad_earned_today INT NOT NULL DEFAULT 0,
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    KEY idx_ip_day (ip_day)
  )`;
  const TBL_REWARD_2I = `CREATE TABLE IF NOT EXISTS t2i_reward (
    imp_id VARCHAR(64) PRIMARY KEY,
    sid VARCHAR(64) NOT NULL,
    credited INT NOT NULL DEFAULT 0,
    ts TIMESTAMP DEFAULT CURRENT_TIMESTAMP
  )`;
  const TBL_JOB_2I = `CREATE TABLE IF NOT EXISTS t2i_job (
    id BIGINT AUTO_INCREMENT PRIMARY KEY,
    sid VARCHAR(64) NOT NULL,
    prompt VARCHAR(600) NOT NULL DEFAULT '',
    style_tag VARCHAR(40) NOT NULL DEFAULT '',
    status VARCHAR(16) NOT NULL DEFAULT 'succeeded',
    image_url VARCHAR(512) NOT NULL DEFAULT '',
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    KEY idx_sid (sid, id)
  )`;
  const T2I_SIZES = ['1024x1024', '1024x576', '576x1024'];

  (async () => {
    await pool.query(TBL_CREDIT_2I).catch(() => {});
    await pool.query(TBL_REWARD_2I).catch(() => {});
    await pool.query(TBL_JOB_2I).catch(() => {});
  })();

  async function ensureRowT2i(sid, req) {
    let ipDay = '';
    try { ipDay = crypto.createHash('sha1').update(ipOf(req) + '|' + todayYmd()).digest('hex').slice(0, 16); } catch (e) {}
    const [cnt] = await pool.query('SELECT COUNT(*) n FROM t2i_credit WHERE ip_day=?', [ipDay]).catch(() => [[{ n: 0 }]]);
    const overCap = Number((cnt[0] || {}).n || 0) >= FREE_IP_DAILY;
    const grant = overCap ? 0 : FREE_CREDITS;
    await pool.query('INSERT INTO t2i_credit (sid, credits, free_granted, ip_day) VALUES (?,?,?,?) ON DUPLICATE KEY UPDATE sid=sid', [sid, grant, grant > 0 ? 1 : 0, ipDay]).catch(() => {});
  }
  async function balanceOfT2i(sid) {
    const [[row]] = await pool.query('SELECT credits, free_granted, ad_earned_today, ad_earned_date FROM t2i_credit WHERE sid=?', [sid]).catch(() => [[]]);
    if (!row) return { credits: 0, free_granted: 0, ad_earned_today: 0, ad_earned_date: null };
    const today = todayYmd();
    if (dateStr(row.ad_earned_date) !== today && row.ad_earned_today) {
      await pool.query('UPDATE t2i_credit SET ad_earned_today=0, ad_earned_date=? WHERE sid=?', [today, sid]).catch(() => {});
      row.ad_earned_today = 0;
    }
    return row;
  }

  app.get('/api/t2i/boot', async (req, res) => {
    try {
      const sid = cleanSid(req.query.sid);
      if (!sid) return res.status(400).json({ ok: false, error: 'BAD_SID' });
      await ensureRowT2i(sid, req);
      const bal = await balanceOfT2i(sid);
      const [jobs] = await pool.query('SELECT id, prompt, style_tag, status, image_url, created_at FROM t2i_job WHERE sid=? AND status=\'succeeded\' ORDER BY id DESC LIMIT 12', [sid]).catch(() => [[]]);
      res.set('Cache-Control', 'no-store');
      res.json({
        ok: true, sid, credits: Number(bal.credits) || 0,
        ad_credit: AD_CREDIT, ad_daily_cap: AD_DAILY_CAP, ad_earned_today: Number(bal.ad_earned_today) || 0,
        max_prompt: MAX_PROMPT, sizes: T2I_SIZES,
        history: (jobs || []).map(j => ({ id: j.id, prompt: j.prompt, style_tag: j.style_tag, status: j.status, image_url: j.image_url, ts: j.created_at })),
      });
    } catch (e) { res.status(500).json({ ok: false, error: 'BOOT_ERROR', message: e.message }); }
  });

  app.post('/api/t2i/generate', async (req, res) => {
    try {
      if (!rateOk(req, GEN_RATE_MAX, GEN_RATE_WINDOW)) {
        res.setHeader('Retry-After', '60');
        return res.status(429).json({ ok: false, error: 'RATE_LIMIT', message: '提交太频繁，请 1 分钟后再试' });
      }
      const b = req.body || {};
      const sid = cleanSid(b.sid);
      const prompt = clean(b.prompt, MAX_PROMPT + 100);
      const styleTag = STYLE_KEYS.indexOf(b.style_tag) >= 0 ? b.style_tag : '';
      const size = T2I_SIZES.indexOf(b.size) >= 0 ? b.size : '1024x1024';
      if (!sid) return res.status(400).json({ ok: false, error: 'BAD_SID' });
      if (!prompt || prompt.length < 2) return res.status(400).json({ ok: false, error: 'EMPTY_PROMPT', message: '先写一句你想看到的画面' });
      if (prompt.length > MAX_PROMPT) return res.status(400).json({ ok: false, error: 'PROMPT_TOO_LONG', message: '描述请控制在 ' + MAX_PROMPT + ' 字以内' });

      const [ded] = await pool.query('UPDATE t2i_credit SET credits=credits-1 WHERE sid=? AND credits>0', [sid]);
      if (!ded.affectedRows) {
        const bal = await balanceOfT2i(sid);
        return res.status(402).json({ ok: false, error: 'NO_CREDIT', message: '生成额度用完了：看一条视频广告即可 +1 次', credits: Number(bal.credits) || 0 });
      }

      const g = await genClient.generateImage(prompt, { size: size, n: 1, response_format: 'b64_json' });
      if (!g.ok) {
        await pool.query('UPDATE t2i_credit SET credits=credits+1 WHERE sid=?', [sid]).catch(() => {});
        const map = { NO_GEN_CONFIG: '图像模型未配置，请联系管理员', NO_API_KEY: '图像模型密钥未配置，请联系管理员' };
        return res.status(502).json({ ok: false, error: g.reason || 'GEN_FAILED', message: map[g.reason] || ('生成失败：' + (g.reason || '')) });
      }

      await pool.query('INSERT INTO t2i_job (sid, prompt, style_tag, status, image_url) VALUES (?,?,?,?,?)', [sid, prompt, styleTag, 'succeeded', g.url]);
      const bal = await balanceOfT2i(sid);
      res.set('Cache-Control', 'no-store');
      res.json({ ok: true, image_url: g.url, prompt: prompt, style_tag: styleTag, credits: Number(bal.credits) || 0 });
    } catch (e) { res.status(500).json({ ok: false, error: 'GEN_ERROR', message: e.message }); }
  });

  app.post('/api/t2i/reward', async (req, res) => {
    try {
      const b = req.body || {};
      const sid = cleanSid(req.query.sid);
      const host = normalizeDomain(req.headers['x-forwarded-host'] || req.headers.host || '');
      const pub = normalizeDomain(b.publisher || host);
      const impid = String(b.impid || '').trim();
      if (!pub || !impid) return res.status(400).json({ ok: false, granted: false, reason: 'MISSING_FIELDS' });
      if (host && pub !== host) return res.status(403).json({ ok: false, granted: false, reason: 'DOMAIN_MISMATCH' });
      if (!sid) return res.status(400).json({ ok: false, granted: false, reason: 'BAD_SID' });
      const [[p]] = await pool.query('SELECT api_key FROM publishers WHERE domain=?', [pub]);
      if (!p || !p.api_key) return res.status(404).json({ ok: false, granted: false, reason: 'UNKNOWN_PUBLISHER' });
      const [[win]] = await pool.query('SELECT campaign_id FROM bid_win_log WHERE imp_id=? AND publisher=? LIMIT 1', [impid, pub]).catch(() => [[]]);
      if (!win) return res.status(403).json({ ok: false, granted: false, reason: 'NO_IMPRESSION' });
      const cid = Number(b.cid || win.campaign_id || 0);
      const watchedMs = Math.max(0, Math.floor(Number(b.watchedMs) || 0));
      const durationMs = Math.max(0, Math.floor(Number(b.durationMs) || 0));
      const ts = Date.now();
      const sig = s2sSign(p.api_key, impid, cid, watchedMs, durationMs, ts);
      const base = process.env.INTERNAL_BASE || ('http://127.0.0.1:' + PORT);
      const r = await fetch(base + '/s2s/reward', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ impid, cid, publisher: pub, watchedMs, durationMs, ts, sig, device_fp: String(b.device_fp || '') }),
      });
      const d = await r.json().catch(() => ({}));
      if (!d.granted) {
        return res.status(r.status).json({ ok: false, granted: false, reason: d.why || d.reason || 'S2S_REJECTED', settlement: 'server-authoritative' });
      }
      await pool.query('INSERT IGNORE INTO t2i_credit (sid, credits, free_granted, ip_day) VALUES (?,0,0,\'\')', [sid]).catch(() => {});
      const [ins] = await pool.query('INSERT IGNORE INTO t2i_reward (imp_id, sid, credited) VALUES (?,?,?)', [impid, sid, AD_CREDIT]).catch(() => [{ affectedRows: 0 }]);
      let credited = 0, reason = 'GRANTED';
      if (ins.affectedRows) {
        const bal = await balanceOfT2i(sid);
        const today = todayYmd();
        if (Number(bal.ad_earned_today) >= AD_DAILY_CAP) {
          reason = 'DAILY_CAP';
          await pool.query('UPDATE t2i_reward SET credited=0 WHERE imp_id=?', [impid]).catch(() => {});
        } else {
          await pool.query('UPDATE t2i_credit SET credits=credits+?, ad_earned_today=ad_earned_today+1, ad_earned_date=? WHERE sid=?', [AD_CREDIT, today, sid]);
          credited = AD_CREDIT;
        }
      } else { reason = 'ALREADY_CREDITED'; }
      const bal2 = await balanceOfT2i(sid);
      res.json({ ok: true, granted: true, credited, reason, credits: Number(bal2.credits) || 0, settlement: 'server-authoritative', ratio: d.ratio });
    } catch (e) { res.status(500).json({ ok: false, granted: false, reason: 'RELAY_ERROR', detail: e.message }); }
  });
};
