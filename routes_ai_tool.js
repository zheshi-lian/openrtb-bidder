/* routes_ai_tool.js —— 免费 AI 小工具统一接口
 *
 * 为什么外置：server.js 已超过 750KB，按项目纪律不再往里插业务路由。
 *
 * 端点：
 *   POST /api/ai-tool
 *   body: { tool: 'astrology'|'writing'|'image'|'ziwei'|'seocheck'|'tarot', content, mode: 'overview'|'deep', ... }
 *         ziwei 富载荷：content = JSON 字符串 { nick, gender, birthDate, birthTime, calendar, leapMonth, focus }
 *         ziwei 旧平铺字段仍兼容：birth=YYYY-MM-DD（必填）、hour=十二时辰、gender、content=focus
 *
 * 设计口径：
 *   - 不需要登录、不扣费，适合首页“免费增长小工具”直接导流；
 *   - 广告位由 /api/publisher/boot 按 domain + placement 查 ad_units 下发，页面只声明 data-placement；
 *     激励解锁的深度档在 no_fill / 中继不可用等场景回落免费展开，发奖走服务端同源中继；
 *   - mode=overview 是钩子（约 300 字），mode=deep 是完整报告（1200–1800 字），两者 prompt 不同源；
 *   - 有 LLM Key 时走真实模型，失败/未配置时走本地兜底，页面永远有结果；
 *   - 输入长度、IP 频率和输出长度都做上限，避免被当成免费代理刷；
 *   - 同一请求 10 分钟内命中缓存，重复点击不再重复烧 token。
 */
'use strict';

const crypto = require('crypto');

const SIGNS = ['白羊座', '金牛座', '双子座', '巨蟹座', '狮子座', '处女座', '天秤座', '天蝎座', '射手座', '摩羯座', '水瓶座', '双鱼座'];
const PERIODS = { daily: '今日', weekly: '本周', monthly: '本月' };
// 2026-11-05 IA 审计：homework（家庭作业本）已于 11-02 撤下，不再作为可用工具透出
// （页面保留 noindex；MODES 中的 homework 项一并移除，传 tool=homework 会得到 UNKNOWN_TOOL）。
const TOOLS = ['astrology', 'writing', 'image', 'ziwei', 'seocheck', 'tarot'];
// 紫微斗数：出生时辰（十二时辰）与性别（顺逆行运）是解读的两个关键输入
const ZIWEI_HOURS = ['子时', '丑时', '寅时', '卯时', '辰时', '巳时', '午时', '未时', '申时', '酉时', '戌时', '亥时', '不清楚'];
const ZIWEI_GENDERS = ['男', '女', '不便透露'];
const ZIWEI_FOCUS = ['综合解读', '事业财运', '感情人际', '健康提醒', '当下决策'];
// 紫微十四主星：本地兜底按出生信息确定性取一颗，保证同一输入结果稳定（不假装真排盘）
const ZIWEI_STARS = ['紫微', '天机', '太阳', '武曲', '天同', '廉贞', '天府', '太阴', '贪狼', '巨门', '天相', '天梁', '七杀', '破军'];
const MAX_INPUT = 4000;
const CACHE_TTL = 10 * 60 * 1000;
const RATE_WINDOW = 60 * 1000;
const RATE_MAX = 15;
/* 日成本熔断（2026-12-04）
   背景：流量页入口接上以后，免费工具第一次面对真实流量；而 RATE_MAX 是按 IP 的（换 IP 即绕过），
   没有任何「今天全站烧到多少钱就停」的闸门。星辰 2026-12-15 免费额度到期后按 1.5/6 元每百万 token 真金白银计费。
   口径：直接读 llm_usage 的今日行（usageToday，与 recordUsage 同一本地日桶），30s 缓存，不为每次请求查库。
   cap<=0 关闭熔断。超限时不再调用模型，走缓存/兜底（页面不 500、不空转）。 */
const LLM_DAILY_BUDGET_CNY = Number(process.env.LLM_DAILY_BUDGET_CNY || 3);
let _budgetCache = { at: 0, exceeded: false, cost: 0, calls: 0, known: false };

// 深度档：同一份输入先给「概览」（钩子），再展开「完整报告」。
// 口径（2026-11-08）：自营产品页（星座 / 紫微 / 塔罗 / 美图等）用平台下发的激励位解锁深度档，
//   广告位来自 /api/publisher/boot；非自营开发者按自己的产品决定解锁方式，平台不强推付费墙，
//   也不在页面硬编码广告单元。style=psych（心理版）/mystic（神秘版）。
const TOOL_MODES = {
  astrology: ['overview', 'deep', 'compat'],
  ziwei: ['overview', 'deep'],
  image: ['overview', 'deep'],
  writing: ['overview', 'deep'],
  seocheck: ['overview'],
  // 2026-10-30：tarot 此前漏登记 → resolveMode 把 mode='deep' 静默降级成 'overview'，
  // 而 buildPrompt 的 tarot 分支（:842）其实已经写好了 500–800 字四段详批。
  // 后果：用户看完激励视频解锁「完整三牌阵故事」，拿到的还是那 200 字概览。
  tarot: ['overview', 'deep']
};
const ZIWEI_CALENDARS = ['solar', 'lunar'];
// 免费工具走独立供应商（agtcloud），与竞价/创意热路径的平台默认 LLM 互不干扰。
// Key 只放 .env（AGT_API_KEY），未配置时 TOOL_LLM=null → 回落平台默认供应商。
const TOOL_LLM = process.env.AGT_API_KEY
  ? { provider: 'agtcloud', model: process.env.AGT_MODEL || 'qwen3.5-35b-a3b' }
  // 2026-12-01：免费工具可独立指定供应商/模型（AI_TOOL_PROVIDER + AI_TOOL_MODEL）。
  //   为什么：默认的 sensenova-6.8-flash-lite 是【推理模型】，思维链与正文共用 max_tokens，
  //   实测同一提示 12.7s 里 2220 字是思维链、正文只有 165 字；工具档 30s 超时被吃满 →
  //   整条免费工具链路退化成「30 秒后拿到本地兜底文案」（12-01 实测 astrology 连续两次 30s 兜底）。
  //   deepseek-flash（同一 SENSENOVA key）不产生思维链：同提示 14.9s / 199 字正文 / finish=stop。
  : (process.env.AI_TOOL_MODEL
    ? { provider: process.env.AI_TOOL_PROVIDER || 'sensenova', model: process.env.AI_TOOL_MODEL }
    : null);
function resolveMode(tool, b) {
  const m = String((b && b.mode) || '').toLowerCase();
  return (TOOL_MODES[tool] || ['overview']).indexOf(m) >= 0 ? m : 'overview';
}

const signInfo = {
  '白羊座': { element: '火象', lucky: '7 / 19', color: '正红', keyword: '先行动再校准' },
  '金牛座': { element: '土象', lucky: '2 / 6', color: '燕麦色', keyword: '稳住节奏' },
  '双子座': { element: '风象', lucky: '3 / 12', color: '柠檬黄', keyword: '把话说清楚' },
  '巨蟹座': { element: '水象', lucky: '2 / 8', color: '月光白', keyword: '先照顾自己' },
  '狮子座': { element: '火象', lucky: '1 / 9', color: '琥珀金', keyword: '大方争取' },
  '处女座': { element: '土象', lucky: '5 / 14', color: '鼠尾草绿', keyword: '细节出结果' },
  '天秤座': { element: '风象', lucky: '6 / 15', color: '雾蓝', keyword: '平衡不等于拖延' },
  '天蝎座': { element: '水象', lucky: '4 / 13', color: '深酒红', keyword: '看透但不说透' },
  '射手座': { element: '火象', lucky: '3 / 21', color: '靛青', keyword: '把视野落到下一步' },
  '摩羯座': { element: '土象', lucky: '8 / 22', color: '炭灰', keyword: '长期主义兑现' },
  '水瓶座': { element: '风象', lucky: '4 / 11', color: '电光蓝', keyword: '换个角度破局' },
  '双鱼座': { element: '水象', lucky: '7 / 16', color: '海盐紫', keyword: '感觉也要有边界' }
};

const cache = new Map();
const buckets = new Map();

function ipOf(req) {
  const xf = String(req.headers['x-forwarded-for'] || '').split(',')[0].trim();
  return xf || req.ip || (req.socket && req.socket.remoteAddress) || 'unknown';
}

function rateOk(req) {
  const ip = ipOf(req);
  const now = Date.now();
  let b = buckets.get(ip);
  if (!b || b.reset <= now) { b = { count: 0, reset: now + RATE_WINDOW }; buckets.set(ip, b); }
  b.count += 1;
  if (buckets.size > 5000) {
    for (const [k, v] of buckets) if (v.reset <= now) buckets.delete(k);
  }
  return b.count <= RATE_MAX;
}

function cacheGet(key) {
  const v = cache.get(key);
  if (!v) return null;
  if (v.exp <= Date.now()) { cache.delete(key); return null; }
  return v.payload;
}

function cacheSet(key, payload) {
  if (cache.size > 300) {
    const now = Date.now();
    for (const [k, v] of cache) if (v.exp <= now) cache.delete(k);
    if (cache.size > 300) cache.delete(cache.keys().next().value);
  }
  cache.set(key, { exp: Date.now() + CACHE_TTL, payload });
}

function clean(v, max) {
  return String(v == null ? '' : v).replace(/\u0000/g, '').trim().slice(0, max);
}

function pad(n) { return String(n).padStart(2, '0'); }
function ymd(d) { return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate()); }
function todayYmd() { return ymd(new Date()); }

function parseJsonLoose(text) {
  if (!text) return null;
  try { return JSON.parse(text); } catch (e) { /* continue */ }
  const m = String(text).match(/\{[\s\S]*\}/);
  if (!m) return null;
  try { return JSON.parse(m[0]); } catch (e) { return null; }
}

/* ---------------- 本地兜底：保证模型不可用时页面也有内容 ---------------- */

function fallbackAstrology(sign, period, name, mystic) {
  const s = signInfo[sign] || signInfo['白羊座'];
  const who = name ? name + '（' + sign + '）' : sign;
  const p = PERIODS[period] || '今日';
  // 相位/吉凶按「星座序+日期」确定性取值：同一天同星座稳定，隔天会变
  const dayn = Number(todayYmd().replace(/-/g, ''));
  const si = SIGNS.indexOf(sign) >= 0 ? SIGNS.indexOf(sign) : 0;
  const PHASES = ['月亮刑土星', '水星拱天王星', '金星合木星', '火星刑冥王星', '太阳拱海王星', '月亮拱金星', '水星刑木星', '金星刑土星', '火星拱木星', '太阳合水星', '月亮冲海王星', '木星拱天王星'];
  const MOODS = ['蓄势待发', '情绪暗涌', '财运爆发', '思路清明', '人际回暖', '旧事翻涌', '行动力满格', '直觉在线', '节奏偏乱', '灵感密集', '稳中有进', '破局窗口'];
  const LEVELS = ['大吉', '小吉', '平', '小吉', '小凶', '大吉', '平', '小吉'];
  const pick = (arr) => arr[(si + dayn) % arr.length];
  if (mystic) {
    return [
      '【' + who + ' · ' + p + '命盘指引】',
      '',
      '【吉凶定调】' + pick(LEVELS) + '。' + s.element + '当令，主星得力，判断力强于表达力。',
      '【天象预警】' + pick(PHASES) + '——它动的是你没来得及回的那件事，先回话再推进新计划。',
      '【好运时段】上午 9–11 点（巳时），重要的事放在这个窗口开口或落笔。',
      '【解锁预告】你的命盘中已捕捉到一个【命运转折点】，详批中指明化解之法。',
      '',
      '（本地兜底内容，仅供娱乐与自我觉察。）'
    ].join('\n');
  }
  return [
    '【' + who + ' · ' + p + '简报】',
    '',
    '【能量状态】' + pick(MOODS),
    '【核心相位】' + pick(PHASES) + '——它的压力点落在' + (s.element === '水象' ? '情绪与关系' : s.element === '土象' ? '进度与承诺' : s.element === '火象' ? '行动与耐心' : '表达与信息') + '上。',
    '【今日金句】先把想清楚的那一步做掉，胜过把整件事想完。',
    '【解锁预告】你的星盘中已捕捉到一个【深度相位破局点】，破局报告中给出化解动作。',
    '',
    '（本地兜底内容，仅供娱乐与自我觉察。）'
  ].join('\n');
}

