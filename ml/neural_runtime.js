'use strict';
/**
 * neural_runtime.js —— 在线神经推理运行时（bidder 仓库内，零跨仓库依赖）
 * ============================================================================
 * 背景（2026-11-08 架构收口）：
 * 旧链路 `ml/neural_bridge.js` → `../../marketing-agent/agent-core/model/neural_cvr`
 * → `../../../ml-pipeline/core/ml` 是【运行时】跨两个独立 git 仓库的 require。
 * 单独部署 bidder 仓库时，neural_bridge 的 try/catch 只打一条 warn 就静默回落 LR，
 * 看板上仍显示「影子留痕正常」，很难发现神经通道根本没加载。
 *
 * 本文件把在线所需的三件事收进 bidder：
 *   ① ESMM 前向内核：ml/esmm_core.js（ml-pipeline/core/ml.js 的逐字 vendor 快照，
 *      用 SHA256 护栏盯住漂移；训练侧仍是源，快照只能整体替换不能手改）；
 *   ② 特征归一：ml/feature_contract.js（修掉旧 normDense 只认三列的 skew）；
 *   ③ provenance 白名单 / translateRow / predict：本文件。
 * 对外接口刻意与旧 neural_cvr.js 完全一致（predict/load/translateRow/predictECPM/
 * buildESMM/hashId），离线工具可平滑切过来。
 */
const fs = require('fs');
const { buildESMM, hashId, copyParamsInto } = require('./esmm_core');
const contract = require('./feature_contract');

let _cache = null;
function load(file) {
  const art = JSON.parse(fs.readFileSync(file, 'utf8'));
  // 白名单：real-public / real-db-reallog 可生产加载；sim-verify 仅 NEURAL_VERIFY=1 沙箱可加载。
  // 与旧 neural_cvr.js 逐字同口径，防止「不可服务」模型溜进在线打分。
  const prov = art.spec && art.spec.provenance;
  const allowed = ['real-public', 'real-db-reallog'];
  if (process.env.NEURAL_VERIFY === '1' && prov === 'sim-verify') allowed.push('sim-verify');
  if (!allowed.includes(prov)) {
    throw new Error('[neural] 拒绝加载非生产模型(provenance=' + String(prov) + '): ' + file
      + ' —— 仅允许 real-public / real-db-reallog' + (process.env.NEURAL_VERIFY === '1'
        ? '（当前 NEURAL_VERIFY=1 额外允许 sim-verify，仅供沙箱验证，禁止用于真实出价）' : '（生产模式不含 sim-verify）'));
  }
  const unsupported = contract.unsupportedOf(art.spec);
  if (unsupported.length) {
    throw new Error('[neural] 权重 spec 含本契约不支持的稠密列: ' + unsupported.join(',')
      + ' —— 先用 scripts/verify_feature_contract.js 对齐训练侧与在线侧');
  }
  const model = buildESMM(art.spec);
  copyParamsInto(model, art.params);   // 原地拷贝：forward 闭包捕获原始数组引用
  return { art, model };
}

function translateRow(spec, row) {
  // 统一多任务模型：reallog 4 稀疏 + 3 稠密落在各自的 block 起点。
  if (spec.unified) {
    const sparse = new Array(spec.nSparse).fill(0);
    const [s0] = spec.sparseBlocks.reallog;
    const rb = spec.sparseBuckets[s0] || 4096;
    const feats = ['industry', 'goal', 'channel', 'creative'];
    for (let i = 0; i < 4; i++) sparse[s0 + i] = hashId(row[feats[i]], rb);
    const dense = new Array(spec.nDense).fill(0);
    const [d0] = spec.denseBlocks.reallog;
    // P0-3：与非 unified 分支共用同一档位公式（默认 legacy 时等价于 normDense('bid', ...)）
    dense[d0] = contract.normBidFor(spec, row.bid);
    dense[d0 + 1] = contract.normDense('hour', row.hour);
    dense[d0 + 2] = contract.normDense('crowd', row.crowd || 0);
    return { dense, sparse, seq: row.seq };
  }
  const fields = spec.fields || ['industry', 'goal', 'channel', 'creative'];
  const bk = spec.sparseBuckets || fields.map(() => contract.REAL_BUCKETS);
  const sparse = fields.map((f, i) => hashId(row[f], bk[i] || contract.REAL_BUCKETS));
  // 关键修复：旧实现用自己的 normDense 只认 bid/hour/crowd，其余 6 列恒 0。
  return { dense: contract.denseOf(spec, row), sparse, seq: row.seq };
}

function predict(file, row) {
  if (!_cache || _cache.file !== file) _cache = { file, ...load(file) };
  const { art, model } = _cache;
  const pr = model.predict(translateRow(art.spec, row));
  return { ctr: pr.ctr, cvr: pr.cvr, ctcvr: pr.ctcvr };
}

function predictECPM(file, row, bid) {
  const pr = predict(file, row);
  const pctr = pr.ctr != null ? pr.ctr : 1;
  const pcvr = pr.cvr != null ? pr.cvr : 1;
  return {
    ctr: pr.ctr, cvr: pr.cvr, ctcvr: pr.ctcvr,
    eCPM_ctr: bid * pctr,
    eCPM_cvr: bid * pcvr,
    eCPM_ctcvr: bid * pctr * pcvr,
  };
}

/** 供 /api/ml/* 与护栏观测：权重 spec 有没有本契约无法归一的列。 */
function coverage(spec) { return contract.unsupportedOf(spec); }

module.exports = {
  load, translateRow, predict, predictECPM, coverage,
  buildESMM, hashId,
  normDense: contract.normDense,
  CONTRACT_VERSION: contract.CONTRACT_VERSION,
};
