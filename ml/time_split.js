'use strict';
/**
 * ml/time_split.js —— 按曝光时刻滚动切分 + 归因窗成熟样本过滤
 * ============================================================================
 * 背景（2026-11-12 复核）：
 *   data/reallog_v6.csv 只有 hour / dow 两个派生时间列，没有 win_at。
 *   于是「留出集」只能写成 offset=54000 的行号切片 —— 不能按时间滚动切分，
 *   也不能排除「归因窗还没走完」的近期样本。转化是延迟到达的，近期样本天然全是负例，
 *   模型会系统性低估近期转化，这就是「越跑越差」的经典成因。
 *
 * export_reallog.js 现在追加 win_at（epoch 秒）与 label_mature（转化归因窗是否成熟）。
 * 本模块是仓库内的纯函数实现，训练侧 / 评测侧 / 护栏共用，不 require ml-pipeline
 * （CI 单仓库可跑，见 scripts/verify_feature_contract.js 的仓库边界纪律）。
 *
 * 两条硬纪律：
 *   · 没有 win_at 时【明确拒绝】按时间切分，不静默退化成行号切片（否则看起来按时间、
 *     实际还是行号，护栏会假绿）。调用方可以显式 allowRowFallback 并打印警告。
 *   · 同组样本不得跨切分边界：group_key 相同的行必须整组落在同一侧，
 *     否则同一设备的历史特征会泄漏到留出侧。
 */
const DAY_MS = 86400000;
const ATTRIB_WINDOW_DAYS = 7;   // 与 conv_log 的点击/转化归因窗口径一致
const DEFAULT_TRAIN_FRAC = 0.9;

function toEpochSec(v) {
  if (v == null || v === '') return null;
  const n = Number(v);
  if (Number.isFinite(n) && n > 0) return n;
  const t = Date.parse(String(v));
  return Number.isFinite(t) ? Math.floor(t / 1000) : null;
}

/**
 * 成熟判定：曝光距今必须同时超过【转化归因窗】与【LTV 主窗口】。
 * ltv_censored 只管 LTV 窗口；CTR/CVR 标签还需要转化归因窗走完。
 */
function isMature(row, nowMs, opts) {
  const o = opts || {};
  const at = toEpochSec(row && row.win_at);
  if (at == null) return null;                       // 无时间列 → 无法判定，不是「不成熟」
  const observedDays = (nowMs - at * 1000) / DAY_MS;
  if (observedDays < 0) return false;                // 未来时间戳 = 数据错误
  const attrDays = Number(o.attribWindowDays || ATTRIB_WINDOW_DAYS);
  const ltvDays = Number(o.ltvHorizonDays || 0);
  if (Number(row.ltv_censored) === 1) return false;
  if (Number(row.label_mature) === 0) return false;
  return observedDays >= Math.max(attrDays, ltvDays);
}

/**
 * 按 win_at 升序切分，返回 train / holdout 两个索引数组（指向原 rows）。
 * @param {Array<object>} rows 每行至少含 win_at；可选 group_key / ltv_censored / label_mature
 * @param {object} opts { trainFrac, matureOnly, nowMs, allowRowFallback, attribWindowDays, ltvHorizonDays }
 */
