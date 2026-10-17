'use strict';
// verify_ltv.js —— pLTV 两步走·第一步（规则版代理）回归
// 用法：node verify_ltv.js   （纯本地计算，不打库、不联网、不产生真实账务）
const assert = require('assert');
const ltv = require('./ltv_model');

let pass = 0, fail = 0;
function ok(name, cond, extra) {
  if (cond) { pass++; console.log('PASS ' + name + (extra ? '  → ' + extra : '')); }
  else { fail++; console.log('FAIL ' + name + (extra !== undefined ? '  → ' + JSON.stringify(extra) : '')); }
}

// ── 1. 留存积分：D1/D7 幂律，单调性与量纲 ───────────────────────────
console.log('\n=== 1. 留存积分（幂律衰减）===');
const i1 = ltv.retentionIntegral(0.5, 0.2);
const i2 = ltv.retentionIntegral(0.5, 0.35);
ok('D7 留存越高 → 活跃天数越多', i2 > i1, `D7=0.35→${i2.toFixed(1)}天 > D7=0.20→${i1.toFixed(1)}天`);
ok('D1=0 时为 0（无留存无 LTV）', ltv.retentionIntegral(0, 0.2) === 0);
ok('D7≥D1 时退化为常数留存 D1×H', Math.abs(ltv.retentionIntegral(0.4, 0.4) - 0.4 * 180) < 1e-6);
ok('积分值落在合理区间（1–180 天）', i1 > 1 && i1 < 180, i1.toFixed(1));
ok('A≥1 分支不发散（极端 D7=0）', ltv.retentionIntegral(0.9, 0) < 180 * 0.9 + 1);

// ── 2. 有留存信号：走积分路径，confidence=high ──────────────────────
console.log('\n=== 2. 有留存信号（上报 D1/D7）===');
const e = ltv.estimate({ industry: 'puzzle_game', d1_retention: 0.42, d7_retention: 0.18, arpdau: 0.26, conversions: 500 });
ok('方法为 rule_proxy_retention', e.method === 'rule_proxy_retention', e.method);
ok('confidence=high（样本充足）', e.confidence === 'high', e.confidence);
ok('LTV = ARPDAU × 活跃天数（自洽）', Math.abs(e.ltv_cny - 0.26 * e.active_days) < 0.01, `LTV ¥${e.ltv_cny}`);
ok('LTV 量级合理（游戏 ¥1–60）', e.ltv_cny > 1 && e.ltv_cny < 60, e.ltv_cny);
ok('requires_label=false（高可信不需标注）', e.requires_label === false);
ok('允许用途含 estimation/pacing', e.allowed_use.includes('estimation') && e.allowed_use.includes('pacing'));
ok('禁止用途含 billing/guarantee/make_good', ['billing', 'guarantee', 'make_good'].every(u => e.forbidden_use.includes(u)));

// ── 3. 无留存信号：回落行业先验，必须 confidence=low ────────────────
console.log('\n=== 3. 无留存信号（行业先验兜底）===');
const p = ltv.estimate({ industry: 'hybrid_game' });
ok('方法为 rule_proxy_industry_prior', p.method === 'rule_proxy_industry_prior', p.method);
ok('confidence=low 且必须标注', p.confidence === 'low' && p.requires_label === true);
ok('混合变现先验高于休闲', ltv.estimate({ industry: 'hybrid_game' }).ltv_cny > ltv.estimate({ industry: 'casual_game' }).ltv_cny,
  `hybrid ¥${ltv.estimate({ industry: 'hybrid_game' }).ltv_cny} > casual ¥${ltv.estimate({ industry: 'casual_game' }).ltv_cny}`);
ok('未知品类有默认先验且 low 置信', ltv.estimate({ industry: 'zzz_unknown' }).confidence === 'low');
ok('空输入不抛错', ltv.estimate({}).ok === true && ltv.estimate(null).ok === true && ltv.estimate(undefined).ok === true);

// ── 4. 小样本降档（与 §4.4 的 ≥20 转化门槛同源）────────────────────
console.log('\n=== 4. 小样本降档 ===');
const s = ltv.estimate({ industry: 'game', d1_retention: 0.5, d7_retention: 0.2, arpdau: 0.4, conversions: 10 });
ok('<30 转化样本从 high 降到 medium', s.confidence === 'medium', s.confidence);

