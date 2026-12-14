'use strict';
/* 激励广告 → 积分 → 换额度：端到端真实跑通（不用浏览器） */
const BASE = 'http://127.0.0.1:8080';
// ⚠ APP/AU/KEY 不再写死：此前写死的 aiwriter.demo.app 与其广告位已不在库里
// （数据集换过之后，硬编码主体会让脚本"看起来像平台坏了"，实际是查无此主体）。
// 现在开局从库里挑一个【真实存在】的：有 api_key 的媒体 + 它的一个激励类广告位。
let APP = '', KEY = '', AU = '', FMT = 'ai_task';
const SUBJ = 'e2e_reward_user_1';
let PASS = 0, FAIL = 0;
const ok = (n, c, e) => { if (c) { PASS++; console.log('  PASS  ' + n + (e ? '  | ' + e : '')); } else { FAIL++; console.log('  FAIL  ' + n + (e ? '  | ' + e : '')); } };
const j = async (r) => { try { return await r.json(); } catch (e) { return {}; } };

(async () => {
  // 选真实主体：媒体（要有 api_key）× 它的激励类广告位（rewarded / ai_task / ai_reward）
  {
    const mysql = require('mysql2/promise');
    const pool = await mysql.createPool({ host: '127.0.0.1', port: 3306, user: 'test', password: 'test@fftime', database: 'zhuque', connectionLimit: 2 });
    // 排序依据：真实成交量高的媒体优先 —— 有 api_key 但没有成交历史的媒体
    // （例如只有演示广告位、没有需求方）会让脚本在第一步就"无胜出"，看着像平台坏了。
    const [pubs] = await pool.query(
      `SELECT p.domain, p.api_key, COALESCE(w.n,0) wins FROM publishers p
       LEFT JOIN (SELECT publisher, COUNT(*) n FROM bid_win_log GROUP BY publisher) w
         ON w.publisher = p.domain
       WHERE COALESCE(p.api_key,'')<>'' ORDER BY wins DESC`);
    for (const p of (pubs || [])) {
      // 优先 ai_task：它是当前带 ext.rw 激励令牌、走 /s2s/reward 结算的形态；
      // 传统 rewarded（VAST 视频）在当前库存里没有视频需求方，会 nbr=2 无成交。
      const [us] = await pool.query(
        "SELECT ad_unit_id, format FROM ad_units WHERE publisher=? AND format IN ('ai_task','ai_reward','rewarded') AND COALESCE(status,1)=1 " +
        "ORDER BY FIELD(format,'ai_task','ai_reward','rewarded') LIMIT 1", [p.domain]);
      if (us && us.length) { APP = p.domain; KEY = p.api_key; AU = us[0].ad_unit_id; FMT = us[0].format; break; }
    }
    await pool.end();
  }
  if (!APP || !AU || !KEY) { console.error('未找到可用的媒体/激励广告位，无法执行'); process.exit(2); }
  console.log('  主体：' + APP + ' / 广告位 ' + AU + ' / key ' + String(KEY).slice(0, 12) + '…');

  console.log('=== ① 竞价（激励位）===');
  const br = {
    id: 'e2erw_' + Date.now(),
    site: { domain: APP, page: 'https://' + APP + '/', keywords: 'AI写作,效率' },
    imp: [{ id: 'e2erwimp_' + Date.now(), bidfloor: 2, banner: { w: 300, h: 250 }, ext: { cat: 'productivity', ad_type: FMT, ad_unit_id: AU, ai_signals: { session_turn_count: 9, task_completion_depth: 0.88, content_generation_engagement: 0.75, session_duration_sec: 540, retry_count: 0, tool_invocation_count: 2, generated_units_bucket: 2, edit_ratio: 0.2, modality: 'text' } } }],
    device: { ua: 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148', ip: '223.104.8.7', os: 'iOS', w: 390, h: 844, geo: { country: 'CN' } },
  };
  // 激励位探针的竞价是脚本造的成交：带 x-test-write，落 is_test=1
  const r1 = await fetch(BASE + '/ssp/bid', { method: 'POST', headers: { 'Content-Type': 'application/json', 'x-test-write': '1' }, body: JSON.stringify(br) });
  const d1 = await j(r1);
  const sb = (d1.seatbid || [])[0];
  const b = sb && sb.bid && sb.bid[0];
  ok('激励位有胜出', !!b, 'seat=' + (sb && sb.seat) + ' adv=' + (b && b.ext && b.ext.advertiser) + ' price_micros=' + (b && b.price));
  if (!b) { console.log('\n' + PASS + ' PASS / ' + FAIL + ' FAIL'); process.exit(1); }
  const impid = b.impid, cid = (b.ext && b.ext.cid) || b.cid || 0;
  const rw = (b.ext && b.ext.rw) || null;
  ok('响应带激励令牌 ext.rw', !!rw && !!rw.token, rw ? 'token=' + String(rw.token).slice(0, 16) + '…' : 'missing');
  // 形态决定素材：传统 rewarded 回 VAST 视频；AI 原生位的 ai_task / ai_reward 回平台模板 HTML
  // （它们本来就不是视频贴片，硬断言 VAST 会把正确行为判成失败）。
  if (FMT === 'rewarded') {
    ok('返回 VAST 视频广告', /<VAST|MediaFile/i.test(String(b.adm || '')), String(b.adm || '').slice(0, 60).replace(/\n/g, ' '));
  } else {
    ok('返回 ' + FMT + ' 原生素材（非空且含广告样式）',
      String(b.adm || '').length > 50 && /al-ad|<div|<a /i.test(String(b.adm || '')),
      '长度=' + String(b.adm || '').length);
  }
  const cpm = Number(b.price) / 1e6;
  console.log('  商业账：CPM ¥' + cpm.toFixed(2) + ' → 单次 ¥' + (cpm / 1000).toFixed(6) + ' → 开发者收入 ¥' + (cpm / 1000 * 0.7).toFixed(6));

  console.log('=== ② 完播结算（平台代签 → 服务端全链路校验）===');
  const r2 = await fetch(BASE + '/api/reward/demo-complete', {
    method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Api-Key': KEY },
    body: JSON.stringify({ publisher: APP, imp_id: impid, cid, rw, watched_ms: 15000, duration_ms: 15000, device_fp: 'fp_e2e_1' }),
  });
  const d2 = await j(r2);
  ok('完播被服务端认可', r2.status === 200 && d2.ok === true, JSON.stringify(d2).slice(0, 160));

  console.log('=== ③ 发积分（双证据）===');
  const r3 = await fetch(BASE + '/api/reward/grant', {
    method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Api-Key': KEY },
    body: JSON.stringify({ publisher: APP, subject_hash: SUBJ, imp_id: impid }),
  });
  const d3 = await j(r3);
  ok('积分到账 10', d3.ok === true && d3.granted_credits === 10, JSON.stringify(d3));

  console.log('=== ④ 重复发放应被幂等拒绝 ===');
  const r4 = await fetch(BASE + '/api/reward/grant', {
    method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Api-Key': KEY },
    body: JSON.stringify({ publisher: APP, subject_hash: SUBJ, imp_id: impid }),
  });
  const d4 = await j(r4);
  ok('同一曝光不重复发', d4.duplicate === true, JSON.stringify(d4));

  console.log('=== ⑤ 伪造 impid 应被拒绝（无完播记录）===');
  const r5 = await fetch(BASE + '/api/reward/grant', {
    method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Api-Key': KEY },
    body: JSON.stringify({ publisher: APP, subject_hash: SUBJ, imp_id: 'fake_imp_no_watch' }),
  });
  const d5 = await j(r5);
  ok('无完播记录不发积分', r5.status === 403, JSON.stringify(d5).slice(0, 120));

  console.log('=== ⑥ 兑换大模型额度 ===');
  // 先看当前余额：够 50 就应兑换成功（扣 50 得 ¥0.5 额度）；再用不可能的大数验证拒绝
  const balNow = await j(await fetch(BASE + '/api/reward/balance?publisher=' + APP + '&subject_hash=' + SUBJ, { headers: { 'X-Api-Key': KEY } }));
  // 全部兑换：平台已取消"满 50 分才可兑换"的门槛（100 积分 = ¥1），
  // 仍按旧的 50 分门槛写就会跳过兑换 → 后续"流水含发放与兑换两类"必然失败。
  const have = Number(balNow.balance_credits || 0);
  if (have > 0) {
    const r6 = await fetch(BASE + '/api/reward/exchange', {
      method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Api-Key': KEY },
      body: JSON.stringify({ publisher: APP, subject_hash: SUBJ, credits: have }),
    });
    const d6 = await j(r6);
    ok('兑换全部 ' + have + ' 积分 → ¥' + (have / 100).toFixed(2) + ' 额度',
      r6.status === 200 && Number(d6.spent_credits) === have, JSON.stringify(d6).slice(0, 160));
  } else {
    console.log('  （余额 0，跳过兑换成功用例）');
  }
  const r6b = await fetch(BASE + '/api/reward/exchange', {
    method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Api-Key': KEY },
    body: JSON.stringify({ publisher: APP, subject_hash: SUBJ, credits: 999999 }),
  });
  const d6b = await j(r6b);
  ok('余额不足时应拒绝', r6b.status === 403 && d6b.error === 'INSUFFICIENT_CREDITS', JSON.stringify(d6b).slice(0, 120));

  console.log('=== ⑦ 余额与流水 ===');
  const r7 = await fetch(BASE + '/api/reward/balance?publisher=' + APP + '&subject_hash=' + SUBJ, { headers: { 'X-Api-Key': KEY } });
  const d7 = await j(r7);
  ok('流水含发放与兑换两类', (d7.ledger || []).some(l => l.kind === 'REWARD_GRANT') && (d7.ledger || []).some(l => l.kind === 'EXCHANGE_LLM'),
    'ledger=' + (d7.ledger || []).length + ' 行，余额=' + d7.balance_credits + ' 积分 / 可换 ¥' + d7.llm_quota_cny);

  console.log('=== ⑧ 广告主侧确认扣费（这条曝光的钱真扣了）===');
  const mysql = require('mysql2/promise');
  const pool = await mysql.createPool({ host: '127.0.0.1', port: 3306, user: 'test', password: 'test@fftime', database: 'zhuque', connectionLimit: 2 });
  const [[lg]] = await pool.query('SELECT charge_micros,billable FROM adv_ledger WHERE imp_id=?', [impid]);
  const [[cv]] = await pool.query("SELECT COUNT(*) n FROM conv_log WHERE imp_id=? AND type='conversion'", [impid]);
  const [[rl]] = await pool.query("SELECT status FROM reward_log WHERE imp_id=? ORDER BY id DESC LIMIT 1", [impid]);
  ok('广告主扣费 > 0', Number(lg && lg.charge_micros) > 0, 'charge=¥' + ((lg && lg.charge_micros) / 1e6).toFixed(6) + ' billable=' + (lg && lg.billable));
  ok('激励完播记为转化（广告主拿到转化）', Number(cv && cv.n) === 1, 'conv_log=' + (cv && cv.n));
  ok('reward_log 状态 S2S_GRANTED', rl && rl.status === 'S2S_GRANTED', String(rl && rl.status));
  await pool.end();
  console.log('\n===== ' + PASS + ' PASS / ' + FAIL + ' FAIL =====');
  process.exit(FAIL ? 1 : 0);
})().catch(e => { console.error('FATAL', e.message); process.exit(2); });
