'use strict';
/** 供给侧诊断运行时回归：必须返回 ok，且流量漏斗字段齐全（2026-12-06 TDZ 事故防复发）。 */
const fs = require('fs');
const path = require('path');
const env = fs.readFileSync(path.join(__dirname, '..', '.env'), 'utf8');
const line = env.split('\n').find(x => x.startsWith('ADMIN_TOKEN=')) || '';
const token = line.split('=').slice(1).join('=').trim();
const BASE = process.env.BASE || 'http://localhost:8080';
let pass = 0, fail = 0;
function ok(n, c, d) { if (c) { pass++; console.log('OK   ' + n); } else { fail++; console.log('FAIL ' + n + (d ? ' — ' + d : '')); } }
(async () => {
  if (!token) throw new Error('ADMIN_TOKEN missing in .env');
  const adv = encodeURIComponent('星座');
  const r = await fetch(BASE + '/api/advertiser/supply-quality?days=7&advertiser=' + adv, {
    headers: { Authorization: 'Bearer ' + token },
  }).then(x => x.json());
  const s = r && r.supply_diagnosis;
  ok('诊断返回 ok（无运行时异常）', !!(s && s.ok), s && s.reason);
  if (!s || !s.ok) { console.log('---- ' + pass + ' PASS / ' + fail + ' FAIL ----'); process.exit(1); }
  ok('流量漏斗字段齐全', ['requests', 'wins', 'fill_rate', 'requests_per_day', 'category_overlap', 'top_request_day_share']
    .every(k => s[k] !== undefined), JSON.stringify(Object.keys(s)));
  ok('请求数为非负整数', Number(s.requests) >= 0 && Number.isFinite(Number(s.requests)), String(s.requests));
  ok('填充率在 0–100 之间', Number(s.fill_rate) >= 0 && Number(s.fill_rate) <= 100, String(s.fill_rate));
  ok('结论与下一步非空', !!s.verdict && Array.isArray(s.how) && s.how.length > 0);
  console.log('---- ' + pass + ' PASS / ' + fail + ' FAIL ----');
  process.exit(fail ? 1 : 0);
})().catch(e => { console.error('ERR', e.message); process.exit(1); });
