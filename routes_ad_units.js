/* routes_ad_units.js —— 广告单元域（对标 AppLovin MAX：建 Ad Unit → 拿 ID → 埋 SDK ·
 * 开发者自服务 CRUD · snippet 生成 · 管理员审核）；2026-10-25 从 server.js 拆出。
 * 行为不变：块体逐字节搬运，原位置 mount（Express 注册顺序不变）。 */
'use strict';
const security = require('./security');
const sdkVersion = require('./sdk_version');

let app, pool, AD_FORMATS, PUBLIC_BASE, creativeMod, publisherOrApiKey, requireSecretKey;
function mount(c) {
  app = c.app; pool = c.pool; AD_FORMATS = c.AD_FORMATS; PUBLIC_BASE = c.PUBLIC_BASE;
  creativeMod = c.creativeMod; publisherOrApiKey = c.publisherOrApiKey; requireSecretKey = c.requireSecretKey;
// ===== 广告单元（Ad Unit）：对标 AppLovin MAX「建 Ad Unit → 拿 ID → 埋 SDK」=====
// 一个角色一条路：开发者在后台登记广告位实体，SDK 用 data-ad-unit 上报，
// 胜出日志记 ad_unit_id，报表即可按广告单元拆收益（否则所有广告位混成一坨）。
// ad_unit_id 是公开标识（同 AppLovin 的广告单元 ID，会明文出现在页面里），非密钥，无需加密随机。
function genAdUnitId() { return 'au_' + Date.now().toString(36) + Math.random().toString(36).slice(2, 8); }
app.post('/api/ad-units', publisherOrApiKey, requireSecretKey, async (req, res) => {
  const b = req.body || {};
  const pub = (req.account.t === 'publisher') ? req.account.s : String(b.publisher || '').trim();
  if (!pub) return res.status(400).json({ error: 'publisher(域名) 必填' });
  const fmt = String(b.format || 'rewarded').toLowerCase();
  const floor = Number(b.floor_cny);
  // 【P1 版位配置校验】此前 format/size/floor 一律原样入库：非法形态（如 not_a_format）会静默建出
  // 一个永远无法匹配的版位，SDK 埋上去就是 0 填充，且媒体在报表里看不出原因。现在按白名单校验。
  const vfmt = validateAdUnit({ format: fmt, size: b.size, floor_cny: b.floor_cny, network: b.network, bid_strategy: b.bid_strategy });
  if (!vfmt.ok) return res.status(400).json({ error: vfmt.error });
  const adUnitId = genAdUnitId();
  // ⑤ P1：广告单元强制绑定应用，消灭「归属（不绑定）」的孤儿单元，保证后续按应用归集
  const appId = Number(b.app_id) || 0;
  if (!appId) return res.status(400).json({ error: 'app_id 必填：广告单元必须归属一个应用（先到「应用与版位」创建应用）' });
  const isAdmin = req.account.t === 'admin';
  const rawName = String(b.name || '').trim() || ('广告单元-' + fmt);
  if (rawName.length > 64) return res.status(400).json({ error: 'name 过长（最多 64 字）' });
  // 命名治理：媒体侧不允许用 admin/test/demo 这类不可读的占位名，避免报表里分不清是哪个广告位。
  if (!isAdmin && /^(admin|test|demo|tmp|temp|untitled|无标题)$/i.test(rawName)) {
    return res.status(400).json({ error: 'name 过于笼统：请填写可读的广告位名称，例如「运势结果页-激励解锁」' });
  }
  try {
    // 应用归属校验：只允许把单元挂到自己的应用下（管理员代建除外）。
    const [[appRow]] = await pool.query('SELECT id,publisher FROM apps WHERE id=? LIMIT 1', [appId]);
    if (!appRow) return res.status(400).json({ error: 'app_id 不存在，请重新选择归属应用' });
    if (!isAdmin && String(appRow.publisher) !== String(pub)) {
      return res.status(403).json({ error: '无权把广告单元挂到其他媒体的应用下' });
    }
    const source = isAdmin ? String(b.source || 'admin').slice(0, 16) : 'self_serve';
    // 运营内部单元默认不在媒体后台展示；需要给媒体用时显式传 visible=1。
    const visible = isAdmin ? (b.visible === undefined ? 0 : (Number(b.visible) ? 1 : 0)) : 1;
    const reviewStatus = ['approved', 'pending', 'rejected'].includes(String(b.review_status || ''))
      ? String(b.review_status) : 'pending';
    const createdBy = String(req.account.u || (req.account.viaApiKey ? 'api_key' : req.account.s) || '').slice(0, 64);
    // ④⑦ 频控 / 刷新 / 尺寸一并落库：这些是 SDK 侧执行策略，必须随广告单元一起配置。
    // R5（2026-10-26）：product_key 显式绑定——一个域名多款产品时，曝光/收益按产品精确归因，
    // 不再依赖单元名称模糊匹配。留空 = 归到"(未标注)"，宁可缺失也不猜。
    const pk = String(b.product_key || '').trim().slice(0, 64);
    await pool.query('INSERT INTO ad_units (ad_unit_id,publisher,app_id,name,format,floor_cny,status,freq_cap,freq_window_hours,refresh_interval,size,network,geo,bid_strategy,waterfall_priority,review_status,source,visible,created_by,video_mute,video_autoplay,product_key) VALUES (?,?,?,?,?,?,1,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)',
      [adUnitId, pub, appId, rawName, fmt, (Number.isFinite(floor) && floor >= 0 ? floor : 0),
       Number(b.freq_cap) || 0, Number(b.freq_window_hours) || 24, Number(b.refresh_interval) || 0, String(b.size || '').slice(0, 16),
       String(b.network || 'bidding').toLowerCase().slice(0, 64), String(b.geo || '').slice(0, 64),
       String(b.bid_strategy || 'bidding').toLowerCase().slice(0, 16), Number(b.waterfall_priority) || 1,
       reviewStatus, source, visible, createdBy,
       (b.video_mute != null ? Number(b.video_mute) : 1), (b.video_autoplay != null ? Number(b.video_autoplay) : 0), pk]);
    // 埋点代码分形态生成：激励视频是【指令式】（用户点按钮→弹全屏视频→看完→服务端裁决发奖→解锁）；
    // banner/信息流/原生是【声明式】（div 放在哪，广告就显示在哪）。两套代码不再混用。
    // 关键修复：SDK 是 async 加载，代码必须先入 平台.cmd 队列，直接调用 平台.xxx 会 ReferenceError。
    // 品类随代码下发：媒体注册/后台申报的 cat 是竞价匹配开关，snippet 不带它等于白接入。
    const [[pubCat]] = await pool.query('SELECT cat FROM publishers WHERE domain=? LIMIT 1', [pub]).catch(() => [[]]);
    const snippet = buildAdUnitSnippet({ ad_unit_id: adUnitId, format: fmt, floor_cny: floor, cat: pubCat && pubCat.cat });
    res.json({
      ok: true, ad_unit_id: adUnitId, publisher: pub, format: fmt,
      floor_cny: (Number.isFinite(floor) && floor >= 0 ? floor : 0),
      review_status: reviewStatus, source: source, visible: visible,
      snippet: snippet,
      next: '把这段代码贴到你的页面 → 打开开发者工具确认 /ssp/bid 有响应 → 到 /integrity.html 自检'
    });
  } catch (e) { res.status(500).json({ error: e.message }); }
});
app.get('/api/ad-units', publisherOrApiKey, requireSecretKey, async (req, res) => {
  try {
    const rows = (req.account.t === 'publisher')
      // 媒体后台只看到自己的、未被运营隐藏的单元；运营内部单元（source=admin, visible=0）不出现在这里。
      ? (await pool.query('SELECT * FROM ad_units WHERE publisher=? AND visible=1 ORDER BY id DESC', [req.account.s]))[0]
      : (await pool.query('SELECT * FROM ad_units ORDER BY id DESC LIMIT 200'))[0];
    res.json(rows);
  } catch (e) { res.status(500).json({ error: e.message }); }
});
// 单个广告单元的代码（P2）：列表里「复制代码 / 预览」直接用，不必重新创建单元
app.get('/api/ad-units/:adunit/snippet', publisherOrApiKey, requireSecretKey, async (req, res) => {
  try {
    const scope = (req.account.t === 'publisher') ? req.account.s : String(req.query.publisher || '').trim();
    const raw = String(req.params.adunit || '').trim();
    const [[u]] = await pool.query('SELECT a.ad_unit_id,a.publisher,a.name,a.format,a.floor_cny,a.review_status,a.visible,p.cat FROM ad_units a LEFT JOIN publishers p ON p.domain=a.publisher WHERE a.ad_unit_id=? LIMIT 1', [raw]);
    if (!u) return res.status(404).json({ error: 'ad_unit not found' });
    if (scope && u.publisher !== scope && req.account.t !== 'admin') return res.status(403).json({ error: '无权查看他人广告单元' });
    if (req.account.t !== 'admin' && Number(u.visible) === 0) return res.status(404).json({ error: 'ad_unit not found（该单元已被运营下架）' });
    res.json({ ok: true, ad_unit_id: u.ad_unit_id, format: u.format, review_status: String(u.review_status || 'approved'),
      floor_cny: Number(u.floor_cny) || 0, snippet: buildAdUnitSnippet(u),
      api_snippet: buildApiSnippet(u),
      preview_url: '/unit-preview.html?au=' + encodeURIComponent(u.ad_unit_id) + '&format=' + encodeURIComponent(u.format) });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// 接入代码生成器（唯一事实源）：POST 创建单元、GET 单单元代码、前端“复制代码”都调它。
// 纪律：rewarded 永远是指令式（load/show），其它形态是声明式（div）；floor 默认 0，不再偷偷改成 1。
function buildAdUnitSnippet(u) {
  const adUnitId = String((u && u.ad_unit_id) || '');
  const fmt = String((u && u.format) || 'rewarded').toLowerCase();
  const f = Number(u && u.floor_cny);
  const floor = (Number.isFinite(f) && f >= 0) ? f : 0;
  // P1（2026-10-27）：把媒体申报品类带进接入代码。此前 snippet 不带品类，请求侧
  // ctxCats 为空 → 所有非 all 计划都 cat_mismatch_skip，媒体只能看到 0 填充。
  // 品类来自 publishers.cat（注册/后台申报），不是让页面自己猜。
  const cat = String((u && u.cat) || '').trim().toLowerCase();
  const catNote = cat ? '' : '\n<!-- ⚠ 该媒体尚未申报品类：先到「账户与结算」补填，否则非「不限」计划不会投你。 -->';
  // 需求 v1 · F2：不再写死版本号。v=stable 由服务端 302 到当前稳定版（见下方 /pub_sdk.js 路由），
  // 升级 SDK 只改 public/pub_sdk.js 里的 VERSION，媒体页面不用动。
  const sdk = PUBLIC_BASE + sdkVersion.STABLE_URL;
  if (fmt === 'rewarded') {
    return `<!-- 激励视频 · 指令式接入（全站只引一次 SDK，不需要放 div） -->${catNote}
<script>window.平台 = window.平台 || { cmd: [] };</script>
<script async src="${sdk}"></script>
<button id="unlockBtn" disabled>看一段视频，解锁奖励</button>
<script>
  // SDK 异步加载：必须先把回调塞进 平台.cmd 队列，直接调用 平台.xxx 会 ReferenceError
  平台.cmd.push(function () {
    // ① 发奖通道（R2 2026-10-26，三步接入第 1 步）：默认走平台同源中继 /api/astro/reward——
    //    api_key 由平台服务端代持代签，你的页面【零后端】即可跑通发奖联调；
    //    上生产流量前，请按 PUBLISHER-GUIDE「迁移到自建」章节换成你的服务端 HMAC 回调（第 3 步）。
    平台.configure({ rewardUrl: '${PUBLIC_BASE}/api/astro/reward' });
    // ② 再创建广告对象（floor 已按你的底价填入；0 = 不设底价；cat = 媒体申报品类）
    var rwAd = 平台.createRewardedAd({ adUnit: '${adUnitId}', floor: ${floor}${cat ? ", cat: '" + cat + "'" : ''}, placement: 'unlock' });
    rwAd.load().then(function (ready) { document.getElementById('unlockBtn').disabled = !ready; });
    // ③ 点击 → 弹全屏视频 → 完播 → 服务端裁决 → 解锁
    document.getElementById('unlockBtn').onclick = function () {
      rwAd.show().then(function (r) {
        if (r.granted) { /* 发奖成功：unlockReward(); */ }
        else console.warn('未发奖：', r.reason); // no_fill / ABANDONED / INCOMPLETE_WATCH / REWARD_URL_MISSING
      });
    };
  });
</script>
<!-- 没配 rewardUrl 时 SDK 只返回 granted:false，不会假装发奖。默认 rewardUrl 是平台同源中继（联调零后端）；生产请迁移到自建 HMAC 服务（见 PUBLISHER-GUIDE §三步接入），绝不要把 api_key 带到浏览器。 -->`;
  }
  return `<!-- 声明式接入：广告就渲染在这个 div 的位置（banner / 信息流 / 原生） -->${catNote}
<div class="ad-slot" data-ad-unit="${adUnitId}" data-format="${fmt}" data-floor="${floor}"${cat ? ' data-cat="' + cat + '"' : ''}></div>
<script async src="${sdk}"></script>`;
}

// 纯 API 接入样例（2026-11-20 · AI 编程环境发布方计划）：终端 CLI / 桌面端没有浏览器，
// 不跑 pub_sdk——一次 POST /ssp/bid 即完成供广告。与 buildAdUnitSnippet 同一权威口径
// （bidfloor=元/千次、cat 必须带、曝光=GET impTrackers、点击=浏览器打开 clickUrl）。
// 完整手册 docs/AI-ENV-PUBLISHER-PLAYBOOK-20261120.md；参考实现 sdk/cli-demo/agent-cli-demo.js。
function buildApiSnippet(u) {
  const adUnitId = String((u && u.ad_unit_id) || '');
  const f = Number(u && u.floor_cny);
  const floor = (Number.isFinite(f) && f >= 0) ? f : 1;
  const cat = String((u && u.cat) || '').trim().toLowerCase() || 'ai_coding';
  const catNote = cat ? '' : '\n// ⚠ 该媒体尚未申报品类：先到「账户与结算」补填，否则非「不限」计划不会投你。';
  return `// 纯 API 接入（Node 18+ 零依赖 · 终端/桌面/AI 编程环境适用）。纪律：
// bidfloor 单位=元/千次（不是 micros）；曝光=GET impTrackers；
// 点击=引导用户浏览器打开 clickUrl（/ssp/click 记账后 302 跳落地页），勿在代码内记账（只 204）。${catNote}
const r = await fetch('${PUBLIC_BASE}/ssp/bid', { method: 'POST', headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({ id: 'req-1', at: 2, cur: ['CNY'],
    imp: [{ id: 'imp1', bidfloor: ${floor}, ext: { ad_unit_id: '${adUnitId}', ad_type: 'native', cat: '${cat}' } }],
    site: { domain: 'your.domain' },
    device: { ua: 'YourAgent/1.0', os: 'Windows', devicetype: 2, w: 1920, h: 1080 } }) });
const j = await r.json();
const b = (j.seatbid || [])[0] && j.seatbid[0].bid[0];
if (!b) return console.log('no-fill', j.nbr, j.ext && j.ext.hint);
if (b.ext.adm_type === 'native_json') {
  const n = JSON.parse(b.adm);              // {title, body, cta, clickUrl, impTrackers}
  console.log('▸ [赞助·广告]', n.title, '—', n.body, '『' + n.cta + '』');
  (n.impTrackers || []).forEach(u => fetch(u).catch(() => {}));   // 曝光
  // 点击：用系统浏览器打开 n.clickUrl（自带 cid/imp/pub，无需拼参）
} else {
  console.log('[TEST] 测试位接入成功（au_test_* 恒填充不计费，上线前换真实单元）');
}`;
}
// 版位配置校验（P1）：形态必须在平台形态表内，尺寸必须是 WxH，底价必须在合理区间。
// 这些值直接决定"这个版位能不能被填充"，必须在创建时就拒绝，而不是等媒体发现 0 填充。
const AD_UNIT_NETWORKS = ['bidding', 'waterfall', 'header_bidding', 'none'];
const AD_UNIT_STRATEGIES = ['bidding', 'header_bidding', 'waterfall'];
function validateAdUnit(b) {
  const fmt = String((b && b.format) || 'banner').toLowerCase();
  if (fmt && AD_FORMATS.indexOf(fmt) < 0) {
    return { ok: false, error: 'format 不合法：' + fmt + '；可选：' + AD_FORMATS.join(' / ') };
  }
  if (b && b.size != null && String(b.size).trim() !== '') {
    const _sz = String(b.size).trim().toLowerCase();
    // 自适应版位（native / 信息流 / AI 原生位）本身没有固定像素尺寸，允许填 fluid。
    // 此前一律要求 WxH，媒体只能给原生位编一个假尺寸（如 300x250），
    // 报表与创意匹配反而失去"这是流式位"的唯一标识。
    if (_sz !== 'fluid' && !/^\d{2,5}x\d{2,5}$/i.test(_sz)) {
      return { ok: false, error: 'size 不合法（需形如 320x50 / 300x250；自适应版位填 fluid），当前：' + String(b.size) };
    }
  }
  if (b && b.floor_cny != null && String(b.floor_cny).trim() !== '') {
    const f = Number(b.floor_cny);
    if (!Number.isFinite(f) || f < 0) return { ok: false, error: 'floor_cny 不能为负数' };
    if (f > 1000) return { ok: false, error: 'floor_cny 过大（上限 1000 元/千次），当前：' + f };
  }
  if (b && b.network != null && String(b.network).trim() !== '') {
    if (AD_UNIT_NETWORKS.indexOf(String(b.network).toLowerCase()) < 0) {
      return { ok: false, error: 'network 不合法；可选：' + AD_UNIT_NETWORKS.join(' / ') };
    }
  }
  if (b && b.bid_strategy != null && String(b.bid_strategy).trim() !== '') {
    if (AD_UNIT_STRATEGIES.indexOf(String(b.bid_strategy).toLowerCase()) < 0) {
      return { ok: false, error: 'bid_strategy 不合法；可选：' + AD_UNIT_STRATEGIES.join(' / ') };
    }
  }
  return { ok: true };
}
// 广告位标识符兼容：前端列表用数字主键 id，而接入 snippet / 文档对外暴露的是 ad_unit_id 字符串。
// 此前路由直接 +req.params.id → 传 ad_unit_id 时得到 NaN，SQL 报 "Unknown column 'NaN'"，
// 媒体按文档里的 ad_unit_id 改/删版位必 500。现按值形态自动选择定位列，并强制带上归属校验。
async function resolveAdUnitScope(idRaw, scope) {
  const raw = String(idRaw || '').trim();
  const isNum = /^\d+$/.test(raw);
  const col = isNum ? 'id' : 'ad_unit_id';
  const val = isNum ? Number(raw) : raw;
  if (scope) {
    const [[row]] = await pool.query('SELECT id FROM ad_units WHERE ' + col + '=? AND publisher=? AND visible=1', [val, scope]);
    return { row, col, val };
  }
  const [[row]] = await pool.query('SELECT id FROM ad_units WHERE ' + col + '=?', [val]);
  return { row, col, val };
}
app.put('/api/ad-units/:id', publisherOrApiKey, requireSecretKey, async (req, res) => {
  const b = req.body || {};
  const vchk = validateAdUnit(b);
  if (!vchk.ok) return res.status(400).json({ error: vchk.error });
  try {
    const scope = req.account.t === 'publisher' ? req.account.s : '';
    const { row } = await resolveAdUnitScope(req.params.id, scope);
    if (!row) return res.status(403).json({ error: '无权修改他人的广告单元（或广告单元不存在）' });
    const id = row.id;
    const set = [], val = [];
    if (b.name != null) {
      const nm = String(b.name).trim();
      if (!nm) return res.status(400).json({ error: 'name 不能为空' });
      if (nm.length > 64) return res.status(400).json({ error: 'name 过长（最多 64 字）' });
      if (req.account.t !== 'admin' && /^(admin|test|demo|tmp|temp|untitled|无标题)$/i.test(nm)) {
        return res.status(400).json({ error: 'name 过于笼统：请填写可读的广告位名称' });
      }
      set.push('name=?'); val.push(nm);
    }
    if (b.format != null) { set.push('format=?'); val.push(String(b.format).toLowerCase()); }
    if (b.floor_cny != null) { set.push('floor_cny=?'); val.push(Number(b.floor_cny)); }
    if (b.status != null) { set.push('status=?'); val.push(Number(b.status) ? 1 : 0); }
    // ④⑦ 频控 / 刷新 / 尺寸
    if (b.freq_cap != null) { set.push('freq_cap=?'); val.push(Number(b.freq_cap)); }
    if (b.freq_window_hours != null) { set.push('freq_window_hours=?'); val.push(Number(b.freq_window_hours)); }
    if (b.refresh_interval != null) { set.push('refresh_interval=?'); val.push(Number(b.refresh_interval)); }
    if (b.size != null) { set.push('size=?'); val.push(String(b.size).slice(0, 16)); }
    if (b.product_key != null) { set.push('product_key=?'); val.push(String(b.product_key).trim().slice(0, 64)); }
    // 视频位单元级设置（2026-10-30 roadmap③）：SSP 随胜出响应透传，SDK 按此渲染
    if (b.video_mute != null) { set.push('video_mute=?'); val.push(Number(b.video_mute) ? 1 : 0); }
    if (b.video_autoplay != null) { set.push('video_autoplay=?'); val.push(Number(b.video_autoplay) ? 1 : 0); }   // R5：产品键显式绑定/修改
    if (b.network != null) { set.push('network=?'); val.push(String(b.network).toLowerCase().slice(0, 64)); }
    if (b.geo != null) { set.push('geo=?'); val.push(String(b.geo).slice(0, 64)); }
    if (b.bid_strategy != null) { set.push('bid_strategy=?'); val.push(String(b.bid_strategy).toLowerCase().slice(0, 16)); }
    if (b.waterfall_priority != null) { set.push('waterfall_priority=?'); val.push(Math.max(1, Number(b.waterfall_priority) || 1)); }
    // 运营治理：可显式把内部单元下架/恢复（媒体侧不可见），或修正来源标签。
    if (req.account.t === 'admin' && b.visible != null) { set.push('visible=?'); val.push(Number(b.visible) ? 1 : 0); }
    if (req.account.t === 'admin' && b.source != null) { set.push('source=?'); val.push(String(b.source).slice(0, 16)); }
    if (!set.length) return res.status(400).json({ error: '无可更新字段' });
    val.push(id);
    await pool.query('UPDATE ad_units SET ' + set.join(',') + ' WHERE id=?', val);
    res.json({ ok: true });
  } catch (e) { res.status(500).json({ error: e.message }); }
});
app.delete('/api/ad-units/:id', publisherOrApiKey, requireSecretKey, async (req, res) => {
  try {
    const scope = req.account.t === 'publisher' ? req.account.s : '';
    const { row } = await resolveAdUnitScope(req.params.id, scope);
    if (!row) return res.status(403).json({ error: '无权删除他人的广告单元（或广告单元不存在）' });
    const id = row.id;
    await pool.query('DELETE FROM ad_units WHERE id=?', [id]);
    res.json({ ok: true });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// ===== 运营：广告单元审核（单元级 pending → approved / rejected）=====
// 与账号准入、计划/素材审核同一套口径：pending 仍可投放（宽进严管），rejected 才在 /ssp/bid 停售。
app.get('/api/admin/ad-units', security.requireAuth('admin'), async (req, res) => {
  try {
    const st = String(req.query.status || 'pending').toLowerCase();
    const where = [], args = [];
    if (st && st !== 'all') { where.push('u.review_status=?'); args.push(st); }
    if (req.query.publisher) { where.push('u.publisher=?'); args.push(String(req.query.publisher).trim()); }
    const [rows] = await pool.query(
      'SELECT u.id,u.ad_unit_id,u.publisher,u.app_id,a.name AS app_name,u.name,u.format,u.floor_cny,u.status,' +
      'u.review_status,u.review_note,u.reviewed_at,u.source,u.visible,u.created_by,u.created_at ' +
      'FROM ad_units u LEFT JOIN apps a ON a.id=u.app_id' +
      (where.length ? (' WHERE ' + where.join(' AND ')) : '') +
      ' ORDER BY u.id DESC LIMIT 300', args);
    res.json(rows || []);
  } catch (e) { res.status(500).json({ error: e.message }); }
});
app.put('/api/admin/ad-units/:id/review', security.requireAuth('admin'), async (req, res) => {
  const id = Number(req.params.id);
  const b = req.body || {};
  const next = String(b.review_status || '').toLowerCase();
  const note = String(b.review_note || '').trim();
  if (!id) return res.status(400).json({ error: 'id 必填' });
  if (!['approved', 'rejected', 'pending'].includes(next)) return res.status(400).json({ error: 'review_status 必须是 approved / rejected / pending' });
  if (next === 'rejected' && !note) return res.status(400).json({ error: '驳回必须填写原因（媒体后台会显示）' });
  try {
    const [[u]] = await pool.query('SELECT id,ad_unit_id,publisher,review_status FROM ad_units WHERE id=?', [id]);
    if (!u) return res.status(404).json({ error: 'ad unit not found' });
    await pool.query('UPDATE ad_units SET review_status=?,review_note=?,reviewed_at=NOW() WHERE id=?',
      [next, note.slice(0, 255), id]);
    await pool.query("INSERT INTO review_audit_log (target_type,target_id,action,actor,note,created_at) VALUES (?,?,?,?,?,NOW())",
      ['ad_unit', id, next === 'approved' ? 'approve' : (next === 'rejected' ? 'reject' : 'pending'), creativeMod._auditActor(req), note.slice(0, 255)]).catch(() => {});
    res.json({ ok: true, id, ad_unit_id: u.ad_unit_id, publisher: u.publisher, review_status: next, review_note: note });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

}
module.exports = { mount };
