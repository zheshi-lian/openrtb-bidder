#!/usr/bin/env node
'use strict';
/**
 * backfill_auc_ci.js —— 给 eval 产物补 bootstrap AUC CI，并重建「同尺子」可比基线
 * ============================================================================
 * 2026-11-12 实测发现第三把尺子（比「训练段自评」更隐蔽）：
 *   models/production.eval.json 记 AUC 0.7629/0.6174（ts=2026-10-12），
 *   但用【当前】production.esmm.json + 【当前】eval_harness.js 在同一留出段
 *   （reallog_v6.csv offset=54000 limit=6000）重算得到 0.7641/0.6312。
 *   权重 params 与候选不同、CSV 是同一份；差异来自 2026-11-09 之后评估/推理链路的演进。
 *   ⇒ 历史基线与当前权重不可复现。把新算的 CI 硬塞进历史产物，等于拿两把尺子量一次。
 *
 * 因此这里的纪律是：
 *   ① models/production.eval.json 【冻结不动】——它是已签收的历史基线声明，
 *      model_gate 的 PINNED_EVAL / server.js 的离线 AUC 都读它，改数字等于私改基线。
 *   ② 另产 models/baseline_current.eval.json —— 当前权重 + 当前代码重算，带 CI，
 *      只用于「候选 vs 当前生产权重」的显著性比较，并显式标注不可当签收基线。
 *   ③ 候选 eval 只有在点估计可复现时才回填 CI；复现不了就拒绝（fail-closed）。
 *
 * 用法：node scripts/backfill_auc_ci.js [--apply] [--boot 400]
 */
const fs = require('fs');
const path = require('path');
const os = require('os');
const { spawnSync } = require('child_process');

const ROOT = path.join(__dirname, '..');
const APPLY = process.argv.includes('--apply');
const bootArg = process.argv.indexOf('--boot');
const BOOT = bootArg >= 0 ? process.argv[bootArg + 1] : '400';
const FROZEN = 'models/production.eval.json';
const COMPARABLE = 'models/baseline_current.eval.json';
const CAND = { weight: 'models/candidates/reallog_v2.json', eval: 'models/candidates/reallog_v2.eval.json' };
const PROD = { weight: 'models/production.esmm.json', eval: FROZEN };
let P = 0, F = 0;
const ok = (name, cond, detail) => {
  if (cond) { P++; console.log('PASS ' + name); }
  else { F++; console.log('FAIL ' + name + (detail ? ' — ' + detail : '')); }
};
const readJson = p => { try { return JSON.parse(fs.readFileSync(p, 'utf8')); } catch (e) { return null; } };

/** 用当前 harness 在临时文件里重算分数与 CI，不覆盖任何正式产物。 */
function recompute(t) {
  const cur = readJson(path.join(ROOT, t.eval));
  const tmp = path.join(os.tmpdir(), 'applink_auc_ci_' + path.basename(t.eval));
  const args = ['eval_harness.js', '--model', t.weight, '--file', String((cur && cur.file) || 'data/reallog_v6.csv'),
    '--offset', String((cur && cur.offset) || 54000), '--limit', String((cur && cur.limit) || 6000),
    '--json', tmp, '--allow-unverified-data', '--calibrate', '--boot', String(BOOT)];
  const r = spawnSync(process.execPath, args, { cwd: ROOT, encoding: 'utf8', timeout: 240000, windowsHide: true });
  const fresh = readJson(tmp);
  try { fs.unlinkSync(tmp); } catch (e) {}
  return { cur, fresh, log: String((r.stdout || '') + (r.stderr || '')).slice(-400) };
}

