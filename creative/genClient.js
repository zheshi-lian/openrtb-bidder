// creative/genClient.js —— 真实生成式模型接入（文生视频 · 阿里云 wan3.0-video / 文生图 OpenAI 兼容）
// 配置来源：DB 表 gen_config（UI「⑥ 生成模型配置」可配，热生效）优先，回落到环境变量
//   GEN_PROVIDER / GEN_BASE_URL / GEN_API_KEY / GEN_MODEL / GEN_VIDEO_ENDPOINT
//   GEN_VIDEO_RESOLUTION / GEN_VIDEO_RATIO / GEN_VIDEO_DURATION
// 视频生成参数（resolution/ratio/duration）存 gen_config.extra.video，与其它扩展项合并，不互相覆盖。
//
// ── 阿里云 wan3.0-video（经 aimohub.com 代理；请求参数对齐官方文档）──────────────
// 官方文档：https://help.aliyun.com/zh/model-studio/wan3-video-generation-guide
//   提交任务  POST {base}/services/aigc/video-generation/video-synthesis
//     Header: Authorization: Bearer {ApiKey}；Content-Type: application/json
//     Body:   {"model":"wan3.0-video","input":{"prompt":"一只橘猫坐在窗边，阳光柔和，镜头缓慢推进。"},
//              "parameters":{"resolution":"480P","ratio":"16:9","duration":5}}
//     响应:   {"output":{"task_id":"task_xxx","task_status":"PENDING"},"request_id":"..."}
//   查询任务  GET {base}/tasks/{task_id}（同 Header）
//     响应:   {"output":{"task_id":"...","task_status":"SUCCEEDED",
//                        "video_url":"https://...oss-accelerate.aliyuncs.com/....mp4?Expires=...",
//                        "orig_prompt":"...","submit_time":"...","end_time":"..."},
//               "request_id":"...",
//               "usage":{"SR":480,"duration":5,"fps":30,"input_video_duration":0,
//                        "output_video_duration":5,"ratio":"16:9","video_count":1}}
//   task_status：PENDING →（RUNNING）→ SUCCEEDED / FAILED
// 注意：video_url 是带 Expires 的 OSS 签名链接，会过期 → 成功后立即下载落 public/uploads 本地化。
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const ALI_WAN3 = {
  base: 'https://aimohub.com/ali/api/v1',
  submitPath: '/services/aigc/video-generation/video-synthesis',
  model: 'wan3.0-video',
  defaults: { resolution: '480P', ratio: '16:9', duration: 5 },
};

let pool = null;
function attachPool(p) { pool = p; }

const TABLE = `CREATE TABLE IF NOT EXISTS gen_config (
  id INT PRIMARY KEY DEFAULT 1,
  provider VARCHAR(32) DEFAULT 'openai',
  base_url VARCHAR(256) DEFAULT '',
  api_key VARCHAR(512) DEFAULT '',
  model VARCHAR(128) DEFAULT 'gpt-image-1',
  image_base_url VARCHAR(256) DEFAULT '',
  image_api_key VARCHAR(512) DEFAULT '',
  image_model VARCHAR(128) DEFAULT '',
  video_endpoint VARCHAR(256) DEFAULT '',
  extra VARCHAR(1024) DEFAULT '{}',
  updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
)`;

async function initTables() {
  if (!pool) return;
  await pool.query(TABLE).catch(() => {});
  // 老库建表时没有 extra 列：幂等补列，否则写视频参数会整条 SQL 失败
  try {
    const [cols] = await pool.query("SHOW COLUMNS FROM gen_config LIKE 'extra'").catch(() => [[]]);
    if (!cols.length) await pool.query("ALTER TABLE gen_config ADD COLUMN extra VARCHAR(1024) DEFAULT '{}'").catch(() => {});
  } catch (e) { /* 补列失败不阻塞启动，视频参数回落到默认值 */ }
  // 图片 / 视频模型分离（2026-10-21）：图片用独立的 image_*（未配则回退到共用 base_url/api_key）
  for (const col of ['image_base_url VARCHAR(256) DEFAULT \'\'', 'image_api_key VARCHAR(512) DEFAULT \'\'', 'image_model VARCHAR(128) DEFAULT \'\'']) {
    try {
      const name = col.split(' ')[0];
      const [c] = await pool.query('SHOW COLUMNS FROM gen_config LIKE ?', [name]).catch(() => [[]]);
      if (!c.length) await pool.query('ALTER TABLE gen_config ADD COLUMN ' + col).catch(() => {});
    } catch (e) { /* 补列失败不阻塞启动 */ }
  }
}

