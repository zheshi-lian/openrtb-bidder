'use strict';
// offline eval harness —— 模型准入门槛（CI 可卡）
// ──────────────────────────────────────────────────────────────────────────
// 取代原先只有一个点的 eval_pretrained.js：这里一次算全 4 个指标 + 排序质量，并按阈值判定放行。
//
// 指标：
//   AUC(CTR)       排序区分度。0.5=随机；行业头部 0.72~0.80。门槛默认 0.65。
//   AUC(CVR|click) 仅在点击样本上评估 CVR 塔。门槛默认 0.65。
//   LogLoss(CTR)   概率拟合质量（越小越好）。与"全量取均值"基线比，必须有改善。
//   ECE(CTR)       校准误差（10 分桶，越小越好）。≤0.02 视为校准合格。
//   NDCG@K(CTR)    排序质量：按预测分降序取前 K 的相关性折损累计增益，K=正样本数。
//   Lift@10%       前 10% 高分人群的实际 CTR / 全量 CTR —— 业务可解释的"值不值得用"。
//
// 用法：
//   node eval_harness.js                                   # 默认模型 + 默认留样
//   node eval_harness.js --model <path> --file <csv> --limit 30000
//   node eval_harness.js --gate-auc 0.65 --json eval_result.json
// 退出码：0=通过，1=未达门槛，2=运行错误。
const fs = require('fs');
const path = require('path');
const calibration = require('./ml/calibration');   // 与在线 neural_bridge 共用同一套保序回归/Platt
const dataProv = require('./ml/data_provenance');   // 样本来源 SSOT：留出集是真实回流还是规则合成
const significance = require('./ml/significance'); // bootstrap AUC CI（2026-11-12：点估计不足以签收候选）
const timeSplit = require('./ml/time_split');     // 按 win_at 的时间滚动切分诊断（可选，不改留出段）

const A = {};
for (let i = 2; i < process.argv.length; i++) if (process.argv[i].startsWith('--')) A[process.argv[i].slice(2)] = process.argv[i + 1];

// 默认指向本地副本（models/ 纯 ASCII 相对路径，避免 PowerShell 读取中文路径时的编码问题）；
// 本地副本不存在时回退 ml-pipeline（finetune 实际输出位置）。此前写死 models/ → ENOENT 直接崩。
const _defaultModel = (() => {
  const local = path.join(__dirname, 'models', 'reallog_finetuned.esmm.json');
  try { require.resolve(local); return local; } catch (e) {}
  return path.join(__dirname, '..', 'ml-pipeline', 'models', 'reallog_finetuned.esmm.json');
})();
const MODEL = A.model || process.env.NEURAL_MODEL || _defaultModel;
// 2026-11-08：去掉本机 Windows 绝对路径 —— CI 在 ubuntu 上只 checkout bidder 一个仓库，
// 旧默认值必然 ENOENT。默认改为仓库内 data/，仍可用 --file / EVAL_FILE 显式指定任意路径。
const FILE = A.file || process.env.EVAL_FILE
  || path.join(__dirname, 'data', A.data === 'criteo' ? 'criteo_sample.txt' : 'reallog_v6.csv');
