// 对照实验：/openrtb2/bid（无 SSP 反作弊层）vs /ssp/bid，定位是哪一层把广告挡了
const BASE = 'http://127.0.0.1:8080';
const UA_PC = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36';
function mk(cat) {
  const ip = '39.144.22.' + (Math.floor(Math.random() * 200) + 20);
  return {
    id: 'x-' + Date.now(), at: 2, tmax: 3000,
    site: { domain: 'dellai.xyz', page: 'https://dellai.xyz/astro/aries.html', name: '星座占卜', keywords: '星座,运势' },
    device: { ua: UA_PC, ip: ip, os: 'Windows', w: 1920, h: 1080, devicetype: 2, geo: { country: 'CN' }, language: 'zh-CN', ext: { fp: 'xfp-' + Date.now() } },
    imp: [{ id: 'ximp-' + Date.now(), bidfloor: 5, secure: 1, ext: { ad_type: 'rewarded', ad_unit_id: 'au_mvjk110c7smtxp', publisher: 'dellai.xyz', placement: 'astro_deep_parse' } + (cat ? { cat: cat } : {}) }],
  };
}
(async () => {
  for (const path of ['/openrtb2/bid', '/ssp/bid']) {
    const br = mk('astrology');
    const r = await fetch(BASE + path, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Forwarded-For': br.device.ip }, body: JSON.stringify(br) });
    const t = await r.text();
    let j = null; try { j = JSON.parse(t); } catch (e) {}
    const b = j && j.seatbid && j.seatbid[0] && j.seatbid[0].bid && j.seatbid[0].bid[0];
    console.log(path, '→', b ? ('FILL cid=' + (b.cid || (b.ext && b.ext.cid)) + ' price=' + b.price) : ('no-bid ' + (j && j.note || t.slice(0, 140))));
  }
})();
