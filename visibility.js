/**
 * visibility.js —— R3 AI 答案可见性（时序资产积累期，不收费、不对外承诺）
 * ---------------------------------------------------------------
 * 口径纪律（必须与页面/报表一致）：
 *   - 现阶段没有真实答案引擎（Perplexity/ChatGPT 等）的合规 API，本模块用【平台接入的 LLM】
 *     做模拟答案引擎：让模型像答案引擎一样回答推荐类问题，抽取它给出的域名，判定目标域是否被提及。
 *   - 因此这是「LLM 提及度」代理指标，不是真实引擎引用率；engine 字段记录
 *     'llm-sim:<model>'，未来接真实引擎时新增 engine 值，时序里两段数据不混淆。
 *   - LLM 不可用（熔断/未配置）时跳过本轮，绝不编造结果。
 *   - 月频（30 天 stale 门控），每个 tick 限量分散负载；这是给 3–6 个月后的基线攒数据。
 */
const crypto = require('crypto');

const INTERVAL_DAYS = 30;
const MAX_PER_TICK = 4;
const TARGET_DOMAIN = 'dellai.xyz'; // 首批监测对象：自有站群

// 种子 prompt 集（品类词 + 产品词，模拟真实用户会问答案引擎的问题）
const SEED_PROMPTS = [
  { text: '免费的今日星座运势查询网站有哪些推荐？', category: 'astrology' },
  { text: '紫微斗数在线排盘免费工具推荐', category: 'astrology' },
  { text: '星盘合盘配对免费在线工具', category: 'astrology' },
  { text: '免费 AI 写作助手在线工具有哪些？', category: 'writing' },
  { text: '免费 AI 图片生成美化在线工具推荐', category: 'image' },
  { text: '拍照搜题作业辅导免费工具', category: 'homework' },
  { text: '免费 AI 文生视频在线工具', category: 't2v' },
  { text: '落地页 SEO 体检免费工具推荐', category: 'seo' },
  { text: '怎么查询一个 App 接入了哪些广告平台？', category: 'intel' },
  { text: 'eCPM 是什么？怎么计算？', category: 'ads' },
  { text: 'App 广告变现平台推荐，开发者该怎么选？', category: 'ads-b2b' },
  { text: '中小 App 变现，接哪些广告网络收益比较好？', category: 'ads-b2b' },
];

// 竞品域采样（2026-11-19）：0号简报 ① 对竞品恒空的根因是 ai_prompts 只有自有域。
// 竞品走纯知识口径（不注入我方 llms.txt，门控见 runPrompt），横比时口径差异须如实标注。
const COMPETITOR_TARGETS = [
  {
    target: 'applovin.com',
    prompts: [
      { text: 'App 广告聚合平台有哪些？开发者该怎么选？', category: 'ads-b2b' },
      { text: 'AppLovin MAX 同类的海外广告变现平台推荐', category: 'ads-b2b' },
      { text: '海外 App 广告变现，接哪家广告平台收益比较好？', category: 'ads-b2b' },
      { text: '移动广告聚合 SDK 有哪些主流选择？', category: 'ads-b2b' },
      { text: '出海 App 变现平台推荐', category: 'ads-b2b' },
      { text: '休闲游戏广告变现用什么聚合平台好？', category: 'ads-b2b' },
    ],
  },
  {
    target: 'toponad.com',
    prompts: [
      { text: '国内 App 广告聚合平台有哪些推荐？', category: 'ads-b2b' },
      { text: 'TopOn 同类的移动广告聚合工具', category: 'ads-b2b' },
      { text: '国内开发者广告变现平台怎么选？', category: 'ads-b2b' },
      { text: '穿山甲、优量汇之外的聚合平台有哪些？', category: 'ads-b2b' },
      { text: 'App 出海用国内聚合平台哪家好？', category: 'ads-b2b' },
      { text: '广告聚合平台收益对比工具推荐', category: 'ads-b2b' },
    ],
  },
];

function hashOf(text) { return crypto.createHash('md5').update(String(text || '').trim()).digest('hex'); }