async function getRow() {
  if (!pool) return null;
  const [rows] = await pool.query('SELECT * FROM gen_config WHERE id=1').catch(() => [[]]);
  return rows && rows[0] ? rows[0] : null;
}

function safeJson(s) { try { const j = JSON.parse(s); return (j && typeof j === 'object') ? j : {}; } catch (e) { return {}; } }
function sleep(ms) { return new Promise(r => setTimeout(r, ms)); }

// 提交/查询端点推导：{base}/services/aigc/video-synthesis → 任务查询 {root}/tasks/
// 用户显式填了 video_endpoint 时，从它反推 root，保证自定义代理也与官方文档同构。
function endpointsOf(cfg) {
  const base = String((cfg && cfg.base_url) || ALI_WAN3.base).replace(/\/+$/, '');
  let submit = String((cfg && cfg.video_endpoint) || '').replace(/\/+$/, '');
  if (!submit) submit = base + ALI_WAN3.submitPath;
  const m = submit.match(/^(.*?)\/services\/.+$/);
  const taskBase = (m ? m[1] : base) + '/tasks/';
  return { base, submit, taskBase };
}
// 是否走 wan3.0-video 官方文档协议：provider 显式指定，或 video_endpoint 就是官方提交地址
function isWan3(cfg) {
  if (!cfg) return false;
  if (String(cfg.provider || '') === 'aliyun_wan3') return true;
  return /\/services\/aigc\/video-generation\/video-synthesis\/?$/.test(String(cfg.video_endpoint || ''));
}

async function getConfig() {
  const row = await getRow();
  const env = {
    provider: process.env.GEN_PROVIDER || 'openai',
    base_url: process.env.GEN_BASE_URL || '',
    api_key: process.env.GEN_API_KEY || '',
    model: process.env.GEN_MODEL || '',
    image_base_url: process.env.GEN_IMAGE_BASE_URL || '',
    image_api_key: process.env.GEN_IMAGE_API_KEY || '',
    image_model: process.env.GEN_IMAGE_MODEL || '',
    video_endpoint: process.env.GEN_VIDEO_ENDPOINT || '',
    extra: '{}',
  };
  const src = row ? 'db' : (env.base_url ? 'env' : 'none');
  const cfg = row
    ? { provider: row.provider, base_url: row.base_url, api_key: row.api_key, model: row.model,
        image_base_url: row.image_base_url || '', image_api_key: row.image_api_key || '', image_model: row.image_model || '',
        video_endpoint: row.video_endpoint, extra: row.extra || '{}' }
    : env;
  const ex = safeJson(cfg.extra);
  const v = ex.video || {};
  const out = {
    ok: !!cfg.base_url, source: src, provider: cfg.provider || 'openai',
    base_url: cfg.base_url, api_key: cfg.api_key, model: cfg.model, video_endpoint: cfg.video_endpoint, hasKey: !!cfg.api_key,
    image_base_url: cfg.image_base_url || '', image_api_key: cfg.image_api_key || '', image_model: cfg.image_model || '',
    extra: ex,
    video: {
      resolution: v.resolution || process.env.GEN_VIDEO_RESOLUTION || ALI_WAN3.defaults.resolution,
      ratio: v.ratio || process.env.GEN_VIDEO_RATIO || ALI_WAN3.defaults.ratio,
      duration: Math.max(1, Math.min(15, Number(v.duration || process.env.GEN_VIDEO_DURATION || ALI_WAN3.defaults.duration))),
    },
    // 图片模型：独立 image_* 配置。图片端点【不回退】视频 base_url（两者是不同模型/接口，
    // 视频 base_url 指向 aliyun/wan3 时并无 /images/generations）；密钥可复用同一供应商。
    image: {
      base_url: cfg.image_base_url || '',
      api_key: cfg.image_api_key || cfg.api_key || '',
      model: cfg.image_model || 'gpt-image-1',
      configured: !!cfg.image_base_url,
      ok: !!cfg.image_base_url,
      hasKey: !!(cfg.image_api_key || cfg.api_key),
    },
  };
  const ep = endpointsOf(out);
  out.wan3 = isWan3(out);
  out.video_submit_url = ep.submit;
  out.video_task_url = ep.taskBase + '{task_id}';
  return out;
}

