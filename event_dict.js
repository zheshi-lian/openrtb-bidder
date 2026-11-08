/**
 * event_dict.js —— 需求 v1 · E3「业务事件字典（喂养 pLTV / 意图模型）」
 * ------------------------------------------------------------------------
 * 解决的问题（需求原文）：`/api/sdk/collect` 用官方 payload 正常（devices:1, events:4），
 * 但 bid 响应里 `ext.intent_rt=null` —— **采了没喂**。事件只是落进 sdk_event 的一堆
 * 字符串，竞价侧完全不消费，pLTV 与意图模型永远拿不到燃料。
 *
 * 本模块做三件事：
 *   ① 固化事件字典为【埋点契约】（不是观测清单）：每个事件声明
 *      意图权重 / 归属漏斗阶段 / 映射到竞价侧的关键词标签 / 是否转化事件。
 *      data_pipeline.js 的 /api/ops/event-dict 改为引用同一份字典（此前是硬编码数组副本）。
 *   ② 竞价侧消费：SDK 埋点后 1 分钟内，同一设备的 bid 响应 ext.intent_rt 非空。
 *      纪律：热路径不许每次打库 —— 按设备 30s 缓存 + 按媒体「是否有事件」5min 预热闸门，
 *      没有接 SDK 的媒体零开销。
 *   ③ 受众：按事件条件建受众（routes_audience.js），并能挂到计划上真拦截
 *      （否则又是一个"UI 里配了却拦不住"的死配置）。
 *
 * 隐私纪律（与 routes_sdk_collect 一致）：
 *   - 设备指纹只以加盐哈希（fpHash）参与匹配，原始指纹不落库、不出现在任何响应里；
 *   - intent 只带"标签"，不带事件明细与 props；
 *   - 请求无法归属到媒体（publisher 为空）时不消费事件 —— 拿不到采集方的同意上下文。
 */
const crypto = require('crypto');

// R7：CRM 人群包匹配复用 identity_graph 的 hashId（同一 HMAC 命名空间，ID 归一与竞价侧同源）
const identity = require('./identity_graph');
let _crmTableReady = false;

const SALT = process.env.SDK_COLLECT_SALT || 'applink-sdk-collect-salt';
/** 与 routes_sdk_collect 完全一致的哈希：两侧必须同盐，否则埋点与竞价永远对不上。 */
function fpHash(fp) {
  return crypto.createHmac('sha256', SALT).update(String(fp || '')).digest('hex').slice(0, 40);
}

/**
 * 事件字典（免费产品/AI 应用通用漏斗）。字段含义：
 *   label   —— 报表与文档里给人看的名字
 *   group   —— 漏斗阶段（funnel / monetization / growth / conversion）
 *   tags    —— 映射到竞价侧的「当下上下文关键词」（进 ctx.keywords，不写长期画像）
 *   intent  —— 意图强度 0~1，取同批事件里的最大值
 *   value   —— 是否金额事件（pLTV 分子候选）
 *   conversion —— 是否计为一次转化（受众/ROAS 口径）
 */