/* 星座速配兜底：元素互动 + 当日抖动给确定性合盘——同一对当天结果稳定，隔天微调鼓励回访。 */
const ELEMENT_PAIR = {
  '火象': ['火象', '风象'],
  '土象': ['土象', '水象'],
  '风象': ['风象', '火象'],
  '水象': ['水象', '土象']
};
const ELEMENT_BLURB = {
  same: '同元素同行，情绪频道天然对得上，一个眼神就能接住对方的潜台词。',
  '火象|风象': '风助火势，越聊越起劲；把这股劲落在具体的事上，热闹才留得住。',
  '土象|水象': '水润土养，细水长流；彼此都慢热，但一旦认定就不轻易放手。',
  '火象|土象': '火炼土成器，一个冲一个稳；别把对方的谨慎当成泼冷水。',
  '火象|水象': '水火既济也相激，吸引力强、摩擦也强；先降温再讲理。',
  '风象|土象': '风吹土扬也培土；一个爱变一个守常，商量好节奏就不累。',
  '风象|水象': '风起水涌，感受丰富；把话说透，别让猜测替对方做决定。'
};
function fallbackAstrologyCompat(a, b) {
  const ia = signInfo[a] || signInfo['白羊座'];
  const ib = signInfo[b] || signInfo['白羊座'];
  const base = { '火象': 62, '土象': 60, '风象': 64, '水象': 61 };
  let score = base[ia.element] || 61;
  let blurb;
  if (a === b) { score = 68; blurb = ELEMENT_BLURB.same; }
  else if (ia.element === ib.element) { score += 8; blurb = ELEMENT_BLURB.same; }
  else if ((ELEMENT_PAIR[ia.element] || []).indexOf(ib.element) >= 0) { score += 7; blurb = ELEMENT_BLURB[ia.element + '|' + ib.element] || ELEMENT_BLURB.same; }
  else { score -= 6; blurb = ELEMENT_BLURB[ia.element + '|' + ib.element] || ELEMENT_BLURB.same; }
  const dayn = Number(todayYmd().replace(/-/g, ''));
  const pairKey = [a, b].sort().join('');
  let h = 0;
  for (let i = 0; i < pairKey.length; i++) h = ((h << 5) - h + pairKey.charCodeAt(i) + dayn) | 0;
  score = Math.max(40, Math.min(97, score + (Math.abs(h) % 11) - 5));
  const level = score >= 85 ? '命定之缘' : score >= 70 ? '星光相映' : score >= 55 ? '磨合生辉' : '相爱相杀（要经营）';
  const thunder = a === b || ia.element === ib.element
    ? '雷区是太像——谁都不肯先低头，小事容易拖成僵局；约定「当晚说开，不隔夜」。'
    : (score >= 55
      ? '雷区是分工不清：把各自擅长的事说清楚，互相补位、别互相越位。'
      : '雷区是节奏差：大事前各自先把方案权衡写下来，再坐下来对，别当场互怼。');
  return [
    '【' + a + ' × ' + b + ' · 星缘速批】',
    '',
    '配对指数：' + score + '/100（' + level + '）。',
    '',
    '【缘分底色】' + a + '属' + ia.element + '，' + b + '属' + ib.element + '。' + blurb,
    '【相处亮点】亮点在「' + ia.keyword + '」遇上「' + ib.keyword + '」：一个补另一个的短板，搭伙做事比单干强。',
    '【易踩的雷】' + thunder,
    '【开运建议】把重要的约定放在两人幸运数字（' + ia.lucky + ' / ' + ib.lucky + '）附近的日子；同场时带上彼此的幸运色（' + ia.color + ' / ' + ib.color + '）。',
    '',
    '速配解读仅供娱乐，感情的答案在你们自己手里。',
    '（当前为本地兜底内容：模型暂不可用。）'
  ].join('\n');
}

/* 作业本 AI 导师兜底：结构化讲解每条任务（知识点/易错点/引导问法）。 */
function fallbackHomeworkTutor(content) {
  const rows = parseHomeworkRows(content);
  const items = (rows.length ? rows : fallbackHomework(content)).slice(0, 6);
  return [
    '【AI 导师讲解 · 本地兜底】',
    '',
    '总览：今晚共 ' + items.length + ' 项任务。建议先做最费脑子的（数学/作文），再做抄写类；每做 25 分钟休息 5 分钟。',
    '',
    ...items.map((it, i) =>
      '【' + (i + 1) + '】' + it.subject + ' · ' + it.text + '\n' +
      '· 考察点：' + it.subject + '课当天的同步练习，重点是课堂例题的变式。\n' +
      '· 易错点：审题跳步、抄错数字；做完不检查是本年龄段的通病。\n' +
      '· 引导问法：「这道题让你先说说，题目在问什么？」——用提问代替催促。'
    ),
    '',
    '（当前为本地兜底内容：模型暂不可用。讲解仅供辅导参考，别替孩子写作业。）'
  ].join('\n');
}

/* 落地页体检深度档兜底：规则版整改清单（拿不到体检数据时给通用但可执行的顺序）。 */
function fallbackSeoDeep() {
  return [
    '【AI 深度整改方案 · 本地兜底】',
    '',
    '一、总评与杠杆点：优先改标题与首屏——标题是搜索与 AI 引用的第一入口，首屏决定「3 秒内说清你是谁」。',
    '二、搜索可见性：标题改为「核心词 + 场景词 + 品牌词」；描述写成人话并带一句行动号召；补 schema.org 的 WebApplication/FAQ 结构化数据。',
    '三、AI 答案引擎（GEO）：加 /llms.txt 说明站点是做什么的；把关键卖点改写成「一段话说清一个问题」的段落式正文（AI 偏好整段可引用的陈述，而不是口号）。',
    '四、七天清单：D1 重写标题与描述 → D2 补结构化数据 → D3 写 llms.txt → D4-D5 改写首屏三段正文 → D6 提交 sitemap → D7 复测。',
    '',
    '（当前为本地兜底内容：模型暂不可用；接入体检数据后方案会逐项对应你的页面。）'
  ].join('\n');
}

/* 写作文案引擎兜底：三版本成稿骨架（保证激励档拿到的交付物结构完整）。 */
function fallbackWritingDeep(content) {
  const topic = (content || '你的产品').replace(/\s+/g, ' ').slice(0, 40);
  return [
    '【AI 文案引擎 · 专业投放方案（本地兜底）】',
    '',
    '一、策略一句话：先打动「正在疼的人」，再说服「在比较的人」——钩子放在第一句的具体场景上。',
    '',
    '二、三版成稿',
    '【痛点直击型】标题：还在为「' + topic + '」熬夜？\n正文：直述最疼的瞬间 → 给出一步到位的解法 → 用「省下 2 小时」收尾 + CTA。',
    '【场景种草型】标题：那个把「' + topic + '」变简单的下午\n正文：还原一个真实使用场景 → 穿插 2 个细节 → 「你也可以」+ CTA。',
    '【信任背书型】标题：用了 30 天，我这样看「' + topic + '」\n正文：交代身份与使用时长 → 列 3 个可验证的事实 → 坦白一个不足 → CTA。',
    '',
    '三、渠道适配：小红书换场景化开头并打 3 个标签；朋友圈压到 4 行内；落地页把 CTA 前置到首屏按钮。',
    '四、行动建议：先投痛点版跑 CTR，出现高点击低转化时切信任版。',
    '',
    '（当前为本地兜底内容：模型暂不可用。）'
  ].join('\n');
}

/* 星座深度档兜底：概览给钩子，深度给「破局」——不只是把同一段话写长。 */
function fallbackAstrologyDeep(sign, name, mystic) {
  const s = signInfo[sign] || signInfo['白羊座'];
  const who = name ? name + '（' + sign + '）' : sign;
  const dayn = Number(todayYmd().replace(/-/g, ''));
  const si = SIGNS.indexOf(sign) >= 0 ? SIGNS.indexOf(sign) : 0;
  const PHASES = ['火星刑土星', '金星刑海王星', '木星拱太阳', '水星冲土星', '火星拱冥王星', '土星刑太阳'];
  const phase = PHASES[(si + dayn) % PHASES.length];
  if (mystic) {
    return [
      '【' + who + ' · 命运星盘详批】',
      '',
      '一、格局定性',
      '以守护星与' + s.element + '属性定命局基调：外表随和，内里有一套不肯让步的秩序感。核心课题是「先定边界，再谈交情」。',
      '',
      '二、吉凶详解',
      '当前行运 ' + phase + '：吉星在事业宫发力，凶星压在人际宫——结果是「事顺人不顺」：推动事情比维系关系容易，别把顺序搞反。',
      '',
      '三、三大领域预言',
      '事业财富：最该把握的窗口是把做过的事整理成能被别人直接引用的成果，它比新的开始更值钱。情感人际：宿命纠葛在「替别人情绪买单」，化解法是答应之前先问边界。健康：隐患在睡眠与久坐，规律比强度重要。',
      '',
      '四、避坑指南（三个禁忌）',
      '① 不替别人的焦虑接任务；② 不在深夜做重要决定（放 48 小时）；③ 不与 revisit 旧账的人争论对错——赢了嘴输了运。',
      '',
      '五、转运指南',
      '方位：座位朝东偏南；开运物：一件' + s.color + '的随身物；当日动作：睡前写下明天最重要的 1 件事。',
      '',
      '幸运元素：' + s.element + ' · 幸运数字 ' + s.lucky + ' · 幸运色 ' + s.color,
      '（当前为本地兜底内容：模型暂不可用。命理风格解读，仅供娱乐与自我觉察，不构成任何决策建议。）'
    ].join('\n');
  }
  return [
    '【' + who + ' · 心理相位破局报告】',
    '',
    '一、相位深挖',
    '当前行运 ' + phase + '。它带来的不是「倒霉」，而是一种特定的心理机制：你把「把事情做完」和「把事情做完美」绑在了一起，于是启动成本变高、拖延以「再准备一下」的形式出现。这不是懒，是相位压在完成回路上的典型表现。',
    '',
    '二、三大维度解析',
    '事业/财富：具体行为指令——把最重要的一件事安排在本周三下午之前处理，上午 9–11 点开口或落笔；财运上正财稳、偏财弱，看到「短期高回报」先放 24 小时。情感/人际：潜意识冲突点是「用猜测代替提问」；化解法是把真实需求说具体，一句「我希望你下次直接告诉我」胜过三次试探。身心/能量：压力藏在肩颈与睡眠；调节方法是睡前 10 分钟不碰屏幕，把明天第一件事写在纸上。',
    '',
    '三、破局之策',
    '针对 ' + phase + ' 的完成回路压制：今天选 1 件事，给它一个「 60 分就算完成」的交付形态，先交出去再迭代。行动方案：现在就发出那条你犹豫了一天的消息/文件。',
    '',
    '四、专属幸运指南',
    '幸运色：' + s.color + '；幸运数字：' + s.lucky + '；幸运方向：东偏南。',
    '',
    '（当前为本地兜底内容：模型暂不可用。运势是视角，不是答案；重大决定请基于事实。）'
  ].join('\n');
}

/* 紫微斗数输入归一：兼容【新富载荷】（content 为 JSON 字符串）与【旧平铺字段】（birth/hour/gender/content=focus）。
   返回 { pl } —— pl 是后续 prompt / 兜底 / 缓存键共用的唯一口径。 */
