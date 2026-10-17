'use strict';
// 真实回流生成器：模拟真实广告主 + 开发者，跑真实竞价链路，产出真回流数据
// ──────────────────────────────────────────────────────────────────────────
// 与 e2e_pmf_v2.js 的区别：那一个是"链路走查"（看功能对不对），这一个是为了【攒训练样本】。
//
// 关键点：点击/转化不能随便造。若按"每第 N 次就点一次"这种与特征无关的规律上报，
// 导出的样本里标签与特征不相关 → 训练出来的模型 AUC 只会是 0.5（什么都学不到）。
// 这里让点击/转化按一条【依赖特征】的规律发生（p 由 行业/创意/人群/目标 决定），
// 于是"真实链路 + 可学习的标签"同时成立：导出 → 微调 → 应该能验证模型确实学到了这条规律。
//
// 用法：node accumulate_reallog.js [请求数] [间隔ms]
'use strict';
const fs = require('fs'), path = require('path');
const SEC = JSON.parse(fs.readFileSync(path.join(__dirname, '.rtb_secret'), 'utf8'));
const adminH = { 'Content-Type': 'application/json', Authorization: 'Bearer ' + SEC.ADMIN_TOKEN };
const jsonH = { 'Content-Type': 'application/json' };
const BASE = 'http://127.0.0.1:8080';

const N = Number(process.argv[2] || 1500);
const GAP = Number(process.argv[3] || 60);
const TS = Date.now();
// 批次前缀：v2 数据用独立前缀，导出时按前缀筛选，避免与 v1（旧规律）混在一起
// —— 两套规律的样本混合会让 Bayes 上限失去定义，A/B 对比也就无从谈起。
const PFX = process.env.REALLOG_PREFIX || 'rl2';

// ── 与 verify_rule_learning 同一套"世界规律"（保证标签可学习）──
const INDUSTRIES = ['医疗', 'SaaS', '招聘', '金融', '房产', '制造', '本地生活', '电商', '游戏', '教育'];
const GOALS = ['awareness', 'leads', 'conversion', 'retention'];
const CREATIVES = ['A', 'B', 'C', 'D'];
const W_IND = { 游戏: 1.2, 电商: 0.6, 教育: 0.0, 金融: -0.4, 招聘: -0.2, 医疗: 0.3, SaaS: -0.8, 房产: 0.5, 制造: -1.0, 本地生活: 0.7 };
const V_CRE = { A: -0.9, B: 0.2, C: 0.9, D: -0.2 };
const W_GOAL = { conversion: 0.3, leads: 0.1, awareness: -0.2, retention: -0.1 };
// ── v2：世界规律扩展到【广告位】与【操作系统】─────────────────────────────
// 为什么必须改这里：v1 的标签只由 行业/创意/目标/人群 决定，真值 p 与广告位/系统无关。
// 在这种数据上新增 adunit/os 特征，标签里根本没有它们的信号 → Bayes 上限不会动，
// 多出来的维度只会放大方差、把 AUC 往下拽。要让"扩特征"可被验证，
// 必须让合成世界的真值 p 真的依赖这些新变量（合成标签，不代表真实用户行为）。
const SLOTS = ['au_feed', 'au_banner', 'au_detail', 'au_splash'];
const OS_LIST = ['ios', 'android'];
const W_SLOT = { au_feed: 0.55, au_banner: -0.45, au_detail: 0.15, au_splash: -0.30 };
const W_OS = { ios: 0.40, android: -0.40 };
const sigmoid = (z) => 1 / (1 + Math.exp(-Math.max(-30, Math.min(30, z))));
const pClick = (ind, goal, cre, crowd, slot, os) => sigmoid(-0.35 + (W_IND[ind] || 0) + (V_CRE[cre] || 0)
  + (W_GOAL[goal] || 0) + 0.55 * ((crowd / 4) - 0.5) * 2 + (W_SLOT[slot] || 0) + (W_OS[os] || 0));
