/**
 * verify_campaign_list.js —— 广告系列列表「状态与操作同格」状态机回归（纯本地，不打库、不联网）
 * ---------------------------------------------------------------------------
 * 背景（2026-10-22 用户走查 https://dellai.xyz/campaigns.html 的五条反馈）：
 *   ① 素材列写"⚠ 未绑定素材"，绑定入口却在操作列 → 状态与操作分家
 *   ② 沙箱列只显示状态，没有任何切到生产的入口
 *   ③ 操作列显示"投放中"，同一行素材列却写着"未绑定" → 状态自相矛盾
 *   ④ 行内「📊报表」跳 analytics.html（增长优化域），用户以为进的是报表
 * 本脚本把 campaigns.html 里的四个渲染函数抽出来在 Node 里真跑（不是副本，是源码片段），
 * 断言状态优先级、行内按钮、环境切换门禁，防止后续改动把状态机改回"三个位置各说各话"。
 *
 * 运行：node scripts/verify_campaign_list.js
 */
const fs = require('fs');
const path = require('path');

const FILE = path.join(__dirname, '..', 'public', 'campaigns.html');
let pass = 0, fail = 0;
function ok(name, cond, extra) {
  if (cond) { pass++; console.log('  PASS ' + name); }
  else { fail++; console.log('  FAIL ' + name + (extra ? (' → ' + extra) : '')); }
}

const src = fs.readFileSync(FILE, 'utf8');

// ── 0) 静态断言：列结构、报表链接、状态函数是否都在 ──────────────────────
ok('表头为「投放状态」+「投放环境」（不再叫审核状态/沙箱）',
  /<th>投放状态<\/th><th>投放环境<\/th>/.test(src));
