'use strict';
/**
 * ml/model_gate.js —— 运行期模型准入闸门（runtime admission gate）
 * ============================================================================
 * 为什么要有这一层（2026-11-09 实测反例）：
 *   provenance 白名单（neural_runtime.load）与特征契约只回答「这个文件能不能加载」，
 *   不回答「这段权重是不是在这套特征空间上训的、在留出段上是否还达标」。
 *
 *   实测：ml-pipeline 的 finetune 产物是 3 稠密 + 4 稀疏，而在线的 buildRow 恒输出
 *   9 稠密 + 7 稀疏。把它挂到 NEURAL_MODEL 后：
 *       AUC(CTR) 0.5065（随机） LogLoss 1.6166（常数基线 0.6885） ECE 0.3908
 *   可它的 provenance 是 real-db-reallog —— 白名单痛快放行，
 *   /api/ml/snapshot 显示 healthy=true，出价排序整段垮掉，看板仍然全绿。
 *   这就是「静默降级」，也是本文件唯一要消灭的东西。
 *
 * 职责切分：
 *   能不能算  → neural_runtime.load（provenance 白名单 + 特征契约）
 *   能不能用  → 本文件（形状 / 来源 / 配套留出评估），任一不满足即【拒绝采用】
 *
 * 判定口径与 scripts/baseline_signoff.js 的 checkCandidate **同源**（后者委托到这里），
 * 防止「CI 门禁」和「运行期门禁」各写一套、随时间漂开。
 */
const fs = require('fs');
const path = require('path');
const dataProv = require('./data_provenance');   // 样本来源 SSOT：评估用的留出集是谁产生的
const bidNorm = require('./bid_norm');           // P0-3：bid 归一档位 SSOT 与 spec 一致性闸门

const ROOT = path.resolve(__dirname, '..');
const PINNED_WEIGHT = path.join(ROOT, 'models', 'production.esmm.json');
const PINNED_EVAL = path.join(ROOT, 'models', 'production.eval.json');

// 与 neural_runtime 的白名单同口径：只有真实回流训出来的权重才允许进生产。
// 与数据侧共用同一份常量（ml/data_provenance.js），防止「权重可信」和「数据可信」两个口径漂开。
const TRUSTED_PROVENANCE = dataProv.TRUSTED;
const ECE_MAX = 0.03;
const TOL = 1e-9;
// P0-3：显式拒绝码，便于 /api/ml/snapshot 与护栏直接查（不要藏在 bn.code 里 grep 不到）
const BID_NORM_MISMATCH = 'BID_NORM_MISMATCH';

function readJson(p) {
  try { return JSON.parse(fs.readFileSync(p, 'utf8')); } catch (e) { return null; }
}

/**
 * 评估产物的两种落盘约定（仓库里同时存在，必须都能认，否则会假报「无评估」）：
 *   · scripts/promote_candidate.js：<name>.json + <name>.eval.json
 *     → 权重叫 foo.esmm.json 时产物是 foo.esmm.eval.json
 *   · eval_harness.js 的 --json 默认值：<basename 去掉 .esmm>.eval.json
 *     → 权重叫 foo.esmm.json 时产物是 foo.eval.json（production 就是这么一对）
 * 返回按优先级排列的候选路径（只列，不判存在）。
 */
function evalCandidatesOf(weightPath) {
  const dir = path.dirname(weightPath);
  const base = path.basename(weightPath);
  const stem = base.replace(/\.json$/, '');
  const list = [path.join(dir, stem + '.eval.json')];
  const bare = base.replace(/\.esmm\.json$/, '');
  if (bare !== base) list.push(path.join(dir, bare + '.eval.json'));
  return list;
}

/** 实际存在的那个评估产物；都不存在时返回最后一个（供报错时指向更通用的位置）。 */
function evalPathOf(weightPath) {
  const list = evalCandidatesOf(weightPath);
  for (const p of list) if (fs.existsSync(p)) return p;
  return list[list.length - 1];
}

