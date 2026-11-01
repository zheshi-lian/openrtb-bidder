/**
 * _r8_data_audit.js —— R8 供给侧补贴的前置数据核查（可复跑）
 * ---------------------------------------------------------------
 * 用法：node scripts/_r8_data_audit.js（.env 取 DB 连接）
 * 判定门槛（全部达标才允许开补贴，见需求定义 v1 · R8）：
 *   ① human 占比 ≥ 60%（traffic_class='human' / 近30天 billable 成交）
 *   ② 外部媒体 ≥ 1 家（publisher 不含自有站群域名）
 *   ③ device_id 空值率 ≤ 20%（identity_graph 埋点接通）
 *   ④ 反作弊 block+warn 占成交比 ≤ 50%
 * 改动任何口径后重跑本脚本，拿新数字决策。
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
  const wins = Number((await one('SELECT COUNT(*) n FROM bid_win_log WHERE created_at>NOW()-INTERVAL 30 DAY')).n) || 0;
  const human = await one("SELECT COUNT(*) n FROM bid_win_log WHERE created_at>NOW()-INTERVAL 30 DAY AND traffic_class='human'");
  const external = await one("SELECT COUNT(DISTINCT publisher) n FROM bid_win_log WHERE created_at>NOW()-INTERVAL 30 DAY AND publisher NOT LIKE '%dellai%'");
  const devEmpty = await one("SELECT SUM(device_id='' OR device_id IS NULL) empty_n, COUNT(*) total FROM bid_win_log WHERE created_at>NOW()-INTERVAL 30 DAY");
  const ac = await one('SELECT SUM(action IN (\'block\',\'warn\')) n FROM anticheat_event WHERE created_at>NOW()-INTERVAL 30 DAY');
  const pct = (a, b) => b ? +(a / b * 100).toFixed(1) : 0;
  const checks = {
    human_pct: { value: pct(Number(human.n), wins), gate: '>= 60', pass: pct(Number(human.n), wins) >= 60 },
    external_publishers: { value: Number(external.n) || 0, gate: '>= 1', pass: (Number(external.n) || 0) >= 1 },
    device_id_empty_pct: { value: pct(Number(devEmpty.empty_n) || 0, Number(devEmpty.total) || 0), gate: '<= 20', pass: pct(Number(devEmpty.empty_n) || 0, Number(devEmpty.total) || 0) <= 20 },
    anticheat_flag_pct: { value: pct(Number(ac.n) || 0, wins), gate: '<= 50', pass: pct(Number(ac.n) || 0, wins) <= 50 },
  };
  console.log(JSON.stringify({ generated_at: new Date().toISOString(), wins_30d: wins, checks }, null, 2));
  const allPass = Object.values(checks).every(c => c.pass);
  console.log(allPass ? 'R8 GATE: PASS —— 可开补贴' : 'R8 GATE: NOT PASS —— 先做流量真实性整改（见需求定义 v1 · R8-0）');
  await conn.end();
})().catch(e => { console.error('ERR', e.message); process.exit(1); });
