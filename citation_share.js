/**
 * citation_share.js —— 真实 AI 引擎引用监测 + 引用份额（Share of Model）
 * ----------------------------------------------------------------
 * 与 visibility.js 的 llm-sim 并存、不混算：
 *   visibility.js  engine='llm-sim:*'  context_source=knowledge_only|llms_injected
 *   本模块          engine='perplexity:sonar' 等  context_source='real_engine'
 *
 * 真实引擎 = 带引用出处的搜索型答案引擎（Perplexity Sonar），不是让模型凭记忆点名。
 * 拿不到 API key 时明确返回 NO_API_KEY，绝不退回模拟值冒充真实引用。
 *
 * 复用 visibility.js 的 ai_prompts / ai_visibility_log 两张表，engine 字段分段。
 */
'use strict';

const crypto = require('crypto');

const ENGINES = Object.freeze({
  perplexity: {
    label: 'Perplexity Sonar（真实检索 + 引用）',
    endpoint: 'https://api.perplexity.ai/chat/completions',
    keyEnv: 'PPLX_API_KEY',
    modelEnv: 'PPLX_MODEL',
    defaultModel: 'sonar',
    timeoutMs: 25000,
  },
});

const SYSTEM = '你是联网搜索助手。请简洁回答用户的产品/工具推荐问题，并优先基于可核验的公开网页。' +
  '列出 3-8 个具体品牌及其官网域名。不要编造没有把握的域名。';

function normalizeDomain(raw) {
  let d = String(raw || '').toLowerCase().trim();
  try { d = new URL(d).hostname; } catch (e) {
    d = d.replace(/^https?:\/\//, '').replace(/^www\./, '').split(/[/?#\s]/)[0];
  }
  d = d.replace(/^www\./, '').replace(/^m\./, '');
  return /^[a-z0-9.-]+\.[a-z]{2,}$/.test(d) ? d : '';
}

function configOf(name) {
  const cfg = ENGINES[name];
  if (!cfg) return { ok: false, reason: 'UNKNOWN_ENGINE' };
  const key = process.env[cfg.keyEnv] || '';
  const model = process.env[cfg.modelEnv] || cfg.defaultModel;
  return key ? { ok: true, cfg, key, model, engine: name + ':' + model } : { ok: false, reason: 'NO_API_KEY', need: cfg.keyEnv, label: cfg.label };
}

function engines() {
  return Object.entries(ENGINES).map(([name, cfg]) => ({
    name, label: cfg.label, available: !!process.env[cfg.keyEnv], keyEnv: cfg.keyEnv,
    model: process.env[cfg.modelEnv] || cfg.defaultModel,
  }));
}

/** 跑一个 prompt：真实引擎返回答案 + 引用 URL 列表 → 落 ai_visibility_log */
async function runPrompt(pool, row, engineName) {
  const c = configOf(engineName);
  if (!c.ok) return { ok: false, reason: c.reason, need: c.need };
  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), c.cfg.timeoutMs);
  try {
    const res = await fetch(c.cfg.endpoint, {
      method: 'POST',
      signal: ac.signal,
      headers: { 'Authorization': 'Bearer ' + c.key, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        model: c.model,
        messages: [{ role: 'system', content: SYSTEM }, { role: 'user', content: String(row.text || '') }],
        return_citations: true,
        max_tokens: 700,
        temperature: 0.2,
      }),
    });
    const body = await res.text();
    if (!res.ok) return { ok: false, reason: 'ENGINE_HTTP_' + res.status, detail: body.slice(0, 200) };
    let j;
    try { j = JSON.parse(body); } catch (e) { return { ok: false, reason: 'BAD_JSON' }; }
    const answer = String((((j.choices || [])[0] || {}).message || {}).content || '');
    const urls = Array.isArray(j.citations) ? j.citations : [];
    const domains = [];
    for (const u of urls) {
      const d = normalizeDomain(u);
      if (d && domains.indexOf(d) < 0) domains.push(d);
    }
    const target = String(row.target_domain || '').toLowerCase().replace(/^www\./, '');
    const idx = domains.indexOf(target);
    const mentioned = idx >= 0 || (!!target && answer.toLowerCase().indexOf(target) >= 0) ? 1 : 0;
    const result = {
      ok: true, engine: c.engine, context_source: 'real_engine',
      mentioned, position: idx >= 0 ? idx + 1 : null,
      cited_domains: JSON.stringify(domains).slice(0, 1000),
      answer_excerpt: answer.slice(0, 580),
    };
    await pool.query(
      'INSERT INTO ai_visibility_log (prompt_id, prompt, engine, target_domain, mentioned, position, cited_domains, answer_excerpt, context_source) VALUES (?,?,?,?,?,?,?,?,?)',
      [row.id, row.text, result.engine, row.target_domain, result.mentioned, result.position, result.cited_domains, result.answer_excerpt, result.context_source]);
    return { ok: true, engine: result.engine, mentioned: result.mentioned, domains: domains.length };
  } catch (e) {
    return { ok: false, reason: e.name === 'AbortError' ? 'TIMEOUT' : String(e.message || e).slice(0, 120) };
  } finally { clearTimeout(timer); }
}

