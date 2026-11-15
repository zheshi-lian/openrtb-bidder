// 收片轮询器：循环跑 _check_upstream.js（直查上游+落盘），全部落盘后自动入库
const { execSync } = require('child_process');
const fs = require('fs');
const path = require('path');
(async () => {
  for (let round = 1; round <= 40; round++) {
    try {
      execSync('node _check_upstream.js', { cwd: __dirname, encoding: 'utf8' });
      const r = JSON.parse(fs.readFileSync(path.join(__dirname, '_t2v_results.json'), 'utf8'));
      const landed = Object.values(r).filter(u => u && u.startsWith('/uploads/')).length;
      console.log('[r' + round + '] 落盘 ' + landed + '/6 ' + new Date().toISOString().slice(11, 19));
      if (landed >= 6) {
        execSync('node _register_videos.js', { cwd: __dirname, stdio: 'inherit' });
        console.log('全部入库完成');
        break;
      }
    } catch (e) { console.log('[r' + round + '] ERR', e.message.slice(0, 120)); }
    await new Promise(res => setTimeout(res, 60000));
  }
  process.exit(0);
})();
