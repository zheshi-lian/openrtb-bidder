'use strict';
// ai_growth.js —— P2：意图匹配产品化 + 创意工坊；P3：MVP 验证沙箱
// ──────────────────────────────────────────────────────────────────────────
// 【P2-8 意图匹配】平台已有 /api/intent-match 基础设施。对 AI 应用这是降维打击：
//   传统广告只能猜用户可能想要什么，AI 应用直接知道用户此刻在解决什么问题。
//   产品化 = 把"意图 → 候选"做成可查询的推荐位，而不是只在竞价里用。
//
// 【P2-9 创意工坊】AI 广告主的痛点不是"不会设计"，是：
//   ① 品类变化极快，素材生命周期天级 → 要批量变体做 A/B
//   ② AI 应用宣传最容易踩夸大 → 要合规预审
//   ⚠ LLM 生成必须离线异步，绝不进竞价热路径（tmax 100ms 装不下）。
//
// 【P3-10 MVP 沙箱】用真实竞价数据验证"某个 AI 应用想法值不值得做"。
//   前置：App 覆盖度闸门。未达标时明确返回 unavailable，不给空壳。

const FORBIDDEN_CLAIMS = [
  ['最好', '第一', '唯一', '顶级', '最强', 'best', '#1', 'number one'],
  // 补"最低/最便宜"这一类：广告法里它和"最好/第一"同属绝对化用语，但词表原先漏了，
  // 实测"限时特价 全网最低"能通过预审（passed=true）—— 这是覆盖缺口不是设计。
  ['最低', '最便宜', '最低价', '全网最低', '史上最', '行业最', 'cheapest', 'lowest price'],
  ['保证', '100%', '必定', '绝对', 'guarantee', 'guaranteed'],
  ['永久免费', '终身', 'forever free', 'lifetime'],
  ['立即见效', '秒杀', 'instant', 'overnight'],
];
const REQUIRED_DISCLOSURE = ['广告', '推广', '赞助', 'ad', 'sponsored'];

// ── P2-9：批量变体生成（纯规则，无外部依赖，可离线跑）──
function makeVariants(base, { count = 12 } = {}) {
  const title = String(base.title || '').trim();
  const body = String(base.body || '').trim();
  const cta = String(base.cta || '查看详情').trim();
  if (!title && !body) return [];
  const titles = [
    title,
    title + '｜' + cta,
    '想解决' + (base.problem || '这个问题') + '？试试 ' + title,
    title + ' —— ' + (base.sellingPoint || '高效解决方案'),
    (base.problem ? base.problem + '的新解法：' : '') + title,
  ].filter(Boolean);
  const ctas = [cta, '免费试用', '立即体验', '了解更多', '马上开始', '查看方案'];
  const bodies = [
    body,
    body + ' 已服务多位用户。',
    (base.sellingPoint ? base.sellingPoint + '。' : '') + body,
    body.replace(/。$/, '') + '，无需复杂配置。',
  ].filter(Boolean);
  const out = [];
  for (let i = 0; i < Number(count) && out.length < Number(count); i++) {
    out.push({
      id: 'v' + (i + 1),
      title: titles[i % titles.length],
      body: bodies[Math.floor(i / titles.length) % bodies.length],
      cta: ctas[i % ctas.length],
    });
  }
  return out.slice(0, Number(count));
}

// ── P2-9：合规预审（AI 应用宣传最容易踩的坑）──
function complianceCheck(text) {
  const t = String(text || '').toLowerCase();
  const issues = [];
  for (const group of FORBIDDEN_CLAIMS) {
    for (const w of group) {
      if (t.indexOf(String(w).toLowerCase()) >= 0) {
        issues.push({ level: 'high', rule: '夸大/绝对化用语', hit: w, advice: '改为可证实的描述，或提供佐证' });
        break;
      }
    }
  }
  if (!REQUIRED_DISCLOSURE.some(w => t.indexOf(w) >= 0)) {
    issues.push({ level: 'low', rule: '未标注广告属性', hit: null, advice: '建议出现"广告/推广/赞助"字样，明示广告身份' });
  }
  if (/\d+\s*倍|\d+x|提升\s*\d+%/.test(String(text || ''))) {
    issues.push({ level: 'mid', rule: '效果数字需可证实', hit: null, advice: '数据类宣称需注明来源与测试条件' });
  }
  return { passed: !issues.some(i => i.level === 'high'), issues };
}

