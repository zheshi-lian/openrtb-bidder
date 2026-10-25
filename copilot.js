// copilot.js —— 增长 Copilot（五刀·⑤ / M3 · 2026-10-25）
// ================================================================
// 设计原则（AppLink_五刀未完成项_需求编排_v1.md §R5，护栏先于自动化）：
//   ① 读优先：本模块只做只读快照 + 对话；写操作只"生成提案"（proposals），
//      实际执行统一走 POST /api/advertiser/insights/apply 的 dry_run→确认链路，
//      Copilot 自身【无写权限】——R4 的白名单+审计就是为它准备的护栏；
//   ② 反幻觉：回答中的每个数字必须来自本次快照（工具调用结果），取不到就答
//      "无数据"，system prompt 写死；LLM 未配置/熔断/超时 → 回落规则摘要
//      （insights 建议直出，每个数字仍可溯源），绝不编造；
//   ③ 速率限制：LLM 有真实成本，按账号每分钟限次（内存滑动窗）；
//   ④ 灰度：先内部（admin）账号可见（编排 R5：验证 20 个真实问题再放开），
//      广告主白名单走 env COPILOT_ADV_GRAYLIST（逗号分隔，放 .env 不进源码）。
//
// 快照工具面（全部只读、毫秒级，与控制台页面同源同口径）：
//   kpis        ← insights.build(7d)：KPI / 异常 / 建议 / 一句结论（每条带 evidence）
//   tunePreview ← budgetTuner.run({dryRun:true})：哪条计划该涨/降多少、为什么跳过
//   campaigns   ← adv_campaign：id / 名称 / 审核状态 / 预算 / 目标出价
//   autobid     ← autoBid.getConfig：每条计划的自动出价开关与模式（限前 10 条）
//   pool        ← retarget.poolStats：再营销池规模 + d1/d3/d7 窗口计数
//   doctor      ← campaign_doctor.run(limit 10)：TCPL 决策树判决（2026-10-25，只读）
//   experiments ← growth_experiment：ICE backlog/running Top5 + 状态计数（只读）
//   ground      ← creative_ground_input：语料库分类计数（只读）
// 提案白名单与 insights/apply 完全一致（budget_tune / auto_bid_enable / auto_bid_disable）；
// 体检判决、实验、语料都是【引用型上下文】——建实验/录语料/改配置不在白名单，只给页面指引。

const llm = require('./llm');
const retarget = require('./retarget');

// doctor 实例缓存：campaign_doctor 无状态，进程内建一次即可（pool 同一实例）
let _doctor = null;
function doctorOf(pool) {
  if (!_doctor) _doctor = new (require('./campaign_doctor'))(pool);
  return _doctor;
}

const PROPOSAL_ALLOWED = ['budget_tune', 'auto_bid_enable', 'auto_bid_disable'];
const RATE_PER_MIN = 5;          // 每账号每分钟最多 5 问（llm.chat 有真实成本）
const rateMap = new Map();       // account -> { win, n }

function allowRate(key) {
  const now = Date.now();
  let r = rateMap.get(key);
  if (!r || now - r.win >= 60000) { r = { win: now, n: 0 }; rateMap.set(key, r); }
  if (r.n >= RATE_PER_MIN) return false;
  r.n++;
  if (rateMap.size > 5000) rateMap.clear();
  return true;
}

// 灰度判定：admin 恒开；广告主按 COPILOT_ADV_GRAYLIST 白名单
function grayAllow(req) {
  const t = req.account && req.account.t;
  if (t === 'admin') return true;
  const list = String(process.env.COPILOT_ADV_GRAYLIST || '').split(',').map(s => s.trim()).filter(Boolean);
  const who = String((req.account && (req.account.s || req.account.u)) || '').trim();
  return list.indexOf(who) >= 0;
}

function status(req) {
  return {
    ok: true,
    enabled: !!llm.ENABLED,
    gray: grayAllow(req),
    rate_per_min: RATE_PER_MIN,
    note: 'Copilot 只读回答 + 生成提案；执行统一走 insights/apply（预览→确认→审计），Copilot 无写权限。',
  };
}

