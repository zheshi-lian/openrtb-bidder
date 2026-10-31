// 冒烟辅助（只读+少量测试写入）：用 curl 发请求（node fetch 在本机回环被拒，curl 正常）。
const fs = require('fs');
const path = require('path');
const { execSync } = require('child_process');
process.env.NODE_ENV = process.env.NODE_ENV || 'production';
for (const line of fs.readFileSync(path.join('D:', '训练数据', 'AI广告', 'openrtb-bidder', '.env'), 'utf8').split(/\r?\n/)) {
  const m = line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)\s*$/);
  if (m && process.env[m[1]] === undefined) process.env[m[1]] = m[2].replace(/^['"]|['"]$/g, '');
}
const security = require('D:/训练数据/AI广告/openrtb-bidder/security');
const mysql = require('D:/训练数据/AI广告/openrtb-bidder/node_modules/mysql2/promise.js');
const BASE = 'http://127.0.0.1:8080';

function req(method, p, body, token) {
  const args = ['-s', '-X', method, BASE + p, '-H', 'Authorization: Bearer ' + token];
  if (body) args.push('-H', 'Content-Type: application/json', '-d', JSON.stringify(body));
  const out = execSync('curl ' + args.map(a => '"' + String(a).replace(/"/g, '\\"') + '"').join(' '), { encoding: 'utf8', maxBuffer: 4e6 });
  try { return JSON.parse(out); } catch (e) { return { raw: out.slice(0, 200) }; }
}

(async () => {
  const pool = mysql.createPool({
    host: '127.0.0.1', port: Number(process.env.DB_PORT || 3306),
    user: process.env.DB_USER || 'test', password: process.env.DB_PASSWORD || 'test@fftime', database: process.env.DB_NAME || 'zhuque',
  });
  const [camps] = await pool.query('SELECT advertiser, id, name, status, budget_micros, target_roas FROM adv_campaign ORDER BY id DESC LIMIT 10');
  const byAdv = {};
  camps.forEach(c => { byAdv[c.advertiser] = byAdv[c.advertiser] || []; byAdv[c.advertiser].push(c); });
  const adv = Object.keys(byAdv).sort((a, b) => byAdv[b].length - byAdv[a].length)[0];
  console.log('ADVS:', JSON.stringify(Object.fromEntries(Object.entries(byAdv).map(([k, v]) => [k, v.length]))), '→ PICK:', adv);
  const token = security.issueToken({ username: 'walkthrough@local', type: 'advertiser', scope: adv, role: '' });

  // ⑧ 体检
  const d = req('GET', '/api/advertiser/campaign-doctor', null, token);
  console.log('DOCTOR summary:', JSON.stringify(d.summary));
  (d.campaigns || []).slice(0, 4).forEach(c => {
    console.log('  #' + c.campaign_id, c.name, '→', c.verdict, '| 锚点', c.anchor && c.anchor.value, '(' + (c.anchor && c.anchor.method) + ')', '| flags:', (c.flags || []).map(f => f.key).join(','), c.error ? 'ERR:' + c.error : '');
    console.log('    reason:', (c.reason || '').slice(0, 90));
  });

  // ⑨ 实验库
  const cid0 = (byAdv[adv][0] || {}).id || 0;
  const p1 = req('POST', '/api/advertiser/experiments', { title: '冒烟-疑问句标题', hypothesis: '因为疑问句互动高，我们相信疑问句标题会使 CTR 提升', campaign_id: cid0, metric_primary: 'ctr', impact: 7, confidence: 6, ease: 8 }, token);
  console.log('EXP_ADD:', p1.ok ? ('ok id=' + p1.id + ' ice=' + p1.ice_score) : JSON.stringify(p1).slice(0, 140));
  const g1 = req('GET', '/api/advertiser/experiments', null, token);
  console.log('EXP_LIST:', JSON.stringify(g1.summary));
  const p2 = req('PUT', '/api/advertiser/experiments/' + p1.id, { status: 'running' }, token);
  console.log('EXP_START:', p2.ok ? 'ok(status=' + p2.row.status + ')' : JSON.stringify(p2).slice(0, 140));
  // 单变量纪律：同计划第二条 running 应被 409 拦下
  const p2b = req('POST', '/api/advertiser/experiments', { title: '冒烟-第二条', campaign_id: cid0, impact: 5, confidence: 5, ease: 5 }, token);
  const p2c = req('PUT', '/api/advertiser/experiments/' + p2b.id, { status: 'running' }, token);
  console.log('EXP_SINGLE_VAR_GUARD:', p2c.error ? ('拦截✓ ' + p2c.error.slice(0, 60)) : '未拦截✗');
  const p3 = req('PUT', '/api/advertiser/experiments/' + p1.id, { status: 'done', result: 'winner', result_note: '冒烟结论' }, token);
  console.log('EXP_DONE:', p3.ok ? 'ok(result=' + p3.row.result + ')' : JSON.stringify(p3).slice(0, 140));

  // ① 语料库
  const ga = req('POST', '/api/advertiser/ground-inputs', { kind: 'comment', title: '评论区', content: '但它对我这种摩羯座准吗？昨天测的和今天不一样' }, token);
  console.log('GROUND_ADD:', ga.ok ? 'ok id=' + ga.id : JSON.stringify(ga).slice(0, 140));
  const gh = req('POST', '/api/advertiser/ground-inputs/harvest', { top: 5 }, token);
  console.log('GROUND_HARVEST:', JSON.stringify({ created: gh.created, skipped: gh.skipped, candidates: gh.candidates }).slice(0, 200), '|', (gh.note || '').slice(0, 60));
  const gl = req('GET', '/api/advertiser/ground-inputs', null, token);
  console.log('GROUND_LIST counts:', JSON.stringify(gl.counts));
  // 生成链路挂出处
  const gt = req('POST', '/api/advertiser/creative-task', { name: '冒烟-语料任务', vertical: 'astrology', goal: 'deep_unlock', product: 'AI 星座运势 App', count: 3 }, token);
  const gen = req('POST', '/api/advertiser/creative-task/' + gt.id + '/generate', {}, token);
  console.log('GEN grounding:', JSON.stringify(gen.grounding), '|', (gen.grounding_note || '').slice(0, 70));
  const it0 = (gen.items || [])[0] || {};
  console.log('GEN item[0] grounded_from:', JSON.stringify(it0.grounded_from || null));

  process.exit(0);
})().catch(e => { console.error('ERR', e.message); process.exit(1); });