function ziweiPayload(b) {
  const raw = clean((b && (b.content || b.text)) || '', MAX_INPUT);
  const j = raw && raw.charAt(0) === '{' ? parseJsonLoose(raw) : null;
  const s = j || {};
  const bd = clean(s.birthDate || s.birth || (b && b.birth) || '', 20);
  const bt = clean(s.birthTime || s.time || (b && b.birthTime) || '', 10);
  const birthDate = /^\d{4}-\d{2}-\d{2}$/.test(bd) ? bd : '';
  const birthTime = /^\d{1,2}:\d{2}$/.test(bt) ? bt : '12:00';
  // 时辰：优先用页面直接选的十二时辰；没选则从出生钟点换算（子时 23:00–01:00，之后每两小时一辰）
  const hourRaw = clean(s.hour || (b && b.hour) || '', 10);
  const hh = Number(birthTime.split(':')[0]);
  const hour = ZIWEI_HOURS.indexOf(hourRaw) >= 0 ? hourRaw : (ZIWEI_HOURS[Math.floor(((hh + 1) % 24) / 2)] || '不清楚');
  const genderRaw = clean(s.gender || (b && b.gender) || '', 6);
  const focusRaw = j ? clean(s.focus || '', 30) : clean((b && b.focus) || raw, 30);
  const calRaw = clean(s.calendar || (b && b.calendar) || '', 8).toLowerCase();
  return {
    pl: {
      nick: clean(s.nick || (b && b.nick) || '', 12) || '访客',
      gender: ZIWEI_GENDERS.indexOf(genderRaw) >= 0 ? genderRaw : '不便透露',
      birth: birthDate,
      birthDate: birthDate,
      birthTime: birthTime,
      hour: hour,
      calendar: ZIWEI_CALENDARS.indexOf(calRaw) >= 0 ? calRaw : 'solar',
      leapMonth: !!(s.leapMonth === true || s.leapMonth === 'true' || (b && (b.leapMonth === true || b.leapMonth === 'true'))),
      // 旧契约里 content 就是关注方向；新契约里 content 是 JSON，focus 单独给
      focus: ZIWEI_FOCUS.indexOf(focusRaw) >= 0 ? focusRaw : '综合解读'
    }
  };
}

/* 把「能确定性算出来的」先算准：年柱干支、生肖、时辰、推算主星。
   ⚠ 口径：这是命理风格解读，不是精确排盘；农历入参只做立春前后属相修正，
   不做闰月折算表（不掌握每年节气交节时刻），页面与文案一律按娱乐与自我觉察呈现。 */
function ziweiBasics(pl) {
  const m = String(pl.birth || '').match(/^(\d{4})-(\d{2})-(\d{2})$/);
  const year = m ? Number(m[1]) : 1990;
  const month = m ? Number(m[2]) : 6;
  const gan = '甲乙丙丁戊己庚辛壬癸';
  const zhi = '子丑寅卯辰巳午未申酉戌亥';
  const animal = '鼠牛虎兔龙蛇马羊猴鸡狗猪';
  let y = year;
  if (pl.calendar === 'lunar' && month < 3) y = year - 1;
  const gi = ((y - 4) % 10 + 10) % 10;
  const zi = ((y - 4) % 12 + 12) % 12;
  const hourIdx = ZIWEI_HOURS.indexOf(pl.hour) >= 0 ? ZIWEI_HOURS.indexOf(pl.hour) : 12;
  return {
    year: y,
    pillar: gan[gi] + zhi[zi],
    zodiac: animal[zi],
    hour: pl.hour || '不清楚',
    star: ZIWEI_STARS[(gi + zi + hourIdx) % ZIWEI_STARS.length],
    gender: pl.gender || '不便透露',
    focus: pl.focus || '综合解读',
    calendar: pl.calendar === 'lunar' ? '农历' + (pl.leapMonth ? '（闰月）' : '') : '公历',
    tone: gi % 2 === 0 ? '先看全局再动手' : '先动手再校准'
  };
}

/* 紫微斗数本地兜底：模型不可用时也必须给出结构与深度都不塌的结果（概览 / 详批两档）。 */
function fallbackZiwei(pl, mode) {
  const k = ziweiBasics(pl || {});
  const f = ZIWEI_FOCUS.indexOf(k.focus) >= 0 ? k.focus : '综合解读';
  const focusLine = {
    '事业财运': '事业：把「被需要」变成「可交付」，今年适合把一项核心能力打磨到明显高于平均；财运以正财为主，偏财谨慎，大额决定放 48 小时再拍板。',
    '感情人际': '感情：关系里的多数消耗来自「猜」。把需求说具体，比反复试探有效；单身者更容易在共同做事的场景里遇到合适的人。',
    '健康提醒': '健康：先睡够，再谈效率。今年最容易透支的是颈椎、眼睛和情绪三条线，固定作息比补剂有用。',
    '当下决策': '决策：如果两个选项都说得通，选那个「做了可逆」的——保留退路的行动，比一次性的豪赌更接近好运。',
    '综合解读': '事业：先在一个具体位置建立确定性，再谈扩张；财运：正财稳、偏财波动，警惕「短期高回报」。'
  }[f];
  const head = [
    '【命盘速览】',
    '出生：' + (pl.birth || '未填') + '（' + k.calendar + '）' + ' · ' + pl.birthTime + '（' + k.hour + '） · ' + k.gender,
    '年柱：' + k.pillar + ' 年 · 生肖属' + k.zodiac + ' · 命宫主星（按出生信息推算）：' + k.star,
    ''
  ];
  if (mode === 'deep') {
    return head.concat([
      '【一、命盘总论】',
      '主星「' + k.star + '」坐命，底色是「' + k.tone + '」。你习惯把事做稳，不喜欢被临时打乱节奏；对认可的人极度大方，对消耗你的人会默默保持距离。核心课题是：在「稳」与「变」之间找到自己的节奏，而不是两头都想要。',
      '',
      '【二、十二宫速览】',
      '命宫：' + k.star + '坐守，自我要求高，外显从容内里较劲。',
      '兄弟：平辈助力中等，适合把关系用在共同做事上，而非纯人情往来。',
      '夫妻：重质量不重形式，最怕冷处理；把需求说具体，比反复试探有效。',
      '子女：偏晚成型，先立业后安顿更符合你的节奏。',
      '财帛：正财稳、偏财波动。收入曲线与能力积累同步，不靠运气跳升。',
      '疾厄：注意颈椎、眼睛与睡眠三条线，连续熬夜两天判断力明显下降。',
      '迁移：外出与异地机会有，但要提前确认边界与退路再答应。',
      '交友：圈子不大但黏性强，维护三五个长期关系比广撒网有用。',
      '官禄：适合在一个具体位置建立确定性，再谈扩张；专业深度是你的护城河。',
      '田宅：不动产决策宜慢，看现金流不看情绪。',
      '福德：独处充电效率高，但别把独处变成回避。',
      '父母：长辈影响偏早期，成年后更多靠自证。',
      '',
      '【三、事业与财运】',
      focusLine,
      '',
      '【四、感情与人际】',
      '真正长期的关系，都是一起做成过几件事沉淀下来的。今年适合主动维护那两三个「很久不联系也不会尴尬」的人。',
      '',
      '【五、健康提醒】',
      '精力曲线偏「前高后低」，重要的事放在上午；规律作息比任何补剂都有效。',
      '',
      '【六、大限流年（未来三年）】',
      '第一年：打基础，把一项能力做到明显高于平均，不宜分散。',
      '第二年：出现合作或新岗位窗口，先确认交付标准与边界再答应。',
      '第三年：收获期，前两年的积累开始被看见，适合谈长期安排。',
      '',
      '【七、十年大运走向】',
      '前半段以「建立确定性」为主：选定方向、积累可验证的成果；后半段以「放大」为主：把已验证的能力复制到更大的场景。中间会有一次明显的选择节点，判断标准是「哪条路留下更多退路」。',
      '',
      '【八、给此刻的一句话】',
      '命理给的是视角，不是剧本。把「想清楚」落成「先做一小步」，比任何解读都更改善运势。',
      '',
      '（当前为本地兜底内容：模型暂不可用。命理风格解读，仅供娱乐与自我觉察，不构成任何决策建议。）'
    ]).join('\n');
  }
  return head.concat([
    '【性格底色】',
    '主星「' + k.star + '」落在命宫，底色是「' + k.tone + '」。你习惯把事做稳，不喜欢被临时打乱节奏；对认可的人极度大方，对消耗你的人会默默保持距离。',
    '',
    focusLine,
    '',
    '【感情与人际】',
    '重质量不重数量：真正长期的关系，都是一起做成过几件事沉淀下来的。今年适合主动维护那两三个「很久不联系也不会尴尬」的人。',
    '',
    '【健康提醒】',
    '你的精力曲线偏「前高后低」，重要的事放在上午；连续熬夜两天，判断力会明显下降。',
    '',
    '【一句话建议】',
    '命理给的是视角，不是剧本。把「想清楚」落成「先做一小步」，比任何解读都更改善运势。',
    '',
    '（当前为本地兜底内容：模型暂不可用。命理风格解读，仅供娱乐与自我觉察，不构成任何决策建议。）'
  ]).join('\n');
}

function fallbackWriting(prompt, style, lengthLabel) {
  const topic = prompt.replace(/\s+/g, ' ').slice(0, 60) || '这个主题';
  const titles = {
    // 2026-12-02：补「通用」条目。此前落进默认分支只有 1 个标题，
    //   模板取 t[1] 得到 undefined，页面直接显示「备选标题：undefined」。
    '通用': [topic + '：一份可直接使用的写作草稿', '先把' + topic + '这件事说清楚的 3 个要点'],
    '小红书': ['为什么我建议你现在就开始' + topic, topic + '：3 个亲测有效的做法'],
    '公众号': [topic + '：从现象到方法的完整拆解', '关于' + topic + '，先别急着下结论'],
    '商务邮件': ['关于' + topic + '的确认与下一步', topic + '——进展同步与安排'],
    '短视频口播': ['3 秒讲清' + topic, '别再误解' + topic + '了'],
    '正式报告': [topic + '分析报告', '关于' + topic + '的情况说明']
  };
  const t = titles[style] || titles['通用'];
  return [
    '标题建议：' + t[0],
    '备选标题：' + (t[1] || t[0]),
    '',
    '开头：',
    '很多人第一次接触「' + topic + '」时，会把它当成一个简单的问题；真正开始做之后才发现，难点不在信息本身，而在如何判断、取舍和落地。',
    '',
    '正文：',
    '1. 先明确目标。写清楚「这件事要解决什么问题」，比堆更多信息更重要。',
    '2. 再拆解路径。把大目标拆成 2–3 个可以今天就开始的动作，每一步都要有可验证的结果。',
    '3. 最后处理阻力。提前写下最可能失败的原因，并为每一个原因准备一个替代方案。',
    '',
    '结尾：',
    '如果你也在处理「' + topic + '」，不妨先从最小的一步开始。真正拉开差距的，往往不是知道得更多，而是更早开始验证。',
    '',
    '（当前为本地兜底草稿，配置 LLM Key 后会生成更贴合语气的完整正文。建议长度：' + (lengthLabel || '中等') + '）'
  ].join('\n');
}

function normalizeRole(v) {
  const s = String(v || '').toLowerCase();
  if (s === 'dad' || s.indexOf('爸') >= 0 || s.indexOf('父') >= 0) return 'dad';
  if (s === 'mom' || s.indexOf('妈') >= 0 || s.indexOf('母') >= 0) return 'mom';
  if (s === 'kid' || s.indexOf('孩') >= 0 || s.indexOf('子') >= 0 || s.indexOf('女') >= 0) return 'kid';
  return 'all';
}

