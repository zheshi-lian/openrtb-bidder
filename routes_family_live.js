/**
 * 家庭作业本 · 真实数据源公开代理（/api/family-live/*）
 * ---------------------------------------------------------------
 * 为什么单独一条前缀：/api/family/* 要求登录（钉钉拉取的自有家庭数据）。
 *   而这里的源是 qwenwork 家庭日历——它本身已是【公开只读】页面。
 *   qwenwork 未放开 CORS，浏览器直连会被同源策略拦，所以由本服务器代理一层：
 *   前端只调 /api/family-live/*，服务端去抓 qwenwork /api/data 再映射返回。
 *
 * ⚠ 路径必须用 /api/family-live（连字符），Express 的 app.use('/api/family')
 *   不会匹配 /api/family-live（前缀后必须紧跟 '/'），因此天然在鉴权前缀之外。
 *
 * 端点（均只读 / 本地记账）：
 *   GET  /api/family-live/status          真实班级(members) + 作业统计
 *   GET  /api/family-live/events          映射后的家庭日历事件（可 ?child= 过滤）
 *   POST /api/family-live/pull            { child?, force? } → 拉取事件
 *   POST /api/family-live/event-done      { id } → 本地标记完成（不回写 qwen）
 */
module.exports = function register(ctx) {
  const { app, security } = ctx || {};
  if (!app) throw new Error('[routes_family_live] missing ctx: app');
  const qwen = require('./family_qwenwork');
  const fs = require('fs');
  const path = require('path');

  // ── 2026-10-28 多家庭绑定：登录用户可绑定自己的 qwenwork 家庭日历实例 ──
  // 未登录/未绑定 → 走站主默认源（demo，页面会明确标注「演示数据」）。
  // 绑定前先探测 {base}/api/data 可达且结构合法（tasks/members 数组），防止绑一个死地址。
  const SRC_FILE = path.join(__dirname, 'data', 'family_qwenwork_sources.json');
  let sources = {};
  try { if (fs.existsSync(SRC_FILE)) sources = JSON.parse(fs.readFileSync(SRC_FILE, 'utf8')) || {}; } catch (e) { sources = {}; }
  function saveSources() {
    try {
      const tmp = SRC_FILE + '.tmp';
      fs.writeFileSync(tmp, JSON.stringify(sources, null, 1));
      fs.renameSync(tmp, SRC_FILE);
    } catch (e) { /* 磁盘问题不崩 */ }
  }
  function userBase(req) {
    // 公开路由里的可选身份：带合法令牌且绑定过 → 用自己的源
    const acc = security && security.accountFromReq ? security.accountFromReq(req) : null;
    const key = acc && acc.u ? String(acc.u) : '';
    const hit = key && sources[key];
    return hit ? String(hit.base || '') : '';
  }
  async function probeBase(base) {
    const ctrl = new AbortController();
    const to = setTimeout(() => ctrl.abort(), 8000);
    try {
      const r = await fetch(base.replace(/\/+$/, '') + '/api/data', { signal: ctrl.signal });
      if (!r.ok) return 'HTTP ' + r.status;
      const j = await r.json();
      if (!j || typeof j !== 'object') return '结构不对（缺少 tasks）';
      if (!Array.isArray(j.tasks)) return '结构不对（tasks 不是数组）';
      if (!Array.isArray(j.members || [])) return '结构不对（members 不是数组）';
      return '';
    } catch (e) {
      return String((e && e.message) || e).slice(0, 120);
    } finally { clearTimeout(to); }
  }

  // 查询绑定状态（可选登录）
  app.get('/api/family-live/config', async (req, res) => {
    try {
      const acc = security && security.accountFromReq ? security.accountFromReq(req) : null;
      const key = acc && acc.u ? String(acc.u) : '';
      const hit = key && sources[key];
      let family = '', taskTotal = 0;
      if (hit) {
        const j = await qwen.fetchData(false, hit.base);
        if (j) { family = j.family || ''; taskTotal = (j.tasks || []).length; }
      }
      res.json({ ok: true, logged_in: !!key, bound: !!hit, base: hit ? hit.base : '', family, taskTotal, bound_at: hit ? hit.at : 0 });
    } catch (e) { res.status(500).json({ ok: false, error: e.message }); }
  });

  // 绑定/更换自己的源（需登录）
  app.post('/api/family-live/config', async (req, res) => {
    try {
      const acc = security && security.accountFromReq ? security.accountFromReq(req) : null;
      if (!acc || !acc.u) return res.status(401).json({ ok: false, error: '需要登录后才能绑定自己的家庭' });
      const raw = String((req.body || {}).base || '').trim();
      if (!/^https:\/\//.test(raw)) return res.status(400).json({ ok: false, error: '地址要以 https:// 开头' });
      const base = raw.replace(/\/+$/, '');
      if (base.length > 200) return res.status(400).json({ ok: false, error: '地址过长' });
      const err = await probeBase(base);
      if (err) return res.status(400).json({ ok: false, error: '数据源校验失败：' + err });
      sources[String(acc.u)] = { base, at: Date.now() };
      saveSources();
      const j = await qwen.fetchData(false, base);
      res.json({ ok: true, base, family: (j && j.family) || '', taskTotal: j ? (j.tasks || []).length : 0 });
    } catch (e) { res.status(500).json({ ok: false, error: e.message }); }
  });

  // 解绑（需登录）
  app.delete('/api/family-live/config', (req, res) => {
    const acc = security && security.accountFromReq ? security.accountFromReq(req) : null;
    if (!acc || !acc.u) return res.status(401).json({ ok: false, error: '需要登录' });
    delete sources[String(acc.u)];
    saveSources();
    res.json({ ok: true });
  });

  app.get('/api/family-live/status', async (req, res) => {
    try { res.json(await qwen.status({ base: userBase(req) })); }
    catch (e) { res.status(500).json({ ok: false, error: e.message }); }
  });

  app.get('/api/family-live/events', async (req, res) => {
    try {
      const r = await qwen.pull({ child: String(req.query.child || '') || undefined, base: userBase(req) });
      res.json({ ok: r.ok, events: r.items || [], error: r.error || '' });
    } catch (e) { res.status(500).json({ ok: false, error: e.message, events: [] }); }
  });

  app.post('/api/family-live/pull', async (req, res) => {
    try {
      const b = req.body || {};
      res.json(await qwen.pull({ child: String(b.child || '') || undefined, force: !!b.force, base: userBase(req) }));
    } catch (e) { res.status(500).json({ ok: false, error: e.message, items: [] }); }
  });

  app.post('/api/family-live/event-done', (req, res) => {
    try { res.json(qwen.markDone(String((req.body || {}).id || ''))); }
    catch (e) { res.status(500).json({ ok: false, error: e.message }); }
  });
};
