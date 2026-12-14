/**
 * routes_creative_lib.js —— 素材库「管理」能力 + 素材 ⇄ 计划 多对多
 * ---------------------------------------------------------------
 * 挂载方式（server.js，一行）：
 *   require('./routes_creative_lib')({ app, pool, security });
 *
 * 为什么要有这个文件（用户反馈："素材库很重要，但很难管理"）：
 *   ① 素材与计划原来是【单值从属】creatives.campaign_id —— 一支素材只能属于一条计划，
 *      既不能跨计划复用，也让"素材库"退化成"某条计划的附属品"，而不是资产库。
 *      AppLovin Media Library / 汇量创意库 / Google Asset library 都是【全局资产 + 引用】模型。
 *   ② 缺少管理动作：没有标签/分组、没有批量停用与删除、看不出哪些素材是闲置的。
 *
 * 改造策略（可回滚）：
 *   新增 campaign_creative(campaign_id, creative_id) 关联表实现多对多；
 *   历史数据一次性迁移（INSERT IGNORE，幂等）；
 *   读取一律【关联表优先，没有就回退 creatives.campaign_id 旧逻辑】—— 关联表为空时行为与改造前完全一致。
 *
 * 端点（admin / advertiser，广告主只看自己名下素材）：
 *   GET  /api/creative-lib/usage   素材被哪些计划引用（含闲置识别）
 *   GET  /api/creative-lib/tags    已用标签列表
 *   POST /api/creative-lib/bulk    批量动作：pause / resubmit / delete / tag
 *   GET  /api/creative-lib/asset-usage   素材「投放能力」三态清单（?fmt= 指定目标广告位形态）
 *   GET  /api/creative-lib/spec    素材规格表（体积/时长/尺寸，前端预审用同一份）
 *   POST /api/creative-lib/spec-check     规格预校验（不落库）
 *   GET  /api/creative-lib/sets                素材组列表（含成员与被哪些计划引用）
 *   POST /api/creative-lib/sets                建组
 *   POST /api/creative-lib/sets/:id/items      改成员（add / replace）
 *   POST /api/creative-lib/sets/:id/attach     整组挂计划（add / replace）
 *   DELETE /api/creative-lib/sets/:id          删组（不删素材）
 */
const creativeAb = require('./creative_ab');

// 2026-12-04 P2：运维内部标签（ops1120优质 等）不能出现在客户素材库。
// 落库前统一归一为面向广告主的标签名；历史脏数据另做一次性 UPDATE。
function displayTag(raw) {
  const t = String(raw == null ? '' : raw).trim();
  if (/^ops\d+优质$/i.test(t)) return '优质素材';
  if (/^ops\d+承诺型$/i.test(t)) return '承诺型素材';
  if (/^official[-_]demo$/i.test(t)) return '官方示例';
  return t.slice(0, 64);
}

