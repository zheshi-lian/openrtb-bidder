#!/usr/bin/env node
'use strict';
/**
 * verify_feature_contract.js —— 神经塔特征契约 / 仓库边界护栏（CORE，纯本地）
 * ============================================================================
 * 2026-11-08 架构收口后必须恒成立的不变式：
 *   ① 在线推理只 require bidder 仓库内的模块（单独 clone 本仓库部署不得静默回落 LR）；
 *   ② ml/esmm_core.js 是 ml-pipeline/core/ml.js 的逐字快照，前向数学不许漂移；
 *   ③ 训练侧 19 列归一规则与在线侧 feature_contract 一致（修掉旧 normDense 只认三列的 skew）；
 *   ④ 生产权重 spec 的每一列都能被契约归一，且 buildRow 真的能提供这些列；
 *   ⑤ 训练脚本不许直写 production.esmm.json，必须走候选目录 + 门禁 + 签收。
 *
 * 跨仓库校验在 ml-pipeline 不在位时明确 SKIP（CI 单仓库模式），绝不假装验过。
 * 用法: node scripts/verify_feature_contract.js
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const ROOT = path.join(__dirname, '..');
const ML_PIPELINE = path.resolve(ROOT, '..', 'ml-pipeline');
const read = (f) => { try { return fs.readFileSync(f, 'utf8'); } catch (e) { return ''; } };
const sha = (f) => crypto.createHash('sha256').update(fs.readFileSync(f)).digest('hex');
let P = 0, F = 0, S = 0;
function ok(name, cond, extra) {
  if (cond) { P++; console.log('PASS ' + name); }
  else { F++; console.log('FAIL ' + name + (extra ? '  → ' + String(extra).slice(0, 220) : '')); }
}
function skip(name, why) { S++; console.log('SKIP ' + name + '  → ' + why); }

// ── 1. 仓库内文件齐全 ────────────────────────────────────────────────────
const contract = require('../ml/feature_contract');
const runtime = require('../ml/neural_runtime');
ok('C1 契约 / 内核快照 / 运行时都在仓库内',
  ['ml/feature_contract.js', 'ml/esmm_core.js', 'ml/neural_runtime.js']
    .every(f => fs.existsSync(path.join(ROOT, f))));
ok('C2 契约声明 9 个 v2 稠密 + 10 个 AI 稠密 = 19',
  contract.DENSE_V2.length === 9 && contract.AI_DENSE.length === 10 && contract.DENSE_V3.length === 19);
ok('C3 稀疏字段 v2=7 / v3=9',
  contract.SPARSE_FIELDS_V2.length === 7 && contract.SPARSE_FIELDS_V3.length === 9);

// ── 2. 归一规则真跑（防止规则被改坏）─────────────────────────────────────
const n = contract.normDense;
ok('C4 bid/hour/crowd 归一正确',
  Math.abs(n('bid', 5) - 0.5) < 1e-9 && Math.abs(n('hour', 12) - 0.5) < 1e-9
    && Math.abs(n('crowd', 2) - 0.4) < 1e-9);
ok('C5 历史表现 4 列不再是恒 0（旧在线实现的核心 bug）',
  ['freq', 'camp_ctr', 'cre_ctr', 'pub_ctr'].every(c => n(c, 0.4) === 0.4));
ok('C6 dow / pub_adnet 归一正确',
  Math.abs(n('dow', 3) - 3 / 7) < 1e-9 && Math.abs(n('pub_adnet', 2) - 0.4) < 1e-9);
ok('C7 AI 稠密 10 列都有非平凡归一',
  contract.AI_DENSE.every(c => Number.isFinite(n(c, 3)))
    && Math.abs(n('ai_turn', 20) - 1) < 1e-9
    && Math.abs(n('ai_dur', 1800) - 1) < 1e-9
    && Math.abs(n('ai_dur', 3600) - 1) < 1e-9);
ok('C8 非有限值与未知列回落 0',
  n('freq', 'abc') === 0 && n('unknown_col', 5) === 0 && n('ai_depth', 2) === 0);

// ── 3. 生产权重 spec ↔ 契约 ↔ buildRow 三者对齐 ─────────────────────────
const artifact = JSON.parse(read(path.join(ROOT, 'models', 'production.esmm.json')) || '{}');
const spec = artifact.spec || {};
ok('C9 权重 spec 的 denseCols 与契约 v2 完全一致',
  JSON.stringify(spec.denseCols) === JSON.stringify(contract.DENSE_V2),
  JSON.stringify(spec.denseCols));
ok('C10 权重 spec 的 fields 与契约稀疏字段一致',
  JSON.stringify(spec.fields) === JSON.stringify(contract.SPARSE_FIELDS_V2),
  JSON.stringify(spec.fields));
ok('C11 没有无法归一的稠密列', contract.unsupportedOf(spec).length === 0,
  contract.unsupportedOf(spec).join(','));
const bridge = read(path.join(ROOT, 'ml', 'neural_bridge.js'));
ok('C12 buildRow 真的提供 9 个稠密列',
  contract.DENSE_V2.every(c => new RegExp('\\b' + c + '\\s*:').test(bridge)));
ok('C13 buildRow 真的提供 7 个稀疏列',
  contract.SPARSE_FIELDS_V2.every(c => new RegExp('\\b' + c + '\\s*:').test(bridge)));

// ── 4. 在线推理真跑：dense 不再恒 0，predict 输出有限 ───────────────────
const row = {
  industry: 'game', goal: 'CPM', channel: 'display', creative: 'banner',
  adunit: 'au_test', os: 'ios', ctag: 'tag',
  bid: 2, hour: 13, crowd: 2, freq: 0.4, camp_ctr: 0.3, cre_ctr: 0.2,
  pub_ctr: 0.1, dow: 3, pub_adnet: 2,
};
const t = runtime.translateRow(spec, row);
ok('C14 translateRow dense 长度 = spec.nDense', t.dense.length === spec.nDense, t.dense.length);
ok('C15 后 6 个稠密列全部非 0（旧实现恒 0）',
  t.dense.slice(3).every(v => Number.isFinite(v) && v !== 0), JSON.stringify(t.dense));
ok('C16 sparse 长度 = spec.nSparse', t.sparse.length === spec.nSparse, t.sparse.length);
try {
  const p = runtime.predict(path.join(ROOT, 'models', 'production.esmm.json'), row);
  ok('C17 predict 输出有限 CTR/CVR',
    Number.isFinite(p.ctr) && Number.isFinite(p.cvr), JSON.stringify(p));
} catch (e) { ok('C17 predict 输出有限 CTR/CVR', false, e.message); }
ok('C18 运行时契约版本可观测', typeof runtime.CONTRACT_VERSION === 'string'
  && runtime.CONTRACT_VERSION === contract.CONTRACT_VERSION);

// ── 5. 运行时零跨仓库 require ───────────────────────────────────────────
const onlineFiles = ['ml/neural_bridge.js', 'ml/neural_runtime.js', 'ml/esmm_core.js',
  'ml/feature_contract.js', 'eval_harness.js', 'server.js'];
const crossRequire = /require\(\s*['"][^'"]*(?:\.\.\/)+(?:marketing-agent|ml-pipeline)[^'"]*['"]\s*\)/;
ok('C19 在线链路无跨仓库字面量 require',
  !onlineFiles.some(f => crossRequire.test(read(path.join(ROOT, f)))),
  onlineFiles.filter(f => crossRequire.test(read(path.join(ROOT, f)))).join(','));
ok('C20 neural_bridge 只加载仓库内运行时',
  /require\('\.\/neural_runtime'\)/.test(bridge));
ok('C21 eval_harness 默认指向仓库内运行时，且无本机绝对路径',
  /ml['"],\s*['"]neural_runtime\.js/.test(read(path.join(ROOT, 'eval_harness.js')))
    && !/d:\/训练数据/.test(read(path.join(ROOT, 'eval_harness.js'))));

// ── 6. 训练产物不得直写生产权重 ─────────────────────────────────────────
const pkg = read(path.join(ROOT, 'package.json'));
ok('C22 npm scripts 不含 --out models/production.esmm.json',
  !/--out\s+models\/production\.esmm\.json/.test(pkg));
ok('C23 finetune:real 输出到候选目录',
  /finetune:real[\s\S]{0,500}--out\s+models\/candidates\//.test(pkg));
ok('C24 候选入栏 producer 在位且带门禁',
  /checkCandidate\(wp, ep\)/.test(read(path.join(ROOT, 'scripts', 'promote_candidate.js'))));

// ── 7. 跨仓库可选校验（CI 单仓库时 SKIP，不假装验过）───────────────────
const trainPre = path.join(ML_PIPELINE, 'preprocess.js');
const trainCore = path.join(ML_PIPELINE, 'core', 'ml.js');
if (!fs.existsSync(trainPre) || !fs.existsSync(trainCore)) {
  skip('C25/C26 训练侧源码比对 + 内核快照哈希', 'ml-pipeline 独立仓库不在位（单仓库/CI 模式）');
} else {
  const pre = read(trainPre);
  ok('C25 训练侧稠密列定义与契约一致',
    /const REAL_DENSE = \[[^\]]*'bid', 'hour', 'crowd', 'freq', 'camp_ctr', 'cre_ctr', 'pub_ctr', 'dow', 'pub_adnet'\]/.test(pre)
      && /REAL_DENSE_V3 = REAL_DENSE\.concat\(AI_DENSE\)/.test(pre)
      && /const AI_DENSE = \[[^\]]*'ai_intent'\]/.test(pre));
  ok('C26 训练侧归一分支的关键公式与契约一致',
    /if \(col === 'pub_adnet'\) return Math\.max\(0, Math\.min\(1, x \/ 5\)\)/.test(pre)
      && /if \(col === 'ai_units'\) return \(x % 5\) \/ 4/.test(pre)
      && /if \(col === 'dow'\) return \(x % 7\) \/ 7/.test(pre));
  ok('C27 esmm_core.js 是训练侧内核的逐字快照',
    sha(path.join(ROOT, 'ml', 'esmm_core.js')) === sha(trainCore),
    '快照哈希不一致：整体重新 vendor，不要手改快照');

  // C32 升级包兼容性：训练侧【现在】会产出什么 spec，必须与线上生产权重逐项一致。
  // 只比 nDense/nSparse 不够 —— 槽位顺序变了 embedding 就错位，不报错、只让排序变随机。
  // 2026-11-09 实测教训：models/reallog_finetuned.esmm.json 是 3 稠密 + 4 稀疏的旧档位产物，
  // 与线上 9+7 直接错位，AUC(CTR)=0.5065（随机）。代价是这条断言必须盯住「默认档位」而不是源码字面量。
  try {
    const savedV1 = process.env.REALLOG_V1, savedV3 = process.env.REALLOG_V3;
    delete process.env.REALLOG_V1; delete process.env.REALLOG_V3;   // 强制默认档位（v2）
    const preMod = require(trainPre);
    const fresh = preMod.SPECS.reallog();
    if (savedV1 !== undefined) process.env.REALLOG_V1 = savedV1;
    if (savedV3 !== undefined) process.env.REALLOG_V3 = savedV3;
    const diffs = [];
    for (const k of ['nDense', 'nSparse']) {
      if (Number(fresh[k]) !== Number(spec[k])) diffs.push(k + ': 训练侧 ' + fresh[k] + ' ≠ 线上 ' + spec[k]);
    }
    for (const k of ['fields', 'denseCols']) {
      if (JSON.stringify(fresh[k]) !== JSON.stringify(spec[k])) {
        diffs.push(k + ' 槽位顺序不一致: 训练侧 ' + JSON.stringify(fresh[k]) + ' ≠ 线上 ' + JSON.stringify(spec[k]));
      }
    }
    ok('C32 训练侧默认档位产出的 spec 与线上生产权重逐项一致', diffs.length === 0, diffs.join('; '));
    ok('C32b 训练侧超参与生产权重一致（embedDim / hidden）',
      Number(fresh.embedDim) === Number(spec.embedDim)
        && JSON.stringify(fresh.hidden) === JSON.stringify(spec.hidden),
      '训练侧 ' + fresh.embedDim + '/' + JSON.stringify(fresh.hidden)
        + ' ≠ 线上 ' + spec.embedDim + '/' + JSON.stringify(spec.hidden));
  } catch (e) {
    ok('C32 训练侧默认档位产出的 spec 与线上生产权重逐项一致', false, e && e.message);
  }

  // C33 来源判定内核必须是训练侧的【逐字快照】（2026-11-15）：两个独立仓库不能互相 require，
  // 与其各写一份再比常量，不如按 esmm_core 的老办法 vendor 一整份，用 sha256 整体比对 ——
  // 取值、扫描、指纹、data_scan 形状任何一处改动都会立刻变红。
  const trainProv = path.join(ML_PIPELINE, 'provenance.js');
  const coreProv = path.join(ROOT, 'ml', 'provenance_core.js');
  if (!fs.existsSync(trainProv)) {
    skip('C33 来源判定内核是训练侧逐字快照', 'ml-pipeline/provenance.js 不在位（旧版训练仓库）');
  } else {
    ok('C33 ml/provenance_core.js 是 ml-pipeline/provenance.js 的逐字快照',
      fs.existsSync(coreProv) && sha(coreProv) === sha(trainProv),
      '快照哈希不一致：整体重新 vendor，不要手改快照');
  }
}

// ── 8. CORE 单仓库下限：所有护栏只靠本仓库就能跑 ───────────────────────
const rr = read(path.join(ROOT, 'scripts', 'run_regression.js'));
const corePart = rr.split(/\/\/ ── OPTIONAL/)[0] || rr;
const coreFiles = (corePart.match(/f:\s*'([^']+\.js)'/g) || []).map(s => s.match(/'([^']+)'/)[1]);
const badCore = coreFiles.filter(f => {
  const p = path.join(ROOT, f);
  return fs.existsSync(p) && crossRequire.test(read(p));
});
ok('C28 CORE 套件无跨仓库字面量 require', coreFiles.length > 10 && badCore.length === 0,
  badCore.join(','));
function walkJs(dir, out) {
  let entries = [];
  try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch (e) { return out; }
  for (const e of entries) {
    if (['node_modules', '_archive', 'vendor', '.git', 'sites'].indexOf(e.name) >= 0 || e.name.startsWith('.')) continue;
    const p = path.join(dir, e.name);
    if (e.isDirectory()) walkJs(p, out);
    else if (e.name.endsWith('.js')) out.push(p);
  }
  return out;
}
const absPathHits = walkJs(ROOT, []).filter(p => /[dD]:[\\/]训练数据/.test(read(p)));
ok('C29 运行时/工具 JS 已无本机绝对路径（归档镜像除外）', absPathHits.length === 0,
  absPathHits.slice(0, 5).map(p => path.relative(ROOT, p)).join(','));
ok('C30 标量 LTV 先验在仓库内，且运行时优先本地副本',
  fs.existsSync(path.join(ROOT, 'models', 'ltv_prior.game.json'))
    && /LOCAL_PRIOR/.test(read(path.join(ROOT, 'ml', 'ltv_prior.js')))
    && /LOCAL_ARTIFACT/.test(read(path.join(ROOT, 'scripts', 'verify_ltv_prior.js'))));
// 真跑 standalone 分支：CI 单仓库时 ltv_head 真跑段必须显式 SKIP，不能静默失败或假装全绿。
try {
  const { spawnSync } = require('child_process');
  const r = spawnSync(process.execPath, ['scripts/verify_ltv_head.js'], {
    cwd: ROOT, encoding: 'utf8', timeout: 40000,
    env: Object.assign({}, process.env, { LTV_HEAD_STANDALONE: '1' }),
  });
  const out = String((r.stdout || '') + (r.stderr || ''));
  ok('C31 单仓库 SKIP 分支真跑可过且显式标注',
    r.status === 0 && /STANDALONE_SKIP:/.test(out) && !/^\s*FAIL/m.test(out),
    (out.split('\n').slice(-2).join(' | ')).slice(0, 160));
} catch (e) { ok('C31 单仓库 SKIP 分支真跑可过且显式标注', false, e.message); }

console.log('\n结果: ' + P + ' PASS / ' + F + ' FAIL / ' + S + ' SKIP');
process.exit(F ? 1 : 0);