function splitByTime(rows, opts) {
  const o = opts || {};
  const list = Array.isArray(rows) ? rows : [];
  const parsed = list.map((r, i) => ({ i, at: toEpochSec(r && r.win_at) }));
  const withTime = parsed.filter(x => x.at != null);
  const missing = parsed.length - withTime.length;
  if (!withTime.length) {
    if (o.allowRowFallback) {
      const cut = Math.floor(list.length * Number(o.trainFrac || DEFAULT_TRAIN_FRAC));
      return {
        mode: 'row_fallback', train: list.map((_, i) => i).slice(0, cut),
        holdout: list.map((_, i) => i).slice(cut),
        report: { rows: list.length, missing_win_at: missing, warning: '没有 win_at 列，退回行号切片；不可用于按时间滚动评估' },
      };
    }
    return { mode: 'refused', train: [], holdout: [],
      report: { rows: list.length, missing_win_at: missing, error: 'NO_WIN_AT',
        detail: 'CSV 缺 win_at，拒绝假装按时间切分；请先用新版 export_reallog.js 重导' } };
  }

  let usable = withTime.slice();
  const maturity = { mature: 0, immature: 0, unknown: 0, excluded: 0 };
  if (o.matureOnly) {
    const before = usable.length;
    usable = usable.filter(x => {
      const m = isMature(list[x.i], Number(o.nowMs || Date.now()), o);
      if (m === null) { maturity.unknown++; return true; }   // 老 CSV 无成熟列：保留但计数，不静默当成熟
      if (m === false) { maturity.immature++; return false; }
      maturity.mature++; return true;
    });
    maturity.excluded = before - usable.length;
  }
  if (!usable.length) {
    return { mode: 'refused', train: [], holdout: [],
      report: { rows: list.length, missing_win_at: missing, error: 'NO_MATURE_SAMPLES',
        detail: '归因窗 / LTV 窗都成熟的样本为 0，无法切分；请放大 --days 或减小 --ltv-horizon',
        maturity } };
  }
  usable.sort((a, b) => a.at - b.at || a.i - b.i);

  // 组边界保护：同 group_key 的行整体落在早的一侧，边界按组回退。
  // 位置映射只建一次，别在回退循环里 findIndex（6 万行 × 组数会退化成 O(n²)）。
  const posById = new Map();
  usable.forEach((x, pos) => posById.set(x.i, pos));
  const groups = new Map();
  if (o.groupBy !== false) {
    for (const x of usable) {
      const k = String((list[x.i] && list[x.i].group_key) || '');
      if (!k) continue;
      if (!groups.has(k)) groups.set(k, []);
      groups.get(k).push(x.i);
    }
  }
  const spans = [];
  for (const [, ids] of groups) {
    const positions = ids.map(id => posById.get(id));
    spans.push([Math.min.apply(null, positions), Math.max.apply(null, positions)]);
  }
  const crossing = c => spans.some(s => s[0] < c && s[1] >= c);
  let cut = Math.floor(usable.length * Math.min(0.99, Math.max(0.01, Number(o.trainFrac || DEFAULT_TRAIN_FRAC))));
  let boundaryGroups = 0;
  while (cut > 0 && crossing(cut)) { cut--; boundaryGroups++; }
  const train = usable.slice(0, cut).map(x => x.i);
  const holdout = usable.slice(cut).map(x => x.i);
  const first = usable[0], last = usable[usable.length - 1];
  const cutRow = usable[cut] || last;
  return {
    mode: 'time', train, holdout,
    report: {
      rows: list.length, missing_win_at: missing, usable: usable.length,
      train: train.length, holdout: holdout.length,
      min_win_at: first.at, max_win_at: last.at, cut_win_at: cutRow.at,
      leakage_free: !!(first && last && cutRow && cutRow.at >= first.at && last.at >= cutRow.at),
      boundary_groups_pulled_back: boundaryGroups,
      maturity,
    },
  };
}

/** 把 CSV 文本按表头解析成对象数组（只解析，不做特征工程）。 */
function rowsOfCsv(text) {
  const lines = String(text || '').trim().split(/\r?\n/).filter(Boolean);
  if (!lines.length) return [];
  const header = lines[0].split(',').map(s => s.trim());
  return lines.slice(1).filter(l => l.trim()).map(l => {
    const c = l.split(',');
    const r = {};
    header.forEach((h, i) => { r[h] = c[i]; });
    return r;
  });
}

module.exports = {
  DAY_MS, ATTRIB_WINDOW_DAYS, DEFAULT_TRAIN_FRAC,
  toEpochSec, isMature, splitByTime, rowsOfCsv,
};