const EVENT_DICT = {
  tool_view:         { label: '打开工具',    group: 'funnel',       tags: ['tool', 'intent_weak'],   intent: 0.20, value: false, conversion: false },
  tool_submit:       { label: '提交任务',    group: 'funnel',       tags: ['tool', 'task_submitted'], intent: 0.55, value: false, conversion: false },
  tool_result:       { label: '拿到结果',    group: 'funnel',       tags: ['tool', 'task_completed'], intent: 0.50, value: false, conversion: false },
  paywall_view:      { label: '看到付费墙',  group: 'monetization', tags: ['paywall', 'intent_strong'], intent: 0.80, value: false, conversion: false },
  rewarded_start:    { label: '开始看激励',  group: 'monetization', tags: ['rewarded', 'ad_engaged'],  intent: 0.30, value: false, conversion: false },
  // 2026-11-08：与 growth_attrib.EVENT_DICT.events.rewarded_complete 对齐为 conversion=true
  // （那边 conversion=true 才会写 conv_log / 作为 LTV 标签源；此前两侧相反，埋点侧把它当非转化）。
  rewarded_complete: { label: '看完激励',    group: 'monetization', tags: ['rewarded', 'ad_completed'], intent: 0.30, value: false, conversion: true },
  // 2026-11-08 聚焦簇「漫剧 / 短剧」：与 growth_attrib 的转化字典同名同义，
  // 否则 SDK 埋点侧认不出 episode_*，回传会在转化字典里判 tier=unmapped。
  episode_unlock:    { label: '单集解锁',    group: 'monetization', tags: ['episode', 'unlocked'],      intent: 0.75, value: false, conversion: true },
  episode_purchase:  { label: '单集付费解锁', group: 'monetization', tags: ['episode', 'payer'],         intent: 0.90, value: true,  conversion: true },
  share:             { label: '分享',        group: 'growth',       tags: ['share', 'viral'],          intent: 0.40, value: false, conversion: false },
  // return_d1：与 growth_attrib 的转化字典同名同义（此前只在那边有、这边没有 →
  // 埋点侧不认识这个事件名，建计划侧却允许选它，两侧对不上）。
  return_d1:         { label: '次日回访',    group: 'growth',       tags: ['returning', 'retained'],    intent: 0.45, value: false, conversion: true },
  signup:            { label: '注册',        group: 'conversion',   tags: ['signup', 'activated'],     intent: 0.60, value: false, conversion: true },
  purchase:          { label: '付费',        group: 'conversion',   tags: ['purchase', 'payer'],       intent: 0.90, value: true,  conversion: true },
  // ── 产品内深度事件（2026-10-25 补录）────────────────────────────────
  // 断点：广告主建计划可选的转化事件（page_view/deep_unlock/generate_success/t2v_generate）
  // 此前不在字典里——事件采了也进不了意图/受众链路，"深度→转化"的数据飞轮少一段进料。
  // 补录后：同一份契约覆盖建计划枚举与 SDK 埋点；install 一并收录（App 类计划仍会用）。
  page_view:         { label: '落地页到达',  group: 'funnel',       tags: ['landing', 'arrived'],      intent: 0.15, value: false, conversion: true },
  deep_unlock:       { label: '深度解锁',    group: 'funnel',       tags: ['deep_engaged', 'feature_unlocked'], intent: 0.70, value: false, conversion: true },
  generate_success:  { label: '生成成功',    group: 'funnel',       tags: ['generation', 'task_completed'],     intent: 0.65, value: false, conversion: true },
  t2v_generate:      { label: '视频生成成功', group: 'funnel',      tags: ['video_generation', 'task_completed'], intent: 0.70, value: false, conversion: true },
  install:           { label: 'App 安装',    group: 'conversion',   tags: ['installed'],               intent: 0.90, value: false, conversion: true },
};
const EVENT_NAMES = Object.keys(EVENT_DICT);
const GROUP_LABEL = { funnel: '使用漏斗', monetization: '变现', growth: '传播', conversion: '转化' };

function isKnown(name) { return Object.prototype.hasOwnProperty.call(EVENT_DICT, String(name || '').toLowerCase()); }
function defOf(name) { return EVENT_DICT[String(name || '').toLowerCase()] || null; }

/** 事件名数组 → 竞价侧标签（去重、稳定排序） */
function tagsOf(names) {
  const out = new Set();
  (Array.isArray(names) ? names : [names]).forEach(n => {
    const d = defOf(n);
    if (d) d.tags.forEach(t => out.add(t));
  });
  return Array.from(out).sort();
}
/** 同批事件里的最大意图强度（不是求和：五个弱信号不该等于一个强信号） */
function intentScoreOf(names) {
  let mx = 0;
  (Array.isArray(names) ? names : [names]).forEach(n => {
    const d = defOf(n);
    if (d && d.intent > mx) mx = d.intent;
  });
  return mx;
}
/** 主题 = 出现事件数最多的漏斗阶段（平局取字典里更靠前的阶段，保证稳定） */
function topicOf(names) {
  const cnt = {};
  (Array.isArray(names) ? names : [names]).forEach(n => {
    const d = defOf(n);
    if (d) cnt[d.group] = (cnt[d.group] || 0) + 1;
  });
  const order = ['funnel', 'monetization', 'growth', 'conversion'];
  let best = '', bestN = 0;
  order.forEach(g => { if ((cnt[g] || 0) > bestN) { bestN = cnt[g]; best = g; } });
  return best;
}
/** 对外契约描述（文档 / 前端选择器 / 校验错误提示共用同一份，不复制） */
function describe() {
  return EVENT_NAMES.map(k => {
    const d = EVENT_DICT[k];
    return { event: k, label: d.label, group: d.group, group_label: GROUP_LABEL[d.group] || d.group,
      tags: d.tags.slice(), intent: d.intent, value_event: d.value, conversion_event: d.conversion };
  });
}

