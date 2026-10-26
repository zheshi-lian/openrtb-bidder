/**
 * verify_creative_loop.js —— 创意自动迭代闭环（③）端到端回归
 * ---------------------------------------------------------------
 * 为什么单独配一个脚本（而不是只靠 verify_v5_growth 的一节）：
 *   verify_v5_growth.js 把「创意闭环」作为五链路之一做静态 + 单测 + 活体抽查，
 *   且活体段只在 `--live`/BASE 下才跑 —— 演示控制台起子进程时不带 BASE，
 *   那六个端点实际从未在演示控制台里被断言过。本脚本补齐这一段：
 *     ① 静态：模块导出 / server.js 挂载 / 前端面板接线（"路由被删"类事故可查）
 *     ② 单测：runCycle 的行为契约（用假池，断言 dry_run 不写库、live 才落动作）
 *     ③ 活体：六个端点真实请求（默认跑，BASE 可覆盖）
 *     ④ 端到端（--write）：注入两支样本充足的素材 → 真实选出胜者 → 计划出变异 → 清理
 *
 * 用法：
 *   node verify_creative_loop.js            # 静态 + 单测 + 活体（只读，不写素材）
 *   node verify_creative_loop.js --write    # 追加真实闭环（写两张临时素材，跑完即删）
 *   BASE=http://127.0.0.1:8199 node verify_creative_loop.js
 *
 * 判定纪律（与既有脚本一致）：路由存在性看非 404；401/403 说明路由在但没权限。
 * 服务未监听时活体段整体 SKIP（不计失败）——它不是本脚本要守住的东西。
 */
const fs = require('fs');
const path = require('path');

const BASE = String(process.env.BASE || '').trim() || 'http://127.0.0.1:8080';
const WRITE = process.argv.includes('--write');
// 端到端注入素材的标题前缀：跑完按它精确回滚，绝不留下测试素材
const TITLE_TAG = '[VRFY-CL] ';

let TOKEN = '';
try {
  const sec = JSON.parse(fs.readFileSync(path.join(__dirname, '.rtb_secret'), 'utf8'));
  TOKEN = sec.ADMIN_TOKEN || '';
} catch (e) { /* 无 token 时按 401 判定 */ }

let pass = 0, fail = 0, skip = 0;
const fails = [];
function ok(name, cond, extra) {
  if (cond) { pass++; console.log('  PASS  ' + name); }
  else { fail++; fails.push(name + (extra ? ' → ' + extra : '')); console.log('  FAIL  ' + name + (extra ? '  [' + extra + ']' : '')); }
}
function eq(name, actual, expected) { ok(name, actual === expected, 'got ' + JSON.stringify(actual) + ' want ' + JSON.stringify(expected)); }
function has(name, s, needle) { ok(name, String(s || '').indexOf(needle) >= 0, String(s).slice(0, 120)); }

async function call(method, p, body) {
  const opt = { method, headers: { 'Content-Type': 'application/json' } };
  if (TOKEN) { opt.headers['Authorization'] = 'Bearer ' + TOKEN; opt.headers['x-admin-token'] = TOKEN; }
  if (body !== undefined) opt.body = JSON.stringify(body);
  try {
    const r = await fetch(BASE + p, opt);
    let j = null;
    try { j = await r.json(); } catch (e) { j = null; }
    return { status: r.status, json: j };
  } catch (e) { return { status: -1, json: null, err: e.message }; }
}
function live(name, res, extra) {
  const alive = res.status !== 404 && res.status !== -1;
  if (alive && extra) {
    const good = extra(res);
    if (!good) { fail++; fails.push(name + ' → 返回体不符合预期'); console.log('  FAIL  ' + name + '  [' + res.status + ']'); return; }
  }
  if (alive) { pass++; console.log('  PASS  ' + name + (TOKEN ? '' : '（无 token，按可达判定）') + '  [' + res.status + ']'); }
  else { fail++; fails.push(name + ' → ' + res.status + (res.err ? ' ' + res.err : '')); console.log('  FAIL  ' + name + '  [' + res.status + ']'); }
}

