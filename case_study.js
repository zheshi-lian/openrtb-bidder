/**
 * case_study.js —— 案例（Case Study）数据引擎 · 可复现口径
 * ---------------------------------------------------------------
 * 为什么不是手写一份文案：
 *   手写一次就腐化。这里每个数字都从真实记账库里查询得出，任何人跑
 *   `node scripts/case_study_data.js` 或访问 GET /api/public/case-study 都能拿到同一份
 *   ——这就是"可复现"的全部含义：案例不是我们说的，是你能自己算出来的。
 *
 * 为什么案例主体是【自动发现】而不是写死清单：
 *   先前版本写死了 aiwriter.demo.app / familyhw.demo.app / xxx.qwenwork.host，
 *   但当数据库是另一份（或被人清理过）时，这些域名查出来全 0 —— 一个满是 0 的案例比没有案例更糟。
 *   所以：主体按真实数据量排序发现，叙事文案有就用、没有就按数据生成。
 *
 * 金额单位纪律（改代码前务必读）：
 *   ① OpenRTB 线上的 bid.price 是【CPM micros】，单次曝光 = price / 1000 / 1e6；
 *   ② 但本平台落库到 bid_win_log.price_micros 的是【单次曝光金额 micros】——
 *      平台自己的口径就是 SUM(price_micros)/1e6（见 server.js 的 spent_cny）。
 *      早年有人把这两件事混成一件事，页面上出现过 CPM ¥800 万。
 *      这里统一用服务器口径：cny = micros / 1e6。
 *
 * 对外口径纪律（删减会直接变成虚假宣传）：
 *   ① 全部为【演示环境记账数据】：平台没有支付网关（recharge 只写 adv_recharge + adv_balance
 *      两笔记账），没有真实资金进出。
 *   ② 不给"接入后提升 X%"：没有在任何真实付费客户上跑过接前/接后对照，编的数字会被尽调推翻。
 *      案例只陈述"发生了什么 + 怎么自己复现"。
 *   ③ 每个数字都标注来源表，便于审计。
 */
const MICROS = 1e6;

function fmt(n, d) { const f = Math.pow(10, d == null ? 2 : d); return Math.round(Number(n) * f) / f; }
/** micros → 元（落库口径：单次曝光金额） */
function microsToCny(micros) { return Number(micros || 0) / MICROS; }

// AI 原生形态（AI 的应用跟着 immo moment 走，这五种是 AppLink 的差异化位）
const AI_NATIVE = ['ai_result', 'ai_inline', 'ai_followup', 'ai_hint', 'ai_reward'];

// 已知主体的叙事补充（没有就用数据生成，不要为了填满而编）
const PROFILES = {
  'dellai.xyz': { name: 'AppLink 官网与自营 Demo', vertical: '平台自有', scenario: '平台自己的站点就是第一个接入方：所有新形态（含 AI 原生位）先在自家流量上跑通，再开放给客户。' },
  'free.dellai.xyz': { name: '免费产品线（自营）', vertical: '平台自有 · 免费工具', scenario: '免费工具接入广告位：不打扰的前提下补齐成本，验证「工具—广告—再投入」的最小闭环。' },
  'stargrow-lab.com': { name: '星轨增长实验室', vertical: 'AI 增长 · 工具类', scenario: '多形态接入的一家外部媒体：banner / native / rewarded 同时在线，由多个竞争者的出价决定谁展示。' },
  'familyhw.demo.app': { name: '家庭作业本', vertical: 'AI 工具 · 家校协作', scenario: '任务完成后（task_completed）给激励位：此时打断成本最低，用户自愿换取继续使用的额度。' },
  'astro-qa-demo.com': { name: '星座问答（QA Demo）', vertical: 'AI 工具 · 问答', scenario: '问答类 AI 应用：答案生成完毕是意图最强、打断成本最低的时刻，适合 ai_result / ai_reward。' },
};

/** 发现案例主体：按真实成交量排序（有数据才有案例） */
async function discoverSubjects(pool, limit) {
  const rows = await pool.query(
    `SELECT w.publisher AS domain, COUNT(*) wins, COALESCE(SUM(w.price_micros),0) gross_micros,
            COUNT(DISTINCT w.ad_unit_id) units, MAX(w.created_at) last_at, COUNT(DISTINCT w.campaign_id) camps
     FROM bid_win_log w
     WHERE w.publisher IS NOT NULL AND w.publisher <> '' AND w.billable=1
       AND (w.is_test=0 OR w.is_test IS NULL)
     GROUP BY w.publisher ORDER BY wins DESC, gross_micros DESC LIMIT ?`,
    [Math.max(1, Math.min(20, Number(limit) || 5))]).then(r => r[0]).catch(() => []);
  return rows.filter(r => Number(r.wins) > 0);
}