// ── 只读快照 ────────────────────────────────────────────────
// 每个数据源独立容错：单个查询挂了置 null（LLM 侧按"无数据"处理），绝不让整次对话失败。
async function snapshot(ctx, advertiser) {
  const { pool, insights, budgetTuner, autoBid } = ctx || {};
  const snap = { advertiser, generated_at: new Date().toISOString() };
  const quiet = (p) => p.then(v => v).catch(() => null);

  const jobs = [
    quiet(insights.build({ advertiser, days: 7 })).then(v => { snap.kpis_7d = v; }),
    budgetTuner ? quiet(budgetTuner.run({ dryRun: true, advertiser })).then(v => { snap.tune_preview = v; }) : Promise.resolve(),
  ];
  let camps = [];
  try {
    // 注意：这里曾 SELECT 不存在的 goal 列导致永远抛错、快照 campaigns 恒为空（LLM 会误答"没有任何在投计划"）——只取真实存在的列。
    const [rows] = await pool.query(
      'SELECT id,name,review_status,status,budget_micros,target_cpm_micros FROM adv_campaign WHERE advertiser=? ORDER BY id DESC LIMIT 20', [advertiser]);
    camps = rows || [];
  } catch (e) { camps = []; }
  snap.campaigns = camps.map(c => ({
    id: c.id, name: String(c.name || '').slice(0, 40), review_status: c.review_status, status: Number(c.status),
    budget_cny: +((Number(c.budget_micros) || 0) / 1e6).toFixed(2),
    target_cpm_cny: +((Number(c.target_cpm_micros) || 0) / 1e6).toFixed(4),
  }));
  // 自动出价配置（逐条 getConfig，前 10 条足矣；容错不阻塞）
  snap.autobid = [];
  for (const c of snap.campaigns.slice(0, 10)) {
    try {
      const g = await autoBid.getConfig(c.id);
      const cfg = (g && g.config) || {};
      snap.autobid.push({ campaign_id: c.id, enabled: Number(cfg.enabled) ? 1 : 0, mode: cfg.mode || 'cpi' });
    } catch (e) { /* 单条失败跳过 */ }
  }
  jobs.push(quiet(retarget.poolStats(advertiser)).then(v => { snap.retarget_pool = v; }));
  // ⑧ 投放体检判决（TCPL 决策树，只读）：limit 10 控制查询量（doctor 每条约 8 个聚合查询）
  jobs.push(quiet(doctorOf(pool).run(advertiser, 10)).then(v => {
    if (v && v.ok) snap.doctor = {
      summary: v.summary,
      campaigns: (v.campaigns || []).map(c => ({
        campaign_id: c.campaign_id, verdict: c.verdict,
        anchor: c.anchor && c.anchor.value, anchor_method: c.anchor && c.anchor.method,
        reason: String(c.reason || '').slice(0, 120), action: String(c.action || '').slice(0, 80),
      })),
    };
  }));
  // ⑨ 实验假设库（ICE）+ 创意语料库计数（均只读）：表由 routes_growth / routes_creative_batch
  //    惰性建表；从未打开过对应页面时表不存在 → 查询抛错被 quiet 吞掉置 null，按"无数据"处理。
  jobs.push(quiet((async () => {
    const [rows] = await pool.query(
      "SELECT id,title,ice_score,status,result,metric_primary FROM growth_experiment " +
      "WHERE advertiser=? AND status IN ('running','backlog') ORDER BY FIELD(status,'running','backlog'), ice_score DESC LIMIT 5", [advertiser]);
    const [cnt] = await pool.query(
      'SELECT status, COUNT(*) n FROM growth_experiment WHERE advertiser=? GROUP BY status', [advertiser]);
    return { rows: rows || [], counts: cnt || [] };
  })()).then(v => { if (v) snap.experiments = v; }));
  jobs.push(quiet(pool.query(
      "SELECT kind, COUNT(*) n FROM creative_ground_input WHERE advertiser=? AND status='active' GROUP BY kind", [advertiser])
    .then(([g]) => ({ counts: g || [] }))).then(v => { if (v) snap.ground_inputs = v; }));
  await Promise.all(jobs);
  return snap;
}

