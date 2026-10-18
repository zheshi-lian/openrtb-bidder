/* verify_new_routes.js —— 验证本轮补齐的后端路由
 *
 * 覆盖：
 *   K 模块 SMB 事件库：packs / types / ingest / events / daily / resolve
 *   F 模块 OSINT：fetch-log
 *   C 模块交付引擎：guarantee/claim/:campaignId
 */
'use strict';
const fs = require('fs');
const path = require('path');

const SEC = JSON.parse(fs.readFileSync(path.join(__dirname, '..', '.rtb_secret'), 'utf8'));
const H = { 'Content-Type': 'application/json', Authorization: 'Bearer ' + SEC.ADMIN_TOKEN };
const BASE = process.argv[2] || 'http://127.0.0.1:8080';

let pass = 0, fail = 0;
const ok = (c, m, d) => { if (c) { pass++; console.log('  PASS ' + m); } else { fail++; console.log('  FAIL ' + m + '  → ' + JSON.stringify(d).slice(0, 200)); } };

async function call(method, p, body) {
  try {
    const r = await fetch(BASE + p, { method, headers: H, body: body === undefined ? undefined : JSON.stringify(body) });
    const t = await r.text();
    let j = null;
    try { j = JSON.parse(t); } catch (e) { }
    return { status: r.status, json: j, raw: t.slice(0, 120), isJson: /^[\{\[]/.test(t.trim()) };
  } catch (e) { return { status: 0, json: null, raw: e.message, isJson: false }; }
}

(async function main() {
  console.log('═'.repeat(70));
  console.log('新增路由验证  base=' + BASE);
  console.log('═'.repeat(70));

  console.log('\n[K] SMB 龙虾主机事件库');
  const packs = await call('GET', '/api/smb-event/packs');
  ok(packs.status === 200 && Array.isArray(packs.json) && packs.json.length >= 3
    && packs.json.every((p) => p.hardware && p.models.length && p.acceptance && p.price_cny > 0),
    'GET /api/smb-event/packs 返回合规场景包数组', packs.json || packs.raw);

  // EVENT_TYPES 是字典（事件类型码 → {name,severity,model,pack,sec_per_event}），
  // 不是数组 —— 断言按"非空对象或非空数组"判定，避免把正确实现判成失败。
  const types = await call('GET', '/api/smb-event/types');
  const typesOk = types.status === 200 && types.json && (
    (Array.isArray(types.json) && types.json.length > 0) ||
    (!Array.isArray(types.json) && Object.keys(types.json).length > 0));
  ok(typesOk, 'GET /api/smb-event/types 返回事件类型字典', types.json || types.raw);

  const bad = await call('POST', '/api/smb-event/ingest', { customer: 'verify-lobster-route', event_type: 'not_a_type' });
  ok(bad.status === 200 && bad.json && bad.json.ok === false && bad.json.reason === 'UNKNOWN_EVENT_TYPE',
    'POST /api/smb-event/ingest 未知类型被拒', bad.json || bad.raw);

  const CUST = 'verify-lobster-route';
  const day = new Date().toISOString().slice(0, 10);
  const ing = await call('POST', '/api/smb-event/ingest', {
    customer: CUST, pack_code: 'store_basic', event_type: 'night_intrusion',
    occurred_at: day + ' 22:30', camera: 'cam-1', valid: true,
  });
  ok(ing.status === 200 && ing.json && ing.json.ok === true,
    'POST /api/smb-event/ingest 正常写入', ing.json || ing.raw);

  const evs = await call('GET', '/api/smb-event/events?customer=' + CUST + '&all=1&limit=200');
  ok(evs.status === 200 && Array.isArray(evs.json),
    'GET /api/smb-event/events?all=1 返回数组', evs.json || evs.raw);

  const dr = await call('POST', '/api/smb-event/daily', { customer: CUST, date: day });
  ok(dr.status === 200 && dr.json && (dr.json.ok === true || !!dr.json.date),
    'POST /api/smb-event/daily 生成日报', dr.json || dr.raw);

  const ids = (Array.isArray(evs.json) ? evs.json : []).map((e) => e.id).filter(Boolean);
  if (ids.length) {
    const rs = await call('POST', '/api/smb-event/resolve', { customer: CUST, event_id: ids[0], note: '已整改' });
    ok(rs.status === 200 && rs.json && (rs.json.ok === true || !!rs.json.reason),
      'POST /api/smb-event/resolve 闭环', rs.json || rs.raw);
  } else {
    console.log('  SKIP resolve（无事件 id）');
  }

  console.log('\n[F] OSINT 抓取溯源日志');
  const fl = await call('GET', '/api/osint/fetch-log?limit=10');
  ok(fl.status === 200 && Array.isArray(fl.json), 'GET /api/osint/fetch-log 返回数组', fl.json || fl.raw);

  console.log('\n[C] 交付引擎赔付');
  const cl = await call('POST', '/api/delivery/guarantee/claim/1', {});
  ok(cl.status === 200 && cl.json && (cl.json.ok === true || !!cl.json.reason),
    'POST /api/delivery/guarantee/claim/:id 有明确返回', cl.json || cl.raw);

  console.log('\n' + '═'.repeat(70));
  console.log('结果: %d PASS / %d FAIL', pass, fail);
  console.log('═'.repeat(70));
  process.exit(fail ? 1 : 0);
})();
