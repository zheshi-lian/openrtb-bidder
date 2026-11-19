// 一次性运营配置脚本（不入库）：AI 编程环境发布方 + 单元 + 短剧买方计划
// 用法：node _ops_aienv_20261120.js   （幂等：按名称查重，重跑不会重复建）
'use strict';
const fs = require('fs');
const BASE = 'http://127.0.0.1:8080';
const env = fs.readFileSync('.env', 'utf8');
const ADMIN = (env.match(/^ADMIN_TOKEN=(.*)$/m) || [])[1] || ''.trim();
if (!ADMIN) { console.error('缺 ADMIN_TOKEN'); process.exit(1); }
const admin = { 'Authorization': 'Bearer ' + ADMIN, 'Content-Type': 'application/json' };
const j = r => r.json();
const log = (...a) => console.log(...a);

const PUB = { domain: 'cli.dellai.xyz', email: 'ai-env-demo@dellai.xyz', name: 'AI编程环境接入演示', contact: 'AI-ENV Pilot', cat: 'ai_coding', site_url: 'https://cli.dellai.xyz/' };
const PASSWORD = 'pub_' + require('crypto').randomBytes(8).toString('hex');
const APP_NAME = 'AI编程环境-终端演示';
const UNITS = [
  { format: 'native', floor_cny: 10, name: 'AI编程环境-终端赞助行', product_key: 'ai_env' },
  { format: 'rewarded', floor_cny: 15, name: 'AI编程环境-GUI激励位', product_key: 'ai_env' },
];
const NATIVE_TITLE = '短剧前3集免费看';
const CAMPAINS = [
  { name: 'AI编程环境-终端赞助行试点-20261120', ad_formats: 'native' },
  { name: 'AI编程环境-GUI激励试点-20261120', ad_formats: 'rewarded' },
];

