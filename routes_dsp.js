/**
 * routes_dsp.js —— 需求方（DSP）域：座席状态 / 三方买量适配器 / 需求方注册 / 需求源编排
 * ---------------------------------------------------------------------------
 * 挂载方式（server.js，一行）：
 *   require('./routes_dsp').mount({ app, pool, security, publisherOrApiKey,
 *     AUCTION, EXTERNAL_DSP_ON, TEST_AD_UNIT_IDS, TEST_DEVICE_IDS,
 *     listPartners, addPartner, removePartner });
 *
 * 2026-10-25 从 server.js 拆出（21 条路由）。行为不变：块体逐字搬运。
 * 2026-10-27：本地 sim 座席退出参拍链路（server.js 不再注入 adapter 与 EXTERNAL_DSP_SIM_ON）；
 * 买量中台演示（/api/demand/*）仍用这些 adapter，改为本文件自行 require。
 * EXTERNAL_DSP_SIM_ON 开关不复存在：ENABLE_EXTERNAL_DSP_SIM=1 注入也不再生效。
 *
 * ⚠ DEMAND_PARTNERS 联动（本域唯一的真陷阱，必须按下面的方式处理）：
 *   DEMAND_PARTNERS 是 server.js 的 `let` 数组，而 routes_ssp.js 持有一份引用。
 *     ① push / 改元素 —— 引用可见，无需同步；
 *     ② 整体重赋值（filter 生成新数组）—— routes_ssp 那份引用【不会】跟着变，
 *        必须调 sspMod.syncDemand(...)，否则"删掉的需求方仍在参拍"。
 *   跨文件无法对 server.js 的 let 赋值，故这里不直接持有数组，一律走回调：
 *     listPartners() / addPartner(p) / removePartner(name)
 *   removePartner 内部由 server.js 负责重赋值 + syncDemand。
 */
'use strict';

// 买量中台演示用 adapter（只服务 /api/demand/* 演示端点，不参拍——参拍列表只认
// server.js 的 DEMAND_PARTNERS，sim 座席已从其中删除）
const ksDSP = require('./sdk/kuaishou-dsp/adapter');
const oeDSP = require('./sdk/oceanengine-dsp/adapter');
const genericDSP = require('./sdk/generic-dsp/adapter');
const mintegralDSP = require('./sdk/mintegral-dsp/adapter');
const adcolonyDSP = require('./sdk/adcolony-dsp/adapter');

// 【P2 第三方 Network 接入模板】注册能力本来就有（dsp_partners 持久化 + 重启自动加载），
// 缺的是"怎么接"：主流聚合网络各自的参数约定不同，媒体照抄文档才接得进去。
const DSP_TEMPLATES = [
  { kind: 'admob', label: 'Google AdMob（OpenRTB/中介）', type: 'http', payout_rate: 0.68,
    params: { endpoint: 'https://…（AdMob 中介端点或自有 Prebid Server）', network_id: '', app_id: '' },
    note: 'AdMob 官方不做公开 RTB 端点，通常经 Prebid Server / 中介服务桥接；此处按标准 OpenRTB 2.6 接入。' },
  { kind: 'meta', label: 'Meta Audience Network', type: 'http', payout_rate: 0.66,
    params: { endpoint: '', placement_id: '', app_id: '' },
    note: '需 Meta 侧开通 AN bidding 端点；未开通时请先走平台自有需求方。' },
  { kind: 'unity', label: 'Unity Ads', type: 'http', payout_rate: 0.70,
    params: { endpoint: '', game_id: '', placement_id: '' }, note: '按 Unity 提供的 OpenRTB 端点接入。' },
  { kind: 'ironsource', label: 'ironSource / LevelPlay', type: 'http', payout_rate: 0.70,
    params: { endpoint: '', app_key: '' }, note: '同上，需对方开放 RTB 端点。' },
  { kind: 'generic', label: '通用 OpenRTB 2.6 需求方', type: 'http', payout_rate: 0.60,
    params: { endpoint: '' }, note: '任意符合 OpenRTB 2.6 的买方端点，返回 seatbid 即可参拍。' },
];

// Waterfall 模式白名单：写错就静默变成"并行"，媒体以为配了串行结果没串行。
const WF_MODES = ['parallel', 'sequential'];
function normWfMode(m) {
  const s = String(m || '').trim().toLowerCase();
  return WF_MODES.indexOf(s) >= 0 ? s : 'parallel';
}

