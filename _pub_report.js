const mysql = require('mysql2/promise');
const http = require('http');
function get(path){return new Promise((res,rej)=>{http.get('http://127.0.0.1:8080'+path,r=>{let s='';r.on('data',d=>s+=d);r.on('end',()=>res(s));}).on('error',rej);});}
(async () => {
  const pool = mysql.createPool({ host: '127.0.0.1', port: 3306, user: 'test', password: 'test@fftime', database: 'zhuque', charset: 'utf8mb4' });
  const q = async (sql,p) => { const [r] = await pool.query(sql,p||[]); return r; };
  const pk = (await q("SELECT api_key FROM publishers WHERE domain='dellai.xyz'"))[0].api_key;
  console.log('key:', pk.slice(0,12)+'...');
  // 测试媒体依赖检查
  for (const d of ['astro-qa-demo.com','iso-test-23269.com']) {
    const w = await q("SELECT COUNT(*) n, SUM(price_micros) p FROM bid_win_log WHERE publisher=?", [d]);
    const u = await q("SELECT COUNT(*) n FROM ad_units WHERE publisher=?", [d]);
    console.log('test-publisher', d, 'wins:', w[0].n, 'units:', u[0].n);
  }
  // 开发者报表端点探测
  for (const p of ['/api/publisher/report?api_key='+pk, '/api/publisher/stats?api_key='+pk, '/api/publisher/overview?api_key='+pk]) {
    const r = await get(p);
    if (!/Cannot (GET|POST)/.test(r)) { console.log('ENDPOINT', p.split('?')[0], '→', r.slice(0,300)); break; }
    else console.log('missing', p.split('?')[0]);
  }
  await pool.end();
})();
