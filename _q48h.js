const mysql=require('mysql2/promise');
(async()=>{
const c=await mysql.createConnection({host:'127.0.0.1',port:3306,user:'test',password:'test@fftime',database:'zhuque',charset:'utf8mb4'});
const [rows]=await c.query(`SELECT COUNT(*) n, SUM(billable=1) billable, SUM(is_test=0 AND billable=1) realwin, ROUND(SUM(CASE WHEN is_test=0 AND billable=1 THEN win_price_micros END)/1e6,2) spend_cny, MIN(created_at) mn, MAX(created_at) mx FROM bid_win_log WHERE created_at >= NOW()-INTERVAL 48 HOUR`);
console.log('48h bid_win_log:',JSON.stringify(rows[0]));
const [byc]=await c.query(`SELECT campaign_id, COUNT(*) wins, ROUND(SUM(win_price_micros)/1e6,2) cny FROM bid_win_log WHERE created_at>=NOW()-INTERVAL 48 HOUR AND billable=1 AND is_test=0 GROUP BY campaign_id ORDER BY wins DESC LIMIT 15`);
console.table(byc);
await c.end();})().catch(e=>{console.error(e.message);process.exit(1)});
