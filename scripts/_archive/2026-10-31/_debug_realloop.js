// 排查 real_loop 竞价失败：复现请求 + 查库近况
const fs = require('fs'); const path = require('path');
process.env.NODE_ENV = process.env.NODE_ENV || 'development';
const mysql = require('mysql2/promise');
const BASE = 'http://127.0.0.1:8080';
const A_PUB = 'dellai.xyz';
async function call(p, method, body, token) {
  const h = { 'Content-Type': 'application/json' };
  if (token) h.Authorization = 'Bearer ' + token;
  const r = await fetch(BASE + p, { method: method || 'GET', headers: h, body: body ? JSON.stringify(body) : undefined });
  let j = null; try { j = await r.json(); } catch (e) { j = { _text: (await r.text().catch(() => '')).slice(0, 300) }; }
  return { status: r.status, json: j };
}
(async () => {
  const pool = await mysql.createPool({ host: '127.0.0.1', port: 3306, user: 'test', password: 'test@fftime', database: 'zhuque', connectionLimit: 4 });
  const security = require(path.join('D:\\训练数据\\AI广告\\openrtb-bidder', 'security'));
  const adminToken = security.issueToken({ username: 'admin', type: 'admin', scope: '*' });

  const stamp = String(Date.now()).slice(-6);
  const br = {
    id: 'dbg_' + stamp,
    site: { domain: A_PUB, page: 'https://' + A_PUB + '/', keywords: 'AI工具,效率' },
    imp: [{ id: 'vimp_' + stamp, bidfloor: 2, ext: { cat: 'productivity', ad_type: 'ai_result', ai_signals: { session_turn_count: 9, task_completion_depth: 0.86, content_generation_engagement: 0.72, retry_count: 1, tool_invocation_count: 3, generated_units_bucket: 3, edit_ratio: 0.4, modality: 'text' } } }],
    device: { ua: 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1', ip: '223.104.3.11', os: 'iOS', w: 390, h: 844, geo: { country: 'CN' } },
  };
  const r1 = await call('/ssp/bid', 'POST', br);
  console.log('竞价响应 HTTP', r1.status, JSON.stringify(r1.json).slice(0, 900));

  // 近 40 分钟 win / bid 日志
  const [[w40]] = await pool.query("SELECT COUNT(*) c FROM bid_win_log WHERE id > (SELECT COALESCE(MAX(id),0)-3000 FROM bid_win_log WHERE 1=1)").catch(() => [[{ c: -1 }]]);
  console.log('最近 3000 行 win log 数:', JSON.stringify(w40));
  const [rows] = await pool.query("SELECT id,imp_id,campaign_id,advertiser,price_micros,billable,is_test,created_at FROM bid_win_log ORDER BY id DESC LIMIT 8").catch((e) => { console.log('win query err', e.message); return [[]]; });
  rows.forEach(x => console.log('WIN', x.id, x.imp_id, 'camp=' + x.campaign_id, x.advertiser, (Number(x.price_micros) / 1e6).toFixed(4) + '元', 'billable=' + x.billable, 'is_test=' + x.is_test, x.created_at));
  const [bids] = await pool.query("SELECT id,req_id,campaign_id,advertiser,price_micros,created_at FROM bid_bid_log ORDER BY id DESC LIMIT 8").catch((e) => { console.log('bid query err', e.message); return [[]]; });
  bids.forEach(x => console.log('BID', x.id, x.req_id, 'camp=' + x.campaign_id, x.advertiser, (Number(x.price_micros) / 1e6).toFixed(4) + '元', x.created_at));

  // 在投计划抽样
  const [camps] = await pool.query("SELECT id,name,advertiser,review_status,delivery_status,is_test,budget_micros,app_category,target_cpm_micros FROM adv_campaign WHERE review_status='approved' AND delivery_status=1 ORDER BY id DESC LIMIT 10").catch((e) => { console.log('camp query err', e.message); return [[]]; });
  console.log('在投(approved+delivery) 计划数(样本10):', camps.length);
  camps.forEach(c => console.log('CAMP', c.id, c.name, c.advertiser, 'cat=' + c.app_category, 'test=' + c.is_test, 'cpm=' + (Number(c.target_cpm_micros) / 1e6)));

  // 用日常 demo 域名再打一次（换 publisher 域名试试）
  const r2 = await call('/ssp/bid', 'POST', { ...br, id: 'dbg2_' + stamp, site: { domain: 'demo.dellai.xyz', page: 'https://demo.dellai.xyz/', keywords: 'AI工具' } });
  console.log('换域名竞价 HTTP', r2.status, JSON.stringify(r2.json).slice(0, 400));
  await pool.end().catch(() => {});
})().catch(e => { console.error('ERR', e.message); process.exit(1); });
