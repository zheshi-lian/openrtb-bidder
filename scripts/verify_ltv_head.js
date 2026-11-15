/**
 * verify_ltv_head.js —— pLTV head 与金额标签专项回归（CORE / 纯本地）
 * ===========================================================================
 * 不依赖 8080、DB、外网。真跑 ml-pipeline/ltv_head.js 的训练器：
 *   A 标签路由：右删失样本不进主标签训练；零金额转化不当 LTV=0 学
 *   B ZILN / Tweedie：重尾标签可学、全零标签不发散、输出有限
 *   C 物理隔离：产物不含 head_ctr/head_cvr，shadow=true / live=false，禁用于账单赔付
 *   D 门禁：留出不足或没有排序增益时 gate.pass=false
 *   E CLI 端到端：临时合成 CSV → 产物 JSON → 断言，随后清理
 *   F 静态口径：export_reallog.js 新列、点击率统计修复、preprocess 特征定义复用、BP §5.6 结论
 * 运行：node scripts/verify_ltv_head.js
 */
'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');

const ROOT = path.join(__dirname, '..');
const ML = path.join(__dirname, '..', '..', 'ml-pipeline');
// 跨仓库依赖：ml-pipeline 是独立仓库（根仓库 .gitignore 用 * 忽略整个 AI广告/）。
// 2026-11-08：CI 只 checkout bidder 一个仓库，旧写法 exit(2) 会让 CORE 恒红且原因难懂。
// 改为显式 STANDALONE_SKIP：真跑 A–E 段跳过，但仓库内静态口径仍断言，runner 会在总结里
// 明示「有 N 个套件跳过真跑段」，绝不把 SKIP 伪装成全绿。
const ML_FILES = ['ltv_head.js', 'preprocess.js'];
// LTV_HEAD_STANDALONE=1 可显式模拟单仓库布局（用于验证 SKIP 分支与 CI 的 runner 口径）。
const STANDALONE = process.env.LTV_HEAD_STANDALONE === '1'
  || ML_FILES.some(f => !fs.existsSync(path.join(ML, f)));
let LTV = null, PRE = null;
if (STANDALONE) {
  let pass = 0, fail = 0;
  const chk = (n, c) => {
    if (c) { pass++; console.log('PASS ' + n + '（standalone 静态口径）'); }
    else { fail++; console.log('FAIL ' + n); }
  };
  const txt = (f) => { try { return fs.readFileSync(path.join(ROOT, f), 'utf8'); } catch (e) { return ''; } };
  chk('特征契约在仓库内', fs.existsSync(path.join(ROOT, 'ml', 'feature_contract.js')));
  chk('ESMM 推理内核快照在仓库内', fs.existsSync(path.join(ROOT, 'ml', 'esmm_core.js')));
  chk('在线推理运行时在仓库内', fs.existsSync(path.join(ROOT, 'ml', 'neural_runtime.js')));
  chk('export_reallog 仍写金额标签列', /revenue/.test(txt('export_reallog.js')));
  chk('pLTV 规则版仍禁用账单/赔付', /forbidden_use/.test(txt('ltv_model.js')));
  console.log('STANDALONE_SKIP: ml-pipeline 独立仓库不在位，A–E 段 pLTV 训练器真跑未执行；'
    + '完整验收请在同级目录放好 ml-pipeline 后重跑 CORE。');
  console.log('结果: ' + pass + ' PASS / ' + fail + ' FAIL（真跑段未执行）');
  process.exit(fail ? 1 : 0);
}
LTV = require(path.join(ML, 'ltv_head.js'));
PRE = require(path.join(ML, 'preprocess.js'));

let P = 0, F = 0;
function ok(name, cond, extra) {
  if (cond) { P++; console.log('PASS ' + name); }
  else { F++; console.log('FAIL ' + name + (extra ? '  → ' + String(extra).slice(0, 220) : '')); }
}
const read = (f) => fs.readFileSync(f, 'utf8');
const has = (f, s) => fs.existsSync(f) && read(f).indexOf(s) >= 0;

// ── 合成带金额标签的样本：一个连续的「用户价值潜变量」同时驱动付费概率与金额 ──
// 关键：信号必须【单调可学】。旧版把付费绑死在 i%5===0，与 bid 形成 U 型关系
// （bid=0.5 与 3.0 都付费，中间档全不付费），线性 head 无论怎么训都学不出排序，
// 实测 spearman=-0.10 —— 那是测试数据构造错误，不是模型 bug。
// 这里用 camp_ctr（计划历史转化表现）承载与付费倾向单调的信号，金额走对数正态重尾，
// 仍保持约 20% 付费率与末尾 40 行右删失，让 B3/D1 的门禁断言是【真跑出来】的。
function makeRows(n) {
  const cols = LTV.featureCols();
  const rows = [];
  for (let i = 0; i < n; i++) {
    const u = ((i * 37) % 101) / 101;             // 0~1 确定性潜变量，101 为质数
    const paid = u > 0.8;                          // 约 20% 付费
    const bid = 0.5 + (i % 10) * 0.5;
    const quality = (0.08 + 0.88 * u).toFixed(3);
    const y = paid ? Math.exp(1.0 + 1.6 * u + ((i * 17) % 13) * 0.12) : 0;
    const r = {};
    for (const c of cols.dense) {
      r[c] = c === 'bid' ? bid.toFixed(2)
        : c === 'camp_ctr' ? quality
        : c === 'hour' ? String(i % 24) : '0';
    }
    for (const c of cols.sparse) r[c] = c === 'creative' ? 'A' : 'tools';
    r.clicked = paid ? '1' : '0';
    r.converted = paid ? '1' : '0';
    r.ltv_d7 = y.toFixed(2); r.ltv_d30 = y.toFixed(2); r.ltv_d180 = y.toFixed(2);
    r.ltv_horizon_days = '7';
    r.ltv_censored = i >= n - 40 ? '1' : '0';
    r.provenance = 'real-public';
    rows.push(r);
  }
  return { rows, cols };
}
function csvOf(rows, cols) {
  const header = cols.dense.concat(cols.sparse, ['clicked', 'converted',
    'ltv_d7', 'ltv_d30', 'ltv_d180', 'ltv_horizon_days', 'ltv_censored', 'provenance']);
  const lines = [header.join(',')];
  for (const r of rows) lines.push(header.map(h => r[h] != null ? r[h] : '').join(','));
  return lines.join('\n') + '\n';
}

