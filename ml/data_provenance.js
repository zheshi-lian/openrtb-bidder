'use strict';
/**
 * ml/data_provenance.js —— 样本来源在【运行时侧】的入口
 * ============================================================================
 * 分工（2026-11-15 收敛，别再各写一份）：
 *   ml/provenance_core.js  判定内核：取值表 / provenanceOf / scanCsv（含 dataset_id 内容指纹）/
 *                          summarize / toDataScan。它是训练仓库 ml-pipeline/provenance.js 的
 *                          【逐字快照】，由 scripts/verify_feature_contract.js 的 C33 用 sha256
 *                          比对（与 ml/esmm_core.js ↔ ml-pipeline/core/ml.js 同一套 vendor 做法）。
 *   本文件                 运行时增量：库内标记列（ensure / MARKER_COLUMN）、
 *                          历史评估产物缺来源的可过期豁免（EVAL_WAIVERS）。
 *
 * 2026-11-12 复盘（这套东西存在的唯一理由）：
 *   gen_reallog_rule.js 按人工世界规律直写 bid_win_log / conv_log，写的是 billable=1, is_test=0 ——
 *   与真实计费胜出完全同形；而 export_reallog.js 的筛选条件恰好是 billable=1 AND is_test=0，
 *   provenance 又硬编码成 'real-db-reallog'。于是规则合成数据一路过闸进训练与评估：
 *   data/reallog_v6.csv 的 CTR 0.4505 是生成器 sigmoid 截距（-0.35 + 各项权重）的产物，
 *   不是测出来的点击率；它的 AUC 0.7629 也已贴在生成器的贝叶斯上限 0.7641 上。
 *
 * 判据三层：① 写（规则生成器落 rule-synth；真实链路 server.js flushLog 落 real-db-reallog）
 *          ② 导（按行透传给 CSV）
 *          ③ 门（eval_harness 判留出集来源、model_gate 复核权重与评估产物）。
 */
const path = require('path');
const core = require('./provenance_core');

const {
  REAL, RULE, SYNTHETIC, UNKNOWN, TRUSTED, PROVENANCE_COLUMN,
  provenanceOf, isTrusted, scanCsv, summarize, toDataScan,
} = core;

// 仓库根（本文件在 ml/ 下）—— 只用于把绝对路径归一成 models/xxx.eval.json 这种 scope 写法。
const ROOT = path.resolve(__dirname, '..');

// bid_win_log 上的标记列（不放 is_test：导出侧本来就用 is_test=0 过滤，标记进去等于把样本删掉）
// 空值 = 没打标 = unknown（2026-11-17 起）：真实写入点必须显式写 real-db-reallog。
const MARKER_COLUMN = 'label_source';
const RULE_MARKER = 'rule-synth';      // 落库值，短

/**
 * 幂等补列：只在缺列时 ALTER，不动任何已有数据（与 conv_log_schema.ensure 同一套路）。
 * 失败不抛：导出/生成器需要各自决定「没标记时是继续还是停」。
 * @returns {Promise<{ready:boolean, added:string[], error?:string}>}
 */
async function ensure(pool) {
  try {
    const [rows] = await pool.query('SHOW COLUMNS FROM bid_win_log');
    const have = new Set((rows || []).map(r => String(r.Field)));
    if (have.has(MARKER_COLUMN)) return { ready: true, added: [] };
    await pool.query('ALTER TABLE bid_win_log ADD COLUMN ' + MARKER_COLUMN
      + " VARCHAR(24) NOT NULL DEFAULT ''");
    return { ready: true, added: [MARKER_COLUMN] };
  } catch (e) {
    return { ready: false, added: [], error: e.message };
  }
}

