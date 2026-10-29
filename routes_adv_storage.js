/* routes_adv_storage.js —— 素材存储与清理（后端端点，2026-10-28 建立）
 * ⚠ 2026-10-29 产品决策：广告主素材库页面（adv-media.html）的「存储与清理」卡片已整体移除 ——
 *    该卡片只做占用展示 / 孤儿清理 / 删除，属平台运维视角，对广告主无价值且影响体验。
 *    本文件的端点仍保留，仅供 admin / API 复用，或供未来重建真正的「素材管理」模块时接入。
 *    不要再把这些端点当成面向广告主的功能去扩展。
 *
 * 为什么有这个模块：素材库此前只有"平铺列表"——广告主看不到自己占了多少存储、
 * 哪些视频素材在哪些计划、有没有孤儿文件（生成后未挂任何创意的 /uploads 文件）。
 * 本模块补三件事：
 *   GET    /api/advertiser/creatives/storage   存储总览（按格式计数 + 字节数 + Top 大文件 + 孤儿文件）
 *   DELETE /api/advertiser/creatives/:id       删除创意（解除计划绑定 → 无引用则删媒体文件）
 *
 * 安全纪律：
 *   - 文件只允许落在 public/uploads 内（basename 校验，杜绝路径穿越）；
 *   - 删除创意前先解除全部计划绑定；媒体文件只有在"无任何其他创意引用"时才从磁盘删除；
 *   - 全部动作写审计日志（security.logAudit）。
 */
'use strict';

const path = require('path');
const fs = require('fs');

