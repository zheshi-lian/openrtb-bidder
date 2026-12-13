/**
 * routes_curve2_vlm.js —— 第二曲线实验模块 · AI 视觉复核员（现场可试）
 * ---------------------------------------------------------------
 * 为什么有这个模块（2026-12-13）：
 *   工作台此前只有一处真实 AI——值守指令台的意图解析（把一句话路由成抓图/云台）。
 *   引子页 ③-b 承诺的三件视觉能力（一句话规则 / 事件描述 / 误报复核）一件都没出场，
 *   事件全靠「灌入」生成。观众看到的是"AI 被讲述"，不是"AI 在判定"。
 *   本模块补的是链路的第一环：一张现场画面 + 一条规则 → 视觉模型实时判定
 *   → 违规则写入事件库 → 进台账 → 计入权益包用量与验收。判定是真的，后面的账才有意义。
 *
 * 边界（与页面口径一致）：
 *   · 专用模型做主干，视觉模型做增强：不替代烟火/安全帽这类封闭类别算法，管它们做不到的
 *     "任意一句话规则、当场判定、不用训练"。所以叫「复核员」，不叫「识别引擎」。
 *   · 原片不落库：画面只在内存里过一遍送给模型，服务器不写盘、不入库、不打日志；
 *     事件的 evidence_ref 记 live://，意思是"现场画面未留存"。
 *   · 不确定就说不确定：置信度不足判 uncertain 转人工，不生成事件——宁可少报，不硬编结论。
 *   · 演示阶段判定走云端视觉模型（替身）；真机阶段同一接口落到主机端侧推理，原片不出场地。
 *
 * 接入（.env；不配 = 功能整体关闭，前端卡片不显示）：
 *   VLM_MODEL          视觉模型名（必填，是总开关）。只配它时沿用 LLM_BASE_URL / LLM_API_KEY。
 *   VLM_BASE_URL       可选，OpenAI 兼容端点；VLM_API_KEY 可选，单独的 key。
 *   VLM_EXTRA_BODY_JSON 可选，厂商私有字段透传（如关思维链）。同端点时自动沿用 LLM_EXTRA_BODY_JSON。
 *   VLM_DEMO_CODE      可选，演示口令；配了则请求必须带同样的 code（公网页面防白嫖）。
 *   VLM_DAILY_CAP      可选，全站每日调用上限，默认 300。
 *   ⚠ 绝不能把图片回退给文本模型。实测现有端点收到 image_url 不报错、只是静默丢图
 *     （HTTP 200 + 15 个文本 token + 模型答"请提供图片"）。没有显式 VLM_MODEL 就不开。
 *
 * 挂载（routes_curve2_device.js）：require('./routes_curve2_vlm').register({ app, pool, security });
 *   ctx.transport 只给测试注入假的模型传输层；生产挂载不传，永远走真实模型。
 */
const crypto = require('crypto');

