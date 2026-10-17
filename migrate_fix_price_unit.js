// 一次性修数脚本：把「修复前」的历史账务行从 CPM micros 折算回单次曝光 micros。
// ──────────────────────────────────────────────────────────────────────────
// 背景：notifyCore 曾把 bid.price（CPM micros）当成单次曝光金额直接扣，导致历史行
//       （bid_win_log.price_micros / adv_ledger.charge_micros / daily_spend.micros）
//       都是正确值的 1000 倍。代码已修，但库里存量数据仍是旧单位 → 新旧混在一起会让
//       消耗 / eCPM / 媒体分成 / 对账 全部失真。
//
// 用法（务必先备份）：
//   node migrate_fix_price_unit.js --dry      预演，只打印将影响的行数与金额，不写库
//   node migrate_fix_price_unit.js --apply    真正执行（默认只处理 CUTOFF 之前的行）
//
// 说明：
//   - CUTOFF 用本次代码修复的上线时间；默认取脚本运行时刻，即"此刻之前的所有行"都按旧单位折算。
//   - 预算/余额（adv_campaign.budget_micros / adv_balance.balance_micros）不做还原：
//     它们被多扣的部分已经发生，凭空加回去等于凭空造钱。只修"计量口径"，不动"已扣金额"。
//   - 折算后对账差异（served vs charged）会同步缩小到同一量级，属预期效果。
'use strict';
const mysql = require('mysql2/promise');

const DRY = process.argv.includes('--dry');
const APPLY = process.argv.includes('--apply');
if (!DRY && !APPLY) {
  console.log('必须显式指定 --dry（预演）或 --apply（执行）。');
  process.exit(1);
}

// 复用 server.js 的 .env 加载逻辑（保持单一事实来源）
const fs = require('fs'), path = require('path');
const ep = path.join(__dirname, '.env');
if (fs.existsSync(ep)) {
  for (const line of fs.readFileSync(ep, 'utf8').split('\n')) {
    const m = line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)\s*$/);
    if (!m || line.trim().startsWith('#') || line.trim() === '') continue;
    const k = m[1], v = m[2].replace(/^["']|["']$/g, '');
    if (process.env[k] === undefined) process.env[k] = v;
  }
}

const CUTOFF = process.env.MIGRATE_CUTOFF || new Date().toISOString().slice(0, 19).replace('T', ' ');

const JOBS = [
  { t: 'bid_win_log.price_micros', sql: 'UPDATE bid_win_log SET price_micros = GREATEST(1, ROUND(price_micros/1000)) WHERE price_micros > 0 AND created_at < ?',
    cnt: 'SELECT COUNT(*) n, COALESCE(SUM(price_micros),0) s FROM bid_win_log WHERE price_micros > 0 AND created_at < ?' },
  { t: 'adv_ledger.charge_micros', sql: 'UPDATE adv_ledger SET charge_micros = GREATEST(1, ROUND(charge_micros/1000)) WHERE charge_micros > 0 AND created_at < ?',
    cnt: 'SELECT COUNT(*) n, COALESCE(SUM(charge_micros),0) s FROM adv_ledger WHERE charge_micros > 0 AND created_at < ?' },
  { t: 'daily_spend.micros', sql: 'UPDATE daily_spend SET micros = GREATEST(1, ROUND(micros/1000)) WHERE micros > 0 AND d <= CURDATE()',
    cnt: 'SELECT COUNT(*) n, COALESCE(SUM(micros),0) s FROM daily_spend WHERE micros > 0' },
];

(async () => {
  const pool = await mysql.createPool({
    // 默认值与 server.js 保持一致（DB_HOST/DB_PORT/DB_USER/DB_PASSWORD/DB_NAME）
    host: process.env.DB_HOST || '127.0.0.1', port: Number(process.env.DB_PORT || 3306),
    user: process.env.DB_USER || 'test', password: process.env.DB_PASSWORD || 'test@fftime',
    database: process.env.DB_NAME || 'zhuque', waitForConnections: true, connectionLimit: 4,
  });
  console.log((DRY ? '[DRY-RUN] ' : '[APPLY] ') + '折算截止时间 CUTOFF = ' + CUTOFF + '\n');
  for (const j of JOBS) {
    const [rows] = await pool.query(j.cnt, j.cnt.includes('?') ? [CUTOFF] : []);
    const n = Number(rows[0].n) || 0, s = Number(rows[0].s) || 0;
    console.log(`  ${j.t.padEnd(26)} 命中 ${n} 行，金额 ¥${(s / 1e6).toFixed(2)} → 折算后 ¥${(s / 1e6 / 1000).toFixed(4)}`);
    if (APPLY && n) {
      const r = await pool.query(j.sql, j.sql.includes('?') ? [CUTOFF] : []);
      console.log('    → 已更新 ' + (r[0] && r[0].affectedRows) + ' 行');
    }
  }
  console.log('\n注意：预算/余额不还原（多扣已真实发生，加回去等于凭空造钱），只统一计量口径。');
  await pool.end();
})().catch(e => { console.error('FATAL', e.message); process.exit(2); });
