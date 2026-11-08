'use strict';
/**
 * model_baseline.js —— 生产基线 SSOT（2026-11-08 二次复核修正版）
 * ---------------------------------------------------------------------------
 * ⚠ 第一版在这里犯了一个真错误：把「LR 的 29 维 v4 向量」和「神经 ESMM 的
 *   9 稠密+7 稀疏」塞进同一个 BASELINE，checks() 还同时断言两者"一致"，
 *   于是 9 项全绿 —— 但它们是【两个不同的打分器】，不是同一个模型的两个版本。
 *   那次"绿"是假绿：用一个模型的文件名 + 另一个模型的维度拼出了一条"基线"。
 *
 * 在线真实结构（bid_kernel.js:495-504）：
 *   mx  = ml.fs.compute(ctx)          → 29 维 v4 向量
 *   pred= ml.mo.predict(c.id, mx)      → LR 塔（per-campaign + 在线 SGD）
 *   np  = neuralBridge.predict(...)    → 神经 ESMM（models/production.esmm.json）
 *   np 可用才覆盖 pred；"可用"要求 neural:ctr / neural:cvr 两条校准曲线都存在。
 * 当前 calibration 只有 ctr:0 / cvr:0，neural:* 未拟合（5/200）→ 不覆盖 →
 * **线上真正在出价的是 LR 通道**，神经权重虽然 enabled/healthy=true 但只留痕。
 *
 * 所以「基线」不是"一个模型"，而是【一套可验证的通道与融合口径】。
 * 用户问「v4/v5/v3/v6 的优势是否都收拢到基线了」——答案在 capabilities 里，
 * 每一项都如实标注状态，绝不允许把"留痕"写成"生效"。
 */
const fs = require('fs');
const path = require('path');
const ROOT = __dirname;

const NEURAL_MODEL = 'models/production.esmm.json';