// ══════════════════════════════════════════════════════════════════════════
// 竞价侧消费（E3 核心）：设备近期事件 → 实时意图
// ══════════════════════════════════════════════════════════════════════════
let _pool = null;
function attachPool(p) { _pool = p || null; }

// sdk_event 的原索引是 (bundle,fp,created_at)：只按 fp 查时前导列缺失、索引失效 → 全表扫。
// 热路径查询必须走索引，故补一条 (fp, created_at)。幂等：MySQL 无 CREATE INDEX IF NOT EXISTS，
// 用 catch 忽略重名错误。
async function initTables() {
  if (!_pool) return;
  try {
    await _pool.query('ALTER TABLE sdk_event ADD INDEX idx_fp_created (fp, created_at)');
  } catch (e) { /* 1061 duplicate key name：已存在，正常 */ }
}

const FEED_ON = String(process.env.SDK_INTENT_FEED || '1') !== '0';
const HIT_TTL_MS = Math.max(0, Number(process.env.SDK_INTENT_TTL_MS || 30000));   // 命中缓存 30s
const MISS_TTL_MS = Math.max(0, Number(process.env.SDK_INTENT_MISS_TTL_MS || 10000)); // 空结果 10s
const WINDOW_MIN = Math.min(60, Math.max(1, Number(process.env.SDK_INTENT_WINDOW_MIN || 10)));
const PUBGATE_TTL_MS = 5 * 60 * 1000;
const MAX_CACHE = 50000;

const _hit = new Map();      // fp|publisher -> {ts, val}
const _pubGate = new Map();  // publisher -> {ts, has}

// ── P1 补遗（2026-10-27）：设备行为特征（喂 ml/feature_store，不新建管线）────────
// 此前 sdk_event 只有两个消费口：intent_rt（本模块 recentIntent）与受众规则（matchAudience）。
// 特征平台（ml/feature_store.js v3）的注册表里没有任何行为特征——"采了没喂"在模型层同样成立。
// 本查询供 bid_kernel 每请求取一次（设备级），60s 进程内缓存；只数事件，不碰内容。
const _behCache = new Map();   // fp|pub -> { v, exp }
async function deviceBehaviorOf(fp, publisher) {
  const key = String(fp || '') + '|' + String(publisher || '');
  if (!key.trim()) return null;
  const hit = _behCache.get(key);
  if (hit && hit.exp > Date.now()) return hit.v;
  let v = null;
  try {
    const [rows] = await _pool.query(
      'SELECT event, COUNT(*) n, COUNT(DISTINCT DATE(created_at)) days, ' +
      "TIMESTAMPDIFF(MINUTE, MAX(CASE WHEN event='purchase_intent' THEN created_at END), NOW()) pi_age_min " +
      'FROM sdk_event WHERE fp=? AND created_at > NOW() - INTERVAL 7 DAY GROUP BY event LIMIT 40', [String(fp || '')]).catch(() => [[]]);
    let ev7d = 0, days = 0, piRecent = 0;
    for (const r of rows || []) {
      ev7d += Number(r.n) || 0;
      days = Math.max(days, Number(r.days) || 0);
      if (String(r.event) === 'purchase_intent') piRecent = (Number(r.pi_age_min) <= 1440 && r.pi_age_min != null) ? 1 : 0;
    }
    v = { ev7d, days_active: days, pi_recent: piRecent };
  } catch (e) { v = null; }
  if (_behCache.size > 20000) _behCache.clear();   // 同 _set 的防膨胀纪律
  _behCache.set(key, { v, exp: Date.now() + 60000 });
  return v;
}

