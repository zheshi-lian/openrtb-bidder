/**
 * verify_creative_report.js —— 素材模块 P1 回归（纯本地：把页面源码片段抽到 Node 里真跑）
 * ---------------------------------------------------------------------------
 * 覆盖三件事（改坏了会直接伤到客户判断，必须有断言守着）：
 *   P1-1 素材表现报表提级：有合计、有标题（不是只有 id）、有下一步操作、空表要说清为什么空
 *   P1-2 素材 ⇄ 实验互链：报表行能直达 A/B，实验页能反查素材
 *   P1-3 文案引导：徽标对 poor 用 bad 类、对未过审素材用 warn 类（语义色，勿自造类）
 *
 * 运行：node scripts/verify_creative_report.js
 */
const fs = require('fs');
const path = require('path');

const FILE = path.join(__dirname, '..', 'public', 'adv-media.html');
const EXP = path.join(__dirname, '..', 'public', 'creative-experiments.html');
let pass = 0, fail = 0;
function ok(name, cond, extra) {
  if (cond) { pass++; console.log('  PASS ' + name); }
  else { fail++; console.log('  FAIL ' + name + (extra ? ('  →  ' + extra) : '')); }
}

const src = fs.readFileSync(FILE, 'utf8');
const expSrc = fs.readFileSync(EXP, 'utf8');

// 按函数名从页面源码里抠出完整函数体（不是副本 —— 页面改了这里立刻跟着改）
function extract(source, name) {
  const i = source.indexOf('function ' + name + '(');
  if (i < 0) throw new Error('未找到函数: ' + name);
  let d = 0;
  for (let k = source.indexOf('{', i); k < source.length; k++) {
    if (source[k] === '{') d++;
    else if (source[k] === '}') { d--; if (d === 0) return source.slice(i, k + 1); }
  }
  throw new Error('括号未闭合: ' + name);
}

// ── 最小 DOM 桩 ──────────────────────────────────────────────────
function makeEl() { return { innerHTML: '', style: {}, value: '', textContent: '' }; }
const els = {};
function el(id) { if (!els[id]) els[id] = makeEl(); return els[id]; }
const doc = {
  getElementById: (id) => el(id),
  querySelector: (sel) => { if (!els[sel]) els[sel] = makeEl(); return els[sel]; },
};
els['libPerfSort'] = makeEl(); els['libPerfSort'].value = 'imp';
els['libPerfDim'] = makeEl(); els['libPerfDim'].value = 'creative';
els['libPerfDays'] = makeEl(); els['libPerfDays'].value = '30';

const csLabel = (src.match(/var CS_LABEL = \{[^}]*\};/) || ['var CS_LABEL = {};'])[0];
const sandboxFns = csLabel + '\n' + ['renderLibPerf', 'renderLibPerfKpi', 'perfSortKey', 'perfNameOf', 'exportLibPerf', 'assetBadge', 'copyBadge', 'copyTipsHtml']
  .map(n => extract(src, n)).join('\n');

let location = { href: '', search: '' };
const $ = (id) => doc.getElementById(id);
const ctx = new Function('document', 'location', '_esc', '_advCrCache', 'ASSET_USAGE', '_libPerf', 'out', '$',
  sandboxFns + `
  out.renderLibPerf = renderLibPerf; out.renderLibPerfKpi = renderLibPerfKpi;
  out.perfNameOf = perfNameOf; out.exportLibPerf = exportLibPerf;
  out.assetBadge = assetBadge; out.copyBadge = copyBadge; out.copyTipsHtml = copyTipsHtml;
`);

const _esc = (s) => String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const _advCrCache = { 31: { id: 31, title: '星座运势深度解析', format: 'ai_result', creative_status: 'approved' } };
const ASSET_USAGE = {
  31: { uses_asset: false, contributes: 'fields', status: 'approved', note: 'AI 原生位', copy: { level: 'poor', tips: ['缺落地页', '标题偏短'] } },
  32: { uses_asset: true, contributes: 'full', status: 'pending', note: '待审', copy: null },
};
const out = {};
const ARGS = [doc, location, _esc, _advCrCache, ASSET_USAGE, { items: [], dim: 'creative', days: '30' }, out, $];
ctx.apply(null, ARGS);

// ── P1-1 报表提级 ────────────────────────────────────────────────
const box = doc.getElementById('libPerfKpi');
out.renderLibPerfKpi([{ impressions: 1000, clicks: 20, conversions: 3, spend_cny: 8, gmv_cny: 16, ctr: 2, cpa_cny: 2.6, roas: 2, cpm_cny: 8 }]);
ok('报表有合计行（曝光/CTR/消耗/ROAS 都在）', /曝光/.test(box.innerHTML) && /CTR/.test(box.innerHTML) && /ROAS/.test(box.innerHTML), box.innerHTML.slice(0, 80));

