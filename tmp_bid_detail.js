// 打一次完整请求，看 no-bid 的 note / ext（服务端会把原因写在这里）
const BASE = 'http://127.0.0.1:8080';
const UA_PC = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36';
(async () => {
  for (const cat of ['astrology', '']) {
    const ip = '27.38.6.' + (Math.floor(Math.random() * 200) + 20);
    const br = {
      id: 'd-' + Date.now(), at: 2, tmax: 3000,
      site: { domain: 'dellai.xyz', page: 'https://dellai.xyz/astro/aries.html', name: '星座占卜', keywords: '星座,运势' },
      device: { ua: UA_PC, ip: ip, os: 'Windows', w: 1920, h: 1080, devicetype: 2, geo: { country: 'CN' }, language: 'zh-CN', ext: { fp: 'dfp-' + Date.now() } },
      imp: [{ id: 'dimp-' + Date.now(), bidfloor: 5, secure: 1, ext: { ad_type: 'rewarded', ad_unit_id: 'au_mvjk110c7smtxp', publisher: 'dellai.xyz', placement: 'astro_deep_parse' } + (cat ? { cat: cat } : {}) }],
    };
    const r = await fetch(BASE + '/ssp/bid', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Forwarded-For': ip }, body: JSON.stringify(br) });
    const t = await r.text();
    console.log('\ncat=' + JSON.stringify(cat) + ' → HTTP ' + r.status);
    console.log('  ' + t.slice(0, 700));
  }
})();