/**
 * 历史评估产物的「缺 data_provenance」豁免（2026-11-15 取代此前的路径容忍）
 * ============================================================================
 * 此前 model_gate 里是 `if (p === PINNED_WEIGHT) res.legacy_data_provenance = true`：
 * 用「文件路径恰好等于生产权重」来表达「这条底线暂时是软的」。两个问题：
 *   ① 谁都不知道这条底线有多软、软到哪天 —— 没有到期日，等于永久；
 *   ② 容忍写在代码分支里，/api/ml/snapshot 看不见，运维只能翻源码才知道基线是豁免态。
 * 现在改成显式声明：scope（哪一份产物）+ 理由 + 到期日。到期自动变红，逼着换可比基线。
 * 注意：这不是「来源判定的豁免」—— 它只覆盖【本改动之前产出的冻结产物】缺字段这一种情况；
 * 任何候选、任何新产物都不在 scope 里，缺字段照旧直接拒绝（EVAL_NO_DATA_PROVENANCE）。
 */
const EVAL_WAIVERS = Object.freeze([Object.freeze({
  scope: 'models/production.eval.json',
  code: 'LEGACY_NO_DATA_PROVENANCE',
  reason: 'reallog_v6 无 provenance 列（规则合成快照），冻结产物不得改写；豁免只覆盖这一份',
  accepted_at: '2026-11-12',
  expires_at: '2027-02-12',
  supersede_with: 'models/baseline_current.eval.json',
})]);

/** 到期判定只有这一处：waiverFor 与 waiverStatus 共用，避免两套日期算术漂开。 */
function _expiryOf(w, now) {
  const exp = Date.parse(w.expires_at + 'T00:00:00Z');
  return { exp, days: Math.ceil((exp - now) / 86400000), expired: !(exp > now) };
}

/** 绝对/相对路径 → 仓库相对的 scope 写法（统一用 /）。 */
function _scopeOf(p) {
  const rel = path.relative(ROOT, path.resolve(String(p == null ? '' : p)));
  return rel.split(path.sep).join('/');
}

/**
 * 缺 data_provenance 时，这份评估产物有没有可用的豁免。
 * @returns {{ok:boolean, code:string, detail:string, scope?:string, reason?:string,
 *            accepted_at?:string, expires_at?:string, expires_in_days?:number}}
 */
function waiverFor(evalPath, nowMs) {
  const now = nowMs == null ? Date.now() : Number(nowMs);
  const rel = _scopeOf(evalPath);
  const w = EVAL_WAIVERS.find(x => x.scope === rel);
  if (!w) {
    return {
      ok: false, code: 'EVAL_NO_DATA_PROVENANCE', scope: rel,
      detail: '评估产物未声明 data_provenance（留出集来源），且不在任何豁免声明里: ' + rel,
    };
  }
  const e = _expiryOf(w, now);
  if (e.expired) {
    return {
      ok: false, code: 'EVAL_DATA_PROVENANCE_WAIVER_EXPIRED', scope: rel,
      detail: '来源豁免已过期（' + w.expires_at + '）：' + w.reason
        + '；请用带 provenance 的 CSV 重跑评估并产出 ' + w.supersede_with,
    };
  }
  return {
    ok: true, code: w.code, scope: rel, reason: w.reason,
    accepted_at: w.accepted_at, expires_at: w.expires_at, expires_in_days: e.days,
  };
}

/** 全部豁免的当前状态（给 /api/ml/snapshot 用，运维不必翻源码）。 */
function waiverStatus(nowMs) {
  const now = nowMs == null ? Date.now() : Number(nowMs);
  return EVAL_WAIVERS.map(w => {
    const e = _expiryOf(w, now);
    return {
      scope: w.scope, code: w.code, reason: w.reason,
      accepted_at: w.accepted_at, expires_at: w.expires_at,
      expires_in_days: e.days, expired: e.expired, supersede_with: w.supersede_with,
    };
  });
}

module.exports = {
  REAL, RULE, SYNTHETIC, UNKNOWN, TRUSTED,
  MARKER_COLUMN, RULE_MARKER, PROVENANCE_COLUMN,
  provenanceOf, isTrusted, ensure, scanCsv, summarize, toDataScan,
  EVAL_WAIVERS, waiverFor, waiverStatus,
};