const tb = doc.querySelector('#libPerf tbody');
out.renderLibPerf = out.renderLibPerf; // 已在 sandbox 内定义
// 直接调：需要先设置 _libPerf —— 用闭包外的 sandbox 变量做不到，改为重新执行一次 ctx 并注入数据
function runWith(items, dim) {
  const o2 = {};
  ctx.apply(null, [doc, location, _esc, _advCrCache, ASSET_USAGE, { items: items, dim: dim, days: '30' }, o2, $]);
  o2.renderLibPerf();
  return doc.querySelector('#libPerf tbody').innerHTML;
}
let html = runWith([{ key: '31', dims: { creative: '31' }, creative_title: '星座运势深度解析', creative_format: 'ai_result', impressions: 159, clicks: 3, conversions: 9, spend_cny: 1.9, cpm_cny: 12, ctr: 1.9, cpa_cny: 0.2, roas: 5.6, fatigue: 0.4 }], 'creative');
ok('按素材维度：显示标题而不是只有 id', /星座运势深度解析/.test(html), html.slice(0, 120));
ok('按素材维度：行内有「建 A/B」直达实验页', /creative-experiments\.html\?creative_id=31/.test(html));
ok('按素材维度：行内有「看素材」与暂停入口', /openCreativeDrawer\(31/.test(html) && /toggleCreativeStatus\(31/.test(html));
ok('按素材维度：带投放能力徽标', /pill/.test(html));

html = runWith([], 'creative');
const emptyBox = doc.getElementById('libPerfEmpty');
ok('空表：给出「为什么空」并指到计划诊断', emptyBox.style.display === 'block' && /沙箱/.test(emptyBox.innerHTML) && /campaigns\.html/.test(emptyBox.innerHTML));

html = runWith([{ key: 'banner', dims: { format: 'banner' }, impressions: 10, clicks: 0, conversions: 0, spend_cny: 0.1, cpm_cny: 10, ctr: 0, cpa_cny: 0, roas: 0 }], 'format');
ok('按形态维度：不给素材级操作（避免点了没对象）', !/creative-experiments\.html/.test(html));

location.href = '';
out.exportLibPerf();
ok('导出按钮：走服务端 CSV（含 format=csv 与当前维度/天数）', /format=csv/.test(location.href) && /dims=creative/.test(location.href), location.href);

// ── P1-3 文案引导徽标 ────────────────────────────────────────────
ok('文案 poor → 用 design.css 的 bad 语义类', /class="pill bad"/.test(out.copyBadge({ id: 31 })), out.copyBadge({ id: 31 }));
ok('文案提示逐条列出（客户知道改哪一句）', /缺落地页/.test(out.copyTipsHtml({ id: 31 })) && /标题偏短/.test(out.copyTipsHtml({ id: 31 })));
ok('未过审素材不显示绿色「投放素材」（用 warn）', /class="pill warn"/.test(out.assetBadge({ id: 32 })), out.assetBadge({ id: 32 }));
ok('已过审 AI 位显示「贡献文案」（用 info）', /class="pill info"/.test(out.assetBadge({ id: 31 })), out.assetBadge({ id: 31 }));
ok('contributes=none 且无文案时不给文案徽标（首要问题是补文案，不是润色）', out.copyBadge({ id: 33 }) === '');

// ── P1-2 互链 ────────────────────────────────────────────────────
ok('素材库抽屉有「做 A/B 实验」出口', /creative-experiments\.html\?creative_id='\+c\.id/.test(src));
ok('素材库支持 ?focus= 反查打开抽屉', src.indexOf('focus=') > 0 && /focusFromExperiment/.test(src));
ok('实验页读取 ?creative_id= 并自动定位计划', expSrc.indexOf('creative_id=') > 0 && /applyCreativeParam/.test(expSrc));
ok('实验页素材 ID 可点回素材库（crLink）', /function crLink/.test(expSrc) && /adv-media\.html\?focus='\+id/.test(expSrc));
ok('实验页说明「A/B 判的是素材组，单条素材需先生成变体」', /AB-G1/.test(expSrc) && /单条素材没有对照/.test(expSrc));

console.log('\n结果: ' + pass + ' PASS / ' + fail + ' FAIL');
process.exit(fail ? 1 : 0);