function _get(map, key, ttl) {
  const h = map.get(key);
  if (h && Date.now() - h.ts < ttl) return h.val;
  return undefined;
}
function _set(map, key, val) {
  if (map.size > MAX_CACHE) map.clear();   // 防止长期运行把内存吃满（fp 基数远大于 DAU）
  map.set(key, { ts: Date.now(), val });
}

/**
 * 该媒体是否真的在采事件。整个 E3 消费的前置闸门：
 * 没接 SDK 的媒体不该为「查一次空表」付一次数据库往返 —— 那是对所有老媒体的无差别加税。
 */
async function pubHasEvents(publisher) {
  const key = String(publisher || '').toLowerCase();
  if (!key) return false;
  const c = _get(_pubGate, key, PUBGATE_TTL_MS);
  if (c !== undefined) return c;
  let has = false;
  try {
    const [rows] = await _pool.query(
      'SELECT 1 AS x FROM sdk_event WHERE publisher=? AND created_at > NOW() - INTERVAL 7 DAY LIMIT 1', [key]);
    has = !!(rows && rows.length);
  } catch (e) { has = false; }
  _set(_pubGate, key, has);
  return has;
}

/**
 * 采集侧通知：该媒体刚写入了事件，立即置位「有事件」闸门。
 * 为什么必须主动通知：pubHasEvents 是个 5 分钟 TTL 的负缓存，用来让没接 SDK 的媒体
 * 在竞价热路径上零开销。但副作用是【媒体第一次埋点后，闸门最长 5 分钟仍认为它没接 SDK】
 * → E3 的验收口径「埋点后 1 分钟内 bid 响应 intent_rt 非空」在首次接入时必挂。
 * 采集成功后由 routes_sdk_collect 调这里，把 5 分钟的等待变成 0。
 */
function notePubEvents(publisher) {
  const key = String(publisher || '').toLowerCase();
  if (!key) return;
  _set(_pubGate, key, true);
}

/**
 * 取一台设备近 N 分钟的行为事件，折算成竞价侧可直接消费的意图对象。
 * 返回 null = 没有可用信号（调用方自然降级为普通上下文竞价，绝不影响出价本身）。
 * @param {string} fpHashVal  已哈希的设备指纹（绝不能传原始指纹）
 * @param {object} o          { publisher, bundle }
 */
async function recentIntent(fpHashVal, o) {
  if (!FEED_ON || !_pool || !fpHashVal) return null;
  const pub = String((o && o.publisher) || '').toLowerCase();
  // 归属不到媒体就不消费：拿不到采集方的同意上下文，不能拿别人采的信号来定向。
  if (!pub) return null;
  const ck = fpHashVal + '|' + pub;
  const hit = _get(_hit, ck, HIT_TTL_MS);
  if (hit !== undefined) return hit;
  const miss = _hit.get(ck);
  if (miss && Date.now() - miss.ts < MISS_TTL_MS && miss.val === null) return null;

  let val = null;
  try {
    if (await pubHasEvents(pub)) {
      const [rows] = await _pool.query(
        'SELECT event, COUNT(*) n, MAX(created_at) last_at FROM sdk_event WHERE fp=? AND publisher=? AND created_at > NOW() - INTERVAL ? MINUTE GROUP BY event ORDER BY n DESC LIMIT 20',
        [fpHashVal, pub, WINDOW_MIN]);
      const names = (rows || []).map(r => String(r.event || '').toLowerCase()).filter(isKnown);
      if (names.length) {
        const tags = tagsOf(names);
        val = {
          source: 'sdk_event',           // 与 intent_token 区分：谁提供的这个信号
          tags,
          topic: topicOf(names),
          intent: intentScoreOf(names),
          window_min: WINDOW_MIN,
          // 只回事件名与次数，不回 props、不回明细 —— 竞价响应是会被多方看到的
          events: (rows || []).filter(r => isKnown(r.event)).map(r => ({ event: String(r.event), n: Number(r.n) || 0 })),
          // 最近一次事件距今多久：报表/排障要能回答"为什么这次没吃到信号"
          freshness_ms: Math.max(0, Date.now() - new Date((rows || [])[0].last_at || Date.now()).getTime()),
        };
      }
    }
  } catch (e) { val = null; }   // 热路径绝不让查询异常打崩竞价
  _set(_hit, ck, val);
  return val;
}

