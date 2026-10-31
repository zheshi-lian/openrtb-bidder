// routes_protocol.js —— 私有协议适配层端点（P1-6，2026-10-31）
//
//   POST /api/protocol/normalize  归一化一条私有协议竞价请求（partner=applovin|pangle|auto）
//   GET  /api/protocol/samples    每家一份样例请求（联调/验收用）
//
// 管理员可用；纯函数不落库。归一化结果对齐 bid_kernel 特征工程消费的字段——
// 未来接私有协议直连流量时，在竞价入口调用 protocol.normalize() 即可进入同一套拍卖。

module.exports = function mount(ctx) {
  const { app, security } = ctx || {};
  if (!app || !security) throw new Error('[routes_protocol] missing ctx: app/security');
  const protocol = require('./protocol/index');

  app.post('/api/protocol/normalize', security.requireAuth('admin'), (req, res) => {
    const b = req.body || {};
    const payload = b.payload && typeof b.payload === 'object' ? b.payload : b;
    const partner = String(b.partner || '').toLowerCase();
    const out = protocol.normalize(partner === 'auto' ? '' : partner, payload, {
      publisher: String(b.publisher || ''), placement: String(b.placement || ''),
    });
    res.status(out.ok ? 200 : 400).json(out);
  });

  app.get('/api/protocol/samples', security.requireAuth('admin'), (req, res) => {
    res.json({ ok: true, partners: protocol.partners, samples: protocol.samples(),
      hint: '把样例 payload 贴进 POST /api/protocol/normalize（partner=auto 可自动识别）即可得到归一化后的内部特征 JSON' });
  });

  return { routes: ['/api/protocol/normalize', '/api/protocol/samples'] };
};
