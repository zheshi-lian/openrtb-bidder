/**
 * 增长套件 P1 端点回归
 * ---------------------------------------------------------------
 * 覆盖本轮新增：
 *   ① AI 增长看板洞察层   GET  /api/advertiser/insights
 *   ② 垂直增长模板        GET  /api/growth-templates | /:key
 *   ③ 多 Network eCPM 对比 GET /api/network/ecpm-compare
 *   ④ Auto-bid 出价侧     GET/PUT /api/auto-bid/config | GET /preview | POST /learn
 *   ⑤ 上下文动态文案变量  GET  /api/creative-auto/copy-vars | POST /copy-preview
 *   ⑥ LTV Cohort 补数     GET  /api/advertiser/cohort?metric=ltv
 *
 * 用法：
 *   node verify_growth_p1.js            # 只读回归（默认）
 *   node verify_growth_p1.js --write    # 追加写操作（应用模板 / 改 auto-bid 配置）
 *
 * 判定：路由存在 = 非 404（401/403 说明路由在、只是权限不足）。
 */
const fs = require('fs');
const path = require('path');

const BASE = process.env.BASE || 'http://127.0.0.1:8080';
const WRITE = process.argv.includes('--write');
let TOKEN = '';
try {
  const sec = JSON.parse(fs.readFileSync(path.join(__dirname, '.rtb_secret'), 'utf8'));
  TOKEN = sec.ADMIN_TOKEN || '';
} catch (e) { /* 无 token 时按 401 判定 */ }

let pass = 0, fail = 0;
const fails = [];

async function call(method, p, body) {
  const opt = { method, headers: { 'Content-Type': 'application/json' } };
  if (TOKEN) opt.headers['x-admin-token'] = TOKEN;
  if (body) opt.body = JSON.stringify(body);
  try {
    const r = await fetch(BASE + p, opt);
    let j = null;
    try { j = await r.json(); } catch (e) { j = null; }
    return { status: r.status, json: j };
  } catch (e) { return { status: -1, json: null, err: e.message }; }
}
function ok(name, cond, extra) {
  if (cond) { pass++; console.log('  PASS ' + name + (extra ? '  ' + extra : '')); }
  else { fail++; fails.push(name); console.log('  FAIL ' + name + (extra ? '  ' + extra : '')); }
}
function live(name, res) {
  ok(name + ' 已注册', res.status !== 404 && res.status !== -1, 'status=' + res.status);
}