// 快照瘦身：只保留 LLM 需要的字段，控制 prompt 长度（提案权重高的字段全保留）
function snapForPrompt(snap) {
  const out = Object.assign({}, snap);
  if (snap.kpis_7d) {
    out.kpis_7d = {
      insufficient: !!snap.kpis_7d.insufficient,
      goal_type: snap.kpis_7d.goal_type || null,
      caliber_note: snap.kpis_7d.caliber_note || null,
      cvr_note: snap.kpis_7d.cvr_note || null,
      kpis: snap.kpis_7d.kpis, deltas: snap.kpis_7d.deltas,
      anomalies: snap.kpis_7d.anomalies,
      suggestions: (snap.kpis_7d.suggestions || []).map(s => ({
        priority: s.priority, title: s.title, action: s.action, reason: s.reason, evidence: s.evidence,
        apply_action: s.apply_action || null,
      })),
      conclusion: snap.kpis_7d.conclusion,
    };
  }
  if (snap.tune_preview) {
    out.tune_preview = {
      checked: snap.tune_preview.checked, changed: snap.tune_preview.changes, skipped: snap.tune_preview.skipped,
    };
  }
  if (snap.retarget_pool) {
    out.retarget_pool = {
      in_memory: snap.retarget_pool.in_memory, persisted: snap.retarget_pool.persisted,
      windowed: snap.retarget_pool.windowed || null, last_exposure_at: snap.retarget_pool.last_exposure_at || null,
    };
  }
  if (snap.diagnosis) {
    out.diagnosis = {
      campaign_id: snap.diagnosis.campaign_id, name: snap.diagnosis.name, health: snap.diagnosis.health,
      stats_7d: snap.diagnosis.stats_7d,
      findings: (snap.diagnosis.findings || []).map(f => ({ code: f.code, sev: f.sev, text: f.text })),
    };
  }
  if (snap.doctor) {
    out.doctor = {
      summary: snap.doctor.summary,
      campaigns: (snap.doctor.campaigns || []).map(c => ({
        campaign_id: c.campaign_id, verdict: c.verdict, anchor: c.anchor, anchor_method: c.anchor_method, reason: c.reason,
      })),
    };
  }
  if (snap.experiments) {
    out.experiments = {
      counts: snap.experiments.counts,
      top: (snap.experiments.rows || []).map(r => ({
        id: r.id, title: String(r.title || '').slice(0, 40), ice: Number(r.ice_score),
        status: r.status, metric: r.metric_primary,
      })),
    };
  }
  if (snap.ground_inputs) out.ground_inputs = { counts: snap.ground_inputs.counts };
  return out;
}

