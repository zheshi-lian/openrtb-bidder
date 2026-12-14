/**
 * verify_publisher_demo.js —— 媒体演示台（publisher-demo.html）激励视频重复渲染回归（纯本地）
 * ---------------------------------------------------------------------------
 * 背景（2026-11-19 用户走查）：publisher-demo.html 激励视频展示出现「2 个重复的」。
 * 根因：页面进页自动跑一轮 runAll()（每会话一次），用户再点「请求创意」/「一次性跑完」
 *       会再次调用 runOne('rewarded')；renderRewarded 的 VAST 分支只 appendChild(video)，
 *       不清空 render → 第二次渲染时旧 <video> 仍在，页面出现两个视频。
 * 修复：runOne 入口统一清空 render（含定时器/class/minHeight），覆盖所有形态分支。
 * 本脚本从 HTML 抽 runOne/renderRewarded 源码在 Node 里真跑，防止后续改回。
 *
 * 运行：node scripts/verify_publisher_demo.js
 */
const fs = require('fs');
const path = require('path');
const FILE = path.join(__dirname, '..', 'public', 'publisher-demo.html');
let pass = 0, fail = 0;
const ok = (n, c, x) => { if (c) { pass++; console.log('  PASS ' + n); } else { fail++; console.log('  FAIL ' + n + (x ? (' → ' + x) : '')); } };
const src = fs.readFileSync(FILE, 'utf8');

// ── 0) 静态断言 ────────────────────────────────────────────────────────────
ok('runOne 入口清空渲染容器（避免视频累积）', /async function runOne[\s\S]{0,600}render\.innerHTML=''/.test(src));
ok('runOne 入口清理全屏定时器', /async function runOne[\s\S]{0,600}clearInterval\(render\._t\)/.test(src));
ok('进页自动跑一轮的开关仍在（复现前提）', /pd_autorun_v1/.test(src) && /await runAll\(\)/.test(src));

// ── 1) 抽函数源码（按大括号匹配，不用行号）──────────────────────────────────
function extract(marker) {
  const start = src.indexOf(marker);
  if (start < 0) throw new Error('找不到函数：' + marker);
  const b = src.indexOf('{', start);
  let d = 0;
  for (let i = b; i < src.length; i++) {
    if (src[i] === '{') d++;
    else if (src[i] === '}') { d--; if (d === 0) return src.slice(start, i + 1); }
  }
  throw new Error('大括号不闭合：' + marker);
}
const code = extract('async function runOne') + '\n' + extract('async function renderRewarded');

// ── 2) DOM 桩 ──────────────────────────────────────────────────────────────
function el(tag) {
  const o = {
    tagName: tag, children: [], style: { cssText: '', width: '', minHeight: '' },
    controls: false, muted: false, autoplay: false, src: '', currentTime: 0, duration: 15, ended: false,
    _html: '',
    setAttribute() {}, addEventListener() {}, remove() {},
    appendChild(c) { this.children.push(c); return c; },
    insertAdjacentHTML(pos, html) { this.children.push({ tagName: '#html', html }); },
    classList: { add() {}, remove() {} },
  };
  Object.defineProperty(o, 'innerHTML', {
    get() { return this._html; },
    set(v) { this._html = String(v); if (v === '') this.children = []; },
  });
  return o;
}
const render = el('div');
const st = { textContent: '', className: '' };
const attrib = { innerHTML: '' };
const card = { querySelector(s) { return s === '[data-st]' ? st : s === '.render' ? render : s === '[data-attrib]' ? attrib : null; } };
const document = {
  querySelector(s) { return s.indexOf('fcard') >= 0 ? card : null; },
  createElement: el,
  getElementById() { return null; },
  body: { appendChild() {} },
};
const window = { __OMID__: null };
const VAST = '<VAST version="4.0"><Ad><InLine><MediaFiles><MediaFile><![CDATA[https://x/movie.mp4]]></MediaFile></MediaFiles></InLine></Ad></VAST>';
// 互动真片：adm 是完整 HTML，内含 <video id="adv">（源=rw_video 同一个 mp4）
const INTERACTIVE_HTML = '<!doctype html><html><body><div class="vwrap"><video id="adv" src="https://x/movie.mp4"></video></div><div class="card">互动</div></body></html>';
let mode = 'vast';
const fakeBid = () => mode === 'interactive'
  ? { id: 'imp_1', crid: 10, bid: { adm: INTERACTIVE_HTML, price: 8000000 }, ext: { cid: 8, advertiser: 'Demo', adm_type: 'html', ad_format: 'rewarded', rw_interactive: 1, rw_kind: 'wheel', rw_video: 'https://x/movie.mp4', rw_video_sec: 18, rw_duration_sec: 30 } }
  : { id: 'imp_1', crid: 9, bid: { adm: VAST, price: 8000000 }, ext: { cid: 7, advertiser: 'Demo', adm_type: 'vast4', ad_format: 'rewarded' } };
const stubs = {
  bid: async () => fakeBid(),
  parseVast: () => ({ mediaUrl: 'https://x/movie.mp4', duration: '00:00:15', tracking: {}, omid: '无', ver: '4.0' }),
  settle: async () => true,
  durToMs: () => 15000,
  log() {}, fire() {}, fireImp() {}, addSummary() {},
  $: () => ({ textContent: '' }),
  PUB: () => 'demo.dellai.xyz', FP: 'fp_123', PLATFORM: () => 'http://localhost:8080', SESSION_ID: 's1',
  document, window,
};
let api;
try {
  const names = Object.keys(stubs);
  api = new Function(...names, code + '\nreturn { runOne };')(...names.map(n => stubs[n]));
} catch (e) { console.log('  FAIL 片段执行失败：' + e.message); process.exit(1); }

// ── 3) 真跑两次（自动演示 + 手动重跑）——视频数必须恒为 1 ────────────────────
(async () => {
  const videos = () => render.children.filter(c => c.tagName === 'video').length;
  await api.runOne('rewarded', false);
  ok('第一次渲染：恰好 1 个激励视频', videos() === 1, '实际 ' + videos());
  await api.runOne('rewarded', false);
  ok('第二次渲染（模拟手动重跑）：仍为 1 个，未累积', videos() === 1, '实际 ' + videos());
  await api.runOne('rewarded', false);
  ok('第三次渲染：仍为 1 个', videos() === 1, '实际 ' + videos());

  // 互动真片分支：adm（iframe srcdoc）已自带真片，外层不应再建 video
  mode = 'interactive';
  await api.runOne('rewarded', false);
  const directVideos = render.children.filter(c => c.tagName === 'video').length;
  const iframes = render.children.filter(c => c.tagName === 'iframe').length;
  ok('互动真片：外层不再重复建 video（真片在 iframe adm 内）', directVideos === 0, '实际 ' + directVideos);
  ok('互动真片：iframe 承载服务端 adm', iframes === 1, '实际 ' + iframes);

  console.log('\n结果：' + pass + ' PASS / ' + fail + ' FAIL');
  process.exit(fail ? 1 : 0);
})();
