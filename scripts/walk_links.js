// 线上死链走查：抓取主页面，提取站内资源与链接，逐个 HEAD 检查
// 用法: node scripts/walk_links.js
const BASE = process.env.BASE || 'https://dellai.xyz';
const PAGES = (process.env.PAGES || '/,/home.html,/adv-account.html,/adv-media.html,/analytics.html,/adv-report.html,/campaigns.html,/launchpad.html,/growth-network.html,/delivery-engine.html,/intent-privacy.html,/media-demo.html,/ai-app-demo.html,/waterfall.html,/ops_console.html,/pricing.html,/docs.html,/compliance.html,/product-spec.html,/smb-growth.html,/advertiser-demo.html').split(',');

(async () => {
  const seen = new Map();
  for (const pg of PAGES) {
    let html = '';
    try { html = await (await fetch(BASE + pg)).text(); } catch (e) { console.log('PAGE ERR', pg, e.message); continue; }
    const refs = [];
    const re = /(?:src|href)="(\/[^"#'?]*)"/g;
    let m;
    while ((m = re.exec(html))) refs.push(m[1]);
    for (const r of new Set(refs)) if (!seen.has(r)) seen.set(r, pg);
  }
  console.log('待检查站内引用:', seen.size);
  const bad = [];
  const slow = [];
  for (const [ref, from] of seen) {
    const t0 = Date.now();
    let st = 0;
    try { st = (await fetch(BASE + ref, { method: 'GET', redirect: 'manual' })).status; } catch (e) { st = 0; }
    const ms = Date.now() - t0;
    if (st >= 400 || st === 0) bad.push(`${st} ${ref}   (引用自 ${from})`);
    if (ms > 1500) slow.push(`${ms}ms ${ref}`);
  }
  console.log('\n=== 非 200 引用 (' + bad.length + ') ===');
  bad.forEach(x => console.log(' ' + x));
  console.log('\n=== 慢资源 >1.5s (' + slow.length + ') ===');
  slow.slice(0, 20).forEach(x => console.log(' ' + x));
})();
