'use strict';
/**
 * roas_gate.js —— ROAS 出价显式闸（SSOT）
 * ===========================================================================
 * 为什么要有这道闸（2026-11-07 代码核验的硬事实）：
 *   · `models/production.esmm.json` 只有 head_ctr / head_cvr，没有第三塔；
 *   · 线上 pLTV 来自 `ml/multi_objective.js` 的在线 LR 价值塔，冷启动是
 *     `DEFAULT_PLTV_CNY = 30` 这个写死的常数，库里 val 塔累计仅 66 个带金额样本；
 *   · `bidFor()` 的 ROAS 分支是 `bid = pCTR × pCVR × pLTV / targetROAS`。
 *     常数 pLTV 会让所有用户出同一个价 —— 高/低价值用户被同一个价格买走，
 *     而 `bidCeiling = 2×target_cpm` 只能防「出价过高」，防不住「没有区分度」。
 *   · 本轮 UCI 公开集预训练产物是 `transferable=false / shadow / live=false`，
 *     明确不得回灌广告域，所以「拿公开集权重补上」这条路也不成立。
 *
 * 结论：在自有金额标签攒到 TOWER_MIN_PAYERS=50 / TOWER_MIN_RENEWS=20 之前，
 * ROAS 计划只能由管理员【显式确认】后开通，并且全链路标注
 * `pltv_source=prior_not_model`，绝不参与赔付/结算/ROAS 承诺。
 *
 * 纪律：判据只放这一份。建计划/改计划/竞价响应都从这里取，
 *       禁止在路由或前端另写一份「是不是 ROAS」的判断。
 */
const PLTV_SOURCE_PRIOR = 'prior_not_model';
const GATED_GOALS = ['ROAS'];
const REASON_ADMIN = 'ROAS_ADMIN_ONLY';
const REASON_CONFIRM = 'ROAS_CONFIRM_REQUIRED';

function normalizeGoal(v) { return String(v == null ? '' : v).trim().toUpperCase(); }
function isGated(goal) { return GATED_GOALS.indexOf(normalizeGoal(goal)) >= 0; }
function isAdmin(account) {
  return !!(account && (account.t === 'admin' || account.role === 'admin'));
}
function pltvSourceOf(goal) { return isGated(goal) ? PLTV_SOURCE_PRIOR : 'none'; }

/**
 * @param opts {account, goal, confirm}
 *   goal     = 本次请求【最终生效】的出价目标；不传/空串表示本次没有改策略（PUT 只改预算时不闸）
 *   confirm  = 管理员的显式确认（roas_confirm=1）
 * @returns {ok, goal, gated, pltv_source, status?, error?, message?, how?, note?}
 */
function assertGoalAllowed(opts) {
  const o = opts || {};
  const goal = normalizeGoal(o.goal);
  if (!goal || !isGated(goal)) {
    return { ok: true, goal, gated: false, pltv_source: pltvSourceOf(goal) };
  }
  const meta = {
    goal, gated: true, pltv_source: PLTV_SOURCE_PRIOR,
    note: 'pLTV=prior_not_model：价值预估仍是 ¥30 常数先验，仅作参考，不得用于赔付/结算/ROAS 承诺',
  };
  if (!isAdmin(o.account)) {
    return Object.assign({}, meta, {
      ok: false, status: 403, error: REASON_ADMIN,
      message: 'pLTV 塔未训练：当前价值预估仍是 ¥30 常数先验，ROAS 出价需管理员开通。',
      how: '请先用 CPM / CPA / oCPI 出价；确需 ROAS 请联系平台管理员显式批准。',
    });
  }
  const confirmed = o.confirm === true || o.confirm === 1
    || o.confirm === '1' || o.confirm === 'true';
  if (!confirmed) {
    return Object.assign({}, meta, {
      ok: false, status: 409, error: REASON_CONFIRM,
      message: '管理员也需显式确认：ROAS 出价 = pCTR × pCVR × pLTV / targetROAS，'
        + '而 pLTV 仍是未经训练的常数先验，会让所有用户出同一个价。',
      how: '确认知悉后带 roas_confirm=1 重新提交；竞价响应会标 pltv_source=prior_not_model。',
    });
  }
  return Object.assign({}, meta, { ok: true });
}

module.exports = {
  PLTV_SOURCE_PRIOR, GATED_GOALS, REASON_ADMIN, REASON_CONFIRM,
  normalizeGoal, isGated, isAdmin, pltvSourceOf, assertGoalAllowed,
};
