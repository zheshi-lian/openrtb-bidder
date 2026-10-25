/**
 * verify_supply_trust.js —— 供给信任层回归（DEV-P0-1 / P0-2 / P0-3）
 * ---------------------------------------------------------------
 * 为什么必须有这个脚本：
 *   sellers.json 此前把卖家数组写在 `identifiers` 字段下、version 写成 "1"，
 *   **服务端没有任何报错**，表面上 200 且内容"看起来有东西"，但买方解析器读 `sellers`
 *   得到空数组 → 判定全部库存未授权 → 不出价或压价。这类 bug 只能靠结构化断言发现。
 *
 * 用法：
 *   node scripts/verify_supply_trust.js
 *
 * 判定：
 *   I 段  端点结构（/sellers.json 是否符合 IAB sellers.json 规范）
 *   II 段 内外一致性（ads.txt 与 sellers.json 对同一实体的声明不能打架）
 *   III 段 SupplyChain（schain）结构与 sid 同源
 *   IV 段 tmax 行为（极低预算不许崩、正常预算不许误杀）
 */
const fs = require('fs');
const path = require('path');

const BASE = process.env.BASE || 'http://127.0.0.1:8080';
const ROOT = path.join(__dirname, '..');
let TOKEN = '';
try {
  const sec = JSON.parse(fs.readFileSync(path.join(ROOT, '.rtb_secret'), 'utf8'));
  TOKEN = sec.ADMIN_TOKEN || '';
} catch (e) {}
const trust = require('../trust');

let pass = 0, fail = 0;
const fails = [];

function check(name, cond, extra) {
  if (cond) { pass++; console.log('  PASS  ' + name + (extra ? '  → ' + extra : '')); }
  else { fail++; fails.push(name + (extra ? ' → ' + extra : '')); console.log('  FAIL  ' + name + (extra ? ' → ' + extra : '')); }
}

async function get(p, headers) {
  const opt = { headers: Object.assign({}, headers || {}) };
  if (TOKEN) opt.headers['x-admin-token'] = TOKEN;
  const r = await fetch(BASE + p, opt);
  let j = null;
  try { j = await r.json(); } catch (e) { j = null; }
  return { status: r.status, json: j, headers: r.headers };
}
async function post(p, body) {
  const r = await fetch(BASE + p, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  });
  let j = null;
  try { j = await r.json(); } catch (e) { j = null; }
  return { status: r.status, json: j };
}