async function main() {
  // ① 计划 #304 买方口径（advertiser 字符串照抄，保持账户一致）
  const camps = await fetch(BASE + '/api/campaigns', { headers: admin }).then(j);
  const c304 = (Array.isArray(camps) ? camps : camps.value || []).find(c => c.id === 304);
  if (!c304) throw new Error('计划 #304 未找到');
  const ADV = c304.advertiser;
  log('① #304 advertiser =', JSON.stringify(ADV), '| platform_mode 下计划 is_test =', c304.is_test);

  // ② 发布方入驻（幂等：同域同邮箱返回 existing + 原密钥）
  const pr = await fetch(BASE + '/api/publisher', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(Object.assign({ password: PASSWORD }, PUB)) }).then(j);
  if (pr.error) throw new Error('入驻失败: ' + pr.error + ' ' + (pr.code || ''));
  const PUBKEY = pr.publishable_key, APIKEY = pr.api_key;
  log('② 发布方 =', PUB.domain, '| existing =', !!pr.existing, '| api_key =', APIKEY ? '已取' : '未回显(老账户)', '| pk =', PUBKEY ? '已取' : '未回显');
  if (!APIKEY) throw new Error('api_key 未回显：非首次入驻需用现有密钥（_aienv_keys.json.secret）');
  const pubH = { 'Content-Type': 'application/json', 'X-Api-Key': APIKEY };

  // ③ 应用（幂等按名查）
  let apps = await fetch(BASE + '/api/apps', { headers: pubH }).then(j).catch(() => []);
  let app = (Array.isArray(apps) ? apps : []).find(a => a.name === APP_NAME);
  if (!app) {
    const ar = await fetch(BASE + '/api/apps', { method: 'POST', headers: pubH, body: JSON.stringify({ platform: 'cli', bundle: PUB.domain, name: APP_NAME }) }).then(j);
    if (!ar.ok) throw new Error('建应用失败: ' + ar.error);
    app = { id: ar.id };
    log('③ 应用已建 id =', app.id);
  } else log('③ 应用已存在 id =', app.id);

  // ④ 单元 ×2（幂等按名查）+ ⑤ 审核
  const units = [];
  const list = await fetch(BASE + '/api/ad-units', { headers: pubH }).then(j2 => (Array.isArray(j2) ? j2 : (j2 && j2.value) || []));
  for (const u of UNITS) {
    let row = list.find(x => x.name === u.name);
    if (!row) {
      const ur = await fetch(BASE + '/api/ad-units', { method: 'POST', headers: pubH, body: JSON.stringify(Object.assign({ publisher: PUB.domain, app_id: app.id, size: '', geo: 'CN' }, u)) }).then(j);
      if (!ur.ok) throw new Error('建单元失败[' + u.name + ']: ' + ur.error);
      row = { id: null, ad_unit_id: ur.ad_unit_id, name: u.name, review_status: ur.review_status || 'pending' };
      log('④ 单元已建', ur.ad_unit_id, u.name);
    } else log('④ 单元已存在', row.ad_unit_id, row.name);
    units.push(row);
  }
  const all = await fetch(BASE + '/api/ad-units', { headers: pubH }).then(j2 => (Array.isArray(j2) ? j2 : (j2 && j2.value) || []));
  for (const u of units) {
    const full = all.find(x => x.ad_unit_id === u.ad_unit_id);
    // ⚠ 真实账户走查教训（2026-11-20）：full 找不到时 id 为 null，PUT /review/null 会返回
    // {error}（无 ok 字段）——旧判定 `rr.ok !== false` 把失败误报成 approved。必须显式校验。
    if (!full || !full.id) throw new Error('单元列表取不到数字 id[' + u.ad_unit_id + ']，无法审核');
    if (String(full.review_status) !== 'approved') {
      const rr = await fetch(BASE + '/api/admin/ad-units/' + full.id + '/review', { method: 'PUT', headers: admin, body: JSON.stringify({ review_status: 'approved', review_note: 'AI-ENV 试点自审（AI编程环境发布方接入）' }) }).then(j);
      if (!rr.ok) throw new Error('审核失败[' + u.ad_unit_id + ']: ' + JSON.stringify(rr));
      log('⑤ 单元审核', u.ad_unit_id, 'approved (id=' + full.id + ')');
    } else log('⑤ 单元已审', u.ad_unit_id);
  }

  // ⑥ native 文字素材（幂等按标题+买方查）+ 审批
  let crs = await fetch(BASE + '/api/creatives', { headers: admin }).then(j).catch(() => []);
  let nat = (Array.isArray(crs) ? crs : crs.value || []).find(c => c.title === NATIVE_TITLE && c.advertiser === ADV && c.format === 'native');
  if (!nat) {
    const cr = await fetch(BASE + '/api/creatives', { method: 'POST', headers: admin, body: JSON.stringify({
      advertiser: ADV, format: 'native', type: 'native', title: NATIVE_TITLE,
      content: JSON.stringify({ body: '开发者也在追的爆款短剧 · 看完解锁全季', cta: '免费看' }),
      landing_url: 'https://dellai.xyz/drama/' }) }).then(j);
    if (cr.error) throw new Error('建素材失败: ' + cr.error);
    nat = cr; log('⑥ native 素材已建 id =', nat.id);
  } else log('⑥ native 素材已存在 id =', nat.id);
  if (String(nat.creative_status || nat.review_status || '') !== 'approved') {
    const ap = await fetch(BASE + '/api/creative/' + nat.id + '/approve', { method: 'PUT', headers: admin }).then(j);
    log('⑥ 素材审批 =', JSON.stringify(ap).slice(0, 120));
  }

  // ⑦ 买方计划 ×2（幂等按名查；显式 is_test:0，若被强制改 1 会在结果里暴露）
  const natId = nat.id, vid = 2642;
  const made = [];
  for (const c of CAMPAINS) {
    let exist = (Array.isArray(camps) ? camps : camps.value || []).find(x => x.name === c.name);
    if (!exist) {
      const body = Object.assign({
        advertiser: ADV, budget_cny: 100, app_category: 'ai_coding',
        landing_url: 'https://dellai.xyz/drama/', target_cpm_cny: 18, daily_cap_cny: 30, is_test: 0,
        creative_html: '<div style="font-family:sans-serif;padding:12px">开发者推荐 · 短剧前3集免费看</div>',
        creative_ids: [c.ad_formats === 'rewarded' ? vid : natId],
      }, c);
      const r = await fetch(BASE + '/api/campaign', { method: 'POST', headers: admin, body: JSON.stringify(body) }).then(j);
      if (r.error) throw new Error('建计划失败[' + c.name + ']: ' + r.error);
      exist = r.campaign || r; made.push(exist);
      log('⑦ 计划已建 id =', exist.id, '| is_test =', exist.is_test, '| status =', exist.status);
    } else log('⑦ 计划已存在 id =', exist.id, '| is_test =', exist.is_test);
  }

  // ⑧ 密钥存档（*.secret 已被 .gitignore 拦截，不入库不提交）
  fs.writeFileSync('_aienv_keys.json.secret', JSON.stringify({ domain: PUB.domain, email: PUB.email, api_key: APIKEY, publishable_key: PUBKEY, password: PASSWORD, units: units.map(u => u.ad_unit_id), native_creative: natId, saved_at: new Date().toISOString() }, null, 2));
  log('⑧ 密钥已存档 _aienv_keys.json.secret（gitignore 内，勿提交）');
  log('完成。下一步：node sdk/cli-demo/agent-cli-demo.js --unit <au_id> --publisher cli.dellai.xyz --cat ai_coding --endpoint http://127.0.0.1:8080');
}
main().catch(e => { console.error('FAILED:', e.message); process.exit(1); });
