/**
 * routes_campaign_diag.js —— 计划参拍诊断（只读）
 * ---------------------------------------------------------------
 * 挂载方式（server.js，一行）：
 *   require('./routes_campaign_diag')({ app, pool, security });
 *
 * 为什么要有这个端点：
 *   "计划全部就绪却 0 曝光"是广告主最常问、也最难答的问题。原因散落在六七道闸口
 *   （审核 / 启停 / 余额 / 三粒度 / 出价与底价 / 品类与地域匹配 / 素材），
 *   任何一道没过都表现为同一个现象：没量。以前排障靠翻日志、猜，现在一次请求给出逐项清单。
 *   只读，不改任何状态；每一行都带"怎么解决"。
 *
 * GET /api/campaign/:id/diagnose  (admin / advertiser，广告主仅可诊断自己的计划)
 *   → { ok, campaign, checks:[{key,label,status,detail,how}], verdict }
 *     status: pass | warn | block
 */
module.exports = function register(ctx) {
  const { app, pool, security } = ctx || {};
  if (!app || !pool || !security) throw new Error('[routes_campaign_diag] missing ctx: app/pool/security');

  const AUTH = security.requireAuth('admin', 'advertiser');
  const y = (m) => Math.round((Number(m) || 0) / 1e6 * 100) / 100;

  app.get('/api/campaign/:id/diagnose', AUTH, async (req, res) => {
    const id = Number(req.params.id) || 0;
    if (!id) return res.status(400).json({ error: 'campaign id 必填' });
    try {
      const [[c]] = await pool.query('SELECT * FROM adv_campaign WHERE id=?', [id]).catch(() => [[]]);
      if (!c) return res.status(404).json({ error: 'campaign not found' });
      if (req.account.t === 'advertiser' && c.advertiser !== req.account.s) {
        return res.status(403).json({ error: '无权诊断他人计划' });
      }
      const checks = [];
      const push = (key, label, status, detail, how) => checks.push({ key, label, status, detail, how: how || '' });

      // ① 审核状态：新计划一律 pending，未通过不进候选池（campaign_store 的硬条件）
      const rv = String(c.review_status || 'approved');
      if (rv === 'pending') push('review', '审核状态', 'block', '待审核：未通过前不进候选池、不参拍',
        '绑定至少 1 支已过审素材会自动放行；否则联系运营审核');
      else if (rv === 'rejected') push('review', '审核状态', 'block', '已驳回' + (c.review_note ? ('：' + c.review_note) : ''),
        '按驳回原因修改后「重提审核」');
      else push('review', '审核状态', 'pass', '已通过', '');

      // ② 启停
      if (Number(c.status) === 1) push('status', '投放开关', 'pass', '投放中', '');
      else push('status', '投放开关', 'block', '已暂停：暂停的计划不进候选池', '在列表「投放状态」格点「启用」');

      // ③ 余额：adv_balance 为 0 时 campaign_store 的候选 SQL 直接过滤掉
      let bal = 0;
      try {
        const [[b]] = await pool.query('SELECT balance_micros FROM adv_balance WHERE advertiser=?', [c.advertiser]).catch(() => [[]]);
        bal = Number(b && b.balance_micros) || 0;
      } catch (e) {}
      if (bal > 0) push('balance', '账户余额', 'pass', '¥' + y(bal), '');
      else push('balance', '账户余额', 'block', '¥0：余额为 0 的计划不参拍（计划预算≠账户余额）',
        '到「账号与服务 → 计费与支付」扫码充值，运营核对到账后入账');

      // ④ 三粒度（平台模式 / 账号授权 / 计划沙箱）：任一为测试即零金额、不进真实拍卖
      let platformMode = 'test';
      try {
        const [[pm]] = await pool.query("SELECT v FROM system_config WHERE k='platform_mode' LIMIT 1").catch(() => [[]]);
        platformMode = (pm && String(pm.v) === 'production') ? 'production' : 'test';
      } catch (e) {}
      let producing = 0;
      try {
        const [[a]] = await pool.query('SELECT producing_mode FROM accounts WHERE type=? AND scope=? LIMIT 1', ['advertiser', c.advertiser]).catch(() => [[]]);
        producing = Number(a && a.producing_mode) === 1 ? 1 : 0;
      } catch (e) {}
      const isTest = Number(c.is_test) === 1;
      if (isTest) push('env', '投放环境', 'warn', '沙箱计划：只走测试链路，不进真实拍卖、不扣真实预算',
        '要真实扣费：点列表「投放环境 → 切生产」（前两粒度需运营开通）');
      else if (platformMode !== 'production') push('env', '投放环境', 'warn', '平台当前为测试模式：计划即使标记生产也按沙箱运行', '需平台运营切换平台运行模式');
      else if (!producing) push('env', '投放环境', 'warn', '账号未开通生产扣费授权：实际仍按沙箱运行', '联系运营为账号开通生产授权');
      else push('env', '投放环境', 'pass', '生产（平台+账号+计划三粒度均已开通）', '');

      // ⑤ 出价与底价：竞价侧 target_cpm_micros 与底价/请求底价比较，过低直接跳过
      const cpm = Number(c.target_cpm_micros) || 0, budget = Number(c.budget_micros) || 0, floor = Number(c.bid_floor_micros) || 0;
      if (cpm <= 0) push('bid', '出价', 'block', '目标 CPM = ¥0：竞价侧按低于底价直接跳过（表现为一直投但 0 曝光）',
        '编辑计划，把目标 CPM 设为大于 0 的值');
      else if (budget <= 0) push('bid', '出价', 'block', '计划预算 = ¥0', '编辑计划，提高总预算');
      else if (floor > 0 && Math.min(cpm, budget) < floor) push('bid', '出价', 'block',
        '目标 CPM ¥' + y(cpm) + ' / 预算 ¥' + y(budget) + ' 低于计划底价 ¥' + y(floor),
        '提高目标 CPM 或降低底价，否则不会参竞');
      else push('bid', '出价', 'pass', '目标 CPM ¥' + y(cpm) + ' · 预算 ¥' + y(budget) + (floor ? (' · 底价 ¥' + y(floor)) : ''), '');

      // ⑥ 素材：没有已过审素材 → 命中竞价时 nbr=2 无法参拍
      let nCr = 0, crIds = [];
      try {
        const [r] = await pool.query(
          "SELECT cc.creative_id id FROM campaign_creative cc JOIN creatives cr ON cr.id=cc.creative_id "
          + "WHERE cc.campaign_id=? AND cr.creative_status='approved'", [id]).catch(() => [[]]);
        crIds = (r || []).map(x => Number(x.id));
        nCr = crIds.length;
      } catch (e) {}
      if (!nCr) {
        // 回退旧单值关系，别让"已绑定但没迁移"的计划被误判
        try {
          const [r2] = await pool.query("SELECT id FROM creatives WHERE campaign_id=? AND creative_status='approved'", [id]).catch(() => [[]]);
          crIds = (r2 || []).map(x => Number(x.id));
          nCr = crIds.length;
        } catch (e) {}
      }
      if (nCr) push('creative', '素材', 'pass', nCr + ' 支已过审素材（#' + crIds.join(' #') + '）', '');
      else push('creative', '素材', 'block', '没有已过审素材：命中竞价时无法下发（nbr=2）',
        '在列表「素材」格点「绑定素材」，或去素材库上传并等审核');

      // ⑦ 品类与供给：供给侧有没有匹配的媒体（信息项，用于解释"0 填充"）
      const cat = String(c.app_category || '').toLowerCase();
      let supply = [];
      try {
        const [r] = await pool.query('SELECT cat, COUNT(*) n FROM publishers GROUP BY cat ORDER BY n DESC LIMIT 12').catch(() => [[]]);
        supply = (r || []).map(x => ({ cat: String(x.cat || '').toLowerCase(), n: Number(x.n) || 0 }));
      } catch (e) {}
      const matched = supply.filter(s => s.cat === cat || s.cat === 'all' || s.cat === '' || s.cat.indexOf(cat) >= 0);
      if (!cat) push('category', '品类匹配', 'warn', '计划未设品类：只匹配同样没有品类的流量',
        '建议设置品类，否则库存很窄');
      else if (matched.length) push('category', '品类匹配', 'pass',
        '计划品类 ' + cat + ' 有供给（' + matched.map(s => (s.cat || '未分类') + '×' + s.n).join('、') + '）', '');
      else push('category', '品类匹配', 'warn',
        '供给侧暂无「' + cat + '」品类的媒体（现有：' + (supply.map(s => (s.cat || '未分类') + '×' + s.n).join('、') || '无') + '）',
        '平台按品类精确匹配 + 知识图谱邻接降级；长期无供给可调整品类或先接入该品类媒体');

      // ⑧ 地域定向
      const geo = String(c.geo_country || '').toUpperCase();
      if (geo && geo !== '*') {
        let geos = [];
        try {
          const [r] = await pool.query('SELECT geo, COUNT(*) n FROM publishers GROUP BY geo ORDER BY n DESC LIMIT 12').catch(() => [[]]);
          geos = (r || []).map(x => ({ geo: String(x.geo || '').toUpperCase(), n: Number(x.n) || 0 }));
        } catch (e) {}
        const gok = geos.some(g => !g.geo || g.geo === '*' || g.geo === geo);
        if (gok) push('geo', '地域定向', 'pass', '限定 ' + geo + '，有对应媒体', '');
        else push('geo', '地域定向', 'warn', '限定 ' + geo + '，但供给侧未登记该地域（现有：' + (geos.map(g => (g.geo || '未填') + '×' + g.n).join('、') || '无') + '）', '放宽地域或接入该地区媒体');
      } else push('geo', '地域定向', 'pass', '不限地域', '');

      // 【2026-10-28 走查新增 / 2026-11-06 修】复刻竞价侧 creative_empty_precheck 判空口径：
      // 计划名下（campaign_creative ∪ campaign_id）过审素材，content / media_url / 标题
      // 三维全空，且计划自带 creative_html 也空 → 竞价候选阶段必被拦，0 参战且报表无告警。
      // ⚠ 此前这里写了未定义的 campaignId（本函数用的是 id），SQL 必抛 ReferenceError，
      //   又被 catch 静默吞掉 —— 这项检查从来没出现在结果里，还可能让诊断误报"全部通过"。
      //   同时旧 SQL 把 creative_html 当作 WHERE 里的 ? 常量：计划有兜底但名下无素材时
      //   COUNT(*) 仍为 0（FROM 无行），也会误判。现拆成「素材有内容」+「计划兜底」两路取真值。
      try {
        const [[cc]] = await pool.query(
          "SELECT COUNT(*) n FROM creatives c WHERE c.creative_status='approved' AND (c.campaign_id=? " +
          "OR c.id IN (SELECT creative_id FROM campaign_creative WHERE campaign_id=?)) " +
          "AND (TRIM(COALESCE(c.content,''))<>'' OR TRIM(COALESCE(c.media_url,''))<>'' OR TRIM(COALESCE(c.title,''))<>'')",
          [id, id]);
        const nMaterial = Number(cc && cc.n) || 0;
        const hasFallback = String((c && c.creative_html) || '').trim().length > 0;
        const usable = nMaterial + (hasFallback ? 1 : 0);
        push('creative_usable', '可投素材（竞价侧判空口径）', usable > 0 ? 'pass' : 'block',
          usable > 0
            ? (nMaterial + ' 支素材有内容' + (hasFallback ? '，另有计划自带兜底 HTML' : ''))
            : '过审素材的 content/media_url/标题全空，且计划无兜底 HTML —— 竞价候选阶段将被 CREATIVE_EMPTY 拦截',
          usable > 0 ? '' : '给素材补 content 或 media_url（视频/图片），或给计划补兜底 creative_html');
      } catch (e) {
        // 检查失败必须可见：静默跳过等于让客户拿着"全部通过"的结论去排查 0 曝光
        console.warn('[campaign-diagnose] creative_usable 检查失败:', e && e.message);
        push('creative_usable', '可投素材（竞价侧判空口径）', 'warn',
          '本次检查未完成（' + String((e && e.message) || 'unknown').slice(0, 120) + '），不能据此判定全部通过',
          '稍后重试；持续失败请联系平台运营核对素材表结构');
      }
      const blocks = checks.filter(x => x.status === 'block').length;
      const warns = checks.filter(x => x.status === 'warn').length;
      res.json({
        ok: true,
        campaign: { id: c.id, name: c.name, advertiser: c.advertiser, status: Number(c.status),
          review_status: rv, is_test: isTest, budget_cny: y(c.budget_micros), target_cpm_cny: y(c.target_cpm_micros),
          app_category: cat, geo_country: geo || '*' },
        checks,
        verdict: blocks ? ('有 ' + blocks + ' 项阻塞，计划不会参拍')
          : (warns ? ('可参拍，但有 ' + warns + ' 项需要留意') : '全部通过，可正常参拍')
      });
    } catch (e) { res.status(500).json({ error: e.message }); }
  });
};
