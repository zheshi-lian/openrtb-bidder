// 增长运营闭环三交接点端到端验证（2026-10-24）：
//   断点1 目标进不去：pLTV 价值档接入 auto-bid learn；budget_tuner 开广告主自助（dry_run 预览）
//   断点2 洞察出不来：insights 建议带可执行深链；ROAS 口径保护（有转化无金额不调预算）
//   断点3 留存回不来：exclude_audience 竞价侧生效（转化回填集合）；retarget 成交后入池
// 用完自动清理（临时广告主账号 + 计划 + 账务行）。
const mysql = require('mysql2/promise');
const BASE = 'http://127.0.0.1:8080';
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36';
const IP = '223.104.7.' + (Math.floor(Math.random() * 200) + 20);
const FP = 'loopfp-' + Date.now();          // 稳定设备指纹 →  canonicalId 稳定
const PUB = 'dellai.xyz';
const sleep = ms => new Promise(r => setTimeout(r, ms));
const rows = r => (Array.isArray(r) ? r[0] : r) || [];
let PASS = 0, FAIL = 0;
const ok = (name, cond, extra) => { if (cond) { PASS++; console.log('  PASS ' + name + (extra ? '  ' + extra : '')); } else { FAIL++; console.log('  FAIL ' + name + (extra ? '  ' + extra : '')); } };

