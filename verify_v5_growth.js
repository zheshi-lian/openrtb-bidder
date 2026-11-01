/**
 * verify_v5_growth.js —— 需求 v5「五链路」回归（静态 + 单测 [+ 可选活体]）
 * ---------------------------------------------------------------
 * 覆盖（2026-10-20 需求开发）：
 *   ① 冷启动 / MMP 接入向导   → mmp_hub.js   + routes_mmp.js
 *   ② 轻量 SDK 采集           → routes_sdk_collect.js
 *   ③ 创意自动迭代闭环         → creative_loop.js + routes_creative_loop.js
 *   ④ 一键导入 Campaign (CSV) → campaign_import.js + routes_campaign_import.js
 *   ⑤ AI 增长工作台（留资）    → growth_lead.js + routes_growth_lead.js
 *
 * 为什么是这个结构：这五条链路里大部分是"纯函数 + 一行挂载"，语法错误
 * node --check 能查到，但"路由没挂 / 导出缺失 / 解析器边界行为错了"查不到 ——
 * 本脚本把 解析器/统计/URL 模板/学习策略 全部用真实断言跑一遍（不依赖服务与 DB）。
 *
 * 用法：
 *   node verify_v5_growth.js            # 静态 + 单测（默认，零依赖）
 *   node verify_v5_growth.js --live     # 追加活体端点检查（默认 http://127.0.0.1:8080）
 *   BASE=http://127.0.0.1:8199 node verify_v5_growth.js --live
 *   设置 BASE 环境变量也会自动触发 --live（演示控制台子进程不设置 → 只跑静态+单测）。
 *
 * 活体检查纪律：非 404 即视为路由已注册（401/403/400 说明路由存在，只是鉴权/参数不对）；
 * 服务未监听时整段 SKIP（不算失败）——保证本脚本能在任何环境下独立运行。
 */
const fs = require('fs');
const path = require('path');

const BASE = String(process.env.BASE || '').trim();
const LIVE = process.argv.includes('--live') || !!BASE;
const LIVE_BASE = BASE || 'http://127.0.0.1:8080';
let TOKEN = '';
try {
  const sec = JSON.parse(fs.readFileSync(path.join(__dirname, '.rtb_secret'), 'utf8'));
  TOKEN = sec.ADMIN_TOKEN || '';
} catch (e) { /* 无 token 时活体检查按 401 判定 */ }

let pass = 0, fail = 0, skip = 0;
const fails = [];
function ok(name, cond, extra) {
  if (cond) { pass++; console.log('  PASS  ' + name); }
  else { fail++; fails.push(name + (extra ? ' → ' + extra : '')); console.log('  FAIL  ' + name + (extra ? '  [' + extra + ']' : '')); }
}
function eq(name, actual, expected) { ok(name, actual === expected, 'got ' + JSON.stringify(actual) + ' want ' + JSON.stringify(expected)); }
function near(name, actual, expected, tol) { ok(name, Math.abs(actual - expected) <= tol, 'got ' + actual + ' want ≈' + expected); }

async function call(method, p, body) {
  const opt = { method, headers: { 'Content-Type': 'application/json' } };
  if (TOKEN) opt.headers['Authorization'] = 'Bearer ' + TOKEN;
  if (body !== undefined) opt.body = JSON.stringify(body);
  const r = await fetch(LIVE_BASE + p, opt);
  const ct = String(r.headers.get('content-type') || '');
  let j = null, text = '';
  if (ct.indexOf('json') >= 0) { try { j = await r.json(); } catch (e) {} }
  else { try { text = await r.text(); } catch (e) {} }
  return { status: r.status, json: j, text, ct };
}
function live(name, res, extra) {
  const okFlag = res.status !== 404 && res.status !== -1;
  if (okFlag && extra) { const e = extra(res); if (!e) { fail++; fails.push(name + ' → 返回体不符合预期'); console.log('  FAIL  ' + name + '  [' + res.status + ']'); return; } }
  if (okFlag) { pass++; console.log('  PASS  ' + name + '  [' + res.status + ']'); }
  else { fail++; fails.push(name + ' → ' + res.status); console.log('  FAIL  ' + name + '  [' + res.status + ']'); }
}

