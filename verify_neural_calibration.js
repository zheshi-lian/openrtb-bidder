'use strict';
// 验证：神经塔「出价开关 / 留痕能力」解耦 + 校准闸门 + NULL raw 不落 0。
// 纯本地：不连 DB、不连 8080；模型取仓库内 production.esmm.json（provenance=real-db-reallog）。
// 已接入 scripts/run_regression.js 的 CORE（必须输出 PASS/FAIL 行）。
const fs = require('fs');
const path = require('path');
const os = require('os');
process.env.NEURAL_ENGINE = '1';
process.env.NEURAL_MODEL = path.join(__dirname, 'models', 'production.esmm.json');

const calibration = require('./ml/calibration');
const neural = require('./ml/neural_bridge');
const nnTrace = require('./ml/nn_trace');
const fstore = require('./ml/feature_store');
// 2026-11-08：CORE 套件必须只靠 bidder 单仓库跑通，改加载仓库内运行时
// （接口与旧 neural_cvr 一致：load/translateRow/predict/predictECPM/buildESMM/hashId）。
const neuralCvr = require('./ml/neural_runtime');

let pass = 0, fail = 0;
const ok = (n, c, d) => {
  if (c) { pass++; console.log('  PASS ' + n + (d ? '  | ' + d : '')); }
  else { fail++; console.log('  FAIL ' + n + (d ? '  | ' + d : '')); }
};
const finite = (v) => v != null && Number.isFinite(Number(v));

