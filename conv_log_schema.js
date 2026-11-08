'use strict';
/**
 * conv_log_schema.js —— 收入回传的口径单一真源（SSOT）
 * ===========================================================================
 * 平台自建 S2S 一直都有（POST /api/track/conversion），缺的不是端点，是三件事：
 *   ① 金额币种没有落库 → 多币种会被当成同一个数；
 *   ② 回传来源没有落库 → 联调/自测造的金额和真实客户金额混在一起；
 *   ③ export_reallog.js 的 SQL 只认 amount>0，会把 ② 的测试金额当成
 *      provenance=real-db-reallog 的 pLTV 标签，名不副实。
 *
 * 本模块把判据集中一处：写入侧用它补列/补值，导出侧用它过滤与归一，
 * 回归用它做纯函数断言。任何一边都不许再自己写一份「是不是可信回传」。
 *
 * provenance 纪律：只有 TRUSTED_SOURCES 且币种可解释的金额，
 * 才有资格进 real-db-reallog 的 LTV 标签。平台不猜汇率（BP 已写明静态汇率
 * 不可用于跨境结算）：非 CNY 必须由客户端折算成 CNY 并声明 fx_source。
 */
const BASE_CURRENCY = 'CNY';
const TRUSTED_SOURCES = ['s2s', 'mmp', 'attrib', 'manual'];
const FX_ASSUMED = 'assumed_1to1';
const FX_CLIENT_CONVERTED = 'client_converted_cny';
const FX_UNRESOLVED = 'unresolved';
// product_key（2026-11-08）：转化从胜出行继承的产品键，修「有转化没产品归因」的断链。
const EXTRA_COLUMNS = ['currency', 'fx_source', 'source', 'product_key'];

function isTrustedSource(s) {
  return TRUSTED_SOURCES.indexOf(String(s == null ? '' : s).trim().toLowerCase()) >= 0;
}

/** 从回传请求体归一币种口径。非 CNY 又没声明已折算 → 标 unresolved，导出侧排除。 */
function fxOf(body) {
  const b = body || {};
  const currency = String(b.currency || b.curr || BASE_CURRENCY).trim().toUpperCase().slice(0, 8) || BASE_CURRENCY;
  let fxSource = String(b.fx_source || '').trim().slice(0, 32);
  if (!fxSource) fxSource = currency === BASE_CURRENCY ? FX_ASSUMED : FX_UNRESOLVED;
  return { currency, fx_source: fxSource };
}

/**
 * 一条金额转化能否进 real-db-reallog 的 pLTV 标签。
 * @returns {{ok:boolean, amount_cny:number, reason:string, currency:string, fx_source:string, source:string}}
 */
function labelOf(row) {
  const r = row || {};
  const source = String(r.source == null ? '' : r.source).trim().toLowerCase();
  const currency = String(r.currency || BASE_CURRENCY).trim().toUpperCase() || BASE_CURRENCY;
  const fxSource = String(r.fx_source || '').trim().toLowerCase();
  const amount = Number(r.amount) || 0;
  const base = { amount_cny: 0, currency, fx_source: fxSource, source };
  if (!isTrustedSource(source)) return Object.assign(base, { ok: false, reason: 'UNTRUSTED_SOURCE' });
  if (currency === BASE_CURRENCY || currency === '') {
    return Object.assign(base, { ok: true, amount_cny: amount, reason: 'BASE_CURRENCY' });
  }
  if (fxSource === FX_CLIENT_CONVERTED) {
    return Object.assign(base, { ok: true, amount_cny: amount, reason: 'CLIENT_CONVERTED' });
  }
  return Object.assign(base, { ok: false, reason: 'FX_UNRESOLVED' });
}

/** 幂等幂等幂等：可重复执行；只在缺列时 ALTER，不动任何已有数据。 */
async function ensure(pool) {
  const [rows] = await pool.query('SHOW COLUMNS FROM conv_log');
  const have = new Set((rows || []).map(r => String(r.Field)));
  const missing = EXTRA_COLUMNS.filter(c => !have.has(c));
  if (!missing.length) return { added: [], ready: true };
  const defs = {
    currency: "ADD COLUMN currency VARCHAR(8) NOT NULL DEFAULT 'CNY'",
    fx_source: "ADD COLUMN fx_source VARCHAR(32) NOT NULL DEFAULT 'assumed_1to1'",
    source: "ADD COLUMN source VARCHAR(24) NOT NULL DEFAULT ''",
    product_key: "ADD COLUMN product_key VARCHAR(64) NOT NULL DEFAULT ''",
  };
  await pool.query('ALTER TABLE conv_log ' + missing.map(c => defs[c]).join(', '));
  return { added: missing, ready: true };
}

