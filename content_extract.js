/**
 * content_extract.js —— 可摘录正文判定（GEO 服务第 4 层能力）
 * ----------------------------------------------------------------
 * 回答一个问题：这个页面有没有「AI 能整段搬走」的正文？
 * 不是代理指标（脚本占比），是真去噪后切段落、数可引用块与数据点。
 *
 * 纯字符串实现，无 DOM 依赖：抓取器拿到的 HTML 本来就允许不完整，
 * 引 cheerio 只会让体检热路径多一个依赖和一个解析失败点。
 *
 * 消费方：routes_seo_check.js audit() 的「可整段引用的正文」检查项。
 */
'use strict';

const NOISE_TAGS = ['script', 'style', 'noscript', 'nav', 'footer', 'header', 'aside', 'form', 'svg'];

function stripNoise(html) {
  let s = String(html || '');
  s = s.replace(/<!--[\s\S]*?-->/g, ' ');
  for (const tag of NOISE_TAGS) {
    s = s.replace(new RegExp('<' + tag + '\\b[^>]*>[\\s\\S]*?<\\/' + tag + '>', 'gi'), ' ');
    // 未闭合的孤立标签（抓取被截断时常见）
    s = s.replace(new RegExp('<' + tag + '\\b[^>]*\\/?>', 'gi'), ' ');
  }
  return s;
}

function pickMain(html) {
  const m = String(html || '').match(/<(main|article)\b[^>]*>([\s\S]*?)<\/\1>/i);
  return m && m[2] && m[2].length > 120 ? m[2] : html;
}

function decode(s) {
  return String(s || '')
    .replace(/&nbsp;|&#160;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/\s+/g, ' ')
    .trim();
}

function paragraphsOf(html) {
  const s = String(html || '')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(p|div|h[1-6]|li|section|blockquote)>/gi, '\n');
  return s.split(/<[^>]+>/).join('\n')
    .split(/\n+/)
    .map(decode)
    .filter((x) => x.length >= 20 && x.length <= 1200);
}

// 是可以被整段引用的语言形态：结论前置、定义句、带数据、或问答段
const LEAD_RE = /^(一句话|结论|核心|简单说|本质上|所谓|我们的口径|先说结论|答案是|这意味着)/;
const DEFINE_RE = /(是|指|等于|意味着|定义为|公式|口径)/;
const DATA_RE = /\d+(?:\.\d+)?\s*(?:%|元|倍|次|条|天|小时|分钟|秒|GB|TB|MB|ms|万|亿)/i;
const QUESTION_RE = /[?？]\s*$|^(如何|为什么|怎么|什么是|哪些|是否)/;

function quotableOf(paragraphs) {
  const detail = paragraphs.map((p) => {
    const data = (p.match(new RegExp(DATA_RE.source, 'gi')) || []).length;
    const lead = LEAD_RE.test(p) || DEFINE_RE.test(p.slice(0, 80));
    const question = QUESTION_RE.test(p);
    const sized = p.length >= 30 && p.length <= 400;
    return { text: p.slice(0, 90), data, lead, question, sized, quotable: sized && (lead || data >= 1 || question) };
  });
  return {
    blocks: detail.filter((d) => d.quotable),
    dataPoints: detail.reduce((s, d) => s + d.data, 0),
    questions: detail.filter((d) => d.question).length,
  };
}

/**
 * analyze(html) → { score, paragraphs, quotable_blocks, data_points, faq, reasons[], pass }
 * score 0~100；pass = score >= 60（有足够可引用正文）。
 */
function analyze(html) {
  const clean = stripNoise(html);
  const main = pickMain(clean);
  const paragraphs = paragraphsOf(main);
  const q = quotableOf(paragraphs);
  const faq = /application\/ld\+json/i.test(String(html || '')) && /FAQPage/i.test(String(html || ''));
  const reasons = [];
  let score = 0;

  if (paragraphs.length >= 3 && paragraphs.length <= 200) {
    score += 30;
  } else {
    reasons.push(paragraphs.length < 3
      ? '正文段落不足 3 段（去掉导航/页脚后几乎没内容）'
      : '正文段落超过 200 段（可能是列表页，不是可引用的正文页）');
  }

  if (q.blocks.length >= 2) {
    score += 30;
  } else {
    reasons.push('可整段引用的段落少于 2 段——每段开头先给一句结论，再展开论据');
  }

  if (q.dataPoints >= 3) {
    score += 20;
  } else {
    reasons.push('正文可核验数据点少于 3 个——补具体数字、单位与时间，别只写"效果很好"');
  }

  if (faq || q.questions >= 2) {
    score += 20;
  } else {
    reasons.push('缺问答结构——把客户反复问的问题做成 2 个以上小标题 + 答案段');
  }

  return {
    score,
    paragraphs: paragraphs.length,
    quotable_blocks: q.blocks.length,
    data_points: q.dataPoints,
    faq,
    reasons,
    pass: score >= 60,
    samples: q.blocks.slice(0, 3).map((b) => b.text),
  };
}

module.exports = { analyze, stripNoise, paragraphsOf, quotableOf };
