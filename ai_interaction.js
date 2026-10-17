// ai_interaction.js —— AI 应用专属交互特征层（AI-native Interaction Signals）
//
// 为什么必须有这一层：
//   AI 应用的用户不是"在看内容"，是【在执行任务】。同样的曝光，在"第 2 轮对话、刚开始问"里几乎无成本，
//   在"第 15 轮、正在改第 3 版方案"里会直接把人赶走。用 CPM/CTR 那套通用信号完全分不出这两种时刻，
//   结果就是：AI 应用要么不敢接广告，要么接了就掉留存。
//
//   所以除了通用上下文（品类/国家/时段），我们还读一组【AI 应用专属的交互特征】，用来判断三件事：
//     ① 此刻处于任务的哪个阶段（moment）       → 决定要不要出广告、出哪种形态
//     ② 此刻打断用户要付多大代价（interruption）→ 进 eCPM' 的 UX_cost（模块 C）
//     ③ 此刻的商业意图有多强（intent_strength） → 参与相关性加权
//
// 合规底线（与模块 D 同一套红线）：
//   · 只接受【数值与分档】：轮次、深度(0–1)、参与度(0–1)、时长、重试次数……
//   · 禁止任何原文：对话内容、生成的文本、提示词、剪贴板 —— 检测到即整包拒绝，不降级处理。
//   · 这些特征由端侧/SDK 从交互行为中抽取后上报，服务端从不接触"用户说了什么"。
//   · 不写长期画像：结果只在本次请求内使用，落库只落【按 app × 阶段】的聚合计数（无设备级记录）。

const cache = require('./cache');

let pool = null;
function attachPool(p) { pool = p; }

// ── 信号字典：对外可出示（SDK 接入文档 / 演示页 / 合规页共用同一份真源）─────────
const SIGNALS = [
  { key: 'session_turn_count', name: '对话轮次数', type: 'int', range: '0–100', desc: '本次会话已完成的人机交互轮数', effect: '轮次越多，任务越深入，打断成本越高；同时意图越明确' },
  { key: 'task_completion_depth', name: '任务完成深度', type: 'float', range: '0–1', desc: '当前任务被拆解后已完成的比例（端侧按子任务/步骤估算）', effect: '深度 >0.7 视为深度工作中；≥0.85 视为"刚完成"，是最佳广告时机' },
  { key: 'content_generation_engagement', name: '内容生成参与度', type: 'float', range: '0–1', desc: '用户对已生成内容的互动强度（采纳/编辑/再生成/导出）', effect: '越高说明用户在认真产出 → 创作类工具相关性提升，同时打断成本上升' },
  { key: 'session_duration_sec', name: '会话时长(秒)', type: 'int', range: '0–7200', desc: '本次会话持续时长', effect: '与深度联合判定"沉浸程度"' },
  { key: 'retry_count', name: '重试/追问次数', type: 'int', range: '0–20', desc: '对同一任务的重新生成/追问次数', effect: '高重试 + 低深度 = 卡住了（frustrated），此时不应出广告' },
  { key: 'tool_invocation_count', name: '工具/插件调用次数', type: 'int', range: '0–50', desc: '会话中调用外部工具/插件的次数', effect: '工具调用多 = 工作流型重度用户，商业价值高但更怕打断' },
  { key: 'generated_units_bucket', name: '生成内容量分档', type: 'int', range: '0–4', desc: '0=无 1=少量 2=中等 3=较多 4=大量', effect: '产出量大 → 导出/协作/存储类需求自然浮现' },
  { key: 'edit_ratio', name: '结果编辑比例', type: 'float', range: '0–1', desc: '用户对生成结果做了多少手工修改', effect: '高编辑 = 对质量要求高 → 付费意愿信号' },
  { key: 'modality', name: '模态', type: 'enum', range: 'text|image|audio|video|mixed', desc: '本轮主要交互模态', effect: '图像/视频生成场景更适合结果页内嵌位' },
];

// 红线：出现这些字段 = 疑似把原始内容带上来了，整包拒绝
const BANNED = ['content', 'text', 'prompt', 'raw_text', 'conversation', 'transcript', 'message', 'generated_text', 'clipboard', 'audio', 'image_data', 'document'];