// 预设规则分两组（2026-12-13 用户问"这些监控摄像机都能做，优势在哪"后重排）：
//   LONGTAIL 按场景分组的长尾规则——传统算法每条都要采集、标注、训练、发版，这里是写一句话。
//            这是视觉模型真正胜过结构化的地方，卡片把它们当主演。
//   CLASSIC  封闭类别（安全帽/烟火/闯入…）——专用算法全天候、毫秒级、跑在端侧，做得比视觉模型好。
//            留着只当对照组，并演示"摄像机报警 → 视觉复核员看一眼"的分工。
// question 的问法统一是"违规是否发生"，verdict=violation 即"发生了"。
// tail = 这条规则传统结构化为什么难做（卡片上直接写给观众看）。措辞克制：区域 + 目标类的组合能近似不少条，
//        差别在"每条都要单独配、换店重来"，不是"做不了"。
// 事件类型统一走 vlm_rule：长尾规则没有对应的专用事件类型，日报/验收/权益包用量按通用类型计。
const SCENES = [
  { code: 'store_basic',     name: '门店' },
  { code: 'kitchen_mingchu', name: '餐饮后厨' },
  { code: 'factory_safety',  name: '工厂' },
  { code: 'warehouse_guard', name: '仓库' },
];
const LONGTAIL = [
  { id: 'hydrant',  pack: 'store_basic',     label: '物品挡住消火栓或灭火器', question: '画面中是否有物品堆放、倚靠或遮挡在消火栓、灭火器或其标识的正前方',
    tail: '结构化要先在每个消火栓前画一块区域、再配"物品滞留"；换一家店重画一遍' },
  { id: 'no_sign',  pack: 'store_basic',     label: '地面湿滑且没放警示牌',   question: '画面中地面是否有明显积水、潮湿反光或正在拖地，且附近没有放置"小心地滑"警示牌',
    tail: '要同时看"地面的状态"和"某样东西不在场"；不在场的东西没法画框' },
  { id: 'sit_exit', pack: 'store_basic',     label: '有人坐在安全出口处',     question: '画面中是否有人坐、躺或蹲在标有安全出口的门前或疏散通道上',
    tail: '"区域有人"做得到；"坐在出口标识下面"要把目标类别、姿态、标识三类条件配在一起' },
  { id: 'pet',      pack: 'kitchen_mingchu', label: '宠物进了后厨',           question: '画面中是否有猫、狗等宠物出现在厨房操作间内',
    tail: '要新增一个目标类别并下发到指定门店的指定摄像头，不采集样本训不出来' },
  { id: 'board',    pack: 'kitchen_mingchu', label: '生熟混用一块砧板',       question: '画面中是否可见生肉、生鱼等生鲜食材与熟食、即食食品放在同一块砧板或台面上',
    tail: '靠生、熟两类食材在画面里的相对位置判断，不是"有没有"而是"挨不挨着"' },
  { id: 'climb',    pack: 'factory_safety',  label: '登高作业下方无人扶梯',   question: '画面中是否有人站在梯子、脚手架或其它登高物上作业，而地面附近没有其他人扶持或监护',
    tail: '"有人"加"梯子"加"旁边没人"，三个条件里有一个是否定条件' },
  { id: 'forklift', pack: 'warehouse_guard', label: '货物挡住叉车行驶路线',   question: '画面中叉车行驶的通道上是否堆放了托盘、纸箱等货物',
    tail: '叉车路线随仓库布局变，每换一个仓要重新画区域' },
  { id: 'tilt',     pack: 'warehouse_guard', label: '堆垛明显倾斜或货物掉落', question: '画面中的托盘堆垛是否明显倾斜、错位，或有货物掉落在地面',
    tail: '判断的是"歪没歪"这种状态，不是目标在不在' },
];
LONGTAIL.forEach(r => { r.event_type = 'vlm_rule'; });
const CLASSIC = [
  { id: 'helmet',    label: '有人没戴安全帽',       pack: 'factory_safety',  event_type: 'helmet_missing',     question: '画面中是否有可见人员没有佩戴安全帽' },
  { id: 'mask_hat',  label: '有人没戴口罩或工作帽', pack: 'kitchen_mingchu', event_type: 'kitchen_compliance', question: '画面中是否有可见人员没有佩戴口罩，或没有佩戴工作帽' },
  { id: 'smoke',     label: '有烟火或有人吸烟',     pack: 'kitchen_mingchu', event_type: 'smoke_fire',         question: '画面中是否有明火、烟雾，或有人正在吸烟' },
  { id: 'phone',     label: '有人在玩手机',         pack: 'store_basic',     event_type: 'vlm_rule',           question: '画面中是否有在岗人员正在使用手机' },
  { id: 'blocked',   label: '通道被物品占用',       pack: 'warehouse_guard', event_type: 'cargo_zone_anomaly', question: '画面中的通道或出入口是否被物品占用、堵塞' },
  { id: 'intrusion', label: '有人闯入',             pack: 'factory_safety',  event_type: 'zone_intrusion',     question: '画面中是否有人进入了本应无人的区域' },
  { id: 'on_duty',   label: '岗位无人',             pack: 'store_basic',     event_type: 'cashier_absent',     question: '画面中的服务台或值守岗位是否没有人' },
];
const ALL = LONGTAIL.concat(CLASSIC);
const CUSTOM = { id: 'custom', label: '自定义规则', event_type: 'vlm_rule' };
const CUSTOM_SCENE = 'store_basic';                       // 自定义规则没选场景时进门店包
const sceneOf = (code) => SCENES.find(x => x.code === String(code || '')) || null;
const VERDICTS = ['violation', 'pass', 'uncertain'];