async function setConfig(c = {}) {
  const provider = c.provider || 'openai';
  const base_url = c.base_url || '';
  const api_key = c.api_key || '';
  const model = c.model || 'gpt-image-1';
  const image_base_url = c.image_base_url || '';
  const image_api_key = c.image_api_key || '';
  const image_model = c.image_model || '';
  const video_endpoint = c.video_endpoint || '';
  // extra：JSON。视频参数放 extra.video；未显式传 extra 时与库里旧值合并（别把其它扩展项冲掉）
  let extra = c.extra;
  if (extra == null || extra === '') {
    const row = await getRow().catch(() => null);
    const base = safeJson(row && row.extra);
    const v = Object.assign({}, base.video || {});
    const vIn = (c.video && typeof c.video === 'object') ? c.video : {};
    if (vIn.resolution) v.resolution = String(vIn.resolution);
    if (vIn.ratio) v.ratio = String(vIn.ratio);
    if (vIn.duration != null) v.duration = Number(vIn.duration);
    if (c.resolution) v.resolution = String(c.resolution);
    if (c.ratio) v.ratio = String(c.ratio);
    if (c.duration != null) v.duration = Number(c.duration);
    if (Object.keys(v).length) base.video = v;
    extra = JSON.stringify(base);
  }
  if (pool) {
    await pool.query(
      `INSERT INTO gen_config (id,provider,base_url,api_key,model,image_base_url,image_api_key,image_model,video_endpoint,extra) VALUES (1,?,?,?,?,?,?,?,?,?)
       ON DUPLICATE KEY UPDATE provider=VALUES(provider),base_url=VALUES(base_url),api_key=VALUES(api_key),model=VALUES(model),image_base_url=VALUES(image_base_url),image_api_key=VALUES(image_api_key),image_model=VALUES(image_model),video_endpoint=VALUES(video_endpoint),extra=VALUES(extra)`,
      [provider, base_url, api_key, model, image_base_url, image_api_key, image_model, video_endpoint, extra]).catch(() => {});
  }
  return { ok: true, provider, base_url, model, image_base_url, image_model, video_endpoint, hasKey: !!api_key, image_has_key: !!image_api_key, extra: safeJson(extra) };
}

function uploadsDir() { return path.join(__dirname, '..', 'public', 'uploads'); }
function saveToUploads(buf, ext) {
  const dir = uploadsDir();
  fs.mkdirSync(dir, { recursive: true });
  const fname = 'gen_' + crypto.randomBytes(8).toString('hex') + '.' + (ext || 'png').replace(/[^a-z0-9]/gi, '');
  fs.writeFileSync(path.join(dir, fname), buf);
  return '/uploads/' + fname;
}
function extOf(u) { const m = /\.([a-z0-9]+)(?:\?|$)/i.exec(u); return m ? m[1] : 'png'; }

