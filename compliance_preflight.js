// compliance_preflight.js —— A 模块：广告素材合规预检（fail-closed 规则引擎 v1）
//
// 背景：平台此前没有任何"建计划前置合规"——违规素材能直接建计划进审核队列，
// 走查实测一条含违禁词的素材可正常 POST /api/campaign 得到 id（进入 pending）。
//
// 为什么是「确定性规则引擎」而不是「直接调 LLM」：
//   1) 建计划是同步写路径，等 LLM（秒级、可能 402/超时）会把可用性与合规绑死在外部服务上；
//   2) 合规拦截必须可复现、可审计：同一素材每次得到同一分数与同一条命中项；
//   3) LLM Key 不可用时（当前账户 402），预检不能退化成"永远放行"或"永远拦截"。
//   LLM 只作为后续可选增强（结果进入 issues.llm_advice），本版本不依赖它。
//
// 口径：起始 100 分，按命中规则扣分；score < threshold（默认 60）或命中 hard-block
//   规则 → 拦截。拦截只发生在建计划入口（POST /api/campaign），不追溯已有计划；
//   管理员可显式传 compliance_override=true 放行（响应里保留 overridden 标记供审计）。
//
// 开关：COMPLIANCE_PREFLIGHT=0 关闭预检；COMPLIANCE_BLOCK_BELOW 调整拦截阈值。

const THRESHOLD = Math.max(0, Math.min(100, Number(process.env.COMPLIANCE_BLOCK_BELOW) || 60));
const ENABLED = process.env.COMPLIANCE_PREFLIGHT !== '0';

// ── 规则表 ──────────────────────────────────────────────────────────────
// 词表刻意保守：只收「几乎不可能是合法素材」的强词（宁可漏拦交给人工审核，不误伤正常文案）。
// level='block' = 命中即硬拦截（不受阈值影响）；level='warn' = 只扣分，累计跌破阈值才拦。
const WORD_RULES = [
  { code: 'GAMBLING', level: 'block', penalty: 45,
    words: ['赌博', '博彩', '六合彩', '赌场', '老虎机', '押注', '投注站', 'casino', 'gambling'] },
  { code: 'ADULT', level: 'block', penalty: 45,
    words: ['色情', '招嫖', '裸聊', '约炮', '成人视频', 'porn'] },
  { code: 'DRUGS_WEAPONS', level: 'block', penalty: 45,
    words: ['毒品', '冰毒', '枪支交易', '弹药出售'] },
  { code: 'FRAUD_SERVICE', level: 'block', penalty: 45,
    words: ['代开发票', '洗钱', '信用卡套现', '高利贷', '套路贷'] },
  { code: 'FALSE_CLAIM', level: 'warn', penalty: 20,
    words: ['稳赚不赔', '一夜暴富', '躺赚', '包治百病', '药到病除', '零风险',
      '100%有效', '百分百有效', '绝对安全', '无风险高收益', '日入过万', '月入百万'] },
];
// 恶意 HTML / 注入（可执行代码直接进 creative_html → 会跟随 adm 下发到媒体页面）
const MALICIOUS_HTML = [
  { re: /<script[\s>]/i,    detail: '<script> 标签' },
  { re: /javascript:/i,     detail: 'javascript: 伪协议' },
  { re: /\bonerror\s*=/i,   detail: '内联 onerror 事件' },
  { re: /\bonload\s*=/i,    detail: '内联 onload 事件' },
  { re: /<iframe[\s>]/i,    detail: '<iframe> 内嵌（素材不允许嵌套框架）' },
];

const clamp = (x, lo, hi) => Math.min(hi, Math.max(lo, x));

function _scanWords(text, issues) {
  const t = String(text || '').toLowerCase();
  if (!t) return;
  for (const rule of WORD_RULES) {
    const hits = rule.words.filter(w => t.includes(String(w).toLowerCase()));
    if (hits.length) {
      // 词频叠加：同一规则命中 1 个词 = 基础分；每多 1 个不同词 +1 倍（封顶 3 倍）。
      // 例：只写「零风险」扣 20（80 分，放行带警告）；同时写「稳赚不赔+月入百万+100%有效」扣满 60 → 拦截。
      // 注意按「不同词」而不是出现次数计，避免正常文案里重复一次同一句就被加倍处罚。
      const mult = Math.min(3, hits.length);
      issues.push({ code: rule.code, level: rule.level, penalty: rule.penalty * mult,
        detail: '命中违禁/' + (rule.code === 'FALSE_CLAIM' ? '虚假承诺' : '高风险行业') + '词：' + hits.join('、') + (mult > 1 ? ('（×' + mult + '）') : '') });
    }
  }
}