// 规则回落：LLM 不可用时直出快照摘要（每个数字可溯源，绝不编造）
function fallbackAnswer(snap) {
  const lines = [];
  if (snap.diagnosis) lines.push('【诊断】' + snap.diagnosis.answer);
  const k = snap.kpis_7d;
  if (k && k.insufficient) lines.push('【近 7 天】' + (k.conclusion || '样本不足，暂不下结论。'));
  else if (k) lines.push('【近 7 天】' + (k.conclusion || '暂无结论。'));
  const sg = (k && k.suggestions) || [];
  if (sg.length) lines.push('【建议】\n' + sg.slice(0, 3).map(s => '· ' + s.title + '：' + s.action + '（' + s.evidence + '）').join('\n'));
  const tp = snap.tune_preview;
  if (tp) {
    const ch = tp.changes || [];
    lines.push(ch.length
      ? '【预算调优（dry_run 预览）】\n' + ch.map(c => '· 计划#' + c.campaign_id + ' ' + (c.action === 'SCALE_UP' ? '扩量' : '止损') + ' ¥' + c.from + '→¥' + c.to + '（ROAS ' + c.roas + '/目标 ' + c.target_roas + '）').join('\n')
      : '【预算调优（dry_run 预览）】引擎暂无调整建议（检查 ' + (tp.checked || 0) + ' 条，跳过 ' + ((tp.skipped || []).length) + ' 条——样本不足本身就是结论）。');
  }
  if (snap.retarget_pool) {
    const p = snap.retarget_pool, w = p.windowed;
    lines.push('【再营销池】可触达 ' + Math.max(Number(p.in_memory) || 0, Number(p.persisted) || 0) + ' 台设备'
      + (w ? '（近24h ' + w.d1 + ' / 近3天 ' + w.d3 + ' / 近7天 ' + w.d7 + '）' : ''));
  }
  if (snap.doctor) {
    const s = snap.doctor.summary || {};
    const kills = (snap.doctor.campaigns || []).filter(c => c.verdict === 'KILL');
    lines.push('【投放体检（TCPL 决策树）】在投 ' + (s.total || 0) + ' 条：'
      + (s.scale || 0) + ' 可扩 · ' + (s.keep || 0) + ' 维持 · ' + (s.wait || 0) + ' 等数据/送达 · ' + (s.kill || 0) + ' 建议杀/换'
      + (kills.length ? '；建议处理：' + kills.slice(0, 2).map(c => '#' + c.campaign_id + '（' + c.reason + '）').join('；') : ''));
  }
  if (snap.experiments) {
    const top = (snap.experiments.rows || []).slice(0, 3)
      .map(r => '「' + r.title + '」ICE ' + r.ice_score + (r.status === 'running' ? '（进行中）' : ''));
    lines.push('【实验假设库】' + ((snap.experiments.counts || []).map(c => c.status + ' ' + c.n).join(' / ') || '空')
      + (top.length ? '；ICE 最高：' + top.join('、') : '——backlog 建议攒 20+ 条，按 ICE 排序挑'));
  }
  if (snap.ground_inputs) {
    const gc = snap.ground_inputs.counts || [];
    const name = { winning_ad: '赢家', review: '评价', comment: '评论' };
    const total = gc.reduce((s, c) => s + (Number(c.n) || 0), 0);
    lines.push('【创意语料库】' + (total
      ? gc.map(c => (name[c.kind] || c.kind) + ' ' + c.n).join(' / ')
      : '空（到「批量生产 → 创意语料库」录入评论/评价，或一键收割赢家素材）'));
  }
  if (!lines.length) lines.push('暂无数据：该广告主还没有投放记录，先建计划跑出曝光，Copilot 才有数可答。');
  // 提案规则生成：只取 insights 已标记 apply_action 的建议（白名单内、有 evidence）
  const proposals = sg.filter(s => s.apply_action && PROPOSAL_ALLOWED.indexOf(s.apply_action) >= 0)
    .slice(0, 3).map(s => ({ action: s.apply_action, campaign_id: 0, reason: s.title + '——' + s.evidence }));
  return {
    ok: true, answer: lines.join('\n\n') + '\n\n（AI 暂不可用，以上为系统直出的真实数据摘要；每个数字可在「AI 洞察 / 目标工作台」核对。）',
    proposals, no_data: [], source: 'rule', snapshot_at: snap.generated_at,
    hint: 'proposals 的执行走 /api/advertiser/insights/apply（默认 dry_run，执行留审计）',
  };
}

// LLM 提案过滤：白名单外的一律丢弃（模型输出不可信，护栏在后端）
function sanitizeProposals(list) {
  if (!Array.isArray(list)) return [];
  return list.filter(p => p && PROPOSAL_ALLOWED.indexOf(String(p.action)) >= 0)
    .slice(0, 3)
    .map(p => ({
      action: String(p.action),
      campaign_id: Number(p.campaign_id) || 0,
      reason: String(p.reason || '').slice(0, 200),
    }));
}