// 兼容写入：schema 迁移尚未完成时回退旧 INSERT，绝不因加列让热路径 500。
// 探测结果进程内缓存，正常路径零额外查询。
let _colsReady = null;
async function hasExtraColumns(pool) {
  if (_colsReady !== null) return _colsReady;
  try {
    const [r] = await pool.query("SHOW COLUMNS FROM conv_log LIKE 'currency'");
    _colsReady = !!(r && r.length);
  } catch (e) { _colsReady = false; }
  return _colsReady;
}

/**
 * 统一写入转化。opts.mmp=true 时保留原有的 provider 列写法（行为不变）。
 * source 由调用方按入口显式标注：s2s / mmp / attrib / self_test。
 * product_key（2026-11-08）：从胜出行继承的产品键，随转化落库。列未迁移时自动退回旧 INSERT，
 * 探测结果进程内缓存，绝不因加列让热路径 500。
 */
let _pkReady = null;
async function hasProductKey(pool) {
  if (_pkReady !== null) return _pkReady;
  try {
    const [r] = await pool.query("SHOW COLUMNS FROM conv_log LIKE 'product_key'");
    _pkReady = !!(r && r.length);
  } catch (e) { _pkReady = false; }
  return _pkReady;
}
async function insertConversion(pool, row, opts) {
  const o = opts || {};
  const r = row || {};
  const extra = await hasExtraColumns(pool);
  const pk = await hasProductKey(pool);
  const baseCols = o.mmp
    ? 'type,campaign_id,publisher,imp_id,amount,provider,event_name'
    : 'type,campaign_id,publisher,imp_id,amount,event_name';
  const baseVals = o.mmp
    ? ['conversion', r.campaign_id || null, r.publisher || '', r.imp_id || '', r.amount || 0, r.provider || '', r.event_name || '']
    : ['conversion', r.campaign_id || null, r.publisher || '', r.imp_id || '', r.amount || 0, r.event_name || ''];
  let cols = baseCols, vals = baseVals.slice();
  if (extra) {
    const fx = fxOf(r);
    cols += ',currency,fx_source,source';
    vals = vals.concat([fx.currency, fx.fx_source, r.source || '']);
  }
  if (pk) { cols += ',product_key'; vals = vals.concat([String(r.product_key || '').slice(0, 64)]); }
  return pool.query('INSERT INTO conv_log (' + cols + ') VALUES (' + vals.map(() => '?').join(',') + ')', vals);
}

/**
 * conv_log → attrib_event 反向镜像（2026-11-08）。
 * 此前只有 attrib_event→conv_log 单向桥：/api/track/conversion 与 MMP 回传写进 conv_log 的转化
 * 在归因表里看不到，双通道对账永远缺一边，事件字典侧也拿不到这些标签。
 * 纪律：只 INSERT IGNORE attrib_event，绝不回写 conv_log（双计风险）；失败吞掉，不影响入账。
 */
async function mirrorToAttrib(pool, r) {
  const row = r || {};
  const imp = String(row.imp_id || '').slice(0, 64);
  const ev = String(row.event_name || '').trim().toLowerCase().slice(0, 40);
  if (!imp || !ev) return { ok: false, reason: 'NO_IMP_OR_EVENT' };
  try {
    const [res] = await pool.query(
      `INSERT IGNORE INTO attrib_event
        (advertiser,event_key,event,tier,imp_id,campaign_id,publisher,value_cny,currency,conversion,roas,source,occurred_at)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?,NOW())`,
      [String(row.advertiser || '').slice(0, 128), ('mirror_' + imp + '_' + ev).slice(0, 64),
        ev, row.tier || 'dict', imp, row.campaign_id || null,
        String(row.publisher || '').slice(0, 128), Number(row.amount) || 0,
        String(row.currency || 'CNY').slice(0, 8), row.conversion ? 1 : 0, row.roas ? 1 : 0,
        String(row.source || 's2s_mirror').slice(0, 16)]);
    return { ok: true, inserted: !!(res && res.affectedRows) };
  } catch (e) { return { ok: false, reason: e.message }; }
}

module.exports = {
  BASE_CURRENCY, TRUSTED_SOURCES, FX_ASSUMED, FX_CLIENT_CONVERTED, FX_UNRESOLVED,
  EXTRA_COLUMNS, isTrustedSource, fxOf, labelOf, ensure, hasExtraColumns, hasProductKey,
  insertConversion, mirrorToAttrib,
};
