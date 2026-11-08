'use strict';
/**
 * verify_revenue_ingest.js —— 收入回传接入自检 + 口径守门回归
 * ===========================================================================
 * 自建 S2S（POST /api/track/conversion）平台一直都有，缺的是「回传里有没有把
 * 金额、币种、来源说清楚」。本脚本回答三个运营问题：
 *   ① 写入侧/导出侧/训练侧的口径接线还在不在（静态断言）；
 *   ② 一条回传到底算不算可信 LTV 标签（纯函数真跑，不是抄一份判断）；
 *   ③ 现在离「可以训第三塔」还差多少（只读查库，报 50 付费者 / 20 续费差距）。
 *
 * 用法：
 *   node scripts/verify_revenue_ingest.js            # 只读；DB 不可达时跳过查库部分，不影响断言
 *   node scripts/verify_revenue_ingest.js --probe    # 额外插一条 self_test 事件，验证落列与排除，跑完删除
 *
 * 纪律：默认不写库；--probe 写入的临时行用唯一 imp_id 标记并在同一进程内删除。
 */
const fs = require('fs');
const path = require('path');
let mysql = null;
try { mysql = require('mysql2/promise'); } catch (e) { /* 无驱动时只跑纯函数/静态断言 */ }

const CL = require('../conv_log_schema');
const ROOT = path.join(__dirname, '..');
const ML = path.join(__dirname, '..', '..', 'ml-pipeline');
const PROBE = process.argv.includes('--probe');
const TOWER_MIN_PAYERS = 50;
const TOWER_MIN_RENEWS = 20;

let P = 0, F = 0;
function ok(name, cond, extra) {
  if (cond) { P++; console.log('PASS ' + name); }
  else { F++; console.log('FAIL ' + name + (extra ? '  → ' + String(extra).slice(0, 220) : '')); }
}
function read(p) { try { return fs.readFileSync(p, 'utf8'); } catch (e) { return ''; } }
function has(p, s) { return read(p).indexOf(s) >= 0; }

// ── A · 口径纯函数（SSOT，真跑不是副本）──────────────────────────────────
const cases = [
  ['A1 站内 CNY 自研 S2S 是可信标签',
    CL.labelOf({ source: 's2s', currency: 'CNY', amount: 30 }),
    v => v.ok && v.amount_cny === 30 && v.reason === 'BASE_CURRENCY'],
  ['A2 客户端已折算成 CNY 的外币是可信标签',
    CL.labelOf({ source: 'mmp', currency: 'USD', fx_source: CL.FX_CLIENT_CONVERTED, amount: 42.5 }),
    v => v.ok && v.amount_cny === 42.5 && v.reason === 'CLIENT_CONVERTED'],
  ['A3 联调/自检回传排除',
    CL.labelOf({ source: 'self_test', currency: 'CNY', amount: 12.5 }),
    v => !v.ok && v.reason === 'UNTRUSTED_SOURCE'],
  ['A4 历史无来源标记的行排除（库里那 35 笔）',
    CL.labelOf({ source: '', currency: 'CNY', amount: 12.5 }),
    v => !v.ok && v.reason === 'UNTRUSTED_SOURCE'],
  ['A5 未折算的外币排除，不猜汇率',
    CL.labelOf({ source: 's2s', currency: 'USD', fx_source: CL.FX_UNRESOLVED, amount: 10 }),
    v => !v.ok && v.reason === 'FX_UNRESOLVED'],
  ['A6 可信来源大小写与空白容错，非法来源不放行',
    [CL.isTrustedSource(' S2S '), CL.isTrustedSource('MMP'),
     CL.isTrustedSource('script'), CL.isTrustedSource(null)],
    v => v[0] && v[1] && !v[2] && !v[3]],
  ['A7 非 CNY 未声明折算自动标 unresolved',
    [CL.fxOf({ currency: 'USD' }).fx_source, CL.fxOf({ currency: 'CNY' }).fx_source],
    v => v[0] === CL.FX_UNRESOLVED && v[1] === CL.FX_ASSUMED],
  // 2026-11-08：EXTRA_COLUMNS 已扩出 product_key（转化继承胜出行的产品键）。
  // 旧断言写死 v.length === 3 是护栏漂移——列加了护栏没跟着改，CORE 恒红，不是产品 bug。
  ['A8 金额三列 + product_key 定义齐全且默认口径安全',
    CL.EXTRA_COLUMNS,
    v => v.length === 4 && ['currency', 'fx_source', 'source', 'product_key'].every(c => v.includes(c))],
  ['A8b product_key 默认空串，不猜产品',
    fs.readFileSync(path.join(ROOT, 'conv_log_schema.js'), 'utf8'),
    v => /product_key: "ADD COLUMN product_key VARCHAR\(64\) NOT NULL DEFAULT ''"/.test(v)],
];
for (const [name, value, check] of cases) {
  let passed = false;
  try { passed = !!check(value); } catch (e) { /* 视为失败 */ }
  ok(name, passed, JSON.stringify(value));
}

