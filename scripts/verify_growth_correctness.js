/**
 * verify_growth_correctness.js —— 2026-11-06「把实现做实」专项回归（CORE / 纯本地）
 * ===========================================================================
 * 不依赖 8080、DB、外网、管理员凭据。四个模块都在 Node 里【真跑】：
 *   A  no_bid_reasons.summarize：冷快照 / 未自报品类 / 无库存 / 底价过高 / 内核异常 /
 *      自有 DSP 没回 / 审核卡住 / 稳定性 / 词表覆盖所有 _skip 键
 *   B  conversion_readiness.readiness：mock pool 跑配置齐 / 缺应用 / 有金额 / 无金额 / SQL 失败
 *   C  BudgetAutoTuner.run：默认预览、缺确认强制预览、显式确认只改勾选计划
 *   D  routes_campaign_diag：mock app/pool 真调 handler，验证「可投素材」检查真的出现
 *   E  静态口径：所有默认路径都是预览、确认闸、前端与端点接线、误导 note 已清除
 *   F  序列化安全：诊断上下文不得形成循环引用（会直接让 res.json 崩）
 *
 * 运行：node scripts/verify_growth_correctness.js
 */
'use strict';
const fs = require('fs');
const path = require('path');
const ROOT = path.join(__dirname, '..');

let P = 0, F = 0;
function ok(name, cond, extra) {
  if (cond) { P++; console.log('PASS ' + name); }
  else { F++; console.log('FAIL ' + name + (extra ? '  → ' + String(extra).slice(0, 220) : '')); }
}
function read(f) { return fs.readFileSync(path.join(ROOT, f), 'utf8'); }
function has(f, s) { return read(f).indexOf(s) >= 0; }

