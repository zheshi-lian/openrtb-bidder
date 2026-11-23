/**
 * routes_agent.js —— Agent 底座（M1：W0 晨报 / W3 诊断 / T1 工具清单 / T2 审计）
 * ================================================================
 * 对应《AppLink_Agent拉通商业闭环_需求拆解_v1.md》：
 *   W0 晨报与体检   GET  /api/agent/morning-report   （每账户：今日该做什么，一句话 + 带证据的条目）
 *   W3 出量诊断     POST /api/agent/diagnose         （"为什么没量/没转化"规则诊断树，结论可溯源）
 *   T1 工具清单     GET  /api/agent/tools            （agent 可调用的端点注册表：只读/写·审批门 标注）
 *   T2 动作审计     GET  /api/agent/action-log       （agent_action_log：copilot 对话/诊断/晨报全留痕，admin 查看）
 *
 * 纪律（与 copilot.js 一致）：
 *   - 每个数字服务端 SQL 可溯源；无数据直说，不编造；
 *   - 本模块【只读】：diagnose/晨报不写任何投放配置；写操作仍统一走
 *     /api/advertiser/insights/apply（dry_run→确认→insight_apply_log）；
 *   - agent 自身动作写入 agent_action_log（谁、哪个 agent、干了什么、依据是什么）。
 *
 * 挂载（server.js）：
 *   const AgentOps = require('./routes_agent');
 *   AgentOps.register({ app, pool, security, resolveAdvScope, insights });
 *   // 并把 AgentOps.diagnose 传给 routes_growth → copilot.chat 的 ctx.diagnose
 */

