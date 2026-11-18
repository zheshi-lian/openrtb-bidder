'use strict';
/* 验证两个 App 的广告位上出现的是【别人的】广告，而不是自己投自己。
 * 用法：node scripts/verify_cross_ads.js
 * 注意：campaign_store 候选快照 TTL≈3s，改库后需 sleep≥6s 再发请求。
 */
const http = require('http');
const mysql = require('mysql2/promise');

// ⚠ 主体与广告位【不再写死】：写死的 aiwriter.demo.app / familyhw.demo.app 及其广告位
// 在当前库里已不存在（数据集换过），请求只会得到 SURFACE_MISMATCH / CREATIVE_EMPTY，
// 五个用例全红 —— 看着像"跨主体能力坏了"，实际是查无此主体。
// 现在开局从库里挑【真实有成交的媒体】+ 它的 AI 原生广告位，逐个验证"来的广告主不是自己"。
let APPS = [];
const AI_SIGNALS = { session_turn_count: 6, task_completion_depth: 0.8, content_generation_engagement: 0.7,
  session_duration_sec: 420, retry_count: 1, tool_invocation_count: 2, generated_units_bucket: 3,
  edit_ratio: 0.3, modality: 'text' };

function post(path, body) {
  return new Promise((resolve) => {
    const data = JSON.stringify(body);
    const req = http.request({ host: '127.0.0.1', port: 8080, path, method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-test-write': '1', 'Content-Length': Buffer.byteLength(data) } }, (res) => {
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
  // 发现主体：有成交历史的媒体（降序）× 它的 AI 原生广告位（按形态取一个）
  {
    const pool = mysql.createPool({ host: '127.0.0.1', port: 3306, user: 'test', password: 'test@fftime', database: 'zhuque', connectionLimit: 2 });
    const [pubs] = await pool.query(
      `SELECT publisher AS domain, COUNT(*) n FROM bid_win_log WHERE COALESCE(publisher,'')<>'' GROUP BY publisher ORDER BY n DESC LIMIT 5`);
    for (const p of (pubs || [])) {
      const [us] = await pool.query(
        `SELECT ad_unit_id, format FROM ad_units WHERE publisher=? AND format IN ('ai_result','ai_hint','ai_task','ai_reward','ai_inline','ai_followup') AND COALESCE(status,1)=1`,
        [p.domain]);
      if (!us.length) continue;
      const slots = [];
      for (const u of us) if (!slots.some(s => s.format === u.format)) slots.push(u);
      if (!slots.length) continue;
      APPS.push({ name: p.domain, domain: p.domain, self: [p.domain], slots: slots });
      if (APPS.length >= 3) break;
    }
    await pool.end();
  }
  if (!APPS.length) { console.error('未找到可用的媒体/AI 原生广告位'); process.exit(2); }
  console.log('主体：' + APPS.map(a => a.domain + '(' + a.slots.length + '位)').join('、'));

  await sleep(7000); // 等候选快照刷新
  let pass = 0, fail = 0;
  for (const app of APPS) {
    for (const slot of app.slots) {
      const au = slot.ad_unit_id, slotFmt = slot.format;
      if (!au) { console.log('SKIP ' + app.domain + ' ' + slotFmt + ' (无广告位)'); continue; }
      const impId = 'chk_' + Date.now() + '_' + Math.floor(Math.random() * 999);
      const br = {
        id: 'chkreq_' + Date.now(),
        site: { domain: app.domain, page: 'https://' + app.domain + '/', keywords: 'AI写作,效率,家庭日历' },
        imp: [{ id: impId, bidfloor: 2, banner: { w: 300, h: 250 }, ext: { cat: 'productivity', ad_type: slotFmt, ad_unit_id: au, ai_signals: AI_SIGNALS } }],
        // ip 必须给公网地址：不传时服务端按本地连接取 127.0.0.1，反作弊判 BOT_SIG_INVALID_IP
    // → 全场 no-bid，看起来像"跨主体投放失败"，实际是实验室回环 IP 被拦（生产正确行为）。
    device: { ua: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)', ip: '223.104.8.7', os: 'desktop', w: 1440, h: 900, geo: { country: 'CN' } },
      };
      const j = await post('/ssp/bid', br);
      const sb = (j.seatbid || [])[0], b = sb && sb.bid && sb.bid[0];
      // 无成交 ≠ 跨主体失败：某些广告位当前没有合格创意（CREATIVE_EMPTY）或形态不匹配
      // （SURFACE_MISMATCH），那是库存问题。本脚本只回答"成交的广告是不是别人的"，
      // 所以无成交记为 SKIP 并把原因打出来，避免把库存空档误判成能力缺陷。
      if (!b) {
        const why = (((j.ext || {}).no_bid_reasons || {}).by_campaign || []).map(x => x.reason).join('/') || ('nbr=' + (j.nbr || '-'));
        console.log('SKIP  ' + app.domain + '  ' + String(slotFmt).padEnd(9) + '  no-bid（' + why + '）');
        await sleep(300); continue;
      }
      const e = b.ext || {};
      const adv = String(e.advertiser || '(外部需求方)');
      const isSelf = app.self.some(s => adv.includes(s));
      const cpm = (Number(b.price) || 0) / 1e6;
      const ok = !isSelf;
      ok ? pass++ : fail++;
      console.log((ok ? 'PASS' : 'FAIL') + '  ' + app.domain + '  ' + String(slotFmt).padEnd(9) +
        '  广告主=' + adv + '  cid=' + (e.cid || b.cid || '-') +
        '  CPM=¥' + cpm.toFixed(2) + '  单次=¥' + (cpm / 1000).toFixed(4) +
        (isSelf ? '  ←⚠ 自己的广告' : '  ✓跨主体'));
      await sleep(300);
    }
  }
  console.log('\n跨主体投放：' + pass + ' PASS / ' + fail + ' FAIL');
  // 至少要有一次成交才能说明"跨主体"这件事被验证过；全 SKIP 等于没测（常见于演示主体被清库）
  if (pass === 0) { console.log('⚠ 无任何成交样本，本次未真正验证跨主体（检查是否有在投计划与合格素材）'); process.exit(1); }
  process.exit(fail ? 1 : 0);
})();