module.exports = function register(ctx) {
  const { app, pool, security } = ctx || {};
  if (!app || !pool || !security) throw new Error('[routes_adv_storage] missing ctx');

  const UPLOAD_DIR = path.join(__dirname, 'public', 'uploads');
  const fmtBytes = (n) => {
    n = Number(n) || 0;
    if (n >= 1073741824) return (n / 1073741824).toFixed(2) + ' GB';
    if (n >= 1048576) return (n / 1048576).toFixed(2) + ' MB';
    if (n >= 1024) return (n / 1024).toFixed(1) + ' KB';
    return n + ' B';
  };
  // 只允许 /uploads/<安全文件名>：basename 归一后必须与输入一致
  function safeUploadPath(mediaUrl) {
    const u = String(mediaUrl || '');
    const m = u.match(/^\/uploads\/([A-Za-z0-9._-]+)$/);
    if (!m) return null;
    const p = path.join(UPLOAD_DIR, m[1]);
    if (path.dirname(p) !== UPLOAD_DIR) return null;
    return p;
  }
  function fileSizeOf(p) {
    try { return fs.statSync(p).size; } catch (e) { return 0; }
  }

  function scopeOf(req) {
    return (req.account && req.account.t === 'advertiser') ? req.account.s : String((req.query && req.query.advertiser) || '').trim();
  }

  // ── 存储总览 ─────────────────────────────────────────────────────────
  app.get('/api/advertiser/creatives/storage', security.requireAuth('admin', 'advertiser'), async (req, res) => {
    try {
      const adv = scopeOf(req);
      if (!adv) return res.status(400).json({ ok: false, error: 'advertiser required' });
      const [rows] = await pool.query(
        'SELECT c.id, c.title, c.format, c.type, c.media_url, c.content, c.creative_status, c.duration_sec, ' +
        'c.created_at, (SELECT COUNT(*) FROM campaign_creative cc WHERE cc.creative_id=c.id) campaign_count ' +
        'FROM creatives c WHERE c.advertiser=? ORDER BY c.id DESC', [adv]);

      const items = [];
      const byFormat = {};
      let totalBytes = 0, videoCount = 0, missingFiles = 0;
      for (const c of rows) {
        const size = c.media_url ? fileSizeOf(safeUploadPath(c.media_url) || '') : 0;
        if (c.media_url && !size) missingFiles += 1;
        totalBytes += size;
        byFormat[c.format] = (byFormat[c.format] || 0) + 1;
        if (c.format === 'rewarded' || c.format === 'interstitial' || /\.mp4$/i.test(String(c.media_url || ''))) videoCount += 1;
        items.push({
          id: c.id, title: c.title, format: c.format, type: c.type, status: c.creative_status,
          media_url: c.media_url || '', size_bytes: size, has_content: !!(c.content && String(c.content).length > 30),
          duration_sec: c.duration_sec || 0, campaign_count: Number(c.campaign_count) || 0,
          created_at: c.created_at,
        });
      }
      // 孤儿文件：/uploads 下平台生成的素材文件，未被任何创意引用
      let orphans = [];
      try {
        const [refRows] = await pool.query(
          "SELECT media_url FROM creatives WHERE media_url LIKE '/uploads/%'");
        const referenced = new Set((refRows || []).map(r => String(r.media_url).replace(/^\/uploads\//, '')));
        for (const f of fs.readdirSync(UPLOAD_DIR)) {
          if (!/\.(mp4|webm|png|jpg|jpeg)$/i.test(f)) continue;
          if (!referenced.has(f)) {
            const sz = fileSizeOf(path.join(UPLOAD_DIR, f));
            orphans.push({ file: f, size_bytes: sz });
          }
        }
      } catch (e) { /* uploads 目录不存在等 */ }
      orphans.sort((a, b) => b.size_bytes - a.size_bytes);
      const orphanBytes = orphans.reduce((a, o) => a + o.size_bytes, 0);

      res.json({
        ok: true, advertiser: adv,
        total_creatives: rows.length, by_format: byFormat, video_count: videoCount,
        total_bytes: totalBytes, total_human: fmtBytes(totalBytes),
        missing_files: missingFiles,
        top_largest: items.filter(x => x.size_bytes > 0).sort((a, b) => b.size_bytes - a.size_bytes).slice(0, 5)
          .map(x => ({ id: x.id, title: x.title, size_human: fmtBytes(x.size_bytes) })),
        orphans: { count: orphans.length, bytes: orphanBytes, human: fmtBytes(orphanBytes), files: orphans.slice(0, 20) },
        items: items.map(x => Object.assign(x, { size_human: fmtBytes(x.size_bytes) })),
      });
    } catch (e) { res.status(500).json({ ok: false, error: e.message }); }
  });


  // ── 孤儿文件清理：删除未被任何创意引用的 /uploads 文件 ───────────────
  app.post('/api/advertiser/creatives/storage/clean-orphans', security.requireAuth('admin', 'advertiser'), async (req, res) => {
    try {
      const [refRows] = await pool.query("SELECT media_url FROM creatives WHERE media_url LIKE '/uploads/%'");
      const referenced = new Set((refRows || []).map(r => String(r.media_url).replace(/^\/uploads\//, '')));
      let removed = 0, bytes = 0;
      for (const f of fs.readdirSync(UPLOAD_DIR)) {
        if (!/\.(mp4|webm|png|jpg|jpeg)$/i.test(f)) continue;
        if (referenced.has(f)) continue;
        const p2 = path.join(UPLOAD_DIR, f);
        const sz = fileSizeOf(p2);
        try { fs.unlinkSync(p2); removed++; bytes += sz; } catch (e) {}
      }
      await security.logAudit(req, 'storage:clean-orphans', 'uploads', removed + ' files');
      res.json({ ok: true, removed, bytes_freed: bytes, human: fmtBytes(bytes) });
    } catch (e) { res.status(500).json({ ok: false, error: e.message }); }
  });

  // ── 删除创意：解绑 → 无引用删文件 → 删行 ─────────────────────────────
  app.delete('/api/advertiser/creatives/:id', security.requireAuth('admin', 'advertiser'), async (req, res) => {
    try {
      const id = Number(req.params.id) || 0;
      const adv = scopeOf(req);
      const [[c]] = await pool.query('SELECT id, advertiser, title, media_url FROM creatives WHERE id=?', [id]);
      if (!c) return res.status(404).json({ ok: false, error: 'not found' });
      if (req.account.t === 'advertiser' && c.advertiser !== req.account.s) {
        return res.status(403).json({ ok: false, error: '无权删除他人素材' });
      }
      // 解除全部计划绑定（多对多真源），并清掉计划侧锁定引用
      await pool.query('DELETE FROM campaign_creative WHERE creative_id=?', [id]);
      await pool.query('UPDATE adv_campaign SET creative_id=0 WHERE creative_id=? AND advertiser=?', [id, c.advertiser]);
      // 引用清零后，媒体文件若无其他创意引用则删除
      let fileDeleted = false;
      if (c.media_url) {
        const p = safeUploadPath(c.media_url);
        if (p) {
          const [[ref]] = await pool.query('SELECT COUNT(*) n FROM creatives WHERE media_url=? AND id<>?', [c.media_url, id]);
          if (Number(ref.n) === 0) { try { fs.unlinkSync(p); fileDeleted = true; } catch (e) {} }
        }
      }
      await pool.query('DELETE FROM creatives WHERE id=?', [id]);
      await security.logAudit(req, 'creative:delete', 'creatives', String(id));
      res.json({ ok: true, id, file_deleted: fileDeleted });
    } catch (e) { res.status(500).json({ ok: false, error: e.message }); }
  });
};
