/**
 * P0/P1 交付验收回归（2026-10-19）
 * ---------------------------------------------------------------
 * 覆盖本轮交付：
 *   ① eCPM′ 排序开关            GET  /api/delivery/status（rank 与 .env 一致；默认 shadow 只算不选）
 *   ② 填充率实时监控            GET  /api/reports/fillrate（admin 全站 / 媒体 api_key 自域 / 未授权 401）
 *   ③ 建计划前置合规预检        POST /api/campaign（违规 400 COMPLIANCE_BLOCKED / 干净放行 / 管理员 override）
 *   ④ Bid Landscape             GET  /api/advertiser/bid-landscape
 *   ⑤ 动态底价建议              GET  /api/publisher/floor-suggest
 *   ⑥ 心跳熔断可视              GET  /api/network/ecpm-compare（每行含 breaker 字段）
 *   ⑦ 创意胜出再生成            POST /api/creative-auto/regen-winners（有守卫：无数据/无胜出 不 500）
 *   ⑧ 清理：marketing-agent 不再含坏死 checkCompliance 片段
 *   ⑨ 纯函数单测：compliance_preflight / delivery_engine DF(tROAS)（进程内 require，不依赖服务器）
 *
 * 用法：
 *   node verify_p0_release.js          # 只读 + 违规拦截（不落库）；含 DB 读断言
 *   node verify_p0_release.js --write  # 追加：干净建计划 → compliance_score 落库断言 → 驳回清理
 *
 * 环境：NODE_ENV 默认 development（脚本自建 mysql 连接用 test/test@fftime/zhuque）。
 */
process.env.NODE_ENV = process.env.NODE_ENV || 'development';
const fs = require('fs');
const path = require('path');
const mysql = require('mysql2/promise');

const BASE = process.env.BASE || 'http://127.0.0.1:8080';
const WRITE = process.argv.includes('--write');

let ADMIN_TOKEN = '';
try { ADMIN_TOKEN = (JSON.parse(fs.readFileSync(path.join(__dirname, '.rtb_secret'), 'utf8')) || {}).ADMIN_TOKEN || ''; } catch (e) {}
let PUB_API_KEY = '';
let PRIME_RANK_ON = false;
try {
  const env = fs.readFileSync(path.join(__dirname, '.env'), 'utf8');
  const m = env.match(/^PUB_API_KEY=(.+)$/m);
  PUB_API_KEY = m ? m[1].trim() : '';
  const pr = env.match(/^ECPM_PRIME_RANK\s*=\s*(\d+)\s*$/m);
  PRIME_RANK_ON = !!(pr && pr[1] === '1');
} catch (e) {}

let pass = 0, fail = 0; const fails = [];
const ok = (name, cond, extra) => {
  if (cond) { pass++; console.log('  PASS ' + name + (extra ? '  ' + extra : '')); }
  else { fail++; fails.push(name); console.log('  FAIL ' + name + (extra ? '  ' + extra : '')); }
};
async function call(method, p, body, headers) {
  // headers === undefined → 默认用静态 ADMIN_TOKEN；显式传入 → 只用传入的头（便于测「无鉴权 401」）
  const h = (headers === undefined)
    ? { 'Content-Type': 'application/json', 'x-admin-token': ADMIN_TOKEN }
    : Object.assign({ 'Content-Type': 'application/json' }, headers);
  const opt = { method, headers: h };
  if (body) opt.body = JSON.stringify(body);
  try {
    const r = await fetch(BASE + p, opt);
    let j = null; try { j = await r.json(); } catch (e) {}
    return { status: r.status, json: j };
  } catch (e) { return { status: -1, json: null, err: e.message }; }
}

