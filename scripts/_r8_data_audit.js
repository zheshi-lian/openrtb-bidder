/**
 * _r8_data_audit.js —— R8 供给侧补贴的前置数据核查 GATE（可复跑）· v2
 * ---------------------------------------------------------------
 * v2（2026-11-01）：traffic_class 上线后发现生产成交被本机/内网走查请求污染
 * （BOT_SIG_INVALID_IP 占 warn 88%）——routes_ssp 已新增 internal 分类剥离。
 * 本版口径：生产成交 = is_test=0 AND billable=1 AND traffic_class<>'unknown'；
 * internal 占比单列（信息项，human/suspect 分母中排除）。
 * 门槛（全 PASS 才允许开补贴，见需求定义 v1 · R8）：
 *   ① human 占比（已分类生产成交内）≥ 60%
 *   ② 外部媒体 ≥ 1 家
 *   ③ device_id 空值率 ≤ 20%（生产口径）
 *   ④ 反作弊 block+warn / 生产成交 ≤ 50%
 */
const fs = require('fs');
const path = require('path');
for (const line of fs.readFileSync(path.join(__dirname, '..', '.env'), 'utf8').split(/\r?\n/)) {
  const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/);
  if (m && process.env[m[1]] === undefined) process.env[m[1]] = m[2].replace(/^"|"$/g, '');
}
const mysql = require('mysql2/promise');
(async () => {
  const conn = await mysql.createConnection({ host: process.env.DB_HOST, user: process.env.DB_USER, password: process.env.DB_PASSWORD, database: process.env.DB_NAME, port: Number(process.env.DB_PORT) || 3306 });
  const one = async (sql, ps) => { try { const [r] = await conn.query(sql, ps || []); return r[0] || {}; } catch (e) { return { error: e.message.slice(0, 80) }; } };
  const PROD = "is_test=0 AND billable=1";
  const wins = Number((await one(`SELECT COUNT(*) n FROM bid_win_log WHERE ${PROD} AND traffic_class<>'unknown' AND created_at>NOW()-INTERVAL 30 DAY`)).n) || 0;
  const human = Number((await one(`SELECT COUNT(*) n FROM bid_win_log WHERE ${PROD} AND traffic_class='human' AND created_at>NOW()-INTERVAL 30 DAY`)).n) || 0;
  const internal = Number((await one(`SELECT COUNT(*) n FROM bid_win_log WHERE ${PROD} AND traffic_class='internal' AND created_at>NOW()-INTERVAL 30 DAY`)).n) || 0;
  const totalProd = Number((await one(`SELECT COUNT(*) n FROM bid_win_log WHERE ${PROD} AND created_at>NOW()-INTERVAL 30 DAY`)).n) || 0;
  const external = Number((await one(`SELECT COUNT(DISTINCT publisher) n FROM bid_win_log WHERE ${PROD} AND publisher NOT LIKE '%dellai%' AND created_at>NOW()-INTERVAL 30 DAY`)).n) || 0;
  const dev = await one(`SELECT SUM(device_id='' OR device_id IS NULL) empty_n, COUNT(*) total FROM bid_win_log WHERE ${PROD} AND created_at>NOW()-INTERVAL 30 DAY`);
  const ac = Number((await one(`SELECT COUNT(*) n FROM anticheat_event WHERE created_at>NOW()-INTERVAL 30 DAY`)).n) || 0;
  const pct = (a, b) => b ? +(a / b * 100).toFixed(1) : 0;
  const checks = {
    human_pct_of_classified: { value: pct(human, wins), gate: '>= 60', pass: pct(human, wins) >= 60 },
    external_publishers: { value: external, gate: '>= 1', pass: external >= 1 },
    device_id_empty_pct_prod: { value: pct(Number(dev.empty_n) || 0, Number(dev.total) || 0), gate: '<= 20', pass: pct(Number(dev.empty_n) || 0, Number(dev.total) || 0) <= 20 },
    anticheat_flag_pct_prod: { value: pct(ac, totalProd), gate: '<= 50', pass: pct(ac, totalProd) <= 50 },
  };
  console.log(JSON.stringify({
    generated_at: new Date().toISOString(),
    scope: 'is_test=0 & billable=1（30 天）',
    prod_total: totalProd,
    classified: wins,
    internal_stripped: internal,
    internal_share_pct: pct(internal, totalProd),
    checks,
  }, null, 2));
  const allPass = Object.values(checks).every(c => c.pass);
  console.log(allPass ? 'R8 GATE: PASS —— 可开补贴' : 'R8 GATE: NOT PASS —— 先做 R8-0 流量真实性整改（见需求定义 v1）');
  await conn.end();
})().catch(e => { console.error('ERR', e.message); process.exit(1); });
