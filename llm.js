// llm.js —— 意图 Agent 真实 LLM 接入层（OpenAI 兼容协议）
// 支持 通义千问(DashScope) / OpenAI / DeepSeek / 商汤 Sensenova，通过环境变量切换；
// 未配置 API Key 时自动回落到本地启发式，保证原型在没有 Key 时也能跑。
// 不依赖 dotenv：自带极简 .env 解析，免去额外安装。
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

// 极简 .env 加载（免装 dotenv）。.env 为权威配置：显式覆盖同名 OS 环境变量，
// 便于本地/演示用 .env 锁定关键开关（如 LLM_LIVE_MATCH=0），不受遗留 OS 环境变量干扰。
try {
  const envPath = path.join(__dirname, '.env');
  if (fs.existsSync(envPath)) {
    fs.readFileSync(envPath, 'utf8').split('\n').forEach(line => {
      const m = line.match(/^\s*([\w.-]+)\s*=\s*(.*)\s*$/);
      if (m) {
        const k = m[1];
        // 神经塔开关由启动脚本/PM2 注入，.env 不得反向覆盖（否则 NEURAL_ENGINE=0 会静默关塔）。
        if (k.indexOf('NEURAL_') === 0 && process.env[k] !== undefined) return;
        process.env[k] = m[2].replace(/^["']|["']$/g, '');
      }
    });
  }
} catch (e) {}

const PROVIDERS = {
  dashscope: { baseURL: 'https://dashscope.aliyuncs.com/compatible-mode/v1', model: 'qwen-plus', keyEnv: 'DASHSCOPE_API_KEY' },
  openai:    { baseURL: 'https://api.openai.com/v1', model: 'gpt-4o-mini', keyEnv: 'OPENAI_API_KEY' },
  deepseek:  { baseURL: 'https://api.deepseek.com/v1', model: 'deepseek-chat', keyEnv: 'DEEPSEEK_API_KEY' },
  sensenova: { baseURL: 'https://token.sensenova.cn/v1', model: 'sensenova-6.8-flash-lite', keyEnv: 'SENSENOVA_API_KEY' },
  // agtcloud 代理（免费 AI 工具的默认提供方：中文命理/写作类内容质量更稳）。
  // keyEnv = AGT_API_KEY（只放 .env，绝不进源码）；模型 qwen3.5-35b-a3b。
  agtcloud:  { baseURL: (process.env.AGT_BASE_URL || 'https://api.agtcloud.cn/v1').replace(/\/$/, ''), model: process.env.AGT_MODEL || 'qwen3.5-35b-a3b', keyEnv: 'AGT_API_KEY' },
  // 自定义 OpenAI 兼容端点（任意 /v1/chat/completions 实现，如第三方代理/私有化部署）
  custom:    { baseURL: (process.env.LLM_BASE_URL || 'https://api.openai.com/v1').replace(/\/$/, ''), model: process.env.LLM_MODEL || 'gpt-4o-mini', keyEnv: 'LLM_API_KEY' },
};

// 主供应商：LLM_PROVIDER 指定；未指定则用 dashscope(通义千问/Qwen)
const PRIMARY = PROVIDERS[process.env.LLM_PROVIDER || 'dashscope'] || PROVIDERS.dashscope;
// 多供应商回退：主供应商额度耗尽/故障时，自动切换到其它已配置 Key 的供应商，避免单点失效
function availableProviders() {
  const list = [];
  if (process.env[PRIMARY.keyEnv]) list.push(PRIMARY);
  for (const k of Object.keys(PROVIDERS)) {
    const p = PROVIDERS[k];
    if (p !== PRIMARY && process.env[p.keyEnv]) list.push(p);
  }
  return list;
}

// ── 运行时配置（管理后台「AI 设置」页直接改，不用重启、不用动 .env）──────────
// 密钥一律加密落库（AES-256-GCM），接口只回显后 4 位；解密只在发请求那一刻发生在内存里。
function deriveKey() {
  const raw = process.env.ACCOUNT_ENC_KEY || process.env.RW_SECRET || 'applink-account-enc-key';
  return crypto.createHash('sha256').update(String(raw)).digest();
}
function encryptStr(plain) {
  const iv = crypto.randomBytes(12);
  const c = crypto.createCipheriv('aes-256-gcm', deriveKey(), iv);
  const body = Buffer.concat([c.update(String(plain), 'utf8'), c.final()]);
  return iv.toString('base64') + '.' + c.getAuthTag().toString('base64') + '.' + body.toString('base64');
}
function decryptStr(packed) {
  try {
    const [ivB, tagB, bodyB] = String(packed || '').split('.');
    const d = crypto.createDecipheriv('aes-256-gcm', deriveKey(), Buffer.from(ivB, 'base64'));
    d.setAuthTag(Buffer.from(tagB, 'base64'));
    return Buffer.concat([d.update(Buffer.from(bodyB, 'base64')), d.final()]).toString('utf8');
  } catch (e) { return ''; }
}
// 估算单价（元 / 百万 token）。查不到的模型按 0 计，并在 UI 明确标注"估算"——
// 用量数字是真的（来自接口返回），成本只是量级参考，不作为计费依据。
const PRICE_PER_MTOK = {
  'qwen-plus': { in: 0.8, out: 2.0 }, 'qwen-max': { in: 2.4, out: 9.6 }, 'qwen-turbo': { in: 0.3, out: 0.6 },
  'gpt-4o-mini': { in: 1.07, out: 4.28 }, 'gpt-4o': { in: 18.1, out: 72.4 },
  'deepseek-chat': { in: 1.0, out: 2.0 }, 'sensenova-6.8-flash-lite': { in: 0.2, out: 0.6 },
};
function priceOf(model) { return PRICE_PER_MTOK[String(model || '')] || { in: 0, out: 0 }; }

let _pool = null;
let _tableReady = false;
async function attachPool(pool) {
  _pool = pool;
  if (_tableReady || !pool) return;
  try {
    await pool.query(`CREATE TABLE IF NOT EXISTS llm_usage (
      id BIGINT AUTO_INCREMENT PRIMARY KEY, day DATE NOT NULL, provider VARCHAR(32) NOT NULL,
      model VARCHAR(64) NOT NULL DEFAULT '', calls INT DEFAULT 0, ok_calls INT DEFAULT 0, err_calls INT DEFAULT 0,
      prompt_tokens BIGINT DEFAULT 0, completion_tokens BIGINT DEFAULT 0, ms_total BIGINT DEFAULT 0,
      cost_est_cny DECIMAL(12,6) DEFAULT 0, UNIQUE KEY uk_day (day, provider, model))`);
    _tableReady = true;
  } catch (e) { /* 建表失败不阻塞服务，用量暂存内存 */ }
}
// 记一次调用：成功失败都记（失败也是真实的成本与稳定性信号）
async function recordUsage(rec) {
  const day = new Date().toISOString().slice(0, 10);
  const model = String(rec.model || MODEL || '');
  const price = priceOf(model);
  const cost = ((rec.prompt_tokens || 0) * price.in + (rec.completion_tokens || 0) * price.out) / 1e6;
  if (!_pool) return;
  await _pool.query(`INSERT INTO llm_usage (day,provider,model,calls,ok_calls,err_calls,prompt_tokens,completion_tokens,ms_total,cost_est_cny)
    VALUES (?,?,?,1,?,?,?,?,?,?) ON DUPLICATE KEY UPDATE calls=calls+1,
    ok_calls=ok_calls+VALUES(ok_calls), err_calls=err_calls+VALUES(err_calls),
    prompt_tokens=prompt_tokens+VALUES(prompt_tokens), completion_tokens=completion_tokens+VALUES(completion_tokens),
    ms_total=ms_total+VALUES(ms_total), cost_est_cny=cost_est_cny+VALUES(cost_est_cny)`,
    [day, rec.provider || PRIMARY.keyEnv, model, rec.ok ? 1 : 0, rec.ok ? 0 : 1, rec.prompt_tokens || 0, rec.completion_tokens || 0, rec.ms || 0, cost.toFixed(6)]).catch(() => {});
}
async function usageSummary(days = 30) {
  const since = new Date(Date.now() - days * 86400000).toISOString().slice(0, 10);
  if (!_pool) return { days, since, total_calls: 0, ok_rate: null, cost_est_cny: 0, by_day: [], by_provider: [] };
  const [byDay] = await _pool.query('SELECT day, SUM(calls) calls, SUM(ok_calls) ok, SUM(err_calls) err, SUM(prompt_tokens+completion_tokens) tokens, SUM(ms_total) ms, SUM(cost_est_cny) cost FROM llm_usage WHERE day>=? GROUP BY day ORDER BY day', [since]).catch(() => [[]]);
  const [byProv] = await _pool.query('SELECT provider, model, SUM(calls) calls, SUM(ok_calls) ok, SUM(err_calls) err, SUM(cost_est_cny) cost, MAX(day) last_day FROM llm_usage WHERE day>=? GROUP BY provider, model ORDER BY calls DESC', [since]).catch(() => [[]]);
  const [tot] = await _pool.query('SELECT SUM(calls) c, SUM(ok_calls) ok, SUM(cost_est_cny) cost FROM llm_usage WHERE day>=?', [since]).catch(() => [[]]);
  const calls = Number(tot[0] && tot[0].c) || 0;
  return {
    days, since, total_calls: calls,
    ok_rate: calls ? +((Number(tot[0].ok) || 0) / calls).toFixed(4) : null,
    cost_est_cny: +(Number(tot[0].cost) || 0).toFixed(4),
    by_day: byDay || [], by_provider: byProv || [],
  };
}
// 把管理后台保存的配置热生效：改完立即用于后续调用，不需要重启进程
function applyRuntimeConfig(cfg) {
  if (cfg.provider && PROVIDERS[cfg.provider]) process.env.LLM_PROVIDER = cfg.provider;
  if (cfg.model) process.env.LLM_MODEL = cfg.model;
  if (cfg.base_url) process.env.LLM_BASE_URL = cfg.base_url;
  if (cfg.api_key) process.env[PROVIDERS[cfg.provider || process.env.LLM_PROVIDER || 'dashscope'].keyEnv] = cfg.api_key;
  if (cfg.hot_path != null) {
    // 【2026-10-24 禁用运行时开启出价热路径】竞价响应预算 <100ms（SSP 超时即丢标），
    // 同步 LLM 评分即使在 race 预算内也会吃掉多候选的评分时间（实测候选≥4 即全场 no-bid）。
    // 运行时配置只允许【关闭】，不允许开启；要开只能改启动 env 并做最坏情况延迟评估。
    if (cfg.hot_path) {
      console.warn('[llm] 拒绝运行时开启 LLM 出价热路径（竞价 <100ms 预算，同步 LLM 已于 2026-10-24 移出热路径）');
      process.env.LLM_HOT_PATH = '0';
    } else {
      process.env.LLM_HOT_PATH = '0';
      process.env.LLM_LIVE_MATCH = '0';
    }
  }
  const list = availableProviders();
  module.exports.ENABLED = list.length > 0;
  module.exports.LIVE_MATCH = module.exports.ENABLED && process.env.LLM_LIVE_MATCH === '1';
  module.exports.PROVIDER = PROVIDERS[process.env.LLM_PROVIDER || 'dashscope'] || PROVIDERS.dashscope;
  module.exports.MODEL = process.env.LLM_MODEL || module.exports.PROVIDER.model;
  return { provider: module.exports.PROVIDER.keyEnv, model: module.exports.MODEL, enabled: module.exports.ENABLED, liveMatch: module.exports.LIVE_MATCH };
}
const PROVIDER_LIST = availableProviders();
const ENABLED = PROVIDER_LIST.length > 0;                  // 是否至少配置了一个可用 LLM
const LIVE_MATCH = ENABLED && process.env.LLM_LIVE_MATCH === '1'; // 竞价热路径是否用 LLM 评分（默认关，仅创建/演示时用 LLM，更稳更省）
const MODEL = process.env.LLM_MODEL || PRIMARY.model;
const PROVIDER = PRIMARY;
// 可选代理（绕过 Cloudflare 等 WAF 拦截）：LLM_PROXY 或 HTTPS_PROXY。无 undici 依赖时降级为直连。
let _dispatcher = null;
(function setupProxy() {
  const proxy = process.env.LLM_PROXY || process.env.HTTPS_PROXY || process.env.https_proxy || '';
  if (!proxy) return;
  try {
    const undici = require('undici');
    if (undici && undici.ProxyAgent) { _dispatcher = new undici.ProxyAgent(proxy); console.warn('[llm] 已启用代理访问:', proxy); }
  } catch (e) { console.warn('[llm] 未安装 undici，无法走代理（请 npm i undici，或改用可达端点）:', e.message); }
})();

// 每个供应商独立熔断器：连续 3 次失败熔断 60s，避免单供应商抖动拖垮竞价
const providerState = {};
function pstate(keyEnv) { return providerState[keyEnv] || (providerState[keyEnv] = { failures: 0, brokenUntil: 0 }); }

async function chat(system, user, jsonMode = true, opts = {}) {
  if (!ENABLED) return null;
  // opts.provider = keyEnv 名（如 'AGT_API_KEY'）：调用方指定提供方时优先用它
  //（免费 AI 工具走 agtcloud，竞价/创意路径仍用平台默认，互不干扰）。
  let candidates = PROVIDER_LIST.filter(p => Date.now() >= pstate(p.keyEnv).brokenUntil);
  let want = null;
  if (opts.provider) {
    want = PROVIDERS[opts.provider];
    if (want && process.env[want.keyEnv]) {
      const rest = candidates.filter(p => p !== want);
      candidates = (Date.now() >= pstate(want.keyEnv).brokenUntil ? [want] : []).concat(rest);
    }
  }
  if (!candidates.length) return null; // 全部熔断中：快速回落启发式，避免拖垮竞价
  let lastErr = null;
  for (const p of candidates) {
    const st = pstate(p.keyEnv);
    const t0 = Date.now();
    // ⚠ opts.model 只对【调用方显式指定的那个供应商】生效，绝不能套用到回退链路上的其它供应商：
    // 曾经 agtcloud 的 qwen3.5-35b-a3b 被拿去请求 deepseek 端点 → 首选失败后所有回退全部失败 →
    // 现象是"配了 Key 却一直走本地兜底"。指定模型与指定供应商必须成对，回退时用各家自己的默认模型。
    const model = (opts.model && p === want) ? opts.model : (process.env.LLM_MODEL || p.model);
    const body = {
      model,
      messages: [{ role: 'system', content: system }, { role: 'user', content: user }],
      temperature: opts.temperature != null ? opts.temperature : 0.2,
    };
    if (opts.maxTokens) body.max_tokens = opts.maxTokens;
    if (jsonMode) body.response_format = { type: 'json_object' };
    const ctrl = new AbortController();
    // 默认 20s：商汤日日新等免费档端点单程延迟 5–6s，3.5s 会误熔断；可用 LLM_TIMEOUT_MS 覆盖
    const timer = setTimeout(() => ctrl.abort(), opts.timeoutMs || (Number(process.env.LLM_TIMEOUT_MS) || 20000));
    try {
      const r = await fetch(`${p.baseURL}/chat/completions`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${process.env[p.keyEnv]}` },
        body: JSON.stringify(body),
        signal: ctrl.signal,
        ...(_dispatcher ? { dispatcher: _dispatcher } : {}),
      });
      if (!r.ok) { st.failures++; if (st.failures >= 3) st.brokenUntil = Date.now() + 60000; lastErr = `LLM ${r.status} (${p.keyEnv})`; continue; }
      st.failures = 0;
      const j = await r.json();
      const content = (j.choices && j.choices[0] && j.choices[0].message && j.choices[0].message.content) || '';
      const u = (j && j.usage) || {};
      recordUsage({ provider: p.keyEnv, model, ok: true, prompt_tokens: Number(u.prompt_tokens) || 0, completion_tokens: Number(u.completion_tokens) || 0, ms: Date.now() - t0 });
      // 非 JSON（如 Cloudflare 拦截页/HTML 错误页）说明端点不可用：计入熔断，避免反复空耗竞价延迟
      if (jsonMode && /^\s*<(!doctype|html)/i.test(content)) { st.failures++; if (st.failures >= 3) st.brokenUntil = Date.now() + 60000; lastErr = 'LLM 返回非 JSON(疑似被拦截)'; continue; }
      return jsonMode ? parseJsonRobust(content) : content;
    } catch (e) {
      st.failures++; if (st.failures >= 3) st.brokenUntil = Date.now() + 60000; lastErr = e.message + ` (${p.keyEnv})`;
      recordUsage({ provider: p.keyEnv, model, ok: false, ms: Date.now() - t0 });
      continue;
    } finally {
      clearTimeout(timer);
    }
  }
  console.error('[llm] 所有供应商均不可用, last=', lastErr);
  return null;
}

// ===== 流式 chat（2026-10-30）=====
// 为什么要有这一条独立路径：免费 AI 工具 deep 档实测 33–35s 整包才回（sensenova-6.8-flash-lite），
// 用户面对的是纯空白等待。流式把首 token 时间压到 ~2s，体感先"活"过来，后端口径不变。
// 纪律：
//  · 供应商选择 / 熔断 / 超时 与 chat() 完全同源，只是 body 加 stream:true；
//  · 流式不加 response_format（各家对 json_object + stream 的支持不一致，且流式调用方本就要正文）；
//  · 任一步失败都 continue 到下一个供应商，拿不到任何内容时返回 null，由调用方走本地兜底；
//  · onDelta 抛错不中断读取（前端断开连接不应把这次生成判成失败）。
async function chatStream(system, user, opts = {}, onDelta) {
  if (!ENABLED) return null;
  let candidates = PROVIDER_LIST.filter(p => Date.now() >= pstate(p.keyEnv).brokenUntil);
  let want = null;
  if (opts.provider) {
    want = PROVIDERS[opts.provider];
    if (want && process.env[want.keyEnv]) {
      const rest = candidates.filter(p => p !== want);
      candidates = (Date.now() >= pstate(want.keyEnv).brokenUntil ? [want] : []).concat(rest);
    }
  }
  if (!candidates.length) return null;
  let lastErr = null;
  for (const p of candidates) {
    const st = pstate(p.keyEnv);
    const t0 = Date.now();
    const model = (opts.model && p === want) ? opts.model : (process.env.LLM_MODEL || p.model);
    const body = {
      model,
      messages: [{ role: 'system', content: system }, { role: 'user', content: user }],
      temperature: opts.temperature != null ? opts.temperature : 0.2,
      stream: true
    };
    if (opts.maxTokens) body.max_tokens = opts.maxTokens;
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), opts.timeoutMs || (Number(process.env.LLM_TIMEOUT_MS) || 20000));
    try {
      const r = await fetch(`${p.baseURL}/chat/completions`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${process.env[p.keyEnv]}` },
        body: JSON.stringify(body),
        signal: ctrl.signal,
        ...(_dispatcher ? { dispatcher: _dispatcher } : {}),
      });
      if (!r.ok || !r.body) { st.failures++; if (st.failures >= 3) st.brokenUntil = Date.now() + 60000; lastErr = `LLM ${r.status} (${p.keyEnv})`; continue; }
      st.failures = 0;
      const reader = r.body.getReader();
      const dec = new TextDecoder();
      let buf = '', full = '';
      // SSE：逐行解析 `data: {...}`，只取 choices[0].delta.content
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        buf += dec.decode(value, { stream: true });
        let nl;
        while ((nl = buf.indexOf('\n')) >= 0) {
          const line = buf.slice(0, nl).trim();
          buf = buf.slice(nl + 1);
          if (!line || line.indexOf('data:') !== 0) continue;
          const d = line.slice(5).trim();
          if (!d || d === '[DONE]') continue;
          let j = null;
          try { j = JSON.parse(d); } catch (e) { continue; }
          const piece = (j.choices && j.choices[0] && j.choices[0].delta && j.choices[0].delta.content) || '';
          if (piece) {
            full += piece;
            if (typeof onDelta === 'function') { try { onDelta(piece); } catch (e) {} }
          }
        }
      }
      recordUsage({ provider: p.keyEnv, model, ok: true, prompt_tokens: 0, completion_tokens: 0, ms: Date.now() - t0 });
      if (!full.trim()) { lastErr = 'EMPTY_STREAM' + ` (${p.keyEnv})`; continue; }
      return full;
    } catch (e) {
      st.failures++; if (st.failures >= 3) st.brokenUntil = Date.now() + 60000; lastErr = e.message + ` (${p.keyEnv})`;
      recordUsage({ provider: p.keyEnv, model, ok: false, ms: Date.now() - t0 });
      continue;
    } finally {
      clearTimeout(timer);
    }
  }
  console.error('[llm] 流式：所有供应商均不可用, last=', lastErr);
  return null;
}

