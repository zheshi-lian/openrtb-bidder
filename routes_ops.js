/* routes_ops.js —— 自运营产品的第一方埋点（免费工具 / AI 小应用共用）
 *
 * 为什么单独做：
 *   - 现在全站只有 Cloudflare RUM，能看到"有多少请求"，看不到"谁生成了、谁分享、谁第二天回来"。
 *     没有这三个数，任何"真实运营"都只能拍脑袋。
 *   - 不引第三方 SDK（体积、隐私、国内可达性都不可控），只收匿名事件，落 JSONL，按天分片。
 *
 * 端点：
 *   POST /api/track/event   { app, event, path?, ref?, sid?, props? }
 *   GET  /api/track/stats?date=YYYY-MM-DD   聚合结果（无 PII，可公开）
 *
 * 隐私口径：
 *   - 不存原始 IP：只存 sha256(salt + ip) 的前 16 位，用于粗略去重；
 *   - 不存 UA 原文，只存 device/browser 粗分类；
 *   - 事件名白名单，props 只允许扁平字符串/数字，单值截断 200 字符；
 *   - 文件保留 90 天，启动时清理。
 */
'use strict';

const fs = require('fs');
const fsp = fs.promises;
const path = require('path');
const crypto = require('crypto');

const APPS = new Set(['site', 'astrology', 'writing', 'homework', 'image']);
const EVENTS = new Set([
  'page_view', 'generate_start', 'generate_success', 'generate_fail',
  'share_click', 'share_success', 'unlock_click', 'unlock_success',
  'outbound_click', 'cta_click', 'install_prompt', 'return_visit',
  'product_click'
]);
const WINDOW = 60 * 1000;
const MAX_PER_WINDOW = 120;
const MAX_BODY = 4 * 1024;
const KEEP_DAYS = 90;

const buckets = new Map();
const SALT = process.env.TRACK_SALT || 'applink-ops-v1';

function ipOf(req) {
  const xf = String(req.headers['x-forwarded-for'] || '').split(',')[0].trim();
  return xf || req.ip || (req.socket && req.socket.remoteAddress) || 'unknown';
}

function hashIp(ip) {
  return crypto.createHash('sha256').update(SALT + '|' + ip).digest('hex').slice(0, 16);
}

function rateOk(ip) {
  const now = Date.now();
  let b = buckets.get(ip);
  if (!b || b.reset <= now) { b = { n: 0, reset: now + WINDOW }; buckets.set(ip, b); }
  b.n += 1;
  if (buckets.size > 20000) {
    for (const [k, v] of buckets) if (v.reset <= now) buckets.delete(k);
  }
  return b.n <= MAX_PER_WINDOW;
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

function dayFile(date) {
  return path.join(__dirname, 'data', 'analytics', date + '.jsonl');
}

function validDate(s) {
  return /^\d{4}-\d{2}-\d{2}$/.test(String(s || '')) ? String(s) : new Date().toISOString().slice(0, 10);
}

async function cleanup() {
  try {
    const dir = path.join(__dirname, 'data', 'analytics');
    const files = await fsp.readdir(dir);
    const cutoff = Date.now() - KEEP_DAYS * 86400000;
    for (const f of files) {
      if (!/^\d{4}-\d{2}-\d{2}\.jsonl$/.test(f)) continue;
      const p = path.join(dir, f);
      const st = await fsp.stat(p);
      if (st.mtimeMs < cutoff) await fsp.unlink(p).catch(() => {});
    }
  } catch (e) { /* 目录不存在等，忽略 */ }
}

module.exports = function register(ctx) {
  const { app } = ctx || {};
  if (!app) throw new Error('[routes_ops] missing app');

  fs.mkdir(path.join(__dirname, 'data', 'analytics'), { recursive: true }, () => {});
  cleanup();

  app.post('/api/track/event', async (req, res) => {
    const ip = ipOf(req);
    if (!rateOk(ip)) return res.status(429).json({ ok: false, error: 'too many events' });

    const b = req.body || {};
    if (Buffer.byteLength(JSON.stringify(b)) > MAX_BODY) return res.status(413).json({ ok: false, error: 'body too large' });

    const appName = APPS.has(String(b.app)) ? String(b.app) : 'site';
    const event = String(b.event || '');
    if (!EVENTS.has(event)) return res.status(400).json({ ok: false, error: 'unknown event' });

    const rec = {
      ts: Date.now(),
      app: appName,
      event,
      path: String(b.path || '').slice(0, 200),
      ref: String(b.ref || '').slice(0, 200),
      sid: String(b.sid || '').slice(0, 40),
      ip: hashIp(ip),
      ...deviceOf(req.headers['user-agent']),
      props: cleanProps(b.props)
    };

    try {
      const f = dayFile(new Date().toISOString().slice(0, 10));
      await fsp.appendFile(f, JSON.stringify(rec) + '\n', 'utf8');
      res.json({ ok: true });
    } catch (e) {
      res.status(500).json({ ok: false, error: 'write failed' });
    }
  });

  app.get('/api/track/stats', async (req, res) => {
    const date = validDate(req.query.date);
    const f = dayFile(date);
    const out = { date, total: 0, by_app: {}, by_event: {}, unique_sessions: 0, by_day: [] };
    try {
      const txt = await fsp.readFile(f, 'utf8');
      const sids = new Set();
      for (const line of txt.split('\n')) {
        if (!line) continue;
        let r; try { r = JSON.parse(line); } catch (e) { continue; }
        out.total += 1;
        out.by_app[r.app] = (out.by_app[r.app] || 0) + 1;
        out.by_event[r.event] = (out.by_event[r.event] || 0) + 1;
        if (r.sid) sids.add(r.sid);
      }
      out.unique_sessions = sids.size;
    } catch (e) { /* 当天还没有事件 */ }
    res.json(out);
  });
};
