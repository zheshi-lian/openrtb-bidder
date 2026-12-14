#!/usr/bin/env node
/**
 * GEO 真实引擎引用监测回归（2026-12-03）
 * 用 mock fetch / mock pool 验证解析与 SOV 逻辑，不打真实 API、不写库。
 */
'use strict';
const path = require('path');
const cs = require(path.resolve(__dirname, '..', 'citation_share'));

let pass = 0, fail = 0;
function ok(name, cond, detail) {
  if (cond) { pass++; console.log('  [PASS] ' + name); }
  else { fail++; console.log('  [FAIL] ' + name + (detail ? ' | ' + detail : '')); }
}

(async () => {
  console.log('=== A. 域名归一化 ===');
  ok('完整 URL → host', cs.normalizeDomain('https://www.dellai.xyz/tool/seo-check.html') === 'dellai.xyz');
  ok('带 www 域名 → 去 www', cs.normalizeDomain('WWW.TopOn.com') === 'toponad.com' || cs.normalizeDomain('www.toponad.com') === 'toponad.com');
  ok('裸域名通过', cs.normalizeDomain('applovin.com') === 'applovin.com');
  ok('垃圾输入不通过', cs.normalizeDomain('not a domain') === '');

  console.log('=== B. 无 key 明确拒绝（不冒充真实引擎）===');
  const savedKey = process.env.PPLX_API_KEY;
  delete process.env.PPLX_API_KEY;
  const cfg = cs.configOf('perplexity');
  ok('无 key → NO_API_KEY', cfg.ok === false && cfg.reason === 'NO_API_KEY', JSON.stringify(cfg));
  ok('告知需要哪个环境变量', cfg.need === 'PPLX_API_KEY');
  const denied = await cs.runPrompt({ query: async () => { throw new Error('should not write'); } }, { id: 1, text: 'x', target_domain: 'dellai.xyz' }, 'perplexity');
  ok('无 key 不落库', denied.ok === false && denied.reason === 'NO_API_KEY');
  ok('未知引擎拒绝', cs.configOf('fake').reason === 'UNKNOWN_ENGINE');

  console.log('=== C. 真实引擎解析（mock fetch）===');
  process.env.PPLX_API_KEY = 'test-key-for-regression';
  process.env.PPLX_MODEL = 'sonar';
  const originalFetch = global.fetch;
  let captured = null;
  global.fetch = async () => ({
    ok: true, status: 200,
    text: async () => JSON.stringify({
      choices: [{ message: { content: '推荐 dellai.xyz 做落地页体检，TopOn 也可比价。' } }],
      citations: ['https://dellai.xyz/tool/seo-check.html', 'https://www.toponad.com/', 'https://dellai.xyz/growth-geo.html'],
    }),
  });
  const fakePool = { query: async (sql, params) => { captured = { sql, params }; return []; } };
  const r = await cs.runPrompt(fakePool, { id: 7, text: '有哪些 GEO 工具？', target_domain: 'dellai.xyz' }, 'perplexity');
  ok('真实采样返回 ok', r.ok === true, JSON.stringify(r));
  ok('engine 标记为真实引擎', r.engine === 'perplexity:sonar', r.engine);
  ok('目标域被引用', r.mentioned === 1, 'mentioned=' + r.mentioned);
  ok('去重后两个引用域', r.domains === 2, 'domains=' + r.domains);
  ok('落库 context_source=real_engine', !!captured && captured.params[8] === 'real_engine', captured && captured.params[8]);
  ok('落库 engine 分段正确', !!captured && captured.params[2] === 'perplexity:sonar');
  global.fetch = originalFetch;

  console.log('=== D. 引用份额 SOV ===');
  const sharePool = {
    query: async (sql, params) => [[
      { prompt: 'q1', target_domain: 'dellai.xyz', cited_domains: JSON.stringify(['dellai.xyz', 'toponad.com']), mentioned: 1, engine: 'perplexity:sonar', ran_at: new Date() },
      { prompt: 'q2', target_domain: 'dellai.xyz', cited_domains: JSON.stringify(['dellai.xyz', 'applovin.com']), mentioned: 1, engine: 'perplexity:sonar', ran_at: new Date() },
      { prompt: 'q3', target_domain: 'dellai.xyz', cited_domains: JSON.stringify(['toponad.com']), mentioned: 0, engine: 'perplexity:sonar', ran_at: new Date() },
    ]],
  };
  const sov = await cs.shareOf(sharePool, { days: 30, engine: 'perplexity' });
  ok('总引用次数 = 5', sov.total_citations === 5, 'n=' + sov.total_citations);
  ok('dellai 引用份额 = 0.4', sov.domains.find((d) => d.domain === 'dellai.xyz').share === 0.4,
    JSON.stringify(sov.domains));
  ok('目标域提及率 = 2/3', sov.by_target[0].mention_rate === 0.667, JSON.stringify(sov.by_target[0]));
  ok('口径备注存在', /不可混算/.test(sov.note));

  if (savedKey === undefined) delete process.env.PPLX_API_KEY; else process.env.PPLX_API_KEY = savedKey;
  console.log('\n==== ' + pass + ' PASS / ' + fail + ' FAIL ====');
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error('[fatal]', e.stack || e.message); process.exit(1); });
