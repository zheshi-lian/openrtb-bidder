// 模拟 pub_sdk 从各免费产品页发起 /ssp/bid + /ssp/imp，验证单元→平台数据链路
const BASE = 'http://127.0.0.1:8080';
const CASES = [
  { page: '/tool/astrology.html',      unit: 'au_mvmp4gt0s343df', format: 'native',  cat: 'astrology' },
  { page: '/tool/image-tool.html',     unit: 'au_mvmp4jjhd3jfjv', format: 'rewarded',cat: 'tools' },
  { page: '/tool/writing-assistant.html', unit: 'au_mvk5hw7gcebf5r', format: 'native', cat: 'tools' },
  { page: '/tool/ziwei.html',          unit: 'au_mvl42s24n8j4rh', format: 'native',  cat: 'astrology' },
  { page: '/tool/homework.html',       unit: 'au_mvk5hvt82sf9m4', format: 'banner',  cat: 'tools' },
  { page: '/tool/seo-check.html',      unit: 'au_mvk5hx8fctfsex', format: 'native',  cat: 'tools' },
  { page: '/tool/ecpm-score.html',     unit: 'au_mvk5hwx3hugqfd', format: 'mrec',    cat: 'tools' },
  { page: '/app-report.html',          unit: 'au_mvk5hwloosfi35', format: 'banner',  cat: 'tools' },
  { page: '/astro/',                   unit: 'au_mvk5hupkpyaw48', format: 'native',  cat: 'astrology' },
  { page: '/astro/ (激励)',             unit: 'au_mvk5hv3lkc6ffr', format: 'rewarded',cat: 'astrology' },
];
function fp() { return 'fp_e2e_' + Math.random().toString(36).slice(2, 10); }
async function one(c) {
  const imp = {
    id: '1', bidfloor: 0, secure: 1,
    ext: { ad_type: c.format, device_fp: fp(), ad_unit_id: c.unit, cat: c.cat },
  };
  if (c.format === 'rewarded') { imp.video = { mimes:['video/mp4'], minduration:5, maxduration:60, linearity:1, skip:0 }; imp.ext.reward = 1; }
  else if (c.format === 'native') imp.native = { request: '{"ver":"1.2","assets":[{"id":1,"required":1,"title":{"len":25}},{"id":2,"required":1,"img":{"type":3,"w":120,"h":120}},{"id":3,"required":1,"data":{"type":2,"len":90}}]}' };
  else imp.banner = c.format === 'mrec' ? { w:300, h:250 } : { w:320, h:50 };
  const br = {
    id: 'req_' + Date.now() + '_' + Math.random().toString(36).slice(2,6), at: 2, tmax: 3000,
    imp: [imp],
    site: { domain: 'dellai.xyz', page: 'https://dellai.xyz' + c.page, keywords: '' },
    device: { ua: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) probe', ip: '', os: 'windows', w:1920, h:1080, language:'zh-CN', js:1, devicetype:2, geo:{country:'CN'}, ext:{fp:fp()} },
    user: {}, regs: {}, source: { fd:1, tid:'tid_'+Math.random().toString(36).slice(2,8) },
    ext: { sdk: { name: '平台-pub-sdk', version: '2.1.2' } },
    app: { cat: [c.cat] },
  };
  const t0 = Date.now();
  try {
    const r = await fetch(BASE + '/ssp/bid', { method:'POST', headers:{'Content-Type':'application/json'}, body: JSON.stringify(br) });
    const j = await r.json();
    const bid = j.seatbid && j.seatbid[0] && j.seatbid[0].bid && j.seatbid[0].bid[0];
    const ms = Date.now() - t0;
    if (!bid) return `${c.page} | ${c.unit} | ${c.format} -> no_fill nbr=${j.nbr} ext=${JSON.stringify(j.ext||{})} (${ms}ms)`;
    if (bid.impid) await fetch(`${BASE}/ssp/imp?imp=${encodeURIComponent(bid.impid)}&pub=dellai.xyz`).catch(()=>{});
    return `${c.page} | ${c.unit} | ${c.format} -> WIN cid=${bid.ext&&bid.ext.cid} price=${bid.price} impid=${bid.impid} (${ms}ms)`;
  } catch (e) { return `${c.page} | ${c.unit} | ${c.format} -> ERROR ${e.message}`; }
}
(async () => { for (const c of CASES) console.log(await one(c)); })();
