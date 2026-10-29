const mysql = require('mysql2/promise');
const fs = require('fs');
(async () => {
  const pool = mysql.createPool({ host: '127.0.0.1', port: 3306, user: 'test', password: 'test@fftime', database: 'zhuque', charset: 'utf8mb4' });
  const q = async (sql,p) => { const [r] = await pool.query(sql,p||[]).catch(e=>[{err:e.message}]); return r; };
  // 按 PLACEMENTS 注册表的 pk 口径回填（boot 下发的 def.pk 与单元绑定列同源）
  const MAP = {
    'au_mvn778l1ngx23t':'astrology','au_mvn778lsca8my2':'astrology','au_mvn778lwfhxj9o':'astrology',
    'au_mvn778m6rkd4hy':'astrology','au_mvn778maocavss':'astrology',
    'au_mvn778men9iikt':'image','au_mvn778miewu9lb':'image',
    'au_mvn778mq2g1ed0':'homework','au_mvn778musvrau8':'homework',
    'au_mvn778mxudfeax':'writing','au_mvn778n1tyobhq':'writing',
    'au_mvn778n4qin2z3':'app-report','au_mvn778n7m2yf78':'ecpm',
    'au_mvn778nb1fivcj':'seo-check','au_mvn778nfupeza1':'seo-check',
    'au_mvn778nit5jhkh':'ziwei','au_mvn778nmt0liw1':'ziwei',
    'au_mvpjdnps6bcs96':'tarot','au_mvpjdnse7332ti':'tarot',
  };
  fs.writeFileSync('backups/mock_cleanup_20261028/units_pk_before.json', JSON.stringify(await q("SELECT ad_unit_id, product_key FROM ad_units WHERE publisher='dellai.xyz'")));
  let n=0;
  for (const [id, pk] of Object.entries(MAP)) {
    const r = await q("UPDATE ad_units SET product_key=? WHERE ad_unit_id=? AND (product_key='' OR product_key IS NULL)", [pk, id]);
    n += r.affectedRows || 0;
  }
  console.log('backfilled:', n);
  console.log('now bound:', JSON.stringify(await q("SELECT COUNT(*) total, SUM(product_key<>'') bound FROM ad_units WHERE publisher='dellai.xyz' AND status=1")));
  await pool.end();
})();
