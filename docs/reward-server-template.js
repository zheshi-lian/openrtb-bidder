'use strict';
/**
 * 自建发奖服务 · 一键迁移模板（2026-10-27，R3b）
 * ─────────────────────────────────────────────────────
 * 用途：中继 /api/astro/reward 的日配额/风控不够用、或你想把发奖裁决收进自己的风控体系时，
 *       把本文件复制到你自己的服务器，配两个环境变量，改一行前端 rewardUrl，即完成迁移。
 *       逻辑与平台中继完全同构：服务端持 api_key、对完播数据做 HMAC-SHA256、回调平台 /s2s/reward。
 *
 * 运行：
 *   PUBLISHER_DOMAIN=你的入驻域名 PUB_API_KEY=pub_xxxxxxxx node reward-server-template.js
 *   # PUBLISHER_DOMAIN = 入驻媒体域名（如 mygame.com）；api_key 在「账户与结算」页查看
 *   PORT=8787 REWARD_MIN_RATIO=0.9                               # 可选：监听端口 / 完播比例门槛
 *
 * 前端改动（唯一一处）：
 *   平台.configure({ rewardUrl: 'https://你的域名:8787/reward' });
 *
 * 安全要点（务必保留）：
 *   ① api_key 只存在于你的服务端环境变量，绝不进浏览器；
 *   ② watchedMs/durationMs 由 SDK 完播回调携带，本模板按完播比例 + 服务端时间戳签名；
 *   ③ /s2s/reward 幂等（同一 impid 只结算一次），平台侧另有 rw_token 防伪与设备指纹绑定；
 *   ④ 生产请上 HTTPS（反代即可），并把 CORS 收窄到你的页面域名。
 */
const http = require('http');
const crypto = require('crypto');

const PUB_API_KEY = process.env.PUB_API_KEY || '';
const PUB_DOMAIN = (process.env.PUBLISHER_DOMAIN || '').trim();
const PORT = Number(process.env.PORT || 8787);
const PLATFORM = process.env.PLATFORM_BASE || 'https://dellai.xyz';
const MIN_RATIO = Number(process.env.REWARD_MIN_RATIO || 0.9);   // 完播比例门槛（与平台 RW_MIN_RATIO 同口径）
const ALLOW_ORIGIN = process.env.ALLOW_ORIGIN || '*';            // 生产建议收窄为你的页面域名

if (!PUB_API_KEY || !PUB_DOMAIN) { console.error('缺少 PUBLISHER_DOMAIN / PUB_API_KEY 环境变量'); process.exit(1); }

function hmac(impid, cid, watchedMs, durationMs, ts) {
  return crypto.createHmac('sha256', PUB_API_KEY)
    .update([impid, cid, watchedMs, durationMs, ts].join('|'))
    .digest('hex');
}

const server = http.createServer(async (req, res) => {
  if (req.method === 'OPTIONS') {
    res.writeHead(204, {
      'Access-Control-Allow-Origin': ALLOW_ORIGIN,
      'Access-Control-Allow-Headers': 'Content-Type',
      'Access-Control-Allow-Methods': 'POST, OPTIONS',
    });
    return res.end();
  }
  if (req.method !== 'POST' || req.url.split('?')[0] !== '/reward') { res.writeHead(404); return res.end(); }
  let body = '';
  req.on('data', c => { body += c; if (body.length > 1e5) req.destroy(); });
  req.on('end', async () => {
    let b = {}; try { b = JSON.parse(body || '{}'); } catch (e) {}
    const impid = String(b.impid || '').trim();
    const cid = Number(b.cid) || 0;
    const watchedMs = Math.max(0, Math.floor(Number(b.watchedMs) || 0));
    const durationMs = Math.max(0, Math.floor(Number(b.durationMs) || 0));
    if (!impid) { res.writeHead(400, cors()); return res.end(JSON.stringify({ ok: false, reason: 'MISSING_IMPID' })); }
    // 你自己的发奖裁决位：在这里接你的用户体系（谁领的、今日是否超限、资格是否有效）。
    // 平台不要求这一步，但奖励发到"人"的合法性由你负责。
    if (durationMs > 0 && watchedMs / durationMs < MIN_RATIO) {
      res.writeHead(200, cors()); return res.end(JSON.stringify({ ok: true, granted: false, reason: 'INCOMPLETE_WATCH' }));
    }
    const ts = Date.now();
    try {
      const r = await fetch(PLATFORM + '/s2s/reward', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ impid, cid, publisher: PUB_DOMAIN, watchedMs, durationMs, ts, sig: hmac(impid, cid, watchedMs, durationMs, ts) }),
      });
      const d = await r.json().catch(() => ({}));
      res.writeHead(200, cors());
      return res.end(JSON.stringify({ ok: true, granted: !!d.granted, reason: d.why || d.reason || (d.granted ? 'GRANTED' : 'S2S_REJECTED') }));
    } catch (e) {
      res.writeHead(502, cors());
      return res.end(JSON.stringify({ ok: false, reason: 'PLATFORM_UNREACHABLE', detail: e.message }));
    }
  });
});

function cors() { return { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': ALLOW_ORIGIN }; }

server.listen(PORT, () => console.log('reward server on :' + PORT + ' → ' + PLATFORM + '/s2s/reward'));
