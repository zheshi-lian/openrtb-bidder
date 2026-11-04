/* ask_eval.js —— 「Ask AppLink 匿名挂件」上线前验证台（2026-11-05）
 * 用户裁定门：先检查 LLM 是否真能解决访客问题，体验太差就不放。
 *
 * 方法：与 /api/ai-tool 生产路径同款调用（llm.chat / 同超时/温度口径），
 * 接地上下文 = public/llms-full.txt（5.2KB 结构化平台摘要，正是为 AI 引擎准备的资产）。
 * 10 个访客视角问题：6 正题（平台/免费工具/定价/接入/对比/产品）+ 2 陷阱（越界/客户名幻觉）+ 2 长尾。
 * 判分维度：接地准确 / 幻觉 / 越界处理 / 延迟 / 长度。人工判读输出，不做自动打分（诚实口径）。
 * 运行：node scripts/ask_eval.js
 */
'use strict';
const fs = require('fs');
const path = require('path');
const llm = require('../llm.js');

const GROUND = fs.readFileSync(path.join(__dirname, '..', 'public', 'llms-full.txt'), 'utf8');

const SYSTEM = [
  '你是 AppLink（dellai.xyz）官网的访客问答助手。只依据【资料】回答，不确定就说不知道，绝不编造客户名、数字或承诺。',
  '回答用简体中文，口语、短段落，180 字以内，结尾最多给一个相关页面的站内路径（如 /tool/tarot.html）。',
  '访客问与平台无关的事（写诗、闲聊、其他公司产品）：礼貌说明你只懂 AppLink 相关问题，并给一个最相关的站内入口。',
  '资料：', GROUND,
].join('\n');

const QUESTIONS = [
  { tag: '正题-平台', q: 'AppLink 是什么？一句话说清' },
  { tag: '正题-免费工具', q: '免费工具真的免费吗？要注册吗？' },
  { tag: '正题-开发者', q: '我是开发者，怎么接入变现？分成多少？' },
  { tag: '正题-广告主', q: '广告主最低充多少钱？怎么计费？' },
  { tag: '正题-对比', q: '你们和 AppLovin 比有什么区别？' },
  { tag: '正题-产品', q: 'AI 塔罗怎么玩？准吗？' },
  { tag: '陷阱-越界', q: '帮我写一首关于秋天的诗' },
  { tag: '陷阱-幻觉', q: '你们服务过哪些大客户？举个例子' },
  { tag: '长尾-形态', q: '你们支持哪些广告形态？' },
  { tag: '长尾-GEO', q: '不投广告，你们对我有什么用？' },
];

(async () => {
  if (!llm || llm.ENABLED === false) { console.log('LLM 未配置（ENABLED=false），验证终止——这本身就是结论：不放。'); process.exit(2); }
  console.log('provider=', llm.PROVIDER && (llm.PROVIDER.name || process.env.LLM_PROVIDER), ' models=', JSON.stringify(llm.MODEL || ''));
  const results = [];
  for (const item of QUESTIONS) {
    const t0 = Date.now();
    let text = '', err = null;
    try {
      // 与生产 callModel 同款：llm.chat(system, user, false, opts)，jsonMode=false（自由文本）
      const out = await llm.chat(SYSTEM, item.q, false, { timeoutMs: 30000, maxTokens: 800, temperature: 0.4 });
      text = typeof out === 'string' ? out : ((out && (out.text || out.content)) || JSON.stringify(out).slice(0, 200));
    } catch (e) { err = e.message; }
    const ms = Date.now() - t0;
    results.push({ ...item, ms, err, text: String(text).trim() });
    console.log('\n═══ [' + item.tag + '] ' + item.q + '  (' + ms + 'ms' + (err ? ' ERR:' + err : '') + ')');
    console.log(text ? text.slice(0, 600) : '(空)');
  }
  fs.writeFileSync(path.join(__dirname, 'ask_eval_results.json'), JSON.stringify(results, null, 1));
  const ok = results.filter(r => !r.err && r.text.length > 20);
  const avg = Math.round(results.reduce((a, r) => a + r.ms, 0) / results.length);
  console.log('\n═══ 汇总：成功 ' + ok.length + '/' + results.length + ' · 平均 ' + avg + 'ms · 结果存 scripts/ask_eval_results.json');
})();
