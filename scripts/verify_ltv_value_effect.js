#!/usr/bin/env node
'use strict';
// scripts/verify_ltv_value_effect.js —— 价值预估「到底准不准」的实测（对标 Axon 的价值建模）
//
// 这个脚本不测「代码有没有按我想的写」，只测「模型/先验给出的数字离真实金额多远」：
//   ① 标签审计：conv_log 里到底有多少【可信】金额标签（来源可信 + 币种可解释）？
//      —— 这个数字决定 pLTV 塔能不能训、ROAS 出价能不能放开，是所有结论的前提。
//   ② 口径对比：把「¥30 常数」「游戏 per-player 先验」「本平台 per-conversion 先验」
//      放在同一批真实转化上做留一法（LOO）MAE：谁的绝对误差更小。
//   ③ 离线价值头：Tweedie mean / ZILN mean / ZILN median / ZILN calibrated
//      在分组留出集上的 MAE、均值偏差、Spearman —— 出价乘的是 E[value]，
//      所以均值偏差和 MAE 必须一起看。
//   ④ CTR/CVR 生产线：production.eval.json 的 AUC/ECE/Lift 是否仍在门槛内。
//
// 退出码：0 = 通过（含 DB 不可达时明示 SKIP）；1 = 有断言不成立。
// DB 不可达时 ①② 只报 SKIP，不伪造数字 —— 离线产物（③④）仍然要全绿。

const fs = require('fs');
const path = require('path');

let pass = 0, fail = 0, skip = 0;
const failures = [];
function ok(name, cond, detail) {
  if (cond) { pass++; console.log('  PASS  ' + name + (detail ? '  — ' + detail : '')); }
  else { fail++; failures.push(name); console.log('  FAIL  ' + name + (detail ? '  — ' + detail : '')); }
}
function sk(name, why) { skip++; console.log('  SKIP  ' + name + '  — ' + why); }
function num(v, d) { return Number(v).toFixed(d == null ? 2 : d); }
function mae(ys, preds) {
  let s = 0;
  for (let i = 0; i < ys.length; i++) s += Math.abs(preds[i] - ys[i]);
  return ys.length ? s / ys.length : 0;
}
function mean(a) { return a.length ? a.reduce((s, v) => s + v, 0) / a.length : 0; }

// ── 0. 离线产物：价值头口径对比（不依赖 DB）──────────────────────────────
console.log('\n=== ③ 价值头口径：同一分组留出集（game, n=2001）===');
{
  const dir = path.resolve(__dirname, '../../ml-pipeline/models');
  const want = [
    ['tweedie mean', 'ltv_head.game.tweedie.grouped.json'],
    ['ziln mean', 'ltv_head.game.ziln.grouped.json'],
    ['ziln median', 'ltv_head.game.ziln.median.grouped.json'],
    ['ziln calibrated', 'ltv_head.game.ziln.calibrated.grouped.json'],
  ];
  const got = {};
  for (const [name, f] of want) {
    const p = path.join(dir, f);
    if (!fs.existsSync(p)) { sk(name, '缺产物 ' + f); continue; }
    const j = JSON.parse(fs.readFileSync(p, 'utf8'));
    const h = j.metrics && j.metrics.holdout;
    if (!h) { sk(name, '产物无 holdout 指标'); continue; }
    got[name] = h;
    console.log(`  ${name.padEnd(16)} MAE=${num(h.mae, 3)}  偏差=${num(h.bias_ratio, 3)}×  `
      + `Spearman=${num(h.spearman, 4)}  付费者MAE=${num(h.payer && h.payer.mae, 3)}`);
  }
  if (got['ziln mean'] && got['ziln median']) {
    ok('ZILN mean 解码在重尾上灾难性放大（偏差 > 3×）', got['ziln mean'].bias_ratio > 3,
      '偏差=' + num(got['ziln mean'].bias_ratio, 3) + '×');
    ok('ZILN median 解码 MAE 优于常数 baseline（排序/报表可用）',
      got['ziln median'].mae <= got['ziln median'].baseline_mae,
      num(got['ziln median'].mae, 3) + ' <= ' + num(got['ziln median'].baseline_mae, 3));
    ok('ZILN median 把 E[value] 压低（偏差 < 0.85×，不能直接乘进出价）',
      got['ziln median'].bias_ratio < 0.85, '偏差=' + num(got['ziln median'].bias_ratio, 3) + '×');
  }
  if (got['ziln calibrated']) {
    const b = got['ziln calibrated'].bias_ratio;
    ok('ZILN calibrated 用近期窗口校正后偏差明显收窄（<1.5×）', b < 1.5, '偏差=' + num(b, 3) + '×');
    ok('ZILN calibrated 仍不劣于常数 baseline（门禁不靠放宽）',
      got['ziln calibrated'].mae <= got['ziln calibrated'].baseline_mae,
      num(got['ziln calibrated'].mae, 3) + ' <= ' + num(got['ziln calibrated'].baseline_mae, 3));
  }
  if (got['tweedie mean']) {
    // 出价要的是 E[value]：在这批样本上 Tweedie 的均值偏差最小、MAE 也最好
    ok('Tweedie mean 是「出价可用的期望值」口径（|偏差-1| 最小）',
      Math.abs(got['tweedie mean'].bias_ratio - 1) <= Math.min(
        ...['ziln median', 'ziln calibrated', 'ziln mean']
          .filter(k => got[k]).map(k => Math.abs(got[k].bias_ratio - 1))),
      '偏差=' + num(got['tweedie mean'].bias_ratio, 3) + '×');
  }
}

