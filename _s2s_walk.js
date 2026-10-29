// S2S 发奖实测：用今天走查产生的激励曝光 + publisher api_key 按同款 HMAC 结算
const mysql = require('mysql2/promise');
const crypto = require('crypto');
const http = require('http');
function post(path, body){return new Promise((res)=>{const d=JSON.stringify(body);const r=http.request('http://127.0.0.1:8080'+path,{method:'POST',headers:{'Content-Type':'application/json','Content-Length':Buffer.byteLength(d)}},x=>{let s='';x.on('data',c=>s+=c);x.on('end',()=>res({code:x.statusCode,body:s}));});r.on('error',e=>res({code:0,body:e.message}));r.end(d);});}
(async () => {
  const pool = mysql.createPool({ host: '127.0.0.1', port: 3306, user: 'test', password: 'test@fftime', database: 'zhuque', charset: 'utf8mb4' });
  const q = async (sql,p) => { const [r] = await pool.query(sql,p||[]); return r; };
  const key = (await q("SELECT api_key FROM publishers WHERE domain='dellai.xyz'"))[0].api_key;
  const tk = (await q("SELECT t.imp_id, t.campaign_id, t.device_fp FROM rw_token t JOIN bid_win_log w ON w.imp_id=t.imp_id WHERE t.used=0 AND w.ad_format='rewarded' AND w.billable=1 ORDER BY t.id DESC LIMIT 1"))[0];
  if (!tk) { console.log('no unused rewarded token'); await pool.end(); return; }
  const ts = Date.now();
  const watchedMs = 15000, durationMs = 15000;
  const sig = crypto.createHmac('sha256', String(key)).update(`${tk.imp_id}|${tk.campaign_id}|${watchedMs}|${durationMs}|${ts}`).digest('hex');
  const r = await post('/s2s/reward', { impid: tk.imp_id, cid: tk.campaign_id, publisher: 'dellai.xyz', watchedMs, durationMs, ts, sig, device_fp: tk.device_fp });
  console.log('S2S settle:', r.code, r.body.slice(0,200));
  const after = await q("SELECT used, used_at FROM rw_token WHERE imp_id=?", [tk.imp_id]);
  const conv = await q("SELECT event_name, COUNT(*) n FROM conv_log WHERE imp_id=? GROUP BY event_name", [tk.imp_id]);
  console.log('token after:', JSON.stringify(after), '| conv:', JSON.stringify(conv));
  await pool.end();
})();
