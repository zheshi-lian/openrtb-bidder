'use strict';
/**
 * funds_audit.js —— 广告主余额可解释性（2026-12-05）
 * 余额 = 充值 − 实扣 + 已登记调账 + 未解释差额。
 * 测试充值（source=eval_test）仍计入余额，但单独列示，客户不会误当真实资金。
 * 历史直接写 adv_balance 造成的差额不擅自改钱，只登记为调账流水，其余仍标未解释。
 */
let ensured = false;
async function ensure(pool) {
  if (ensured) return;
  await pool.query(`CREATE TABLE IF NOT EXISTS adv_balance_adjustment (
    id BIGINT NOT NULL AUTO_INCREMENT,
    advertiser VARCHAR(128) NOT NULL,
    amount_micros BIGINT NOT NULL,
    reason VARCHAR(255) NOT NULL,
    ref VARCHAR(128) NOT NULL,
    created_by VARCHAR(64) DEFAULT NULL,
    created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (id),
    UNIQUE KEY uk_adj_ref (advertiser, ref)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`).catch(() => {});
  ensured = true;
}

async function breakdown(pool, advertiser) {
  const adv = String(advertiser || '').trim();
  await ensure(pool);
  const [[r]] = await pool.query(`
    SELECT COALESCE((SELECT SUM(amount_micros) FROM adv_recharge WHERE advertiser=?),0) recharge_micros,
           COALESCE((SELECT SUM(amount_micros) FROM adv_recharge WHERE advertiser=? AND source LIKE 'eval_test%'),0) test_recharge_micros,
           COALESCE((SELECT SUM(l.charge_micros) FROM adv_ledger l JOIN adv_campaign a ON a.id=l.campaign_id
                      WHERE a.advertiser=? AND l.billable=1 AND l.insufficient=0),0) charge_micros,
           COALESCE((SELECT balance_micros FROM adv_balance WHERE advertiser=?),0) balance_micros,
           COALESCE((SELECT SUM(amount_micros) FROM adv_balance_adjustment WHERE advertiser=?),0) adjustment_micros`,
    [adv, adv, adv, adv, adv]).catch(() => [{ recharge_micros: 0, test_recharge_micros: 0, charge_micros: 0, balance_micros: 0, adjustment_micros: 0 }]);
  const n = v => Number(v) || 0;
  const recharge = n(r.recharge_micros), test = n(r.test_recharge_micros);
  const charge = n(r.charge_micros), bal = n(r.balance_micros), adj = n(r.adjustment_micros);
  const gap = bal - (recharge - charge);
  const unexplained = gap - adj;
  const cny = v => +(v / 1e6).toFixed(2);
  return {
    advertiser: adv,
    balance_cny: cny(bal),
    recharge_cny: cny(recharge),
    test_recharge_cny: cny(test),
    real_recharge_cny: cny(recharge - test),
    charge_cny: cny(charge),
    expected_balance_cny: cny(recharge - charge),
    documented_adjustment_cny: cny(adj),
    unexplained_adjustment_cny: cny(unexplained),
    unexplained_micros: unexplained,
    reconciled: Math.abs(unexplained) <= 1000,
    note: '测试入账（source=eval_test）计入余额但单独列示；未解释差额 = 余额 − (充值 − 实扣) − 已登记调账，' +
          '非 0 表示仍有绕过流水直接写 adv_balance 的历史操作，需补登记调账。',
  };
}

async function recordAdjustment(pool, opts) {
  await ensure(pool);
  const advertiser = String(opts.advertiser || '').trim();
  const amount = Math.round(Number(opts.amount_micros) || 0);
  const reason = String(opts.reason || '').trim().slice(0, 255);
  const ref = String(opts.ref || '').trim().slice(0, 128);
  if (!advertiser || !ref || !reason || !amount) throw new Error('advertiser/ref/reason/amount_micros 必填');
  // Upsert：审计重跑时按 ref 覆盖，避免「先按分登记、再按微元登记」导致重复调账。
  await pool.query(`INSERT INTO adv_balance_adjustment
    (advertiser, amount_micros, reason, ref, created_by) VALUES (?,?,?,?,?)
    ON DUPLICATE KEY UPDATE amount_micros=VALUES(amount_micros), reason=VALUES(reason)`,
    [advertiser, amount, reason, ref, String(opts.created_by || 'admin').slice(0, 64)]);
  return breakdown(pool, advertiser);
}

module.exports = { breakdown, recordAdjustment, ensure };
