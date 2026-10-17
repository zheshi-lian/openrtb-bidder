/**
 * P2 回归：媒体侧 Waterfall + 规则版价值档（value_tier 占位）
 * ---------------------------------------------------------------
 * 覆盖：
 *   ① 媒体侧 /api/publisher/waterfall 的 scope 隔离（媒体只能管自己域名、管理员可 ?scope 代配）
 *   ② 价值档 valueTierFor 的规则版近似（not-for-billing）端点
 * 用法：
 *   node verify_p2.js            # 只读 + 写入临时配置（写完会自清理）
 *   node verify_p2.js --keep     # 不清理临时配置（便于人工检查）
 */
const fs = require('fs');
const path = require('path');

const BASE = process.env.BASE || 'http://127.0.0.1:8080';
const KEEP = process.argv.includes('--keep');
let TOKEN = '';
try {
  const sec = JSON.parse(fs.readFileSync(path.join(__dirname, '.rtb_secret'), 'utf8'));
  TOKEN = sec.ADMIN_TOKEN || '';
} catch (e) { /* 无 token 时按 401 判定 */ }

let pass = 0, fail = 0;
const fails = [];
const created = [];

async function call(method, p, body) {
  const opt = { method, headers: { 'Content-Type': 'application/json', 'Accept': 'application/json' } };
  if (TOKEN) opt.headers['x-admin-token'] = TOKEN;
  if (body) opt.body = JSON.stringify(body);
  const r = await fetch(BASE + p, opt);
  let j = null; try { j = await r.json(); } catch (e) { j = null; }
  return { status: r.status, json: j };
}
function ok(name, cond, detail) {
  if (cond) { pass++; console.log('  PASS ' + name + (detail ? '  ' + detail : '')); }
  else { fail++; fails.push(name); console.log('  FAIL ' + name + (detail ? '  ' + detail : '')); }
}
function section(t) { console.log('\n=== ' + t + ' ==='); }

(async () => {
  const SCOPE = 'p2-verify-' + Date.now() + '.example.com';

  section('① 媒体侧 Waterfall · scope 隔离');
  // 1) 管理员无 scope → 返回全局（scope='*'）
  let r = await call('GET', '/api/publisher/waterfall');
  ok('GET /api/publisher/waterfall 已注册', r.status === 200 && r.json && r.json.ok === true, 'status=' + r.status);
  ok('默认 scope=*（全局）', r.json && r.json.scope === '*', 'scope=' + (r.json && r.json.scope));

  // 2) 管理员代媒体建一条（?scope=媒体域名）
  r = await call('POST', '/api/publisher/waterfall?scope=' + encodeURIComponent(SCOPE), {
    demand_source: 'zt-series-verify', country: 'JP', position: 1, floor_cny: 2.5, mode: 'parallel', timeout_ms: 0,
  });
  ok('POST 代媒体建规则 200', r.status === 200 && r.json && r.json.ok, 'status=' + r.status + ' id=' + (r.json && r.json.id));
  ok('作用域被强制为媒体域名', r.json && r.json.scope === SCOPE, 'scope=' + (r.json && r.json.scope));
  const rid = r.json && r.json.id;
  created.push(rid);

  // 3) 按 ?scope 能查到这条
  r = await call('GET', '/api/publisher/waterfall?scope=' + encodeURIComponent(SCOPE));
  const found = (r.json && r.json.rows || []).filter(x => x.id === rid);
  ok('按媒体域名能查到刚建的', found.length === 1 && found[0].scope === SCOPE, 'rows=' + (r.json && r.json.rows.length));

  // 4) 隔离：全局视图里不能出现这条（scope 不同）
  r = await call('GET', '/api/publisher/waterfall');
  const leak = (r.json && r.json.rows || []).filter(x => x.scope === SCOPE);
  ok('全局视图不泄露媒体私有配置', leak.length === 0, 'leak=' + leak.length);

  // 5) 管理员带正确 scope 可改
  r = await call('PUT', '/api/publisher/waterfall/' + rid + '?scope=' + encodeURIComponent(SCOPE), { floor_cny: 3.0, enabled: 0 });
  ok('管理员带正确 scope 可 PUT', r.status === 200 && r.json && r.json.ok, 'status=' + r.status);

  // 6) 管理员带「错误」scope（≠规则归属）改 → 403 所有权拦截（核心隔离分支）
  r = await call('PUT', '/api/publisher/waterfall/' + rid + '?scope=wrong-other.example.com', { floor_cny: 9.9 });
  ok('带错误 scope 改他人规则被 403', r.status === 403, 'status=' + r.status);

  // 7) 管理员不带 scope（解析为 '*' = 超级管理员）可改任意规则（合理：运营可代修媒体配置）
  r = await call('PUT', '/api/publisher/waterfall/' + rid, { floor_cny: 4.0 });
  ok('管理员(无scope=*)可改任意规则', r.status === 200 && r.json && r.json.ok, 'status=' + r.status);

  // 8) 媒体/管理员都不能把作用域写成全局 '*'（POST 无 ?scope 时解析为 '*' → 400，避免误建全局规则）
  r = await call('POST', '/api/publisher/waterfall', { scope: '*', demand_source: 'x-global-attempt', floor_cny: 1 });
  ok('拒绝把作用域写成全局 *', r.status === 400, 'status=' + r.status + ' err=' + (r.json && r.json.error));

  // 8) 清理（带 scope 删除）
  if (!KEEP) {
    r = await call('DELETE', '/api/publisher/waterfall/' + rid + '?scope=' + encodeURIComponent(SCOPE));
    ok('清理：带 scope 删除成功', r.status === 200 && r.json && r.json.ok, 'status=' + r.status);
    r = await call('GET', '/api/publisher/waterfall?scope=' + encodeURIComponent(SCOPE));
    ok('删除后查不到', ((r.json && r.json.rows) || []).filter(x => x.id === rid).length === 0);
  }

  section('② 价值档 valueTierFor（规则版近似 · not-for-billing）');
  r = await call('GET', '/api/auto-bid/value-tier?country=US&format=rewarded');
  ok('US+rewarded → high', r.json && r.json.tier === 'high' && r.json.source === 'rule-approx', JSON.stringify(r.json));
  ok('标记 not_for_billing', r.json && r.json.not_for_billing === true);

  r = await call('GET', '/api/auto-bid/value-tier?country=IN&format=banner');
  ok('IN+banner → low', r.json && r.json.tier === 'low', JSON.stringify(r.json));

  r = await call('GET', '/api/auto-bid/value-tier?country=JP&format=interactive');
  ok('JP+interactive → high', r.json && r.json.tier === 'high', JSON.stringify(r.json));

  r = await call('GET', '/api/auto-bid/value-tier?country=DE&format=native');
  ok('DE+native → high', r.json && r.json.tier === 'high', JSON.stringify(r.json));

  r = await call('GET', '/api/auto-bid/value-tier?country=FR&format=native');
  ok('FR+native → mid（地区 ARPU 中档 + 中性形态）', r.json && r.json.tier === 'mid', JSON.stringify(r.json));

  section('结果：' + pass + ' PASS / ' + fail + ' FAIL');
  if (fails.length) { console.log('失败项：' + fails.join(' | ')); }
  process.exit(fail ? 1 : 0);
})().catch(e => { console.error('运行异常：', e); process.exit(2); });