(async () => {
  const c = { app_category: 'gaming', goal_type: 'CPA', target_cpm_micros: 25000000 };
  const ctx = { base: 25000000, format: 'interstitial', hour: 14 };

  console.log('=== A. 模型加载与出价/留痕两态 ===');
  const boot = neural.init();
  ok('生产模型可加载（provenance 白名单通过）', boot === true && neural.isHealthy() === true, 'model=' + neural.model);
  ok('NEURAL_ENGINE=1 时 enabled=true', neural.isEnabled() === true && neural.isTraceable() === true);
  // provenance 反向用例：不能只信"生产文件能加载"，必须证明 synthetic 会被白名单拒绝。
  const tmpBad = path.join(os.tmpdir(), 'applink_synthetic_' + process.pid + '.json');
  fs.writeFileSync(tmpBad, JSON.stringify({ spec: { provenance: 'synthetic' }, params: {} }));
  let rejected = false;
  try { neuralCvr.load(tmpBad); } catch (e) { rejected = true; }
  try { fs.unlinkSync(tmpBad); } catch (e) {}
  ok('synthetic provenance 被白名单拒绝', rejected);

  await calibration.drop('neural:ctr');
  await calibration.drop('neural:cvr');
  const p0 = neural.predict(c, ctx);
  ok('无可用校准器：只回传 raw，不参与出价',
    p0.pctr === null && p0.pcvr === null && p0.uncalibrated === true && p0.shadow_only === true
      && finite(p0.raw_ctr) && finite(p0.raw_cvr) && p0.reason === 'NO_CALIBRATION',
    JSON.stringify(p0));

  console.log('=== B. 校准拟合与安全上限 ===');
  const pairs = [];
  for (let i = 0; i < 2000; i++) {
    const s = 0.90 + Math.random() * 0.0999;
    pairs.push({ score: s, label: Math.random() < 0.05 + (s - 0.9) * 0.3 ? 1 : 0 });
  }
  for (const id of ['neural:ctr', 'neural:cvr']) {
    const r = await calibration.fit(id, pairs);
    ok('拟合并启用 ' + id, r.ok === true && calibration.has(id) === true,
      'type=' + r.type + ' auc=' + r.auc_before + '->' + r.auc_after + ' ece=' + r.ece_before + '->' + r.ece_after + ' levels=' + r.levels);
  }
  ok('apply 概率上限保护（不返回 1）', calibration.apply('neural:ctr', 0.999999) < 1 && calibration.apply('neural:ctr', 0.999999) > 0);
  const p1 = neural.predict(c, ctx);
  ok('有可用校准器后才允许覆盖 LR 出价',
    finite(p1.pctr) && finite(p1.pcvr) && p1.uncalibrated === false && p1.shadow_only === false
      && p1.pctr > 0 && p1.pctr < 1 && p1.pcvr > 0 && p1.pcvr < 1,
    JSON.stringify(p1));

  const sr = neural.scoreRow(c, ctx, { raw: true });
  ok('scoreRow 必须用真实 campaign 构造神经输入', !!sr && finite(sr.raw_ctr) && finite(sr.raw_cvr));
  ok('scoreRow 拒绝旧版特征向量数组误用', neural.scoreRow(['gaming', 'CPA'], ctx) === null);

  console.log('=== C. NULL raw 不落 0（传动轴数值闸门）===');
  ok('finiteOrNull(null/undefined/空串) 恒为 null',
    nnTrace.finiteOrNull(null) === null && nnTrace.finiteOrNull(undefined) === null && nnTrace.finiteOrNull('') === null);
  ok('finiteOrNull(0 / 字符串) 不误伤',
    nnTrace.finiteOrNull(0) === 0 && nnTrace.finiteOrNull('0.42') === 0.42 && nnTrace.finiteOrNull('x') === null);
  const nullPair = nnTrace.rawPair({ ctr: null, cvr: null });
  ok('rawPair 保留 NULL 且不制造 0 分', nullPair.ctr === null && nullPair.cvr === null && nnTrace.hasBoth(nullPair) === false);
  const zeroPair = nnTrace.rawPair({ ctr: 0, cvr: 0.5 });
  ok('0 分幽灵不算有效 raw', nnTrace.hasUsablePair(zeroPair) === false);
  ok('(0,1) 内 raw 才算有效样本', nnTrace.hasUsablePair(nnTrace.rawPair({ ctr: 0.42, cvr: 0.31 })) === true);

  let captured = null;
  fstore.attachPool({
    query: async (sql, params) => { if (/nn_ctr_raw/.test(sql)) captured = params; return [{}]; },
  });
  const vec = new Array(fstore.DIM).fill(0);
  await fstore.logVec('campaign', 1, 'unit_null', vec, { nn: { ctr: null, cvr: null } });
  ok('logVec 把 null raw 写成 SQL NULL', !!captured && captured[6] === null && captured[7] === null,
    captured ? JSON.stringify(captured.slice(6)) : 'no query');
  captured = null;
  await fstore.logVec('campaign', 1, 'unit_num', vec, { nn: { ctr: 0.123, cvr: 0.456 } });
  ok('logVec 原样保留有效 raw', !!captured && captured[6] === 0.123 && captured[7] === 0.456,
    captured ? JSON.stringify(captured.slice(6)) : 'no query');

  console.log('=== D. 禁用出价仍留痕（死锁根除）===');
  delete require.cache[require.resolve('./ml/neural_bridge')];
  process.env.NEURAL_ENGINE = '0';
  const shadow = require('./ml/neural_bridge');
  shadow.init();
  ok('isTraceable 与 isEnabled 解耦', shadow.isEnabled() === false && shadow.isTraceable() === true);
  const sp = shadow.predict(c, ctx);
  ok('NEURAL_ENGINE=0 仍产出 raw，但绝不回传 pctr/pcvr',
    finite(sp.raw_ctr) && finite(sp.raw_cvr) && sp.pctr === null && sp.pcvr === null
      && sp.shadow_only === true && sp.reason === 'ENGINE_DISABLED',
    JSON.stringify(sp));

  console.log('=== E. 校准器拒绝倒置与 100% 常量 ===');
  calibration._models.set('unit:bad', { type: 'platt', A: -0.408, B: 0 });
  ok('负斜率校准器 has()=false', calibration.has('unit:bad') === false);
  ok('apply 不倒置排序', Math.abs(calibration.apply('unit:bad', 0.8) - 0.8) < 1e-9);
  calibration._models.set('unit:const', { type: 'constant', value: 1 });
  ok('100% 常量校准器 has()=false', calibration.has('unit:const') === false);
  ok('apply 不返回 100% 概率', calibration.apply('unit:const', 0.99) < 1);
  ok('AUC 平局稀释不判为反转', calibration.aucReverse(0.7089, 0.52) === false);
  ok('AUC 真反转被识别', calibration.aucReverse(0.7089, 0.2902) === true);

  console.log('=== F. 禁用出价仍可重拟合（死锁另一半）===');
  const mlIndex = require('./ml');   // 此时 require cache 里的 neural_bridge 已是 NEURAL_ENGINE=0 实例
  const realNeuralPairs = fstore.neuralPairs;
  const realTrainingSet = fstore.trainingSet;
  fstore.neuralPairs = async () => ({ ctr: pairs, cvr: pairs, scanned: pairs.length, mature: pairs.length });
  fstore.trainingSet = async () => [];
  const refit = await mlIndex.refitCalibration();
  fstore.neuralPairs = realNeuralPairs;
  fstore.trainingSet = realTrainingSet;
  ok('NEURAL_ENGINE=0 时 refit 仍读取 neuralPairs 并拟合',
    refit.neural && refit.neural.pairs === pairs.length && refit.neural.fitted === 2,
    JSON.stringify(refit.neural));

  console.log('\n===== 神经校准与留痕 ' + pass + ' PASS / ' + fail + ' FAIL =====');
  process.exit(fail ? 1 : 0);
})().catch(e => { console.error('FATAL', e); process.exit(1); });
