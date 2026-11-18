#!/usr/bin/env node
'use strict';
/**
 * backfill_demo_traffic.js —— 把历史「演示/预览」流量从 human 口径里分离出来
 * ---------------------------------------------------------------------------
 * 背景（2026-11-19 曝光覆盖率口径修复）：
 *   public/publisher-demo.html 用 `pdemo-*` 请求 id 故意绕开测试沙箱（否则候选为空、全 NO_FILL），
 *   于是它的成交被当成真实投放记进了 bid_win_log，traffic_class 还是 'human'。
 *   代价有两个，且都是口径污染，不是"数字不好看"：
 *     ① 曝光覆盖率被结构性拉低：演示页从不加载 SDK，永远不回曝光信标；
 *     ② 演示成交价混进全站成交价分布（胜率曲线 / 底价建议的样本里混入假量）。
 *   代码侧已改成落库即判 demo（routes_ssp 的 acVerdict），本脚本只负责**存量行**回填。
 *
 * 判定（双保险，与 routes_ssp 同规则）：
 *   · req_id 以 'pdemo-' 开头（演示页生成的请求 id）
 *   · 或 publisher 以 'demo.' 开头（演示媒体域）
 *
 * 纪律：
 *  · 幂等：已标 demo 的行不重复写（重复执行 affectedRows=0）；
 *  · 只改 traffic_class 一列，不动价格/计费/结算/is_test/billable；
 *  · 默认只读预览 + 展示回填前后覆盖率，APPLY=1 才写库；
 *  · 不碰 is_test=1 的行（它们本来就不在报表分母里）。
 *
 * 用法:
 *   node scripts/backfill_demo_traffic.js            # 预览（默认）
 *   APPLY=1 node scripts/backfill_demo_traffic.js    # 执行回填
 */
const fs = require('fs');
const path = require('path');
const envPath = path.join(__dirname, '..', '.env');
if (fs.existsSync(envPath)) fs.readFileSync(envPath, 'utf8').split(/\r?\n/).forEach(l => {
  const m = l.match(/^\s*([\w.-]+)\s*=\s*(.*)\s*$/);
  if (m) process.env[m[1]] = m[2].replace(/^["']|["']$/g, '');
});
const mysql = require('mysql2/promise');

const APPLY = process.env.APPLY === '1';
const MATCH = "(req_id LIKE 'pdemo-%' OR publisher LIKE 'demo.%')";

(async () => {
  const pool = mysql.createPool({
    host: process.env.DB_HOST || '127.0.0.1', port: Number(process.env.DB_PORT || 3306),
    user: process.env.DB_USER || 'test', password: process.env.DB_PASSWORD || 'test@fftime',
    database: process.env.DB_NAME || 'zhuque', connectionLimit: 4,
  });
  try {
    // ① 待回填规模（按 publisher / 现有类别拆分，先让人看清改的是哪批数据）
    const [rows] = await pool.query(
      `SELECT publisher, COALESCE(NULLIF(traffic_class,''),'unknown') tc, COUNT(*) n,
              MIN(created_at) first_at, MAX(created_at) last_at
         FROM bid_win_log
        WHERE is_test=0 AND ${MATCH} AND COALESCE(traffic_class,'') <> 'demo'
        GROUP BY publisher, tc ORDER BY n DESC`);
    const total = (rows || []).reduce((s, r) => s + (Number(r.n) || 0), 0);
    console.log('待回填行数 = ' + total + '（is_test=0 且命中演示判定，且当前不是 demo）');
    for (const r of rows || []) {
      console.log('  ' + String(r.publisher).padEnd(24) + ' [' + String(r.tc).padEnd(8) + '] '
        + String(r.n).padStart(6) + ' 行  ' + String(r.first_at).slice(0, 19) + ' ~ ' + String(r.last_at).slice(0, 19));
    }
    if (!total) { console.log('没有需要回填的行（幂等：可安全重复执行）。'); await pool.end(); return; }

    // ② 覆盖率对比：只看生产口径（剔除 demo），回填后才是有意义的数字
    const cov = async () => {
      const [[r]] = await pool.query(
        `SELECT COUNT(*) served, SUM(imp_seen_at IS NOT NULL OR viewable IS NOT NULL) confirmed
           FROM bid_win_log
          WHERE billable=1 AND (is_test=0 OR is_test IS NULL) AND created_at > NOW() - INTERVAL 7 DAY
            AND COALESCE(NULLIF(traffic_class,''),'unknown') <> 'demo'`);
      const served = Number(r && r.served) || 0, confirmed = Number(r && r.confirmed) || 0;
      return { served, confirmed, coverage: served > 0 ? +(confirmed / served).toFixed(4) : null };
    };
    const before = await cov();
    console.log('生产口径 7 日覆盖率（回填前）= ' + (before.coverage == null ? '—' : (before.coverage * 100).toFixed(1) + '%')
      + '（' + before.confirmed + ' / ' + before.served + '）');

    if (!APPLY) {
      console.log('\n[预览模式] 未写库。确认无误后执行：APPLY=1 node scripts/backfill_demo_traffic.js');
      await pool.end();
      process.exit(0);
    }

    // ③ 执行回填（只动 traffic_class；条件里再带一次 <> 'demo' 保证幂等）
    const [res] = await pool.query(
      `UPDATE bid_win_log SET traffic_class='demo'
        WHERE is_test=0 AND ${MATCH} AND COALESCE(traffic_class,'') <> 'demo'`);
    console.log('\n已回填 ' + (Number(res.affectedRows) || 0) + ' 行 → traffic_class=\'demo\'（其余列未改动）');

    const after = await cov();
    console.log('生产口径 7 日覆盖率（回填后）= ' + (after.coverage == null ? '—' : (after.coverage * 100).toFixed(1) + '%')
      + '（' + after.confirmed + ' / ' + after.served + '）');

    // ④ 复核：再跑一次应命中 0 行（幂等性自证）
    const [[chk]] = await pool.query(
      `SELECT COUNT(*) n FROM bid_win_log WHERE is_test=0 AND ${MATCH} AND COALESCE(traffic_class,'') <> 'demo'`);
    console.log('幂等复核：剩余待回填 = ' + (Number(chk && chk.n) || 0) + '（应为 0）');
  } catch (e) {
    console.error('FATAL ' + e.message);
    process.exitCode = 1;
  } finally {
    await pool.end().catch(() => {});
  }
})();
