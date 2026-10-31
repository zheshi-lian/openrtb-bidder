/**
 * routes_case_study.js —— 案例（Case Study）只读端点
 * ---------------------------------------------------------------
 * 挂载方式（server.js，一行）：
 *   require('./routes_case_study')({ app, pool, security });
 *
 * 端点：
 *   GET /api/public/case-study           默认 3 个案例 + 全站概览
 *   GET /api/public/case-study?limit=5   取前 N 个（上限 10）
 *   GET /api/public/case-study?key=域名  只看一个
 *
 * 为什么匿名开放：访客还没登录，案例是他判断"要不要留下联系方式"的第一个依据；
 * 要求先登录才能看，等于把刚产生兴趣的人挡在门外（与 growth-lead 是同一条判断）。
 *
 * 缓存 5 分钟：案例数据来自聚合查询，不是毫秒级数据；每次请求都重算没必要，
 * 但也不能缓存成"上周的数字"（对照时会发现偏旧）。5 分钟是"够实时、成本可接受"的折中。
 *
 * 口径纪律：响应体里必须带 caliber 说明 —— 任何把这份数据当真钱收入去引用的场合，
 * 第一眼就得看到"演示环境 · 记账口径"。这不是客气，是避免对外虚假陈述。
 */
const path = require('path');

const CACHE_TTL_MS = 5 * 60 * 1000;
const cache = new Map();

module.exports = function register(ctx) {
  const { app, pool, security } = ctx || {};
  if (!app || !pool || !security) throw new Error('[routes_case_study] missing ctx: app/pool/security');
  const caseStudy = require(path.join(__dirname, 'case_study.js'));

  app.get('/api/public/case-study', async (req, res) => {
    const limit = Math.max(1, Math.min(10, Number(req.query.limit) || 3));
    const key = String(req.query.key || '').trim();
    try {
      // 口径标签跟随平台真实模式（缓存键带模式，避免切模式后 5 分钟内标签漂移）
      const [[modeRow]] = await pool.query("SELECT v FROM system_config WHERE k='platform_mode'").catch(() => [[]]);
      const mode = (modeRow && modeRow.v) === 'production' ? 'production' : 'test';
      const ck = limit + '|' + key + '|' + mode;
      const hit = cache.get(ck);
      if (hit && Date.now() - hit.at < CACHE_TTL_MS) {
        return res.json(Object.assign({}, hit.body, { cached: true, cache_age_sec: Math.round((Date.now() - hit.at) / 1000) }));
      }
      const opts = { limit: Math.max(limit, key ? 20 : limit) };
      if (key) opts.key = key;
      const [cases, overview] = await Promise.all([
        caseStudy.buildCases(pool, opts),
        caseStudy.overview(pool),
      ]);
      const body = {
        ok: true, generated_at: new Date().toISOString(),
        caliber: caseStudy.caliberFor(mode), overview, cases,
        how_to_reproduce: 'node scripts/case_study_data.js（同一份引擎，任何人对任何数字都能自己算一遍）',
      };
      cache.set(ck, { at: Date.now(), body });
      res.json(body);
    } catch (e) {
      res.status(500).json({ ok: false, error: e.message });
    }
  });
};