const LIMIT = Number(A.limit || 30000);
// 留出集起点：与 finetune 的 --limit 配套（前 N 行训练、之后的行留样）。
// 不切分的话"用训练集自评"会得到虚高的 AUC，门槛就失去意义。
const OFFSET = Number(A.offset || process.env.EVAL_OFFSET || 0);
const GATE_AUC = Number(A['gate-auc'] || process.env.EVAL_GATE_AUC || 0.65);
// ECE 门槛取 0.03（软目标）：出价排序主要看 AUC/NDCG，校准只影响出价的绝对量级，
// 且线上有 /api/ml/calibrate（refitCalibration）按真实回流周期重拟合，可以持续收敛。
// 注：isotonic 能把 ECE 压到 0.004，但会把最高分桶压成常数 1.0，顶端排序分辨率全丢 → 得不偿失。
const GATE_ECE = Number(A['gate-ece'] || process.env.EVAL_GATE_ECE || 0.03);
// CVR 门槛必须单独设，不能沿用 CTR 的 0.65：
// 自有真实回流上实测 Bayes 最优 AUC(CVR|click) = 0.5510（转化样本仅 453 点击 / 91 转化，
// 标签本征噪声大，理论可提升空间本来就很窄）。沿用 0.65 会得到一个【永远不可能通过】的门，
// 等于把 CVR 塔锁死在"禁止上线"状态。故按理论上限的 ~100% 取 0.55。
const GATE_CVR = Number(A['gate-cvr'] || process.env.EVAL_GATE_CVR || 0.55);
// 允许「没有 provenance 列」的旧格式数据集（如 criteo_sample 的 9 列）跑评估，
// 但产物会记 data_provenance=unverified，model_gate 仍然拒绝它进生产 ——
// 用来做研究可以，用来宣称「模型变强」不行。
const ALLOW_UNVERIFIED_DATA = ('allow-unverified-data' in A) || process.env.EVAL_ALLOW_UNVERIFIED_DATA === '1';
// 结果按"模型文件名"分开存：否则给备选模型跑一次评测就会覆盖掉线上模型的参考 AUC，
// 让漂移巡检拿错误的基线做对比（实测把 0.859 的基线顶成了 0.678，误报 skew）。
const OUT = A.json || path.join(__dirname, 'models', path.basename(MODEL).replace(/\.esmm\.json$/, '') + '.eval.json');
// 校准：ESMM 微调后排序能力恢复，但概率常"过度自信"（ECE 偏大）。
// 用留出集的前 CAL_FRAC 拟合保序回归(isotonic)，在剩余部分评估校准后 ECE，并落盘给在线 neural_bridge 复用。
const DO_CALIB = ('calibrate' in A) || process.env.EVAL_CALIBRATE === '1';
const CAL_FRAC = Number(A['calib-frac'] || process.env.EVAL_CALIB_FRAC || 0.4);
const CALIB_OUT = A['calib-out'] || path.join(__dirname, 'models', 'reallog_calibration.json');
const CALIB_ID = A['calib-id'] || 'neural:ctr';
const CALIB_ID_CVR = A['calib-id-cvr'] || 'neural:cvr';
// 校准方法：默认 platt（单调平滑，保留完整排序）。
// 为什么不用 isotonic：模型当前输出极度过置信（raw 常到 0.99999），isotonic 会把最高分桶压成常数 1.0，
// 顶端排序分辨率全丢；而在线要拿 pCTR 排序，必须保序且平滑 → Platt（sigmoid 仿射）更合适。
// 三选一：logit_platt（默认，logit 空间温度缩放，ECE 与排序两头兼顾） / platt（概率空间） / isotonic（ECE 最优但丢顶端排序）
const CALIB_METHOD = (A['calib-method'] || process.env.EVAL_CALIB_METHOD || 'logit_platt').toLowerCase();
// 统计显著性：bootstrap 次数与固定 seed（可复现，CI 里同一次跑结果一致）。
// 这不是新门槛，只是给 eval 产物补证据；判定在 ml/significance.js 的候选签收路上。
const BOOT = Math.max(50, Number(A.boot || process.env.EVAL_BOOT || significance.DEFAULT_BOOT) | 0);
// 可选：把「按时间滚动切分 + 成熟样本」诊断写到指定文件。默认不启用，不改变 offset 留出段
// （model_gate 要求候选与基线 offset 一致，时间切分产物不能用于候选准入）。
const TIME_REPORT = A['time-report'] || '';

// 与在线 bidding 完全一致的 translateRow（特征工程对齐），load() 内含 provenance 白名单。
// 2026-11-08：默认改为【仓库内】ml/neural_runtime.js —— 旧默认值是本机 Windows 绝对路径，
// 指向另一个独立 git 仓库，ubuntu runner 上必然 MODULE_NOT_FOUND。
// 仍可用 --neural <path> 显式指定做 A/B 对照，但必须与在线共用同一份特征契约。
const NEURAL = A.neural || path.join(__dirname, 'ml', 'neural_runtime.js');
let neural;
try { neural = require(NEURAL); } catch (e) { console.error('无法加载神经引擎: ' + NEURAL + ' — ' + e.message); process.exit(2); }

