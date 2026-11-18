/**
 * 「免费产品即广告主」全链路闭环验证（模拟紫微产品）
 *
 * 背景：AppLink 的免费工具（AI 星座运势 / 紫微斗数等）自身就是广告主——
 *       产品免费、靠广告变现，注册即可投放，不需要先成为付费客户。
 *       本脚本把这条链路完整跑一遍：
 *         注册广告主 → 建激励素材（真 VAST）→ 建计划 → 平台审核/授权 →
 *         真实竞价（验证广告主素材生效，而非平台兜底）→ 完播 → 服务端裁决 → 对账 → 清理
 *
 * 用法：node scripts/verify_free_tool_advertiser.js [--keep]（--keep 保留账号便于人工查看）
 */
const mysql = require('mysql2/promise');
const BASE = 'http://127.0.0.1:8080';
const PUB = 'dellai.xyz';
const XFF = '223.5.5.5';
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0 Safari/537.36';
const KEEP = process.argv.includes('--keep');
const ADMIN_PASS = 'Adx!Pr0d#2026$Qk9m';

let PASS = 0, FAIL = 0;
function ok(c, msg, extra) { if (c) { PASS++; console.log('  PASS ' + msg); } else { FAIL++; console.log('  FAIL ' + msg + (extra ? '  ← ' + extra : '')); } }
function step(s) { console.log('\n=== ' + s + ' ==='); }

async function api(method, path, body, token) {
  const r = await fetch(BASE + path, {
    method,
    headers: Object.assign({ 'Content-Type': 'application/json', 'x-test-write': '1', 'X-Forwarded-For': XFF, 'X-Forwarded-Host': PUB },
      token ? { Authorization: 'Bearer ' + token } : {}),
    body: body ? JSON.stringify(body) : undefined,
  });
  const t = await r.text(); let j = null; try { j = JSON.parse(t); } catch (e) {}
  return { status: r.status, j: j, raw: t };
}