(async function main() {
  // ══════════════ A · no-bid 原因码 ══════════════
  const noBid = require('../no_bid_reasons');
  const S = noBid.summarize;

  const cold = S({ candidates: 0, ctxCats: ['tools'], snapshotReady: false, snapshotCampaigns: 0 });
  ok('A1 冷快照是首要原因（不是"检查底价"）', cold.primary.code === 'SNAPSHOT_COLD', cold.primary.code);
  ok('A1b 冷快照给可执行建议', /预热|快照/.test(cold.primary.hint), cold.primary.hint);

  const noCat = S({ candidates: 0, ctxCats: [], snapshotReady: true, snapshotCampaigns: 8, snapshotCats: ['game'] });
  ok('A2 请求未自报品类成为主因', noCat.primary.code === 'NO_CATEGORY_DECLARED', noCat.primary.code);
  ok('A2b 未自报品类的 hint 要求 SDK 上报而不是改配置', /spec\.cat|imp\.ext\.cat/.test(noCat.primary.hint), noCat.primary.hint);

  const noInv = S({ candidates: 0, ctxCats: ['finance'], snapshotReady: true, snapshotCampaigns: 8,
    snapshotCats: ['game', 'tools'] });
  ok('A3 该品类无库存可诊断', noInv.primary.code === 'NO_INVENTORY_FOR_CATEGORY', noInv.primary.code);
  ok('A3b 无库存带真实品类对照', /finance/.test(noInv.primary.detail || ''), JSON.stringify(noInv.primary));

  const floor = S({ candidates: 3, counters: { below_floor_precheck: 3 }, ctxCats: ['tools'],
    snapshotReady: true, snapshotCampaigns: 8, floorCny: 12, maxTargetCpmCny: 8 });
  ok('A4 底价过高是真实主因', floor.primary.code === 'BELOW_FLOOR', floor.primary.code);
  ok('A4b 底价给出底价与目标 CPM 的真实数字',
    /¥12\.00/.test(floor.primary.detail || '') && /¥8\.00/.test(floor.primary.detail || ''), floor.primary.detail);
  ok('A4c 计数来自真实 _skip', floor.primary.count === 3 && floor.primary.counters.indexOf('below_floor_precheck') >= 0,
    JSON.stringify(floor.primary));

  const cat = S({ candidates: 4, counters: { cat_mismatch_skip: 4 }, ctxCats: ['tools'], snapshotReady: true, snapshotCampaigns: 8 });
  ok('A5 品类不匹配映射为固定原因码', cat.primary.code === 'CAT_MISMATCH', cat.primary.code);

  const degraded = noBid.fallback({ degraded: true });
  ok('A6 内核异常降级不再伪装成"没库存"', degraded.primary.code === 'BID_KERNEL_ERROR', degraded.primary.code);
  ok('A6b 内核异常不附带池级猜测', !degraded.reasons.some(r => r.code === 'NO_ELIGIBLE_CAMPAIGN'),
    degraded.reasons.map(r => r.code).join(','));

  const noOwn = noBid.fallback({ noOwnResponse: true });
  ok('A7 自有 DSP 没回给真实原因', noOwn.primary.code === 'NO_OWN_RESPONSE', noOwn.primary.code);
  ok('A7b 没回时不推断候选池原因', !noOwn.reasons.some(r => r.code === 'NO_ELIGIBLE_CAMPAIGN' || r.code === 'NO_CATEGORY_DECLARED'),
    noOwn.reasons.map(r => r.code).join(','));

  const noCamp = S({ candidates: 0, ctxCats: ['tools'], snapshotReady: true, snapshotCampaigns: 8,
    pool: { campaigns_on: 0, review_pending: 0, advertisers_zero_balance: 0 } });
  ok('A8 池级统计：无任何在投计划', noCamp.primary.code === 'NO_CAMPAIGN', noCamp.primary.code);
  const review = S({ candidates: 0, ctxCats: ['tools'], snapshotReady: true, snapshotCampaigns: 8,
    pool: { campaigns_on: 5, review_pending: 3, advertisers_zero_balance: 0 } });
  ok('A9 池级统计：审核卡住', review.primary.code === 'REVIEW_PENDING' && review.primary.count === 3, review.primary.code);

  const state = { candidates: 2, counters: { interest_mismatch: 2, geo_mismatch: 1 }, ctxCats: ['tools'],
    snapshotReady: true, snapshotCampaigns: 8 };
  ok('A10 同一输入两次输出完全一致（稳定可断言）',
    JSON.stringify(S(state)) === JSON.stringify(S(state)));
  ok('A10b reasons 按优先级+计数排序',
    S(state).reasons[0].priority >= S(state).reasons[S(state).reasons.length - 1].priority);

  const kernelSrc = read('bid_kernel.js');
  const skipKeys = [...kernelSrc.matchAll(/_skip\('([a-z_]+)'\)/g)].map(m => m[1]);
  const missing = skipKeys.filter(k => !noBid.COUNTER_TO_REASON[k]);
  ok('A11 词表覆盖竞价内核全部静态 _skip 键（' + skipKeys.length + ' 个）', missing.length === 0, missing.join(','));
  ok('A11b by_campaign 与运营报表共用一份词表',
    kernelSrc.indexOf("require('./no_bid_reasons')") >= 0 && has('data_pipeline.js', "require('./no_bid_reasons')"));
  ok('A11c 每条原因都有中文文案与处置建议',
    Object.keys(noBid.REASON_DICT).every(k => !!noBid.REASON_DICT[k] && !!noBid.REASON_HINT[k]));
  ok('A12 输出可 JSON 序列化（无循环引用）',
    (() => { try { JSON.stringify(S(state)); return true; } catch (e) { return false; } })());
  ok('A12b 内核诊断上下文不回指计数器对象',
    !/const _diagState = \{[^}]*counters:\s*_nbr/s.test(kernelSrc));

  // ══════════════ B · 转化信号前置自检 ══════════════
  const conv = require('../conversion_readiness');
  function convPool(o) {
    o = o || {};
    return { query: async function (sql) {
      if (sql.indexOf('FROM attrib_app') >= 0) {
        if (o.failApp) throw new Error('mock column missing');
        return [[{ n: o.noApp ? 0 : 1 }]];
      }
      if (sql.indexOf('FROM mmp_configs') >= 0) return [[{ n: o.mmp || 0 }]];
      if (sql.indexOf('FROM attrib_event') >= 0) return [[{ n: o.siteEvents || 0, amt: o.revenue || 0, roas_n: o.revenueEvents || 0 }]];
      if (sql.indexOf('FROM conv_log cl') >= 0) return [[{ n: o.conversions || 0, amt: o.revenue || 0, mmp_n: 0 }]];
      if (sql.indexOf('FROM attrib_click') >= 0) return [[{ n: 0 }]];
      return [[]];
    } };
  }
  const b1 = await conv.readiness(convPool(), 'adv-a');
  ok('B1 新账户：配置就绪但不误判为已跑通', b1.preflight.ready === true && b1.roas_ready === false,
    JSON.stringify(b1.preflight.blocking_failed));
  ok('B1b 新账户阶段标为 before_launch', b1.stage === 'before_launch', b1.stage);
  ok('B1c verdict 不把"没有转化"说成投放阻塞', /管道已就绪/.test(b1.verdict), b1.verdict);
  ok('B1d 收入事件契约取自事件字典真源', Array.isArray(conv.revenueEventsOf()) && conv.revenueEventsOf().length > 0,
    JSON.stringify(conv.revenueEventsOf()));

  const b2 = await conv.readiness(convPool({ noApp: true }), 'adv-b');
  ok('B2 缺归因应用时预检不通过', b2.preflight.ready === false && b2.preflight.blocking_failed.indexOf('track_app') >= 0,
    JSON.stringify(b2.preflight.blocking_failed));
  ok('B2b 缺配置给了下一步动作与入口', (b2.next_actions || []).some(a => a.href === '/adv-attribution.html'),
    JSON.stringify(b2.next_actions));

  const b3 = await conv.readiness(convPool({ conversions: 3, revenue: 99.5, siteEvents: 3, revenueEvents: 3 }), 'adv-c');
  ok('B3 有金额回传时 ROAS 口径成立', b3.roas_ready === true && /口径成立/.test(b3.verdict), b3.verdict);
  ok('B3b 实收金额如实透出', b3.observed.revenue_cny_30d === 99.5, JSON.stringify(b3.observed));

  const b4 = await conv.readiness(convPool({ conversions: 3, revenue: 0, siteEvents: 3 }), 'adv-d');
  ok('B4 有转化无金额时 ROAS 不成立', b4.roas_ready === false, b4.verdict);
  ok('B4b 明确说明会连带跳过预算调优', /跳过/.test(b4.budget_tune_impact || ''), b4.budget_tune_impact);

  const b5 = await conv.readiness(convPool({ failApp: true }), 'adv-e');
  ok('B5 SQL 失败不抛异常、不静默当"没配置"', b5.ok === true && b5.observed.unavailable > 0,
    JSON.stringify(b5.preflight.checks[0]));
  ok('B5b SQL 失败的检查如实标注不可用', /暂不可查/.test(b5.preflight.checks[0].how), b5.preflight.checks[0].how);

  // ══════════════ C · 预算调优默认预览 + 显式确认 ══════════════
  const BudgetAutoTuner = require('../budget_tuner');
  function tunePool() {
    const updates = [];
    return {
      updates,
      query: async function (sql, params) {
        if (sql.indexOf('SELECT id, advertiser, budget_micros') >= 0) {
          return [[
            { id: 1, advertiser: 'adv', budget_micros: 100e6, target_roas: 2, goal_type: 'CPM', app_category: 'tools' },
            { id: 2, advertiser: 'adv', budget_micros: 100e6, target_roas: 2, goal_type: 'CPM', app_category: 'tools' },
            { id: 3, advertiser: 'adv', budget_micros: 100e6, target_roas: 2, goal_type: 'CPM', app_category: 'tools' },
          ]];
        }
        if (sql.indexOf('AS spent_cny') >= 0) return [[{ spent_cny: 20 }]];
        if (sql.indexOf('AS revenue_cny') >= 0) return [[{ revenue_cny: 100, conv_n: 5 }]];
        if (sql.indexOf('GROUP BY d') >= 0) return [[{ d: '2026-11-01', v: 5 }, { d: '2026-11-02', v: 5 }, { d: '2026-11-03', v: 5 }]];
        if (sql.indexOf('UPDATE adv_campaign SET budget_micros') >= 0) { updates.push({ sql, params }); return [{ affectedRows: 1 }]; }
        if (sql.indexOf('INSERT INTO budget_tune_log') >= 0) return [{ insertId: 1 }];
        return [[]];
      },
    };
  }
  const tp = tunePool();
  const tuner = new BudgetAutoTuner(tp);
  ok('C1 构造器默认预览', tuner.dryRun === true, tuner.dryRun);
  // 2026-12-04 P0：引擎层已把「不传 advertiser = 静默全表」改为显式拒绝；
  // 这组是本地 mock pool 的纯计算用例，与运营全表调用等价，必须显式授权。
  const c1 = await tuner.run({ allowAllAdvertisers: true });
  ok('C2 默认 run() 只预演不写库', c1.dry_run === true && c1.changed === 0 && tp.updates.length === 0,
    JSON.stringify({ dry_run: c1.dry_run, changed: c1.changed, updates: tp.updates.length }));
  ok('C2b 预演仍产出可核对的建议', c1.changes.length === 3 && c1.mode === 'preview', JSON.stringify(c1.changes.map(x => x.action)));

  const c2 = await tuner.run({ allowAllAdvertisers: true, dryRun: false });
  ok('C3 缺 confirm 的实跑被强制降级为预览', c2.dry_run === true && c2.forced_preview === true && tp.updates.length === 0,
    JSON.stringify({ dry_run: c2.dry_run, forced: c2.forced_preview }));
  ok('C3b 强制降级给了明确说明', /显式确认/.test(c2.note || ''), c2.note);

  const c3 = await tuner.run({ allowAllAdvertisers: true, dryRun: false, confirm: true, onlyCampaigns: [2] });
  ok('C4 显式确认才真写库', c3.dry_run === false && c3.changed === 1 && tp.updates.length === 1,
    JSON.stringify({ dry_run: c3.dry_run, changed: c3.changed, updates: tp.updates.length }));
  ok('C4b 只改勾选的那一条计划', tp.updates[0] && Number(tp.updates[0].params[1]) === 2,
    JSON.stringify(tp.updates));
  ok('C4c 响应回显执行清单', Array.isArray(c3.only_campaigns) && c3.only_campaigns[0] === 2,
    JSON.stringify(c3.only_campaigns));

  const c4 = await tuner.run({ allowAllAdvertisers: true, dryRun: true, onlyCampaigns: [1] });
  ok('C5 预览与执行使用同一份勾选作用域', c4.checked === 1, c4.checked);

  // ══════════════ D · 计划诊断真 bug ══════════════
  function diagPool(failUsable) {
    return { query: async function (sql) {
      if (sql.indexOf('SELECT COUNT(*) n FROM creatives c WHERE') >= 0 && failUsable) throw new Error('mock SQL fail');
      if (sql.indexOf('FROM adv_campaign WHERE id=?') >= 0) return [[{ id: 7, name: 'demo', advertiser: 'adv', status: 1,
        review_status: 'approved', is_test: 0, budget_micros: 100000000, target_cpm_micros: 8000000,
        bid_floor_micros: 0, app_category: 'tools', geo_country: '', creative_html: '' }]];
      if (sql.indexOf('FROM adv_balance') >= 0) return [[{ balance_micros: 100000000 }]];
      if (sql.indexOf('FROM system_config') >= 0) return [[{ v: 'production' }]];
      if (sql.indexOf('FROM accounts') >= 0) return [[{ producing_mode: 1 }]];
      if (sql.indexOf('FROM campaign_creative cc') >= 0) return [[{ id: 11 }, { id: 12 }]];
      if (sql.indexOf('FROM creatives WHERE campaign_id') >= 0) return [[{ id: 11 }]];
      if (sql.indexOf('GROUP BY cat') >= 0) return [[{ cat: 'tools', n: 3 }]];
      if (sql.indexOf('GROUP BY geo') >= 0) return [[{ geo: 'CN', n: 2 }]];
      if (sql.indexOf('SELECT COUNT(*) n FROM creatives c WHERE') >= 0) return [[{ n: 2 }]];
      return [[]];
    } };
  }
  function runDiag(failUsable) {
    let handler = null;
    const app = { get: function (p) { handler = arguments[arguments.length - 1]; } };
    const security = { requireAuth: () => function (req, res, next) { if (next) next(); } };
    require('../routes_campaign_diag')({ app, pool: diagPool(failUsable), security });
    const out = { body: null, code: 200 };
    const res = { status: function (c) { out.code = c; return this; }, json: function (b) { out.body = b; return this; } };
    return Promise.resolve(handler({ params: { id: '7' }, account: { t: 'admin' } }, res)).then(() => out.body);
  }
  const d1 = await runDiag(false);
  const usable = (d1 && d1.checks || []).find(c => c.key === 'creative_usable');
  ok('D1 「可投素材」检查真的出现在诊断结果里（原 bug：静默消失）', !!usable,
    JSON.stringify((d1 && d1.checks || []).map(c => c.key)));
  ok('D2 有素材时判 pass 且写明来源', !!usable && usable.status === 'pass' && /素材有内容/.test(usable.detail),
    usable && JSON.stringify(usable));
  ok('D3 源码不再使用未定义的 campaignId', !has('routes_campaign_diag.js', '[campaignId, campaignId'));
  const d2 = await runDiag(true);
  const usable2 = (d2 && d2.checks || []).find(c => c.key === 'creative_usable');
  ok('D4 SQL 失败时检查项仍可见且标 warn（不再误报全部通过）',
    !!usable2 && usable2.status === 'warn', usable2 && JSON.stringify(usable2));

  // ══════════════ E · 全链路静态口径 ══════════════
  ok('E1 admin 调优端点默认预览 + 确认闸',
    has('routes_admin_misc.js', 'dryRun: !wantApply') && has('routes_admin_misc.js', 'CONFIRM_REQUIRED'));
  ok('E2 定时任务默认预览、仅部署级开关才实跑',
    has('server.js', 'BUDGET_TUNER_AUTO_APPLY') && !has('server.js', 'budgetTuner.run().catch'));
  ok('E3 广告主自助 / 洞察执行两条写通路都有确认闸',
    (read('routes_growth.js').match(/CONFIRM_REQUIRED/g) || []).length >= 2);
  ok('E4 tuner 自身有 confirm 硬闸（新调用方也绕不过）',
    has('budget_tuner.js', 'this.opts.dryRun === undefined ? true' ) && has('budget_tuner.js', 'const confirmed ='));
  ok('E5 调优台确认执行带 confirm 与勾选清单',
    has('public/growth-workbench.html', 'confirm: true') && has('public/growth-workbench.html', 'campaign_ids'));
  ok('E6 开投清单页在建计划前自检转化信号',
    has('public/growth-checklist.html', '/api/campaign/conversion-readiness') && has('public/growth-checklist.html', 'card-conversion'));
  ok('E7 计划列表就绪清单展示转化信号（与投放闸门分开）',
    has('public/campaigns.html', 'ENV.conversion') && has('public/campaigns.html', '转化信号'));
  ok('E8 env 端点返回自检结果并提供独立端点',
    has('routes_campaign_env.js', 'conversion,') && has('routes_campaign_env.js', '/api/campaign/conversion-readiness'));
  ok('E9 SSP 空拍 note 不再写死误导清单',
    !has('routes_ssp.js', '检查底价 / 品类 / 地域与预算'));
  ok('E10 /openrtb2/bid 空拍也会补原因（内核降级时不再空白）',
    has('routes_auction.js', 'noBid.fallback') && has('routes_auction.js', 'extResp.waterfall.note'));
  ok('E11 三条前端确认入口都把确认传到服务端',
    has('public/growth-cards.js', 'confirm: confirming') && has('public/copilot-widget.js', 'confirm: true'));
  ok('E12 误导性 waterfall note 在空拍时被真实原因覆盖',
    has('routes_auction.js', "'本次空拍：' + _note"));

  // ══════════════ F · 序列化 ══════════════
  const simulated = { candidates: 0, by_campaign: [], reasons: cold.reasons, primary: cold.primary,
    summary: cold.summary, context: { candidates: 0, ctxCats: ['tools'], snapshotReady: false } };
  ok('F1 模拟内核 no_bid_reasons 可安全 JSON 序列化',
    (() => { try { return JSON.stringify(simulated).length > 0; } catch (e) { return false; } })());

  console.log('\n---- verify_growth_correctness: ' + P + ' PASS / ' + F + ' FAIL ----');
  process.exit(F === 0 && P > 0 ? 0 : 1);
})().catch(e => { console.error('FATAL ' + (e && e.stack ? e.stack : e)); process.exit(1); });
