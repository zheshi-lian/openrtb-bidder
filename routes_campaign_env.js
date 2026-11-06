/**
 * routes_campaign_env.js —— 投放环境三粒度状态 + 生产授权自助开通
 * ---------------------------------------------------------------
 * 挂载方式（server.js，一行）：
 *   require('./routes_campaign_env')({ app, pool, security });
 *
 * 为什么需要这个端点：
 *   「这条计划到底会不会真扣费」由三粒度共同决定（任一为测试即零金额记账）：
 *     ① 平台模式  system_config.platform_mode = production | test
 *     ② 账号授权  accounts.producing_mode = 1 | 0
 *     ③ 计划开关  adv_campaign.is_test = 0 | 1
 *   过去 campaigns.html 只把 ③ 显示成「🧪 沙箱 / 🚀 生产」，广告主在列表里
 *   看到"生产"却始终零扣费 —— 因为 ① 或 ② 还是测试态。这不是平台坏了，
 *   但屏幕上没有任何地方说明，就成了"投放链路里的意外"。
 *
 * 2026-10-25 修复（走查 P0-1）：② 此前**只有工单一条路**，且后台没有任何申请入口，
 *   真实广告主注册完就永久卡在 account_not_authorized。对标 AdMob / AppLovin，
 *   开户到能投放是分钟级自助。现改为「有余额即可自助开通」：
 *
 *   准入条件（全部满足才自动开通，缺一即拒绝并逐条说明）：
 *     · 账号存在且 status=1
 *     · 账户余额 > 0（余额是真金白银充进来的，充值环节已由运营核验主体与资金用途；
 *       余额为 0 时即使授权也只会产生 insufficient=1 的零金额账本行，授权没有意义）
 *     · 该主体没有未处理的风控冻结（accounts.customer_note 含 [FROZEN] 视为冻结）
 *   邮箱验证作为**建议项**返回（不阻塞）：充值核验已经覆盖了主体真实性，
 *   把邮箱验证做成硬闸门只会让客户在付款后继续卡住。
 *
 *   管理员仍可随时回收：POST /api/campaign/deauthorize（或后台账号页开关）。
 *
 * GET  /api/campaign/env          → 三粒度状态 + 授权清单 + 转化信号自检（只读诊断）
 * POST /api/campaign/authorize    → 自助开通生产授权（幂等）
 * POST /api/campaign/deauthorize  → 回收生产授权（广告主自己也能随时退出真实扣费）
 * GET  /api/campaign/conversion-readiness → 转化信号前置自检（只读，建计划前即可调用）
 *
 * 2026-11-06 转化信号前置：竞品把 Pixel / tracking / MMP 验证放在【建计划之前】，
 *   本平台此前只在投后做归因，于是 ROAS 与自动调优要等客户投了两周、发现报表恒为 0
 *   才补。自检结果随 /api/campaign/env 一并返回（campaigns.html 就绪清单直接可见），
 *   并单独提供端点供开投清单页调用。只读，不制造任何假转化。
 */
const convReadiness = require('./conversion_readiness');

