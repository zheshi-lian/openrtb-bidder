// 模拟「广告主真实投放 + 媒体真实变现」闭环验证（PMF 可行性走查）
// 跑法：node _sim_pmf.js   （N=成交请求数，默认 20）
//
// 链路：媒体入驻 → 广告主开户 → 邮箱验证 → 登录 → 账号生产授权 → 充值(申请→运营批准)
//      → 建计划 → 运营审核 → 建应用/广告单元
//      → ① /openrtb2/bid 公开报价端点（只报价，不计费）
//      → ② /ssp/bid 媒体服务端成交端点（SDK 真实路径：竞价 + 内部直调扣费 + 计提媒体分成）
//      → 打点（曝光/点击/转化）→ 双端报表 → 对账
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const BASE = process.env.BASE || 'http://127.0.0.1:8080';

const SEC = JSON.parse(fs.readFileSync(path.join(__dirname, '.rtb_secret'), 'utf8'));
const ADMIN_TOKEN = SEC.ADMIN_TOKEN, RW = SEC.RW_SECRET;
const adminH = { 'Content-Type': 'application/json', Authorization: 'Bearer ' + ADMIN_TOKEN };
const jsonH = { 'Content-Type': 'application/json' };

let PASS = 0, FAIL = 0;
const results = [];
function log(ok, name, extra) {
  console.log((ok ? '  ✅ PASS ' : '  ❌ FAIL ') + name);
  if (extra !== undefined && extra !== null) console.log('        ' + JSON.stringify(extra).slice(0, 320));
  ok ? PASS++ : FAIL++;
  results.push({ ok, name });
}
function step(t) { console.log('\n===== ' + t + ' ====='); }
const sleep = ms => new Promise(r => setTimeout(r, ms));
async function api(p, opt) {
  const r = await fetch(BASE + p, opt);
  let j = null; try { j = await r.json(); } catch (e) { }
  return { status: r.status, body: j };
}
function notifySig(b) {
  const f = ['cid', 'crid', 'impid', 'reqid', 'price', 'win', 'test'];
  return crypto.createHmac('sha256', RW).update(f.map(k => String(b[k] == null ? '' : b[k])).join('|')).digest('hex');
}

const TS = Date.now();
const PWD = 'Sim@123456';
const ADV_EMAIL = `sim_adv_${TS}@sim.test`;
const PUB_EMAIL = `sim_pub_${TS}@sim.test`;
const PUB_DOMAIN = `sim-pub-${TS}.cn`;
const ADV_NAME = `SimBrand${TS}`;
const UA = 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1';
// 模拟真实设备 IP 池（反作弊会拦 127.0.0.1 / 缺 OS / 缺屏幕尺寸 的流量 —— 这是生产正确行为）
const IPS = [];
for (let i = 1; i <= 60; i++) IPS.push(`223.104.${3 + (i % 40)}.${(i * 7) % 250 + 2}`);