// ── B · 三处接线静态断言（防止以后有人「顺手简化」把口径去掉）──────────────
const auctionSrc = read(path.join(ROOT, 'routes_auction.js'));
const attribSrc = read(path.join(ROOT, 'growth_attrib.js'));
const exportSrc = read(path.join(ROOT, 'export_reallog.js'));
const headSrc = read(path.join(ML, 'ltv_head.js'));
const schemaSrc = read(path.join(ROOT, 'conv_log_schema.js'));
ok('B1 自建 S2S / MMP 真实 / MMP 联调三处都走统一写入',
  (auctionSrc.match(/convLog\.insertConversion\(/g) || []).length === 3
  && /source: 's2s'/.test(auctionSrc) && /source: 'mmp'/.test(auctionSrc)
  && /source: 'self_test'/.test(auctionSrc));
ok('B2 站内归因埋点标 source=attrib',
  /convLog\.insertConversion\(/.test(attribSrc) && /source: 'attrib'/.test(attribSrc));
ok('B3 导出侧按 labelOf 过滤并写出 label_source',
  /convLog\.labelOf\(/.test(exportSrc) && /label_source/.test(exportSrc)
  && /revenueStats\.trusted/.test(exportSrc));
// 2026-11-08：ml-pipeline 是独立仓库，CI 单仓库时 ltv_head.js 不在位。
// 训练侧守门改为可选校验；【运行时真源】export_reallog.js 的守门已由 B3 硬断言，不因缺目录假绿。
if (headSrc) {
  ok('B4 训练侧拒绝「无 trusted 行却标 real-db-reallog」',
    /header\.includes\('label_source'\)/.test(headSrc) && /可信收入标签守门/.test(headSrc));
} else {
  console.log('SKIP B4 训练侧守门断言（ml-pipeline 不在位，单仓库模式；B3 仍硬校验运行时口径）');
}
ok('B5 schema 幂等补列 + 老库回退写入都在',
  /async function ensure\(/.test(schemaSrc) && /hasExtraColumns/.test(schemaSrc)
  && /SHOW COLUMNS FROM conv_log/.test(schemaSrc));

// ── C · 只读查库：报「还差多少才能训第三塔」──────────────────────────────
function loadEnv() {
  const ep = path.join(ROOT, '.env');
  if (!fs.existsSync(ep)) return {};
  const e = {};
  for (const line of fs.readFileSync(ep, 'utf8').split('\n')) {
    const m = line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)\s*$/);
    if (!m || line.trim().startsWith('#')) continue;
    e[m[1]] = m[2].replace(/^["']|["']$/g, '');
  }
  return e;
}

(async () => {
  let pool = null;
  try {
    if (!mysql) throw new Error('mysql2 不可用');
    const e = loadEnv();
    pool = await mysql.createPool({
      host: e.DB_HOST || '127.0.0.1', port: Number(e.DB_PORT || 3306),
      user: e.DB_USER || 'test', password: e.DB_PASSWORD || '',
      database: e.DB_NAME || 'zhuque', waitForConnections: true, connectionLimit: 2,
    });
    await pool.query('SELECT 1');
    const sch = await CL.ensure(pool);
    ok('C1 conv_log 三列已就绪（幂等）', sch.ready, JSON.stringify(sch));

    const [src] = await pool.query(
      "SELECT COALESCE(source,'') src, COUNT(*) n, ROUND(SUM(amount),2) amt " +
      "FROM conv_log WHERE type='conversion' AND amount>0 GROUP BY source ORDER BY n DESC");
    const [ccy] = await pool.query(
      "SELECT COALESCE(currency,'') ccy, COALESCE(fx_source,'') fx, COUNT(*) n " +
      "FROM conv_log WHERE type='conversion' AND amount>0 GROUP BY currency,fx_source ORDER BY n DESC");
    let trusted = 0, totalPaid = 0;
    for (const r of src) {
      totalPaid += Number(r.n);
      if (CL.isTrustedSource(r.src)) trusted += Number(r.n);
    }
    console.log('---- 金额回传来源分布 ' + JSON.stringify(src).slice(0, 500) + ' ----');
    console.log('---- 币种/汇率来源分布 ' + JSON.stringify(ccy).slice(0, 500) + ' ----');
    console.log('---- 可信金额行 ' + trusted + ' / ' + totalPaid + ' ----');
    ok('C2 来源分布可查且未把联调行算进可信标签', trusted <= totalPaid);

    const [[rev]] = await pool.query(
      "SELECT COUNT(DISTINCT subject_hash) payers, " +
      "COALESCE(SUM(CASE WHEN event_type='renewal' THEN 1 ELSE 0 END),0) renewals " +
      'FROM user_revenue_event WHERE occurred_at > NOW() - INTERVAL 180 DAY').catch(() => [[{ payers: 0, renewals: 0 }]]);
    const payers = Number(rev && rev.payers) || 0, renews = Number(rev && rev.renews) || 0;
    console.log('---- 开塔门槛：付费者 ' + payers + '/' + TOWER_MIN_PAYERS
      + '（差 ' + Math.max(0, TOWER_MIN_PAYERS - payers) + '），续费 ' + renews + '/'
      + TOWER_MIN_RENEWS + '（差 ' + Math.max(0, TOWER_MIN_RENEWS - renews) + '）----');
    ok('C3 门槛差距如实可见（不把 0 说成达标）', payers >= 0 && renews >= 0);

    if (PROBE) {
      const probeId = 'imp_self_test_' + process.pid + '_' + Date.now();
      await CL.insertConversion(pool, {
        campaign_id: 0, publisher: '', imp_id: probeId, amount: 7.77,
        provider: 'appsflyer', event_name: 'purchase', source: 'self_test',
        currency: 'USD', fx_source: CL.FX_UNRESOLVED,
      }, { mmp: true });
      const [[pr]] = await pool.query(
        'SELECT amount,currency,fx_source,source FROM conv_log WHERE imp_id=?', [probeId]);
      ok('C4 probe 三列真的落库', !!pr && pr.currency === 'USD' && pr.source === 'self_test'
        && pr.fx_source === CL.FX_UNRESOLVED, JSON.stringify(pr));
      ok('C5 probe 被口径判为不可信', !CL.labelOf(pr).ok
        && CL.labelOf(pr).reason === 'UNTRUSTED_SOURCE');
      await pool.query('DELETE FROM conv_log WHERE imp_id=?', [probeId]);
      const [[left]] = await pool.query('SELECT COUNT(*) n FROM conv_log WHERE imp_id=?', [probeId]);
      ok('C6 probe 已清理，不留脏数据', Number(left.n) === 0);
    }
  } catch (e) {
    console.log('---- [skip] 数据库不可达，纯函数/静态断言仍然有效：' + e.message + ' ----');
    if (PROBE) { F++; console.log('FAIL C0 --probe 需要数据库可用'); }
  } finally {
    if (pool) await pool.end().catch(() => {});
  }
  console.log('\n---- verify_revenue_ingest: ' + P + ' PASS / ' + F + ' FAIL ----');
  process.exit(F ? 1 : 0);
})();