(async () => {
  console.log('=== v5 五链路回归（CSV 导入 / 增长留资 / MMP 向导 / 创意自动迭代 / SDK 采集）===');
  console.log('    模式：静态 + 单测' + (LIVE ? ' + 活体（' + LIVE_BASE + '）' : '（加 --live 跑活体端点）'));

  // ══════════ 一、静态：文件与导出 ══════════
  console.log('\n[1] 静态检查：模块文件与导出');
  const MODULES = {
    'growth_lead.js': ['estimateUplift', 'recordGrowthLead', 'leadsList', 'leadStats', 'updateLeadStatus', 'toCsv', 'validContact'],
    'routes_growth_lead.js': [],
    'mmp_hub.js': ['PROVIDERS', 'providerList', 'provision', 'tokenLookup', 'health', 'postbackLog', 'buildPostbackUrl', 'buildSelfTestUrl', 'newToken'],
    'routes_mmp.js': [],
    'routes_sdk_collect.js': [],
    'creative_loop.js': ['wilsonBounds', 'wilsonLower', 'TONE_PALETTES', 'toneVariantContent', 'toneApplicable', 'pickTonePalette', 'runCycle', 'getCfg', 'setCfg', 'startScheduler'],
    'routes_creative_loop.js': [],
    'campaign_import.js': ['parseCsv', 'mapHeaders', 'mapRows', 'parseAndMap', 'templateCsv', 'parseMoney', 'parseCountries', 'MAX_ROWS', 'PLATFORMS'],
    'routes_campaign_import.js': [],
  };
  const loaded = {};
  for (const f of Object.keys(MODULES)) {
    const full = path.join(__dirname, f);
    if (!fs.existsSync(full)) { ok(f + ' 存在', false, '文件缺失'); continue; }
    try {
      loaded[f] = require(full);
      const missing = MODULES[f].filter(k => loaded[f][k] === undefined);
      ok(f + ' 存在且导出完整（' + MODULES[f].length + ' 项）', missing.length === 0, missing.join(','));
    } catch (e) { ok(f + ' 可加载', false, e.message); }
  }
  // 路由模块必须是函数（register 形态）
  for (const f of ['routes_growth_lead.js', 'routes_mmp.js', 'routes_sdk_collect.js', 'routes_creative_loop.js', 'routes_campaign_import.js']) {
    ok(f + ' 导出 register 函数', typeof loaded[f] === 'function');
  }
  eq('campaign_import.MAX_ROWS = 100', loaded['campaign_import.js'] && loaded['campaign_import.js'].MAX_ROWS, 100);
  const cis = loaded['campaign_import.js'], gl = loaded['growth_lead.js'], hub = loaded['mmp_hub.js'], cl = loaded['creative_loop.js'];

  // ══════════ 二、静态：server.js 挂载 / 前端接线 ══════════
  console.log('\n[2] 静态检查：server.js 挂载与前端接线');
  const serverSrc = fs.readFileSync(path.join(__dirname, 'server.js'), 'utf8');
  for (const needle of ["require('./routes_growth_lead')", "require('./routes_mmp')", "require('./routes_sdk_collect')", "require('./routes_campaign_import')", "require('./routes_creative_loop')"]) {
    ok('server.js 挂载 ' + needle, serverSrc.indexOf(needle) >= 0);
  }
  // 批H 外置后回传端点本体在 routes_auction.js（server.js 已零路由，只查挂载）
  const auctionSrc = fs.readFileSync(path.join(__dirname, 'routes_auction.js'), 'utf8');
  ok("routes_auction.js 回传端点支持 router_token（cfgByToken）", auctionSrc.indexOf('cfgByToken') >= 0);
  ok("routes_auction.js 回传端点记录 BAD_ROUTER_TOKEN 诊断日志", auctionSrc.indexOf('BAD_ROUTER_TOKEN') >= 0);
  // 演示控制台脚本白名单已被重构外置到 routes_demo.js（2026-10-27 实测：只在 server.js 找会误判丢失）
  const demoRouteSrc = (function () {
    try { return fs.readFileSync(path.join(__dirname, 'routes_demo.js'), 'utf8'); } catch (e) { return ''; }
  })();
  ok('server.js/routes_demo.js 演示控制台已登记 v5growth', (serverSrc + demoRouteSrc).indexOf('v5growth') >= 0);
  ok("security.js OPEN_CORS 放行 /api/sdk/", fs.readFileSync(path.join(__dirname, 'security.js'), 'utf8').indexOf("'/api/sdk/'") >= 0);
  ok('app-report.html 调 /api/public/growth/lead', fs.readFileSync(path.join(__dirname, 'public', 'app-report.html'), 'utf8').indexOf('/api/public/growth/lead') >= 0);
  const advAcc = fs.readFileSync(path.join(__dirname, 'public', 'adv-account.html'), 'utf8');
  ok('adv-account.html 有 MMP 接入向导（provision）', advAcc.indexOf('/api/mmp/provision') >= 0);
  ok('adv-account.html 有 MMP 自检（self-test）', advAcc.indexOf('/api/mmp/self-test') >= 0);
  ok('adv-media.html 有创意闭环面板（loop/status）', fs.readFileSync(path.join(__dirname, 'public', 'adv-media.html'), 'utf8').indexOf('/api/creative-auto/loop/') >= 0);
  // ⑥ 案例（Case Study）：这份数据的说服力来自"能自己算一遍"，所以必须挂在线上且不腐化。
  // 静态三条：引擎存在 / server 挂载 / 首页接线——任一条掉了，官网就会退回"没有案例"的状态。
  ok('case_study.js 存在且导出 caseFacts/buildCases/overview',
    fs.existsSync(path.join(__dirname, 'case_study.js'))
    && ['caseFacts', 'buildCases', 'overview'].every(k => typeof require('./case_study')[k] === 'function'));
  ok('scripts/case_study_data.js 存在（可离线复算同一份口径）', fs.existsSync(path.join(__dirname, 'scripts', 'case_study_data.js')));
  // 同上：路由挂载点也可能被重构外置，server.js 与 routes_demo.js 一并查找
  ok('server.js/routes_demo.js 挂载 routes_case_study',
    serverSrc.indexOf("require('./routes_case_study')") >= 0
    || demoRouteSrc.indexOf("require('./routes_case_study')") >= 0);
  const homeHtml = fs.existsSync(path.join(__dirname, 'public', 'home.html')) ? fs.readFileSync(path.join(__dirname, 'public', 'home.html'), 'utf8') : '';
  ok('home.html 有案例区块 #cases', homeHtml.indexOf('id="cases"') >= 0);
  ok('home.html 拉 /api/public/case-study', homeHtml.indexOf('/api/public/case-study') >= 0);
  // 口径纪律本身就是资产：notes 不能被人"顺手精简"，否则对外陈述会变味。
  // 2026-11-01：caliber 改为 caliberFor(mode) —— 生产模式不再自报「演示环境」（否则与
  // /api/env 自相矛盾），但「没有支付网关」这条资金事实在任何模式下都必须保留。
  // 因此这里断言的是"两种模式都保留资金口径 + 演示模式仍自报演示环境"。
  const csMod = require('./case_study');
  const _calTest = (typeof csMod.caliberFor === 'function') ? csMod.caliberFor('test') : csMod.caliber;
  const _calProd = (typeof csMod.caliberFor === 'function') ? csMod.caliberFor('production') : null;
  ok('口径说明 ≥3 条且含"没有支付网关"（演示/生产两种模式都保留）',
    !!_calTest && (_calTest.notes || []).length >= 3
    && JSON.stringify(_calTest.notes).indexOf('没有支付网关') >= 0
    && (!_calProd || JSON.stringify(_calProd.notes).indexOf('没有支付网关') >= 0));
  ok('口径标签随平台模式切换（生产模式不自报"演示环境"）',
    !!_calProd && String(_calTest.label).indexOf('演示环境') >= 0
    && String(_calProd.label).indexOf('演示环境') < 0
    && String(_calProd.label).indexOf('生产环境') >= 0);
  const campHtml = fs.existsSync(path.join(__dirname, 'public', 'campaigns.html')) ? fs.readFileSync(path.join(__dirname, 'public', 'campaigns.html'), 'utf8') : '';
  ok('campaigns.html 有 CSV 导入（import/preview）', campHtml.indexOf('/api/campaigns/import/preview') >= 0);
  const androidDir = path.join(__dirname, 'sdk', 'android', 'src', 'main', 'java', 'com', 'zhuque', 'adsdk');
  ok('Android SDK Fingerprint.kt 存在', fs.existsSync(path.join(androidDir, 'Fingerprint.kt')));
  ok('Android SDK EventTracker.kt 存在', fs.existsSync(path.join(androidDir, 'EventTracker.kt')));
  ok('iOS SDK AppLinkAnalytics.swift 存在', fs.existsSync(path.join(__dirname, 'sdk', 'ios', 'AppLinkAnalytics.swift')));
  ok('Web SDK pub_sdk.js 支持 track（/api/sdk/collect）', fs.readFileSync(path.join(__dirname, 'public', 'pub_sdk.js'), 'utf8').indexOf('/api/sdk/collect') >= 0);
  // 纯语法校验（不执行）：本次修复过一个 `iPhone/iPad` 错误正则——grep 能过、浏览器整包 SyntaxError。
  let sdkParseErr = '';
  try { new Function(fs.readFileSync(path.join(__dirname, 'public', 'pub_sdk.js'), 'utf8')); } catch (e) { sdkParseErr = e.message; }
  ok('Web SDK pub_sdk.js 语法可解析', !sdkParseErr, sdkParseErr);
  // campaigns.html 的内联脚本体量大（CSV 导入面板），同样做解析校验，防止一次编辑把整页 JS 打断。
  let campParseErr = '';
  try {
    for (const b of campHtml.matchAll(/<script>([\s\S]*?)<\/script>/g)) if (b[1].trim()) new Function(b[1]);
  } catch (e) { campParseErr = e.message; }
  ok('campaigns.html 内联脚本语法可解析', !campParseErr, campParseErr);

  // ══════════ 三、单测：CSV 解析（RFC4180 边界）══════════
  console.log('\n[3] 单测：CSV 解析 / 金额 / 国家 / 日期');
  try {
    const r1 = cis.parseCsv('\ufeffCampaign Name,Budget\r\n"a, b",¥1,234\r\n"say ""hi""",5');
    eq('BOM 去除 + 表头', r1.headers[0], 'Campaign Name');
    eq('引号内逗号', r1.rows[0][0], 'a, b');
    eq('引号转义 ""', r1.rows[1][0], 'say "hi"');
    eq('CRLF 行数', r1.rows.length, 2);
    const r2 = cis.parseCsv('A,B\n"line1\nline2",x');
    eq('引号内换行', r2.rows[0][0], 'line1\nline2');
    eq('分隔符识别 ;', cis.parseCsv('A;B;C\n1;2;3').delimiter, ';');
    eq('分隔符识别 TAB', cis.parseCsv('A\tB\n1\t2').delimiter, '\\t');
    eq('分隔符识别 |', cis.parseCsv('A|B\n1|2').delimiter, '|');
    let threw = '';
    try { cis.parseCsv(''); } catch (e) { threw = e.message; }
    ok('空 CSV 抛错', threw.length > 0);
    threw = '';
    try { cis.parseCsv('A,B'); } catch (e) { threw = e.message; }
    ok('只有表头抛错', threw.indexOf('1 行数据') >= 0);
  } catch (e) { ok('CSV 解析段', false, e.message); }
  eq('parseMoney ¥1,234.5', cis.parseMoney('¥1,234.5'), 1234.5);
  eq('parseMoney $99', cis.parseMoney('$99'), 99);
  eq('parseMoney 全角１２３', cis.parseMoney('１２３'), 123);
  eq('parseMoney 空 → null', cis.parseMoney(''), null);
  eq('parseMoney abc → null', cis.parseMoney('abc'), null);
  eq('parseMoney 0 → 0（合法）', cis.parseMoney('0'), 0);
  eq('parseCountries 混合分隔', JSON.stringify(cis.parseCountries('US, JP/cn|de fr')), JSON.stringify(['US', 'JP', 'CN', 'DE', 'FR']));
  eq('parseCountries 排除 XX 与 3 字码', JSON.stringify(cis.parseCountries('XX,CHN,US')), JSON.stringify(['US']));

  // ══════════ 四、单测：表头映射（模板 + 各家平台方言）══════════
  console.log('\n[4] 单测：表头映射（模板 / AppLovin / Meta / Google）');
  try {
    const tpl = cis.parseAndMap(cis.templateCsv(), 'generic');
    eq('模板：未识别列 = 0', tpl.unmapped_headers.length, 0);
    eq('模板：2 行全部有效', tpl.valid_count, 2);
    eq('模板：第 1 行日预算', tpl.rows[0].campaign.daily_cap_cny, 300);
    eq('模板：第 1 行 CPM', tpl.rows[0].campaign.target_cpm_cny, 6.5);
    eq('模板：第 1 行国家', tpl.rows[0].campaign.country, 'US,JP');
    eq('模板：第 1 行目标 OCPI→CPI 策略', tpl.rows[0].campaign.bid_strategy, 'OCPI');
    const applovin = cis.mapHeaders(['Campaign', 'Daily Budget', 'CPM Bid', 'Country', 'Click URL'], 'applovin');
    const alBy = applovin.byIndex;
    eq('AppLovin：Campaign → name', alBy[0], 'name');
    eq('AppLovin：Daily Budget → daily_cap_cny（不被总预算抢走）', alBy[1], 'daily_cap_cny');
    eq('AppLovin：CPM Bid → bid_cny', alBy[2], 'bid_cny');
    eq('AppLovin：Click URL → landing_url', alBy[4], 'landing_url');
    const genHead = cis.mapHeaders(['Campaign Name', 'Daily Budget', 'Bid (CPM)', 'Country'], 'generic');
    eq('通用：Daily Budget → daily_cap_cny', genHead.byIndex[1], 'daily_cap_cny');
    eq('通用：Bid (CPM) → bid_cny', genHead.byIndex[2], 'bid_cny');
    const meta = cis.mapHeaders(['Campaign Name', 'Campaign Budget', 'Website URL', 'Objective', 'Countries'], 'meta');
    eq('Meta：Campaign Budget → budget_cny', meta.byIndex[1], 'budget_cny');
    eq('Meta：Website URL → landing_url', meta.byIndex[2], 'landing_url');
    eq('Meta：Objective → goal_type', meta.byIndex[3], 'goal_type');
    const google = cis.mapHeaders(['Campaign', 'Budget', 'Max. CPC', 'Locations', 'Final URL'], 'google');
    eq('Google：Budget → daily_cap_cny（平台别名词表优先）', google.byIndex[1], 'daily_cap_cny');
    eq('Google：Max. CPC → bid_cny', google.byIndex[2], 'bid_cny');
    eq('Google：Locations → country', google.byIndex[3], 'country');
    eq('Google：Final URL → landing_url', google.byIndex[4], 'landing_url');
    const zh = cis.mapHeaders(['计划名称', '日预算', '出价', '投放地区', '落地页链接', '创意标题'], 'generic');
    eq('中文表头：计划名称 → name', zh.byIndex[0], 'name');
    eq('中文表头：日预算 → daily_cap_cny', zh.byIndex[1], 'daily_cap_cny');
    eq('中文表头：落地页链接 → landing_url', zh.byIndex[4], 'landing_url');
  } catch (e) { ok('表头映射段', false, e.message); }

  // ══════════ 五、单测：行校验（金额/URL/日期/上限）══════════
  console.log('\n[5] 单测：CSV 逐行校验与上限');
  try {
    const H = 'Campaign Name,Daily Budget,Bid,Country,Landing Page URL,Start Date,End Date';
    const bad = cis.parseAndMap('Campaign Name,Daily Budget,Bid,Country,Landing Page URL,Start Date,End Date\n'
      + '零预算计划,0,5,US,https://a.com,,\n'
      + '天价出价,100,50000,US,https://a.com,,\n'
      + '坏的落地页,100,5,US,foo.com,,\n'
      + '日期倒挂,100,5,US,https://a.com,2026-11-01,2026-10-01\n'
      + '国家乱填,100,5,美国,https://a.com,,\n'
      + '正常计划,100,5,US,https://a.com,,\n');
    const b = bad.rows;
    ok('预算 0 → 行错误', !b[0].ok && /预算/.test(b[0].errors.join('')));
    ok('出价 >10000 → 行错误', !b[1].ok && /出价/.test(b[1].errors.join('')));
    ok('非 http 落地页 → 行错误', !b[2].ok && /落地页/.test(b[2].errors.join('')));
    ok('结束早于开始 → 行错误', !b[3].ok && /结束日期/.test(b[3].errors.join('')));
    ok('国家无法解析 → 警告而放行', b[4].ok && b[4].warnings.length > 0);
    ok('正常行通过', b[5].ok && b[5].errors.length === 0);
    eq('错误行计数', bad.error_count, 4);
    eq('有效行计数', bad.valid_count, 2);
    const many = ['Campaign Name,Budget'].concat(Array.from({ length: 105 }, (_, i) => 'P' + i + ',100')).join('\n');
    const lim = cis.parseAndMap(many, 'generic');
    eq('超过 100 行：只处理 100', lim.rows.length, 100);
    eq('超过 100 行：skipped=5', lim.skipped, 5);
  } catch (e) { ok('行校验段', false, e.message); }

  // ══════════ 六、单测：增长留资（⑤）══════════
  console.log('\n[6] 单测：提升区间 / 联系方式 / 线索入库（假池）');
  try {
    const battery = [
      {}, { network_count: 0, rating: 4.8, category: 'finance' }, { network_count: 3, rating: 4.2, category: 'games' },
      { network_count: 40, rating: 3.0, category: 'utilities' }, { network_count: 500, rating: 0, category: '什么鬼品类' },
    ];
    let inv = true, invMsg = '';
    for (const inp of battery) {
      const u = gl.estimateUplift(inp);
      if (!(u.pct_low >= 3 && u.pct_low <= 15 && u.pct_high >= 5 && u.pct_high <= 25 && u.pct_high >= u.pct_low + 2)) { inv = false; invMsg = JSON.stringify(inp) + ' → ' + JSON.stringify(u); break; }
      if (!u.basis.length || u.disclaimer.indexOf('不是收益承诺') < 0) { inv = false; invMsg = 'basis/disclaimer 缺失'; break; }
    }
    ok('区间恒在 [3,15]/[5,25] 且含依据与免责（5 组输入）', inv, invMsg);
    const hiFin = gl.estimateUplift({ network_count: 0, rating: 4.8, category: 'finance' });
    const loUtil = gl.estimateUplift({ network_count: 0, rating: 4.8, category: 'utilities' });
    ok('品类弹性：金融 > 工具', hiFin.pct_high > loUtil.pct_high, hiFin.pct_high + ' vs ' + loUtil.pct_high);
    const hiRate = gl.estimateUplift({ network_count: 2, rating: 4.9, category: 'games' });
    const loRate = gl.estimateUplift({ network_count: 2, rating: 3.0, category: 'games' });
    ok('评分 4.9 > 3.0 的低端区间', hiRate.pct_low > loRate.pct_low, hiRate.pct_low + ' vs ' + loRate.pct_low);
    ok('validContact 邮箱', gl.validContact('a@b.com') === 'a@b.com');
    ok('validContact 手机号（带 + 与空格）', !!gl.validContact('+86 138 0000 0000'));
    ok('validContact 微信号', !!gl.validContact('growth_lead01'));
    ok('validContact 拒绝过短', gl.validContact('ab') === '');
  ok('validContact 拒绝带非法字符', gl.validContact('hello!') === '');
    ok('validContact 拒绝空', gl.validContact('') === '');
    // 假池：入库路径（新线索 → insertId 77）
    const fakeNew = { query: async (sql) => {
      if (/SELECT id FROM growth_leads/.test(sql)) return [[null], []];
      if (/INSERT INTO growth_leads/.test(sql)) return [{ insertId: 77 }, []];
      return [[], []];
    } };
    const rNew = await gl.recordGrowthLead(fakeNew, { contact: 'v5@example.com', bundle: 'com.x', uplift_low: 5, uplift_high: 12 });
    ok('recordGrowthLead 新线索 → id 77', rNew.ok && rNew.id === 77 && !rNew.updated, JSON.stringify(rNew));
    // 假池：7 天内同联系 → 更新路径
    const fakeDup = { query: async (sql) => {
      if (/SELECT id FROM growth_leads/.test(sql)) return [[{ id: 42 }], []];
      return [[], []];
    } };
    const rDup = await gl.recordGrowthLead(fakeDup, { contact: 'v5@example.com', bundle: 'com.x', uplift_low: 6, uplift_high: 14 });
    ok('recordGrowthLead 去重 → 更新 42', rDup.ok && rDup.id === 42 && rDup.updated === true, JSON.stringify(rDup));
    const rBad = await gl.recordGrowthLead(fakeNew, { contact: 'nope' });
    ok('recordGrowthLead 拒绝无效联系方式', !rBad.ok);
    const st = await gl.updateLeadStatus({ query: async () => [[], []] }, 1, '不存在的状态');
    ok('updateLeadStatus 拒绝非法状态', !st.ok);
    const holder = {};
    const st2 = await gl.updateLeadStatus({ query: async (sql) => { holder.sql = sql; return [[], []]; } }, 1, 'contacted');
    ok('updateLeadStatus contacted 写 contacted_at', st2.ok && /contacted_at/.test(holder.sql || ''));
    const csv = gl.toCsv([{ id: 1, contact: 'a,b@x.com', bundle: '', app_name: '', domain: '', source: 's', uplift_low: 3, uplift_high: 6, network_count: 0, rating: 0, category: '', status: 'new', note: '', ip: '', created_at: '' }]);
    ok('toCsv 含 BOM 且逗号转义', csv.charCodeAt(0) === 0xFEFF && csv.indexOf('"a,b@x.com"') >= 0);
  } catch (e) { ok('增长留资段', false, e.message); }

  // ══════════ 七、单测：MMP 向导（①）══════════
  console.log('\n[7] 单测：MMP 目录 / URL 模板 / token');
  try {
    const keys = Object.keys(hub.PROVIDERS);
    ok('厂商目录含 6 家 MMP + SKAN', ['appsflyer', 'adjust', 'singular', 'kochava', 'tenjin', 'branch', 'skan'].every(k => keys.includes(k)), keys.join(','));
    let metaOk = true, metaMsg = '';
    for (const k of keys) {
      const p = hub.PROVIDERS[k];
      if (!p.label || !p.steps || p.steps.length < 3) { metaOk = false; metaMsg = k + ': steps<3'; }
      if (k !== 'skan' && (!p.macro_imp || !p.macro_event || !p.macro_revenue)) { metaOk = false; metaMsg = k + ': 宏缺失'; }
    }
    ok('每家都有 label + ≥3 步控制台指引 + 宏', metaOk, metaMsg);
    ok('SKAN 标记为零配置（postback_only）', hub.PROVIDERS.skan.postback_only === true);
    const u1 = hub.buildPostbackUrl('appsflyer', 'rt_test', 'https://x.test');
    eq('AppsFlyer 模板 URL', u1, 'https://x.test/api/track/mmp-postback?provider=appsflyer&rt=rt_test&impid=%5BCLICK_ID%5D&event_name=%5BEVENT_NAME%5D&event_revenue=%5BEVENT_REVENUE%5D');
    const u2 = hub.buildPostbackUrl('adjust', 'rt_test', 'https://x.test');
    ok('Adjust 模板 URL 花括号宏（编码后）', u2.indexOf('impid=%7Bclick_id%7D') >= 0 && u2.indexOf('rt=rt_test') >= 0, u2);
    eq('SKAN 无 postback URL', hub.buildPostbackUrl('skan', 'rt_test', 'https://x.test'), '');
    const st1 = hub.buildSelfTestUrl('adjust', 'rt_test', 'https://x.test');
    ok('自检 URL：test=1 + 真实样例值（无宏残留）', st1.indexOf('test=1') >= 0 && st1.indexOf('event_revenue=9.9') >= 0 && st1.indexOf('%7B') < 0, st1);
    ok('自检 URL：带 rt token 且 provider 正确', st1.indexOf('rt=rt_test') >= 0 && st1.indexOf('provider=adjust') >= 0);
    const t1 = hub.newToken();
    ok('router_token 形态 rt_+32hex', /^rt_[0-9a-f]{32}$/.test(t1), t1);
    ok('两次生成不重复', t1 !== hub.newToken());
  } catch (e) { ok('MMP 段', false, e.message); }

  // ══════════ 八、单测：创意自动迭代闭环（③）══════════
  console.log('\n[8] 单测：Wilson 统计 / 色调变异 / 学习偏置');
  try {
    const w0 = cl.wilsonBounds(0, 0);
    ok('Wilson n=0 → [0,1]', w0.lower === 0 && w0.upper === 1);
    const w = cl.wilsonBounds(50, 100);
    near('Wilson p 值（50/100）', w.p, 0.5, 1e-9);
    ok('Wilson upper ≥ lower', w.upper >= w.lower);
    near('wilsonLower(5,100) ≈ 0.0215', cl.wilsonLower(5, 100), 0.0215, 0.003);
    ok('同样 CTR 更多样本 → 下界更高（50/1000 > 5/100）', cl.wilsonLower(50, 1000) > cl.wilsonLower(5, 100));
    ok('0 点击 → 下界 = 0', cl.wilsonLower(0, 100) === 0);
    eq('调色板 6 套', cl.TONE_PALETTES.length, 6);
    ok('调色板 key 唯一且 filter 非空', new Set(cl.TONE_PALETTES.map(p => p.key)).size === 6 && cl.TONE_PALETTES.every(p => p.filter));
    const warm = cl.TONE_PALETTES[0];
    const htmlSeed = { content: '<div class="ad">buy</div>', media_url: '' };
    const v1 = cl.toneVariantContent(htmlSeed, warm);
    const v2 = cl.toneVariantContent(htmlSeed, warm);
    ok('色调变异确定性（两次输出一致）', v1 === v2 && v1.indexOf(warm.filter) >= 0 && v1.indexOf('<div class="ad">buy</div>') >= 0, v1);
    ok('HTML 素材判定可色调化', cl.toneApplicable(htmlSeed) === true);
    const imgSeed = { content: 'CTA 文案', media_url: 'https://x/a.png?q="1"' };
    const vi = cl.toneVariantContent(imgSeed, warm);
    ok('图片素材 → img 容器 + filter + 转义双引号', vi.indexOf('<img src=') >= 0 && vi.indexOf('&quot;') >= 0 && vi.indexOf(warm.filter) >= 0, vi.slice(0, 120));
    eq('纯文本无图 → 不产出色调变异', cl.toneVariantContent({ content: 'just text', media_url: '' }, warm), '');
    ok('纯文本无图 toneApplicable=false', cl.toneApplicable({ content: 'just text' }) === false);
    const emptyPool = { query: async () => [[]] };
    const pick1 = await cl.pickTonePalette(emptyPool, 1);
    ok('无学习记录 → 默认 warm（探索）', pick1.key === 'warm' && /探索/.test(pick1.reason), JSON.stringify(pick1));
    const statsPool = { query: async () => [[{ palette: 'cool', runs: 3, avg_delta: 0.02, rejected: 0, promoted: 2, last: '2026-01-01 00:00:00' }]] };
    const pick2 = await cl.pickTonePalette(statsPool, 1);
    ok('试过的调色板永远让位未试过的（探索优先）', pick2.key !== 'cool' && /探索/.test(pick2.reason), JSON.stringify(pick2));
    const allNeg = {
      query: async () => [[
        { palette: 'warm', runs: 3, avg_delta: -0.01, rejected: 2, promoted: 0, last: '2026-01-01 00:00:00' },
        { palette: 'cool', runs: 3, avg_delta: -0.01, rejected: 2, promoted: 0, last: '2026-01-02 00:00:00' },
        { palette: 'vivid', runs: 3, avg_delta: -0.01, rejected: 2, promoted: 0, last: '2026-01-03 00:00:00' },
        { palette: 'soft', runs: 3, avg_delta: -0.01, rejected: 2, promoted: 0, last: '2026-01-04 00:00:00' },
        { palette: 'dusk', runs: 3, avg_delta: -0.01, rejected: 2, promoted: 0, last: '2026-01-05 00:00:00' },
        { palette: 'mono', runs: 4, avg_delta: 0.03, rejected: 0, promoted: 3, last: '2026-01-06 00:00:00' },
      ]] };
    const pick3 = await cl.pickTonePalette(allNeg, 1);
    ok('全部试过时：正效果 mono 胜出、负效果降权', pick3.key === 'mono' && /降权|ΔCTR/.test(pick3.reason), JSON.stringify(pick3));
    eq('默认配置为 dry_run（自动化先预演）', cl.DEFAULT_CFG.mode, 'dry_run');
    ok('默认配置有曝光/年龄门槛', cl.DEFAULT_CFG.min_impressions >= 50 && cl.DEFAULT_CFG.min_age_minutes >= 0);
    ok('调度器状态可查（env_disabled 字段）', typeof cl.schedulerState === 'function' && cl.schedulerState().env_disabled !== undefined);
  } catch (e) { ok('创意闭环段', false, e.message); }

  // ══════════ 九、活体端点检查（可选）══════════
  if (LIVE) {
    console.log('\n[9] 活体端点检查  BASE=' + LIVE_BASE + (TOKEN ? '（带 admin token）' : '（无 .rtb_secret，按 401 判定）'));
    let reachable = true;
    try { await fetch(LIVE_BASE + '/api/reward/config', { signal: AbortSignal.timeout(4000) }); }
    catch (e) { reachable = false; }
    if (!reachable) {
      skip++;
      console.log('  SKIP  服务未监听（' + LIVE_BASE + '）：活体段整体跳过，不计失败');
    } else {
      // ① MMP
      const cat = await call('GET', '/api/mmp/catalog');
      live('GET /api/mmp/catalog', cat, r => !!(r.json && Array.isArray(r.json.providers) && r.json.providers.length >= 6));
      const prov = await call('POST', '/api/mmp/provision', { advertiser: '_v5_verify', provider: 'appsflyer', app_id: 'com.v5.verify' });
      live('POST /api/mmp/provision（生成接入包）', prov, r => !!(r.json && r.json.ok && /^rt_[0-9a-f]{32}$/.test(r.json.router_token || '') && String(r.json.postback_url).indexOf('rt=') >= 0 && r.json.instructions));
      const selfTest = await call('POST', '/api/mmp/self-test', { advertiser: '_v5_verify', provider: 'appsflyer' });
      live('POST /api/mmp/self-test（合成曝光全链路）', selfTest, r => !!(r.json && r.json.ok === true && r.json.verdict && r.json.logged_row));
      const health = await call('GET', '/api/mmp/health?advertiser=_v5_verify');
      live('GET /api/mmp/health（健康检查）', health, r => !!(r.json && r.json.ok && Array.isArray(r.json.checklist)));
      const plog = await call('GET', '/api/mmp/postback-log?advertiser=_v5_verify&limit=5');
      live('GET /api/mmp/postback-log（入向日志）', plog, r => !!(r.json && r.json.ok && Array.isArray(r.json.rows)));
      // ⑤ 增长留资
      const leadC = await call('POST', '/api/public/growth/lead', { contact: 'v5check@example.com', bundle: 'com.v5.verify', app_name: 'V5 自检 App', network_count: 0, rating: 4.7, category: 'games', source: 'verify' });
      live('POST /api/public/growth/lead（匿名留资）', leadC, r => !!(r.json && r.json.ok && r.json.uplift && r.json.uplift.pct_low >= 3 && r.json.uplift.pct_high <= 25 && r.json.uplift.disclaimer));
      const leadL = await call('GET', '/api/leads/growth?q=v5check%40example.com');
      live('GET /api/leads/growth（线索列表）', leadL, r => {
        if (!(r.json && r.json.ok && Array.isArray(r.json.leads))) return false;
        leadL._id = r.json.leads.length ? r.json.leads[0].id : 0;
        return true;
      });
      const leadCsv = await call('GET', '/api/leads/growth.csv');
      live('GET /api/leads/growth.csv（导出）', leadCsv, r => r.status === 200 && String(r.ct).indexOf('text/csv') >= 0);
      if (leadL._id) {
        const leadSt = await call('PUT', '/api/leads/growth/' + leadL._id, { status: 'contacted', note: 'v5 自检' });
        live('PUT /api/leads/growth/:id（运营跟进状态）', leadSt, r => !!(r.json && r.json.ok));
      }
      // ② SDK 采集
      const sdkC = await call('POST', '/api/sdk/collect', {
        bundle: 'com.v5.verify', fp: 'v5-verify-device-fp', platform: 'android', os: 'Android', osv: '14',
        session_id: 'v5-verify-s1', app_version: '1.0.0',
        events: [{ event: 'session_start', ts: Date.now() }, { event: 'level_up', props: { level: 3 }, ts: Date.now() }],
      });
      live('POST /api/sdk/collect（设备+事件）', sdkC, r => !!(r.json && r.json.ok && r.json.devices >= 1 && r.json.events >= 2));
      const sdkS = await call('GET', '/api/sdk/collect/stats');
      live('GET /api/sdk/collect/stats（采集自检）', sdkS, r => !!(r.json && r.json.ok && r.json.events_24h >= 2 && Array.isArray(r.json.top_events)));
      const sdkP = await call('POST', '/api/sdk/collect', { bundle: 'com.v5.verify', fp: 'v5-verify-device-fp', consent: false, events: [{ event: 'purchase_intent', props: { secret: 'x' } }] });
      live('POST /api/sdk/collect 隐私模式（consent=false）', sdkP, r => !!(r.json && r.json.ok));
      // ③ 创意闭环
      const clSt = await call('GET', '/api/creative-auto/loop/status');
      live('GET /api/creative-auto/loop/status', clSt, r => !!(r.json && r.json.scheduler && r.json.palettes && r.json.palettes.length === 6));
      const clCfg = await call('GET', '/api/creative-auto/loop/config?advertiser=_v5_verify');
      live('GET /api/creative-auto/loop/config', clCfg, r => !!(r.json && r.json.cfg && r.json.cfg.mode));
      const clSet = await call('PUT', '/api/creative-auto/loop/config', { advertiser: '_v5_verify', mode: 'dry_run', min_impressions: 100 });
      live('PUT /api/creative-auto/loop/config（写 dry_run）', clSet, r => !!(r.json && r.json.ok === true && r.json.cfg.mode === 'dry_run'));
      const clRun = await call('POST', '/api/creative-auto/loop/run', { advertiser: '_v5_verify', campaign_id: 999999, dry_run: 1 });
      live('POST /api/creative-auto/loop/run（不存在的 campaign → 明确的 400）', clRun, r => r.status === 400 || !!(r.json && r.json.ok !== undefined));
      const clRuns = await call('GET', '/api/creative-auto/loop/runs?advertiser=_v5_verify&limit=5');
      live('GET /api/creative-auto/loop/runs', clRuns, r => !!(r.json && r.json.ok && Array.isArray(r.json.runs)));
      const clLearn = await call('GET', '/api/creative-auto/loop/learnings?advertiser=_v5_verify&limit=5');
      live('GET /api/creative-auto/loop/learnings', clLearn, r => !!(r.json && r.json.ok && Array.isArray(r.json.learnings)));
      // ④ 导入
      const tpl = await call('GET', '/api/campaigns/import/template?platform=meta');
      live('GET /api/campaigns/import/template（CSV 下载）', tpl, r => r.status === 200 && String(r.ct).indexOf('text/csv') >= 0 && String(r.text).indexOf('Campaign Name') >= 0);
      const fmt = await call('GET', '/api/campaigns/import/formats');
      live('GET /api/campaigns/import/formats', fmt, r => !!(r.json && r.json.platforms && r.json.max_rows === 100));
      const prev = await call('POST', '/api/campaigns/import/preview', { csv: cis.templateCsv(), platform: 'generic' });
      live('POST /api/campaigns/import/preview（模板自解析）', prev, r => !!(r.json && r.json.valid_count === 2 && r.json.unmapped_headers.length === 0));
      // 回传端点：无 token 回传 → 应被拒（非静默成功）
      const pb = await call('GET', '/api/track/mmp-postback?provider=appsflyer&rt=rt_invalid_000000000000000000000000&impid=x&event_name=install');
      live('GET /api/track/mmp-postback?rt=无效token → 401', pb, r => r.status === 401 || r.status === 400);
    }
  } else {
    console.log('\n[9] 活体端点检查：SKIP（未加 --live 且无 BASE 环境变量）');
  }

  console.log('\n=== 结果：PASS ' + pass + ' / FAIL ' + fail + (skip ? ' / SKIP段 ' + skip : '') + ' ===');
  if (fails.length) { console.log('失败明细：'); fails.forEach(f => console.log('  - ' + f)); }
  process.exit(fail ? 1 : 0);
})().catch(e => { console.error('verify_v5_growth 崩溃：', e); process.exit(1); });