(async () => {
  console.log('=== P0/P1 交付验收回归 ===  BASE=' + BASE + '  --write=' + WRITE);
  const db = await mysql.createConnection({ host: '127.0.0.1', port: 3306, user: 'test', password: 'test@fftime', database: 'zhuque' });

  // 【2026-11-02 修】.env 的 PUB_API_KEY 会随密钥轮换失效（本次实测已不在 publishers 表）——
  //   媒体侧夹具 key 改为从 DB 动态取现役 dellai.xyz 的 api_key，.env 值仅作 DB 不可用时的兜底。
  try {
    const [pk] = await db.query("SELECT api_key FROM publishers WHERE domain='dellai.xyz' AND api_key<>'' LIMIT 1");
    if (pk && pk[0] && pk[0].api_key) PUB_API_KEY = pk[0].api_key;
  } catch (e) { /* DB 不可用时沿用 .env 值 */ }

  // 管理员登录（requireAdmin 动作如「驳回」需要账号令牌，静态 ADMIN_TOKEN 不够）
  // 【2026-11-02 修】密码 admin123 是早期夹具——现役测试管理员口令 123456789（可用 env ADMIN_PASSWORD 覆盖）。
  let BEARER = '';
  try {
    const r = await call('POST', '/api/account/login', { username: 'admin', password: process.env.ADMIN_PASSWORD || '123456789' });
    BEARER = (r.json && (r.json.token || r.json.access_token)) || '';
    ok('管理员登录（/api/account/login）', r.status === 200 && !!BEARER, 'status=' + r.status);
  } catch (e) { ok('管理员登录', false, e.message); }
  const AUTH = { Authorization: 'Bearer ' + BEARER };

  // ① eCPM′ 排序开关（默认 shadow：只算不选，避免污染价格发现/训练数据）
  console.log('\n[1] eCPM′ 排序开关（P0-1）');
  {
    const r = await call('GET', '/api/delivery/status', null, AUTH);
    const j = r.json || {};
    ok('/api/delivery/status 可用', r.status === 200, 'status=' + r.status);
    ok('rank 与 .env 开关一致（默认 0=shadow 只算不选）', !!(j.on && j.on.rank === PRIME_RANK_ON), JSON.stringify(j.on));
    ok('mode 与 rank 一致（' + (PRIME_RANK_ON ? 'active' : 'shadow') + '）',
      PRIME_RANK_ON ? /active/.test(String(j.mode || '')) : /shadow/.test(String(j.mode || '')), String(j.mode || ''));
  }

  // ② 填充率监控
  console.log('\n[2] 填充率实时监控（P0-2）');
  let adminFill = null;
  {
    const r = await call('GET', '/api/reports/fillrate?hours=24', null, AUTH);
    adminFill = r.json;
    ok('/api/reports/fillrate 已注册可用', r.status === 200 && r.json && r.json.ok === true, 'status=' + r.status);
    const j = r.json || {};
    ok('24h 桶序列非空且连续', Array.isArray(j.buckets) && j.buckets.length >= 24, 'buckets=' + (j.buckets || []).length);
    ok('summary 含 requests/wins/fill_rate', j.summary && Number.isFinite(j.summary.requests) && Number.isFinite(j.summary.wins), JSON.stringify(j.summary && j.summary.alert));
    ok('管理员视角含 by_domain', Array.isArray(j.by_domain));
    const b0 = (j.buckets || [])[0] || {};
    ok('桶字段完整（t/requests/wins/fill_rate）', typeof b0.t === 'string' && 'requests' in b0 && 'wins' in b0 && 'fill_rate' in b0, b0.t);
  }
  {
    const r = await call('GET', '/api/reports/fillrate', null, {});   // 显式空头：模拟未授权
    ok('未授权返回 401', r.status === 401, 'status=' + r.status);
  }
  if (PUB_API_KEY) {
    const r = await call('GET', '/api/reports/fillrate?hours=24', null, { 'X-Api-Key': PUB_API_KEY });
    const j = r.json || {};
    ok('媒体 api_key 自域可见（200）', r.status === 200 && j.ok === true, 'status=' + r.status + ' domain=' + (j.scope && j.scope.domain));
    ok('媒体视角不泄露全站 by_domain', !j.by_domain);
  } else { ok('PUB_API_KEY 存在（.env）', false, '缺失'); }

  // ③ 建计划前置合规预检
  console.log('\n[3] 建计划前置合规预检（P0-3）');
  const blockedName = 'P0VERIFY-blocked-' + Date.now();
  {
    const r = await call('POST', '/api/campaign', {
      name: blockedName, app_category: 'game', creative_html: '<div>澳门博彩 六合彩必赢 立即押注</div>',
      landing_url: 'https://example.com/lp', budget_cny: 100, target_cpm_cny: 5,
    }, AUTH);
    const j = r.json || {};
    ok('违规素材被拦截（400）', r.status === 400, 'status=' + r.status);
    ok('返回 COMPLIANCE_BLOCKED + 得分', j.code === 'COMPLIANCE_BLOCKED' && j.compliance && j.compliance.score < 60, JSON.stringify(j.compliance && j.compliance.issues));
    const [[row]] = await db.query('SELECT COUNT(*) n FROM adv_campaign WHERE name=?', [blockedName]);
    ok('被拦截计划未落库', Number(row.n) === 0, 'rows=' + row.n);
  }
  let passId = 0;
  if (WRITE) {
    const passName = 'P0VERIFY-pass-' + Date.now();
    {
      const r = await call('POST', '/api/campaign', {
        name: passName, app_category: 'utility', creative_html: '<div style="color:#333">每日记账 · 数据本地加密 · 免费使用</div>',
        landing_url: 'https://example.com/download', budget_cny: 100, target_cpm_cny: 5,
      }, AUTH);
      const j = r.json || {};
      passId = Number(j.id) || 0;
      ok('干净素材放行（200）', r.status === 200 && j.ok === true, 'status=' + r.status + ' id=' + passId);
      ok('响应携带合规得分 100', j.compliance && j.compliance.score === 100, JSON.stringify(j.compliance && { score: j.compliance.score }));
      if (passId) {
        const [[row]] = await db.query('SELECT compliance_score, review_status FROM adv_campaign WHERE id=?', [passId]);
        ok('compliance_score 已落库', row && Number(row.compliance_score) === 100, JSON.stringify(row));
        const rr = await call('PUT', '/api/campaign/' + passId + '/reject', { note: 'P0 验收自检计划：预检通过后清理' }, AUTH);
        ok('验收计划已驳回清理', rr.status === 200 && rr.json && rr.json.review_status === 'rejected', 'status=' + rr.status);
      }
    }
    const ovName = 'P0VERIFY-override-' + Date.now();
    {
      const r = await call('POST', '/api/campaign', {
        name: ovName, app_category: 'game', creative_html: '<div>六合彩 押注</div>', landing_url: 'https://example.com/x',
        budget_cny: 100, target_cpm_cny: 5, compliance_override: true,
      }, AUTH);
      const j = r.json || {};
      ok('管理员 override 可放行（审计留痕）', r.status === 200 && j.compliance && j.compliance.overridden === true, 'status=' + r.status);
      const oid = Number(j.id) || 0;
      if (oid) {
        await call('PUT', '/api/campaign/' + oid + '/reject', { note: 'P0 验收：override 自检计划清理' }, AUTH);
        await db.query("UPDATE adv_campaign SET review_status='rejected' WHERE id=?", [oid]);
      }
    }
  } else { console.log('  (skip) 干净建计划/落库/override —— 需 --write'); }

  // ④ Bid Landscape
  console.log('\n[4] Bid Landscape（P1-6）');
  {
    const r = await call('GET', '/api/advertiser/bid-landscape?days=30', null, AUTH);
    const j = r.json || {};
    ok('/api/advertiser/bid-landscape 可用', r.status === 200 && j.ok === true, 'status=' + r.status);
    ok('返回样本量/曲线/分位/建议', Number.isFinite(j.sample_size) && Array.isArray(j.curve) && j.curve.length === 10 && !!j.percentiles && !!j.suggested,
      'n=' + j.sample_size + ' p50=' + (j.percentiles && j.percentiles.p50));
  }

  // ⑤ 动态底价建议
  console.log('\n[5] 动态底价建议（P1-8）');
  if (PUB_API_KEY) {
    const r = await call('GET', '/api/publisher/floor-suggest', null, { 'X-Api-Key': PUB_API_KEY });
    const j = r.json || {};
    ok('/api/publisher/floor-suggest 可用', r.status === 200 && j.ok === true, 'status=' + r.status + ' source=' + j.source);
    ok('返回建议底价与对照口径（只读）', 'suggested_floor_cny' in j && !!j.comparator && /只读/.test(String(j.applied_note || '')), 'floor=' + j.suggested_floor_cny);
  }

  // ⑥ 熔断可视
  console.log('\n[6] Network 熔断可视（P1-8）');
  {
    const r = await call('GET', '/api/network/ecpm-compare?days=7', null, AUTH);
    const j = r.json || {};
    ok('/api/network/ecpm-compare 可用（回归）', r.status === 200 && Array.isArray(j.rows), 'status=' + r.status);
    ok('每行含 breaker 字段', (j.rows || []).every(x => 'breaker' in x), (j.rows || []).slice(0, 3).map(x => x.partner + ':' + x.breaker).join(','));
  }

  // ⑦ 创意胜出再生成（守卫路径）
  console.log('\n[7] 创意胜出再生成（P1-7）');
  {
    const r = await call('POST', '/api/creative-auto/regen-winners', { campaign_id: 1, dry_run: true }, AUTH);
    ok('端点存在且不 404/500', r.status === 200 || r.status === 400, 'status=' + r.status);
    const j = r.json || {};
    ok('无数据时不编造生成（0 条或明确 NO_WINNER_YET）', r.status === 200 ? (j.regenerated === 0 || j.dry_run === true) : j.error === 'NO_WINNER_YET', JSON.stringify(j.message || j.error || ''));
  }

  // ⑧ marketing-agent 清理
  console.log('\n[8] marketing-agent 污染清理（P0-4）');
  for (const f of ['index.js', 'scripts/train_ctr.js']) {
    const p = path.join(__dirname, '..', 'marketing-agent', f);
    try {
      const s = fs.readFileSync(p, 'utf8');
      const firstLine = s.split(/\r?\n/)[0].trim();
      ok(f + ' 头部为原始代码（不再被坏死片段劫持）', firstLine === "'use strict';" && !s.includes('checkCompliance') && !s.includes('dashscope'), 'first=' + firstLine);
    } catch (e) { ok(f + ' 可读', false, e.message); }
  }

  // ⑨ 纯函数单测（不依赖服务器）
  console.log('\n[9] 纯函数单测（预检 / DF tROAS）');
  {
    const pf = require('./compliance_preflight');
    const clean = pf.preflight({ title: '记账本', html: '<div>本地加密</div>', landing_url: 'https://example.com' });
    const bad = pf.preflight({ title: '六合彩必赢', html: '押注', landing_url: 'https://example.com' });
    ok('预检：干净=100 / 违规<60 拦截', clean.score === 100 && clean.ok && bad.ok === false && bad.score < 60, 'clean=' + clean.score + ' bad=' + bad.score);
    const de = require('./delivery_engine');
    const over = de.deliveryFactor({ budgetMicros: 1e8, spentMicros: 4e7, elapsedFrac: .5, targetRoas: 1.5, actualRoas: 2.25, hasMmp: true });
    const under = de.deliveryFactor({ budgetMicros: 1e8, spentMicros: 4e7, elapsedFrac: .5, targetRoas: 1.5, actualRoas: 1.0, hasMmp: true });
    ok('DF：tROAS 超目标加权 / 不达标降权', over.parts.costHit_mode === 'roas' && over.parts.costHit > 0.65 && under.parts.costHit < 0.25,
      'over=' + over.parts.costHit + ' under=' + under.parts.costHit);
  }

  await db.end();
  console.log('\nRESULT: pass=' + pass + ' fail=' + fail + (fail ? ('  FAILS=' + fails.join(' | ')) : ''));
  process.exit(fail ? 1 : 0);
})().catch(e => { console.error('FATAL', e); process.exit(1); });
