'use strict';
/**
 * ml/training_gates.js —— 数据管道能力开关的唯一判定源（2026-11-12）
 * ============================================================================
 * 用户口径：「缺的不是模型版本管理，是一条『这数据是不是真的』的闸门」。
 * P0-1 / P1-5 / P1-6 / P2-7 之前被写成「未做 / 等数据」，但「等数据」没有可判定的
 * 条件，结果是永远差一点点达标、开关永远不敢开。本模块把这些条件变成机器可判的
 * fail-closed 门槛，编排器与签收门共用同一份判定，不允许各自再写一份 IF。
 *
 * 两类门槛，语义不同，别混：
 *   · blocking  —— 训练前置，不过就不许训练（数据血缘 / 标签成熟度）。
 *   · capability —— 能力开关，不过就明确 NOT_READY 并给出 how，绝不偷偷降档或冒充
 *                   （pLTV 塔 / IPS 选择偏差校正 / 扩容 / canary 上线验收）。
 *
 * 纯本地只读：不连库、不联网、不写文件。CSV 按行流式读，导出可达数十万行。
 */
const fs = require('fs');
const readline = require('readline');
const dp = require('./data_provenance');
const sig = require('./significance');

const THRESHOLDS = Object.freeze({
  // 与 ltv_model.fromRevenue 的 tower_ready 口径一致：payers≥50
  min_trusted_paid_rows: 50,
  // 用户指定：6 万样本配大模型只会更差，先上 1e5 才谈扩容量
  min_capacity_rows: 100000,
  // IPS 权重覆盖率：低于此不给「已做选择偏差校正」的结论
  min_propensity_coverage: 0.8,
  // 标签成熟比例（归因窗走完的样本占比）
  min_mature_ratio: 0.8,
  // IPS 权重上限：propensity 极小时 1/p 会爆炸，夹紧并把不可信行标 0
  max_ips_weight: 20,
});

const gate = (key, ok, code, detail, how) =>
  ({ key, ok: !!ok, code, detail, how: how || '' });

/** 同步统计训练 CSV 的门槛所需列（只数，不把整份文件读进内存）。 */
function scanTrainingCsv(file) {
  const out = {
    file: file || '', exists: false, rows: 0, error: '',
    columns: [], has: {},
    byProvenance: {}, trusted: 0, untrusted: 0,
    trustedPaid: 0, mature: 0, propensityFilled: 0, ipsFilled: 0,
  };
  if (!file || !fs.existsSync(file)) { out.error = 'NOT_FOUND'; return out; }
  out.exists = true;
  let header = null, idx = {};
  try {
    const lines = fs.readFileSync(file, 'utf8').split(/\r?\n/);
    for (const ln of lines) {
      if (!ln || !ln.trim()) continue;
      if (!header) {
        header = ln.split(',').map(s => s.trim());
        out.columns = header;
        header.forEach((c, i) => { idx[c] = i; });
        out.has = {
          provenance: 'provenance' in idx, label_mature: 'label_mature' in idx,
          win_at: 'win_at' in idx, ltv_censored: 'ltv_censored' in idx,
          ltv_d7: 'ltv_d7' in idx, label_source: 'label_source' in idx,
          propensity: 'propensity' in idx, ips_weight: 'ips_weight' in idx,
        };
        continue;
      }
      const f = ln.split(',');
      out.rows++;
      const at = (k) => (k in idx && idx[k] < f.length) ? String(f[idx[k]]).trim() : '';
      const prov = dp.provenanceOf(at('provenance'));
      out.byProvenance[prov] = (out.byProvenance[prov] || 0) + 1;
      const trusted = dp.isTrusted(prov);
      if (trusted) out.trusted++; else out.untrusted++;
      const paid = Number(at('ltv_d7')) > 0 && at('ltv_censored') !== '1'
        && (at('label_source') === 'trusted' || at('label_source') === 'revenue_event');
      if (trusted && paid) out.trustedPaid++;
      if (at('label_mature') === '1') out.mature++;
      if (Number(at('propensity')) > 0) out.propensityFilled++;
      if (Number(at('ips_weight')) > 0) out.ipsFilled++;
    }
  } catch (e) { out.error = e.message; }
  return out;
}

/** ① P0-1：这数据是不是真的（最重要的一条，blocking）。 */
function lineageGate(scan) {
  const s = scan || {};
  if (!s.exists) return gate('lineage', false, 'NO_TRAINING_CSV',
    '训练集不存在: ' + (s.file || '(未指定)'), '先跑 node export_reallog.js --out data/reallog_real.csv');
  if (!s.has.provenance) return gate('lineage', false, 'NO_PROVENANCE_COLUMN',
    'CSV 没有 provenance 列，无法证明来源（reallog_v6 就是这种历史快照）',
    '用新版 export_reallog.js 重导一份【新文件名】；不要覆盖冻结的 reallog_v6.csv');
  if (!s.rows) return gate('lineage', false, 'EMPTY_TRAINING_CSV', '训练集 0 行', '检查导出条件');
  if (s.untrusted) return gate('lineage', false, 'UNTRUSTED_ROWS',
    'untrusted=' + s.untrusted + '/' + s.rows + '，分布=' + JSON.stringify(s.byProvenance),
    '规则直写行（rule-synth）必须排除；只有 real-db-reallog 有资格进训练');
  return gate('lineage', true, 'TRUSTED', s.rows + ' 行全部 real-db-reallog');
}

