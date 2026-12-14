/* baidu_push.js —— 手动把 sitemap 里的 URL 推给百度（普通收录 API）
 *
 * 为什么要有它：站点未办 ICP 备案 + 源站在境外，百度自然抓取极慢。
 *   「普通收录-API 主动推送」不依赖备案，走已交付的 token 即可提交（有独立日配额）。
 *
 * 用法：
 *   node scripts/baidu_push.js            # 按日配额推（默认 10 条，按优先级）
 *   node scripts/baidu_push.js --limit 3  # 只推 3 条
 *   node scripts/baidu_push.js --dry-run  # 只打印将推送的 URL，不发请求
 *
 * 依赖：.env 里的 BAIDU_TOKEN（16 位）。
 * 推送逻辑、已推记录（logs/baidu_push_state.json）、配额探针都在 scripts/baidu_push_core.js，
 * 与每日计划任务 scripts/submit_search.js 是同一份实现，两边结果一致。
 */
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const { submitBaidu, readSitemapUrls } = require('./baidu_push_core');

// .env 轻量加载（与 server.js 同口径，不覆盖已注入的环境变量）
(function loadEnv() {
  const ep = path.join(ROOT, '.env');
  if (!fs.existsSync(ep)) return;
  for (const line of fs.readFileSync(ep, 'utf8').split('\n')) {
    const m = line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)\s*$/);
    if (!m || line.trim().startsWith('#') || !line.trim()) continue;
    if (process.env[m[1]] === undefined) process.env[m[1]] = m[2].replace(/^["']|["']$/g, '');
  }
})();

async function main() {
  const dry = process.argv.includes('--dry-run');
  const limArg = process.argv.find((a) => a.startsWith('--limit=')) || (process.argv.includes('--limit') ? '--limit=' + process.argv[process.argv.indexOf('--limit') + 1] : '');
  const limit = Number((limArg || '').split('=')[1] || 0) || 0;

  const urls = readSitemapUrls();
  if (!urls.length) throw new Error('sitemap 里没有 URL');
  console.log('sitemap 合并去重后 URL 数：' + urls.length);

  const r = await submitBaidu({ urls, dryRun: dry, quota: limit, site: new URL('https://www.dellai.xyz').host });
  if (r.skipped === 'no_token') {
    console.error('缺少 BAIDU_TOKEN（.env）。先去百度搜索资源平台复制 token。');
    process.exit(1);
  }
  if (r.done) { console.log('已全部推送过，本次无新增。'); return; }
  if (r.dry) { console.log('dry-run：未发请求。'); return; }

  if (r.okCount > 0) {
    console.log('\n推送完成：成功 ' + r.okCount + ' 条，今日剩余配额 ' + (r.remain === null ? '未知' : r.remain) + '，累计已推 ' + r.pushedTotal + '/' + r.total);
  } else if (r.alreadyOkToday) {
    console.log('\n今天配额已用完（今天早些时候已推送成功，属正常）。');
  } else if (r.overQuotaNoSuccess) {
    console.log('\n推送失败：今天没有任何一条成功，接口返回 over quota。');
    process.exitCode = 2;
  } else {
    console.log('\n本次没有推成功任何一条。');
    process.exitCode = 2;
  }
}

main().catch((e) => { console.error('推送异常：' + e.message); process.exit(1); });