// ── P2-8：意图匹配产品化 ──
// 把"用户此刻在解决什么问题"映射到候选（广告/App）。
// 复用已有 intent 基础设施：campaign.intent_tags / intent_profile。
async function intentRecommend(pool, { intent = '', category = '', limit = 10 } = {}) {
  if (!pool || !intent) return [];
  try {
    const kw = String(intent).trim().slice(0, 120);
    // 回退：intent_tags 在很多计划里是空的（本数据集实测全空），
    // 只查它会导致意图搜索永远 0 命中。所以按"意图词 → 品类"也兜一层：
    // 用户输入"写文案"能命中品类含"教育/工具"的计划，而不是什么都返回不了。
    const [rows] = await pool.query(
      `SELECT id, name, advertiser, app_category, goal_type, target_cpm_cny, intent_tags, intent_profile
       FROM adv_campaign
       WHERE review_status='approved' AND status=1
         AND (intent_tags LIKE ? OR intent_profile LIKE ? OR app_category LIKE ? OR name LIKE ?
              OR (? <> '' AND app_category LIKE ?))
       ORDER BY target_cpm_cny DESC LIMIT ?`,
      ['%' + kw + '%', '%' + kw + '%', '%' + kw + '%', '%' + kw + '%',
        String(category || ''), '%' + String(category || '') + '%', Number(limit) || 10]);
    return rows.map(r => ({
      campaign_id: r.id, name: r.name, advertiser: r.advertiser,
      category: r.app_category || '', goal: r.goal_type || '',
      suggested_bid_cny: Number(r.target_cpm_cny) || 0,
      intent_tags: (() => { try { return JSON.parse(r.intent_tags || '[]'); } catch (e) { return []; } })(),
      // 匹配强度：命中 intent_tags 优于只命中名称
      match: (String(r.intent_tags || '') + String(r.intent_profile || '')).toLowerCase().indexOf(kw.toLowerCase()) >= 0 ? 'strong' : 'weak',
    }));
  } catch (e) { return []; }
}

// ── P3-10：MVP 验证沙箱 ──
// 用真实竞价数据回答"这个 AI 应用想法值不值得做"。
// 前置闸门：App 覆盖度不足时明确 unavailable —— 不拿 18 个 App 编一个市场结论。
async function sandbox(pool, { idea = '', category = '' } = {}) {
  try {
    const mi = require('./market_intel');
    const assets = await mi.assets(pool);
    const gates = assets.gates || [];
    const ready = gates.every(g => g.ok);
    if (!ready) {
      return {
        status: 'unavailable',
        reason: 'App 覆盖度不足，沙箱结论会失真',
        gates: gates.map(g => ({ name: g.name, now: g.now, need: g.need, ok: g.ok })),
        suggestion: '先把「数据资产盘点」的三道闸门做到绿色再启用',
      };
    }
    const rep = await mi.report(pool, { industry: category, country: 'CN' });
    const bids = rep.bid_ranges || [];
    const mid = bids.find(b => b.reliable) || bids[0];
    return {
      status: 'ok',
      idea: String(idea || '').slice(0, 200),
      category,
      market: {
        apps_tracked: rep.apps_total,
        avg_competition: rep.apps.length
          ? +(rep.apps.reduce((s, a) => s + (a.competition || 0), 0) / rep.apps.length).toFixed(2) : 0,
        suggested_entry_bid_cpm_cny: mid ? mid.p50_cpm : null,
        bid_reliable: !!(mid && mid.reliable),
      },
      verdict: (() => {
        if (!mid) return '该品类暂无成交数据，无法给出建议';
        const c = rep.apps.length ? rep.apps.reduce((s, a) => s + (a.competition || 0), 0) / rep.apps.length : 0;
        if (c >= 8) return '竞争激烈：需要差异化或强买量能力';
        if (c >= 4) return '中等竞争：有空间，建议先小范围验证';
        return '竞争较低：可尝试，但需确认需求真实存在';
      })(),
      caveat: '结论基于平台可见的竞价与 App 数据，不等同于市场需求验证。',
    };
  } catch (e) { return { status: 'error', error: e.message }; }
}

module.exports = { makeVariants, complianceCheck, intentRecommend, sandbox, FORBIDDEN_CLAIMS };