// ── 归一化：只保留字典里的信号，越界裁剪，缺失给中性值 ──────────────────
const clamp = (x, lo, hi) => Math.min(hi, Math.max(lo, x));
const num = (v, d = 0) => { const n = Number(v); return Number.isFinite(n) ? n : d; };

function hygiene(signals = {}) {
  const keys = Object.keys(signals || {}).map(k => String(k).toLowerCase());
  const violations = keys.filter(k => BANNED.includes(k));
  return { ok: violations.length === 0, violations };
}

function normalize(s = {}) {
  return {
    session_turn_count: clamp(Math.round(num(s.session_turn_count, 0)), 0, 100),
    task_completion_depth: clamp(num(s.task_completion_depth, 0), 0, 1),
    content_generation_engagement: clamp(num(s.content_generation_engagement, 0), 0, 1),
    session_duration_sec: clamp(Math.round(num(s.session_duration_sec, 0)), 0, 7200),
    retry_count: clamp(Math.round(num(s.retry_count, 0)), 0, 20),
    tool_invocation_count: clamp(Math.round(num(s.tool_invocation_count, 0)), 0, 50),
    generated_units_bucket: clamp(Math.round(num(s.generated_units_bucket, 0)), 0, 4),
    edit_ratio: clamp(num(s.edit_ratio, 0), 0, 1),
    modality: ['text', 'image', 'audio', 'video', 'mixed'].includes(String(s.modality || '').toLowerCase())
      ? String(s.modality).toLowerCase() : 'text',
  };
}

// ── 阶段判定（moment）：决定"此刻该不该出广告、出哪种" ─────────────────
const MOMENTS = {
  cold_start: { label: '刚开场', slot: 'ai_inline', desc: '会话刚开始，用户还没进入状态；只适合最轻量的形态' },
  exploring: { label: '探索中', slot: 'ai_followup', desc: '在试探方向，愿意接受"下一步"建议' },
  generating: { label: '生成中', slot: 'ai_hint', desc: '正在产出内容（写稿/出图/生成代码）；不适合插播，但适合内容旁的赞助提示（导出/去水印/协作/存储）' },
  deep_work: { label: '深度工作中', slot: 'none', desc: '正在推进任务核心，任何打断都极贵；建议不出广告' },
  task_completed: { label: '任务刚完成', slot: 'ai_result', desc: '黄金时刻：意图最强、不打断、可接受结果页内嵌；也可用自愿激励位换奖励' },
  frustrated: { label: '卡住了', slot: 'none', desc: '高重试低进展，此时推广告只会招致反感' },
};
// 备选形态：同一阶段可接受的其它位（媒体可按自己的 UI 选一个）
const ALT_SLOTS = { task_completed: ['ai_reward'], generating: ['ai_followup'] };

