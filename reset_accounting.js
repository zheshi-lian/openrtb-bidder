'use strict';
// 清空历史账务数据（用于消除 1000× 计费单位 bug 造成的污染）
// ──────────────────────────────────────────────────────────────────────────
// 为什么是"清除"而不是"折算"：
//   历史行的钱数全是正确值的 1000 倍，且伴随大量 insufficient / 孤儿 / 外部 sim 胜出无账本的行，
//   折算后依然是"被错误行为污染过的样本"（预算被瞬间打光 → 填充率、胜出分布、市场价分布全被扭曲）。
//   与其留下一堆半真半假的数据，不如清空后从干净口径重新累积。
//
// 影响范围（只动账务/日志表，不动账号、计划、创意、媒体、广告位等配置）：
//   bid_win_log / bid_bid_log / bid_req_log   竞价日志（含被 1000× 污染的金额）
//   adv_ledger                                广告主扣费账本
//   daily_spend                               日消耗
//   dsp_settlement                            外部需求方结算
//   billing_txn + billing_account 余额归零     双端账本流水与余额
//   invoice / payout_request                  账单与提现申请
//   conv_log                                  点击/转化回流（与上面金额同源，一并清）
//   anticheat_event                           压测期产生的风控事件
//
// 用法（务必先备份）：
//   node reset_accounting.js --dry     预演，只打印行数
//   node reset_accounting.js --apply   执行
//   node reset_accounting.js --apply --keep-conv     保留 conv_log（转化回流）
'use strict';
const mysql = require('mysql2/promise');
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
const DRY = process.argv.includes('--dry'), APPLY = process.argv.includes('--apply');
if (!DRY && !APPLY) { console.log('必须显式指定 --dry（预演）或 --apply（执行）'); process.exit(1); }
const KEEP_CONV = process.argv.includes('--keep-conv');

const TRUNCATE = ['bid_win_log', 'bid_bid_log', 'bid_req_log', 'adv_ledger', 'daily_spend',
  'dsp_settlement', 'billing_txn', 'invoice', 'payout_request', 'anticheat_event'];
if (!KEEP_CONV) TRUNCATE.push('conv_log');
const ZERO_BALANCE = ['billing_account'];

(async () => {
  const pool = await mysql.createPool({
    host: process.env.DB_HOST || '127.0.0.1', port: Number(process.env.DB_PORT || 3306),
    user: process.env.DB_USER || 'test', password: process.env.DB_PASSWORD || 'test@fftime',
    database: process.env.DB_NAME || 'zhuque', waitForConnections: true, connectionLimit: 4,
  });
  // 【2026-10-25 账务安全闸】真实事故：15:14 三方对平的 11 行成交/扣费，被一次 reset --apply
  // 无声清掉 → 余额与账本断差、对账不可复现。账本必须视为 append-only：
  //   ① 先归档：清空前把整表搬到 <table>_archive_<ts>（同库留档，可审计可回滚）；
  //   ② 熔断：bid_win_log 里存在【非 seed、非测试】的真实成交时，必须再加 --force-real 才允许执行。
  const FORCE_REAL = process.argv.includes('--force-real');
  let realWins = 0;
  try {
    const [r] = await pool.query("SELECT COUNT(*) n FROM bid_win_log WHERE COALESCE(is_test,0)=0 AND req_id NOT LIKE 'seed%'");
    realWins = Number(r[0].n) || 0;
  } catch (e) {}
  if (APPLY && realWins > 0 && !FORCE_REAL) {
    console.log(`[熔断] bid_win_log 含 ${realWins} 条真实（非 seed / 非测试）成交记录。`);
    console.log('       清空账本会使已扣费/已分成不可对账。确认要丢弃请加 --force-real（仍会先归档）。');
    await pool.end(); process.exit(3);
  }
  const TS = new Date().toISOString().replace(/[-:TZ.]/g, '').slice(0, 14);
  console.log((DRY ? '[DRY-RUN] ' : '[APPLY] ') + '清空历史账务' + (KEEP_CONV ? '（保留 conv_log）' : '') + (APPLY ? `（归档后缀 _archive_${TS}）` : '') + '\n');
  for (const t of TRUNCATE) {
    let n = 0;
    try { const [r] = await pool.query('SELECT COUNT(*) n FROM ??', [t]); n = Number(r[0].n) || 0; }
    catch (e) { console.log('  ' + t.padEnd(20) + ' (表不存在，跳过)'); continue; }
    console.log('  ' + t.padEnd(20) + ' ' + n + ' 行');
    if (APPLY && n) {
      try {
        await pool.query(`CREATE TABLE IF NOT EXISTS ${t}_archive_${TS} LIKE ??`, [t]);
        await pool.query(`INSERT INTO ${t}_archive_${TS} SELECT * FROM ??`, [t]);
        console.log(`    → 已归档到 ${t}_archive_${TS}`);
      } catch (e) { console.log('    ⚠ 归档失败，中止本表清空（append-only 纪律）：' + e.message); continue; }
      await pool.query('TRUNCATE TABLE ??', [t]); console.log('    → 已清空');
    }
  }
  for (const t of ZERO_BALANCE) {
    let n = 0;
    try { const [r] = await pool.query('SELECT COUNT(*) n FROM ?? WHERE balance_micros <> 0', [t]); n = Number(r[0].n) || 0; }
    catch (e) { console.log('  ' + t.padEnd(20) + ' (表不存在，跳过)'); continue; }
    console.log('  ' + t.padEnd(20) + ' 非零余额账户 ' + n + ' 个');
    if (APPLY && n) { await pool.query('UPDATE ?? SET balance_micros=0', [t]); console.log('    → 余额已归零'); }
  }
  await pool.end();
  console.log('\n不改动：accounts / adv_campaign / creatives / publishers / apps / ad_units / identity_* 等配置。');
  console.log('提示：广告主 adv_balance 与计划 budget_micros 被 1000× 多扣的部分不还原（加回去等于凭空造钱）；');
  console.log('      如需让存量演示计划重新跑起来，请走 /api/advertiser/recharge 正常充值。');
})().catch(e => { console.error('FATAL', e.message); process.exit(2); });
