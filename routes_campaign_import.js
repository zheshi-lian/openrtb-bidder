/**
 * routes_campaign_import.js —— 需求④「一键导入 Campaign」路由
 * ---------------------------------------------------------------
 * 挂载方式（server.js，一行）：
 *   require('./routes_campaign_import')({ app, pool, security });
 *
 * 端点（均需 admin / advertiser 登录）：
 *   GET  /api/campaigns/import/template?platform=   下载 CSV 模板（含 2 行示例）
 *   POST /api/campaigns/import/preview               上传 CSV 文本 → 映射+校验报告（不写库）
 *
 * 【设计决策】为什么没有"一键 commit"服务端端点：
 *   最终创建必须复用 POST /api/campaign（合规预检 → 去重 → 审核队列 → 扣款校验全在里面）。
 *   服务端再做一条批量写库捷径 = 两套创建语义，迟早不一致（本项目已吃过"两套配置互不相通"的亏）。
 *   所以预览通过后由浏览器逐行调 POST /api/campaign（上限 100 行），逐行报错可回显到导入面板。
 *
 * 权限：advertiser 只会建到自己名下（POST /api/campaign 已按账号强制 scope，预览不做数据写）。
 */
module.exports = function register(ctx) {
  const { app, pool, security } = ctx || {};
  if (!app || !pool || !security) throw new Error('[routes_campaign_import] missing ctx: app/pool/security');
  const importer = require('./campaign_import');
  const AUTH = security.requireAuth('admin', 'advertiser');

  app.get('/api/campaigns/import/template', AUTH, (req, res) => {
    try {
      const csv = importer.templateCsv(req.query.platform);
      res.setHeader('Content-Type', 'text/csv; charset=utf-8');
      res.setHeader('Content-Disposition', 'attachment; filename="campaign_import_template.csv"');
      res.send(csv);
    } catch (e) { res.status(500).json({ error: e.message }); }
  });

  app.post('/api/campaigns/import/preview', AUTH, (req, res) => {
    const b = req.body || {};
    const csv = String(b.csv || '');
    if (!csv.trim()) return res.status(400).json({ error: 'csv 内容为空（把导出的 CSV 全文/文件内容放进 csv 字段）' });
    if (csv.length > 512 * 1024) return res.status(413).json({ error: 'CSV 过大（>512KB），请分批导入' });
    try {
      const r = importer.parseAndMap(csv, b.platform);
      res.json(r);
    } catch (e) { res.status(400).json({ error: e.message }); }
  });

  // 支持的文件类型提示（前端 file input accept 用）——放服务端便于以后扩展 xlsx
  app.get('/api/campaigns/import/formats', AUTH, (_, res) => {
    res.json({ ok: true, platforms: importer.PLATFORMS, max_rows: importer.MAX_ROWS, accept: ['.csv', 'text/csv'] });
  });
};