(async () => {
  step('① 媒体（开发者）入驻');
  const pubRes = await api('/api/publisher', { method: 'POST', headers: jsonH, body: JSON.stringify({ domain: PUB_DOMAIN, email: PUB_EMAIL, password: PWD, name: '模拟媒体', site_url: 'https://' + PUB_DOMAIN, contact: PUB_EMAIL }) });
  const API_KEY = pubRes.body && (pubRes.body.api_key || (pubRes.body.publisher && pubRes.body.publisher.api_key));
  log(!!API_KEY, '媒体入驻成功（api_key 已发放）', { domain: PUB_DOMAIN, err: pubRes.body && pubRes.body.error });

  step('② 广告主开户');
  const advRes = await api('/api/signup/advertiser', { method: 'POST', headers: jsonH, body: JSON.stringify({ username: ADV_EMAIL, password: PWD, advertiser: ADV_NAME, display: ADV_NAME, goal: '效果转化' }) });
  const ADV_SCOPE = advRes.body && advRes.body.scope;
  log(!!ADV_SCOPE, '广告主开户成功', { scope: ADV_SCOPE, err: advRes.body && advRes.body.error });

  step('③ 邮箱验证（后端通道）');
  const advCode = advRes.body && advRes.body.email_verification && advRes.body.email_verification.code;
  let verified = false;
  if (advCode) {
    const v = await api('/api/signup/verify-email', { method: 'POST', headers: jsonH, body: JSON.stringify({ username: ADV_EMAIL, code: String(advCode), type: 'advertiser' }) });
    verified = !!(v.body && v.body.ok);
  }
  log(verified, '广告主邮箱验证通过');

  step('④ 登录拿令牌');
  const advLogin = await api('/api/account/login', { method: 'POST', headers: jsonH, body: JSON.stringify({ username: ADV_EMAIL, password: PWD }) });
  const pubLogin = await api('/api/account/login', { method: 'POST', headers: jsonH, body: JSON.stringify({ username: PUB_EMAIL, password: PWD }) });
  const ADV_T = advLogin.body && advLogin.body.token, PUB_T = pubLogin.body && pubLogin.body.token;
  const advH = { 'Content-Type': 'application/json', Authorization: 'Bearer ' + ADV_T };
  const pubH = { 'Content-Type': 'application/json', Authorization: 'Bearer ' + PUB_T };
  log(!!ADV_T && !!PUB_T, '广告主 / 媒体 均登录成功', { adv_email_verified: advLogin.body && advLogin.body.email_verified });

  step('④-b 将平台切到生产模式（验证“真实扣费闭环”必须走真实链路；模拟结束会切回测试）');
  // 三粒度判定：platform_mode=production 且账号 producing_mode=1 且计划 is_test=0 → 真实扣费。
  // 仅切平台模式不够，账号授权在下一步；全程真实扣费便于验证 P0 账务修复（胜出行先落库再扣费）。
  const sw = await api('/api/platform/mode', { method: 'POST', headers: adminH, body: JSON.stringify({ mode: 'production', password: 'admin123' }) });
  log(!!(sw.body && sw.body.mode === 'production'), '平台已切到生产模式', sw.body);

  step('⑤ 账号级生产授权（三粒度：平台 / 账号 / 计划）');
  const pmode = await api('/api/platform/mode', { headers: adminH });
  console.log('  平台运行模式：' + JSON.stringify(pmode.body));
  const accs = await api('/api/accounts', { headers: adminH });
  const advAcc = (accs.body || []).find(a => a.type === 'advertiser' && a.scope === ADV_SCOPE);
  let prodOk = false;
  if (advAcc) {
    const p = await api('/api/account/producing/' + advAcc.id, { method: 'POST', headers: adminH, body: JSON.stringify({ producing: 1, note: 'PMF 模拟投放授权' }) });
    prodOk = !!(p.body && p.body.producing_mode);
    log(prodOk, '广告主账号已授权真实扣费', p.body);
  } else log(false, '未找到广告主账号');

  step('⑥ 充值（申请 → 运营核验批准入账）');
  const reqRes = await api('/api/advertiser/recharge-request', { method: 'POST', headers: advH, body: JSON.stringify({ amount_cny: 200, note: 'SIM 模拟银行流水 SIM-' + TS }) });
  log(!!(reqRes.body && reqRes.body.ok), '广告主提交充值申请 ¥200', reqRes.body);
  let bal0 = 0;
  if (reqRes.body && reqRes.body.id) {
    const h = await api('/api/admin/recharge-requests/' + reqRes.body.id + '/handle', { method: 'POST', headers: adminH, body: JSON.stringify({ action: 'approved' }) });
    log(!!(h.body && h.body.ok), '运营批准并入账', h.body);
    const b = await api('/api/advertiser/balance', { headers: advH });
    bal0 = b.body && b.body.balance_cny || 0;
    log(bal0 >= 199, '账户余额到账 ¥' + bal0);
  }

  step('⑦ 建广告计划（高 / 中 / 低出价，用于验证排序与二价）');
  const PLANS = [{ n: 'SIM-A 高出价', cpm: 12 }, { n: 'SIM-B 中出价', cpm: 8 }, { n: 'SIM-C 低出价', cpm: 5 }];
  const cids = [];
  for (const p of PLANS) {
    const r = await api('/api/campaign', {
      method: 'POST', headers: advH,
      body: JSON.stringify({
        name: p.n, advertiser: ADV_SCOPE, budget_cny: 100, daily_cap_cny: 60,
        country: 'CN', geo_country: 'CN', app_category: 'game', goal_type: 'CPM',
        target_cpm_cny: p.cpm, bid_strategy: 'TARGET_CPM', bid_value: p.cpm,
        creative_html: '<div style="padding:20px;background:#123;color:#fff">' + p.n + ' · 模拟素材</div>',
        landing_url: 'https://example.com/landing?p=' + encodeURIComponent(p.n),
        app_id: 'com.sim.pmf', conversion_event: 'install', attribution_partner: 'appsflyer',
        sandbox: 0, is_test: 0,
      })
    });
    if (r.body && r.body.id) cids.push(r.body.id);
    log(!!(r.body && r.body.id), '创建计划 ' + p.n + '（目标 CPM ¥' + p.cpm + '）', { id: r.body && r.body.id, err: r.body && r.body.error });
  }

  step('⑧ 运营审核（pending → approved）');
  for (const id of cids) {
    const ap = await api('/api/campaign/' + id + '/approve', { method: 'PUT', headers: adminH, body: JSON.stringify({}) });
    log(!!(ap.body && ap.body.ok !== false), '计划 #' + id + ' 审核通过', ap.body);
  }

  step('⑨ 媒体建应用 + 广告单元（库存）');
  const appRes = await api('/api/apps', { method: 'POST', headers: pubH, body: JSON.stringify({ platform: 'android', bundle: 'com.sim.pmf', name: '模拟App' }) });
  const APP_ID = appRes.body && (appRes.body.id || appRes.body.app_id);
  log(!!APP_ID, '应用创建成功', { app_id: APP_ID, err: appRes.body && appRes.body.error });
  const au = await api('/api/ad-units', { method: 'POST', headers: pubH, body: JSON.stringify({ app_id: APP_ID, name: '模拟Banner位', format: 'banner', size: '320x50', floor_cny: 0.5 }) });
  const AU_ID = au.body && (au.body.ad_unit_id || au.body.id);
  log(!!AU_ID, '广告单元创建成功（已绑定应用）', { ad_unit_id: AU_ID, err: au.body && au.body.error });

  await sleep(4000);   // 等计划快照刷新（campaign_store 3s 刷新窗口）

  // ── A. 公开报价端点：只报价，不计费 ──
  step('⑩-A 公开报价端点 /openrtb2/bid（验证排序 / 二价 / 模型字段）');
  const QN = 12;
  const q = { noBid: 0, secOk: 0, extOk: 0, byCid: {}, samples: [], seatsMax: 0 };
  for (let i = 0; i < QN; i++) {
    const reqId = 'q-' + TS + '-' + i;
    const body = {
      id: reqId, at: 2, tmax: 3000,
      site: { domain: PUB_DOMAIN, page: 'https://' + PUB_DOMAIN + '/game', keywords: 'game', cat: ['IAB1'] },
      device: { ua: UA, geo: { country: 'CN' }, devicetype: 1, ext: { fp: 'qfp-' + TS + '-' + i } },
      imp: [{ id: 'qimp-' + TS + '-' + i, bidfloor: 0.5, banner: { w: 320, h: 50 }, ext: { ad_type: 'banner', cat: 'game', publisher: PUB_DOMAIN, ad_unit_id: AU_ID || '' } }],
    };
    const r = await api('/openrtb2/bid', { method: 'POST', headers: jsonH, body: JSON.stringify(body) });
    const bid = r.body && r.body.seatbid && r.body.seatbid[0] && r.body.seatbid[0].bid && r.body.seatbid[0].bid[0];
    if (!bid) { q.noBid++; continue; }
    const wf = (r.body.ext && r.body.ext.waterfall) || {};
    const cid = Number(bid.cid), price = Number(bid.price);
    q.byCid[cid] = (q.byCid[cid] || 0) + 1;
    q.seatsMax = Math.max(q.seatsMax, Number(wf.participant_count) || 0);
    const top = Math.max(...(wf.seats || []).map(s => Number(s.bid_micros) || 0), 0);
    if (top && price <= top) q.secOk++;
    if (bid.ext && (bid.ext.pcvr != null || bid.ext.pctr != null || bid.ext.intent_score != null)) q.extOk++;
    if (q.samples.length < 2) q.samples.push({ cid, price_cny: +(price / 1e6).toFixed(3), second_cny: +((wf.second_price_micros || 0) / 1e6).toFixed(3), seats: wf.participant_count, pcvr: bid.ext && bid.ext.pcvr, pctr: bid.ext && bid.ext.pctr, intent: bid.ext && bid.ext.intent_score });
    await sleep(80);
  }
  log(q.noBid <= QN * 0.3, '报价 ' + QN + ' 次，无出价 ' + q.noBid + ' 次', q.byCid);
  log(q.secOk > 0, '二价清算：成交价 ≤ 最高出价（' + q.secOk + ' 次校验通过）', q.samples[0]);
  log(q.extOk > 0, '响应带模型字段 pCTR/pCVR/意图分（' + q.extOk + '/' + (QN - q.noBid) + '）', q.samples[0]);
  log(q.seatsMax >= 1, '本次参拍方数量 ' + q.seatsMax + ' 家（含外部模拟需求方）');

  // ── B. 真实成交端点：/ssp/bid（SDK 路径，内部完成扣费 + 计提分成）──
  step('⑩-B 成交端点 /ssp/bid（媒体 SDK 真实路径：竞价 + 扣费 + 分成）');
  const N = Number(process.env.N || process.env.M || 20);
  const d = { filled: 0, blocked: 0, byCid: {}, impIds: [] };
  for (let i = 0; i < N; i++) {
    const ip = IPS[i % IPS.length];
    const devId = 'simdev-' + TS + '-' + i;
    const impId = 'simp-' + TS + '-' + i, reqId = 'simreq-' + TS + '-' + i;
    const body = {
      id: reqId, at: 2, tmax: 3000,
      site: { domain: PUB_DOMAIN, page: 'https://' + PUB_DOMAIN + '/game/' + i, ref: 'https://' + PUB_DOMAIN + '/', keywords: 'game', name: '模拟媒体' },
      device: { ua: UA, ip, geo: { country: 'CN' }, devicetype: 1, make: 'Apple', model: 'iPhone15,3', os: 'ios', osv: '17.0', w: 390, h: 844, ifa: devId, ext: { fp: devId } },
      imp: [{ id: impId, bidfloor: 0.5, banner: { w: 320, h: 50 }, ext: { ad_type: 'banner', cat: 'game', publisher: PUB_DOMAIN, ad_unit_id: AU_ID || '' } }],
      app: { bundle: 'com.sim.pmf', name: '模拟App' },
    };
    const r = await api('/ssp/bid', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Forwarded-For': ip }, body: JSON.stringify(body) });
    const bid = r.body && r.body.seatbid && r.body.seatbid[0] && r.body.seatbid[0].bid && r.body.seatbid[0].bid[0];
    if (!bid) {
      d.blocked++;
      if (d.blocked <= 2) console.log('        无填充原因：' + JSON.stringify(r.body && (r.body.ext || r.body.note || r.body)));
      continue;
    }
    d.filled++;
    d.byCid[Number(bid.cid)] = (d.byCid[Number(bid.cid)] || 0) + 1;
    d.impIds.push({ impId, reqId, cid: Number(bid.cid), price: Number(bid.price), crid: Number(bid.crid) || 0 });
    // 打点：曝光 → 点击(1/3) → 转化(1/6)
    await api('/ssp/imp?pub=' + encodeURIComponent(PUB_DOMAIN) + '&cid=' + Number(bid.cid) + '&impid=' + impId, { headers: jsonH });
    if (i % 3 === 0) await api('/ssp/click?pub=' + encodeURIComponent(PUB_DOMAIN) + '&cid=' + Number(bid.cid) + '&impid=' + impId, { headers: jsonH });
    if (i % 6 === 0) await api('/api/track/conversion', { method: 'POST', headers: jsonH, body: JSON.stringify({ cid: Number(bid.cid), impid: impId, publisher: PUB_DOMAIN, amount: 30 }) });
    await sleep(150);
  }
  log(d.filled > 0, '成交 ' + d.filled + '/' + N + ' 次（未填充 ' + d.blocked + '）', d.byCid);

  // 幂等 / 防重复扣费：把已成交的一次再走一次 /notify
  let dupOk = false, orphanOk = false;
  if (d.impIds.length) {
    const s = d.impIds[0];
    const nb = { cid: s.cid, crid: s.crid, impid: s.impId, reqid: s.reqId, price: s.price, win: true, test: 0 };
    nb.sig = notifySig(nb);
    const nt = await api('/notify', { method: 'POST', headers: jsonH, body: JSON.stringify(nb) });
    dupOk = !!(nt.body && (nt.body.dup === true || Number(nt.body.charged) === 0));
    log(dupOk, '重复通知不重复扣费（幂等）', nt.body);
    // 伪造：从未竞价过的 impid
    const fb = { cid: s.cid, crid: s.crid, impid: 'fake-' + TS, reqid: 'fake-req-' + TS, price: s.price, win: true, test: 0 };
    fb.sig = notifySig(fb);
    const nf = await api('/notify', { method: 'POST', headers: jsonH, body: JSON.stringify(fb) });
    orphanOk = !!(nf.body && (nf.body.orphan_blocked === true || nf.body.counted === false || nf.status === 401));
    log(orphanOk, '伪造成交被拦截（无胜出行 → 不产生孤儿账本）', nf.body);
  }

  // ── C. 新品类定向：隔离存量计划，验证新广告主能拿量 + 同品类内高价胜出 ──
  step('⑩-C 新品类定向（puzzle）：验证冷启动拿量 + 同品类内排序');
  const PUZZLE = [{ n: 'SIM-D puzzle高价', cpm: 10 }, { n: 'SIM-E puzzle低价', cpm: 6 }];
  const pids = [];
  for (const p of PUZZLE) {
    const r = await api('/api/campaign', {
      method: 'POST', headers: advH,
      body: JSON.stringify({
        name: p.n, advertiser: ADV_SCOPE, budget_cny: 60, daily_cap_cny: 40,
        country: 'CN', geo_country: 'CN', app_category: 'puzzle', goal_type: 'CPM',
        target_cpm_cny: p.cpm, bid_strategy: 'TARGET_CPM', bid_value: p.cpm,
        creative_html: '<div style="padding:20px;background:#312;color:#fff">' + p.n + '</div>',
        landing_url: 'https://example.com/puzzle', app_id: 'com.sim.pmf.puzzle',
        conversion_event: 'install', sandbox: 0, is_test: 0,
      })
    });
    if (r.body && r.body.id) { pids.push(r.body.id); await api('/api/campaign/' + r.body.id + '/approve', { method: 'PUT', headers: adminH, body: JSON.stringify({}) }); }
    log(!!(r.body && r.body.id), '创建并审核 ' + p.n + '（¥' + p.cpm + '）', { id: r.body && r.body.id });
  }
  await sleep(4000);
  const pz = { filled: 0, byCid: {} };
  for (let i = 0; i < 10; i++) {
    const ip = IPS[(i + 7) % IPS.length];
    const devId = 'pzdev-' + TS + '-' + i;
    const body = {
      id: 'pzreq-' + TS + '-' + i, at: 2, tmax: 3000,
      site: { domain: PUB_DOMAIN, page: 'https://' + PUB_DOMAIN + '/puzzle', ref: 'https://' + PUB_DOMAIN + '/', keywords: 'puzzle', name: '模拟媒体' },
      device: { ua: UA, ip, geo: { country: 'CN' }, devicetype: 1, make: 'Apple', model: 'iPhone15,3', os: 'ios', osv: '17.0', w: 390, h: 844, ifa: devId, ext: { fp: devId } },
      imp: [{ id: 'pzimp-' + TS + '-' + i, bidfloor: 0.5, banner: { w: 320, h: 50 }, ext: { ad_type: 'banner', cat: 'puzzle', publisher: PUB_DOMAIN, ad_unit_id: AU_ID || '' } }],
      app: { bundle: 'com.sim.pmf.puzzle', name: '模拟App' },
    };
    const r = await api('/ssp/bid', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Forwarded-For': ip }, body: JSON.stringify(body) });
    const bid = r.body && r.body.seatbid && r.body.seatbid[0] && r.body.seatbid[0].bid && r.body.seatbid[0].bid[0];
    if (!bid) { if (i === 0) console.log('        无填充：' + JSON.stringify(r.body && (r.body.ext || r.body.note))); continue; }
    pz.filled++;
    pz.byCid[Number(bid.cid)] = (pz.byCid[Number(bid.cid)] || 0) + 1;
    await api('/ssp/imp?pub=' + encodeURIComponent(PUB_DOMAIN) + '&cid=' + Number(bid.cid) + '&impid=pzimp-' + TS + '-' + i, { headers: jsonH });
    if (i % 3 === 0) await api('/api/track/conversion', { method: 'POST', headers: jsonH, body: JSON.stringify({ cid: Number(bid.cid), impid: 'pzimp-' + TS + '-' + i, publisher: PUB_DOMAIN, amount: 25 }) });
    await sleep(150);
  }
  log(pz.filled > 0, 'puzzle 品类成交 ' + pz.filled + '/10 次（新广告主能拿到量）', pz.byCid);

  step('⑪ 双端报表与对账');
  await sleep(2000);
  const me = await api('/api/advertiser/me', { headers: advH });
  const perf = await api('/api/advertiser/performance?dims=campaign&days=1', { headers: advH });
  const pubRep = await api('/api/publisher/report?api_key=' + encodeURIComponent(API_KEY), { headers: jsonH });
  const bal1 = await api('/api/advertiser/balance', { headers: advH });
  const recon = await api('/api/reports/reconciliation', { headers: adminH });
  const ov = await api('/api/console/overview', { headers: adminH });
  const st = me.body && me.body.stats;
  log(!!(st && st.impressions > 0), '广告主：曝光 ' + (st && st.impressions) + ' · 花费 ¥' + (st && Number(st.spent_cny).toFixed(2)) + ' · 点击 ' + (st && st.clicks) + ' · 转化 ' + (st && st.conversions), st && { roas: st.roas });
  log(!!(bal1.body && bal1.body.balance_cny < bal0), '账户余额 ¥' + bal0 + ' → ¥' + (bal1.body && bal1.body.balance_cny));
  log(!!(perf.body && perf.body.items && perf.body.items.length), '分计划报表有数据（' + (perf.body && perf.body.items.length) + ' 行）', perf.body && perf.body.total);
  log(!!(pubRep.body && !pubRep.body.error), '媒体侧收益报表', pubRep.body && { impressions: pubRep.body.impressions, revenue_cny: pubRep.body.revenue_cny || pubRep.body.payout_cny || pubRep.body.gross_cny, clicks: pubRep.body.clicks });
  const rc = (recon.body && recon.body.total) || {};
  log(Math.abs(Number(rc.diff_micros || 0)) < 2e7, '对账差异 ¥' + (Number(rc.diff_micros || 0) / 1e6).toFixed(2) + '（阈值 ¥20）', rc);
  log(!!(ov.body && ov.body.platform), '运营看板可读', ov.body && ov.body.platform && { imps: ov.body.platform.impressions });

  step('⑫ 模型能力：eCPM\' 排序分布');
  const dist = cids.map((id, i) => ({ cid: id, name: PLANS[i].n, target_cpm: PLANS[i].cpm, wins: d.byCid[id] || 0 }));
  const pdist = pids.map((id, i) => ({ cid: id, name: PUZZLE[i].n, target_cpm: PUZZLE[i].cpm, wins: pz.byCid[id] || 0 }));
  console.log('  game 品类（与存量计划同场）：' + JSON.stringify(dist));
  console.log('  puzzle 品类（仅本广告主）：' + JSON.stringify(pdist));
  const pWin = pdist.slice().sort((a, b) => b.wins - a.wins)[0];
  log(!!(pWin && pWin.wins > 0), 'puzzle 场景胜出方：' + (pWin ? pWin.name + '（¥' + pWin.target_cpm + '，' + pWin.wins + ' 次）' : '无'));
  const hi = pdist.find(x => x.target_cpm === Math.max(...pdist.map(y => y.target_cpm)));
  const lo = pdist.find(x => x.target_cpm === Math.min(...pdist.map(y => y.target_cpm)));
  log(!!(hi && lo && hi.wins >= lo.wins), '同品类内高价计划胜出不少于低价（' + (hi ? hi.wins : 0) + ' vs ' + (lo ? lo.wins : 0) + '）');

  step('⑬ 品类隔离反向验证（无匹配计划不应错配）');
  let wrongCat = 0;
  for (let i = 0; i < 3; i++) {
    const ip = IPS[(i + 21) % IPS.length];
    const body = {
      id: 'finreq-' + TS + '-' + i, at: 2, tmax: 3000,
      site: { domain: PUB_DOMAIN, page: 'https://' + PUB_DOMAIN + '/finance', keywords: 'finance', name: '模拟媒体' },
      device: { ua: UA, ip, geo: { country: 'CN' }, devicetype: 1, make: 'Apple', model: 'iPhone15,3', os: 'ios', osv: '17.0', w: 390, h: 844, ifa: 'findev-' + TS + '-' + i, ext: { fp: 'findev-' + TS + '-' + i } },
      imp: [{ id: 'finimp-' + TS + '-' + i, bidfloor: 0.5, banner: { w: 320, h: 50 }, ext: { ad_type: 'banner', cat: 'finance', publisher: PUB_DOMAIN } }],
    };
    const r = await api('/ssp/bid', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Forwarded-For': ip }, body: JSON.stringify(body) });
    const bid = r.body && r.body.seatbid && r.body.seatbid[0] && r.body.seatbid[0].bid && r.body.seatbid[0].bid[0];
    if (bid && pids.concat(cids).indexOf(Number(bid.cid)) >= 0) wrongCat++;
  }
  log(wrongCat === 0, 'finance 品类请求未错配到 game/puzzle 计划（' + wrongCat + ' 次错配）');

  console.log('\n========== 汇总：' + PASS + ' PASS / ' + FAIL + ' FAIL ==========');
  console.log('广告主：' + ADV_EMAIL + '（scope=' + ADV_SCOPE + '，余额 ¥' + (bal1.body && bal1.body.balance_cny) + '）');
  console.log('媒体：' + PUB_DOMAIN + '（api_key=' + String(API_KEY).slice(0, 10) + '…）');
  console.log('计划：' + cids.join(', '));
  fs.writeFileSync(path.join(__dirname, '_sim_pmf_result.json'), JSON.stringify({
    ts: TS, pass: PASS, fail: FAIL,
    advertiser: { email: ADV_EMAIL, scope: ADV_SCOPE, balance_before: bal0, balance_after: bal1.body && bal1.body.balance_cny },
    publisher: { domain: PUB_DOMAIN, api_key: String(API_KEY).slice(0, 12) + '…' },
    campaigns: dist, puzzleCids: pids, quote: q, deal: { n: N, filled: d.filled, blocked: d.blocked, byCid: d.byCid },
    advertiserStats: st, publisherReport: pubRep.body, reconciliation: rc, results,
  }, null, 2));
  console.log('明细已写入 _sim_pmf_result.json');
  // 模拟结束：把平台切回测试模式（避免影响线上 dellai.xyz 默认行为）
  const reSw = await api('/api/platform/mode', { method: 'POST', headers: adminH, body: JSON.stringify({ mode: 'test', password: 'admin123' }) });
  console.log('[cleanup] 平台模式已恢复：' + JSON.stringify(reSw.body));

  process.exit(FAIL > 0 ? 1 : 0);
})().catch(e => { console.error('FATAL', e); process.exit(2); });
