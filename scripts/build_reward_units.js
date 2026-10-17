'use strict';
/* scripts/build_reward_units.js —— 给两个开发者客户建【激励广告位】（看完广告得积分 → 换大模型额度）
 * 用法：node scripts/build_reward_units.js [--apply]
 */
const fs = require('fs');
const path = require('path');
process.env.NODE_ENV = process.env.NODE_ENV || 'development';
const _ep = path.join(__dirname, '..', '.env');
if (fs.existsSync(_ep)) {
  for (const line of fs.readFileSync(_ep, 'utf8').split('\n')) {
    const m = line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)\s*$/);
    if (!m || line.trim().startsWith('#')) continue;
    if (process.env[m[1]] === undefined) process.env[m[1]] = m[2].replace(/^["']|["']$/g, '');
  }
}
const mysql = require('mysql2/promise');
const security = require('../security');
const BASE = process.env.BASE || 'http://127.0.0.1:8080';
const APPLY = process.argv.includes('--apply');

const CLIENTS = [
  { domain: 'aiwriter.demo.app', name: '看激励广告得写作额度' },
  { domain: 'familyhw.demo.app', name: '看激励广告得家庭日历会员' },
];
async function call(p, method, body, token) {
  const h = { 'Content-Type': 'application/json' };
  if (token) h.Authorization = 'Bearer ' + token;
  const r = await fetch(BASE + p, { method: method || 'GET', headers: h, body: body ? JSON.stringify(body) : undefined });
  let j = null; try { j = await r.json(); } catch (e) { j = {}; }
  return { status: r.status, json: j };
}
(async () => {
  const pool = await mysql.createPool({ host: '127.0.0.1', port: 3306, user: 'test', password: process.env.DB_PASSWORD || 'test@fftime', database: 'zhuque', connectionLimit: 4 });
  for (const C of CLIENTS) {
    console.log('=== ' + C.domain + ' ===');
    const [[acc]] = await pool.query("SELECT username FROM accounts WHERE type='publisher' AND scope=?", [C.domain]);
    if (!acc) { console.log('  未找到开发者账号，跳过'); continue; }
    const token = security.issueToken({ username: acc.username, type: 'publisher', scope: C.domain });
    const [[ex]] = await pool.query("SELECT ad_unit_id FROM ad_units WHERE publisher=? AND format='rewarded' AND status=1 ORDER BY id DESC LIMIT 1", [C.domain]);
    if (ex && ex.ad_unit_id) { console.log('  已有激励广告位 ' + ex.ad_unit_id); continue; }
    if (!APPLY) { console.log('  （预演）建 rewarded 广告位「' + C.name + '」'); continue; }
    const [[app]] = await pool.query('SELECT id FROM apps WHERE publisher=? ORDER BY id DESC LIMIT 1', [C.domain]);
    const r = await call('/api/ad-units', 'POST', { name: C.name, format: 'rewarded', floor_cny: 2, publisher: C.domain, app_id: app && app.id }, token);
    console.log('  建激励广告位 ' + r.status + ' ' + JSON.stringify(r.json).slice(0, 200));
    if (r.json && r.json.ad_unit_id) console.log('  -> ad_unit_id=' + r.json.ad_unit_id);
  }
  await pool.end();
})().catch(e => { console.error(e.message); process.exit(1); });
