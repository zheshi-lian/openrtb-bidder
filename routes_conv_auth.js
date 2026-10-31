/**
 * routes_conv_auth.js —— 转化回传凭据统计（admin 只读）
 * ---------------------------------------------------------------------------
 * 挂载方式（server.js，一行）：
 *   require('./routes_conv_auth')({ app, pool, security, convAuthStat });
 *
 * 为什么要有这个端点：
 *   CONV_REQUIRE_AUTH（强制转化回传鉴权）迟迟不能切，是因为没有可信依据 ——
 *   原来的 conv_auth_* 计数在内存里、重启即清零，切了可能直接打断存量匿名调用方。
 *   这个端点读 conv_auth_stat 的持久化统计，直接回答"现在能不能切"。
 *
 * GET /api/admin/conv-auth-stats?days=30   (admin)
 *   → { ok, days, total, anonymous, anon_ratio, by_mode, can_switch, advice, points, recent_anon }
 */
module.exports = function register(ctx) {
  const { app, pool, security, convAuthStat } = ctx || {};
  if (!app || !pool || !security || !convAuthStat) {
    throw new Error('[routes_conv_auth] missing ctx: app/pool/security/convAuthStat');
  }

  const AUTH = security.requireAuth('admin');

  app.get('/api/admin/conv-auth-stats', AUTH, async (req, res) => {
    try {
      const s = await convAuthStat.stats(Number(req.query.days) || 30);
      res.json(s);
    } catch (e) {
      res.status(500).json({ error: String((e && e.message) || e) });
    }
  });
};