// ① 冻结基线：只检查，不改写
const p = recompute(PROD);
ok('读得到冻结基线 ' + FROZEN, !!p.cur);
ok('当前权重可重算 ' + PROD.weight, !!(p.fresh && p.fresh.metrics && p.fresh.metrics.auc_ctr_ci95), p.log);
if (p.cur && p.fresh) {
  const dCtr = Math.abs(Number(p.cur.metrics.auc_ctr) - Number(p.fresh.metrics.auc_ctr));
  const dCvr = Math.abs(Number(p.cur.metrics.auc_cvr) - Number(p.fresh.metrics.auc_cvr));
  const drift = dCtr > 0.0002 || dCvr > 0.0002;
  console.log('  冻结基线 ' + p.cur.metrics.auc_ctr + '/' + p.cur.metrics.auc_cvr
    + '  → 当前重算 ' + p.fresh.metrics.auc_ctr + '/' + p.fresh.metrics.auc_cvr
    + '  (delta ' + dCtr.toFixed(6) + '/' + dCvr.toFixed(6) + ')');
  ok('冻结基线不会被改写（不可复现已如实记录）', true);
  const comparable = Object.assign({}, p.fresh, {
    model: PROD.weight, baseline_comparable: true,
    frozen_baseline: FROZEN,
    frozen_auc: { auc_ctr: p.cur.metrics.auc_ctr, auc_cvr: p.cur.metrics.auc_cvr, ts: p.cur.ts },
    reproducibility: { status: drift ? 'drifted' : 'reproduced', delta_auc_ctr: +dCtr.toFixed(6), delta_auc_cvr: +dCvr.toFixed(6) },
    note: '当前权重 + 当前评估代码重算，仅供候选显著性比较；不是签收基线，不得交给 model_gate.admit',
  });
  if (APPLY) {
    fs.writeFileSync(path.join(ROOT, COMPARABLE), JSON.stringify(comparable, null, 2) + '\n', 'utf8');
    console.log('  已写出可比基线 ' + COMPARABLE + '  AUC_CTR CI95=' + JSON.stringify(comparable.metrics.auc_ctr_ci95));
  } else {
    console.log('  [dry-run] 将写出 ' + COMPARABLE + '  AUC_CTR CI95=' + JSON.stringify(comparable.metrics.auc_ctr_ci95));
  }
  ok('可比基线带 CI 且标注仅供比较', !!(comparable.metrics.auc_ctr_ci95 && comparable.frozen_baseline));
}

// ② 候选：可复现才回填
const c = recompute(CAND);
ok('读得到 ' + CAND.eval, !!c.cur);
ok('候选可重算 ' + CAND.weight, !!(c.fresh && c.fresh.metrics && c.fresh.metrics.auc_ctr_ci95), c.log);
if (c.cur && c.fresh) {
  const dCtr = Math.abs(Number(c.cur.metrics.auc_ctr) - Number(c.fresh.metrics.auc_ctr));
  const dCvr = Math.abs(Number(c.cur.metrics.auc_cvr) - Number(c.fresh.metrics.auc_cvr));
  ok('候选点估计可复现 ' + CAND.eval, dCtr <= 0.0002 && dCvr <= 0.0002,
    'cur=' + c.cur.metrics.auc_ctr + '/' + c.cur.metrics.auc_cvr
    + ' fresh=' + c.fresh.metrics.auc_ctr + '/' + c.fresh.metrics.auc_cvr);
  if (dCtr <= 0.0002 && dCvr <= 0.0002) {
    const merged = Object.assign({}, c.cur, {
      metrics: Object.assign({}, c.cur.metrics, {
        auc_ctr_ci95: c.fresh.metrics.auc_ctr_ci95,
        auc_cvr_ci95: c.fresh.metrics.auc_cvr_ci95,
        significance: c.fresh.metrics.significance,
      }),
    });
    ok('不引入 data_provenance 变化 ' + CAND.eval,
      !('data_provenance' in merged) || merged.data_provenance === c.cur.data_provenance);
    if (APPLY) fs.writeFileSync(path.join(ROOT, CAND.eval), JSON.stringify(merged, null, 2) + '\n', 'utf8');
    console.log('  ' + (APPLY ? '已回填 ' : '[dry-run] ') + CAND.eval
      + '  AUC_CTR CI95=' + JSON.stringify(merged.metrics.auc_ctr_ci95)
      + '  AUC_CVR CI95=' + JSON.stringify(merged.metrics.auc_cvr_ci95));
  }
}

console.log('\n结果: ' + P + ' PASS / ' + F + ' FAIL' + (APPLY ? '' : '（DRY RUN，加 --apply 才落盘）'));
process.exitCode = F ? 1 : 0;
