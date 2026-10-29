const mysql = require('mysql2/promise');
const http = require('http');
const mp = mysql.createPool({ host:'127.0.0.1',port:3306,user:'test',password:'test@fftime',database:'zhuque',charset:'utf8mb4' });
const q = async (s) => { const [r] = await mp.query(s).catch(e=>[{err:e.message}]); return r; };
const fp=()=>'fp_c_'+Math.random().toString(36).slice(2,8);
function bid(){ return new Promise(res=>{ const imp={id:'1',bidfloor:0,secure:1,ext:{ad_type:'rewarded',device_fp:fp(),ad_unit_id:'au_mvn778l1ngx23t',cat:'astrology'}}; imp.video={mimes:['video/mp4'],minduration:5,maxduration:60,linearity:1,skip:0}; imp.ext.reward=1;
  const d=JSON.stringify({id:'c'+Date.now()+Math.random(),at:2,tmax:3000,imp:[imp],site:{domain:'dellai.xyz',page:'https://dellai.xyz/astro/'},device:{ua:'Mozilla/5.0 catch',ip:'',os:'windows',w:1920,h:1080,language:'zh-CN',js:1,devicetype:2,geo:{country:'CN'},ext:{fp:fp()}},user:{},regs:{},source:{fd:1,tid:'t'+Math.random()},ext:{sdk:{name:'平台-pub-sdk',version:'2.2.0'}},app:{cat:['astrology']}});
  const t=Date.now(); const r=http.request('http://127.0.0.1:8080/ssp/bid',{method:'POST',headers:{'Content-Type':'application/json','Content-Length':Buffer.byteLength(d)}},x=>{x.resume();x.on('end',()=>res(Date.now()-t));}); r.on('error',()=>res(-1)); r.end(d); }); }
(async()=>{
  // 采样器：每 300ms 抓一次 running 的 SQL
  let stop=false; const seen={};
  (async()=>{ while(!stop){ const rows=await q("SELECT id,time,LEFT(info,120) info FROM information_schema.processlist WHERE db='zhuque' AND command='Query' AND info NOT LIKE '%processlist%'"); rows.forEach(r=>{ seen[r.info]=seen[r.info]||{n:0,max:0}; seen[r.info].n++; seen[r.info].max=Math.max(seen[r.info].max,r.time); }); await new Promise(r=>setTimeout(r,250)); } })();
  const rs = await Promise.all(Array.from({length:10},bid));
  stop=true; await new Promise(r=>setTimeout(r,400));
  console.log('10 concurrent bids ms:', rs.join(','));
  console.log('--- slow SQL caught ---');
  Object.entries(seen).sort((a,b)=>b[1].max-a[1].max).slice(0,8).forEach(([k,v])=>console.log(`x${v.n} max=${v.max}s`, k.replace(/\s+/g,' ').slice(0,110)));
  await mp.end();
})();