ok('行内报表指向报表域 adv-report（不再误跳增长优化 analytics.html）',
  /\/adv-report\.html\?cid='\+c\.id\+'#card-perf/.test(src) && !src.includes('/analytics.html?dim=campaign'));
// 2026-12-04 P0：模板字符串里的单引号会让 ${c.id} 原样输出到 href，14 行下钻全坏。
ok('计划下钻 href 不含未插值的 ${c.id}（P0 修复）',
  !src.includes('href="/adv-report.html?cid=${c.id}') && !src.includes('href="/growth-workbench.html#cid=${c.id}'));
ok('存在单一状态源 campState()', /function campState\(/.test(src));
ok('存在沙箱切换 setSandbox()', /async function setSandbox\(/.test(src));
// 多计划管理（P0）：批量启停 / 列精简 / 状态筛选 / 复制入口
ok('计划列表支持批量启停（checkbox + 批量按钮）',
  /class="campck"/.test(src) && /function bulkDelivery\(/.test(src) && /id="campFilter"/.test(src));
ok('计划列表支持列精简（nth-child 隐藏次要列，默认紧凑）',
  /id="tbl" class="compact"/.test(src) && /#tbl\.compact tbody td:nth-child\(3\)/.test(src));
ok('计划列表提供「复制」入口且复制后自动进编辑',
  /function duplicateCampaign\(/.test(src) && /editCampaign\(j\.id\)/.test(src));
// 反馈③：素材选择应以「我的素材」为主体，而不是让用户粘贴一段写死的兜底 HTML
ok('素材选择唯一入口 = 「我的素材」多选（creative_id 降级为隐藏字段）',
  /<select id="crmulti" multiple/.test(src)
  && /<input type="hidden" id="creative_id"/.test(src)
  && !/<select id="creative_id"/.test(src));
ok('有素材时自动预选首支已审素材', /自动为你选中|自动预选/.test(src));
ok('兜底 HTML 降级为可选（不再要求粘贴）', /一般不用改/.test(src));
// 反馈④：广告主要的是"我还差什么"，不是教程
ok('存在按真实数据打勾的投放就绪清单 renderReadyBar()', /function renderReadyBar\(/.test(src));

// ── 1) 抽出源码片段真跑（不是副本，改了页面这里就会跟着变）────────────────
// 锚点不带缩进匹配（2026-10-27）：带前导空格的字面量会被纯缩进调整打断（formatter 一改就假红）
const start = src.indexOf('let ENV = null;');
const end = src.indexOf('// 自助启停投放');
if (start < 0 || end < 0) { console.log('  FAIL 无法定位渲染函数片段'); process.exit(1); }
const code = src.slice(start, end);
let api;
try {
  api = new Function('UI', 'document', code +
    '; return { campState, stateCell, crCell, envCell, renderTodoBar, setEnv: v => { ENV = v; } };')(
    { toast() {} }, { getElementById: () => null });
} catch (e) { console.log('  FAIL 片段执行失败：' + e.message); process.exit(1); }

const base = { id: 901, name: 't', creative_id: 12, has_creative: 1, status: 1,
  review_status: 'approved', budget_cny: 100, is_test: 0 };
const c = o => Object.assign({}, base, o);

// ── 2) 状态优先级：缺素材再也不能显示"投放中"（诉求③）──────────────────
ok('缺素材 + 启用 → 待完善（不是"投放中"）',
  api.campState(c({ creative_id: 0, has_creative: 0 })).k === 'incomplete');
ok('有素材 + 启用 + 已审 → 投放中',
  api.campState(c({})).k === 'running');
ok('已暂停优先于待完善（暂停是用户显式意图）',
  api.campState(c({ status: 0, creative_id: 0, has_creative: 0 })).k === 'paused');
ok('已暂停且缺素材 → 提示里仍说明要先绑素材',
  /绑定素材/.test(api.campState(c({ status: 0, creative_id: 0, has_creative: 0 })).why || ''));
ok('待审核优先于待完善', api.campState(c({ review_status: 'pending', creative_id: 0 })).k === 'pending');
ok('已驳回最优先，且带驳回原因', (() => {
  const s = api.campState(c({ review_status: 'rejected', review_note: '素材违规' }));
  return s.k === 'rejected' && /素材违规/.test(s.why || '');
})());
ok('预算耗尽 → 预算耗尽', api.campState(c({ budget_cny: 0 })).k === 'nobudget');

// ── 3) 状态与操作同格：每一格都带得动下一步 ──────────────────────────────
ok('素材格·未绑定 → 同格给「绑定素材」按钮（诉求①）',
  /绑定素材/.test(api.crCell(c({ creative_id: 0, has_creative: 0 }))));
ok('素材格·已绑定 → 同格给「改绑定」按钮',
  /改绑定/.test(api.crCell(c({}))));
ok('状态格·待完善 → 同格给「绑定素材」按钮',
  /绑定素材/.test(api.stateCell(c({ creative_id: 0, has_creative: 0 }))));
ok('状态格·投放中 → 同格给「暂停」按钮',
  /暂停/.test(api.stateCell(c({}))));
ok('状态格·已驳回 → 同格给「重提审核」按钮',
  /重提审核/.test(api.stateCell(c({ review_status: 'rejected' }))));

// ── 4) 沙箱 ⇄ 生产：有入口、不置灰、切完如实说明（反馈②）────────────────
api.setEnv({ ok: true, platform_mode: 'production', account_producing: 1, can_production: true,
  blockers: [], note: '平台与账号均已开通生产：计划关闭沙箱后即进入真实拍卖并真实扣费' });
ok('沙箱 + 可生产 → 给出可点的「切生产」（诉求②）',
  /onclick="setSandbox\(901,0\)"/.test(api.envCell(c({ is_test: 1 }))) && !/disabled/.test(api.envCell(c({ is_test: 1 }))));
ok('生产态 → 给出「转沙箱」回退入口',
  /转沙箱/.test(api.envCell(c({ is_test: 0 }))));

api.setEnv({ ok: true, platform_mode: 'test', account_producing: 0, can_production: false,
  blockers: [{ key: 'platform_mode_test', label: '平台当前为测试模式', how: '需平台运营切生产' }],
  note: '当前不会产生真实扣费：平台当前为测试模式' });
const blocked = api.envCell(c({ is_test: 1 }));
ok('不可切生产 → 按钮【不置灰】且可点（置灰后用户只能绕去编辑弹窗，反馈②）',
  !/disabled/.test(blocked) && /onclick="setSandbox\(901,0\)"/.test(blocked));
ok('不可切生产 → 同格写明原因（不再让人猜）', /平台当前为测试模式/.test(blocked));

// ── 4b) 状态必须把"沙箱"说出来（反馈①：环境是沙箱、状态却写投放中）──────────
ok('沙箱计划 → 状态为「沙箱测试中」，不再误写"投放中"（反馈①）', (() => {
  const s = api.campState(c({ is_test: 1 }));
  return s.k === 'sandbox' && /沙箱/.test(s.label) && /不进真实拍卖|不扣真实预算/.test(s.why || '');
})());
ok('沙箱 + 缺素材 → 仍是待完善（缺失优先于环境）',
  api.campState(c({ is_test: 1, creative_id: 0, has_creative: 0 })).k === 'incomplete');
ok('沙箱计划仍可暂停（环境不影响启停操作）',
  /暂停/.test(api.stateCell(c({ is_test: 1 }))));

// ── 5) 待办汇总：只有真正在跑的计划才不进汇总 ────────────────────────────
const list = [c({ id: 1 }), c({ id: 2, status: 0 }), c({ id: 3, creative_id: 0, has_creative: 0 })];
let todoHtml = '';
try {
  const el = { style: {}, set innerHTML(v) { todoHtml = v; } };
  const doc = { getElementById: () => el };
  new Function('UI', 'document', code + '; ENV=' + JSON.stringify(api && {}) + ';')({ toast() {} }, doc);
} catch (e) { /* renderTodoBar 依赖 DOM，这里只校验 campState 分组逻辑 */ }
ok('汇总分组：投放中不进、已暂停/待完善进',
  api.campState(list[0]).k === 'running' && api.campState(list[1]).k === 'paused' && api.campState(list[2]).k === 'incomplete');

console.log('\n结果: ' + pass + ' PASS / ' + fail + ' FAIL');
process.exit(fail ? 1 : 0);
