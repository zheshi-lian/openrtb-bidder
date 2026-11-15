'use strict';
/**
 * ml/bid_norm.js —— bid 归一【档位】的唯一真源（P0-3，2026-11-12）
 * ============================================================================
 * 缺口：在线 ml/neural_bridge.js 与导出 export_reallog.js 都把出价硬裁到 [0.5, 5.5] 元，
 *       再由 feature_contract 的 bid/10 归一。¥5.5 以上的计划在特征上完全不可区分，
 *       只剩一个 _ood_bid 标记 —— 高价段分辨率是真丢了。
 *
 * 但不能「直接把 bid/10 换成 log1p」：models/production.esmm.json 的全部 bid 槽位
 * 都是在 x/10 上训出来的，单改在线侧会让每一笔预测都落在训练分布之外（静默全错）。
 * 所以本模块把归一规则做成【显式档位】，并配一道 spec 一致性闸门：
 *
 *   legacy（默认，档位关闭）  x/10                 —— 与在盘生产权重同批，行为逐字不变
 *   log1p （可选，默认关）    log1p(x)/log1p(10)   —— 保留高价段分辨率
 *
 * 开档位的三个前置条件缺一不可（缺任何一个，闸门拒载并回落 LR，绝不静默降级）：
 *   ① 训练侧 ml-pipeline/preprocess.js 用同一公式产出新权重；
 *   ② 新权重 spec 内嵌 bid_norm_mode='log1p'，配套 eval 产物顶层也声明同档位；
 *   ③ 运行时显式 BID_NORM_MODE=log1p，且权重/评估声明与运行时三者同档。
 *
 * 纪律：档位切换等于换 neural_spec 轴心（见 model_baseline.js 的 axes），必须与
 *       feature_schema / neural_spec / data_batch 三轴心同批切换，不许单独上线。
 *       导出侧仍写原始 CPM 元值，归一永远只在契约层发生（不许在导出或 bridge 里写第二套）。
 *
 * 纯函数、零依赖，可被引擎运行期与护栏脚本同时 require。
 */
const MODES = Object.freeze({ legacy: 'legacy', log1p: 'log1p' });
const DEFAULT_MODE = MODES.legacy;
const ENV_KEY = 'BID_NORM_MODE';
const SPEC_KEY = 'bid_norm_mode';
const HOW = '改归一必须【训练侧 + 在线侧 + 新权重 + 配套 eval】同批上线，三者声明同一档位；'
  + '本轮默认 legacy 且关闭，不得单独切换（见 ml/bid_norm.js / model_baseline.js 三轴心）';

function known(mode) { return Object.keys(MODES).indexOf(String(mode)) >= 0; }

/**
 * 运行时档位。默认 legacy / enabled=false。
 * env 里写了未知值 → fail-closed 回落 legacy 并带 note，绝不猜一个档位去跑生产。
 */
function runtimeMode(env) {
  const e = env || process.env;
  const raw = String(e[ENV_KEY] == null ? '' : e[ENV_KEY]).trim().toLowerCase();
  if (!raw) return { mode: DEFAULT_MODE, enabled: false, source: 'default', note: '' };
  if (!known(raw)) {
    return { mode: DEFAULT_MODE, enabled: false, source: 'invalid_env_fallback',
      note: ENV_KEY + '=' + raw + ' 不是受支持档位，回落 ' + DEFAULT_MODE + '（fail-closed）' };
  }
  return { mode: raw, enabled: raw !== DEFAULT_MODE, source: 'env', note: '' };
}

/** 权重没写 bid_norm_mode = 历史产物（在 x/10 上训的），按 legacy 对待，不许把线上基线踢下线。 */
function declaredModeOfSpec(spec) {
  const v = spec && spec[SPEC_KEY];
  return (v == null || String(v).trim() === '') ? DEFAULT_MODE : String(v).trim().toLowerCase();
}
/** 评估产物顶层（或 ev.spec）声明它评的是哪个档位；历史产物同样回落 legacy。 */
function declaredModeOfEval(ev) {
  const v = ev && (ev[SPEC_KEY] || (ev.spec && ev.spec[SPEC_KEY]));
  return (v == null || String(v).trim() === '') ? DEFAULT_MODE : String(v).trim().toLowerCase();
}

/**
 * 按档位归一 bid。输入是【元】（导出侧写原始 CPM 元值，bridge 已裁到训练支持区间）。
 * 非有限值一律 0，与 feature_contract.normDense 的兜底口径一致。
 */
function normBid(x, mode) {
  const n = Number(x);
  if (!Number.isFinite(n)) return 0;
  if (mode === MODES.log1p) return Math.log1p(Math.max(0, n)) / Math.log1p(10);
  return n / 10;
}

/**
 * 权重 spec 一致性闸门：运行时 / 权重 / 评估三者必须同档。
 * 这是「改归一却没换权重」与「换了新档权重却没开运行时」两类静默事故的共同拦截点。
 */
function checkSpecConsistency(spec, ev, opts) {
  const rt = runtimeMode(opts && opts.env);
  const weight = declaredModeOfSpec(spec);
  const evaluation = declaredModeOfEval(ev);
  const problems = [];
  if (!known(weight)) problems.push('权重声明了未知档位 ' + weight);
  if (!known(evaluation)) problems.push('eval 声明了未知档位 ' + evaluation);
  // env 写了未知档位时 rt 已回落 legacy，此时「新档权重 + 无效 env」同样必须拒绝，
  // 不能因为 rt.note 存在就跳过比较 —— 否则等于给静默降级留了后门。
  if (weight !== rt.mode) problems.push('权重=' + weight + ' ≠ 运行时=' + rt.mode);
  if (evaluation !== weight) problems.push('eval=' + evaluation + ' ≠ 权重=' + weight);
  return {
    ok: problems.length === 0,
    runtime: rt.mode, weight, eval: evaluation,
    enabled: rt.enabled, runtime_source: rt.source, runtime_note: rt.note,
    problems, how: HOW,
    code: problems.length ? 'BID_NORM_MISMATCH' : 'OK',
  };
}

module.exports = {
  MODES, DEFAULT_MODE, ENV_KEY, SPEC_KEY, HOW,
  known, runtimeMode, declaredModeOfSpec, declaredModeOfEval,
  normBid, checkSpecConsistency,
};
