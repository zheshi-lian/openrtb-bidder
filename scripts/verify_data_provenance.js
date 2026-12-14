// scripts/verify_data_provenance.js —— 样本来源护栏（纯本地只读，不连库、不联网）
// ─────────────────────────────────────────────────────────────────────────────
// 2026-11-12 事故：gen_reallog_rule.js 按人工公式直写 bid_win_log（billable=1/is_test=0），
// export_reallog.js 的筛选条件正好是这两个，provenance 又写死 'real-db-reallog'，
// 于是规则合成数据冒充真实回流进了训练与准入闸门（reallog_v6 的 CTR 0.4505 是
// sigmoid 截距的产物，AUC 0.7629 贴着生成器上限 0.7641）。
//
// 本套件盯住三层链路，任何一层被改回去都要变红：
//   ① 写 → 生成器必须落 label_source 标记，且补不出列时拒绝写入
//   ② 导 → 导出必须按行透传，绝不再写死 real-db-reallog
//   ③ 门 → eval_harness 按留出集来源判定；model_gate 复核评估产物的 data_provenance
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

const ROOT = path.join(__dirname, '..');
const dataProv = require('../ml/data_provenance');
const gate = require('../ml/model_gate');

let pass = 0, fail = 0;
function check(name, fn) {
  try { const d = fn(); pass++; console.log('PASS ' + name + (d ? '  | ' + d : '')); }
  catch (e) { fail++; console.log('FAIL ' + name + ' → ' + e.message); }
}
async function checkAsync(name, fn) {
  try { const d = await fn(); pass++; console.log('PASS ' + name + (d ? '  | ' + d : '')); }
  catch (e) { fail++; console.log('FAIL ' + name + ' → ' + e.message); }
}
const src = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

// ── x-test-write 判据（扫描与判据自测共用这一份实现，2026-11-23）──────────────────
// 去注释：一条从左到右的单遍替换 —— 块注释、三种字符串字面量、行注释同处一条 alternation。
// 引擎按出现位置先到先得，两类误判同时被挡住：字符串里的 // 和 /* 不算注释；注释里的引号
// （哪怕不成对，哪怕里面正好写着 'x-test-write': '1'）跟着注释一起被抹掉。
// 旧写法（先按引号把整行切段、再只在“代码段”里抹 //）就漏在第二点上 —— 注释里的字符串字面量
// 被原样保留，于是 `// 记得带 'x-test-write': '1'` 一句注释就能假绿（2026-11-20 实测）。
// 命中注释换成等长空白（保留列位置），命中字符串原样留下。
// 已知边界：regex 字面量（/\/\//）与模板里的 ${} 被当普通文本，方向是少看源码 → 判红，安全。
const blank = (m) => m.replace(/[^\n]/g, ' ');
const stripComments = (s) => s.replace(
  /\/\*[\s\S]*?\*\/|'(?:\\.|[^'\\])*'|"(?:\\.|[^"\\])*"|`(?:\\.|[^`\\])*`|\/\/[^\n]*/g,
  (m) => (m[0] === '/' ? blank(m) : m));