const pConv = (ind, goal, cre, slot, os) => sigmoid(-1.1 + 0.7 * (W_IND[ind] || 0) + 0.45 * (V_CRE[cre] || 0)
  + 0.5 * (W_GOAL[goal] || 0) + 0.35 * (W_SLOT[slot] || 0) + 0.25 * (W_OS[os] || 0));

// 与 export_reallog.js 的 crowdOf 完全同构：保证"预测用到的 crowd"="导出记录的 crowd"
function crowdOf(deviceId) {
  const s = String(deviceId || '');
  let h = 0;
  for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) >>> 0;
  return h % 5;
}

let _s = (TS >>> 0) || 1;
function rnd() { _s |= 0; _s = (_s + 0x6D2B79F5) | 0; let t = Math.imul(_s ^ (_s >>> 15), 1 | _s); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }
const pick = (a) => a[Math.floor(rnd() * a.length) % a.length];
const sleep = (ms) => new Promise(r => setTimeout(r, ms));
async function api(p, opt) {
  try { const r = await fetch(BASE + p, opt); return { status: r.status, body: await r.json().catch(() => null) }; }
  catch (e) { return { status: 0, body: { error: e.message } }; }
}
// OS 必须随样本变化：bid_win_log.os 由 UA 解析得出，UA 固定 → os 恒为 iOS → 该特征零信息量
const UA_BY_OS = {
  ios: 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1',
  android: 'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/121.0.0.0 Mobile Safari/537.36',
};

