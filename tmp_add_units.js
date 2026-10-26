// 一次性运维脚本：补齐免费产品缺失的广告单元（PLACEMENTS 注册表里有、库里没有的位）
// 幂等：按 (publisher, name) 判重，已存在就跳过。
const mysql = require('mysql2/promise');
const WANT = [
  { name: '家庭作业本-激励位', format: 'rewarded', app_id: 17, size: '' },
  { name: '写作助手-激励位', format: 'rewarded', app_id: 18, size: '' },
  { name: '落地页体检-激励位', format: 'rewarded', app_id: 21, size: '' },
  { name: '星座互动版-原生位', format: 'native', app_id: 15, size: '300x250' },
  { name: '星座站-激励位', format: 'rewarded', app_id: 14, size: '' },
];
(async () => {
  const pool = mysql.createPool({ host: '127.0.0.1', port: 3306, user: 'test', password: 'test@fftime', database: 'zhuque', charset: 'utf8mb4' });
  const pub = 'free.dellai.xyz';
  for (const w of WANT) {
    const [[ex]] = await pool.query('SELECT id,ad_unit_id FROM ad_units WHERE publisher=? AND name=? LIMIT 1', [pub, w.name]);
    if (ex) { console.log('SKIP', w.name, ex.ad_unit_id); continue; }
    const id = 'au_' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
    await pool.query(
      `INSERT INTO ad_units (ad_unit_id,publisher,name,format,floor_cny,status,app_id,size,review_status,review_note,source,visible,created_by)
       VALUES (?,?,?,?,0,1,?,?, 'approved','补齐 PLACEMENTS 注册表缺失单元（2026-10-25 走查）','ops',1,'ops')`,
      [id, pub, w.name, w.format, w.app_id, w.size]);
    console.log('CREATED', w.name, id, w.format);
  }
  const [rows] = await pool.query('SELECT ad_unit_id,name,format,app_id FROM ad_units WHERE publisher=? ORDER BY id', [pub]);
  console.log(JSON.stringify(rows, null, 1));
  await pool.end();
})();