// 与计费阶梯卡「文搜 / 深度解释」同一档的内部结算权重（不是对外价签，见 routes_curve2_device.js FEES 注释）
const VLM_WEIGHT = 0.15;
// 置信度门槛：模型自报的 confidence 偏乐观，这一刀是服务器的，不靠模型自觉
const MIN_CONFIDENCE = 0.6;
const MAX_IMAGE_BYTES = 2 * 1024 * 1024;
// 单 IP 频率：跨场景演示要在几分钟内连判十来条规则（4 个场景 × 2–3 条 + 观众现场出题），
// 每分钟 6 次在 2026-12-13 实测时第 7 次就被拦，所以放到 20；每日与全站日上限照旧兜底。
const IP_PER_MIN = 20, IP_PER_DAY = 100;
const CUSTOM_MAX = 60;

function cfg() {
  const llmBase = String(process.env.LLM_BASE_URL || '').replace(/\/$/, '');
  const base = (process.env.VLM_BASE_URL || llmBase).replace(/\/$/, '');
  const key = process.env.VLM_API_KEY || process.env.LLM_API_KEY || '';
  const model = String(process.env.VLM_MODEL || '').trim();
  // 同一端点时沿用文本模型的请求补丁（如关思维链）：思考模型会把 token 预算吃光、正文恒为空。
  // 换了端点就不继承——厂商私有字段各家不同，带到别家只会 400。
  let extraBody = null;
  const raw = process.env.VLM_EXTRA_BODY_JSON || (base && base === llmBase ? process.env.LLM_EXTRA_BODY_JSON : '');
  if (raw) { try { extraBody = JSON.parse(raw); } catch (e) { console.error('[curve2_vlm] *_EXTRA_BODY_JSON 非法 JSON, 忽略:', e.message); } }
  return {
    base, key, model, extraBody,
    configured: !!(base && key && model),
    locked: !!process.env.VLM_DEMO_CODE,
    timeoutMs: Math.max(5000, Number(process.env.VLM_TIMEOUT_MS) || 30000),
  };
}

const SYS = [
  '你是安防值守的视觉复核员。给你一张现场画面和一条待复核的规则，你只依据画面里看得见的内容判断。',
  '纪律：',
  '1. 只描述看得见的事实。看不清、被遮挡、画面与规则无关，或者规则成立与否无法从画面判断（例如需要知道区域属性、时段、身份），一律判 uncertain，绝不猜测或编造。',
  '2. 不识别人脸身份；tags 里不要出现可识别具体个人的内容。',
  '3. 只输出一个 JSON 对象，不要输出任何其它文字，不要用代码块。',
  '字段：',
  '{"observed":"一句话客观描述画面里有什么（40字内）",',
 ' "facts":["画面里可见的每个目标，写成 目标+属性 的短标签（如 穿蓝工装的人 / 黄色纸箱 / 消火栓），最多8个；只列目标，不写关系",',
 ' "verdict":"violation|pass|uncertain",',
 ' "confidence":0到1之间的小数,',
 ' "evidence":"判定依据，必须写出与规则有关的目标之间的关系或状态（如 纸箱堆在消火栓正前方），不能只重复目标（60字内）",',
  ' "tags":["3到6个可用于检索的短标签"],',
  ' "suggestion":"给店主的处置建议（40字内）；pass 或 uncertain 时写 无需处置"}',
  'verdict 含义：violation=画面显示规则描述的情况发生了；pass=画面显示没有发生；uncertain=看不清或无法判断。',
].join('\n');

function buildBody(c, question, imageDataUri) {
  const body = {
    model: c.model,
    temperature: 0.1,
    max_tokens: 900,
    messages: [
      { role: 'system', content: SYS },
      { role: 'user', content: [
        { type: 'text', text: '待复核规则：' + question + '\n请直接输出 JSON。' },
        { type: 'image_url', image_url: { url: imageDataUri } },
      ] },
    ],
  };
  if (c.extraBody) Object.assign(body, c.extraBody);
  return body;
}

