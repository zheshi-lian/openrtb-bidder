'use strict';
/**
 * feature_contract.js —— 神经塔特征契约 SSOT（在线侧唯一真源）
 * ============================================================================
 * 背景（2026-11-08 架构收口）：
 * 此前「列 → 归一化」有两份实现：
 *   · 训练侧 `ml-pipeline/preprocess.js:122 normDense()` 支持 9 个 v2 稠密 + 10 个 v3 AI 稠密；
 *   · 在线侧 `marketing-agent/agent-core/model/neural_cvr.js:31 normDense()` 只认
 *     bid/hour/crowd，其余一律 `return 0`。
 * 生产权重内嵌 `spec.denseCols` 是 9 列，所以在线 predictions 有 6 列恒为 0 ——
 * 这是 training/serving skew，不是「等数据规模」能解决的问题。
 *
 * 本文件把归一规则收成 bidder 仓库内的单一真源，在线推理（ml/neural_runtime.js）、
 * 离线评测（eval_harness.js）、契约护栏（scripts/verify_feature_contract.js）共用。
 * 训练侧 `ml-pipeline/preprocess.js` 仍是独立仓库里的源实现；护栏会逐列比对两者的
 * 输出是否一致，仓库外目录不在位时明确 SKIP，绝不假装验过。
 *
 * 纪律：改这里的规则必须同步改训练侧，并跑 scripts/verify_feature_contract.js。
 */
const CONTRACT_VERSION = '2026-11-08.1';
const CONTRACT_SOURCE = 'ml-pipeline/preprocess.js:93-146 (逐字对齐)';

// 顺序即模型槽位顺序；与权重 JSON 内嵌 spec.denseCols / spec.fields 必须一致。
const DENSE_V2 = ['bid', 'hour', 'crowd', 'freq', 'camp_ctr', 'cre_ctr', 'pub_ctr', 'dow', 'pub_adnet'];
const AI_DENSE = ['ai_turn', 'ai_depth', 'ai_cge', 'ai_dur', 'ai_retry', 'ai_tool', 'ai_units', 'ai_edit', 'ai_interrupt', 'ai_intent'];
const DENSE_V3 = DENSE_V2.concat(AI_DENSE);
const SPARSE_FIELDS_V2 = ['industry', 'goal', 'channel', 'creative', 'adunit', 'os', 'ctag'];
const SPARSE_FIELDS_V3 = SPARSE_FIELDS_V2.concat(['ai_moment', 'ai_modality']);
const REAL_BUCKETS = 4096;

const RATE_COLS = ['freq', 'camp_ctr', 'cre_ctr', 'pub_ctr'];
const UNIT_COLS = ['ai_depth', 'ai_cge', 'ai_edit', 'ai_interrupt', 'ai_intent'];
const SUPPORTED = new Set(DENSE_V3);

/**
 * 与训练侧 `preprocess.js:122-146` 逐字同构。
 * 注意 RATE_COLS 的兜底公式不能简化：导出侧已归一到 [0,1]，但回放/直传可能给原始比率，
 * 简化会让 sigmoid 饱和。
 */
function normDense(col, v) {
  const x = Number(v);
  if (!isFinite(x)) return 0;
  if (col === 'bid') return x / 10;
  if (col === 'hour') return (x % 24) / 24;
  if (col === 'crowd') return (x % 5) / 5;
  if (RATE_COLS.indexOf(col) >= 0) {
    return (x >= 0 && x <= 1) ? x
      : (Math.max(-1, Math.min(1, Math.log(Math.max(1e-6, Math.min(1 - 1e-6, x)) / Math.max(1e-6, 1 - x)) / 4)) + 1) / 2;
  }
  if (col === 'dow') return (x % 7) / 7;
  if (col === 'pub_adnet') return Math.max(0, Math.min(1, x / 5));
  if (col === 'ai_turn') return Math.max(0, Math.min(1, x / 20));
  if (col === 'ai_dur') return Math.max(0, Math.min(1, x / 1800));
  if (col === 'ai_retry') return Math.max(0, Math.min(1, x / 5));
  if (col === 'ai_tool') return Math.max(0, Math.min(1, x / 10));
  if (col === 'ai_units') return (x % 5) / 4;
  if (UNIT_COLS.indexOf(col) >= 0) return (x >= 0 && x <= 1) ? x : 0;
  return 0;
}

/** 按权重内嵌 spec 生成稠密向量；不再有「只认三列」的静默归零。 */
function denseOf(spec, row) {
  const cols = (spec && spec.denseCols) || [];
  const r = row || {};
  return cols.map(c => normDense(c, r[c]));
}

/** 哪些稠密列本契约无法归一（运行时可观测，护栏据此 FAIL）。 */
function unsupportedOf(spec) {
  return (((spec && spec.denseCols) || []).filter(c => !SUPPORTED.has(c)));
}

module.exports = {
  CONTRACT_VERSION, CONTRACT_SOURCE,
  DENSE_V2, AI_DENSE, DENSE_V3, SPARSE_FIELDS_V2, SPARSE_FIELDS_V3, REAL_BUCKETS,
  normDense, denseOf, unsupportedOf,
};
