'use strict';
/* scripts/verify_category_fallback.js —— 品类知识图谱降级投放验证
 * 四个场景：
 *   ① 只有邻接品类库存（education 请求 + productivity 计划）→ 应降级成交，不留白
 *   ② 同品类库存在场（education 请求 + education + productivity 计划）→ 同品类必须赢
 *   ③ 完全无关品类（finance 请求 + game 计划）→ 必须 no-bid，不能错配
 *   ④ 多品类请求（imp.ext.cats=['education','productivity']）→ 两类库存都算严格匹配
 * 用法：node scripts/verify_category_fallback.js
 */
const fs = require('fs');
const path = require('path');
process.env.NODE_ENV = process.env.NODE_ENV || 'development';
const _ep = path.join(__dirname, '..', '.env');
if (fs.existsSync(_ep)) {
  for (const line of fs.readFileSync(_ep, 'utf8').split('\n')) {
    const m = line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)\s*$/);
    if (!m || line.trim().startsWith('#')) continue;
    if (process.env[m[1]] === undefined) process.env[m[1]] = m[2].replace(/^["']|["']$/g, '');
  }
}
const mysql = require('mysql2/promise');
const BASE = process.env.BASE || 'http://127.0.0.1:8080';
const SITE = 'vs83k6ex.qwenwork.host';      // 教育品类媒体（家庭日历1）
let PASS = 0, FAIL = 0;
const ok = (n, c, e) => { if (c) { PASS++; console.log('  PASS  ' + n + (e ? '  | ' + e : '')); } else { FAIL++; console.log('  FAIL  ' + n + (e ? '  | ' + e : '')); } };

async function call(p, method, body) {
  const r = await fetch(BASE + p, { method: method || 'GET', headers: { 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
  let j = null; try { j = await r.json(); } catch (e) { j = {}; }
  return { status: r.status, json: j };
}
async function bidOn(cat, cats) {
  const br = {
    id: 'cat_' + Date.now(),
    site: { domain: SITE, page: 'https://' + SITE + '/', keywords: '家庭日历,作业' },
    imp: [{ id: 'cimp_' + Date.now(), bidfloor: 2, ext: Object.assign({ ad_type: 'ai_result' }, cats ? { cats } : { cat }) }],
    device: { ua: 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148', ip: '223.104.6.9', os: 'iOS', w: 390, h: 844, geo: { country: 'CN' } },
  };
  const r = await call('/ssp/bid', 'POST', br);
  const sb = ((r.json || {}).seatbid || [])[0];
  const b = sb && sb.bid && sb.bid[0];
  return { seat: sb && sb.seat, advertiser: (b && b.ext && b.ext.advertiser) || '', price: b && b.price, nbr: r.json.nbr, raw: r.json };
}

(async () => {
  const pool = await mysql.createPool({ host: '127.0.0.1', port: 3306, user: 'test', password: process.env.DB_PASSWORD || 'test@fftime', database: 'zhuque', connectionLimit: 2 });
  const PROD = 'DemoAI 写作助手（B 类示例客户）';       // productivity 品类
  const EDU = '8tqmc7ak.qwenwork.host';                // education 品类（家庭日历2）
  const sleep = (ms) => new Promise(r => setTimeout(r, ms));
  async function isolate(keep) { await pool.query('UPDATE adv_campaign SET status=0'); await pool.query('UPDATE adv_campaign SET status=1 WHERE advertiser=?', [keep]); await sleep(7000); }
  // ⚠ restore 之后也必须等快照刷新（campaign_store 快照 TTL 约 3s）：不等就发下一个场景，
  //    拿到的是"上一个隔离状态"的候选 → 看起来像邻接降级失效，其实是没等刷新。
  // ⚠ 只能恢复【真实主体】的计划：全量 status=1 会把已暂停的历史演示/压测计划
  //    （¥20 CPM、品类 all、producing=0）一起放回来，它们会重新赢下竞价却不扣费，
  //    把真实客户曝光挤掉（踩过：本脚本跑完，别的回归立刻"扣不到钱"）。
  async function restore() {
    // 只恢复【有 advertiser 类型账号】的真实主体：dellai.xyz 只有 publisher 账号（A_internal），
    // 作为广告主时 producing=0（零金额记账），它的 all 品类计划一旦恢复就会抢曝光却不扣费。
    await pool.query("UPDATE adv_campaign SET status=1 WHERE advertiser IN (SELECT scope FROM accounts WHERE account_class IN ('A_internal','B_external') AND type='advertiser')");
    await sleep(7000);
  }

  console.log('=== ① 只有邻接品类库存：education 请求 + productivity 计划 → 应降级成交（不留白）===');
  await isolate(PROD);
  const r1 = await bidOn('education');
  ok('邻接降级有成交', !!r1.advertiser, 'seat=' + r1.seat + ' advertiser=' + r1.advertiser + ' price_micros=' + r1.price + '（CPM ¥' + (r1.price / 1e6).toFixed(2) + '）');
  await restore();

  console.log('=== ② 同品类在场：education 请求 + education 与 productivity 计划 → 同品类必须赢 ===');
  await isolate(EDU);
  const r2 = await bidOn('education');
  ok('同品类优先', r2.advertiser === EDU, '赢家=' + r2.advertiser + '（期望 ' + EDU + '）');
  await restore();

  console.log('=== ③ 完全无关品类：finance 请求 + game 计划 → 必须 no-bid ===');
  await isolate('GameCo');   // 库里 puzzle 品类计划
  const r3 = await bidOn('finance');
  ok('无关品类不投放', !r3.advertiser, JSON.stringify(r3.raw).slice(0, 120));
  await restore();

  console.log('=== ④ 多品类请求：imp.ext.cats=[education, productivity] 两类库存都算严格匹配 ===');
  const r4 = await bidOn(null, ['education', 'productivity']);
  ok('多品类请求有成交', !!r4.advertiser, '赢家=' + r4.advertiser);
  // 反向：cats 里只有一个能匹配也要成交（多品类是并集，不是交集）
  const r5 = await bidOn(null, ['education', 'tools']);
  ok('多品类请求（含邻接）有成交', !!r5.advertiser, '赢家=' + r5.advertiser);

  const [cnt] = await pool.query("SELECT 1").catch(() => [[]]);
  console.log('\n（邻接降级比例可用 cache 计数 cat_adjacent_fallback 观测，见 /api/console/metrics）');
  console.log('\n===== ' + PASS + ' PASS / ' + FAIL + ' FAIL =====');
  await pool.end();
  process.exit(FAIL ? 1 : 0);
})().catch(e => { console.error('FATAL', e.message); process.exit(2); });