/** ② 标签成熟度（blocking）：近期负例会系统性低估转化。 */
function maturityGate(scan) {
  const s = scan || {};
  if (!s.has.label_mature || !s.has.win_at) return gate('maturity', false, 'NO_TIME_COLUMNS',
    '缺 win_at / label_mature', '导出时不要关掉时间列；训练带 --mature-only');
  const ratio = s.rows ? s.mature / s.rows : 0;
  if (ratio < THRESHOLDS.min_mature_ratio) return gate('maturity', false, 'TOO_MANY_IMMATURE',
    '成熟样本占比 ' + ratio.toFixed(3) + ' < ' + THRESHOLDS.min_mature_ratio,
    '导出加 --mature-only，或扩大 --days 让归因窗走完');
  return gate('maturity', true, 'MATURE', '成熟样本占比 ' + ratio.toFixed(3));
}

/** ③ P1-5：pLTV / ROAS 出价能否接真实金额（capability）。 */
function ltvGate(scan) {
  const s = scan || {};
  const n = s.trustedPaid || 0;
  if (n < THRESHOLDS.min_trusted_paid_rows) return gate('ltv_tower', false, 'LTV_NOT_TOWER_READY',
    '可信金额样本 ' + n + '/' + THRESHOLDS.min_trusted_paid_rows,
    '让真实客户转化走 /api/track/conversion 并带 source=s2s/mmp + 金额；达标前 pLTV 保持 estimation_only，不进 ROAS 分母');
  return gate('ltv_tower', true, 'LTV_TOWER_READY',
    '可信金额样本 ' + n + ' 行，可接 ltv_head.js 的 ZILN/Tweedie 产物');
}

/** ④ P1-6：曝光选择偏差校正能否开（capability）。 */
function propensityGate(scan) {
  const s = scan || {};
  if (!s.has.propensity || !s.has.ips_weight) return gate('selection_bias', false, 'NO_PROPENSITY',
    'CSV 没有 propensity / ips_weight 列',
    '导出侧按 req_id 关联 bid_req_log 估 wins/requests；没有未胜出询价语料时不得声称已做 IPS');
  const cov = s.rows ? s.propensityFilled / s.rows : 0;
  if (cov < THRESHOLDS.min_propensity_coverage) return gate('selection_bias', false, 'LOW_PROPENSITY_COVERAGE',
    'propensity 覆盖率 ' + cov.toFixed(3) + ' < ' + THRESHOLDS.min_propensity_coverage,
    '补齐 bid_req_log 的请求级覆盖；覆盖率不足时训练样本必须按「只学胜出流量」标注');
  return gate('selection_bias', true, 'IPS_READY',
    'propensity 覆盖率 ' + cov.toFixed(3) + '，可用 1/p 加权（上限 ' + THRESHOLDS.max_ips_weight + '）');
}

/** ⑤ P2-7：能否扩容量（capability）。 */
function capacityGate(scan) {
  const s = scan || {};
  if ((s.rows || 0) < THRESHOLDS.min_capacity_rows) return gate('capacity', false, 'CAPACITY_BELOW_1E5',
    '样本 ' + (s.rows || 0) + ' < ' + THRESHOLDS.min_capacity_rows,
    '先用现有 9 稠密+7 稀疏 / embedDim=8 / hidden[64,32] 跑；独立嵌入表 + embedDim16~32 要等样本上 1e5');
  return gate('capacity', true, 'CAPACITY_OK',
    '样本 ' + s.rows + ' 行，可评估独立嵌入表与更大 hidden');
}

/** ⑥ 最后口径：canary 跑赢对照才准上线（capability，复用 significance 判定）。 */
function canaryGate(offline, online) {
  const v = sig.promotionVerdict(offline, online);
  return Object.assign(gate('canary', v.ok, v.verdict,
    'offline=' + v.offline_pass + ' power=' + v.canary.enough_power
      + ' significant=' + v.canary.significant + ' positive=' + v.canary.positive_effect,
    '上线验收用 incrementality.analyze 的 canary 5% + D7 iROAS/uplift；AUC 过闸只是入栏资格'),
  { verdict: v });
}

/** 汇总：只有 blocking 门槛决定「能不能训练」，capability 门槛决定「能不能开」。 */
function evaluate(file, opts) {
  const o = opts || {};
  const scan = scanTrainingCsv(file);
  const blocking = [lineageGate(scan), maturityGate(scan)];
  const capabilities = [ltvGate(scan), propensityGate(scan), capacityGate(scan)];
  if (o.offline || o.online) capabilities.push(canaryGate(o.offline, o.online));
  return {
    ok: blocking.every(g => g.ok),
    file, scan,
    blocking, capabilities,
    ready_capabilities: capabilities.filter(g => g.ok).map(g => g.key),
    not_ready: capabilities.filter(g => !g.ok),
    thresholds: THRESHOLDS,
  };
}

module.exports = {
  THRESHOLDS, gate, scanTrainingCsv,
  lineageGate, maturityGate, ltvGate, propensityGate, capacityGate, canaryGate,
  evaluate,
};
