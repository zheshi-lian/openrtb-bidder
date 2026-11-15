// 终验：三个产品的激励位真实竞价 → 应出 wan3 新片（t2v-*.mp4）并轮换
(async () => {
  const UNITS = [
    ['塔罗-激励位', 'au_mvr3hwu9zxnq8r', 'tarot'],
    ['紫微-激励位', 'au_mvr3hwmtezz0oq', 'ziwei'],
    ['星座站-激励位', 'au_mvr3hwarz27fpb', 'astrology'],
  ];
  const seen = {};
  for (const [name, unit, pk] of UNITS) {
    for (let i = 0; i < 2; i++) {
      const r = await fetch('http://127.0.0.1:8080/ssp/bid', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          id: 'verify_v2_' + Date.now() + '_' + i, site: { domain: 'dellai.xyz', keywords: '星座' },
          imp: [{ id: 'i', bidfloor: 0.5, ext: { cat: 'astrology', ad_type: 'rewarded', ad_unit_id: unit, product_key: pk } }],
          device: { ua: 'Mozilla/5.0 v2', os: 'web', w: 800, h: 450, geo: { country: 'CN' } }
        })
      }).then(r => r.json());
      const b = r.seatbid && r.seatbid[0] && r.seatbid[0].bid && r.seatbid[0].bid[0];
      const vast = b && b.adm || '';
      const m = vast.match(/t2v-([^\\/"']*)\.mp4/);
      const k = name + ' → ' + (m ? ('wan3·' + m[1]) : (b ? ('cid=' + ((b.ext && b.ext.cid) || '?') + ' 旧素材') : 'no-bid'));
      seen[k] = (seen[k] || 0) + 1;
    }
  }
  console.log(JSON.stringify(seen, null, 1));
  process.exit(0);
})().catch(e => { console.log('ERR', e.message); process.exit(1); });