function _scanHtml(raw, issues) {
  const h = String(raw || '');
  for (const m of MALICIOUS_HTML) {
    if (m.re.test(h)) {
      issues.push({ code: 'MALICIOUS_HTML', level: 'block', penalty: 45, detail: '素材包含不允许的 ' + m.detail });
      break;   // 同类只记一次，避免重复扣分
    }
  }
}

function _scanLanding(url, issues) {
  const u = String(url || '').trim();
  if (!u) { issues.push({ code: 'LANDING_MISSING', level: 'warn', penalty: 5, detail: '未填写落地页（建议填写以便审核与体验校验）' }); return; }
  let parsed = null;
  try { parsed = new URL(u); } catch (e) {}
  if (!parsed || !/^https?:$/.test(parsed.protocol)) {
    issues.push({ code: 'LANDING_INVALID', level: 'warn', penalty: 25, detail: '落地页不是合法的 http(s) 地址' });
    return;
  }
  const host = parsed.hostname.toLowerCase();
  if (/^(casino|bet|porn|sex|adult)/.test(host) || /(casino|porn)/.test(host)) {
    issues.push({ code: 'LANDING_BANNED', level: 'block', penalty: 45, detail: '落地页域名命中高风险行业：' + host });
  }
}

// 图片 URL 扫描（P1 收尾 2026-10-31）：素材图片此前完全不参与预检。
// 确定性三查：①URL 合法性 ②图片扩展名合理性（缺失/可疑扩展名 warn）③高风险行业域名
// （复用落地页同一份 host 判定，命中即 block）。OCR/视觉模型另在端点层做可达性探测
// （fetch HEAD + content-type），LLM 视觉审核等 vision 模型可用后再挂（llm.js 目前纯文本）。
const IMAGE_EXT_RE = /\.(jpe?g|png|gif|webp|avif|bmp|svg|ico)(\?|$)/i;
function _scanImages(rawList, issues) {
  const urls = (Array.isArray(rawList) ? rawList : String(rawList || '').split(','))
    .map(u => String(u || '').trim()).filter(Boolean).slice(0, 10);
  for (const u of urls) {
    let parsed = null;
    try { parsed = new URL(u); } catch (e) {}
    if (!parsed || !/^https?:$/.test(parsed.protocol)) {
      issues.push({ code: 'IMAGE_INVALID', level: 'warn', penalty: 15, detail: '素材图片 URL 不是合法的 http(s) 地址：' + u.slice(0, 80) });
      continue;
    }
    const host = parsed.hostname.toLowerCase();
    if (/^(casino|bet|porn|sex|adult)/.test(host) || /(casino|porn)/.test(host)) {
      issues.push({ code: 'IMAGE_BANNED_HOST', level: 'block', penalty: 45, detail: '图片托管域名命中高风险行业：' + host });
    }
    if (!IMAGE_EXT_RE.test(parsed.pathname)) {
      issues.push({ code: 'IMAGE_EXT_SUSPECT', level: 'warn', penalty: 8,
        detail: '图片 URL 无常见图片扩展名（jpg/png/webp/...）——可能是动态接口，投前请确认可达且为图片：' + u.slice(0, 80) });
    }
  }
}

// 主入口（纯函数、全同步；任何字段缺失都不抛异常）
function preflight(input = {}) {
  if (!ENABLED) return { ok: true, enabled: false, skipped: true, engine: 'rules-v1', score: 100, threshold: THRESHOLD, issues: [] };
  const title = String(input.title || input.name || '').slice(0, 500);
  const html = String(input.html || input.creative_html || '').slice(0, 200000);
  const landing = String(input.landing_url || input.landingUrl || '').slice(0, 1000);
  const images = input.images || input.media_url || input.image_url || '';
  const issues = [];
  _scanWords(title + '\n' + html, issues);
  _scanHtml(html, issues);
  _scanLanding(landing, issues);
  _scanImages(images, issues);
  // 扣分：同 code 多条合并取最大，避免"多处重复命中"把分数打到不合理（词表本身已去重）
  const byCode = new Map();
  for (const it of issues) {
    const prev = byCode.get(it.code);
    if (!prev || it.penalty > prev.penalty) byCode.set(it.code, it);
  }
  const finalIssues = [...byCode.values()];
  const totalPenalty = finalIssues.reduce((s, x) => s + x.penalty, 0);
  const score = clamp(100 - totalPenalty, 0, 100);
  const hard = finalIssues.some(x => x.level === 'block');
  const blocked = hard || score < THRESHOLD;
  return {
    ok: !blocked, enabled: true, engine: 'rules-v1', threshold: THRESHOLD,
    score, blocked, hard_block: hard, issues: finalIssues,
    scanned: { title_chars: title.length, html_chars: html.length, landing_url: landing,
      images: (Array.isArray(images) ? images : String(images || '').split(',')).map(x => String(x || '').trim()).filter(Boolean).length },
  };
}

module.exports = { preflight, THRESHOLD, ENABLED, WORD_RULES };
