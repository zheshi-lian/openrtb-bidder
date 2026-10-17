'use strict';
/* 验证激励广告 → 积分 → 换额度 → 用额度的完整闭环（含新增 /api/reward/spend）。
 * 步骤：竞价(rewarded, VAST) → /api/reward/demo-complete(S2S 裁决) → /api/reward/grant(发积分)
 *      → /api/reward/exchange(换额度) → /api/reward/spend(消耗额度)
 * 断言：积分先增后减；额度先增后减；spend 超出余额必须 403。
 */
const http = require('http');
const mysql = require('mysql2/promise');

const APP = { domain: 'aiwriter.demo.app', key: 'pub_ff6788e83edc248a1583773508d6402c',
  unit: 'au_mvc4nglxkd9zpk', cost: 5 };
const CPC = 100;

function req(method, path, body, key) {
  return new Promise((resolve) => {
    const data = body ? JSON.stringify(body) : null;
    const h = { 'Content-Type': 'application/json' };
    if (key) h['X-Api-Key'] = key;
    if (data) h['Content-Length'] = Buffer.byteLength(data);
    const r = http.request({ host: '127.0.0.1', port: 8080, path, method, headers: h }, (res) => {
      let buf = '';
      res.on('data', (c) => { buf += c; });
      res.on('end', () => {
        let out = {};
        try { out = JSON.parse(buf || '{}'); } catch (e) { out = { raw: buf.slice(0, 200) }; }
        resolve({ status: res.statusCode, body: out });
      });
    });
    r.on('error', (e) => resolve({ status: 0, body: { error: e.message } }));
    if (data) r.write(data);
    r.end();
  });
}
const sleep = (ms) => new Promise(r => setTimeout(r, ms));
const SUBJ = 'sh_spendcheck_' + Date.now();

(async () => {
  let pass = 0, fail = 0;
  const ok = (c, msg, extra) => { c ? pass++ : fail++; console.log((c ? 'PASS  ' : 'FAIL  ') + msg + (extra ? '  ' + extra : '')); };

  // 0) 归零：清空该测试主体的积分，保证可重复
  const p = await mysql.createPool({ host: '127.0.0.1', port: 3306, user: 'test', password: 'test@fftime', database: 'zhuque', connectionLimit: 2 });
  await p.query('DELETE FROM credit_ledger WHERE subject_hash=?', [SUBJ]).catch(() => {});
  await p.query('DELETE FROM app_credits WHERE subject_hash=?', [SUBJ]).catch(() => {});

  // 1) 竞价：激励位
  const impId = 'sp_' + Date.now();
  const br = { id: 'spr_' + Date.now(),
    site: { domain: APP.domain, page: 'https://' + APP.domain + '/' },
    imp: [{ id: impId, bidfloor: 2, ext: { cat: 'productivity', ad_type: 'rewarded', ad_unit_id: APP.unit,
      ai_signals: { session_turn_count: 9, task_completion_depth: 0.9, content_generation_engagement: 0.8,
        session_duration_sec: 540, retry_count: 1, tool_invocation_count: 3, generated_units_bucket: 4, edit_ratio: 0.3, modality: 'text' } } }],
    device: { ua: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)', os: 'desktop', w: 1440, h: 900, geo: { country: 'CN' } } };
  const bj = await req('POST', '/ssp/bid', br);
  const bid = ((bj.body.seatbid || [])[0] || {}).bid;
  const b = bid && bid[0];
  ok(!!b, '激励位竞价有应答', b ? 'cpm=¥' + (b.price / 1e6).toFixed(2) : JSON.stringify(bj.body).slice(0, 120));
  if (!b) { await p.end(); process.exit(1); }

  // 2) 完播 → 服务端裁决（两步：客户端信号 + 媒体服务端签名）
  const rw = (b.ext && b.ext.rw) || null;
  ok(!!rw, '响应带激励令牌 ext.rw');
  const done = await req('POST', '/api/reward/demo-complete', {
    publisher: APP.domain, imp_id: impId, cid: (b.ext && b.ext.cid) || 0, rw: rw,
    watched_ms: 30000, duration_ms: 30000, device_fp: 'fp_' + SUBJ,
  }, APP.key);
  ok(!!done.body.ok, '完播裁决通过', JSON.stringify(done.body).slice(0, 160));

  // 3) 发积分
  const g = await req('POST', '/api/reward/grant', { publisher: APP.domain, subject_hash: SUBJ, imp_id: impId }, APP.key);
  ok(!g.body.error && g.body.granted_credits > 0, '积分到账', JSON.stringify(g.body).slice(0, 160));

  const bal1 = await req('GET', '/api/reward/balance?publisher=' + encodeURIComponent(APP.domain) + '&subject_hash=' + SUBJ, null, APP.key);
  const c1 = Number(bal1.body.balance_credits || 0);
  ok(c1 > 0, '积分余额 > 0', 'c=' + c1);
  ok(typeof bal1.body.quota_available_cny === 'number', '余额接口返回可用额度 quota_available_cny', 'q=' + bal1.body.quota_available_cny);

  // 4) 换额度
  const ex = await req('POST', '/api/reward/exchange', { publisher: APP.domain, subject_hash: SUBJ, credits: c1 }, APP.key);
  ok(!!ex.body.ok, '积分兑换成额度', JSON.stringify(ex.body).slice(0, 160));
  const bal2 = await req('GET', '/api/reward/balance?publisher=' + encodeURIComponent(APP.domain) + '&subject_hash=' + SUBJ, null, APP.key);
  const q2 = Number(bal2.body.quota_available_cny || 0);
  ok(q2 > 0, '可用额度 > 0', 'q=¥' + q2.toFixed(4));

  // 5) 用额度（一次 AI 生成）
  const need = APP.cost / CPC;
  const sp = await req('POST', '/api/reward/spend', { publisher: APP.domain, subject_hash: SUBJ, quota_cny: need }, APP.key);
  ok(!!sp.body.ok, '消耗额度成功', JSON.stringify(sp.body).slice(0, 160));
  const bal3 = await req('GET', '/api/reward/balance?publisher=' + encodeURIComponent(APP.domain) + '&subject_hash=' + SUBJ, null, APP.key);
  const q3 = Number(bal3.body.quota_available_cny || 0);
  ok(Math.abs(q3 - (q2 - need)) < 1e-6, '额度按消耗量递减', q2.toFixed(4) + ' → ' + q3.toFixed(4));

  // 6) 超额消耗必须被拒（账不能透支）
  const over = await req('POST', '/api/reward/spend', { publisher: APP.domain, subject_hash: SUBJ, quota_cny: 999999 }, APP.key);
  ok(over.status === 403 && over.body.error === 'INSUFFICIENT_CREDITS', '超额消耗被拒（403）', 'status=' + over.status);

  // 7) 同一曝光重复发放必须幂等
  const g2 = await req('POST', '/api/reward/grant', { publisher: APP.domain, subject_hash: SUBJ, imp_id: impId }, APP.key);
  ok(g2.body.duplicate === true && g2.body.granted_credits === 0, '同一曝光不重复发积分', JSON.stringify(g2.body).slice(0, 120));

  await p.query('DELETE FROM credit_ledger WHERE subject_hash=?', [SUBJ]).catch(() => {});
  await p.query('DELETE FROM app_credits WHERE subject_hash=?', [SUBJ]).catch(() => {});
  await p.end();
  console.log('\n激励闭环（含额度消耗）：' + pass + ' PASS / ' + fail + ' FAIL');
  process.exit(fail ? 1 : 0);
})();
