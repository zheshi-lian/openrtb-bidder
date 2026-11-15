// 直查 wan3 上游任务状态（绕过 t2v 端点 15 分钟 TTL）；SUCCEEDED 则下载落 public/uploads
const fs = require('fs');
const path = require('path');
const genClient = require('./creative/genClient');
const mysql = require('mysql2/promise');
const TASKS = {
  '塔罗': 'task_aM4o9mP6qwMRfBBOyz3rhdx0n7moGqU0',
  '紫微': 'task_dCjEe5di12rKI2imlqNhPqBl8nZOlxH1',
  '星座互动': 'task_s0LQLS80j1pytImdCdlNeQlV4EGKhEIy',
  '星座站': 'task_aNloahwDyMxwWbMvPnurXMQ2qvQz9V5H',
  '塔罗钩子': 'task_tOZxvHJTierNXNReZ945JRJ8XuXbAgLs',
  '紫微钩子': 'task_Qqg7udcagqEPqCCwSignYZQyCtPTMHiv',
};
const UPLOAD = path.join(__dirname, 'public', 'uploads');
fs.mkdirSync(UPLOAD, { recursive: true });
(async () => {
  const env0 = fs.readFileSync(path.join(__dirname, '.env'), 'utf8');
  const g0 = (k) => { const m = env0.match(new RegExp('^' + k + '=(.*)$', 'm')); return m ? m[1].trim() : ''; };
  const pool = mysql.createPool({ host: g0('DB_HOST'), port: Number(g0('DB_PORT') || 3306), user: g0('DB_USER'), password: g0('DB_PASSWORD'), database: g0('DB_NAME'), connectionLimit: 2 });
  genClient.attachPool(pool);
  const out = {};
  for (const [p, t] of Object.entries(TASKS)) {
    const st = await genClient.getVideoTask(t);
    if (st && st.done && st.video_url) {
      const fname = 't2v-' + p + '-1030.mp4';
      const dest = path.join(UPLOAD, fname);
      try {
        const r = await fetch(st.video_url);
        if (!r.ok) throw new Error('HTTP ' + r.status);
        fs.writeFileSync(dest, Buffer.from(await r.arrayBuffer()));
        out[p] = '/uploads/' + fname;
        console.log('OK', p, '-> /uploads/' + fname, fs.statSync(dest).size, 'bytes');
      } catch (e) {
        out[p] = st.video_url;
        console.log('FALLBACK-REMOTE', p, e.message);
      }
    } else {
      out[p] = 'PENDING:' + JSON.stringify(st).slice(0, 100);
      console.log('...', p, out[p]);
    }
  }
  fs.writeFileSync(path.join(__dirname, '_t2v_results.json'), JSON.stringify(out, null, 1));
  process.exit(0);
})().catch(e => { console.log('ERR', e.message); process.exit(1); });
