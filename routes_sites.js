/* routes_sites.js —— Sites 站点注册表 API + /sites/* 分流（R6，2026-10-30）
 *
 * 设计（已获批准）：
 *   · Sites 是独立子应用（openrtb-bidder/sites/，Next 15.5 + React 19），与主站零共享依赖；
 *   · 主站只做两件事：① 站点注册表 API（建站/发布/列表，落 MySQL sites 表——sites_list 从此有真实数据）；
 *                        ② /sites/* 分流入口：把已发布站点的请求代理到子应用（SITES_ORIGIN，默认 127.0.0.1:8442），
 *                          与 /tool/astro 的 Vercel 分流同一模式；未发布/不存在 → 品牌 404。
 *   · 数据契约只走 API：子应用渲染时回源 /api/sites/list；主站不读子应用的任何内部结构。
 *
 * 端点：
 *   GET  /api/sites/list            公开：站点清单（status 一并返回，调用方自行过滤）
 *   POST /api/sites                 管理员：创建站点 {name, slug, template}
 *   POST /api/sites/:id/publish     管理员：发布（draft → published）
 *
 * 表：sites（幂等建表，见 ensureSitesTable）
 */
'use strict';

const SITES_ORIGIN = process.env.SITES_ORIGIN || 'http://127.0.0.1:8442';
const SLUG_RE = /^[a-z0-9][a-z0-9-]{1,40}$/;
const TEMPLATES = ['landing', 'card'];

async function ensureSitesTable(pool) {
  await pool.query(`CREATE TABLE IF NOT EXISTS sites (
    id INT AUTO_INCREMENT PRIMARY KEY,
    name VARCHAR(80) NOT NULL,
    slug VARCHAR(48) NOT NULL UNIQUE,
    template VARCHAR(24) NOT NULL DEFAULT 'landing',
    status VARCHAR(12) NOT NULL DEFAULT 'draft',
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    published_at DATETIME NULL
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`);
}

function slugify(name) {
  const s = String(name || '').toLowerCase().trim()
    .replace(/[^a-z0-9\u4e00-\u9fa5]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40);
  return s || 'site';
}

module.exports.mount = function mount({ app, pool, security }) {
  // 子应用回源用（force-dynamic 页面每次请求拉取），必须幂等且早于路由注册
  ensureSitesTable(pool).catch((e) => console.error('[sites] ensure table:', e.message));

  app.get('/api/sites/list', async (req, res) => {
    try {
      const [rows] = await pool.query('SELECT id,name,slug,template,status,created_at,published_at FROM sites ORDER BY id');
      res.json({ ok: true, sites: rows });
    } catch (e) { res.status(500).json({ ok: false, error: e.message }); }
  });

  app.post('/api/sites', security.requireAuth('admin'), async (req, res) => {
    try {
      const name = String((req.body && req.body.name) || '').trim().slice(0, 80);
      let slug = String((req.body && req.body.slug) || slugify(name)).toLowerCase().trim().slice(0, 48);
      const template = TEMPLATES.indexOf(String((req.body && req.body.template) || 'landing')) >= 0
        ? String((req.body && req.body.template)) : 'landing';
      if (!name) return res.status(400).json({ ok: false, error: 'name required' });
      if (!SLUG_RE.test(slug)) return res.status(400).json({ ok: false, error: 'slug 只允许小写字母/数字/连字符（2–41 位）' });
      // 冲突自动加后缀（-2/-3…），建站是自助动作，不让用户撞slug就 400
      for (let i = 0; i < 20; i++) {
        const trySlug = i === 0 ? slug : slug + '-' + (i + 1);
        const [[dup]] = await pool.query('SELECT id FROM sites WHERE slug=?', [trySlug]).catch(() => [[]]);
        if (!dup) { slug = trySlug; break; }
      }
      const [r] = await pool.query('INSERT INTO sites (name,slug,template,status) VALUES (?,?,?,?)', [name, slug, template, 'draft']);
      await security.logAudit(req, 'sites:create', 'site#' + r.insertId, name + ' /' + slug + ' tpl=' + template);
      res.json({ ok: true, id: r.insertId, name, slug, template, status: 'draft' });
    } catch (e) { res.status(500).json({ ok: false, error: e.message }); }
  });

  app.post('/api/sites/:id/publish', security.requireAuth('admin'), async (req, res) => {
    try {
      const id = Number(req.params.id) || 0;
      const [r] = await pool.query("UPDATE sites SET status='published', published_at=NOW() WHERE id=?", [id]);
      if (!r.affectedRows) return res.status(404).json({ ok: false, error: 'not found' });
      await security.logAudit(req, 'sites:publish', 'site#' + id, 'published');
      res.json({ ok: true, id, status: 'published' });
    } catch (e) { res.status(500).json({ ok: false, error: e.message }); }
  });

  // ── /sites/* 分流：已发布站点代理到子应用；其余品牌 404 ───────────────
  // 页面路径 /sites/:slug → 子应用 /s/:slug；子应用静态资源 /_next/* 原样透传。
  app.get('/sites/:slug', async (req, res) => {
    try {
      const slug = String(req.params.slug || '').toLowerCase();
      const [[site]] = await pool.query("SELECT id,name,slug FROM sites WHERE slug=? AND status='published'", [slug]).catch(() => [[]]);
      if (!site) return res.status(404).send('<meta charset="utf-8"><body style="background:#0a0e1a;color:#e8eefc;font-family:system-ui;padding:48px"><h2>站点不存在或未发布</h2><p style="color:#8fa1c4">/sites/' + slug.replace(/[<>&"]/g, '') + ' —— 回 <a style="color:#7dd3fc" href="/home.html">AppLink 首页</a></p></body>');
      const upstream = await fetch(SITES_ORIGIN + '/s/' + encodeURIComponent(slug), { headers: { 'x-sites-proxy': '1' } });
      res.status(upstream.status);
      const ct = upstream.headers.get('content-type'); if (ct) res.set('Content-Type', ct);
      const buf = Buffer.from(await upstream.arrayBuffer());
      return res.send(buf);
    } catch (e) {
      // 子应用没起来时分流层明确报因（不静默 500 白屏）
      res.status(502).json({ ok: false, error: 'sites subapp unreachable', detail: String(e.message), hint: 'cd sites && npm run start（8442）；或部署 Cloudflare 后改 SITES_ORIGIN' });
    }
  });
};
