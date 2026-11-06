const mysql = require('mysql2/promise');
(async () => {
  const p = await mysql.createPool({ host: '127.0.0.1', port: 3306, user: 'test', password: 'test@fftime', database: 'zhuque', connectionLimit: 2, charset: 'utf8mb4' });
  const [byday] = await p.query("SELECT DATE(created_at) d, COUNT(*) n, SUM(CASE WHEN billable=1 THEN 1 ELSE 0 END) billable FROM bid_win_log WHERE created_at>=DATE_SUB(NOW(), INTERVAL 10 DAY) GROUP BY d ORDER BY d DESC");
  console.log('近10天曝光/日:', JSON.stringify(byday));
  const [bypub] = await p.query("SELECT publisher, COUNT(*) n, MAX(created_at) last_seen FROM bid_win_log WHERE created_at>=DATE_SUB(NOW(), INTERVAL 14 DAY) GROUP BY publisher ORDER BY n DESC LIMIT 10");
  console.table(bypub.map(r => ({ pub: r.publisher || '(空)', n: r.n, last: String(r.last_seen).slice(5, 16) })));
  const [clicks] = await p.query("SELECT DATE(created_at) d, COUNT(*) n FROM conv_log WHERE type='click' AND created_at>=DATE_SUB(NOW(), INTERVAL 14 DAY) GROUP BY d ORDER BY d DESC LIMIT 7");
  console.log('近14天点击/日:', JSON.stringify(clicks));
  const [pubs] = await p.query("SELECT domain, status, created_at FROM publishers ORDER BY id DESC LIMIT 12");
  console.table(pubs.map(r => ({ domain: r.domain, status: r.status, since: String(r.created_at).slice(0, 10) })));
  await p.end();
})().catch(e => { console.error(e.message); process.exit(1); });
