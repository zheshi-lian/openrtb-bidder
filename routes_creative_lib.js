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
 */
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
  const AI_NATIVE_FORMATS = new Set(creativeFit.AI_NATIVE_FORMATS || []);

  /**
   * @param cr  素材行
   * @param fmt 投放位形态；不传时按素材自身 format 近似（素材库列表场景的合理近似）
   */
  // 统一补齐「参与方式」，避免逐分支漏写：
  //   full  = 投放素材本体（HTML / VAST / playable 等）
  //   fields= 只贡献结构化文案字段，由平台模板渲染（AI 原生位）
  //   none  = 完全不参与（该位会出平台占位，不归因到这条素材）
  function assetUsageOf(cr, fmt) {
    const r = _assetUsageInner(cr, fmt);
    if (!r.contributes) r.contributes = r.uses_asset ? 'full' : 'none';
    // 审核状态必须一起返回：投放侧只取 creative_status='approved' 的素材
    // （approvedCreativesOf / pickCreative），未过审的素材即使形态合格也不会被投放。
    // 不带这个字段，徽标会给"待审核"素材显示绿色「投放素材」——客户以为能投，实际不会。
    r.status = String((cr && cr.creative_status) || '');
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
      why: '会投放你的素材；前提是 type 与形态匹配（例：push 需 type=push，playable 需完整 HTML5 文档）。',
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
    try {
      const [rows] = await pool.query(
        'SELECT id, title, format, type, content, media_url, creative_status FROM creatives '
        + (adv ? 'WHERE advertiser = ? ' : '') + 'ORDER BY id DESC LIMIT 500', adv ? [adv] : []).catch(() => [[]]);
      const items = (rows || []).map(r => {
        const u = Object.assign({
          id: Number(r.id), title: r.title || '', format: String(r.format || '').toLowerCase(),
          type: String(r.type || '').toLowerCase(), status: r.creative_status || '',
        }, assetUsageOf(r));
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
        },
        note: 'status≠approved 的素材当前不会被投放（先过审）；contributes=fields 表示 AI 原生位只取文案字段、但曝光照常归因到该素材。',
      });
    } catch (e) { res.status(500).json({ error: e.message }); }
  });

  // ── 已用标签（供素材库筛选下拉）───────────────────────────────────────
  app.get('/api/creative-lib/tags', AUTH, async (req, res) => {
    const adv = advOf(req);
    try {
      const [rows] = await pool.query(
        "SELECT DISTINCT tag FROM creatives WHERE tag <> '' " + (adv ? 'AND advertiser = ? ' : '') + 'ORDER BY tag LIMIT 100',
        adv ? [adv] : []).catch(() => [[]]);
      res.json({ ok: true, tags: (rows || []).map(r => r.tag).filter(Boolean) });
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
        const tag = String(b.tag || '').trim().slice(0, 64);
        const [r] = await pool.query('UPDATE creatives SET tag = ? WHERE id IN (?)', [tag, okIds]);
        affected = r.affectedRows || 0;
      }
      await security.logAudit(req, 'creative:bulk', action, 'ids=' + okIds.join(',') + (b.tag ? (' tag=' + b.tag) : '')).catch(() => {});
      res.json({ ok: true, action, requested: ids.length, affected, skipped: ids.length - okIds.length });
    } catch (e) { res.status(500).json({ error: e.message }); }
  });
};
