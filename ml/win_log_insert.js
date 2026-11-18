'use strict';
/**
 * ml/win_log_insert.js —— bid_win_log / bid_req_log 的 INSERT 构造器（纯函数，不做 IO）
 * ============================================================================
 * 为什么单独抽出来（2026-11-17）：这段逻辑两次出事，两次都不是"想错了"而是"数错了"——
 *   ① 23 列 vs 18 列的老生产者混批 → 整批参数错位，真实胜出行（含 nn_*_raw 神经样本）连坐丢失；
 *   ② 来源标记按整条语句一个常量 → 演示行与真实成交同批时，必然有一半行在撒谎。
 * 这两类错误都只能靠"真的把 SQL 和参数构造出来数一遍"才发现，靠读代码或真库都不划算。
 * 抽成纯函数后，scripts/verify_win_log_insert.js 可以直接断言：
 *   列数 == 值数、占位符数 == 参数数、第 i 行的来源落在第 i 行的位置上、畸形行被丢掉后下标不错位。
 */
// 23 个业务列（顺序即绑定顺序，与 enqueueLog 的行数组一一对应）
// 列语义（说明只留在这里，别再在调用点写第二份）：
//   is_test   测试流量（不进入生产填充率分母；报表统一按它排除）
//   billable  0 = 重放/审计留痕，不进报表分子、不参与分成
//   product_key（2026-10-26）产品维度归因，请求/胜出各带一份
//   partner / traffic_class（2026-11-01）需求方名 / 真人-代理流量分类（human/suspect/bot/unknown）
//   feat_ml（2026-11-04）竞价决策用的 ml v4 29 维向量（回流打标签时回填训练样本；feat 是旧 8 维，不可混）
//   nn_ctr_raw/nn_cvr_raw（2026-11-06）决策时刻的未校准原始分，neural:* 校准器的整流样本源
//   第 24 列 label_source 由 buildWinInsert 在 tagged 时追加，值按行绑定（见下）
const WIN_COLS = '(campaign_id,creative_id,imp_id,req_id,price_micros,publisher,consent,feat,feat_ml,ad_unit_id,device_type,country,ad_format,os,device_model,device_id,is_test,billable,product_key,partner,traffic_class,nn_ctr_raw,nn_cvr_raw)';
const WIN_COLS_N = 23;
// req 行不带来源列（请求不是训练样本）；cats = 请求侧生效品类并集（逗号分隔）
const REQ_COLS = '(req_id,publisher,ad_unit_id,is_test,product_key,cats)';
const REQ_COLS_N = 6;

/**
 * 把 win 缓冲项（{row, source}）拆成「形状合法的行 + 与之逐行对应的来源」。
 * 一次循环同时 push，天然不会错位；畸形行（老生产者的 18 列行）与它的来源一起丢弃。
 * @returns {{rows: Array<Array>, srcs: string[], dropped: number}}
 */
function packWin(items) {
  const rows = [], srcs = [];
  let dropped = 0;
  for (const it of (items || [])) {
    const row = it && it.row;
    if (!Array.isArray(row) || row.length !== WIN_COLS_N) { dropped++; continue; }
    rows.push(row);
    srcs.push(it && it.source != null ? String(it.source) : '');
  }
  return { rows, srcs, dropped };
}

/**
 * 胜出行 INSERT。tagged=true 时多一列 label_source，值按行绑定（srcs[i]）。
 * 列补不出来（tagged=false）就整列不加 —— 所有行回落成空标记 = unknown，绝不假装真实。
 */
function buildWinInsert(rows, srcs, tagged) {
  const ph = '(' + new Array(WIN_COLS_N).fill('?').join(',') + (tagged ? ',?' : '') + ')';
  const sql = 'INSERT INTO bid_win_log ' + WIN_COLS.slice(0, -1) + (tagged ? ',label_source' : '') + ')'
    + ' VALUES ' + rows.map(() => ph).join(',');
  const params = [];
  for (let i = 0; i < rows.length; i++) {
    for (let k = 0; k < WIN_COLS_N; k++) params.push(rows[i][k]);
    if (tagged) params.push(srcs && srcs[i] != null ? String(srcs[i]) : '');
  }
  return { sql, params };
}

/** 请求行 INSERT（无来源列：请求不是训练样本）。 */
function buildReqInsert(rows) {
  const ph = '(' + new Array(REQ_COLS_N).fill('?').join(',') + ')';
  return {
    sql: 'INSERT INTO bid_req_log ' + REQ_COLS + ' VALUES ' + rows.map(() => ph).join(','),
    params: [].concat.apply([], rows),
  };
}

// 只导出调用方真正用到的：列数（server 的告警文案 + 测试的行工厂）与三个函数。
module.exports = { WIN_COLS_N, packWin, buildWinInsert, buildReqInsert };