module.exports = function register(ctx) {
  const { app, pool, security } = ctx || {};
  if (!app || !pool || !security) throw new Error('[routes_creative_lib] missing ctx: app/pool/security');

  const AUTH = security.requireAuth('admin', 'advertiser');

  // ── 素材「投放能力」判定：这条素材以什么方式参与投放 ────────────────────
  // 为什么要这个：同一条素材在不同广告位的参与方式完全不同 ——
  //   常规位：直接投放素材本体（HTML / VAST / 试玩等）；
  //   AI 原生位：creativeFits() 判 false 表示【不投素材的 HTML 本体】（裸 div 塞进答案
  //     下方既突兀又不可关闭），但投放侧会取该素材的标题/文案/落地页走 aiNative 模板
  //     渲染并归因 crid —— 所以它属于「贡献文案」，**照样会产生 impressions/clicks**。
  // 不讲清楚这一点，客户就会以为素材白传了（或反过来以为没投）。
  // ⚠ 单一事实源：uses_asset 直接取投放侧同一个 creativeFits()。
  // 此前这里是另写一份"镜像"实现，而镜像的文案判定（只看 content 非空）比投放侧
  // creativeCopy() 宽松（后者还要求 标题≥2字且非占位 / 正文 5~200 字 / >30字HTML），
  // 会出现「页面标"会投放"、实际 creativeFits 判 false → 页面承诺与实际投放不符」。
  // 判据现统一在 creative_fit.js，两边 require 同一份，禁止再写镜像。
  const creativeFit = require('./creative_fit');
  const creativeSpec = require('./creative_spec');
  const AI_NATIVE_FORMATS = new Set(creativeFit.AI_NATIVE_FORMATS || []);

  /**
   * @param cr  素材行
   * @param fmt 投放位形态；不传时按素材自身 format 近似（素材库列表场景的合理近似）
   */
  // 统一补齐「参与方式」，避免逐分支漏写：
  //   full  = 投放素材本体（HTML / VAST / playable 等）
  //   fields= 只贡献结构化文案字段，由平台模板渲染（AI 原生位）
  //   none  = 完全不参与（该位会出平台占位，不归因到这条素材）
  // ── 文案质量引导（P1-3）────────────────────────────────────────────
  // 「贡献文案」这个标注只说明"素材有用"，没说明"该改哪一句" —— 客户看完仍然
  // 不知道做什么。AI 原生位不看设计稿，只看【标题 / 正文 / 落地页】三件事，
  // 这三件事直接决定它在答案里长什么样、用户点不点，所以逐条给出可执行的建议。
  // ⚠ 判定放服务端而不是前端：前端再写一份规则就会和 creativeCopy 漂移。
  function plainTextOf(cr) {
    return String(cr.content || '').replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim();
  }
  function copyGuide(cr) {
    const title = String(cr.title || '').trim();
    const body = plainTextOf(cr);
    const land = String(cr.landing_url || '').trim();
    const tips = [];
    if (!title && !body) {
      tips.push('既无标题也无正文：该位会出平台占位文案 —— 先补一句卖点');
    } else {
      if (!title) tips.push('缺标题：模板第一行就是标题，建议 8–20 字');
      else if (title.length < 6) tips.push('标题偏短（' + title.length + ' 字）：建议 8–20 字，写清「给谁 + 什么好处」');
      else if (title.length > 30) tips.push('标题偏长（' + title.length + ' 字）：超过约 30 字会被截断，压到 20 字内更好');
      if (title && creativeFit.PLACEHOLDER_TITLE_RE.test(title)) tips.push('标题是占位文案（如「赞助推广 #N」）：换成真实卖点，否则没人点');
      if (body && body.length < 10) tips.push('正文太短（' + body.length + ' 字）：建议 20–60 字说清一个具体好处');
      else if (body.length > 200) tips.push('正文偏长（' + body.length + ' 字）：模板只取前 200 字，把关键信息放前面');
      else if (!body) tips.push('缺正文：补一段 20–60 字的具体好处（不要只写品牌名）');
    }
    if (!land) tips.push('缺落地页：点击无处可去，转化也不会归因到这条素材');
    else if (!/^https:\/\//i.test(land)) tips.push('落地页建议用 https://（当前：' + land.slice(0, 28) + '）');
    return { level: !tips.length ? 'good' : (tips.length >= 3 ? 'poor' : 'fair'), tips: tips, title_len: title.length, body_len: body.length, has_landing: !!land };
  }

  function assetUsageOf(cr, fmt) {
    const r = _assetUsageInner(cr, fmt);
    if (!r.contributes) r.contributes = r.uses_asset ? 'full' : 'none';
    // 审核状态必须一起返回：投放侧只取 creative_status='approved' 的素材
    // （approvedCreativesOf / pickCreative），未过审的素材即使形态合格也不会被投放。
    // 不带这个字段，徽标会给"待审核"素材显示绿色「投放素材」——客户以为能投，实际不会。
    r.status = String((cr && cr.creative_status) || '');
    // 文案引导只给"会参与投放"的素材：contributes=none 的素材首要问题是补文案/换形态，
    // 再谈标题长短没有意义。
    r.copy = (r.contributes === 'none') ? null : copyGuide(cr);
    return r;
  }
  function _assetUsageInner(cr, fmt) {
    if (!cr) return { uses_asset: false, reason: 'empty', note: '素材不存在' };
    const slot = String(fmt || cr.format || '').toLowerCase().trim();
    const cfmt = String(cr.format || '').toLowerCase().trim();
    const ok = creativeFit.creativeFits(cr, slot);
    if (cr.type === 'vast') {
      return { uses_asset: !!ok, reason: 'vast', note: 'VAST 视频：该形态会直接投放你的素材' };
    }
    if (slot === 'rewarded') {
      // 与投放侧激励路径同口径（pickCreative('rewarded') 只看 format、选中即归因 crid）：
      // 有视频源=投放素材本体；只有文案=出平台兜底视频+素材标题（贡献文案，同样归因）。
      // 此前落到末行 type==='html' 判定，把 type=video 的激励素材误标「不投放」，
      // 而它在激励位有真实曝光/转化 —— 报表同一行自相矛盾。
      if (creativeFit.videoSourceOf(cr)) {
        return { uses_asset: true, reason: 'rewarded_video', note: '激励视频：会播放你的视频素材（mp4/VAST），曝光与转化归因到这条素材' };
      }
      const cp = creativeFit.creativeCopy(cr);
      return cp
        ? { uses_asset: false, contributes: 'fields', reason: 'rewarded_copy',
            note: '激励位：这条素材没有可播的视频源，会出平台兜底视频 + 你的标题并归因到这条素材 —— 传一个 mp4/VAST 即可升级为投放素材本体' }
        : { uses_asset: false, reason: 'rewarded_empty',
            note: '激励位：既无视频源也无文案，补 mp4/VAST 视频或至少一句标题即可参与' };
    }
    if (cfmt === 'any') {
      return ok
        ? { uses_asset: true, reason: 'any', note: '通用兜底：有文案就能投，平台按实际形态合成（带点击与落地）' }
        : { uses_asset: false, reason: 'any_no_copy', note: '通用兜底但无有效文案（需：标题 ≥2 字且非占位标题，或 5~200 字正文，或 >30 字 HTML）→ 会落到平台占位模板，补文案即可投' };
    }
    if (AI_NATIVE_FORMATS.has(slot)) {
      // ⚠ 2026-10-30 修正：AI 原生位并非"完全不使用素材"，此前写成"不会有曝光数据"是错的。
      // 投放侧 routes_ssp.js 对该位走【字段注入】：取素材 title / content(纯文本) / landing_url
      // 调 aiNative.render() 由平台模板渲染，并 winBid.crid 归因到该素材
      // （实测：ai_result 素材 id=31 有 160 次真实曝光）。
      // 因此准确表述是「贡献文案」(fields)，而不是「不投放」——
      // 前者客户知道素材有用、会去优化文案；后者会误导客户以为素材白传了。
      const cp = creativeFit.creativeCopy(cr);
      return {
        uses_asset: false,          // 不投放素材的 HTML/设计稿本体（与 creativeFits 同口径）
        contributes: cp ? 'fields' : 'none',
        reason: 'ai_native',
        note: cp
          ? 'AI 原生位（' + slot + '）：由平台模板渲染 —— 使用你的「标题 / 文案 / 落地页」作为内容，'
            + '但不套用你的 HTML 设计稿（以保证可关闭、高度受限、明示广告）。曝光与点击会归因到这条素材，所以优化文案是有用的。'
          : 'AI 原生位（' + slot + '）：这条素材没有可用于模板的文案（需：标题 ≥2 字且非占位标题，或 5~200 字正文），'
            + '该位会出平台占位文案且不会归因到它 —— 补一段文案即可参与。',
      };
    }
    if (slot === 'native') {
      return ok
        ? { uses_asset: true, reason: 'native', note: '原生形态：会投放你的素材' }
        : { uses_asset: false, reason: 'native_mismatch', note: '原生位需要 type=native（或 format=native 的 HTML 原生创意）才会投放你的素材' };
    }
    if (slot === 'push') {
      return ok
        ? { uses_asset: true, reason: 'push', note: 'Push 形态：会投放你的素材' }
        : { uses_asset: false, reason: 'push_mismatch', note: 'Push 位需要 type=push 才会投放你的素材' };
    }
    if (slot === 'playable') {
      return ok
        ? { uses_asset: true, reason: 'playable', note: '试玩广告：你的素材符合（完整 HTML5 文档）' }
        : { uses_asset: false, reason: 'playable_mismatch', note: '试玩广告需要完整 HTML5 文档（含 <html> 或 <!doctype>）' };
    }
    if (ok) return { uses_asset: true, reason: 'html', note: '该形态会投放你的 HTML 素材' };
    if (!cfmt) return { uses_asset: false, reason: 'unknown_format', note: '未指定形态：请补全 format，否则无法判断能否投放' };
    return { uses_asset: false, reason: 'not_html', note: '该形态需要 type=html 的素材才会投放' };
  }

  // 形态说明（页面顶部用）：诚实说明"哪些会投、哪些不会投"，比让客户自己猜强
  const FORMAT_GUIDE = {
    ai_native: {
      formats: [...AI_NATIVE_FORMATS],
      uses_asset: false,
      title: 'AI 原生位（ai_result / ai_inline / ai_hint / ai_followup / ai_reward / ai_task）',
      why: '由平台模板渲染：可关闭、高度受限、明示广告。取素材的标题/文案/落地页作为内容并归因到该素材（会真实产生曝光），但不套用广告主的 HTML 设计稿 —— 这样既不破坏 AI 应用体验，广告主优化文案也依然有效。',
    },
    any: {
      formats: ['any'], uses_asset: true,
      title: '通用兜底（any）',
      why: '有文案就能投，平台按实际形态合成；没有文案则会落到平台占位模板。',
    },
    normal: {
      formats: ['banner', 'native', 'interstitial', 'rewarded', 'playable', 'push', 'video', 'vast'],
      uses_asset: true,
      title: '常规形态',
      why: '会投放你的素材；前提是 type 与形态匹配（例：push 需 type=push，playable 需完整 HTML5 文档，'
        + 'rewarded 需 mp4/VAST 视频源 —— 只有文案时激励位出平台兜底视频+你的标题并归因到该素材）。',
    },
  };

  // ── 表与迁移（幂等，失败不影响主流程）─────────────────────────────────
  async function ensureTables() {
    try {
      await pool.query(`CREATE TABLE IF NOT EXISTS campaign_creative (
        id INT AUTO_INCREMENT PRIMARY KEY,
        campaign_id INT NOT NULL,
        creative_id INT NOT NULL,
        advertiser VARCHAR(128) DEFAULT '',
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        UNIQUE KEY uk_cc (campaign_id, creative_id),
        INDEX idx_creative (creative_id),
        INDEX idx_campaign (campaign_id)
      )`);
    } catch (e) { console.warn('[creative_lib] campaign_creative:', e.message); }
    try { await pool.query("ALTER TABLE creatives ADD COLUMN tag VARCHAR(64) DEFAULT ''"); } catch (e) {}
    // ── 素材组 Creative Sets（P2-5）：一组素材一个名字，整组挂计划、整组替换。
    // 对标 AppLovin Creative Sets / 汇量多素材广告组：换创意时换的是"组"，不是逐条改绑定。
    try {
      await pool.query(`CREATE TABLE IF NOT EXISTS creative_set (
        id INT AUTO_INCREMENT PRIMARY KEY,
        advertiser VARCHAR(128) NOT NULL DEFAULT '',
        name VARCHAR(128) NOT NULL,
        note VARCHAR(255) DEFAULT '',
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        UNIQUE KEY uk_set (advertiser, name),
        INDEX idx_adv (advertiser)
      )`);
    } catch (e) { console.warn('[creative_lib] creative_set:', e.message); }
    try {
      await pool.query(`CREATE TABLE IF NOT EXISTS creative_set_item (
        set_id INT NOT NULL,
        creative_id INT NOT NULL,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        PRIMARY KEY (set_id, creative_id),
        INDEX idx_creative (creative_id)
      )`);
    } catch (e) { console.warn('[creative_lib] creative_set_item:', e.message); }
    // 历史数据迁移：把"素材归属某计划"的旧关系写进关联表（IGNORE 保证重复执行无副作用）
    try {
      await pool.query('INSERT IGNORE INTO campaign_creative (campaign_id, creative_id, advertiser) '
        + 'SELECT campaign_id, id, advertiser FROM creatives WHERE campaign_id > 0');
    } catch (e) {}
  }
  ensureTables();

  function advOf(req) {
    return (req.account && req.account.t === 'advertiser') ? String(req.account.s || '') : String((req.query && req.query.advertiser) || '').trim();
  }

  // ── 素材被哪些计划引用（含"闲置"识别）────────────────────────────────
  app.get('/api/creative-lib/usage', AUTH, async (req, res) => {
    const adv = advOf(req);
    try {
      const [byLink] = await pool.query(
        'SELECT cc.creative_id, GROUP_CONCAT(cc.campaign_id) cids, COUNT(*) n '
        + 'FROM campaign_creative cc JOIN creatives c ON c.id = cc.creative_id '
        + (adv ? 'WHERE c.advertiser = ? ' : '') + 'GROUP BY cc.creative_id', adv ? [adv] : []).catch(() => [[]]);
      const map = {};
      (byLink || []).forEach(r => {
        map[Number(r.creative_id)] = {
          campaigns: String(r.cids || '').split(',').map(Number).filter(x => x > 0),
          n: Number(r.n) || 0, source: 'link'
        };
      });
      // 回退：关联表里没有的素材，按旧的 creatives.campaign_id 单值关系补一条（兼容未迁移/手工写入的数据）
      const [rows] = await pool.query(
        'SELECT id, campaign_id FROM creatives ' + (adv ? 'WHERE advertiser = ? ' : '') + 'ORDER BY id DESC LIMIT 500',
        adv ? [adv] : []).catch(() => [[]]);
      (rows || []).forEach(c => {
        const id = Number(c.id);
        if (map[id]) return;
        const cid = Number(c.campaign_id) || 0;
        map[id] = { campaigns: cid ? [cid] : [], n: cid ? 1 : 0, source: 'legacy' };
      });
      res.json({ ok: true, advertiser: adv, usage: map });
    } catch (e) { res.status(500).json({ error: e.message }); }
  });

  // ── 素材「投放能力」清单：每条素材会不会真的被投出去 ──────────────────
  // 客户视角的核心问题不是"我有几支素材"，而是"我传的东西到底会不会被投放"。
  // 答不上来，素材级报表就是一张永远全 0 的空表，"优化创意"无从谈起。
  app.get('/api/creative-lib/asset-usage', AUTH, async (req, res) => {
    const adv = advOf(req);
    // ?fmt= 指定"要投到哪个广告位形态"：不传时按素材自身 format 近似 —— 那只是近似，
    // 同一支素材投 banner 和投 ai_result 的结论完全不同。前端知道目标形态就必须传。
    const slot = String(req.query.fmt || '').toLowerCase().trim();
    try {
      const [rows] = await pool.query(
        // landing_url 必须一起取：文案引导要判"有没有落地页"，没取到就会误报"缺落地页"
        'SELECT id, title, format, type, content, media_url, landing_url, creative_status FROM creatives '
        + (adv ? 'WHERE advertiser = ? ' : '') + 'ORDER BY id DESC LIMIT 500', adv ? [adv] : []).catch(() => [[]]);
      const items = (rows || []).map(r => {
        const u = Object.assign({
          id: Number(r.id), title: r.title || '', format: String(r.format || '').toLowerCase(),
          type: String(r.type || '').toLowerCase(), status: r.creative_status || '',
        }, assetUsageOf(r, slot || undefined));
        // 回显判定所用的形态：前端要能说明"这张表是按哪个位算的"
        u.judged_by = slot || ('素材自身形态 ' + (u.format || '—'));
        // servable = 现在真的会被投放：形态合格 + 已过审。徽标只用它上色。
        u.servable = String(u.status || '').toLowerCase() === 'approved' && u.contributes !== 'none';
        return u;
      });
      res.json({
        ok: true, advertiser: adv, items,
        guide: FORMAT_GUIDE,
        summary: {
          total: items.length,
          usable: items.filter(x => x.uses_asset).length,
          // 真正现在就能投出去的（已过审 + 形态合格），其余要等审核
          servable: items.filter(x => x.servable).length,
          not_approved: items.filter(x => String(x.status || '').toLowerCase() !== 'approved').length,
          ai_native: items.filter(x => x.reason === 'ai_native').length,
          // AI 原生位细分：有文案→贡献文案(会归因、可优化)；无文案→完全不参与
          contributes_fields: items.filter(x => x.contributes === 'fields').length,
          contributes_none: items.filter(x => x.contributes === 'none').length,
          no_copy: items.filter(x => x.reason === 'any_no_copy').length,
          unknown: items.filter(x => x.reason === 'unknown_format').length,
          // 文案可优化：AI 位与常规位都靠「标题 / 正文 / 落地页」三件套决定点击
          copy_todo: items.filter(x => x.copy && x.copy.tips && x.copy.tips.length).length,
          copy_poor: items.filter(x => x.copy && x.copy.level === 'poor').length,
        },
        judged_by: slot || '素材自身形态（近似）',
        note: 'status≠approved 的素材当前不会被投放（先过审）；contributes=fields 表示 AI 原生位只取文案字段、但曝光照常归因到该素材。'
          + (slot ? '本次按 ?fmt=' + slot + ' 判定。' : '未传 ?fmt=，按素材自身形态近似判定（投到其他形态时结论可能不同）。'),
      });
    } catch (e) { res.status(500).json({ error: e.message }); }
  });

  // ── 素材规格表（P2-4）：给前端做即时校验用，规则与服务端同源 ──────────
  // 不开放这个端点，前端就只能自己抄一份规则 —— 上一版就是这么抄出
  // 「页面说合格、提交被 400」的（push 上限前端 50KB / 服务端 100KB）。
  app.get('/api/creative-lib/spec', AUTH, async (req, res) => {
    res.json({ ok: true, formats: creativeSpec.specGuide() });
  });

  // 规格预校验（不落库）：上传前 / 保存前先问一次，把"等审核驳回"变成"当场就知道"。
  app.post('/api/creative-lib/spec-check', AUTH, async (req, res) => {
    const b = req.body || {};
    const fmt = String(b.format || 'banner').toLowerCase();
    const r = creativeSpec.checkCreative({
      file_size: Number(b.file_size_kb || 0) * 1024,
      duration_sec: Number(b.video_duration || b.duration_sec || 0),
      width: Number(b.width || 0), height: Number(b.height || 0),
      content: b.content || '', media_url: b.media_url || '',
      vast_version: b.vast_version || '', omid: Number(b.omid_support || b.omid || 0),
      landing_type: b.landing_type || 'h5', landing_url: b.landing_url || '',
    }, fmt);
    res.json({ ok: true, format: fmt, errors: r.errors, warns: r.warns, spec: creativeSpec.specGuide()[fmt] || null });
  });

  // ══ 素材组 Creative Sets（P2-5）══════════════════════════════════════
  // 为什么要有"组"：换创意时客户要动的是一整批（例如"双11 竖版视频 3 条"），
  // 而逐条改 campaign_creative 绑定既慢又容易漏 —— 漏一条就是那个位空着。
  // 组 = 名字 + 成员；挂计划 = 把成员整组写进 campaign_creative（replace 模式先清旧绑定）。
  async function setMembers(setId) {
    const [rows] = await pool.query(
      'SELECT c.id, c.title, c.format, c.creative_status FROM creative_set_item si '
      + 'JOIN creatives c ON c.id = si.creative_id WHERE si.set_id = ? ORDER BY c.id DESC', [setId]).catch(() => [[]]);
    return rows || [];
  }
  async function setCampaigns(setId) {
    // 组被哪些计划引用：成员素材里任意一条属于某计划，就算该计划用了这个组（近似但够用：
    // 整组替换后旧成员会解绑，新成员会绑上，所以看成员即可）
    const [rows] = await pool.query(
      'SELECT DISTINCT cc.campaign_id FROM creative_set_item si '
      + 'JOIN campaign_creative cc ON cc.creative_id = si.creative_id WHERE si.set_id = ?', [setId]).catch(() => [[]]);
    return (rows || []).map(r => Number(r.campaign_id)).filter(Boolean);
  }
  async function listSets(adv) {
    const [sets] = await pool.query('SELECT id, name, note, created_at FROM creative_set '
      + (adv ? 'WHERE advertiser = ? ' : '') + 'ORDER BY id DESC LIMIT 100', adv ? [adv] : []).catch(() => [[]]);
    const out = [];
    for (const s of (sets || [])) {
      const members = await setMembers(s.id);
      const campaigns = await setCampaigns(s.id);
      out.push({
        id: Number(s.id), name: s.name, note: s.note || '', created_at: s.created_at,
        count: members.length,
        servable: members.filter(m => String(m.creative_status || '') === 'approved').length,
        members: members.map(m => ({ id: Number(m.id), title: m.title || '', format: m.format || '', status: m.creative_status || '' })),
        campaigns: campaigns,
      });
    }
    return out;
  }

  app.get('/api/creative-lib/sets', AUTH, async (req, res) => {
    try { res.json({ ok: true, sets: await listSets(advOf(req)) }); }
    catch (e) { res.status(500).json({ error: e.message }); }
  });

  app.post('/api/creative-lib/sets', AUTH, async (req, res) => {
    const b = req.body || {};
    const name = String(b.name || '').trim().slice(0, 64);
    const ids = Array.isArray(b.creative_ids) ? b.creative_ids.map(Number).filter(x => x > 0) : [];
    if (!name) return res.status(400).json({ error: '组名必填（例：双11 竖版视频）' });
    if (!ids.length) return res.status(400).json({ error: 'creative_ids 必填（至少 1 支素材）' });
    const adv = advOf(req);
    try {
      const [own] = await pool.query('SELECT id FROM creatives WHERE id IN (?) ' + (adv ? 'AND advertiser = ?' : ''),
        adv ? [ids, adv] : [ids]).catch(() => [[]]);
      const okIds = (own || []).map(x => Number(x.id));
      if (!okIds.length) return res.status(403).json({ error: '没有可入组的素材（可能不属于当前广告主）' });
      const [r] = await pool.query('INSERT INTO creative_set (advertiser, name, note) VALUES (?,?,?)',
        [adv, name, String(b.note || '').slice(0, 255)]);
      const setId = r.insertId;
      for (const id of okIds) await pool.query('INSERT IGNORE INTO creative_set_item (set_id, creative_id) VALUES (?,?)', [setId, id]);
      await security.logAudit(req, 'creative:set:create', 'set#' + setId, name + ' ids=' + okIds.join(',')).catch(() => {});
      res.json({ ok: true, id: Number(setId), name: name, members: okIds.length, skipped: ids.length - okIds.length });
    } catch (e) {
      // 同名组：直接报出来，让客户改名或往已有组里加，不要静默建一个 duplicate
      if (e && e.code === 'ER_DUP_ENTRY') return res.status(400).json({ error: '已存在同名素材组「' + name + '」，换个名字或往该组里加素材' });
      res.status(500).json({ error: e.message });
    }
  });

  // 改组成员：mode=add（追加）/ replace（整组替换，旧成员出组）
  app.post('/api/creative-lib/sets/:id/items', AUTH, async (req, res) => {
    const setId = Number(req.params.id) || 0;
    const b = req.body || {};
    const ids = Array.isArray(b.creative_ids) ? b.creative_ids.map(Number).filter(x => x > 0) : [];
    const mode = String(b.mode || 'add').toLowerCase();
    if (!setId) return res.status(400).json({ error: 'set id 必填' });
    if (!ids.length) return res.status(400).json({ error: 'creative_ids 必填' });
    const adv = advOf(req);
    try {
      const [[own]] = await pool.query('SELECT id FROM creative_set WHERE id=? ' + (adv ? 'AND advertiser = ?' : ''),
        adv ? [setId, adv] : [setId]).catch(() => [[]]);
      if (!own) return res.status(403).json({ error: '素材组不存在或不属于当前广告主' });
      const [mine] = await pool.query('SELECT id FROM creatives WHERE id IN (?) ' + (adv ? 'AND advertiser = ?' : ''),
        adv ? [ids, adv] : [ids]).catch(() => [[]]);
      const okIds = (mine || []).map(x => Number(x.id));
      if (!okIds.length) return res.status(403).json({ error: '没有可入组的素材（可能不属于当前广告主）' });
      if (mode === 'replace') await pool.query('DELETE FROM creative_set_item WHERE set_id=?', [setId]);
      for (const id of okIds) await pool.query('INSERT IGNORE INTO creative_set_item (set_id, creative_id) VALUES (?,?)', [setId, id]);
      await security.logAudit(req, 'creative:set:items', 'set#' + setId, mode + ' ids=' + okIds.join(',')).catch(() => {});
      res.json({ ok: true, id: setId, mode: mode, members: (await setMembers(setId)).length });
    } catch (e) { res.status(500).json({ error: e.message }); }
  });

  // 整组挂到计划：replace=先清该计划原有素材再挂（换创意的正确姿势）；add=追加
  // ⚠ 只写关联表，不动 creatives.campaign_id（多对多下那列只反映首支，投放以关联表为准）
  app.post('/api/creative-lib/sets/:id/attach', AUTH, async (req, res) => {
    const setId = Number(req.params.id) || 0;
    const b = req.body || {};
    const cid = Number(b.campaign_id) || 0;
    const mode = String(b.mode || 'replace').toLowerCase();
    if (!setId || !cid) return res.status(400).json({ error: 'set id 与 campaign_id 必填' });
    const adv = advOf(req);
    try {
      const [[own]] = await pool.query('SELECT id, name FROM creative_set WHERE id=? ' + (adv ? 'AND advertiser = ?' : ''),
        adv ? [setId, adv] : [setId]).catch(() => [[]]);
      if (!own) return res.status(403).json({ error: '素材组不存在或不属于当前广告主' });
      const members = await setMembers(setId);
      const ids = members.map(m => Number(m.id));
      if (!ids.length) return res.status(400).json({ error: '该组暂无成员，先往组里加素材' });
      if (mode === 'replace') {
        await pool.query('DELETE FROM campaign_creative WHERE campaign_id=?', [cid]);
        await pool.query('UPDATE creatives SET campaign_id=0 WHERE campaign_id=?', [cid]).catch(() => {});
      }
      for (const id of ids) {
        await pool.query('INSERT IGNORE INTO campaign_creative (campaign_id, creative_id, advertiser) VALUES (?,?,?)',
          [cid, id, adv || '']);
      }
      // 兼容列：计划级单值素材仍要写首支（未改造的脚本/查询读它）
      await pool.query('UPDATE creatives SET campaign_id=? WHERE id=?', [cid, ids[0]]).catch(() => {});
      await pool.query('UPDATE adv_campaign SET creative_id=? WHERE id=?', [ids.length === 1 ? ids[0] : 0, cid]).catch(() => {});
      await security.logAudit(req, 'creative:set:attach', 'set#' + setId, mode + ' campaign#' + cid + ' ids=' + ids.join(',')).catch(() => {});
      res.json({ ok: true, set_id: setId, campaign_id: cid, mode: mode, attached: ids.length });
    } catch (e) { res.status(500).json({ error: e.message }); }
  });

  app.delete('/api/creative-lib/sets/:id', AUTH, async (req, res) => {
    const setId = Number(req.params.id) || 0;
    const adv = advOf(req);
    try {
      const [[own]] = await pool.query('SELECT id FROM creative_set WHERE id=? ' + (adv ? 'AND advertiser = ?' : ''),
        adv ? [setId, adv] : [setId]).catch(() => [[]]);
      if (!own) return res.status(403).json({ error: '素材组不存在或不属于当前广告主' });
      await pool.query('DELETE FROM creative_set_item WHERE set_id=?', [setId]);
      await pool.query('DELETE FROM creative_set WHERE id=?', [setId]);
      res.json({ ok: true, id: setId });
    } catch (e) { res.status(500).json({ error: e.message }); }
  });

  // ── 已用标签（供素材库筛选下拉）───────────────────────────────────────
  app.get('/api/creative-lib/tags', AUTH, async (req, res) => {
    const adv = advOf(req);
    try {
      const [rows] = await pool.query(
        "SELECT DISTINCT tag FROM creatives WHERE tag <> '' " + (adv ? 'AND advertiser = ? ' : '') + 'ORDER BY tag LIMIT 100',
        adv ? [adv] : []).catch(() => [[]]);
      // 历史行的内部标签在列表里也归一，避免"库里已清理但筛选框还看得到旧名"。
      const tags = [...new Set((rows || []).map(r => displayTag(r.tag)).filter(Boolean))];
      res.json({ ok: true, tags });
    } catch (e) { res.status(500).json({ error: e.message }); }
  });

  // ── 批量动作：暂停 / 重新送审 / 删除 / 打标签 ──────────────────────────
  // 素材一多，"逐支点删除"不可能用；批量动作必须带确认与结果计数（成功/失败分开报）。
  app.post('/api/creative-lib/bulk', AUTH, async (req, res) => {
    const b = req.body || {};
    const ids = Array.isArray(b.ids) ? b.ids.map(Number).filter(x => x > 0) : [];
    const action = String(b.action || '').toLowerCase();
    if (!ids.length) return res.status(400).json({ error: 'ids 必填（至少 1 支素材）' });
    if (!['pause', 'resubmit', 'delete', 'tag'].includes(action)) {
      return res.status(400).json({ error: 'action 只能是 pause / resubmit / delete / tag' });
    }
    const adv = advOf(req);
    try {
      // 归属过滤：广告主只能动自己的素材
      const [mine] = await pool.query('SELECT id FROM creatives WHERE id IN (?) ' + (adv ? 'AND advertiser = ?' : ''),
        adv ? [ids, adv] : [ids]).catch(() => [[]]);
      const okIds = (mine || []).map(m => Number(m.id));
      if (!okIds.length) return res.status(403).json({ error: '没有可操作的素材（可能不属于当前广告主）' });

      let affected = 0;
      if (action === 'pause') {
        const [r] = await pool.query("UPDATE creatives SET creative_status='paused' WHERE id IN (?)", [okIds]);
        affected = r.affectedRows || 0;
      } else if (action === 'resubmit') {
        const [r] = await pool.query("UPDATE creatives SET creative_status='pending' WHERE id IN (?)", [okIds]);
        affected = r.affectedRows || 0;
      } else if (action === 'delete') {
        await pool.query('DELETE FROM campaign_creative WHERE creative_id IN (?)', [okIds]).catch(() => {});
        const [r] = await pool.query('DELETE FROM creatives WHERE id IN (?)', [okIds]);
        affected = r.affectedRows || 0;
      } else {
        const tag = displayTag(b.tag);
        const [r] = await pool.query('UPDATE creatives SET tag = ? WHERE id IN (?)', [tag, okIds]);
        affected = r.affectedRows || 0;
      }
      await security.logAudit(req, 'creative:bulk', action, 'ids=' + okIds.join(',') + (b.tag ? (' tag=' + b.tag) : '')).catch(() => {});
      res.json({ ok: true, action, requested: ids.length, affected, skipped: ids.length - okIds.length });
    } catch (e) { res.status(500).json({ error: e.message }); }
  });
  // ── 2026-11-01 批F 并入：素材自动轮换分配快照（admin/advertiser，广告主只看自己计划）──

// 素材自动轮换分配快照：各创意的目标占比 vs 实际占比 + 公平权重，验证"预算/曝光自动均摊"生效
app.get('/api/creative/allocation/:campaignId', security.requireAuth('admin', 'advertiser'), async (req, res) => {
  const cid = Number(req.params.campaignId) || 0;
  const acc = req.account || {};
  try {
    if (acc.t === 'advertiser') {
      const [[c]] = await pool.query('SELECT advertiser FROM adv_campaign WHERE id=?', [cid]).catch(() => [[]]);
      if (!c || c.advertiser !== acc.s) return res.status(403).json({ error: 'forbidden' });
    }
    const list = await creativeAb.variants(cid);
    res.json({ campaign_id: cid, variants: list.length, allocation: creativeAb.allocationOf(list) });
  } catch (e) { res.status(500).json({ error: e.message }); }
});


};