function mount(c) {
  const app = c.app, pool = c.pool, security = c.security, publisherOrApiKey = c.publisherOrApiKey;
  const AUCTION = c.AUCTION, EXTERNAL_DSP_ON = c.EXTERNAL_DSP_ON;
  const TEST_AD_UNIT_IDS = c.TEST_AD_UNIT_IDS || {}, TEST_DEVICE_IDS = c.TEST_DEVICE_IDS || [];
  const listPartners = c.listPartners || (() => []),
    addPartner = c.addPartner || (() => {}),
    removePartner = c.removePartner || (() => {});
  if (!app || !pool || !security || !publisherOrApiKey) {
    throw new Error('[routes_dsp] missing ctx: app/pool/security/publisherOrApiKey');
  }

  // Fix-04：首页文案的实时真源 —— 实际接入并参拍的需求方列表（不是写死在 HTML 里的营销话术）
  // 2026-10-27：sim 座席已删。external_simulated_count/simulated 字段保留为【通用守卫】——
  // 恒为 0/false；verify_real_loop ① 以它为断言，将来谁再把非 local/http 座席塞进参拍表会立刻红。
  app.get('/api/dsp/active', (_, res) => {
    const PS = listPartners();
    res.json({
      auction: AUCTION.secondPrice ? 'second_price' : 'first_price',
      count: PS.length,
      real_count: PS.filter((p) => p.isOwn || p.type === 'http').length,
      external_count: PS.filter((p) => !p.isOwn).length,
      external_simulated_count: PS.filter((p) => !p.isOwn && p.type !== 'http').length,
      external_simulated: PS.some((p) => !p.isOwn && p.type !== 'http'),
      http_partners: PS.filter((p) => p.type === 'http').map((p) => p.name),
      partners: PS.map((p) => ({
        name: p.name, type: p.type, isOwn: !!p.isOwn, payoutRate: p.payoutRate,
        simulated: !p.isOwn && p.type !== 'http',
        note: p.isOwn ? '自有真实 DSP（进程内评分）' :
              (p.type === 'http' ? '外部真实 OpenRTB 需求方（HTTP 询价）' :
               '未识别座席类型（sim 已删除，若是新类型请补充其询价实现）'),
      })),
      test_ad_unit_ids: Object.keys(TEST_AD_UNIT_IDS),
      test_ad_unit_prefix: 'au_test_',
      test_device_ids: TEST_DEVICE_IDS,
      test_device_prefix: 'test-device_',
      test_triggers: ['test_ad_unit_id', 'test_device_id', 'ext.test', 'ext.prebid.test', 'header (X-Test-Mode/X-Sandbox-Mode)'],
      note: '每次 /openrtb2/bid 响应的 ext.waterfall 会回传本次真实参拍座席与各自出价；ext.is_test / ext.test_reason / ext.test_owns_only 显式标注测试链路',
    });
  });

  // ===== 快手磁力引擎 开放平台 · DSP/买量侧 接入（脚手架）=====
  // 仅供 demo 展示与自测；真实模式需 KS_APP_ID/KS_APP_SECRET + 开放平台端点文档
  app.get('/api/demand/kuaishou/status', (_, res) => res.json(ksDSP.status()));
  app.post('/api/demand/kuaishou/buy', async (req, res) => {
    try { const r = await ksDSP.buy(req.body || {}); res.json(r); }
    catch (e) { res.status(501).json({ ok: false, error: e.message }); }
  });
  // 快手转化/事件回传（webhook）签名校验：demo 用随机参数+签名演示
  app.post('/api/demand/kuaishou/callback', (req, res) => {
    const b = req.body || {};
    const ok = ksDSP.verifyCallback(b, b.sign);
    res.json({ ok, verified: ok, mode: ksDSP.MODE });
  });

  // 快手 OAuth2 授权（真实模式）：跳转到快手授权页；回调交换 token
  app.get('/api/demand/kuaishou/auth', (req, res) => {
    if (ksDSP.MODE !== 'real') return res.json({ mode: 'sim', note: 'sim 模式无需授权；设 KS_MODE=real + KS_APP_ID/SECRET + KS_REDIRECT_URI 后访问此端点完成真实授权' });
    res.redirect(ksDSP.authUrl(req.query.state));
  });
  app.get('/api/demand/kuaishou/oauth-callback', async (req, res) => {
    try {
      const j = await ksDSP.exchangeCode(req.query.code || '');
      if (j && j.access_token) res.send('<h3>快手授权成功 ✓</h3><p>access_token 已保存，可回到演示页点「测试快手买量(real)」。</p><p><a href="/media-demo.html">返回演示</a></p>');
      else res.status(400).send('<h3>授权失败</h3><pre>' + JSON.stringify(j) + '</pre>');
    } catch (e) { res.status(500).send('授权错误: ' + e.message); }
  });

  // ===== 巨量引擎（OceanEngine/抖音）开放平台 · DSP/买量侧 接入 =====
  app.get('/api/demand/oceanengine/status', (_, res) => res.json(oeDSP.status()));
  app.post('/api/demand/oceanengine/buy', async (req, res) => {
    try { const r = await oeDSP.buy(req.body || {}); res.json(r); }
    catch (e) { res.status(501).json({ ok: false, error: e.message }); }
  });
  app.post('/api/demand/oceanengine/callback', (req, res) => {
    const b = req.body || {};
    const ok = oeDSP.verifyCallback(b, b.sign);
    res.json({ ok, verified: ok, mode: oeDSP.MODE });
  });
  app.get('/api/demand/oceanengine/auth', (req, res) => {
    if (oeDSP.MODE !== 'real') return res.json({ mode: 'sim', note: 'sim 模式无需授权；设 OE_MODE=real + OE_APP_ID/SECRET + OE_REDIRECT_URI 后访问此端点完成真实授权' });
    res.redirect(oeDSP.authUrl(req.query.state));
  });
  app.get('/api/demand/oceanengine/oauth-callback', async (req, res) => {
    try {
      const j = await oeDSP.exchangeCode(req.query.code || '');
      if (j && j.data && j.data.access_token) res.send('<h3>巨量引擎授权成功 ✓</h3><p>access_token 已保存。</p><p><a href="/media-demo.html">返回演示</a></p>');
      else res.status(400).send('<h3>授权失败</h3><pre>' + JSON.stringify(j) + '</pre>');
    } catch (e) { res.status(500).send('授权错误: ' + e.message); }
  });

  // ===== 通用 OpenRTB 需求方（自包含，可持续出价）=====
  app.get('/api/demand/generic/status', (_, res) => res.json(genericDSP.status()));

  // ===== 聚合：当前所有需求方接入状态 =====
  app.get('/api/demand/status', (_, res) => res.json({
    partners: listPartners().map(p => ({ name: p.name, type: p.type, isOwn: !!p.isOwn, payoutRate: p.payoutRate })),
    adapters: {
      kuaishou: ksDSP.status(),
      oceanengine: oeDSP.status(),
      generic: genericDSP.status(),
      mintegral: mintegralDSP.status(),
      adcolony: adcolonyDSP.status()
    }
  }));

  // ===== 需求方(DSP)持久化注册（③ 真实需求方连接）=====
  // 注册后该 DSP 立即进入拍卖；并写入 dsp_partners 表，重启后由 init() 自动恢复
  // 需求方(DSP)注册：需管理员令牌或已入驻平台 api_key —— 防止匿名第三方任意注入需求方（安全）。
  // 平台自助开通 DSP：管理员建，或已入驻媒体/合作方用 api_key 自助登记。
  app.post('/api/dsp/register', publisherOrApiKey, async (req, res) => {
    const b = req.body || {};
    // 同时兼容 url / endpoint、payoutRate / payout_rate 两种命名，避免前端/接口示例对不上字段名而 400。
    const name = b.name;
    const url = b.url || b.endpoint;
    const payoutRate = b.payoutRate != null ? b.payoutRate : (b.payout_rate != null ? b.payout_rate : 0.6);
    const type = b.type || 'http';
    const isOwn = b.isOwn != null ? b.isOwn : 0;
    if (!name || !url) return res.status(400).json({ error: 'name,url(或 endpoint) required' });
    try {
      await pool.query('INSERT INTO dsp_partners (name,url,payout_rate,type,is_own) VALUES (?,?,?,?,?) ON DUPLICATE KEY UPDATE url=VALUES(url),payout_rate=VALUES(payout_rate),type=VALUES(type),is_own=VALUES(is_own),status=1',
        [name, url, Number(payoutRate), type, isOwn ? 1 : 0]);
      addPartner({ name, type, url, payoutRate: Number(payoutRate), isOwn: !!isOwn });
      res.json({ ok: true, partners: listPartners().map(p => p.name) });
    } catch (e) { res.status(500).json({ error: e.message }); }
  });
  // 需求方列表/删除属运营动作，仍要管理员；注册(/api/dsp/register)需管理员令牌或平台 api_key。
  app.get('/api/dsp', security.requireAdmin('admin'), async (_, res) => {
    try { const [rows] = await pool.query('SELECT name,url,payout_rate,type,is_own,status FROM dsp_partners WHERE status=1 ORDER BY id DESC'); res.json(rows); }
    catch (e) { res.status(500).json({ error: e.message }); }
  });
  app.get('/api/dsp/templates', security.requireAuth('admin', 'publisher'), (_, res) => {
    res.json({ items: DSP_TEMPLATES, register_with: 'POST /api/dsp/register { name, url, payout_rate, type:"http" }' });
  });
  // Fix-02：增删需求方会直接改变竞价池构成，必须是具备运营写权限的管理员
  app.delete('/api/dsp/:name', security.requireAdmin('admin'), security.requireScope('demand:write'), async (req, res) => {
    const n = req.params.name;
    try { await pool.query('UPDATE dsp_partners SET status=0 WHERE name=?', [n]); removePartner(n); res.json({ ok: true }); }
    catch (e) { res.status(500).json({ error: e.message }); }
  });

  // ===== ② Waterfall：需求源排序 + 分国家底价 =====
  app.get('/api/waterfall', security.requireAuth('admin'), async (req, res) => {
    try {
      const [rows] = await pool.query('SELECT * FROM waterfall_rules ORDER BY scope, country, position, id');
      res.json(rows);
    } catch (e) { res.status(500).json({ error: e.message }); }
  });
  app.post('/api/waterfall', security.requireAuth('admin'), async (req, res) => {
    const b = req.body || {};
    if (!String(b.demand_source || '').trim()) return res.status(400).json({ error: 'demand_source 必填' });
    try {
      const [r] = await pool.query('INSERT INTO waterfall_rules (scope,ad_unit_id,country,demand_source,position,floor_cny,enabled,mode,timeout_ms) VALUES (?,?,?,?,?,?,?,?,?)',
        [String(b.scope || '*').trim(), String(b.ad_unit_id || '').trim(), String(b.country || '*').trim(),
         String(b.demand_source).trim(), Number(b.position) || 0, Number(b.floor_cny) || 0, 1,
         normWfMode(b.mode), Number(b.timeout_ms) || 0]);
      res.json({ ok: true, id: r.insertId });
    } catch (e) {
      // 兼容尚未执行 ALTER 的老库
      try {
        const [r2] = await pool.query('INSERT INTO waterfall_rules (scope,ad_unit_id,country,demand_source,position,floor_cny,enabled) VALUES (?,?,?,?,?,?,?)',
          [String(b.scope || '*').trim(), String(b.ad_unit_id || '').trim(), String(b.country || '*').trim(),
           String(b.demand_source).trim(), Number(b.position) || 0, Number(b.floor_cny) || 0, 1]);
        return res.json({ ok: true, id: r2.insertId, note: 'mode/timeout_ms 未写入（表未升级）' });
      } catch (e2) { return res.status(500).json({ error: e.message }); }
    }
  });
  app.put('/api/waterfall/:id', security.requireAuth('admin'), async (req, res) => {
    const id = +req.params.id; const b = req.body || {};
    try {
      const set = [], val = [];
      ['scope', 'ad_unit_id', 'country', 'demand_source'].forEach(k => { if (b[k] != null) { set.push(k + '=?'); val.push(String(b[k]).trim()); } });
      if (b.position != null) { set.push('position=?'); val.push(Number(b.position)); }
      if (b.floor_cny != null) { set.push('floor_cny=?'); val.push(Number(b.floor_cny)); }
      if (b.enabled != null) { set.push('enabled=?'); val.push(Number(b.enabled) ? 1 : 0); }
      if (b.mode != null) { set.push('mode=?'); val.push(normWfMode(b.mode)); }
      if (b.timeout_ms != null) { set.push('timeout_ms=?'); val.push(Number(b.timeout_ms) || 0); }
      if (!set.length) return res.status(400).json({ error: '无可更新字段' });
      val.push(id);
      try {
        await pool.query('UPDATE waterfall_rules SET ' + set.join(',') + ' WHERE id=?', val);
      } catch (e) {
        // 老库无 mode/timeout_ms 列：剔除这两个字段重试，保证基础排序/底价仍可维护
        const keep = [], keepVal = [];
        set.forEach((s, i) => { if (!/^(mode|timeout_ms)=/.test(s)) { keep.push(s); keepVal.push(val[i]); } });
        keepVal.push(id);
        if (!keep.length) return res.status(500).json({ error: e.message });
        await pool.query('UPDATE waterfall_rules SET ' + keep.join(',') + ' WHERE id=?', keepVal);
      }
      res.json({ ok: true });
    } catch (e) { res.status(500).json({ error: e.message }); }
  });
  app.delete('/api/waterfall/:id', security.requireAuth('admin'), async (req, res) => {
    try { await pool.query('DELETE FROM waterfall_rules WHERE id=?', [+req.params.id]); res.json({ ok: true }); }
    catch (e) { res.status(500).json({ error: e.message }); }
  });
}

module.exports = { mount, DSP_TEMPLATES, WF_MODES, normWfMode };
