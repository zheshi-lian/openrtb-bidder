/**
 * 创意自动化 / A/B 闭环 / pLTV / 预算调优 —— 端点回归
 * ---------------------------------------------------------------
 * 为什么要有这个脚本：2026-10-18 走查发现 9 条 /api/creative-auto/* 路由被
 * 整段删除、analyze-ab 与 auto-pause 从未注册、4 条 /api/ltv/* 路由丢失，
 * 而线上"看起来正常"只是因为进程没重启过（跑的是旧代码）。
 * 这类问题 node --check 查不出来（括号是平衡的），只能靠端点回归发现。
 *
 * 用法：
 *   node verify_creative_auto.js            # 只读回归（默认，不写库）
 *   node verify_creative_auto.js --write    # 追加 gen-ab 真实生成（会写入素材，标记 [VRFY]）
 *
 * 判定：已注册 = 非 404。401/403 视为未登录或权限不足（说明路由在）。
 */
const fs = require('fs');
const path = require('path');

const BASE = process.env.BASE || 'http://127.0.0.1:8080';
const WRITE = process.argv.includes('--write');
let TOKEN = '';
try {
  const sec = JSON.parse(fs.readFileSync(path.join(__dirname, '.rtb_secret'), 'utf8'));
  TOKEN = sec.ADMIN_TOKEN || '';
} catch (e) { /* 无 token 时按 401 判定 */ }

let pass = 0, fail = 0;
const fails = [];

async function call(method, p, body) {
  const opt = { method, headers: { 'Content-Type': 'application/json' } };
  if (TOKEN) opt.headers['x-admin-token'] = TOKEN;
  if (body) opt.body = JSON.stringify(body);
  // 硬超时：只读回归里任何一处误打外部接口都必须快速失败，而不是把 CORE 拖到 300s 超时
  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), 20000);
  opt.signal = ac.signal;
  let r;
  try { r = await fetch(BASE + p, opt); }
  catch (e) { clearTimeout(timer); return { status: -1, json: { error: 'TIMEOUT/FETCH: ' + String((e && e.message) || e) } }; }
  clearTimeout(timer);
  let j = null;
  try { j = await r.json(); } catch (e) { j = null; }
  return { status: r.status, json: j };
}

function assertNot404(name, res, extra) {
  const ok = res.status !== 404 && res.status !== -1;
  if (ok && extra) { const e = extra(res); if (!e) { fail++; fails.push(name + ' → 返回体不符合预期'); return; } }
  if (ok) { pass++; console.log('  PASS  ' + name + '  [' + res.status + ']'); }
  else { fail++; fails.push(name + ' → ' + res.status); console.log('  FAIL  ' + name + '  [' + res.status + ']'); }
}

