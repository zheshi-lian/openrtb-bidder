/**
 * routes_ads_txt.js —— 需求 v1 · D3「ads.txt / app-ads.txt 自助」
 * ---------------------------------------------------------------
 * 挂载方式（server.js，一行）：
 *   require('./routes_ads_txt')({ app, pool, security, publisherOrApiKey, trust });
 *
 * 需求原文：
 *   ① 每个 publisher 返回可复制的 ads.txt 行 + app-ads.txt；
 *   ② 提供 POST /api/publisher/ads-txt/verify 抓取校验；
 *   ③ 清理 seller 表测试数据，seller_id 格式统一（现在 '1' 与 'Saa24a4cd56' 混用）。
 *
 * 为什么这是收入项而不是合规装饰：买方（尤其大 DSP）采买前做 supply chain 校验。
 * 媒体 ads.txt 里没有我们 → 这批库存被判「未授权」→ 结果不是"不买"，
 * 而是"压价买／只投低价值广告"，是直接的 eCPM 折损。
 * 而现状是：`/api/publisher/ads-txt` 404，媒体想配也不知道该写哪一行、写什么 ID ——
 * 授权关系就永远建立不起来，损失落在媒体头上、也落在平台收入上。
 *
 * 三条纪律：
 *   ① 生成的行里第二列必须是【该媒体在 sellers.json 里的 seller_id】，
 *      与 buildSchain 的 sid、sellers.json 的 seller_id 三处同源（改一处不改另两处 = 自伤）。
 *   ② app-ads.txt 第二列是 App Store 数字 ID，媒体没登记就不出这一行 —— 绝不编造数字 ID
 *      （编一个，买方一校验就是 APP_ID_MISMATCH，比不写更糟）。
 *   ③ 抓取校验只爬【媒体自己声明的域名】，与 /api/trust/crawl 同一套归属判定。
 *
 * 端点：
 *   GET  /api/publisher/ads-txt            生成可复制文本 + 当前状态（不重新抓取）
 *   POST /api/publisher/ads-txt/verify     现场抓取并交叉校验
 *   GET  /api/publisher/ads-txt/status     只读状态
 *   POST /api/admin/trust/normalize-seller-ids[?apply=1]   运营：统一 seller_id + 清理测试行
 */