/**
 * 单个案例的事实抽取（供给侧 + 需求侧 + 跨主体证据）
 * @param pool mysql pool
 * @param row discoverSubjects 的一行（含 domain/wins/gross_micros/...）
 */
async function caseFacts(pool, row) {
  const dom = String(row.domain || '');
  const one = async (sql, args) => (await pool.query(sql, args || []).then(r => r[0]).catch(() => []))[0] || {};
  const all = async (sql, args) => await pool.query(sql, args || []).then(r => r[0]).catch(() => []);

  const grossCny = microsToCny(row.gross_micros);
  const wins = Number(row.wins) || 0;

  // 形态分布 + AI 原生位占比
  const fmtDist = await all(`SELECT ad_format, COUNT(*) n, SUM(price_micros) price_micros
                             FROM bid_win_log WHERE publisher=? AND billable=1 AND (is_test=0 OR is_test IS NULL) GROUP BY ad_format ORDER BY n DESC`, [dom]);
  const aiDist = fmtDist.filter(r => AI_NATIVE.indexOf(String(r.ad_format)) >= 0);
  const aiWins = aiDist.reduce((a, r) => a + Number(r.n), 0);

  // 买方结构（多买方竞争是真市场的最小证据）
  // 【纪律】不做"跨主体占比"：accounts 表没有 tenant/entity 关联字段，
  // 无法可靠判断"某个广告主是不是媒体自己"，一算就得猜。猜出来的百分比会变成虚假陈述，
  // 所以这里只列可核事实：几家买方、多少计划、最大买方占多少。
  const cross = await all(
    `SELECT c.advertiser adv, COUNT(*) n FROM bid_win_log w
     JOIN adv_campaign c ON c.id = w.campaign_id
     WHERE w.publisher=? AND w.billable=1 AND (w.is_test=0 OR w.is_test IS NULL) GROUP BY c.advertiser ORDER BY n DESC`, [dom]);
  const crossN = cross.reduce((a, r) => a + Number(r.n), 0);
  const topBuyer = cross[0] || null;

  // 自己作为广告主投放的情况（看有没有同名 scope 的账户/计划）
  const demand = await one(
    `SELECT COUNT(*) camps, COALESCE(SUM(status=1),0) live FROM adv_campaign WHERE advertiser=?`, [dom]);
  const spendRow = await one(
    `SELECT COUNT(*) n, COALESCE(SUM(l.charge_micros),0) charge_micros
     FROM adv_ledger l JOIN adv_campaign c ON c.id=l.campaign_id WHERE c.advertiser=?`, [dom]);
  const convRow = await one(
    `SELECT COUNT(*) n FROM conv_log WHERE campaign_id IN (SELECT id FROM adv_campaign WHERE advertiser=?)`, [dom]);

  const aiFeatRow = await one(`SELECT COUNT(*) n, COUNT(DISTINCT imp_id) ni FROM bid_win_ai_feature WHERE publisher=?`, [dom]);
  const payoutRow = await one('SELECT payout_rate FROM publishers WHERE domain=?', [dom]);
  const payoutRate = Number(payoutRow.payout_rate) || 0.70;
  const unitsRow = await one('SELECT COUNT(*) n FROM ad_units WHERE publisher=?', [dom]);

  const prof = PROFILES[dom] || {};
  const supplyFacts = [
    { label: '竞价胜出', value: wins, unit: '次', source: 'bid_win_log' },
    { label: '成交金额', value: fmt(grossCny, 4), unit: '元', source: 'bid_win_log.price_micros' },
    { label: 'eCPM', value: wins ? fmt(grossCny / wins * 1000, 2) : 0, unit: '元', source: '派生' },
    { label: '媒体分成（' + fmt(payoutRate * 100, 0) + '%）', value: fmt(grossCny * payoutRate, 4), unit: '元', source: 'publishers.payout_rate' },
    { label: '接入广告位', value: Number(unitsRow.n) || Number(row.units) || 0, unit: '个', source: 'ad_units' },
    { label: 'AI 原生位占比', value: wins ? fmt(aiWins / wins * 100, 1) : 0, unit: '%', source: 'bid_win_log.ad_format' },
  ];
  if (aiDist.length) supplyFacts.push({ label: 'AI 原生形态', value: aiDist.map(r => r.ad_format).join(' / '), unit: '', source: 'bid_win_log.ad_format' });
  if (Number(aiFeatRow.n)) supplyFacts.push({ label: 'AI 交互特征样本', value: Number(aiFeatRow.n), unit: '条', source: 'bid_win_ai_feature' });

  const marketFacts = [
    { label: '成交计划数', value: Number(row.camps) || 0, unit: '个', source: 'bid_win_log.campaign_id' },
    { label: '成交买方数', value: cross.length, unit: '家', source: 'bid_win_log ⋈ adv_campaign' },
  ];
  if (topBuyer) marketFacts.push({
    label: '最大买方占比', value: crossN ? fmt(Number(topBuyer.n) / crossN * 100, 1) : 0, unit: '%',
    source: 'adv_campaign.advertiser = ' + String(topBuyer.adv || '—'),
  });

  const demandFacts = Number(demand.camps) > 0 ? [
    { label: '投放计划', value: Number(demand.camps), unit: '个', source: 'adv_campaign' },
    { label: '计划消耗', value: fmt(microsToCny(spendRow.charge_micros), 4), unit: '元', source: 'adv_ledger.charge_micros' },
    { label: '回传转化', value: Number(convRow.n) || 0, unit: '次', source: 'conv_log' },
  ] : [];

  const role = Number(demand.camps) > 0 ? '双角色（变现 + 投放）' : '媒体（变现）';
  const scenario = prof.scenario
    || ('该媒体接入了 ' + (fmtDist.length) + ' 种广告形态；曝光由 ' + cross.length + ' 家广告主的计划竞争产生。');

  return {
    key: dom, name: prof.name || dom, domain: dom, vertical: prof.vertical || '未分类', role, scenario,
    last_at: row.last_at || null, units: Number(row.units) || 0,
    supply: supplyFacts, market: marketFacts, demand: demandFacts,
    verify: [
      'GET /api/public/case-study（同一份引擎，随时自取）',
      'node scripts/case_study_data.js --case=' + dom,
    ],
  };
}

