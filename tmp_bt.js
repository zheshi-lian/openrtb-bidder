// 单元验证预算阶梯 + 稳定性 + 归因窗口逻辑（不依赖 HTTP）
const BudgetTuner = require('./budget_tuner');
const t = new BudgetTuner({ query: async () => [[]] });  // 空 pool，仅测纯逻辑
console.log('attributionWindowHours default =', t.attributionWindowHours, '(期望 24，C 归因窗口)');
// 阶梯：达标倍数 → 档位
const LADDER_UP = [1.10, 1.25, 1.50], LADDER_DOWN = [0.90, 0.80, 0.70];
function rungUp(margin) { return margin >= 2 ? 2 : (margin >= 1.5 ? 1 : 0); }
function rungDown(deficit) { return deficit >= 2 ? 2 : (deficit >= 1.5 ? 1 : 0); }
console.log('扩量阶梯: ×1.2→', LADDER_UP[rungUp(1.2)], '×1.6→', LADDER_UP[rungUp(1.6)], '×2.5→', LADDER_UP[rungUp(2.5)]);
console.log('止损阶梯: 差1.2→', LADDER_DOWN[rungDown(1.2)], '差1.6→', LADDER_DOWN[rungDown(1.6)], '差3→', LADDER_DOWN[rungDown(3)]);
// stepTo 护栏：×1.5 应被允许（MAX_STEP_CHANGE=0.5），×2 会被夹到 +50%
console.log('stepTo(100, 1.5) =', t.stepTo(100, 1.5), '(期望 150)');
console.log('stepTo(100, 2.0) =', t.stepTo(100, 2.0), '(夹到 ±50% → 150)');
console.log('stepTo(100, 0.7) =', t.stepTo(100, 0.7), '(期望 70)');
console.log('clamp 下限: stepTo(12, 0.5) =', t.stepTo(12, 0.5), '(夹到 BUDGET_MIN=10 → 10)');