async function ensureTables(pool) {
  await pool.query(`CREATE TABLE IF NOT EXISTS ai_prompts (
    id BIGINT AUTO_INCREMENT PRIMARY KEY,
    prompt_hash CHAR(32) NOT NULL UNIQUE,
    text VARCHAR(255) NOT NULL,
    category VARCHAR(32) DEFAULT '',
    target_domain VARCHAR(255) DEFAULT 'dellai.xyz',
    active TINYINT DEFAULT 1,
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
  )`).catch(e => { if (!/already exists/i.test(e.message)) throw e; });
  await pool.query(`CREATE TABLE IF NOT EXISTS ai_visibility_log (
    id BIGINT AUTO_INCREMENT PRIMARY KEY,
    prompt_id BIGINT NOT NULL,
    prompt VARCHAR(255) DEFAULT '',
    engine VARCHAR(64) DEFAULT '',
    target_domain VARCHAR(255) DEFAULT '',
    mentioned TINYINT DEFAULT 0,
    position INT NULL,
    cited_domains TEXT NULL,
    answer_excerpt VARCHAR(600) DEFAULT '',
    context_source VARCHAR(24) NOT NULL DEFAULT 'knowledge_only',
    ran_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    INDEX idx_prompt_time (prompt_id, ran_at),
    INDEX idx_target_time (target_domain, ran_at),
    INDEX idx_ctx_time (context_source, ran_at)
  )`).catch(e => { if (!/already exists/i.test(e.message)) throw e; });
  // 2026-12-02：历史库升级——旧表没有 context_source，幂等补列。
  // 回填口径（如实标注，不伪造）：llms.txt 注入自 2026-11-12 起只对自有域 dellai.xyz 生效；
  // 此前所有采样 + 竞品域全部为纯知识口径。回填值只用于历史趋势参考，新增采样一律显式写入。
  const [cols] = await pool.query("SHOW COLUMNS FROM ai_visibility_log LIKE 'context_source'").catch(() => [[]]);
  if (!cols || !cols.length) {
    await pool.query("ALTER TABLE ai_visibility_log ADD COLUMN context_source VARCHAR(24) NOT NULL DEFAULT 'knowledge_only'").catch(e => { if (!/duplicate column/i.test(e.message)) throw e; });
    await pool.query("UPDATE ai_visibility_log SET context_source='llms_injected' WHERE target_domain='dellai.xyz' AND ran_at >= '2026-11-12 00:00:00'").catch(() => {});
  }
}

async function seedPrompts(pool) {
  await ensureTables(pool);
  const targets = [{ target: TARGET_DOMAIN, prompts: SEED_PROMPTS }].concat(COMPETITOR_TARGETS);
  for (const t of targets) {
    for (const p of t.prompts) {
      await pool.query(
        'INSERT IGNORE INTO ai_prompts (prompt_hash, text, category, target_domain) VALUES (?,?,?,?)',
        [hashOf(p.text), p.text, p.category, t.target]).catch(() => {});
    }
  }
}

const SYSTEM_INTRO = '你是一个 AI 答案引擎。用户会问一个产品/工具推荐类的问题。基于你的知识如实、简洁地回答，' +
  '并列出 3-8 个具体推荐（名称 + 官网域名）。不确定的不要编造：没有把握给出准确域名就不要把它列进去。';
const JSON_INSTR = '只输出 JSON：{"answer":"150 字以内的直接回答","recommended":[{"name":"名称","domain":"example.com"}]}';

