/**
 * routes_admin_misc.js —— admin 杂项域（一次性桩 / 人工运维动作 / 调优手动触发）
 * 2026-11-01 从 server.js 拆出（路由外置收尾·批E）。行为不变：块体逐字节搬运。
 * 覆盖 5 条：
 *   POST /api/admin/bind-remaining-creatives   410 桩（一次性回填已下线，指引到 auto-review）
 *   POST /api/admin/account/verify-email       线下核实身份后代为置位邮箱（必须写核实依据）
 *   POST /api/admin/alert-test                 手动触发测试告警（验证飞书/企微/Slack 链路）
 *   POST /api/admin/budget-tune/run            预算调优手动触发（默认预览；dry_run=0 + confirm=1 才实跑）
 *   GET  /api/admin/budget-tune/log            调优日志
 * 挂载（server.js，BudgetTuner 实例化之后 —— budgetTuner 是后置 let，提前引用会 TDZ）：
 *   require('./routes_admin_misc')({ app, pool, security, pushAlertWebhook, budgetTuner });
 * pushAlertWebhook 本体留在 server.js（checkAlerts/heartbeat/geo/growth 多域共用），此处 ctx 注入。
 */
'use strict';
const security = require('./security');

module.exports = function register(ctx) {
  const { app, pool, pushAlertWebhook, budgetTuner } = ctx || {};
  if (!app || !pool || typeof pushAlertWebhook !== 'function')
    throw new Error('[routes_admin_misc] missing ctx: app/pool/pushAlertWebhook');

  if (budgetTuner) {
  // 管理员手动触发：默认就是只读预演；实跑必须显式 dry_run=0 + confirm=1（2026-11-06）。
  // 此前不带 ?dry_run=1 即为实跑，与调优台「预览 → 确认执行」的承诺相反；
  // 现在连 admin 也要先看到建议再确认，服务端同时有 budget_tuner.run 的 confirm 硬闸兜底。
  app.post('/api/admin/budget-tune/run', security.requireAdmin('budgettune'), async (req, res) => {
    try {
      const b = req.body || {};
      const wantApply = String(req.query.dry_run) === '0' || String(b.dry_run) === '0' || b.dry_run === false;
      const confirmed = b.confirm === true || String(b.confirm) === '1' || req.query.confirm === '1';
      // 2026-12-04 P0：全表扫描必须显式授权（引擎层已把「不传 advertiser」从静默全表改为拒绝）。
      const r = await budgetTuner.run({ dryRun: !wantApply, confirm: confirmed, allowAllAdvertisers: true,
        onlyCampaigns: Array.isArray(b.campaign_ids) ? b.campaign_ids : null });
      if (wantApply && !confirmed) {
        return res.status(409).json({
          ok: false, error: 'CONFIRM_REQUIRED', code: 'CONFIRM_REQUIRED', preview: r,
          hint: '先跑一次预览（不带参数默认就是），确认建议后再带 confirm=1 执行；本次未修改任何预算',
        });
      }
      res.json(r);
    } catch (e) { res.status(500).json({ error: e.message }); }
  });
  app.get('/api/admin/budget-tune/log', security.requireAdmin('budgettune'), async (req, res) => {
    try {
      const [rows] = await pool.query('SELECT * FROM budget_tune_log ORDER BY id DESC LIMIT ?',
        [Math.min(200, Number(req.query.limit || 50))]);
      res.json({ ok: true, rows });
    } catch (e) { res.status(500).json({ error: e.message }); }
  });
  }

// 运维/初始化回填 POST /api/admin/bind-remaining-creatives 已下线（2026-10-27 孤儿分诊）：
// 一次性修复脚本，同逻辑保留在 scripts/bind_remaining_creatives.js；兜底走 campaigns/auto-review。410 桩带指引。
app.post('/api/admin/bind-remaining-creatives', (req, res) => {
  res.status(410).json({
    ok: false, error: 'BIND_REMAINING_REMOVED',
    message: '一次性回填已下线：同逻辑在 scripts/bind_remaining_creatives.js；运行期兜底走批量自动过审。',
    see: ['/api/admin/campaigns/auto-review'],
  });
});


// SMTP 未配置时的兜底：验证码既发不出去、又严禁在接口里回显，客户会卡死在
// "注册了 → 验证不了邮箱 → 充不了值"。与其把验证码回显出来（等于没有验证），
// 不如给运营一条【线下核实身份后代为置位】的显式通道，且必须写明核实依据（合同号/通话记录）留审计。
app.post('/api/admin/account/verify-email', security.requireAuth('admin'), async (req, res) => {
  const b = req.body || {};
  const username = String(b.username || '').trim();
  const type = String(b.type || 'advertiser').toLowerCase() === 'publisher' ? 'publisher' : 'advertiser';
  const note = String(b.note || '').trim();
  if (!username) return res.status(400).json({ error: 'username 必填' });
  if (note.length < 4) return res.status(400).json({ error: 'note 必填（≥4 字）：填写身份核实依据，如「已签合同 HT-2026-001」或「电话核对」' });
  try {
    const [r] = await pool.query('UPDATE accounts SET email_verified=1, verify_code=NULL, verify_code_expires=0 WHERE username=? AND type=?', [username, type]);
    if (!r.affectedRows) return res.status(404).json({ error: '账号不存在或类型不符' });
    await security.logAudit(req, 'admin:email_verified_manual', username, 'type=' + type + ' basis=' + note.slice(0, 160));
    res.json({ ok: true, username, type, email_verified: 1 });
  } catch (e) { res.status(500).json({ error: e.message }); }
});


// 运营：手动触发一次测试告警，验证飞书/企微/Slack 推送链路（pushAlertWebhook 自动识别格式）
app.post('/api/admin/alert-test', security.requireAuth('admin'), async (req, res) => {
  try {
    await pushAlertWebhook({ level: 'info', kind: 'test', msg: '这是一条测试告警（验证飞书机器人推送链路是否正常）' });
    res.json({ ok: true, webhook_configured: !!process.env.ALERT_WEBHOOK });
  } catch (e) { res.status(500).json({ error: e.message }); }
});
};