module.exports = function register(ctx) {
  const { app, pool, security, resolveAdvScope, insights, landingHealth } = ctx || {};
  if (!app || !pool || !security) throw new Error('[routes_agent] missing ctx: app/pool/security');

  const ADV = security.requireAuth('admin', 'advertiser');
  const ADMIN = security.requireAuth('admin');
  const llm = require('./llm'); // W2 Brief 解析用；ENABLED=false 时自动回落规则解析
  const catTax = require('./category_taxonomy'); // 品类枚举唯一事实源（与 campaigns.html 同源）

  // ── T2：agent_action_log（agent 自己的动作审计）────────────────────────
  pool.query(`CREATE TABLE IF NOT EXISTS agent_action_log (
      id BIGINT AUTO_INCREMENT PRIMARY KEY, created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      agent VARCHAR(32) DEFAULT '', account VARCHAR(128) DEFAULT '',
      action VARCHAR(64) DEFAULT '', summary VARCHAR(512) DEFAULT '', detail JSON)`)
    .catch(() => {});

  async function agentLog(agent, account, action, summary, detail) {
    try {
      const [r] = await pool.query(
        'INSERT INTO agent_action_log (agent, account, action, summary, detail) VALUES (?,?,?,?,?)',
        [String(agent || '').slice(0, 32), String(account || '').slice(0, 128),
         String(action || '').slice(0, 64), String(summary || '').slice(0, 500),
         JSON.stringify(detail || {}).slice(0, 4000)]);
      return r && r.insertId || 0;
    } catch (e) { return 0; }
  }

  // ── 工具函数 ───────────────────────────────────────────────────────────
  const fmtCny = (micros) => +((Number(micros) || 0) / 1e6).toFixed(2);
  const esc = (s) => String(s == null ? '' : s);

  // 每计划 7 天聚合（与 insights.agg 同源同口径：bid_win_log billable=1 + conv_log）
  async function perCampaignStats(advertiser, days) {
    const [rows] = await pool.query(
      `SELECT w.campaign_id AS cid, COUNT(*) AS impressions,
              COALESCE(SUM(w.price_micros),0) AS spend_micros,
              COALESCE(SUM(c.clicks),0) AS clicks,
              COALESCE(SUM(c.conversions),0) AS conversions
         FROM bid_win_log w JOIN adv_campaign a ON a.id = w.campaign_id
         LEFT JOIN (SELECT imp_id, SUM(type='click') AS clicks, SUM(type='conversion') AS conversions
                      FROM conv_log GROUP BY imp_id) c ON c.imp_id = w.imp_id
        WHERE a.advertiser = ? AND w.billable = 1 AND (w.is_test=0 OR w.is_test IS NULL)
          AND w.created_at >= NOW() - INTERVAL ? DAY
        GROUP BY w.campaign_id`, [advertiser, Number(days) || 7]);
    const m = {};
    (rows || []).forEach(r => {
      m[r.cid] = { impressions: Number(r.impressions) || 0, spend_cny: fmtCny(r.spend_micros),
        clicks: Number(r.clicks) || 0, conversions: Number(r.conversions) || 0 };
    });
    return m;
  }

  // ── W3：诊断树（规则化，可审计；LLM 只负责措辞，不做判断）────────────────
  async function diagnose(advertiser, campaignId) {
    campaignId = Number(campaignId) || 0;
    let camp = null;
    if (campaignId) {
      const [rows] = await pool.query(
        'SELECT id,name,status,review_status,budget_micros,app_category,bid_strategy,bid_value,target_cpm_micros,attribution_partner,landing_url FROM adv_campaign WHERE id=? AND advertiser=?',
        [campaignId, advertiser]);
      camp = rows && rows[0] || null;
      if (!camp) return null;
    } else {
      // 未指定计划：取"最该被诊断"的一条——在投但 7 天没量，否则取最新一条
      const [rows] = await pool.query(
        `SELECT a.id,a.name,a.status,a.review_status,a.budget_micros,a.app_category,a.bid_strategy,a.bid_value,a.target_cpm_micros,a.attribution_partner,a.landing_url
           FROM adv_campaign a LEFT JOIN (SELECT campaign_id, COUNT(*) AS wins FROM bid_win_log
             WHERE created_at >= NOW() - INTERVAL 7 DAY AND billable=1 AND (is_test=0 OR is_test IS NULL) GROUP BY campaign_id) w ON w.campaign_id=a.id
          WHERE a.advertiser = ? ORDER BY (w.wins IS NULL) DESC, (a.status=1) DESC, a.id DESC LIMIT 1`, [advertiser]);
      camp = rows && rows[0] || null;
      if (!camp) return null;
    }

    const stats7 = await perCampaignStats(advertiser, 7);
    const s = stats7[camp.id] || { impressions: 0, spend_cny: 0, clicks: 0, conversions: 0 };
    const findings = [];
    const ev = (label, href) => ({ label, href });

    if (Number(camp.status) !== 1) {
      findings.push({ code: 'PAUSED', sev: 'alert', text: '计划处于暂停状态，不参拍。到「计划与创意」启用后再看量。', evidence: [ev('计划列表', '/campaigns.html?edit=' + camp.id)] });
    }
    if (camp.review_status && camp.review_status !== 'approved') {
      findings.push({ code: 'REVIEW', sev: 'alert', text: '素材审核状态为「' + camp.review_status + '」——未过审的创意不参拍。' + (camp.review_status === 'rejected' ? '驳回原因见计划详情。' : '等待运营审核。'), evidence: [ev('计划详情', '/campaigns.html?edit=' + camp.id)] });
    }
    if (fmtCny(camp.budget_micros) <= 0) {
      findings.push({ code: 'NO_BUDGET', sev: 'alert', text: '计划预算已耗尽（剩余 ¥0.00）。充值或上调预算后恢复参拍。', evidence: [ev('计划详情', '/campaigns.html?edit=' + camp.id)] });
    }

    // R1 落地页健康：在投计划落地页体检分低 → 转化与 eCPM′ 都受损（缺数据不出条目，不吓唬人）
    if (landingHealth && Number(camp.status) === 1 && camp.landing_url) {
      const lh = await landingHealth.latestOf(pool, camp.landing_url).catch(() => null);
      const lhScore = lh ? Number(lh.score) : null;
      if (lhScore != null && lhScore < 40) {
        findings.push({ code: 'LANDING_HEALTH', sev: 'warn',
          text: '落地页健康分 ' + lhScore + '/100（' + camp.landing_url + '）：页面可读性差会同时拉低转化率和 eCPM′ 质量度（本计划已按 0.9 档微调）。按体检建议整改后，分数与排序都会回来。',
          evidence: [ev('落地页健康', '/growth-geo.html'), ev('免费体检工具', '/tool/seo-check.html')] });
      }
    }

    if (s.impressions === 0) {
      if (!findings.length) {
        findings.push({ code: 'NO_WIN_7D', sev: 'warn',
          text: '近 7 天没有胜出记录。可能是：① 计划品类 app_category 与媒体侧申报品类没有交集（无交集直接不参拍 nbr=2；邻接品类会降级参拍，但不是所有组合都在图谱内）；'
            + '② 目标 CPM（¥' + fmtCny(camp.target_cpm_micros) + '）高于该流量大盘成交价；③ 定向/受众过滤把量挡住了。',
          evidence: [ev('品类枚举对照（docs ⑨）', '/docs.html#enum'), ev('竞价监控（看参拍明细）', '/bid-monitor.html'), ev('同簇基准（大盘 eCPM）', '/competitor-benchmark.html')] });
      }
    } else if (s.clicks === 0) {
      findings.push({ code: 'NO_CLICK', sev: 'warn',
        text: '有曝光（7 天 ' + s.impressions + ' 次）但 0 点击——CTR 为 0 通常是素材与场景不匹配或素材质量问题。用 Creative Studio 批量生成变体做 A/B。',
        evidence: [ev('创意工坊', '/creative-batch.html'), ev('AI 洞察', '/growth-insights.html')] });
    } else if (s.conversions === 0) {
      const [mmp] = await pool.query('SELECT COUNT(*) AS n FROM mmp_configs WHERE advertiser=? AND enabled=1', [advertiser]);
      const mmpEnabled = Number(mmp && mmp[0] && mmp[0].n) || 0;
      if (!mmpEnabled) {
        findings.push({ code: 'NO_MMP', sev: 'warn',
          text: '有点击（7 天 ' + s.clicks + ' 次）但 0 转化，且你的账户【未配置 MMP 回传】——转化回传不了，模型学不到，D 因子也吃不到。先到「归因/追踪」配置 AppsFlyer / Adjust 等。',
          evidence: [ev('归因/追踪', '/adv-attribution.html')] });
      } else {
        const [pb] = await pool.query(
          'SELECT COUNT(*) AS total, COALESCE(SUM(ok),0) AS ok FROM mmp_postback_log WHERE advertiser=? AND created_at >= NOW() - INTERVAL 1 DAY', [advertiser]);
        const total = Number(pb && pb[0] && pb[0].total) || 0, okn = Number(pb && pb[0] && pb[0].ok) || 0;
        findings.push({ code: total === 0 ? 'NO_POSTBACK' : (okn / total < 0.95 ? 'POSTBACK_UNSTABLE' : 'SPARSE_CVR'),
          sev: total === 0 ? 'warn' : (okn / total < 0.95 ? 'warn' : 'info'),
          text: total === 0
            ? '已配置 MMP 但近 24h 无回传记录——检查监测链接宏与回传地址是否正确（用「一键生成测试链接」验证）。'
            : (okn / total < 0.95
              ? '近 24h 回传成功 ' + okn + '/' + total + '（成功率 ' + Math.round(okn / total * 100) + '%，低于 95%）——回传不稳定会拖累 D 因子，到归因页看对账差异。'
              : '回传正常但转化稀疏：点击到转化的链路没问题，继续积累样本（oCPI 赔付门槛为累计 ≥20 转化）。'),
          evidence: [ev('归因/追踪（含对账）', '/adv-attribution.html')] });
      }
    } else {
      const ecpa = s.conversions ? +(s.spend_cny / s.conversions).toFixed(2) : 0;
      findings.push({ code: 'HEALTHY', sev: 'info',
        text: '计划在跑且在转化：7 天曝光 ' + s.impressions + ' / 点击 ' + s.clicks + ' / 转化 ' + s.conversions + '，eCPA ¥' + ecpa
          + (camp.bid_strategy === 'oCPI' && Number(camp.bid_value) > 0 ? '（目标 ¥' + Number(camp.bid_value) + '）' : '')
          + '。想放量用预算调优预览（dry_run）看引擎建议。', evidence: [ev('目标工作台', '/growth-workbench.html#zoneC')] });
    }

    const alert = findings.filter(f => f.sev === 'alert').length;
    const warn = findings.filter(f => f.sev === 'warn').length;
    const answer = '【诊断 · 计划 #' + camp.id + ' ' + esc(camp.name).slice(0, 30) + '】'
      + (findings.map(f => '\n· [' + (f.sev === 'alert' ? '阻断' : f.sev === 'warn' ? '警告' : '正常') + '] ' + f.text).join(''))
      + '\n（规则诊断树直出，每个结论可点证据核对；未编造任何数字。）';

    const result = { campaign_id: camp.id, name: esc(camp.name).slice(0, 40), stats_7d: s,
      findings, answer, health: alert ? 'alert' : warn ? 'warn' : 'ok' };
    const acct = String(advertiser || '').slice(0, 128);
    agentLog('W3-diagnose', acct, 'diagnose', '计划#' + camp.id + ' ' + (findings[0] && findings[0].code), { campaign_id: camp.id, codes: findings.map(f => f.code) });
    return result;
  }

  // W3 API（广告主自查看自己的计划；scope 校验在 SQL 的 advertiser=? 里）
  app.post('/api/agent/diagnose', ADV, async (req, res) => {
    try {
      const adv = await resolveAdvScope(req);
      if (!adv) return res.status(400).json({ error: 'advertiser 必填（当前无任何广告主计划）' });
      const d = await diagnose(adv, Number((req.body || {}).campaign_id) || 0);
      if (!d) return res.status(404).json({ error: '没有可诊断的计划：先建计划，跑出曝光后才有诊断意义' });
      res.json(d);
    } catch (e) { res.status(500).json({ error: e.message }); }
  });

  // ── W0：晨报与体检 ─────────────────────────────────────────────────────
  app.get('/api/agent/morning-report', ADV, async (req, res) => {
    try {
      const adv = await resolveAdvScope(req);
      if (!adv) return res.status(400).json({ error: 'advertiser 必填（当前无任何广告主计划）' });
      const acct = String(adv).slice(0, 128);
      const items = [];
      const ev = (label, href) => ({ label, href });

      // ① KPI（今日 + 近 7 天，与看板同源）
      let k7 = null, k1 = null;
      try { k7 = await insights.build({ advertiser: adv, days: 7 }); } catch (e) {}
      try { k1 = await insights.build({ advertiser: adv, days: 1 }); } catch (e) {}

      // ② 计划清单 + 每计划 7 天数据（conversion_event/platform/app_id 用于计划类型感知口径）
      const [camps] = await pool.query(
        'SELECT id,name,status,review_status,budget_micros,app_category,bid_strategy,conversion_event,platform,app_id FROM adv_campaign WHERE advertiser=? ORDER BY id DESC LIMIT 50', [adv]);
      const stats7 = await perCampaignStats(adv, 7);

      // 没量的在投计划（7 天 0 胜出，排除审核/预算原因会由诊断树给出）
      const noWin = (camps || []).filter(c => Number(c.status) === 1 && !(stats7[c.id] && stats7[c.id].impressions > 0));
      if (noWin.length) {
        items.push({ sev: 'warn', type: 'NO_WIN',
          title: noWin.length + ' 条在投计划近 7 天没有量',
          detail: noWin.slice(0, 5).map(c => '#' + c.id + ' ' + esc(c.name).slice(0, 20)).join('、') + (noWin.length > 5 ? ' 等' : ''),
          evidence: [ev('一键诊断', '/campaigns.html?copilot=' + encodeURIComponent('为什么我的计划 ' + noWin[0].id + ' 没量？'))],
          ask: '为什么我的计划 ' + noWin[0].id + ' 没量？' });
      }

      // 预算：budget_micros 是"剩余预算"（扣费即减）
      const lowBudget = (camps || []).filter(c => Number(c.status) === 1 && Number(c.budget_micros) > 0
        && stats7[c.id] && stats7[c.id].spend_cny > 0 && fmtCny(c.budget_micros) < stats7[c.id].spend_cny / 7 * 2);
      const zeroBudget = (camps || []).filter(c => Number(c.status) === 1 && fmtCny(c.budget_micros) <= 0);
      if (zeroBudget.length) {
        items.push({ sev: 'alert', type: 'NO_BUDGET', title: zeroBudget.length + ' 条计划预算已耗尽（剩余 ¥0）',
          detail: '参拍已停止：' + zeroBudget.slice(0, 5).map(c => '#' + c.id).join('、'),
          evidence: [ev('计划与创意', '/campaigns.html')],
          ask: '帮我看看哪些计划该加预算？' });
      } else if (lowBudget.length) {
        items.push({ sev: 'warn', type: 'LOW_BUDGET', title: lowBudget.length + ' 条计划预算预计 2 天内耗尽',
          detail: lowBudget.map(c => '#' + c.id + ' 剩余 ¥' + fmtCny(c.budget_micros)).join('、'),
          evidence: [ev('计划与创意', '/campaigns.html')],
          ask: '预算快耗尽的计划该怎么调？' });
      }

      // ③ 回传健康（mmp_configs + 24h postback）
      // 计划类型感知（2026-10-25）：MMP 是【App 安装归因】工具。全部计划都是 web 产品内深度事件
      // （page_view/deep_unlock/generate_success…，走第一方 SDK 采集）时提示 MMP 属误导——
      // 走查实测星座（免费产品站）被它提示"未配置 MMP"，实际根本不需要。只有存在 App 型计划
      // （install/retention 目标、ios/android 平台、或填了 app_id）时才提示。
      const [mmp] = await pool.query('SELECT COUNT(*) AS n FROM mmp_configs WHERE advertiser=? AND enabled=1', [adv]);
      const mmpEnabled = Number(mmp && mmp[0] && mmp[0].n) || 0;
      const hasClicks = Object.values(stats7).some(x => x.clicks > 0);
      const isAppType = (c) => ['install', 'retention', 'roe'].includes(String(c.conversion_event || '').toLowerCase())
        || ['ios', 'android'].includes(String(c.platform || '').toLowerCase())
        || String(c.app_id || '').trim() !== '';
      // 只看【在投】计划：暂停的 App 型计划（如建错已停的 install）不该触发 MMP 提示
      const hasAppCampaigns = (camps || []).some(c => Number(c.status) === 1 && isAppType(c));
      if (mmpEnabled) {
        const [pb] = await pool.query(
          'SELECT COUNT(*) AS total, COALESCE(SUM(ok),0) AS ok FROM mmp_postback_log WHERE advertiser=? AND created_at >= NOW() - INTERVAL 1 DAY', [adv]);
        const total = Number(pb && pb[0] && pb[0].total) || 0, okn = Number(pb && pb[0] && pb[0].ok) || 0;
        if (hasClicks && total === 0) {
          items.push({ sev: 'warn', type: 'NO_POSTBACK', title: 'MMP 已配置但近 24h 无回传记录',
            detail: '转化回传断了模型就学不到——飞轮的进料口在漏。用测试链接验证一下。', evidence: [ev('归因/追踪', '/adv-attribution.html')] });
        } else if (total > 0 && okn / total < 0.95) {
          items.push({ sev: 'warn', type: 'POSTBACK_UNSTABLE', title: '回传成功率 ' + Math.round(okn / total * 100) + '%（<95%）',
            detail: '近 24h 成功 ' + okn + '/' + total + '。差异明细到对账卡逐条看。', evidence: [ev('对账', '/adv-attribution.html')] });
        }
      } else if (hasClicks && hasAppCampaigns) {
        items.push({ sev: 'info', type: 'NO_MMP', title: '有 App 型计划但还没配置 MMP 回传',
          detail: '配好 AppsFlyer / Adjust 后，转化回传会直接进排序（D 因子），越投越准。', evidence: [ev('归因/追踪', '/adv-attribution.html')] });
      }

      // ④ 待审核计划
      const pending = (camps || []).filter(c => c.review_status && c.review_status === 'pending');
      if (pending.length) {
        items.push({ sev: 'info', type: 'REVIEW_PENDING', title: pending.length + ' 条计划素材待审核',
          detail: '过审后自动参拍：' + pending.slice(0, 5).map(c => '#' + c.id).join('、'), evidence: [ev('计划与创意', '/campaigns.html')] });
      }

      // ⑤ 我的工单（open/pending）
      try {
        const [tk] = await pool.query(
          "SELECT COUNT(*) AS n FROM tickets WHERE scope='advertiser' AND scope_id=? AND status IN ('open','pending')", [acct]);
        const tkn = Number(tk && tk[0] && tk[0].n) || 0;
        if (tkn) items.push({ sev: 'info', type: 'TICKETS', title: tkn + ' 张工单处理中', detail: '含结算争议申诉（48h 内响应）。', evidence: [ev('工单', '/tickets.html')] });
      } catch (e) { /* tickets 表不可用时跳过 */ }

      // ⑥ 大盘对比一句话（insights 有 anomalies 就引用，不额外编结论）
      const an = (k7 && k7.anomalies) || [];
      if (an.length) {
        items.push({ sev: 'warn', type: 'ANOMALY', title: '近 7 天 ' + an.length + ' 项指标异常',
          detail: an.slice(0, 2).map(a => a.title || a.metric || '').filter(Boolean).join('；'), evidence: [ev('AI 洞察', '/growth-insights.html')],
          ask: '给我讲讲最近的异常和原因' });
      }

      // ⑦ AI 特征覆盖率主动巡检（2026-10-25）：bid_win_ai_feature 是"引擎 vs 人工"价值叙事的
      // 数据底座——任务完成深度/中断成本等特征驱动 pLTV 与"深度→转化"归因。覆盖率不足时
      // 主动报出来（进料不足 → 相关性分析失真 → 引擎评估失去证据），这是数据侧的健康度告警。
      try {
        const [cv] = await pool.query(
          `SELECT COUNT(*) wins, COALESCE(SUM(f.imp_id IS NOT NULL),0) covered
             FROM bid_win_log w JOIN adv_campaign a ON a.id=w.campaign_id
             LEFT JOIN bid_win_ai_feature f ON f.imp_id=w.imp_id
            WHERE a.advertiser=? AND w.billable=1 AND (w.is_test=0 OR w.is_test IS NULL) AND w.created_at >= NOW() - INTERVAL 7 DAY`, [acct]);
        const wins = Number(cv && cv[0] && cv[0].wins) || 0;
        const covered = Number(cv && cv[0] && cv[0].covered) || 0;
        if (wins >= 20) {
          const rate = Math.round(covered / wins * 100);
          if (rate < 20) {
            items.push({ sev: 'warn', type: 'AI_FEATURE_COVER', title: 'AI 交互特征覆盖率仅 ' + rate + '%（' + covered + '/' + wins + ' 次胜出曝光）',
              detail: '深度→转化分析与 pLTV 价值档都吃这份特征；覆盖率过低说明带 AI 特征的媒体位太少，引擎评估会失真。优先把广告投到已接 SDK 的产品内广告位。',
              evidence: [ev('深度 → 转化', '/growth-correlation.html'), ev('SDK 接入', '/sdk-guide.html')] });
          } else if (rate < 60) {
            items.push({ sev: 'info', type: 'AI_FEATURE_COVER', title: 'AI 交互特征覆盖率 ' + rate + '%（' + covered + '/' + wins + '）',
              detail: '覆盖率越高，"任务深度→转化"的相关性结论越可信。可把更多预算倾斜到产品内广告位提高占比。',
              evidence: [ev('深度 → 转化', '/growth-correlation.html')] });
          }
        }
      } catch (e) { /* 特征表不可用时跳过，不阻塞晨报 */ }

      const alert = items.filter(i => i.sev === 'alert').length;
      const warn = items.filter(i => i.sev === 'warn').length;
      const k7k = (k7 && k7.kpis) || {};
      let summary;
      if (alert) summary = '有 ' + alert + ' 件需要立即处理的事，' + warn + ' 件提醒——从红色条目开始。';
      else if (warn) summary = '整体在跑，' + warn + ' 件事值得今天处理。';
      else if ((k7k && k7k.spend_cny) || Object.keys(stats7).length) summary = '一切正常。今日无需处理的事项；想放量看下面的建议入口。';
      else summary = '账户还没有投放数据：先建计划跑起来，或让 Copilot 帮你从 Brief 代建。';

      const auditId = await agentLog('W0-morning', acct, 'morning_report', summary, { items: items.map(i => i.type) });
      res.json({ ok: true, advertiser: acct, date: new Date().toISOString().slice(0, 10),
        health: alert ? 'alert' : warn ? 'warn' : 'ok', summary,
        kpis_7d: k7 && k7.kpis ? { impressions: k7.kpis.impressions, spend_cny: k7.kpis.spend_cny, conversions: k7.kpis.conversions, roas: k7.kpis.roas } : null,
        items, generated_by: 'agent/W0', audit_id: auditId,
        note: '每个条目都有证据链接；写操作一律走「预览→确认」审批门，本报告只读。' });
    } catch (e) { res.status(500).json({ error: e.message }); }
  });

  // ── W2：Brief → 代建计划（两段式：preview 生成提案，人可改，apply 校验落库）────
  // 纪律：① agent 建的计划 review_status='pending'——必须过人审才能参拍，agent 不自我过审；
  //       ② apply 只做校验与插入，不再调 LLM（预览生成什么，确认就是什么）；
  //       ③ 品类必须落在 category_taxonomy 的全量枚举内（与 campaigns.html 下拉框同源）。
  //          无交集的品类在竞价层 nbr=2 不参拍；这里从建计划源头兜住，避免建出"注定没量"的计划。
  const CATS = catTax.ALL_CATEGORIES;
  // 关键词 → 内部品类。顺序即优先级：越具体的品类越靠前（虚拟商品不要被"电商"抢走）。
  const CAT_HINTS = {
    // 2026-11-08：聚焦簇关键词放最前（顺序即优先级），Agent 代建计划时优先落到漫剧/短剧
    short_drama: ['短剧', '微短剧', '竖屏剧', '单集解锁', '付费解锁', '剧场'],
    comic_drama: ['漫剧', '动态漫', '条漫', '漫画改编', '动画短剧'],
    virtual_goods: ['虚拟商品', '充值', '点卡', '会员', '兑换码', '道具'],
    astrology: ['星座', '命理', '塔罗', '紫微', '占卜', '运势'],
    photo_video: ['拍照', '相机', '剪辑', '视频编辑', '修图', '美颜', '摄影'],
    music: ['音乐', '听歌', '播放器', '电台', '音频'],
    sports: ['体育', '健身', '运动', '球赛', '跑步'],
    travel: ['旅行', '旅游', '机票', '酒店', '民宿', '攻略'],
    auto: ['汽车', '买车', '车型', '4s 店', '试驾'],
    real_estate: ['房产', '买房', '租房', '楼盘', '二手房'],
    health: ['健康', '医疗', '问诊', '减肥', '睡眠'],
    news: ['资讯', '新闻', '快讯', '头条'],
    education: ['教育', '课程', '学习', '网课', '题库', '作业', '单词'],
    finance: ['金融', '理财', '借贷', '保险', '记账', '股票'],
    ecommerce: ['电商', '商城', '卖货', '店铺', '购物', '下单'],
    social: ['社交', '社区', '聊天', '交友', '论坛'],
    productivity: ['效率', '办公', '笔记', '待办', '日历', '协作'],
    tools: ['工具', '写作', 'ai', '助手', '翻译', '扫描', '清理', '输入法'],
    puzzle: ['益智', '消除', '解谜', '拼图'],
    casual: ['休闲', '小游戏', '放置'],
    game: ['游戏', 'rpg', 'slg', 'moba', '射击', '卡牌'],
    entertainment: ['娱乐', '短视频', '影视', '追剧', '直播', '小说'],
    lifestyle: ['生活', '美食', '菜谱', '家居', '宠物', '穿搭'],
  };

  function ruleParseBrief(brief) {
    const b = String(brief || '');
    const p = { name: b.replace(/\s+/g, ' ').trim().slice(0, 40), app_category: 'all',
      budget_cny: null, target_cpm_cny: null, landing_url: null, platform: '', reason: '规则解析（AI 未参与）' };
    const mb = b.match(/(?:预算|budget)[^0-9]{0,4}([0-9][0-9,]*(?:\.[0-9]+)?)|¥\s*([0-9][0-9,]*(?:\.[0-9]+)?)|([0-9][0-9,]*(?:\.[0-9]+)?)\s*元/);
    if (mb) p.budget_cny = Number((mb[1] || mb[2] || mb[3]).replace(/,/g, ''));
    const mu = b.match(/https?:\/\/[^\s，。,；;]+/);
    if (mu) p.landing_url = mu[0].slice(0, 256);
    const low = b.toLowerCase();
    if (/\bios\b|苹果|iphone/.test(low)) p.platform = 'ios';
    else if (/安卓|android/.test(low)) p.platform = 'android';
    else if (/web|网页|网站|h5/.test(low)) p.platform = 'web';
    for (const cat of Object.keys(CAT_HINTS)) {
      if (CAT_HINTS[cat].some(k => low.includes(k))) { p.app_category = cat; break; }
    }
    return p;
  }

  async function llmParseBrief(brief) {
    if (!llm || !llm.ENABLED) return null;
    const sys = '你是广告投放助理。把广告主的一句话 Brief 解析为建计划参数。只能输出 JSON：'
      + '{"name":"计划名(≤40字)","app_category":"' + catTax.enumText() + ' 之一(必须取枚举值；无法判断时填 all)",'
      + '"budget_cny":数字或null,"target_cpm_cny":数字或null,"landing_url":"https网址或null",'
      + '"platform":"web/ios/android/空串","reason":"一句话解析依据"}。'
      + 'Brief 里没有的字段一律 null，禁止编造；app_category 拿不准就填 all 并在 reason 说明。';
    try {
      const r = await llm.chat(sys, String(brief).slice(0, 500), true, { timeoutMs: 9000, maxTokens: 400, temperature: 0.1 });
      return (r && typeof r === 'object') ? r : null;
    } catch (e) { return null; }
  }

  async function suggestTargetCpm() {
    // 大盘近 7 日高价段均值（取成交价 Top200 均值，近似 P80）——出价建议的诚实口径。
    // 单位：bid_win_log.price_micros 是【单次成交成本】（micros），CPM(元) = micros/1000（与 insights.agg 的 cpm 同口径）。
    try {
      const [rows] = await pool.query(
        'SELECT COALESCE(AVG(price_micros),0) AS v FROM (SELECT price_micros FROM bid_win_log WHERE billable=1 AND (is_test=0 OR is_test IS NULL) AND created_at >= NOW() - INTERVAL 7 DAY ORDER BY price_micros DESC LIMIT 200) t');
      const v = Number(rows && rows[0] && rows[0].v) || 0;
      return v > 0 ? Math.round(v) : 8000000; // 返回 micros；换算 CPM 在调用处 /1000
    } catch (e) { return 8000000; }
  }

  function validateProposal(p) {
    const errors = [];
    const out = {
      name: String(p.name || '').trim().slice(0, 40) || 'Agent 代建计划',
      app_category: catTax.normalizeCat(p.app_category) || String(p.app_category || '').trim(),
      budget_cny: Number(p.budget_cny) || 0,
      target_cpm_cny: Number(p.target_cpm_cny) || 0,
      landing_url: String(p.landing_url || '').trim(),
      platform: ['web', 'ios', 'android', ''].includes(String(p.platform)) ? String(p.platform || '') : '',
      reason: String(p.reason || '').slice(0, 300),
    };
    if (!CATS.includes(out.app_category)) {
      errors.push('app_category 必须是 ' + CATS.join('/') + ' 之一（与媒体侧申报品类无交集会 nbr=2 不参拍；拿不准就填 all）');
    }
    if (!(out.budget_cny >= 1)) errors.push('预算（元）≥1 必填');
    if (!(out.target_cpm_cny > 0)) errors.push('目标 CPM（元）>0 必填');
    if (out.landing_url && !/^https?:\/\//.test(out.landing_url)) errors.push('落地页必须是 http(s) 网址');
    return { errors, out };
  }

  app.post('/api/agent/brief-plan', ADV, async (req, res) => {
    try {
      const adv = await resolveAdvScope(req);
      if (!adv) return res.status(400).json({ error: 'advertiser 必填' });
      const brief = String((req.body || {}).brief || '').trim().slice(0, 500);
      if (brief.length < 6) return res.status(400).json({ error: 'Brief 太短：至少写清"推广什么 + 预算多少"，例如"推广我的 AI 写作工具 example.com，预算 500 元"' });
      const rule = ruleParseBrief(brief);
      const ai = await llmParseBrief(brief);
      const merged = Object.assign({}, rule, ai || {});
      ['name', 'app_category', 'landing_url', 'platform', 'reason'].forEach(k => { if (!merged[k]) merged[k] = rule[k]; });
      ['budget_cny', 'target_cpm_cny'].forEach(k => { if (!(Number(merged[k]) > 0)) merged[k] = rule[k]; });
      const cpmMicros = await suggestTargetCpm();
      const cpmCny = +(cpmMicros / 1e3).toFixed(2); // 单次成交成本(micros) → CPM(元)：/1000
      if (!(Number(merged.target_cpm_cny) > 0)) merged.target_cpm_cny = cpmCny;
      const { errors, out } = validateProposal(merged);
      const notes = [
        '出价建议 = 大盘近 7 日高价段均值（近似 P80，¥' + cpmCny + ' CPM），可自行修改',
        '计划将以「待审核」状态创建——必须运营过审后才参拍，Agent 不自我过审',
        '素材：暂未选素材的计划用兜底 HTML 参拍，建议创建后到素材库关联真实素材',
      ];
      agentLog('W2-brief', String(adv).slice(0, 128), 'brief_plan', brief.slice(0, 120), { errors, category: out.app_category, source: ai ? 'llm+rules' : 'rules' });
      res.json({ ok: true, proposal: out, errors, notes, source: ai ? 'llm+rules' : 'rules（AI 未配置或未命中）' });
    } catch (e) { res.status(500).json({ error: e.message }); }
  });

  app.post('/api/agent/brief-apply', ADV, async (req, res) => {
    try {
      const adv = await resolveAdvScope(req);
      if (!adv) return res.status(400).json({ error: 'advertiser 必填' });
      const { proposal } = req.body || {};
      if (!proposal) return res.status(400).json({ error: 'proposal 必填（先走 /api/agent/brief-plan 预览）' });
      const { errors, out } = validateProposal(proposal);
      if (errors.length) return res.status(400).json({ error: '提案未通过校验', errors });
      const [r] = await pool.query(
        `INSERT INTO adv_campaign (name, advertiser, budget_micros, status, app_category, landing_url, target_cpm_micros, review_status, bid_strategy, platform)
         VALUES (?,?,?,?,?,?,?,?,?,?)`,
        [out.name, adv, Math.round(out.budget_cny * 1e6), 1, out.app_category, out.landing_url || '',
         Math.round(out.target_cpm_cny * 1e6), 'pending', 'CPM', out.platform]);
      agentLog('W2-brief', String(adv).slice(0, 128), 'brief_apply', '计划#' + r.insertId + ' ' + out.name, { campaign_id: r.insertId, proposal: out });
      res.json({ ok: true, campaign_id: r.insertId, review_status: 'pending',
        note: '计划已创建（待审核）。运营过审后自动参拍；创建后请到素材库关联真实素材，兜底 HTML 转化差。', audit: '见 /api/agent/action-log' });
    } catch (e) { res.status(500).json({ error: e.message }); }
  });

  // ── W6：内部运营日报（admin）────────────────────────────────────────────
  app.get('/api/agent/ops-digest', ADMIN, async (req, res) => {
    try {
      const items = [];
      const ev = (label, href) => ({ label, href });
      const q = async (sql, args) => { try { const [r] = await pool.query(sql, args || []); return r; } catch (e) { return []; } };

      // ① 待审核队列
      const pend = await q("SELECT COUNT(*) AS n, MIN(id) AS oldest FROM adv_campaign WHERE review_status='pending'");
      const pendN = Number(pend[0] && pend[0].n) || 0;
      if (pendN) items.push({ sev: pendN >= 5 ? 'warn' : 'info', type: 'REVIEW_QUEUE',
        title: '待审核计划 ' + pendN + ' 条', detail: '最早一条 #' + (pend[0].oldest || '—'),
        evidence: [ev('审核台', '/review.html')] });

      // ② 在投但 7 天无胜出的计划（按广告主聚合，CSM 跟进线索）
      const noWin = await q(
        `SELECT a.advertiser, COUNT(*) AS n FROM adv_campaign a
           LEFT JOIN (SELECT campaign_id, COUNT(*) AS wins FROM bid_win_log
             WHERE created_at >= NOW() - INTERVAL 7 DAY AND billable=1 AND (is_test=0 OR is_test IS NULL) GROUP BY campaign_id) w ON w.campaign_id=a.id
          WHERE a.status=1 AND w.wins IS NULL GROUP BY a.advertiser ORDER BY n DESC LIMIT 10`);
      if (noWin.length) items.push({ sev: 'warn', type: 'NO_WIN',
        title: noWin.length + ' 个广告主有在投计划但近 7 天没量',
        detail: noWin.slice(0, 5).map(r => r.advertiser + '（' + r.n + ' 条）').join('、') + (noWin.length > 5 ? ' 等' : ''),
        evidence: [ev('竞价监控', '/bid-monitor.html'), ev('品类枚举', '/docs.html#enum')] });

      // ③ 回传不稳定的广告主（24h 成功率 <95%）
      const pb = await q(
        `SELECT advertiser, COUNT(*) AS total, COALESCE(SUM(ok),0) AS ok FROM mmp_postback_log
          WHERE created_at >= NOW() - INTERVAL 1 DAY GROUP BY advertiser HAVING ok/total < 0.95 LIMIT 10`);
      if (pb.length) items.push({ sev: 'warn', type: 'POSTBACK',
        title: pb.length + ' 个广告主回传成功率 <95%（24h）',
        detail: pb.map(r => r.advertiser + ' ' + r.ok + '/' + r.total).join('、'),
        evidence: [ev('归因/追踪', '/adv-attribution.html')] });

      // ④ 7 天零消耗的广告主（有计划但没花钱——激活/流失线索）
      const idle = await q(
        `SELECT DISTINCT a.advertiser FROM adv_campaign a WHERE a.advertiser <> ''
           AND NOT EXISTS (SELECT 1 FROM bid_win_log w JOIN adv_campaign a2 ON a2.id=w.campaign_id
             WHERE a2.advertiser=a.advertiser AND w.billable=1 AND (w.is_test=0 OR w.is_test IS NULL) AND w.created_at >= NOW() - INTERVAL 7 DAY)
          LIMIT 10`);
      if (idle.length) items.push({ sev: 'info', type: 'IDLE',
        title: idle.length + ' 个广告主近 7 天零消耗',
        detail: idle.map(r => r.advertiser).slice(0, 5).join('、') + (idle.length > 5 ? ' 等' : '') + '——CSM 跟进：是没量还是没复投',
        evidence: [ev('增长看板', '/growth-insights.html')] });

      // ⑤ 工单积压
      const tk = await q("SELECT COUNT(*) AS n, MAX(created_at) AS oldest FROM tickets WHERE status IN ('open','pending')");
      const tkN = Number(tk[0] && tk[0].n) || 0;
      if (tkN) items.push({ sev: tkN >= 5 ? 'warn' : 'info', type: 'TICKETS',
        title: '处理中工单 ' + tkN + ' 张（含结算争议，SLA 48h）',
        detail: tk[0] && tk[0].oldest ? '最早：' + new Date(tk[0].oldest).toLocaleString() : '',
        evidence: [ev('工单', '/tickets.html')] });

      // ⑥ 免费工具线索（查询→留资→跟进闭环）：新线索飞书已即时推送（growth_lead notify），
      //    日报兜底看积压——status 仍为 new 且超 48h 是 warn，跟进口径见 lead-runbook。
      const ldNew = await q('SELECT COUNT(*) AS n FROM growth_leads WHERE created_at >= CURDATE()');
      const ldBacklog = await q("SELECT COUNT(*) AS n, MIN(created_at) AS oldest FROM growth_leads WHERE status='new' AND created_at < NOW() - INTERVAL 2 DAY");
      const ldN = Number(ldNew[0] && ldNew[0].n) || 0, lbN = Number(ldBacklog[0] && ldBacklog[0].n) || 0;
      if (ldN || lbN) items.push({ sev: lbN ? 'warn' : 'info', type: 'LEADS',
        title: '免费工具线索：今日新增 ' + ldN + ' 条' + (lbN ? '，' + lbN + ' 条超 48h 未跟进' : ''),
        detail: lbN && ldBacklog[0].oldest ? '最早一条：' + new Date(ldBacklog[0].oldest).toLocaleString() + '——回什么见跟进手册' : '今日无积压',
        evidence: [ev('线索面板', '/leads-admin.html'), ev('跟进手册', '/lead-runbook.html')] });

      const alert = items.filter(i => i.sev === 'alert').length, warn = items.filter(i => i.sev === 'warn').length;
      const summary = alert ? alert + ' 件紧急、' + warn + ' 件需要今天看。'
        : warn ? warn + ' 件事值得今天处理——从没量和回传开始。'
        : items.length ? items.length + ' 项待了解，无紧急事项。' : '平台各线正常，无待处理事项。';
      // 2026-11-20 走查 P3：本端点是"打开即生成"的只读巡检，每次打开总览都写一条审计——
      // 摘要不变时同一天能刷出十几条一模一样的 ops_digest（实测 11-05 每 5 分钟一条 ×7），
      // 把真正有信息量的 Agent 动作淹没。改为与最近一条同摘要去重（内容变了才留痕）。
      try {
        const [[last]] = await pool.query(
          "SELECT summary FROM agent_action_log WHERE action='ops_digest' ORDER BY id DESC LIMIT 1");
        if (!last || last.summary !== summary) {
          agentLog('W6-ops', 'admin', 'ops_digest', summary, { types: items.map(i => i.type) });
        }
      } catch (e) { /* 审计表不可用时跳过留痕，不影响巡检响应 */ }
      res.json({ ok: true, health: warn ? 'warn' : 'ok', summary, items, generated_by: 'agent/W6',
        note: '只读巡检；审核/调价等写操作必须由人执行。' });
    } catch (e) { res.status(500).json({ error: e.message }); }
  });

  // ── T1：agent 工具清单（注册表；全量路由见 /api/openapi/routes）──────────
  const TOOLS = [
    { name: 'morning_report', method: 'GET', path: '/api/agent/morning-report', kind: 'read', workflow: 'W0' },
    { name: 'diagnose', method: 'POST', path: '/api/agent/diagnose', kind: 'read', workflow: 'W3' },
    { name: 'brief_plan', method: 'POST', path: '/api/agent/brief-plan', kind: 'read(生成提案)', workflow: 'W2' },
    { name: 'brief_apply', method: 'POST', path: '/api/agent/brief-apply', kind: 'write·审批门(提案回传+校验，计划进人审队列)', workflow: 'W2' },
    { name: 'ops_digest', method: 'GET', path: '/api/agent/ops-digest', kind: 'read(admin)', workflow: 'W6' },
    { name: 'insights', method: 'GET', path: '/api/advertiser/insights', kind: 'read', workflow: 'W0/W3' },
    { name: 'benchmark', method: 'GET', path: '/api/advertiser/benchmark', kind: 'read', workflow: 'W0/W5' },
    { name: 'audience', method: 'GET', path: '/api/advertiser/audience', kind: 'read', workflow: 'W0' },
    { name: 'campaigns_list', method: 'GET', path: '/api/campaigns', kind: 'read', workflow: 'W2/W3' },
    { name: 'auto_bid_config', method: 'GET', path: '/api/auto-bid/config', kind: 'read', workflow: 'W3' },
    { name: 'network_ecpm_compare', method: 'GET', path: '/api/network/ecpm-compare', kind: 'read', workflow: 'W5(媒体侧)' },
    { name: 'budget_tune_run', method: 'POST', path: '/api/advertiser/budget-tune/run', kind: 'write·先 dry_run', workflow: 'W3/W5' },
    { name: 'insights_apply', method: 'POST', path: '/api/advertiser/insights/apply', kind: 'write·审批门(dry_run→确认→审计)', workflow: 'W3/W5' },
    { name: 'growth_templates_apply', method: 'POST', path: '/api/growth-templates/apply', kind: 'write·先 dry_run', workflow: 'W2' },
    { name: 'tickets_create', method: 'POST', path: '/api/tickets', kind: 'write·人审(工单)', workflow: 'W4' },
    // Agent 广告协议沙盒（2026-11-01，RFC ① 阶段）：Ads as Tools——零计费，只出 is_test 沙盒库存
    { name: 'discover_offers', method: 'POST', path: '/api/agent/tools/discover_offers', kind: 'read·沙盒(零计费,强制ad_label)', workflow: 'Agent协议①' },
    { name: 'report_outcome', method: 'POST', path: '/api/agent/tools/report_outcome', kind: 'write·审计(不计费)', workflow: 'Agent协议①' },
  ];
  app.get('/api/agent/tools', (req, res) => {
    res.json({ ok: true, version: 'M1', workflows: [
      { id: 'W0', name: '晨报与体检', entry: '/api/agent/morning-report' },
      { id: 'W1', name: '入驻接入助手', entry: 'M2（规划中）' },
      { id: 'W2', name: 'Brief→建计划', entry: '/api/agent/brief-plan → brief-apply（提案可改，计划进人审队列）' },
      { id: 'W3', name: '出量诊断', entry: '/api/agent/diagnose + copilot 意图路由' },
      { id: 'W4', name: '归因对账', entry: 'mmp 对账 + /api/tickets' },
      { id: 'W5', name: '续费复投', entry: 'M2（规划中）' },
      { id: 'W6', name: '内部运营日报', entry: '/api/agent/ops-digest（admin）' },
    ], tools: TOOLS,
    discipline: '读优先；写操作一律 dry_run→预览→人确认→agent_action_log/insight_apply_log 审计；LLM 不进竞价热路径。',
    note: '全量服务端真实路由见 /api/openapi/routes。' });
  });

  // ── T2：审计查询（admin）────────────────────────────────────────────────
  app.get('/api/agent/action-log', ADMIN, async (req, res) => {
    try {
      const lim = Math.min(Number(req.query.limit) || 100, 500);
      const [rows] = await pool.query(
        'SELECT id, created_at, agent, account, action, summary FROM agent_action_log ORDER BY id DESC LIMIT ?', [lim]);
      res.json({ ok: true, rows: rows || [] });
    } catch (e) { res.status(500).json({ error: e.message }); }
  });

  return { diagnose, agentLog };
};
