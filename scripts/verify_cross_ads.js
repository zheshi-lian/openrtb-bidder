'use strict';
/* 验证两个 App 的广告位上出现的是【别人的】广告，而不是自己投自己。
 * 用法：node scripts/verify_cross_ads.js
 * 注意：campaign_store 候选快照 TTL≈3s，改库后需 sleep≥6s 再发请求。
 */
const http = require('http');

const APPS = [
  { name: 'AI 写作助手', domain: 'aiwriter.demo.app', self: ['DemoAI 写作助手'], slots: ['ai_result', 'ai_hint', 'rewarded'] },
  { name: '家庭作业本', domain: 'familyhw.demo.app', self: ['家庭作业本', 'DemoAI 写作助手'], slots: ['ai_result', 'rewarded'] },
];
const UNITS = {
  'aiwriter.demo.app': { ai_hint: 'au_mvbbb8i39c34nh', ai_result: 'au_mvbb1uxt8rbmc0', rewarded: 'au_mvc4nglxkd9zpk' },
  'familyhw.demo.app': { ai_result: 'au_mvbwr7sp1uaswm', rewarded: 'au_mvc4ngqzacw0rw' },
};
const AI_SIGNALS = { session_turn_count: 6, task_completion_depth: 0.8, content_generation_engagement: 0.7,
  session_duration_sec: 420, retry_count: 1, tool_invocation_count: 2, generated_units_bucket: 3,
  edit_ratio: 0.3, modality: 'text' };

function post(path, body) {
  return new Promise((resolve) => {
    const data = JSON.stringify(body);
    const req = http.request({ host: '127.0.0.1', port: 8080, path, method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(data) } }, (res) => {
      let buf = '';
      res.on('data', c => buf += c);
      res.on('end', () => { try { resolve(JSON.parse(buf)); } catch (e) { resolve({ raw: buf.slice(0, 300) }); } });
    });
    req.on('error', e => resolve({ error: e.message }));
    req.setTimeout(8000, () => { req.destroy(); resolve({ error: 'timeout' }); });
    req.write(data); req.end();
  });
}
const sleep = ms => new Promise(r => setTimeout(r, ms));

(async () => {
  await sleep(7000); // 等候选快照刷新
  let pass = 0, fail = 0;
  for (const app of APPS) {
    for (const slot of app.slots) {
      const au = UNITS[app.domain][slot];
      if (!au) { console.log('SKIP ' + app.domain + ' ' + slot + ' (无广告位)'); continue; }
      const impId = 'chk_' + Date.now() + '_' + Math.floor(Math.random() * 999);
      const br = {
        id: 'chkreq_' + Date.now(),
        site: { domain: app.domain, page: 'https://' + app.domain + '/', keywords: 'AI写作,效率,家庭日历' },
        imp: [{ id: impId, bidfloor: 2, ext: { cat: 'productivity', ad_type: slot, ad_unit_id: au, ai_signals: AI_SIGNALS } }],
        device: { ua: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)', os: 'desktop', w: 1440, h: 900, geo: { country: 'CN' } },
      };
      const j = await post('/ssp/bid', br);
      const sb = (j.seatbid || [])[0], b = sb && sb.bid && sb.bid[0];
      if (!b) { fail++; console.log('FAIL  ' + app.domain + '  ' + slot.padEnd(9) + '  no-bid ' + JSON.stringify(j).slice(0, 160)); await sleep(300); continue; }
      const e = b.ext || {};
      const adv = String(e.advertiser || '(外部需求方)');
      const isSelf = app.self.some(s => adv.includes(s));
      const cpm = (Number(b.price) || 0) / 1e6;
      const ok = !isSelf;
      ok ? pass++ : fail++;
      console.log((ok ? 'PASS' : 'FAIL') + '  ' + app.domain + '  ' + slot.padEnd(9) +
        '  广告主=' + adv + '  cid=' + (e.cid || b.cid || '-') +
        '  CPM=¥' + cpm.toFixed(2) + '  单次=¥' + (cpm / 1000).toFixed(4) +
        (isSelf ? '  ←⚠ 自己的广告' : '  ✓跨主体'));
      await sleep(300);
    }
  }
  console.log('\n跨主体投放：' + pass + ' PASS / ' + fail + ' FAIL');
  process.exit(fail ? 1 : 0);
})();
