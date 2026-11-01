const fs = require('fs');
const path = require('path');
for (const line of fs.readFileSync(path.join(__dirname, '..', '.env'), 'utf8').split(/\r?\n/)) {
  const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/);
  if (m && process.env[m[1]] === undefined) process.env[m[1]] = m[2].replace(/^"|"$/g, '');
}
const mysql = require('mysql2/promise');
(async () => {
  const conn = await mysql.createConnection({ host: process.env.DB_HOST, user: process.env.DB_USER, password: process.env.DB_PASSWORD, database: process.env.DB_NAME, port: Number(process.env.DB_PORT) || 3306 });
  const q = async (t, sql) => { try { const [r] = await conn.query(sql); console.log('── ' + t); r.forEach(x => console.log(JSON.stringify(x))); } catch (e) { console.log('── ' + t + ' ERR: ' + e.message.slice(0, 70)); } };
  // ① ml 训练样本污染面：样本按 imp_id 关联成交行的 traffic_class/is_test
  await q('① ml_feature_log 总量与按成交分类的污染面',
    `SELECT COUNT(*) total,
            SUM(w.traffic_class='internal') internal_src,
            SUM(w.traffic_class='bot') bot_src,
            SUM(w.is_test=1) test_src,
            SUM(w.traffic_class='unknown') unknown_src,
            SUM(w.traffic_class='human') human_src
       FROM ml_feature_log f LEFT JOIN bid_win_log w ON w.imp_id=f.imp_id`);
  // ② conv_log 污染面：转化的计划属性
  await q('② conv_log 按计划 is_test/类目',
    `SELECT c2.is_test, c2.advertiser, COUNT(*) n, ROUND(SUM(COALESCE(c.amount,0)),2) amount
       FROM conv_log c LEFT JOIN adv_campaign c2 ON c2.id=c.campaign_id
      GROUP BY c2.is_test, c2.advertiser ORDER BY n DESC LIMIT 8`);
  // ③ conv_log 按 imp 关联成交分类
  await q('③ conv_log 按成交 traffic_class',
    `SELECT COALESCE(w.traffic_class,'(无成交行)') tc, COUNT(*) n
       FROM conv_log c LEFT JOIN bid_win_log w ON w.imp_id=c.imp_id
      GROUP BY tc ORDER BY n DESC LIMIT 6`);
  // ④ reward 自检负例（demo/奖励自检转化）
  await q('④ conv_log 来源猜测：demo 计划/沙箱',
    `SELECT c.campaign_id, c2.name, COUNT(*) n FROM conv_log c LEFT JOIN adv_campaign c2 ON c2.id=c.campaign_id
      GROUP BY c.campaign_id, c2.name ORDER BY n DESC LIMIT 8`);
  // ⑤ rule_train.csv 大小与 head
  await q('⑤ rule_train.csv 行数', 'SELECT 1 AS x');
  await conn.end();
})().catch(e => { console.error('ERR', e.message); process.exit(1); });
