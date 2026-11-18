'use strict';
/**
 * provenance.js —— 「这批样本是谁产生的」判定内核（训练仓库侧的唯一源，2026-11-15）
 * ============================================================================
 * 为什么训练侧要有一份：finetune 之前是 `if (args.real) spec.provenance = 'real-db-reallog'`，
 * 来源由命令行自述。现在反过来：逐行扫 CSV 的 provenance 列，数据说了算；`--real` 退化为断言。
 *
 * 为什么 bidder 仓库也有一份：openrtb-bidder 的运行时（eval_harness / model_gate）不能跨仓库
 * require（CI 单仓库模式会崩）。所以 ml/provenance_core.js 是本文件的【逐字快照】，
 * 由 openrtb-bidder/scripts/verify_feature_contract.js 的 C33 用 sha256 比对 ——
 * 与 ml/esmm_core.js ↔ ml-pipeline/core/ml.js 完全同一套做法（C27）。改这里必须重新 vendor。
 *
 * 取值口径：
 *   real-db-reallog   真实链路回流（/ssp/bid → imp → click → /api/track/conversion）
 *   rule-synthetic    规则直写（gen_reallog_rule.js），标签由人工公式生成
 *   synthetic         其它模拟 / 公开数据集拼接
 *   unknown           没打标 / 标记认不出来 → 一律不可信
 *
 * 【空标记】（2026-11-17 改）：原来是「按历史真实行解释」，这是唯一一处默认放行，
 * 而 bid_win_log.label_source 的 DDL 默认值恰好是空串 —— 任何新写入点只要忘了带这一列，
 * 产生的行就自动升级成真实回流，方向正好反了（失误即信任）。现在反过来：
 * 空 = 没打标 = unknown；真实写入点必须【显式】写 real-db-reallog（server.js 的 flushLog）。
 */
const fs = require('fs');
const crypto = require('crypto');
const readline = require('readline');

const REAL = 'real-db-reallog';
const RULE = 'rule-synthetic';
const SYNTHETIC = 'synthetic';
const UNKNOWN = 'unknown';
const TRUSTED = Object.freeze([REAL]);
const PROVENANCE_COLUMN = 'provenance';

const _norm = (v) => String(v == null ? '' : v).trim().toLowerCase();

/** 标记 → provenance。没打标或认不出来一律 unknown，绝不回落到 real-db-reallog。 */
function provenanceOf(marker) {
  const m = _norm(marker);
  if (!m) return UNKNOWN;                               // 没打标 ≠ 真实：默认拒绝（2026-11-17）
  if (m === 'rule-synth' || m === RULE) return RULE;
  if (m === SYNTHETIC || m === 'sim' || m === 'sim-verify') return SYNTHETIC;
  if (m === REAL) return REAL;
  return UNKNOWN;
}

function isTrusted(v) { return TRUSTED.indexOf(_norm(v)) >= 0; }

/**
 * 扫 CSV 的 provenance 列（流式，导出可达数十万行），并算内容指纹。
 * 没有该列 = 无法证明来源 → status='unverified'（不猜成真实，也不猜成合成），但仍数行、仍算指纹 ——
 * 否则「评估和权重吃的是不是同一批字节」就无从判定。
 * dataset_id 算法：逐行 sha256（含表头）取前 16 位；两侧必须完全一致，由 C33 快照哈希兜底。
 *
 * opts {from, to}：只把这一区间（0 基、左闭右开、数据行不含表头）再哈希成 holdout_id。
 * 为什么需要（2026-11-18）：dataset_id 是整份文件的指纹，而同一份 CSV 换个 offset 就是
 * 另一批样本、指纹却一模一样 —— 门禁拿它当“评的是同一批数据”的等价判断，等于看不见
 * “评估窗口变了”这件事。holdout_id 指的就是【真正参与评估的那几行】。
 * @returns {Promise<{file,status:'trusted'|'untrusted'|'unverified',total:number,
 *            trusted:number,untrusted:number,byProvenance:object,dominant:string,
 *            hasColumn:boolean,error:string,dataset_id:string,
 *            holdout_id:string,holdoutRows:number,window:{offset:number,limit:number}}>}
 */
