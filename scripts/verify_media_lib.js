/**
 * verify_media_lib.js —— 素材库（adv-media.html）卡片网格 / 筛选 / 挑选模式回归（纯本地）
 * ---------------------------------------------------------------------------
 * 背景（2026-10-22 用户反馈）：素材库体验差 —— 11 列裸表挑不出心仪素材、建计划与素材库无联动。
 * 改造：卡片网格 + 缩略图 + 默认只看"可投放" + 形态/状态/搜索/排序筛选 + 挑选模式带回建计划页。
 * 本脚本从 adv-media.html 抽出源码片段在 Node 里真跑（不是副本），防止后续改回裸表。
 *
 * 运行：node scripts/verify_media_lib.js
 */
const fs = require('fs');
const path = require('path');
const FILE = path.join(__dirname, '..', 'public', 'adv-media.html');
let pass = 0, fail = 0;
const ok = (n, c, x) => { if (c) { pass++; console.log('  PASS ' + n); } else { fail++; console.log('  FAIL ' + n + (x ? (' → ' + x) : '')); } };

const src = fs.readFileSync(FILE, 'utf8');

// ── 0) 静态断言 ───────────────────────────────────────────────────────────
ok('素材库有卡片网格容器 crGrid', /<div id="crGrid" class="cr-grid">/.test(src));
ok('有筛选栏：搜索 / 形态 / 状态 / 排序',
  /id="crSearch"/.test(src) && /id="crFormat"/.test(src) && /id="crStatus"/.test(src) && /id="crSort"/.test(src));
ok('状态默认「仅可投放」（默认 approved）', /<option value="approved" selected>/.test(src));
ok('表格降级为可折叠视图（不再是唯一视图）', /<summary[^>]*>表格视图/.test(src));
ok('建计划页提供「去素材库挑选（带回这里）」通道',
  fs.readFileSync(path.join(__dirname, '..', 'public', 'campaigns.html'), 'utf8').includes('/adv-media.html?pick=1'));

// ── 1) 抽出源码片段真跑 ───────────────────────────────────────────────────
const start = src.indexOf('var PICK_KEY');
const end = src.indexOf('// 素材预览：把该创意的真实内容');
if (start < 0 || end < 0) { console.log('  FAIL 无法定位片段'); process.exit(1); }
const code = src.slice(start, end);

const els = {
  crGrid: { innerHTML: '' }, crSearch: { value: '' }, crFormat: { value: '', innerHTML: '' },
  crStatus: { value: 'approved' }, crSort: { value: 'new' }, crCount: { innerHTML: '' }, crUse: { value: '' },
  pickBar: { style: {} }, pickCnt: { textContent: '' }
};
const store = {};
const localStorage = {
  getItem: k => (k in store ? store[k] : null),
  setItem: (k, v) => { store[k] = String(v); },
  removeItem: k => { delete store[k]; }
};
const location = { search: '' };
let api;
try {
  api = new Function('document', 'localStorage', 'location',
    // 页面里 CR_SPEC 由 loadSpec() 异步拉取 /api/creative-lib/spec 填充（adv-media.html 顶部，
    // 位于本脚本抽取起点 var PICK_KEY 之前）。Node 桩里必须补这个空声明，否则 specIssueOf 抛
    // ReferenceError —— 空对象即"规格未加载"，与页面首帧行为一致（不渲染规格徽标）。
    'var _advCrCache={}; var CR_SPEC={}; function _esc(s){return String(s==null?"":s).replace(/&/g,"&amp;").replace(/</g,"&lt;").replace(/>/g,"&gt;").replace(/"/g,"&quot;");}'
    + code + '; return { renderLib, renderPickBar, crCardHtml, crPerf, crUsable, togglePick, clearPick,'
    + ' setCache: v => { _advCrCache = v; }, PICK: PICK, pickAllFiltered: pickAllFiltered };')(
    { getElementById: id => els[id] || null, addEventListener: function(){} }, localStorage, location);
} catch (e) { console.log('  FAIL 片段执行失败：' + e.message); process.exit(1); }

const cr = (id, o) => Object.assign({ id, title: '素材' + id, format: 'ai_result', type: 'html', creative_status: 'approved',
  impressions: 0, clicks: 0, conversions: 0 }, o);
api.setCache({
  11: cr(11, { impressions: 3000, clicks: 90, conversions: 5 }),
  12: cr(12, { impressions: 500, clicks: 2, creative_status: 'pending' }),
  13: cr(13, { format: 'rewarded', type: 'vast', media_url: 'https://x/a.mp4', creative_status: 'rejected' }),
  14: cr(14, { format: 'banner', creative_status: 'approved', campaign_id: 901, impressions: 0 })
});

