// 一次性运营动作（不入库依赖）：#305 native 素材 A/B 变体创建 + 绑定（保留 #2760）
'use strict';
const fs = require('fs');
const BASE = 'http://127.0.0.1:8080';
const ADMIN = fs.readFileSync('.env', 'utf8').match(/^ADMIN_TOKEN=(.*)$/m)[1].trim();
const H = { 'Content-Type': 'application/json; charset=utf-8', Authorization: 'Bearer ' + ADMIN };

(async () => {
  // 三条 A/B 变体（诚实口径：只说事实——免费/无需下载/明示赞助；不编造社会证明）
  const VARIANTS = [
    { title: '编译等待的 60 秒，刚好一集短剧', body: '前 3 集免费 · 单集短小 · 无需下载', cta: '免费看' },
    { title: '短剧前 3 集 0 元解锁', body: '免费短剧专区 · 打开即看 · 看完解锁后续', cta: '立即看' },
    { title: '这 3 集短剧免费看', body: '不用装 App · 浏览器打开即看 · 明示广告', cta: '免费解锁' },
  ];
  const ids = [];
  for (const v of VARIANTS) {
    const r = await fetch(BASE + '/api/creatives', { method: 'POST', headers: H, body: JSON.stringify({ advertiser: '星座', format: 'native', type: 'native', title: v.title, content: JSON.stringify({ body: v.body, cta: v.cta }), landing_url: 'https://dellai.xyz/drama/' }) }).then(x => x.json());
    if (r.error) { console.log('✗', v.title, r.error); continue; }
    const ap = await fetch(BASE + '/api/creative/' + r.id + '/approve', { method: 'PUT', headers: H }).then(x => x.json());
    console.log('✓ 素材 #' + r.id + '「' + v.title + '」', ap.ok ? '已审批' : '待审批');
    ids.push(r.id);
  }
  if (!ids.length) return console.log('无新素材');
  const all = [2760].concat(ids);
  const bind = await fetch(BASE + '/api/campaign/305', { method: 'PUT', headers: H, body: JSON.stringify({ creative_ids: all }) }).then(x => x.json());
  console.log('绑定 #305 creative_ids=[' + all.join(',') + '] →', JSON.stringify(bind).slice(0, 100));
})().catch(e => { console.error('ERR', e.message); process.exit(1); });