/**
 * 评估产物的【数据】来源判定（与权重 provenance 分开管）。
 * 权重可能真是自己训的，但留出集是规则合成数据 → 指标只是生成器公式的贝叶斯上限
 * （data/reallog_v6.csv 就是这个情况：AUC 0.7629 贴着生成器上限 0.7641）。
 * 缺字段 = 本次改动之前产出的历史产物，由调用方决定是否容忍（admit 里只记 warn）。
 * @returns {{ok:boolean, code:string, detail:string}}
 */
function checkDataProvenance(ev) {
  // 自证材料优先：逐行统计改不了，data_provenance 标签能手改。两者矛盾时按材料判定。
  const scan = (ev && ev.data_scan && typeof ev.data_scan === 'object') ? ev.data_scan : null;
  if (scan && Number(scan.untrusted) > 0) {
    return {
      ok: false, code: 'EVAL_DATA_SCAN_UNTRUSTED',
      detail: '评估产物自带的 data_scan 里 untrusted=' + scan.untrusted + '/' + scan.rows
        + '（' + JSON.stringify(scan.by_provenance || {}) + '）—— data_provenance 标签与自证材料矛盾',
    };
  }
  const v = ev && ev.data_provenance;
  if (v == null || String(v).trim() === '') {
    return {
      ok: false, code: 'EVAL_NO_DATA_PROVENANCE',
      detail: '评估产物未声明 data_provenance（留出集来源）——无法证明指标不是合成数据的上限',
    };
  }
  if (!dataProv.isTrusted(v)) {
    return {
      ok: false, code: 'EVAL_DATA_PROVENANCE_NOT_TRUSTED',
      detail: 'data_provenance=' + String(v) + '，仅接受 ' + TRUSTED_PROVENANCE.join(' / ')
        + '（合成数据上的 AUC 是生成器公式的上限，不构成本线依据）',
    };
  }
  return { ok: true, code: 'OK', detail: '' };
}

function shapeOf(spec) {
  const s = spec || {};
  return {
    nDense: Number(s.nDense) || 0,
    nSparse: Number(s.nSparse) || 0,
    fields: Array.isArray(s.fields) ? s.fields.map(String) : [],
    denseCols: Array.isArray(s.denseCols) ? s.denseCols.map(String) : [],
  };
}

// 基线只在文件变化时重读：admit() 会在启动与每次冷却重试里被调用，别反复 parse 5MB 权重。
// 键里带评估产物的 mtime —— 单独重跑评估（不动权重）也必须让缓存失效，否则拿旧基线比新候选。
let _base = null, _baseKey = '';
function baseline() {
  let st, et;
  try { st = fs.statSync(PINNED_WEIGHT); } catch (e) { return null; }
  try { et = fs.statSync(PINNED_EVAL).mtimeMs; } catch (e) { et = 0; }
  const key = st.size + ':' + st.mtimeMs + ':' + et;
  if (_base && _baseKey === key) return _base;
  const w = readJson(PINNED_WEIGHT);
  if (!w) return null;
  _base = { spec: shapeOf(w.spec), eval: readJson(PINNED_EVAL) };
  _baseKey = key;
  return _base;
}

/**
 * 准入判定。纯只读，不缓存判定结果（文件可能在运行期被替换）。
 * @param {string} weightPath 权重文件
 * @param {object} [opts] { evalPath } 显式指定评估产物（checkCandidate 的旧签名兼容）
 * @returns {{ok:boolean, code:string, detail:string, weight:string, eval_path:string,
 *            schema:object|null, baseline:object|null}}
 *   code 只在 ok=false 时有意义，并会被 neural_bridge 原样写进 lastReason（'GATE_'+code），
 *   所以它必须自己就能说明问题，不需要运维去翻代码。
 */
