// _shadow_report.js —— eCPM′ shadow 双跑评估报告（2026-11-01，只读，可重跑）
//
// 背景：eCPM′ 效果排序（delivery_engine primeScoreOf，替代纯价格排序）已实现但默认关闭，
//   bid_kernel.js 在 shadow 模式下每次拍卖都记录"若按 eCPM′ 排序赢家是否不同"：
//   cache.incr('ecpm_prime_shadow_diff' / 'ecpm_prime_shadow_same')。
//   这些计数在 cache.js 内存里（重启归零、单 worker 视图），经 /api/metrics 的 cache_counters 暴露
//   （2026-11-01 起并入；旧进程没有这个字段时本脚本会如实说明）。
//
// 用法：node _shadow_report.js [--days 14] [--out docs/ecpm-prime-shadow-report.md]
// 输出：双跑一致率、样本量、切换前置条件清单（不改任何线上行为）。

const fs = require('fs');
const path = require('path');
const mysql = require('mysql2/promise');

function argOf(name, dflt) {
  const i = process.argv.indexOf('--' + name);
  return i >= 0 && process.argv[i + 1] ? process.argv[i + 1] : dflt;
}

(async () => {
  const env0 = fs.readFileSync(path.join(__dirname, '.env'), 'utf8');
  const g0 = (k) => { const m = env0.match(new RegExp('^' + k + '=(.*)$', 'm')); return m ? m[1].trim() : ''; };
  const PORT = process.env.PORT || g0('PORT') || 8080;
  const days = Number(argOf('days', '14'));

  const report = { ts: new Date().toISOString(), live: null, db: {}, verdict: [] };

  // ── ① 双跑计数（在线进程内存）───────────────────────────────
  try {
    const r = await fetch('http://127.0.0.1:' + PORT + '/api/metrics', {
      headers: { 'x-admin-token': g0('ADMIN_TOKEN') },
      signal: AbortSignal.timeout(5000),
    });
    if (r.ok) {
      const j = await r.json();
      const cc = j.cache_counters || {};
      const same = Number(cc.ecpm_prime_shadow_same) || 0;
      const diff = Number(cc.ecpm_prime_shadow_diff) || 0;
      const total = same + diff;
      report.live = {
        available: Object.prototype.hasOwnProperty.call(j, 'cache_counters'),
        backend: j.backend || '',
        same, diff, total,
        consistency: total ? +(same / total * 100).toFixed(2) : null,
      };
      if (!report.live.available) {
        report.verdict.push('⚠ 线上进程是旧版本（/api/metrics 无 cache_counters）：先重启服务再重跑本脚本取双跑计数。');
      }
    } else {
      report.verdict.push('⚠ /api/metrics 返回 HTTP ' + r.status + '：无法取双跑计数。');
    }
  } catch (e) {
    report.verdict.push('⚠ 本机 ' + PORT + ' 不可达（' + e.message + '）：双跑计数不可得。');
  }

  // ── ② 数据面：样本量与因子日志 ──────────────────────────────
  let pool;
  try {
    pool = mysql.createPool({ host: g0('DB_HOST'), port: Number(g0('DB_PORT') || 3306), user: g0('DB_USER'), password: g0('DB_PASSWORD'), database: g0('DB_NAME'), connectionLimit: 2 });
    const [[wins]] = await pool.query(
      `SELECT COUNT(*) c FROM bid_win_log WHERE billable=1 AND (is_test=0 OR is_test IS NULL) AND created_at > NOW() - INTERVAL ? DAY`, [days]);
    const [byDay] = await pool.query(
      `SELECT DATE(created_at) d, COUNT(*) c FROM bid_win_log WHERE billable=1 AND (is_test=0 OR is_test IS NULL)
       AND created_at > NOW() - INTERVAL ? DAY GROUP BY DATE(created_at) ORDER BY d DESC`, [days]).catch(() => [[]]);
    const [[factor]] = await pool.query(
      `SELECT COUNT(*) c, MIN(created_at) mn, MAX(created_at) mx FROM delivery_factor_log`).catch(() => [[{ c: 0, mn: null, mx: null }]]);
    report.db.wins_last_ndays = Number(wins.c) || 0;
    report.db.wins_by_day = (byDay || []).map(x => ({ day: x.d, wins: Number(x.c) }));
    report.db.delivery_factor_log = { rows: Number(factor.c) || 0, from: factor.mn, to: factor.mx,
      note: (Number(factor.c) || 0) > 0 ? '因子明细已落库（ECPM_FACTOR_LOG=1），分歧案例可逐笔归因' : '因子明细未开启（ECPM_FACTOR_LOG≠1）：切换前建议开启 3-7 天，分歧才可归因' };
  } catch (e) {
    report.verdict.push('⚠ DB 查询失败：' + e.message);
  } finally {
    if (pool) await pool.end().catch(() => {});
  }

  // ── ③ 判读与切换前置条件 ────────────────────────────────────
  const lv = report.live;
  if (lv && lv.available && lv.total > 0) {
    if (lv.total < 5000) {
      report.verdict.push('样本 ' + lv.total + ' < 5000：双跑一致率方差太大，暂不下结论，继续积累（自重启起累计，重启会清零——评估期内避免重启）。');
    } else if (lv.consistency >= 85) {
      report.verdict.push('一致率 ' + lv.consistency + '%（样本 ' + lv.total + '）：分歧集中在少数场景，按垂类灰度切换条件成熟——先开 ECPM_FACTOR_LOG 归因分歧，再挑 UX_cost 权重高的垂类（AI 工具）灰度。');
    } else if (lv.consistency >= 60) {
      report.verdict.push('一致率 ' + lv.consistency + '%（样本 ' + lv.total + '）：中等分歧，属预期（效果排序本来就会改写赢家）。切换前必须开 ECPM_FACTOR_LOG 落因子明细，逐笔归因分歧案例的价格差方向，确认分歧更偏向高 pCTR/高质量候选而非随机扰动。');
    } else {
      report.verdict.push('一致率 ' + lv.consistency + '%（样本 ' + lv.total + '）：分歧偏大，先归因再谈切换——抽查 delivery_factor_log 中分歧行的 q/d/c/ux 分布，确认不是 UX_cost 或质量度计算异常。');
    }
  } else if (!lv || !lv.available) {
    report.verdict.push('计数不可得时的一致率评估路径：重启服务（新 /api/metrics）→ 累计双跑样本 ≥5000 → 重跑本脚本。');
  }
  report.verdict.push('切换机制本身零代码：环境变量 ECPM_PRIME_RANK=1 即生效；回滚 = 去掉该变量重启，秒级可逆。');
  report.verdict.push('灰度路径（与 PPT 口径一致）：shadow 一致率达标 → 开 ECPM_FACTOR_LOG 归因 → 垂类灰度（AI 工具簇先行）→ 全量。');

  const text = JSON.stringify(report, null, 2);
  console.log(text);
  const out = argOf('out', '');
  if (out) {
    fs.mkdirSync(path.dirname(path.join(__dirname, out)), { recursive: true });
    fs.writeFileSync(path.join(__dirname, out), '# eCPM′ shadow 双跑报告（' + report.ts + '）\n\n```json\n' + text + '\n```\n');
    console.error('[saved] ' + out);
  }
})();
