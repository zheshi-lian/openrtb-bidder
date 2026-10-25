// 稳定性：连续 10 次 + 不带品类场景 + 邻接品类场景
const BASE = 'http://127.0.0.1:8080';
const UA_PC = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36';
const sleep = ms => new Promise(r => setTimeout(r, ms));
async function bid(cat) {
  const ip = '117.136.40.' + (Math.floor(Math.random() * 200) + 20);
  const impExt = { ad_type: 'rewarded', ad_unit_id: 'au_mvjk110c7smtxp', publisher: 'dellai.xyz' };
  if (cat) impExt.cat = cat;   // ⚠ 别写成 `{...} + {cat}`：对象相加会变成 "[object Object]" 字符串，cat 就丢了
  const br = {
    id: 'st-' + Date.now(), at: 2, tmax: 3000,
    site: { domain: 'dellai.xyz', page: 'https://dellai.xyz/astro/aries.html', name: '星座占卜', keywords: '星座,运势' },
    device: { ua: UA_PC, ip: ip, os: 'Windows', w: 1920, h: 1080, devicetype: 2, geo: { country: 'CN' }, language: 'zh-CN', ext: { fp: 'tfp-' + Math.random() } },
    imp: [{ id: 'stimp-' + Date.now(), bidfloor: 5, secure: 1, ext: impExt }],
  };
  const j = await (await fetch(BASE + '/ssp/bid', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Forwarded-For': ip }, body: JSON.stringify(br) })).json();
  const b = j.seatbid && j.seatbid[0] && j.seatbid[0].bid && j.seatbid[0].bid[0];
  return b ? ('FILL ¥' + (b.price / 1e6).toFixed(2) + (b.ext && b.ext.cat_tier ? '/' + b.ext.cat_tier : '')) : ('NO_BID ' + JSON.stringify(j.ext && j.ext.no_bid_reasons));
}
(async () => {
  let ok = 0;
  for (let i = 0; i < 10; i++) { const r = await bid('astrology'); if (r.startsWith('FILL')) ok++; if (i < 3) console.log('  #' + (i + 1) + ' ' + r); await sleep(400); }
  console.log('连续 10 次（品类 astrology）：填充 ' + ok + '/10');
  await sleep(300);
  console.log('不带品类（媒体未传，靠 publishers.cat=astrology）：', await bid(null));
  console.log('邻接品类 tools（应降级成交）：', await bid('tools'));
  console.log('不相干品类 finance（应 no-bid 且给原因）：', await bid('finance'));
})();
