// 运势结果页原生位：审核通过 + 竞价实测
const mysql = require('mysql2/promise');
const rows = r => (Array.isArray(r) ? r[0] : r) || [];
const BASE = 'http://127.0.0.1:8080';
const UA_PC = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36';
(async () => {
  const db = await mysql.createPool({ host: '127.0.0.1', port: 3306, user: 'test', password: 'test@fftime', database: 'zhuque', connectionLimit: 2 });
  await db.query(`UPDATE ad_units SET review_status='approved' WHERE ad_unit_id='au_mvjqps175kik2z'`);
  console.log('广告位:', JSON.stringify(rows(await db.query(`SELECT ad_unit_id,format,floor_cny,app_id,review_status FROM ad_units WHERE publisher='dellai.xyz'`))));

  for (const fmt of ['native', 'rewarded']) {
    const unit = fmt === 'native' ? 'au_mvjqps175kik2z' : 'au_mvjk110c7smtxp';
    const ip = '117.136.40.' + (Math.floor(Math.random() * 200) + 20);
    const br = {
      id: 'nv-' + Date.now(), at: 2, tmax: 3000,
      site: { domain: 'dellai.xyz', page: 'https://dellai.xyz/astro/aries.html', name: '星座占卜', keywords: '星座,运势' },
      device: { ua: UA_PC, ip: ip, os: 'Windows', w: 1920, h: 1080, devicetype: 2, geo: { country: 'CN' }, language: 'zh-CN', ext: { fp: 'nvfp-' + Date.now() } },
      imp: [{ id: 'nvimp-' + Date.now() + '-' + fmt, bidfloor: fmt === 'native' ? 2 : 5, secure: 1, ext: { ad_type: fmt, ad_unit_id: unit, publisher: 'dellai.xyz', cat: 'astrology' } }],
    };
    const j = await (await fetch(BASE + '/ssp/bid', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Forwarded-For': ip }, body: JSON.stringify(br) })).json();
    const b = j.seatbid && j.seatbid[0] && j.seatbid[0].bid && j.seatbid[0].bid[0];
    console.log(fmt + ' → ' + (b ? `FILL cid=${b.cid || (b.ext && b.ext.cid)} ¥${(b.price / 1e6).toFixed(2)}CPM adm=${String(b.adm || '').slice(0, 50)}` : 'NO_BID'));
  }
  await db.end();
})().catch(e => { console.error('ERR', e.message); process.exit(1); });
