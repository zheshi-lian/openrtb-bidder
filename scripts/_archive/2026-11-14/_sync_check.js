// _sync_check.js —— 多会话协作收尾自检（B 方案配套，2026-11-05，见 multi-session-git-protocol 记忆）
// 四项检查：①未提交文件 ②散落备份（应被 .gitignore 拦截或迁出） ③本地领先远端提交数 ④8080 PID vs server.js mtime
// 用法：node _sync_check.js   退出码 0=干净；1=有提醒（提醒不阻断，收尾纪律靠自觉+本脚本提示）
'use strict';
const { execSync } = require('child_process');
const fs = require('fs');
const path = require('path');
const netstat = () => { try { return execSync('netstat -ano', { encoding: 'utf8' }); } catch (e) { return ''; } };

let warnings = 0;
const warn = (m) => { warnings++; console.log('  ⚠ ' + m); };
const ok = (m) => console.log('  ✓ ' + m);

console.log('[1] 未提交文件');
{
  const s = execSync('git status --short', { encoding: 'utf8' }).trim();
  if (!s) ok('工作区干净');
  else {
    const lines = s.split('\n');
    warn(lines.length + ' 个未提交/未跟踪文件——收尾必 commit（指定文件 add，勿 git add -A）');
    lines.slice(0, 8).forEach(l => console.log('    ' + l));
    if (lines.length > 8) console.log('    …共 ' + lines.length + ' 条');
  }
}

console.log('[2] 散落备份（*_改前备份_* / *_backup_* / *.bak）');
{
  const s = execSync('git status --short', { encoding: 'utf8' });
  const bak = s.split('\n').filter(l => /改前备份|_backup_|\.(bak|old)/i.test(l));
  if (!bak.length) ok('无散落备份');
  else { warn(bak.length + ' 份备份在 web root/工作区（对方会话在制品则避让，否则迁出 过时/）'); bak.slice(0, 5).forEach(l => console.log('    ' + l.trim())); }
}

console.log('[3] 本地 vs 远端');
{
  const hasRemote = /origin/.test(execSync('git remote -v', { encoding: 'utf8' }));
  if (!hasRemote) warn('无 remote（远端=zheshi-lian/openrtb-bidder，11-05 已接线；若丢失重新 git remote add）');
  else {
    let ahead = '（网络不可达，无法比对——本机直连 GitHub 需代理）';
    try {
      execSync('git fetch origin master', { encoding: 'utf8', timeout: 15000, stdio: 'pipe' });
      ahead = execSync('git rev-list --count origin/master..master', { encoding: 'utf8' }).trim();
      if (ahead === '0') ok('与远端同步');
      else warn('本地领先远端 ' + ahead + ' 个提交——网络可用时 git push -u origin master');
    } catch (e) { warn('fetch 失败（网络），推 push 待代理：' + ahead); }
  }
}

console.log('[4] 8080 进程 vs 代码新鲜度（防旧进程服务新代码）');
{
  const out = netstat();
  const m = out.match(/:8080\s.*LISTENING\s+(\d+)/);
  if (!m) warn('8080 无监听——服务挂了，看门狗应自愈，检查 watchdog8080.log');
  else {
    const pid = m[1];
    let stime = '', mtime = 0;
    try {
      const ps = execSync(`powershell -NoProfile -Command "(Get-Process -Id ${pid}).StartTime.ToString('yyyy-MM-dd HH:mm:ss')"`, { encoding: 'utf8' }).trim();
      stime = ps;
      mtime = fs.statSync(path.join(__dirname, 'server.js')).mtimeMs;
      const st = new Date(stime).getTime();
      if (st > mtime) ok(`PID ${pid} 启动 ${stime} 晚于 server.js 修改 ✓ 服务的是新代码`);
      else warn(`PID ${pid} 启动 ${stime} 早于 server.js 最后修改 ${new Date(mtime).toISOString()}——重启后服务的是旧代码`);
    } catch (e) { console.log('  - PID ' + pid + '（StartTime 查询失败：' + e.message.slice(0, 40) + '）'); }
  }
}

console.log(`\n${warnings} 项提醒`);
process.exit(warnings ? 1 : 0);