module.exports = function register(ctx) {
  const { app, pool, security, publisherOrApiKey, trust } = ctx || {};
  if (!app || !pool || !security || !publisherOrApiKey || !trust) {
    throw new Error('[routes_ads_txt] missing ctx: app/pool/security/publisherOrApiKey/trust');
  }

  const OUR_DOMAIN = trust.OUR_DOMAIN;

  /** 域名归属：媒体只能看自己的；管理员必须显式指定 domain（不允许"拉全站"） */
  function resolveDomain(req) {
    const acc = req.account || {};
    if (acc.t === 'publisher') return String(acc.s || '').trim().toLowerCase();
    if (acc.t === 'admin') {
      const d = String((req.query && req.query.domain) || (req.body && req.body.domain) || '').trim().toLowerCase();
      return d;
    }
    return '';
  }

  function normDomain(d) {
    return String(d || '').trim().toLowerCase().replace(/^https?:\/\//, '').split('/')[0].replace(/:\d+$/, '').replace(/^www\./, '');
  }

  /** 生成该媒体的 ads.txt / app-ads.txt 文本（可整段复制） */
  async function buildSnippets(domain) {
    const d = normDomain(domain);
    const sellerId = await trust.sellerIdFor(d);
    // 联系邮箱：优先取媒体账号邮箱（IAB 强烈建议填，否则买方报错找不到人）。
    // 取不到就留注释行让媒体自己填 —— 不拿平台邮箱冒充媒体的联系方式。
    let contact = '';
    try {
      const [[a]] = await pool.query(
        "SELECT username FROM accounts WHERE type='publisher' AND scope=? LIMIT 1", [d]);
      const u = String((a && a.username) || '').trim();
      if (/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(u)) contact = u;
    } catch (e) {}

    const adsLines = [];
    adsLines.push('# ads.txt — ' + d);
    adsLines.push('# 放到 https://' + d + '/ads.txt（域名根目录，不是子目录）');
    adsLines.push('# 作用：向买方声明 dellai.xyz 有权售卖你的库存');
    if (contact) adsLines.push('contact=' + contact);
    else adsLines.push('# contact=你的邮箱（建议填写：买方校验失败时能联系到人）');
    adsLines.push(OUR_DOMAIN + ', ' + sellerId + ', DIRECT');

    let apps = [];
    try {
      const [rows] = await pool.query(
        "SELECT id,name,platform,bundle,COALESCE(app_store_id,'') app_store_id FROM apps WHERE publisher=? AND status=1 ORDER BY id DESC", [d]);
      apps = rows || [];
    } catch (e) { apps = []; }
    const withId = apps.filter(a => /^\d{6,12}$/.test(String(a.app_store_id || '').trim()));
    const needId = apps.filter(a => !/^\d{6,12}$/.test(String(a.app_store_id || '').trim()));

    const appLines = [];
    appLines.push('# app-ads.txt — ' + d);
    appLines.push('# 放到 https://' + d + '/app-ads.txt（App 库存必填；纯 Web 站点可不放）');
    appLines.push('# 第二列是【你的 App Store 数字 ID】，不是包名也不是账号 ID');
    if (contact) appLines.push('contact=' + contact);
    else appLines.push('# contact=你的邮箱');
    withId.forEach(a => appLines.push(OUR_DOMAIN + ', ' + String(a.app_store_id).trim() + ', DIRECT'));
    if (!withId.length) {
      appLines.push('# 暂无可生成行：名下 App 还没登记 App Store 数字 ID（见下方 needs_app_store_id）');
    }

    return {
      domain: d,
      seller_id: sellerId,
      ads_txt: { path: '/ads.txt', url: 'https://' + d + '/ads.txt', content: adsLines.join('\n') + '\n',
        lines: adsLines.filter(l => !l.startsWith('#')), contact },
      app_ads_txt: { path: '/app-ads.txt', url: 'https://' + d + '/app-ads.txt', content: appLines.join('\n') + '\n',
        lines: appLines.filter(l => !l.startsWith('#')), applicable: withId.length > 0,
        needs_app_store_id: needId.map(a => ({ app_id: a.id, name: a.name, platform: a.platform, bundle: a.bundle,
          hint: '到应用与版位补填 App Store 数字 ID（iOS 后台可见），填完这里会自动生成对应行' })) },
      why: [
        '买方在采买前会抓你的 ads.txt 做 supply chain 校验',
        '查不到我们 = 你的库存被判「未授权」：不是不买，而是压价买或只投低价值广告',
        '三处必须一致：你的 ads.txt 第二列 ←→ 我方 sellers.json 的 seller_id ←→ bid request 的 schain.sid',
      ],
    };
  }

  app.get('/api/publisher/ads-txt', publisherOrApiKey, async (req, res) => {
    try {
      const d = resolveDomain(req);
      if (!d) return res.status(400).json({ error: '无法确定媒体域名（管理员请带 ?domain=）' });
      const snip = await buildSnippets(d);
      const chain = await trust.supplyChainStatus(d).catch(() => null);
      res.json({ ok: true, ...snip, supply_chain: chain,
        next_step: chain && chain.authorized
          ? '授权已成立，无需操作'
          : '把上面 ads_txt.content 整段保存到域名根目录 /ads.txt，再调 POST /api/publisher/ads-txt/verify 现场校验' });
    } catch (e) { res.status(500).json({ error: e.message }); }
  });

  app.get('/api/publisher/ads-txt/status', publisherOrApiKey, async (req, res) => {
    try {
      const d = resolveDomain(req);
      if (!d) return res.status(400).json({ error: '无法确定媒体域名（管理员请带 ?domain=）' });
      const chain = await trust.supplyChainStatus(d);
      let row = null;
      try {
        const [[t]] = await pool.query(
          "SELECT ads_txt_status, app_ads_txt_status, note, checked_at FROM supply_trust WHERE domain=?", [normDomain(d)]);
        row = t || null;
      } catch (e) {}
      res.json({ ok: true, domain: normDomain(d), seller_id: await trust.sellerIdFor(d),
        supply_chain: chain, last_check: row ? {
          ads_txt: row.ads_txt_status, app_ads_txt: row.app_ads_txt_status,
          note: String(row.note || ''), checked_at: row.checked_at,
        } : null });
    } catch (e) { res.status(500).json({ error: e.message }); }
  });

  app.post('/api/publisher/ads-txt/verify', publisherOrApiKey, async (req, res) => {
    try {
      const d = resolveDomain(req);
      if (!d) return res.status(400).json({ error: '无法确定媒体域名（管理员请带 ?domain=）' });
      const dd = normDomain(d);
      // 只爬媒体自己声明的域名：拿我们的抓取能力去扫别人的站点是越权。
      const [ads, appAds] = await Promise.all([
        trust.crawl(dd, 'ads.txt'),
        trust.crawl(dd, 'app-ads.txt'),
      ]);
      const chain = await trust.supplyChainStatus(dd).catch(() => null);
      const snip = await buildSnippets(dd);
      const gaps = (chain && chain.gaps) || [];
      res.json({
        ok: true, domain: dd, seller_id: snip.seller_id,
        ads_txt: ads, app_ads_txt: appAds, supply_chain: chain,
        verdict: gaps.length ? 'NOT_AUTHORIZED' : 'AUTHORIZED',
        // 每个缺口都要给出"下一步具体做什么"，否则媒体只知道失败不知道怎么修
        actions: gaps.map(g => ({
          gap: g,
          how: g === 'NOT_IN_SELLERS_JSON' ? '我们尚未把你列入 sellers.json（通常因 ads.txt 校验未通过）；修好 ads.txt 后自动收录'
            : g === 'ADS_TXT_NOT_AUTHORIZED' ? '把 /api/publisher/ads-txt 返回的 ads_txt.content 保存到 https://' + dd + '/ads.txt，再点校验'
            : g === 'APP_ADS_TXT_NOT_AUTHORIZED' ? 'App 库存需放 /app-ads.txt，第二列填你的 App Store 数字 ID'
            : '见 supply_chain 明细',
        })),
      });
    } catch (e) { res.status(500).json({ error: e.message }); }
  });

  app.post('/api/admin/trust/normalize-seller-ids', security.requireAuth('admin'), async (req, res) => {
    try {
      const apply = req.query.apply === '1' || req.query.apply === 'true' || (req.body && req.body.apply === true);
      const r = await trust.normalizeSellerIds({ apply });
      if (apply && security.logAudit) {
        security.logAudit(req, 'admin:normalize-seller-ids', r.our_domain,
          'updated=' + r.updated + ' deleted=' + r.deleted).catch(() => {});
      }
      res.json({ ...r, note: apply ? '已落库' : 'dry_run：只报告不落库，确认后加 ?apply=1' });
    } catch (e) { res.status(500).json({ error: e.message }); }
  });
};
