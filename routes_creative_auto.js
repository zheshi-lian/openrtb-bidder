/**
 * 创意自动化路由（AI Creative Studio）
 * ---------------------------------------------------------------
 * 为什么外置：server.js 已 755KB，往里塞路由曾造成一次"路由处理器未闭合 →
 * 后续顶层代码（含 express.static 与 app.listen）被吞进 handler 体内"的
 * 事故（2026-10-18 走查发现）。这里把 /api/creative-auto/* 与 A/B 闭环
 * 全部收敛到一个文件，server.js 只保留一行挂载。
 *
 * 挂载方式（server.js）：
 *   require('./routes_creative_auto')({ app, pool, security, creativeAuto, creativeAb, path, fs, crypto });
 *
 * 权限口径：
 *   - 生成/解析/可玩/DCO/i18n/分析/暂停：admin + advertiser（广告主自助）
 *   - 生成模型配置（含 api_key）：仅 admin（平台级密钥，不给租户）
 */
module.exports = function register(ctx) {
  const { app, pool, security, creativeAuto, creativeAb, path, fs, crypto } = ctx || {};
  if (!app || !pool || !security) throw new Error('[routes_creative_auto] missing ctx: app/pool/security');
  const llm = require('./llm');
  const aiGrowth = require('./ai_growth');   // 多语言字典兜底 + 垂类文案能力（避免 i18n 无 translator 时直接空返回）
  const launchpad = require('./launchpad');   // 复用其 analyzeApp → store_intel 合规抓店，做 URL→产品信息提取
  // 创意生成记账与配额（防"碎钞机"）：平台持密钥、承担成本；文生视频为累计总量额度，超额 402。
  const quota = require('./creative_quota')(pool);
  quota.initTables().catch(function () {});

  // A/B 审计表（2026-11-19）：auto-pause / regen-winners 两处写入此前只在注释里说
  // "审计表未建不影响主流程"——实际上表从未被创建，两条写入恒失败被 catch 吞掉，
  // 暂停了哪些素材、用什么规则生成的下一代，全部无据可查。建表下沉到挂载期（与 image_blocklist 同款）。
  let _abAuditReady = false;
  async function ensureAbAuditTable() {
    if (_abAuditReady) return;
    await pool.query(`CREATE TABLE IF NOT EXISTS creative_ab_audit (
      id BIGINT AUTO_INCREMENT PRIMARY KEY,
      campaign_id INT DEFAULT 0,
      action VARCHAR(32) DEFAULT '',
      ratio DECIMAL(6,4) DEFAULT 0,
      paused_ids TEXT,
      reason VARCHAR(255) DEFAULT '',
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      INDEX idx_campaign (campaign_id, created_at))`).catch(function (e) {
        console.error('[creative_auto] creative_ab_audit 建表失败:', e.message);
      });
    _abAuditReady = true;
  }
  ensureAbAuditTable();

  // ffmpeg 可用性（静图转视频导出 mp4 的唯一硬依赖）。只探测一次并缓存：
  // 启动时 3s 超时，探不到就当没有，绝不让创意页因为外部二进制缺失而卡住。
  let _ffmpegReady = null;
  function ffmpegReady() {
    if (_ffmpegReady !== null) return _ffmpegReady;
    try {
      const r = require('child_process').spawnSync('ffmpeg', ['-version'], { timeout: 3000, windowsHide: true });
      _ffmpegReady = !!(r && r.status === 0);
    } catch (e) { _ffmpegReady = false; }
    return _ffmpegReady;
  }

  // i18n 机器翻译：优先走平台 LLM（llm.js）；不可用时返回 null，由路由层回落常用 CTA 字典。
  // 注意：广告文案要短、要保留语气，所以 system 明确"只回译文"。
  async function llmTranslate(text, from, to) {
    const src = String(text == null ? '' : text).trim();
    if (!src) return '';
    try {
      const out = await llm.chat(
        'You are an advertising localization engine. Translate the user text from ' + from + ' to ' + to +
        '. Keep it concise, natural and ad-appropriate. Return ONLY the translated text, no quotes, no explanations.',
        src, false, { maxTokens: 200, temperature: 0.2, timeoutMs: 8000 }
      );
      if (!out) return null;
      return String(out).trim().replace(/^["'“”]|["'“”]$/g, '').slice(0, 400);
    } catch (e) { return null; }
  }

  // 广告主上下文：仅对广告主做配额校验与记账（管理员/媒体不占租户额度）
  function advCtx(req) {
    const acc = (req && req.account) || {};
    const isAdv = String(acc.t || acc.type || '') === 'advertiser';
    return { isAdv: isAdv, adv: isAdv ? String(acc.s || '') : '' };
  }

  // URL → 产品信息自动提取（模块 A「根据 URL 或产品描述」的 URL 分支）。
  // 复用 launchpad.analyzeApp（内部走 store_intel 的 iTunes/Play 合规取数）。
  // 纪律：抓不到就回落手填的 product_desc，绝不因为抓取失败让整个生成 500；来源标 via 便于前端提示。
  async function productFromUrl(url, fallback) {
    const u = String(url || '').trim();
    const fb = String(fallback || '').trim();
    if (!u) return { desc: fb, category: '', via: 'manual' };
    try {
      const a = await launchpad.analyzeApp({ appUrl: u });
      if (a && a.found) {
        const bits = [a.app_name, a.raw_category ? ('类别：' + a.raw_category) : '', a.developer ? ('开发者：' + a.developer) : ''].filter(Boolean);
        return { desc: bits.join('；'), category: a.category || '', app_name: a.app_name || '', via: 'store:' + ((a.parsed && a.parsed.store) || 'url'), store_url: a.store_url || u };
      }
      return { desc: fb || u.replace(/^https?:\/\//, '').slice(0, 80), category: '', via: 'url_fallback', note: (a && a.error) || '商店未命中' };
    } catch (e) {
      return { desc: fb, category: '', via: 'error', note: e.message };
    }
  }

// ===== 创意自动化：可玩广告 / 视频 / DCO / 本地化 =====
// 创意自动化 = 广告主投放链路的一环（对标 AppLovin 创意自动化）：管理员或广告主本人可调用。
// 原先整段挂在 ADMIN_PREFIXES 下，广告主点任何按钮都 401 → 需求侧漏斗断点。

app.post('/api/creative-auto/generate', async (req, res) => {
  try { res.json(await creativeAuto.generate(req.body || {})); }
  catch (e) { res.status(500).json({ error: e.message }); }
});
app.post('/api/creative-auto/playable', (req, res) => {
  const b = req.body || {};
  try { res.json({ html: creativeAuto.playable.render(b), bytes: creativeAuto.playable.estimateBytes(b) }); }
  catch (e) { res.status(500).json({ error: e.message }); }
});
app.post('/api/creative-auto/video', (req, res) => {
  const b = req.body || {};
  try {
    const sb = creativeAuto.videogen.storyboard(b.images || [], b);
    res.json({ storyboard: sb, html: creativeAuto.videogen.htmlFallback(sb, b.cta), ffmpeg: creativeAuto.videogen.ffmpegCommand(sb, b.out || 'out.mp4') });
  } catch (e) { res.status(500).json({ error: e.message }); }
});
app.post('/api/creative-auto/dco', async (req, res) => {
  const b = req.body || {};
  try {
    const tpl = b.template || creativeAuto.dco.DEFAULT_TEMPLATE;
    const pick = await creativeAuto.dco.pick(tpl, b.item || {}, b.ctx || {}, b.stats || []);
    res.json(pick || { none: true });
  } catch (e) { res.status(500).json({ error: e.message }); }
});
app.post('/api/creative-auto/i18n', async (req, res) => {
  const b = req.body || {};
  try {
    if (b.action === 'translate') {
      const locales = Array.isArray(b.locales) ? b.locales.map(String) : [];
      const copy = b.copy || {};
      const from = String(b.from || 'zh-CN');
      if (!locales.length) return res.status(400).json({ ok: false, reason: 'NO_LOCALES', error: '请选择目标语言' });
      if (!Object.keys(copy).length) return res.status(400).json({ ok: false, reason: 'NO_COPY', error: '没有可翻译的文案' });
      const translated = {};
      let engine = 'dictionary';
      for (const loc of locales) {
        translated[loc] = {};
        if (loc === from) { Object.assign(translated[loc], copy); continue; }
        for (const k of Object.keys(copy)) {
          const t = await llmTranslate(copy[k], from, loc);
          if (t) { translated[loc][k] = t; engine = 'llm'; }
        }
        // 字典兜底：LLM 不可用 / 个别字段失败时，已知 CTA 仍能被本地化，绝不留空
        const dict = (aiGrowth.localizeCopy(copy, [loc]) || {})[loc] || {};
        for (const k of Object.keys(copy)) {
          if (!translated[loc][k]) translated[loc][k] = dict[k] != null ? dict[k] : String(copy[k] == null ? '' : copy[k]);
        }
      }
      return res.json({ ok: true, translated, engine, from });
    }
    await creativeAuto.i18n.setText(b.scope || {}, b.locale, b.field, b.text, b.source || 'human');
    res.json({ ok: true });
  } catch (e) { res.status(500).json({ error: e.message }); }
});
// P2：LLM Creative Agent 是【可选增强】。capabilities 返回 llm_ready（只给布尔值，不泄露 key），
// 前端据此提示"未配置 LLM"，避免用户点了才发现 401/失败。确定性能力（版式派生/可玩/DCO/i18n）无需 LLM。
app.get('/api/creative-auto/capabilities', async (_, res) => {
  const snap = creativeAuto.snapshot();
  let imageReady = false, videoReady = false, textReady = false;
  try {
    const cfg = await creativeAuto.getGenConfig();
    videoReady = !!(cfg && cfg.hasKey);                                            // 文生视频（wan3.0）
    imageReady = !!(cfg && cfg.image && cfg.image.configured && cfg.image.hasKey);  // 文生图（独立配置）
  } catch (e) {}
  try { textReady = !!(llm.status && llm.status().enabled); } catch (e) {}          // 文案/A·B/多语言（llm.js；未配则回落模板，不算阻塞）
  res.json(Object.assign({}, snap, {
    llm_ready: textReady, text_ready: textReady, image_ready: imageReady, video_ready: videoReady,
    ffmpeg_ready: ffmpegReady(),
    deterministic: ['playable', 'videogen', 'dco', 'i18n', 'format_convert', 'poster'],
    degrade_hints: {
      image: imageReady ? '' : '未配置文生图模型：可用「模板海报」生成确定性 SVG 主图，仍可入库投放。',
      video: ffmpegReady() ? '' : '未检测到 ffmpeg：静图转视频可导出 HTML5 预览并直接入库，暂不能导出 mp4。',
      i18n: textReady ? '' : '未配置 LLM：多语言使用常用 CTA 字典兜底，建议人工复核。',
    },
    config_hint: '模型由平台在「运营控制台 → 平台 AI 能力」统一配置；广告主无需配置密钥。'
  }));
});

// ===== 真实生成式模型接入：配置 / 文生图 / 图生视频（落在 /api/creative-auto 管理员前缀下）=====
// 生成模型配置是【平台级】配置（含 api_key、模型端点等密钥），只允许管理员读写。
// 【安全修复】此前整段只受 requireAuth('admin','advertiser') 保护 → 任一广告主租户都能读写
// 平台全局生成配置、拿到 api_key。这里再加一层 admin 收口（生成能力本身仍对广告主开放）。
// 生成模型配置为【平台级】基础设施配置（含 api_key、模型端点等）。
// GET：管理员看全量；广告主只看「是否已配置」的脱敏状态（不再裸 401，前端能给出准确提示）。
// POST：仅管理员可写。
app.get('/api/creative-auto/gen-config', security.requireAuth('admin', 'advertiser'), async (req, res) => {
  try {
    const cfg = await creativeAuto.getGenConfig();
    if (req.account && req.account.t === 'advertiser') {
      return res.json({
        ok: true, admin_only: true,
        provider: cfg.provider || '', model: cfg.model || '', image_model: cfg.image_model || '',
        hasKey: !!cfg.hasKey, image_has_key: !!cfg.image_has_key,
      });
    }
    res.json(cfg);
  } catch (e) { res.status(500).json({ error: e.message }); }
});
app.post('/api/creative-auto/gen-config', security.requireAuth('admin'), async (req, res) => {
  try { res.json(await creativeAuto.setGenConfig(req.body || {})); } catch (e) { res.status(500).json({ error: e.message }); }
});
app.post('/api/creative-auto/generate-image', async (req, res) => {
  try {
    const ctxA = advCtx(req);
    if (ctxA.isAdv && ctxA.adv) {
      const chk = await quota.checkQuota(ctxA.adv, 'image', 1);
      if (!chk.allowed) return res.status(402).json({ ok: false, code: chk.reason, reason: chk.reason, error: chk.message, quota: chk });
    }
    const r = await creativeAuto.generateImage(req.body.prompt || '', req.body || {});
    if (!r.ok) return res.status(400).json(r);
    if (ctxA.isAdv && ctxA.adv) await quota.recordUsage(ctxA.adv, 'image', 1, 'platform').catch(function () {});
    res.json(r);
  } catch (e) { res.status(500).json({ error: e.message }); }
});
// 文生视频（阿里云 wan3.0-video，经 aimohub.com 代理；请求/响应参数对齐官方文档）：
//   body {prompt, resolution, ratio, duration, wait}
//   wait=false → 只提交，返回 task_id/task_status（官方文档任务制），前端再轮询 video-task
//   wait=true（默认）→ 服务端轮询到 SUCCEEDED，视频落本地 /uploads 返回可播链接
app.post('/api/creative-auto/generate-video', async (req, res) => {
  const b = req.body || {};
  try {
    const ctxA = advCtx(req);
    if (ctxA.isAdv && ctxA.adv) {
      const chk = await quota.checkQuota(ctxA.adv, 'video', 1);
      if (!chk.allowed) return res.status(402).json({ ok: false, code: chk.reason, reason: chk.reason, error: chk.message, quota: chk });
    }
    const r = await creativeAuto.generateVideo({
      prompt: b.prompt || '', images: b.images || [],
      resolution: b.resolution, ratio: b.ratio, duration: b.duration,
      wait: b.wait !== false, poll_interval_ms: b.poll_interval_ms, timeout_ms: b.timeout_ms,
    });
    // 配置类失败（未配 base_url / 未填 ApiKey / 未填 prompt）回 400 + 明确 reason，前端直接可读
    if (!r.ok && ['NO_GEN_CONFIG', 'NO_API_KEY', 'NO_PROMPT'].includes(r.reason)) return res.status(400).json(r);
    if (r.ok && ctxA.isAdv && ctxA.adv) await quota.recordUsage(ctxA.adv, 'video', 1, 'platform').catch(function () {});
    res.json(r);
  } catch (e) { res.status(500).json({ error: e.message }); }
});
// 任务查询（官方文档 GET {base}/tasks/{task_id}）：出片状态 / video_url / usage
app.get('/api/creative-auto/video-task/:task_id', async (req, res) => {
  try {
    const r = await creativeAuto.getVideoTask(req.params.task_id);
    if (!r.ok && r.reason === 'NO_GEN_CONFIG') return res.status(400).json(r);
    res.json(r);
  } catch (e) { res.status(500).json({ error: e.message }); }
});
// 真实素材文件上传（base64 → public/uploads → 可入库下发）
// 内容寻址：文件名 = md5(内容)，同一份文件重复上传落同一 URL → 前端据此判"已在素材库"，天然去重。
app.post('/api/creatives/upload', security.requireAuth('admin', 'advertiser'), async (req, res) => {
  try {
    let { data, name, mime } = req.body || {};
    if (data && typeof data === 'string' && data.startsWith('data:')) data = data.split(',')[1] || '';
    if (!data) return res.status(400).json({ error: 'data(base64) required' });
    const dir = path.join(__dirname, 'public', 'uploads');
    fs.mkdirSync(dir, { recursive: true });
    const ext = (mime && mime.split('/')[1]) || (name && name.split('.').pop()) || 'bin';
    const buf = Buffer.from(data, 'base64');
    if (buf.length > 20 * 1024 * 1024) return res.status(413).json({ error: '文件超过 20MB 上限' });
    const hash = crypto.createHash('md5').update(buf).digest('hex');
    const fname = 'upl_' + hash.slice(0, 20) + '.' + String(ext).replace(/[^a-z0-9]/gi, '');
    const abs = path.join(dir, fname);
    const existed = fs.existsSync(abs);
    if (!existed) fs.writeFileSync(abs, buf);
    res.json({ ok: true, url: '/uploads/' + fname, filename: fname, hash: hash, size: buf.length, existed: existed });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

  // ===== gen-ab：LLM 批量生成 A/B 素材变体（未配置 Key / 熔断时回落启发式模板）=====
app.post('/api/creative-auto/gen-ab', async (req, res) => {
  const b = req.body || {};
  const enr = await productFromUrl(b.url, b.product_desc || b.product || b.title);
  const productDesc = String(b.product_desc || b.product || b.title || '').trim() || enr.desc;
// 验收：日报 + 有效事件 + 整改闭环，不达标就明确提示回退成 AI NVR 功能
  const formats = Array.isArray(b.formats) ? b.formats : String(b.formats || 'banner,native').split(',').map(s=>s.trim()).filter(Boolean);
  const abCount = Math.min(10, Math.max(1, Number(b.ab_count || b.n || 3)));
  const campaignId = Number(b.campaign_id) || 0;
  if (!productDesc) return res.status(400).json({ error: 'product_desc 或 url 至少填一个' });
  const ctxA = advCtx(req);
  if (ctxA.isAdv && ctxA.adv) {
    const chk = await quota.checkQuota(ctxA.adv, 'text', abCount);
    if (!chk.allowed) return res.status(402).json({ ok: false, code: chk.reason, error: chk.message, quota: chk });
  }
  try {
    // 调用 LLM 生成多组文案变体（未配置 Key 或熔断时自动回落启发式模板）
    const ideas = await llm.generateAbVariants(productDesc, formats, abCount, {
      app_category: b.app_category || enr.category, goal: b.goal, keywords: b.keywords
    });
    // 批量创建素材
    const creatives = [];
    for (let i = 0; i < ideas.length; i++) {
      const idea = ideas[i];
      const format = formats[i % formats.length];
      const grp = Math.floor(i / formats.length) + 1;
      creatives.push({
        campaign_id: campaignId,
        advertiser: String(b.advertiser || 'AI Auto'),
        format,
        type: format === 'video_outstream' || format === 'rewarded' ? 'vast' : 'image',
        title: '[AB-G' + grp + '] ' + (idea.title || 'AI Generated Creative'),
        content: (idea.subtitle || '') + ' | CTA: ' + (idea.cta || ''),
        media_url: '',
        landing_url: idea.landing_url || b.landing_url || '',
        width: format === 'banner' ? 300 : 320,
        height: format === 'banner' ? 250 : 50,
        creative_status: 'pending'
      });
    }
    let inserted = [];
    if (creatives.length) {
      const ph = creatives.map(() => '(?,?,?,?,?,?,?,?,?,?,?)').join(',');
      const vals = creatives.flatMap(c => [
        c.campaign_id, c.advertiser, c.format, c.type, c.title, c.content,
        c.media_url, c.landing_url, c.width, c.height, c.creative_status
      ]);
      // 用 INSERT 结果自带的 insertId（mysql2 对多行插入返回首行自增 id，后续行依次 +1）；
      // 原先用 SELECT LAST_INSERT_ID() 有两个坑：列名是表达式未别名 → 解构出 undefined；
      // 且连接池可能换一条连接去查 → LAST_INSERT_ID() 取到 0，导致返回给前端的素材 id 全错。
      const [ins] = await pool.query('INSERT INTO creatives (campaign_id,advertiser,format,type,title,content,media_url,landing_url,width,height,creative_status) VALUES ' + ph, vals);
      const insertId = Number(ins && ins.insertId) || 0;
      inserted = [];
      for (let j = 0; j < creatives.length; j++) {
        inserted.push({ id: insertId + j, ...creatives[j] });
      }
    }
    if (ctxA.isAdv && ctxA.adv && inserted.length) await quota.recordUsage(ctxA.adv, 'text', inserted.length, 'platform').catch(function () {});
    res.json({
      ok: true,
      creatives: inserted,
      groups: Math.ceil(inserted.length / formats.length),
      product_source: enr.via, product_resolved: productDesc,
    });
  } catch (err) {
    console.error('[/api/creative-auto/gen-ab] Error:', err);
    res.status(500).json({ error: 'Internal server error' });
  }
});



// ===== AI 能力与用量（广告主三级控制台）：记账查询 + 管理员调额 =====
// 广告主：只能看自己的用量与额度（模型由平台提供，不暴露任何密钥）。
app.get('/api/advertiser/ai-usage', security.requireAuth('advertiser'), async (req, res) => {
  try {
    const adv = (req.account && req.account.s) || '';
    if (!adv) return res.status(400).json({ error: 'no scope' });
    res.json(await quota.getSummary(adv));
  } catch (e) { res.status(500).json({ error: e.message }); }
});
// 管理员：按广告主查用量（平台侧控成本、对账）
app.get('/api/admin/ai-usage', security.requireAuth('admin'), async (req, res) => {
  try {
    const adv = String(req.query.advertiser || '');
    if (!adv) return res.status(400).json({ error: 'advertiser required' });
    res.json(await quota.getSummary(adv));
  } catch (e) { res.status(500).json({ error: e.message }); }
});
// 管理员：调整某广告主额度（video=累计总量；image/text=按月）
app.put('/api/admin/ai-quota', security.requireAuth('admin'), async (req, res) => {
  try {
    const adv = String((req.body && req.body.advertiser) || '');
    if (!adv) return res.status(400).json({ error: 'advertiser required' });
    const v = await quota.setQuota(adv, req.body || {});
    res.json({ ok: true, advertiser: adv, quota: v });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// ===== 额度申请 → 管理员下发（超额后的唯一出口，留痕可审计）=====
// 广告主提交申请（kind=video/text；文生图不限制，无需申请）
app.post('/api/advertiser/ai-quota-request', security.requireAuth('advertiser'), async (req, res) => {
  try {
    const adv = (req.account && req.account.s) || '';
    if (!adv) return res.status(400).json({ error: 'no scope' });
    const b = req.body || {};
    const r = await quota.createRequest(adv, b.kind || 'video', b.count || 10, b.reason || '');
    res.json(r);
  } catch (e) { res.status(500).json({ error: e.message }); }
});
app.get('/api/advertiser/ai-quota-request', security.requireAuth('advertiser'), async (req, res) => {
  try {
    const adv = (req.account && req.account.s) || '';
    if (!adv) return res.status(400).json({ error: 'no scope' });
    res.json(await quota.listRequests({ advertiser: adv }));
  } catch (e) { res.status(500).json({ error: e.message }); }
});
// 管理员：待办列表（默认全部，?status=pending 只看待处理）
app.get('/api/admin/ai-quota-requests', security.requireAuth('admin'), async (req, res) => {
  try {
    res.json(await quota.listRequests({ status: String(req.query.status || '') || null }));
  } catch (e) { res.status(500).json({ error: e.message }); }
});
// 管理员：通过并下发（count 缺省=按申请量；video 叠加到累计总量，text 叠加到本月）
app.post('/api/admin/ai-quota-request/approve', security.requireAuth('admin'), async (req, res) => {
  try {
    const id = Number((req.body && req.body.id) || 0);
    if (!id) return res.status(400).json({ error: 'id required' });
    const r = await quota.approveRequest(id, (req.account && req.account.u) || 'admin', (req.body && req.body.count) || 0, (req.body && req.body.note) || '');
    if (!r.ok) return res.status(400).json(r);
    // 留痕在 creative_quota_request 行内（handled_by / granted_count / handled_at），不另建审计表
    res.json(r);
  } catch (e) { res.status(500).json({ error: e.message }); }
});
app.post('/api/admin/ai-quota-request/reject', security.requireAuth('admin'), async (req, res) => {
  try {
    const id = Number((req.body && req.body.id) || 0);
    if (!id) return res.status(400).json({ error: 'id required' });
    const r = await quota.rejectRequest(id, (req.account && req.account.u) || 'admin', (req.body && req.body.note) || '');
    if (!r.ok) return res.status(400).json(r);
    res.json(r);
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// ===== A/B 实验闭环：聚合分析 → 判定胜出组 → 一键暂停低效素材 =====
// 与素材库「③ 效果优选闭环」面板、前端 autoPauseTail（每小时巡检）配套。
// 口径纪律：样本不足不下结论——impressions < MIN_IMPR 的组只给 INSUFFICIENT，不当 WINNER/UNDERPERFORMING。
app.get('/api/creative-auto/analyze-ab', security.requireAuth('admin', 'advertiser'), async (req, res) => {
  const MIN_IMPR = Number(req.query.min_impr || 200);     // 判定所需最小曝光
  const cid = Number(req.query.campaign_id || 0);
  const sortBy = String(req.query.sort_by || 'ecpm');     // ecpm | ctr | cvr
  try {
    const where = ["c.title LIKE '[AB-G%'", "c.creative_status IN ('approved','pending','paused')"];
    const args = [];
    if (cid) { where.push('c.campaign_id = ?'); args.push(cid); }
    const [rows] = await pool.query(
      "SELECT c.id, c.campaign_id, c.title, c.format, c.creative_status, " +
      "COALESCE(c.impressions,0) impressions, COALESCE(c.clicks,0) clicks, " +
      "COALESCE(c.conversions,0) conversions, COALESCE(c.spend_micros,0) spend_micros, " +
      "CASE " +
      "WHEN c.title LIKE '[AB-G1]%' THEN 'AB-G1' WHEN c.title LIKE '[AB-G2]%' THEN 'AB-G2' " +
      "WHEN c.title LIKE '[AB-G3]%' THEN 'AB-G3' WHEN c.title LIKE '[AB-G4]%' THEN 'AB-G4' " +
      "WHEN c.title LIKE '[AB-G5]%' THEN 'AB-G5' ELSE 'OTHER' END AS ab_group " +
      "FROM creatives c WHERE " + where.join(' AND ') + " ORDER BY c.id", args);
    if (!rows.length) return res.json({ ok: true, analysis: [], bestGroup: null, message: 'No A/B experiment data found' });

    const g = {};
    for (const c of rows) {
      const k = c.ab_group || 'OTHER';
      g[k] = g[k] || { group: k, creatives: [], impressions: 0, clicks: 0, conversions: 0, spend_micros: 0 };
      g[k].creatives.push({ id: c.id, title: c.title, format: c.format, status: c.creative_status });
      g[k].impressions += Number(c.impressions) || 0;
      g[k].clicks += Number(c.clicks) || 0;
      g[k].conversions += Number(c.conversions) || 0;
      g[k].spend_micros += Number(c.spend_micros) || 0;
    }
    const analysis = Object.values(g).map(x => {
      const ctr = x.impressions > 0 ? x.clicks / x.impressions : 0;
      const cvr = x.clicks > 0 ? x.conversions / x.clicks : 0;
      // eCPM(元) = spend_micros / 1e6 / impressions * 1000
      const ecpm = x.impressions > 0 ? (x.spend_micros / 1e6) / x.impressions * 1000 : 0;
      return Object.assign({}, x, {
        ctr: +(ctr * 100).toFixed(3), cvr: +(cvr * 100).toFixed(3), ecpm: +ecpm.toFixed(3),
        spend_cny: +(x.spend_micros / 1e6).toFixed(4),
        sufficient: x.impressions >= MIN_IMPR,
      });
    });

    // 只在样本足够的组里判胜出，避免"2 次曝光的组被判 WINNER"
    const eligible = analysis.filter(x => x.sufficient);
    let best = null;
    if (eligible.length) {
      best = eligible.reduce((a, b) => (Number(b[sortBy]) > Number(a[sortBy]) ? b : a), eligible[0]);
    }
    for (const x of analysis) {
      if (!x.sufficient) x.status = 'INSUFFICIENT';
      else if (!best) x.status = 'SINGLE';
      else x.status = x.group === best.group ? 'WINNER' : 'UNDERPERFORMING';
    }
    res.json({
      ok: true, analysis, sort_by: sortBy, min_impr: MIN_IMPR,
      bestGroup: best ? { group: best.group, ctr: best.ctr, cvr: best.cvr, ecpm: best.ecpm } : null,
      suggestion: best
        ? ('胜出组 ' + best.group + '（' + sortBy + ' 最优）；其余组可暂停，建议暂停比例 0.5')
        : '样本不足（每组需 ≥ ' + MIN_IMPR + ' 次曝光），暂时不做判定',
      message: 'Found ' + analysis.length + ' A/B groups' + (best ? ', winner: ' + best.group : ''),
    });
  } catch (err) {
    console.error('[/api/creative-auto/analyze-ab]', err && err.message);
    res.status(500).json({ error: 'Internal server error', message: err && err.message });
  }
});
app.post('/api/creative-auto/analyze-ab', security.requireAuth('admin', 'advertiser'), async (req, res) => {
  // 前端若用 POST 调用，转发到同一套逻辑（保持 GET 为唯一实现，避免两份口径）
  req.query = Object.assign({}, req.query, req.body || {});
  try { return res.redirect(307, '/api/creative-auto/analyze-ab?' + new URLSearchParams(req.query).toString()); }
  catch (e) { res.status(500).json({ error: e.message }); }
});

// 自动暂停：只暂停「样本足够 + 非胜出组」的素材，且写审计日志，暂停原因可回溯
app.post('/api/creative-auto/auto-pause', security.requireAuth('admin', 'advertiser'), async (req, res) => {
  const b = req.body || {};
  const cid = Number(b.campaign_id);
  if (!cid) return res.status(400).json({ error: 'campaign_id required' });
  const pauseRatio = Math.min(1, Math.max(0, Number(b.ratio || 0.5)));
  const dryRun = b.dry_run === 1 || b.dry_run === true;
  try {
    const [rows] = await pool.query(
      "SELECT c.id, c.title, COALESCE(c.impressions,0) impressions, COALESCE(c.clicks,0) clicks, " +
      "COALESCE(c.conversions,0) conversions, COALESCE(c.spend_micros,0) spend_micros, c.creative_status " +
      "FROM creatives c WHERE c.campaign_id = ? AND c.title LIKE '[AB-G%' AND c.creative_status IN ('approved','pending')",
      [cid]);
    if (!rows.length) return res.json({ ok: true, pausedCount: 0, candidates: [], message: '该计划下没有 A/B 素材' });

    const MIN_IMPR = Number(b.min_impr || 200);
    const scored = rows.map(c => {
      const impr = Number(c.impressions) || 0;
      const ctr = impr > 0 ? (Number(c.clicks) || 0) / impr : 0;
      const ecpm = impr > 0 ? (Number(c.spend_micros) / 1e6) / impr * 1000 : 0;
      return Object.assign({}, c, { ctr: +(ctr * 100).toFixed(3), ecpm: +ecpm.toFixed(3), sufficient: impr >= MIN_IMPR });
    });
    const eligible = scored.filter(c => c.sufficient);
    if (eligible.length < 2) {
      return res.json({ ok: true, pausedCount: 0, candidates: scored, message: '样本不足（≥2 组且每组 ≥' + MIN_IMPR + ' 曝光），不做自动暂停' });
    }
    eligible.sort((a, b2) => b2.ecpm - a.ecpm);           // eCPM 高的留着
    const keep = Math.max(1, Math.ceil(eligible.length * (1 - pauseRatio)));
    const toPause = eligible.slice(keep);
    let paused = 0;
    if (!dryRun) {
      for (const c of toPause) {
        await pool.query("UPDATE creatives SET creative_status='paused' WHERE id=?", [c.id]);
        paused++;
      }
      await ensureAbAuditTable();
      try {
        await pool.query(
          "INSERT INTO creative_ab_audit (campaign_id, action, ratio, paused_ids, reason, created_at) VALUES (?,?,?,?,?,NOW())",
          [cid, 'AUTO_PAUSE', pauseRatio, JSON.stringify(toPause.map(c => c.id)), 'A/B 尾部素材自动暂停（eCPM 排序）']);
      } catch (e) { console.error('[creative_auto] A/B 暂停审计写入失败:', e.message); }
    }
    res.json({
      ok: true, dry_run: dryRun, pausedCount: dryRun ? 0 : paused,
      candidates: scored, to_pause: toPause.map(c => ({ id: c.id, title: c.title, ecpm: c.ecpm, ctr: c.ctr })),
      message: dryRun ? ('[预演] 将暂停 ' + toPause.length + ' 条') : ('Auto-paused ' + paused + ' underperforming creatives'),
    });
  } catch (err) {
    console.error('[/api/creative-auto/auto-pause]', err && err.message);
    res.status(500).json({ error: 'Internal server error', message: err && err.message });
  }
});


  // ===== 创意闭环升级（P1，2026-10-19）：胜出组 → 下一代素材再生成 =====
  // 口径：只有「样本足够（≥min_impr）且胜出优势 ≥ gate（默认 5%）」才再生成；
  //       新一代以胜出组为种子（标题+副标题），生成 [AB-G{n+1}] 组，pending 走人工审核。
  //       闭环从「暂停弱的」升级为「复制并进化强的」（对齐 AppLovin 的 creative iteration）。
  app.post('/api/creative-auto/regen-winners', security.requireAuth('admin', 'advertiser'), async (req, res) => {
    const b = req.body || {};
    const cid = Number(b.campaign_id);
    if (!cid) return res.status(400).json({ error: 'campaign_id required' });
    const MIN_IMPR = Number(b.min_impr || 200);
    const GATE = Math.min(1, Math.max(0, Number(b.gate == null ? 0.05 : b.gate)));
    const sortBy = String(b.sort_by || 'ecpm');
    const count = Math.min(10, Math.max(1, Number(b.count || 3)));
    const dryRun = b.dry_run === 1 || b.dry_run === true;
    try {
      if (req.account && req.account.t === 'advertiser') {
        const [[own]] = await pool.query('SELECT advertiser FROM adv_campaign WHERE id=?', [cid]).catch(() => [[null]]);
        if (own && own.advertiser && own.advertiser !== req.account.s) return res.status(403).json({ error: '越权：该计划不属于当前广告主' });
      }
      const [rows] = await pool.query(
        "SELECT c.id, c.title, c.content, c.format, c.creative_status, c.advertiser, COALESCE(c.impressions,0) impressions, " +
        "COALESCE(c.clicks,0) clicks, COALESCE(c.conversions,0) conversions, COALESCE(c.spend_micros,0) spend_micros " +
        "FROM creatives c WHERE c.campaign_id = ? AND c.title LIKE '[AB-G%' AND c.creative_status IN ('approved','pending','paused') ORDER BY c.id", [cid]);
      if (!rows.length) return res.json({ ok: true, regenerated: 0, message: '该计划下没有 A/B 素材（先跑 gen-ab 生成第一批）' });
      const g = {};
      for (const c of rows) {
        const m = /^\[AB-G(\d+)\]/.exec(c.title || '');
        const k = m ? ('AB-G' + m[1]) : 'OTHER';
        g[k] = g[k] || { group: k, impressions: 0, clicks: 0, conversions: 0, spend_micros: 0, formats: new Set(), seed: null };
        const x = g[k];
        x.impressions += Number(c.impressions) || 0;
        x.clicks += Number(c.clicks) || 0;
        x.conversions += Number(c.conversions) || 0;
        x.spend_micros += Number(c.spend_micros) || 0;
        x.formats.add(c.format || 'banner');
        if (!x.seed) x.seed = { id: c.id, title: String(c.title || '').replace(/^\[AB-G\d+\]\s*/, ''), content: String(c.content || ''), advertiser: c.advertiser || '' };
      }
      const groups = Object.values(g).map(x => {
        const ctr = x.impressions > 0 ? x.clicks / x.impressions : 0;
        const ecpm = x.impressions > 0 ? (x.spend_micros / 1e6) / x.impressions * 1000 : 0;
        const cvr = x.clicks > 0 ? x.conversions / x.clicks : 0;
        return { group: x.group, ecpm: +ecpm.toFixed(4), ctr: +(ctr * 100).toFixed(3), cvr: +(cvr * 100).toFixed(3),
          impressions: x.impressions, sufficient: x.impressions >= MIN_IMPR, formats: [...x.formats], seed: x.seed };
      });
      const eligible = groups.filter(x => x.sufficient).sort((a, b2) => Number(b2[sortBy]) - Number(a[sortBy]));
      if (!eligible.length) return res.status(400).json({ error: 'NO_WINNER_YET', note: '各组曝光均不足 ' + MIN_IMPR + '，先继续积累样本再做再生成' });
      const winner = eligible[0];
      const runnerUp = eligible[1] || null;
      if (runnerUp && Number(runnerUp[sortBy]) > 0 && (Number(winner[sortBy]) / Number(runnerUp[sortBy]) - 1) < GATE) {
        return res.json({ ok: true, regenerated: 0,
          winner: { group: winner.group, [sortBy]: winner[sortBy] }, runner_up: { group: runnerUp.group, [sortBy]: runnerUp[sortBy] },
          message: '胜出优势 < ' + (GATE * 100) + '%，样本还不够硬，暂不再生成（先继续积累或 auto-pause 裁尾）' });
      }
      let maxG = 0;
      for (const k of Object.keys(g)) { const m = /^AB-G(\d+)$/.exec(k); if (m) maxG = Math.max(maxG, Number(m[1])); }
      const nextG = maxG + 1;
      const seedDesc = [winner.seed.title, winner.seed.content].filter(Boolean).join(' ').slice(0, 300) || ('campaign ' + cid);
      if (dryRun) return res.json({ ok: true, dry_run: true, winner: { group: winner.group, [sortBy]: winner[sortBy] },
        next_group: 'AB-G' + nextG, seed: seedDesc, would_generate: count });
      const formats = winner.formats.length ? winner.formats : ['banner'];
      const ideas = await llm.generateAbVariants(seedDesc, formats, count, { goal: b.goal, source: 'regen-winners' });
      const advertiser = winner.seed.advertiser || '';
      const creatives = [];
      for (let i = 0; i < ideas.length; i++) {
        const idea = ideas[i] || {};
        const format = formats[i % formats.length];
        creatives.push({
          campaign_id: cid, advertiser, format,
          type: format === 'video_outstream' || format === 'rewarded' ? 'vast' : 'image',
          title: '[AB-G' + nextG + '] ' + String(idea.title || (seedDesc.slice(0, 24) + ' · 变体' + (i + 1))).slice(0, 180),
          content: (idea.subtitle || '') + ' | CTA: ' + (idea.cta || ''), media_url: '',
          landing_url: idea.landing_url || '', width: format === 'banner' ? 300 : 320, height: format === 'banner' ? 250 : 50,
          creative_status: 'pending',
        });
      }
      let inserted = [];
      if (creatives.length) {
        const ph = creatives.map(() => '(?,?,?,?,?,?,?,?,?,?,?)').join(',');
        const vals = creatives.flatMap(c => [c.campaign_id, c.advertiser, c.format, c.type, c.title, c.content, c.media_url, c.landing_url, c.width, c.height, c.creative_status]);
        const [ins] = await pool.query('INSERT INTO creatives (campaign_id,advertiser,format,type,title,content,media_url,landing_url,width,height,creative_status) VALUES ' + ph, vals);
        const insertId = Number(ins && ins.insertId) || 0;
        inserted = creatives.map((c, j) => ({ id: insertId + j, title: c.title, format: c.format }));
      }
      await ensureAbAuditTable();
      try {
        await pool.query("INSERT INTO creative_ab_audit (campaign_id, action, ratio, paused_ids, reason, created_at) VALUES (?,?,?,?,?,NOW())",
          [cid, 'REGEN_WINNERS', 0, JSON.stringify(inserted.map(x => x.id)), '以胜出组 ' + winner.group + ' 为种子生成下一代 AB-G' + nextG + '（' + sortBy + '=' + winner[sortBy] + '）']);
      } catch (e) { console.error('[creative_auto] A/B 再生成审计写入失败:', e.message); }
      res.json({ ok: true, regenerated: inserted.length, from_group: winner.group, to_group: 'AB-G' + nextG,
        winner: { group: winner.group, [sortBy]: winner[sortBy], impressions: winner.impressions },
        runner_up: runnerUp ? { group: runnerUp.group, [sortBy]: runnerUp[sortBy] } : null,
        seed: seedDesc, creatives: inserted,
        note: '新素材状态为 pending（需人工审核后才会投放）；胜出组保留作为对照基线。' });
    } catch (err) {
      console.error('[/api/creative-auto/regen-winners]', err && err.message);
      res.status(500).json({ error: 'Internal server error', message: err && err.message });
    }
  });

  // ===== suggest：AI 创意建议（素材库「⓪ AI 智能建议」调用）=====
  // 链路：意图画像（llm.extractDemandIntent：品类/目标/标签/人群/卖点 + 地区→语种）
  //      → 本地化变体（llm.localizedVariants：当地语种标题与 CTA）
  //      → 前端「应用到素材」→ gen-ab 批量出 A/B 变体 → analyze-ab 判胜出 → auto-pause 裁尾部。
  // 前端此前一直在调这个端点，但服务端从未注册（404），这是需求侧漏斗的一个断点。
  app.post('/api/creative-auto/suggest', async (req, res) => {
    const b = req.body || {};
    const n = Math.max(1, Math.min(8, Number(b.n || 3)));
    try {
      const enr = await productFromUrl(b.url, b.product || b.title);
      const campaign = {
        name: String(b.product || b.title || '').trim() || enr.desc,
        app_category: String(b.app_category || '').trim() || enr.category,
        country: String(b.geo || '').trim(),
        goal: String(b.goal || '').trim(),
        interest: String(b.interest || '').trim(),
        advertiser: (req.account && (req.account.s || req.account.scope)) || '',
      };
      if (!campaign.name) return res.status(400).json({ error: 'product 或 url 至少填一个' });
      const ex = await llm.extractDemandIntent(campaign);
      const v = await llm.localizedVariants(ex.profile, n);
      const ideas = v.titles.map((t, i) => ({
        title: t, cta: v.ctas[i] || v.ctas[0] || '',
        usp: ex.profile.usp || '', category: ex.profile.category || '',
        goal: ex.profile.goal || '', locale: v.locale, tags: ex.tags || [],
      }));
      res.json({
        ok: true, source: v.source === 'llm' ? 'llm' : 'template',
        locale: v.locale, ideas, intent: ex.profile, product_source: enr.via,
        note: (v.source === 'llm' ? '' : '未配置 LLM Key 或已熔断，使用本地化模板回落；') + (enr.via !== 'manual' ? ('产品信息来自 URL（' + enr.via + '）') : ''),
      });
    } catch (e) { res.status(500).json({ error: 'Internal server error', message: e.message }); }
  });

  // ── 上下文动态文案变量（P1）──
  // 变量清单：给素材库/演示页做输入提示（${MOMENT_LABEL}、${DAY_PART}、${CATEGORY}…）
  const contextCopy = require('./context_copy');
  app.get('/api/creative-auto/copy-vars', (req, res) => {
    res.json({
      ok: true, enabled: contextCopy.enabled(),
      vars: contextCopy.listVars(),
      moments: Object.keys(contextCopy.MOMENT_LABEL).map(k => ({
        key: k, label: contextCopy.MOMENT_LABEL[k], rule: contextCopy.MOMENT_RULE[k] || null,
      })),
    });
  });
  // 预览：不改库不计费，纯粹回答"这句文案在这个上下文里会变成什么"
  app.post('/api/creative-auto/copy-preview', (req, res) => {
    try { res.json({ ok: true, ...contextCopy.compose(req.body || {}) }); }
    catch (e) { res.status(500).json({ error: e.message }); }
  });

  return {
    routes: [
      '/api/creative-auto/suggest',
      '/api/creative-auto/copy-vars', '/api/creative-auto/copy-preview',
      '/api/creative-auto/generate', '/api/creative-auto/playable', '/api/creative-auto/video',
      '/api/creative-auto/dco', '/api/creative-auto/i18n', '/api/creative-auto/capabilities',
      '/api/creative-auto/gen-config', '/api/creative-auto/generate-image', '/api/creative-auto/generate-video',
      '/api/creative-auto/video-task/:task_id',
      '/api/creative-auto/gen-ab', '/api/creative-auto/analyze-ab', '/api/creative-auto/auto-pause',
      '/api/creative-auto/regen-winners',
      '/api/creatives/upload',
    ],
  };
};