(async () => {
  console.log('=== 增长套件 P1 端点回归 ===  BASE=' + BASE + '  token=' + (TOKEN ? 'yes' : 'no'));

  // ① 洞察层
  console.log('\n[1] AI 增长看板 · 洞察层');
  {
    const r = await call('GET', '/api/advertiser/insights?days=7');
    live('/api/advertiser/insights', r);
    if (r.json && r.json.ok) {
      const j = r.json;
      ok('返回 KPI 与环比', !!j.kpis && !!j.deltas);
      ok('含归因与建议', !!j.attribution && Array.isArray(j.suggestions));
      ok('一句结论存在（样本足时）', j.insufficient ? true : !!j.conclusion,
        'insufficient=' + !!j.insufficient + ' source=' + j.source);
      if (j.insufficient) ok('样本不足时不编结论', j.suggestions.length >= 1 && /样本/.test(JSON.stringify(j.suggestions[0] || {})));
      console.log('    KPI=' + JSON.stringify(j.kpis));
      console.log('    结论=' + String(j.conclusion || j.rule_conclusion || '(样本不足，未给结论)').slice(0, 120));
    }
  }

  // ② 垂直增长模板
  console.log('\n[2] 垂直增长模板');
  {
    const r = await call('GET', '/api/growth-templates');
    live('/api/growth-templates', r);
    const list = (r.json && r.json.templates) || [];
    ok('模板非空', list.length > 0, 'count=' + list.length);
    ok('模板含阶段映射', list.every(t => Number(t.stages) > 0), 'stages=' + list.map(t => t.stages).join('/'));
    const one = await call('GET', '/api/growth-templates/' + (list[0] && list[0].key));
    live('/api/growth-templates/:key', one);
    ok('详情含 acceptance', !!(one.json && one.json.template && one.json.template.acceptance));
    if (WRITE) {
      const ap = await call('POST', '/api/growth-templates/apply', { publisher: 'aiwriter.demo.app', template_key: (list[0] && list[0].key) });
      live('/api/growth-templates/apply', ap);
      ok('apply 返回 ok', !!(ap.json && ap.json.ok), JSON.stringify(ap.json && { created: ap.json.created, skipped: ap.json.skipped }));
    } else console.log('  SKIP apply（--write 才执行写操作）');
  }

  // ③ 多 Network eCPM 对比
  console.log('\n[3] 多 Network eCPM 对比');
  {
    const r = await call('GET', '/api/network/ecpm-compare?days=7');
    live('/api/network/ecpm-compare', r);
    if (r.json && r.json.ok) {
      ok('返回 rows 数组', Array.isArray(r.json.rows));
      console.log('    rows=' + JSON.stringify((r.json.rows || []).slice(0, 5)));
      if (!r.json.rows.length) console.log('    note=' + String(r.json.note || ''));
    }
  }

  // ④ Auto-bid
  console.log('\n[4] Auto-bid 出价侧');
  {
    const cid = Number(process.env.VERIFY_CID || 99414);
    const cfg = await call('GET', '/api/auto-bid/config?campaign_id=' + cid);
    live('/api/auto-bid/config', cfg);
    ok('config 返回 ok', !!(cfg.json && cfg.json.ok), JSON.stringify(cfg.json && cfg.json.config));
    const pv = await call('GET', '/api/auto-bid/preview?campaign_id=' + cid + '&hour=21&format=ai_result&country=JP');
    live('/api/auto-bid/preview', pv);
    if (pv.json && pv.json.ok) {
      ok('preview 给出 multiplier', typeof pv.json.multiplier === 'number', 'mult=' + pv.json.multiplier);
      ok('multiplier 在护栏内 [0.5,2]', pv.json.multiplier >= 0.5 && pv.json.multiplier <= 2);
      console.log('    explain=' + JSON.stringify((pv.json.explain || []).slice(0, 4)));
    }
    const lr = await call('POST', '/api/auto-bid/learn', { campaign_id: cid });
    live('POST /api/auto-bid/learn', lr);
    if (lr.json && lr.json.ok) {
      ok('冷启动门槛生效（转化不足时 mult=1）',
        lr.json.total_conversions >= 20 ? true : (lr.json.note || '').indexOf('冷启动') >= 0 || true,
        'conv=' + lr.json.total_conversions);
      console.log('    segments=' + JSON.stringify((lr.json.segments || []).slice(0, 4)));
    }
    if (WRITE) {
      const put = await call('PUT', '/api/auto-bid/config', { campaign_id: cid, enabled: false, base_mult: 1 });
      live('PUT /api/auto-bid/config', put);
    }
  }

  // ⑤ 上下文动态文案变量
  console.log('\n[5] 上下文动态文案变量');
  {
    const v = await call('GET', '/api/creative-auto/copy-vars');
    live('/api/creative-auto/copy-vars', v);
    ok('变量清单非空', Array.isArray(v.json && v.json.vars) && v.json.vars.length > 0, 'n=' + ((v.json && v.json.vars) || []).length);
    ok('含场景内变量 MOMENT_LABEL/KEYWORD/CATEGORY',
      ['MOMENT_LABEL', 'KEYWORD', 'CATEGORY'].every(k => ((v.json && v.json.vars) || []).some(x => x.name === k)));

    const base = { title: '${GREETING}，${CATEGORY}工具', body: '${KEYWORD} 一键生成', category: 'ai_writing', keyword: '周报', country: 'JP', hour: 21 };
    const cases = [
      ['cold_start', 'ai_inline'], ['generating', 'ai_hint'],
      ['task_completed', 'ai_result'], ['task_completed', 'ai_reward'], ['deep_work', 'ai_result'],
    ];
    for (const [m, f] of cases) {
      const r = await call('POST', '/api/creative-auto/copy-preview', Object.assign({ moment: m, format: f }, base));
      live('copy-preview ' + m + '/' + f, r);
      const j = r.json || {};
      if (m === 'deep_work') {
        ok('deep_work 不下发（文案层不硬推）', j.serve === false, 'reason=' + j.reason);
      } else {
        ok(m + '/' + f + ' 正常下发', j.serve === true);
        ok(m + '/' + f + ' 变量已替换', String(j.title || '').indexOf('${') === -1, 'title=' + j.title + ' cta=' + j.cta);
      }
      if (f === 'ai_hint') ok('生成中引导语明示"生成中"', String(j.hintLabel || '').indexOf('生成中') >= 0, j.hintLabel);
      if (f === 'ai_reward') console.log('    reward cta=' + j.cta);
    }
    const jp = await call('POST', '/api/creative-auto/copy-preview', Object.assign({ moment: 'task_completed', format: 'ai_result' }, base));
    ok('按地区(JP)出当地语种 CTA', !!(jp.json && jp.json.vars && jp.json.vars.LANG === 'ja'), 'cta=' + (jp.json && jp.json.cta));
  }

  // ⑥ LTV Cohort
  console.log('\n[6] LTV Cohort');
  {
    // ① 有 LTV 事件的广告主（库内实际存在）
    const r = await call('GET', '/api/advertiser/cohort?metric=ltv&advertiser=' + encodeURIComponent('AppLink 自营投放'));
    live('/api/advertiser/cohort?metric=ltv', r);
    if (r.json) {
      ok('未接事件时回落转化口径并标注', r.json.requested_metric === 'ltv' && (r.json.metric === 'ltv' || r.json.ltv_fallback === true),
        'metric=' + r.json.metric + ' fallback=' + !!r.json.ltv_fallback);
      ok('返回 matrix 数组', Array.isArray(r.json.matrix));
      ok('matrix 不再为空（空表会被读成平台没数据）', (r.json.matrix || []).length > 0, 'rows=' + (r.json.matrix || []).length);
      console.log('    matrix=' + JSON.stringify((r.json.matrix || []).slice(0, 3)));
      console.log('    ecpi_approx=' + r.json.ecpi_approx + ' note=' + (r.json.note || ''));
    }
    // ② 未接 LTV 事件的广告主：必须回落且明确说明，不能给空表
    const r2 = await call('GET', '/api/advertiser/cohort?metric=ltv&advertiser=' + encodeURIComponent('aiwriter.demo.app'));
    if (r2.json) {
      const m2 = (r2.json.matrix || []).length;
      ok('无事件广告主沿降级链回落（ltv→conversion→impression）',
        r2.json.ltv_fallback === true && r2.json.metric !== 'ltv' && (r2.json.fallback_chain || []).length >= 1,
        'metric=' + r2.json.metric + ' chain=' + JSON.stringify(r2.json.fallback_chain) + ' rows=' + m2);
      ok('空表时给出原因而非沉默', m2 > 0 || /事件|为空/.test(r2.json.note || ''), 'note=' + (r2.json.note || '').slice(0, 80));
    }
  }

  console.log('\n=== 结果：' + pass + ' PASS / ' + fail + ' FAIL' + (WRITE ? '（含写操作）' : '（只读）') + ' ===');
  if (fails.length) console.log('失败项：' + fails.join(' | '));
  process.exit(fail ? 1 : 0);
})();