// ── 假池：记录 SQL，用来断言「dry_run 不写素材 / live 才暂停与建稿」──
function fakePool(rows, adv, campaignAdvertiser) {
  const sqls = [];
  const variants = rows || [];
  return {
    sqls,
    query: async (sql, args) => {
      sqls.push(String(sql).replace(/\s+/g, ' '));
      if (/^CREATE TABLE/i.test(sql)) return [];
      if (/FROM creative_loop_cfg/.test(sql)) return [[]];
      if (/FROM adv_campaign WHERE id/.test(sql)) {
        if (campaignAdvertiser === null) return [[]];                      // 计划不存在
        return [[{ id: (args && args[0]) || 1, name: 'fake', advertiser: campaignAdvertiser, creative_id: 0 }]];
      }
      if (/FROM creatives WHERE campaign_id=\? AND creative_status='approved'/.test(sql)) return [variants];
      if (/FROM creative_learning l[\s\S]*JOIN creatives c/.test(sql)) return [[]];
      if (/SELECT title FROM creatives WHERE campaign_id=\? AND title LIKE/.test(sql)) return [[]];
      if (/FROM creative_learning WHERE campaign_id=\? AND kind='tone'/.test(sql)) return [[]];
      if (/INSERT INTO creative_loop_run/.test(sql)) return [{ insertId: 9001 }];
      if (/INSERT INTO creatives \(campaign_id/.test(sql)) return [{ insertId: 9101 }];
      return [];
    },
  };
}
function variant(id, impressions, clicks, title, html) {
  return {
    id, title: title || 'v' + id, content: html === undefined ? '<div class="ad">buy now</div>' : html,
    media_url: '', type: 'html', format: 'banner', creative_status: 'approved',
    impressions, clicks, conversions: 0, age_minutes: 600,
  };
}

(async () => {
  console.log('=== 创意自动迭代闭环（creative_loop）回归 ===  BASE=' + BASE + (WRITE ? '  --write' : '  只读'));
  const cl = require('./creative_loop');

  // ══════════ 一、静态：模块 / 挂载 / 前端接线 ══════════
  console.log('\n[1] 静态：导出与挂载（防"路由被删/导出缺失"）');
  const NEED = ['DEFAULT_CFG', 'TONE_PALETTES', 'ensureTables', 'getCfg', 'setCfg', 'runCycle', 'tick', 'startScheduler',
    'schedulerState', 'listRuns', 'listLearnings', 'status', 'wilsonBounds', 'wilsonLower',
    'pickTonePalette', 'toneVariantContent', 'toneApplicable'];
  const missingExports = NEED.filter(k => cl[k] === undefined);
  ok('creative_loop.js 导出完整（' + NEED.length + ' 项）', missingExports.length === 0, missingExports.join(','));
  ok('routes_creative_loop.js 导出 register 函数', typeof require('./routes_creative_loop') === 'function');
  const serverSrc = fs.readFileSync(path.join(__dirname, 'server.js'), 'utf8');
  has('server.js 挂载 routes_creative_loop', serverSrc, "require('./routes_creative_loop')");
  // 演示控制台的脚本白名单曾被重构外置（server.js → routes_demo.js），两处都要找，
  // 否则"登记还在、只是换了文件"会被误判成丢失（2026-10-27 实测踩到）。
  const demoRouteSrc = (function () {
    try { return fs.readFileSync(path.join(__dirname, 'routes_demo.js'), 'utf8'); } catch (e) { return ''; }
  })();
  has('server.js/routes_demo.js 登记演示控制台闭环脚本（cloop）', serverSrc + demoRouteSrc, 'cloop:');
  has('adv-media.html 有闭环面板（loop/status）', fs.readFileSync(path.join(__dirname, 'public', 'adv-media.html'), 'utf8'), '/api/creative-auto/loop/');
  has('demo-console.html 有闭环验证按钮（data-v="cloop"）', fs.readFileSync(path.join(__dirname, 'public', 'demo-console.html'), 'utf8'), 'data-v="cloop"');
  eq('默认模式 dry_run（自动化先预演，不是默认改库）', cl.DEFAULT_CFG.mode, 'dry_run');
  ok('默认启用为关（租户需显式开户）', Number(cl.DEFAULT_CFG.enabled) === 0);
  ok('调度器状态含 env_disabled 开关位', cl.schedulerState().env_disabled !== undefined);

  // ══════════ 二、单测：统计与变异 ══════════
  console.log('\n[2] 单测：Wilson 下界 / 色调变异');
  ok('同样 CTR 样本越多下界越高', cl.wilsonLower(50, 1000) > cl.wilsonLower(5, 100),
    cl.wilsonLower(50, 1000) + ' vs ' + cl.wilsonLower(5, 100));
  eq('0 点击下界为 0', cl.wilsonLower(0, 100), 0);
  {
    const pal = cl.TONE_PALETTES[0];
    const seed = { content: '<div class="ad">buy</div>', media_url: '' };
    const a = cl.toneVariantContent(seed, pal), b = cl.toneVariantContent(seed, pal);
    ok('色调变异确定性（同一素材同一调色板 → 同输出）', a === b && a.indexOf(pal.filter) >= 0);
    ok('色调变异保留原主体 HTML', a.indexOf('<div class="ad">buy</div>') >= 0);
    const img = cl.toneVariantContent({ content: 'CTA', media_url: 'https://x/a.png?q="1"' }, pal);
    ok('图片素材：双引号被转义（防属性注入）', img.indexOf('&quot;') >= 0 && img.indexOf('q="1"') < 0);
    eq('纯文本无图不产色调变异', cl.toneVariantContent({ content: 'just text', media_url: '' }, pal), '');
    eq('纯文本无图 toneApplicable=false', cl.toneApplicable({ content: 'just text' }), false);
  }

  // ══════════ 三、单测：runCycle 行为契约（假池）══════════
  console.log('\n[3] 单测：runCycle 契约（越权 / 样本不足 / dry_run 不写库 / live 才动作）');
  const llmStub = { generateAbVariants: async () => [{ title: 'T', subtitle: 'S', cta: 'C', landing_url: '' }] };
  const depsOf = (p) => ({ pool: p, creativeAb: {}, llm: llmStub });

  try {
    const p0 = fakePool([], 'advA', null);
    const r0 = await cl.runCycle(depsOf(p0), { advertiser: 'advA', campaign_id: 1 });
    ok('计划不存在 → ok:false 且原因明确', r0.ok === false && /campaign 不存在/.test(r0.error), JSON.stringify(r0.error));
  } catch (e) { ok('计划不存在用例', false, e.message); }

  try {
    const p1 = fakePool([], 'advA', 'advB');
    const r1 = await cl.runCycle(depsOf(p1), { advertiser: 'advA', campaign_id: 1 });
    ok('跨主体访问 → 拒绝（越权）', r1.ok === false && /越权/.test(r1.error), String(r1.error));
  } catch (e) { ok('越权用例', false, e.message); }

  try {
    const p2 = fakePool([], 'advA', '');
    const r2 = await cl.runCycle(depsOf(p2), { advertiser: 'advA', campaign_id: 1 });
    ok('计划未绑定广告主 → 拒绝进闭环', r2.ok === false && /未绑定广告主/.test(r2.error), String(r2.error));
  } catch (e) { ok('未绑定广告主用例', false, e.message); }

  try {
    // 仅 1 个素材达曝光门槛（另一个 50 << min_impressions）→ 无对比基线，拒判
    const p3 = fakePool([variant(11, 5000, 300), variant(12, 50, 3)], 'advA', 'advA');
    const r3 = await cl.runCycle(depsOf(p3), { advertiser: 'advA', campaign_id: 1, dry_run: 1 });
    ok('样本不足（仅 1 个达标）→ status=insufficient', r3.ok === true && r3.status === 'insufficient', JSON.stringify(r3.status));
    ok('insufficient 仍返回标准 revenue 字段 dry_run=true', r3.dry_run === true);
    const wrote = p3.sqls.some(s => /UPDATE creatives SET creative_status='paused'/.test(s) || /INSERT INTO creatives \(campaign_id/.test(s));
    ok('insufficient 不暂停/不建素材', wrote === false);
  } catch (e) { ok('样本不足用例', false, e.message); }

  try {
    // 两个都达标 → 必须选出胜者；dry_run 只计划在 mutations 里、不落任何写操作
    const pool = fakePool([variant(21, 5000, 300), variant(22, 4000, 40)], 'advA', 'advA');
    const cfg = await cl.getCfg(pool, 'advA');
    const rd = await cl.runCycle(depsOf(pool), { advertiser: 'advA', campaign_id: 1, dry_run: 1 });
    ok('两个达标素材 → 选出胜者（高 CTR 胜出）', rd.ok === true && rd.status === 'dry_run' && rd.winner && rd.winner.id === 21,
      JSON.stringify(rd.winner));
    ok('胜者带 Wilson 下界（不是裸 CTR）', !!(rd.winner && rd.winner.wilson_lower > 0), JSON.stringify(rd.winner));
    ok('低 CTR 素材被判"被支配"', (rd.dominated || []).some(v => v.id === 22), JSON.stringify(rd.dominated));
    ok('dry_run： planned 变异含色调（这是"自动改色调"的落点）', (rd.mutations || []).some(m => m.kind === 'tone'),
      JSON.stringify(rd.mutations));
    ok('dry_run：不暂停素材（paused_ids 空、无 UPDATE）', (rd.paused_ids || []).length === 0
      && pool.sqls.every(s => !/UPDATE creatives SET creative_status='paused'/.test(s)));
    ok('dry_run：不建素材（new_creative_ids 空、无 INSERT creatives）', (rd.new_creative_ids || []).length === 0
      && pool.sqls.every(s => !/INSERT INTO creatives \(campaign_id/.test(s)));
    ok('每次运行都回写学习（信息先于决策）', !!rd.learning && rd.learning.synced >= 0);
    ok('色调决策可追溯（palette + reason）', !!(rd.tone_pick && rd.tone_pick.reason), JSON.stringify(rd.tone_pick));
    // 门槛本身：刚好低于 min_impressions 的素材必须被排除在判定之外（防止小样本噪声误暂停真实素材）
    const edgePool = fakePool([variant(41, cfg.min_impressions, 30), variant(42, cfg.min_impressions - 1, 20)], 'advA', 'advA');
    const redge = await cl.runCycle(depsOf(edgePool), { advertiser: 'advA', campaign_id: 1, dry_run: 1 });
    ok('曝光刚好不足门槛的素材被排除（防小样本误杀）',
      redge.status === 'insufficient' && Array.isArray(redge.variants) && redge.variants.length === 1,
      JSON.stringify({ status: redge.status, eligible: (redge.variants || []).length }));
  } catch (e) { ok('dry_run 闭环用例', false, e.message); }

  try {
    const pool = fakePool([variant(31, 5000, 300), variant(32, 4000, 40)], 'advA', 'advA');
    const rl = await cl.runCycle(depsOf(pool), { advertiser: 'advA', campaign_id: 1, dry_run: 0 });
    ok('live：真的暂停被支配素材', (rl.paused_ids || []).length >= 1
      && pool.sqls.some(s => /UPDATE creatives SET creative_status='paused'/.test(s)));
    ok('live：真的落下一代变体', (rl.new_creative_ids || []).length >= 1
      && pool.sqls.some(s => /INSERT INTO creatives \(campaign_id/.test(s)));
    ok('live：变异数量不超上限 max_mutations_per_run', (rl.new_creative_ids || []).length <= cl.DEFAULT_CFG.max_mutations_per_run,
      JSON.stringify(rl.new_creative_ids));
  } catch (e) { ok('live 闭环用例', false, e.message); }

  // ══════════ 四、活体：六个端点 ══════════
  console.log('\n[4] 活体端点（六个）');
  let reachable = true;
  try { await fetch(BASE + '/api/reward/config', { signal: AbortSignal.timeout(4000) }); }
  catch (e) { reachable = false; }
  let realCamp = 0, realAdv = '';
  if (!reachable) {
    skip++;
    console.log('  SKIP  服务未监听（' + BASE + '）：活体段整体跳过，不计失败');
  } else {
    if (!TOKEN) console.log('  （未读到 .rtb_secret：仅判定路由可达，401/403 视为通过）');
    const st = await call('GET', '/api/creative-auto/loop/status');
    live('GET /api/creative-auto/loop/status', st, r => !!(r.json && r.json.scheduler && Array.isArray(r.json.palettes) && r.json.palettes.length === 6));

    // 拿一个真实计划跑 dry_run（只读）：真实数据下通常 => insufficient，两种都算契约成立
    const camps = await call('GET', '/api/campaigns');
    if (camps.json && Array.isArray(camps.json.campaigns) && camps.json.campaigns.length) {
      const c = camps.json.campaigns[0];
      realCamp = Number(c.id) || 0;
      realAdv = String(c.advertiser || '');
    } else if (camps.json && Array.isArray(camps.json) && camps.json.length) {
      const c = camps.json[0]; realCamp = Number(c.id) || 0; realAdv = String(c.advertiser || '');
    }
    const advParam = encodeURIComponent(realAdv || '_cl_verify');
    const cfgGet = await call('GET', '/api/creative-auto/loop/config?advertiser=' + advParam);
    live('GET /api/creative-auto/loop/config', cfgGet, r => !!(r.json && r.json.cfg && r.json.cfg.mode));
    const cfgPut = await call('PUT', '/api/creative-auto/loop/config', { advertiser: advParam, mode: 'dry_run', max_mutations_per_run: 2 });
    live('PUT /api/creative-auto/loop/config（强制回 dry_run，幂等安全）', cfgPut, r => !!(r.json && r.json.cfg && r.json.cfg.mode === 'dry_run'));
    const badRun = await call('POST', '/api/creative-auto/loop/run', { advertiser: advParam, campaign_id: 999999999, dry_run: 1 });
    live('POST /api/creative-auto/loop/run（不存在计划 → 明确拒绝）', badRun, r => r.status === 400 || (r.json && r.json.ok === false));
    const runs = await call('GET', '/api/creative-auto/loop/runs?advertiser=' + advParam + '&limit=5');
    live('GET /api/creative-auto/loop/runs', runs, r => !!(r.json && r.json.ok && Array.isArray(r.json.runs)));
    const learn = await call('GET', '/api/creative-auto/loop/learnings?advertiser=' + advParam + '&limit=5');
    live('GET /api/creative-auto/loop/learnings', learn, r => !!(r.json && r.json.ok && Array.isArray(r.json.learnings)));
    if (TOKEN && realCamp) {
      const realRun = await call('POST', '/api/creative-auto/loop/run', { advertiser: realAdv, campaign_id: realCamp, dry_run: 1 });
      live('POST /api/creative-auto/loop/run（真实计划 dry_run → 出结论或样本不足）', realRun,
        r => !!(r.json && (r.json.ok === true) && ['insufficient', 'dry_run', 'applied'].indexOf(r.json.status) >= 0));
    }
  }

  // ══════════ 五、端到端（--write）：真实素材 → 真选出胜者 → 变异计划 → 清理 ══════════
  if (WRITE) {
    console.log('\n[5] 端到端闭环（--write）：注入样本 → 选胜者 → 计划变异 → 清理');
    if (!reachable || !TOKEN || !realCamp) {
      skip++;
      console.log('  SKIP  需要服务在线 + admin token + 至少一个真实计划');
    } else {
      let pool = null;
      const createdIds = [], runIds = [];
      try {
        const mysql = require('mysql2/promise');
        pool = mysql.createPool({
          host: process.env.DB_HOST || '127.0.0.1', port: Number(process.env.DB_PORT || 3306),
          user: process.env.DB_USER || 'test', password: process.env.DB_PASSWORD || 'test@fftime',
          database: process.env.DB_NAME || 'zhuque', connectionLimit: 4,
        });
        const advEnc = encodeURIComponent(realAdv);
        // 门槛：把 min_impressions 降到远低于注入样本量，确保两个素材都"达标"。
        // 必须显式 relative_gate=0：2026-10-27 起默认开相对门槛，会把最小素材年龄抬到 72h
        // （effAge = max(min_age_minutes, 4320)），本次注入的是 3 小时前的素材，一律被判不达标
        // → 结果永远是 insufficient、选不出胜者。端到端要的是确定性，所以走绝对门槛。
        await call('PUT', '/api/creative-auto/loop/config',
          { advertiser: realAdv, mode: 'dry_run', min_impressions: 500, min_age_minutes: 0, relative_gate: 0 });
        await pool.query('DELETE FROM creatives WHERE campaign_id=? AND title LIKE ?', [realCamp, TITLE_TAG + '%']);
        const ins = async (tag, impressions, clicks) => {
          const [r] = await pool.query(
            `INSERT INTO creatives (campaign_id,advertiser,format,type,title,content,media_url,landing_url,width,height,creative_status,impressions,clicks,created_at)
             VALUES (?,?,?,?,?,?,?,?,?,?, 'approved', ?,?, DATE_SUB(NOW(), INTERVAL 3 HOUR))`,
            [realCamp, realAdv, 'banner', 'html', TITLE_TAG + tag, '<div class="ad">buy ' + tag + '</div>', '', '', 320, 50, impressions, clicks]);
          createdIds.push(r.insertId);
          return r.insertId;
        };
        const idA = await ins('A 高CTR', 3000, 240);   // CTR 8%
        const idB = await ins('B 低CTR', 3000, 60);    // CTR 2%，样本量相同 → 应被判支配
        const run = await call('POST', '/api/creative-auto/loop/run', { advertiser: realAdv, campaign_id: realCamp, dry_run: 1 });
        const r = run.json || {};
        ok('真实素材下选出胜者（高 CTR 的 A）', r.ok === true && r.status === 'dry_run' && r.winner && r.winner.id === idA,
          JSON.stringify(r.winner));
        ok('低 CTR 的 B 被判"被支配"', (r.dominated || []).some(v => v.id === idB), JSON.stringify(r.dominated));
        ok('dry_run 计划了下一代变异（含色调调色板）', (r.mutations || []).length >= 1
          && (r.mutations || []).some(m => m.kind === 'tone'), JSON.stringify(r.mutations));
        ok('dry_run 不执行暂停（paused_ids 为空）', (r.paused_ids || []).length === 0, JSON.stringify(r.paused_ids));
        // dry_run 必须真的没写：B 还在 approved、没有新素材落库
        const [[still]] = await pool.query('SELECT creative_status FROM creatives WHERE id=?', [idB]);
        ok('dry_run 确未暂停素材（B 仍 approved）', String(still && still.creative_status) === 'approved',
          String(still && still.creative_status));
        const [[cnt]] = await pool.query('SELECT COUNT(*) c FROM creatives WHERE campaign_id=? AND title LIKE ?', [realCamp, '[CL%']);
        ok('dry_run 确未新建变异素材', Number(cnt.c) === 0, String(cnt.c));
        const hist = await call('GET', '/api/creative-auto/loop/runs?advertiser=' + advEnc + '&limit=3');
        ok('本轮出现在运行历史里（可追溯）',
          !!(hist.json && (hist.json.runs || []).some(x => Number(x.campaign_id) === realCamp)),
          JSON.stringify((hist.json && hist.json.runs || []).slice(0, 1)));
        if (r.run_id) runIds.push(r.run_id);
      } catch (e) {
        ok('端到端闭环', false, e.message);
      } finally {
        try {
          if (createdIds.length) await pool.query('DELETE FROM creatives WHERE id IN (' + createdIds.map(() => '?').join(',') + ')', createdIds);
          if (runIds.length) await pool.query('DELETE FROM creative_loop_run WHERE id IN (' + runIds.map(() => '?').join(',') + ')', runIds);
          if (pool) await pool.end();
          console.log('  （已清理端到端临时数据：creatives ' + createdIds.length + ' 行 / run ' + runIds.length + ' 行，配置保留 dry_run）');
        } catch (e) { console.log('  清理失败（需手工处理）：' + e.message); }
      }
    }
  }

  console.log('\n---- ' + pass + ' PASS / ' + fail + ' FAIL' + (skip ? ' / SKIP段 ' + skip : '') + ' ----');
  if (fails.length) fails.forEach(f => console.log('  ✗ ' + f));
  process.exit(fail ? 1 : 0);
})().catch(e => { console.error('脚本异常:', e); process.exit(2); });
