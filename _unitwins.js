const fs=require('fs');
for(const line of fs.readFileSync('.env','utf8').split('\n')){const m=line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)\s*$/);if(!m||line.trim().startsWith('#'))continue;if(process.env[m[1]]===undefined)process.env[m[1]]=m[2].replace(/^["']|["']$/g,'');}
const mysql=require('mysql2/promise');
(async()=>{
const db=await mysql.createPool({host:'127.0.0.1',port:3306,user:'test',password:'test@fftime',database:'zhuque',connectionLimit:2});
const [w]=await db.query("SELECT ad_unit_id,COUNT(*) n FROM bid_win_log WHERE created_at>NOW()-INTERVAL 7 DAY GROUP BY ad_unit_id ORDER BY n DESC LIMIT 10");
console.log('wins',w);
const [r]=await db.query("SELECT ad_unit_id,COUNT(*) n FROM bid_req_log WHERE created_at>NOW()-INTERVAL 7 DAY GROUP BY ad_unit_id ORDER BY n DESC LIMIT 10");
console.log('reqs',r);
await db.end();
})().catch(e=>{console.error(e.message);process.exit(1)});
