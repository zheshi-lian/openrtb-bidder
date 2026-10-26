/**
 * growth_attrib.js —— 归因基建四件套：UTM 规范 + 事件字典 + 服务端埋点 + 双通道对账
 * ---------------------------------------------------------------
 * 为什么是这四件、而且必须按这个顺序（回答「竞品有 MMP/ROAS/留存回传，我们没有」）：
 *   ① UTM 规范 —— 没有规范，同一个计划会裂成 source=Google/Google/gg 三行，量越小碎得越狠，
 *      报表不可信，接了 MMP 也只是把垃圾搬过去。
 *   ② 事件字典 —— 没有字典，purchase / pay / order_paid 三个事件名并存，ROAS 口径不一致，
 *      而且 MMP 后台要求按事件名配 postback（字典里的 mmp 映射就是为了让这一步变成填空）。
 *   ③ 服务端埋点 —— 客户端埋点会丢（被拦/被刷/关页即失）。对账需要的那一路必须是服务端发的，
 *      否则永远解释不清「差的那 8% 是丢的还是本来就没有」。
 *   ④ 双通道对账 —— 站内 vs MMP，把差异算成百分比并可归因到具体 imp_id，
 *      做到这一步才敢为 MMP 付费（不然是为一个无法验证的数字付钱）。
 *
 * 与既有模块的关系（不重复造轮子）：
 *   - MMP 接入（生成 Postback URL / router_token / 健康检查）在 mmp_hub.js，本模块不重复；
 *     这里做的是「接之前先把自己的地基打好」以及「接之后两边对不对得上」。
 *   - 记账仍然落在 conv_log（与 handleConv / mmp-postback 同一个事实源），
 *     本模块写进去的行标记 provider='site'，MMP 回传的行 provider='appsflyer' 等，
 *     两个通道同表不同 source，对账才有同一把尺子。
 *   - 去重纪律：同一次曝光只计一次转化。站内先落、MMP 后到（或反之），
 *     第二个通道到来时查到已有 conversion 则标 dup 不再入账 —— 否则双通道 = 双计，
 *     会直接把 ROAS 算高一倍，也会把 unpayable/impossible 数据灌进模型（记忆教训：对账差异 = 信任崩塌）。
 *
 * 隐私纪律（与 LTV / SDK 采集同一条）：
 *   subject_id（用户手机号/邮箱/设备 ID）一律【先加盐哈希再落库】，原值不写库；
 *   consent=false 时 props 丢弃（只留事件名 + 时间 + 哈希主体）。
 */
const crypto = require('crypto');

const SALT = process.env.ATTRIB_SUBJECT_SALT || 'applink-attrib-subject-salt';

// ══════════════════════════════════════════════════════════════════
// ① UTM 规范
// ══════════════════════════════════════════════════════════════════
// 规范不是为了好看，是为了【不裂】：UTM 大小写不敏感但 GA/报表敏感，
// 同一个值写成 Google / google / google-search 就是三行。
const UTM_REQUIRED = ['utm_source', 'utm_medium', 'utm_campaign'];
const UTM_OPTIONAL = ['utm_term', 'utm_content', 'utm_id'];
const UTM_VALUE_MAX = 64;
// 允许小写字母数字 + 下划线/连字符/点；禁止空格（空格在部分 MMP 后台会被截断成两段）
const UTM_VALUE_RE = /^[a-z0-9][a-z0-9._-]{0,63}$/;

// medium 受控词表：不在这张表里的 medium，一律给 warn 并给拼写建议 ——
// 为什么不直接拒绝：真实投放里有大量历史遗留投放豆腐块，硬拒绝会让治理做不下去；
// 但必须能一眼看出「这三个 medium 本该是同一个」。
const MEDIUM_ENUM = [
  'cpc', 'cpm', 'paid_social', 'paid_search', 'display', 'native', 'video', 'rewarded',
  'email', 'affiliate', 'referral', 'push', 'sms', 'partner', 'ai_placement', 'in_app', 'organic',
];

// 平台自定义参数：带 al_ 前缀，避免与广告主自有参数（甚至将来的标准参数）冲突
const PLATFORM_PARAMS = {
  al_imp: '曝光 ID（imp_id）：竞价侧下发的归因事实源，路由用',
  al_click: '平台点击 ID（click_id）：/click 生成，双通道对账的连接键',
  al_cid: '计划 ID（campaign_id）',
  al_pub: '媒体/流量方域名（publisher）',
  al_crid: '创意 ID（creative_id）',
  al_um: 'UTM 方案的哈希校验位（可选，用于识别链接是否被渠道方改写）',
};

// 第三方参数直通：这些是广告平台/媒体下发的 orig 值，必须原样透传到落地页，
// 否则 MMP（尤其 AppsFlyer 的 af_sub1-5、Google 的 gclid）拿不到自己的归因参数。
const PASSTHROUGH_PARAMS = [
  'af_click_lookback', 'af_sub1', 'af_sub2', 'af_sub3', 'af_sub4', 'af_sub5',
  'gclid', 'gbraid', 'wbraid', 'fbclid', 'ttclid', 'msclkid',
];

// MMP 侧宏：填进各家后台的「跟踪链接」里，投放时由本平台替换成真实值
const CLICK_MACROS = {
  '{AL_IMP}': '曝光 ID（imp_id）',
  '{AL_CLICK}': '平台点击 ID（click_id）',
  '{AL_CID}': '计划 ID',
  '{AL_PUB}': '媒体域名',
  '{AL_CRID}': '创意 ID',
  '{UTM_SOURCE}': 'UTM source（落在链接里的静态值）',
  '{UTM_CONTENT}': 'UTM content（创意/版位粒度）',
};

// URL 里不该出现的个人信息（放进链接 = 每次请求都把用户身份写进 CDN 与 MMP 日志）
const PII_PATTERNS = [
  { code: 'EMAIL', re: /[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}/i, msg: '疑似邮箱地址' },
  { code: 'PHONE', re: /(^|[^\d])1[3-9]\d{9}([^\d]|$)/, msg: '疑似中国大陆手机号' },
  { code: 'LONGNUM', re: /(^|[^\d])\d{15,19}([^\d]|$)/, msg: '疑似证件/卡号长数字串' },
];