// ───────── 指标实现 ─────────
function auc(labels, preds) {
  const n = labels.length; if (!n) return 0.5;
  const idx = preds.map((p, i) => i).sort((a, b) => preds[a] - preds[b]);
  let ranks = new Array(n), i = 0;
  while (i < n) {                       // 同分取平均秩
    let j = i; while (j + 1 < n && preds[idx[j + 1]] === preds[idx[i]]) j++;
    const r = (i + j) / 2 + 1; for (let k = i; k <= j; k++) ranks[idx[k]] = r; i = j + 1;
  }
  let pos = 0, sum = 0, tot = 0;
  for (const l of labels) { if (l === 1) { pos++; } tot++; }
  const neg = tot - pos;
  if (!pos || !neg) return 0.5;
  for (let k = 0; k < n; k++) if (labels[k] === 1) sum += ranks[k];
  return (sum - pos * (pos + 1) / 2) / (pos * neg);
}
function logLoss(labels, preds) {
  let s = 0; const n = labels.length || 1;
  for (let i = 0; i < labels.length; i++) {
    const p = Math.min(1 - 1e-9, Math.max(1e-9, preds[i]));
    s += labels[i] ? -Math.log(p) : -Math.log(1 - p);
  }
  return s / n;
}
function ece(labels, preds, bins = 10) {
  const b = Array.from({ length: bins }, () => ({ n: 0, p: 0, y: 0 }));
  for (let i = 0; i < labels.length; i++) {
    const k = Math.min(bins - 1, Math.floor(preds[i] * bins));
    b[k].n++; b[k].p += preds[i]; b[k].y += labels[i];
  }
  let s = 0, tot = 0;
  for (const x of b) if (x.n) { s += x.n * Math.abs(x.p / x.n - x.y / x.n); tot += x.n; }
  return tot ? s / tot : 1;
}
function ndcgAtK(labels, preds, K) {
  const idx = preds.map((p, i) => i).sort((a, b) => preds[b] - preds[a]).slice(0, K);
  const dcg = idx.reduce((s, i, r) => s + labels[i] / Math.log2(r + 2), 0);
  const ideal = labels.slice().sort((a, b) => b - a).slice(0, K);
  const idcg = ideal.reduce((s, v, r) => s + v / Math.log2(r + 2), 0);
  return idcg ? dcg / idcg : 0;
}
function liftAtTopPct(labels, preds, pct = 0.1) {
  const n = labels.length; if (!n) return 0;
  const K = Math.max(1, Math.round(n * pct));
  const idx = preds.map((p, i) => i).sort((a, b) => preds[b] - preds[a]).slice(0, K);
  const top = idx.reduce((s, i) => s + labels[i], 0) / K;
  const base = labels.reduce((s, v) => s + v, 0) / n;
  return base ? top / base : 0;
}

