/* routes_ops.js —— 【已下线 2026-10-27】产品自有埋点（JSONL 通道）
 *
 * 旧端点 POST /api/track/event / GET /api/track/stats 已删除：
 *   产品埋点平台化，改走 routes_product_events.js ——
 *   GET  /api/apps/telemetry/config   （publishable_key 下发）
 *   POST /api/apps/telemetry/events   （pk_ 鉴权批量上报 → MySQL app_event）
 *   GET  /api/apps/telemetry/report   （媒体/管理员漏斗×收入报表）
 *
 * 本文件保留两个 410 桩：旧版本 track.js（CDN 缓存未过期）上报时不至于静默 404 丢数，
 * 控制台/网络面板能直接看到迁移提示。缓存窗口过后可整体删除本文件。
 *
 * 注意：/api/track/conversion（广告转化归因）不在这里，在 server.js 主文件——它属于
 * 广告归因链路，与产品埋点无关，不受本次下线影响。
 */
'use strict';

module.exports = function register(ctx) {
  const { app } = ctx || {};
  if (!app) throw new Error('[routes_ops] missing app');

  const gone = function (req, res) {
    res.status(410).json({
      ok: false, error: 'PRODUCT_TRACKING_REMOVED',
      message: '产品自有埋点已下线（2026-10-27 平台化）。请升级 /track.js（?v=plat1），事件改报 /api/apps/telemetry/events（publishable_key 鉴权）。',
      see: ['/api/apps/telemetry/config', '/api/apps/telemetry/events', '/api/apps/telemetry/report'],
    });
  };
  app.post('/api/track/event', gone);
  app.get('/api/track/stats', gone);
  app.post('/api/track/stats', gone);
};
