// 9 免费产品 × 29 placement 全链路走查：boot 引擎下发 → 单元 → /ssp/bid → /ssp/imp
const BASE = 'http://127.0.0.1:8080';
const PLacements = {
  '星座运势12星座站': ['mystic_deep_unlock','mystic_compat_unlock','mystic_native'],
  '星盘相位深度运势': ['astro_deep_unlock','astro_native','astro_ai_result'],
  '塔罗每日一抽':     ['tarot_deep_unlock','tarot_native','tarot_ai_result','tarot_task'],
  '紫微斗数':         ['ziwei_deep_unlock','ziwei_native','ziwei_ai_result','ziwei_task'],
  '文生视频':         ['t2v_credit','t2v_native','t2v_ai_hint','t2v_task'],
  '写作助手':         ['writing_deep_unlock','writing_native','writing_ai_result','writing_task'],
  '家庭作业本':       ['homework_tutor_unlock','homework_banner','homework_ai_result'],
  '落地页体检B2B':    ['seochk_deep_unlock','seochk_native'],
  'App情报B2B':       ['appreport_banner'],
  'eCPM打分器B2B':    ['ecpm_mrec'],
};
const fp = () => 'fp_walk_' + Math.random().toString(36).slice(2, 10);
(async () => {
  // ① boot：页面真实第一跳
  const t0 = Date.now();
  const br0 = await fetch(BASE + '/api/publisher/boot?placements=' + Object.values(PLacements).flat().join(','), { headers: { 'X-Forwarded-Host': 'dellai.xyz' } });
  const boot = await br0.json();
  const bootMs = Date.now() - t0;
  if (!boot.ok) { console.log('BOOT FAILED', JSON.stringify(boot).slice(0,200)); return; }
  const byPlacement = boot.placements || {};
  console.log(`BOOT ok units=${boot.units.length} sdk=${boot.sdk && boot.sdk.version} ${bootMs}ms`);
  // ② 每个 placement 竞价
  let win = 0, nofill = 0, missing = 0; const lat = []; const rows = [];
  for (const [prod, keys] of Object.entries(PLacements)) {
    for (const k of keys) {
      const reg = { astro_ai_result:'星座互动版-AI答案赞助位',ziwei_ai_result:'紫微-AI答案赞助位',ziwei_task:'紫微-任务奖励位',tarot_ai_result:'塔罗-AI答案赞助位',tarot_task:'塔罗-任务奖励位',writing_ai_result:'写作助手-AI答案赞助位',writing_task:'写作助手-任务奖励位',homework_ai_result:'家庭作业本-AI答案赞助位',t2v_ai_hint:'文生视频-AI生成提示位',t2v_task:'文生视频-任务奖励位',astro_deep_unlock:'星座互动版-激励位',astro_native:'星座互动版-原生位',mystic_deep_unlock:'星座站-激励位',mystic_compat_unlock:'速配激励位',mystic_native:'星座站-原生位',ziwei_deep_unlock:'紫微斗数-激励位',ziwei_native:'紫微斗数-原生位',tarot_deep_unlock:'塔罗-激励位',tarot_native:'塔罗-原生位',t2v_credit:'美图工具-激励位',t2v_native:'美图工具-原生位',writing_deep_unlock:'写作助手-激励位',writing_native:'写作助手-原生位',homework_tutor_unlock:'家庭作业本-激励位',homework_banner:'家庭作业本-横幅位',seochk_deep_unlock:'落地页体检-激励位',seochk_native:'落地页体检-原生位',appreport_banner:'App情报-横幅位',ecpm_mrec:'eCPM打分器-中矩形' }[k];
      const u = byPlacement[k];
      if (!u) { missing++; rows.push(`MISS ${prod} ${k} 引擎未解析`); continue; }
      const f = u.format;
      const imp = { id: '1', bidfloor: 0, secure: 1, ext: { ad_type: f, device_fp: fp(), ad_unit_id: u.ad_unit_id, cat: boot.cat } };
      if (f === 'rewarded') { imp.video = { mimes:['video/mp4'], minduration:5, maxduration:60, linearity:1, skip:0 }; imp.ext.reward = 1; }
      else if (f === 'native' || f.startsWith('ai_')) imp.native = { request: '{"ver":"1.2","assets":[{"id":1,"required":1,"title":{"len":25}},{"id":2,"required":1,"img":{"type":3,"w":1200,"h":627}},{"id":3,"required":1,"data":{"type":2,"len":90}}]}' };
      else if (f === 'mrec') imp.banner = { w: 300, h: 250 };
      else imp.banner = { w: 320, h: 50 };
      const req = { id: 'walk_' + Date.now() + '_' + k, at: 2, tmax: 3000, imp: [imp],
        site: { domain: 'dellai.xyz', page: 'https://dellai.xyz/tool/', keywords: '' },
        device: { ua: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) walk', ip: '', os: 'windows', w:1920, h:1080, language:'zh-CN', js:1, devicetype:2, geo:{country:'CN'}, ext:{fp:fp()} },
        user: {}, regs: {}, source: { fd: 1, tid: 'tid_'+Math.random().toString(36).slice(2,8) },
        ext: { sdk: { name: '平台-pub-sdk', version: boot.sdk.version } }, app: { cat: [boot.cat] } };
      const t1 = Date.now();
      try {
        const r = await fetch(BASE + '/ssp/bid', { method:'POST', headers:{'Content-Type':'application/json'}, body: JSON.stringify(req) });
        const j = await r.json();
        const ms = Date.now() - t1; lat.push(ms);
        const bid = j.seatbid && j.seatbid[0] && j.seatbid[0].bid && j.seatbid[0].bid[0];
        if (!bid) { nofill++; rows.push(`NOFILL ${prod} ${k} ${u.ad_unit_id} nbr=${j.nbr} ${ms}ms`); continue; }
        win++;
        if (bid.impid) await fetch(`${BASE}/ssp/imp?imp=${encodeURIComponent(bid.impid)}&pub=dellai.xyz`).catch(()=>{});
        rows.push(`WIN    ${prod} ${k} ${u.ad_unit_id} ¥${(bid.price/1000000).toFixed(2)} impid=${bid.impid} ${ms}ms`);
      } catch (e) { rows.push(`ERROR  ${prod} ${k} ${e.message}`); }
    }
  }
  rows.forEach(r=>console.log(r));
  lat.sort((a,b)=>a-b);
  const p = q => lat[Math.floor(lat.length*q)] || 0;
  console.log(`── 汇总: boot=${bootMs}ms win=${win}/${win+nofill+missing} fill率=${(win/(win+nofill||1)*100).toFixed(0)}% 缺注册=${missing} bid p50=${p(.5)}ms p95=${p(.95)}ms`);
})();
