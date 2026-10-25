// 一次性探针：看 sellers.json 的两个数据源现状（用完即删）
const fs = require('fs');
const path = require('path');
const mysql = require('mysql2/promise');

(async () => {
  const env = {};
  try {
    fs.readFileSync(path.join(__dirname, '.env'), 'utf8').split(/\r?\n/).forEach(line => {
      const m = /^([A-Z0-9_]+)\s*=\s*(.*)$/.exec(line.trim());
      if (m) env[m[1]] = m[2].replace(/^['"]|['"]$/g, '');
    });
  } catch (e) {}
  const p = await mysql.createPool({
    host: env.DB_HOST || '127.0.0.1', port: Number(env.DB_PORT || 3306),
    user: env.DB_USER || 'test', password: env.DB_PASSWORD || 'test@fftime',
    database: env.DB_NAME || 'zhuque', charset: 'utf8mb4',
  });
  try {
    const [a] = await p.query('SELECT domain,name,seller_id,seller_type,is_confidential,ads_txt_status FROM supply_trust LIMIT 50');
    console.log('supply_trust = ' + a.length + ' 行');
    a.forEach(r => console.log('  ' + r.domain + ' | name=' + (r.name || '') + ' | sid=' + (r.seller_id || '') + ' | ' + r.seller_type + ' | ads=' + r.ads_txt_status + ' | conf=' + r.is_confidential));
  } catch (e) { console.log('supply_trust 查询失败: ' + e.message); }
  try {
    const [b] = await p.query('SELECT domain,name,status FROM publishers WHERE status=1 LIMIT 100');
    console.log('publishers(status=1) = ' + b.length + ' 行');
    b.forEach(r => console.log('  ' + r.domain + ' | ' + (r.name || '')));
  } catch (e) { console.log('publishers 查询失败: ' + e.message); }
  await p.end();
})();