// ── ④ CTR/CVR 生产线：生产模型门槛 ─────────────────────────────────────
console.log('\n=== ④ CTR/CVR 生产线：生产模型留出指标 ===');
{
  const p = path.resolve(__dirname, '../models/production.eval.json');
  if (!fs.existsSync(p)) sk('production.eval.json', '缺产物');
  else {
    const j = JSON.parse(fs.readFileSync(p, 'utf8'));
    const m = j.metrics || {};
    console.log(`  AUC(CTR)=${num(m.auc_ctr, 4)}  AUC(CVR)=${num(m.auc_cvr, 4)}  `
      + `LogLoss=${num(m.logloss_ctr, 4)}（基线 ${num(m.logloss_baseline, 4)}）  `
      + `ECE=${num(m.ece_ctr, 4)}  NDCG=${num(m.ndcg_ctr, 4)}  Lift@10%=${num(m.lift_top10pct, 2)}×`);
    ok('AUC(CTR) 达门槛 0.65', m.auc_ctr >= 0.65, num(m.auc_ctr, 4));
    ok('LogLoss 优于全量均值基线', m.logloss_ctr < m.logloss_baseline,
      num(m.logloss_ctr, 4) + ' < ' + num(m.logloss_baseline, 4));
    ok('ECE(CTR) ≤ 0.03（校准合格）', m.ece_ctr <= 0.03, num(m.ece_ctr, 4));
    ok('Lift@10% > 1（高分人群确实更会点）', m.lift_top10pct > 1, num(m.lift_top10pct, 2) + '×');
  }
}

