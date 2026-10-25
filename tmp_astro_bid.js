// 复现 /ssp/bid 的 no-bid：逐变量定位（astro 星座站 · 激励视频）
const BASE = 'http://127.0.0.1:8080';
const UA_PC = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36';
const UA_IPHONE = 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1';
const IPS = [];
for (let k = 0; k < 40; k++) IPS.push(['223.104.3.', '116.25.91.', '39.144.22.', '101.86.44.', '27.38.6.'][k % 5] + (20 + k * 3));
const IP = IPS;
const sleep = ms => new Promise(r => setTimeout(r, ms));

function body(i, opt) {
  const o = opt || {};
  const dev = {
    ua: o.ua || UA_PC, ip: IP[i],
    os: o.os || 'Windows', w: 1920, h: 1080,
    devicetype: o.dt || 2,
    language: 'zh-CN',
    ext: { fp: 'astrofp-' + Date.now() + '-' + i },
  };
  if (o.geo) dev.geo = { country: o.geo };
  const imp = {
    id: 'astroimp-' + Date.now() + '-' + i,
    bidfloor: o.floor == null ? 5 : o.floor,
    secure: 1,
    ext: { ad_type: 'rewarded', ad_unit_id: 'au_mvjk110c7smtxp', publisher: 'dellai.xyz', placement: 'astro_deep_parse' },
  };
  if (o.cat) imp.ext.cat = o.cat;
  if (o.cats) imp.ext.cats = o.cats;
  return {
    id: 'astroreq-' + Date.now() + '-' + i, at: 2, tmax: 3000,
    site: { domain: 'dellai.xyz', page: 'https://dellai.xyz/astro/aries.html', name: '星座占卜', keywords: o.kw || '' },
    device: dev, imp: [imp],
  };
}

const CASES = [
  ['1 原样(PC/Windows/无geo/无cat)', {}],
  ['2 +geo=CN', { geo: 'CN' }],
  ['3 +cat=astrology', { geo: 'CN', cat: 'astrology' }],
  ['4 +移动端(ios/devicetype=1)', { geo: 'CN', cat: 'astrology', ua: UA_IPHONE, os: 'iOS', dt: 1 }],
  ['5 仅移动端不加cat', { geo: 'CN', ua: UA_IPHONE, os: 'iOS', dt: 1 }],
  ['6 底价0+全匹配', { geo: 'CN', cat: 'astrology', ua: UA_IPHONE, os: 'iOS', dt: 1, floor: 0 }],
  ['7 移动端+cat+【无geo】', { cat: 'astrology', ua: UA_IPHONE, os: 'iOS', dt: 1 }],
  ['8 PC+cat+geo(验证cid5来源)', { geo: 'CN', cat: 'astrology' }],
  ['9 PC+cat+无geo', { cat: 'astrology' }],
];

(async () => {
  for (let i = 0; i < CASES.length; i++) {
    const [name, opt] = CASES[i];
    const b = body(i, opt);
    let txt = '';
    try {
      const r = await fetch(BASE + '/ssp/bid', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Forwarded-For': IP[i] },
        body: JSON.stringify(b),
      });
      txt = await r.text();
    } catch (e) { txt = 'FETCH_ERR ' + e.message; }
    let j = null; try { j = JSON.parse(txt); } catch (e) {}
    const seat = j && j.seatbid && j.seatbid[0] && j.seatbid[0].bid && j.seatbid[0].bid[0];
    console.log('\n--- ' + name);
    console.log('  nbr=' + (j && j.nbr) + ' seat=' + (seat ? JSON.stringify({ price: seat.price, cid: seat.cid || seat.crid, adm: String(seat.adm || '').slice(0, 60) }) : '无'));
    if (!seat) console.log('  raw=' + txt.slice(0, 400));
    await sleep(1200);   // 拉开间隔，排除频控/节流对判定结果的干扰
  }
})();