(function main() {
  const { rows, cols } = makeRows(400);

  // ══════════ A · 标签路由 ══════════
  const u = LTV.usableSamples(rows, 'ltv_d7');
  ok('A1 右删失样本被显式剔除（不是自动切换）', u.samples.length === 360 && u.censored === 40,
    JSON.stringify({ usable: u.samples.length, censored: u.censored }));
  const zeros = u.samples.filter(s => s.y === 0).length;
  ok('A2 零金额转化保留为 y=0 而不被丢弃（不把无收入样本剔除）',
    u.samples.every(s => s.y >= 0) && zeros > u.samples.length / 2 && zeros + u.samples.filter(s => s.y > 0).length === u.samples.length,
    JSON.stringify({ zeros, usable: u.samples.length }));
  ok('A3 标签金额为正数且单位未经二次缩放', u.samples.some(s => s.y > 1 && s.y < 1e6));
  ok('A4 特征列与 ctr/cvr 训练同源（复用 preprocess 定义）',
    typeof PRE.normDense === 'function' && typeof PRE.realDenseCols === 'function'
    && cols.dim === cols.dense.length + 64);

  // ══════════ B · 损失与训练 ══════════
  const x = LTV.rowToX(u.samples[0].row, cols);
  ok('B1 特征向量维度正确且无 NaN', x.length === cols.dim && x.every(v => Number.isFinite(v)), x.length);
  const rZ = LTV.train(u.samples, { holdout: 60, epochs: 6, lr: 0.02, loss: 'ziln' });
  ok('B2 ZILN 训练不发散（loss/MAE 有限）', Number.isFinite(rZ.metrics.train.mae) && Number.isFinite(rZ.metrics.holdout.mae),
    JSON.stringify(rZ.metrics));
  ok('B3 ZILN 学到重尾金额排序（Spearman > 常数 baseline）',
    rZ.metrics.holdout.spearman > 0.02, JSON.stringify(rZ.metrics.holdout));
  const zeroSamples = u.samples.map(s => ({ row: s.row, y: 0 })).slice(0, 120);
  const r0 = LTV.train(zeroSamples, { holdout: 40, epochs: 3, lr: 0.02, loss: 'ziln' });
  const f0 = LTV.forward(r0.model, LTV.rowToX(zeroSamples[0].row, r0.cols));
  ok('B4 全零标签不发散且付费概率被压低', Number.isFinite(f0.pred) && f0.p < 0.5, JSON.stringify(f0));
  const rT = LTV.train(u.samples, { holdout: 60, epochs: 4, lr: 0.02, loss: 'tweedie' });
  ok('B5 Tweedie 对照分支可训练且不发散',
    Number.isFinite(rT.metrics.train.mae) && rT.loss === 'tweedie', JSON.stringify(rT.metrics.train));
  const g = LTV.gradients(LTV.initModel(cols.dim, 30), LTV.forward(LTV.initModel(cols.dim, 30), x), x, 25, 'ziln');
  ok('B6 ZILN 正样本对 mu/sigma 都有梯度（非零标签真的被监督）',
    Number.isFinite(g.l) && g.gM !== 0 && g.gS !== 0, JSON.stringify(g));
  // 2026-11-07 修掉的三个真 bug，各留一条断言，防止以后被"顺手改回去"
  const init = LTV.initModel(cols.dim, { logMean: 2.5, logStd: 0.7 });
  ok('B7 ZILN 的 mu/sigma 按对数金额矩初始化（不是 log(算术均值)）',
    Math.abs(init.bM - 2.5) < 1e-9 && Math.abs(init.bS - Math.log(0.7)) < 1e-9,
    JSON.stringify({ bM: init.bM, bS: init.bS }));
  const mWide = LTV.initModel(cols.dim, { logMean: 3, logStd: 0.6 });
  mWide.bS = 99;                                    // 模拟 σ 失控
  const fWide = LTV.forward(mWide, x);
  ok('B8 sigma 封顶，E[LTV] 不会被顶到 1e9 上限而淹没排序',
    fWide.sigma <= Math.E + 1e-9 && fWide.pred < 1e7 && Number.isFinite(fWide.pred),
    JSON.stringify(fWide));
  const evT = LTV.evaluate(rT.model, rT.cols, u.samples.slice(-60), 'tweedie');
  const evZ = LTV.evaluate(rT.model, rT.cols, u.samples.slice(-60), 'ziln');
  ok('B9 Tweedie 评估取 exp(mu)，与 ZILN 的 p×exp(mu) 口径不同',
    Number.isFinite(evT.mae) && Number.isFinite(evZ.mae) && Math.abs(evT.mae - evZ.mae) > 1e-6,
    JSON.stringify({ tweedie: evT.mae, ziln: evZ.mae }));

  // ══════════ C · 与 ctr/cvr 两塔物理隔离 ══════════
  const art = LTV.buildArtifact(rZ, { horizon: 7, provenance: 'real-public' });
  const artJson = JSON.stringify(art);
  ok('C1 产物不含 head_ctr / head_cvr / 共享 embedding',
    !/head_ctr|head_cvr|embSparse|emb_sparse/.test(artJson));
  ok('C2 产物强制 shadow / 不在线', art.spec.shadow === true && art.spec.live === false);
  ok('C3 产物只允许预估/pacing/预算参考，禁止账单与赔付',
    art.spec.forbidden_use.indexOf('billing') >= 0 && art.spec.forbidden_use.indexOf('guarantee') >= 0);
  ok('C4 provenance 显式可审计', art.spec.provenance === 'real-public' && /horizon_days/.test(artJson));
  ok('C5 独立脚本不 require core/ml 的 buildESMM（无参数共享）',
    !/buildESMM|copyParamsInto|serializeModel/.test(read(path.join(ML, 'ltv_head.js'))));
  ok('C6 产物自带数据集来源（多个公开集实验被覆盖后仍可追溯）',
    art.spec.dataset === 'unspecified'
    && LTV.buildArtifact(rZ, { horizon: 7, provenance: 'real-public', dataset: 'avs_ltv.csv' }).spec.dataset === 'avs_ltv.csv');

  // ══════════ D · 门禁 ══════════
  ok('D1 有效样本上门禁通过', rZ.gate.pass === true, JSON.stringify(rZ.gate));
  const rSmall = LTV.train(u.samples.slice(0, 40), { holdout: 8, epochs: 2, lr: 0.02, loss: 'ziln' });
  ok('D2 留出样本不足时 gate.pass=false 并给出原因',
    rSmall.gate.pass === false && rSmall.gate.reasons.indexOf('HOLDOUT_TOO_SMALL') >= 0,
    JSON.stringify(rSmall.gate));
  const rNoHold = LTV.train(u.samples.slice(0, 50), { holdout: 0, epochs: 1, lr: 0.02, loss: 'ziln' });
  ok('D3 没有留出集时不许判通过', rNoHold.gate.pass === false && rNoHold.gate.reasons.indexOf('NO_HOLDOUT') >= 0,
    JSON.stringify(rNoHold.gate));

  // ══════════ E · CLI 端到端 ══════════
  const tmpCsv = path.join(os.tmpdir(), 'applink_verify_ltv_' + process.pid + '.csv');
  const tmpOut = path.join(os.tmpdir(), 'applink_verify_ltv_' + process.pid + '.json');
  const tmpMismatch = path.join(os.tmpdir(), 'applink_verify_ltv_mismatch_' + process.pid + '.csv');
  try {
    fs.writeFileSync(tmpCsv, csvOf(rows, cols));
    const stdout = execFileSync(process.execPath, [path.join(ML, 'ltv_head.js'),
      '--file', tmpCsv, '--horizon', '7', '--holdout', '60', '--epochs', '4',
      '--out', tmpOut, '--provenance', 'real-public'], { encoding: 'utf8' });
    const out = JSON.parse(fs.readFileSync(tmpOut, 'utf8'));
    ok('E1 CLI 产物可解析且标注 shadow/provenance',
      out.spec.shadow === true && out.spec.provenance === 'real-public' && out.spec.task === 'ltv');
    ok('E1b CLI 产物 dataset 默认取 CSV 文件名（不传 --dataset 也有来源）',
      out.spec.dataset === path.basename(tmpCsv), String(out.spec.dataset));
    ok('E2 CLI 剔除右删失样本', /右删失剔除 40/.test(stdout), stdout.split('\n')[0]);
    ok('E3 CLI 产物路径独立于 production 模型', !/production\.esmm\.json/.test(tmpOut));
    // E4：显式要求写 production 必须被拒（进程会 exit(2)，execFileSync 抛错属预期）
    let denied = '';
    try {
      denied = execFileSync(process.execPath, [path.join(ML, 'ltv_head.js'),
        '--file', tmpCsv, '--horizon', '7', '--out', 'models/production.esmm.json'],
        { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
    } catch (e) { denied = String((e && e.stderr) || ''); }
    ok('E4 拒绝写入 production（有防护）', /拒绝写入 production/.test(denied), denied.slice(0, 160));
    // E5：CSV 记录的主窗口与 --horizon 不一致必须拒绝，防止拿错删失标记训错窗口
    fs.writeFileSync(tmpMismatch, csvOf(rows, cols).replace(/,7,([01]),real-public/g, ',30,$1,real-public'));
    let mismatchErr = '';
    try {
      execFileSync(process.execPath, [path.join(ML, 'ltv_head.js'),
        '--file', tmpMismatch, '--horizon', '7', '--out', tmpOut],
        { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
    } catch (e) { mismatchErr = String((e && e.stderr) || ''); }
    ok('E5 标签窗口与 --horizon 不一致时被拒绝', /标签窗口不一致/.test(mismatchErr), mismatchErr.slice(0, 160));
  } catch (e) {
    const msg = String((e && e.stderr) || (e && e.message) || '');
    ok('E1 CLI 端到端执行', false, msg.slice(0, 200));
  } finally {
    for (const f of [tmpCsv, tmpOut, tmpMismatch]) { try { fs.unlinkSync(f); } catch (e) {} }
  }

  // ══════════ F · 静态口径 ══════════
  const exp = path.join(ROOT, 'export_reallog.js');
  ok('F1 导出侧含三档金额标签与右删失/来源列',
    has(exp, 'ltv_d7,ltv_d30,ltv_d180,ltv_horizon_days,ltv_censored,provenance'));
  ok('F2 导出侧只取 amount>0 的转化（0 金额不污染价值塔）', has(exp, "AND amount > 0"));
  ok('F3 新列追加在末尾，旧 readRealLog 按列名取值不受影响',
    has(path.join(ML, 'preprocess.js'), 'header.includes(col)'));
  ok('F4 点击率统计不再依赖 endsWith 猜列（追加新列后不会误报 0）',
    has(exp, 'clickCount') && !has(exp, "endsWith(',1,0')"));
  ok('F5 导出侧标注金额单位为元（不是 micros）', has(exp, '单位 = 元'));
  // 默认 --days 90 + 主窗口 180 会让全部样本被判右删失 → CSV 一行都训不了（实测），必须守住
  ok('F7 默认主标签窗口 7 天与默认回看 90 天配套',
    has(exp, "A['ltv-horizon'] || 7") && has(exp, 'DAYS < LTV_HORIZON'));
  const bp = path.join(ROOT, 'BP.md.backup');
  ok('F6 BP §5.6 已更新公开游戏 LTV 数据集结论',
    fs.existsSync(bp) && /Mobile Game LTV Forecasting Challenge/.test(read(bp)));

  // ══════════ G · 公开集跨域方法验证的边界（2026-11-07）══════════
  // UCI Online Retail II 只用来验证 ZILN/Tweedie 在真实重尾金额上的行为，
  // 绝不许把 retail 权重当成广告域 pLTV 塔。以下都是可跑的结构事实。
  const rcols = LTV.featureCols('retail');
  const acols = LTV.featureCols();
  ok('G1 retail 与 reallog 是两套不相交的特征空间',
    rcols.space === 'retail' && acols.space === 'reallog'
    && rcols.dense.every(c => !acols.dense.includes(c))
    && rcols.sparse.every(c => !acols.sparse.includes(c)),
    JSON.stringify({ retail: rcols.dense, reallog: acols.dense }));
  const rrow = {};
  for (const c of rcols.dense) rrow[c] = '0.42';
  for (const c of rcols.sparse) rrow[c] = 'mid';
  const rx = LTV.rowToX(rrow, rcols);
  ok('G2 retail 特征不被 reallog 归一化静默清零',
    rx.length === rcols.dim && rx.slice(0, rcols.dense.length).every(v => Math.abs(v - 0.42) < 1e-9),
    JSON.stringify(rx.slice(0, 3)));
  const rSamples = u.samples.slice(0, 120).map(s => ({ row: rrow, y: s.y }));
  const rRes = LTV.train(rSamples, { holdout: 40, epochs: 2, lr: 0.01, loss: 'ziln', featureSpace: 'retail' });
  const rArt = LTV.buildArtifact(rRes, { horizon: 30, provenance: 'real-public' });
  ok('G3 公开集产物标 domain=retail / 不可迁移 / 永远 shadow',
    rArt.spec.domain === 'retail' && rArt.spec.feature_space === 'retail'
    && rArt.spec.transferable === false && rArt.spec.shadow === true && rArt.spec.live === false
    && rArt.spec.forbidden_use.indexOf('transfer_to_reallog') >= 0,
    JSON.stringify(rArt.spec).slice(0, 220));
  ok('G4 公开集产物同样不含 ctr/cvr 塔权重',
    !/head_ctr|head_cvr|embSparse|emb_sparse/.test(JSON.stringify(rArt)));
  const headSrc = read(path.join(ML, 'ltv_head.js'));
  ok('G5 retail 域强制 real-public，不许伪装成自有回流',
    /retail 域强制 provenance=real-public/.test(headSrc)
    && /featureSpace === 'retail'/.test(headSrc));
  ok('G6 适配器输出固定 provenance=real-public',
    has(path.join(ML, 'tools/retail_ltv.py'), "'provenance': 'real-public'"));
  // G7：即使 CLI 显式伪造 provenance，产物也必须是 real-public
  const tmpRetail = path.join(os.tmpdir(), 'applink_verify_retail_' + process.pid + '.csv');
  const tmpRetailOut = path.join(os.tmpdir(), 'applink_verify_retail_' + process.pid + '.json');
  try {
    const rh = rcols.dense.concat(rcols.sparse,
      ['ltv_d7', 'ltv_d30', 'ltv_d180', 'ltv_horizon_days', 'ltv_censored', 'provenance']);
    const rl = [rh.join(',')];
    for (let i = 0; i < 120; i++) {
      const o = {};
      for (const c of rcols.dense) o[c] = ((i % 10) / 10).toFixed(2);
      for (const c of rcols.sparse) o[c] = i % 3 === 0 ? 'high' : 'low';
      const y = i % 4 === 0 ? (10 + i).toFixed(2) : '0';
      o.ltv_d7 = y; o.ltv_d30 = y; o.ltv_d180 = y;
      o.ltv_horizon_days = '30'; o.ltv_censored = '0'; o.provenance = 'real-public';
      rl.push(rh.map(h => o[h]).join(','));
    }
    fs.writeFileSync(tmpRetail, rl.join('\n') + '\n');
    execFileSync(process.execPath, [path.join(ML, 'ltv_head.js'),
      '--file', tmpRetail, '--horizon', '30', '--feature-space', 'retail',
      '--holdout', '40', '--provenance', 'real-db-reallog', '--out', tmpRetailOut],
      { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
    const rOut = JSON.parse(fs.readFileSync(tmpRetailOut, 'utf8'));
    ok('G7 显式伪造 provenance 也被强制为 real-public',
      rOut.spec.provenance === 'real-public' && rOut.spec.domain === 'retail'
      && rOut.spec.transferable === false && rOut.spec.live === false,
      JSON.stringify(rOut.spec).slice(0, 220));
  } catch (e) {
    ok('G7 显式伪造 provenance 也被强制为 real-public', false,
      String((e && e.stderr) || (e && e.message) || '').slice(0, 200));
  } finally {
    for (const f of [tmpRetail, tmpRetailOut]) { try { fs.unlinkSync(f); } catch (e) {} }
  }

  // ══════════ H · pLTV 未训练时，ROAS 出价必须被闸住 ══════════
  const RG = require(path.join(ROOT, 'roas_gate.js'));
  ok('H1 pltv_source 单一真源：只有 ROAS 标 prior_not_model',
    RG.pltvSourceOf('ROAS') === RG.PLTV_SOURCE_PRIOR
    && RG.pltvSourceOf('roas') === RG.PLTV_SOURCE_PRIOR
    && RG.pltvSourceOf('CPM') === 'none' && RG.pltvSourceOf('') === 'none');
  const adv = RG.assertGoalAllowed({ account: { t: 'advertiser' }, goal: 'ROAS' });
  ok('H2 广告主设 ROAS 被拒（403 ROAS_ADMIN_ONLY）',
    !adv.ok && adv.status === 403 && adv.error === RG.REASON_ADMIN
    && adv.pltv_source === RG.PLTV_SOURCE_PRIOR);
  const adm = RG.assertGoalAllowed({ account: { t: 'admin' }, goal: 'ROAS' });
  ok('H3 管理员未显式确认也被拒（409 ROAS_CONFIRM_REQUIRED）',
    !adm.ok && adm.status === 409 && adm.error === RG.REASON_CONFIRM);
  const admOk = RG.assertGoalAllowed({ account: { t: 'admin' }, goal: 'ROAS', confirm: 1 });
  ok('H4 管理员确认后放行，但明确不得用于赔付/结算',
    admOk.ok && admOk.gated && /不得用于赔付\/结算/.test(admOk.note || ''));
  ok('H5 PUT 只改预算（未传策略）不重复拦',
    RG.assertGoalAllowed({ account: { t: 'advertiser' }, goal: '' }).ok
    && RG.assertGoalAllowed({ account: { t: 'advertiser' }, goal: 'CPM' }).ok);
  const consoleSrc = read(path.join(ROOT, 'routes_advertiser_console.js'));
  const kernelSrc2 = read(path.join(ROOT, 'bid_kernel.js'));
  ok('H6 建计划/改计划/竞价响应三处都接了这道闸',
    (consoleSrc.match(/assertGoalAllowed\(/g) || []).length === 2
    && /pltv_source: roasGate\.pltvSourceOf\(/.test(kernelSrc2)
    && /const roasGate = require\('\.\/roas_gate'\)/.test(consoleSrc));

  // ══════════ I · 游戏域竞赛集：第三套独立空间 + provenance 硬闸 ══════════
  const gcols = LTV.featureCols('game');
  ok('I1 game 是第三套独立特征空间，列名不与 retail / reallog 重叠',
    gcols.space === 'game' && gcols.dense.length === LTV.GAME_DENSE.length
    && gcols.dense.every(c => /^gm_/.test(c))
    && LTV.RETAIL_DENSE.every(c => gcols.dense.indexOf(c) < 0)
    && cols.dense.every(c => gcols.dense.indexOf(c) < 0));
  const gArt = LTV.buildArtifact(
    { loss: 'ziln', cols: gcols, model: {}, metrics: {}, gate: { pass: false, reasons: [] } },
    { horizon: 180, provenance: 'competition-restricted',
      licenseNote: 'Kaggle 竞赛数据：仅离线方法验证' });
  ok('I2 game 产物 domain=game / 不可迁移 / 禁止回灌 reallog / 许可可审计',
    gArt.spec.domain === 'game' && gArt.spec.feature_space === 'game'
    && gArt.spec.transferable === false && gArt.spec.shadow === true
    && gArt.spec.live === false && gArt.spec.provenance === 'competition-restricted'
    && gArt.spec.forbidden_use.indexOf('transfer_to_reallog') >= 0
    && /竞赛/.test(gArt.spec.license_note));
  ok('I3 game 产物同样不含 ctr/cvr 塔权重',
    !/head_ctr|head_cvr|embSparse|emb_sparse/.test(JSON.stringify(gArt)));
  const gsrc = read(path.join(ML, 'tools/game_ltv.py'));
  ok('I4 适配器固定 competition-restricted，不冒充公开集或自有回流',
    gsrc.indexOf("PROVENANCE = 'competition-restricted'") >= 0);
  // 全量实测：149392 个连续块里 73928 个是重复 user_id；且块内标签恒定、块间不同，
  // 所以样本单位是「连续块」，user_id 不全局唯一。跳过重复块会丢掉一半玩家。
  ok('I9 适配器按连续块聚合，重复 user_id 的块各自成样本（不丢弃）',
    /绝不跳过重复 user_id 的块/.test(gsrc) && !/dup_groups/.test(gsrc));
  ok('I10 适配器校验块内标签恒定，不把不同玩家的标签混在一起',
    /块内标签必须恒定/.test(gsrc) && /样本单位假设不成立/.test(gsrc));
  ok('I5 训练器对所有非 reallog 空间都有 provenance 硬闸',
    /featureSpace !== 'reallog' && provenance === 'real-db-reallog'/.test(headSrc)
    && /不得标成 real-db-reallog/.test(headSrc));

  const tmpGame = path.join(os.tmpdir(), 'applink_verify_game_' + process.pid + '.csv');
  const tmpGameOut = path.join(os.tmpdir(), 'applink_verify_game_' + process.pid + '.json');
  const tmpNoGm = path.join(os.tmpdir(), 'applink_verify_nogm_' + process.pid + '.csv');
  try {
    const gh = gcols.dense.concat(gcols.sparse,
      ['ltv_d180', 'ltv_horizon_days', 'ltv_censored', 'provenance']);
    const gl = [gh.join(',')];
    for (let i = 0; i < 120; i++) {
      const o = {};
      for (const c of gcols.dense) o[c] = ((i % 10) / 10).toFixed(2);
      for (const c of gcols.sparse) o[c] = i % 3 === 0 ? 'a' : 'b';
      const y = i % 4 === 0 ? (10 + i).toFixed(2) : '0';
      o.ltv_d180 = y; o.ltv_horizon_days = '180'; o.ltv_censored = '0';
      o.provenance = 'competition-restricted';
      gl.push(gh.map(h => o[h]).join(','));
    }
    fs.writeFileSync(tmpGame, gl.join('\n') + '\n');
    fs.writeFileSync(tmpNoGm,
      'ltv_d180,ltv_horizon_days,ltv_censored,provenance\n0,180,0,competition-restricted\n');

    let forgeErr = '';
    try {
      execFileSync(process.execPath, [path.join(ML, 'ltv_head.js'),
        '--file', tmpGame, '--horizon', '180', '--feature-space', 'game',
        '--holdout', '40', '--provenance', 'real-db-reallog', '--out', tmpGameOut],
        { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
    } catch (e) { forgeErr = String((e && e.stderr) || ''); }
    ok('I6 game 显式伪造 real-db-reallog 被硬闸拒绝',
      /不得标成 real-db-reallog/.test(forgeErr), forgeErr.slice(0, 160));

    let noGmErr = '';
    try {
      execFileSync(process.execPath, [path.join(ML, 'ltv_head.js'),
        '--file', tmpNoGm, '--horizon', '180', '--feature-space', 'game', '--out', tmpGameOut],
        { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
    } catch (e) { noGmErr = String((e && e.stderr) || ''); }
    ok('I7 非 game CSV 不能冒充 game 特征空间（缺 gm_events）',
      /缺 gm_events 列/.test(noGmErr), noGmErr.slice(0, 160));

    execFileSync(process.execPath, [path.join(ML, 'ltv_head.js'),
      '--file', tmpGame, '--horizon', '180', '--feature-space', 'game',
      '--holdout', '40', '--epochs', '2', '--out', tmpGameOut],
      { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
    const gOut = JSON.parse(fs.readFileSync(tmpGameOut, 'utf8'));
    ok('I8 CLI game 产物 provenance / domain / 隔离口径正确',
      gOut.spec.provenance === 'competition-restricted'
      && gOut.spec.domain === 'game' && gOut.spec.feature_space === 'game'
      && gOut.spec.transferable === false && gOut.spec.live === false,
      JSON.stringify(gOut.spec).slice(0, 220));
  } catch (e) {
    ok('I8 CLI game 产物 provenance / domain / 隔离口径正确', false,
      String((e && e.stderr) || (e && e.message) || '').slice(0, 200));
  } finally {
    for (const f of [tmpGame, tmpGameOut, tmpNoGm]) { try { fs.unlinkSync(f); } catch (e) {} }
  }

  // ══════════ J · 处理后重训：整组留出 / ZILN 中位数解码 / 接受 rules 的授权口径 ══════════
  const jHead = read(path.join(ML, 'ltv_head.js'));
  const jSrc = read(path.join(ML, 'tools/game_ltv.py'));
  // 每组 2 个样本交错出现（i 与 i+100 同组）：按行尾切必定泄漏，整组切不会。
  const jRows = [];
  for (let i = 0; i < 200; i++) {
    jRows.push({ row: { group_key: 'g' + (i % 100), idx: String(i) }, y: i % 3 === 0 ? 5 + i : 0 });
  }
  const jSplit = LTV.splitSamples(jRows, { holdout: 40, groupBy: 'group_key' });
  ok('J1 分组留出整组切分，同组不跨 train/hold',
    jSplit.mode === 'grouped' && jSplit.leakage === 0 && jSplit.groups === 100
    && jSplit.train_n + jSplit.holdout_n === 200
    && jSplit.holdout_n >= 40 && jSplit.holdout_n <= 80,
    JSON.stringify({ n: jSplit.holdout_n, leak: jSplit.leakage, groups: jSplit.groups }));
  const jTail = LTV.splitSamples(jRows, { holdout: 40 });
  const jTrainKeys = new Set(jTail.train.map(s => s.row.group_key));
  let jTailLeak = 0;
  for (const s of jTail.hold) if (jTrainKeys.has(s.row.group_key)) jTailLeak++;
  ok('J2 默认尾部切分保持旧口径，且在本构造下确实泄漏（证明 J1 不是空断言）',
    jTail.mode === 'tail' && jTail.holdout_n === 40 && jTail.group_by === null
    && jTailLeak > 0, 'tailLeak=' + jTailLeak);

  const jCols = LTV.featureCols('game');
  const jM = LTV.initModel(jCols.dim, { logMean: 2, logStd: 0.9 });
  const jX = LTV.rowToX({ gm_events: '0.3' }, jCols);
  const jMean = LTV.forward(jM, jX, 'mean');
  const jMed = LTV.forward(jM, jX, 'median');
  ok('J3 ZILN 中位数解码取 exp(mu)，不套 exp(σ²/2) 放大',
    jMed.pred < jMean.pred
    && Math.abs(jMed.pred - jMed.p * Math.exp(jMed.mu)) < 1e-9
    && Math.abs(jMean.pred - jMean.p * Math.exp(jMean.mu + 0.5 * jMean.sigma * jMean.sigma)) < 1e-9);
  const jRow = {};
  for (const c of jCols.dense) jRow[c] = '0.3';
  for (const c of jCols.sparse) jRow[c] = 'x';
  const jSmp = [];
  for (let i = 0; i < 40; i++) jSmp.push({ row: jRow, y: i % 4 === 0 ? 10 + i : 0 });
  const jEv = LTV.evaluate(jM, jCols, jSmp, 'ziln', 'median');
  ok('J4 评估含付费者/非付费者分层、整体偏差与 5 桶校准',
    jEv.payer.n === 10 && jEv.non_payer.n === 30
    && typeof jEv.bias_ratio === 'number' && jEv.calibration.length === 5
    && jEv.calibration.reduce((s, b) => s + b.n, 0) === jEv.n);
  const jArt = LTV.buildArtifact({
    loss: 'ziln', cols: jCols, model: jM,
    metrics: { train: jEv, holdout: jEv }, gate: { pass: true, reasons: [] },
    decode: 'median', split: { mode: 'grouped', group_by: 'group_key',
      groups: 100, train_n: 160, holdout_n: 40, leakage: 0 },
  }, { horizon: 180, provenance: 'competition-restricted', rulesAccepted: true,
    dataset: 'game_ltv.csv' });
  ok('J5 产物记录接受 rules、授权范围、分组留出与解码口径',
    jArt.spec.rules_accepted === true && jArt.spec.license_scope === 'competition_use_only'
    && jArt.spec.holdout_mode === 'grouped' && jArt.spec.group_by === 'group_key'
    && jArt.spec.holdout.group_leakage === 0 && jArt.spec.decode === 'median'
    && /接受 rules 仅取得参赛/.test(jArt.spec.note)
    && jArt.spec.transferable === false && jArt.spec.live === false);
  ok('J6 适配器产出三列元数据，不混入 gm_* 特征，且写明接受 rules 的边界',
    /META = \['group_key', 'static_conflict', 'install_day'\]/.test(jSrc)
    && /crc32/.test(jSrc)
    && /fieldnames=DENSE \+ SPARSE \+ META \+ LABELS/.test(jSrc)
    && LTV.GAME_DENSE.indexOf('group_key') < 0
    && /接受竞赛 rules/.test(jSrc));
  ok('J7 训练器对不存在的 --group-by 列直接拒绝，不静默退化',
    /--group-by .*列不在 CSV 里/.test(jHead)
    && /splitSamples/.test(jHead));

  const jTmp = path.join(os.tmpdir(), 'applink_ltv_group_' + process.pid + '.csv');
  const jOut = path.join(os.tmpdir(), 'applink_ltv_group_' + process.pid + '.json');
  try {
    const jh = jCols.dense.concat(jCols.sparse, ['group_key',
      'ltv_d180', 'ltv_horizon_days', 'ltv_censored', 'provenance']);
    const jLines = [jh.join(',')];
    for (let i = 0; i < 200; i++) {
      const o = {};
      for (const c of jCols.dense) o[c] = (0.1 + (i % 7) / 10).toFixed(3);
      for (const c of jCols.sparse) o[c] = i % 2 ? 'a' : 'b';
      o.group_key = 'g' + (i % 100);
      o.ltv_d180 = i % 4 === 0 ? (10 + i).toFixed(2) : '0';
      o.ltv_horizon_days = '180'; o.ltv_censored = '0';
      o.provenance = 'competition-restricted';
      jLines.push(jh.map(h => o[h]).join(','));
    }
    fs.writeFileSync(jTmp, jLines.join('\n') + '\n');
    execFileSync(process.execPath, [path.join(ML, 'ltv_head.js'),
      '--file', jTmp, '--horizon', '180', '--feature-space', 'game',
      '--loss', 'ziln', '--decode', 'median', '--group-by', 'group_key',
      '--rules-accepted', '1', '--holdout', '40', '--epochs', '2', '--out', jOut],
      { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
    const jCli = JSON.parse(fs.readFileSync(jOut, 'utf8'));
    ok('J8 CLI 端到端：分组留出 + 中位数解码 + 接受 rules 全部落到产物',
      jCli.spec.decode === 'median' && jCli.spec.holdout_mode === 'grouped'
      && jCli.spec.group_by === 'group_key' && jCli.spec.rules_accepted === true
      && jCli.spec.license_scope === 'competition_use_only'
      && jCli.spec.holdout.group_leakage === 0
      && jCli.spec.provenance === 'competition-restricted'
      && jCli.gate && typeof jCli.gate.pass === 'boolean');
    let jBadErr = '';
    try {
      execFileSync(process.execPath, [path.join(ML, 'ltv_head.js'),
        '--file', jTmp, '--horizon', '180', '--feature-space', 'game',
        '--group-by', 'no_such_col', '--out', jOut],
        { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
    } catch (e) { jBadErr = String((e && e.stderr) || ''); }
    ok('J9 CLI 分组列不存在时被拒绝（不是静默退化成全体一组）',
      /列不在 CSV 里/.test(jBadErr), jBadErr.slice(0, 160));
  } catch (e) {
    ok('J8 CLI 端到端：分组留出 + 中位数解码 + 接受 rules 全部落到产物', false,
      String((e && e.stderr) || (e && e.message) || '').slice(0, 200));
  } finally {
    for (const f of [jTmp, jOut]) { try { fs.unlinkSync(f); } catch (e) {} }
  }

  const jProd = path.join(ML, 'models', 'ltv_head.game.ziln.median.grouped.json');
  const jProdMean = path.join(ML, 'models', 'ltv_head.game.ziln.grouped.json');
  if (fs.existsSync(jProd) && fs.existsSync(jProdMean)) {
    const ja = JSON.parse(fs.readFileSync(jProd, 'utf8'));
    const jb = JSON.parse(fs.readFileSync(jProdMean, 'utf8'));
    ok('J10 全量对照：median 通过 / mean 仍不通过，门禁阈值未被放宽',
      ja.gate.pass === true && jb.gate.pass === false
      && jb.gate.reasons.indexOf('MAE_WORSE_THAN_BASELINE') >= 0
      && ja.metrics.holdout.mae < jb.metrics.holdout.mae
      && ja.spec.holdout_mode === 'grouped' && ja.spec.holdout.group_leakage === 0
      && ja.spec.rules_accepted === true && ja.spec.license_scope === 'competition_use_only');
  } else {
    ok('J10 全量对照产物存在（先跑 README 的重训命令）', false, 'missing models/*.grouped.json');
  }

  // ══════════ J11 · 均值校正解码（calibrated，2026-11-08）══════════
  // 为什么要有它：ZILN mean 在重尾上放大 4.37×，median 又把 E[value] 压低 30%，
  // 而 ROAS 出价乘的正是 E[value]。这里守的是「校正只改均值、不改排序」与「系数必须落盘」。
  {
    const jCols11 = LTV.featureCols('game');
    const smp = [];
    for (let i = 0; i < 300; i++) {
      const row = {};
      for (const c of jCols11.dense) row[c] = ((i % 9) / 9).toFixed(3);
      for (const c of jCols11.sparse) row[c] = 's' + (i % 5);
      row.group_key = 'g' + (i % 60);
      smp.push({ row, y: i % 3 === 0 ? 20 + (i % 7) : 0 });
    }
    const r = LTV.train(smp, { holdout: 40, epochs: 1, loss: 'ziln', featureSpace: 'game',
      groupBy: 'group_key', decode: 'calibrated', scaleWindow: 0.2 });
    const med = LTV.evaluate(r.model, jCols11, smp, 'ziln', 'median');
    const cal = LTV.evaluate(r.model, jCols11, smp, 'ziln', 'calibrated');
    ok('J11a calibrated 记录均值校正系数与拟合窗口',
      r.decode === 'calibrated' && r.mean_scale > 0 && r.mean_scale_n > 0,
      'scale=' + (r.mean_scale || 0).toFixed(4) + ' n=' + r.mean_scale_n);
    ok('J11b 校正只改均值不改排序（pred_mean 等比缩放、Spearman 不变）',
      Math.abs(cal.pred_mean - med.pred_mean * r.mean_scale) < 1e-3
      && cal.spearman === med.spearman,
      'cal=' + cal.pred_mean + ' med×c=' + (med.pred_mean * r.mean_scale).toFixed(4));
    ok('J11c 系数被截断在 [0.2,5]', r.mean_scale >= 0.2 && r.mean_scale <= 5);
    const art11 = LTV.buildArtifact(r, { horizon: 180, provenance: 'competition-restricted',
      rulesAccepted: true, dataset: 'synthetic.csv' });
    ok('J11d 产物带 mean_scale / mean_scale_n，供出价侧复算 E[LTV]',
      art11.spec.mean_scale === +r.mean_scale.toFixed(6)
      && art11.spec.mean_scale_n === r.mean_scale_n
      && art11.spec.decode === 'calibrated');
  }

  // ══════════ K · 方法迁移到自有域：reallog 也能整组留出 + 中位数解码 ══════════
  // 竞赛数据/权重不迁移，但训练与评估管线是空间无关的。这里真跑一遍 reallog，
  // 证明「拿自有可信回传再跑一遍」不是口头承诺：导出侧补了 group_key，训练侧直接可用。
  const kExp = read(path.join(ROOT, 'export_reallog.js'));
  // 2026-11-12：导出侧在 group_key 之后追加了 win_at / label_mature（绝对时间 + 归因窗成熟标记）。
  // 约定「新列一律追加末尾，读取方按列名取值」，所以这里不再断言 group_key 是最后一列，
  // 改为断言 group_key 仍在、新列确实追加、且行数据按同名变量写出。
  ok('K1 自有回流导出侧输出 group_key（加盐哈希，不落 device_id 原文）',
    /label_source,group_key/.test(kExp)
    && /createHash\('sha256'\)/.test(kExp)
    && /groupKeyOf\(w\)/.test(kExp)
    && /device_id \|\| ''/.test(kExp));
  ok('K1b 时间列追加在末尾、行数据同步写出（不破坏按列名读取）',
    /win_at,label_mature'\]/.test(kExp)
    && /groupKeyOf\(w\), winAtSec, labelMature/.test(kExp)
    && /const winAtSec = Math\.floor\(winAt \/ 1000\)/.test(kExp)
    && /const labelMature = observedDays >= ATTRIB_WINDOW_DAYS/.test(kExp));
  const kTmp = path.join(os.tmpdir(), 'applink_ltv_reallog_' + process.pid + '.csv');
  const kOut = path.join(os.tmpdir(), 'applink_ltv_reallog_' + process.pid + '.json');
  try {
    const kRows = makeRows(240).rows;      // reallog 列已按 preprocess 规范填好
    const kh = Object.keys(kRows[0]).concat(['label_source', 'group_key']);
    const kLines = [kh.join(',')];
    kRows.forEach((r, i) => {
      r.group_key = 'g' + (i % 120);        // 120 组 × 2 条，交错分布
      r.label_source = 'none';
      r.ltv_censored = '0';                 // 冒烟不引入右删失
      r.ltv_horizon_days = '7';
      kLines.push(kh.map(h => r[h] != null ? r[h] : '').join(','));
    });
    fs.writeFileSync(kTmp, kLines.join('\n') + '\n');
    execFileSync(process.execPath, [path.join(ML, 'ltv_head.js'),
      '--file', kTmp, '--horizon', '7', '--feature-space', 'reallog',
      '--loss', 'ziln', '--decode', 'median', '--group-by', 'group_key',
      '--holdout', '40', '--epochs', '2', '--out', kOut],
      { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
    const kArt = JSON.parse(fs.readFileSync(kOut, 'utf8'));
    ok('K2 reallog 空间端到端跑通整组留出 / 中位数解码 / 分层校准',
      kArt.spec.feature_space === 'reallog' && kArt.spec.domain === 'reallog'
      && kArt.spec.holdout_mode === 'grouped' && kArt.spec.group_by === 'group_key'
      && kArt.spec.holdout.group_leakage === 0 && kArt.spec.decode === 'median'
      && kArt.spec.provenance === 'real-public'   // 冒烟数据不冒充真实回流
      && kArt.metrics.holdout.payer && kArt.metrics.holdout.calibration.length === 5
      && typeof kArt.metrics.holdout.bias_ratio === 'number'
      && kArt.spec.shadow === true && kArt.spec.live === false,
      JSON.stringify(kArt.spec).slice(0, 220));
  } catch (e) {
    ok('K2 reallog 空间端到端跑通整组留出 / 中位数解码 / 分层校准', false,
      String((e && e.stderr) || (e && e.message) || '').slice(0, 200));
  } finally {
    for (const f of [kTmp, kOut]) { try { fs.unlinkSync(f); } catch (e) {} }
  }

  console.log('---- ltv_head 留出指标 ' + JSON.stringify(rZ.metrics.holdout) + ' ----');
  console.log('\n---- verify_ltv_head: ' + P + ' PASS / ' + F + ' FAIL ----');
  process.exit(F === 0 && P > 0 ? 0 : 1);
})();