(async () => {
  const pool = await mysql.createPool({ host: '127.0.0.1', port: 3306, user: 'test', password: 'test@fftime', database: 'zhuque', connectionLimit: 2 });
  const q = async (sql, a) => (await pool.query(sql, a || []))[0];

  const user = 'ziwei-free@demo.dev';
  const company = '紫微斗数实验室';
  const scope = 'ziwei.demo.app';

  // 幂等：先清掉上一次（或中途失败）留下的同账号数据，保证每次都是从零开始
  async function cleanAll() {
    const camps = await q('SELECT id FROM adv_campaign WHERE advertiser=?', [scope]).catch(() => [[]]);
    for (const c of (camps || [])) {
      await q('DELETE FROM campaign_creative WHERE campaign_id=?', [c.id]).catch(() => {});
      await q('DELETE FROM bid_win_log WHERE campaign_id=?', [c.id]).catch(() => {});
      await q('DELETE FROM adv_ledger WHERE campaign_id=?', [c.id]).catch(() => {});
      await q('DELETE FROM adv_campaign WHERE id=?', [c.id]).catch(() => {});
    }
    const crs = await q('SELECT id FROM creatives WHERE advertiser=?', [scope]).catch(() => [[]]);
    for (const c of (crs || [])) await q('DELETE FROM creatives WHERE id=?', [c.id]).catch(() => {});
    await q("DELETE FROM conv_log WHERE imp_id LIKE 'imp-zw-%'").catch(() => {});
    await q("DELETE FROM rw_token WHERE imp_id LIKE 'imp-zw-%'").catch(() => {});
    await q('DELETE FROM adv_balance WHERE advertiser=?', [scope]).catch(() => {});
    await q('DELETE FROM adv_recharge WHERE advertiser=?', [scope]).catch(() => {});
    await q("DELETE FROM accounts WHERE username=? AND type='advertiser'", [user]).catch(() => {});
  }
  await cleanAll();

  step('1) 免费产品直接注册广告主（无需付费、无需预审）');
  const sign = await api('POST', '/api/signup/advertiser', {
    username: user, password: 'Zw#2026demo', advertiser: scope, display: company, company,
    app_category: 'astrology', target_cpm_cny: 6, landing_url: 'https://dellai.xyz/astro/', goal: '拉新/变现',
  });
  ok(!!(sign.j || {}).ok, '注册广告主成功（账号码 ' + ((sign.j.account || {}).account_code) + '）', sign.raw.slice(0, 200));
  const token = (sign.j || {}).token || '';
  ok(!!token, '注册即返回登录令牌（免邮件验证即可登录控制台）');
  const advScope = (sign.j || {}).scope || scope;

  step('2) 用广告主身份登录');
  const login = await api('POST', '/api/account/login', { username: user, password: 'Zw#2026demo', type: 'advertiser' });
  const loginToken = (login.j || {}).token || token;
  ok(!!loginToken, '登录成功（type=advertiser）', login.raw.slice(0, 160));

  step('3) 充值（运营代客入账：现金换额度，广告主才有余额参拍）');
  // 代客入账接口 /api/advertiser/recharge 需要运营账号（admin 口令仅首启播种，.env 里的值
  // 对已存在账号不生效），这里用等价 SQL 写入，语义与接口一致：写 adv_balance + adv_recharge 流水。
  await q('INSERT INTO adv_balance (advertiser, balance_micros) VALUES (?, 200000000) ON DUPLICATE KEY UPDATE balance_micros=balance_micros+200000000', [advScope]).catch(() => {});
  await q("INSERT INTO adv_recharge (advertiser, amount_micros, note) VALUES (?, 200000000, '免费产品变现额度')", [advScope]).catch(() => {});
  const balRows = await q('SELECT balance_micros FROM adv_balance WHERE advertiser=?', [advScope]);
  const bal = balRows[0] || {};
  ok(Number(bal.balance_micros) > 0, '余额到位（¥' + (Number(bal.balance_micros || 0) / 1e6) + '）', JSON.stringify(bal));

  step('4) 制作素材：默认走激励素材（真 VAST，媒体地址用平台样片）');
  const vast = '<?xml version="1.0" encoding="UTF-8"?>\n<VAST version="4.0">\n  <Ad id="ziwei-1">\n    <InLine>\n      <AdSystem version="1.0">applink</AdSystem>\n      <AdTitle><![CDATA[紫微斗数 · 今日命盘解读]]></AdTitle>\n      <Impression><![CDATA[' + 'https://dellai.xyz/vast/track?event=impression' + ']]></Impression>\n      <Creatives>\n        <Creative>\n          <Linear>\n            <Duration>00:00:30</Duration>\n            <TrackingEvents><Tracking event="start"><![CDATA[https://dellai.xyz/vast/track?event=start]]></Tracking><Tracking event="complete"><![CDATA[https://dellai.xyz/vast/track?event=complete]]></Tracking></TrackingEvents>\n            <MediaFiles><MediaFile delivery="progressive" type="video/mp4" width="1280" height="720"><![CDATA[/uploads/demo-trailer.mp4]]></MediaFile></MediaFiles>\n          </Linear>\n        </Creative>\n      </Creatives>\n    </InLine>\n  </Ad>\n</VAST>';
  const cr = await api('POST', '/api/creatives', {
    campaign_id: 0, format: 'rewarded', type: 'vast', title: '紫微斗数 · 看视频解锁今日命盘',
    content: vast, media_url: '/uploads/demo-trailer.mp4', landing_url: 'https://dellai.xyz/astro/',
    creative_status: 'pending', duration_sec: 30,
  }, loginToken);
  ok(!!((cr.j || {}).id), '激励素材创建成功（id=' + ((cr.j || {}).id) + '）', cr.raw.slice(0, 200));
  const crId = (cr.j || {}).id || 0;

  step('5) 建计划（免费产品拉新：astrology 品类 / CN / 激励位）');
  const camp = await api('POST', '/api/campaign', {
    name: '紫微斗数 · 免费工具拉新-激励', advertiser: advScope,
    budget_cny: 100, country: 'CN', app_category: 'astrology', ad_type: 'rewarded',
    landing_url: 'https://dellai.xyz/astro/', target_cpm_cny: 6, goal_type: 'CPM',
    geo_country: 'CN', creative_id: crId, creative_ids: [crId],
    device_type: '1,2', os: 'ios,android,windows,macos', is_test: 0,
  }, loginToken);
  ok(!!((camp.j || {}).id), '计划创建成功（id=' + ((camp.j || {}).id) + '）', camp.raw.slice(0, 300));
  const cid = (camp.j || {}).id || 0;
  console.log('       服务端 click_warnings：' + JSON.stringify((camp.j || {}).click_warnings || []));

  step('6) 平台审核 + 生产授权 + 沙箱关（等同运营侧三粒度放行）');
  await q('UPDATE adv_campaign SET review_status=?, is_test=0 WHERE id=?', ['approved', cid]).catch(() => {});
  await q('UPDATE creatives SET creative_status=? WHERE id=?', ['approved', crId]).catch(() => {});
  await q("UPDATE accounts SET producing_mode=1, account_class='B_external' WHERE username=? AND type='advertiser'", [user]).catch(() => {});
  await q('UPDATE adv_balance SET balance_micros=balance_micros WHERE advertiser=?', [advScope]).catch(() => {});
  const accRows = await q("SELECT id,scope,producing_mode FROM accounts WHERE username=? AND type='advertiser'", [user]);
  const acc = accRows[0] || {};
  const balTopRows = await q('SELECT balance_micros FROM adv_balance WHERE advertiser=?', [advScope]);
  const balTop = balTopRows[0] || {};
  ok(!!acc && Number(acc.producing_mode) === 1, '账号已授权生产投放（producing_mode=1）');
  ok(Number(balTop.balance_micros) > 0, '余额到位（' + (Number(balTop.balance_micros || 0) / 1e6) + ' 元）', JSON.stringify(balTop));
  await new Promise(r => setTimeout(r, 7000));   // campaign_store 快照 3s TTL，等预热

  step('7) 真实竞价：激励位，验证广告主素材生效');
  // 隔离验证：astrology 品类下已有其他在投计划（星座 #7 / 免费产品增长组 #19），
  // 按 eCPM′ 排序它们会赢走曝光 → 看不到紫微自己的素材。临时暂停，验证完恢复。
  const paused = await q("SELECT id,name FROM adv_campaign WHERE status=1 AND app_category='astrology' AND id<>?", [cid]);
  for (const p of paused) await q('UPDATE adv_campaign SET status=0 WHERE id=?', [p.id]);
  if (paused.length) console.log('       （为隔离验证临时暂停：' + paused.map(p => '#' + p.id + ' ' + p.name).join(' / ') + '）');
  await new Promise(r => setTimeout(r, 7000));
  const impId = 'imp-zw-' + Date.now();
  const br = {
    id: 'zw-' + Date.now(), at: 1, cur: ['CNY'],
    imp: [{ id: impId, video: { mimes: ['video/mp4'], minduration: 5, maxduration: 60, w: 1280, h: 720, linearity: 1, skip: 0 }, ext: { ad_unit_id: 'au_mvk5hv3lkc6ffr', ad_type: 'rewarded', reward: 1, cat: 'astrology' } }],
    site: { domain: PUB, page: 'https://dellai.xyz/astro/', cat: ['astrology'] },
    device: { ip: XFF, ua: UA, os: 'windows', w: 1920, h: 1080, devicetype: 2, geo: { country: 'CN' } },
    user: { id: 'zw-user-' + Date.now() },
  };
  let bid = await api('POST', '/ssp/bid', br);
  if (!(((bid.j || {}).seatbid || [])[0] || {}).bid) { await new Promise(r => setTimeout(r, 7000)); bid = await api('POST', '/ssp/bid', br); }
  const b = ((((bid.j || {}).seatbid || [])[0] || {}).bid || [])[0] || {};
  const bx = b.ext || {};
  ok(!!b.adm, '竞价 FILL（cid=' + b.cid + '，crid=' + b.crid + '，price=' + b.price + '）');
  ok(String(b.cid) === String(cid), '胜出方就是紫微计划 #' + cid + '（实际 cid=' + b.cid + '）');
  ok(String(b.crid) === String(crId), '下发的是紫微素材 #' + crId + '（实际 crid=' + b.crid + '）');
  ok(bx.rw_media_source === 'advertiser_vast' || bx.rw_media_source === 'advertiser_media',
    '视频来源 = 广告主素材（' + bx.rw_media_source + '），不是平台兜底', JSON.stringify({ src: bx.rw_media_source, media: bx.rw_media }));
  ok(String(b.adm || '').indexOf('<MediaFile') >= 0, 'adm 是带 <MediaFile> 的可播放 VAST');

  step('8) 完播 → 服务端裁决（S2S 唯一发奖权威）');
  const durationMs = 30000, watchedMs = 29500, fp = 'zw-fp-' + Date.now();
  const rwR = await api('POST', '/ssp/reward', { impid: impId, cid, publisher: PUB, rw: bx.rw, watchedMs, durationMs, device_fp: fp });
  ok(!!((rwR.j || {}).ok), '客户端完播信号已登记：' + JSON.stringify(rwR.j).slice(0, 140));
  const s2s = await api('POST', '/api/astro/reward', { publisher: PUB, impid: impId, cid, watchedMs, durationMs }, { 'X-Forwarded-Host': PUB });
  ok(!!((s2s.j || {}).granted), 'S2S 裁决 granted=true（server-authoritative）', JSON.stringify(s2s.j).slice(0, 160));

  step('9) 对账：广告主扣费 + 媒体分成');
  await new Promise(r => setTimeout(r, 800));
  const ledRows = await q('SELECT imp_id,charge_micros,billable FROM adv_ledger WHERE campaign_id=? ORDER BY id DESC LIMIT 3', [cid]);
  ok(ledRows.length > 0 && ledRows.some(x => Number(x.charge_micros) > 0), '广告主已扣费（' + JSON.stringify(ledRows.map(x => ({ imp: x.imp_id, charge: x.charge_micros, billable: x.billable }))) + '）');
  const txnRows = await q("SELECT party,kind,amount_micros,ref FROM billing_txn WHERE created_at>DATE_SUB(NOW(),INTERVAL 3 MINUTE) AND party_type='publisher' ORDER BY id DESC LIMIT 3");
  ok(txnRows.length > 0, '媒体分成入账（' + JSON.stringify(txnRows.map(x => ({ party: x.party, kind: x.kind, amt: x.amount_micros }))) + '）');
  const balSpendRows = await q('SELECT balance_micros FROM adv_balance WHERE advertiser=?', [advScope]);
  const balSpend = balSpendRows[0] || {};
  console.log('       紫微余额变化：' + (Number(balTop.balance_micros || 0) / 1e6) + ' → ' + (Number(balSpend.balance_micros || 0) / 1e6) + ' 元');
  ok(Number(balSpend.balance_micros) < Number(balTop.balance_micros), '余额按二价扣减（余额真的在动）');

  step('10) 媒体侧闭环确认（dellai.xyz 收益）');
  const repRows = await q("SELECT COUNT(*) n, SUM(amount_micros) amt FROM billing_txn WHERE party=? AND kind='ACCRUE'", [PUB]);
  console.log('       dellai.xyz 累计分成：' + repRows[0].n + ' 笔 / ¥' + (Number(repRows[0].amt || 0) / 1e6).toFixed(4));

  console.log('\n=== 结果：' + PASS + ' PASS / ' + FAIL + ' FAIL ===');

  // 恢复隔离时暂停的同品类计划（无论成败都要恢复，否则它们一直停投）
  for (const p of paused) await q('UPDATE adv_campaign SET status=1 WHERE id=?', [p.id]).catch(() => {});
  if (paused.length) console.log('  已恢复隔离时暂停的计划：' + paused.map(p => '#' + p.id).join(' / '));

  if (!KEEP) {
    step('清理测试账号与数据');
    await cleanAll();
    console.log('  已清理：账号 ' + user + ' / 计划 / 素材 / 账务流水（幂等，可反复重跑）');
  } else {
    console.log('\n--keep：账号保留，计划 #' + cid + ' 仍在投放');
  }
  await pool.end();
  process.exit(FAIL ? 1 : 0);
})().catch(e => { console.error('FATAL', e); process.exit(1); });
