// 探针：验证 /ssp/bid（媒体服务端真实成交路径）是否可用（含反作弊/限流）
const fs = require('fs');
const BASE = 'http://127.0.0.1:8080';
(async () => {
  const cids = JSON.parse(fs.readFileSync('_sim_pmf_result.json', 'utf8')).campaigns.map(c => c.cid);
  const pubDomain = JSON.parse(fs.readFileSync('_sim_pmf_result.json', 'utf8')).publisher.domain;
  console.log('campaigns', cids, 'pub', pubDomain);
  const XFF = ['223.104.3.7', '116.25.91.44', '39.144.22.8'];
  for (let i = 0; i < 3; i++) {
    const body = {
      id: 'sspprobe-' + Date.now() + '-' + i, at: 2, tmax: 3000,
      site: { domain: pubDomain, page: 'https://' + pubDomain + '/game', keywords: 'game', name: '模拟媒体' },
      device: { ua: 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15', ip: XFF[i], geo: { country: 'CN' }, devicetype: 1, ext: { fp: 'sspfp-' + Date.now() + '-' + i } },
      imp: [{ id: 'sspimp-' + Date.now() + '-' + i, bidfloor: 0.5, banner: { w: 320, h: 50 }, ext: { ad_type: 'banner', cat: 'game', publisher: pubDomain } }],
    };
    const r = await fetch(BASE + '/ssp/bid', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Forwarded-For': XFF[i] },
      body: JSON.stringify(body),
    });
    const j = await r.json().catch(() => null);
    console.log('--- req', i, 'HTTP', r.status, JSON.stringify(j).slice(0, 500));
  }
})();