const BASELINE = Object.freeze({
  id: 'applink-prod-1',
  supersedes: 'applink-prod-0',
  // 基线被推翻时不许把旧版本从代码里抹掉：留 verdict='rejected' + 原因 + 日期，
  // 否则下次没人知道为什么改，很容易把同一个错误再犯一遍（见 docs/release-gates-requirements §4）。
  history: Object.freeze([
    { id: 'applink-prod-0', verdict: 'rejected', at: '2026-11-08',
      reason: '把 LR 的 v4 29 维与神经 ESMM 的 9 稠密+7 稀疏塞进同一个 BASELINE 并断言两者一致（假绿），且把不存在的 models/v6.esmm.json 当成在线模型' },
    { id: 'applink-prod-1', verdict: 'active', at: '2026-11-08',
      reason: '一套融合口径 + 两个打分通道；capabilities 逐项声明收拢状态；production_ready=false 且列出 blockers；新增运行时签收闸门' },
  ]),
  // 兼容旧调用方（readiness / dashboard）：指神经通道权重；不再宣称它是"唯一在线模型"
  online_model: NEURAL_MODEL,
  fusion: 'LR 打底；仅当 neural:ctr 与 neural:cvr 校准器都可用时，神经 ESMM 才覆盖 pCTR/pCVR。当前不覆盖。',
  channels: Object.freeze({
    lr: Object.freeze({
      role: '在线出价主通道',
      feature_schema: 'v4', dim: 29,
      // 2026-11-08：v5 的 6 个 AI 特征已完成代码接线，默认仍 v4。
      // 开关只改变决策向量形状，不代表能力投产（须 v5 AUC 达标并签收）。
      feature_schema_switch: 'ML_FEATURE_V5_ONLINE=1 → v5 / 35 维；默认 0 → v4 / 29 维',
      weight_migration: 'multi_objective.load() 对 v4↔v5 做前缀保留 + 新段零填充，切档不丢在线学习权重',
      estimator: 'ml/multi_objective.js（per-campaign LR + 在线 SGD）',
      calibration: ['ctr:0', 'cvr:0'],
      bidding: true,
    }),
    neural_v2: Object.freeze({
      role: '冷启动先验 / 影子留痕',
      model: NEURAL_MODEL,
      spec: { nDense: 9, nSparse: 7 },
      calibration: ['neural:ctr', 'neural:cvr'],
      bidding: false,
      reason: '两条神经校准曲线都未拟合（样本 5/200），predict() 返回 shadow_only，不参与出价',
      runtime_probe: 'GET /api/ml/snapshot → neural.bidding（运行时真值，以此为准）',
    }),
  }),
  dataset: 'reallog',
  provenance: 'real-db-reallog',
  train_spec: 'reallog_v3',
  train_shape: { nDense: 19, nSparse: 9 },
  eval_artifact: 'models/production.eval.json',
  // ── 优势收拢清单：这是「是否都收拢到基线」的唯一答案 ──────────────────
  capabilities: Object.freeze([
    { key: 'v4_lr_29', state: 'active',
      detail: 'LR 通道在用（默认档位）；29 维决策向量随胜出行落 feat_ml，是回流学习的特征源；切档开关见 channels.lr.feature_schema_switch' },
    { key: 'neural_v2_weight', state: 'shadow_only',
      detail: 'production.esmm.json 已加载且 healthy，但 neural:* 校准曲线缺失 → 只产 raw 留痕，不覆盖出价' },
    { key: 'v5_ai_35', state: 'shadow_only',
      detail: '代码接线已完成（ACTIVE_FEATURES / mlCtx.aiSignals / 权重零填充迁移 / 注册版本跟随）；默认 ML_FEATURE_V5_ONLINE=0 仍只双写留痕，切在线须 v5 AUC 达标并签收' },
    { key: 'v5_online_wiring', state: 'wired_gated',
      detail: '四处非规模断点已补齐且由 CORE 护栏断言盯住；开关默认关、v5 AUC 未达标，属数据/评估依赖，不是代码缺口' },
    { key: 'v3_train_19dense', state: 'not_wired',
      detail: '训练 spec 为 9 稀疏+19 稠密，与生产权重 v2 形状（7+9）不同；只有 ml-pipeline/models/reallog_v3_smoke.json（1 epoch，未评估、未上线）' },
    { key: 'ai_signals_buildRow', state: 'computed_but_ignored',
      detail: 'neural_bridge.buildRow 计算了 12 个 ai_* 字段，但 neural_cvr.translateRow 严格按权重的 spec.fields / spec.denseCols 取值 → 全部被丢弃' },
    { key: 'v6_eval', state: 'evaluation_only',
      detail: 'production.eval.json 的 AUC 0.7629/0.6174 是 v2 权重在 data/reallog_v6.csv 上的离线评测；models/v6.esmm.json 文件不存在，v6 从来不是一个模型' },
    { key: 'cat_affinity', state: 'shadow',
      detail: '默认关闭；11 个品类对里仅 1 对达到 200 曝光门槛，排序保持中性 1.0' },
    { key: 'ecpm_prime', state: 'shadow',
      detail: 'ECPM_PRIME_RANK=0，影子双跑样本 0/5000，未切正赛' },
    { key: 'pltv', state: 'estimation_only',
      detail: '规则版代理，allowed_use 不含 billing/guarantee/make_good' },
    { key: 'event_contract_bridge', state: 'active',
      detail: '两本事件字典 conversion 标记一致；conv_log↔attrib_event 双向镜像（INSERT IGNORE 不双计）；product_key 从胜出行继承；roas 事件写 user_revenue_event 且 export_reallog 按 imp_id 防双计并入 LTV 标签；SDK 行为事件刻意不镜像（无 imp_id / 无服务端裁决）' },
    { key: 'ecpm_shadow_shared_counter', state: 'active',
      detail: '影子双跑计数改 Redis HINCRBY 按天累计（shadowf:{day}，8 天 TTL），跨 worker / 重启不再归零；Redis 未就绪时快照标 scope=memory_only' },
    { key: 'candidate_pipeline', state: 'wired_gated',
      detail: 'scripts/promote_candidate.js 已可把真实训练产物按 R4 门禁入栏 models/candidates/；不伪造权重/eval、不改 production、不签收；当前仍无合格候选，等待真实 reallog 训练与评测' },
  ]),
  // ── 投产判定：安全可运行 ≠ 能力已就绪 ─────────────────────────────────
  production_ready: false,
  blockers: Object.freeze([
    'neural:* 校准器未拟合（5/200）→ 神经权重优势未生效，线上实际是 LR',
    'v5 交互特征已完成在线接线，但 ML_FEATURE_V5_ONLINE 默认关、v5 AUC 未达标且未签收；神经侧 ai_signals_buildRow 仍 computed_but_ignored',
    'eCPM′ 正赛未开（影子计数已改 Redis 共享累计，样本仍 0/5000）',
    '聚焦簇可信转化 0/50，LTV 标签未闭合',
    '品类亲和度仅 1/10 对达标，排序保持中性',
  ]),
  aliases: Object.freeze({
    v3: 'ml-pipeline 训练 spec（REALLOG_V3=1）的开关名；对应权重未上线',
    v4: 'LR 通道的 29 维决策向量（当前在线出价主力）',
    v5: '同一特征注册表的 35 维扩展；ML_FEATURE_V5_ONLINE=1 即成为在线决策向量（默认 0，仅双写留痕）',
    v6: 'production.eval.json 里评测产物的文件名字段 / data/reallog_v6.csv 批次号；不是可加载的权重文件',
    'v6/v7': 'export_reallog 导出批次编号，与模型版本无关',
  }),
  note: '这些编号都不是「可以切换的版本」。要动通道或换权重必须改本文件、同步 capabilities/blocker，并重跑 scripts/verify_model_baseline.js。',
});