async function chat(ctx, { req, advertiser, message }) {
  const account = String((req.account && (req.account.u || req.account.s)) || 'anon');
  if (!allowRate('copilot:' + account)) {
    return { ok: false, error: 'RATE_LIMITED', hint: '提问太频繁（每分钟 ' + RATE_PER_MIN + ' 次），稍等片刻再试。' };
  }
  const snap = await snapshot(ctx, advertiser);
  // W3 诊断意图路由：问"为什么没量/没转化/跑不动"时，先跑规则诊断树（routes_agent.diagnose），
  // 结论作为快照的 diagnosis 字段喂给 LLM/回落摘要——判断走规则（可审计），LLM 只做措辞。
  const DIAG_RE = /(为什么|咋|怎么|如何).{0,8}(没|无|不|缺).{0,6}(量|曝光|消耗|转化|数据|点击)|诊断|没量|没曝光|没转化|没消耗|跑不动|不出量/;
  if (ctx && typeof ctx.diagnose === 'function' && DIAG_RE.test(message)) {
    try {
      const m = message.match(/#?([0-9]{2,8})/);
      const d = await ctx.diagnose(advertiser, m ? Number(m[1]) : 0);
      if (d) snap.diagnosis = d;
    } catch (e) { /* 诊断失败不阻塞对话，快照其余部分照常 */ }
  }
  if (!llm.ENABLED) return fallbackAnswer(snap);

  const sys = [
    '你是 AppLink 广投平台的"增长 Copilot"，服务程序化广告的广告主（广告主视角，语气务实、不夸大）。',
    '你只能依据用户消息附带的【数据快照】回答，硬纪律：',
    '1. 回答中的每一个数字都必须能在快照里找到出处；禁止推算、预测、或用常识性数字冒充数据；',
    '2. 快照里没有的信息，明确说"无数据"并指出到哪个页面能看到，绝不编造；',
    '3. 你没有写权限：需要改投放配置时只能给 proposals（提案），实际执行由广告主经"预览→确认→审计"完成；',
    '4. proposals 只允许 action=budget_tune/auto_bid_enable/auto_bid_disable，reason 必须引用快照里的具体数字；',
    '5. value_tier 是规则版近似、not_for_billing（不参与计费/赔付/结算），提及时必须保留这个口径，不得包装成真实 LTV。',
    '6. 快照可能含 diagnosis 字段（服务端规则诊断树的结论）：当用户问"为什么没量/没转化"时，以 diagnosis.findings 为准逐条转述，不得脱离 findings 自行猜测原因。',
    '7. 口径跟着 goal_type 走：goal_type=engagement（转化目标为产品内深度事件，如 page_view/deep_unlock/生成成功）时，GMV/ROAS 恒为 0 或不适用——绝不说"转化未带来收入/需排查变现"，改用转化事件量、CVR、单事件成本评判；快照里 cvr_note 解释了转化数>点击数的原因（事件级回传），被问到时如实转述。',
    '8. 快照可能含 doctor（投放体检 TCPL 判决，verdict=SCALE/SCALE_READY/KEEP/WAIT/WATCH/LOW_DELIVERY/KILL）、experiments（实验假设库 ICE 排序）、ground_inputs（创意语料库分类计数）：三者均只读，回答可引用其数字与判决；用户问"该杀该扩/先测什么/写什么文案"时优先引用；但新建实验、录入语料、执行调整都不在 proposals 白名单里——给页面指引（创意实验台 / 批量生产·语料库 / 目标工作台），不编造白名单外提案。',
    '输出 JSON：{"answer":"中文回答，300字内，可用换行分点，不要markdown标记","proposals":[{"action":"...","campaign_id":0,"reason":"..."}],"no_data":["快照未覆盖而被问到的点"]}',
  ].join('\n');
  // 诊断结论单独前置（2026-10-25 走查实测）：意图路由把 diagnosis 追加在快照尾部，
  // 与数据快照一起 .slice(0,9000) 截断时，"为什么没量"恰恰切掉最关键的诊断。
  // 诊断是本次问题的直接答案——单独成段、独立限额，永不随快照截断。
  const diag = snap.diagnosis ? JSON.stringify(snap.diagnosis).slice(0, 3000) : '无（未命中诊断意图，或无可诊断计划）';
  const user = '规则诊断结论（用户问"为什么没量/没转化"时，以下面 findings 为准逐条转述，不得自行猜测原因）：\n' + diag
    + '\n\n数据快照：\n' + JSON.stringify(snapForPrompt(snap)).slice(0, 9000) + '\n\n广告主的问题：' + message;

  try {
    const r = await llm.chat(sys, user, true, { timeoutMs: 9000, maxTokens: 800, temperature: 0.2 });
    if (r && r.answer) {
      return {
        ok: true, answer: String(r.answer).slice(0, 1200),
        proposals: sanitizeProposals(r.proposals),
        no_data: Array.isArray(r.no_data) ? r.no_data.slice(0, 5).map(String) : [],
        source: 'llm', snapshot_at: snap.generated_at,
        hint: 'proposals 的执行走 /api/advertiser/insights/apply（默认 dry_run，执行留审计）',
      };
    }
  } catch (e) { /* 熔断/超时 → 回落规则摘要 */ }
  return fallbackAnswer(snap);
}

module.exports = { status, chat, snapshot, grayAllow, PROPOSAL_ALLOWED };
