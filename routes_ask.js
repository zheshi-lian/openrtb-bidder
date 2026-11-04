/* routes_ask.js —— 匿名访客问答「Ask AppLink」端点（2026-11-05 内容审查 F3 残留项）
 *
 * 上线依据（用户裁定门）：先验证体验，达标才放。验证台 scripts/ask_eval.js 实测 10 题：
 * 10/10 正确、零幻觉（客户名陷阱如实答"不敢乱编"、越界题婉拒导流）、均 3.8s、口径与代码一致，
 * 可疑声称全部溯源到接地资料 → 体验达标，最小化上线。
 *
 * 端点：POST /api/public/ask { q }  → { ok, text, path?, ms }
 * 设计：
 *   - 接地唯一来源 = public/llms-full.txt（5.2KB，本就为 AI 引擎准备的结构化摘要）；
 *     prompt 硬约束「不确定就说不知道，绝不编造客户名/数字/承诺」——验证台实测有效；
 *   - 不碰 900 行的 routes_ai_tool.js：独立小文件、独立限流（10/min/IP + 50/day/IP），
 *     输入 ≤200 字，缓存 10 分钟（同问不重烧 token）；
 *   - LLM 失败/未配置 → 诚实兜底（"暂时答不了"+演示地图入口），绝不返回编造内容；
 *   - 挂载（server.js）：require('./routes_ask')({ app, llm });
 */
'use strict';
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const GROUND = fs.readFileSync(path.join(__dirname, 'public', 'llms-full.txt'), 'utf8');
const SYSTEM = [
  '你是 AppLink（dellai.xyz）官网的访客问答助手。只依据【资料】回答，不确定就说不知道，绝不编造客户名、数字或承诺。',
  '回答用简体中文，口语、短段落，180 字以内，结尾最多给一个相关页面的站内路径（如 /tool/tarot.html）。',
  '访客问与平台无关的事（写诗、闲聊、其他公司产品）：礼貌说明你只懂 AppLink 相关问题，并给一个最相关的站内入口。',
  '资料：', GROUND,
].join('\n');

const MAX_Q = 200;
const RATE_WINDOW = 60 * 1000, RATE_MAX = 10;      // 每分钟
const DAY_WINDOW = 24 * 3600 * 1000, DAY_MAX = 50; // 每日上限（成本护栏）
const CACHE_TTL = 10 * 60 * 1000;
const cache = new Map();
const hits = new Map(); // ip -> {minute:[], day:[]}

function rateOk(ip) {
  const now = Date.now();
  const rec = hits.get(ip) || { minute: [], day: [] };
  rec.minute = rec.minute.filter(t => now - t < RATE_WINDOW);
  rec.day = rec.day.filter(t => now - t < DAY_WINDOW);
  if (rec.minute.length >= RATE_MAX || rec.day.length >= DAY_MAX) { hits.set(ip, rec); return false; }
  rec.minute.push(now); rec.day.push(now);
  hits.set(ip, rec);
  if (hits.size > 5000) hits.clear(); // 粗暴防涨
  return true;
}

function cacheGet(k) {
  const hit = cache.get(k);
  if (hit && Date.now() - hit.t < CACHE_TTL) return hit.v;
  cache.delete(k);
  return null;
}

const FALLBACK = '这个问题我暂时答不了（问答服务开小差了）。你可以直接看演示地图 /demo.html，或到免费产品目录 /free-tools.html 亲手试一遍——比我说什么都直观。';

module.exports = function register(ctx) {
  const { app, llm } = ctx || {};
  if (!app) throw new Error('[routes_ask] missing ctx: app');
  if (!llm || llm.ENABLED === false || typeof llm.chat !== 'function') {
    console.warn('[routes_ask] LLM 未启用——/api/public/ask 返回诚实兜底，不假装智能');
  }

  app.post('/api/public/ask', async (req, res) => {
    const t0 = Date.now();
    const ip = (req.headers['x-forwarded-for'] || req.socket.remoteAddress || 'anon').toString().split(',')[0].trim();
    if (!rateOk(ip)) return res.status(429).json({ ok: false, error: '问得太快啦，休息一下再问' });
    const q = String((req.body || {}).q || '').trim().slice(0, MAX_Q);
    if (!q) return res.status(400).json({ ok: false, error: '想问什么呀？' });

    const key = crypto.createHash('sha1').update(q).digest('hex');
    const hit = cacheGet(key);
    if (hit) return res.json(Object.assign({ ms: Date.now() - t0, cached: true }, hit));

    let text = null;
    if (llm && llm.ENABLED && typeof llm.chat === 'function') {
      try {
        const out = await llm.chat(SYSTEM, q, false, { timeoutMs: 30000, maxTokens: 800, temperature: 0.4 });
        text = typeof out === 'string' && out.trim() ? out.trim() : null;
      } catch (e) { console.warn('[routes_ask] llm:', e.message); }
    }
    const answer = text || FALLBACK;
    const payload = { ok: true, text: answer, degraded: !text };
    cache.set(key, { t: Date.now(), v: payload });
    if (cache.size > 2000) cache.clear();
    res.json(Object.assign({ ms: Date.now() - t0 }, payload));
  });
};
