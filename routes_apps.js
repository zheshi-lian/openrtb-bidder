/**
 * routes_apps.js —— 应用实体域（对标 AppLovin「先添加应用」：支持 App bundle，不只 domain）
 * 2026-11-01 从 server.js 拆出（路由外置收尾·批F）。行为不变：块体逐字节搬运。
 * 覆盖 3 条（媒体自服务 + admin；publishable_key 不可用 —— 服务端密钥守卫）：
 *   POST   /api/apps      新建应用（站点型媒体 bundle 缺省回落域名）
 *   GET    /api/apps      应用列表（媒体只看自己；admin 看 200 条）
 *   DELETE /api/apps/:id  删除应用（媒体只能删自己的）
 * 挂载（server.js，原 POST /api/apps 注册位）：
 *   require('./routes_apps')({ app, pool, publisherOrApiKey, requireSecretKey });
 */
'use strict';

module.exports = function register(ctx) {
  const { app, pool, publisherOrApiKey, requireSecretKey } = ctx || {};
  if (!app || !pool || typeof publisherOrApiKey !== 'function' || typeof requireSecretKey !== 'function')
    throw new Error('[routes_apps] missing ctx: app/pool/publisherOrApiKey/requireSecretKey');

// ===== ⑦ 应用实体（对标 AppLovin「先添加应用」：支持 App bundle，不只 domain）=====
app.post('/api/apps', publisherOrApiKey, requireSecretKey, async (req, res) => {
  const b = req.body || {};
  const pub = (req.account.t === 'publisher') ? req.account.s : String(b.publisher || '').trim();
  if (!pub) return res.status(400).json({ error: 'publisher(域名) 必填' });
  // 站点型媒体入驻只填了 domain、未填 bundle：回退到域名作为站点标识，避免"入驻只填 domain、建 app 又卡 bundle"
  const bundle = String(b.bundle || '').trim() || pub;
  try {
    const [r] = await pool.query('INSERT INTO apps (publisher,platform,bundle,name,status) VALUES (?,?,?,?,1)',
      [pub, String(b.platform || 'android').toLowerCase(), bundle, String(b.name || '').trim() || bundle]);
    res.json({ ok: true, id: r.insertId });
  } catch (e) { res.status(500).json({ error: e.message }); }
});
app.get('/api/apps', publisherOrApiKey, requireSecretKey, async (req, res) => {
  try {
    const rows = (req.account.t === 'publisher')
      ? (await pool.query('SELECT * FROM apps WHERE publisher=? ORDER BY id DESC', [req.account.s]))[0]
      : (await pool.query('SELECT * FROM apps ORDER BY id DESC LIMIT 200'))[0];
    res.json(rows);
  } catch (e) { res.status(500).json({ error: e.message }); }
});
app.delete('/api/apps/:id', publisherOrApiKey, requireSecretKey, async (req, res) => {
  const id = +req.params.id;
  try {
    if (req.account.t === 'publisher') {
      const [[mine]] = await pool.query('SELECT id FROM apps WHERE id=? AND publisher=?', [id, req.account.s]);
      if (!mine) return res.status(403).json({ error: '无权删除他人的应用' });
    }
    await pool.query('DELETE FROM apps WHERE id=?', [id]);
    res.json({ ok: true });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

};