module.exports = function register(ctx) {
  const { app, pool, security } = ctx || {};
  if (!app || !pool || !security) throw new Error('[routes_campaign_env] missing ctx: app/pool/security');

  const AUTH = security.requireAuth('admin', 'advertiser');

  async function platformMode() {
    try {
      const [[r]] = await pool.query("SELECT v FROM system_config WHERE k='platform_mode' LIMIT 1");
      return (r && String(r.v) === 'production') ? 'production' : 'test';
    } catch (e) { return 'test'; }
  }

  // 授权清单：把"能不能开"拆成可执行的逐条检查，而不是一句"联系运营"
  async function readiness(adv) {
    const checks = [];
    let account = null;
    try {
      const [[a]] = await pool.query(
        'SELECT id,producing_mode,status,email_verified,customer_note FROM accounts WHERE type=\'advertiser\' AND scope=? LIMIT 1', [adv]);
      account = a || null;
    } catch (e) { account = null; }

    if (!account) {
      checks.push({ key: 'account_missing', label: '找不到该广告主账号', ok: false, blocking: true,
        how: '请确认登录身份为「广告主」；若账号已被清理，请重新注册或联系运营恢复' });
      return { account: null, checks, can_self_authorize: false, producing: 0 };
    }

    checks.push({ key: 'account_active', label: '账号状态正常', ok: Number(account.status) === 1, blocking: true,
      how: '账号被停用时请联系平台运营' });

    let balance = 0;
    try {
      const [[b]] = await pool.query('SELECT balance_micros FROM adv_balance WHERE advertiser=? LIMIT 1', [adv]);
      balance = Number(b && b.balance_micros) || 0;
    } catch (e) { balance = 0; }
    checks.push({ key: 'balance_positive', label: '账户余额 > 0', ok: balance > 0, blocking: true,
      how: '先充值（账户与结算 → 充值）；余额为 0 时即使授权也只会产生零金额账本行',
      value_cny: +(balance / 1e6).toFixed(4) });

    const frozen = /\[FROZEN\]/i.test(String(account.customer_note || ''));
    checks.push({ key: 'not_frozen', label: '无风控冻结', ok: !frozen, blocking: true,
      how: '账号存在风控冻结标记，请联系平台运营解冻' });

    // 邮箱验证（2026-10-26 由建议项升级为 blocking）：本端点开通后会把沙箱计划批量
    // is_test=0 直接真实扣费——与 /api/advertiser/producing/apply（强制邮箱验证）是同一
    // 资金闸门，两条路径判据必须一致，否则这里就是绕过邮箱验证开通真实扣费的旁路。
    checks.push({ key: 'email_verified', label: '邮箱已验证', ok: Number(account.email_verified) === 1, blocking: true,
      how: '开通真实扣费必须先完成邮箱验证（账号设置 → 邮箱验证）；未验证账号只能使用沙箱模式' });

    const blockingFailed = checks.filter(c => c.blocking && !c.ok);
    return {
      account, balance_micros: balance,
      producing: Number(account.producing_mode) === 1 ? 1 : 0,
      checks,
      can_self_authorize: blockingFailed.length === 0,
      blocking_failed: blockingFailed.map(c => c.key),
    };
  }

  app.get('/api/campaign/env', AUTH, async (req, res) => {
    try {
      // advertiser 身份取 scope（与 /api/campaign/:id 的归属判定同一口径）；
      // admin 没明确指认广告主时返回平台级状态，account_producing 记 null（不适用）。
      const isAdv = !!req.account && req.account.t === 'advertiser';
      const adv = isAdv ? String(req.account.s || '').trim() : '';
      const pm = await platformMode();

      let producing = null, ready = null;
      if (isAdv && adv) {
        ready = await readiness(adv);
        producing = ready.producing;
      }

      const blockers = [];
      if (pm !== 'production') {
        blockers.push({
          key: 'platform_mode_test',
          label: '平台当前为测试模式',
          how: '需平台运营把「平台运行模式」切到生产（运营后台 → 平台运行模式）'
        });
      } else if (producing === 0) {
        blockers.push({
          key: 'account_not_authorized',
          label: '账号未开通生产扣费授权',
          how: ready && ready.can_self_authorize
            ? '可自助开通：POST /api/campaign/authorize（或广告主后台「账户与结算 → 生产投放授权」点一下）'
            : '先满足授权清单里的阻塞项，然后可自助开通（无需再提工单）'
        });
      }

      const note = blockers.length
        ? ('当前不会产生真实扣费：' + blockers.map(b => b.label).join('；'))
        : (isAdv
            ? '平台与账号均已开通生产：计划关闭沙箱后即进入真实拍卖并真实扣费'
            : '平台已处于生产模式（管理员视角，账号级授权以各广告主账号为准）');

      // 转化信号与三粒度是【两件不同的事】：三粒度决定"会不会真扣费"，
      // 转化信号决定"扣了钱之后能不能算清 ROAS"。两者都在开投前自检，
      // 但绝不把"还没有转化"当成投放阻塞项（新账户本来就没有转化）。
      let conversion = null;
      if (isAdv && adv) {
        try { conversion = await convReadiness.readiness(pool, adv); }
        catch (e) { conversion = { ok: false, error: e.message, preflight: { ready: false, checks: [] }, roas_ready: false }; }
      }

      res.json({
        ok: true, advertiser: adv, platform_mode: pm, account_producing: producing,
        can_production: blockers.length === 0, blockers, note,
        // 自助开通清单（广告主视角才有）
        authorization: ready ? {
          can_self_authorize: ready.can_self_authorize,
          blocking_failed: ready.blocking_failed,
          checks: ready.checks,
          apply_url: '/api/campaign/authorize',
          note: ready.can_self_authorize
            ? '条件已满足：可立即开通真实扣费授权（开通后计划关闭沙箱即真实扣费）'
            : '还有阻塞项未满足；补齐后即可自助开通，不需要提工单',
        } : null,
        // 转化信号前置自检（广告主视角；管理员请用下面的独立端点并带 ?advertiser=）
        conversion,
      });
    } catch (e) { res.status(500).json({ error: e.message }); }
  });

  // 建计划前的独立自检入口：不需要先有计划，注册完就能查"ROAS 口径装好了没有"。
  // 广告主强制只查自己（令牌作用域），管理员可指定任意主体。
  app.get('/api/campaign/conversion-readiness', AUTH, async (req, res) => {
    try {
      const isAdv = !!req.account && req.account.t === 'advertiser';
      const adv = isAdv
        ? String(req.account.s || '').trim()
        : String((req.query && req.query.advertiser) || '').trim();
      if (!adv) return res.status(400).json({
        error: 'advertiser required', hint: '管理员请带 ?advertiser=<广告主 scope>；广告主登录态自动取自己的主体',
      });
      res.json(await convReadiness.readiness(pool, adv));
    } catch (e) { res.status(500).json({ error: e.message }); }
  });

  // 自助开通：幂等。已经在生产态时直接返回 ok。
  app.post('/api/campaign/authorize', AUTH, async (req, res) => {
    try {
      const isAdv = !!req.account && req.account.t === 'advertiser';
      const adv = isAdv ? String(req.account.s || '').trim() : String((req.body || {}).advertiser || '').trim();
      if (!adv) return res.status(400).json({ error: 'advertiser required' });

      const ready = await readiness(adv);
      if (!ready.account) return res.status(404).json({ error: 'advertiser account not found', checks: ready.checks });
      if (ready.producing === 1) {
        return res.json({ ok: true, already: true, advertiser: adv, producing_mode: 1,
          note: '账号已处于生产扣费状态' });
      }
      if (!ready.can_self_authorize) {
        return res.status(409).json({
          ok: false, error: '未满足开通条件', code: 'AUTHORIZATION_BLOCKED',
          blocking_failed: ready.blocking_failed, checks: ready.checks,
          hint: '按 checks 里 ok=false 且 blocking=true 的条目补齐后重试；不需要提工单',
        });
      }
      await pool.query("UPDATE accounts SET producing_mode=1 WHERE type='advertiser' AND scope=?", [adv]);
      await security.logAudit(req, 'advertiser:producing_authorized', adv,
        'self-serve; balance_cny=' + (ready.balance_micros / 1e6).toFixed(2)).catch(() => {});
      // 授权即生效：把该广告主仍在沙箱的计划一并切回生产（否则客户点完授权、计划还是 is_test=1，
      // 屏幕上继续零扣费 —— 这正是过去最容易让人误判"平台没扣费"的地方）。
      let switched = 0;
      try {
        const [r] = await pool.query(
          "UPDATE adv_campaign SET is_test=0 WHERE advertiser=? AND is_test=1 AND status=1 AND (review_status IS NULL OR review_status<>'rejected')", [adv]);
        switched = Number(r && r.affectedRows) || 0;
      } catch (e) {}
      res.json({
        ok: true, advertiser: adv, producing_mode: 1, campaigns_switched_to_production: switched,
        note: '已开通真实扣费授权' + (switched ? '，并已把 ' + switched + ' 条沙箱计划切回生产' : '')
          + '。下一次胜出即真实扣费（单次曝光 = CPM ÷ 1000）。',
      });
    } catch (e) { res.status(500).json({ error: e.message }); }
  });

  // 回收授权（广告主可随时退出真实扣费；管理员也可对任意主体执行）
  app.post('/api/campaign/deauthorize', AUTH, async (req, res) => {
    try {
      const isAdv = !!req.account && req.account.t === 'advertiser';
      const adv = isAdv ? String(req.account.s || '').trim() : String((req.body || {}).advertiser || '').trim();
      if (!adv) return res.status(400).json({ error: 'advertiser required' });
      await pool.query("UPDATE accounts SET producing_mode=0 WHERE type='advertiser' AND scope=?", [adv]);
      await security.logAudit(req, 'advertiser:producing_revoked', adv, 'by=' + (req.account && req.account.t)).catch(() => {});
      res.json({ ok: true, advertiser: adv, producing_mode: 0,
        note: '已切回测试模式：之后的曝光只记账不扣费（已有账本行不受影响）' });
    } catch (e) { res.status(500).json({ error: e.message }); }
  });
};
