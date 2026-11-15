'use strict';
/**
 * ml/data_provenance.js —— 「这批训练样本是谁产生的」的唯一真源（SSOT）
 * ============================================================================
 * 2026-11-12 复盘（本模块存在的唯一理由）：
 *   gen_reallog_rule.js 按人工世界规律直写 bid_win_log / conv_log，写的是
 *   billable=1, is_test=0 —— 与真实计费胜出完全同形；而 export_reallog.js 的筛选条件
 *   恰好是 billable=1 AND is_test=0，provenance 又硬编码成 'real-db-reallog'。
 *   于是规则合成数据一路过闸进训练与评估：data/reallog_v6.csv 的 CTR 0.4505 是
 *   生成器 sigmoid 截距（-0.35 + 各项权重）的产物，不是测出来的点击率；它的
 *   AUC 0.7629 也已贴在生成器的贝叶斯上限 0.7641 上 —— 再「优化」只是在拟合
 *   我们自己写的那条公式。
 *
 * 判据分三层，缺一层这个洞就重新打开：
 *   ① 写 → gen_reallog_rule.js 在 bid_win_log.label_source 落 'rule-synth'
 *   ② 导 → export_reallog.js 按行透传，写进 CSV 的 provenance 列（绝不写死）
 *   ③ 门 → eval_harness.js 用留出集的 provenance 判定；model_gate.js 复核评估产物
 *
 * 取值口径：
 *   real-db-reallog   真实链路回流（/ssp/bid → /ssp/imp → /ssp/click → /api/track/conversion）
 *   rule-synthetic    规则直写（gen_reallog_rule.js），标签由人工公式生成
 *   synthetic         其它模拟 / 公开数据集拼接
 *   unknown           标记认不出来 → 一律按不可信处理
 * 只有 TRUSTED 里的值有资格进训练、通过评估门槛与运行期准入。
 *
 * 历史数据：本模块上线前写入的行 label_source 为空。空标记按真实回流解释
 * （否则所有历史真实样本会被一并判死），这是唯一一处「默认放行」——新写入路径
 * 必须显式给标记（生成器 INSERT 已带该列），所以空标记只可能来自历史行。
 */
const fs = require('fs');
const readline = require('readline');

const REAL = 'real-db-reallog';
const RULE = 'rule-synthetic';
const SYNTHETIC = 'synthetic';
const UNKNOWN = 'unknown';
// 只有真实回流有资格进生产。neural_runtime 另允许 real-public（跨域先验），
// 但那是「能不能算」，不是「能不能用」——准入只管这里。
const TRUSTED = Object.freeze([REAL]);

// bid_win_log 上的标记列（不放 is_test：导出侧本来就用 is_test=0 过滤，标记进去等于把样本删掉）
const MARKER_COLUMN = 'label_source';
const RULE_MARKER = 'rule-synth';      // 落库值，短
// 导出 CSV 里的列名（readRealLog / eval_harness 都按列名取值，不按列序）
const PROVENANCE_COLUMN = 'provenance';

const _norm = (v) => String(v == null ? '' : v).trim().toLowerCase();

/**
 * 库内标记 → CSV provenance。
 * 认不出来的标记返回 'unknown'（不可信），绝不回落到 real-db-reallog。
 */
function provenanceOf(marker) {
  const m = _norm(marker);
  if (!m) return REAL;                                  // 历史行（无标记）
  if (m === RULE_MARKER || m === RULE) return RULE;
  if (m === SYNTHETIC || m === 'sim' || m === 'sim-verify') return SYNTHETIC;
  if (m === REAL) return REAL;
  return UNKNOWN;
}

function isTrusted(v) { return TRUSTED.indexOf(_norm(v)) >= 0; }

/**
 * 幂等补列：只在缺列时 ALTER，不动任何已有数据（与 conv_log_schema.ensure 同一套路）。
 * 失败不抛：导出/生成器需要各自决定「没标记时是继续还是停」。
 * @returns {Promise<{ready:boolean, added:string[], error?:string}>}
 */
async function ensure(pool) {
  try {
    const [rows] = await pool.query('SHOW COLUMNS FROM bid_win_log');
    const have = new Set((rows || []).map(r => String(r.Field)));
    if (have.has(MARKER_COLUMN)) return { ready: true, added: [] };
    await pool.query('ALTER TABLE bid_win_log ADD COLUMN ' + MARKER_COLUMN
      + " VARCHAR(24) NOT NULL DEFAULT ''");
    return { ready: true, added: [MARKER_COLUMN] };
  } catch (e) {
    return { ready: false, added: [], error: e.message };
  }
}

/**
 * 扫 CSV 的 provenance 列，判定「这份留出集能不能用来声称模型变强」。
 * 逐行流式读：导出可达 50 万行，整文件进内存不合适。
 * @returns {Promise<{file, status:'trusted'|'untrusted'|'unverified', total:number,
 *            trusted:number, untrusted:number, byProvenance:object, dominant:string,
 *            hasColumn:boolean, error:string}>}
 */
async function scanCsv(file) {
  const res = {
    file, status: 'unverified', total: 0, trusted: 0, untrusted: 0,
    byProvenance: {}, dominant: '', hasColumn: false, error: '',
  };
  if (!file || !fs.existsSync(file)) { res.error = 'NOT_FOUND'; return res; }

  const rl = readline.createInterface({ input: fs.createReadStream(file, 'utf8'), crlfDelay: Infinity });
  let header = null, pi = -1;
  try {
    for await (const ln of rl) {
      if (ln == null || !ln.trim()) continue;
      if (!header) {
        header = ln.split(',').map(s => s.trim());
        pi = header.indexOf(PROVENANCE_COLUMN);
        res.hasColumn = pi >= 0;
        if (pi < 0) break;                 // 没有该列 = 无法证明来源，直接 unverified
        continue;
      }
      const f = ln.split(',');
      const prov = provenanceOf(pi < f.length ? f[pi] : '');
      res.total++;
      res.byProvenance[prov] = (res.byProvenance[prov] || 0) + 1;
      if (isTrusted(prov)) res.trusted++; else res.untrusted++;
    }
  } catch (e) {
    res.error = e.message;
  } finally { rl.close(); }

  if (!res.hasColumn || !res.total) { res.status = 'unverified'; return res; }
  if (res.untrusted) {
    res.status = 'untrusted';
    let best = 0;
    for (const k of Object.keys(res.byProvenance)) {
      if (isTrusted(k)) continue;
      if (res.byProvenance[k] > best) { best = res.byProvenance[k]; res.dominant = k; }
    }
  } else {
    res.status = 'trusted';
    res.dominant = REAL;
  }
  return res;
}

/** 一句话摘要，给日志用（评估/导出两侧口径一致）。 */
function summarize(scan) {
  const s = scan || {};
  const parts = Object.keys(s.byProvenance || {}).sort()
    .map(k => k + '=' + s.byProvenance[k]);
  return 'status=' + s.status + ' 行数=' + (s.total || 0) + (parts.length ? '（' + parts.join(', ') + '）' : '');
}

module.exports = {
  REAL, RULE, SYNTHETIC, UNKNOWN, TRUSTED,
  MARKER_COLUMN, RULE_MARKER, PROVENANCE_COLUMN,
  provenanceOf, isTrusted, ensure, scanCsv, summarize,
};
