'use strict';
// 神经塔「未校准原始分」落库前的唯一数值闸门。
//
// 纪律：null / undefined / '' 必须原样保持 NULL，绝不能走 Number(null) === 0 变成 0 分。
// 0 分会被 feature_store.neuralPairs() 当成一条真实决策样本，拟合出根本不存在的校准曲线；
// 这正是「模型没跑却有一堆 neural:* 样本」这类幽灵数据的来源。

function finiteOrNull(v) {
  if (v === null || v === undefined || v === '') return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

// 同时兼容 bid.ext.feat_nn 的 {ctr,cvr} 与 neural_bridge 的 {raw_ctr,raw_cvr}。
function rawPair(nn) {
  if (!nn || typeof nn !== 'object') return { ctr: null, cvr: null };
  const ctr = nn.ctr != null ? nn.ctr : nn.raw_ctr;
  const cvr = nn.cvr != null ? nn.cvr : nn.raw_cvr;
  return { ctr: finiteOrNull(ctr), cvr: finiteOrNull(cvr) };
}

function hasBoth(pair) {
  return !!(pair && pair.ctr !== null && pair.cvr !== null);
}
// 神经 sigmoid 原始分恒在 (0,1)：0/1 以及越界值都只可能是幽灵数据，不能当有效样本落库。
function hasUsablePair(pair) {
  return hasBoth(pair) && pair.ctr > 0 && pair.ctr < 1 && pair.cvr > 0 && pair.cvr < 1;
}

module.exports = { finiteOrNull, rawPair, hasBoth, hasUsablePair };