// ── 模型输出 → 判定（纯函数，便于单测）────────────────────────────────────
function parseVerdict(content) {
  let s = String(content || '').trim();
  if (!s) return null;
  s = s.replace(/^```[a-z]*\s*/i, '').replace(/```\s*$/, '').trim();
  const a = s.indexOf('{'), b = s.lastIndexOf('}');
  if (a < 0 || b <= a) return null;
  const core = s.slice(a, b + 1);
  try { return JSON.parse(core); } catch (e) { /* 落到容错 */ }
  // 容错：全角引号 / 尾逗号（部分模型在中文提示下会混用）
  try { return JSON.parse(core.replace(/[“”]/g, '"').replace(/,\s*([}\]])/g, '$1')); } catch (e) { return null; }
}

function normalize(raw, minConfidence) {
  const min = Number.isFinite(minConfidence) ? minConfidence : MIN_CONFIDENCE;
  const r = raw && typeof raw === 'object' ? raw : {};
  let verdict = String(r.verdict || '').trim().toLowerCase();
  if (VERDICTS.indexOf(verdict) < 0) verdict = 'uncertain';
  let confidence = Number(r.confidence);
  if (!Number.isFinite(confidence)) confidence = 0;
  if (confidence > 1) confidence = confidence / 100;   // 模型给成百分制时按百分制理解
  confidence = Math.min(1, Math.max(0, confidence));
  const downgraded = verdict !== 'uncertain' && confidence < min;
  if (downgraded) verdict = 'uncertain';
  const str = (v, n) => String(v == null ? '' : v).replace(/\s+/g, ' ').trim().slice(0, n);
  const tags = Array.isArray(r.tags) ? r.tags.map(t => str(t, 12)).filter(Boolean).slice(0, 6) : [];
  // model_verdict 留着模型的原判：被门槛降级时前端能如实展示"原判违规、置信度不足，已降级"，
  // 而不是只给一个"不确定"让人猜是模型说的还是服务器拦的。
  return {
    observed: str(r.observed, 80), verdict, confidence: +confidence.toFixed(2),
    model_verdict: str(r.verdict, 20).toLowerCase(),
    evidence: str(r.evidence, 120), tags, suggestion: str(r.suggestion, 80), downgraded,
    // facts 是"标签层"：只有目标与属性，没有关系。卡片把它和 evidence 并排放，说明标签给不出判定
    facts: (Array.isArray(r.facts) ? r.facts : []).map(f => str(f, 16)).filter(Boolean).slice(0, 8),
  };
}

// ── 真实模型传输层 ────────────────────────────────────────────────────────
async function callModel({ cfg: c, question, imageDataUri }) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), c.timeoutMs);
  const t0 = Date.now();
  try {
    const r = await fetch(`${c.base}/chat/completions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${c.key}` },
      body: JSON.stringify(buildBody(c, question, imageDataUri)),
      signal: ctrl.signal,
    });
    const text = await r.text();
    if (!r.ok) { const err = new Error('VLM_HTTP_' + r.status); err.detail = text.replace(/\s+/g, ' ').slice(0, 200); throw err; }
    let j = null; try { j = JSON.parse(text); } catch (e) { const err = new Error('VLM_BAD_ENVELOPE'); throw err; }
    const msg = j && j.choices && j.choices[0] && j.choices[0].message;
    let content = msg ? msg.content : '';
    if (Array.isArray(content)) content = content.map(p => (p && (p.text || p.content)) || '').join('');
    const u = (j && j.usage) || {};
    return {
      content: String(content || ''), ms: Date.now() - t0,
      usage: { prompt_tokens: Number(u.prompt_tokens) || 0, completion_tokens: Number(u.completion_tokens) || 0 },
    };
  } finally { clearTimeout(timer); }
}