(async () => {
  const db = await mysql.createPool({ host: '127.0.0.1', port: 3306, user: 'test', password: 'test@fftime', database: 'zhuque', connectionLimit: 2 });
  const uname = 'loopadv' + Date.now().toString().slice(-6);
  const scope = '闭环验证' + uname;

  // ⓪ 隔离：① 清掉历史残留（上一轮跑飞的账号/计划）；② 全停现有计划，只留本次 A/B 参竞，
  //    避免其它广告主（含残留）赢下竞价把对照搅乱。结束时会按 ID 恢复。
  const [stale] = await db.query("SELECT id FROM adv_campaign WHERE advertiser LIKE '闭环验证loopadv%'");
  for (const s of (stale || [])) {
    await db.query('DELETE FROM conv_log WHERE campaign_id=?', [s.id]).catch(() => {});
    await db.query('DELETE FROM bid_win_log WHERE campaign_id=?', [s.id]).catch(() => {});
    await db.query('DELETE FROM adv_ledger WHERE campaign_id=?', [s.id]).catch(() => {});
    await db.query('DELETE FROM campaign_creative WHERE campaign_id=?', [s.id]).catch(() => {});
    await db.query('DELETE FROM adv_campaign WHERE id=?', [s.id]).catch(() => {});
  }
  await db.query("DELETE FROM accounts WHERE username LIKE 'loopadv%@test.dev' AND type='advertiser'").catch(() => {});
  await db.query("DELETE FROM adv_balance WHERE advertiser LIKE '闭环验证loopadv%'").catch(() => {});
  if ((stale || []).length) console.log('  （已清理历史残留计划 ' + (stale || []).map(s => s.id).join(',') + '）');
  const [pausedRows] = await db.query('SELECT id FROM adv_campaign WHERE status=1');
  const pausedIds = (pausedRows || []).map(r => r.id);
  if (pausedIds.length) await db.query('UPDATE adv_campaign SET status=0 WHERE status=1');
  const restore = async () => { if (pausedIds.length) await db.query('UPDATE adv_campaign SET status=1 WHERE id IN (' + pausedIds.join(',') + ')').catch(() => {}); };
  console.log('  （隔离：暂停 ' + pausedIds.length + ' 条现有计划，只留本次 A/B 参竞）');

  // ① 临时广告主注册（幂等接口直接回 token）
  const reg = await (await fetch(BASE + '/api/signup/advertiser', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username: uname + '@test.dev', password: 'test123456', advertiser: scope, display: scope }),
  })).json();
  const token = reg.token;
  ok('① 临时广告主注册', !!token, 'scope=' + scope);
  const H = { 'Content-Type': 'application/json', 'Authorization': 'Bearer ' + token };

  // ② 建两条计划：A=排除已转化（exclude_audience='converted'），B=不排除（对照组）
  async function mkCamp(name, exclusion) {
    const r = await (await fetch(BASE + '/api/campaign', {
      method: 'POST', headers: H,
      body: JSON.stringify({
        name, advertiser: scope, budget_cny: 100, country: '', app_category: 'all',
        target_cpm_cny: 10, goal: 'CPM', bid_value: 10,
        // 夹具必须 ≥30 字符且带可点 CTA：空 adm 预检（2026-10-24）会对 creative_html≤30 的
        // 计划判“无可渲染素材”直接 no-bid——此前 17 字符的假夹具让 ③④⑥⑨ 全线级联挂掉。
        creative_html: '<div class="ap-ad"><a href="https://dellai.xyz/loop-a" target="_blank">闭环验证广告A · 增长闭环回归夹具 · 点击进入落地页</a></div>',
        landing_url: 'https://dellai.xyz/', exclusion, retarget: 0, lookalike: 0,
      }),
    })).json();
    return r.id || (r.campaign && r.campaign.id) || 0;
  }
  const cidA = await mkCamp('闭环A-排除已转化', { exclude_installed: 0, exclude_converted: 1 });
  const cidB = await mkCamp('闭环B-对照组', { exclude_installed: 0, exclude_converted: 0 });
  // C：CPA 目标计划（pLTV 价值档测试用；先暂停，轮到它时再单独开）
  // 注意：服务端按 bid_strategy 归一化 bid_value（goal 只是展示口径）——必须显式传 bid_strategy:'CPA'
  const cidC = await (await fetch(BASE + '/api/campaign', {
    method: 'POST', headers: H,
    body: JSON.stringify({
      name: '闭环C-CPA目标', advertiser: scope, budget_cny: 100, country: '', app_category: 'all',
          goal: 'CPA', bid_strategy: 'CPA', bid_value: 12,
          creative_html: '<div class="ap-ad"><a href="https://dellai.xyz/loop-c" target="_blank">闭环验证广告C · CPA 目标计划夹具 · 点击进入落地页</a></div>',
      landing_url: 'https://dellai.xyz/', exclusion: { exclude_installed: 0, exclude_converted: 0 }, retarget: 0, lookalike: 0,
    }),
  })).json();
  const cidCn = cidC.id || (cidC.campaign && cidC.campaign.id) || 0;
  ok('② 建三条计划（A 排除已转化 / B 对照 / C CPA 目标）', cidA > 0 && cidB > 0 && cidCn > 0, 'A=' + cidA + ' B=' + cidB + ' C=' + cidCn);
  const [[cCk]] = await db.query('SELECT target_cpa_micros, target_cpm_micros, goal_type FROM adv_campaign WHERE id=?', [cidCn]);
  ok('②b C 计划 CPA 目标已归一（target_cpa_micros>0）', cCk && Number(cCk.target_cpa_micros) > 0, JSON.stringify(cCk));
  // 三粒度放行：平台已 production → 账号授权 + 计划过审 + 非沙箱 + 充值
  await db.query("UPDATE accounts SET producing_mode=1 WHERE username=? AND type='advertiser'", [uname + '@test.dev']).catch(() => {});
  await db.query("UPDATE adv_campaign SET review_status='approved', is_test=0, status=1 WHERE id IN (?,?)", [cidA, cidB]).catch(() => {});
  await db.query("UPDATE adv_campaign SET review_status='approved', is_test=0, status=0 WHERE id=?", [cidCn]).catch(() => {});
  await db.query("INSERT INTO adv_balance (advertiser,balance_micros) VALUES (?,100000000) ON DUPLICATE KEY UPDATE balance_micros=100000000", [scope]).catch(() => {});
  console.log('  （等快照预热 6s…）'); await sleep(6000);

  // ③ 竞价 #1（稳定设备）→ 应成交（A 或 B 胜出），拿到 impid 与胜出 cid
  // 注：重启后 campaign_store 快照按 worker 各自预热（3s TTL 首刷异步），
  // 前几秒可能候选池为空 —— 重试到成交为止，并把 no-bid 原因打出来（排障用）。
  async function sspBid(tag) {
    const br = {
      id: 'loop-' + tag + '-' + Date.now(), at: 2, tmax: 3000,
      site: { domain: PUB, page: 'https://dellai.xyz/loop.html', name: '闭环验证', keywords: '' },
      device: { ua: UA, ip: IP, os: 'Windows', w: 1920, h: 1080, devicetype: 2, language: 'zh-CN', geo: { country: 'CN' }, ext: { fp: FP } },
      imp: [{ id: 'loopimp-' + tag + '-' + Date.now(), bidfloor: 0.5, secure: 1, ext: { ad_type: 'banner', publisher: PUB, cat: 'all' } }],
    };
    const r = await (await fetch(BASE + '/ssp/bid', {
      method: 'POST', headers: { 'Content-Type': 'application/json', 'x-test-write': '1', 'X-Forwarded-For': IP }, body: JSON.stringify(br),
    })).json();
    const bid = r.seatbid && r.seatbid[0] && r.seatbid[0].bid && r.seatbid[0].bid[0];
    return { r, bid, cid: bid ? Number(bid.cid || (bid.ext && bid.ext.cid) || 0) : 0, impid: bid ? bid.impid : '' };
  }
  async function sspBidUntilFill(tag, tries) {
    for (let i = 0; i < (tries || 6); i++) {
      const b = await sspBid(tag);
      if (b.bid) return b;
      console.log('    （第 ' + (i + 1) + ' 次 no-bid，原因=' + JSON.stringify((b.r.ext && b.r.ext.no_bid_reasons) || {}) + '，2.5s 后重试）');
      await sleep(2500);
    }
    return await sspBid(tag);
  }
  const b1 = await sspBidUntilFill('b1');
  ok('③ 竞价#1 成交（A/B 任一胜出）', !!b1.bid, 'cid=' + b1.cid + ' price=' + (b1.bid ? b1.bid.price : '-'));
  const winCid = b1.cid || cidA;

  // ④ 用 #1 的 impid 回传转化 → 回填"已转化/已安装"集合（该设备 canonicalId）
  const conv = await (await fetch(BASE + '/api/track/conversion', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ cid: winCid, publisher: PUB, impid: b1.impid, amount: 5 }),
  })).json();
  ok('④ 转化回传受理', conv && conv.ok === true, JSON.stringify(conv).slice(0, 120));
  await sleep(500);

  // ⑤ 竞价 #2（同一设备）→ A 应被 exclude_audience_skip；B 仍可成交（对照组证明不是余额/快照问题）
  const b2 = await sspBidUntilFill('b2');
  if (b2.bid) {
    ok('⑤ 竞价#2 仍成交但胜出必须是对照组 B', b2.cid === cidB, 'cid=' + b2.cid + '（A=' + cidA + ' 被排除则只能 B 赢）');
  } else {
    const nbr = (b2.r.ext && b2.r.ext.no_bid_reasons) || {};
    ok('⑤ 竞价#2 no-bid 且原因含 exclude_audience_skip', nbr.exclude_audience_skip >= 1, JSON.stringify(nbr));
  }
  // 直接验证 DB：A 的 exclude_audience 列在快照里可读（campaign_store 已取列）
  const [[crow]] = await db.query('SELECT id, exclude_audience FROM adv_campaign WHERE id=?', [cidA]);
  ok('⑤b A 计划 exclude_audience 已落库', crow && crow.exclude_audience === 'converted', JSON.stringify(crow));

  // ⑥ 再营销池：成交 + 点击后应有设备入池（成交后入池是本轮修的时机）。
  // 跨 worker：入池发生在处理竞价那个 worker，flush 15s 落库，故等一个落库周期再查（内存或库任一有值即过）。
  try { await fetch(BASE + '/ssp/click?pub=' + PUB + '&cid=' + winCid + '&imp=' + encodeURIComponent(b1.impid), { headers: { 'X-Forwarded-For': IP } }); } catch (e) {}
  await sleep(17000);
  const pool = await (await fetch(BASE + '/api/advertiser/retarget-pool', { headers: H })).json();
  ok('⑥ 再营销池非空（成交后入池 + 点击入池）', pool && (pool.in_memory > 0 || pool.persisted > 0), JSON.stringify(pool));

  // ⑦ 洞察建议带可执行深链（洞察→执行）
  const ins = await (await fetch(BASE + '/api/advertiser/insights?days=7', { headers: H })).json();
  const withLink = ((ins.suggestions) || []).filter(s => s.link && s.link_text);
  ok('⑦ 洞察建议带深链', withLink.length > 0, JSON.stringify((withLink[0] || {}).link || null) + ' | insufficient=' + !!ins.insufficient);

  // ⑧ 广告主自助预算调优（dry_run 预览；消耗 <¥5 应被护栏跳过并说明原因）
  const tune = await (await fetch(BASE + '/api/advertiser/budget-tune/run', {
    method: 'POST', headers: H, body: JSON.stringify({ dry_run: true }),
  })).json();
  ok('⑧ 广告主预算调优预览（dry_run）', tune && Array.isArray(tune.changes) && Array.isArray(tune.skipped),
    'checked=' + tune.checked + ' changed=' + (tune.changes || []).length + ' skipped=' + (tune.skipped || []).length);
  // 2026-12-04 P0：旧断言 (skip.every(s => true)) 恒真，19 条越域扫描照样全绿。
  // 现在逐条校验 changes/skipped 的 advertiser，并断言 checked 不超过本人计划数。
  const me = await (await fetch(BASE + '/api/advertiser/me', { headers: H })).json();
  const ownCount = ((me && me.campaigns) || []).length;
  const ownOnly = (tune.changes || []).every(c => c.advertiser === scope)
    && (tune.skipped || []).every(s => s.advertiser === scope)
    && Number(tune.checked || 0) <= ownCount;
  ok('⑧b 只调自己的计划（作用域隔离）', ownOnly,
    'advertiser=' + scope + ' checked=' + tune.checked + ' own=' + ownCount);
  const tlog = await (await fetch(BASE + '/api/advertiser/budget-tune/log', { headers: H })).json();
  ok('⑧c 调优审计日志可读', tlog && Array.isArray(tlog.rows), 'rows=' + ((tlog.rows || []).length));

  // ⑨ auto-bid learn：pLTV 价值档信息透出（目标进得去出价侧）
  const learn = await (await fetch(BASE + '/api/auto-bid/learn', {
    method: 'POST', headers: H, body: JSON.stringify({ campaign_id: cidA, days: 7, dry_run: true }),
  })).json();
  ok('⑨ auto-bid learn 返回价值档口径', learn && learn.value_tier && (learn.value_tier.source === 'ltv' || learn.value_tier.source === 'rule-approx'),
    'source=' + (learn.value_tier && learn.value_tier.source));
  const cfg = await (await fetch(BASE + '/api/auto-bid/config?campaign_id=' + cidA, { headers: H })).json();
  ok('⑨b auto-bid config 透出 value_tier_active', cfg && 'value_tier_active' in cfg, JSON.stringify(cfg.value_tier_active));

  // ⑨c pLTV 档真生效（CPA 计划）：暂停 A/B → 只开 C → 竞价成交 → 带金额转化 → learn C。
  //     有金额回传 → source='ltv'（IAP 口径）；先验 → 'ltv_prior'。两者都 not_for_billing。
  await db.query('UPDATE adv_campaign SET status=0 WHERE id IN (?,?)', [cidA, cidB]).catch(() => {});
  await db.query('UPDATE adv_campaign SET status=1 WHERE id=?', [cidCn]).catch(() => {});
  console.log('  （等快照预热 6s…）'); await sleep(6000);
  const bC = await sspBidUntilFill('c1');
  ok('⑨c-1 CPA 计划 C 成交', !!bC.bid && bC.cid === cidCn, 'cid=' + bC.cid);
  if (bC.bid) {
    await (await fetch(BASE + '/api/track/conversion', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ cid: cidCn, publisher: PUB, impid: bC.impid, amount: 5 }),
    })).json();
    const learnC = await (await fetch(BASE + '/api/auto-bid/learn', {
      method: 'POST', headers: H, body: JSON.stringify({ campaign_id: cidCn, days: 7, dry_run: true }),
    })).json();
    const vt = learnC.value_tier || {};
    ok('⑨c-2 pLTV 价值档生效（ltv / ltv_prior）', vt.source === 'ltv' || vt.source === 'ltv_prior',
      'source=' + vt.source + ' tier=' + vt.tier + ' ltv=' + vt.ltv_cny + ' ratio=' + vt.ratio + ' confidence=' + vt.confidence);
    const cfgC = await (await fetch(BASE + '/api/auto-bid/config?campaign_id=' + cidCn, { headers: H })).json();
    // learn 是 dry_run：不写 DB，但档位缓存已热 → value_tier_active 应即时可见（热路径下一秒就能用）
    ok('⑨c-3 热路径价值档缓存生效（tierSync 可读）', cfgC && cfgC.value_tier_active && (cfgC.value_tier_active.source === 'ltv' || cfgC.value_tier_active.source === 'ltv_prior'),
      JSON.stringify(cfgC.value_tier_active));
  }

  // ⑩ 清理：先恢复隔离前暂停的计划，再删临时账号 / 计划 / 余额 / 账本 / 本次胜出与转化行
  await restore();
  await db.query('DELETE FROM conv_log WHERE campaign_id IN (?,?,?)', [cidA, cidB, cidCn]).catch(() => {});
  await db.query('DELETE FROM bid_win_log WHERE campaign_id IN (?,?,?)', [cidA, cidB, cidCn]).catch(() => {});
  await db.query('DELETE FROM adv_ledger WHERE campaign_id IN (?,?,?)', [cidA, cidB, cidCn]).catch(() => {});
  await db.query('DELETE FROM adv_balance WHERE advertiser=?', [scope]).catch(() => {});
  await db.query('DELETE FROM adv_campaign WHERE id IN (?,?,?)', [cidA, cidB, cidCn]).catch(() => {});
  await db.query('DELETE FROM campaign_creative WHERE campaign_id IN (?,?,?)', [cidA, cidB, cidCn]).catch(() => {});
  await db.query("DELETE FROM accounts WHERE username=? AND type='advertiser'", [uname + '@test.dev']).catch(() => {});
  console.log('  （已清理临时账号 ' + uname + '@test.dev 与计划 A/B）');

  console.log('\n════════ 结果: ' + PASS + ' PASS / ' + FAIL + ' FAIL ════════');
  await db.end();
  process.exit(FAIL ? 1 : 0);
})().catch(e => { console.error('ERR', e.message); process.exit(1); });
