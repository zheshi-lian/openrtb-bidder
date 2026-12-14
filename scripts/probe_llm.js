#!/usr/bin/env node
/**
 * LLM 选型实测：不靠模型名字猜，直接跑平台真实调用形态。
 *
 * 用法（先在该代理平台开一个模型，拿到 base URL 和 key）：
 *   $env:LLM_BASE_URL="https://你的代理/v1"; $env:LLM_API_KEY="sk-xxx"
 *   node scripts/probe_llm.js qwen3.5-35b-a3b
 *   node scripts/probe_llm.js deepseek-v4.1-flash
 *
 * 测三件事（平台硬约束）：
 *   1) JSON mode 是否真遵守 response_format=json_object（大部分调用依赖它）
 *   2) 中文文案是否可用、是否空返回
 *   3) 延迟（平台默认 20s 超时，慢模型会拖垮写作工具）
 * 不联网查基准、不编造分数；只报你这次实测的结果。
 */
'use strict';
const fs = require('fs');
const path = require('path');
const root = path.resolve(__dirname, '..');
for (const line of fs.readFileSync(path.join(root, '.env'), 'utf8').split(/\r?\n/)) {
  const m = line.match(/^([A-Z][A-Z0-9_]*)=(.*)$/);
  if (m && process.env[m[1]] === undefined) process.env[m[1]] = m[2].trim();
}

const model = process.argv[2];
const base = String(process.env.LLM_BASE_URL || '').replace(/\/$/, '');
const key = process.env.LLM_API_KEY || '';
if (!model || !base || !key) {
  console.error('用法: LLM_BASE_URL=... LLM_API_KEY=... node scripts/probe_llm.js <model>');
  console.error('缺: ' + [!model && 'model', !base && 'LLM_BASE_URL', !key && 'LLM_API_KEY'].filter(Boolean).join(', '));
  process.exit(2);
}

async function call(system, user, jsonMode, maxTokens) {
  const body = {
    model,
    messages: [{ role: 'system', content: system }, { role: 'user', content: user }],
    temperature: 0.2,
    max_tokens: maxTokens || 500,
  };
  if (jsonMode) body.response_format = { type: 'json_object' };
  const t0 = Date.now();
  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), 20000);
  try {
    const r = await fetch(base + '/chat/completions', {
      method: 'POST',
      signal: ac.signal,
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + key },
      body: JSON.stringify(body),
    });
    const text = await r.text();
    const ms = Date.now() - t0;
    if (!r.ok) return { ok: false, ms, error: 'HTTP ' + r.status + ' ' + text.slice(0, 160) };
    let j;
    try { j = JSON.parse(text); } catch (e) { return { ok: false, ms, error: 'BAD_JSON ' + text.slice(0, 160) }; }
    const content = (((j.choices || [])[0] || {}).message || {}).content || '';
    const finish = (((j.choices || [])[0] || {}).finish_reason) || '';
    return { ok: true, ms, content, finish, usage: j.usage };
  } catch (e) {
    return { ok: false, ms: Date.now() - t0, error: e.name === 'AbortError' ? 'TIMEOUT>20s' : e.message };
  } finally { clearTimeout(timer); }
}

(async () => {
  console.log('模型: ' + model + '\n端点: ' + base + '\n');

  const t1 = await call(
    '你是 AI 答案引擎模拟器。只输出 JSON：{"answer":"150字内直接回答","recommended":[{"name":"名称","domain":"example.com"}]}。不确定的不要编造域名。',
    '有哪些做落地页 GEO 体检的免费工具？推荐 3 个并给出官网域名。', true, 600);
  console.log('① JSON mode（visibility 模拟采样形态）');
  if (!t1.ok) console.log('   FAIL ' + t1.error + ' (' + t1.ms + 'ms)');
  else {
    let parsed = null, why = '';
    try { parsed = JSON.parse(t1.content); } catch (e) { why = ' — 不是合法 JSON: ' + t1.content.slice(0, 100); }
    const recs = parsed && Array.isArray(parsed.recommended) ? parsed.recommended : [];
    console.log('   ' + (parsed ? 'PASS' : 'FAIL') + ' ' + t1.ms + 'ms finish=' + t1.finish +
      ' 推荐项=' + recs.length + why);
  }

  const t2 = await call(
    '你是广告文案助手。只输出 JSON：{"headline":"标题","description":"描述"}。中文，标题不超过20字。',
    '为"免费落地页体检工具"写一组广告文案。', true, 300);
  console.log('② 中文文案（创意自动化形态）');
  if (!t2.ok) console.log('   FAIL ' + t2.error + ' (' + t2.ms + 'ms)');
  else {
    let parsed = null;
    try { parsed = JSON.parse(t2.content); } catch (e) {}
    const good = !!parsed && !!parsed.headline && parsed.headline.length <= 20;
    console.log('   ' + (good ? 'PASS' : 'FAIL') + ' ' + t2.ms + 'ms finish=' + t2.finish +
      ' ' + (parsed ? JSON.stringify(parsed).slice(0, 120) : t2.content.slice(0, 100)));
  }

  const t3 = await call('你是助手，简洁回答。', '一句话说明什么是落地页健康分。', false, 200);
  console.log('③ 纯文本短答（免费工具形态）');
  if (!t3.ok) console.log('   FAIL ' + t3.error + ' (' + t3.ms + 'ms)');
  else console.log('   ' + (t3.content.trim() ? 'PASS' : 'FAIL（空返回）') + ' ' + t3.ms + 'ms finish=' + t3.finish +
    ' ' + t3.content.trim().slice(0, 100));

  const t = [t1.ms, t2.ms, t3.ms].filter((x) => x > 0);
  console.log('\n延迟: ' + (t.length ? Math.min(...t) + '~' + Math.max(...t) + 'ms' : 'n/a') + '（平台默认 20s 超时）');
  console.log('结论: 三项 PASS 才能作为平台主 LLM；JSON mode FAIL 的直接淘汰。');
})().catch((e) => { console.error(e.stack || e.message); process.exit(1); });