// ── 护栏：调用计数（全站每日上限 + 单 IP 频率）──────────────────────────────
// L 是运行期可调的限额对象：生产用默认值；测试通过 _internals.L 调小来验证限额分支。
const L = { ipPerMin: IP_PER_MIN, ipPerDay: IP_PER_DAY };
const counter = { day: '', calls: 0 };
const perIp = new Map();
function resetState() { counter.day = ''; counter.calls = 0; perIp.clear(); breaker.failures = 0; breaker.until = 0; ensureLedger.ready = false; }
function dayKey() { return new Date(Date.now() - new Date().getTimezoneOffset() * 60000).toISOString().slice(0, 10); }
function localNow() { return new Date(Date.now() - new Date().getTimezoneOffset() * 60000).toISOString().slice(0, 19).replace('T', ' '); }
function dailyCap() { return Math.max(1, Number(process.env.VLM_DAILY_CAP) || 300); }
// 每一次对模型的请求都先计数（失败也花钱），再发请求。admit 管首次准入，
// 解析失败后的那次重试同样要钱，走 spend 单独计入全站日上限。
function admit(ip) {
  const day = dayKey(), now = Date.now();
  if (counter.day !== day) { counter.day = day; counter.calls = 0; }
  if (counter.calls >= dailyCap()) return 'VLM_DAILY_CAP';
  let s = perIp.get(ip);
  if (!s || s.day !== day) { s = { day, dayCalls: 0, recent: [] }; perIp.set(ip, s); }
  s.recent = s.recent.filter(t => now - t < 60000);
  if (s.recent.length >= L.ipPerMin || s.dayCalls >= L.ipPerDay) return 'VLM_RATE_LIMITED';
  if (perIp.size > 5000) perIp.clear();
  s.recent.push(now); s.dayCalls++; counter.calls++;
  return null;
}
function spend() { if (counter.day !== dayKey()) counter.calls = 0; counter.calls++; }

// 连续失败熔断：端点挂了就直说不可用，不让演示者对着转圈等 30 秒
const breaker = { failures: 0, until: 0 };

function sanitizeQuestion(q) {
  return String(q == null ? '' : q).replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, CUSTOM_MAX);
}

function checkImage(image) {
  const m = /^data:image\/(jpeg|jpg|png|webp);base64,([A-Za-z0-9+/=]+)$/.exec(String(image || ''));
  if (!m) return { error: 'VLM_IMAGE_INVALID' };
  const bytes = Math.floor(m[2].length * 3 / 4);
  if (bytes < 1024) return { error: 'VLM_IMAGE_TOO_SMALL' };
  if (bytes > MAX_IMAGE_BYTES) return { error: 'VLM_IMAGE_TOO_LARGE' };
  return { bytes, sha: crypto.createHash('sha256').update(m[2]).digest('hex').slice(0, 16) };
}

function sameCode(a, b) {
  const ha = crypto.createHash('sha256').update(String(a)), hb = crypto.createHash('sha256').update(String(b));
  return crypto.timingSafeEqual(ha.digest(), hb.digest());
}

const LEDGER_DDL = `CREATE TABLE IF NOT EXISTS curve2_device_call (
  id BIGINT AUTO_INCREMENT PRIMARY KEY,
  device VARCHAR(64) DEFAULT '', device_label VARCHAR(64) DEFAULT '',
  capability VARCHAR(32) DEFAULT '', params VARCHAR(255) DEFAULT '',
  result VARCHAR(255) DEFAULT '', fee_cny DECIMAL(10,4) DEFAULT 0,
  audit VARCHAR(32) DEFAULT '正常', source VARCHAR(32) DEFAULT '值守指令台',
  created_at DATETIME DEFAULT CURRENT_TIMESTAMP
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`;

async function ensureLedger(pool) {
  if (ensureLedger.ready) return;
  await pool.query(LEDGER_DDL);
  // 门店列由 routes_curve2_device.js 负责补；这里兜一次，防止复核请求先于设备请求到达时列还不存在
  try { await pool.query("ALTER TABLE curve2_device_call ADD COLUMN store VARCHAR(64) DEFAULT '' AFTER device_label"); } catch (e) { /* 列已存在 */ }
  ensureLedger.ready = true;
}

/**
 * 一次复核的全流程。返回 { status, json }；不抛错，调用方直接回给前端。
 * deps.EV = smb_event 模块；deps.transport 可选（测试注入）。
 */