function dueToken(line) {
  const today = new Date();
  const map = { '今天': 0, '今日': 0, '明天': 1, '明日': 1, '后天': 2 };
  for (const k of Object.keys(map)) {
    if (line.indexOf(k) >= 0) {
      const d = new Date(today.getTime() + map[k] * 86400000);
      return { date: ymd(d), recurring: '' };
    }
  }
  const wk = line.match(/周([一二三四五六日天])/);
  if (wk) {
    const idx = '一二三四五六日'.indexOf(wk[1]) + 1;
    const target = idx === 7 ? 0 : idx;
    // “每周三”才是重复任务；“周五交阅读”是本周五的一次性截止。
    if (/每\s*周/.test(line)) return { date: '', recurring: 'weekly:' + target };
    const d = new Date(today);
    const delta = (target - today.getDay() + 7) % 7;
    d.setDate(today.getDate() + delta);
    return { date: ymd(d), recurring: '' };
  }
  const md = line.match(/(\d{1,2})\s*月\s*(\d{1,2})\s*日?/);
  if (md) {
    return { date: today.getFullYear() + '-' + pad(Number(md[1])) + '-' + pad(Number(md[2])), recurring: '' };
  }
  const slash = line.match(/(?:^|\s)(\d{1,2})\/(\d{1,2})(?:\s|$)/);
  if (slash) {
    return { date: today.getFullYear() + '-' + pad(Number(slash[1])) + '-' + pad(Number(slash[2])), recurring: '' };
  }
  return { date: todayYmd(), recurring: '' };
}

function fallbackHomework(text) {
  const lines = String(text || '').split(/\r?\n|；|;/).map(s => s.trim()).filter(Boolean).slice(0, 20);
  const items = [];
  const subjects = ['语文', '数学', '英语', '物理', '化学', '生物', '历史', '地理', '政治', '道法', '科学', '体育', '美术', '音乐', '编程'];
  lines.forEach((line, i) => {
    const when = dueToken(line);
    const subj = subjects.filter(s => line.indexOf(s) >= 0)[0] || '作业';
    let body = line
      .replace(/^[^\s：:]{1,8}(老师|家长|班主任)\s*[：:]?\s*/, '')
      .replace(/^(\d{1,2})[：:]\d{2}\s*/, '')
      .replace(/^(今天|今日|明天|明日|后天|周[一二三四五六日天]|截止[^，,。；;]*)\s*[，,：:]?\s*/, '')
      .trim();
    if (!body) body = line;
    if (body.indexOf(subj + '：') === 0) body = body.slice(subj.length + 1).trim();
    else if (body.indexOf(subj + ':') === 0) body = body.slice(subj.length + 1).trim();
    items.push({
      id: 'ai_' + Date.now().toString(36) + '_' + i,
      date: when.date,
      recurring: when.recurring,
      subject: subj,
      text: body.slice(0, 180),
      role: normalizeRole(line),
      type: 'homework',
      done: false,
      source: 'ai-tool-fallback'
    });
  });
  if (!items.length && String(text || '').trim()) {
    items.push({
      id: 'ai_' + Date.now().toString(36) + '_0',
      date: todayYmd(), recurring: '', subject: '作业',
      text: String(text).trim().slice(0, 180), role: 'all',
      type: 'homework', done: false, source: 'ai-tool-fallback'
    });
  }
  return items;
}

function parseHomeworkRows(text) {
  const items = [];
  String(text || '').split(/\r?\n/).forEach((raw, i) => {
    const line = raw.trim().replace(/^[-*•\d.\s]+/, '').replace(/｜/g, '|');
    if (!line || line.indexOf('|') < 0) return;
    const p = line.split('|').map(s => s.trim());
    if (p.length < 3) return;
    const when = p[0];
    const valid = /^\d{4}-\d{2}-\d{2}$/.test(when) || /^(daily|weekly:[0-6]|monthly:\d{1,2})$/.test(when);
    if (!valid) return;
    const recurring = /^(daily|weekly|monthly)/.test(when) ? when : '';
    items.push({
      id: 'ai_' + Date.now().toString(36) + '_' + i,
      date: recurring ? '' : when,
      recurring: recurring,
      subject: (p[1] || '作业').slice(0, 16),
      text: (p[2] || '').slice(0, 180),
      role: normalizeRole(p[3] || 'all'),
      type: 'homework',
      done: false,
      source: 'ai-tool'
    });
  });
  return items.slice(0, 20);
}

function fallbackImage(prompt, style, ratio, deep) {
  const p = prompt.replace(/\s+/g, ' ').slice(0, 80) || '一张有质感的品牌主视觉';
  const styles = {
    '写实摄影': 'editorial photography, natural light, 50mm lens, shallow depth of field',
    '3D 渲染': '3D render, soft studio lighting, octane render, clean composition',
    '插画': 'flat vector illustration, bold shapes, limited palette, editorial style',
    '赛博朋克': 'cyberpunk, neon reflections, cinematic haze, high contrast',
    '国风': 'Chinese ink painting, rice paper texture, elegant negative space',
    '极简海报': 'minimal poster design, strong grid, generous negative space, Swiss typography'
  };
  const st = styles[style] || 'modern commercial visual, cinematic lighting';
  if (deep) {
    return [
      '【完整视觉方案】',
      '',
      '一、创意定位',
      '一句话主张：把「' + p + '」讲成一个能在 1 秒内被看懂的画面，不做信息堆砌。',
      '受众感受目标：专业、可信、有一点高级的距离感。',
      '',
      '二、画面构成',
      '1. 主体：' + p + '。只保留一个视觉中心，其余元素一律降权。',
      '2. 陪体：1–2 个，且必须与主体产生明确关系（对比 / 衬托 / 指向）。',
      '3. 背景：做减法。留白面积不低于 30%，保证后期可放文案。',
      '4. 画幅：' + (ratio || '1:1') + '，主体放在三分法交点或中心偏上。',
      '',
      '三、光线与色彩',
      '主光方向明确（45° 侧上方），辅光只补暗部不求亮；色彩控制在 2–3 个主色内，背景降饱和。',
      '',
      '四、分镜（如做短视频，3 个镜头）',
      '镜 1（0–1.5s）：细节特写建立质感。',
      '镜 2（1.5–3.5s）：主体入画 + 环境关系。',
      '镜 3（3.5–6s）：留出文案区的收尾构图。',
      '',
      '五、英文提示词（4K 出图，可直接粘贴）',
      p + ', ' + st + ', ' + (ratio || '1:1') + ' aspect ratio, 4k, ultra detailed, professional color grading, clean composition, negative space for text, no text, no watermark',
      '',
      '六、负向提示词',
      'text, watermark, logo, lowres, blurry, distorted hands, extra limbs, oversaturated, cluttered background',
      '',
      '七、参数建议',
      '采样步数 30–40，引导系数 7–8，先出 4 张选构图，再对选中的一张做高清重绘。',
      '',
      '（当前为本地兜底内容：模型暂不可用。）'
    ].join('\n');
  }
  return [
    '画面方案：',
    '1. 主体：' + p + '。画面只保留一个视觉中心，避免元素互相抢注意力。',
    '2. 构图：采用' + (ratio || '1:1') + '画幅，主体偏中心或三分法位置，四周留出可放文案的安全区。',
    '3. 光线：主光柔和、方向明确；用一处高光或色彩对比把视线拉回主体。',
    '4. 色彩：控制在 2–3 个主色内，背景降低饱和度，让主体更突出。',
    '',
    '英文提示词：',
    p + ', ' + st + ', ' + (ratio || '1:1') + ' aspect ratio, high detail, no text, no watermark',
    '',
    '（把上面的英文提示词粘贴到 Midjourney / 即梦 / 可灵 / Flux 即可出图。当前接口输出创意方案与提示词。）'
  ].join('\n');
}

/* ---------------- LLM 调用 ---------------- */

async function callModel(llm, system, user, opts) {
  if (!llm || !llm.ENABLED || typeof llm.chat !== 'function') return null;
  try {
    const out = await llm.chat(system, user, false, opts);
    return typeof out === 'string' && out.trim() ? out.trim() : null;
  } catch (e) {
    console.warn('[ai-tool] llm:', e.message);
    return null;
  }
}

/* ── 2026-12-02 写作工具跑题自检 ──
   实测 8 个主题：曾把「咖啡店春季新品」写成春笋、把「宠物洗澡店」写成洗衣店。
   根因是模型在 temperature 0.7 下把「主题/要求」当成灵感、自己另找场景。
   这里用输入里的中文 n-gram 与成稿做交叠判断：完全无交叠 = 已经换了题材 →
   用更强约束 + 更低温度重试一次（不换模型、不动缓存语义）。 */
const CJK_STOP_CHARS = new Set('的了是我你他她它请帮我写一条篇个这那和与给到做用让是在有想需要风格长度内容文案文章新闻发布一下能可以怎么关于以及们把被对从为也就都还如果但是所以不要'.split(''));
/* 2026-12-03 收紧判定（旧实现是「任一 n-gram 命中即通过」）：
   「文案/推广/帮我写/一条」这类任务词本来就会出现在任何行业的成稿里，「一家」「独立」这种
   跨词 2 字碎片也算命中，结果「独立咖啡馆圣诞限定饮品」被写成非遗工艺仍判为合格，
   还被写进 10 分钟缓存。改成两步：先剔掉任务脚手架词，剩下的中文串才是主题；
   再按「主题字覆盖率」判：成稿覆盖 ≥35% 的主题字，或完整命中任一个 4 字连续片段，才算没跑题。
   字符覆盖对分词无依赖（2 字碎片噪声全部消失），短主题（≤3 个字）命中 1 个即通过，不会误杀。 */
const CJK_TASK_WORDS = /(帮我|请|麻烦|写|给|生成|创作|输出|一段|一篇|一条|一份|文案|推广|宣传|软文|种草|拔草|测评|要求|风格|篇幅|字数|关于|介绍|标题|正文|内容|文章|口语|正式|简短|详细|中文|一家|一个|新出的|这种|那种)/g;
// 主题 2 字片段的命中率阈值（不是「命中任意一个」）。
//   2026-12-04 实测 13 篇正常成稿：命中率 33–100%（11 篇在 83% 以上，另 1 篇 50%、1 篇 33%）；
//   两个真实跑题样本 0%（雨天窗边读书→大理攻略）和 17%（地铁上遇到老同学→第一次当小组长，只命中通用的「同学」）。
//   取 50% 时「深夜外卖少了一份」那篇切题稿（33%）被误判，白跑一次重试（4.8s → 11.9s），
//   所以降到 30%：仍高于两个跑题样本（0%、17%），同时不再误伤 33% 那篇。
//   低于阈值只会多跑一次既有重试（不丢稿、不换模板），代价有界。
const TOPIC_BIGRAM_MIN = 0.3;

// 去掉「秋天的」这类粘在词语尾部的虚词，否则短主题会变成「秋天的」而永远对不上正文
function trimParticles(s) {
  let a = 0, b = s.length;
  while (a < b && CJK_STOP_CHARS.has(s[a])) a++;
  while (b > a && CJK_STOP_CHARS.has(s[b - 1])) b--;
  return s.slice(a, b);
}

function topicProfile(content) {
  const text = String(content || '').replace(CJK_TASK_WORDS, ' ');
  const runs = text.match(/[\u4e00-\u9fa5]{2,}/g) || [];
  const chars = new Set();
  const longGrams = new Set();
  const bigrams = new Set();
  const terms = [];
  for (const run of runs) {
    const t = trimParticles(run);
    if (t) terms.push(t);
    for (const ch of run) if (!CJK_STOP_CHARS.has(ch)) chars.add(ch);
    for (let i = 0; i + 4 <= run.length; i++) {
      const g = run.slice(i, i + 4);
      let allStop = true;
      for (const ch of g) { if (!CJK_STOP_CHARS.has(ch)) { allStop = false; break; } }
      if (!allStop) longGrams.add(g);
    }
    // 主题自己的 2 字连续片段（从去虚词后的主题串取，不用跨词碎片）：
    //   2026-12-04 实测样本「写一段关于雨天在窗边读书的小记」→ 成稿写成大理攻略，
    //   覆盖率却 5/8=63%（天/窗/边/小/记 都是常见字），单靠覆盖率必误放。
    //   两端都必须是非虚词字：否则「读书的小记」会产出「的小」这种纯虚词片段，
    //   任何一篇文章里都有，等于白送一个通过名额（实测大理稿就是靠「的小」过的）。
    for (let i = 0; i + 2 <= t.length; i++) {
      const a = t[i], b = t[i + 1];
      if (!CJK_STOP_CHARS.has(a) && !CJK_STOP_CHARS.has(b)) bigrams.add(a + b);
    }
  }
  return { chars, longGrams, bigrams, terms };
}