// 文生图：调用 OpenAI 兼容 /images/generations，返回本地可访问 URL。
// 图片与视频是两套模型：优先用独立 image_* 配置，未配才回退共用 base_url / api_key。
async function generateImage(prompt, opts = {}) {
  if (!prompt) return { ok: false, reason: 'NO_PROMPT' };
  const cfg = await getConfig();
  const img = cfg.image || {};
  if (!img.base_url) return { ok: false, reason: 'NO_GEN_CONFIG', hint: '未配置图片生成模型：请在「生成模型配置 → 文生图」填写 base_url / api_key / model（可与视频不同）' };
  if (!img.api_key) return { ok: false, reason: 'NO_API_KEY', hint: '未配置图片生成 api_key（文生图密钥，留空则不会回退视频密钥）' };
  const size = opts.size || '1024x1024';
  const model = opts.model || img.model || 'gpt-image-1';
  const body = { model, prompt, n: 1, size, response_format: 'b64_json' };
  let resp;
  try {
    resp = await fetch((img.base_url.replace(/\/$/, '')) + '/images/generations', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + img.api_key },
      body: JSON.stringify(body),
    });
  } catch (e) { return { ok: false, reason: 'FETCH_FAILED', error: String(e && e.message || e) }; }
  if (!resp.ok) { let t = ''; try { t = await resp.text(); } catch {} return { ok: false, reason: 'UPSTREAM_' + resp.status, error: t.slice(0, 500), hint: '图片端点返回错误，请检查文生图 base_url / api_key / model 是否匹配（与视频模型相互独立）' }; }
  const j = await resp.json().catch(() => ({}));
  let b64 = null, url = null;
  // 多家返回体外形不同，统一归一：
  //   OpenAI 系   → { data:[{ b64_json | url }] }
  //   SiliconFlow → { images:[{ url }] }            （Kolors 等，只给远程 URL）
  //   阿里百炼    → { output:{ images:[{ url }] } }
  const first = (j.data && j.data[0]) || (j.images && j.images[0]) || (j.output && j.output.images && j.output.images[0]) || null;
  if (first) { b64 = first.b64_json || first.b64 || null; url = first.url || first.image_url || null; }
  else if (j.choices && j.choices[0]) { const c = (j.choices[0].message && j.choices[0].message.content) || j.choices[0].text || ''; if (c.startsWith('http')) url = c; else b64 = c; }
  if (url) {
    try { const u = await fetch(url); const buf = Buffer.from(await u.arrayBuffer()); return { ok: true, url: saveToUploads(buf, extOf(url)), source: 'url' }; }
    catch (e) { return { ok: true, url, source: 'remote', note: '远程图未落本地' }; }
  }
  if (b64) return { ok: true, url: saveToUploads(Buffer.from(b64, 'base64'), 'png'), source: 'b64' };
  return { ok: false, reason: 'NO_IMAGE_RETURNED', raw: JSON.stringify(j).slice(0, 300), hint: '图片端点未返回图像（常见原因：base_url 指向了视频/非图片接口，或 model 不是图片模型）。图片与视频需分别配置。' };
}

// ── wan3.0-video 文生视频（请求/响应严格按官方文档，见文件头）──────────────

// 纯函数：构造官方文档请求体。只有 model / input.prompt / parameters 三个键，
// 回归脚本直接断言结构相等——防止以后有人手滑塞 size、n 之类的不受支持参数。
function buildVideoRequest(cfg, opts = {}) {
  const p = videoParamsOf(cfg, opts);
  return {
    model: String(opts.model || (cfg && cfg.model) || ALI_WAN3.model),
    input: { prompt: String(opts.prompt || '').trim().slice(0, 1500) },
    parameters: { resolution: p.resolution, ratio: p.ratio, duration: p.duration },
  };
}

