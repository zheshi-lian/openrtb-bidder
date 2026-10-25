/**
 * 家庭作业本路由（/api/family/*）
 * ---------------------------------------------------------------
 * 为什么外置：server.js 755KB，按既定纪律不再往里插路由，只在 /api/family 前缀后一行挂载。
 *
 * 挂载方式（server.js）：
 *   app.use('/api/family', security.requireAuth('admin', 'advertiser', 'publisher'));
 *   require('./routes_family_homework')({ app, security });
 *
 * 端点：
 *   GET  /api/family/status     通道状态 / 各群放学时间与倒计时 / 今日已收消息数
 *   POST /api/family/pull       按放学时间门控拉取今日作业（未放学只返倒计时+昨日作业）
 *   POST /api/family/agent      日历管理 Agent：{ text, apply } 文字/语音转写 → 结构化日程
 *   GET  /api/family/events     当前家庭日历事件（刷新后不丢）
 *   POST /api/family/event-done { id }  标记完成（持久化）
 *
 * 隐私：班级群消息是家庭数据，整个前缀要求登录；响应只含结构化条目，不含聊天原文。
 */
module.exports = function register(ctx) {
  const { app, security } = ctx || {};
  if (!app || !security) throw new Error('[routes_family_homework] missing ctx: app/security');
  const family = require('./family_dingtalk');

  // 进程启动即连钉钉 Stream（失败只记状态，不影响服务）
  family.startStream();

  app.get('/api/family/status', (req, res) => {
    try { res.json(family.status()); }
    catch (e) { res.status(500).json({ ok: false, error: e.message }); }
  });

  app.post('/api/family/pull', (req, res) => {
    try { res.json(family.pullHomework(req.body || {})); }
    catch (e) { res.status(500).json({ ok: false, error: e.message }); }
  });

  // 群名自动解析：填钉钉里的群名 → 命中 openConversationId（配置匹配优先，权限开通后叠加真实群名）
  app.post('/api/family/resolve', (req, res) => {
    try {
      const name = String((req.body || {}).name || '').trim();
      family.refreshGroupTitles().catch(() => {});   // 异步刷新真实群名，不阻塞本次匹配
      res.json(family.resolveGroup(name));
    } catch (e) { res.status(500).json({ ok: false, error: e.message }); }
  });

  app.post('/api/family/agent', (req, res) => {
    try {
      const b = req.body || {};
      const text = String(b.text || '').trim();
      if (!text) return res.status(400).json({ ok: false, error: 'EMPTY_TEXT' });
      if (b.apply === false) return res.json({ ok: true, understood: family.agentParse(text), applied: 0 });
      res.json(family.agentApply(text));
    } catch (e) { res.status(500).json({ ok: false, error: e.message }); }
  });

  app.get('/api/family/events', (req, res) => {
    try { res.json({ ok: true, events: family.events() }); }
    catch (e) { res.status(500).json({ ok: false, error: e.message }); }
  });

  app.post('/api/family/event-done', (req, res) => {
    try { res.json(family.markDone(String((req.body || {}).id || ''))); }
    catch (e) { res.status(500).json({ ok: false, error: e.message }); }
  });
};