async function review(deps, body, ip) {
  const { pool, EV } = deps;
  const transport = deps.transport || callModel;
  const c = cfg();
  const b = body || {};
  const store = sanitizeQuestion(b.store).slice(0, 40);
  if (!c.configured) {
    return { status: 503, json: { ok: false, reason: 'VLM_NOT_CONFIGURED', hint: '未配置视觉模型：请在 .env 设置 VLM_MODEL（及其端点与 key）后重启。' } };
  }
  // 校验顺序：配置 → 口令 → 入参 → 熔断/限额。入参不合法的请求不打模型、也不占额度。
  if (c.locked && !sameCode(b.code, process.env.VLM_DEMO_CODE)) {
    return { status: 403, json: { ok: false, reason: b.code ? 'VLM_CODE_INVALID' : 'VLM_CODE_REQUIRED', hint: '需要演示口令。' } };
  }
  if (!store) return { status: 400, json: { ok: false, reason: 'VLM_STORE_REQUIRED', hint: '请填写门店名（事件要落到哪家店）。' } };

  // 规则：长尾预设 id、传统对照组 id，或 custom + 一句话 + 场景（场景决定事件进哪个场景包）
  let rule, question, scene;
  if (String(b.rule || '') === CUSTOM.id) {
    question = sanitizeQuestion(b.custom);
    if (question.length < 2) return { status: 400, json: { ok: false, reason: 'VLM_RULE_REQUIRED', hint: '请写一句 2–60 字的规则。' } };
    scene = sceneOf(b.scene) || sceneOf(CUSTOM_SCENE);
    rule = Object.assign({}, CUSTOM, { pack: scene.code, question });
  } else {
    rule = ALL.find(r => r.id === String(b.rule || ''));
    if (!rule) return { status: 400, json: { ok: false, reason: 'VLM_RULE_UNKNOWN', hint: '未知规则。' } };
    question = rule.question;
    scene = sceneOf(rule.pack);
  }

  const img = checkImage(b.image);
  if (img.error) return { status: 400, json: { ok: false, reason: img.error, hint: '图片需为 JPEG/PNG/WebP，且不超过 2MB。' } };

  if (Date.now() < breaker.until) {
    return { status: 503, json: { ok: false, reason: 'VLM_UNAVAILABLE', hint: '视觉模型连续失败，已暂停 2 分钟后自动重试。' } };
  }
  const limited = admit(ip);
  if (limited) {
    return { status: 429, json: { ok: false, reason: limited, hint: limited === 'VLM_DAILY_CAP' ? '今日演示调用额度已用完。' : '调用过于频繁，请稍后再试。' } };
  }

  // ── 真实推理（解析失败重试一次；HTTP 失败不重试，交给熔断）──
  let out = null, ms = 0, usage = null, tries = 0, lastErr = null;
  for (let i = 1; i <= 2; i++) {
    if (i > 1) spend();
    tries = i;
    try {
      const r = await transport({ cfg: c, question, imageDataUri: b.image });
      ms += r.ms || 0; usage = r.usage || usage;
      const parsed = parseVerdict(r.content);
      if (!parsed) { lastErr = 'VLM_BAD_OUTPUT'; continue; }
      out = normalize(parsed);
      break;
    } catch (e) { lastErr = e.message || String(e); break; }
  }
  // llm 未接连接池时 recordUsage 返回 undefined，不是 Promise
  Promise.resolve(require('./llm').recordUsage({
    provider: 'VLM_API_KEY', model: c.model, ok: !!out,
    prompt_tokens: usage ? usage.prompt_tokens : 0, completion_tokens: usage ? usage.completion_tokens : 0, ms,
  })).catch(() => {});
  if (!out) {
    breaker.failures++;
    if (breaker.failures >= 3) { breaker.until = Date.now() + 120000; breaker.failures = 0; }
    console.error('[curve2_vlm] 判定失败:', lastErr, 'model=', c.model, 'attempts=', tries);
    return { status: 502, json: { ok: false, reason: lastErr === 'VLM_BAD_OUTPUT' ? 'VLM_BAD_OUTPUT' : 'VLM_CALL_FAILED', hint: '视觉模型这次没有给出可用结果，不计入事件，请重试。', attempts: tries, ms } };
  }
  breaker.failures = 0;

  // ── 判定进账：台账记一笔；只有 violation 才生成事件 ──
  const v = out;
  const resultText = (v.verdict === 'violation' ? '违规 · ' : v.verdict === 'pass' ? '未见违规 · ' : '不确定 · 转人工 · ') + (v.observed || rule.label);
  const res = {
    ok: true, verdict: v.verdict, confidence: v.confidence, downgraded: v.downgraded, model_verdict: v.model_verdict,
    observed: v.observed, evidence: v.evidence, tags: v.tags, suggestion: v.suggestion,
    rule: { id: rule.id, label: rule.label, question, pack: rule.pack, event_type: rule.event_type,
      kind: rule.id === CUSTOM.id ? 'custom' : (rule.tail ? 'longtail' : 'classic'), tail: rule.tail || '' },
    scene: { code: scene.code, name: scene.name },
    facts: v.facts,
    model: c.model, ms, attempts: tries, event: null, ledger: false, image: { bytes: img.bytes, sha: img.sha, stored: false },
  };
  try {
    await ensureLedger(pool);
    await pool.query(
      'INSERT INTO curve2_device_call (device, device_label, store, capability, params, result, fee_cny, audit, source) VALUES (?,?,?,?,?,?,?,?,?)',
      ['live-photo', '现场画面', store, 'vlm_review', ('rule=' + rule.label + (rule.id === CUSTOM.id ? '：' + question : '')).slice(0, 255),
        resultText.slice(0, 255), VLM_WEIGHT, '正常', 'AI 视觉复核']);
    res.ledger = true;
  } catch (e) { res.ledger_error = e.message; }

  if (v.verdict === 'violation') {
    try {
      const ing = await EV.ingestEvent({
        customer: store, pack_code: rule.pack, event_type: rule.event_type,
        occurred_at: localNow(), duration_sec: 0, ai_confidence: v.confidence,
        camera: (rule.id === CUSTOM.id ? '实拍·' + scene.name + '自定义：' + question : '实拍·' + rule.label),
        valid: true, ai_analyzed: true, live_evidence: true, size_kb: Math.max(1, Math.round(img.bytes / 1024)),
      });
      if (ing && ing.ok) res.event = { id: ing.id, event_type: ing.event_type, name: ing.name, severity: ing.severity, store: b.store };
      else res.event_error = (ing && ing.reason) || 'INGEST_FAILED';
    } catch (e) { res.event_error = e.message; }
  }
  return { status: 200, json: res };
}