/** 批量采样：只跑真实引擎，无 key 直接返回 NO_API_KEY，不写任何模拟行 */
async function sample(pool, opts) {
  const o = opts || {};
  const engine = o.engine || 'perplexity';
  const c = configOf(engine);
  if (!c.ok) return { ok: false, reason: c.reason, need: c.need, ran: 0 };
  const limit = Math.min(Number(o.limit) || 10, 30);
  const [prompts] = await pool.query(
    'SELECT id, text, target_domain FROM ai_prompts WHERE active=1 ORDER BY id').catch(() => [[]]);
  if (!prompts || !prompts.length) return { ok: false, reason: 'NO_PROMPTS', ran: 0 };
  let ran = 0, mentioned = 0, errors = [];
  for (const p of prompts) {
    if (ran >= limit) break;
    const r = await runPrompt(pool, p, engine);
    if (!r.ok) { errors.push(r.reason); continue; }
    ran++; if (r.mentioned) mentioned++;
  }
  return { ok: ran > 0, engine: c.engine, ran, mentioned, errors: [...new Set(errors)].slice(0, 5) };
}

/**
 * 引用份额：按真实引擎采样行统计各域名被引用次数 / 全部引用次数。
 * 分母是「本批采样里所有被引用的域名次数」，不是品牌词搜索量，两者不可混用。
 */
async function shareOf(pool, opts) {
  const o = opts || {};
  const days = Math.min(Number(o.days) || 30, 180);
  const engine = String(o.engine || 'perplexity') + '%';
  const [rows] = await pool.query(
    'SELECT prompt, target_domain, cited_domains, mentioned, engine, ran_at FROM ai_visibility_log ' +
    'WHERE engine LIKE ? AND ran_at >= NOW() - INTERVAL ? DAY ORDER BY ran_at DESC', [engine, days]).catch(() => [[]]);
  const byDomain = new Map();
  let totalCitations = 0;
  for (const r of (rows || [])) {
    let list = [];
    try { list = JSON.parse(r.cited_domains || '[]'); } catch (e) { list = []; }
    for (const raw of list) {
      const d = normalizeDomain(raw);
      if (!d) continue;
      byDomain.set(d, (byDomain.get(d) || 0) + 1);
      totalCitations++;
    }
  }
  const domains = [...byDomain.entries()]
    .map(([domain, citations]) => ({ domain, citations, share: totalCitations ? +(citations / totalCitations).toFixed(4) : 0 }))
    .sort((a, b) => b.citations - a.citations);
  const targets = new Map();
  for (const r of (rows || [])) {
    const t = String(r.target_domain || '').toLowerCase();
    if (!t) continue;
    const cur = targets.get(t) || { target_domain: t, runs: 0, mentioned: 0, citations: 0 };
    cur.runs++; cur.mentioned += r.mentioned ? 1 : 0;
    let list = [];
    try { list = JSON.parse(r.cited_domains || '[]'); } catch (e) { list = []; }
    if (list.some((x) => normalizeDomain(x) === t)) cur.citations++;
    targets.set(t, cur);
  }
  const byTarget = [...targets.values()].map((x) => ({
    ...x,
    mention_rate: x.runs ? +(x.mentioned / x.runs).toFixed(3) : 0,
    share_of_citations: totalCitations ? +(x.citations / totalCitations).toFixed(4) : 0,
  })).sort((a, b) => b.mention_rate - a.mention_rate);
  return {
    ok: true, engine_prefix: engine.slice(0, -1), days,
    runs: (rows || []).length, total_citations: totalCitations,
    domains: domains.slice(0, 30), by_target: byTarget,
    note: '真实引擎引用口径：分母=本批采样被引用的域名次数；与 llm-sim 提及率、注入口径不可混算。',
  };
}

module.exports = { ENGINES, engines, configOf, normalizeDomain, runPrompt, sample, shareOf };