// 返回判定细节而不是布尔值：跑题时要把命中分数打进日志，后续按真实样本调阈值。
//   hit/total = 命中主题字数/主题字数，cov = 覆盖率，strong = 是否靠 4 字连续片段通过，
//   short = 走的是极短主题（≤3 字）分支。
function topicCheck(content, out) {
  const { chars, longGrams, bigrams, terms } = topicProfile(content);
  const total = chars.size;
  const body = String(out || '');
  const res = { pass: false, hit: 0, total, cov: 0, strong: false, bigram: false, bigramHit: 0, bigramTotal: 0, bigramRatio: 0, short: total <= 3 };
  if (!total) {   // 纯英文/数字或全是任务词：不做判断，避免误判
    res.pass = true;
    res.cov = 1;
    return res;
  }
  // 「秋天」这类极短主题：必须整段出现（否则「夏天」也会因为共有「天」字被当成命中）
  if (res.short) {
    res.pass = terms.some(t => body.includes(t));
    res.hit = res.pass ? total : 0;
    res.cov = res.pass ? 1 : 0;
    return res;
  }
  let hit = 0;
  for (const ch of chars) if (body.includes(ch)) hit++;
  res.hit = hit;
  res.cov = hit / total;
  let gHit = 0;
  for (const b of bigrams) if (body.includes(b)) gHit++;
  res.bigramHit = gHit;
  res.bigramTotal = bigrams.size;
  // 没有可判的片段（主题已被任务词剔空）时不做额外要求，只看覆盖率。
  res.bigramRatio = bigrams.size ? gHit / bigrams.size : 1;
  res.bigram = gHit > 0;
  // 覆盖率是必要条件，但不是充分条件：主题字全是常见字时，一篇完全换题的稿子也能覆盖一半以上。
  //   光要求「命中任意一个 2 字片段」也不够——「同学」这种通用词足够把一篇写小组长的稿子送过关。
  //   所以看片段命中率：真在讲这个主题，不可能只命中主题里的通用词。
  if (res.cov >= 0.35 && res.bigramRatio >= TOPIC_BIGRAM_MIN) { res.pass = true; return res; }
  for (const g of longGrams) if (body.includes(g)) { res.strong = true; res.pass = true; break; }   // 4 字连续命中 = 强信号
  return res;
}

// 跑题日志：hit/total 与 cov 就是后续调阈值时要看的分数。
//   只打主题前 30 字，够定位样本、又不至于把长输入整段写进 err 日志。
/* 并行补写取先通过者（2026-12-04）。
   为什么换掉串行重试：30 主题实测重试率 13.3%，重试平均 7.3s（未重试 p50 3.8s），
   而 4 次重试里有 3 次是切题稿被自检误判 —— 串行重试让 13% 的用户白多等一倍，只为纠正 3 次误判。
   两路并发（温度 0.2 / 0.35）谁先通过自检就用谁：延迟 ≈ 单次，代价是这 13% 的请求多花一份 token
   （单次约 0.001 元，可忽略）。两路都不过时取评分更高的一路（保留“硬约束 + 低温”稿，比第一篇跑题稿更贴主题）。
   注：不做 AbortController 取消慢的那路 —— 慢路的结果本来也可能被采用，取消对正确性无益。 */
function firstPassing(promises, check, score) {
  return new Promise((resolve) => {
    let pending = promises.length, best = null, bestScore = -1, done = false;
    if (!pending) { resolve(null); return; }
    const settle = () => { if (!done && pending === 0) { done = true; resolve(best); } };
    promises.forEach((pr) => {
      Promise.resolve(pr).then((text) => {
        if (done || !text) return;
        const c = check(text);
        if (c.pass) { done = true; resolve(text); return; }
        const s = score ? score(c) : (Number(c.cov) || 0);
        if (s > bestScore) { bestScore = s; best = text; }
      }).catch(() => {}).then(() => { pending--; settle(); });
    });
  });
}

/* 日预算熔断判定（2026-12-04）。纯函数，便于单测：cap<=0 表示关闭熔断。 */
function budgetExceededByCost(cost, cap) {
  return Number(cap) > 0 && (Number(cost) || 0) >= Number(cap);
}

function logTopicMiss(stage, content, check) {
  console.warn('[ai-tool] 反跑题未通过(' + stage + '): hit=' + check.hit + '/' + check.total
    + ' cov=' + (check.cov * 100).toFixed(0) + '% strong=' + (check.strong ? 1 : 0)
    + ' bigram=' + check.bigramHit + '/' + check.bigramTotal + ' (' + (check.bigramRatio * 100).toFixed(0) + '%)'
    + ' short=' + (check.short ? 1 : 0) + ' topic=' + JSON.stringify(String(content || '').slice(0, 30)));
}

