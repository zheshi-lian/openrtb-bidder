// 一次性清数脚本：清掉身份图谱里被旧 bug 污染的节点/边（CGNAT 误合并的历史残留）
// ──────────────────────────────────────────────────────────────────────────
// 背景（两个历史 bug，代码已修，但库里脏数据还在）：
//   ① nearestBySignals 曾 push {hash:''} → identity_edge 里存在空端点边，'' 成了公共枢纽；
//   ② ip_ua / device_fp 这类"环境信号"曾被当作设备标识连边 → 同一 NAT 出口 IP 的用户被并成一台。
// 不清的话：server 每次启动 identity_graph.load() 会把这些脏边重新 union 回来，
// 反作弊按设备频控（30 次/分钟）依旧误杀整段 NAT 流量。
//
// 用法（务必先备份）：
//   node migrate_fix_identity_graph.js --dry         预演
//   node migrate_fix_identity_graph.js --apply       执行（只清脏边 + 弱信号节点归位）
//   node migrate_fix_identity_graph.js --apply --reset-all
//       额外做「全量归位」：把所有 identity_node.canonical_id 重置为 id_hash 并清空 identity_edge。
//       需要它的原因：旧 bug 期间写入的 canonical_id 本身就是"全站并成一台"的结果，
//       强 ID 节点启动时会被 load() 按 canonical_id 指回那个共享 root，只清弱信号节点不够。
//       identity_graph 只是频控/跨 App 识别的辅助结构，全量重建不影响账务与投放数据。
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
if (!DRY && !APPLY) { console.log('必须显式指定 --dry 或 --apply'); process.exit(1); }

const JOBS = [
  { t: '空端点边（公共枢纽）',
    cnt: "SELECT COUNT(*) n FROM identity_edge WHERE a='' OR b='' OR a IS NULL OR b IS NULL",
    sql: "DELETE FROM identity_edge WHERE a='' OR b='' OR a IS NULL OR b IS NULL" },
  { t: 'ip_ua 弱信号边',
    cnt: "SELECT COUNT(*) n FROM identity_edge WHERE a LIKE 'ip\\_ua\\_%' OR b LIKE 'ip\\_ua\\_%'",
    sql: "DELETE FROM identity_edge WHERE a LIKE 'ip\\_ua\\_%' OR b LIKE 'ip\\_ua\\_%'" },
  { t: 'device_fp 弱信号边',
    cnt: "SELECT COUNT(*) n FROM identity_edge WHERE a LIKE 'device\\_fp\\_%' OR b LIKE 'device\\_fp\\_%'",
    sql: "DELETE FROM identity_edge WHERE a LIKE 'device\\_fp\\_%' OR b LIKE 'device\\_fp\\_%'" },
  { t: '弱信号节点归位自根',
    cnt: "SELECT COUNT(*) n FROM identity_node WHERE id_type IN ('device_fp','ip_ua') AND canonical_id <> id_hash",
    sql: "UPDATE identity_node SET canonical_id=id_hash WHERE id_type IN ('device_fp','ip_ua') AND canonical_id <> id_hash" },
];

const RESET_ALL = process.argv.includes('--reset-all');
if (RESET_ALL) {
  JOBS.push(
    { t: '［全量］所有节点归位自根',
      cnt: 'SELECT COUNT(*) n FROM identity_node WHERE canonical_id <> id_hash',
      sql: 'UPDATE identity_node SET canonical_id=id_hash WHERE canonical_id <> id_hash' },
    { t: '［全量］清空所有连边',
      cnt: 'SELECT COUNT(*) n FROM identity_edge',
      sql: 'DELETE FROM identity_edge' },
  );
}

(async () => {
  const pool = await mysql.createPool({
    host: process.env.DB_HOST || '127.0.0.1', port: Number(process.env.DB_PORT || 3306),
    user: process.env.DB_USER || 'test', password: process.env.DB_PASSWORD || 'test@fftime',
    database: process.env.DB_NAME || 'zhuque', waitForConnections: true, connectionLimit: 4,
  });
  console.log((DRY ? '[DRY-RUN] ' : '[APPLY] ') + '身份图谱脏数据清理\n');
  for (const j of JOBS) {
    const [rows] = await pool.query(j.cnt);
    const n = Number(rows[0].n) || 0;
    console.log('  ' + j.t.padEnd(22) + ' 命中 ' + n + ' 行');
    if (APPLY && n) { const r = await pool.query(j.sql); console.log('    → 已处理 ' + (r[0] && r[0].affectedRows) + ' 行'); }
  }
  await pool.end();
  console.log('\n清理完成后需重启服务，让 identity_graph.load() 用干净数据重建设备簇。');
})().catch(e => { console.error('FATAL', e.message); process.exit(2); });