function levenshtein(a, b) {
  const m = a.length, n = b.length;
  if (!m) return n;
  if (!n) return m;
  const dp = Array.from({ length: m + 1 }, (_, i) => [i].concat(new Array(n).fill(0)));
  for (let j = 0; j <= n; j++) dp[0][j] = j;
  for (let i = 1; i <= m; i++) {
    for (let j = 1; j <= n; j++) {
      dp[i][j] = Math.min(dp[i - 1][j] + 1, dp[i][j - 1] + 1, dp[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    }
  }
  return dp[m][n];
}

function suggestMedium(v) {
  const s = String(v || '').toLowerCase().trim();
  if (!s) return '';
  let best = '', bestD = 99;
  for (const m of MEDIUM_ENUM) {
    const d = levenshtein(s, m);
    if (d < bestD) { bestD = d; best = m; }
  }
  return bestD <= Math.max(2, Math.ceil(s.length / 3)) ? best : '';
}

/** UTM 值归一化：小写化、去空格、去多余符号。返回 { value, suggest } */
function normUtmValue(v) {
  const raw = String(v == null ? '' : v).trim();
  if (!raw) return { value: '', suggest: '' };
  const lower = raw.toLowerCase().replace(/\s+/g, '_');
  // 中文等非 ASCII：不静默改写（改写后广告主不认识自己的链接），给建议让人确认
  const hasNonAscii = /[^\x00-\x7f]/.test(lower);
  const suggest = hasNonAscii
    ? lower.replace(/[^\x00-\x7f]+/g, '').replace(/[^\w.-]/g, '_').replace(/_+/g, '_').replace(/^_|_$/g, '')
    : lower.replace(/[^\w.-]/g, '_').replace(/_+/g, '_').replace(/^_|_$/g, '').slice(0, UTM_VALUE_MAX);
  return { value: suggest, suggest: hasNonAscii ? suggest : '' };
}

/**
 * UTM 字典校验 + 归一化
 * @param {object} params 原始 query 对象（值可重复？这里按单值处理，重复由 parseUrl 检出）
 * @returns {{ok:boolean, errors:Array, warnings:Array, normalized:object, missing:string[], suggestions:object, passthrough:object}}
 */
function utmLint(params) {
  const p = params || {};
  const errors = [], warnings = [], suggestions = {}, normalized = {}, passthrough = {};
  const lowerKeyed = {};
  for (const k of Object.keys(p)) lowerKeyed[String(k).toLowerCase()] = p[k];

  for (const key of UTM_REQUIRED.concat(UTM_OPTIONAL)) {
    const raw = lowerKeyed[key];
    if (raw == null || String(raw).trim() === '') continue;
    const n = normUtmValue(raw);
    if (!n.value) continue;
    if (n.suggest) warnings.push({ field: key, code: 'NON_ASCII', msg: '含中文/非 ASCII 字符，建议改用：' + n.suggest, suggest: n.suggest });
    if (n.value.length > UTM_VALUE_MAX) {
      errors.push({ field: key, code: 'TOO_LONG', msg: '长度超过 ' + UTM_VALUE_MAX + '，请缩写' });
      continue;
    }
    if (!UTM_VALUE_RE.test(n.value)) {
      errors.push({ field: key, code: 'BAD_CHARS', msg: '只允许小写字母数字与 . _ -（禁止空格与特殊符号）' });
      continue;
    }
    normalized[key] = n.value;
  }

  const missing = UTM_REQUIRED.filter(k => !normalized[k]);
  for (const k of missing) errors.push({ field: k, code: 'REQUIRED', msg: '必填缺失（缺了它这条流量的来源就说不清）' });

  if (normalized.utm_medium && MEDIUM_ENUM.indexOf(normalized.utm_medium) < 0) {
    const s = suggestMedium(normalized.utm_medium);
    warnings.push({
      field: 'utm_medium', code: 'OUT_OF_VOCAB',
      msg: '不在受控词表内' + (s ? '，是否想填 ' + s + '？' : '（新增请先加入词表，否则报表会裂）'),
      suggest: s,
    });
    if (s) suggestions.utm_medium = s;
  }

  // PII 检查：UTM 会落到 CDN 日志 / MMP / 落地页三方，绝不能带个人信息
  for (const key of Object.keys(normalized)) {
    for (const pat of PII_PATTERNS) {
      if (pat.re.test(String(p[key]))) {
        errors.push({ field: key, code: 'PII_' + pat.code, msg: pat.msg + '：UTM 不允许携带个人信息，请改成自造 skill ID' });
      }
    }
  }

  for (const key of PASSTHROUGH_PARAMS) {
    if (lowerKeyed[key] != null && String(lowerKeyed[key]).trim() !== '') passthrough[key] = String(lowerKeyed[key]).trim().slice(0, 128);
  }

  return { ok: !errors.length, errors, warnings, normalized, missing, suggestions, passthrough };
}

/** 从完整 URL 里抽取 UTM（会检出重复同名参数 —— 重复会让取值随实现不同而不同） */
function utmParseUrl(url) {
  let u;
  try { u = new URL(String(url || '')); } catch (e) { return { ok: false, error: 'URL 无法解析：请以 https:// 开头' }; }
  if (!/^https?:$/.test(u.protocol)) return { ok: false, error: '只支持 http/https' };
  const dup = [];
  const params = {};
  u.searchParams.forEach((v, k) => {
    const key = String(k).toLowerCase();
    const all = u.searchParams.getAll(k);
    if (all.length > 1 && dup.indexOf(key) < 0) dup.push(key);
    params[key] = v;
  });
  const lint = utmLint(params);
  if (dup.length) {
    for (const d of dup) lint.errors.push({ field: d, code: 'DUPLICATE', msg: '同名参数出现多次（不同系统取值结果不一致）' });
    lint.ok = false;
  }
  return Object.assign({ ok: lint.ok, url: u.toString(), duplicates: dup }, lint);
}

/**
 * 生成投放链接
 * @param {object} o { target_url, source, medium, campaign, term, content, utm_id,
 *                     campaign_id, publisher, creative_id, wrap, base_url, extra, keep_params }
 * wrap=true（默认）：产出经过 /click 的追踪链接（登记点击 + 生成 click_id → 可打通后续 MMP 对账）
 * wrap=false：只把 UTM 拼到落地页（无法落点击/click_id，不建议用于效果投放）
 */
function utmBuild(o) {
  const opts = o || {};
  const target = String(opts.target_url || '').trim();
  if (!target) return { ok: false, error: 'target_url 必填（落地页地址）' };
  let tu;
  try { tu = new URL(target); } catch (e) { return { ok: false, error: 'target_url 不是合法 URL（需含 https://）' }; }
  if (!/^https?:$/.test(tu.protocol)) return { ok: false, error: 'target_url 只支持 http/https' };

  const lint = utmLint({
    utm_source: opts.source, utm_medium: opts.medium, utm_campaign: opts.campaign,
    utm_term: opts.term, utm_content: opts.content, utm_id: opts.utm_id,
  });
  if (!lint.ok && lint.errors.some(e => e.code === 'REQUIRED')) {
    return { ok: false, error: 'UTM 必填项缺失：' + lint.missing.join(', '), lint };
  }

  const targetUrl = new URL(tu.toString());
  for (const k of Object.keys(lint.normalized)) targetUrl.searchParams.set(k, lint.normalized[k]);
  for (const k of Object.keys(opts.passthrough || lint.passthrough || {})) {
    targetUrl.searchParams.set(k, String((opts.passthrough || lint.passthrough)[k]));
  }
  const extra = opts.extra || {};
  for (const k of Object.keys(extra)) targetUrl.searchParams.set(String(k).toLowerCase(), String(extra[k]).slice(0, 128));

  const base = String(opts.base_url || ('https://' + (process.env.INTEL_OUR_DOMAIN || 'dellai.xyz'))).replace(/\/+$/, '');
  const wrap = opts.wrap !== false;
  let tracking_url = targetUrl.toString();
  let click_wrapper = null;
  if (wrap) {
    const cw = new URL(base + '/click');
    cw.searchParams.set('u', targetUrl.toString());
    if (opts.campaign_id) cw.searchParams.set('cid', String(opts.campaign_id));
    if (opts.publisher) cw.searchParams.set('pub', String(opts.publisher));
    if (opts.creative_id) cw.searchParams.set('crid', String(opts.creative_id));
    cw.searchParams.set('impid', '{AL_IMP}');   // 竞价侧会把宏替换成真实 imp_id
    tracking_url = cw.toString();
    click_wrapper = tracking_url;
  }

  return {
    ok: true,
    tracking_url, target_url: targetUrl.toString(), click_wrapper, wrapped: wrap,
    utm: lint.normalized, warnings: lint.warnings, suggestions: lint.suggestions,
    click_id_note: wrap
      ? '经 /click 跳转：落地时生成 click_id 并回填到落地页的 al_click 参数，'
        + '后续服务端埋点/AppsFlyer 回传都以它为连接键（这也是将来和 MMP 对账的唯一可靠键）。'
      : '未经过 /click：没有 click_id，将来无法与 MMP 回传做逐条对账，只能对总数。',
    sdk_note: '落地页需把 al_click 透传到服务端（GET 参数或写入自家 cookie，二选一坚持一致），否则服务端埋点拿不到连接键、归因链断在落地页。',
  };
}

function utmSpec() {
  return {
    ok: true,
    dict_version: '1.0',
    required: UTM_REQUIRED,
    optional: UTM_OPTIONAL,
    medium_vocabulary: MEDIUM_ENUM,
    platform_params: PLATFORM_PARAMS,
    passthrough_params: PASSTHROUGH_PARAMS,
    macros: CLICK_MACROS,
    value_rule: {
      regex: String(UTM_VALUE_RE),
      max_len: UTM_VALUE_MAX,
      normalize: '小写化 + 空格转下划线；中文会被检出并给出 ASCII 建议（不静默改写，避免广告主不认识自己的链接）',
      forbidden: PII_PATTERNS.map(p => p.code + '：' + p.msg),
    },
    discipline: [
      'UTM 只写「渠道/计划/创意」维度，绝不写用户信息（手机号/邮箱/设备号会被写进 CDN 与 MMP 日志）',
      '同一字段大小写必须一致（Google / google 会裂成两行）',
      'medium 用受控词表里的词，新增需先在词表里登记（否则同一个意思会裂成多行）',
      '一次请求里同一 UTM 参数只能出现一次（重复时不同系统取值不一致）',
    ],
  };
}

// ══════════════════════════════════════════════════════════════════
// ② 事件字典
// ══════════════════════════════════════════════════════════════════
// 每个事件声明两件事，分开很重要：
//   conversion=true → 计入「转化数」（CPA/oCPI 的分子）
//   roas=true       → 计入「金额」（ROAS 的分子）
// install 是 conversion 不是 roas；purchase/subscribe 两者都是。
// MMP 后台配 postback 时要按事件名勾选，mmp 映射让这一步从「猜」变成「照抄」。
const EVENT_DICT = {
  version: '1.0',
  updated_at: '2026-10-21',
  events: {
    install:      { label: '安装', stage: 'acquisition', conversion: true, roas: false, required: [], optional: ['platform', 'app_version'], mmp: { appsflyer: 'install', adjust: 'install' } },
    signup:       { label: '注册', stage: 'activation',  conversion: true, roas: false, required: [], optional: ['channel'],              mmp: { appsflyer: 'af_complete_registration', adjust: 'signup' } },
    login:        { label: '登录/回访', stage: 'retention', conversion: false, roas: false, required: [], optional: [],                   mmp: {} },
    trial_start:  { label: '试用开始', stage: 'activation',  conversion: false, roas: false, required: [], optional: ['plan'],            mmp: { appsflyer: 'af_start_trial' } },
    add_payment:  { label: '绑定支付方式', stage: 'activation', conversion: false, roas: false, required: [], optional: [],               mmp: { appsflyer: 'af_add_payment_info' } },
    add_to_cart:  { label: '加购',   stage: 'activation',  conversion: false, roas: false, required: [], optional: ['sku'],              mmp: { appsflyer: 'af_add_to_cart' } },
    subscribe:    { label: '订阅',   stage: 'revenue',     conversion: true, roas: true,  required: ['value', 'currency'], optional: ['plan', 'period_days'], mmp: { appsflyer: 'af_subscribe' } },
    purchase:     { label: '付费/内购', stage: 'revenue',   conversion: true, roas: true,  required: ['value', 'currency'], optional: ['sku'],      mmp: { appsflyer: 'af_purchase', adjust: 'purchase' } },
    renew:        { label: '续费',   stage: 'revenue',     conversion: true, roas: true,  required: ['value', 'currency'], optional: ['period_days'], mmp: { appsflyer: 'af_renew' } },
    refund:       { label: '退款',   stage: 'revenue',     conversion: false, roas: true, negative: true, required: ['value', 'currency'], optional: [], mmp: { appsflyer: 'af_refund' } },
    level_up:     { label: '关键行为/关卡', stage: 'retention', conversion: false, roas: false, required: [], optional: ['level'],        mmp: { appsflyer: 'af_level_achieved' } },
    key_action:   { label: '自定义关键行为', stage: 'retention', conversion: false, roas: false, required: [], optional: ['action'],     mmp: {} },
    custom:       { label: '自定义事件', stage: 'other',     conversion: false, roas: false, required: [], optional: [],                  mmp: {} },
    // ── Web / AI 应用实际在埋的事件（2026-10-26 补录）────────────────────────
    // 断点：SDK 与免费工具一直在回传 page_view / generate_success / deep_unlock / share / return_d1，
    // 但这本「转化字典」里没有它们 → 建计划页选到的事件全部判 tier=unmapped，
    // 不计入转化数也不计入金额，广告主看到"报表有转化、ROAS 为 0"却查不出原因。
    // 补录后事件名与 event_dict.js（SDK 侧埋点字典）一致，两侧不再各说各话。
    page_view:        { label: '落地页到达', stage: 'activation', conversion: true,  roas: false, required: [], optional: ['url'],           mmp: {} },
    generate_success: { label: '生成成功（AI 工具）', stage: 'activation', conversion: true, roas: false, required: [], optional: ['tool'], mmp: {} },
    t2v_generate:     { label: '视频生成成功', stage: 'activation', conversion: true, roas: false, required: [], optional: ['tool'],      mmp: {} },
    deep_unlock:      { label: '深度解锁',   stage: 'retention',  conversion: true,  roas: false, required: [], optional: ['feature'],     mmp: {} },
    share:            { label: '分享',       stage: 'retention',  conversion: false, roas: false, required: [], optional: [],               mmp: {} },
    return_d1:        { label: '次日回访',   stage: 'retention',  conversion: true,  roas: false, required: [], optional: [],               mmp: {} },
    lead:             { label: '留资',       stage: 'activation', conversion: true,  roas: false, required: [], optional: ['form'],          mmp: {} },
  },
  // 路由的图片 map 与 appsflyer 事件名需要配套才能在 AF 后台勾选；上表已填各家默认名
  note: '未知事件默认允许入库但标 tier=unmapped（不静默丢弃，也不让它混进 ROAS 口径）；require_dictionary=1 时按 422 拒绝。',
};

const EVENT_NAME_RE = /^[a-z][a-z0-9_]{1,39}$/;

function eventDict() {
  return { ok: true, version: EVENT_DICT.version, updated_at: EVENT_DICT.updated_at, events: EVENT_DICT.events, note: EVENT_DICT.note };
}

/** 事件字典校验：返回 {ok, errors, warnings, def, tier} */
function validateEvent(payload) {
  const p = payload || {};
  const errors = [], warnings = [];
  const name = String(p.event || '').trim().toLowerCase();
  if (!name) errors.push({ field: 'event', code: 'REQUIRED', msg: 'event 必填' });
  else if (!EVENT_NAME_RE.test(name)) errors.push({ field: 'event', code: 'BAD_NAME', msg: '事件名只允许小写字母数字与下划线（1-40 字符）' });

  const def = EVENT_DICT.events[name] || null;
  const tier = def ? 'dict' : 'unmapped';
  if (!def) {
    warnings.push({
      field: 'event', code: 'UNKNOWN_EVENT',
      msg: '不在事件字典里：不会计入 ROAS 金额口径（避免不同叫法混算）。要计入请先在字典登记。',
    });
  } else {
    for (const req of (def.required || [])) {
      const v = p[req];
      if (v == null || String(v).trim() === '') {
        errors.push({ field: req, code: 'REQUIRED', msg: '事件 ' + name + ' 必填：' + req + '（缺了它 ROAS 会失真）' });
      }
    }
    if (def.roas && !(Number(p.value) > 0)) {
      warnings.push({ field: 'value', code: 'NO_VALUE', msg: '这是收入事件但没有 value/currency：只能算转化数，算不了 ROAS' });
    }
  }
  if (p.value != null && Number(p.value) !== 0 && !p.currency) {
    warnings.push({ field: 'currency', code: 'NO_CURRENCY', msg: '带了金额没带币种：按 1:1 近似处理并标 fx=assumed（跨币种结算不可这样用）' });
  }
  return { ok: !errors.length, errors, warnings, def, tier, event: name };
}

// 汇率：默认静态常量，明确标注【非实时】。跨境结算请接入银行/第三方实时汇率；
// 宁可写「按 1:1 近似 + fx=assumed」也不能假装自己有实时汇率 —— 假装看不见的错误最容易变成对外材料里的假数字。
const FX = {
  CNY: 1,
  USD: Number(process.env.ATTRIB_FX_USD_CNY || 7.1),
  HKD: Number(process.env.ATTRIB_FX_HKD_CNY || 0.91),
  EUR: Number(process.env.ATTRIB_FX_EUR_CNY || 7.7),
  JPY: Number(process.env.ATTRIB_FX_JPY_CNY || 0.047),
};
function fxToCny(value, currency) {
  const c = String(currency || '').trim().toUpperCase();
  const v = Number(value) || 0;
  if (!v) return { value_cny: 0, fx_source: 'none', currency: c || '' };
  if (!c) return { value_cny: +v.toFixed(4), fx_source: 'assumed_1to1', currency: '' };
  const r = FX[c];
  if (!r) return { value_cny: +v.toFixed(4), fx_source: 'unknown_currency_assumed_1to1', currency: c };
  return { value_cny: +(v * r).toFixed(4), fx_source: c === 'CNY' ? 'identity' : 'static_table', currency: c };
}

// ══════════════════════════════════════════════════════════════════
// 表结构与工具
// ══════════════════════════════════════════════════════════════════
let tablesEnsured = false;
async function ensureTables(pool) {
  if (tablesEnsured) return;
  const ignore = e => { if (!/exists|duplicate/i.test(e.message)) throw e; };
  // 点击 landing：UTM 在【点击发生时】冻结下来 —— 事后取浏览器里的参数是不可靠的。
  await pool.query(`CREATE TABLE IF NOT EXISTS attrib_click (
    id BIGINT AUTO_INCREMENT PRIMARY KEY,
    click_id VARCHAR(48) NOT NULL,
    imp_id VARCHAR(64) DEFAULT '',
    campaign_id INT DEFAULT 0,
    publisher VARCHAR(128) DEFAULT '',
    advertiser VARCHAR(128) DEFAULT '',
    creative_id VARCHAR(48) DEFAULT '',
    landing_url VARCHAR(1024) DEFAULT '',
    utm_source VARCHAR(64) DEFAULT '', utm_medium VARCHAR(64) DEFAULT '',
    utm_campaign VARCHAR(64) DEFAULT '', utm_term VARCHAR(64) DEFAULT '',
    utm_content VARCHAR(64) DEFAULT '', utm_id VARCHAR(64) DEFAULT '',
    passthrough TEXT, raw_query VARCHAR(1024) DEFAULT '',
    ip_hash VARCHAR(48) DEFAULT '', ua VARCHAR(255) DEFAULT '',
    consent TINYINT DEFAULT 1,
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    UNIQUE KEY uk_click (click_id), INDEX idx_imp (imp_id),
    INDEX idx_adv_time (advertiser, created_at), INDEX idx_utm (utm_source, utm_medium, utm_campaign)
  )`).catch(ignore);

  await pool.query(`CREATE TABLE IF NOT EXISTS attrib_event (
    id BIGINT AUTO_INCREMENT PRIMARY KEY,
    advertiser VARCHAR(128) DEFAULT '',
    app_id VARCHAR(64) DEFAULT '',
    subject_hash VARCHAR(80) DEFAULT '',
    event_key VARCHAR(64) NOT NULL,
    event VARCHAR(40) DEFAULT '',
    tier VARCHAR(16) DEFAULT 'dict',
    click_id VARCHAR(48) DEFAULT '',
    imp_id VARCHAR(64) DEFAULT '',
    campaign_id INT DEFAULT 0,
    publisher VARCHAR(128) DEFAULT '',
    value_cny DECIMAL(14,4) DEFAULT 0,
    currency VARCHAR(8) DEFAULT '',
    fx_source VARCHAR(32) DEFAULT '',
    conversion TINYINT DEFAULT 0,
    roas TINYINT DEFAULT 0,
    props TEXT, partner_used VARCHAR(24) DEFAULT '',
    consent TINYINT DEFAULT 1, source VARCHAR(16) DEFAULT 's2s',
    occurred_at DATETIME NULL, created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    UNIQUE KEY uk_event_key (event_key),
    INDEX idx_adv_time (advertiser, created_at),
    INDEX idx_imp (imp_id), INDEX idx_click (click_id), INDEX idx_event (event, created_at)
  )`).catch(ignore);

  await pool.query(`CREATE TABLE IF NOT EXISTS attrib_app (
    id BIGINT AUTO_INCREMENT PRIMARY KEY,
    advertiser VARCHAR(128) NOT NULL DEFAULT '',
    app_id VARCHAR(64) DEFAULT '',
    bundle VARCHAR(128) DEFAULT '',
    name VARCHAR(128) DEFAULT '',
    platform VARCHAR(16) DEFAULT '',
    track_key VARCHAR(48) NOT NULL DEFAULT '',
    enabled TINYINT DEFAULT 1,
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    UNIQUE KEY uk_track_key (track_key), INDEX idx_adv (advertiser)
  )`).catch(ignore);
  tablesEnsured = true;
}

function newClickId() { return 'ck_' + crypto.randomBytes(9).toString('hex'); }
function newTrackKey() { return 'tk_' + crypto.randomBytes(12).toString('hex'); }
function hashSubject(v) {
  const s = String(v || '').trim();
  if (!s) return '';
  return crypto.createHmac('sha256', SALT).update(s).digest('hex').slice(0, 40);
}
function hashIp(ip) {
  const s = String(ip || '').trim();
  if (!s) return '';
  return crypto.createHash('sha256').update(SALT + '|ip|' + s).digest('hex').slice(0, 32);
}
function cut(v, n) { return String(v == null ? '' : v).slice(0, n || 255); }

async function appByTrackKey(pool, key) {
  const k = String(key || '').trim().slice(0, 64);
  if (!k) return null;
  const [[row]] = await pool.query('SELECT * FROM attrib_app WHERE track_key=? AND enabled=1 LIMIT 1', [k]).catch(() => [[null]]);
  return row || null;
}

// ══════════════════════════════════════════════════════════════════
// ③ 点击登记（UTM 的落地点）+ 服务端埋点
// ══════════════════════════════════════════════════════════════════
/**
 * 登记一次点击
 * 为什么必须落库：UTM 在浏览器里“就在那儿”，但事后没人能证明它当时是什么；
 * 而“这个 click 带来了一笔收入”这句话，必须能追回到当时那套参数。
 */
async function ingestClick(pool, o, deps) {
  await ensureTables(pool);
  const opts = o || {};
  const clickId = newClickId();
  const target = String(opts.landing_url || opts.u || '').trim().slice(0, 1024);
  const parsed = target ? utmParseUrl(target) : { normalized: {}, passthrough: {}, errors: [], warnings: [] };
  const n = parsed.normalized || {};
  const ip = String(opts.ip || '').split(',')[0].trim();
  const impid = cut(opts.imp_id || opts.impid || '', 64);
  let campaignId = Number(opts.campaign_id || opts.cid) || 0;
  let publisher = cut(opts.publisher || opts.pub || '', 128);
  let advertiser = cut(opts.advertiser || '', 128);
  if (impid && (!campaignId || !publisher)) {
    const [[w]] = await pool.query('SELECT campaign_id, publisher FROM bid_win_log WHERE imp_id=? LIMIT 1', [impid]).catch(() => [[null]]);
    if (w) { campaignId = campaignId || Number(w.campaign_id) || 0; publisher = publisher || String(w.publisher || ''); }
  }
  if (campaignId && !advertiser) {
    const [[c]] = await pool.query('SELECT advertiser FROM adv_campaign WHERE id=? LIMIT 1', [campaignId]).catch(() => [[null]]);
    advertiser = (c && c.advertiser) || '';
  }
  try {
    await pool.query(
      `INSERT INTO attrib_click (click_id,imp_id,campaign_id,publisher,advertiser,creative_id,landing_url,
        utm_source,utm_medium,utm_campaign,utm_term,utm_content,utm_id,passthrough,raw_query,ip_hash,ua,consent)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      [clickId, impid, campaignId, publisher, advertiser, cut(opts.creative_id || opts.crid || '', 48), target,
        n.utm_source || '', n.utm_medium || '', n.utm_campaign || '', n.utm_term || '', n.utm_content || '', n.utm_id || '',
        JSON.stringify(parsed.passthrough || {}), cut(opts.raw_query || '', 1024), hashIp(ip), cut(opts.ua || '', 255),
        opts.consent === false ? 0 : 1]);
    // 点击也进 conv_log（与既有 ~4858 行口径一致），漏斗才有 click 这一层
    await pool.query('INSERT INTO conv_log (type,campaign_id,publisher,imp_id) VALUES (?,?,?,?)',
      ['click', campaignId || null, publisher, impid || clickId]).catch(() => {});
  } catch (e) { return { ok: false, error: e.message }; }
  return {
    ok: true, click_id: clickId, landing_url: target, imp_id: impid,
    campaign_id: campaignId, publisher, advertiser,
    utm: n, warnings: parsed.warnings || [], errors: parsed.errors || [],
    landing_hint: '跳转时会把 al_click=' + clickId + ' 带进落地页——落地页必须把它透传到服务端埋点，否则归因链断在这里。',
  };
}

/**
 * 服务端埋点入一次事件
 * 纪律：① 幂等（event_key 唯一，重放=同一条）
 *       ② subject_id 只存哈希
 *       ③ 双通道去重：同一 imp_id 已有 recipient 记账（无论来自站内还是 MMP）就不再写入 conv_log，只标 dup
 */
async function ingestEvent(pool, body, opts, deps) {
  await ensureTables(pool);
  const ctx = opts || {};
  const v = validateEvent(body);
  if (!v.ok) return { ok: false, errors: v.errors, warnings: v.warnings, status: 422 };
  const b = body || {};
  const consent = b.consent === false || b.consent === 0 ? 0 : 1;
  const def = v.def || {};
  const rawValue = Number(b.value) || 0;
  const money = fxToCny(rawValue, b.currency);
  const isRefund = !!def.negative;

  // 幂等键：客户端给了就用；没给就用「主体 + 事件 + 分钟 + 金额」自造（同一分钟内重复调用视为同一条）
  let eventKey = String(b.event_key || '').trim().slice(0, 64);
  const subjectHash = hashSubject(b.subject_id || b.subject || b.user_id || '');
  if (!eventKey) {
    const minute = Math.floor((Number(b.occurred_at) || Date.now()) / 60000);
    eventKey = crypto.createHash('sha256')
      .update([ctx.advertiser || '', subjectHash, b.app_id || '', v.event, Number(b.value) || 0, minute].join('|'))
      .digest('hex').slice(0, 32);
  }

  // 归因解析：优先 click_id → attrib_click；否则 imp_id → bid_win_log
  let clickRow = null, impId = cut(b.imp_id || b.impid || '', 64), campaignId = 0, publisher = '', utmObj = {};
  const clickId = cut(b.click_id || b.al_click || '', 48);
  if (clickId) {
    const [[r]] = await pool.query('SELECT * FROM attrib_click WHERE click_id=? LIMIT 1', [clickId]).catch(() => [[null]]);
    clickRow = r || null;
  }
  if (clickRow) {
    impId = impId || String(clickRow.imp_id || '');
    campaignId = Number(clickRow.campaign_id) || 0;
    publisher = String(clickRow.publisher || '');
    utmObj = {
      utm_source: clickRow.utm_source, utm_medium: clickRow.utm_medium, utm_campaign: clickRow.utm_campaign,
      utm_term: clickRow.utm_term, utm_content: clickRow.utm_content,
    };
  }
  if (!campaignId && impId) {
    const [[w]] = await pool.query('SELECT campaign_id, publisher FROM bid_win_log WHERE imp_id=? LIMIT 1', [impId]).catch(() => [[null]]);
    if (w) { campaignId = Number(w.campaign_id) || 0; publisher = String(w.publisher || ''); }
  }

  // 请求自带的 UTM（body.utm 对象或 url）优先于点击记录：允许广告主按最终触点覆盖
  let selfLint = null;
  if (b.utm && typeof b.utm === 'object') {
    selfLint = utmLint(b.utm);
    utmObj = Object.assign({}, utmObj, selfLint.normalized);
  } else if (b.url) {
    selfLint = utmParseUrl(b.url);
    utmObj = Object.assign({}, utmObj, (selfLint && selfLint.normalized) || {});
  }

  const now = new Date();
  const occurred = Number(b.occurred_at) ? new Date(Number(b.occurred_at)) : now;
  try {
    await pool.query(
      `INSERT IGNORE INTO attrib_event (advertiser,app_id,subject_hash,event_key,event,tier,click_id,imp_id,campaign_id,publisher,
        value_cny,currency,fx_source,conversion,roas,props,consent,source,occurred_at)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      [ctx.advertiser || '', cut(b.app_id || ctx.app_id || '', 64), subjectHash, eventKey, v.event, v.tier,
        clickId, impId, campaignId, publisher,
        isRefund ? -Math.abs(money.value_cny) : money.value_cny, money.currency, money.fx_source,
        def.conversion ? 1 : 0, def.roas ? 1 : 0,
        consent ? JSON.stringify(b.props || {}).slice(0, 4000) : '',
        consent, cut(b.source || 's2s', 16), occurred]);
  } catch (e) { return { ok: false, error: e.message, status: 500 }; }

  // ── 入账决策：conversion 事件才写 conv_log，且必须过「同曝光只计一次」闸门 ──
  let accounting = 'not_counted', dup = false, existing = null;
  if (def.conversion && (impId || clickId)) {
    const key = impId || clickId;
    const [[prev]] = await pool.query(
      "SELECT id,provider,event_name,amount FROM conv_log WHERE type='conversion' AND imp_id=? LIMIT 1", [key]).catch(() => [[null]]);
    if (prev) {
      dup = true; existing = { id: prev.id, provider: prev.provider || '', event_name: prev.event_name || '', amount_cny: +Number(prev.amount || 0).toFixed(4) };
      accounting = 'duplicate_not_counted';
    } else {
      await pool.query(
        "INSERT INTO conv_log (type,campaign_id,publisher,imp_id,amount,provider,event_name) VALUES ('conversion',?,?,?,?,?,?)",
        [campaignId || null, publisher, key, isRefund ? 0 : Math.abs(money.value_cny), 'site', v.event]).catch(() => {});
      accounting = 'counted';
      // 回流在线模型/素材 A/B（与 mmp-postback 同口径；失败不影响入账）
      try {
        const d = deps || {};
        if (d.metrics && d.metrics.incr) d.metrics.incr('conv');
        if (d.ml && d.ml.onConversion) d.ml.onConversion(key, Math.round((isRefund ? 0 : money.value_cny) * 1e6)).catch(() => {});
        if (d.bidModel && d.bidModel.trainConversion) d.bidModel.trainConversion(key).catch(() => {});
        if (d.creativeAb && d.creativeAb.bump) d.creativeAb.bump(key, 'conversions').catch(() => {});
      } catch (e) { /* 回流失败不影响事实源 */ }
    }
  } else if (def.conversion) {
    accounting = 'no_attribution_key';
  }

  return {
    ok: true, dup, event_key: eventKey, event: v.event, tier: v.tier, accounting, existing,
    merged_from: existing ? existing.provider : null,
    value_cny: isRefund ? -Math.abs(money.value_cny) : money.value_cny, currency: money.currency, fx_source: money.fx_source,
    attributed: { click_id: clickId, imp_id: impId, campaign_id: campaignId, publisher, has_click: !!clickRow },
    utm: utmObj,
    warnings: (v.warnings || []).concat((selfLint && selfLint.warnings) || []),
    explanations: {
      accounting: accounting === 'duplicate_not_counted'
        ? '同一曝光已有转化（来源 ' + (existing ? existing.provider : '?') + '）：双通道去重，不重复计数，避免 ROAS 虚高一倍'
        : (accounting === 'no_attribution_key'
          ? '未带 click_id/imp_id：事件已落 attrib_event 可用于漏斗，但不计入该计划的 CPA/ROAS（无法归因）'
          : '已入 conv_log（provider=site），并与 MMP 回传共用同一去重闸门'),
      fx: money.fx_source === 'assumed_1to1' || money.fx_source.indexOf('unknown') === 0
        ? '币种缺失或不在汇率表：按 1:1 近似，fx_source=' + money.fx_source + '（不可直接用于跨境结算口径）'
        : (money.fx_source === 'static_table' ? '使用静态汇率表（非实时汇率），用于报表口径，不用于财务结算' : ''),
    },
  };
}

// ══════════════════════════════════════════════════════════════════
// ④ 漏斗 / 双通道对账 / MMP 免费档用量
// ══════════════════════════════════════════════════════════════════
const FUNNEL_STEPS = ['impression', 'click', 'landing', 'event', 'revenue'];

/**
 * 漏斗：曝光 → 点击 → 落地到达 → 站内事件 → 收入事件
 * group_by=utm_source|utm_medium|utm_campaign|utm_content|click|<空>
 */
async function funnel(pool, opts) {
  await ensureTables(pool);
  const o = opts || {};
  const days = Math.max(1, Math.min(90, Number(o.days) || 7));
  const adv = String(o.advertiser || '').trim();
  const cid = Number(o.campaign_id) || 0;
  const groupBy = ['utm_source', 'utm_medium', 'utm_campaign', 'utm_content'].indexOf(o.group_by) >= 0 ? o.group_by : '';

  const campJoin = ' JOIN adv_campaign a ON a.id=x.campaign_id ';
  const advWhere = adv ? ' AND a.advertiser=? ' : '';
  const cidWhere = cid ? ' AND x.campaign_id=? ' : '';
  const argsOf = base => {
    const arr = [];
    if (adv) arr.push(adv);
    if (cid) arr.push(cid);
    arr.push(days);
    return arr;
  };

  const impressions = await (async () => {
    const [[r]] = await pool.query(
      'SELECT COUNT(*) n FROM bid_win_log x ' + campJoin +
      ' WHERE x.created_at >= NOW() - INTERVAL ? DAY' + advWhere + cidWhere, argsOf()).catch(() => [[{ n: 0 }]]);
    return Number(r.n) || 0;
  })();

  const clicks = await (async () => {
    const [[r]] = await pool.query(
      "SELECT COUNT(*) n FROM conv_log x " + campJoin +
      " WHERE x.type='click' AND x.created_at >= NOW() - INTERVAL ? DAY" + advWhere + cidWhere, argsOf()).catch(() => [[{ n: 0 }]]);
    return Number(r.n) || 0;
  })();

  const landings = await (async () => {
    const [[r]] = await pool.query(
      'SELECT COUNT(*) n FROM landing_view x ' + campJoin +
      ' WHERE x.created_at >= NOW() - INTERVAL ? DAY' + advWhere + cidWhere, argsOf()).catch(() => [[{ n: 0 }]]);
    return Number(r.n) || 0;
  })();

  const evRow = await (async () => {
    const whereAdv = adv ? ' advertiser=? AND ' : '';
    const args = [];
    if (adv) args.push(adv);
    if (cid) { }
    args.push(days);
    const [[r]] = await pool.query(
      'SELECT COUNT(*) n, COALESCE(SUM(roas=1),0) rev_n, COALESCE(SUM(roas=1 AND value_cny>0),0) pos_n, ' +
      'COALESCE(SUM(CASE WHEN roas=1 THEN value_cny ELSE 0 END),0) rev FROM attrib_event WHERE ' + whereAdv +
      ' created_at >= NOW() - INTERVAL ? DAY' + (cid ? ' AND campaign_id=' + Number(cid) : ''), args).catch(() => [[{}]]);
    return r || {};
  })();

  const steps = {
    impression: impressions, click: clicks, landing: landings,
    event: Number(evRow.n) || 0, revenue: Number(evRow.rev_n) || 0,
  };
  const rate = (a, b) => (b > 0 ? +(a / b).toFixed(4) : null);
  const out = {
    ok: true, days, advertiser: adv || '(全部)', campaign_id: cid || null, group_by: groupBy || 'none',
    steps,
    revenue: { events: Number(evRow.rev_n) || 0, positive_events: Number(evRow.pos_n) || 0, value_cny: +(Number(evRow.rev) || 0).toFixed(2) },
    rates: {
      ctr: rate(clicks, impressions), landing_rate: rate(landings, clicks),
      event_rate: rate(steps.event, landings), revenue_rate: rate(steps.revenue, steps.event),
    },
    groups: [],
    notes: [
      '曝光/点击/落地按 conv_log 与 landing_view 计（既有事实源），事件层按 attrib_event 计',
      'CTR = 点击/曝光；event_rate = 站内事件/落地到达（落地页到站内的转化能力）',
      groupBy ? '' : '加 group_by=utm_source|utm_medium|utm_campaign|utm_content 可以按投放维度拆漏斗',
    ].filter(Boolean),
  };

  if (groupBy) {
    let sql = 'SELECT ' + groupBy + ' AS g, COUNT(*) n, COALESCE(SUM(roas=1),0) rev_n, ' +
      'COALESCE(SUM(CASE WHEN roas=1 THEN value_cny ELSE 0 END),0) rev FROM attrib_event ' +
      'WHERE created_at >= NOW() - INTERVAL ? DAY';
    const args = [days];
    if (adv) { sql += ' AND advertiser=?'; args.push(adv); }
    if (cid) sql += ' AND campaign_id=' + Number(cid);
    sql += ' GROUP BY ' + groupBy + ' ORDER BY n DESC LIMIT 50';
    const [rows] = await pool.query(sql, args).catch(() => [[]]);
    out.groups = (rows || []).map(r => ({
      group: String(r.g || '(空)'), events: Number(r.n) || 0,
      revenue_events: Number(r.rev_n) || 0, value_cny: +(Number(r.rev) || 0).toFixed(2),
    }));
    const emptyGroups = out.groups.filter(g => g.group === '(空)').reduce((s, g) => s + g.events, 0);
    if (emptyGroups > 0) {
      out.notes.push('有 ' + emptyGroups + ' 条事件的 ' + groupBy + ' 为空 —— 归因参数没透传到落地页/服务端，这会直接导致该维度的量被分到「未标记」');
    }
  }
  return out;
}

const MMP_PLAN_ALERT = 0.7;
/**
 * MMP 套餐用量（先跑免费档，超了再付费）
 * ⚠ 口径纪律：各家的「conversion」定义与计费对象（是否含自然量/再归因/服务端事件）以官网与合同为准。
 *   这里的 used 是【本平台收到的回传条数】，是运维意义上的趋势参考，【不是账单依据】。
 */
const MMP_PLANS = {
  appsflyer: {
    plan: 'Zero（免费档）', monthly_included: 12000, unit: 'conversions',
    source: 'AppsFlyer 官网套餐页（Zero 档约 12,000 conversions/月）',
    checked_at: '2026-10-21',
    caution: 'AF 的计量口径以官网/合同为准；本处 used 是本平台收到的 postback 条数，仅作趋势参考，不是账单依据、不代表实收费用。',
    save_tactics: [
      '只把收入事件与关键漏斗事件配成 postback（install + purchase/subscribe），其余事件放平台站内',
      '测试事件务必带 test=1（本平台对合成 impid 单独落日志，不占正式口径）',
      '重复回传与失败重试用同一 event_key 幂等，别让重试放大用量',
      '超过 ~70% 时先把低频事件下掉或升级套餐，别等到被限流才处理',
    ],
  },
  adjust: {
    plan: '未核实（Adjust 公开套餐无明显免费档，需按商务口径确认）', monthly_included: null, unit: 'unknown',
    source: '未核实 —— 不要对外引用具体额度', checked_at: '2026-10-21',
    caution: '没有可引用的公开免费额度说明：以官网与实际商务报价为准。因其大型套餐透明度低，建议先用 AppsFlyer Zero 起量。',
    save_tactics: [],
  },
  singular: { plan: '未知', monthly_included: null, unit: 'unknown', source: '未核实', checked_at: '2026-10-21', caution: '未核实免费额度', save_tactics: [] },
};

async function planUsage(pool, opts) {
  await ensureTables(pool);
  const provider = String((opts && opts.provider) || 'appsflyer').toLowerCase();
  const plan = MMP_PLANS[provider] || MMP_PLANS.singular;
  const adv = String((opts && opts.advertiser) || '').trim();
  const nowD = new Date();
  const monthStart = nowD.getFullYear() + '-' + String(nowD.getMonth() + 1).padStart(2, '0') + '-01';
  const q = async (sql, args) => { try { const [[r]] = await pool.query(sql, args); return Number(Object.values(r || {})[0]) || 0; } catch (e) { return 0; } };
  const advWhere = adv ? ' AND advertiser=? ' : '';
  const a1 = adv ? [provider, adv] : [provider];
  const used = await q("SELECT COUNT(*) n FROM mmp_postback_log WHERE inbound=1 AND provider=? " + advWhere + " AND created_at >= ?", a1.concat([monthStart]));
  const conv = await q("SELECT COUNT(*) n FROM conv_log WHERE provider=? AND created_at >= ?", [provider, monthStart]);
  const included = plan.monthly_included;
  const pct = included ? +(used / included).toFixed(4) : null;
  return {
    ok: true, provider, month: monthStart.slice(0, 7), advertiser: adv || '(全部)',
    plan: plan.plan, unit: plan.unit, monthly_included: included,
    used_postbacks: used, counted_conversions: conv, usage_ratio: pct,
    alert: !included ? 'unknown_plan' : (pct >= 1 ? 'over_limit' : (pct >= 0.9 ? 'critical' : (pct >= MMP_PLAN_ALERT ? 'warn' : 'none'))),
    source: plan.source, checked_at: plan.checked_at, caution: plan.caution,
    advice: plan.monthly_included && pct != null && pct >= MMP_PLAN_ALERT
      ? '本月已用 ' + (pct * 100).toFixed(1) + '%，先按 save_tactics 降频；再涨就该考虑升级套餐（免费档不是容量规划）'
      : '免费档够用：重点是先把 UTM 与事件字典对齐，量起来再谈付费',
    save_tactics: plan.save_tactics,
  };
}

/**
 * 双通道对账：站内（attrib_event 的 conversion 事件）vs MMP（conv_log provider=xxx）
 * 连接键：imp_id（MMP 回传的 impid/clickid 落到 conv_log.imp_id）
 */
async function reconcile(pool, opts) {
  await ensureTables(pool);
  const o = opts || {};
  const days = Math.max(1, Math.min(90, Number(o.days) || 7));
  const adv = String(o.advertiser || '').trim();
  const provider = String(o.provider || '').trim();
  const limit = Math.max(5, Math.min(500, Number(o.limit) || 20));

  // A 通道：站内 conversion 事件
  let siteSql = 'SELECT imp_id, click_id, event, value_cny, created_at FROM attrib_event ' +
    'WHERE conversion=1 AND created_at >= NOW() - INTERVAL ? DAY';
  const siteArgs = [days];
  if (adv) { siteSql += ' AND advertiser=?'; siteArgs.push(adv); }
  siteSql += ' LIMIT 20000';
  const [siteRows] = await pool.query(siteSql, siteArgs).catch(() => [[]]);

  // B 通道：MMP 回传入账
  let mmpSql = "SELECT id, imp_id, event_name, amount, campaign_id, created_at FROM conv_log " +
    "WHERE type='conversion' AND provider<>'' AND provider<>'site' AND provider<>'skan' AND created_at >= NOW() - INTERVAL ? DAY";
  const mmpArgs = [days];
  if (provider) { mmpSql += ' AND provider=?'; mmpArgs.push(provider); }
  if (adv) {
    mmpSql += ' AND campaign_id IN (SELECT id FROM adv_campaign WHERE advertiser=?)';
    mmpArgs.push(adv);
  }
  mmpSql += ' LIMIT 20000';
  const [mmpRows] = await pool.query(mmpSql, mmpArgs).catch(() => [[]]);

  const siteMap = new Map();
  for (const r of (siteRows || [])) {
    const key = String(r.imp_id || r.click_id || '').trim();
    if (!key) continue;
    if (!siteMap.has(key)) siteMap.set(key, { key, event: r.event, value_cny: +Number(r.value_cny || 0).toFixed(4), at: r.created_at });
  }
  const mmpMap = new Map();
  for (const r of (mmpRows || [])) {
    const key = String(r.imp_id || '').trim();
    if (!key) continue;
    if (!mmpMap.has(key)) mmpMap.set(key, { key, event: r.event_name, value_cny: +Number(r.amount || 0).toFixed(4), at: r.created_at });
  }

  const both = [], siteOnly = [], mmpOnly = [];
  for (const [k, v] of siteMap) (mmpMap.has(k) ? both : siteOnly).push(v);
  for (const [k, v] of mmpMap) if (!siteMap.has(k)) mmpOnly.push(v);

  let siteRev = 0, mmpRev = 0, revDiffSum = 0, revDiffN = 0;
  for (const v of both) {
    const m = mmpMap.get(v.key);
    siteRev += v.value_cny; mmpRev += m.value_cny;
    const d = Math.abs(v.value_cny - m.value_cny);
    if (d > 0.005) { revDiffSum += d; revDiffN++; }
  }
  const union = both.length + siteOnly.length + mmpOnly.length;
  const matchRate = union > 0 ? +(both.length / union).toFixed(4) : null;
  const missingRate = union > 0 ? +((siteOnly.length + mmpOnly.length) / union).toFixed(4) : null;

  const causes = [];
  if (!siteMap.size && !mmpMap.size) causes.push({ code: 'NO_DATA', msg: '窗口内两个通道都没有数据：先跑一次带 utm 的点击 + 服务端埋点，再回来看这张表' });
  if (siteMap.size && !mmpMap.size) causes.push({ code: 'MMP_SILENT', msg: 'MMP 侧零回传：检查 MMP 后台 postback URL 是否粘贴、事件是否勾选、以及「点击回调」是否已配（没有点击回调 → AF 拿不到 click id → 无法回传带 impid 的转化）' });
  if (mmpMap.size && !siteMap.size) causes.push({ code: 'SITE_SILENT', msg: '站内零：服务端埋点没接或没带 click_id/imp_id（只有总数的、归因不了的进不了对账）' });
  if (siteOnly.length > mmpOnly.length) causes.push({ code: 'SITE_MORE', msg: '站内多于 MMP：常见原因是归因窗口不一致（MMP 窗口短 → 过期不算）、或事件名没映射上导致 MMP 没给你回传' });
  if (mmpOnly.length > siteOnly.length) causes.push({ code: 'MMP_MORE', msg: 'MMP 多于站内：常见是 MMP 计入了自然量/再归因，或站内埋点漏发了在服务端完成的那部分事件（例如后台发货、退款回调）' });
  if (revDiffN > 0) causes.push({ code: 'AMOUNT_DIFF', msg: '有 ' + revDiffN + ' 条金额不一致：通常是币种/含税口径不一致（一边含运费税、一边不含）或退款没回冲' });

  return {
    ok: true, days, advertiser: adv || '(全部)', provider: provider || '(全部 MMP)',
    window: { from_days_ago: days, join_key: 'imp_id' },
    counts: {
      site: siteMap.size, mmp: mmpMap.size, both: both.length,
      site_only: siteOnly.length, mmp_only: mmpOnly.length,
      union, match_rate: matchRate, mismatch_rate: missingRate,
    },
    revenue_cny: {
      site: +siteRev.toFixed(2), mmp: +mmpRev.toFixed(2),
      diff: +(Math.abs(siteRev - mmpRev)).toFixed(2),
      amount_mismatch_rows: revDiffN,
    },
    verdict: union === 0 ? 'no_data'
      : (missingRate != null && missingRate <= 0.05 ? 'green'
        : (missingRate != null && missingRate <= 0.2 ? 'amber' : 'red')),
    verdict_note: union === 0 ? '无数据：不可对外宣称「已对接 MMP」'
      : (missingRate != null && missingRate <= 0.05 ? '差异 ≤5%：两个通道可互为验证，可以开始用 MMP 数据做优化决策'
        : (missingRate != null && missingRate <= 0.2 ? '差异 5%–20%：可以做趋势判断，不适合作为结算/赔付口径（先按 cause 降噪，别急着加套餐）'
          : '差异 >20%：先修链路再谈 MMP —— 这时候买任何付费套餐都是在为不准确付费')) ,
    causes,
    samples: {
      site_only: siteOnly.slice(0, limit),
      mmp_only: mmpOnly.slice(0, limit),
      both_with_amount_diff: both.filter(v => Math.abs(v.value_cny - (mmpMap.get(v.key) || {}).value_cny) > 0.005).slice(0, limit)
        .map(v => ({ key: v.key, site_event: v.event, site_value_cny: v.value_cny, mmp_event: (mmpMap.get(v.key) || {}).event, mmp_value_cny: (mmpMap.get(v.key) || {}).value_cny })),
    },
    how_to_use: [
      '每天跑一次，把 mismatch_rate 记成时间序列 —— 连续低于 5% 才说明「MMP 数据可用」',
      'site_only 里的 imp_id 拿去查 mmp_postback_log（/api/mmp/postback-log）看是没收到还是收到了没匹配',
      'mmp_only 多半是窗口/自然量口径差：先与 MMP 后台的 reporting 对齐再怀疑平台',
    ],
  };
}

async function listEvents(pool, opts) {
  await ensureTables(pool);
  const o = opts || {};
  const limit = Math.max(1, Math.min(200, Number(o.limit) || 50));
  const args = [];
  let where = '1=1';
  if (o.advertiser) { where += ' AND advertiser=?'; args.push(String(o.advertiser)); }
  if (o.event) { where += ' AND event=?'; args.push(String(o.event)); }
  args.push(limit);
  const [rows] = await pool.query(
    'SELECT id,advertiser,app_id,event,tier,click_id,imp_id,campaign_id,publisher,value_cny,currency,fx_source,' +
    'conversion,roas,source,occurred_at,created_at FROM attrib_event WHERE ' + where + ' ORDER BY id DESC LIMIT ?', args).catch(() => [[]]);
  return rows || [];
}

async function upsertApp(pool, opts) {
  await ensureTables(pool);
  const o = opts || {};
  const advertiser = String(o.advertiser || '').trim();
  if (!advertiser) return { ok: false, error: 'advertiser 必填' };
  const name = String(o.name || '').trim().slice(0, 128);
  const bundle = String(o.bundle || '').trim().slice(0, 128);
  const appId = String(o.app_id || '').trim().slice(0, 64);
  const platform = String(o.platform || '').trim().slice(0, 16);
  try {
    // 同一个「广告主 + app_id + bundle」视为同一个应用：重复注册只更新，不产生第二个密钥
    const [[exist]] = await pool.query(
      'SELECT * FROM attrib_app WHERE advertiser=? AND app_id=? AND bundle=? LIMIT 1',
      [advertiser, appId, bundle]).catch(() => [[null]]);
    const rotate = o.rotate === 1 || o.rotate === true;
    if (exist && exist.id) {
      const key = rotate ? newTrackKey() : String(exist.track_key || newTrackKey());
      await pool.query('UPDATE attrib_app SET name=?, platform=?, track_key=?, app_id=?, bundle=?, enabled=1 WHERE id=?',
        [name || exist.name, platform || exist.platform, key, appId || exist.app_id, bundle || exist.bundle, exist.id]);
      return { ok: true, id: exist.id, track_key: key, rotated: !!rotate, advertiser, app_id: appId || exist.app_id };
    }
    const key = newTrackKey();
    const [r] = await pool.query(
      'INSERT INTO attrib_app (advertiser,app_id,bundle,name,platform,track_key) VALUES (?,?,?,?,?,?)',
      [advertiser, appId, bundle, name, platform, key]);
    return { ok: true, id: r && r.insertId, track_key: key, created: true, advertiser, app_id: appId };
  } catch (e) {
    // 唯一索引冲突等：提示轮转而不是报错发懵
    return { ok: false, error: e.message, hint: '同一 advertiser + app_id/bundle 已存在应用时，请加 rotate=1 轮转密钥' };
  }
}

async function listApps(pool, advertiser) {
  await ensureTables(pool);
  const args = [];
  let where = 'enabled=1';
  if (advertiser) { where += ' AND advertiser=?'; args.push(String(advertiser)); }
  const [rows] = await pool.query(
    'SELECT id,advertiser,app_id,bundle,name,platform,track_key,created_at FROM attrib_app WHERE ' + where + ' ORDER BY id DESC LIMIT 200', args).catch(() => [[]]);
  return (rows || []).map(r => Object.assign({}, r, {
    track_key_preview: r.track_key ? String(r.track_key).slice(0, 7) + '…' : '',
    track_key: undefined,
  }));
}

module.exports = {
  ensureTables, utmSpec, utmLint, utmParseUrl, utmBuild, normUtmValue, suggestMedium,
  MEDIUM_ENUM, UTM_REQUIRED, UTM_OPTIONAL, PASSTHROUGH_PARAMS, CLICK_MACROS,
  eventDict, validateEvent, EVENT_DICT, fxToCny,
  ingestClick, ingestEvent, funnel, reconcile, planUsage, listEvents, upsertApp, listApps,
  appByTrackKey, hashSubject, newClickId, newTrackKey, MMP_PLANS, FUNNEL_STEPS,
};
