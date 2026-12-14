#!/usr/bin/env node
/**
 * GEO 正文抽取回归（2026-12-03）
 * 覆盖：去噪切段 / 可引用块判定 / 数据点 / FAQ / 体检权重与分数
 * 纯本地，不打库不联网。
 */
'use strict';
const path = require('path');
const root = path.resolve(__dirname, '..');
const ce = require(path.join(root, 'content_extract'));
const seo = require(path.join(root, 'routes_seo_check'));

let pass = 0, fail = 0;
function ok(name, cond, detail) {
  if (cond) { pass++; console.log('  [PASS] ' + name); }
  else { fail++; console.log('  [FAIL] ' + name + (detail ? ' | ' + detail : '')); }
}

const GOOD = `<!doctype html><html lang="zh-CN"><head><title>AI 落地页体检工具说明</title>
<meta name="description" content="免费体检任意 URL，逐项检查标题、结构化数据与可引用正文，给出可执行整改建议。">
<link rel="canonical" href="https://dellai.xyz/tool/seo-check.html">
<script type="application/ld+json">{"@context":"https://schema.org","@type":"FAQPage"}</script>
<script>var noisy=1;</script><style>body{}</style></head><body>
<nav>首页 产品 定价 登录 注册 关于我们 联系我们</nav><header>顶部导航</header>
<main>
<h1>AI 落地页体检</h1>
<p>结论：这个工具只检查页面本身，不读你的账户数据。10 秒出报告。</p>
<p>简单说，AI 答案引擎能不能引用你，取决于正文是否可被整段摘走，而不是关键词密度。</p>
<p>首批 21 个真实落地页里，90% 缺结构化数据，62% 缺 canonical，48% 脚本占比过高。</p>
<h2>如何判断可引用正文？</h2>
<p>每段开头先给一句结论，再展开论据；正文里带 3 个以上可核验数据点。</p>
<h2>为什么脚本占比不够？</h2>
<p>脚本占比只是代理指标；真正的判定要去噪后切段，数出可整段引用的块。</p>
</main><footer>版权所有 隐私政策 服务条款</footer></body></html>`;

const BAD = `<html><head><title>x</title></head><body><nav>首页 产品 关于 联系 登录 注册 帮助 文档 社区 定价 支持</nav>
<script>var a=1,b=2,c=3,d=4;</script><div>点击这里</div><div>更多</div><footer>版权</footer></body></html>`;

(async () => {
  console.log('=== A. content_extract 纯函数 ===');
  const clean = ce.stripNoise(GOOD);
  ok('去噪移除 nav', !/首页 产品 定价/.test(clean), clean.slice(0, 80));
  ok('去噪移除 script', !/noisy/.test(clean));
  ok('去噪移除 footer', !/版权所有/.test(clean));

  const paras = ce.paragraphsOf(ce.pickMain ? ce.pickMain(clean) : clean);
  ok('切出正文段落 ≥ 5', paras.length >= 5, 'paras=' + paras.length);

  const good = ce.analyze(GOOD);
  const bad = ce.analyze(BAD);
  ok('好页通过可引用判定', good.pass === true, 'score=' + good.score);
  ok('好页有可引用块 ≥ 2', good.quotable_blocks >= 2, 'blocks=' + good.quotable_blocks);
  ok('好页数据点 ≥ 3', good.data_points >= 3, 'data=' + good.data_points);
  ok('好页识别 FAQ', good.faq === true);
  ok('坏页不通过', bad.pass === false, 'score=' + bad.score);
  ok('坏页给可执行原因', bad.reasons.length >= 2, JSON.stringify(bad.reasons));
  ok('空 HTML 不崩', ce.analyze('').score === 0);

  console.log('=== B. audit 接入体检打分 ===');
  const res = seo.audit('https://dellai.xyz/tool/seo-check.html', { status: 200, ms: 12, body: GOOD });
  ok('总分 100 权重守恒', res.checks.reduce((s, c) => s + c.weight, 0) === 100,
    'total=' + res.checks.reduce((s, c) => s + c.weight, 0));
  ok('新增可整段引用检查项', res.checks.some((c) => c.name === '可整段引用的正文'));
  ok('返回 quotable 明细', !!res.quotable && res.quotable.pass === true);
  ok('score_version=2', res.score_version === 2);
  const badRes = seo.audit('https://dellai.xyz/bad', { status: 200, ms: 12, body: BAD });
  ok('坏页健康分低于好页', badRes.finalScore < res.finalScore,
    'bad=' + badRes.finalScore + ' good=' + res.finalScore);
  ok('坏页建议指出正文问题', badRes.suggestions.some((s) => /可整段引用的正文/.test(s)));

  console.log('\n==== ' + pass + ' PASS / ' + fail + ' FAIL ====');
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error('[fatal]', e.stack || e.message); process.exit(1); });