// ── 2) 默认只显示可投放 ───────────────────────────────────────────────────
api.renderLib();
let html = els.crGrid.innerHTML;
ok('默认视图只含可投放素材（pending/rejected 被过滤）',
  /#11/.test(html) && /#14/.test(html) && !/#12/.test(html) && !/#13/.test(html));
ok('默认视图标注「可投放」', /可投放/.test(html));
ok('计数文案给出"显示 N / 共 M（可投放 X · 闲置 Y）"',
  /显示 <b>2<\/b> \/ 共 4 支（可投放 2 支 · 闲置未用 3 支）/.test(els.crCount.innerHTML));

// ── 3) 切换状态 / 搜索 / 排序 ────────────────────────────────────────────
els.crStatus.value = '';
api.renderLib();
html = els.crGrid.innerHTML;
ok('状态切「全部」→ 4 支都在', /#11/.test(html) && /#12/.test(html) && /#13/.test(html) && /#14/.test(html));
ok('未过审素材在卡上如实标注（待审核 / 已驳回）', /待审核/.test(html) && /已驳回/.test(html));

els.crSearch.value = 'rewarded';
api.renderLib();
ok('搜索按标题命中（rewarded）', /#13/.test(els.crGrid.innerHTML) && !/#11/.test(els.crGrid.innerHTML));
els.crSearch.value = '';
els.crSearch.value = '#14';
api.renderLib();
ok('搜索支持 #ID', /#14/.test(els.crGrid.innerHTML) && !/#11/.test(els.crGrid.innerHTML));
els.crSearch.value = '';

els.crSort.value = 'imp';
els.crStatus.value = '';
api.renderLib();
html = els.crGrid.innerHTML;
ok('按曝光排序 → 曝光最多的排最前', html.indexOf('#11') < html.indexOf('#12'));

els.crSort.value = 'ctr';
api.renderLib();
html = els.crGrid.innerHTML;
ok('按 CTR 排序 → 3%（11）排在 0.4%（12）之前', html.indexOf('#11') < html.indexOf('#12'));

// ── 4) 卡片内容：性能行 / 未投放如实说明 ─────────────────────────────────
els.crSort.value = 'new';
api.renderLib();
html = els.crGrid.innerHTML;
ok('卡片带性能行（曝光 / 点击 / CTR / 转化）', /曝光 3000 · 点击 90 · CTR 3\.00% · 转化 5/.test(html));
ok('未投放素材如实写"尚未投放（暂无数据）"，不编数字', /尚未投放（暂无数据）/.test(html));

// ── 5) 挑选模式：选用 → 存起来 → 带回建计划 ─────────────────────────────
ok('非挑选模式不显示「选用」按钮', !/选用/.test(els.crGrid.innerHTML));
location.search = '?pick=1';
api.renderLib();
html = els.crGrid.innerHTML;
ok('挑选模式（?pick=1）每张卡都有「＋ 选用」', (html.match(/＋ 选用/g) || []).length === 4);
api.togglePick(11);
ok('选用后写入 localStorage', JSON.parse(store['applink_pick_creatives'] || '[]').indexOf(11) >= 0);
ok('选用后卡片变为"✓ 已选用"且高亮', /✓ 已选用/.test(els.crGrid.innerHTML) && /cr-card on/.test(els.crGrid.innerHTML));
api.renderPickBar();
ok('挑选条显示已选清单', /已选 1 支：#11/.test(els.pickCnt.textContent));
ok('挑选模式下顶部提示条可见', els.pickBar.style.display === 'flex');
api.clearPick();
ok('清空后 localStorage 一并清除', !store['applink_pick_creatives']);

// ── 6) 管理视图：使用情况筛选 + 批量选用 ──────────────────────────────────
location.search = '';
els.crStatus.value = '';
els.crUse.value = 'unused';
api.renderLib();
html = els.crGrid.innerHTML;
ok('「未使用（闲置）」筛选：只出还没归属任何计划的素材（14 已归属 901，应被排除）',
  /#11/.test(html) && /#13/.test(html) && !/#14/.test(html) && /未使用（闲置）/.test(html));
els.crUse.value = 'used';
api.renderLib();
html = els.crGrid.innerHTML;
ok('「已用于计划」筛选：只出已归属计划的素材，并标明用于哪条计划',
  /#14/.test(html) && /用于计划 #901/.test(html) && !/#11/.test(html));
els.crUse.value = '';
api.renderLib();
ok('计数给出可投放与闲置数量', /可投放 2 支 · 闲置未用 3 支/.test(els.crCount.innerHTML));

location.search = '?pick=1';
api.renderLib();
els.crStatus.value = 'approved';
api.renderLib();
api.pickAllFiltered ? api.pickAllFiltered() : null;
ok('批量选用：一次把当前筛选结果全选', api.PICK && api.PICK.size >= 2);
api.clearPick();

console.log('\n结果: ' + pass + ' PASS / ' + fail + ' FAIL');
process.exit(fail ? 1 : 0);
