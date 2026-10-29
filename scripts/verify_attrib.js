/**
 * verify_attrib.js —— 归因基建端点回归（UTM 规范 / 事件字典 / 服务端埋点 / 双通道对账）
 * ---------------------------------------------------------------
 * 为什么必须有这个脚本：adv-attribution.html 之前生成的「点击监测 /click、曝光监测 /imp」
 * 在服务端从未注册（404），页面却在教用户照着拼 —— 这类问题 node --check 查不出来，
 * 只能靠端点回归发现（与 verify_creative_auto.js 的教训同源）。
 *
 * 用法：
 *   node scripts/verify_attrib.js          # 只读回归（不写库）
 *   node scripts/verify_attrib.js --write  # 追加真实链路：/click 跳转 → 埋点 → 幂等 → MMP 回传 → 对账对比
 *
 * 判定：已注册 = 非 404。401/403 = 路由在但鉴权不足，不算 404。
 */
const fs = require('fs');
const path = require('path');
const hub = require('../growth_attrib');

const BASE = process.env.BASE || 'http://127.0.0.1:8080';
const WRITE = process.argv.includes('--write');
const ROOT = path.join(__dirname, '..');
let TOKEN = '';
try {
  const sec = JSON.parse(fs.readFileSync(path.join(ROOT, '.rtb_secret'), 'utf8'));
  TOKEN = sec.ADMIN_TOKEN || '';
} catch (e) { /* 无 token 时按 401 判定 */ }

let pass = 0, fail = 0;
const fails = [];

async function call(method, p, body, headers) {
  const opt = { method, headers: Object.assign({ 'Content-Type': 'application/json' }, headers || {}) };
  if (TOKEN && !(headers && headers['x-track-key'])) opt.headers['x-admin-token'] = TOKEN;
  if (body) opt.body = JSON.stringify(body);
  const r = await fetch(BASE + p, opt);
  let j = null;
  try { j = await r.json(); } catch (e) { j = null; }
  return { status: r.status, json: j };
}

function check(name, cond, extra) {
  if (cond) { pass++; console.log('  PASS  ' + name + (extra ? '  → ' + extra : '')); }
  else { fail++; fails.push(name + (extra ? ' → ' + extra : '')); console.log('  FAIL  ' + name + (extra ? ' → ' + extra : '')); }
}

/** 已注册 = 非 404 */
function not404(res) { return res.status !== 404 && res.status !== -1; }