// ══════════════════════════════════════════════════════════════════════════
// 受众匹配（事件条件 → 设备是否命中），供计划定向在热路径调用
// ══════════════════════════════════════════════════════════════════════════
const AUD_RULE_TTL_MS = 60 * 1000;
const AUD_MATCH_TTL_MS = 60 * 1000;
const _audMatch = new Map();  // audId|fp -> {ts,val}

const OPS = {
  gte:   (n, c) => n >= c,
  lte:   (n, c) => n <= c,
  eq:    (n, c) => n === c,
  never: (n) => n === 0,
};

/** 规则校验：事件必须来自字典，否则 400（不允许出现永远匹配不到的受众） */
function validateRules(rules, match) {
  const errs = [];
  const rs = Array.isArray(rules) ? rules : [];
  if (!rs.length) errs.push({ field: 'rules', reason: 'EMPTY', hint: '至少一条事件规则' });
  if (rs.length > 12) errs.push({ field: 'rules', reason: 'TOO_MANY', hint: '最多 12 条规则' });
  const m = String(match || 'all').toLowerCase();
  if (m !== 'all' && m !== 'any') errs.push({ field: 'match', reason: 'BAD_VALUE', hint: "match 只能是 all 或 any" });
  const out = [];
  rs.forEach((r, i) => {
    const ev = String((r && r.event) || '').toLowerCase().trim();
    if (!isKnown(ev)) {
      errs.push({ field: 'rules[' + i + '].event', reason: 'UNKNOWN_EVENT', value: ev,
        hint: '未知事件名；支持的事件：' + EVENT_NAMES.join(' / ') });
      return;
    }
    const op = String((r && r.op) || 'gte').toLowerCase();
    if (!OPS[op]) {
      errs.push({ field: 'rules[' + i + '].op', reason: 'BAD_OP', value: op, hint: 'op 只能是 gte / lte / eq / never' });
      return;
    }
    const days = Math.min(90, Math.max(1, Number((r && r.days) || 30)));
    const count = Math.max(0, Math.min(100000, Number((r && r.count) != null ? r.count : 1)));
    out.push({ event: ev, op, count, days });
  });
  return { ok: errs.length === 0, errors: errs, rules: out, match: m };
}

/** 把规则编译成 SQL：单条查询按 fp 取各事件计数，条件在 JS 里判（一次往返，不拼 HAVING） */
function ruleSql(rules) {
  const days = rules.reduce((a, r) => Math.max(a, r.days), 1);
  return {
    days,
    sql: 'SELECT event, COUNT(*) n FROM sdk_event WHERE fp=? AND created_at > NOW() - INTERVAL ? DAY GROUP BY event',
  };
}
/** 用事件计数判定是否命中受众 */
function evalRules(rules, match, counts) {
  const got = rules.map(r => OPS[r.op](Number(counts[r.event] || 0), r.count));
  return match === 'any' ? got.some(Boolean) : got.every(Boolean);
}

/**
 * 热路径受众判定。两级缓存：规则 60s + 设备结果 60s。
 * 未接 SDK 的媒体（pubHasEvents=false）一律返回 true（不拦）——
 * 没有数据就不能拦人，否则"配了受众 = 直接 0 曝光"，这正是 exclude_audience 吃过亏的地方。
 */
