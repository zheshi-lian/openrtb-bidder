const fs = require('fs');
const path = require('path');
const mysql = require('mysql2/promise');
(async () => {
  const env = {};
  try { fs.readFileSync(path.join(__dirname, '.env'), 'utf8').split(/\r?\n/).forEach(l => { const m = /^([A-Z0-9_]+)\s*=\s*(.*)$/.exec(l.trim()); if (m) env[m[1]] = m[2].replace(/^['"]|['"]$/g, ''); }); } catch (e) {}
  const pool = await mysql.createPool({ host: env.DB_HOST, port: Number(env.DB_PORT), user: env.DB_USER, password: env.DB_PASSWORD, database: env.DB_NAME, charset: 'utf8mb4' });
  const [g] = await pool.query('SELECT advertiser, COUNT(*) n, MIN(id) minid, MAX(id) maxid FROM creatives GROUP BY advertiser ORDER BY n DESC');
  console.log('BY ADVERTISER:'); g.forEach(r => console.log('  ' + JSON.stringify(r)));
  const [li] = await pool.query('SELECT id, advertiser, format, title FROM creatives WHERE advertiser=? LIMIT 5', ['lihuan_3920@163.com']);
  console.log('lihuan sample rows in DB now:', JSON.stringify(li));
  const [maxid] = await pool.query('SELECT MAX(id) m FROM creatives');
  console.log('MAX id in DB:', JSON.stringify(maxid[0]));
  await pool.end();
})().catch(e => { console.error('ERR', e.message); process.exit(1); });
