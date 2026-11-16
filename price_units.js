// price_units.js —— 价格量纲 SSOT（2026-11-16 底价 / 胜率曲线单位修复）
//
// 全仓价格字段有两套量纲，混用会静默差 1000 倍，页面还不会报错（会被 0.5 元下限伪装成"合理值"）：
//
//   ① 钱口径 —— 单次曝光 micros
//      bid_win_log.price_micros / adv_ledger.charge_micros / daily_spend / 媒体分成 / SSP 收入
//      = CPM micros ÷ 1000（见 server.js impressionMicros()）
//      ¥12 CPM ≈ 12_000 micros / 次曝光
//
//   ② 报价口径 —— CPM micros
//      OpenRTB bid.price / bid_bid_log.price_micros / adv_campaign.target_cpm_micros
//      ¥12 CPM = 12_000_000 micros
//
// 底价（ad_units.floor_cny / waterfall_rules.floor_cny）用「元 CPM」表达，所以：
//   成交价 → 元 CPM       ：winMicrosToCpmCny   （÷1e3）
//   元 CPM → 成交价同量纲  ：cpmCnyToWinMicros   （×1e3，拿候选底价和成交价比大小用这个，不是 ×1e6）
//   报价 → 元 CPM         ：bidMicrosToCpmCny   （÷1e6）
//   元 CPM → 报价 micros   ：cpmCnyToBidMicros   （×1e6）
//
// 纪律：任何把成交价（bid_win_log）换算成「元」的地方都必须走这里，禁止再手写 /1e6 或 *1e6。
'use strict';

// 1 元 CPM = 1000 次曝光 micros（每千次曝光 1 元 → 每次曝光 0.001 元 = 1000 micros）
const WIN_MICROS_PER_CPM_CNY = 1e3;

// 单次曝光 micros → 元 CPM
function winMicrosToCpmCny(micros) {
  return (Number(micros) || 0) / WIN_MICROS_PER_CPM_CNY;
}

// 元 CPM → 单次曝光 micros（与 bid_win_log.price_micros 同量纲，可直接比较）
function cpmCnyToWinMicros(cny) {
  return (Number(cny) || 0) * WIN_MICROS_PER_CPM_CNY;
}

// 报价 CPM micros → 元 CPM
function bidMicrosToCpmCny(micros) {
  return (Number(micros) || 0) / 1e6;
}

// 元 CPM → 报价 CPM micros
function cpmCnyToBidMicros(cny) {
  return (Number(cny) || 0) * 1e6;
}

module.exports = {
  WIN_MICROS_PER_CPM_CNY,
  winMicrosToCpmCny,
  cpmCnyToWinMicros,
  bidMicrosToCpmCny,
  cpmCnyToBidMicros,
};