async function scanCsv(file, opts) {
  // 不传 opts = 没有圈定窗口：holdout_id 留空（空白不等于“与任何值相等”，
  // 否则整份文件的默认扫描会给出一个看着可比的 id，把“没声明评哪几行”伪装成已声明。）
  const o = opts || null;
  const hasWindow = !!o;
  const from = hasWindow && Number.isFinite(Number(o.from)) ? Math.max(0, Number(o.from)) : 0;
  const to = hasWindow && Number.isFinite(Number(o.to)) ? Math.max(from, Number(o.to)) : Infinity;
  const res = {
    file, status: 'unverified', total: 0, trusted: 0, untrusted: 0,
    byProvenance: {}, dominant: '', hasColumn: false, error: '', dataset_id: '',
    holdout_id: '', holdoutRows: 0,
    window: hasWindow
      ? { offset: from, limit: Number.isFinite(to) ? to - from : 0 }
      : { offset: 0, limit: 0 },
  };
  if (!file || !fs.existsSync(file)) { res.error = 'NOT_FOUND'; return res; }

  const rl = readline.createInterface({ input: fs.createReadStream(file, 'utf8'), crlfDelay: Infinity });
  let header = null, pi = -1;
  const hash = crypto.createHash('sha256');
  const hoHash = crypto.createHash('sha256');
  try {
    for await (const ln of rl) {
      if (ln == null || !ln.trim()) continue;
      hash.update(ln); hash.update('\n');
      if (!header) {
        header = ln.split(',').map(s => s.trim());
        pi = header.indexOf(PROVENANCE_COLUMN);
        res.hasColumn = pi >= 0;
        continue;
      }
      res.total++;
      // 数据行下标（0 基，不含表头）：落在窗口内就计入 holdout 指纹
      const rowIdx = res.total - 1;
      if (hasWindow && rowIdx >= from && rowIdx < to) { hoHash.update(ln); hoHash.update('\n'); res.holdoutRows++; }
      if (pi < 0) continue;              // 没有该列：只数行，来源仍判 unverified
      const f = ln.split(',');
      const prov = provenanceOf(pi < f.length ? f[pi] : '');
      res.byProvenance[prov] = (res.byProvenance[prov] || 0) + 1;
      if (isTrusted(prov)) res.trusted++; else res.untrusted++;
    }
  } catch (e) {
    res.error = e.message;
  } finally {
    rl.close();
    if (!res.error && header) {
      res.dataset_id = 'ds_' + hash.digest('hex').slice(0, 16);
      // 没圈定窗口或窗口里一行都没有时留空：空白不是“与任何值相等”，门禁会据缺声明拒绝
      res.holdout_id = res.holdoutRows ? 'ho_' + hoHash.digest('hex').slice(0, 16) : '';
    }
  }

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

/** 一句话摘要（训练日志 / 导出 / 评估三处口径一致）。 */
function summarize(scan) {
  const s = scan || {};
  const parts = Object.keys(s.byProvenance || {}).sort().map(k => k + '=' + s.byProvenance[k]);
  return 'status=' + s.status + ' 行数=' + (s.total || 0) + (parts.length ? '（' + parts.join(', ') + '）' : '')
    + (s.dataset_id ? ' id=' + s.dataset_id : '');
}

/**
 * 规范化 data_scan（权重产物与评估产物共用一套字段名）。
 * 事故背景：权重侧写 rows、评估侧直接塞 scanCsv 结果写 total，门禁只能 `total ?? rows` 兜底 ——
 * 两个字段名并存，下一个人一定会只改一边。对外只认 rows / has_provenance_column。
 */
function toDataScan(scan) {
  const s = scan || {};
  return {
    file: s.file || '',
    dataset_id: s.dataset_id || '',
    status: s.status || 'unverified',
    has_provenance_column: !!s.hasColumn,
    rows: Number(s.total) || 0,
    trusted: Number(s.trusted) || 0,
    untrusted: Number(s.untrusted) || 0,
    by_provenance: s.byProvenance || {},
    dominant: s.dominant || '',
    error: s.error || '',
    // 整份文件指纹（dataset_id）与“真正评的那几行”的指纹（holdout_id）是两件事，都得落盘：
    // 前者答“是不是同一份文件”，后者答“评的是不是同一批行”。
    holdout_id: s.holdout_id || '',
    holdout_rows: Number(s.holdoutRows) || 0,
    window: s.window || { offset: 0, limit: 0 },
  };
}

module.exports = {
  REAL, RULE, SYNTHETIC, UNKNOWN, TRUSTED, PROVENANCE_COLUMN,
  provenanceOf, isTrusted, scanCsv, summarize, toDataScan,
};