// ───────── 主流程 ─────────
(async () => {
  let art;
  try { art = neural.load(MODEL); } catch (e) { console.error('模型不可服务: ' + e.message); process.exit(2); }
  const prov = art.art.spec.provenance, ds = art.art.spec.dataset;
  console.log('模型   : ' + MODEL);
  console.log('  provenance = ' + prov + ' | dataset = ' + ds + ' | tasks = ' + JSON.stringify(art.art.spec.tasks));
  console.log('留样   : ' + FILE + ' (limit ' + LIMIT + ')');
  // 留出集来源：与权重 provenance 是两件事 —— 权重可以真是自己训的，留出集却是规则合成数据，
  // 那样得到的 AUC 只是生成器公式的上限（reallog_v6：0.7629 贴着生成器贝叶斯上限 0.7641）。
  // 只对【真正参与评估的那一段】（OFFSET..OFFSET+LIMIT）算 holdout_id（模板 2026-11-18）：
  // 整份文件指纹相同的两次评估，窗口不同就是另一批样本，门禁必须看得出来。
  const dataScan = await dataProv.scanCsv(FILE, { from: OFFSET, to: OFFSET + LIMIT });
  console.log('留样来源: ' + dataProv.summarize(dataScan));

  // 按【列名】取字段，不再按固定列序解构：v2 新增 adunit/os 后列数从 9 变 11，
  // 硬编码解构会把第 8 列（adunit）当成 clicked 读成 NaN，全部指标静默变 0.5。
  const raw = fs.readFileSync(FILE, 'utf8').trim().split('\n');
  const header = raw[0].split(',').map(s => s.trim());
  const ix = (k) => header.indexOf(k);
  // 缺标签列会让 `+ ''` → NaN，AUC 静默退化到 0.5（看起来像“模型没学到”，而不是数据读错）。
  const lackLabel = ['clicked', 'converted'].filter(k => ix(k) < 0);
  if (lackLabel.length) {
    console.error('留出集缺少必需标签列 ' + lackLabel.join(', ') + ' — ' + FILE);
    process.exit(2);
  }
  const all = raw.slice(1);
  const lines = all.slice(OFFSET, OFFSET + LIMIT);   // 留出集
  const ctrL = [], ctrP = [], cvrL = [], cvrP = [];
  let n = 0, clicked = 0;
  for (const ln of lines) {
    if (!ln.trim() || n >= LIMIT) continue;
    const f = ln.split(',');
    if (f.length < 9) continue;
    const g = (k) => { const i = ix(k); return i >= 0 ? f[i] : ''; };
    const p = neural.predict(MODEL, {
      industry: g('industry'), goal: g('goal'), channel: g('channel'), creative: g('creative'),
      bid: Number(g('bid')), hour: Number(g('hour')), crowd: Number(g('crowd')),
      adunit: g('adunit') || 'unknown', os: g('os') || 'unknown', ctag: g('ctag') || 'unknown',
      // 历史表现 + 频次：缺列时给中性值（freq=0 / 各 CTR=0.5 即 logit 0），
      // 与在线 hist_stats 无历史时的回落一致，避免离线离线口径不同制造 skew
      freq: g('freq') !== '' ? Number(g('freq')) : 0,
      camp_ctr: g('camp_ctr') !== '' ? Number(g('camp_ctr')) : 0.5,
      cre_ctr: g('cre_ctr') !== '' ? Number(g('cre_ctr')) : 0.5,
      pub_ctr: g('pub_ctr') !== '' ? Number(g('pub_ctr')) : 0.5,
      dow: g('dow') !== '' ? Number(g('dow')) : 0,
      pub_adnet: g('pub_adnet') !== '' ? Number(g('pub_adnet')) : 0,
    });
    const c = g('clicked'), v = g('converted');
    n++;
    const cl = +c; clicked += cl;
    ctrL.push(cl); ctrP.push(p.ctr);
    if (cl === 1) { cvrL.push(+v); cvrP.push(p.cvr); }
  }
  const base = clicked / n;
  const m = {
    samples: n, clicks: clicked, base_ctr: +base.toFixed(4),
    auc_ctr: +auc(ctrL, ctrP).toFixed(4),
    auc_cvr: +auc(cvrL, cvrP).toFixed(4),
    logloss_ctr: +logLoss(ctrL, ctrP).toFixed(4),
    logloss_baseline: +logLoss(ctrL, ctrL.map(() => base)).toFixed(4),
    ece_ctr: +ece(ctrL, ctrP).toFixed(4),
    ndcg_ctr: +ndcgAtK(ctrL, ctrP, Math.max(1, clicked)).toFixed(4),
    lift_top10pct: +liftAtTopPct(ctrL, ctrP, 0.1).toFixed(3),
  };

  // 2026-11-12：点估计之外补 95% 置信区间。n=6000 上 AUC 差 0.0011 落在噪声里，
  // 没有区间的「形式通过」会让一波波候选过闸而线上不动。判定不在这里做（见 significance.checkSignificance）。
  const ctrCi = significance.bootstrapAucCi(ctrL, ctrP, { nBoot: BOOT });
  const cvrCi = significance.bootstrapAucCi(cvrL, cvrP, { nBoot: BOOT });
  if (!ctrCi.error) m.auc_ctr_ci95 = ctrCi.ci95;
  if (!cvrCi.error) m.auc_cvr_ci95 = cvrCi.ci95;
  m.significance = {
    method: 'percentile_bootstrap', n_boot: BOOT, seed: significance.DEFAULT_SEED,
    alpha: significance.ALPHA, ctr: ctrCi, cvr: cvrCi,
    note: significance.NOT_ONLINE_ACCEPTANCE,
  };

  // ── 校准（可选）──
  let calib = null;
  if (DO_CALIB) {
    console.log('\n────── 校准 ──────');
    const targets = [
      { key: 'ctr', id: CALIB_ID, preds: ctrP, labels: ctrL, out: CALIB_OUT },
      { key: 'cvr', id: CALIB_ID_CVR, preds: cvrP, labels: cvrL, out: CALIB_OUT.replace(/\.json$/, '_cvr.json') },
    ];
    calib = {};
    for (const t of targets) {
      const pairs = t.preds.map((p, i) => ({ score: p, label: t.labels[i] }));
      if (pairs.length < 200) { console.log('  [' + t.key + '] 样本不足(' + pairs.length + ')，跳过'); continue; }
      const cut = Math.floor(pairs.length * CAL_FRAC);
      const calSet = pairs.slice(0, cut), testSet = pairs.slice(cut);
      const cm = CALIB_METHOD === 'isotonic' ? calibration.fitIsotonic(calSet)
        : CALIB_METHOD === 'platt' ? calibration.fitPlatt(calSet)
        : calibration.fitLogitPlatt(calSet);
      const applyOne = (s) => cm.type === 'isotonic' ? calibration.isotonic(cm, s)
        : cm.type === 'logit_platt' ? calibration.logitPlatt(cm, s) : calibration.platt(cm, s);
      const after = testSet.map(p => ({ score: applyOne(p.score), label: p.label }));
      const before = calibration.ece(testSet).ece, aft = calibration.ece(after).ece;
      calib[t.key] = { model_id: t.id, type: cm.type, knots: (cm.knots || []).length,
        ece_before: before, ece_after: aft, n_cal: calSet.length, n_test: testSet.length };
      // 校准后 AUC 不应下降（保序变换理论上 AUC 不变；platt 严格单调，isotonic 会因并块略降）
      const aucBefore = auc(testSet.map(p => p.label), testSet.map(p => p.score));
      const aucAfter = auc(after.map(p => p.label), after.map(p => p.score));
      calib[t.key].auc_before = +aucBefore.toFixed(4); calib[t.key].auc_after = +aucAfter.toFixed(4);
      if (t.key === 'ctr') { m.ece_ctr_calibrated = aft; m.ece_ctr_raw_on_test = before; }
      else { m.ece_cvr_calibrated = aft; }
      console.log('  [' + t.key + '] ' + cm.type + '  拟合 ' + calib[t.key].n_cal + ' / 评估 ' + calib[t.key].n_test +
        '  ECE ' + before + ' → ' + aft + '  AUC ' + calib[t.key].auc_before + ' → ' + calib[t.key].auc_after);
      try {
        fs.writeFileSync(t.out, JSON.stringify({ model_id: t.id, ...cm, fitted_at: Date.now() }, null, 2));
        console.log('     已写入 ' + t.out + '（model_id=' + t.id + '）');
      } catch (e) { console.log('     写入失败: ' + e.message); }
    }
  }
  const eceFinal = (calib && calib.ctr) ? m.ece_ctr_calibrated : m.ece_ctr;

  // 数据侧门槛：只有「留出集全部是 real-db-reallog」才算本线依据。
  // untrusted（明确是合成数据）一律不通过；unverified（没有 provenance 列）需显式
  // --allow-unverified-data，且产物仍记 unverified，运行期准入会拒绝它。
  const dataOk = dataScan.status === 'trusted'
    || (dataScan.status === 'unverified' && ALLOW_UNVERIFIED_DATA);
  const dataProvLabel = dataScan.status === 'trusted' ? dataProv.REAL
    : (dataScan.status === 'untrusted' ? (dataScan.dominant || 'untrusted') : 'unverified');
  const checks = [
    { name: 'AUC(CTR) ≥ ' + GATE_AUC, ok: m.auc_ctr >= GATE_AUC, got: m.auc_ctr },
    { name: 'AUC(CVR) ≥ ' + GATE_CVR, ok: m.auc_cvr >= GATE_CVR, got: m.auc_cvr },
    { name: 'ECE(CTR) ≤ ' + GATE_ECE, ok: eceFinal <= GATE_ECE, got: eceFinal + (calib ? '（校准后）' : '（未校准）') },
    { name: 'LogLoss 优于全量均值基线', ok: m.logloss_ctr < m.logloss_baseline, got: m.logloss_ctr + ' vs ' + m.logloss_baseline },
    { name: 'provenance 非 synthetic', ok: prov !== 'synthetic' && prov !== 'sim', got: prov },
    { name: '留出集来源 = real-db-reallog', ok: dataOk,
      got: dataScan.status + (dataScan.status === 'untrusted'
        ? '（' + (dataScan.dominant || '?') + ' ' + dataScan.untrusted + '/' + dataScan.total + ' 行）' : '') },
  ];
  const pass = checks.every(c => c.ok);

  console.log('\n────── 指标 ──────');
  console.log('  样本量            = ' + m.samples + '（点击 ' + m.clicks + ' | 基准 CTR ' + m.base_ctr + '）');
  console.log('  留出集来源        = ' + dataProvLabel + '（' + dataScan.total + ' 行 / ' + dataScan.status + '）');
  console.log('  AUC(CTR)          = ' + m.auc_ctr + '   （0.5=随机，行业头部 0.72~0.80）');
  console.log('  AUC(CVR|click)    = ' + m.auc_cvr);
  console.log('  LogLoss(CTR)      = ' + m.logloss_ctr + '   基线(全量均值) ' + m.logloss_baseline);
  console.log('  ECE(CTR)          = ' + m.ece_ctr + '   （≤' + GATE_ECE + ' 视为校准合格）');
  console.log('  NDCG@K(CTR)       = ' + m.ndcg_ctr + '   （K=正样本数）');
  console.log('  Lift@10%          = ' + m.lift_top10pct + '×  （前 10% 高分人群 CTR / 全量 CTR）');
  console.log('  AUC(CTR) CI95     = ' + JSON.stringify(m.auc_ctr_ci95 || null) + '  （bootstrap ' + BOOT + ' 次，固定 seed）');
  console.log('  AUC(CVR) CI95     = ' + JSON.stringify(m.auc_cvr_ci95 || null));
  console.log('\n────── 门槛 ──────');
  checks.forEach(c => console.log('  ' + (c.ok ? '✅' : '❌') + ' ' + c.name.padEnd(30) + ' 实测 ' + c.got));
  console.log('\n结论: ' + (pass ? '✅ PASS —— 达到准入门槛，可上线' : '❌ FAIL —— 未达门槛，禁止上线'));

  // 产物自带自证材料（2026-11-15）：不只留一个 data_provenance 标签，还把整份扫描结果 +
  // 内容指纹 dataset_id 落盘。model_gate 拿它与权重的 spec.data_scan 对账：
  // 标签可以手改，逐行统计和字节指纹改不了。
  fs.writeFileSync(OUT, JSON.stringify({ ts: Date.now(), model: MODEL, provenance: prov,
    data_provenance: dataProvLabel, data_scan: dataProv.toDataScan(dataScan),
    file: FILE, limit: LIMIT, offset: OFFSET, metrics: m, calibration: calib, gates: checks, pass }, null, 2));
  console.log('明细已写入 ' + OUT);

  // 可选诊断：按 win_at 做时间滚动切分，并统计「归因窗未成熟」的近期样本。
  // 只写报告，不改变本次评估的留出段（offset 仍是 model_gate 认可的固定段）。
  if (TIME_REPORT) {
    const rows = timeSplit.rowsOfCsv(fs.readFileSync(FILE, 'utf8'));
    const sp = timeSplit.splitByTime(rows, { matureOnly: true, trainFrac: 0.9 });
    const report = {
      at: new Date().toISOString(), file: FILE, model: MODEL,
      note: '诊断用，不是候选准入评估；时间切分产物的 offset 与基线不一致，不得交给 model_gate.admit',
      split: sp, header: (fs.readFileSync(FILE, 'utf8').split(/\r?\n/)[0] || '').split(',').map(s => s.trim()),
    };
    fs.writeFileSync(TIME_REPORT, JSON.stringify(report, null, 2));
    console.log('时间切分诊断：mode=' + sp.mode + ' 可用 ' + (sp.report.usable || 0)
      + ' 行，训练 ' + sp.train.length + ' / 留出 ' + sp.holdout.length
      + (sp.report.maturity ? '，未成熟排除 ' + sp.report.maturity.excluded : '')
      + ' → ' + TIME_REPORT);
    if (sp.mode === 'refused') console.log('  ⚠ ' + sp.report.detail);
  }
  process.exit(pass ? 0 : 1);
})().catch(e => { console.error('FATAL', e); process.exit(2); });
