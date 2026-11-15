'use strict';
// _probe_calibration.js —— 校准层验证（2026-11-06，一次性探针）
// 目的：确认 ml_calibration 里的 cvr:0 不再是阶梯假曲线，且校准后 ECE 真的降低。
const fs = require('fs'), path = require('path');
for (const line of fs.readFileSync(path.join(__dirname, '.env'), 'utf8').split(/\r?\n/)) {
  const m = line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)\s*$/);
  if (m && process.env[m[1]] === undefined) process.env[m[1]] = m[2];
}
const mysql = require('mysql2/promise');
const ml = require('./ml');

(async () => {
  const pool = mysql.createPool({
    host: process.env.DB_HOST, port: +process.env.DB_PORT || 3306,
    user: process.env.DB_USER, password: process.env.DB_PASSWORD, database: process.env.DB_NAME,
    connectionLimit: 3,
  });
  ml.attachPool(pool);
  await ml.init();

  const rows = await ml.fs.trainingSet({ sinceDays: 7, limit: 50000 });
  const raw = rows.map(r => ml.mo.predictRaw(0, r.x).pcvr);
  const distinct = new Set(raw.map(v => +v.toFixed(6))).size;
  console.log(`样本 ${rows.length}，未校准 pCVR 不同取值 ${distinct} 个，范围 ${Math.min(...raw).toFixed(4)} ~ ${Math.max(...raw).toFixed(4)}`);
  const mean = raw.reduce((a, b) => a + b, 0) / (raw.length || 1);
  const base = rows.reduce((a, r) => a + (r.yConv ? 1 : 0), 0) / (rows.length || 1);
  console.log(`原始均值 ${mean.toFixed(4)}，真实基率 ${base.toFixed(4)}`);

  console.log('\n=== refit ===');
  const res = await ml.refitCalibration();
  console.log(JSON.stringify(res, null, 0).slice(0, 1200));

  console.log('\n=== 校准后映射（cvr:0）===');
  const pts = [0.02, 0.05, 0.1, 0.2, 0.3, 0.5, 0.7, 0.9];
  for (const s of pts) console.log(`  raw ${s.toFixed(2)} -> ${ml.cal.apply('cvr:0', s).toFixed(6)}`);

  const map = pts.map(s => ml.cal.apply('cvr:0', s));
  const monotone = map.every((v, i) => i === 0 || v >= map[i - 1] - 1e-9);
  const step = (map[map.length - 1] - map[0]) > 0.999;   // 首尾差接近 1 = 阶梯假曲线仍在
  console.log(`\n单调=${monotone}  阶梯假曲线=${step}`);

  // 用真实标签评估校准前后 ECE（全局，均以未校准输出为输入）
  const before = ml.cal.ece(rows.map(r => ({ score: ml.mo.predictRaw(0, r.x).pcvr, label: r.yConv ? 1 : 0 }))).ece;
  const after = rows.map(r => ({ score: ml.cal.apply('cvr:0', ml.mo.predictRaw(0, r.x).pcvr), label: r.yConv ? 1 : 0 }));
  const out = rows.map(r => ml.mo.predict(0, r.x).pcvr);
  console.log('校准前 ECE =', before, '| 校准后 ECE =', ml.cal.ece(after).ece);
  console.log(`线上 predict() 输出不同取值 ${new Set(out.map(v => +v.toFixed(6))).size} 个，范围 ${Math.min(...out).toFixed(4)} ~ ${Math.max(...out).toFixed(4)}`);

  await pool.end();
  process.exit(0);
})().catch(e => { console.error('FATAL', e); process.exit(1); });
