/**
 * verify_gap_e3d3p2.js —— 需求 v1 第三批（C1 / E3 / D3 / F2 / G1）端点回归
 * --------------------------------------------------------------------------
 * 默认只读 + 只动自己建的临时数据（建完即删）。
 * 跑法：node scripts/verify_gap_e3d3p2.js
 *
 * 覆盖：
 *   C1  媒体报表维度下钻（publisherReport(key,opts) + rows + fill_rate 分母缺失给 null）
 *   E3  事件字典契约 /api/event-dict、按事件建受众 /api/advertiser/audience
 *   D3  媒体自助 ads.txt（/api/publisher/ads-txt）+ seller_id 规范化（dry_run）
 *   F2  /pub_sdk.js?v=stable → 302 到带版本号地址
 *   G1  运营待验证队列（不返回验证码）
 */
'use strict';
const BASE = process.env.BASE || 'http://127.0.0.1:8080';
const ADMIN_TOKEN = require('fs').readFileSync(require('path').join(__dirname, '..', '.env'), 'utf8')
  .split(/\r?\n/).map(l => l.trim()).filter(l => /^ADMIN_TOKEN=/i.test(l))
  .map(l => l.split('=')[1].trim())[0] || '';

const DB = { host: '127.0.0.1', port: 3306, user: 'test', password: 'test@fftime', database: 'zhuque' };

let PASS = 0, FAIL = 0;
function ok(name, cond, extra) {
  if (cond) { PASS++; console.log('  PASS  ' + name + (extra ? '  — ' + extra : '')); }
  else { FAIL++; console.log('  FAIL  ' + name + (extra ? '  — ' + extra : '')); }
}

async function get(path, headers) {
  const r = await fetch(BASE + path, { headers: headers || {}, redirect: 'manual' });
  let body = null;
  try { body = await r.json(); } catch (e) { body = null; }
  return { status: r.status, body, headers: r.headers };
}
async function post(path, obj, headers) {
  const r = await fetch(BASE + path, {
    method: 'POST', headers: Object.assign({ 'Content-Type': 'application/json' }, headers || {}),
    body: JSON.stringify(obj || {}), redirect: 'manual',
  });
  let body = null;
  try { body = await r.json(); } catch (e) { body = null; }
  return { status: r.status, body };
}
async function del(path, headers) {
  const r = await fetch(BASE + path, { method: 'DELETE', headers: headers || {}, redirect: 'manual' });
  let body = null;
  try { body = await r.json(); } catch (e) { body = null; }
  return { status: r.status, body };
}

