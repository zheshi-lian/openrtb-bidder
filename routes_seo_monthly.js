/**
 * routes_seo_monthly.js —— 月度运势刷新状态（2026-12-04）
 *
 * GET /api/seo/monthly-status → JSON（no-store）：当月内容是否就绪、连续失败次数、上次成功月份、
 *   最后一条错误。字段由 monthly_refresh.status() 产出，这里只做访问控制与序列化。
 *
 * 访问控制（2026-12-04 收紧）：这是运维接口，不是给访客看的。
 *   · 本机直连（无 X-Forwarded-For、来源是 127.0.0.1/::1）放行 —— 方便 curl 与本地脚本；
 *   · 其它来源走项目既有的 security.requireAdmin（管理员令牌 / 管理员账号）。
 *   公开它等于对外广播「内容正在失效」，等于给攻击者一个挑时间的信号，没有收益。
 */
'use strict';

const monthly = require('./monthly_refresh');

function isLoopbackDirect(req) {
  // 经过反向代理时 req.ip 也是 127.0.0.1，所以只要有 XFF 就一律不算本机直连。
  if (String(req.headers['x-forwarded-for'] || '').trim()) return false;
  const ip = String((req.socket && req.socket.remoteAddress) || req.ip || '');
  return ip === '::1' || /^127\./.test(ip) || /^::ffff:127\./.test(ip);
}

module.exports = function register(ctx) {
  const { app, security } = ctx || {};
  if (!app) throw new Error('[routes_seo_monthly] missing ctx: app');

  const guard = security
    ? (req, res, next) => (isLoopbackDirect(req) ? next() : security.requireAdmin('seo:monthly')(req, res, next))
    : (req, res, next) => (isLoopbackDirect(req) ? next() : res.status(401).json({ error: 'unauthorized' }));

  app.get('/api/seo/monthly-status', guard, (req, res) => {
    res.set('Cache-Control', 'no-store, max-age=0');
    try {
      res.json(monthly.status(__dirname));
    } catch (e) {
      // 接口自身出错必须明确暴露，不能 200 + 空对象：那会让「刷新失败」看起来像「一切正常」。
      res.status(500).json({ ok: false, alert: true, error: 'status_failed', message: String((e && e.message) || e) });
    }
  });
};