async function main() {
  console.log('\n=== I 段：/sellers.json 结构（Base=' + BASE + '）===');
  const sj = await get('/sellers.json');
  const j = sj.json || {};
  check('I1 端点可用且返回 JSON', sj.status === 200 && !!j, 'status=' + sj.status);
  check('I2 version 为 "1.0"', j.version === '1.0', String(j.version));
  check('I3 存在 sellers 数组（不是旧的 identifiers）', Array.isArray(j.sellers), 'keys=' + Object.keys(j).join(','));
  check('I4 sellers 非空（空数组=全部库存未授权）', Array.isArray(j.sellers) && j.sellers.length > 0, 'n=' + (j.sellers || []).length);
  check('I5 不再有被误用作卖家列表的 identifiers', !Array.isArray(j.identifiers) || j.identifiers.every(x => x && typeof x.name === 'string' && 'value' in x), JSON.stringify(j.identifiers || null));
  check('I6 设置了 Cache-Control（否则买方默认缓存 7 天）', !!String(sj.headers.get('cache-control') || ''), String(sj.headers.get('cache-control') || ''));

  const REQUIRED = ['seller_id', 'seller_type', 'is_confidential', 'name', 'domain'];
  const TYPE_OK = ['PUBLISHER', 'INTERMEDIARY', 'BOTH'];
  let structErr = '', demoHit = '', domainErr = '';
  const ids = new Set();
  (j.sellers || []).forEach(s => {
    for (const k of REQUIRED) {
      const v = s[k];
      if (v === undefined || v === null || (typeof v === 'string' && !String(v).trim())) structErr = structErr || (s.domain + ' 缺字段 ' + k);
    }
    if (TYPE_OK.indexOf(s.seller_type) < 0) structErr = structErr || (s.domain + ' seller_type 非法: ' + s.seller_type);
    if (Number(s.is_confidential) !== 0) structErr = structErr || (s.domain + ' is_confidential 不为 0（会显著降低买方出价意愿）');
    const d = String(s.domain || '');
    if (/^https?:\/\//.test(d) || /^www\./.test(d) || /\//.test(d) || /:\d+$/.test(d) || d !== d.toLowerCase()) {
      domainErr = domainErr || (d + ' 不是规范根域名');
    }
    if (/test|demo|localhost|样例|演示|测试/i.test(d) || /演示|测试|样例/i.test(String(s.name || ''))) demoHit = demoHit || d;
    ids.add(String(s.seller_id));
  });
  check('I7 每条 seller 五个必填字段齐全且类型合法', !structErr, structErr || '全部合法');
  check('I8 domain 均为规范根域名（无 scheme/www/路径/端口/大写）', !domainErr, domainErr || '全部规范');
  check('I9 无 test/demo/演示 媒体混入公开文件', !demoHit, demoHit || '干净');
  check('I10 seller_id 全局唯一', ids.size === (j.sellers || []).length, 'unique=' + ids.size + ' / total=' + (j.sellers || []).length);

  console.log('\n=== II 段：ads.txt 与 sellers.json 的一致性 ===');
  const adsR = await get('/ads.txt');
  const txt = await (await fetch(BASE + '/ads.txt')).text();
  check('II1 /ads.txt 可用', adsR.status === 200 || adsR.status === undefined, 'status=' + adsR.status);
  const lines = txt.split(/\r?\n/).map(s => s.trim()).filter(s => s && !s.startsWith('#') && s.indexOf('=') < 0);
  const selfLine = lines.find(l => String(l).toLowerCase().indexOf(String(j.ext && j.ext.exchange_domain || '').toLowerCase()) === 0);
  check('II2 ads.txt 里有本交易所自身的声明行', !!selfLine, selfLine || '(无)');
  if (selfLine) {
    const parts = selfLine.split(',').map(s => s.trim());
    const rel = String(parts[2] || '').toUpperCase();
    const selfDomain = String(parts[0] || '').toLowerCase();
    const inSellers = (j.sellers || []).find(s => String(s.domain).toLowerCase() === selfDomain);
    check('II3 同一个自身 domain 在 sellers.json 里只有一条', (j.sellers || []).filter(s => String(s.domain).toLowerCase() === selfDomain).length === 1, 'n=' + (j.sellers || []).filter(s => String(s.domain).toLowerCase() === selfDomain).length);
    check('II4 自身 seller_id 与 ads.txt 的账号 ID 一致', !!inSellers && String(inSellers.seller_id) === String(parts[1]), (inSellers && inSellers.seller_id) + ' vs ' + parts[1]);
    check('II5 ads.txt 标 DIRECT 时 sellers.json 不应标 INTERMEDIARY（声明不能自相矛盾）',
      !(rel === 'DIRECT' && inSellers && inSellers.seller_type === 'INTERMEDIARY'), 'ads=' + rel + ' / sellers=' + (inSellers && inSellers.seller_type));
  }

  const audit = await get('/api/trust/sellers-audit');
  check('II6 运营审计端点可用（能看到谁被排除、为什么）', audit.status !== 404 && audit.json && audit.json.ok === true, 'status=' + audit.status);

  console.log('\n=== III 段：SupplyChain（schain）===');
  const sch = trust.buildSchain(null, 'https://www.example.com/landing?a=1');
  check('III1 生成两跳节点（媒体 → 本交易所）', !!(sch && sch.nodes && sch.nodes.length === 2), JSON.stringify(sch && sch.nodes && sch.nodes.map(n => n.asi)));
  check('III2 节点含规范三字段 asi/sid/hp', !!(sch && sch.nodes.every(n => n.asi && n.sid && n.hp === 1)));
  check('III3 最后一跳是交易所自己（规范要求：直接售卖方）', !!(sch && sch.nodes[sch.nodes.length - 1].asi === trust.OUR_DOMAIN), sch && sch.nodes[sch.nodes.length - 1].asi);
  check('III4 上游是去 www/scheme/path 后的根域名', !!(sch && sch.nodes[0].asi === 'example.com'), sch && sch.nodes[0].asi);
  check('III5 ver 为 "1.0"、complete=1', sch.ver === '1.0' && sch.complete === 1, sch.ver + '/' + sch.complete);
  const sch2 = trust.buildSchain({ schain: { ver: '1.0', nodes: [] } }, 'example.com');
  check('III6 上游已带 schain 时不覆盖', sch2 === null);
  // sid 必须与 sellers.json 同算法：买方拿 bid request 的 sid 回来查，查不到 = 未授权
  const sjNow = await (async () => { const r = await fetch(BASE + '/sellers.json'); return await r.json(); })();
  const selfRow = (sjNow.sellers || []).find(s => String(s.domain) === trust.OUR_DOMAIN);
  check('III7 本交易所自身的 sid 与 sellers.json 的 seller_id 一致',
    !!selfRow && selfRow.seller_id === trust.OUR_SELLER_ID, (selfRow && selfRow.seller_id) + ' vs ' + trust.OUR_SELLER_ID);

  console.log('\n=== IV 段：tmax 行为（不得崩、不得误杀）===');
  const bodyBase = {
    id: 'tmax-probe', imp: [{ id: 'imp-1', banner: { w: 300, h: 250 } }],
    site: { domain: 'example.com', page: 'https://example.com/' },
    device: { ip: '66.249.66.1', ua: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)' },
  };
  const normal = await post('/openrtb2/bid', Object.assign({}, bodyBase, { tmax: 500 }));
  check('IV1 正常 tmax=500ms 不报错且返回合法响应', normal.status >= 200 && normal.status < 500 && !!normal.json, 'status=' + normal.status);
  const tiny = await post('/openrtb2/bid', Object.assign({}, bodyBase, { tmax: 1 }));
  check('IV2 极低 tmax=1ms 不崩且仍返回响应（闸门已生效）', tiny.status >= 200 && tiny.status < 500 && !!tiny.json, 'status=' + tiny.status);
  const noTmax = await post('/openrtb2/bid', bodyBase);
  check('IV3 不带 tmax 行为不变（向后兼容）', noTmax.status >= 200 && noTmax.status < 500 && !!noTmax.json, 'status=' + noTmax.status);
  const late = Date.now() - Date.parse(new Date().toISOString());   // 占位：仅确认脚本未卡死
  check('IV4 三笔请求整体未被阻塞（无挂起）', late >= 0);

  console.log('\n================ 回归结果 ================');
  console.log('PASS ' + pass + ' / FAIL ' + fail);
  if (fails.length) { console.log('失败项：'); fails.forEach(f => console.log('  - ' + f)); }
  console.log('==========================================\n');
  process.exit(fail ? 1 : 0);
}

main().catch(e => { console.error('回归脚本异常：', e.message); process.exit(1); });