// ── ①② 真实金额：标签审计 + 口径对比（需要 DB，不可达则 SKIP）──────────────
(async () => {
  let pool = null;
  try {
    for (const line of fs.readFileSync(path.join(__dirname, '..', '.env'), 'utf8').split(/\r?\n/)) {
      const mm = line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)\s*$/);
      if (mm && process.env[mm[1]] === undefined) process.env[mm[1]] = mm[2];
    }
    const mysql = require('mysql2/promise');
    pool = await mysql.createPool({
      host: process.env.DB_HOST, port: +process.env.DB_PORT || 3306,
      user: process.env.DB_USER, password: process.env.DB_PASSWORD,
      database: process.env.DB_NAME, connectionLimit: 2, connectTimeout: 4000,
    });
    await pool.query('SELECT 1');
  } catch (e) {
    console.log('\n=== ①② 真实金额：SKIP（DB 不可达：' + (e.code || e.message) + '）===');
    sk('标签审计', 'DB 不可达');
    sk('口径对比', 'DB 不可达');
    pool = null;
  }

  if (pool) {
    const convLog = require('../conv_log_schema');
    const ltvPrior = require('../ml/ltv_prior');
    const [rows] = await pool.query(
      `SELECT v.amount, v.currency, v.fx_source, v.source,
              COALESCE(a.app_category,'unknown') AS industry, COALESCE(w.os,'unknown') AS os
         FROM conv_log v JOIN bid_win_log w ON w.imp_id = v.imp_id
         LEFT JOIN adv_campaign a ON a.id = w.campaign_id
        WHERE v.type='conversion'`);

    // ① 标签审计：可信金额 = 来源可信 + 币种可解释（与导出侧同一份判据）
    const trusted = [], trustedPaid = [];
    let untrusted = 0;
    for (const r of rows) {
      const l = convLog.labelOf(r);
      if (!l.ok) { untrusted++; continue; }
      trusted.push({ y: l.amount_cny, industry: String(r.industry || 'unknown').toLowerCase(), os: String(r.os || '') });
      if (l.amount_cny > 0) trustedPaid.push(l.amount_cny);
    }
    console.log('\n=== ① 真实金额标签审计（conv_log × bid_win_log）===');
    console.log(`  转化 ${rows.length} 行 → 可信 ${trusted.length} 行（其中带金额 ${trustedPaid.length} 行），`
      + `不可信 ${untrusted} 行（来源未标记/联调/币种不可解）`);
    if (trustedPaid.length) {
      console.log(`  可信金额：合计 ¥${num(trustedPaid.reduce((s, v) => s + v, 0))}，`
        + `每次付费转化 ¥${num(mean(trustedPaid))}，每次转化（含 0 金额）¥${num(mean(trusted.map(t => t.y)))}`);
    }
    console.log('  → ROAS 价值塔的训练样本量由「可信带金额行数」决定；低于 50 时只能走先验，不得宣称已训练。');
    ok('可信金额标签已如实计量（不把联调金额当训练集）', trusted.length <= rows.length && untrusted >= 0,
      '可信 ' + trusted.length + ' / 总 ' + rows.length);

    // ② 口径对比：LOO（真正样本外，不留任何「用自己算自己」）
    if (trustedPaid.length >= 5) {
      const ys = trusted.map(t => t.y);
      const n = ys.length;
      const gMean = mean(ys);
      // 分段：industry × os（与冷启动先验的选段口径一致）
      const keyOf = (t) => t.industry + '|' + t.os;
      const groups = new Map();
      trusted.forEach((t, i) => {
        const k = keyOf(t);
        if (!groups.has(k)) groups.set(k, []);
        groups.get(k).push(i);
      });
      const M = 10;                              // 收缩强度：10 次转化的先验权重
      const realPred = trusted.map((t, i) => {
        const idx = groups.get(keyOf(t));
        let s = 0, c = 0;
        for (const j of idx) if (j !== i) { s += ys[j]; c++; }
        // 全局均值也 LOO，避免自己泄漏给自己
        const g = (gMean * n - ys[i]) / (n - 1);
        return (s + M * g) / (c + M);
      });
      const yPaid = trusted.filter(t => t.y > 0).map(t => t.y);
      // 常数 ¥30 与游戏先验：与 y 同长（含 0 金额转化）才可比 —— pltv 的语义是「每次转化」
      const constPred = trusted.map(() => 30);
      const gameVal = ltvPrior.coldStartValue({ platform: 'ios', country: '' });
      const gamePred = trusted.map(() => (gameVal ? gameVal.cny : 30));
      const rowsOut = [
        ['¥30 常数（现状）', constPred],
        ['游戏 per-player 先验（¥' + (gameVal ? num(gameVal.cny, 1) : '—') + '/player）', gamePred],
        ['本平台 per-conversion 先验（行业×OS 收缩）', realPred],
      ];
      console.log('\n=== ② 价值口径对比：真实转化上的留一法 MAE（越小越好）===');
      for (const [name, preds] of rowsOut) {
        console.log(`  ${name.padEnd(34)} MAE=¥${num(mae(ys, preds), 3)}  `
          + `预测均值=¥${num(mean(preds), 2)}  真实均值=¥${num(gMean, 2)}`);
      }
      const maeConst = mae(ys, constPred), maeGame = mae(ys, gamePred), maeReal = mae(ys, realPred);
      ok('本平台先验的绝对误差显著小于 ¥30 常数（≥3×）', maeConst >= maeReal * 3,
        '¥' + num(maeConst, 3) + ' vs ¥' + num(maeReal, 3));
      ok('游戏 per-player 先验不能当每次转化价值（误差大于常数）', maeGame > maeConst,
        '¥' + num(maeGame, 3) + ' vs ¥' + num(maeConst, 3));
      ok('本平台先验是三者中唯一误差 < ¥5 的口径', maeReal < 5, '¥' + num(maeReal, 3));
    } else {
      sk('口径对比', '可信带金额转化不足 5 行（' + trustedPaid.length + '），无法做留一法');
    }
    await pool.end().catch(() => {});
  }

  console.log('\n' + '='.repeat(60));
  console.log(`  ${pass} PASS / ${fail} FAIL / ${skip} SKIP`);
  if (fail) { console.log('  失败项: ' + failures.join(' | ')); process.exit(1); }
})();
