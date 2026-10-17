'use strict';
// 把 eval_harness --calibrate 产出的校准器写进 DB（ml_calibration），
// 让在线 ml/calibration.load() 启动时能加载它，作用于 neural_bridge 的 pCTR 输出。
// 用法：node apply_calibration.js [校准器json ...]    （每个文件自带 model_id）
const fs = require('fs'), path = require('path');
const mysql = require('mysql2/promise');

const ep = path.join(__dirname, '.env');
if (fs.existsSync(ep)) {
  for (const line of fs.readFileSync(ep, 'utf8').split('\n')) {
    const m = line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)\s*$/);
    if (!m || line.trim().startsWith('#') || line.trim() === '') continue;
    const k = m[1], v = m[2].replace(/^["']|["']$/g, '');
    if (process.env[k] === undefined) process.env[k] = v;
  }
}
const SRC_LIST = process.argv.slice(2);
if (!SRC_LIST.length) SRC_LIST.push(path.join(__dirname, 'models', 'reallog_calibration.json'),
  path.join(__dirname, 'models', 'reallog_calibration_cvr.json'));

(async () => {
  const pool = await mysql.createPool({
    host: process.env.DB_HOST || '127.0.0.1', port: Number(process.env.DB_PORT || 3306),
    user: process.env.DB_USER || 'test', password: process.env.DB_PASSWORD || 'test@fftime',
    database: process.env.DB_NAME || 'zhuque', waitForConnections: true, connectionLimit: 4,
  });
  await pool.query(`CREATE TABLE IF NOT EXISTS ml_calibration (
    model_id VARCHAR(64) PRIMARY KEY, type VARCHAR(16), params TEXT,
    ece_before DECIMAL(8,5), ece_after DECIMAL(8,5), n INT, updated_at BIGINT)`).catch(() => {});
  for (const SRC of SRC_LIST) {
    if (!fs.existsSync(SRC)) { console.log('（跳过，文件不存在）' + SRC); continue; }
    let art;
    try { art = JSON.parse(fs.readFileSync(SRC, 'utf8')); } catch (e) { console.log('（跳过，解析失败）' + SRC + ' — ' + e.message); continue; }
    if (!art.type) { console.log('（跳过，缺 type）' + SRC); continue; }
    const ID = art.model_id || 'neural:ctr';
    await pool.query(
      // updated_at 在既有表上是 DATETIME/TIMESTAMP（不是 BIGINT），必须写 NOW() 不能写毫秒时间戳
      `INSERT INTO ml_calibration (model_id,type,params,ece_before,ece_after,n,updated_at) VALUES (?,?,?,?,?,?,NOW())
       ON DUPLICATE KEY UPDATE type=VALUES(type), params=VALUES(params), ece_before=VALUES(ece_before),
         ece_after=VALUES(ece_after), n=VALUES(n), updated_at=NOW()`,
      // 注意：logit_platt 与 platt 都靠 A/B 参数，只有 isotonic 用 knots。
      // 早前按 "非 platt 即 knots" 分支，会把 logit_platt 的 A/B 丢掉 → 加载后算出 NaN。
      [ID, art.type, JSON.stringify(art.type === 'isotonic'
        ? { type: 'isotonic', knots: art.knots }
        : { type: art.type, A: art.A, B: art.B }),
       Number(art.ece_before || 0), Number(art.ece_after || 0), Number(art.n_cal || 0)]);
    console.log('已写入校准器 model_id=' + ID + ' type=' + art.type + '  ← ' + SRC);
  }
  const [rows] = await pool.query('SELECT model_id,type,n,ece_before,ece_after FROM ml_calibration');
  rows.forEach(r => console.log('  ' + r.model_id + ' | ' + r.type + ' | n=' + r.n + ' | ECE ' + r.ece_before + ' → ' + r.ece_after));
  console.log('\n重启服务后 ml/calibration.load() 会自动加载，作用于 neural_bridge 的 pCTR/pCVR。');
  await pool.end();
})().catch(e => { console.error('FATAL', e.message); process.exit(2); });
