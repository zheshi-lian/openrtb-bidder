// 埋点采集链路实测：pk_ 直发 /api/sdk/collect → 验证 app_event 落行
const mysql = require('mysql2/promise');
const http = require('http');
function post(path, body, hdr){return new Promise((res)=>{const d=JSON.stringify(body);const r=http.request('http://127.0.0.1:8080'+path,{method:'POST',headers:Object.assign({'Content-Type':'application/json','Content-Length':Buffer.byteLength(d)},hdr||{})},x=>{let s='';x.on('data',c=>s+=c);x.on('end',()=>res({code:x.statusCode,body:s}));});r.on('error',e=>res({code:0,body:e.message}));r.end(d);});}
(async () => {
  const pool = mysql.createPool({ host: '127.0.0.1', port: 3306, user: 'test', password: 'test@fftime', database: 'zhuque', charset: 'utf8mb4' });
  const q = async (sql,p) => { const [r] = await pool.query(sql,p||[]).catch(e=>[{err:e.message}]); return r; };
  const pk = (await q("SELECT publishable_key FROM publishers WHERE domain='dellai.xyz'"))[0].publishable_key;
  const payload = { bundle:'dellai.xyz', fp:'fp_collect_smoke_1', platform:'web',
    attrs:{os:'Win32',osv:'',locale:'zh-CN',tz:'-480'}, session_id:'smoke_s_1',
    events:[{event:'session_start',props:{session:'smoke_s_1'},ts:Date.now()},{event:'product_click',props:{product:'t2v'},ts:Date.now()}],
    consent:true, source:'smoke-test/1.0', site:'dellai.xyz' };
  const r = await post('/api/sdk/collect?api_key='+encodeURIComponent(pk), payload);
  console.log('collect:', r.code, r.body.slice(0,200));
  const cnt = await q("SELECT COUNT(*) n FROM app_event");
  console.log('app_event rows now:', JSON.stringify(cnt));
  await pool.end();
})();
