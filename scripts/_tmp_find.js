const fs = require('fs');
const cp = require('child_process');
['public/adv-account.html', 'public/pub-account.html'].forEach(f => {
  const s = fs.readFileSync(f, 'utf8');
  const re = /<script(?![^>]*src=)[^>]*>([\s\S]*?)<\/script>/g;
  let i = 0, m;
  while ((m = re.exec(s))) {
    i++;
    const body = m[1];
    try { new Function(body); continue; } catch (e) {
      const startLine = s.slice(0, m.index).split(/\r?\n/).length;
      const tmp = '_tmp_script_' + i + '.js';
      fs.writeFileSync(tmp, body, 'utf8');
      console.log('=== ' + f + ' script#' + i + ' (file line ' + startLine + ') -> ' + tmp);
      try {
        cp.execSync('node --check ' + tmp, { stdio: 'pipe' });
        console.log('   (node --check passed?!)');
      } catch (err) {
        console.log(String(err.stderr || err.message).split(/\r?\n/).slice(0, 8).join('\n'));
      }
      fs.unlinkSync(tmp);
    }
  }
});
