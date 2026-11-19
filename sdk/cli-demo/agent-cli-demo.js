// AppLink CLI Demo · AI 编程环境发布方接入演示（2026-11-20）
// agent-cli-demo.js —— 纯 API、零 SDK、零依赖（Node 18+ 内置 fetch）
//
// 场景：对标 make.fun→Freebuff 的「AI 工作环境广告」——编程 agent 在终端会话里
// 间歇展示一条赞助行（native JSON → 单行文字），用户点击 → 系统浏览器打开 clickUrl
// → /ssp/click 记账 + 302 跳广告主落地页（演示 = /drama/ 短剧页，全链路可归因）。
//
// 口径纪律（与 sdk/react-native/index.js 同源）：
//   · POST /ssp/bid 即全部供广告协议；⚠ bidfloor 单位是「元/千次」不是 micros
//   · native 胜出时 ext.adm_type='native_json'，adm JSON 自带完整 clickUrl/impTrackers（含 cid/imp/pub），无需自行拼参
//   · 曝光 = GET impTrackers（或 nurl 宏替换）；点击 = 浏览器 GET clickUrl（拿 302）——不要在代码内记账（那只会 204）
//   · au_test_* 测试位恒填充 · 不计费 · 不落账；上线前到 /ad_units.html 换真实单元键
//   · 红线同 AI 信号：上报埋点只带事件名与数值 props，绝不上传用户任务原文 / 代码内容
//
// 用法：
//   node agent-cli-demo.js                                          # 测试位联调（零落账）
//   node agent-cli-demo.js --unit au_xxx --publisher your.domain --cat ai_coding --floor 1
//   node agent-cli-demo.js --pk pk_xxx --app cli-demo               # 打开产品埋点上报
//   node agent-cli-demo.js --endpoint http://127.0.0.1:8080         # 指向本机源站联调
// 会话命令：直接输入任务描述生成伪代码；ad=立即取一条广告；click=浏览器打开上一条广告；help / q 退出

'use strict';

// ── 配置 ────────────────────────────────────────────────────────
function parseArgs(argv) {
  const o = {
    publisher: 'dellai.xyz',
    unit: 'au_test_native_001',        // 默认平台测试位：恒填充零落账，第一天就能看到广告
    cat: 'ai_coding',                  // ⚠ 必须与单元/媒体申报品类一致，否则非「不限」计划不投（cat_mismatch 0 填充）
    floor: 1,
    endpoint: 'https://dellai.xyz',
    pk: '',                            // publishable_key（公开钥匙）：填了才上报产品埋点
    app: 'cli-demo',                   // 埋点 app 名（^[a-z0-9][a-z0-9_-]{1,47}$，未注册自动落库）
    every: 2,                          // 每完成 N 个任务插播一条赞助行
    rwunit: 'au_test_rewarded_001',    // rw 命令用的激励单元（真实结算需真实单元）
  };
  for (let i = 2; i < argv.length; i++) {
    const k = String(argv[i] || '').replace(/^--/, '');
    const v = argv[i + 1];
    if (k in o && v != null) { o[k] = v; i++; }
  }
  o.floor = Number(o.floor) || 0;
  o.every = Math.max(1, Number(o.every) || 2);
  return o;
}
const CFG = parseArgs(process.argv);
const BID_URL = CFG.endpoint.replace(/\/$/, '') + '/ssp/bid';

const sid = 'cli-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 8);
let doneTasks = 0;
let lastAd = null;          // { impid, clickUrl, title }
let telQueue = [];
const readline = require('readline');
const { spawn } = require('child_process');

// ── 伪代码模板（演示用，无真实语义）──────────────────────────────
const TEMPLATES = [
  { k: /函数|function|func/i, out: ['function solve(nums) {', '  return nums.reduce((a, b) => a + b, 0);', '}'] },
  { k: /排序|sort/i, out: ['nums.sort((a, b) => a - b);', '// 稳定排序：同值保持插入序'] },
  { k: /请求|api|http/i, out: ['const r = await fetch(url, { method: \'POST\' });', 'if (!r.ok) throw new Error(\'HTTP \' + r.status);'] },
  { k: /测试|test/i, out: ['test(\'adds up\', () => {', '  expect(sum([1, 2, 3])).toBe(6);', '});'] },
  { k: /循环|loop|for/i, out: ['for (const item of items) {', '  await process(item);', '}'] },
];
function pseudo(task) {
  const t = TEMPLATES.find(t => t.k.test(task));
  return t ? t.out : ['// TODO: ' + task.slice(0, 40), 'return null; // 伪代码 · 演示用'];
}