(async () => {
  console.log('真实回流生成：目标 ' + N + ' 次成交');

  // ① 暂停历史遗留 BENCH-*（否则新广告主投不出去）
  const all = await api('/api/campaigns', { headers: adminH });
  const stale = (all.body || []).filter(x => String(x.name || '').startsWith('BENCH-'));
  for (const s of stale) await api('/api/campaign/' + s.id + '/pause', { method: 'POST', headers: adminH, body: JSON.stringify({}) });
  console.log('  已暂停遗留 BENCH-* ' + stale.length + ' 个');

  // ② 开发者入驻 + 广告主开户
  const PUB_DOMAIN = `reallog-pub-${TS}.cn`, PUB_EMAIL = `reallog_pub_${TS}@bench.test`;
  const ADV_EMAIL = `reallog_adv_${TS}@bench.test`, PWD = 'Real@123456';
  const pubRes = await api('/api/publisher', { method: 'POST', headers: jsonH, body: JSON.stringify({
    domain: PUB_DOMAIN, email: PUB_EMAIL, password: PWD, name: 'RealLogMedia', cat: 'game', geo: 'CN' }) });
  const API_KEY = pubRes.body && pubRes.body.api_key;
  const advRes = await api('/api/signup/advertiser', { method: 'POST', headers: jsonH, body: JSON.stringify({
    username: ADV_EMAIL, password: PWD, advertiser: 'RealLogBrand' + TS, display: 'RealLogBrand' }) });
  const ADV_SCOPE = advRes.body && advRes.body.scope;
  const advLogin = await api('/api/account/login', { method: 'POST', headers: jsonH, body: JSON.stringify({ username: ADV_EMAIL, password: PWD, type: 'advertiser' }) });
  const advH = { 'Content-Type': 'application/json', Authorization: 'Bearer ' + (advLogin.body && advLogin.body.token) };
  console.log('  媒体 ' + PUB_DOMAIN + ' / 广告主 ' + ADV_SCOPE);

  // ③ 账号生产授权 + 充值
  const accs = await api('/api/accounts', { headers: adminH });
  const acc = (accs.body || []).find(a => a.type === 'advertiser' && a.scope === ADV_SCOPE);
  if (acc) await api('/api/account/producing/' + acc.id, { method: 'POST', headers: adminH, body: JSON.stringify({ producing: 1, note: 'reallog 采集' }) });
  const rr = await api('/api/advertiser/recharge-request', { method: 'POST', headers: advH, body: JSON.stringify({ amount_cny: 500, note: 'REALLOG-' + TS }) });
  if (rr.body && rr.body.id) await api('/api/admin/recharge-requests/' + rr.body.id + '/handle', { method: 'POST', headers: adminH, body: JSON.stringify({ action: 'approved' }) });

  // ④ 每个行业建一个计划（保证 imp.ext.cat 能匹配到自有计划 → cid>0 才能进导出）
  const cids = [];
  for (const ind of INDUSTRIES) {
    const r = await api('/api/campaign', { method: 'POST', headers: advH, body: JSON.stringify({
      name: 'REALLOG-' + ind, advertiser: ADV_SCOPE, budget_cny: 200, daily_cap_cny: 120,
      country: 'CN', geo_country: 'CN', app_category: ind, goal_type: 'CPM',
      target_cpm_cny: 14, bid_strategy: 'TARGET_CPM', bid_value: 14,
      creative_html: '<div style="padding:16px;background:#163;color:#fff">' + ind + '</div>',
      landing_url: 'https://example.com/' + encodeURIComponent(ind), is_test: 0, sandbox: 0 }) });
    if (r.body && r.body.id) {
      cids.push(r.body.id);
      await api('/api/campaign/' + r.body.id + '/approve', { method: 'PUT', headers: adminH, body: JSON.stringify({}) });
      await api('/api/campaign/' + r.body.id + '/resume', { method: 'POST', headers: advH, body: JSON.stringify({}) });
      await api('/api/campaign/' + r.body.id, { method: 'PUT', headers: advH, body: JSON.stringify({ is_test: 0 }) });
    }
  }
  console.log('  已建计划 ' + cids.length + ' 个（逐行业）');

  // ⑤ 临时抬高 IP 配额：压测流量与线上真实访客共用 127.0.0.1
  // 注意：必须同时抬高【24h】上限。压测流量与线上真实访客经 cloudflared 后都是 127.0.0.1，
  // 共用同一个 IP 计数器；只抬 1m 的话，累计请求数会在跑到几千时撞上 ipReqsMax24h(默认 5000)
  // → 整批被 anticheat 拦掉（上一轮就是跑到 1346 条后全军覆没）。
  const cfg0 = await api('/api/anticheat/config', { headers: adminH });
  const IPMAX0 = (cfg0.body && cfg0.body.ipReqsMax1m) || '120';
  const IP24MAX0 = (cfg0.body && cfg0.body.ipReqsMax24h) || '5000';
  await api('/api/anticheat/config', { method: 'PUT', headers: adminH, body: JSON.stringify({ key: 'ipReqsMax1m', value: '200000' }) });
  await api('/api/anticheat/config', { method: 'PUT', headers: adminH, body: JSON.stringify({ key: 'ipReqsMax24h', value: '2000000' }) });
  await sleep(4500);   // 等计划快照刷新

  // ⑥ 发压：成交后按特征相关规律上报点击/转化
  let filled = 0, blocked = 0, clicks = 0, convs = 0;
  for (let i = 0; i < N; i++) {
    const ind = pick(INDUSTRIES), cre = pick(CREATIVES), goal = pick(GOALS);
    const slot = pick(SLOTS), os = pick(OS_LIST);
    const bid = +(0.5 + rnd() * 5).toFixed(2);
    const devId = 'rldev-' + TS + '-' + i;
    const crowd = crowdOf(devId);
    const impId = PFX + '-' + TS + '-' + i, reqId = PFX + 'req-' + TS + '-' + i;
    const body = { id: reqId, at: 2, tmax: 3000,
      site: { domain: PUB_DOMAIN, page: 'https://' + PUB_DOMAIN + '/' + encodeURIComponent(ind), keywords: ind, name: 'RealLogMedia' },
      device: { ua: UA_BY_OS[os], ip: `${1 + (i % 60)}.${(i * 13) % 250 + 2}.${(i * 7) % 250 + 2}.${(i * 3) % 250 + 2}`, geo: { country: 'CN' }, devicetype: os === 'ios' ? 1 : 2,
        make: os === 'ios' ? 'Apple' : 'Google', model: os === 'ios' ? 'iPhone15,3' : 'Pixel 8', os: os, osv: os === 'ios' ? '17.0' : '14', w: 390, h: 844, ifa: devId, ext: { fp: devId } },
      imp: [{ id: impId, bidfloor: bid, banner: { w: 320, h: 50 },
        ext: { ad_type: cre, cat: ind, publisher: PUB_DOMAIN, goal, ad_unit_id: slot } }],
      app: { bundle: 'com.reallog.app', name: 'RealLogApp' } };
    const r = await api('/ssp/bid', { method: 'POST', headers: jsonH, body: JSON.stringify(body) });
    const b = r.body && r.body.seatbid && r.body.seatbid[0] && r.body.seatbid[0].bid && r.body.seatbid[0].bid[0];
    if (!b) { blocked++; if (blocked <= 1) console.log('    无填充样本: ' + JSON.stringify(r.body).slice(0, 160)); await sleep(GAP); continue; }
    filled++;
    const cid = Number(b.cid || (b.ext && b.ext.cid)) || 0;
    await api('/ssp/imp?pub=' + encodeURIComponent(PUB_DOMAIN) + '&cid=' + cid + '&impid=' + impId, { headers: jsonH });
    // 标签按"特征相关"的规律产生（不是每第 N 次）
    if (rnd() < pClick(ind, goal, cre, crowd, slot, os)) {
      // 注意参数名是 imp 不是 impid：/ssp/click 读 req.query.imp，传错会被 400 直接丢弃（点击全丢）
      await api('/ssp/click?pub=' + encodeURIComponent(PUB_DOMAIN) + '&cid=' + cid + '&imp=' + impId, { headers: jsonH });
      clicks++;
      if (rnd() < pConv(ind, goal, cre, slot, os)) {
        await api('/api/track/conversion', { method: 'POST', headers: jsonH,
          body: JSON.stringify({ cid, impid: impId, publisher: PUB_DOMAIN, amount: 30 }) });
        convs++;
      }
    }
    if (filled % 200 === 0) console.log('    已成交 ' + filled + '（点击 ' + clicks + ' / 转化 ' + convs + '）');
    await sleep(GAP);
  }

  await api('/api/anticheat/config', { method: 'PUT', headers: adminH, body: JSON.stringify({ key: 'ipReqsMax1m', value: IPMAX0 }) });
  await api('/api/anticheat/config', { method: 'PUT', headers: adminH, body: JSON.stringify({ key: 'ipReqsMax24h', value: IP24MAX0 }) });
  // 采集完就暂停本轮计划：它们覆盖了 reallog 的全部行业，继续投放会让影子流量回放时
  // 自有 DSP 抢赢（预估来源从 context_model 变成 campaign_model），把在线基准打回 0.56。
  for (const id of cids) await api('/api/campaign/' + id + '/pause', { method: 'POST', headers: adminH, body: JSON.stringify({}) });
  console.log('  已暂停本轮 REALLOG-* 计划 ' + cids.length + ' 个（避免污染影子流量回放基准）');
  console.log('\n完成：成交 ' + filled + ' / 请求 ' + N + '，点击 ' + clicks + '，转化 ' + convs);
  console.log('  基准 CTR ≈ ' + (filled ? (clicks / filled).toFixed(4) : 0) + '  CVR ≈ ' + (clicks ? (convs / clicks).toFixed(4) : 0));
  console.log('  下一步：node export_reallog.js --out data/reallog_real.csv');
})().catch(e => { console.error('FATAL', e); process.exit(2); });
