const h = require('http');
function req(method, path, body, token) {
  return new Promise((resolve) => {
    const s = body ? JSON.stringify(body) : '';
    const headers = {};
    if (body) { headers['Content-Type'] = 'application/json'; headers['Content-Length'] = Buffer.byteLength(s); }
    if (token) headers['Authorization'] = 'Bearer ' + token;
    const r = h.request({ host: '127.0.0.1', port: 8080, path, method, headers }, res => {
      let d = ''; res.on('data', c => d += c);
      res.on('end', () => { try { resolve({ status: res.statusCode, body: JSON.parse(d) }); } catch (e) { resolve({ status: res.statusCode, body: { _raw: d } }); } });
    });
    r.on('error', e => resolve({ status: 0, body: { error: e.message } }));
    if (body) r.write(s); r.end();
  });
}
(async () => {
  // 直接探测 SSP，打印完整响应
  const bid = await req('POST', '/ssp/bid', { id: 'dbg_' + Date.now(), ext: { test: 1 },
    site: { domain: 'media.dellai.xyz', keywords: '休闲游戏,激励视频,interstitial' },
    imp: [{ id: 'dbg_imp_' + Date.now(), bidfloor: 2.0, ext: { cat: 'gaming', ad_type: 'interstitial', device_fp: 'fp_dbg' } }],
    device: { geo: { country: 'CN' }, ua: 'Mozilla/5.0 (iPhone; CPU iPhone OS 16_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/16.0 Mobile/15E148 Safari/604.1', os: 'iOS', w: 390, h: 844, model: 'iPhone14,2' } });
  console.log('SSP raw response:');
  console.log(JSON.stringify(bid.body, null, 2));
  // 同时看看现有在投计划
  const admin = await req('POST', '/api/account/login', { username: 'admin', password: 'admin123' });
  const AT = admin.body.token;
  const list = await req('GET', '/api/campaigns', null, AT);
  const live = Array.isArray(list.body) ? list.body.filter(c => c.status === 1).map(c => ({ id: c.id, adv: c.advertiser, cat: c.app_category, status: c.status, review: c.review_status, target: c.target_cpm_micros, budget: c.budget_micros })) : [];
  console.log('在投计划数:', live.length);
  console.log(JSON.stringify(live.slice(0, 10), null, 2));
})();
