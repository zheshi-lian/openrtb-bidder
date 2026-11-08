#!/usr/bin/env node
/**
 * verify_doc_ssot.js —— 文档事实 SSOT 护栏（2026-11-09）
 * ---------------------------------------------------------------------------
 * 为什么要有这个文件（复盘「为什么反复修、反复冒问题」）：
 *   ① 此前 CORE 全部盯【代码】，0 个盯【文档】。BP / 记分卡里的页数、套件数、
 *      DB 行数、7 天窗口值都是手写快照，写进去那一刻就开始过期，而漂移
 *      不会让任何回归变红 —— 只能靠人肉走查，所以每次来问都能"又发现一批"。
 *   ② 修复时若只凭一处注释推断、不回查真源，会把对的改成错的：
 *      `bid_bid_log`（报价表，含 won）曾被当成 typo 改成 `bid_req_log`（请求分母表）。
 *   ③ 状态词没有受控分层：「机制在位 / 接线完成 / 默认关 / shadow / 运行时可用 /
 *      签收投产」混用，读者会把「5/5 在位」读成「能力可用」。
 *
 * 本护栏把【不易变的静态事实】绑到代码真源，把【已证伪的说法】列为禁用词，
 * 把【写死的滚动数字】列为禁用模式。滚动业务数字一律改成指针 + 复核日期。
 *
 * 纪律：纯本地只读 —— 不连 DB、不联网、不写任何文件、不改全局状态。
 *       新增附录指针时同步在 POINTERS 里加一行；文件被删/改名会立刻红。
 */
'use strict';
const fs = require('fs');
const path = require('path');
const ROOT = path.join(__dirname, '..');

let pass = 0, fail = 0;
function ok(name, cond, detail) {
  if (cond) { pass++; console.log('PASS  ' + name + (detail ? '  — ' + detail : '')); }
  else { fail++; console.log('FAIL  ' + name + (detail ? '  — ' + detail : '')); }
}
function read(rel) {
  try { return fs.readFileSync(path.join(ROOT, rel), 'utf8'); }
  catch (e) { return null; }
}

const bp = read('BP_AI_ERA.md') || '';
const mmp = read('mmp_hub.js') || '';
const mo = read('ml/multi_objective.js') || '';
const prior = read('ml/ltv_prior.js') || '';
const mb = read('model_baseline.js') || '';
const runner = read('scripts/run_regression.js') || '';

console.log('=== A. 已证伪说法 / 写死的滚动数字，禁止回潮 ===');
const FORBIDDEN = [
  ['ESMM 三塔', '实际是 CTR/CVR 双塔'],
  ['三塔在线 SGD', '实际是 LR 在线 SGD + 双塔留痕'],
  ['pLTV 价值塔', 'pLTV 是规则代理，不是塔'],
  ['UNIT_MISMATCH', '实际拒绝码是 UNIT_NOT_VALUE_PER_CONVERSION'],
  ['五家 S2S', 'mmp_hub.PROVIDERS 是 6 家'],
  ['582 行', '全文版行数滚动'],
  ['129 页', 'wiring_smoke 页面数滚动'],
  ['22/22 762', 'CORE 旧快照'],
  ['30 天 4,454', '4454 是近 14 天 billable'],
];
for (const [word, why] of FORBIDDEN) ok('A 禁用「' + word + '」', !bp.includes(word), why);

