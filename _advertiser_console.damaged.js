/* routes_advertiser_console.js —— 广告主控制台 API（计划 CRUD / 出价 / 日程 / 合规预检 / 洞察），
 * 2026-10-25 从 server.js 拆出。行为不变：块体逐字节搬运，原位置 mount。
 * resolveAdvScope 留在 server.js（块外 14 处引用，上移到本区块之前）。
 */
'use strict';
// 与 server.js 同一批模块（Node 模块缓存保证同实例）
const cache = require('./cache');
const compliancePreflight = require('./compliance_preflight');
const creativeAb = require('./creative_ab');
const llm = require('./llm');
const pacing = require('./pacing');
const retarget = require('./retarget');
const security = require('./security');
const campaignStore = require('./campaign_store');

// mount 时注入
let app, pool, getPlatformMode, getAccountProducingMode, scheduleToMask, daypartMaskFromDaysHours, detectCreativeClickIssues;
let ctaBlockResponse, llmRel, enrichCampaign, normalizeFreqCap, normTimezone, rate, resolveAdvScope;

function mount(c) {
  app = c.app, pool = c.pool, getPlatformMode = c.getPlatformMode, getAccountProducingMode = c.getAccountProducingMode;
  scheduleToMask = c.scheduleToMask, daypartMaskFromDaysHours = c.daypartMaskFromDaysHours, detectCreativeClickIssues = c.detectCreativeClickIssues, ctaBlockResponse = c.ctaBlockResponse;
  llmRel = c.llmRel, enrichCampaign = c.enrichCampaign, normalizeFreqCap = c.normalizeFreqCap, normTimezone = c.normTimezone;
  rate = c.rate, resolveAdvScope = c.resolveAdvScope;
// ===== 广告主控制台 API =====

// 幂等去重缓存：advertiser:name → { id, ts }，5 秒窗口内相同请求直接返回已创建计划
// 第一性原理：同一次意图只能落一次库，friction 不该由"用户不敢点"来承担
var _campaignDedup = new Map();
function _dedupKey(advertiser, name) {
  var bucket = Math.floor(Date.now() / 5000); // 5 秒时间桶
  return advertiser + ':' + name + ':' + bucket;
}
function _checkDedup(advertiser, name) {
  var key = _dedupKey(advertiser, name);
  var entry = _campaignDedup.get(key);
  if (entry) return entry;
  return null;
}
function _setDedup(advertiser, name, id) {
  var key = _dedupKey(advertiser, name);
  _campaignDedup.set(key, { id: id, ts: Date.now() });
  // 定期清理过期条目
  if (_campaignDedup.size > 200) {
    var now = Date.now();
    for (var k of _campaignDedup.keys()) {
      var v = _campaignDedup.get(k);
      if (now - v.ts > 30000) _campaignDedup.delete(k);
    }
  }
}

// ── 推广对象字段（Web / iOS / Android）────────────────────────────────
// 兼容旧的单一 app_id：新调用可以只传拆分字段，服务端自动汇总为 app_id；
// 老调用不传 promotion_type 时仍按 App 计划处理，不改变既有语义。
let _advPromoColsReady = null;
function ensureAdvCampaignPromoColumns() {
  if (_advPromoColsReady) return _advPromoColsReady;
  _advPromoColsReady = (async () => {
    const cols = [
      "ALTER TABLE adv_campaign ADD COLUMN promotion_type VARCHAR(8) DEFAULT ''",
      "ALTER TABLE adv_campaign ADD COLUMN platform VARCHAR(16) DEFAULT ''",
      "ALTER TABLE adv_campaign ADD COLUMN ios_app_store_id VARCHAR(32) DEFAULT ''",
      "ALTER TABLE adv_campaign ADD COLUMN ios_bundle_id VARCHAR(128) DEFAULT ''",
      "ALTER TABLE adv_campaign ADD COLUMN android_package_name VARCHAR(128) DEFAULT ''",
      // 计划级单元定向（对标 MAX 的 ad-unit 线条）：空=不限；逗号分隔 au_xxx 白名单
      "ALTER TABLE adv_campaign ADD COLUMN target_units VARCHAR(512) DEFAULT ''",
      // 只改默认值，不动旧数据：老行留空，由前端/接口按 app_id 推断 Web/App。
      "ALTER TABLE adv_campaign MODIFY COLUMN promotion_type VARCHAR(8) DEFAULT ''",
    ];
    for (const sql of cols) await pool.query(sql).catch(() => {});
  })().catch(() => {});
  return _advPromoColsReady;
}
function _promoTxt(v) { return String(v == null ? '' : v).trim(); }
// 计划级单元定向归一化：接受数组或逗号/分号分隔串，只保留 au_ 开头的单元 ID，去重；空=不限
function _normTargetUnits(v) {
  const raw = Array.isArray(v) ? v.join(',') : String(v == null ? '' : v);
  const list = raw.split(/[,;\s]+/).map(s => s.trim()).filter(s => /^au_[a-z0-9]{8,32}$/i.test(s));
  return Array.from(new Set(list.map(s => s.toLowerCase()))).join(',').slice(0, 512);
}
function normalizePromotionFields(b) {
  b = b || {};
  let promotion_type = _promoTxt(b.promotion_type).toLowerCase();
  let platform = _promoTxt(b.platform).toLowerCase();
  const ios_app_store_id = _promoTxt(b.ios_app_store_id);
  const ios_bundle_id = _promoTxt(b.ios_bundle_id);
  const android_package_name = _promoTxt(b.android_package_name);
  const rawAppId = _promoTxt(b.app_id);
  if (platform === 'web' && promotion_type !== 'app') promotion_type = 'web';
  if (promotion_type !== 'web' && promotion_type !== 'app') {
    // 【默认值必须是"能投出去"的那个】此前这里的三元两个分支都返回 'app'，
    // 于是"不显式指定推广对象"的调用（脚本 / 第三方对接 / 早期前端）一律建出 App 计划，
    // 而平台当前供给以网页库存为主 → 竞价侧 promo_app_vs_web 把候选全部跳过，
    // 表现为"计划已审核、有预算、有素材，却 0 曝光且看不出原因"。
    // 判据：没有任何 App 标识（app_id / App Store ID / iOS Bundle / Android 包名），
    // 且填了 http(s) 落地页或平台标了 web → 按 Web 推广（与前端默认选中 Web 一致）。
    // 反之（带 App 标识）才是 App 推广，语义不变，老计划不受影响。
    const hasAppId = !!(rawAppId || ios_app_store_id || ios_bundle_id || android_package_name);
    const _ld = _promoTxt(b.landing_url);
    const hasLanding = /^https?:\/\//i.test(_ld);
    promotion_type = (!hasAppId && (hasLanding || platform === 'web')) ? 'web' : 'app';
  }
  if (promotion_type === 'web') {
    platform = 'web';
  } else if (platform !== 'ios' && platform !== 'android') {
    // 老数据/老调用：从 app_id 或拆分字段推断平台，推断不出则留空（不强行改语义）。
    if (/^\d{6,12}$/.test(rawAppId)) platform = 'ios';
    else if (/^[A-Za-z][A-Za-z0-9_]*(\.[A-Za-z][A-Za-z0-9_]*)+$/.test(rawAppId)) platform = 'android';
    else if (ios_app_store_id || ios_bundle_id) platform = 'ios';
    else if (android_package_name) platform = 'android';
    else platform = '';
  }
  // 兼容只传 app_id 的老调用/老数据：根据平台把 app_id 回填到拆分字段，编辑弹窗才不会丢值。
  const _iosStore = ios_app_store_id || (platform === 'ios' && /^\d{6,12}$/.test(rawAppId) ? rawAppId : '');
  const _iosBundle = ios_bundle_id || (platform === 'ios' && rawAppId && !/^\d{6,12}$/.test(rawAppId) ? rawAppId : '');
  const _androidPkg = android_package_name || (platform === 'android' ? rawAppId : '');
  const app_id = promotion_type === 'web' ? '' : (
    rawAppId || (platform === 'ios'
      ? (_iosStore || _iosBundle)
      : platform === 'android'
        ? _androidPkg
        : (_iosStore || _iosBundle || _androidPkg))
  );
  return { promotion_type, platform, app_id, ios_app_store_id: _iosStore, ios_bundle_id: _iosBundle, android_package_name: _androidPkg };
}
function promotionExplicit(b) {
  b = b || {};
  return b.promotion_type != null || b.platform != null || b.ios_app_store_id != null ||
    b.ios_bundle_id != null || b.android_package_name != null;
}
function validatePromotionFields(n, b) {
  b = b || {};
  if (n.promotion_type === 'web') {
    const url = _promoTxt(b.landing_url);
    if (!url || !/^https?:\/\//i.test(url)) return 'Web 推广必须填写 http(s) 落地页';
    if (_promoTxt(b.attribution_partner).toLowerCase() === 'skan') return 'Web 推广不使用 SKAN，请把归因方式改为「无第三方」或 Web MMP';
    return null;
  }
  if (n.platform !== 'ios' && n.platform !== 'android') return 'App 推广请选择 iOS 或 Android 平台';
  if (n.platform === 'ios') {
    if (!n.ios_app_store_id && !n.ios_bundle_id) return 'iOS 推广至少填写 App Store ID（数字）或 Bundle ID';
    if (n.ios_app_store_id && !/^\d{6,12}$/.test(n.ios_app_store_id)) return 'App Store ID 应为 6-12 位数字';
    if (n.ios_bundle_id && !/^[A-Za-z0-9][A-Za-z0-9.-]*$/.test(n.ios_bundle_id)) return 'Bundle ID 只能包含字母、数字、点、连字符';
    if (_promoTxt(b.attribution_partner).toLowerCase() === 'skan' && !/^\d{6,12}$/.test(n.ios_app_store_id)) {
      return 'SKAN 归因必须填写数字 App Store ID（不能只填 Bundle ID）';
    }
  } else {
    if (!n.android_package_name) return 'Android 推广必须填写包名（如 com.example.app）';
    if (!/^[A-Za-z][A-Za-z0-9_]*(\.[A-Za-z][A-Za-z0-9_]*)+$/.test(n.android_package_name)) {
      return 'Android 包名格式不正确（示例：com.example.app）';
    }
  }
  if (!n.app_id) return '无法生成 App ID，请检查平台标识';
  return null;
}

app.post('/api/campaign', security.requireAuth('admin','advertiser'), async (req, res) => {
  const { name, advertiser: advBody, budget_cny, country, app_category, creative_html, landing_url, target_cpm_cny, intent_tags,
          goal_type, target_cpa_cny, target_roas, daily_cap_cny, geo_country, schedule, creative_id, device_type, os, bid_floor_cny,
          retarget, retarget_window_days, freq_cap, creative_ids, interest_target, lookalike,
          app_id, conversion_event, attribution_partner, attribution_key, start_date, end_date, bid_strategy, bid_value, exclude_audience, exclusion,
          pacing_mode, daypart, timezone, fallback_html, sandbox, is_test, isTest, sandbox_mode, sandboxMode,
          promotion_type, platform, ios_app_store_id, ios_bundle_id, android_package_name,
          // 需求 v1 · B1：CTA 不可点的处理策略。'block'（默认）直接拒绝建计划，
          // 'warn' 只记录。放行必须显式声明，避免"点了保存就当没事"。
          cta_policy } = req.body || {};
  const advertiser = (req.account && req.account.t === 'advertiser') ? req.account.s : (advBody || '');
  if (!name) return res.status(400).json({ error: 'name required' });
  if (String(name).trim().length > 190) return res.status(400).json({ error: '计划名过长（最多 190 字符）' });
  if (budget_cny != null && (!Number.isFinite(Number(budget_cny)) || Number(budget_cny) <= 0)) {
    return res.status(400).json({ error: '总预算需大于 0' });
  }
  if (daily_cap_cny != null && (!Number.isFinite(Number(daily_cap_cny)) || Number(daily_cap_cny) < 0)) {
    return res.status(400).json({ error: '日预算不能为负数' });
  }
  // 推广对象：仅在调用方显式传了新字段时校验，老调用保持原行为（避免破坏已有集成）。
  const _promo = normalizePromotionFields(req.body || {});
  const _promoErr = promotionExplicit(req.body || {}) ? validatePromotionFields(_promo, req.body || {}) : null;
  if (_promoErr) return res.status(400).json({ error: _promoErr, code: 'PROMOTION_INVALID' });
  await ensureAdvCampaignPromoColumns();
  // ── MMP 双轨打通 ──────────────────────────────────────────────────────
  // 此前存在两套互不相干的归因配置：账户级 mmp_configs（广告主在账户页配的 AppsFlyer/Adjust…）
  // 与计划级 adv_campaign.attribution_partner（建计划时手填）。两者不互通的后果是：
  // 广告主明明在账户里配好了 MMP，建出来的计划 attribution_partner 仍是空 →
  // delivery_engine 判定 hasMmp=false → D 因子的归因回传完整度被打到 0.6（配了也白配）。
  // 现在：建计划未显式指定时自动带出账户级配置；显式指定则以计划为准。
  let _attrPartner = String(attribution_partner || '').trim().toLowerCase();
  let _attrKey = String(attribution_key || '').trim();
  if (!_attrPartner && advertiser) {
    try {
      const [[mc]] = await pool.query('SELECT provider, api_key FROM mmp_configs WHERE advertiser=? AND enabled=1 ORDER BY id DESC LIMIT 1', [advertiser]).catch(() => [[]]);
      if (mc && mc.provider) {
        _attrPartner = String(mc.provider).trim().toLowerCase();
        if (!_attrKey && mc.api_key) _attrKey = String(mc.api_key).trim();
      }
    } catch (e) {}
  }
  // 兜底创意：前端/接口文档可能用 creative_html 或 fallback_html，两种命名都接受（统一口径）
  const creativeHtml = (creative_html != null && String(creative_html).trim()) ? creative_html : (fallback_html || '');

  // ── 幂等校验：5 秒内同 advertiser + 同 name 的重复请求直接返回已创建计划 ──
  const dup = _checkDedup(advertiser, name);
  if (dup) {
    return res.json({ ok: true, id: dup.id, duplicate: true, note: '已在 5 秒内创建，返回已有计划 #' + dup.id });
  }

  // 多素材 A/B：creative_ids 传多个 → 全部绑定到本计划、creative_id 置 0（走 Thompson 自动优选）
  // 单素材仍按原逻辑锁定 creative_id（保底行为不变）
  const cids = Array.isArray(creative_ids) ? creative_ids.map(Number).filter(x => x > 0) : [];
  let cid = Number(creative_id) || 0;
  let hasCreative = cids.length > 0 || cid > 0 || (creativeHtml && String(creativeHtml).trim());
  // 开户即送示例素材：未显式选创意时，自动绑定该广告主首个已审创意（对标 AppLovin 首次登录即送模板，降低冷启动门槛）
  if (!hasCreative) {
    try {
      const [[fc]] = await pool.query("SELECT id FROM creatives WHERE advertiser=? AND creative_status='approved' ORDER BY id ASC LIMIT 1", [advertiser]);
      if (fc && fc.id) { cid = fc.id; hasCreative = true; }
    } catch (e) {}
  }
  const lockCreative = cids.length === 1 ? cids[0] : (cids.length ? 0 : cid);
  if (!hasCreative) return res.status(400).json({ error: '请在素材库选择创意，或填写兜底创意HTML；也可先到「素材库」上传一支素材' });
  // ── A 模块 · 素材合规预检（P0）：此前预检代码被塞在 marketing-agent 目录且从未接入任何路由 ──
  // 现在 pre-bid 之前先把关：命中违禁词/恶意脚本 → 直接 400，不进入审核队列与拍卖。
  // 纪律：规则引擎是确定性的（同一素材同分）；预检自身异常 → 放行但如实标注 degraded，绝不因预检故障瘫痪建计划。
  let compliance = null;
  try {
    let _scanText = String(creativeHtml || '');
    const _scanIds = (cids.length ? cids : (cid > 0 ? [cid] : [])).slice(0, 20);
    if (_scanIds.length) {
      const [cc] = await pool.query('SELECT title,content FROM creatives WHERE id IN (?)', [_scanIds]).catch(() => [[]]);
      _scanText += '\n' + (cc || []).map(x => String(x.title || '') + ' ' + String(x.content || '')).join('\n');
    }
    compliance = compliancePreflight.preflight({ title: name, html: _scanText, landing_url: landing_url, app_category });
    const _override = (req.body && req.body.compliance_override === true) && req.account && req.account.t === 'admin';
    if (!compliance.ok && !_override) {
      cache.incr('compliance_blocked');
      return res.status(400).json({
        error: '素材未通过合规预检（得分 ' + compliance.score + '，低于拦截线 ' + compliance.threshold + '）',
        code: 'COMPLIANCE_BLOCKED', compliance,
        hint: '请修改创意文案 / 落地页后重试；确认为误判时管理员可传 compliance_override=true 放行',
      });
    }
    if (!compliance.ok && _override) compliance.overridden = true;
  } catch (e) {
    compliance = { ok: true, degraded: true, engine: 'rules-v1', score: null, error: e.message };
  }
  // 统一出价策略（对齐 AppLovin / Mintegral）：bid_strategy + bid_value 映射到引擎的 goal_type / target_*
  //   CPM  = 目标千次曝光成本（元）      CPA  = 目标单次转化成本（元）
  //   oCPI = 目标单次安装成本 CPI（元）  ROAS = 目标广告支出回报率（倍数，如 1.5）
  // 未传 bid_strategy 时回退到旧字段 goal_type，保证老调用兼容。
  const strategy = (String(bid_strategy || '').toUpperCase() || String(goal_type || 'CPM').toUpperCase());
  const bv = Number(bid_value) || 0;
  let _cpmCny = Number(target_cpm_cny) || 5;
  let _cpaCny = Number(target_cpa_cny) || 0;
  let _roas = Number(target_roas) || 1;
  if (strategy === 'CPM' && bv > 0) _cpmCny = bv;
  else if ((strategy === 'CPA' || strategy === 'OCPI' || strategy === 'CPI') && bv > 0) _cpaCny = bv;
  else if (strategy === 'ROAS' && bv > 0) _roas = bv;
  const budget_micros = Math.round((budget_cny || 1000) * 1e6);
  const target_cpm_micros = Math.round(_cpmCny * 1e6);
  const daily_cap_micros = Math.round((daily_cap_cny || 0) * 1e6);
  const target_cpa_micros = Math.round(_cpaCny * 1e6);
  const roas = _roas;
  const goal = (strategy === 'OCPI' || strategy === 'CPI') ? 'CPI' : (strategy === 'ROAS' ? 'ROAS' : (strategy === 'CPA' ? 'CPA' : 'CPM'));
  const bid_floor_micros = Math.round((Number(bid_floor_cny) || 0) * 1e6);
  // ① 日期兼容：前端 <input type="date"> 传 "YYYY-MM-DD"（直接 Number() 会得到 NaN → 日期丢失），也可能传 epoch ms
  const _toMs = (v) => { if (!v) return 0; const n = Number(v); if (Number.isFinite(n) && n > 1e12) return n; const t = Date.parse(String(v)); return Number.isFinite(t) ? t : 0; };
  const startMs = _toMs(start_date);
  const endMs = _toMs(end_date);
  if (startMs && endMs && endMs < startMs) return res.status(400).json({ error: '结束日期不能早于开始日期' });
  // 【品类口径统一】'*' 曾被当作"不限"写进过库（编辑弹窗的旧写法），但竞价侧只有 'all' 是显式通配：
  // '*' 既不算严格匹配、在知识图谱里也没有边 → 整条计划被跳过，表现为"计划一直在投但 0 曝光"。
  // 这里做兜底归一化，历史数据与前端任何写法都不会再掉进这个洞。
  // 注意：空品类保持空（= 只匹配同样无品类的流量），不擅自升级成通配 —— 那是刻意收紧的口径。
  const _catRaw = String(app_category || '').trim().toLowerCase();
  const _cat = (_catRaw === '*') ? 'all' : _catRaw;
  if (_cat.length > 32) return res.status(400).json({ error: '品类过长（最多 32 字符）' });
  const _landing = String(landing_url || '').trim();
  if (_landing && _promo.promotion_type !== 'app' && !/^https?:\/\//i.test(_landing)) return res.status(400).json({ error: 'Web 落地页需为 http(s) 完整 URL' });
  // ② 排除受众兼容：前端传 exclusion 对象，也可直接传 exclude_audience 枚举（none/installed/converted/both）
  let exclAud = String(exclude_audience || '').trim().toLowerCase();
  if (!exclAud && exclusion && typeof exclusion === 'object') {
    const ei = Number(exclusion.exclude_installed) ? 1 : 0;
    const ec = Number(exclusion.exclude_converted) ? 1 : 0;
    exclAud = (ei && ec) ? 'both' : (ei ? 'installed' : (ec ? 'converted' : 'none'));
  }
  if (!exclAud) exclAud = 'none';
  // 【P1 修复】sandbox / is_test 字段：此前 campaigns.html 编辑弹窗有 is_test 但建计划表单没有，
  // 且后端建计划根本不落 is_test 列，导致"沙箱开关形同虚设"（走查报告发现）。
  // 现支持 sandbox / is_test / isTest / sandbox_mode / sandboxMode 5 种写法，全部落 is_test 列。
  // 【方案 A】三粒度判定：
  //   平台模式 = test → 强制 is_test=1（所有新计划默认沙箱）
  //   平台模式 = production + 账号未授权 → 强制 is_test=1（账号级兜底）
  //   平台模式 = production + 账号已授权 → 尊重前端传入的 sandbox 参数
  let _isTestVal = 0;
  const _sbRaw = (sandbox != null ? sandbox : (sandbox_mode != null ? sandbox_mode : (isTest != null ? isTest : is_test)));
  if (_sbRaw === true || _sbRaw === 1 || _sbRaw === '1' || _sbRaw === 'true') _isTestVal = 1;
  // 三粒度覆盖：平台测试 → 强制沙箱；生产但账号未授权 → 强制沙箱
  const _platformMode = await getPlatformMode();
  const _producing = await getAccountProducingMode(advertiser || '');
  if (_platformMode === 'test' || (_platformMode === 'production' && _producing === 0)) {
    _isTestVal = 1;
  }
  const _convEvent = String(conversion_event || (_promo.promotion_type === 'web' ? 'page_view' : 'install')).trim().toLowerCase();
  // P0-3（2026-10-27 排期）：计划级形态定向 ad_formats。显式 ad_formats 接受全部合法形态；
  // 旧 ad_type 下拉里的 rewarded/native 等历史上表达的是"素材类型"而非定向——为不改变既有
  // 计划的行为，只有 ai_* 五个值会把 ad_type 转成形态定向，其余传统值忽略（空=不限）。
  const _KNOWN_FORMATS = ['banner', 'mrec', 'rewarded', 'interstitial', 'splash', 'app_open', 'native', 'icon', 'push', 'float', 'interactive', 'playable', 'view', 'ai_result', 'ai_inline', 'ai_followup', 'ai_hint', 'ai_reward', 'ai_task'];
  const _fmtSrc = String((req.body && (req.body.ad_formats != null ? req.body.ad_formats : req.body.ad_type)) || '').toLowerCase();
  const _adFormats = _fmtSrc.split(',').map(x => x.trim()).filter(x => _KNOWN_FORMATS.includes(x) && (req.body && req.body.ad_formats != null ? true : /^ai_/.test(x))).join(',');
  // 【2026-10-25 修复】VALUES 占位符必须与列数一致（39 列 = 39 个 ?）——此前 41 个 ? 对 39 列，
  // 每次建计划都 MySQL 语法报错；该 rejection 被 async handler 吞掉 → 请求挂起、计划永远建不出来。
    // 【2026-10-28 走查 P0】出价单位校验：字段名 *_micros，但广告主极易按"元"传入
  // （实测 8000 被静默接受 = ¥0.008 CPM，永不成交且无告警）。显式拦截不合理区间，
  // 并接受 target_cpm_cny / daily_cap_cny（元）便利字段。
  let _cpm = target_cpm_micros;
  if (req.body && req.body.target_cpm_cny != null) {
    _cpm = Math.round(Number(req.body.target_cpm_cny) * 1e6);
    target_cpm_micros = _cpm;
  }
  const _cny = (Number(_cpm) || 0) / 1e6;
  if (!(_cny >= 1 && _cny <= 500)) {
    return res.status(400).json({ ok: false, error: 'CPM_OUT_OF_RANGE',
      message: 'CPM out of range: ' + _cny.toFixed(4) + ' CNY. Field unit is micros (1 CNY = 1000000 micros); or pass target_cpm_cny in CNY. Valid range 1-500 CNY.' });
  }

module.exports = { mount };