// 判据收紧（2026-11-20）：以前「文件里出现 x-test-write 字样」就算过，注释里提一句、
// 或者把请求头代码注释掉，照样绿 —— 判据和它想证明的事不是一回事。现在必须匹配到真的把
// '1' 赋给这个头：对象字面量键 headers: { 'x-test-write': '1' }，或下标赋值 h['x-test-write'] = '1'。
// 有意不收的边界：值必须是字符串 '1'（服务端比的是 === '1'，写成 1/true 运行时等于没带）；
// 头名只认小写（Node 已把入站头名归一化成小写，写别的形式会红 —— 宁可红）；走公用 helper
// 发竞价的脚本在这里会红，届时在调用点带标记或扩判据，不要为了变绿放宽这一条。
const declares = (s) => /(['"`])x-test-write\1\s*:\s*(['"`])1\2/.test(s)
  || /\[\s*(['"`])x-test-write\1\s*\]\s*=\s*(['"`])1\2/.test(s);
// 生产路径 = 先去注释再判；判据自测跑的就是这同一个组合，不是另抄一份。
const declaresIn = (s) => declares(stripComments(s));

// ── 扫描面口径（扫描与下面的口径自测共用这一份实现，2026-11-23）──────────────────
// 文件名口径：/\.js$/ 只认脚本；以 . 开头的一次性补丁 / 探针不算脚本（2026-11-20 实测教训：自己
// 的 .tmp_patch_root.js 被扫进来，把根目录计数虚增了 1）；自己排除自己（判据里就写着 /ssp/bid）；
// 最后再套该目录的排除口径。
const isScanned = (f, self, skip) => /\.js$/.test(f) && f !== self && !f.startsWith('.') && !skip(f);
// 根目录排除口径（2026-11-23 收紧成精确形状；此前是 /^(server|routes_|_backup|.*改前备份)/）：
//   ① server.js —— 它在【注册】/ssp/bid 路由（被测对象本身），不是发请求。锚到 ^server\.js$ 而不是
//      ^server：后者会把 serverless_probe.js 这类客户端脚本一起吃掉；排除口径每放宽一个前缀，
//      就多一种「脚本悄悄掉出扫描、没人发现」。
//   ② routes_*.js / routes.js —— 路由域文件，同上；routes_ad_units.js 里那处 /ssp/bid 是拼给客户
//      看的 SDK 片段（模板字符串），不是本站请求。
//   ③ ^_backup / *改前备份* —— 备份副本不参与回归。
const ROOT_SKIP = (f) => /^server\.js$/.test(f) || /^routes(_|\.js$)/.test(f)
  || /^_backup/.test(f) || /改前备份/.test(f);

// 判据自测（2026-11-23）：判据本身也是代码，改坏了会静默全绿。这一组把历史上真实出现过的
// 假绿形状钉成常量，每次跑套件都过一遍；期望值写死，任何一格翻转都会红。
check("x-test-write 判据自测：只认真的把字符串 '1' 赋给这个头", () => {
  const CASES = [
    ['对象字面量真赋值', "const h = { 'x-test-write': '1' };", true],
    ['下标真赋值', "h['x-test-write'] = '1';", true],
    ['双引号写法', 'h["x-test-write"] = "1";', true],
    ['行注释里提一句', "// 记得带 'x-test-write': '1'", false],
    ['行注释里整行赋值', "// h['x-test-write'] = '1';", false],
    ['行尾注释里的赋值', "const h = {}; // h['x-test-write'] = '1';", false],
    ['块注释包住赋值', "/* h['x-test-write'] = '1'; */", false],
    ['多行块注释包住', "/*\n h['x-test-write'] = '1';\n*/", false],
    ['行中间的块注释', "const h = {}; /* h['x-test-write'] = '1'; */", false],
    ['行注释里带不配对撇号（旧实现的失步形状）', "// don't forget h['x-test-write'] = '1';", false],
    ['块注释带撇号、后面紧跟真赋值', "/* don't */ h['x-test-write'] = '1';", true],
    ['注释与真赋值并存', "// h['x-test-write'] = '1';\nh['x-test-write'] = '1';", true],
    ['值写成数字 1', "h['x-test-write'] = 1;", false],
    ['值写成布尔 true', "h['x-test-write'] = true;", false],
    ["值写成字符串 'true'", "h['x-test-write'] = 'true';", false],
    ['头名写成大写', "h['X-Test-Write'] = '1';", false],
  ];
  const wrong = CASES.filter(([, s, want]) => declaresIn(s) !== want)
    .map(([name, s, want]) => name + '：期望 ' + want + '，实得 ' + declaresIn(s));
  assert.deepStrictEqual(wrong, [], '判据自测不成立 → ' + wrong.join('；'));
  const neg = CASES.filter(([, , want]) => want === false).length;
  return CASES.length + ' 例全部符合预期（' + neg + ' 例必须判否，其余必须判是）';
});

// ── ① 标记归一：没打标 与 认不出来的标记 一律不可信（2026-11-17 方向反转）──────
check('rule-synth → rule-synthetic', () =>
  assert.strictEqual(dataProv.provenanceOf('rule-synth'), 'rule-synthetic'));
check('空标记 → unknown（没打标不等于真实回流）', () => {
  assert.strictEqual(dataProv.provenanceOf(''), 'unknown');
  assert.strictEqual(dataProv.provenanceOf('   '), 'unknown');
});
check('认不出的标记 → unknown（不回落真实）', () =>
  assert.strictEqual(dataProv.provenanceOf('whatever'), 'unknown'));
check('isTrusted 只认真实回流', () => {
  assert.strictEqual(dataProv.isTrusted('real-db-reallog'), true);
  assert.strictEqual(dataProv.isTrusted('rule-synthetic'), false);
  assert.strictEqual(dataProv.isTrusted('unknown'), false);
  assert.strictEqual(dataProv.isTrusted('synthetic'), false);
});

// ── ② 生成器：必须打标记，且补不出列时 fail-closed ───────────────────────────
const gen = src('gen_reallog_rule.js');
check('生成器 INSERT 带 label_source 列', () =>
  assert.ok(/req_id,billable,is_test,label_source\) VALUES/.test(gen), '缺 label_source 列'));
check('生成器逐行写入 RULE_MARKER', () =>
  assert.ok(/dataProv\.RULE_MARKER/.test(gen), '行数据里没有来源标记'));
check('生成器补不出标记列时拒绝写入', () =>
  assert.ok(/拒绝写入无来源标记的合成回流[\s\S]{0,120}process\.exit\(3\)/.test(gen),
    '缺少 fail-closed 分支'));

// ── ③ 导出：按行透传，不再写死 ───────────────────────────────────────────────
const exp = src('export_reallog.js');
check('导出不再写死 real-db-reallog', () =>
  assert.ok(!/censored, 'real-db-reallog'/.test(exp), '仍然硬编码 provenance'));
check('导出按 label_source 逐行取来源', () => {
  assert.ok(/dataProv\.provenanceOf\(/.test(exp), '未调用 provenanceOf');
  assert.ok(/markerSel/.test(exp), 'SELECT 未接入标记列');
});
check('导出对不可信行给出告警', () =>
  assert.ok(/不得用于「模型变强」的结论/.test(exp), '缺少不可信来源告警'));

// 真实写入点必须显式打标（2026-11-17）：胜利行是训练样本的事实源，以前靠 label_source
// 的 DDL 默认空串 + 「空=历史真实行」默认放行，忘带列就等于自动升级成可信。
check('真实写入点显式打标（label_source 列真进了 INSERT）', () => {
  const srv = src('server.js');
  // 拼装在 ml/win_log_insert.js（纯函数，行为单测在 verify_win_log_insert.js）
  assert.ok(/dataProv\.ensure\(pool\)/.test(srv), 'init 未确保标记列存在');
  assert.ok(/\(tagged \? ',label_source' : ''\)/.test(src('ml/win_log_insert.js')), 'INSERT 未带 label_source 列');
  assert.ok(/buildWinInsert\(rows, srcs, tagged\)/.test(srv), 'server 未把 tagged 传给构造器');
});
check('来源由调用点声明，缺省一律不标（fail-closed）', () => {
  const srv = src('server.js');
  assert.ok(/enqueueLog\(kind, row, source\)/.test(srv), 'enqueueLog 未接受来源');
  assert.ok(/source == null \? '' : String\(source\)/.test(srv), '缺省来源没有落成空标记');
  assert.ok(!/'real-db-reallog'/.test(srv), 'server.js 不该硬编码来源（应由调用点声明）');
});
// 生产者分档（2026-11-17）：只有 /ssp/bid 的真实竞价行能标 real-db-reallog。
// 演示保底填充（routes_demo）与媒体自检（routes_publisher_extra）写的是「编出来的胜出」，
// 一旦标成真实回流，就是又一次合成数据冒充真实样本（2026-11-12 事故的同一个形状）。
check('只有真实竞价链路标 real-db-reallog（is_test 写入不标）', () =>
  assert.ok(/enqueueLog\('win',[\s\S]{0,1500}?\], testWrite \? '' : dataProv\.REAL\)/.test(src('routes_ssp.js')),
    '/ssp/bid 没有按 is_test 区分来源'));
// is_test 那一半（2026-11-18 补）：来源分档只证明了"谁标了 real"，没证明"测试流量有没有被标成测试"。
// 库里积了 4321 行 is_test=0 的自测数据（见 scripts/tag_legacy_wins.js 的墓碑），根因就是
// 验证脚本打 /ssp/bid 不声明测试身份，服务端只能按生产流量落 is_test=0 —— 于是"测试数据"在
// 标记层面和"真实回流"长得一模一样。
//
// 两个开关分开（实测教训）：一开始让脚本统一带 x-test-mode，结果断言成交的套件全红 ——
// 沙箱模式下仅 is_test=1 的计划可胜出，生产库存直接 nbr=2（无合格候选）。所以：
//   x-test-mode  → 沙箱成交（仅自有 DSP、仅自测计划）
//   x-test-write → 仅声明"这行不算真实样本"（is_test=1 + 来源不标），竞价规则不变
// 下面四条把两头钉住：服务端按 testWrite 决定 is_test；脚本侧必须声明 testWrite；
// 计费仍归 testMode 管（不许被改成一个开关）；作废的补标脚本不能带着可执行路径复活。
check('/ssp/bid 胜出行的 is_test 只由 testWrite 决定（沙箱开关不许兼职）', () => {
  const s = src('routes_ssp.js');
  assert.ok(/const testWrite = testMode \|\| req\.headers\['x-test-write'\] === '1'/.test(s),
    'testWrite 未接受 x-test-write 头（或丢了 testMode 的蕴含）');
  assert.ok(/enqueueLog\('win',[\s\S]{0,1500}?testWrite \? 1 : 0,/.test(s), '胜出行 is_test 不是 testWrite ? 1 : 0');
  // 沙箱内的计费/分成仍归 testMode 管：两个开关各管一件事，不许又合回去
  assert.ok(/testMode \|\| _dupAuction\) \? 0 : grossMicros/.test(s), '计费口径被改成了 testWrite');
  return 'is_test/label_source ← testWrite；计费 ← testMode';
});
// 根目录的范围是「客户端脚本」，排除口径在文件顶部 ROOT_SKIP（与下面的扫描口径自测共用一份，
// 免得名单烂掉）：server.js / routes_*.js 是在【注册】路由的被测对象，*改前备份* / _backup* 是备份副本。
//
// 扫描口径自测（2026-11-23）：排除规则是「谁不会被查」的名单，最容易被顺手放宽 —— 少一个锚定、
// 多一个前缀，脚本就可能悄悄离开扫描面，而总数下限常常还能蒙过去（总会有新脚本补位）。
// 这一组把「必须排除 / 必须扫描」钉成表，任何一格翻转都会红；表里的近邻形状（serverless_probe、
// 下划线开头的非 backup）就是专门用来挡「把正则写宽一点图省事」的。
check('扫描口径自测：该排除的必须排除、客户端脚本必须扫进来', () => {
  const SELF = 'verify_data_provenance.js';
  const CASES = [
    // 必须排除
    ['server.js（注册 /ssp/bid 的被测对象）', 'server.js', false],
    ['routes_ssp.js（路由域文件）', 'routes_ssp.js', false],
    ['routes_ad_units.js（SDK 片段，不是本站请求）', 'routes_ad_units.js', false],
    ['routes.js（少一个下划线的同一类）', 'routes.js', false],
    ['_backup_20261118_routes_smb_event.js', '_backup_20261118_routes_smb_event.js', false],
    ['server_改前备份_20261118.js', 'server_改前备份_20261118.js', false],
    ['smb_event_改前备份_20261118.js', 'smb_event_改前备份_20261118.js', false],
    ['非 .js（.js.bak 不是脚本）', 'verify_formats.js.bak', false],
    ['以 . 开头的一次性补丁', '.tmp_patch_root.js', false],
    ['自己（判据里就写着 /ssp/bid）', SELF, false],
    // 必须扫描：近邻形状，排除口径写宽一点就会掉出去
    ['serverless_probe.js（server 前缀但不是 server.js）', 'serverless_probe.js', true],
    ['_verify_aienv_funnel.js（下划线但不是 _backup）', '_verify_aienv_funnel.js', true],
    ['verify_formats.js', 'verify_formats.js', true],
    ['e2e_pmf_v2.js', 'e2e_pmf_v2.js', true],
    ['accumulate_reallog.js（唯一豁免，但必须仍在扫描结果里）', 'accumulate_reallog.js', true],
  ];
  const wrong = CASES.filter(([, f, want]) => isScanned(f, SELF, ROOT_SKIP) !== want)
    .map(([name, f, want]) => name + '：期望 ' + want + '，实得 ' + isScanned(f, SELF, ROOT_SKIP));
  // scripts/ 面没有排除口径，但「自己」和 dotfile 一样要挡
  if (isScanned('verify_real_ads.js', SELF, () => false) !== true) wrong.push('scripts/verify_real_ads.js 必须扫进来');
  if (isScanned(SELF, SELF, () => false) !== false) wrong.push('scripts/' + SELF + ' 必须排除自己');
  assert.deepStrictEqual(wrong, [], '扫描口径自测不成立 → ' + wrong.join('；'));
  const neg = CASES.filter(([, , want]) => want === false).length;
  return CASES.length + ' 例（' + neg + ' 例必须排除）+ 2 条 scripts/ 面断言 全部符合预期';
});

// 扫描面（2026-11-18 扩到整个 scripts/，2026-11-20 扩到仓库根目录）：写 chkreq_* / auction-*
// 这类检查行的不只是 verify 脚本，开户/演示/压测脚本同样在往 bid_win_log 里投「脚本造的成交」；
// 根目录那些 e2e_* / walkthrough_* / smoke_test / test_formats 是同一个形状的写入者。
// 判据是「一段带引号的字符串以 /ssp/bid 结尾」（即真的在发请求），注释里提到路径不算；
// 结尾锚定让 loadtest 那种 'http://127.0.0.1:8080/ssp/bid' 默认参数也被扫到
// （2026-11-18 实测教训：只匹配 '/ssp/bid' 时它整个漏掉了，漏掉的恰恰是压测脚本）。
check('scripts/ 与根目录下所有打 /ssp/bid 的脚本一律声明测试写入（x-test-write）', () => {
  const SELF = 'verify_data_provenance.js';
  // 去注释与判据本身在文件顶部（判据自测跑同一份实现，这里不再抄一份）。
  const codeOf = (dir, f) => stripComments(fs.readFileSync(path.join(dir, f), 'utf8'));
  const BID_PATH = /['"][^'"\r\n]*\/ssp\/bid['"]/;

  // 两块扫描面各带下限，下限 = 2026-11-23 的实际命中数（scripts/ 17、根目录 16）：
  // 口径写坏（正则失效 / 目录改名）时不会静默变成「扫了个空、全绿」；更要紧的是，某个脚本被悄悄
  // 改成不打 /ssp/bid（或改名掉出过滤口径）会让命中数掉 1 而立刻变红 —— 少扫一个也是红。
  // 往上加脚本不用动下限（>= 就过，新脚本照样受判据管）。真要下调，必须同时改这两个数字，
  // 让「少扫一个」成为一次有意识的动作，而不是名单悄悄缩水。
  const AREAS = [
    { label: 'scripts/', dir: path.join(ROOT, 'scripts'), floor: 17, skip: () => false },
    { label: '根目录', dir: ROOT, floor: 16, skip: ROOT_SKIP },
  ].map((a) => {
    // 文件名口径见顶部 isScanned（临时补丁 / 一次性探针 / 自己 / 各目录排除项都在那里）。
    const files = fs.readdirSync(a.dir).filter(f => isScanned(f, SELF, a.skip));
    const bidders = files.filter(f => BID_PATH.test(codeOf(a.dir, f)));
    assert.ok(bidders.length >= a.floor, a.label + ' 只扫到 ' + bidders.length
      + ' 个打 /ssp/bid 的脚本（下限 ' + a.floor + '）—— 扫描口径可能已失效（正则/目录变了）');
    return Object.assign({}, a, { bidders });
  });

  // 唯一豁免：训练样本生成器 accumulate_reallog.js。文件头写明它的目的就是「跑真实竞价链路，
  // 产出真回流数据」，落 is_test=1 会让 export_reallog 的筛选（is_test=0）直接为空、训练侧没数据。
  // 「脚本造的样本能不能算真实回流」是 tag_legacy_wins 墓碑里尚未裁决的问题，不由这条断言替数据表态。
  // 豁免必须仍然成立（文件还在、还在打 /ssp/bid），否则这条豁免会烂在名单里。
  const EXEMPT = { 'accumulate_reallog.js': '真实回流生成器：落 is_test=0 才有训练样本（见文件头注释）' };
  const scanned = [].concat(...AREAS.map(a => a.bidders));
  Object.keys(EXEMPT).forEach(f => assert.ok(scanned.includes(f),
    '豁免名单里的 ' + f + ' 已不在打 /ssp/bid 的扫描结果里 —— 删掉这条豁免，别让名单烂掉'));

  const bad = [];
  AREAS.forEach(a => a.bidders.forEach(f => {
    if (EXEMPT[f]) return;
    if (!declares(codeOf(a.dir, f))) bad.push(a.label + f);
  }));
  assert.deepStrictEqual(bad, [], '这些脚本没带 x-test-write 请求头：' + bad.join(', '));
  return 'scripts/ ' + AREAS[0].bidders.length + ' 个 + 根目录 ' + AREAS[1].bidders.length
    + ' 个脚本全部带标记（1 个豁免：accumulate_reallog.js）';
});
check('演示保底填充不标来源（= unknown）', () => {
  const demo = src('routes_demo.js');
  assert.ok(!/dataProv\.REAL/.test(demo), '演示行被贴了真实来源');
  assert.ok(/enqueueLog\('win', \[[\s\S]*?\]\);/.test(demo), '演示行不该带来源参数');
});
check('媒体自检的假胜出不标来源（= unknown）', () => {
  const pe = src('routes_publisher_extra.js');
  assert.ok(!/dataProv\.REAL/.test(pe), '自检行被贴了真实来源');
  assert.ok(/enqueueLog\('win', \[[\s\S]*?\]\);/.test(pe), '自检行不该带来源参数');
});

// 存量补标不能变成常驻后门（2026-11-17）：补来源是“人替数据说话”，必须一次性、可见、可审计。
// 若哪天它进了流水线或自动化脚本，护栏就退回「谁都能改来源」的状态。
// 存量补标已作废（2026-11-18）：口径实测不成立 —— 待补标的 4321 行里，可证实的正式链路只有 40 行，
// 其余是历次验证脚本/探针/演示页写进生产表的数据。所以这个断言的方向也反过来了：
// 它不再是“脚本有护栏”，而是“脚本不可能再写库”，且审计结论留在文件里（不许被删成空文件）。
check('存量补标脚本已作废：无可执行写库路径，审计结论留档', () => {
  const s = src('scripts/tag_legacy_wins.js');
  assert.ok(!/require\('mysql2|pool\.query\(|UPDATE bid_win_log SET/.test(s), '墓碑里不该留任何可执行的写库路径');
  assert.ok(/口径不成立/.test(s) && /4321/.test(s) && /40 行/.test(s), '缺少审计结论（行数/结论）');
  assert.ok(/process\.exit\(2\)/.test(s), '作废后应拒绝执行');
});
check('存量补标脚本不进入 CORE（一次性动作，会写库）', () => {
  const rr = src('scripts/run_regression.js');
  assert.ok(!/tag_legacy_wins/.test(rr.split('const OPTIONAL')[0]), '不该注册进 CORE');
});
check('补不出标记列时退回老 SQL（不阻断竞价落库）', () => {
  const srv = src('server.js');
  assert.ok(/_winLogTagged/.test(srv) && /kind === 'win' && _winLogTagged/.test(srv),
    '缺少「列不可用就不打标」的降级开关');
  assert.ok(/来源将判 unknown/.test(srv), '降级时未说明后果');
});

// ── ④ 闸门：评估侧读数据来源，准入侧复核 ─────────────────────────────────────
const ev = src('eval_harness.js');
check('eval_harness 扫描留出集来源', () => {
  assert.ok(/dataProv\.scanCsv\(FILE[,)]/.test(ev), '未扫描 CSV');
  assert.ok(/留出集来源 = real-db-reallog/.test(ev), '缺少数据来源门槛');
  assert.ok(/data_provenance: dataProvLabel/.test(ev), '评估产物未落 data_provenance');
});
const gm = src('ml/model_gate.js');
check('model_gate 复核评估产物来源', () => {
  assert.ok(/checkDataProvenance\(ev\)/.test(gm), 'admit 未复核 data_provenance');
  assert.ok(/EVAL_DATA_PROVENANCE_NOT_TRUSTED/.test(gm), '缺少拒绝码');
});
check('checkDataProvenance：合成数据一律拒绝', () => {
  const bad = gate.checkDataProvenance({ data_provenance: 'rule-synthetic' });
  assert.strictEqual(bad.ok, false);
  assert.strictEqual(bad.code, 'EVAL_DATA_PROVENANCE_NOT_TRUSTED');
});
check('checkDataProvenance：真实回流放行', () => {
  const good = gate.checkDataProvenance({ data_provenance: 'real-db-reallog' });
  assert.strictEqual(good.ok, true);
  assert.strictEqual(good.code, 'OK');
});
check('checkDataProvenance：缺字段不默认放行', () =>
  assert.strictEqual(gate.checkDataProvenance({}).code, 'EVAL_NO_DATA_PROVENANCE'));

// ── ⑤ CSV 扫描：真实 / 合成 / 无列 三种判定 ──────────────────────────────────
// ── ⑤ 训练侧：来源由数据决定，`--real` 退化为断言（2026-11-15）──────────────
// 此前 finetune.js 是 `if (args.real) spec.provenance = 'real-db-reallog'` ——
// 权重来源由命令行开关自述，数据和人话不一致时赢的是人话。下面四条盯住这个反转。
const ML = path.join(ROOT, '..', 'ml-pipeline');
const mlOn = fs.existsSync(path.join(ML, 'finetune.js'));
const gmSrc = src('ml/model_gate.js');
check('model_gate 对账训练侧 data_scan', () =>
  assert.ok(/TRAINED_ON_UNTRUSTED_DATA/.test(gmSrc) && /spec\.data_scan/.test(gmSrc),
    '缺少「自称真实却带着不可信行」的拒绝码'));
check('data_scan 形状统一（门禁只读 rows，不再兜底 total）', () =>
  assert.ok(!/\.total\b/.test(gmSrc) && /scan\.rows/.test(gmSrc),
    '门禁仍在 fallback 到 total，或没有读自证材料的 rows'));
check('model_gate 不再按文件路径容忍缺来源', () =>
  assert.ok(/waiverFor\(/.test(gmSrc) && !/legacy_data_provenance/.test(gmSrc)
    && /EVAL_DATA_PROVENANCE_WAIVER_EXPIRED/.test(src('ml/data_provenance.js')),
    '仍是路径容忍或没有到期拒绝码'));

if (mlOn) {
  const ft = src('../ml-pipeline/finetune.js');
  const tr = src('../ml-pipeline/train.js');
  check('finetune 不再凭 --real 直写 provenance', () =>
    assert.ok(!/if \(args\.real\) spec\.provenance = 'real-db-reallog'/.test(ft), '仍在硬编码'));
  check('finetune 按 CSV 的 provenance 列判定', () =>
    assert.ok(/scanCsv\(file[,)]/.test(ft) && /dataScan\.status === 'trusted'/.test(ft), '未按数据判定'));
  check('finetune 来源矛盾时 exit 4，不产出权重', () =>
    assert.ok(/拒绝产出[\s\S]{0,260}process\.exit\(4\)/.test(ft), '缺少 fail-closed 分支'));
  check('finetune 产物写 data_scan（供 model_gate 对账）', () =>
    assert.ok(/model\.spec\.data_scan\s*=/.test(ft)));
  check('train 的 reallog 分支同口径（不再按路径猜）', () =>
    assert.ok(/dataScan = await scanCsv\(file\)/.test(tr) && !/_rp/.test(tr)));
} else {
  console.log('SKIP 训练侧静态断言（ml-pipeline 不在位，单仓库模式）');
}

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'prov-'));
const write = (name, body) => { const p = path.join(tmp, name); fs.writeFileSync(p, body); return p; };
const trustedCsv = write('trusted.csv',
  'clicked,provenance\n1,real-db-reallog\n0,real-db-reallog\n');
// 一行没打标就整份不可信（2026-11-17）：没打标 = 无法证明来源，不能靠“其余行都是真的”推断
const untaggedCsv = write('untagged.csv',
  'clicked,provenance\n1,real-db-reallog\n0,\n');
const ruleCsv = write('rule.csv',
  'clicked,provenance\n1,rule-synthetic\n0,rule-synthetic\n1,real-db-reallog\n');
const weirdCsv = write('weird.csv', 'clicked,provenance\n1,foo-bar\n');
const legacyCsv = write('legacy.csv', 'industry,goal,clicked\nx,y,1\nx,z,0\n');

(async () => {
  const a = await dataProv.scanCsv(trustedCsv);
  const b = await dataProv.scanCsv(ruleCsv);
  const c = await dataProv.scanCsv(weirdCsv);
  const d = await dataProv.scanCsv(legacyCsv);

  await checkAsync('真实回流文件判定 trusted', () => {
    assert.strictEqual(a.status, 'trusted');
    assert.strictEqual(a.total, 2);
    assert.strictEqual(a.untrusted, 0);
  });
  await checkAsync('混进行没打标 → 整份 untrusted（空标记计 untrusted）', async () => {
    const s = await dataProv.scanCsv(untaggedCsv);
    assert.strictEqual(s.status, 'untrusted');
    assert.strictEqual(s.untrusted, 1);
    assert.strictEqual(s.dominant, 'unknown');
  });
  await checkAsync('规则合成文件判定 untrusted 且指名 rule-synthetic', () => {
    assert.strictEqual(b.status, 'untrusted');
    assert.strictEqual(b.untrusted, 2);
    assert.strictEqual(b.dominant, 'rule-synthetic');
  });
  await checkAsync('未知标记判定 untrusted（不猜成真实）', () => {
    assert.strictEqual(c.status, 'untrusted');
    assert.strictEqual(c.dominant, 'unknown');
  });
  await checkAsync('没有 provenance 列判定 unverified（需显式放行）', () => {
    assert.strictEqual(d.status, 'unverified');
    assert.strictEqual(d.hasColumn, false);
  });

  // ── ⑥ 豁免声明：可过期 / 有 scope / 到期指向替代产物 ──────────────────────
  const PROD_EVAL = path.join(ROOT, 'models', 'production.eval.json');
  await checkAsync('豁免未过期时放行已声明的冻结产物', () => {
    const w = dataProv.waiverFor(PROD_EVAL, Date.parse('2026-11-15T00:00:00Z'));
    assert.strictEqual(w.ok, true, w.detail);
    assert.ok(w.expires_in_days > 0, '剩余天数应 > 0');
  });
  await checkAsync('豁免过期后拒绝，并指向替代产物', () => {
    const w = dataProv.waiverFor(PROD_EVAL, Date.parse('2027-02-13T00:00:00Z'));
    assert.strictEqual(w.ok, false);
    assert.strictEqual(w.code, 'EVAL_DATA_PROVENANCE_WAIVER_EXPIRED');
    assert.ok(/baseline_current\.eval\.json/.test(w.detail), '未指出该换成哪份');
  });
  await checkAsync('豁免只覆盖已声明的文件，其它产物仍拒', () => {
    const w = dataProv.waiverFor(path.join(tmp, 'x.eval.json'), Date.now());
    assert.strictEqual(w.ok, false);
    assert.strictEqual(w.code, 'EVAL_NO_DATA_PROVENANCE');
  });
  await checkAsync('快照豁免状态带剩余天数与到期标记', () => {
    const list = dataProv.waiverStatus(Date.parse('2026-11-15T00:00:00Z'));
    assert.ok(Array.isArray(list) && list.length >= 1);
    assert.ok(list.every(w => typeof w.expires_in_days === 'number' && w.expired === false));
  });
  await checkAsync('model_gate：自称真实但训练扫描不可信 → TRAINED_ON_UNTRUSTED_DATA', () => {
    const prod = JSON.parse(fs.readFileSync(path.join(ROOT, 'models', 'production.esmm.json'), 'utf8'));
    const w = JSON.parse(JSON.stringify(prod));
    w.spec.data_scan = { rows: 10, trusted: 0, untrusted: 10, by_provenance: { 'rule-synthetic': 10 } };
    const p = path.join(tmp, 'trained_untrusted.esmm.json');
    fs.writeFileSync(p, JSON.stringify(w));
    const r = gate.admit(p, { evalPath: PROD_EVAL });
    assert.strictEqual(r.ok, false);
    assert.strictEqual(r.code, 'TRAINED_ON_UNTRUSTED_DATA', r.code + ' / ' + r.detail);
  });
  if (mlOn) {
    await checkAsync('真跑 finetune：rule-synthetic CSV + --real → exit 4 且无产物', () => {
      const csv = write('run_rule.csv',
        'clicked,converted,provenance\n1,0,rule-synthetic\n0,0,rule-synthetic\n');
      const out = path.join(tmp, 'must_not_exist.esmm.json');
      const r = spawnSync(process.execPath, ['finetune.js', '--data', 'reallog', '--file', csv,
        '--real', '--limit', '10', '--epochs', '1', '--out', out], { cwd: ML, encoding: 'utf8' });
      assert.strictEqual(r.status, 4,
        'exit=' + r.status + ' stderr=' + String(r.stderr || '').slice(0, 300));
      assert.ok(!fs.existsSync(out), '不该写出权重');
      assert.ok(/拒绝产出/.test(String(r.stderr || '')), '没给出拒绝原因');
    });
  } else {
    console.log('SKIP 训练侧真跑（ml-pipeline 不在位，单仓库模式）');
  }

  // ── ⑦ 数据集指纹 / 训练-评估对账 / 列缺失 fail-closed / 留出去泄漏 ──────────
  const dsA = write('ds_a.csv', 'clicked,provenance\n1,real-db-reallog\n0,real-db-reallog\n');
  const dsB = write('ds_b.csv', 'clicked,provenance\n1,real-db-reallog\n1,real-db-reallog\n');
  const scanA1 = await dataProv.scanCsv(dsA);
  const scanA2 = await dataProv.scanCsv(dsA);
  const scanB = await dataProv.scanCsv(dsB);

  await checkAsync('dataset_id 是内容指纹：同文件同 id、内容一变就变', () => {
    assert.ok(/^ds_[0-9a-f]{16}$/.test(scanA1.dataset_id), scanA1.dataset_id);
    assert.strictEqual(scanA1.dataset_id, scanA2.dataset_id);
    assert.notStrictEqual(scanA1.dataset_id, scanB.dataset_id);
  });
  await checkAsync('没有 provenance 列也照样算得出 dataset_id（仍判 unverified）', async () => {
    const s = await dataProv.scanCsv(write('ds_nocol.csv', 'industry,goal,clicked\ng,CPM,1\n'));
    assert.strictEqual(s.hasColumn, false);
    assert.strictEqual(s.status, 'unverified');
    assert.ok(/^ds_/.test(s.dataset_id), '缺列时仍应有指纹，否则无法对账');
  });
  await checkAsync('model_gate：评估与训练的数据集指纹不一致 → EVAL_DATASET_MISMATCH', () => {
    const prod = JSON.parse(fs.readFileSync(path.join(ROOT, 'models', 'production.esmm.json'), 'utf8'));
    const w = JSON.parse(JSON.stringify(prod));
    w.spec.data_scan = { dataset_id: 'ds_aaaaaaaaaaaaaaaa', rows: 10, trusted: 10, untrusted: 0 };
    const wp = write('ds_mismatch.esmm.json', JSON.stringify(w));
    const ep = write('ds_mismatch.eval.json', JSON.stringify({
      data_provenance: 'real-db-reallog', pass: true,
      data_scan: { dataset_id: 'ds_bbbbbbbbbbbbbbbb', rows: 10, trusted: 10, untrusted: 0 },
      metrics: { auc_ctr: 0.9, auc_cvr: 0.7, ece_ctr_calibrated: 0.01 },
    }));
    const r = gate.admit(wp, { evalPath: ep });
    assert.strictEqual(r.code, 'EVAL_DATASET_MISMATCH', r.code + ' / ' + r.detail);
  });
  await checkAsync('model_gate：标签与自带 data_scan 矛盾 → EVAL_DATA_SCAN_UNTRUSTED', () => {
    const prod = JSON.parse(fs.readFileSync(path.join(ROOT, 'models', 'production.esmm.json'), 'utf8'));
    const w = JSON.parse(JSON.stringify(prod));
    w.spec.data_scan = { rows: 10, trusted: 10, untrusted: 0 };
    const wp = write('ds_scan.esmm.json', JSON.stringify(w));
    const ep = write('ds_scan.eval.json', JSON.stringify({
      data_provenance: 'real-db-reallog', pass: true,
      data_scan: { rows: 10, trusted: 6, untrusted: 4, by_provenance: { 'rule-synthetic': 4 } },
      metrics: { auc_ctr: 0.9, auc_cvr: 0.7, ece_ctr_calibrated: 0.01 },
    }));
    const r = gate.admit(wp, { evalPath: ep });
    assert.strictEqual(r.code, 'EVAL_DATA_SCAN_UNTRUSTED', r.code + ' / ' + r.detail);
  });

  // ── ⑦-b holdout 指纹：整份文件相同 ≠ 评的是同一批行（2026-11-18）──────────
  await checkAsync('holdout_id 只圈窗口内的行：同窗口稳定、换 offset 就变、整份指纹不受影响', async () => {
    const w0 = await dataProv.scanCsv(dsA, { from: 0, to: 1 });
    const w0b = await dataProv.scanCsv(dsA, { from: 0, to: 1 });
    const w1 = await dataProv.scanCsv(dsA, { from: 1, to: 2 });
    const whole = await dataProv.scanCsv(dsA);
    assert.ok(/^ho_[0-9a-f]{16}$/.test(w0.holdout_id), w0.holdout_id);
    assert.strictEqual(w0.holdout_id, w0b.holdout_id, '同窗口应稳定');
    assert.notStrictEqual(w0.holdout_id, w1.holdout_id, '换 offset 必须换 id');
    assert.strictEqual(w0.dataset_id, whole.dataset_id, '整份指纹不该被窗口影响');
    assert.strictEqual(w0.holdoutRows, 1);
    assert.strictEqual(whole.holdout_id, '', '没圈窗口就不该给出一个可比的 id');
    assert.deepStrictEqual(dataProv.toDataScan(w0).window, { offset: 0, limit: 1 });
  });
  const gateWith = (wScan, evScan) => {
    const prod = JSON.parse(fs.readFileSync(path.join(ROOT, 'models', 'production.esmm.json'), 'utf8'));
    const w = JSON.parse(JSON.stringify(prod));
    w.spec.data_scan = wScan;
    const wp = write('ho_w.esmm.json', JSON.stringify(w));
    const ep = write('ho_ev.eval.json', JSON.stringify({
      data_provenance: 'real-db-reallog', pass: true, data_scan: evScan,
      metrics: { auc_ctr: 0.9, auc_cvr: 0.7, ece_ctr_calibrated: 0.01 },
    }));
    return gate.admit(wp, { evalPath: ep });
  };
  await checkAsync('model_gate：同一份文件但评估窗口不同 → EVAL_HOLDOUT_MISMATCH', () => {
    const r = gateWith(
      { dataset_id: 'ds_aaaaaaaaaaaaaaaa', holdout_id: 'ho_1111111111111111', window: { offset: 5000, limit: 1000 }, rows: 6000, trusted: 6000, untrusted: 0 },
      { dataset_id: 'ds_aaaaaaaaaaaaaaaa', holdout_id: 'ho_2222222222222222', window: { offset: 6000, limit: 30000 } });
    assert.strictEqual(r.code, 'EVAL_HOLDOUT_MISMATCH', r.code + ' / ' + r.detail);
  });
  await checkAsync('model_gate：权重声明了留出段、评估没声明行区间 → EVAL_HOLDOUT_UNVERIFIED', () => {
    const r = gateWith(
      { dataset_id: 'ds_aaaaaaaaaaaaaaaa', holdout_id: 'ho_1111111111111111', rows: 6000, trusted: 6000, untrusted: 0 },
      { dataset_id: 'ds_aaaaaaaaaaaaaaaa' });
    assert.strictEqual(r.code, 'EVAL_HOLDOUT_UNVERIFIED', r.code + ' / ' + r.detail);
  });
  await checkAsync('model_gate：窗口一致时不被 holdout 闻拦住', () => {
    const r = gateWith(
      { dataset_id: 'ds_aaaaaaaaaaaaaaaa', holdout_id: 'ho_1111111111111111', window: { offset: 5000, limit: 1000 }, rows: 6000, trusted: 6000, untrusted: 0 },
      { dataset_id: 'ds_aaaaaaaaaaaaaaaa', holdout_id: 'ho_1111111111111111', window: { offset: 5000, limit: 1000 } });
    assert.notStrictEqual(r.code, 'EVAL_HOLDOUT_MISMATCH', r.code);
    assert.notStrictEqual(r.code, 'EVAL_HOLDOUT_UNVERIFIED', r.code);
  });
  if (mlOn) {
    check('渲染产物：评估圈 offset/limit，训练圈自己的留出段', () => {
      assert.ok(/scanCsv\(FILE, \{ from: OFFSET, to: OFFSET \+ LIMIT \}\)/.test(src('eval_harness.js')),
        'eval_harness 没按窗口算 holdout_id');
      assert.ok(/scanCsv\(file, HOLDOUT > 0 \? \{ from: trainN, to: totalRows \} : undefined\)/.test(src('../ml-pipeline/finetune.js')),
        'finetune 没把留出段圈进 holdout_id');
    });
  }

  // ── ⑧ 只有一份判定内核：运行时侧不得再自带一份实现（否则又会漂开）───────────
  check('运行时侧不再自带 scanCsv/provenanceOf 实现（走 provenance_core 快照）', () => {
    const dpSrc = src('ml/data_provenance.js');
    assert.ok(/require\('\.\/provenance_core'\)/.test(dpSrc), '未引用快照内核');
    assert.ok(!/function scanCsv|function provenanceOf/.test(dpSrc), '仍在自己实现判定逻辑');
  });

  await checkAsync('toDataScan 统一字段名：对外只认 rows，不再有 total', () => {
    const s = dataProv.toDataScan(scanA1);
    assert.strictEqual(s.rows, scanA1.total);
    assert.ok(!('total' in s), '规范化后不应保留 total 字段');
    assert.strictEqual(s.has_provenance_column, true);
    assert.strictEqual(s.rows, 2);
  });

  if (mlOn) {
    const pre = require(path.join(ML, 'preprocess.js'));
    await checkAsync('训练侧：CSV 缺必需列 → 拒绝训练（不再静默补 0）', async () => {
      const bad = write('missing_freq.csv',
        'industry,goal,channel,creative,adunit,os,ctag,bid,hour,crowd,camp_ctr,cre_ctr,pub_ctr,dow,pub_adnet,clicked,converted\n'
        + 'g,CPM,display,banner,au1,ios,t1,2,3,2,0.2,0.1,0.1,3,2,1,0\n');
      await assert.rejects(() => pre.READERS.reallog(bad, 10, () => {}), /缺少必需列.*freq/);
    });
    await checkAsync('两端对同一文件算出同一个 dataset_id（训练侧↔门禁侧）', async () => {
      // 用 path.join 而不是字面量 ../ml-pipeline/...：CORE 套件禁止跨仓库字面量 require（C28）。
      const provMl = require(path.join(ML, 'provenance.js'));
      const a = await provMl.scanCsv(dsA);
      assert.strictEqual(a.dataset_id, scanA1.dataset_id,
        '训练侧 ' + a.dataset_id + ' ≠ 门禁侧 ' + scanA1.dataset_id);
    });
    await checkAsync('真跑 finetune：留出段同组行被剔出训练（group_purge）', () => {
      const cols = 'industry,goal,channel,creative,adunit,os,ctag,bid,hour,crowd,freq,camp_ctr,cre_ctr,pub_ctr,dow,pub_adnet,clicked,converted,provenance,group_key';
      const rows = [
        'g,CPM,display,banner,au1,ios,t1,2,3,2,0.3,0.2,0.1,0.1,3,2,1,0,real-db-reallog,A',
        'g,CPM,display,banner,au1,ios,t1,2,4,2,0.4,0.2,0.1,0.1,4,2,0,0,real-db-reallog,B',
        'g,CPM,display,banner,au1,ios,t1,3,5,3,0.2,0.3,0.1,0.1,5,3,1,0,real-db-reallog,A',
        'g,CPM,display,banner,au1,ios,t1,3,6,3,0.5,0.3,0.1,0.1,6,3,0,0,real-db-reallog,C',
        'g,CPM,display,banner,au1,ios,t1,4,7,4,0.3,0.4,0.2,0.1,1,4,1,1,real-db-reallog,A',
        'g,CPM,display,banner,au1,ios,t1,4,8,4,0.4,0.4,0.2,0.1,2,4,0,0,real-db-reallog,C',
      ];
      const csv = write('purge.csv', [cols].concat(rows).join('\n'));
      const out = path.join(tmp, 'purge.esmm.json');
      const r = spawnSync(process.execPath, ['finetune.js', '--data', 'reallog', '--file', csv,
        '--holdout', '2', '--epochs', '1', '--out', out], { cwd: ML, encoding: 'utf8' });
      assert.strictEqual(r.status, 0,
        'exit=' + r.status + ' stderr=' + String(r.stderr || '').slice(0, 300));
      const a = JSON.parse(fs.readFileSync(out, 'utf8'));
      const gp = a.spec.data_scan.group_purge;
      assert.strictEqual(gp.available, true, '应识别出 group_key 可用');
      assert.strictEqual(gp.holdout_groups, 2, '留出段应是 {A,C} 两个 group');
      assert.strictEqual(gp.purged_rows, 3, '训练集应剔除 A×2 + C×1 共 3 行');
      assert.strictEqual(gp.holdout_ungrouped, 0, '本例留出段没有空 group');
      assert.ok(/^ds_/.test(a.spec.data_scan.dataset_id), '产物应带数据集指纹');
    });
    await checkAsync('真跑 finetune：group_key 为空的行不会被 purge 绕过', () => {
      const cols = 'industry,goal,channel,creative,adunit,os,ctag,bid,hour,crowd,freq,camp_ctr,cre_ctr,pub_ctr,dow,pub_adnet,clicked,converted,provenance,group_key';
      const mk = (g) => 'g,CPM,display,banner,au1,ios,t1,2,3,2,0.3,0.2,0.1,0.1,3,2,' + (g === 'A' ? '1,0' : '0,0')
        + ',real-db-reallog,' + g;
      // 训练行 0..3 的 group = A, B, <空>, C；留出段 4..5 = A, <空>
      const rows = [mk('A'), mk('B'), mk(''), mk('C'), mk('A'), mk('')];
      const csv = write('purge_empty.csv', [cols].concat(rows).join('\n'));
      const out = path.join(tmp, 'purge_empty.esmm.json');
      const r = spawnSync(process.execPath, ['finetune.js', '--data', 'reallog', '--file', csv,
        '--holdout', '2', '--epochs', '1', '--out', out], { cwd: ML, encoding: 'utf8' });
      assert.strictEqual(r.status, 0,
        'exit=' + r.status + ' stderr=' + String(r.stderr || '').slice(0, 300));
      const gp = JSON.parse(fs.readFileSync(out, 'utf8')).spec.data_scan.group_purge;
      assert.strictEqual(gp.holdout_ungrouped, 1, '留出段应识别出 1 行空 group');
      assert.strictEqual(gp.holdout_groups, 1, '非空 group 只有 A');
      assert.strictEqual(gp.purged_rows, 2, '训练集应剔除 A×1 + 空×1 共 2 行');
      assert.ok(/留出段有 1 行 group_key 为空/.test(String(r.stderr || '')), '应明说空 group 的剔除原因');
    });
  } else {
    console.log('SKIP 训练侧新断言（ml-pipeline 不在位）');
  }

  try { fs.rmSync(tmp, { recursive: true, force: true }); } catch (e) {}

  console.log('\n===== 样本来源护栏 ' + pass + ' PASS / ' + fail + ' FAIL =====');
  process.exit(fail ? 1 : 0);
})();