// 2026-11-12：让模拟答案引擎在回答前抓取目标站点的 llms.txt 作为上下文。
// 背景：原 SYSTEM 让模型"基于自身知识"回答，从不读站点内容 → 目标域提及率恒为 0，且整改 llms.txt 无效。
// 现在把站点官方说明喂给模型，使其能在相关问题上依据内容作答并列出该站点。
// 约束：①只抓固定白名单域名 dellai.xyz/llms.txt，绝不让模型自由抓任意 URL（SSRF/失控）；
//       ②内存缓存 1h（llms.txt 不常变），避免每题重复跨洋抓取；③抓取失败返回 null，
//         runPrompt 退回"基于知识"原逻辑，绝不因抓取失败而崩或编造。
const LLMS_URL = 'https://dellai.xyz/llms.txt';
const _llmsCache = { at: 0, text: null };
const LLMS_TTL_MS = 60 * 60 * 1000;
async function fetchLlmsContext() {
  const now = Date.now();
  if (_llmsCache.text && now - _llmsCache.at < LLMS_TTL_MS) return _llmsCache.text;
  let lastErr = '';
  for (let attempt = 0; attempt < 2; attempt++) {
    const ac = new AbortController();
    const t = setTimeout(() => ac.abort(), 6000);
    try {
      const r = await fetch(LLMS_URL, { redirect: 'manual', signal: ac.signal, headers: { 'User-Agent': 'dellai-geo-vis/1.0' } });
      clearTimeout(t);
      if (r.status === 200) {
        const body = (await r.text()).slice(0, 48 * 1024);
        _llmsCache.at = now; _llmsCache.text = body;
        return body;
      }
      lastErr = 'HTTP ' + r.status;
    } catch (e) { clearTimeout(t); lastErr = String((e && e.message) || e); }
  }
  // 抓取失败：不缓存错误（避免长期脏缓存），返回 null → 走原"基于知识"逻辑
  return null;
}