// ── 供广告：POST /ssp/bid ───────────────────────────────────────
async function fetchAd() {
  const fp = 'cli-' + Math.abs(sid.length * 7919).toString(36);
  const body = {
    id: 'cli-' + Date.now() + '-' + Math.floor(Math.random() * 1e6),
    at: 2, cur: ['CNY'],
    imp: [{ id: 'imp1', bidfloor: CFG.floor, ext: { ad_unit_id: CFG.unit, ad_type: 'native', cat: CFG.cat, device_fp: fp } }],
    site: { domain: CFG.publisher, page: 'https://' + CFG.publisher + '/' },
    device: { ua: 'AppLinkCLIDemo/1.0 (terminal)', os: 'Windows', osv: '10', devicetype: 2, w: 1920, h: 1080, geo: { country: 'CN' }, ext: { fp } },
    user: { id: '' },
  };
  try {
    const r = await fetch(BID_URL, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    if (!r.ok) return { error: 'HTTP ' + r.status };
    const j = await r.json();
    const b = (j.seatbid || [])[0] && (j.seatbid[0].bid || [])[0];
    if (!b) return { nofill: true, nbr: j.nbr, code: (j.ext && j.ext.code) || '', hint: (j.ext && j.ext.hint) || '' };
    const ext = b.ext || {};
    let ad = { impid: b.impid, priceCny: (Number(b.price) || 0) / 1e6, test: !!ext.test, admType: ext.adm_type || 'html' };
    if (ad.admType === 'native_json') {
      const n = JSON.parse(b.adm);   // native JSON：自带完整可点击 URL
      ad.title = n.title || ''; ad.body = n.body || ''; ad.cta = n.cta || '查看详情';
      ad.clickUrl = n.clickUrl || ''; ad.trackers = n.impTrackers || [];
    } else {
      ad.htmlCard = true;            // au_test_* 测试位返回 HTML 卡片：联调语义=链路通
    }
    return ad;
  } catch (e) { return { error: e.message }; }
}

// ── 曝光上报：GET impTrackers（失败静默，不阻塞会话）─────────────
async function fireImpression(ad) {
  const urls = (ad.trackers && ad.trackers.length) ? ad.trackers : [];
  urls.forEach(u => { try { fetch(u).catch(() => {}); } catch (e) {} });
}

// ── 点击：系统浏览器打开 clickUrl（/ssp/click GET → 302 落地页）──
function openBrowser(url) {
  try {
    if (process.platform === 'win32') spawn('cmd', ['/c', 'start', '', url], { detached: true, stdio: 'ignore' }).unref();
    else if (process.platform === 'darwin') spawn('open', [url], { detached: true, stdio: 'ignore' }).unref();
    else spawn('xdg-open', [url], { detached: true, stdio: 'ignore' }).unref();
    return true;
  } catch (e) { return false; }
}

// ── 产品埋点：/api/apps/telemetry/events（pk_ 鉴权；只带事件名+数值 props）──
function tel(event, props) {
  if (!CFG.pk) return;
  telQueue.push({ event: String(event).slice(0, 48), path: '/cli', props: props || {} });
  if (telQueue.length < 8) return;
  const events = telQueue.splice(0, 40);
  fetch(CFG.endpoint.replace(/\/$/, '') + '/api/apps/telemetry/events', {
    method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Api-Key': CFG.pk },
    body: JSON.stringify({ app: CFG.app, sid, events }),
  }).catch(() => {});
}

// ── 渲染赞助行 ──────────────────────────────────────────────────
function renderAd(ad) {
  console.log('');
  if (ad.error) { console.log('  ✗ 取广告失败：' + ad.error); return; }
  if (ad.nofill) {
    console.log('  · 本轮无填充（nbr=' + ad.nbr + (ad.code ? ' ' + ad.code : '') + '）——链路通，暂无需求方出价。');
    if (ad.hint) console.log('    提示：' + ad.hint);
    return;
  }
  lastAd = ad;
  fireImpression(ad);
  tel('ad_impression', { unit: CFG.unit, format: ad.admType, test: ad.test ? 1 : 0 });
  if (ad.htmlCard) {
    console.log('  ✓ [TEST] 测试位接入成功（HTML 测试卡 · 恒填充 · 不计费不落账）');
    console.log('    上线前到 /ad_units.html 换真实单元键，即可看到 native 赞助行。');
    return;
  }
  console.log('  ▸ [赞助·广告] ' + ad.title + (ad.body ? ' — ' + ad.body : '') + '  『' + ad.cta + '』');
  console.log('    Enter 输入 open 用浏览器打开 · impid=' + ad.impid + (ad.test ? '（测试位不计费）' : ' · 成交 ¥' + ad.priceCny.toFixed(4) + '/CPM，双边台账可逐笔对账'));
}

// ── 会话主循环 ──────────────────────────────────────────────────
const rl = readline.createInterface({ input: process.stdin, output: process.stdout, prompt: 'agent> ' });
function banner() {
  console.log('AppLink CLI Demo · AI 编程环境发布方接入演示');
  console.log('  媒体=' + CFG.publisher + ' · 单元=' + CFG.unit + ' · 品类=' + CFG.cat + ' · 端点=' + CFG.endpoint);
  console.log('  输入任务描述生成伪代码；每 ' + CFG.every + ' 个任务插播一条赞助行；ad=取广告 click=打开上一条 help=帮助 q=退出');
  console.log('');
}
function help() {
  console.log('命令：ad=立即取一条广告 · rw=激励视频发奖演示(真实结算配 --rwunit 真实单元) · click/open=浏览器打开上一条广告 · every N=改插播频率 · help · q 退出');
}
async function onLine(line) {
  const t = String(line || '').trim();
  if (!t) { rl.prompt(); return; }
  const low = t.toLowerCase();
  if (low === 'q' || low === 'exit') { telFlushFinal(); console.log('会话结束。演示侧零状态：权益/计费全在平台侧账本。'); process.exit(0); }
  if (low === 'help') { help(); rl.prompt(); return; }
  if (low === 'ad') { renderAd(await fetchAd()); rl.prompt(); return; }
  if (low === 'rw') {
    // GUI 面激励视频的发奖演示：真实 GUI 用 pub_sdk 播放，这里模拟「完播→中继结算」两步。
    // 测试位 au_test_* 无真实胜出，中继会拒（NO_IMPRESSION）——发奖结算演示请配真实单元：
    //   node agent-cli-demo.js --unit au_xxx_native --rwunit au_xxx_rewarded --publisher your.domain
    const unit = CFG.rwunit || 'au_test_rewarded_001';
    console.log('  [GUI 面演示] 激励视频（短剧切片）开始播放… 完播 →');
    try {
      const bid = await fetch(CFG.endpoint.replace(/\/$/, '') + '/ssp/bid', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({
        id: 'cli-rw-' + Date.now(), at: 2, cur: ['CNY'],
        imp: [{ id: 'imp1', bidfloor: 15, ext: { ad_unit_id: unit, ad_type: 'rewarded', cat: CFG.cat, device_fp: 'cli-' + sid.slice(-4) } }],
        site: { domain: CFG.publisher, page: 'https://' + CFG.publisher + '/' },
        device: { ua: 'AppLinkCLIDemo/1.0 (terminal)', os: 'Windows', devicetype: 2, w: 1920, h: 1080, geo: { country: 'CN' } }, user: { id: '' },
      }) }).then(r => r.json());
      const b = bid.seatbid && bid.seatbid[0] && bid.seatbid[0].bid[0];
      if (!b) { console.log('  · 激励位无填充（nbr=' + bid.nbr + '）——发奖链路未执行。'); rl.prompt(); return; }
      console.log('  ✓ 完播证据：impid=' + b.impid + ' VAST=' + (b.ext.adm_type === 'vast4') + ' → 提交平台代签中继…');
      const rel = await fetch(CFG.endpoint.replace(/\/$/, '') + '/api/astro/reward', { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: 'https://' + CFG.publisher }, body: JSON.stringify({ publisher: CFG.publisher, impid: b.impid, cid: b.ext.cid, watchedMs: 15200, durationMs: 16000, device_fp: 'cli-' + sid.slice(-4) }) }).then(r => r.json());
      console.log('  ' + (rel.granted ? '✓' : '✗') + ' 发奖结算：' + JSON.stringify(rel) + (rel.granted ? '（媒体服务端凭此发放奖励；测试位会拒——无真实胜出）' : ''));
    } catch (e) { console.log('  ✗ ' + e.message); }
    rl.prompt(); return;
  }
  if ((low === 'click' || low === 'open')) {
    if (!lastAd || !lastAd.clickUrl) { console.log('  · 上一条不是可点击广告（先 ad 取一条真实单元广告）。'); }
    else { tel('ad_click', { unit: CFG.unit, impid: lastAd.impid }); console.log(openBrowser(lastAd.clickUrl) ? '  → 已在浏览器打开（/ssp/click 记账后 302 跳落地页）' : '  ✗ 无法启动浏览器，手动访问：' + lastAd.clickUrl); }
    rl.prompt(); return;
  }
  const m = low.match(/^every\s+(\d+)$/);
  if (m) { CFG.every = Math.max(1, Number(m[1])); console.log('  · 插播频率改为每 ' + CFG.every + ' 个任务。'); rl.prompt(); return; }
  // 正常任务流：输出伪代码 → 计数 → 逢 N 插播
  doneTasks++;
  console.log('  ✓ 已生成伪代码（第 ' + doneTasks + ' 个任务）：');
  pseudo(t).forEach(l => console.log('    ' + l));
  if (doneTasks % CFG.every === 0) renderAd(await fetchAd());
  rl.prompt();
}
function telFlushFinal() { /* 队列不满也补发一次（简单起见直接清队列） */
  if (!CFG.pk || !telQueue.length) return;
  const events = telQueue.splice(0, 40);
  fetch(CFG.endpoint.replace(/\/$/, '') + '/api/apps/telemetry/events', {
    method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Api-Key': CFG.pk },
    body: JSON.stringify({ app: CFG.app, sid, events }),
  }).catch(() => {});
}
banner();
tel('session_start', {});
rl.prompt();
rl.on('line', l => { onLine(l).catch(e => { console.log('  ✗ ' + e.message); rl.prompt(); }); });