function buildPrompt(tool, b, mode) {
  const content = clean(b.content || b.text || b.prompt, MAX_INPUT);
  if (tool === 'astrology') {
    // ── 英文版（2026-10-27）：/en/horoscope/* 用 lang:'en' 委托独立模块 ──
    if (String(b.lang || '').toLowerCase() === 'en') {
      return require('./ai_astro_en').build(b, mode);
    }
    const sign = SIGNS.indexOf(b.sign) >= 0 ? b.sign : (SIGNS.indexOf(content) >= 0 ? content : '白羊座');
    const period = PERIODS[b.type] ? b.type : 'daily';
    const name = clean(b.name, 20);
    // 2026-10-27 心理版议题聚焦：前端选「人际/决策/情绪/成长」后，解读围绕议题展开（趣味互动的一部分）
    const focus = clean(b.focus, 12);
    const focusLine = focus ? ('（用户此刻最关心的议题：' + focus + ' —— 相位解读与建议全部围绕它展开，不要泛泛而谈）\n') : '';
    // 版本口吻：psych=心理版（默认，/tool/astrology.html 破局报告）；mystic=神秘版（/astro/ 吉凶预警→命盘详批）
    const mystic = clean(b.style, 12) === 'mystic';
    // 星座速配：signA×signB 合盘，第一行必须是机器可解析的「配对指数：NN/100」
    // b.deep=true → 激励解锁的【完整相处手册】（免费档给指数+基础解读，深度档给行动方案）
    if (mode === 'compat') {
      const signA = SIGNS.indexOf(b.signA) >= 0 ? b.signA : (SIGNS.indexOf(content) >= 0 ? content : '白羊座');
      const signB = SIGNS.indexOf(b.signB) >= 0 ? b.signB : '天秤座';
      if (b.deep) {
        return {
          content, sign: signA + '×' + signB, signA, signB, period: 'compat', mode, style: mystic ? 'mystic' : 'psych',
          system: '你是一位精通占星与关系心理学的合盘导师，写得具体、可执行、不空洞。只输出中文正文，不要 Markdown 代码块，不给感情以外的建议。',
          user: '请为「' + signA + '」和「' + signB + '」写一份【完整相处手册】（600–800 字）。\n' +
            '严格按四段输出，小标题用【一、…】：\n' +
            '一、相处节奏：磨合期最容易出问题的头 30 天，给一个具体的节奏安排（多久联系一次、什么话题先避开）\n' +
            '二、争吵修复：基于两个星座的元素冲突，写出他们典型的吵架模式，以及「和好的具体步骤」（不是「多沟通」这种空话）\n' +
            '三、仪式感清单：给 3 个专属这对组合的具体仪式（具体到做什么、什么时候做）\n' +
            '四、长期避坑：指出这段关系一年后最可能死在哪个问题上，给一条预警线\n\n' +
            '结尾一行：「速配解读仅供娱乐，感情的答案在你们自己手里。」'
        };
      }
      return {
        content, sign: signA + '×' + signB, signA, signB, period: 'compat', mode, style: mystic ? 'mystic' : 'psych',
        system: '你是一位精通占星与元素互动、表达克制又不失趣味的命理作者。只输出中文正文，不要 Markdown 代码块。判断要明确，不两头堵，不制造焦虑，不给感情以外的建议。',
        user: '请为「' + signA + '」和「' + signB + '」写一份星座速配报告（250–350 字）。\n' +
          '第一行必须是「配对指数：NN/100」，NN 是 40–97 的整数（结合两星座元素互动给出明确判断）。\n' +
          '然后四段，小标题用【】：\n' +
          '【缘分底色】从' + signA + '与' + signB + '的元素（火土风水）互动切入，2–3 句\n' +
          '【相处亮点】1–2 条具体到场景的亮点\n' +
          '【易踩的雷】1–2 条，每条给一个规避动作\n' +
          '【开运建议】给这对组合一条具体可做的开运做法\n' +
          '结尾一行：「速配解读仅供娱乐，感情的答案在你们自己手里。」'
      };
    }
    // 概览 = 钩子（走查文档口径：不要「整体/事业/感情/财运/健康」的通用套话——
    // 用一个词的能量标签 + 一个具体相位 + 一句金句，让用户想看「破局点」到底是什么）。
    if (mode === 'deep') {
      if (mystic) {
        return {
          content, sign, period, mode, style: 'mystic',
          system: '你是一位精通传统占星的命理宗师，写「命运详批」：权威、宿命感、判断精准，绝不模棱两可。只输出中文正文，不要 Markdown 代码块，不编造投资/医疗建议，不制造恐慌但敢于下判断。',
          user: focusLine + '请为「' + sign + '」写一份' + PERIODS[period] + '【命运星盘详批】（600–800 字）' + (name ? '，称呼对方为「' + name + '」' : '') + '。\n' +
            '严格按五段输出，小标题用【一、…】中文编号：\n' +
            '一、格局定性：以守护星与元素定' + sign + '的命局基调（2–3 句，敢下定性）\n' +
            '二、吉凶详解：当前行运中吉星（木/金）与凶星（土/火）的交战结果，谁赢、赢在哪\n' +
            '三、三大领域预言：事业财富（具体机会点，指明哪类事）、情感人际（宿命纠葛与化解）、健康（风险预警）\n' +
            '四、避坑指南：列出三个这段时间【绝对不要做】的禁忌行为\n' +
            '五、转运指南：具体的方位 + 开运物 + 一个当日可做的开运动作\n\n' +
            '结尾附一行幸运元素与一行：「命理风格解读，仅供娱乐与自我觉察，不构成任何决策建议。」'
        };
      }
      return {
        content, sign, period, mode, style: 'psych',
        system: '你是一位资深心理占星师，写「相位破局报告」：把天象翻译成潜意识机制，再落到具体动作，心理学导向、有力量感，严禁模棱两可。只输出中文正文，不要 Markdown 代码块，不编造投资/医疗建议。',
        user: focusLine + '请为「' + sign + '」生成【心理相位破局报告】（' + PERIODS[period] + '，600–800 字）' + (name ? '，称呼对方为「' + name + '」' : '') + '。\n' +
          '严格按四段输出，小标题用【一、…】中文编号：\n' +
          '一、相位深挖：指出 1–2 个当下关键行运相位（写法如「火星刑土星」），不仅说好坏，要解释【为什么】会有这种感受与卡点\n' +
          '二、三大维度解析：事业/财富——给出具体到「哪一天做什么」的行为指令（如：建议在周三下午处理重要合同）；情感/人际——点出潜意识里的冲突点与化解法；身心/能量——指出压力藏在身体哪个部位，给具体调节方法\n' +
          '三、破局之策：针对最关键的相位冲突，给一个今天就能执行的行动方案（具体到时间与动作）\n' +
          '四、专属幸运指南：幸运色（具体到色号感觉，如「雾霾蓝」）、幸运数字、幸运方向\n\n' +
          '结尾附一行：「运势是视角，不是答案；重大决定请基于事实。」'
      };
    }
    if (mystic) {
      return {
        content, sign, period, mode, style: 'mystic',
        system: '你是一位精通传统占星的命理大师。只输出中文正文，不要 Markdown 代码块，判断干脆，不带「可能也许」，不编造投资/医疗建议。',
        user: focusLine + '请为「' + sign + '」写一份' + PERIODS[period] + '命盘指引（120–180 字，宁短勿水）。\n' +
          '结构（带【】小标题）：\n' +
          '①【吉凶定调】直接给等级：大吉 / 小吉 / 平 / 小凶 / 大凶，并一句话说明\n' +
          '②【天象预警】点出一个具体星象（写法如「水星逆行入你的财帛宫」）及它动的哪件事\n' +
          '③【好运时段】给出具体时段（如「巳时 9–11 点」或「晚饭后一小时」）\n' +
          '④【解锁预告】一句悬念：「你的命盘中已捕捉到一个【命运转折点】，详批中指明化解之法。」\n' +
          '严禁写「整体不错、注意休息」这类套话。'
      };
    }
    return {
      content, sign, period, mode, style: 'psych',
      system: '你是一位精通现代心理占星的专家，说话专业、克制、有现代感。只输出中文正文，不要 Markdown 代码块，不编造投资/医疗建议。',
      user: '请为「' + sign + '」写一份' + PERIODS[period] + '简报（120–180 字，宁短勿水）。\n' +
        '结构（带【】小标题）：\n' +
        '①【能量状态】只用一个词定义今天（如：蓄势待发 / 情绪暗涌 / 财运爆发）\n' +
        '②【核心相位】点出一个具体相位（写法如「月亮刑土星」）并用一句话说明它对' + sign + '的影响\n' +
        '③【今日金句】一句有启发性的箴言，禁止鸡汤套话\n' +
        '④【解锁预告】一句悬念：「你的星盘中已捕捉到一个【深度相位破局点】，破局报告中给出化解动作。」'
    };
  }
  if (tool === 'ziwei') {
    const pl = ziweiPayload(b).pl;
    const k = ziweiBasics(pl);
    const sys = '你是一位精通紫微斗数、表达克制的命理作者。只输出中文正文，不要使用 Markdown 代码块。' +
      '不许编造具体投资建议、医疗诊断或必然发生的事件，不许制造焦虑。' +
      '每一段都要给出可执行的动作或明确的判断，禁止「你可能…也可能…」这类两头堵的空话。';
    if (mode === 'deep') {
      return {
        content: pl.focus, mode, pl,
        system: sys,
        user: '请基于下列出生信息，写一份完整的紫微斗数命理详批（1200–1800 字，中文）：\n' +
          '称呼：' + pl.nick + '（' + k.gender + '）\n' +
          '出生：' + pl.birth + '（' + k.calendar + '）' + pl.birthTime + '（' + k.hour + '）\n' +
          '确定性参考：年柱 ' + k.pillar + ' · 生肖属' + k.zodiac + ' · 命宫主星（推算）' + k.star + '\n' +
          '最想了解：' + k.focus + '\n\n' +
          '严格按以下八段输出，小标题用【一、…】中文编号，不要增删段落：\n' +
          '一、命盘总论（命宫主星的性格底色 + 核心课题，2–3 句）\n' +
          '二、十二宫速览（命宫/兄弟/夫妻/子女/财帛/疾厄/迁移/交友/官禄/田宅/福德/父母，每宫 1 句）\n' +
          '三、事业与财运（结合「' + k.focus + '」重点展开）\n' +
          '四、感情与人际\n五、健康提醒\n' +
          '六、大限流年（未来三年，每年一句具体判断）\n' +
          '七、十年大运走向（分前半段/后半段，指出一次关键选择节点）\n' +
          '八、给此刻的一句话建议\n\n' +
          '结尾必须附一行：「命理风格解读，仅供娱乐与自我觉察，不构成任何决策建议。」'
      };
    }
    return {
      content: pl.focus, mode, pl,
      system: sys,
      user: '请基于下列出生信息，写一份紫微斗数命盘概览（约 300 字，中文）：\n' +
        '称呼：' + pl.nick + '（' + k.gender + '）\n' +
        '出生：' + pl.birth + '（' + k.calendar + '）' + pl.birthTime + '（' + k.hour + '）\n' +
        '确定性参考：年柱 ' + k.pillar + ' · 生肖属' + k.zodiac + ' · 命宫主星（推算）' + k.star + '\n' +
        '最想了解：' + k.focus + '\n\n' +
        '四段：①命宫与主星一句话 ②性格底色（2 句）③围绕「' + k.focus + '」给出当前最该注意的一件事 ④一句可直接执行的建议。\n' +
        '结尾附一行：「命理风格解读，仅供娱乐与自我觉察，不构成任何决策建议。」'
    };
  }
  if (tool === 'homework') {
    if (mode === 'deep') {
      // AI 导师档（激励解锁）：不是把清单重复一遍，而是给每科「怎么辅导」的抓手
      return {
        content,
        system: '你是经验丰富的家庭导师，熟悉小学到初中的课程要点。只输出中文正文，不要 Markdown 代码块。讲解要具体到知识点，不空谈学习方法，不代替孩子完成作业。',
        user: '今天是 ' + todayYmd() + '。下面是从班级群整理出的作业任务，请写一份【AI 导师讲解】（每条任务 80–120 字）：\n\n' + content +
          '\n\n每条任务按这个结构讲：①考察的知识点（具体到章节/题型）②孩子最容易错的地方 ③家长引导的一句话问法（用提问引导，不直接给答案）。开头加一行总览：今晚作业的重点与建议顺序。'
      };
    }
    return {
      content,
      system: '你是家庭作业整理助手。任务是把家长粘贴的班级群消息整理成结构化作业条目。只输出任务行，不要解释，不要表头。每行严格使用竖线分隔：日期|科目|作业内容|角色。日期用 YYYY-MM-DD；如果是每周重复，用 weekly:1（周一）到 weekly:0（周日）；每天重复用 daily。角色只能是 dad、mom、kid、all 之一。没有明确日期就用今天。最多输出 20 行。',
      user: '今天是 ' + todayYmd() + '。请把下面的群消息整理成任务行：\n\n' + content
    };
  }
  if (tool === 'seocheck') {
    return {
      content,
      system: '你是资深的 SEO/GEO 增长顾问。基于给到的落地页体检数据，输出一份可执行的【AI 深度整改方案】。只输出中文正文，不要 Markdown 代码块。每条建议都具体到「改哪个元素、怎么改、为什么」，不重复体检里已给出的泛泛建议。',
      user: '落地页体检数据（JSON）：' + content + '\n\n' +
        '严格按四段输出，小标题用【一、…】：\n' +
        '一、总评与杠杆点：这个分数下最先改哪 2 处收益最大（说清为什么是它们）\n' +
        '二、搜索可见性：标题/描述/结构化数据的具体改法（直接给出改写后的示例文案）\n' +
        '三、AI 答案引擎（GEO）：怎么让这个页面更容易被 AI 引用——给出可直接粘贴的 llms.txt 草稿与 2 段「可被引用的段落式正文」写法\n' +
        '四、七天整改清单：按天列出 7 个具体动作，每天一条，做完能复测'
    };
  }
  if (tool === 'tarot') {
    // 塔罗：b.cards = 数组（牌名+正逆位），b.question = 求问者问题（可空），b.spread = 'daily'|'three'
    let cards = Array.isArray(b.cards) ? b.cards : null;
    try { if (!cards && b.content && b.content.trim().startsWith('[')) cards = JSON.parse(b.content); } catch (e) {}
    cards = (cards || []).slice(0, 3).map(c => ({
      name: clean(c && c.name, 12) || '愚人',
      reversed: !!(c && c.reversed),
    }));
    if (!cards.length) cards = [{ name: '愚人', reversed: false }];
    const q = clean(b.question, 60);
    const cardDesc = cards.map((c, i) => (i + 1) + '. ' + c.name + (c.reversed ? '（逆位）' : '（正位）')).join('、');
    const sys = '你是一位表达克制的塔罗解读师。只输出中文正文，不要 Markdown 代码块。' +
      '解读基于牌面象征与逆位含义，具体、可执行，不许制造焦虑，不许预测死亡/疾病/确定性灾祸，不给投资与医疗建议。';
    if (mode === 'deep') {
      return {
        content: q, mode, cards,
        system: sys,
        user: '塔罗阵型：' + (String(b.spread) === 'three' ? '三牌阵（过去-现在-未来）' : '每日一抽') +
          '。抽到的牌：' + cardDesc + '。' + (q ? '求问者的问题：' + q : '求问者没有说具体问题。') + '\n\n' +
          '请写一份完整的塔罗解读（500–800 字，中文），严格按四段，小标题用【一、…】：\n' +
          '一、牌面信息：每张牌的象征要素与正/逆位在这个位置的含义（逐张 2–3 句）\n' +
          '二、牌与牌的对话：几张牌连起来讲了一个什么故事，核心矛盾或推动力是什么\n' +
          '三、给你的行动建议：结合问题给出 2–3 条本周内可执行的具体动作\n' +
          '四、一句提醒：抽牌者此刻最需要记住的一句话\n\n' +
          '结尾必须附一行：「塔罗解读是自我觉察的镜子，仅供娱乐，不构成任何决策建议。」'
      };
    }
    return {
      content: q, mode, cards,
      system: sys,
      user: '塔罗阵型：' + (String(b.spread) === 'three' ? '三牌阵（过去-现在-未来）' : '每日一抽') +
        '。抽到的牌：' + cardDesc + '。' + (q ? '求问者的问题：' + q : '') + '\n\n' +
        '请写一段塔罗解读（约 200 字，中文）：先逐张一句话点出牌义，再给一条今天/本周可执行的建议。' +
        '结尾附一行：「塔罗解读仅供娱乐，不构成任何决策建议。」'
    };
  }
  if (tool === 'writing') {
    const style = clean(b.style, 20) || '通用';
    const length = clean(b.length, 20) || '中等';
    const lengthHint = length === '短' ? '300 字左右' : length === '长' ? '1000 字左右' : '600 字左右';
    if (mode === 'deep') {
      // AI 文案引擎档（激励解锁）：一稿 → 三版本 + 渠道适配，交付物能直接投放
      return {
        content,
        // 2026-12-02 反跑题：主题前置 + 铁律（深度档同样会自己换题材）
        system: '你是资深投放文案总监，擅长一稿多投。铁律：只能围绕用户给出的主题写，禁止替换成其他行业或场景，禁止编造与主题无关的产品/人物/地名，禁止留占位符。只输出中文正文，不要 Markdown 代码块。每版成稿都要能直接发布。',
        user: '主题/要求（最高优先级，不得改动主题）：' + content + '\n风格基调：' + style + '。\n\n' +
          '请输出【AI 文案引擎 · 专业投放方案】，严格按四部分，小标题用【一、…】：\n' +
          '一、策略一句话：这条内容打谁的什么心理，用什么钩子\n' +
          '二、三版成稿（每版 200–300 字，标题 + 正文，风格分别为：痛点直击型 / 场景种草型 / 信任背书型）\n' +
          '三、渠道适配：小红书 / 朋友圈 / 落地页各怎么改（开头第一句怎么换、标签怎么打）\n' +
          '四、行动建议：先投哪一版、配什么 CTA、什么信号出现时换版本'
      };
    }
    return {
      content,
      // 2026-12-02 反跑题：主题前置 + 四条铁律（此前把主题当灵感、自己换行业）
      system: '你是资深中文写作助手，擅长把模糊需求写成可直接使用的成稿。铁律：'
        + '① 用户给的主题、行业、产品或对象是你唯一可以写的对象，禁止替换成别的行业或场景；'
        + '② 禁止编造与主题无关的产品、人物、地名、活动；'
        + '③ 禁止留占位符（不要出现 [公司名]、XX、括号占位符），信息不足就用用户已给的信息写；'
        + '④ 只输出正文，不解释创作过程，不使用 Markdown 代码块。语言自然、具体、有信息密度，避免空话和套话。',
      user: '主题/要求（最高优先级，必须完全围绕它写，一个字都不能改题）：' + content + '\n\n'
        + '写作风格：' + style + '\n篇幅：' + lengthHint + '\n\n'
        + '先给标题，再给正文；结尾给一句可执行的行动建议。'
        + '写之前确认一遍：正文每一句都还在讲上面这个主题，没有换成别的题材。'
    };
  }
  const style = clean(b.style, 20) || '写实摄影';
  const ratio = clean(b.ratio, 10) || '1:1';
  if (mode === 'deep') {
    return {
      content, style, ratio, mode,
      system: '你是视觉创意总监。输出可直接拿去出图的完整视觉方案。只输出中文正文与英文提示词，不要 Markdown 代码块。英文提示词必须是一段逗号分隔、可直接粘贴的描述。',
      user: '需求：' + content + '\n风格：' + style + '\n画幅：' + ratio + '\n\n' +
        '严格按七段输出，小标题用【一、…】中文编号：\n' +
        '一、创意定位（一句话主张 + 受众感受目标）\n' +
        '二、画面构成（主体 / 陪体 / 背景 / 画幅，各 1 句）\n' +
        '三、光线与色彩\n' +
        '四、分镜（做短视频时的 3 个镜头，含时间）\n' +
        '五、英文提示词（4K 出图，一段逗号分隔描述，含风格、光线、构图、画幅、no text, no watermark）\n' +
        '六、负向提示词\n' +
        '七、参数建议（采样步数 / 引导系数 / 出图流程）'
    };
  }
  return {
    content, style, ratio, mode,
    system: '你是视觉创意总监。根据用户需求输出中文画面方案和一段英文出图提示词。只输出正文，不要 Markdown 代码块。英文提示词必须是一段可直接粘贴到绘图模型的逗号分隔描述，包含主体、风格、光线、构图、画幅，并注明 no text, no watermark。',
    user: '需求：' + content + '\n风格：' + style + '\n画幅：' + ratio + '\n\n请输出：画面方案（3–5 条，中文）+ 英文提示词（1 段）。'
  };
}

