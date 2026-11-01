const fs = require('fs');
const mysql = require('mysql2/promise');
const env = {};
fs.readFileSync('.env', 'utf8').split(/\r?\n/).forEach(l => {
  const m = /^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/.exec(l);
  if (m) env[m[1]] = m[2].trim().replace(/^['"]|['"]$/g, '');
});
(async () => {
  const p = await mysql.createPool({
    host: env.DB_HOST || '127.0.0.1', user: env.DB_USER,
    password: env.DB_PASSWORD || env.DB_PASS, database: env.DB_NAME, port: Number(env.DB_PORT) || 3306,
  });
  await p.query("DELETE FROM sku_eval WHERE sku_id='t1'");
  await p.query("DELETE FROM sku_stats WHERE sku_id='t1'");
  const [[a]] = await p.query("SELECT COUNT(*) n FROM sku_eval WHERE sku_id='t1'");
  const [[b]] = await p.query("SELECT COUNT(*) n FROM sku_stats WHERE sku_id='t1'");
  console.log('cleaned: sku_eval=' + a.n + ' sku_stats=' + b.n);
  await p.end();
})().catch(e => console.log('ERR', e.message));