function register(ctx) {
  const { app, pool, security } = ctx || {};
  if (!app || !pool) throw new Error('[routes_curve2_vlm] missing ctx: app/pool');
  const EV = ctx.smbEvent || require('./smb_event');
  // 本模块是访客可见的免费演示；与 routes_curve2_device.js 同一口径，这里有意不做鉴权。
  // 不引用 security.allowPublic：那是并行分支的新约定，本文件不依赖它。
  const PUBLIC = (req, res, next) => next();
  const deps = { pool, EV, transport: ctx.transport };
  const wrap = (fn) => async (req, res) => {
    try { const r = await fn(req); res.status(r.status).json(r.json); }
    catch (e) { res.status(500).json({ ok: false, error: e.message }); }
  };
  const ipOf = (req) => String(req.ip || (req.socket && req.socket.remoteAddress) || 'unknown');

  app.get('/api/curve2/vlm/status', PUBLIC, (req, res) => {
    const c = cfg();
    res.json({
      ok: true, configured: c.configured, locked: c.locked,
      model: c.configured ? c.model : '',
      scenes: SCENES.map(x => ({ code: x.code, name: x.name, rules: LONGTAIL.filter(r => r.pack === x.code)
        .map(r => ({ id: r.id, label: r.label, pack: r.pack, event_type: 'vlm_rule', tail: r.tail })) })),
      classic: CLASSIC.map(r => ({ id: r.id, label: r.label, pack: r.pack, event_type: r.event_type })),
      custom: { id: CUSTOM.id, label: CUSTOM.label, max: CUSTOM_MAX, event_type: 'vlm_rule' },
      limits: { image_mb: MAX_IMAGE_BYTES / 1048576, per_min: L.ipPerMin, per_day: L.ipPerDay, daily_cap: dailyCap(), min_confidence: MIN_CONFIDENCE },
      note: c.configured ? '' : '未配置视觉模型（VLM_MODEL）；卡片不显示。',
    });
  });
  app.post('/api/curve2/vlm/review', PUBLIC, wrap(async (req) => review(deps, req.body, ipOf(req))));
}

module.exports = { register, review, _internals: { cfg, buildBody, SYS, RULES: ALL, LONGTAIL, CLASSIC, SCENES, CUSTOM, L, resetState, parseVerdict, normalize, checkImage, sanitizeQuestion } };