// 视频参数优先级：调用参数 > gen_config.extra.video > 环境变量 > 官方文档默认值（480P/16:9/5s）
function videoParamsOf(cfg, opts = {}) {
  const v = (cfg && cfg.video) || {};
  const dur = Number(opts.duration || v.duration || process.env.GEN_VIDEO_DURATION || ALI_WAN3.defaults.duration);
  return {
    resolution: String(opts.resolution || v.resolution || process.env.GEN_VIDEO_RESOLUTION || ALI_WAN3.defaults.resolution),
    ratio: String(opts.ratio || v.ratio || process.env.GEN_VIDEO_RATIO || ALI_WAN3.defaults.ratio),
    duration: Math.max(1, Math.min(15, isFinite(dur) ? dur : 5)),
  };
}

// 提交任务：官方文档 POST .../video-synthesis → {output:{task_id, task_status}}
async function submitVideoTask(opts = {}) {
  const prompt = String(opts.prompt || '').trim();
  if (!prompt) return { ok: false, reason: 'NO_PROMPT' };
  const cfg = await getConfig();
  if (!cfg.ok) return { ok: false, reason: 'NO_GEN_CONFIG', hint: '请在「生成模型配置」填写 base_url / api_key / model（aliyun_wan3 预设：https://aimohub.com/ali/api/v1 + wan3.0-video），或设置 GEN_* 环境变量' };
  if (!cfg.api_key) return { ok: false, reason: 'NO_API_KEY', hint: '请填写 ApiKey（官方文档请求头 Authorization: Bearer {ApiKey}）' };
  const { submit } = endpointsOf(cfg);
  const body = buildVideoRequest(cfg, opts);
  let resp;
  try {
    resp = await fetch(submit, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + cfg.api_key },
      body: JSON.stringify(body),
    });
  } catch (e) { return { ok: false, reason: 'FETCH_FAILED', error: String(e && e.message || e), endpoint: submit }; }
  const j = await resp.json().catch(() => ({}));
  if (!resp.ok) return { ok: false, reason: 'UPSTREAM_' + resp.status, error: JSON.stringify(j).slice(0, 500), endpoint: submit };
  const out = (j && j.output) || {};
  if (!out.task_id) return { ok: false, reason: 'NO_TASK_ID', error: JSON.stringify(j).slice(0, 500), endpoint: submit };
  return { ok: true, task_id: out.task_id, task_status: out.task_status || '', request_id: j.request_id || '', model: body.model, endpoint: submit };
}

// 查询任务：官方文档 GET {base}/tasks/{task_id}
async function getVideoTask(taskId) {
  const id = String(taskId || '').trim();
  if (!id) return { ok: false, reason: 'NO_TASK_ID' };
  const cfg = await getConfig();
  if (!cfg.ok || !cfg.api_key) return { ok: false, reason: 'NO_GEN_CONFIG', hint: '请先配置生成模型（base_url + api_key）' };
  const { taskBase } = endpointsOf(cfg);
  let resp;
  try {
    resp = await fetch(taskBase + encodeURIComponent(id), {
      headers: { Authorization: 'Bearer ' + cfg.api_key },
    });
  } catch (e) { return { ok: false, reason: 'FETCH_FAILED', error: String(e && e.message || e) }; }
  const j = await resp.json().catch(() => ({}));
  if (!resp.ok) return { ok: false, reason: 'UPSTREAM_' + resp.status, error: JSON.stringify(j).slice(0, 500) };
  return normalizeVideoTask(j);
}

// 纯函数：官方文档响应 → 平台统一结构（回归脚本直接断言，不打网络不依赖 Key）
function normalizeVideoTask(j) {
  const out = (j && j.output) || {};
  const usage = (j && j.usage) || {};
  const status = String(out.task_status || '');
  return {
    ok: status === 'SUCCEEDED',
    task_id: String(out.task_id || ''),
    status,
    done: status === 'SUCCEEDED',
    failed: status === 'FAILED' || status === 'CANCELED',
    pending: status === 'PENDING' || status === 'RUNNING',
    video_url: String(out.video_url || ''),
    orig_prompt: String(out.orig_prompt || ''),
    submit_time: out.submit_time || '', end_time: out.end_time || '', scheduled_time: out.scheduled_time || '',
    request_id: (j && j.request_id) || '',
    usage: {
      SR: usage.SR != null ? Number(usage.SR) : null,
      duration: usage.duration != null ? Number(usage.duration) : null,
      fps: usage.fps != null ? Number(usage.fps) : null,
      ratio: String(usage.ratio || ''),
      video_count: usage.video_count != null ? Number(usage.video_count) : null,
      output_video_duration: usage.output_video_duration != null ? Number(usage.output_video_duration) : null,
    },
  };
}