function analyze(signals = {}) {
  const hy = hygiene(signals);
  if (!hy.ok) {
    return { ok: false, reason: 'AI_SIGNAL_RED_LINE', violations: hy.violations,
      note: '交互特征只允许数值/分档，检测到疑似原始内容字段（' + hy.violations.join(',') + '），已整包拒绝' };
  }
  const s = normalize(signals);
  const turn = s.session_turn_count, depth = s.task_completion_depth, cge = s.content_generation_engagement;

  // ① 阶段：先判"卡住"（高重试 + 低进展），再判"完成"，再判"深度工作"，再判"生成中"
  let moment = 'exploring';
  if (s.retry_count >= 3 && depth < 0.4) moment = 'frustrated';
  else if (depth >= 0.85 || (depth >= 0.7 && s.generated_units_bucket >= 3)) moment = 'task_completed';
  else if (depth >= 0.7 || (turn >= 8 && cge >= 0.5)) moment = 'deep_work';
  else if (cge >= 0.6 && turn >= 3 && depth >= 0.35) moment = 'generating';
  else if (turn <= 2 && depth < 0.3) moment = 'cold_start';

  // ② 打断成本：深度与参与度越高越贵；一旦任务完成立刻回落（这是广告的机会窗口）
  let interruption = 0.15 + depth * 0.5 + cge * 0.35 + Math.min(turn / 20, 1) * 0.15
    + Math.min(s.tool_invocation_count / 20, 1) * 0.08;
  if (moment === 'frustrated') interruption = 1.0;                 // 卡住时出广告体验最差
  // "生成中"推荐的是内容旁的赞助提示（ai_hint），它不构成打断而是顺着下一步走，
  // 因此打断成本按提示位下调——否则会出现"推荐了形态、排序分却把它打没"的自相矛盾。
  if (moment === 'generating') interruption *= 0.65;
  // 任务刚完成 = 打断成本【重置到最低】（不是在原值上打折扣）：
  // 用户已拿到结果、处于自然间隙，此时插一条广告几乎不构成打断 —— 这就是 AI 应用的最佳变现窗口。
  // 若只在深任务的高基数上打折，会出现"任务完成的打断成本仍高于刚开场"的荒谬结果，
  // 那样排序会鼓励在开场就打扰、反而回避最佳时机，与设计主张完全相反。
  if (moment === 'task_completed') interruption = 0.08 + (1 - depth) * 0.05;
  interruption = clamp(interruption, 0.05, 1);

  // ③ 意图强度：轮次/深度/产出/编辑比例共同抬高；完成时最高
  let intent = 0.30 + Math.min(turn / 15, 1) * 0.28 + depth * 0.22 + cge * 0.12 + s.edit_ratio * 0.08;
  if (moment === 'task_completed') intent = Math.max(intent, 0.92);
  if (moment === 'frustrated') intent = Math.min(intent, 0.35);
  intent = clamp(intent, 0, 1);

  const slot = MOMENTS[moment].slot;
  return {
    ok: true, moment, moment_label: MOMENTS[moment].label, moment_desc: MOMENTS[moment].desc,
    slot, should_serve: slot !== 'none', alt_slots: ALT_SLOTS[moment] || [],
    interruption_cost: +interruption.toFixed(4),
    intent_strength: +intent.toFixed(4),
    signals: s,
    // 给竞价/前端的可解释理由
    reasons: [
      '轮次 ' + turn + ' · 深度 ' + depth.toFixed(2) + ' · 参与度 ' + cge.toFixed(2),
      moment === 'task_completed' ? '任务已完成 → 打断成本释放，进入最佳窗口（内嵌位 / 自愿激励位）' :
        moment === 'generating' ? '正在产出内容 → 不插播，只在内容旁给赞助提示（ai_hint）' :
          moment === 'deep_work' ? '处于深度工作 → 打断成本 ' + interruption.toFixed(2) + '，不建议打扰' :
            moment === 'frustrated' ? '高重试低进展 → 判定为卡顿，不出广告' :
              '常规推进中 → 使用轻量形态',
    ],
  };
}

// 形态推荐：媒体/SDK 可直接取用（也可自行按业务覆盖）
function slotFor(moment) { return (MOMENTS[moment] || MOMENTS.exploring).slot; }

// 品类相关性加成：内容生成参与度越高，创作/生产类工具越贴合此刻
const GEN_BOOST_CATS = ['writing', 'translation', 'graphics-design', 'photo', 'video', 'developer', 'productivity', 'utilities', 'business', 'education'];
function categoryBoost(category, signals) {
  const cge = clamp(num(signals && signals.content_generation_engagement, 0), 0, 1);
  if (cge <= 0) return 0;
  const cat = String(category || '').toLowerCase();
  const hit = GEN_BOOST_CATS.some(k => cat.includes(k));
  return hit ? +(cge * 0.25).toFixed(4) : 0;   // 最多 +0.25 的相关性，避免喧宾夺主
}