async function main() {
  console.log('\n=== A 段：只读端点与规则（Base=' + BASE + '，token=' + (TOKEN ? '已加载' : '缺失') + '）===');
  const adv = process.env.ADV || '';   // 需要按广告主范围时显式指定

  const spec = await call('GET', '/api/attrib/spec');
  check('A1 /api/attrib/spec 已注册', not404(spec));
  check('A2 spec 含 utm 必填项', !!(spec.json && spec.json.utm && spec.json.utm.required && spec.json.utm.required.length === 3), JSON.stringify((spec.json && spec.json.utm && spec.json.utm.required) || null));
  check('A3 spec 含 medium 受控词表', !!(spec.json && spec.json.utm && spec.json.utm.medium_vocabulary && spec.json.utm.medium_vocabulary.length > 5));

  const dict = await call('GET', '/api/attrib/event-dict');
  check('A4 /api/attrib/event-dict 已注册', not404(dict));
  check('A5 事件字典含 purchase 且标记为 roas', !!(dict.json && dict.json.events && dict.json.events.purchase && dict.json.events.purchase.roas === true));
  check('A6 install 计转化但不计金额', !!(dict.json && dict.json.events && dict.json.events.install && dict.json.events.install.conversion === true && dict.json.events.install.roas === false));

  // UTM 校验：合法 / 缺必填 / 带手机号
  const good = await call('POST', '/api/attrib/utm/lint', { params: { utm_source: 'google', utm_medium: 'cpc', utm_campaign: 'ai_writer_jp' } });
  check('A7 UTM 合法入参通过', !!(good.json && good.json.ok === true), JSON.stringify((good.json && good.json.normalized) || null));

  const bad = await call('POST', '/api/attrib/utm/lint', { params: { utm_source: 'google' } });
  check('A8 缺 utm_medium/utm_campaign 被判错', !!(bad.json && bad.json.ok === false && bad.json.errors.some(e => e.code === 'REQUIRED')));

  const pii = await call('POST', '/api/attrib/utm/lint', { params: { utm_source: 'google', utm_medium: 'cpc', utm_campaign: 'a', utm_content: '13800138000' } });
  check('A9 UTM 里带手机号被拒绝（PII）', !!(pii.json && pii.json.errors.some(e => String(e.code).indexOf('PII') === 0)));

  const oov = await call('POST', '/api/attrib/utm/lint', { params: { utm_source: 'google', utm_medium: 'cpcc', utm_campaign: 'a' } });
  check('A10 medium 不在词表给出警告与建议', !!(oov.json && oov.json.warnings.some(w => w.code === 'OUT_OF_VOCAB')), JSON.stringify((oov.json && oov.json.suggestions) || null));

  const build = await call('POST', '/api/attrib/utm/build', {
    target_url: 'https://example.com/lp', source: 'google', medium: 'cpc', campaign: 'vtest',
    campaign_id: 1, wrap: true,
  });
  check('A11 utm/build 生成经 /click 的追踪链接', !!(build.json && build.json.ok && String(build.json.tracking_url).indexOf('/click') > 0), (build.json && build.json.tracking_url) || build.json && build.json.error);
  check('A12 生成结果带 UTM 归一化值', !!(build.json && build.json.utm && build.json.utm.utm_source === 'google' && build.json.utm.utm_medium === 'cpc'));

  const buildNoWrap = await call('POST', '/api/attrib/utm/build', { target_url: 'https://example.com/lp', source: 'x', medium: 'cpc', campaign: 'y', wrap: false });
  check('A13 wrap=false 时明确告知没有 click_id', !!(buildNoWrap.json && buildNoWrap.json.ok && /没有 click_id/.test(buildNoWrap.json.click_id_note)));

  const impPx = await call('GET', '/imp?impid=imp_attrib_probe&cid=0&pub=probe.dev');
  check('A14 /imp 曝光像素端点已注册（非 404）', not404(impPx), 'status=' + impPx.status);

  const clickBad = await call('GET', '/click');
  check('A15 /click 缺 u 返回 400 而不是 404', clickBad.status === 400, 'status=' + clickBad.status);

  const plan = await call('GET', '/api/attrib/plan-usage?provider=appsflyer');
  check('A16 /api/attrib/plan-usage 已注册', not404(plan));
  check('A17 免费档口径带 caution（不冒充账单）', !!(plan.json && plan.json.caution && /账单|实收费用/.test(String(plan.json.caution))));
  check('A18 plan-usage 返回 alert 等级（admin 视图）', !!(plan.json && typeof plan.json.alert === 'string'), plan.json && plan.json.alert);

  // 受众纪律：客户视角只能看到"选哪家"，不能看到平台自用计数/告警/省钱技巧
  const fakePool = { query: async () => [[{}]] };
  const pubView = await hub.planUsage(fakePool, { provider: 'appsflyer', audience: 'advertiser' });
  check('A19 客户视角只给选型说明', !!(pubView && pubView.audience === 'advertiser' && pubView.public_note && pubView.note));
  check('A20 客户视角不出现平台自用计数/告警/省钱技巧',
    !!(pubView && pubView.used_postbacks === undefined && pubView.alert === undefined && pubView.save_tactics === undefined),
    'keys=' + Object.keys(pubView || {}).join(','));

  const funnel = await call('GET', '/api/attrib/funnel?days=7&group_by=utm_source');
  check('A19 /api/attrib/funnel 已注册且返回五层', !!(funnel.json && funnel.json.steps && ['impression', 'click', 'landing', 'event', 'revenue'].every(k => k in funnel.json.steps)));

  const rc0 = await call('GET', '/api/attrib/reconcile?days=7');
  check('A20 /api/attrib/reconcile 已注册', not404(rc0));
  check('A21 对账返回匹配率与结论', !!(rc0.json && 'match_rate' in (rc0.json.counts || {}) && !!rc0.json.verdict), rc0.json && rc0.json.verdict);

  const apps = await call('GET', '/api/attrib/apps');
  check('A22 /api/attrib/apps 已注册', not404(apps));

  if (!WRITE) {
    console.log('\n（未加 --write：跳过写库段。加 --write 会真实写入 attrib_* 与 conv_log 测试数据）');
  } else {
    console.log('\n=== B 段：真实链路（写库）===');
    // admin 视角必须显式指定 advertiser：accounts 表里没有 '*' 这个广告主，
    // 不指定时 upsertApp 只能拒绝（"advertiser 必填"），后续埋点也无从归属。
    const acc = await call('GET', '/api/accounts/real');
    const adv = (((acc.json && acc.json.items) || []).find(x => x.type === 'advertiser') || {}).scope || '';
    check('B0 取到回归用广告主范围', !!adv, adv || '（/api/accounts/real 无 advertiser）');
    if (!adv) { console.log('\n无广告主范围，B 段跳过'); }
    const appKey = 'attrib_vrfy_' + Date.now();
    const reg = await call('POST', '/api/attrib/apps', { advertiser: adv, bundle: 'com.demo.attrib-verify', name: '回归验证应用', platform: 'web', rotate: 1 });
    check('B1 注册应用拿到 track_key', !!(reg.json && reg.json.ok && /^tk_/.test(reg.json.track_key || '')), (reg.json && reg.json.track_key) ? '已生成' : (reg.json && reg.json.error));
    const tk = (reg.json && reg.json.track_key) || '';

    const badKey = await call('POST', '/api/attrib/event', { event: 'purchase', value: 1, currency: 'CNY' }, { 'x-track-key': 'tk_bad' });
    check('B2 无效 track_key 返回 401', badKey.status === 401, 'status=' + badKey.status);

    const impId = 'imp_attrib_' + Date.now();
    const e1 = await call('POST', '/api/attrib/event',
      { event: 'purchase', value: 9.9, currency: 'CNY', imp_id: impId, event_key: appKey, props: { sku: 'pro' } },
      { 'x-track-key': tk });
    check('B3 服务端埋点成功入账 provider=site', !!(e1.json && e1.json.ok && e1.json.accounting === 'counted'), JSON.stringify(e1.json && { accounting: e1.json.accounting, tier: e1.json.tier, fx: e1.json.fx_source }));

    const e2 = await call('POST', '/api/attrib/event',
      { event: 'purchase', value: 9.9, currency: 'CNY', imp_id: impId, event_key: appKey }, { 'x-track-key': tk });
    check('B4 同一 event_key 重放被识别为重复', !!(e2.json && e2.json.ok && e2.json.dup === true && e2.json.accounting === 'duplicate_not_counted'), e2.json && e2.json.accounting);

    // 收入事件没有金额时不是「静默算 0」：直接拒绝并说明原因（0 金额的 ROAS 事件会把报表算坏）
    const noMoney = await call('POST', '/api/attrib/event',
      { event: 'subscribe', imp_id: 'imp_attrib_nokey_' + Date.now(), event_key: appKey + '_nm' }, { 'x-track-key': tk });
    check('B5 收入事件缺 value/currency 被拒绝（422 + 明确字段）',
      noMoney.status === 422 && !!(noMoney.json && (noMoney.json.errors || []).some(e => e.field === 'value')), 'status=' + noMoney.status);

    // 收入事件的 currency 是必填（缺了直接 422）；非收入事件带金额但不带币种时，
    // 允许入账但必须标 fx=assumed —— 不能假装自己知道汇率。
    const noCur = await call('POST', '/api/attrib/event',
      { event: 'login', value: 9.9, imp_id: 'imp_attrib_nocur_' + Date.now(), event_key: appKey + '_nc' }, { 'x-track-key': tk });
    check('B5b 带金额不带币种：入账但标 fx=assumed（不假装知道汇率）',
      !!(noCur.json && noCur.json.ok && noCur.json.fx_source === 'assumed_1to1' && noCur.json.warnings.some(w => w.code === 'NO_CURRENCY')),
      noCur.json && noCur.json.fx_source);

    const unknown = await call('POST', '/api/attrib/event',
      { event: 'order_paid_99', imp_id: 'imp_attrib_unmapped_' + Date.now(), event_key: appKey + '_ue' }, { 'x-track-key': tk });
    check('B6 未知事件标 unmapped 且不计 rOAS', !!(unknown.json && unknown.json.ok && unknown.json.tier === 'unmapped'), unknown.json && unknown.json.tier);

    const rcBefore = await call('GET', '/api/attrib/reconcile?days=1');
    const beforeBoth = (rcBefore.json && rcBefore.json.counts && rcBefore.json.counts.both) || 0;
    const beforeSiteOnly = (rcBefore.json && rcBefore.json.counts && rcBefore.json.counts.site_only) || 0;

    // 模拟 AppsFlyer 回传同一 imp_id → 该 key 应从 site_only 变成 both
    const pb = await call('POST', '/api/track/mmp-postback?impid=' + encodeURIComponent(impId) +
      '&event_name=purchase&event_revenue=9.9&provider=appsflyer&test=1');
    check('B7 MMP 回传端点可用', !!(pb.json && pb.json.ok === true), JSON.stringify(pb.json));

    const rcAfter = await call('GET', '/api/attrib/reconcile?days=1');
    const afterBoth = (rcAfter.json && rcAfter.json.counts && rcAfter.json.counts.both) || 0;
    const afterSiteOnly = (rcAfter.json && rcAfter.json.counts && rcAfter.json.counts.site_only) || 0;
    check('B8 双通道对账：回传后两边都有的条数增加', afterBoth > beforeBoth || afterSiteOnly < beforeSiteOnly,
      'before both=' + beforeBoth + ' site_only=' + beforeSiteOnly + ' → after both=' + afterBoth + ' site_only=' + afterSiteOnly);

    const click = await fetch(BASE + '/click?u=' + encodeURIComponent('https://example.com/lp?utm_source=google&utm_medium=cpc&utm_campaign=vtest') + '&pub=probe.dev', { redirect: 'manual' });
    const loc = String(click.headers.get('location') || '');
    check('B9 /click 返回 302', click.status === 302, 'status=' + click.status);
    check('B10 跳转链接带上 al_click（连接键）', /al_click=ck_/.test(loc), loc.slice(0, 120));

    const evList = await call('GET', '/api/attrib/events?limit=5');
    check('B11 /api/attrib/events 能查到刚写的事件', !!(evList.json && evList.json.ok && evList.json.count > 0), 'count=' + (evList.json && evList.json.count));

    // ===== 每日快照 + 趋势告警 =====
    const snap = await call('POST', '/api/attrib/recon-snapshot', { provider: '', days: 1 });
    check('B12 记录当日快照成功', !!(snap.json && snap.json.ok && snap.json.day), snap.json && (snap.json.day + ' verdict=' + snap.json.verdict));
    const snap2 = await call('POST', '/api/attrib/recon-snapshot', { provider: '', days: 1 });
    check('B13 同一天重复快照幂等（不产生第二行）', !!(snap2.json && snap2.json.ok && snap2.json.day === (snap.json && snap.json.day)));

    const trend0 = await call('GET', '/api/attrib/recon-trend?days=30');
    check('B14 趋势端点返回序列', !!(trend0.json && Array.isArray(trend0.json.points) && trend0.json.points.length > 0), 'points=' + (trend0.json && trend0.json.points.length));
    check('B15 小样本判 insufficient（不冒充"通过"）',
      !!((trend0.json && trend0.json.alerts || []).some(a => a.code === 'INSUFFICIENT' || a.code === 'NO_SNAPSHOT')) || (trend0.json && trend0.json.latest && trend0.json.latest.union >= 100),
      JSON.stringify((trend0.json && trend0.json.alerts || []).map(a => a.code)));

    // 构造"前两天很好、今天突然变红"的序列，验证恶化告警真的会响
    // （不构造就永远不知道这条告警是死的还是活的 —— 这是回归最重要的一条）
    const mysql = require('mysql2/promise');
    const env = {};
    try {
      fs.readFileSync(path.join(ROOT, '.env'), 'utf8').split(/\r?\n/).forEach(line => {
        const m = /^([A-Z0-9_]+)\s*=\s*(.*)$/.exec(line.trim());
        if (m) env[m[1]] = m[2].replace(/^['"]|['"]$/g, '');
      });
    } catch (e) {}
    const db = await mysql.createPool({
      host: env.DB_HOST || '127.0.0.1', port: Number(env.DB_PORT || 3306),
      user: env.DB_USER || 'test', password: env.DB_PASSWORD || 'test@fftime',
      database: env.DB_NAME || 'zhuque', charset: 'utf8mb4',
    });
    const mk = (n) => {
      const d = new Date(Date.now() - n * 86400000);
      return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
    };
    const seedDay = async (day, union, mismatch) => {
      await db.query(
        `INSERT INTO attrib_recon_daily (day,advertiser,provider,union_n,match_rate,mismatch_rate,verdict,alert,note)
         VALUES (?,?,?,?,?,?,?,?,?) ON DUPLICATE KEY UPDATE union_n=VALUES(union_n),mismatch_rate=VALUES(mismatch_rate),verdict=VALUES(verdict)`,
        [day, '', 'vrfy', union, 1 - mismatch, mismatch, mismatch > 0.2 ? 'red' : 'green', 'none', 'regression seed']);
    };
    await seedDay(mk(3), 500, 0.03);
    await seedDay(mk(2), 500, 0.04);
    await seedDay(mk(1), 500, 0.05);
    await seedDay(mk(0), 500, 0.35);
    const trend1 = await call('GET', '/api/attrib/recon-trend?days=30&provider=vrfy');
    const codes = ((trend1.json && trend1.json.alerts) || []).map(a => a.code);
    check('B16 差异突变触发恶化告警（WORSEN）', codes.indexOf('WORSEN') >= 0, 'alerts=' + codes.join(','));
    check('B17 红色差异触发 critical 告警', codes.indexOf('RED') >= 0, 'alerts=' + codes.join(','));
    await db.query("DELETE FROM attrib_recon_daily WHERE provider='vrfy'").catch(() => {});
    await db.end().catch(() => {});

    console.log('\n（写库段产生了少量测试数据：attrib_event / attrib_app / conv_log(provider=site) / mmp_postback_log，用于验证双通道对账；如需清理请手动删除 imp_id 前缀 imp_attrib_ 的行）');
  }

  console.log('\n================ 回归结果 ================');
  console.log('PASS ' + pass + ' / FAIL ' + fail);
  if (fails.length) { console.log('失败项：'); fails.forEach(f => console.log('  - ' + f)); }
  console.log('==========================================\n');
  process.exit(fail ? 1 : 0);
}

main().catch(e => { console.error('回归脚本异常：', e.message); process.exit(1); });