(async () => {
  const adminH = { Authorization: 'Bearer ' + ADMIN_TOKEN };
  const adminJ = Object.assign({ 'Content-Type': 'application/json' }, adminH);

  let mysql = null, db = null;
  try {
    mysql = require('mysql2/promise');
    db = await mysql.createConnection(DB);
  } catch (e) { console.log('  (warn) 无法连库，部分用例跳过: ' + e.message); }

  // ── E3 · 事件字典契约 ──
  console.log('\n[E3] 事件字典（匿名只读契约）');
  const dict = await get('/api/event-dict');
  ok('① /api/event-dict 匿名 200', dict.status === 200, 'status=' + dict.status);
  const names = ((dict.body && dict.body.events) || []).map(e => e.event);
  const need = ['tool_view', 'tool_submit', 'tool_result', 'paywall_view', 'rewarded_start', 'rewarded_complete', 'share', 'signup', 'purchase'];
  ok('② 九个业务事件齐全', need.every(n => names.includes(n)), names.length + ' 个事件');
  ok('③ 契约带 ops / match_modes / feed', !!(dict.body && dict.body.ops && dict.body.match_modes && dict.body.feed),
    'window_min=' + ((dict.body || {}).feed || {}).window_min);

  // ── C1 · 媒体报表维度下钻 ──
  console.log('\n[C1] 媒体报表维度下钻');
  let pubKey = '';
  if (db) {
    try {
      const [[p]] = await db.query("SELECT api_key FROM publishers WHERE domain='dellai.xyz' LIMIT 1");
      pubKey = String((p && p.api_key) || '').trim();
    } catch (e) {}
  }
  ok('④ 取到 dellai.xyz 的 api_key', !!pubKey, pubKey ? 'pub_***' + pubKey.slice(-4) : '(未取到)');
  if (pubKey) {
    const r0 = await get('/api/publisher/report?api_key=' + encodeURIComponent(pubKey));
    ok('⑤ 报表 200 且带 dims/supported_dims/rows', r0.status === 200 && !!(r0.body && r0.body.rows && r0.body.supported_dims),
      'dims=' + JSON.stringify((r0.body || {}).dims) + ' rows=' + (((r0.body || {}).rows) || []).length);
    const r1 = await get('/api/publisher/report?api_key=' + encodeURIComponent(pubKey) + '&dims=day');
    ok('⑥ ?dims=day 生效', r1.status === 200 && JSON.stringify((r1.body || {}).dims) === '["day"]',
      'dims=' + JSON.stringify((r1.body || {}).dims) + ' label=' + ((r1.body || {}).dim_label));
    const r2 = await get('/api/publisher/report?api_key=' + encodeURIComponent(pubKey) + '&dims=nope,day');
    ok('⑦ 非法维度回显 unsupported_dims（不静默丢弃）',
      r2.status === 200 && JSON.stringify((r2.body || {}).unsupported_dims) === '["nope"]' && JSON.stringify((r2.body || {}).dims) === '["day"]',
      'unsupported=' + JSON.stringify((r2.body || {}).unsupported_dims));
    const rows1 = (r1.body || {}).rows || [];
    const nullFill = rows1.filter(x => x.requests === 0);
    ok('⑧ 分母缺失时 fill_rate 为 null（不是 0）', nullFill.every(x => x.fill_rate === null),
      rows1.length + ' 行，其中无请求样本 ' + nullFill.length + ' 行');
    const r3 = await get('/api/reports/publisher?publisher=dellai.xyz&dims=hour', adminH);
    ok('⑨ 管理员侧 /api/reports/publisher 同样支持 dims', r3.status === 200 && JSON.stringify((r3.body || {}).dims) === '["hour"]',
      'status=' + r3.status + ' rows=' + (((r3.body || {}).rows) || []).length);
  }

  // ── E3 · 按事件建受众 ──
  console.log('\n[E3] 按事件建受众');
  let advToken = '', advScope = '';
  const uname = 'gap_e3_' + Date.now();
  if (db) {
    // 用库里已有的真实广告主主体（避免灌测试账号进生产库）
    try {
      const [[a]] = await db.query("SELECT scope FROM accounts WHERE type='advertiser' AND scope<>'' ORDER BY id DESC LIMIT 1");
      advScope = String((a && a.scope) || '').trim();
    } catch (e) {}
  }
  ok('⑩ 取到一个广告主主体', !!advScope, 'scope=' + advScope);
  const audList0 = await get('/api/advertiser/audience', adminH);
  ok('⑪ 受众列表端点存在（此前 404）', audList0.status === 200, 'status=' + audList0.status + ' count=' + ((audList0.body || {}).count));
  const bad = await post('/api/advertiser/audience', {
    name: 'bad-' + uname, rules: [{ event: 'tool_submitt', op: 'gte', count: 3, days: 30 }], match: 'all',
  }, adminJ);
  ok('⑫ 未知事件 → 400 UNKNOWN_EVENT（不是静默返回 0 人）',
    bad.status === 400 && ((bad.body || {}).errors || []).some(e => e.reason === 'UNKNOWN_EVENT'),
    'status=' + bad.status + ' ' + JSON.stringify(((bad.body || {}).errors || [])[0] || {}).slice(0, 80));
  const badOp = await post('/api/advertiser/audience', {
    name: 'badop-' + uname, rules: [{ event: 'purchase', op: 'gt', count: 1, days: 30 }], match: 'all',
  }, adminJ);
  ok('⑬ 非法 op → 400', badOp.status === 400, 'status=' + badOp.status);
  const created = await post('/api/advertiser/audience', {
    name: 'gap-e3-' + uname, rules: [{ event: 'tool_submit', op: 'gte', count: 3, days: 30 }], match: 'all',
  }, adminJ);
  const audId = Number((created.body || {}).id) || 0;
  ok('⑭ 合法规则可建受众', created.status === 200 && audId > 0, 'id=' + audId + ' size=' + ((created.body || {}).size_est));
  if (audId) {
    const one = await get('/api/advertiser/audience/' + audId, adminH);
    ok('⑮ 详情带可读条件（human）', one.status === 200 && !!((one.body || {}).audience || {}).human,
      'human=' + (((one.body || {}).audience || {}).human || ''));
    const est = await post('/api/advertiser/audience/' + audId + '/estimate', {}, adminJ);
    ok('⑯ 规模可重算', est.status === 200 && typeof (est.body || {}).size_est === 'number',
      'size_est=' + ((est.body || {}).size_est) + ' note=' + (((est.body || {}).note) || '').slice(0, 60));
    const rm = await del('/api/advertiser/audience/' + audId, adminH);
    ok('⑰ 可删除并解绑引用计划', rm.status === 200 && (rm.body || {}).ok === true,
      'unbound=' + ((rm.body || {}).unbound_campaigns));
  }

  // ── D3 · 媒体自助 ads.txt ──
  console.log('\n[D3] 媒体自助 ads.txt / app-ads.txt');
  if (pubKey) {
    const pkH = { 'X-Api-Key': pubKey };
    const a1 = await get('/api/publisher/ads-txt', pkH);
    ok('⑱ /api/publisher/ads-txt 200（此前 404）', a1.status === 200, 'status=' + a1.status);
    const content = (((a1.body || {}).ads_txt) || {}).content || '';
    const sid = (a1.body || {}).seller_id || '';
    ok('⑲ 生成可复制的 ads.txt 行，含本媒体 seller_id',
      !!sid && content.indexOf('dellai.xyz, ' + sid + ', DIRECT') >= 0, 'seller_id=' + sid);
    ok('⑳ 说明放置路径与不做的后果', (((a1.body || {}).ads_txt) || {}).url === 'https://dellai.xyz/ads.txt' && ((a1.body || {}).why || []).length >= 2,
      'url=' + (((a1.body || {}).ads_txt) || {}).url);
    const a2 = await get('/api/publisher/ads-txt/status', pkH);
    ok('㉑ 状态端点 200 且带 supply_chain', a2.status === 200 && !!(a2.body || {}).supply_chain,
      'authorized=' + (((a2.body || {}).supply_chain) || {}).authorized);
    const appAds = (((a1.body || {}).app_ads_txt) || {});
    // 关键断言：没有 App Store 数字 ID 时，绝不能出现「dellai.xyz, <某数字>, DIRECT」这种编造的行。
    // （contact= 是真实内容，不算编造，所以只针对授权行做断言。）
    ok('㉒ app-ads.txt 无 App Store 数字 ID 时不生成授权行（不编造）',
      appAds.applicable === false
        ? !(appAds.lines || []).some(l => /^dellai\.xyz,\s*\d{6,12},\s*DIRECT/.test(String(l)))
        : true,
      'applicable=' + appAds.applicable + ' needs=' + (appAds.needs_app_store_id || []).length +
      ' lines=' + JSON.stringify(appAds.lines || []).slice(0, 60));
    const nrm = await post('/api/admin/trust/normalize-seller-ids', {}, adminJ);
    ok('㉓ seller_id 规范化 dry_run 不落库',
      nrm.status === 200 && (nrm.body || {}).apply === false && Array.isArray((nrm.body || {}).would_update),
      'would_update=' + (((nrm.body || {}).would_update) || []).length + ' would_delete=' + (((nrm.body || {}).would_delete) || []).length);
  }

  // ── F2 · snippet 版本指针 ──
  console.log('\n[F2] /pub_sdk.js?v=stable 版本指针');
  const st = await get('/pub_sdk.js?v=stable');
  const loc = String((st.headers && st.headers.get && st.headers.get('location')) || '');
  ok('㉔ v=stable → 302', st.status === 302, 'status=' + st.status + ' location=' + loc);
  ok('㉕ 302 指向带版本号地址', /\/pub_sdk\.js\?v=\d+\.\d+\.\d+/.test(loc), loc);
  const cc = String((st.headers && st.headers.get && st.headers.get('cache-control')) || '');
  ok('㉖ 重定向本身不被长缓存（否则升不了级）', !/31536000|immutable/.test(cc), cc || '(none)');
  const pinned = await get(loc.replace(/^.*(\/pub_sdk\.js\?v=)/, '$1'));
  ok('㉗ 版本化地址可正常取到 SDK', pinned.status === 200, 'status=' + pinned.status);

  // ── G1 · 运营待验证队列 ──
  console.log('\n[G1] 运营待验证队列（不返回验证码）');
  const q = await get('/api/admin/pending-verifications', adminH);
  ok('㉘ 待验证队列 200（此前无此端点）', q.status === 200, 'status=' + q.status);
  ok('㉙ 队列【不返回】验证码本身',
    q.status === 200 && !JSON.stringify(q.body || {}).match(/"verify_code"\s*:\s*"\d{6}"/) && !JSON.stringify(q.body || {}).match(/"code"\s*:\s*"\d{6}"/),
    'unverified=' + (((q.body || {}).counts) || {}).unverified);
  ok('㉚ 只暴露 has_code / code_expired / state',
    q.status === 200 && ((q.body || {}).items || []).every(i => typeof i.has_code === 'boolean' && !!i.state),
    'items=' + (((q.body || {}).items) || []).length);
  const vs = await get('/api/admin/verify/stats', adminH);
  ok('㉛ 概览统计 200', vs.status === 200, 'mail_channel=' + ((vs.body || {}).mail_channel));
  const forceNoReason = await post('/api/admin/verify/force', { id: 1 }, adminJ);
  ok('㉜ 置为已验证必填原因（否则 400）',
    forceNoReason.status === 400 && (forceNoReason.body || {}).code === 'REASON_REQUIRED', 'status=' + forceNoReason.status);

  // ── E3 核心验收：埋点后 1 分钟内，同一设备的 bid 响应 ext.intent_rt 非空 ──
  console.log('\n[E3-E2E] 埋点 → 竞价侧消费（采了要喂）');
  if (pubKey && db) {
    const FP = 'gap_e3_fp_' + Date.now();
    const BUNDLE = 'gap-e3-smoke.local';
    const collect = await post('/api/sdk/collect', {
      bundle: BUNDLE, fp: FP, platform: 'web', session_id: 'gap-e3-sess',
      app_version: '1.0.0',
      events: [
        { event: 'tool_submit', ts: Date.now(), props: { tool: 'gap-smoke' } },
        { event: 'paywall_view', ts: Date.now(), props: {} },
      ],
    }, { 'X-Api-Key': pubKey, 'Content-Type': 'application/json' });
    ok('㉝ /api/sdk/collect 落库', collect.status === 200 && (collect.body || {}).events >= 2,
      'devices=' + ((collect.body || {}).devices) + ' events=' + ((collect.body || {}).events) +
      ' dropped=' + (((collect.body || {}).dropped) || []).length);

    // 竞价请求必须带 device.os / 屏幕尺寸 + 公网 IP（否则反作弊按 bot 拦 —— 生产正确行为）
    const adUnitRows = await db.query('SELECT ad_unit_id FROM ad_units WHERE publisher=? AND visible=1 AND status=1 LIMIT 1', ['dellai.xyz']).catch(() => [[]]);
    const auId = ((adUnitRows && adUnitRows[0] && adUnitRows[0][0]) || {}).ad_unit_id || '';
    const bidReq = {
      id: 'gap-e3-' + Date.now(), at: 2, cur: ['CNY'],
      imp: [{ id: 'imp1', tagid: auId, bidfloor: 0.5,
        ext: { ad_unit_id: auId } }],
      site: { domain: 'dellai.xyz', page: 'https://dellai.xyz/', cat: ['astrology'] },
      device: { ua: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/120 Safari/537.36',
        ip: '223.104.3.41', os: 'windows', w: 1440, h: 900, devicetype: 2,
        geo: { country: 'CHN' },
        // 与 collect 同一把原始指纹：服务端用同盐哈希关联
        ext: { fp: FP } },
      user: { id: 'gap-e3-user' },
      at: 2,
    };
    const bid = await post('/ssp/bid', bidReq, { 'X-Api-Key': pubKey, 'x-test-write': '1', 'Content-Type': 'application/json', 'X-Forwarded-For': '223.104.3.41' });
    const ext = ((bid.body || {}).ext) || {};
    const rt = ext.intent_rt || ((((bid.body || {}).seatbid || [])[0] || {}).bid || [])[0] || {};
    const rtObj = ext.intent_rt || (((rt.ext) || {}).intent_rt);
    ok('㉞ 竞价请求可达（非 bot 拦截）', bid.status === 200, 'status=' + bid.status + ' nbr=' + ((bid.body || {}).nbr));
    ok('㉟ 埋点后 bid 响应 ext.intent_rt 非空（E3 核心验收）',
      !!rtObj && (rtObj.source === 'sdk_event') && (rtObj.tags || []).length > 0,
      JSON.stringify(rtObj || {}).slice(0, 160));
    if (rtObj && rtObj.events) {
      ok('㊱ 意图标签来自事件字典（paywall → intent_strong）',
        (rtObj.tags || []).includes('paywall') || (rtObj.tags || []).includes('intent_strong'),
        'tags=' + JSON.stringify(rtObj.tags));
    }
    // 清理本次写入的测试事件，不污染 sdk_event
    await db.query('DELETE FROM sdk_event WHERE bundle=? AND fp=?', [BUNDLE, FP]).catch(() => {});
    await db.query('DELETE FROM sdk_device WHERE bundle=? AND fp=?', [BUNDLE, FP]).catch(() => {});
    console.log('  （已清理本次写入的 sdk_event / sdk_device 测试行）');
  }

  if (db) await db.end().catch(() => {});
  console.log('\n==== ' + PASS + ' PASS / ' + FAIL + ' FAIL ====');
  process.exit(FAIL ? 1 : 0);
})().catch(e => { console.error('FATAL', e); process.exit(1); });