console.log('\n=== B. 静态事实必须与代码真源一致 ===');
// B1–B2 MMP 厂商数：PROVIDERS 共 7 键 = 六家 MMP S2S + 一个 skan 端点
// （skan 是 Apple 聚合回传，postback_only，不经过 MMP；曾把 7 误判成 6，护栏当场抓到）
const pm = mmp.match(/const PROVIDERS = \{[\s\S]*?\n\};/);
const pseg = pm ? pm[0] : '';
const providerN = (pseg.match(/^  [a-z][a-z0-9_]*: \{/gm) || []).length;
const MMP_KEYS = ['appsflyer', 'adjust', 'singular', 'kochava', 'tenjin', 'branch'];
ok('B1 六家 MMP S2S 都在 PROVIDERS 里',
  MMP_KEYS.every((k) => new RegExp('^  ' + k + ': \\{', 'm').test(pseg)), MMP_KEYS.join(','));
ok('B1b 第 7 个键是 skan 端点（不经过 MMP）',
  providerN === 7 && /^  skan: \{/m.test(pseg) && pseg.includes('postback_only: true'),
  'keys=' + providerN);
ok('B2 BP 写「六家 S2S」且不写「五家」', bp.includes('六家 S2S') && !bp.includes('五家 S2S'));

// B3–B4 竞价日志：bid_bid_log 才是逐条报价表，bid_req_log 是请求分母
ok('B3 BP 竞价全景写 bid_bid_log 且带 won 标志',
  bp.includes('bid_bid_log') && bp.includes('won'));
ok('B4 BP 同时写 bid_req_log（请求分母）', bp.includes('bid_req_log'));

// B5–B7 先验单位闸的拒绝码与常量（曾出现「文档写 UNIT_MISMATCH、代码是另一个码」）
ok('B5 代码拒绝码 = UNIT_NOT_VALUE_PER_CONVERSION',
  mo.includes("info.refused = 'UNIT_NOT_VALUE_PER_CONVERSION'"));
ok('B6 BP 拒绝码与代码一致', bp.includes('UNIT_NOT_VALUE_PER_CONVERSION') && !bp.includes('UNIT_MISMATCH'));
ok('B7 单位常量在 ltv_prior.js 且 BP 引用',
  prior.includes('UNIT_VALUE_PER_CONVERSION') && bp.includes('UNIT_VALUE_PER_CONVERSION'));

// B8 生产评测指标：读 production.eval.json，不信任文档里手抄的数字
let ev = {};
try { ev = JSON.parse(read('models/production.eval.json') || '{}'); } catch (e) { ev = {}; }
const em = ev.metrics || {};
for (const k of ['auc_ctr', 'auc_cvr', 'ece_ctr_calibrated']) {
  ok('B8 eval.' + k + ' 出现在 BP', typeof em[k] === 'number' && bp.includes(String(em[k])), String(em[k]));
}
ok('B9 BP 指向 production.eval.json 作为真源', bp.includes('production.eval.json'));

// B10 路由 parity 与基线
let rb = {};
try { rb = JSON.parse(read('scripts/route_baseline.json') || '{}'); } catch (e) { rb = {}; }
ok('B10 路由 parity 数字与 route_baseline.count 一致',
  Number(rb.count) > 0 && bp.includes(rb.count + '/' + rb.count), 'count=' + rb.count);

// B11 CORE 套件数：加/删套件而不同步 BP 就会红（本护栏自身也在 CORE 里）
const cm = runner.match(/const CORE = \[[\s\S]*?\n\];/);
const coreN = cm ? (cm[0].match(/\{ f: '/g) || []).length : 0;
ok('B11 CORE 套件数可解析且 > 0', coreN > 0, 'core=' + coreN);
ok('B12 BP 的 CORE 套件数与真源一致', coreN > 0 && bp.includes(coreN + '/' + coreN));

// B13 神经通道形状与双塔口径
ok('B13 model_baseline 神经通道 = 9 稠密 / 7 稀疏',
  /nDense:\s*9/.test(mb) && /nSparse:\s*7/.test(mb));
ok('B14 BP 写双塔且引用 7 稀疏 + 9 稠密',
  bp.includes('双塔') && bp.includes('7 稀疏 + 9 稠密'));

console.log('\n=== C. 状态分层与误述防护 ===');
ok('C1 BP 保留四层判定（机制/接线/运行时/签收）',
  ['机制在位', '接线完成', '运行时可用', '能力签收投产'].every((s) => bp.includes(s)));
ok('C2 BP 声明 production_ready=false', bp.includes('production_ready=false'));
ok('C3 BP 写明 CORE 全绿 ≠ 模型可投产',
  bp.includes('CORE 全绿') && bp.includes('不代表模型可投产'));
ok('C4 第三塔标注「还没有可训练的数据」',
  bp.includes('第三塔') && bp.includes('还没有可训练的数据'));
ok('C5 默认解码仍是 mean 的校准句在位', bp.includes('默认解码仍是'));
ok('C6 出价口径 Tweedie mean 的校准句在位', bp.includes('Tweedie mean'));
ok('C7 4.369× 标注为离线评估口径', bp.includes('离线评估口径'));
ok('C8 近期窗口 5%~20% 的约束在位', bp.includes('5%~20%'));

console.log('\n=== D. 文档指针必须指向真实存在的文件 ===');
const POINTERS = [
  'BP_AI_ERA_v11.2_full.md',
  'docs/dev-requirements-2026-11.md',
  'docs/retarget-verify-plan.md',
  'docs/utm-playbook.md',
  'docs/agent-ad-protocol-rfc.md',
  'docs/ai-task-product.md',
  'docs/ai-era-platform-requirements.md',
  'docs/competitive-agent-landscape-2026-11.md',
  'docs/walkthrough-value-coverage-2026-11-03.md',
  'docs/AppLinkOS-引擎架构总览-20261108.md',
  'docs/release-gates-requirements-2026-11-08.md',
  'public/product-spec.html',
  'scripts/verify_doc_ssot.js',
  'ml/esmm_core.js',
  'ml/feature_contract.js',
  'ml/neural_runtime.js',
  'models/production.eval.json',
  'scripts/route_baseline.json',
];
for (const p of POINTERS) ok('D 指针存在 ' + p, fs.existsSync(path.join(ROOT, p)));

console.log('\n' + '='.repeat(56));
console.log(`  结果: ${pass} PASS / ${fail} FAIL`);
if (fail) process.exit(1);