// 提交 + 轮询 + 落本地。wait=false 时只提交拿 task_id（官方文档任务制），由前端轮询。
async function generateVideo(opts = {}) {
  const wait = opts.wait !== false;
  const sub = await submitVideoTask(opts);
  if (!sub.ok) return sub;
  if (!wait) return Object.assign({ pending: true }, sub);
  const interval = Math.max(1000, Number(opts.poll_interval_ms || 5000));
  const timeout = Math.max(10000, Number(opts.timeout_ms || 600000));
  const t0 = Date.now();
  let last = null;
  while (Date.now() - t0 < timeout) {
    await sleep(interval);
    last = await getVideoTask(sub.task_id);
    if (last.failed) return Object.assign({}, last, { reason: 'TASK_' + (last.status || 'FAILED') });
    if (last.done) {
      // OSS 链接带 Expires 会过期：成功即下载落本地，本地链接永久可访问
      let local = '';
      if (last.video_url) {
        try {
          const r = await fetch(last.video_url);
          if (r.ok) local = saveToUploads(Buffer.from(await r.arrayBuffer()), 'mp4');
        } catch (e) { /* 下载失败不阻塞：回退远程链接 */ }
      }
      return Object.assign({}, last, { url: local || last.video_url, local_url: local || '', source: local ? 'wan3_local' : 'wan3_remote', model: sub.model });
    }
  }
  return { ok: false, reason: 'TIMEOUT', task_id: sub.task_id, last_status: last && last.status,
    hint: '任务仍在生成，可稍后用 task_id 查询（GET /api/creative-auto/video-task/' + sub.task_id + '）' };
}

// 图生视频入口（兼容旧签名 images,prompt）：wan3 走官方文档文生视频任务链；
// 其它 provider 保持旧通用 video_endpoint 行为；未配置则由 videogen 的 ffmpeg 分镜兜底。
async function imageToVideo(images, prompt, opts = {}) {
  const cfg = await getConfig();
  if (isWan3(cfg)) {
    if (!String(prompt || '').trim()) {
      return { ok: false, reason: 'NO_PROMPT', hint: 'wan3.0-video 官方文档请求参数为 input.prompt（文生视频）；请填 prompt。多张静图的分镜合成可继续用「静图转视频」ffmpeg 兜底。' };
    }
    const r = await generateVideo(Object.assign({ prompt }, opts));
    if (r.ok && images && images.length) r.note = '按官方文档口径，请求参数仅使用 input.prompt（+ parameters）；输入图未参与本次生成。';
    return r;
  }
  if (!cfg.video_endpoint) return { ok: false, reason: 'NO_VIDEO_ENDPOINT', hint: '未配置 video_endpoint；「静图转视频」将用 ffmpeg 分镜兜底（需本机装 ffmpeg 才出 mp4，否则给 HTML5 预览）' };
  try {
    const resp = await fetch((cfg.video_endpoint.replace(/\/$/, '')), {
      method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + cfg.api_key },
      body: JSON.stringify({ images, prompt }),
    });
    const j = await resp.json().catch(() => ({}));
    return { ok: resp.ok, status: resp.status, data: j };
  } catch (e) { return { ok: false, reason: 'FETCH_FAILED', error: String(e && e.message || e) }; }
}

module.exports = { attachPool, initTables, getConfig, setConfig, generateImage, imageToVideo, submitVideoTask, getVideoTask, generateVideo, buildVideoRequest, videoParamsOf, normalizeVideoTask, endpointsOf, isWan3, ALI_WAN3 };