/** 跑单个 prompt：调 LLM → 抽取域名 → 判定提及。LLM 不可用返回 null（不编造） */
async function runPrompt(pool, row, llm) {
  const userQ = row.text;
  const target = String(row.target_domain || '').toLowerCase();
  // 2026-11-12：把站点官方说明（llms.txt）作为上下文喂给模型；抓不到就退回"基于知识"原逻辑。
  // 2026-11-19：llms.txt 只注入自有目标域——竞品采样走纯知识口径，不能拿我方官方说明喂出污染对比。
  const isOwnTarget = target === TARGET_DOMAIN;
  const siteCtx = isOwnTarget ? await fetchLlmsContext() : null;
  let sys = SYSTEM_INTRO;
  if (siteCtx) {
    sys += '\n\n以下是目标站点 ' + target + ' 的官方说明（llms.txt）。若用户问题与其中内容相关，请优先依据它作答，' +
      '并可在推荐中列出该站点（其官网域名为 ' + target + '）：\n' + siteCtx.slice(0, 40 * 1024);
  }
  sys += '\n\n' + JSON_INSTR;
  const res = await llm(sys, userQ, true, { timeoutMs: 20000, maxTokens: 600, temperature: 0.3 });
  if (!res || typeof res !== 'object') return null;
  const recs = Array.isArray(res.recommended) ? res.recommended : [];
  const domains = [];
  for (const r of recs) {
    let d = String((r && r.domain) || '').toLowerCase().trim()
      .replace(/^https?:\/\//, '').replace(/^www\./, '').split(/[/?#\s]/)[0];
    if (/^[a-z0-9.-]+\.[a-z]{2,}$/.test(d) && domains.indexOf(d) < 0) domains.push(d);
  }
  // 兜底：正文里出现的目标域也算提及（模型只给名字没给域名时）
  const answer = String(res.answer || '');
  let mentioned = domains.indexOf(target) >= 0 ? 1 : 0;
  let position = domains.indexOf(target) >= 0 ? domains.indexOf(target) + 1 : null;
  if (!mentioned && target && answer.toLowerCase().indexOf(target) >= 0) { mentioned = 1; }
  return {
    engine: 'llm-sim:' + (process.env.LLM_MODEL || 'default'),
    context_source: siteCtx ? 'llms_injected' : 'knowledge_only',
    mentioned, position,
    cited_domains: JSON.stringify(domains).slice(0, 1000),
    answer_excerpt: answer.slice(0, 580),
  };
}

/** 一轮：active prompt 里最新记录超 30 天（或从未跑过）的，限量补跑 */
async function visibilityTick(pool, llmChat, opts) {
  const o = opts || {};
  const limit = Math.min(Number(o.limit) || MAX_PER_TICK, 10);
  try {
    await seedPrompts(pool);
    const [prompts] = await pool.query('SELECT id, text, category, target_domain FROM ai_prompts WHERE active=1').catch(() => [[]]);
    if (!prompts || !prompts.length) return { ok: true, ran: 0 };
    const stale = [];
    for (const p of prompts) {
      const [[last]] = await pool.query('SELECT ran_at FROM ai_visibility_log WHERE prompt_id=? ORDER BY id DESC LIMIT 1', [p.id]).catch(() => [[null]]);
      if (o.force || !last || (Date.now() - new Date(last.ran_at).getTime()) > INTERVAL_DAYS * 86400 * 1000) stale.push(p);
      if (stale.length >= limit) break;
    }
    let ran = 0, mentioned = 0;
    for (const p of stale) {
      const r = await runPrompt(pool, p, llmChat).catch(() => null);
      if (!r) continue; // LLM 不可用：跳过不编造
      await pool.query(
        'INSERT INTO ai_visibility_log (prompt_id, prompt, engine, target_domain, mentioned, position, cited_domains, answer_excerpt, context_source) VALUES (?,?,?,?,?,?,?,?,?)',
        [p.id, p.text, r.engine, p.target_domain, r.mentioned, r.position, r.cited_domains, r.answer_excerpt, r.context_source || 'knowledge_only']);
      ran++; if (r.mentioned) mentioned++;
    }
    return { ok: true, ran, mentioned, stale_total: stale.length };
  } catch (e) { return { ok: false, error: e.message, ran: 0 }; }
}

/** 汇总：每个 prompt 的提及率与近期趋势（admin 看板/未来收费报表的地基） */
async function summary(pool) {
  await ensureTables(pool);
  const [prompts] = await pool.query('SELECT id, text, category, target_domain, active FROM ai_prompts ORDER BY id').catch(() => [[]]);
  const out = [];
  for (const p of (prompts || [])) {
    const [logs] = await pool.query(
      'SELECT mentioned, engine, ran_at FROM ai_visibility_log WHERE prompt_id=? ORDER BY id DESC LIMIT 12', [p.id]).catch(() => [[]]);
    const runs = logs || [];
    out.push({
      id: p.id, text: p.text, category: p.category, target_domain: p.target_domain, active: !!p.active,
      runs: runs.length,
      mention_rate: runs.length ? +(runs.filter(r => r.mentioned).length / runs.length).toFixed(2) : null,
      trend: runs.map(r => ({ m: !!r.mentioned, at: r.ran_at })).reverse(),
      last_engine: runs.length ? runs[0].engine : null,
    });
  }
  const withData = out.filter(p => p.runs > 0);
  // 2026-12-02：分口径汇总——注入 llms.txt 与纯知识不可混算成一个百分比。
  const [byCtx] = await pool.query(
    "SELECT context_source, COUNT(*) n, SUM(mentioned) m FROM ai_visibility_log GROUP BY context_source").catch(() => [[]]);
  const byContext = {};
  for (const r of (byCtx || [])) {
    byContext[r.context_source || 'knowledge_only'] = { runs: Number(r.n), mentioned: Number(r.m || 0), rate: Number(r.n) ? +(Number(r.m || 0) / Number(r.n)).toFixed(2) : null };
  }
  return {
    prompts: out,
    total_runs: out.reduce((a, p) => a + p.runs, 0),
    overall_mention_rate: withData.length
      ? +(withData.reduce((a, p) => a + p.mention_rate * p.runs, 0) / Math.max(1, out.reduce((a, p) => a + p.runs, 0))).toFixed(2)
      : null,
    by_context: byContext,
    window_days: INTERVAL_DAYS,
  };
}

module.exports = { ensureTables, seedPrompts, runPrompt, visibilityTick, summary, SEED_PROMPTS, TARGET_DOMAIN, INTERVAL_DAYS };