// ── 5. IAP 叠加 ────────────────────────────────────────────────────
console.log('\n=== 5. IAP 叠加 ===');
const withIap = ltv.estimate({ industry: 'game', d1_retention: 0.5, d7_retention: 0.2, arpdau: 0.4, iap_ltv_cny: 12, conversions: 500 });
const noIap = ltv.estimate({ industry: 'game', d1_retention: 0.5, d7_retention: 0.2, arpdau: 0.4, conversions: 500 });
ok('LTV = 广告侧 + IAP', Math.abs(withIap.ltv_cny - (noIap.ltv_cny + 12)) < 0.01, `¥${noIap.ltv_cny} + ¥12 = ¥${withIap.ltv_cny}`);
ok('IAP 单独入账', withIap.ltv_iap_cny === 12 && withIap.ltv_ads_cny === noIap.ltv_cny);

// ── 6. 可承受 CPI 反算 ─────────────────────────────────────────────
console.log('\n=== 6. 可承受 CPI ===');
ok('recovery=1 时 = LTV', ltv.affordableCpi({ industry: 'game', d1_retention: 0.5, d7_retention: 0.2, arpdau: 0.4, conversions: 500 }, 1) === noIap.ltv_cny);
ok('recovery=0.7 时 = 0.7×LTV', ltv.affordableCpi({ industry: 'game', d1_retention: 0.5, d7_retention: 0.2, arpdau: 0.4, conversions: 500 }, 0.7) === +(noIap.ltv_cny * 0.7).toFixed(4));
ok('recovery 越界被夹紧（0→0.05，5→3）', ltv.affordableCpi({ industry: 'game' }, 0) === +(ltv.estimate({ industry: 'game' }).ltv_cny * 0.05).toFixed(4)
  && ltv.affordableCpi({ industry: 'game' }, 5) === +(ltv.estimate({ industry: 'game' }).ltv_cny * 3).toFixed(4));

// ── 7. 批量 ────────────────────────────────────────────────────────
console.log('\n=== 7. 批量 ===');
const b = ltv.estimateBatch([{ industry: 'game', d1_retention: 0.4, d7_retention: 0.15 }, { industry: 'tools' }, null]);
ok('批量返回 3 条且均 ok', Array.isArray(b) && b.length === 3 && b.every(x => x.ok));
ok('非数组入参不抛错', ltv.estimateBatch(null).length === 0 && ltv.estimateBatch('x').length === 0);

// ── 8. 状态快照（/api/ltv/status 的返回体）────────────────────────
console.log('\n=== 8. 状态快照 ===');
const st = ltv.status();
ok('step=1 且 live=true（第一步已上线）', st.step === 1 && st.live === true);
ok('塔未上线但已规划', st.tower.live === false && st.tower.planned === true);
ok('塔的 provenance 要求 real-db-reallog', st.tower.provenance_required === 'real-db-reallog');
ok('塔的赔付门槛 ≥20 转化', st.tower.min_conversions_for_make_good === 20);
ok('公式与 BP §5.6 一致（ARPDAU × ∫retention）', st.formula.includes('ARPDAU') && st.formula.includes('retention'));
ok('引用 BP 章节', st.bp_ref === '§5.6');
ok('先验覆盖游戏三类 + AI 类', ['game', 'casual_game', 'puzzle_game', 'hybrid_game', 'ai_assistant'].every(k => st.industry_prior_categories.includes(k)));

// ── 9. 关键不变量：不能靠它承诺赔付 ────────────────────────────────
console.log('\n=== 9. 边界不变量 ===');
ok('任何路径都禁止赔付用途', [e, p, s, withIap].every(x => x.forbidden_use.includes('make_good') && x.forbidden_use.includes('guarantee')));
ok('低置信一律 requires_label', [e, p, s].filter(x => x.confidence !== 'high').every(x => x.requires_label === true));

console.log(`\n================ pLTV 回归：PASS ${pass} / FAIL ${fail} ================`);
process.exit(fail ? 1 : 0);