(async () => {
  console.log('=== 创意自动化（AI Creative Studio）端点回归 ===  BASE=' + BASE + (WRITE ? '  --write' : '  只读'));
  const B = { product: '[VRFY] AI写作助手', app_category: 'ai_writing', goal: 'subscribe', geo: 'JP', interest: '效率', n: 3,
    product_desc: '[VRFY] AI写作助手', formats: ['banner'], ab_count: 2,
    prompt: 'a robot', images: ['https://x/a.jpg'], sceneMs: 2000, copy: { en: 'hi' }, locales: ['en'],
    mode: 'tap_target', ctaText: 'Download', campaign_id: 99417, ratio: 0.5, dry_run: 1 };

  assertNot404('POST /api/creative-auto/suggest', await call('POST', '/api/creative-auto/suggest', B),
    r => !!(r.json && Array.isArray(r.json.ideas)));
  assertNot404('POST /api/creative-auto/generate', await call('POST', '/api/creative-auto/generate', B));
  assertNot404('POST /api/creative-auto/playable', await call('POST', '/api/creative-auto/playable', B),
    r => !!(r.json && r.json.html));
  assertNot404('POST /api/creative-auto/video', await call('POST', '/api/creative-auto/video', B));
  assertNot404('POST /api/creative-auto/dco', await call('POST', '/api/creative-auto/dco', B));
  assertNot404('POST /api/creative-auto/i18n', await call('POST', '/api/creative-auto/i18n', B));
  assertNot404('GET  /api/creative-auto/capabilities', await call('GET', '/api/creative-auto/capabilities'));
  assertNot404('GET  /api/creative-auto/gen-config', await call('GET', '/api/creative-auto/gen-config'));

  console.log('\n=== 文生视频（阿里云 wan3.0-video · aimohub；参数对齐官方文档）===');
  // 路由存在性：404 才是路由丢了。下面两条探针【绝不真打外部视频接口】：
  //   - 空 prompt：submitVideoTask 在 getConfig/fetch 之前就返回 NO_PROMPT（路由映射成 400）
  //   - 空 task_id：getVideoTask trim 后为空 → NO_TASK_ID，同样在 fetch 之前返回
  // 配了 Key 时旧写法（prompt='[VRFY] probe'）会真实提交一条文生视频任务并长轮询，
  // 外部 TLS 一挂就把只读回归拖成 300s 超时——只读口径只允许走快速失败路径。
  assertNot404('POST /api/creative-auto/generate-video（空 prompt 快速失败，不外呼）',
    await call('POST', '/api/creative-auto/generate-video', { prompt: '' }),
    r => r.status === 400 && !!(r.json && r.json.reason === 'NO_PROMPT'));
  assertNot404('GET  /api/creative-auto/video-task/:id（空 id 快速失败，不外呼）',
    await call('GET', '/api/creative-auto/video-task/%20'),
    r => !!(r.json && r.json.reason === 'NO_TASK_ID'));
  // 纯函数对齐（不打网络、不依赖 Key）：请求体必须严格等于官方文档结构，多一个键都算漂移
  const gen = require('./creative/genClient');
  // 快速失败路径本身也要钉住：空 prompt 必须在 getConfig/fetch 之前返回（不打网络、不依赖 Key）
  const noPromptSub = await gen.submitVideoTask({ prompt: '   ' });
  if (noPromptSub.ok === false && noPromptSub.reason === 'NO_PROMPT') { pass++; console.log('  PASS  submitVideoTask 空 prompt → NO_PROMPT（外呼前返回）'); }
  else { fail++; fails.push('submitVideoTask 空 prompt 未在 fetch 前快速失败: ' + JSON.stringify(noPromptSub)); console.log('  FAIL  submitVideoTask 空 prompt → ' + JSON.stringify(noPromptSub)); }
  const docPrompt = '一只橘猫坐在窗边，阳光柔和，镜头缓慢推进。';
  const cfg = { provider: 'aliyun_wan3', base_url: 'https://aimohub.com/ali/api/v1', model: 'wan3.0-video', video: { resolution: '480P', ratio: '16:9', duration: 5 } };
  const body = gen.buildVideoRequest(cfg, { prompt: docPrompt });
  const bodyOk = body.model === 'wan3.0-video'
    && body.input && body.input.prompt === docPrompt
    && body.parameters && body.parameters.resolution === '480P'
    && body.parameters.ratio === '16:9' && body.parameters.duration === 5
    && Object.keys(body).sort().join(',') === 'input,model,parameters'
    && Object.keys(body.parameters).sort().join(',') === 'duration,ratio,resolution';
  if (bodyOk) { pass++; console.log('  PASS  buildVideoRequest = 官方文档请求体（model/input.prompt/parameters，无多余键）'); }
  else { fail++; fails.push('buildVideoRequest 与官方文档不一致: ' + JSON.stringify(body)); console.log('  FAIL  buildVideoRequest → ' + JSON.stringify(body)); }
  const ep = gen.endpointsOf(cfg);
  const epOk = ep.submit === 'https://aimohub.com/ali/api/v1/services/aigc/video-generation/video-synthesis'
    && ep.taskBase === 'https://aimohub.com/ali/api/v1/tasks/';
  if (epOk) { pass++; console.log('  PASS  endpointsOf 推导提交/任务查询地址（官方文档同构）'); }
  else { fail++; fails.push('endpointsOf 不符: ' + JSON.stringify(ep)); console.log('  FAIL  endpointsOf → ' + JSON.stringify(ep)); }
  const nt = gen.normalizeVideoTask({
    output: { task_id: 'task_x', task_status: 'SUCCEEDED', video_url: 'https://dashscope-a717.oss-accelerate.aliyuncs.com/x.mp4?Expires=1', orig_prompt: docPrompt, submit_time: 't1', end_time: 't2' },
    request_id: 'rid', usage: { SR: 480, duration: 5, fps: 30, input_video_duration: 0, output_video_duration: 5, ratio: '16:9', video_count: 1 },
  });
  const ntOk = nt.ok === true && nt.done === true && nt.failed === false && nt.video_url.indexOf('https://') === 0
    && nt.task_id === 'task_x' && nt.usage.SR === 480 && nt.usage.ratio === '16:9' && nt.usage.duration === 5 && nt.usage.video_count === 1;
  if (ntOk) { pass++; console.log('  PASS  normalizeVideoTask 解析官方文档响应（SUCCEEDED/video_url/usage）'); }
  else { fail++; fails.push('normalizeVideoTask 解析失败'); console.log('  FAIL  normalizeVideoTask → ' + JSON.stringify(nt)); }
  assertNot404('GET  /api/creative-auto/analyze-ab', await call('GET', '/api/creative-auto/analyze-ab'),
    r => !!(r.json && r.json.ok === true));
  assertNot404('POST /api/creative-auto/auto-pause(dry)', await call('POST', '/api/creative-auto/auto-pause', B),
    r => !!(r.json && r.json.ok === true));

  console.log('\n=== pLTV（BP §5.6）===');
  assertNot404('GET  /api/ltv/status', await call('GET', '/api/ltv/status'),
    r => !!(r.json && r.json.ok === true));
  assertNot404('POST /api/ltv/estimate', await call('POST', '/api/ltv/estimate',
    { row: { industry: 'ai_writing', arpdau: 0.5, d1_retention: 0.3, d7_retention: 0.12 }, recovery: 1 }),
    r => !!(r.json && typeof r.json.ltv_cny === 'number'));
  assertNot404('GET  /api/ltv/revenue-summary', await call('GET', '/api/ltv/revenue-summary?advertiser=aiwriter.demo.app&days=90'));

  console.log('\n=== 预算自动调优（Task 4）===');
  assertNot404('POST /api/admin/budget-tune/run(dry)', await call('POST', '/api/admin/budget-tune/run?dry_run=1', {}),
    r => !!(r.json && typeof r.json.checked === 'number'));
  assertNot404('GET  /api/admin/budget-tune/log', await call('GET', '/api/admin/budget-tune/log?limit=5'),
    r => !!(r.json && Array.isArray(r.json.rows)));

  console.log('\n=== 结构回归（曾被嵌套错位吞掉的顶层代码）===');
  for (const p of ['/home.html', '/api/smb-event/storage?stores=1', '/api/voc/status', '/api/waterfall']) {
    assertNot404('GET  ' + p, await call('GET', p));
  }

  if (WRITE) {
    console.log('\n=== 写库用例（--write）===');
    assertNot404('POST /api/creative-auto/gen-ab', await call('POST', '/api/creative-auto/gen-ab', B),
      r => !!(r.json && Array.isArray(r.json.creatives)));
  }

  console.log('\n---- ' + pass + ' PASS / ' + fail + ' FAIL ----');
  if (fails.length) fails.forEach(f => console.log('  ✗ ' + f));
  process.exit(fail ? 1 : 0);
})().catch(e => { console.error('脚本异常:', e); process.exit(2); });
