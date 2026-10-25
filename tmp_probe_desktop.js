const http = require('http');
function post(path, body) {
  return new Promise((resolve) => {
    const data = JSON.stringify(body);
    const req = http.request({ host: '127.0.0.1', port: 8080, path, method: 'POST', headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(data) } }, (res) => {
      let b = ''; res.on('data', c => b += c); res.on('end', () => { try { resolve({ s: res.statusCode, d: JSON.parse(b) }); } catch (e) { resolve({ s: res.statusCode, d: b.slice(0, 300) }); } });
    });
    req.on('error', e => resolve({ s: 0, d: e.message }));
    req.write(data); req.end();
  });
}
const winUA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36';
const macUA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Safari/605.1.15';
(async () => {
  for (const [tag, ua, os] of [['win', winUA, 'Windows'], ['mac', macUA, 'macOS'], ['bad-desktop', winUA, 'desktop'], ['none', winUA, '']]) {
    const r = await post('/ssp/bid', {
      id: 'probe-' + tag + '-' + Date.now(),
      imp: [{ id: 'imp1', bidfloor: 0, tagid: 'au_mvldr525uvitnk', ext: { ad_unit_id: 'au_mvldr525uvitnk', ad_type: 'native' } }],
      site: { domain: 'free.dellai.xyz', page: 'https://dellai.xyz/tool/writing-assistant.html', name: 'AI 写作助手' },
      device: { ua, os, w: 1440, h: 900, geo: { country: 'CN' } },
      at: 2, tmax: 800,
    });
    const b = r.d && r.d.seatbid && r.d.seatbid[0] && r.d.seatbid[0].bid && r.d.seatbid[0].bid[0];
    console.log(tag, JSON.stringify({ nbr: r.d && r.d.nbr, reasons: r.d && r.d.ext && r.d.ext.no_bid_reasons, price: b && b.price, cid: b && b.cid }));
  }
})();
