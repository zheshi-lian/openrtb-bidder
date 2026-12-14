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

// 主供应商：LLM_PROVIDER 指定；未指定则用 dashscope(通义千问/Qwen)。
// 必须「现算」：后台切供应商改的就是 process.env.LLM_PROVIDER，用加载时的常量会让
// 后台那个下拉框只换显示、主供应商和链顺序一点没变（旧实现就是这样）。
function primaryNow() { return PROVIDERS[process.env.LLM_PROVIDER || 'dashscope'] || PROVIDERS.dashscope; }
// 多供应商回退：主供应商额度耗尽/故障时，自动切换到其它已配置 Key 的供应商，避免单点失效
function availableProviders() {
  const P = primaryNow();
  const list = [];
  if (process.env[P.keyEnv]) list.push(P);
  for (const k of Object.keys(PROVIDERS)) {
    const p = PROVIDERS[k];
    if (p !== P && process.env[p.keyEnv]) list.push(p);
  }
  return list;
}
// 是否至少配了一个可用 key（不能缓存成常量：后台随时可能增删 key）
function enabledNow() { return availableProviders().length > 0; }

// ── 运行时 key 的归属与撤销 ─────────────────────────────────────────────
// 启动时（.env 已加载）就有值的 key 属于「外部来源」：后台只能覆盖它的值，不能把它删掉。
// 后台注入过的 key 必须可撤销，否则历史配置里的死跳会随时回到链上（openai 就是这么留了十天）。
const BOOT_KEY_VALUES = (() => {
  const m = {};
  for (const k of Object.keys(PROVIDERS)) { const e = PROVIDERS[k].keyEnv; if (process.env[e]) m[e] = process.env[e]; }
  return m;
})();
const runtimeKeys = new Set();                 // 后台注入过的 keyEnv（可撤销）
function isBootKey(keyEnv) { return Object.prototype.hasOwnProperty.call(BOOT_KEY_VALUES, keyEnv); }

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
  // 2026-12-04：电信星辰 Xing4.1-Preview（api-maas.teleai.com.cn）缺价 → 成本恒记 0。
  //   星辰平台自己至今未公布按量单价，这里用阿里云百炼公开价目页的 Xing/Xing4.1-Preview：
  //   输入 1.5 元 / 输出 6 元（每百万 token）。口径提醒：
  //   ① 这是同模型在另一家托管的价格，星辰官方价可能不同；
  //   ② 星辰侧 2026/11/27–12/15 有 10 亿 tokens 免费额度，期内实际花费低于此估算。
  //   cost_est_cny 本来就是量级参考，不作为计费依据（见上方注释）。
  'Xing4.1-Preview': { in: 1.5, out: 6.0 },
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
// 本地日桶（2026-12-04）：原来用 UTC 日（toISOString().slice(0,10)），东八区凌晨 0–8 点的调用
//   会被记到前一天 —— 运营看板上「今天」的调用量、失败率、成本全是错位的。
//   统计口径需要可读性：看板上的日期必须和运营日历一致，所以按服务器本地时区取日期。
function dayKey(d = new Date()) {
  const p = n => String(n).padStart(2, '0');
  return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate());
}
// 记一次调用：成功失败都记（失败也是真实的成本与稳定性信号）
async function recordUsage(rec) {
  const day = dayKey();
  const model = String(rec.model || MODEL || '');
  const price = priceOf(model);
  const cost = ((rec.prompt_tokens || 0) * price.in + (rec.completion_tokens || 0) * price.out) / 1e6;
  if (!_pool) return;
  await _pool.query(`INSERT INTO llm_usage (day,provider,model,calls,ok_calls,err_calls,prompt_tokens,completion_tokens,ms_total,cost_est_cny)
    VALUES (?,?,?,1,?,?,?,?,?,?) ON DUPLICATE KEY UPDATE calls=calls+1,
    ok_calls=ok_calls+VALUES(ok_calls), err_calls=err_calls+VALUES(err_calls),
    prompt_tokens=prompt_tokens+VALUES(prompt_tokens), completion_tokens=completion_tokens+VALUES(completion_tokens),
    ms_total=ms_total+VALUES(ms_total), cost_est_cny=cost_est_cny+VALUES(cost_est_cny)`,
    [day, rec.provider || primaryNow().keyEnv, model, rec.ok ? 1 : 0, rec.ok ? 0 : 1, rec.prompt_tokens || 0, rec.completion_tokens || 0, rec.ms || 0, cost.toFixed(6)]).catch(() => {});
}
async function usageSummary(days = 30) {
  const since = dayKey(new Date(Date.now() - days * 86400000));   // 与写入同口径（本地日），否则窗口差一天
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
// 当日花费（2026-12-04）：给免费工具的「日预算熔断」用。
//   为什么不复用 usageSummary(days)：那是 30 天聚合 + 窗口推算，这里要的是“今天这一行”，
//   与 recordUsage 的写入口径（dayKey 本地日）逐字一致，不做任何日期换算。
//   known=false 表示还没挂 pool（启动早期/DB 不可用）——调用方据此决定是否熔断，
//   口径是不能凭“未就绪”就停服，所以 known=false 一律按未超预算处理。
async function usageToday() {
  const day = dayKey();
  if (!_pool) return { day, cost_est_cny: 0, calls: 0, known: false };
  const [rows] = await _pool.query('SELECT SUM(calls) c, SUM(cost_est_cny) cost FROM llm_usage WHERE day=?', [day]).catch(() => [[]]);
  const row = (rows && rows[0]) || {};
  return { day, cost_est_cny: +(Number(row.cost) || 0).toFixed(6), calls: Number(row.c) || 0, known: true };
}
// 把管理后台保存的配置热生效：改完立即用于后续调用，不需要重启进程
// 撤销后台注入的 key：外部来源（.env / OS 环境变量）恢复启动时原值，纯运行时注入的直接移除。
// 返回 true 表示确实撤掉了运行时值（本来就没有则 false）。
function revokeRuntimeKey(providerName) {
  const p = PROVIDERS[providerName];
  const keyEnv = p && p.keyEnv;
  if (!keyEnv) return false;
  const wasRuntime = runtimeKeys.has(keyEnv);
  if (isBootKey(keyEnv)) process.env[keyEnv] = BOOT_KEY_VALUES[keyEnv];
  else delete process.env[keyEnv];
  runtimeKeys.delete(keyEnv);
  return wasRuntime;
}
function runtimeKeyInfo() { return Array.from(runtimeKeys); }
function applyRuntimeConfig(cfg) {
  if (cfg.provider && PROVIDERS[cfg.provider]) process.env.LLM_PROVIDER = cfg.provider;
  if (cfg.model) process.env.LLM_MODEL = cfg.model;
  if (cfg.base_url) process.env.LLM_BASE_URL = cfg.base_url;
  // 切供应商就撤销其它家「后台注入」的 key —— 不需要同时保存新 key 也生效，
  //   否则存过的旧 key 永久留在链上，一个早就死掉的跳会因为历史配置重新回到回退链。
  //   只撤后台注入的；.env / OS 环境变量来源的只恢复原值，绝不删除。
  const keyOwner = PROVIDERS[cfg.provider] || (cfg.api_key ? primaryNow() : null);
  if (keyOwner) {
    for (const k of Array.from(runtimeKeys)) if (k !== keyOwner.keyEnv) revokeRuntimeKey(k);
    if (cfg.api_key) { process.env[keyOwner.keyEnv] = cfg.api_key; runtimeKeys.add(keyOwner.keyEnv); }
  }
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
  // ENABLED 已是 getter（按当前 key 现算），这里不能再赋值；只需同步热路径开关
  module.exports.LIVE_MATCH = availableProviders().length > 0 && process.env.LLM_LIVE_MATCH === '1';
  module.exports.PROVIDER = primaryNow();
  module.exports.MODEL = process.env.LLM_MODEL || module.exports.PROVIDER.model;
  return { provider: module.exports.PROVIDER.keyEnv, model: module.exports.MODEL, enabled: enabledNow(), liveMatch: module.exports.LIVE_MATCH };
}
// LIVE_MATCH 是竞价热路径开关，只在启动期决定（热路径不允许运行时切换，见 applyRuntimeConfig）。
const LIVE_MATCH = enabledNow() && process.env.LLM_LIVE_MATCH === '1'; // 竞价热路径是否用 LLM 评分（默认关）
// PROVIDER / MODEL 是对外展示用的启动快照；链路与可用性判定一律用 primaryNow() / enabledNow()。
const MODEL = process.env.LLM_MODEL || primaryNow().model;
const PROVIDER = primaryNow();
// LLM_MODEL 是「主供应商的模型名」覆盖，绝不能套到回退链上其它供应商：
//   实库 llm_usage 里 provider=OPENAI_API_KEY 的 model 字段被记成 sensenova-6.8-flash-lite，
//   就是因为这里对每一家都用了 process.env.LLM_MODEL —— 即使网络通了，用别家的模型名
//   去请求也只会 404。以后补备用 key 时，这会让新供应商"配了也不能用"。
function modelFor(p) {
  if (p === primaryNow() && process.env.LLM_MODEL) return process.env.LLM_MODEL;
  return p.model;
}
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

// ── 失败分类熔断（2026-12-03 实测）──────────────────────────────────────────
// 背景：写作工具 5/18 次空返回，用户等 30–68s。串行回退链上每一跳都要单独付代价，
//   而两类失败的"痊愈时间"完全不同，混在一个 60s 熔断里是错的：
//   · 429 = 额度/速率限制（sensenova 实测 "inference exceeds tpm/rpm limit"）。
//           窗口是分钟级，1.5s 后立刻重试只会再拿一次 429 → 隔离 20s，让请求马上交给补生成/下一家。
//   · fetch failed / ECONN* = 端点根本不可达。实测 api.openai.com 近 10 天 0/158 成功、
//           每次稳定失败 10.6s —— 这不是抖动，每 60s 再探一次等于给每个失败请求加 10.6s 过路费。
//           连续 2 次不可达就隔离 10 分钟，彻底把这一跳从延迟里摘掉。
const NET_FAIL_RE = /fetch failed|ECONNREFUSED|ECONNRESET|ENOTFOUND|EAI_AGAIN|ETIMEDOUT|UND_ERR_CONNECT_TIMEOUT/i;
// ── 失败原因：按调用隔离，绝不放模块级变量 ─────────────────────────────
// 背景：写作路径要靠「刚才是不是被限流」决定要不要补生成。这个判断一旦读共享变量，
//   并发下 A 请求的 429 会被 B 请求读到 → B 明明只是一次卡死超时，却被当成限流而跳过补生成，
//   直接把模板兜底发给用户。慢可以忍，给错东西不行。
// 约定：调用方传 opts.trace = {}（任意对象），失败原因写进 trace.lastFailure；不传就不记录。
// 熔断器 providerState 仍是全局的，这是对的：它描述的是供应商当下的可用性，本就不属于某个请求。
function createTrace() { return { lastFailure: null }; }

function noteFailure(st, msg, trace) {
  st.failures++;
  const s = String(msg || '');
  const now = Date.now();
  let kind = 'other';
  if (NET_FAIL_RE.test(s)) {
    // 不可达：首次只隔离 90s（单次 DNS/TCP 抖动不应让供应商停摆十分钟），
    // 15 分钟内再犯就认定是死端点，隔离 10 分钟。
    kind = 'network';
    st.netHits = (st.netHits || []).filter(t => now - t < 15 * 60000);
    st.netHits.push(now);
    st.brokenUntil = now + (st.netHits.length >= 2 ? 10 * 60000 : 90000);
  } else if (/\b429\b/.test(s)) {
    kind = 'rate_limit';
    // 限流：单个 429 不代表端点不可用（免费档 rpm 抖动很常见），
    // 30s 内撞到 2 次才隔离 15s；否则会出现「一次 429 → 接下来 20s 全站走兜底」的逆行。
    st.rl = (st.rl || []).filter(t => now - t < 30000);
    st.rl.push(now);
    if (st.rl.length >= 2) st.brokenUntil = now + 15000;
  } else if (st.failures >= 3) {
    st.brokenUntil = now + 60000;
  }
  if (/abort|timeout|timed out/i.test(s)) kind = 'timeout';
  if (trace) trace.lastFailure = { kind, msg: s, at: now };
}

/* 供应商链解析（chat / chatStream 共用，2026-12-04）
   抽出来的原因：两个函数里这段完全同源（补丁注入 + 候选排序 + want/extraOwner），
   而 2026-12-04 的 extraBody 修复正是因为两处各写一遍、口径没对齐才漏下发的。
   · 全局默认请求补丁（.env 的 LLM_EXTRA_BODY_JSON）：调用方显式传了 opts.extraBody 就不覆盖；
     电信星辰不配 enable_thinking=false + max_completion_tokens 时思考吃光 max_tokens 预算，
     正文恒为空（finish=length），页面看着正常但能力是空的。
   · opts.provider = PROVIDERS 里的【供应商名】（如 'agtcloud'，不是 'AGT_API_KEY'）：
     调用方指定提供方时优先用它，其余按原顺序回退（免费 AI 工具走 agtcloud，竞价路径用平台默认）。
   · extraOwner = 厂商私有字段的归属：指定了供应商就是它，未指定（免费工具 TOOL_LLM=null）就是链首主供应商。
     旧条件是 `p === want`，want 为 null 时恒假 → 补丁从未真正下发，每请求都在付思维链的时间和 token。
   返回 null = 没有可用 key 或全部熔断中：调用方快速回落启发式，避免拖垮竞价。 */
function resolveChain(chainList, opts) {
  if (!chainList.length) return null;
  if (process.env.LLM_EXTRA_BODY_JSON && !opts.extraBody) {
    try { opts = Object.assign({}, opts, { extraBody: JSON.parse(process.env.LLM_EXTRA_BODY_JSON) }); }
    catch (e) { console.error('[llm] LLM_EXTRA_BODY_JSON 非法 JSON, 忽略:', e.message); }
  }
  let candidates = chainList.filter(p => Date.now() >= pstate(p.keyEnv).brokenUntil);
  let want = null;
  if (opts.provider) {
    want = PROVIDERS[opts.provider];
    if (want && process.env[want.keyEnv]) {
      const rest = candidates.filter(p => p !== want);
      candidates = (Date.now() >= pstate(want.keyEnv).brokenUntil ? [want] : []).concat(rest);
    }
  }
  if (!candidates.length) return null;
  // 指定的供应商没配 key（want 不在链上）时，真正服务的是链首 → 补丁要跟着链首走，
  // 否则「AI_TOOL_PROVIDER 指了但没配 key」这个配置残渣会让补丁无处安放、静默失效。
  const extraOwner = (want && candidates.indexOf(want) >= 0) ? want : candidates[0];
  return { opts, candidates, want, extraOwner };
}

async function chat(system, user, jsonMode = true, opts = {}) {
  const chain = resolveChain(availableProviders(), opts);
  if (!chain) return null;
  opts = chain.opts;
  const { candidates, want, extraOwner } = chain;
  let lastErr = null;
  for (const p of candidates) {
    const st = pstate(p.keyEnv);
    const t0 = Date.now();
    // ⚠ opts.model 只对【调用方显式指定的那个供应商】生效，绝不能套用到回退链路上的其它供应商：
    // 曾经 agtcloud 的 qwen3.5-35b-a3b 被拿去请求 deepseek 端点 → 首选失败后所有回退全部失败 →
    // 现象是"配了 Key 却一直走本地兜底"。指定模型与指定供应商必须成对，回退时用各家自己的默认模型。
    const model = (opts.model && p === want) ? opts.model : modelFor(p);
    const body = {
      model,
      messages: [{ role: 'system', content: system }, { role: 'user', content: user }],
      temperature: opts.temperature != null ? opts.temperature : 0.2,
    };
    if (opts.maxTokens) body.max_tokens = opts.maxTokens;
    // 2026-12-04：厂商私有请求字段透传（仅调用方显式指定、且只给目标供应商，回退链路不带）。
    //   电信星辰 MaaS 实测：max_tokens=600 时思考吃光预算→正文空 finish=length；
    //   必须 enable_thinking=false + max_completion_tokens=600 才出正文。字段各家不同，不在此写死厂商名。
    if (opts.extraBody && p === extraOwner) Object.assign(body, opts.extraBody);
    // 2026-12-01：思维链开关（仅调用方显式指定时下发，默认不加字段 → 其它链路行为不变）。
    //   背景：sensenova 6.x 是推理模型，thinking 与正文【共用 max_tokens】。实测同一提示：
    //     max_tokens=1200 → 34.5s / reasoning 3128 字 / 正文 0 字（finish=length）
    //     thinking:{type:'disabled'} → 3.5s / reasoning 0 / 正文 192 字（finish=stop）
    //   免费 AI 工具因此长期走本地兜底（30s 超时或正文为空）。
    if (opts.thinking) body.thinking = opts.thinking;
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
      if (!r.ok) { lastErr = `LLM ${r.status} (${p.keyEnv})`; noteFailure(st, lastErr, opts.trace); continue; }
      st.failures = 0;
      const j = await r.json();
      const content = (j.choices && j.choices[0] && j.choices[0].message && j.choices[0].message.content) || '';
      const u = (j && j.usage) || {};
      recordUsage({ provider: p.keyEnv, model, ok: true, prompt_tokens: Number(u.prompt_tokens) || 0, completion_tokens: Number(u.completion_tokens) || 0, ms: Date.now() - t0 });
      // 非 JSON（如 Cloudflare 拦截页/HTML 错误页）说明端点不可用：计入熔断，避免反复空耗竞价延迟
      if (jsonMode && /^\s*<(!doctype|html)/i.test(content)) { lastErr = 'LLM 返回非 JSON(疑似被拦截)'; noteFailure(st, lastErr, opts.trace); continue; }
      return jsonMode ? parseJsonRobust(content) : content;
    } catch (e) {
      lastErr = e.message + ` (${p.keyEnv})`;
      noteFailure(st, lastErr, opts.trace);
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
  // 与 chat() 同源：补丁注入 / 候选排序 / extraOwner 都由 resolveChain 决定，两处不会再走偏
  const chain = resolveChain(availableProviders(), opts);
  if (!chain) return null;
  opts = chain.opts;
  const { candidates, want, extraOwner } = chain;
  let lastErr = null;
  for (const p of candidates) {
    const st = pstate(p.keyEnv);
    const t0 = Date.now();
    const model = (opts.model && p === want) ? opts.model : modelFor(p);
    const body = {
      model,
      messages: [{ role: 'system', content: system }, { role: 'user', content: user }],
      temperature: opts.temperature != null ? opts.temperature : 0.2,
      stream: true
    };
    if (opts.maxTokens) body.max_tokens = opts.maxTokens;
    if (opts.thinking) body.thinking = opts.thinking;   // 同 chat()：流式也要能关思维链
    if (opts.extraBody && p === extraOwner) Object.assign(body, opts.extraBody);
    // ── 超时语义（2026-12-03）──────────────────────────────────────
    // 整段硬超时会砍掉「还在出字但比较慢」的请求：实测慢样本 31.7s 才写完，
    //   30s 硬超时把它砍了 → 调用方再补生成一次 → 用户等 48–56s。
    // 流式通道因此支持两种计时：
    //   · idleTimeoutMs：多久没有新内容才放弃（每收到一段正文就重新计时）
    //   · hardTimeoutMs：总时长兜底，防止连接一直滴字节永不结束
    // 不传 idleTimeoutMs 时保持原行为（整段 timeoutMs），其它链路语义不变。
    const idleMs = Number(opts.idleTimeoutMs) || 0;
    const hardMs = opts.hardTimeoutMs != null ? Number(opts.hardTimeoutMs)
      : (idleMs ? 0 : (Number(opts.timeoutMs) || Number(process.env.LLM_TIMEOUT_MS) || 20000));
    const ctrl = new AbortController();
    let idleTimer = null, hardTimer = null, abortKind = '';
    const abortWith = kind => { abortKind = kind; try { ctrl.abort(); } catch (e) {} };
    const armIdle = () => {           // 收到新内容就重新计时
      if (!idleMs) return;
      clearTimeout(idleTimer);
      idleTimer = setTimeout(() => abortWith('idle'), idleMs);
    };
    if (hardMs > 0) hardTimer = setTimeout(() => abortWith('hard'), hardMs);
    armIdle();
    try {
      const r = await fetch(`${p.baseURL}/chat/completions`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${process.env[p.keyEnv]}` },
        body: JSON.stringify(body),
        signal: ctrl.signal,
        ...(_dispatcher ? { dispatcher: _dispatcher } : {}),
      });
      if (!r.ok || !r.body) { lastErr = `LLM ${r.status} (${p.keyEnv})`; noteFailure(st, lastErr, opts.trace); continue; }
      st.failures = 0;
      const reader = r.body.getReader();
      const dec = new TextDecoder();
      let buf = '', full = '', sUsage = null;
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
          // 2026-12-04：流式末帧也可能带 usage（电信星辰实测走不带 stream_options 就带）。
          //   旧实现直接把用量记成 0，导致免费工具（全走流式）的 token 与成本永远是 0。
          if (j.usage) sUsage = j.usage;
          const piece = (j.choices && j.choices[0] && j.choices[0].delta && j.choices[0].delta.content) || '';
          if (piece) {
            full += piece;
            armIdle();               // 还在出字 → 空闲计时归零，不砍
            if (typeof onDelta === 'function') { try { onDelta(piece); } catch (e) {} }
          }
        }
      }
      // 没带 usage 的供应商维持旧口径（记 0），不能拿字数去猜 token：那会把"估算"和"真数"混在一起。
      recordUsage({
        provider: p.keyEnv, model, ok: true, ms: Date.now() - t0,
        prompt_tokens: Number(sUsage && sUsage.prompt_tokens) || 0,
        completion_tokens: Number(sUsage && sUsage.completion_tokens) || 0,
      });
      // 一个 delta 都没有：多半是这家供应商其实不支持 stream（返回了 JSON 或 200 空流）。
      // 计入失败并写进 trace，调用方据此改走非流式，而不是直接跑兜底。
      if (!full.trim()) { lastErr = 'EMPTY_STREAM' + ` (${p.keyEnv})`; noteFailure(st, lastErr, opts.trace); continue; }
      return full;
    } catch (e) {
      // 区分是被谁中止的：空闲超时才说明供应商真卡住了，总时长超时是兜底
      lastErr = (abortKind === 'idle' ? `STREAM_IDLE_TIMEOUT ${idleMs}ms`
        : abortKind === 'hard' ? `STREAM_HARD_TIMEOUT ${hardMs}ms`
        : e.message) + ` (${p.keyEnv})`;
      noteFailure(st, lastErr, opts.trace);
      recordUsage({ provider: p.keyEnv, model, ok: false, ms: Date.now() - t0 });
      continue;
    } finally {
      clearTimeout(idleTimer); clearTimeout(hardTimer);
    }
  }
  console.error('[llm] 流式：所有供应商均不可用, last=', lastErr);
  return null;
}

// ===== Embedding：用于"异步缓存化"相关性（热路径不阻塞）=====
// 仅 OpenAI / DashScope 支持 embeddings；优先用它们，仍走多供应商回退与熔断。
const EMBED_SUPPORT = { openai: 'text-embedding-3-small', dashscope: 'text-embedding-v2' };
function embedProviders() { return availableProviders().filter(p => EMBED_SUPPORT[p.keyEnv]); }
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
  if (enabledNow()) {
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
      // 2026-12-01：与免费 AI 工具同口径关闭思维链。sensenova 6.x 的思维链与正文共用
      // max_tokens，结构化意图抽取实测会被拖到 12s+，而 CORE 的只读回归硬超时是 20s；
      // 关思维链后同一请求 ~2–4s，且 JSON 字段完整性不受影响。
      r = await chat(sys, user, true, { thinking: { type: 'disabled' }, timeoutMs: 12000 });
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
  if (enabledNow()) {
    try {
      const sys = '你是广告文案本地化专家，只输出 JSON，不要解释。';
      const user = `为下面的产品生成 ${cnt} 条【${locale}】广告标题与 ${cnt} 条 CTA，必须使用当地习惯用语，不要直译：
{"titles":["..."],"ctas":["..."]}
产品: ${p.product || ''}｜品类: ${p.category || ''}｜卖点: ${p.usp || ''}｜目标: ${p.goal || 'install'}｜人群: ${p.audience || ''}`;
      const r = await chat(sys, user, true, { thinking: { type: 'disabled' }, timeoutMs: 12000 });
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
  if (!enabledNow() || !profile) return heuristicRelevance(profile ? profile.tags : [], ctx);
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
  const st = pstate(primaryNow().keyEnv);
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
// 调用方判断"此刻还值得再排一次队吗"：全链都在隔离中时，chat() 会立刻返回 null，
// 补生成就该直接收工走模板兜底，不要把预算耗在空转上。
function chatReady() {
  if (!enabledNow()) return false;
  return availableProviders().some(p => Date.now() >= pstate(p.keyEnv).brokenUntil);
}
function status() {
  const breakerBroken = Object.values(providerState).some(s => Date.now() < s.brokenUntil);
  const probeBroken = lastProbe.at && lastProbe.ok === false;
  return { enabled: enabledNow(), liveMatch: LIVE_MATCH, provider: primaryNow().keyEnv, model: MODEL, baseURL: primaryNow().baseURL,
    broken: breakerBroken || !!probeBroken, healthy: !!(lastProbe.at && lastProbe.ok === true), egressIp, lastProbe };
}

module.exports = { LIVE_MATCH, PROVIDER, MODEL, chatReady, createTrace, revokeRuntimeKey, runtimeKeyInfo, extractDemandIntent, localizedVariants, heuristicIntent, langOf, GEO_LANG, extractSupplyTags, scoreRelevance, heuristicRelevance, chat, chatStream, embed, cosine, startProbe, status, generateAbVariants, attachPool, recordUsage, usageSummary, usageToday, applyRuntimeConfig, encryptStr, decryptStr, priceOf, PROVIDERS };
// ENABLED 必须是 getter，不能是导出时的快照：后台保存 key / 删 key 后要立即反映真实状态。
// （快照会有两种坑：后台配了 key 仍显示未启用；或删除 key 后仍往死端点发请求。）
Object.defineProperty(module.exports, 'ENABLED', { get() { return enabledNow(); }, enumerable: true });
// ── AI 创意生成变体（用于 A/B 测试，生成多组差异化方案）──
async function generateAbVariants(productDesc, formats, count, ctx = {}) {
  if (!enabledNow()) return heuristicAbVariants(productDesc, formats, count);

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


