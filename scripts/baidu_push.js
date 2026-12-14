/* baidu_push.js —— 手动把 sitemap 里的 URL 推给百度（普通收录 API）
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
const { submitBaidu, readSitemapUrls, loadEnv } = require('./baidu_push_core');

loadEnv();

function limitArg() {
  const i = process.argv.indexOf('--limit');
  const raw = i >= 0 ? process.argv[i + 1] : (process.argv.find((a) => a.startsWith('--limit=')) || '').slice('--limit='.length);
  return Number(raw) > 0 ? Number(raw) : 0;
}

async function main() {
  const dry = process.argv.includes('--dry-run');
  const urls = readSitemapUrls();
  if (!urls.length) throw new Error('sitemap 里没有 URL');
  console.log('sitemap 合并去重后 URL 数：' + urls.length);

  const r = await submitBaidu({ urls, dryRun: dry, quota: limitArg() });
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
