/**
 * verify_creative_lib_p2.js —— P2 素材管理模块回归
 * 覆盖：P2-4 规格 SSOT（/api/creative-lib/spec + spec-check + POST 真拦）
 *      P2-8 asset-usage ?fmt=（同一支素材在不同位结论不同）
 *      P2-5 素材组 Creative Sets（建组/同名拒/挂计划/改成员/删组不删素材）
 * 用法：NODE_ENV=production TRUST_PROXY_HOPS=1 node scripts/verify_creative_lib_p2.js
 */
const mysql = require('mysql2/promise');
const security = require('../security');
const BASE = 'http://localhost:8080';
const U = 'p2_check_tmp@tmp.dev', P = 'P2#2026tmp', S = 'p2-check-tmp';
let pass = 0, fail = 0;
const log = (ok, name, detail) => { ok ? pass++ : fail++; console.log((ok ? '  PASS ' : '  FAIL ') + name + (detail ? (' — ' + detail) : '')); };
async function api(method, path, body, token) {
  const r = await fetch(BASE + path, {
    method, headers: Object.assign({ 'Content-Type': 'application/json' }, token ? { Authorization: 'Bearer ' + token } : {}),
    body: body ? JSON.stringify(body) : undefined,
  });
  const t = await r.text(); let d; try { d = JSON.parse(t); } catch (e) { d = t; }
  return { status: r.status, data: d };
}
(async function () {
  const pool = await mysql.createPool({ host: '127.0.0.1', port: 3306, user: 'test', password: 'test@fftime', database: 'zhuque', connectionLimit: 2 });
  await pool.query('DELETE FROM accounts WHERE username=?', [U]);
  const [r] = await pool.query("INSERT INTO accounts (username,pass_hash,type,scope,display,status,account_code) VALUES (?,?, 'advertiser', ?, ?, 1, ?)",
    [U, security.hashPwd(P), S, S, 'P2' + Date.now() % 100000]);
  const accId = r.insertId;
  const lr = await api('POST', '/api/account/login', { username: U, password: P, type: 'advertiser' });
  const T = lr.data.token; if (!T) { console.log('LOGIN FAIL', JSON.stringify(lr.data).slice(0, 160)); return; }

  // ── P2-4 规格 SSOT ──
  const spec = await api('GET', '/api/creative-lib/spec', null, T);
  const fmts = (spec.data && spec.data.formats) || {};
  log(spec.status === 200 && !!fmts.banner && fmts.banner.max_kb === 500, 'spec 端点返回规格表', JSON.stringify(fmts.banner));
  const chk = await api('POST', '/api/creative-lib/spec-check', { format: 'banner', width: 999, height: 999, file_size_kb: 900 }, T);
  log(chk.status === 200 && (chk.data.errors || []).length >= 2, 'spec-check 报出尺寸与体积错误', JSON.stringify(chk.data.errors));
  const chk2 = await api('POST', '/api/creative-lib/spec-check', { format: 'banner', width: 320, height: 50, file_size_kb: 10 }, T);
  log(chk2.status === 200 && !(chk2.data.errors || []).length, '合规输入无 error（只有落地页类 warn）', JSON.stringify(chk2.data.errors));
  const bad = await api('POST', '/api/creatives', { advertiser: S, format: 'banner', type: 'html', title: 'T', content: '<div>x</div>', landing_url: 'https://a.com', width: 999, height: 999, creative_status: 'approved' }, T);
  log(bad.status === 400 && /尺寸/.test(bad.data.error || ''), 'POST 真的拦下不合规格素材（与前端同源）', bad.data.error);
  const moji = await api('POST', '/api/creatives', { advertiser: S, format: 'banner', type: 'html', title: '乱码\uFFFD\uFFFD标题', content: '<div>x</div>', landing_url: 'https://a.com', creative_status: 'approved' }, T);
  log(moji.status === 400 && /U\+FFFD/.test(moji.data.error || ''), 'POST 拒收 U+FFFD 乱码标题（GBK 事故闸）', moji.data.error);

  // ── P2-8 asset-usage ?fmt= ──
  const good = await api('POST', '/api/creatives', { advertiser: S, format: 'banner', type: 'html', title: '合规banner', content: '<div style="padding:8px">买它</div>', landing_url: 'https://a.com', width: 320, height: 50, creative_status: 'approved' }, T);
  const gid = good.data.id;
  const u1 = await api('GET', '/api/creative-lib/asset-usage?fmt=banner', null, T);
  const it1 = ((u1.data && u1.data.items) || []).find(x => x.id === gid);
  const u2 = await api('GET', '/api/creative-lib/asset-usage?fmt=ai_result', null, T);
  const it2 = ((u2.data && u2.data.items) || []).find(x => x.id === gid);
  log(!!it1 && it1.contributes === 'full', '?fmt=banner → 投放素材本体', it1 && it1.contributes);
  log(!!it2 && it2.contributes === 'fields', '?fmt=ai_result → 贡献文案（同一支素材结论不同）', it2 && it2.contributes);
  log(u2.data.judged_by === 'ai_result', '回显判定所用形态 judged_by', String(u2.data.judged_by));

  // ── 激励位徽标同口径（rewarded：视频源=full，纯文案=fields）──
  // 之前 rewarded 落到 type==='html' 判定，type=video 的激励素材被标「不投放」、
  // 实际却在激励位有真实曝光/转化 —— 徽标与投放自相矛盾。
  const rv = await api('POST', '/api/creatives', { advertiser: S, format: 'rewarded', type: 'video', title: '激励视频素材', media_url: 'https://cdn.example.com/rw.mp4', duration_sec: 15, creative_status: 'approved' }, T);
  const rvId = rv.data && rv.data.id;
  const u3 = await api('GET', '/api/creative-lib/asset-usage?fmt=rewarded', null, T);
  const it3 = ((u3.data && u3.data.items) || []).find(x => x.id === rvId);
  log(!!it3 && it3.contributes === 'full' && it3.reason === 'rewarded_video', '?fmt=rewarded 视频源 → 投放素材本体（与 pickCreative 同口径）', it3 && (it3.contributes + '/' + it3.reason));
  const rc = await api('POST', '/api/creatives', { advertiser: S, format: 'rewarded', type: 'html', title: '只有文案的激励素材', content: '看完解锁星盘相位', landing_url: 'https://a.com', creative_status: 'approved' }, T);
  const rcId = rc.data && rc.data.id;
  const u4 = await api('GET', '/api/creative-lib/asset-usage?fmt=rewarded', null, T);
  const it4 = ((u4.data && u4.data.items) || []).find(x => x.id === rcId);
  log(!!it4 && it4.contributes === 'fields' && it4.reason === 'rewarded_copy', '?fmt=rewarded 纯文案 → 贡献文案（兜底视频+标题，仍归因）', it4 && (it4.contributes + '/' + it4.reason));

  // ── P2-5 素材组 ──
  const g2 = await api('POST', '/api/creatives', { advertiser: S, format: 'banner', type: 'html', title: '合规banner2', content: '<div style="padding:8px">买它2</div>', landing_url: 'https://a.com', width: 300, height: 250, creative_status: 'approved' }, T);
  const ids = [gid, g2.data.id].filter(Boolean);
  const cs = await api('POST', '/api/creative-lib/sets', { name: 'P2测试组', creative_ids: ids }, T);
  const setId = cs.data && cs.data.id;
  log(cs.status === 200 && !!setId, '建组成功', JSON.stringify(cs.data));
  const dup = await api('POST', '/api/creative-lib/sets', { name: 'P2测试组', creative_ids: ids }, T);
  log(dup.status === 400 && /同名/.test(dup.data.error || ''), '同名组被拒（不静默建重复组）', dup.data.error);
  const ls = await api('GET', '/api/creative-lib/sets', null, T);
  const s0 = ((ls.data && ls.data.sets) || []).find(x => x.id === setId);
  log(!!s0 && s0.count === ids.length && s0.servable === ids.length, '组列表含成员数与已审数', s0 && (s0.count + '/' + s0.servable));
  const camp = await api('POST', '/api/campaign', { advertiser: S, name: 'P2测试计划', app_category: 'all', target_cpm: 5, creative_html: '<div>x</div>', budget: 1000 }, T);
  const cid = (camp.data && (camp.data.id || camp.data.campaign_id)) || 0;
  if (cid) {
    const at = await api('POST', '/api/creative-lib/sets/' + setId + '/attach', { campaign_id: cid, mode: 'replace' }, T);
    log(at.status === 200 && at.data.attached === ids.length, '整组挂到计划（replace）', JSON.stringify(at.data));
    const us = await api('GET', '/api/creative-lib/usage', null, T);
    const gu = (us.data && us.data.usage && us.data.usage[gid]) || {};
    log((gu.campaigns || []).indexOf(Number(cid)) >= 0, '复用图谱数据：素材已关联该计划', JSON.stringify(gu.campaigns));
    const ls2 = await api('GET', '/api/creative-lib/sets', null, T);
    const s1 = ((ls2.data && ls2.data.sets) || []).find(x => x.id === setId);
    log((s1.campaigns || []).indexOf(Number(cid)) >= 0, '组列表显示被哪些计划引用', JSON.stringify(s1.campaigns));
    await pool.query('DELETE FROM campaign_creative WHERE campaign_id=?', [cid]);
    await pool.query('DELETE FROM adv_campaign WHERE id=?', [cid]);
  } else log(false, '建计划失败，跳过挂载用例', JSON.stringify(camp.data).slice(0, 120));
  const rm = await api('POST', '/api/creative-lib/sets/' + setId + '/items', { creative_ids: [gid], mode: 'replace' }, T);
  log(rm.status === 200 && rm.data.members === 1, 'replace 改组成员', JSON.stringify(rm.data));
  const dl = await api('DELETE', '/api/creative-lib/sets/' + setId, null, T);
  log(dl.status === 200, '删组（不删素材）', JSON.stringify(dl.data));
  const left = await api('GET', '/api/creatives', null, T);
  log(((left.data) || []).length >= 2, '删组后素材仍在', 'n=' + ((left.data) || []).length);

  for (const id of ids) await api('DELETE', '/api/creatives/' + id, null, T);
  await pool.query('DELETE FROM accounts WHERE id=?', [accId]);
  console.log('\n  ' + pass + ' PASS / ' + fail + ' FAIL');
  await pool.end();
  process.exit(fail ? 1 : 0);
})();
