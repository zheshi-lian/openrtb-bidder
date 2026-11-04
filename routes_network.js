/**
 * 互推网络（变现即获客 · BP §6.2/§6.3 的 B 模块）HTTP 路由
 * ---------------------------------------------------------------
 * 背景：growth_network.js 已实现全部业务逻辑（双角色 / 钱包 / 1:1.2 兑换 / 提现 /
 *   互推邀约 / 矩阵推荐 / 网络大盘），但一直没有挂 HTTP 路由，导致前端
 *   growth-network.html 调的 /api/network/* 全部 404 ——「收益转投放额度」「互推」
 *   这些能力实际不可用。这里按前端既有契约补上路由（与 routes_growth.js 同模式，
 *   不再往 755KB 的 server.js 里插路由，避免再踩"处理器未闭合吞掉顶层代码"的坑）。
 *
 * 挂载（server.js）：require('./routes_network')({ app, pool, security, growthNetwork });
 */
module.exports = function register(ctx) {
  const { app, pool, security, growthNetwork } = ctx || {};
  if (!app || !pool || !security || !growthNetwork) throw new Error('[routes_network] missing ctx: app/pool/security/growthNetwork');
  const GN = growthNetwork;
  const AUTH = security.requireAuth('admin', 'publisher', 'advertiser');
  // party 主体：优先 query/body 显式指定，否则取登录账号的作用域（开发者域名）
  const partyOf = (req) => String((req.query && req.query.party) || (req.account && (req.account.s || req.account.scope)) || '').trim();
  const yuanToMicros = (v) => Math.round((Number(v) || 0) * 1e6);

  // ① 双角色开户（同一开发者开通 publisher + advertiser；admin 无变现主体，明确拒绝）
  app.post('/api/network/dual', AUTH, async (req, res) => {
    try {
      const a = req.account || {};
      res.json(await GN.ensureDual({ username: a.u || a.username || '', type: a.t || a.type || '', scope: a.s || a.scope || '' }));
    } catch (e) { res.status(500).json({ error: e.message }); }
  });
  // ② 钱包：收益 / 可用额度 / 投放余额 / 已发放 / 兑换比
  app.get('/api/network/wallet', AUTH, async (req, res) => {
    try { res.json(await GN.wallet(partyOf(req))); }
    catch (e) { res.status(500).json({ error: e.message }); }
  });
  app.get('/api/network/ledger', AUTH, async (req, res) => {
    try { res.json(await GN.ledger(partyOf(req), Number(req.query.limit) || 50)); }
    catch (e) { res.status(500).json({ error: e.message }); }
  });
  // ③ 收益 → 投放额度（1 → 1.2，超额 0.2 平台补贴；收益不足则拒绝，不凭空发钱）
  app.post('/api/network/exchange', AUTH, async (req, res) => {
    try {
      const b = req.body || {};
      res.json(await GN.exchange({ party: String(b.party || partyOf(req)), amountMicros: yuanToMicros(b.amount_cny != null ? b.amount_cny : b.amount) }));
    } catch (e) { res.status(500).json({ error: e.message }); }
  });
  // ④ 提现（进入结算队列，运营核验后打款）
  app.post('/api/network/cashout', AUTH, async (req, res) => {
    try {
      const b = req.body || {};
      res.json(await GN.cashout({ party: String(b.party || partyOf(req)), amountMicros: yuanToMicros(b.amount_cny != null ? b.amount_cny : b.amount) }));
    } catch (e) { res.status(500).json({ error: e.message }); }
  });
  // ⑤ 矩阵推荐（互补品类候选 + 关系判定）
  app.get('/api/network/matrix/recommend', AUTH, async (req, res) => {
    try { res.json(await GN.matrixRecommend({ bundle: req.query.bundle || '', limit: Number(req.query.limit) || 8 })); }
    catch (e) { res.status(500).json({ error: e.message }); }
  });
  // ⑥ 互推邀约（前端传 snake_case，模块要 camelCase，这里显式映射）
  app.post('/api/network/swap/propose', AUTH, async (req, res) => {
    try {
      const b = req.body || {};
      res.json(await GN.swapPropose({
        aParty: b.a_party || partyOf(req), bParty: b.b_party || '',
        aBundle: b.a_app_bundle || '', bBundle: b.b_app_bundle || '',
        targetImps: b.target_imps, unitCpmCny: b.unit_cpm_cny, note: b.note || '',
      }));
    } catch (e) { res.status(500).json({ error: e.message }); }
  });
  app.get('/api/network/swaps', AUTH, async (req, res) => {
    try { res.json(await GN.swaps(partyOf(req), Number(req.query.limit) || 50, req.query.include_declined === '1')); }
    catch (e) { res.status(500).json({ error: e.message }); }
  });
  // 婉拒/撤回 proposed 邀约（仅邀约双方；软删留审计，列表默认不再显示 declined）
  app.post('/api/network/swap/:id/decline', AUTH, async (req, res) => {
    try { res.json(await GN.swapDecline(Number(req.params.id), String((req.body && req.body.party) || partyOf(req)))); }
    catch (e) { res.status(500).json({ error: e.message }); }
  });
  app.post('/api/network/swap/:id/accept', AUTH, async (req, res) => {
    try { res.json(await GN.swapAccept(Number(req.params.id), String((req.body && req.body.party) || partyOf(req)))); }
    catch (e) { res.status(500).json({ error: e.message }); }
  });
  app.post('/api/network/swap/:id/settle', AUTH, async (req, res) => {
    try { res.json(await GN.swapSettle(Number(req.params.id))); }
    catch (e) { res.status(500).json({ error: e.message }); }
  });
  // ⑦ 网络大盘
  app.get('/api/network/summary', AUTH, async (req, res) => {
    try { res.json(await GN.summary()); }
    catch (e) { res.status(500).json({ error: e.message }); }
  });

  return {
    routes: ['/api/network/dual', '/api/network/wallet', '/api/network/ledger', '/api/network/exchange',
      '/api/network/cashout', '/api/network/matrix/recommend', '/api/network/swap/propose',
      '/api/network/swaps', '/api/network/swap/:id/accept', '/api/network/swap/:id/settle', '/api/network/summary'],
  };
};