async function matchAudience(audId, fpHashVal, publisher, idReq) {
  const id = Number(audId) || 0;
  if (!id || !_pool || !fpHashVal) return true;
  const ck = id + '|' + fpHashVal;
  const c = _get(_audMatch, ck, AUD_MATCH_TTL_MS);
  if (c !== undefined) return c;
  let val = true;
  try {
    const [ar] = await _pool.query('SELECT rules, match_mode, bundles FROM adv_audience WHERE id=? AND status=1', [id]);
    const row = ar && ar[0];
    if (!row) { _set(_audMatch, ck, true); return true; }   // 受众被删/停用 → 不拦
    let rules = row.rules;
    if (typeof rules === 'string') { try { rules = JSON.parse(rules); } catch (e) { rules = []; } }
    // R7 CRM 人群包分支：rules=[{type:'crm_upload'}] → 当前请求设备的身份哈希解析出 canonical
    // → 成员表命中才放行。设备完全无可用标识 = 不命中（CRM 定向语义 = 只投名单内的人）；
    // 表缺失/查询异常按既有纪律 fail-open（不拦），绝不因受众故障拖垮竞价。
    if ((Array.isArray(rules) ? rules : []).some(r => r && r.type === 'crm_upload')) {
      try {
        if (!_crmTableReady) {
          await _pool.query(`CREATE TABLE IF NOT EXISTS adv_crm_member (
            id BIGINT AUTO_INCREMENT PRIMARY KEY, audience_id INT NOT NULL,
            advertiser VARCHAR(128) DEFAULT '', id_hash VARCHAR(96) DEFAULT '', id_type VARCHAR(24) DEFAULT '',
            canonical_id VARCHAR(80) DEFAULT '', created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
            INDEX idx_aud (audience_id), INDEX idx_canon (canonical_id))`).catch(() => {});
          _crmTableReady = true;
        }
        const hashes = [];
        const ids = (idReq && idReq.ids) || {};
        const pairs = [['idfa', ids.idfa], ['gaid', ids.gaid], ['ifa', ids.ifa], ['oaid', ids.oaid], ['android_id', ids.android_id], ['login_id', ids.login_id]];
        if (ids.email) pairs.push(['email_sha', ids.email]);
        if (ids.phone) pairs.push(['phone_sha', ids.phone]);
        pairs.forEach(([t, vv]) => { const h = identity.hashId(t, vv); if (h) hashes.push(h); });
        if (!hashes.length) { _set(_audMatch, ck, false); return false; }
        const [ih] = await _pool.query('SELECT canonical_id FROM identity_node WHERE id_hash IN (' + hashes.map(() => '?').join(',') + ') LIMIT 20', hashes).catch(() => [[]]);
        const cans = (ih || []).map(x => x.canonical_id).filter(Boolean);
        if (!cans.length) { _set(_audMatch, ck, false); return false; }
        const [mm] = await _pool.query('SELECT 1 AS hit FROM adv_crm_member WHERE audience_id=? AND canonical_id IN (' + cans.map(() => '?').join(',') + ') LIMIT 1', [id].concat(cans)).catch(() => [[]]);
        val = !!(mm && mm.length);
      } catch (e) { val = true; }
      _set(_audMatch, ck, val);
      return val;
    }
    const v = validateRules(rules, row.match_mode || 'all');
    if (!v.ok || !v.rules.length) { _set(_audMatch, ck, true); return true; }
    if (!(await pubHasEvents(publisher))) { _set(_audMatch, ck, true); return true; }
    const { days, sql } = ruleSql(v.rules);
    const [rows] = await _pool.query(sql, [fpHashVal, days]);
    const counts = {};
    (rows || []).forEach(r => { counts[String(r.event || '').toLowerCase()] = Number(r.n) || 0; });
    val = evalRules(v.rules, v.match, counts);
  } catch (e) { val = true; }
  _set(_audMatch, ck, val);
  return val;
}
/** 受众规则变更/删除后要立刻失效，否则改了定向 60s 内还在按老规则拦 —— 定向是广告主的钱 */
function invalidateAudience(audId) {
  const pfx = String(Number(audId) || 0) + '|';
  Array.from(_audMatch.keys()).forEach(k => { if (k.indexOf(pfx) === 0) _audMatch.delete(k); });
}

module.exports = {
  EVENT_DICT, EVENT_NAMES, GROUP_LABEL,
  fpHash, isKnown, defOf, tagsOf, intentScoreOf, topicOf, describe,
  attachPool, initTables, recentIntent, pubHasEvents, notePubEvents, deviceBehaviorOf,
  validateRules, ruleSql, evalRules, OPS,
  matchAudience, invalidateAudience,
  get feedOn() { return FEED_ON; },
  get windowMin() { return WINDOW_MIN; },
};
