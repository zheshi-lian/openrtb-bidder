// 竞价链路压测：200 并发×5 轮 = 1000 请求，测 p50/p95/p99 与错误率
const BASE = 'http://127.0.0.1:8080';
const fp = () => 'fp_stress_' + Math.random().toString(36).slice(2, 10);
const units = ['au_mvn778l1ngx23t','au_mvn778m6rkd4hy','au_mvpjdnps6bcs96','au_mvn778nit5jhkh','au_mvn778mxudfeax','au_mvn778mq2g1ed0','au_mvn778men9iikt','au_mvn778nb1fivcj'];
function mkReq(u) {
  const f = ['au_mvn778l1ngx23t','au_mvn778m6rkd4hy','au_mvpjdnps6bcs96','au_mvn778nit5jhkh','au_mvn778mxudfeax','au_mvn778mq2g1ed0','au_mvn778men9iikt','au_mvn778nb1fivcj'].includes(u) ? 'rewarded' : 'native';
  const imp = { id:'1', bidfloor:0, secure:1, ext:{ ad_type:f, device_fp:fp(), ad_unit_id:u, cat:'astrology' } };
  if (f==='rewarded'){ imp.video={mimes:['video/mp4'],minduration:5,maxduration:60,linearity:1,skip:0}; imp.ext.reward=1; }
  else imp.native={request:'{"ver":"1.2","assets":[{"id":1,"required":1,"title":{"len":25}}]}'};
  return { id:'st_'+Date.now()+'_'+Math.random().toString(36).slice(2,6), at:2, tmax:3000, imp:[imp],
    site:{domain:'dellai.xyz',page:'https://dellai.xyz/astro/'},
    device:{ua:'Mozilla/5.0 stress',ip:'',os:'windows',w:1920,h:1080,language:'zh-CN',js:1,devicetype:2,geo:{country:'CN'},ext:{fp:fp()}},
    user:{},regs:{},source:{fd:1,tid:'t'+Math.random().toString(36).slice(2,8)},ext:{sdk:{name:'平台-pub-sdk',version:'2.2.0'}},app:{cat:['astrology']} };
}
async function once(u){ const t=Date.now(); try{ const r=await fetch(BASE+'/ssp/bid',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(mkReq(u))}); await r.json(); const ms=Date.now()-t; return {ms, ok:r.status===200}; }catch(e){ return {ms:Date.now()-t, ok:false}; } }
(async () => {
  const lat=[]; let err=0, win=0;
  for (let round=0; round<5; round++) {
    const batch=[];
    for (let i=0;i<200;i++) batch.push(once(units[i%units.length]));
    const rs=await Promise.all(batch);
    for (const r of rs){ lat.push(r.ms); if(!r.ok) err++; }
    await new Promise(r=>setTimeout(r,200));
  }
  lat.sort((a,b)=>a-b);
  const p=q=>lat[Math.floor(lat.length*q)]||0;
  console.log(`requests=${lat.length} errors=${err} p50=${p(.5)}ms p90=${p(.9)}ms p95=${p(.95)}ms p99=${p(.99)}ms max=${lat[lat.length-1]}ms`);
})();
