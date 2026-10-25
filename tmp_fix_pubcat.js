// 媒体登记的品类/地域对齐真实站点：星座站就是 astrology / CN
const mysql = require('mysql2/promise');
const rows = r => (Array.isArray(r) ? r[0] : r) || [];
(async () => {
  const p = await mysql.createPool({ host: '127.0.0.1', port: 3306, user: 'test', password: 'test@fftime', database: 'zhuque', connectionLimit: 2 });
  console.log('改前:', JSON.stringify(rows(await p.query(`SELECT domain,name,cat,geo,keywords FROM publishers WHERE domain='dellai.xyz'`))));
  // 媒体在后台登记的品类是【请求侧上下文品类之一】：站点讲星座却登记 lifestyle 时，
  // 星座类计划只能走邻接降级（且与"网站在讲什么"不符），页面不传 cat 就会 no-bid。
  await p.query(`UPDATE publishers SET cat='astrology', geo='CN', keywords='星座,运势,占星,塔罗,daily horoscope' WHERE domain='dellai.xyz'`);
  console.log('改后:', JSON.stringify(rows(await p.query(`SELECT domain,name,cat,geo,keywords FROM publishers WHERE domain='dellai.xyz'`))));
  await p.end();
})().catch(e => { console.error('ERR', e.message); process.exit(1); });