module.exports = function register(ctx) {
  const { app, security, llm } = ctx || {};
  if (!app) throw new Error('[routes_ai_tool] missing ctx.app');

  // 读今日花费并判定；结果缓存 30s（写量大时不为每次生成多打一条 SQL）。
  async function budgetExceeded() {
    if (!(LLM_DAILY_BUDGET_CNY > 0)) return _budgetCache.exceeded = false;
    if (Date.now() - _budgetCache.at < 30000) return _budgetCache.exceeded;
    let u = null;
    try { u = await llm.usageToday(); } catch (e) { u = null; }
    const cost = u ? Number(u.cost_est_cny) || 0 : 0;
    // known=false（pool 未挂/DB 抖）时按未超预算处理：宁可多花几毛钱，也不因读不到用量把免费工具关停。
    const exceeded = !!(u && u.known && budgetExceededByCost(cost, LLM_DAILY_BUDGET_CNY));
    _budgetCache = { at: Date.now(), exceeded, cost, calls: u ? Number(u.calls) || 0 : 0, known: !!(u && u.known) };
    if (exceeded) console.warn('[ai-tool] 日预算熔断 cost=' + cost.toFixed(4) + ' ≥ ' + LLM_DAILY_BUDGET_CNY + ' CNY（本次及后续请求降级为缓存/兜底）');
    return exceeded;
  }

  app.post('/api/ai-tool', async (req, res) => {
    const t0 = Date.now();
    const b = req.body || {};
    const tool = clean(b.tool, 20).toLowerCase();
    if (TOOLS.indexOf(tool) < 0) {
      return res.status(400).json({ ok: false, error: 'UNKNOWN_TOOL', tools: TOOLS });
    }
    if (!rateOk(req)) {
      res.setHeader('Retry-After', '60');
      return res.status(429).json({ ok: false, error: 'RATE_LIMIT', message: '请求过于频繁，请 1 分钟后再试' });
    }

    const mode = resolveMode(tool, b);
    let p;
    try { p = buildPrompt(tool, b, mode); } catch (e) { return res.status(400).json({ ok: false, error: 'BAD_REQUEST' }); }
    if (tool === 'homework' && !p.content) return res.status(400).json({ ok: false, error: 'EMPTY_TEXT' });
    if (tool !== 'astrology' && tool !== 'ziwei' && tool !== 'tarot' && !p.content) return res.status(400).json({ ok: false, error: 'EMPTY_TEXT' });
    // 紫微斗数：出生日期是主输入（缺它/格式不对就没有意义的结果），必填且校验格式
    if (tool === 'ziwei' && !/^\d{4}-\d{2}-\d{2}$/.test(p.pl.birth || '')) {
      return res.status(400).json({ ok: false, error: 'BAD_BIRTH', message: '请填写有效的出生日期（年-月-日）' });
    }

    // ⚠ 缓存键必须覆盖 mode 与 ziwei 全量出生信息：
    // 否则①概览与详批会互相串味 ②两个生日不同、关注项相同的用户会命中同一份解读
    const cacheKey = crypto.createHash('sha1').update([
      tool, mode, p.content,
      clean(b.style, 20), clean(b.length, 20), clean(b.type, 20), clean(b.ratio, 10),
      clean(b.sign, 20), clean(b.name, 20), clean(b.focus, 12),
      tool === 'ziwei' ? JSON.stringify(p.pl) : '',
      tool === 'tarot' ? JSON.stringify(p.cards || []) + '|' + String(b.spread || '') : ''
    ].join('|')).digest('hex');
    const hit = cacheGet(cacheKey);
    if (hit) {
      res.setHeader('X-AI-Cache', 'HIT');
      return res.json(Object.assign({}, hit, { ms: Date.now() - t0, cached: true }));
    }

    // 深度档要更长：maxTokens 装不下会被截断成半截报告（曾经 900 装 2000 字详批）
    // ⚠ 2026-10-30 实测修正（流式 dump 出来的真因）：sensenova-6.8-flash-lite 是【推理模型】，
    //   流式先发 delta.reasoning（思维链）再发 delta.content（正文），两者【共用 max_tokens 配额】。
    //   实测 max_tokens=200 时正文被思维链吃光 → 0 字；=2200 时约 1900 字正文。
    //   所以配额必须给思维链留出余量，否则表现为"生成成功但只有半截/空"。
    const maxTokens = mode === 'deep'
      ? (tool === 'ziwei' ? 5000 : 3200)
      : (tool === 'seocheck' ? 3000 : (tool === 'writing' ? 2000 : (tool === 'ziwei' ? 2000 : 1500)));
    // 本次请求【自己的】失败记录。不要把“刚才为什么失败”读成 llm 的模块级状态：
    //   并发时 A 请求的 429 会被 B 请求读到，B 只是一次卡死超时却被当成限流而跳过补生成，
    //   直接把模板兜底发给用户。trace 跟着 opts 一路传到 llm.chat/chatStream。
    const trace = (llm && llm.createTrace) ? llm.createTrace() : {};
    const opts = Object.assign({
      trace,
      // 配额上调后生成时间可能超过原 45s；流式已经把首 token 提前到 ~9s，上限放宽不影响体感
      // 2026-12-03 复核（22 个成功样本，2000 token 成稿）：p50 12.9s / p90 16.8s /
      //   最大 31.7s 且是正常成稿（finish=stop）——所以不能把上限压到 22s。
      // ⚠ 写作档已改走空闲超时（见下面 streamOpts），这里的 30s 只适用于：
      //   其它工具、以及写作档的非流式回退；深度档保持 60s。
      timeoutMs: mode === 'deep' ? 60000 : 30000,
      // 2026-12-01：免费工具关掉思维链。默认模型是推理模型，thinking 与正文共用 max_tokens，
      //   实测「同一提示 max_tokens=1200 → 34.5s / 正文 0 字」→ callModel 拿到空串 → 整条工具链路
      //   退化成 30s 后的本地兜底（12-01 实测 astrology 连续两次 source=fallback）。
      //   关掉后同一提示 3.5s / 正文 192 字（finish=stop）。
      thinking: { type: 'disabled' },
      maxTokens: maxTokens,
      // 2026-12-02：写作档 0.7 → 0.45（深度 0.6）。0.7 下模型容易把主题当灵感另起题材。
      temperature: tool === 'homework' ? 0.3
        : (mode === 'deep' ? (tool === 'writing' ? 0.6 : 0.7) : (tool === 'writing' ? 0.45 : 0.5))
    }, TOOL_LLM || {});

    /* 写作档一律走流式通道取正文（不推给浏览器时 onDelta 传 null）：
       只有流式才能判断「还在出字」，才能用空闲超时替代整段硬超时。
       背景：实测慢样本 31.7s 才写完，30s 硬超时把它砍掉 → 再补生成一次 → 用户等 48–56s。
       现在只要一直在出字就不砍；hardTimeoutMs 只是 180s 的兜底，正常永远碰不到。 */
    const streamOpts = Object.assign({}, opts, { idleTimeoutMs: 30000, hardTimeoutMs: 180000 });
    const callPlain = (system, user, extra) => callModel(llm, system, user, Object.assign({}, opts, extra || {}));
    // 流式失败后什么时候值得再用非流式试一次：
    //   · HTTP 4xx/5xx、EMPTY_STREAM（供应商回 JSON 而非 SSE）= 很可能不支持 stream，值得回退；
    //   · 限流/超时/不可达 = 再发一次只是把等待翻倍，直接交给补生成/兜底。
    const streamUnsupported = () => {
      const f = trace.lastFailure;
      return !!f && f.kind === 'other';
    };
    // 本次请求内一旦确认这家不支持 stream，后续重试（跑题自检/补生成）就不再试探，
    //   否则每次重试都多打一次注定失败的流式请求。
    let streamBroken = false;
    const callWriting = async (system, user, extra) => {
      if (!llm || !llm.ENABLED) return null;
      if (streamBroken || typeof llm.chatStream !== 'function') return callPlain(system, user, extra);
      const out = await llm.chatStream(system, user, Object.assign({}, streamOpts, extra || {}), null);
      if (out) return out;
      if (!streamUnsupported()) return null;
      streamBroken = true;
      return callPlain(system, user, extra);   // 非流式回退（只此一次）
    };

    /* ── 2026-10-30 首 token 流式 ──
       整包返回实测：deep 33–35s / 概览 5–8.6s，用户全程空白等待。stream=1 时改走 SSE：
       边生成边推 delta，收尾推一条 done（字段与非流式 JSON 完全一致，含 understood /
       source / 本地兜底文案），调用方拿到 done 后以 done 为准覆盖增量文本。
       ⚠ homework 不流式：输出要过 parseHomeworkRows 结构化解析，中途文本对用户没有意义，
         且实测仅 5s，不是痛点。
       ⚠ 缓存命中不走流式（本来就是毫秒级，多一次 SSE 握手反而更慢）。 */
    const wantStream = (b.stream === true || b.stream === 1 || b.stream === '1')
      && tool !== 'homework'
      && llm && typeof llm.chatStream === 'function';

    // 预算熔断在发起调用前判定：超限就当成「模型本次没给正文」→ 走缓存/兜底，
    //   流式请求也照常发 done 事件（前端不会卡在等待里）。
    const budgetLimited = await budgetExceeded();

    let out = null;
    let sseDone = false;
    if (wantStream) {
      res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
      res.setHeader('Cache-Control', 'no-cache, no-transform');
      res.setHeader('Connection', 'keep-alive');
      res.setHeader('X-Accel-Buffering', 'no');   // 反向代理不缓冲，否则流式被攒成整包
      try { res.flushHeaders && res.flushHeaders(); } catch (e) {}
      if (budgetLimited) {
        out = null;   // 熔断：不调模型，直接进兜底（下面统一发 done）
      } else {
        try {
          out = await llm.chatStream(p.system, p.user, tool === 'writing' ? streamOpts : opts, function (piece) {
            try { res.write('data: ' + JSON.stringify({ type: 'delta', text: piece }) + '\n\n'); } catch (e) {}
          });
          // 供应商不支持 stream 时，这一次也能拿到正文（只是浏览器看不到逐字效果）
          if (!out && tool === 'writing' && streamUnsupported()) { streamBroken = true; out = await callPlain(p.system, p.user); }
        } catch (e) {
          out = null;   // 流式失败：out=null → 走本地兜底，done 事件照发，不会变成断流
        }
      }
      sseDone = true;
    } else {
      out = budgetLimited ? null
        : (tool === 'writing' ? await callWriting(p.system, p.user) : await callModel(llm, p.system, p.user, opts));
    }

    let result = '';
    let understood = null;
    let source = 'llm';
    let topicRetried = false;   // 主题自检重试（成稿与输入无交叠）
    let refillTried = false;    // 模型空返回后的补生成
    let topicFixed = false;     // 主题重试是否真的换出了贴合主题的正文

    if (tool === 'homework') {
      if (mode === 'deep') {
        // AI 导师档：输出是讲解正文，不是结构化任务行——不过 parseHomeworkRows
        if (!out) { source = 'fallback'; result = fallbackHomeworkTutor(p.content); }
        else result = out;
      } else {
        const parsed = out ? parseHomeworkRows(out) : [];
        const fallback = fallbackHomework(p.content);
        const inputLines = p.content.split(/\r?\n|；|;/).filter(s => s.trim()).length;
        // 模型偶尔只回一行。多行输入下，如果模型解析出的条目还没有本地规则多，
        // 就以本地规则为准，避免家长看到「只整理出一条」的残缺结果。
        if (!parsed.length || (inputLines > 1 && fallback.length > parsed.length)) {
          understood = fallback;
          source = 'fallback';
        } else {
          understood = parsed;
        }
        result = understood.map(it => '• ' + (it.recurring || it.date) + '｜' + it.subject + '｜' + it.text).join('\n');
      }
    } else if (tool === 'astrology') {
      if (!out) {
        source = 'fallback';
        if (p.lang === 'en') { result = require('./ai_astro_en').fallback(p.sign, p.mode); }
        else if (mode === 'compat') result = fallbackAstrologyCompat(p.signA, p.signB);
        else result = mode === 'deep' ? fallbackAstrologyDeep(p.sign, clean(b.name, 20), p.style === 'mystic') : fallbackAstrology(p.sign, p.period, clean(b.name, 20), p.style === 'mystic');
      }
      else result = out;
    } else if (tool === 'ziwei') {
      if (!out) { source = 'fallback'; result = fallbackZiwei(p.pl, mode); }
      else result = out;
    } else if (tool === 'tarot') {
      if (!out) {
        source = 'fallback';
        const cs = (p.cards || []).map(c => c.name + (c.reversed ? '（逆位）' : '（正位）')).join('、');
        result = (mode === 'deep'
          ? '【塔罗解读 · 完整版（离线兜底）】\n\n抽到的牌：' + cs + '。\n\n'
          : '') +
          '一、牌面信息：' + (p.cards || []).map(c =>
            c.name + (c.reversed ? '逆位' : '正位') + '——能量受阻或内收，提醒你放慢节奏、先处理内在。').join('；') + '。\n' +
          '二、整体信息：这几张牌连起来，指向「当下适合复盘与整理，而不是强行推进」。\n' +
          '三、行动建议：本周选一件拖了很久的小事把它做完，胜过开三个新头。\n' +
          '四、一句提醒：牌面给的是视角，选择权始终在你手里。\n\n' +
          '塔罗解读仅供娱乐，不构成任何决策建议。（当前为离线兜底文案，AI 解读稍后恢复）';
      } else result = out;
    } else if (tool === 'seocheck') {
      if (!out) { source = 'fallback'; result = fallbackSeoDeep(); }
      else result = out;
    } else if (tool === 'image') {
      if (!out) { source = 'fallback'; result = fallbackImage(p.content, clean(b.style, 20), clean(b.ratio, 10), mode === 'deep'); }
      else result = out;
    } else if (tool === 'writing') {
      // 2026-12-02 反跑题兜底：成稿与输入主题一个实词都不交叠 = 已经换了题材，
      //   同一份提示 + 硬约束前缀、temperature 0.2 重试一次；仍跑题就保留重试稿
      //   （仍是模型正文，比模板兜底更贴合主题）。
      // 模型偶发空返回（供应商抖动/限流）→ 补生成，temperature 略降求稳；仍空才走模板兜底。
      // 2026-12-03 实测（直连 sensenova 8 次，2000 token 成稿）：正常 p50 14s / 最大 20.5s；
      //   429 不是秒拒，而是排队 ~20.5s 才回。据此定了三条：
      //   · 单次给 26s：原实现 20s 会把正常该 14s 出来的稿子判超时，补生成反而更慢；
      //   · 整段补生成封顶（概览 30s / 深度 40s）：预算用完就停，宁可模板兜底也不让页面挂一分钟；
      //   · 429 不再补生成：同一额度窗口内必再 429，且每次还要再等 20s。
      // 2026-12-04 复测发现：模型偶发回一段 12 个字的乱码正文（дһڴ…），被当成 source=llm
      //   写进 10 分钟缓存，用户点开看到的就是这行乱码。少于 20 个汉字的「成稿」不可能是成稿，
      //   按空返回处理，交给下面的补生成，而不是缓存下来交给用户。
      if (out) {
        const cn = (String(out).match(/[\u4e00-\u9fa5]/g) || []).length;
        if (cn < 20) { console.warn('[ai-tool] 成稿不可用(汉字数=' + cn + ')，按空返回补生成'); out = null; }
        // 2026-12-04 实测：供应商偶发把整段正文吐成西里尔/希腊字母（例：「标题：дιҶɹӵȦİ」），
        //   汉字数照样过 20，能绕过上面那条判空，然后把乱码当 source=llm 缓存 10 分钟发给人看。
        //   判据：西里尔/希腊/阿拉伯字母数超过汉字数的 3% 即视为乱码（正常中文稿里这些字符几乎为 0）。
        const alien = (String(out).match(/[\u0400-\u04FF\u0370-\u03FF\u0600-\u06FF]/g) || []).length;
        if (out && cn > 0 && alien / cn > 0.03) {
          console.warn('[ai-tool] 成稿不可用(乱码字符=' + alien + '/汉字=' + cn + ')，按空返回补生成');
          out = null;
        }
      }
      if (!out && llm) {
        refillTried = true;
        const fail = trace.lastFailure;
        const rateLimited = !!(fail && fail.kind === 'rate_limit' && Date.now() - fail.at < 8000);
        const refillEnd = Date.now() + (rateLimited ? 0 : (mode === 'deep' ? 40000 : 30000));
        const oneShot = mode === 'deep' ? 34000 : 26000;
        for (let attempt = 0; !out && !rateLimited; attempt++) {
          if (refillEnd - Date.now() < 4000) break;
          if (attempt) await new Promise(r => setTimeout(r, 1200));
          try {
            const budget = Math.max(5000, refillEnd - Date.now());
            const again = await callWriting(p.system, p.user, {
              idleTimeoutMs: Math.min(oneShot, budget), hardTimeoutMs: budget, temperature: 0.35
            });
            if (again) { out = again; break; }
            if (typeof llm.chatReady === 'function' && !llm.chatReady()) break;   // 全链隔离：再试只是白等
            // 首轮可能是卡死超时，但补生成里撞上 429：同一个额度窗口内再排一次还是 429，立即收工。
            const f2 = trace.lastFailure;   // 这把补生成自己那次调用的失败原因（每次调用会覆盖）
            if (f2 && f2.kind === 'rate_limit' && Date.now() - f2.at < 5000) break;
          } catch (e) { /* 下一次尝试 */ }
        }
      }
      if (out && llm) {
        const firstCheck = topicCheck(p.content, out);
        if (!firstCheck.pass) {
          logTopicMiss('first', p.content, firstCheck);
          topicRetried = true;
          try {
            const guard = '硬约束（违反即作废）：你只能写下面的主题，禁止把它替换成任何其他行业、场景、产品或人物，禁止出现占位符。\n\n';
            // 2026-12-04：串行重试 → 两路并发取先通过（理由见 firstPassing 注释）。
            const again = await firstPassing([
              callWriting(p.system, guard + p.user, { temperature: 0.2 }),
              callWriting(p.system, guard + p.user, { temperature: 0.35 })
            ], (t) => topicCheck(p.content, t), (c) => c.cov + c.bigramRatio * 0.5);
            if (again) {
              // 2026-12-03：重试稿即使仍未通过也保留——它是在硬约束 + temperature 0.2 下写的，
              //   比第一篇已经跑题的稿子更贴主题；只有重试拿不到正文时才留着第一篇。
              const againCheck = topicCheck(p.content, again);
              out = again;
              if (againCheck.pass) topicFixed = true;
              else logTopicMiss('retry', p.content, againCheck);
            }
          } catch (e) { /* 重试失败就保留第一次结果 */ }
        }
      }
      if (!out) { source = 'fallback'; result = mode === 'deep' ? fallbackWritingDeep(p.content) : fallbackWriting(p.content, clean(b.style, 20), clean(b.length, 20)); }
      else result = out;
    } else {
      if (!out) { source = 'fallback'; result = fallbackWriting(p.content, clean(b.style, 20), clean(b.length, 20)); }
      else result = out;
    }

    const payload = {
      ok: true,
      tool,
      mode,
      source,
      result,
      understood: understood || undefined,
      topic_retry: topicRetried || undefined,
      topic_fixed: topicFixed || undefined,
      budget_limited: budgetLimited || undefined,
      refill: refillTried || undefined,
      model: source === 'llm' && llm ? (llm.MODEL || '') : '',
      ts: Date.now()
    };
    // 2026-12-01 修复：兜底文案不进缓存。
    //   原实现无条件 cacheSet，一次上游超时（30s 拿不到正文 → source='fallback'）会把
    //   「本地兜底内容」按 cacheKey 缓存 10 分钟；同一星座/同一输入的后来访客全部拿到兜底，
    //   即使上游早就恢复（实测 12-01 13:59 一次超时后，后续同参请求 65ms 命中兜底缓存）。
    //   纪律：只有真实模型产出才值得复用；兜底必须每次重新尝试上游。
    if (source === 'llm') cacheSet(cacheKey, payload);
    if (sseDone) {
      try {
        res.write('data: ' + JSON.stringify(Object.assign({ type: 'done' }, payload, { ms: Date.now() - t0 })) + '\n\n');
      } catch (e) {}
      try { res.end(); } catch (e) {}
      return;
    }
    res.setHeader('X-AI-Cache', 'MISS');
    res.json(Object.assign({}, payload, { ms: Date.now() - t0 }));
  });

  app.get('/api/ai-tool/health', async (req, res) => {
    // 顺带把今日花费与熔断状态暴露出来：运营要知道「今天还剩多少额度」，
    //   而不是等页面开始吃兜底文案才发现闸门拉下了。
    try { await budgetExceeded(); } catch (e) {}
    res.json({
      ok: true,
      tools: TOOLS,
      modes: TOOL_MODES,
      llm: !!(llm && llm.ENABLED),
      model: llm && llm.ENABLED ? (llm.MODEL || '') : '',
      // 免费工具独立生效的供应商（未配置 AGT_API_KEY 时为 null，回落平台默认）
      llm_provider: TOOL_LLM ? TOOL_LLM.provider : null,
      llm_model: TOOL_LLM ? TOOL_LLM.model : null,
      // 2026-10-30：stream=1 走 SSE（首 token 流式）；homework 例外（结构化解析，中途文本无意义）
      stream: { supported: !!(llm && typeof llm.chatStream === 'function'), transport: 'sse', excluded_tools: ['homework'] },
      rate: { window_ms: RATE_WINDOW, max: RATE_MAX },
      budget: {
        cap_cny: LLM_DAILY_BUDGET_CNY,
        today_cost_cny: +_budgetCache.cost.toFixed(4),
        today_calls: _budgetCache.calls,
        exceeded: _budgetCache.exceeded,
        usage_readable: _budgetCache.known
      },
      cache_ttl_ms: CACHE_TTL
    });
  });
};

// 供单测/运维脚本使用的纯函数（不依赖 register 上下文）
module.exports._internals = { firstPassing, budgetExceededByCost, LLM_DAILY_BUDGET_CNY };