let _checks = null, _checksAt = 0;
const CHECK_TTL_MS = 60 * 1000;

function readJson(rel) {
  try { return JSON.parse(fs.readFileSync(path.resolve(ROOT, rel), 'utf8')); }
  catch (e) { return null; }
}
function readText(rel) {
  try { return fs.readFileSync(path.resolve(ROOT, rel), 'utf8'); }
  catch (e) { return ''; }
}

/** 基线一致性校验：纯只读，CORE 护栏与 /api/ml/snapshot 共用。 */
function checks(force) {
  if (!force && _checks && Date.now() - _checksAt < CHECK_TTL_MS) return _checks;
  const out = [];
  const add = (key, ok, detail) => out.push({ key, ok: !!ok, detail: String(detail) });
  const neural = BASELINE.channels.neural_v2;
  const lr = BASELINE.channels.lr;

  // ① 神经通道：文件与形状（v2，不是 v3）
  add('neural_model_exists', fs.existsSync(path.resolve(ROOT, neural.model)), neural.model);
  const w = readJson(neural.model);
  const spec = (w && w.spec) || {};
  add('neural_spec_nDense', Number(spec.nDense) === neural.spec.nDense,
    `spec.nDense=${spec.nDense} / 期望 ${neural.spec.nDense}（v2）`);
  add('neural_spec_nSparse', Number(spec.nSparse) === neural.spec.nSparse,
    `spec.nSparse=${spec.nSparse} / 期望 ${neural.spec.nSparse}（v2）`);
  add('neural_provenance', spec.provenance === BASELINE.provenance,
    `spec.provenance=${spec.provenance} / 期望 ${BASELINE.provenance}`);
  add('production_weight_has_no_ai_cols',
    Array.isArray(spec.denseCols) && !spec.denseCols.some(c => String(c).startsWith('ai_')),
    `denseCols=${(spec.denseCols || []).join(',')}`);

  // ② LR 通道：29 维 v4（与神经通道分开校验，不再混成一个模型）
  let fv = null, dim = null;
  try { const fsm = require('./ml/feature_store'); fv = fsm.FEATURE_VERSION; dim = fsm.DIM; }
  catch (e) { /* 模块不可用时不误判为基线错误 */ }
  if (fv != null) {
    add('lr_feature_schema', fv === lr.feature_schema,
      `feature_store.FEATURE_VERSION=${fv} / 期望 ${lr.feature_schema}`);
    add('lr_feature_dim', Number(dim) === lr.dim,
      `feature_store.DIM=${dim} / 期望 ${lr.dim}`);
  }

  // ③ 评测产物与启动档位
  const ev = readJson(BASELINE.eval_artifact);
  add('eval_points_to_same_file', !!ev && ev.model === neural.model,
    `eval.model=${ev && ev.model} / 期望 ${neural.model}`);
  add('eval_gates_pass', !!ev && ev.pass === true, `eval.pass=${ev && ev.pass}`);
  const envProfiles = readText('deploy/env_profiles.js');
  const models = envProfiles.match(/NEURAL_MODEL\s*:\s*['"]([^'"]+)['"]/g) || [];
  add('env_profiles_neural_model', models.length > 0 && models.every(s => s.includes(neural.model)),
    `${models.length} 处 NEURAL_MODEL 全部指向 ${neural.model}`);
  add('v3_smoke_not_online', !/NEURAL_MODEL[^\n]*reallog_v3_smoke/.test(envProfiles),
    'smoke 权重不得被启动档位直接加载');

  // ④ 「优势没收拢」必须被如实声明，而不是靠文档嘴说
  // 2026-11-08：不再在 /api/ml/snapshot 运行时读仓库外 `../ml-pipeline/preprocess.js` ——
  // 单独部署 bidder 时该文件不存在，断言会恒红却看不出原因。19 稠密的声明已收进仓库内契约。
  const fc = readText('ml/feature_contract.js');
  add('v3_train_spec_differs_from_production',
    /DENSE_V3 = DENSE_V2\.concat\(AI_DENSE\)/.test(fc)
      && Number(spec.nDense) !== BASELINE.train_shape.nDense,
    `训练 spec 19 稠密 vs 生产权重 ${spec.nDense} 稠密`);
  add('v6_is_not_a_model_file', !fs.existsSync(path.resolve(ROOT, 'models/v6.esmm.json')),
    'v6 只是评测产物字段名，不是权重文件');
  add('one_bidding_channel',
    Object.values(BASELINE.channels).filter(c => c.bidding).length === 1,
    `bidding=${Object.keys(BASELINE.channels).filter(k => BASELINE.channels[k].bidding).join(',')}`);
  const states = BASELINE.capabilities.map(c => c.state);
  add('unwired_capabilities_declared',
    states.includes('not_wired') && states.includes('computed_but_ignored') && states.includes('shadow_only'),
    `states=${[...new Set(states)].join(',')}`);
  add('production_ready_has_blockers',
    BASELINE.production_ready === false && BASELINE.blockers.length > 0,
    `blockers=${BASELINE.blockers.length}`);
  // 机制①：基线被推翻后不许把旧版本抹掉；历史链必须闭合，否则下次没人知道为什么改。
  const hist = Array.isArray(BASELINE.history) ? BASELINE.history : [];
  add('history_chain_intact',
    hist.length >= 2
    && hist.some(h => h.verdict === 'rejected')
    && hist[hist.length - 1].verdict === 'active'
    && hist[hist.length - 1].id === BASELINE.id
    && BASELINE.supersedes === hist[hist.length - 2].id
    && new Set(hist.map(h => h.id)).size === hist.length,
    `history=${hist.map(h => h.id + ':' + h.verdict).join(',')}`);
  // 机制③：清空 blockers 是 production_ready 转 true 的必要条件，不许跳过。
  add('production_ready_requires_empty_blockers',
    BASELINE.production_ready === false || BASELINE.blockers.length === 0,
    `production_ready=${BASELINE.production_ready} blockers=${BASELINE.blockers.length}`);

  // ⑤ 非规模接线（2026-11-08）：只看源码静态断言，不读 env、不连服务。
  // 「接线完成」必须能被护栏复验，否则下次重构很容易把传动轴又拆掉而无人发现。
  const fsrc = readText('ml/feature_store.js');
  const moSrc = readText('ml/multi_objective.js');
  const rgSrc = readText('ml/registry.js');
  add('v5_switch_and_active_features',
    /ML_FEATURE_V5_ONLINE/.test(fsrc)
      && /ACTIVE_FEATURES = V5_ONLINE \? FEATURES\.concat\(AI_FEATURES\) : FEATURES/.test(fsrc)
      && /V5_ONLINE, ACTIVE_FEATURES, BASE_DIM/.test(fsrc),
    'feature_store 档位开关 / 激活特征集 / 导出');
  add('v5_computeV5_no_double_append',
    /if \(V5_ONLINE\) return compute\(ctx\)/.test(fsrc),
    '35 维档位下 computeV5 不得再拼 6 维（否则训练/在线维度漂移）');
  add('ai_signals_in_online_mlctx',
    /const mlCtx = \{[\s\S]{0,1800}?aiSignals:/.test(readText('bid_kernel.js')),
    '竞价决策上下文必须带 aiSignals，否则采了仍没喂');
  add('v5_weight_migration_present',
    /fs\.BASE_DIM \+ fs\.AI_DIM/.test(moSrc) && /new Array\(fs\.DIM\)\.fill\(0\)/.test(moSrc),
    'multi_objective.load 前缀保留 + 新段零填充迁移');
  add('registry_version_follows_feature_store',
    /version: fs\.FEATURE_VERSION/.test(rgSrc),
    '模型注册版本跟随特征档位，切档不留旧 v4 登记');
  const clSrc = readText('conv_log_schema.js');
  const auSrc = readText('routes_auction.js');
  add('event_and_product_key_bridge',
    /mirrorToAttrib/.test(clSrc) && /INSERT IGNORE INTO attrib_event/.test(clSrc)
      && /EXTRA_COLUMNS = \[[^\]]*'product_key'/.test(clSrc)
      && /product_key: \(win && win\.product_key\)/.test(auSrc)
      && /mirrorRevenue/.test(readText('growth_attrib.js'))
      && /user_revenue_event/.test(readText('export_reallog.js')),
    '反向镜像 / product_key / roas→pLTV 收入标签 / reallog 并入');
  add('shadow_counter_shared',
    /shadowStat/.test(readText('cache.js')) && /shadowStatQuery/.test(readText('ml_readiness.js')),
    '影子双跑计数跨 worker 汇总');
  add('wiring_declared_in_capabilities',
    BASELINE.capabilities.some(c => c.key === 'v5_online_wiring' && c.state === 'wired_gated')
      && !BASELINE.blockers.some(x => /未进入任何在线模型输入/.test(x)),
    '接线完成必须同步改声明，不许留过时 blocker');

  _checks = { ok: out.every(c => c.ok), baseline: BASELINE, checks: out };
  _checksAt = Date.now();
  return _checks;
}

module.exports = { BASELINE, checks };