async function buildCases(pool, opts) {
  const o = opts || {};
  const subs = await discoverSubjects(pool, o.limit || 3);
  if (!subs.length) return [];
  const picked = o.key ? subs.filter(s => String(s.domain) === o.key) : subs;
  const cases = [];
  for (const row of picked) {
    try { cases.push(await caseFacts(pool, row)); }
    catch (e) { cases.push({ key: row.domain, name: PROFILES[row.domain] ? PROFILES[row.domain].name : row.domain, error: e.message }); }
  }
  return cases;
}

/** 全站概览（案例页顶部一句话要用真数，不用"数千万"这类形容词） */
async function overview(pool) {
  const one = async (sql, args) => (await pool.query(sql, args || []).then(r => r[0]).catch(() => []))[0] || {};
  const w = await one('SELECT COUNT(*) n, COALESCE(SUM(price_micros),0) price_micros, COUNT(DISTINCT publisher) pubs, COUNT(DISTINCT campaign_id) camps FROM bid_win_log WHERE billable=1 AND (is_test=0 OR is_test IS NULL)');
  const conv = await one("SELECT COUNT(*) n, COALESCE(SUM(type='conversion'),0) conv FROM conv_log");
  const ai = await one('SELECT COUNT(*) n, COUNT(DISTINCT moment) moments FROM bid_win_ai_feature');
  const fmtRow = await one('SELECT COUNT(DISTINCT ad_format) n FROM bid_win_log');
  return {
    wins: Number(w.n) || 0,
    gmv_cny: fmt(microsToCny(w.price_micros), 2),
    publishers: Number(w.pubs) || 0,
    campaigns_running: Number(w.camps) || 0,
    conversions: Number(conv.conv) || 0,
    ai_feature_rows: Number(ai.n) || 0,
    ai_moments: Number(ai.moments) || 0,
    formats_used: Number(fmtRow.n) || 0,
  };
}

module.exports = {
  MICROS, fmt, microsToCny, AI_NATIVE, PROFILES,
  discoverSubjects, caseFacts, buildCases, overview,
  // 口径标签跟随平台真实模式（2026-11-01 走查发现：platform_mode=production 时
  // 对外仍自报"演示环境"，与 /api/platform/mode 徽标、模式条款页直接矛盾——比
  // "夸大"更伤信任的是"自贬失实"）。无支付网关这一条两种模式都成立，保留在 notes。
  caliberFor(mode) {
    const isProd = mode === 'production';
    return {
      label: isProd ? '生产环境 · 内部记账口径' : '演示环境 · 记账口径',
      notes: [
        '平台没有支付网关：充值端点只写 adv_recharge + adv_balance 两笔记账，没有真实资金进出；案例中的金额均为内部记账数字。',
        isProd
          ? '本平台当前处于生产模式：竞价与扣费按真实链路执行（三粒度闸门：platform_mode=production + 账号 producing_mode=1 + 计划 is_test=0，缺一即零金额记账）；但资金侧仍为内部记账（见第一条），对外结算以合同与人工对账为准。'
          : '真实扣费需同时满足三粒度闸门：platform_mode=production + 账号 producing_mode=1 + 计划 is_test=0，缺一即零金额记账。',
        '案例不给出"接入后提升 X%"：没有在任何真实付费客户上跑过接前/接后对照，编的数字会被尽调推翻。这里只陈述已发生的事实，并给出可自行复现的脚本。',
      ],
    };
  },
};