function admit(weightPath, opts) {
  const o = opts || {};
  const p = weightPath ? path.resolve(weightPath) : '';
  const res = {
    ok: false, code: '', detail: '', weight: p, eval_path: '',
    schema: null, baseline: null,
  };
  const base = baseline();
  if (base) res.baseline = base.spec;

  const reject = (code, detail) => Object.assign(res, { code, detail });

  if (!p) return reject('NO_WEIGHT_FILE', '未指定权重路径（NEURAL_MODEL 为空）');
  if (!fs.existsSync(p)) return reject('NO_WEIGHT_FILE', '权重文件不存在: ' + p);

  const w = readJson(p);
  if (!w) return reject('WEIGHT_NOT_JSON', '权重不是合法 JSON（文件可能被截断/占位）: ' + p);
  const spec = w.spec || {};
  res.schema = shapeOf(spec);

  const prov = spec.provenance == null ? 'undefined' : String(spec.provenance);
  if (!TRUSTED_PROVENANCE.includes(prov)) {
    return reject('PROVENANCE_NOT_TRUSTED',
      'provenance=' + prov + '，仅接受 ' + TRUSTED_PROVENANCE.join(' / '));
  }

  // ② 训练侧自证对账（2026-11-15）：ml-pipeline 训练时逐行扫过 CSV 的 provenance 列，
  //    把分布写进 spec.data_scan。权重自称真实回流、却带着不可信行 —— 自相矛盾，直接拒绝。
  //    这里不给「声明豁免」的路：要么数据干净，要么换数据重训。
  const ds = spec.data_scan;
  if (ds && typeof ds === 'object') {
    const untrusted = Number(ds.untrusted) || 0;
    const rows = Number(ds.rows) || 0;
    const trusted = Number(ds.trusted) || 0;
    if (untrusted > 0) {
      return reject('TRAINED_ON_UNTRUSTED_DATA',
        '权重自称 provenance=' + prov + '，但它自己的训练扫描是 untrusted=' + untrusted + '/' + rows
        + '（' + JSON.stringify(ds.by_provenance || {}) + '）—— 数据来源与权重声明相互矛盾');
    }
    if (rows > 0 && trusted === 0) {
      return reject('TRAINED_ON_UNTRUSTED_DATA',
        '权重自称 provenance=' + prov + '，但训练扫描 0/' + rows + ' 行可信'
        + '（status=' + String(ds.status) + '）');
    }
  }

  if (!base) {
    return reject('NO_BASELINE', '读不到生产基线权重或评估产物，无法与线上特征空间比对: '
      + PINNED_WEIGHT + ' / ' + PINNED_EVAL);
  }

  // ① 形状必须与在线 buildRow 输出的特征空间逐项一致。
  //    这一步拦住的正是「旧版本训练产物直接顶替线上权重」——它不会报错，只会让排序变随机。
  for (const k of ['nDense', 'nSparse']) {
    if (Number(res.schema[k]) !== Number(base.spec[k])) {
      return reject('SHAPE_MISMATCH_' + k,
        k + '=' + res.schema[k] + '，在线期望 ' + base.spec[k]
        + '（在线 buildRow 恒输出 ' + base.spec.nDense + ' 稠密 + ' + base.spec.nSparse + ' 稀疏）');
    }
  }
  for (const k of ['fields', 'denseCols']) {
    const got = JSON.stringify(res.schema[k]);
    const exp = JSON.stringify(base.spec[k]);
    if (got !== exp) return reject('SHAPE_MISMATCH_' + k, k + '=' + got + '，在线期望 ' + exp);
  }

  // ② 必须配套留出评估产物。没有评估就没有放行依据，一律拒绝（fail-closed）。
  const ep = o.evalPath || evalPathOf(p);
  res.eval_path = path.resolve(ep);
  if (!fs.existsSync(res.eval_path)) {
    return reject('NO_EVAL', '缺配套留出评估产物: ' + res.eval_path
      + '（先跑 node eval_harness.js --model <权重> --offset <留出起点>）');
  }
  const ev = readJson(res.eval_path);
  if (!ev) return reject('EVAL_NOT_JSON', '评估产物不是合法 JSON: ' + res.eval_path);

  // ③ 评估用的【数据】来源必须可信。权重可信 ≠ 数据可信：
  //    在规则合成数据上拿到的 AUC 只是生成器公式的上限，不能当作线上能力。
  //    2026-11-12 收紧（用户指出的最重要一条）：此前「缺字段只记 warn」等于给所有新候选
  //    留了后门 —— 只要不声明 data_provenance，v7/v8 就能继续在假数据上过闸。
  //    现在只有【生产基线自己】容忍历史产物（否则会把线上基线踢下线，运行期全站回落）；
  //    任何候选（含 models/candidates/* 与临时权重）必须显式声明 real-db-reallog。
  // ③-0 数据指纹对账（2026-11-15，2026-11-18 收紧为两级）：两个指纹各答一个问题 ——
  //     dataset_id（整份文件）答“是不是同一份 CSV”，不一致 = 重导/覆盖过；
  //     holdout_id（真正参与评估的那几行）答“评的是不是同一批行”。
  //     同一份 CSV 换个 offset 就是另一批样本，而整份指纹一模一样 —— 只比 dataset_id
  //     会把“评估窗口变了”当没事（AUC 照样漂亮，但已经不可比，也可能部分落在训练行上）。
  //     权重的 data_scan 记的是它自己留出的那一段（finetune --holdout），评估必须正好评这一段。
  //     历史权重没有 holdout_id 时退回只比 dataset_id（不能凭空要求老产物声明新字段）。
  const evScan = (ev.data_scan && typeof ev.data_scan === 'object') ? ev.data_scan : null;
  const evDs = String((evScan && evScan.dataset_id) || '');
  const wDs = String((ds && ds.dataset_id) || '');
  if (evDs && wDs && evDs !== wDs) {
    return reject('EVAL_DATASET_MISMATCH',
      '评估用的数据集 ' + evDs + ' ≠ 权重训练的数据集 ' + wDs
      + '（评估已过期，或评的是另一份 CSV）');
  }
  const wHo = String((ds && ds.holdout_id) || '');
  const evHo = String((evScan && evScan.holdout_id) || '');
  const wWin = (ds && ds.window) || null;
  const evWin = (evScan && evScan.window) || null;
  if (wHo && !evHo) {
    return reject('EVAL_HOLDOUT_UNVERIFIED',
      '评估产物没声明它评了哪几行（缺 holdout_id）—— 用当前版本 eval_harness 重跑；'
      + '要评的是权重的留出段'
      + (wWin ? '（offset ' + wWin.offset + ' / limit ' + wWin.limit + '）' : ''));
  }
  if (wHo && evHo && wHo !== evHo) {
    return reject('EVAL_HOLDOUT_MISMATCH',
      '评估评的行 ' + evHo + ' ≠ 权重的留出段 ' + wHo
      + (wWin ? '（权重留出 offset ' + wWin.offset + ' / limit ' + wWin.limit
        + '，本次评估 ' + (evWin ? 'offset ' + evWin.offset + ' / limit ' + evWin.limit : '未声明') + '）' : '')
      + ' —— 同一份 CSV 但窗口不同，AUC 不可比');
  }

  const dp = checkDataProvenance(ev);
  if (dp.code === 'EVAL_NO_DATA_PROVENANCE') {
    // 历史产物（本改动之前产出）没有 data_provenance 字段。以前这里是「文件路径恰好等于生产权重
    // 就放过」，等于把「这条底线有多软」藏进一个 if。现在改成【显式 + 可过期】的豁免声明：
    // 声明在 ml/data_provenance.js 的 EVAL_WAIVERS，到期自动变红，并随 /api/ml/snapshot 暴露。
    const wv = dataProv.waiverFor(res.eval_path);
    if (!wv.ok) return reject(wv.code, wv.detail);
    res.waiver = {
      code: wv.code, scope: wv.scope, reason: wv.reason,
      accepted_at: wv.accepted_at, expires_at: wv.expires_at, expires_in_days: wv.expires_in_days,
    };
  } else if (!dp.ok) return reject(dp.code, dp.detail);

  // ③-b P0-3：bid 归一档位一致性。改了归一却没换权重（或换了新档权重却没开运行时），
  //     文件照样能加载、AUC 照样好看，但每个 bid 槽位都落在训练分布之外 —— 又一个静默降级。
  //     运行时 / 权重 spec / 评估产物三者必须声明同一档位；历史产物缺声明一律按 legacy 处理。
  const bn = bidNorm.checkSpecConsistency(spec, ev);
  res.bid_norm = bn;
  if (!bn.ok) {
    return reject(BID_NORM_MISMATCH, 'bid 归一档位不一致（' + bn.problems.join('；') + '）：' + bn.how);
  }

  // ④ 评估产物必须真的是评这份权重，且用在同一个留出段上——否则数字不可比。
  //    只换权重不重跑评估 → 指标是上一份模型的，AUC 好看却与这段权重无关。
  if (ev.model) {
    const evModel = path.resolve(ROOT, String(ev.model));
    if (evModel !== p) {
      return reject('EVAL_STALE_MODEL', '评估产物评的是 ' + evModel + '，不是 ' + p + '（评估已过期）');
    }
  }
  if (!base.eval) return reject('NO_BASELINE_EVAL', '读不到生产基线评估产物，无法比对: ' + PINNED_EVAL);
  const bm = base.eval.metrics || {};
  const m = ev.metrics || {};
  const baseOffset = Number(base.eval.offset);
  const evOffset = Number(ev.offset);
  // 只比起点不比条数：起点相同 = 同一留出段（多评几条仍是同分布）；起点不同 = 不可比。
  // 这条护栏正对着「用训练段自评」这个陷阱（offset=0 会让训练行混进留出，AUC 虚高）。
  if (Number.isFinite(baseOffset) && Number.isFinite(evOffset) && baseOffset !== evOffset) {
    return reject('EVAL_SPLIT_MISMATCH',
      '留出起点 offset=' + evOffset + '，生产基线是 ' + baseOffset + '；不同留出段的 AUC 不可比'
      + '（用训练段自评会虚高）');
  }

  if (ev.pass !== true) {
    const failed = (Array.isArray(ev.gates) ? ev.gates : []).filter(g => !g.ok)
      .map(g => g.name + '=' + g.got).join('; ');
    return reject('EVAL_GATES_NOT_PASS', '评估结论 pass≠true' + (failed ? '：' + failed : ''));
  }
  if (!(Number(m.auc_ctr) >= Number(bm.auc_ctr) - TOL)) {
    return reject('AUC_CTR_BELOW_BASELINE',
      'AUC(CTR)=' + m.auc_ctr + ' < 生产基线 ' + bm.auc_ctr);
  }
  if (!(Number(m.auc_cvr) >= Number(bm.auc_cvr) - TOL)) {
    return reject('AUC_CVR_BELOW_BASELINE',
      'AUC(CVR)=' + m.auc_cvr + ' < 生产基线 ' + bm.auc_cvr);
  }
  const ece = m.ece_ctr_calibrated != null ? m.ece_ctr_calibrated : m.ece_ctr;
  if (!(Number(ece) <= ECE_MAX + TOL)) {
    return reject('ECE_TOO_HIGH', 'ECE(CTR)=' + ece + ' > ' + ECE_MAX);
  }

  return Object.assign(res, {
    ok: true, code: 'OK',
    detail: 'shape / provenance / holdout eval 全部对齐'
      + '（AUC_CTR=' + m.auc_ctr + ' ≥ ' + bm.auc_ctr + '，AUC_CVR=' + m.auc_cvr + ' ≥ ' + bm.auc_cvr
      + '，ECE=' + ece + ' ≤ ' + ECE_MAX + '，offset=' + evOffset
      + '，data_provenance=' + (ev.data_provenance || 'legacy-未声明') + '）',
  });
}

module.exports = {
  admit, checkDataProvenance, evalPathOf, evalCandidatesOf, shapeOf, baseline,
  PINNED_WEIGHT, PINNED_EVAL, TRUSTED_PROVENANCE, ECE_MAX, BID_NORM_MISMATCH,
};
