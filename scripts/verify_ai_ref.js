#!/usr/bin/env node
/**
 * AI 引荐埋点验活：带 ?utm_source=chatgpt 上报 1 个会话，确认能被周报口径命中。
 * 测完按 sid 清理，不污染生产数据。只读 + 自清理。
 * 用法：node scripts/verify_ai_ref.js
 */
'use strict';
const path = require('path');
const fs = require('fs');
const mysql = require('mysql2/promise');

const root = path.resolve(__dirname, '..');
const env = {};
for (const line of fs.readFileSync(path.join(root, '.env'), 'utf8').split(/\r?\n/)) {
  const m = line.match(/^([A-Z_]+)=(.*)$/); if (m) env[m[1]] = m[2].trim();
}
const BASE = process.env.VERIFY_BASE || 'http://localhost:8080';
const AI_REF_SQL = require(path.join(root, 'ai_ref_sources')).SQL_REGEXP;

let pass = 0, fail = 0;
function ok(name, cond, detail) { if (cond) { pass++; console.log('  [PASS] ' + name); } else { fail++; console.log('  [FAIL] ' + name + ' | ' + (detail || '')); } }

// 纯函数断言（不写库）：品牌词归因要能识别，也不能把普通搜索误判成品牌词
const { brandFromRef } = require(path.join(root, 'ai_ref_sources'));
ok('百度品牌词 → brand_search', brandFromRef('https://www.baidu.com/s?wd=AppLink%20%E5%85%8D%E8%B4%B9%E5%B7%A5%E5%85%B7') === 'brand_search');
ok('Google 品牌词 → brand_search', brandFromRef('https://www.google.com/search?q=dellai.xyz') === 'brand_search');
ok('普通搜索不算品牌词', brandFromRef('https://www.baidu.com/s?wd=%E5%A4%A9%E6%B0%94') === '');
ok('AI 来源不走品牌词分支', brandFromRef('https://chatgpt.com/') === '');

(async () => {
  const pool = await mysql.createPool({ host: env.DB_HOST || '127.0.0.1', port: +(env.DB_PORT || 3306), user: env.DB_USER, password: env.DB_PASSWORD, database: env.DB_NAME, waitForConnections: true });

  const tag = 'airef_verify_' + Date.now();
  const sid = 's_' + tag;
  await pool.query('DELETE FROM app_event WHERE sid=?', [sid]);

  const cfg = await (await fetch(BASE + '/api/apps/telemetry/config?domain=dellai.xyz&app=home')).json();
  ok('拿到 publishable_key', !!cfg.publishable_key, String(cfg.publishable_key || '').slice(0, 10));

  const ua = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36';
  const resp = await fetch(BASE + '/api/apps/telemetry/events', {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'user-agent': ua },
    body: JSON.stringify({
      key: cfg.publishable_key, app: 'home', sid: sid,
      utm: { utm_source: 'chatgpt', utm_medium: 'ai_referral', utm_campaign: tag, utm_content: 'verify-ai-ref' },
      landing: '/home.html', ft_ref: 'https://chatgpt.com/', ft_ts: Date.now(),
      events: [{ event: 'page_view', path: '/home.html?utm_source=chatgpt', ref: 'https://chatgpt.com/', props: {} }]
    })
  });
  const ev = await resp.json();
  ok('上报受理', !!(ev && ev.ok && ev.accepted >= 1), JSON.stringify(ev));

  const [[r]] = await pool.query(
    "SELECT COUNT(DISTINCT sid) n, " +
    "COUNT(DISTINCT CASE WHEN ref REGEXP ? OR utm_source REGEXP ? THEN sid END) ai_n, " +
    "COUNT(DISTINCT sid) total " +
    "FROM app_event WHERE sid=?",
    [AI_REF_SQL, AI_REF_SQL, sid]);
  ok('会话被计入', !!(r && r.n === 1), JSON.stringify(r));
  ok('被周报口径命中为 AI', !!(r && r.ai_n === 1), JSON.stringify(r));

  const [rows] = await pool.query('SELECT utm_source, utm_medium, traffic_class FROM app_event WHERE sid=?', [sid]);
  ok('utm_source 落库为 chatgpt', rows.length > 0 && rows.every(x => x.utm_source === 'chatgpt'), JSON.stringify(rows[0] || {}));
  ok('UA 判为 human（非 bot）', rows.length > 0 && rows[0].traffic_class === 'human', rows[0] && rows[0].traffic_class);

  await pool.query('DELETE FROM app_event WHERE sid=?', [sid]);
  const [[after]] = await pool.query('SELECT COUNT(*) n FROM app_event WHERE sid=?', [sid]);
  ok('测试数据已清理', after && after.n === 0);
  console.log('\n==== ' + pass + ' PASS / ' + fail + ' FAIL ====');
  await pool.end();
  process.exit(fail ? 1 : 0);
})().catch(e => { console.error('[error]', e.message); process.exit(1); });