// ── 聚合统计（只落 app × 阶段 的计数，不落任何设备/用户级记录）─────────
const agg = new Map();   // `${bundle}|${moment}` -> { n, served }
function observe(bundle, moment, served) {
  const k = String(bundle || '') + '|' + String(moment || '');
  const cur = agg.get(k) || { n: 0, served: 0 };
  cur.n++; if (served) cur.served++;
  agg.set(k, cur);
}
async function initTables() {
  if (!pool) return;
  await pool.query(`CREATE TABLE IF NOT EXISTS ai_interaction_stat (
    app_bundle VARCHAR(190) NOT NULL, moment VARCHAR(24) NOT NULL,
    requests BIGINT DEFAULT 0, served BIGINT DEFAULT 0,
    updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
    PRIMARY KEY (app_bundle, moment))`).catch(() => {});
}
async function init() {}
let _t = null;
function startFlush() {
  if (_t) return;
  _t = setInterval(() => { flush().catch(() => {}); }, 60000);
  if (_t.unref) _t.unref();
}
async function flush() {
  if (!pool || !agg.size) return 0;
  const items = [...agg.entries()];
  agg.clear();
  let n = 0;
  for (const [k, v] of items) {
    const [bundle, moment] = k.split('|');
    await pool.query(
      `INSERT INTO ai_interaction_stat (app_bundle,moment,requests,served) VALUES (?,?,?,?)
       ON DUPLICATE KEY UPDATE requests=requests+VALUES(requests), served=served+VALUES(served)`,
      [bundle, moment, v.n, v.served]).catch(() => {});
    n++;
  }
  return n;
}
async function stats(limit = 50) {
  if (!pool) return [];
  const [rows] = await pool.query('SELECT * FROM ai_interaction_stat ORDER BY requests DESC LIMIT ?', [Number(limit) || 50]);
  return rows;
}

// ── 演示场景：给演示页与运营讲解用（可直接看见"同一批广告在不同交互阶段的命运"）──
const DEMO_CASES = [
  { id: 'cold', name: '刚开场：问了第一个问题', signals: { session_turn_count: 1, task_completion_depth: 0.1, content_generation_engagement: 0, retry_count: 0, modality: 'text' } },
  { id: 'explore', name: '探索中：第 4 轮在找方向', signals: { session_turn_count: 4, task_completion_depth: 0.35, content_generation_engagement: 0.3, retry_count: 1, modality: 'text' } },
  { id: 'deep', name: '深度工作：第 14 轮改第 3 版', signals: { session_turn_count: 14, task_completion_depth: 0.78, content_generation_engagement: 0.85, tool_invocation_count: 6, edit_ratio: 0.6, modality: 'text' } },
  { id: 'done', name: '任务完成：方案已定稿导出', signals: { session_turn_count: 16, task_completion_depth: 0.92, content_generation_engagement: 0.9, generated_units_bucket: 4, edit_ratio: 0.4, modality: 'mixed' } },
  { id: 'stuck', name: '卡住了：重试 5 次没进展', signals: { session_turn_count: 9, task_completion_depth: 0.25, content_generation_engagement: 0.2, retry_count: 5, modality: 'text' } },
  { id: 'image', name: '图像生成中：批量出图 12 张', signals: { session_turn_count: 6, task_completion_depth: 0.6, content_generation_engagement: 0.75, generated_units_bucket: 3, modality: 'image' } },
  { id: 'writing', name: '内容生成中：第 5 轮正在写长文', signals: { session_turn_count: 5, task_completion_depth: 0.5, content_generation_engagement: 0.82, generated_units_bucket: 2, modality: 'text' } },
  { id: 'reward', name: '任务完成：可换奖励的间隙', signals: { session_turn_count: 12, task_completion_depth: 0.9, content_generation_engagement: 0.6, generated_units_bucket: 3, edit_ratio: 0.2, modality: 'mixed' } },
];
function demo() {
  return DEMO_CASES.map(c => ({ id: c.id, name: c.name, signals: c.signals, analysis: analyze(c.signals) }));
}

function snapshot() {
  return { signals: SIGNALS.map(s => s.key), moments: Object.keys(MOMENTS), banned_fields: BANNED, has_pool: !!pool };
}

module.exports = {
  attachPool, initTables, init, startFlush, flush, snapshot,
  SIGNALS, MOMENTS, BANNED, DEMO_CASES,
  normalize, hygiene, analyze, slotFor, categoryBoost, observe, stats, demo,
};
