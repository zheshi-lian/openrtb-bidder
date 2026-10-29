const BASE='http://127.0.0.1:8080';
const fp=()=>'fp_s_'+Math.random().toString(36).slice(2,8);
(async()=>{
  for (let i=0;i<5;i++){
    const imp={id:'1',bidfloor:0,secure:1,ext:{ad_type:'rewarded',device_fp:fp(),ad_unit_id:'au_mvn778l1ngx23t',cat:'astrology'}};
    imp.video={mimes:['video/mp4'],minduration:5,maxduration:60,linearity:1,skip:0}; imp.ext.reward=1;
    const req={id:'s'+Date.now()+i,at:2,tmax:3000,imp:[imp],site:{domain:'dellai.xyz',page:'https://dellai.xyz/astro/'},
      device:{ua:'Mozilla/5.0 single',ip:'',os:'windows',w:1920,h:1080,language:'zh-CN',js:1,devicetype:2,geo:{country:'CN'},ext:{fp:fp()}},
      user:{},regs:{},source:{fd:1,tid:'t'+i},ext:{sdk:{name:'平台-pub-sdk',version:'2.2.0'}},app:{cat:['astrology']}};
    const t=Date.now();
    const r=await fetch(BASE+'/ssp/bid',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(req)});
    await r.json();
    console.log('single bid', (Date.now()-t)+'ms', r.status);
  }
})();
