/**
 * routes_voc.js —— 模块 G：授权式 VOC 净室（Shulex 类"爬评论"的合规替代）
 * ---------------------------------------------------------------------------
 * 挂载方式（server.js，一行）：
 *   require('./routes_voc')({ app, security, vocCleanroom });
 *
 * 端点：
 *   GET  /api/voc/status    净室快照 + 面板（免鉴权：只出聚合，不含原文）
 *   POST /api/voc/source    登记一个授权来源（谁授权、授权范围）
 *   POST /api/voc/ingest    入向写入（原文不落库：只留主题标签 + 情感极性 + 掩码样例）
 *   GET  /api/voc/topics    主题聚合（小样本单元格默认抑制，?suppressed=1 才展示）
 *
 * 2026-11-01 从 server.js 外置：这 4 条此前与 smb-event 的 4 条混在同一段内联代码里，
 * 而 VOC 是独立模块 G，挂在别的文件里找不到。
 */
module.exports = function register(ctx) {
  const { app, security, voc } = ctx || {};
  if (!app || !security) throw new Error('[routes_voc] missing ctx: app/security');
  const VOC = voc || ctx.vocCleanroom;
  if (!VOC) throw new Error('[routes_voc] missing ctx: voc (vocCleanroom)');

  const ROLE_AUTH = security.requireAuth('admin', 'advertiser', 'publisher');
  // 权限矩阵（2026-11-18）：VOC 净室只存主题标签/情感极性/掩码样例，原文不落库，
  // 属访客可见的免费演示模块 → 读写均匿名可用；不涉及真实账户/资金。
  const PUBLIC = security.allowPublic;   // 显式公开标记（见 security.js），非漏挂鉴权

  // 免鉴权：只输出聚合状态（k 匿名阈值与抑制计数），不含任何客户原文
  app.get('/api/voc/status', (_, res) => res.json(Object.assign(VOC.snapshot(), VOC.panel())));

  app.post('/api/voc/source', PUBLIC, async (req, res) => {
    try { res.json(await VOC.registerSource(req.body || {})); }
    catch (e) { res.status(500).json({ error: e.message }); }
  });
  // 原文不落库：只保留主题标签 + 情感极性 + 掩码样例
  app.post('/api/voc/ingest', PUBLIC, async (req, res) => {
    try { res.json(await VOC.ingest(req.body || {})); }
    catch (e) { res.status(500).json({ error: e.message }); }
  });
  app.get('/api/voc/topics', PUBLIC, async (req, res) => {
    try {
      res.json(await VOC.topics({
        source_id: req.query.source_id, period: req.query.period,
        include_suppressed: req.query.suppressed === '1',
      }));
    } catch (e) { res.status(500).json({ error: e.message }); }
  });

  return {
    routes: ['/api/voc/status', '/api/voc/source', '/api/voc/ingest', '/api/voc/topics'],
  };
};