// ===== Embedding：用于"异步缓存化"相关性（热路径不阻塞）=====
// 仅 OpenAI / DashScope 支持 embeddings；优先用它们，仍走多供应商回退与熔断。
const EMBED_SUPPORT = { openai: 'text-embedding-3-small', dashscope: 'text-embedding-v2' };
function embedProviders() { return PROVIDER_LIST.filter(p => EMBED_SUPPORT[p.keyEnv]); }
async function embed(text) {
  if (!text) return null;
  const ps = embedProviders(); if (!ps.length) return null; // 无 embedding 供应商 → 回落启发式
  for (const p of ps) {
    const st = pstate(p.keyEnv);
    if (Date.now() < st.brokenUntil) continue;
    const model = process.env.EMBED_MODEL || EMBED_SUPPORT[p.keyEnv];
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 3500);
    try {
      const r = await fetch(`${p.baseURL}/embeddings`, {
        method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${process.env[p.keyEnv]}` },
        body: JSON.stringify({ model, input: String(text).slice(0, 4000) }), signal: ctrl.signal,
        ...(_dispatcher ? { dispatcher: _dispatcher } : {}),
      });
      if (!r.ok) { st.failures++; if (st.failures >= 3) st.brokenUntil = Date.now() + 60000; continue; }
      st.failures = 0;
      const j = await r.json();
      const v = j.data && j.data[0] && j.data[0].embedding;
      if (Array.isArray(v) && v.length) return v;
    } catch (e) { st.failures++; if (st.failures >= 3) st.brokenUntil = Date.now() + 60000; continue; }
    finally { clearTimeout(timer); }
  }
  return null;
}
function cosine(a, b) {
  if (!a || !b || a.length !== b.length) return 0;
  let d = 0, na = 0, nb = 0;
  for (let i = 0; i < a.length; i++) { d += a[i] * b[i]; na += a[i] * a[i]; nb += b[i] * b[i]; }
  return (na && nb) ? d / (Math.sqrt(na) * Math.sqrt(nb)) : 0;
}

// 容错解析：去 ```json 围栏、截取首尾 {} 之间的内容，避免 Sensenova 在 JSON 前后夹带说明文字
function parseJsonRobust(text) {
  if (!text) return null;
  let s = String(text).trim();
  s = s.replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/i, '').trim();
  const a = s.indexOf('{'); const b = s.lastIndexOf('}');
  if (a >= 0 && b > a) s = s.slice(a, b + 1);
  try { return JSON.parse(s); } catch (e) { return null; }
}

function stripHtml(s) {
  return String(s || '').replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 500);
}

// ── 意图画像 + 本地化（AI 创意自动化的上游）──────────────────────────────
// 为什么要有这一层：素材生成（gen-ab / A/B 变体）必须先知道「卖什么、给谁、要什么」，
// 否则生成的只是漂亮但不相干的文案。这里一次性输出：
//   category(行业细分) / goal(转化目标) / tags(精准标签) / audience(受众画像) / usp(核心卖点)
//   并按广告主地区自动判定语种，产出【当地语种】的 CTA 与标题变体，直接喂 A/B 素材生成。
// 鲁棒性：LLM 未配置 / 熔断 / 解析失败 → 全部走启发式回落，绝不返回 null，
//         保证下游（建计划、素材生成）不因"缺 Key"而阻塞或报错。
const GEO_LANG = {
  CN: 'zh-CN', HK: 'zh-HK', TW: 'zh-TW', US: 'en-US', GB: 'en-GB', IN: 'en-IN',
  JP: 'ja-JP', KR: 'ko-KR', BR: 'pt-BR', MX: 'es-MX', ES: 'es-ES', DE: 'de-DE',
  FR: 'fr-FR', RU: 'ru-RU', ID: 'id-ID', TH: 'th-TH', VN: 'vi-VN', TR: 'tr-TR', SA: 'ar-SA',
};
const CTA_BY_LANG = {
  'zh-CN': ['立即下载', '免费试用', '马上体验', '查看详情'],
  'zh-TW': ['立即下載', '免費試用', '馬上體驗', '查看詳情'],
  'en-US': ['Download now', 'Try it free', 'Get started', 'Learn more'],
  'en-GB': ['Download now', 'Try it free', 'Get started', 'Find out more'],
  'en-IN': ['Download now', 'Try free', 'Get started', 'Know more'],
  'ja-JP': ['今すぐダウンロード', '無料で試す', '今すぐ体験', '詳細を見る'],
  'ko-KR': ['지금 다운로드', '무료 체험', '바로 시작', '자세히 보기'],
  'pt-BR': ['Baixar agora', 'Teste grátis', 'Comece agora', 'Saiba mais'],
  'es-MX': ['Descargar ahora', 'Prueba gratis', 'Comenzar', 'Ver más'],
  'es-ES': ['Descargar ahora', 'Prueba gratis', 'Empezar', 'Ver más'],
  'de-DE': ['Jetzt herunterladen', 'Kostenlos testen', 'Jetzt starten', 'Mehr erfahren'],
  'fr-FR': ['Télécharger', 'Essai gratuit', 'Commencer', 'En savoir plus'],
  'ru-RU': ['Скачать', 'Попробовать бесплатно', 'Начать', 'Подробнее'],
  'id-ID': ['Unduh sekarang', 'Coba gratis', 'Mulai sekarang', 'Pelajari lagi'],
  'th-TH': ['ดาวน์โหลดเลย', 'ทดลองฟรี', 'เริ่มต้นใช้งาน', 'ดูเพิ่มเติม'],
  'vi-VN': ['Tải ngay', 'Dùng thử miễn phí', 'Bắt đầu', 'Xem thêm'],
  'tr-TR': ['Şimdi indir', 'Ücretsiz dene', 'Hemen başla', 'Daha fazla'],
  'ar-SA': ['حمّل الآن', 'جرّب مجانًا', 'ابدأ الآن', 'اعرف المزيد'],
};
const TITLE_BY_GOAL = {
  install:   ['{product}：{usp}', '下载 {product}，{usp}', '{usp} —— {product}'],
  activate:  ['{product}：{usp}，新人立享', '用 {product} {usp}', '{product} 帮你 {usp}'],
  subscribe: ['{product} 会员：{usp}', '升级 {product}，{usp}', '{product} · {usp}'],
  purchase:  ['{product} 特惠：{usp}', '{product}｜{usp}', '入手 {product}，{usp}'],
  retention: ['{product} 回来了：{usp}', '继续用 {product}，{usp}', '{product} · {usp}'],
};
const GOAL_BY_CATEGORY = {
  game: 'install', casual: 'install', puzzle: 'install',
  tools: 'activate', utility: 'activate', productivity: 'activate',
  ai_assistant: 'activate', ai_writing: 'subscribe', ai_image: 'subscribe', ai_coding: 'subscribe',
  education: 'subscribe', finance: 'activate', ecommerce: 'purchase', social: 'activate',
};

function langOf(geo) {
  const g = String(geo || '').toUpperCase().trim();
  return GEO_LANG[g] || (process.env.DEFAULT_LOCALE || 'zh-CN');
}
function fillTpl(tpl, v) {
  return String(tpl || '').replace(/\{product\}/g, v.product || '')
    .replace(/\{usp\}/g, v.usp || '').replace(/\s+/g, ' ').trim();
}
// 启发式画像：没有 LLM 时的兜底（保证 category/goal/tags 至少有值，不为空）
function heuristicIntent(c) {
  const cat = String(c.app_category || '').trim();
  const geoArr = String(c.country || c.geo || '').toUpperCase().split(/[,\s]+/)
    .filter(s => /^[A-Z]{2}$/.test(s));
  const goal = GOAL_BY_CATEGORY[cat] || 'install';
  const product = String(c.name || c.product || '').trim();
  const tags = [cat, ...String(c.intent_tags || '').split(',').map(s => s.trim())].filter(Boolean);
  return {
    category: cat, goal, tags: [...new Set(tags)],
    audience: '', usp: product, geo: geoArr.length ? geoArr : [],
    keywords: [], summary: '', source: 'heuristic',
  };
}

// 从广告主 campaign 抽取意图画像（LLM 优先，回落启发式）
async function extractDemandIntent(campaign) {
  const c = campaign || {};
  const base = heuristicIntent(c);
  let r = null;
  if (ENABLED) {
    try {
      const sys = '你是程序化广告平台的意图理解专家，只输出 JSON，不要任何解释文字。';
      const user = `分析以下广告主投放信息，抽取真实购买意图画像，必须返回 JSON：
{"category":"行业细分(英文slug)","goal":"install|activate|subscribe|purchase|retention","tags":["意图标签/关键词"],"audience":"目标人群一句话","usp":"核心卖点一句话(20字内)","geo":["国家代码如US,CN"],"keywords":["扩展关键词"],"summary":"一句话意图概括"}
Campaign:
名称: ${c.name || ''}
广告主: ${c.advertiser || ''}
素材: ${stripHtml(c.creative_html)}
落地页: ${c.landing_url || ''}
品类: ${c.app_category || ''}
地区: ${c.country || ''}
目标: ${c.goal || ''}
兴趣: ${c.interest || ''}`;
      r = await chat(sys, user, true);
    } catch (e) { r = null; }
  }
  const m = Object.assign({}, base, r || {});
  const tags = [...new Set([...(m.tags || []), ...(m.keywords || [])].map(String))].filter(Boolean);
  const geo = Array.isArray(m.geo) && m.geo.length ? m.geo : base.geo;
  const goal = ['install', 'activate', 'subscribe', 'purchase', 'retention'].includes(String(m.goal || '')) ? m.goal : base.goal;
  const profile = {
    tags, product: String(c.name || c.product || '').trim(),
    category: m.category || base.category, goal,
    audience: m.audience || '', usp: m.usp || base.usp,
    geo, locale: langOf(geo[0]), summary: m.summary || '',
    source: r ? 'llm' : 'heuristic',
  };
  return { profile, tags };
}

// 本地化变体：按语种产出 CTA / 标题（LLM 优先，回落模板，永不为空）
async function localizedVariants(profile, n = 3) {
  const p = profile || {};
  const locale = p.locale || langOf((p.geo || [])[0]);
  const cnt = Math.max(1, Math.min(8, Number(n) || 3));
  if (ENABLED) {
    try {
      const sys = '你是广告文案本地化专家，只输出 JSON，不要解释。';
      const user = `为下面的产品生成 ${cnt} 条【${locale}】广告标题与 ${cnt} 条 CTA，必须使用当地习惯用语，不要直译：
{"titles":["..."],"ctas":["..."]}
产品: ${p.product || ''}｜品类: ${p.category || ''}｜卖点: ${p.usp || ''}｜目标: ${p.goal || 'install'}｜人群: ${p.audience || ''}`;
      const r = await chat(sys, user, true);
      const t = Array.isArray(r && r.titles) ? r.titles.filter(Boolean).slice(0, cnt) : [];
      const ct = Array.isArray(r && r.ctas) ? r.ctas.filter(Boolean).slice(0, cnt) : [];
      if (t.length) {
        return { locale, source: 'llm', titles: t, ctas: ct.length ? ct : (CTA_BY_LANG[locale] || CTA_BY_LANG['zh-CN']).slice(0, cnt) };
      }
    } catch (e) { /* 熔断/解析失败 → 回落模板 */ }
  }
  const tpls = TITLE_BY_GOAL[p.goal] || TITLE_BY_GOAL.install;
  const titles = [];
  for (let i = 0; i < cnt; i++) titles.push(fillTpl(tpls[i % tpls.length], { product: p.product, usp: p.usp || p.category }));
  return { locale, source: 'heuristic', titles, ctas: (CTA_BY_LANG[locale] || CTA_BY_LANG['zh-CN']).slice(0, cnt) };
}


// 从媒体方落地页文本抽取供给画像（合规 supply crawler：仅抓对方声明的 site_url）
async function extractSupplyTags(text) {
  const sys = '你是广告供给端(媒体方)理解专家，只输出 JSON，不要解释。';
  const user = `分析以下媒体方落地页文本，抽取其流量/受众画像，返回 JSON:
{"category":"APP或内容品类(英文slug)","geo":["国家代码如US,CN"],"keywords":["受众/内容关键词"],"tags":["意图标签"],"summary":"一句话受众概括"}
文本: ${String(text || '').slice(0, 2000)}`;
  const r = await chat(sys, user, true);
  if (!r) return null;
  return {
    category: r.category || '', geo: r.geo || [], keywords: r.keywords || [],
    tags: r.tags || [], summary: r.summary || '',
  };
}

// 启发式回落（无 LLM 或解析失败时）
function heuristicRelevance(tags, ctx) {
  if (!tags || !tags.length) return { score: 0, reason: '无意图标签' };
  const hay = [ctx.app_category, ctx.country, ...(ctx.keywords || [])].map(s => String(s || '').toLowerCase());
  let hit = 0;
  tags.forEach(t => { if (hay.some(h => h && (h.includes(t) || t.includes(h)))) hit++; });
  return { score: hit / tags.length, reason: '关键词重合(启发式)' };
}

const matchCache = new Map();
function cacheKey(profile, ctx) {
  return JSON.stringify({ p: profile, c: { app_category: ctx.app_category, country: ctx.country, keywords: ctx.keywords } });
}

// 供给上下文 vs 广告主意图画像 → 相关性打分（真实 LLM，带缓存 + 启发式回落）
async function scoreRelevance(profile, ctx) {
  if (!ENABLED || !profile) return heuristicRelevance(profile ? profile.tags : [], ctx);
  const key = cacheKey(profile, ctx);
  if (matchCache.has(key)) return matchCache.get(key);
  const sys = '你是广告撮合相关性打分器，只输出 JSON，不要解释。';
  const user = `判断"供给上下文"与"广告主意图画像"的相关性，返回 JSON: {"score":0到1,"reason":"简短中文理由"}。越相关 score 越接近 1。
广告主意图画像: ${JSON.stringify(profile)}
供给上下文: ${JSON.stringify({ app_category: ctx.app_category, country: ctx.country, keywords: ctx.keywords })}`;
  try {
    const r = await chat(sys, user, true);
    if (r && typeof r.score === 'number') {
      const out = { score: Math.max(0, Math.min(1, r.score)), reason: r.reason || 'LLM匹配', llm: true };
      if (matchCache.size > 5000) matchCache.clear();
      matchCache.set(key, out);
      return out;
    }
  } catch (e) { console.error('[llm] match err', e.message); }
  return heuristicRelevance(profile.tags, ctx);
}

// ===== 出口 IP 探测（供 Cloudflare 等 WAF 加白名单；best-effort，不阻塞启动）=====
let egressIp = '';
async function detectEgressIp() {
  for (const url of ['https://api.ipify.org', 'https://ifconfig.me/ip', 'https://icanhazip.com']) {
    try {
      const r = await fetch(url, { signal: AbortSignal.timeout(8000) });
      if (r.ok) {
        const t = (await r.text()).trim();
        const m = t.match(/(\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3}|[0-9a-fA-F:]+:[0-9a-fA-F:]+)/);
        if (m) { egressIp = m[1]; break; }
      }
    } catch (e) {}
  }
  if (egressIp) console.warn('[llm] 服务出口 IP = ' + egressIp + '（若 LLM 端点被 Cloudflare 拦截，请将其加入该端点 Cloudflare 白名单，或设置 LLM_PROXY / 切换 LLM_BASE_URL）');
  return egressIp;
}

// ===== 周期探活：端点恢复（被放白/换端点/走代理）时自动解除熔断，无需等 3 次竞价失败 =====
let lastProbe = { at: 0, ok: null, err: '' };
async function probeOnce() {
  const st = pstate(PRIMARY.keyEnv);
  st.brokenUntil = 0; st.failures = 0;   // 探活绕过熔断，真实探测端点是否恢复
  try {
    const r = await chat('只回复 ok', 'ok', false);
    if (r) { lastProbe = { at: Date.now(), ok: true, err: '' }; console.warn('[llm] 端点探活成功 → 已恢复热路径真实评分'); return lastProbe; }
    lastProbe = { at: Date.now(), ok: false, err: 'empty' };
  } catch (e) { lastProbe = { at: Date.now(), ok: false, err: e.message }; }
  st.failures = 3; st.brokenUntil = Date.now() + 60000;   // 失败则保持熔断，热路径立即回落启发式
  console.warn('[llm] 端点探活失败（保持熔断/启发式降级）: ' + lastProbe.err);
  return lastProbe;
}
function startProbe(intervalMs = 30000) {
  detectEgressIp();
  probeOnce();
  setInterval(probeOnce, intervalMs);
}
function status() {
  const breakerBroken = Object.values(providerState).some(s => Date.now() < s.brokenUntil);
  const probeBroken = lastProbe.at && lastProbe.ok === false;
  return { enabled: ENABLED, liveMatch: LIVE_MATCH, provider: PRIMARY.keyEnv, model: MODEL, baseURL: PRIMARY.baseURL,
    broken: breakerBroken || !!probeBroken, healthy: !!(lastProbe.at && lastProbe.ok === true), egressIp, lastProbe };
}

module.exports = { ENABLED, LIVE_MATCH, PROVIDER, MODEL, extractDemandIntent, localizedVariants, heuristicIntent, langOf, GEO_LANG, extractSupplyTags, scoreRelevance, heuristicRelevance, chat, chatStream, embed, cosine, startProbe, status, generateAbVariants, attachPool, recordUsage, usageSummary, applyRuntimeConfig, encryptStr, decryptStr, priceOf, PROVIDERS };
// ── AI 创意生成变体（用于 A/B 测试，生成多组差异化方案）──
async function generateAbVariants(productDesc, formats, count, ctx = {}) {
  if (!ENABLED) return heuristicAbVariants(productDesc, formats, count);

  // A. 多样性控制：定义不同的说服策略，确保生成的创意不仅随机，而是围绕不同心理触点
  const strategies = [
    { name: 'Pain Point', promptAddon: '聚焦用户当前的痛点和困扰，强调问题的紧迫性和解决的必要性。' },
    { name: 'Gain', promptAddon: '聚焦用户获得的收益和美好未来，强调使用后的积极改变和价值提升。' },
    { name: 'FOMO', promptAddon: '聚焦错失恐惧（Fear Of Missing Out），强调限时、稀有或独家机会，制造紧迫感。' }
  ];

  const sys = '你是一个顶级的广告创意专家。请根据产品描述生成多组差异化的广告文案变体，用于 A/B 测试。';
  const userBase = `产品描述: ${productDesc}\n所需形态: ${formats.join(',')}\n生成组数: ${count}\n上下文: ${JSON.stringify(ctx)}\n\n请为每一组生成一个包含以下字段的 JSON 对象数组：\n- title: 吸引人的标题\n- subtitle: 核心价值主张/描述\n- cta: 引导行动词 (如:立即下载,免费试玩)\n- landing_url: 建议的落地页路径 (如 /signup, /download)\n\n输出格式必须是一个纯 JSON 数组，例如: [{"title":"...","subtitle":"...","cta":"...","landing_url":"..."}]`;

  // 循环生成，为每批次分配不同的策略以增加多样性
  const resultsPerStrategy = Math.ceil(count * formats.length / strategies.length);
  let allVariants = [];

  for (let sIdx = 0; sIdx < strategies.length; sIdx++) {
    const strategy = strategies[sIdx];
    const variantsForThisStrategy = Math.min(resultsPerStrategy, count * formats.length - allVariants.length);
    if (variantsForThisStrategy <= 0) break;

    const user = userBase + `\n\n本轮创作策略：${strategy.name}。${strategy.promptAddon}`;

    try {
      const r = await chat(sys, user, true);
      if (r && Array.isArray(r)) {
        allVariants = allVariants.concat(r.slice(0, variantsForThisStrategy));
      } else if (r && typeof r === 'object' && r.variants) {
        allVariants = allVariants.concat(r.variants.slice(0, variantsForThisStrategy));
      } else if (r && typeof r === 'string') {
        const parsed = JSON.parse(r);
        allVariants = allVariants.concat(parsed.slice(0, variantsForThisStrategy));
      }
    } catch (e) {
      console.error(`[llm] generateAbVariants (strategy: ${strategy.name}) err:`, e.message);
      // 如果某一策略LLM失败，则回落到启发式为该策略生成剩余部分
      const heuristicVariants = heuristicAbVariants(productDesc, formats, variantsForThisStrategy);
      allVariants = allVariants.concat(heuristicVariants);
    }
  }

  // 如果因某种原因生成不足，用启发式方法填满
  if (allVariants.length < count * formats.length) {
    const remainingNeeded = count * formats.length - allVariants.length;
    const fillVariants = heuristicAbVariants(productDesc, formats, remainingNeeded);
    allVariants = allVariants.concat(fillVariants);
  }

  return allVariants.slice(0, count * formats.length);
}

function heuristicAbVariants(productDesc, formats, count) {
  const out = [];
  const templates = [
    { t: '发现 {p} 吧', s: '效率提升 10 倍，现在就开始体验', c: '立即下载' },
    { t: '为什么选择 {p}?', s: '千万用户的共同选择，专业高效', c: '免费试用' },
    { t: '【限时】{p} 免费领', s: '仅限前 100 名，快速抢占先机', c: '马上领取' },
    { t: '{p}：定义新标准', s: '更智能，更简单，更懂你', c: '立即体验' },
  ];
  for (let i = 0; i < count * formats.length; i++) {
    const tpl = templates[i % templates.length];
    out.push({
      title: tpl.t.replace('{p}', productDesc),
      subtitle: tpl.s,
      cta: tpl.c,
      landing_url: '/download'
    });
  }
  return out;
}


