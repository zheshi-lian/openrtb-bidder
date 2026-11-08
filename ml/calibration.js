// ml/calibration.js —— 概率校准（Platt / Isotonic）+ 校准度监控（ECE / reliability）
//
// 为什么必须做：出价直接乘 pCVR。未校准的模型输出"相对序"可用但"绝对值"不可信——
// 预测 0.2 实际 0.05 时，出价会系统性高出 4 倍，表现为"ROI 达标但 CPA 爆表"。
// 排序模型（AUC 高）≠ 概率模型（校准好），这是广告 ML 最常见的上线事故。
//
// 两种校准器：
//   · Platt scaling：P = 1/(1+exp(A·s+B))，参数少、小样本也稳，适合 CTR/CVR 在线更新
//   · Isotonic regression：非参数、保序、能拟合任意形状，但需样本多且易过拟合尾部
// 选择：n<2000 用 Platt；n≥2000 用 Isotonic，并以 ECE 更优者胜出。

let pool = null;
function attachPool(p) { pool = p; }
async function initTables() {
  if (!pool) return;
  await pool.query(`CREATE TABLE IF NOT EXISTS ml_calibration (
    model_id VARCHAR(64) PRIMARY KEY, type VARCHAR(16), params TEXT,
    ece_before DECIMAL(6,4) DEFAULT 0, ece_after DECIMAL(6,4) DEFAULT 0, n INT DEFAULT 0,
    updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP)`).catch(() => {});
}
function safeJson(s) { try { return JSON.parse(s); } catch (e) { return null; } }

// ───────── Platt scaling（逻辑回归，梯度下降）─────────
// 学习率/迭代次数需足以让截距走到真实值：Platt 常有 B≈-3 量级（把高估概率压回真实水平），
// lr 太小（如 0.01×400 步）根本走不到，校准等于没做——这是"校准上线但 ECE 没降"的典型原因。
function fitPlatt(pairs, { lr = 0.5, iters = 1500, l2 = 1e-5 } = {}) {
  let A = 1, B = 0;
  const n = pairs.length || 1;
  for (let it = 0; it < iters; it++) {
    let gA = 0, gB = 0;
    for (const p of pairs) {
      const s = p.score, y = p.label;
      const z = A * s + B;
      const pr = 1 / (1 + Math.exp(-Math.max(-30, Math.min(30, z))));
      const err = pr - y;
      gA += err * s; gB += err;
    }
    A -= lr * (gA / n + l2 * A);
    B -= lr * (gB / n);
  }
  return { type: 'platt', A: +A.toFixed(6), B: +B.toFixed(6) };
}
function platt(model, s) {
  const z = model.A * s + model.B;
  return 1 / (1 + Math.exp(-Math.max(-30, Math.min(30, z))));
}

// ───────── Logit 空间温度缩放（Platt on logits）─────────
// 为什么需要它：ESMM 微调后常"过置信"，p 全部挤在 0.99999 附近。
//   概率空间做仿射（fitPlatt）时 A*s+B 对 s≈1 的样本几乎无差别 → 校准后仍是一坨常数，
//   保序回归（isotonic）虽能把 ECE 压到 0.004，却会把最高分桶压成常数 1.0，顶端排序分辨率全丢
//   ——而在线要拿 pCTR 排序，顶端恰好是最值钱的那部分流量。
//   先在 logit(p) 上做仿射再 sigmoid：logit 会把 0.99999 与 0.9999 的微小差距放大，
//   既保序（严格单调）又能把概率铺开，ECE 与排序两头都要。
function fitLogitPlatt(pairs, { lr = 0.05, iters = 800, l2 = 1e-6 } = {}) {
  let A = 1, B = 0;
  const n = pairs.length || 1;
  const lg = pairs.map(p => {
    const s = Math.max(1e-6, Math.min(1 - 1e-6, Number(p.score) || 0));
    return Math.log(s / (1 - s));
  });
  for (let it = 0; it < iters; it++) {
    let gA = 0, gB = 0;
    for (let i = 0; i < pairs.length; i++) {
      const z = A * lg[i] + B;
      const pr = 1 / (1 + Math.exp(-Math.max(-30, Math.min(30, z))));
      const err = pr - (pairs[i].label ? 1 : 0);
      gA += err * lg[i]; gB += err;
    }
    A -= lr * (gA / n + l2 * A);
    B -= lr * (gB / n);
  }
  return { type: 'logit_platt', A: +A.toFixed(6), B: +B.toFixed(6) };
}
function logitPlatt(model, s) {
  const x = Math.max(1e-6, Math.min(1 - 1e-6, Number(s) || 0));
  const z = model.A * Math.log(x / (1 - x)) + model.B;
  return 1 / (1 + Math.exp(-Math.max(-30, Math.min(30, z))));
}

// ───────── Isotonic regression（PAVA 保序回归）─────────
function fitIsotonic(pairs, opts = {}) {
  const pts = pairs.slice().sort((a, b) => a.score - b.score);
  const blocks = []; // {w, sum, value}
  for (const p of pts) {
    let cur = { w: 1, sum: p.label, value: p.label, lo: p.score, hi: p.score };
    blocks.push(cur);
    // 违反单调性就与前一区块合并（pool adjacent violators）
    while (blocks.length > 1 && blocks[blocks.length - 2].value > blocks[blocks.length - 1].value + 1e-12) {
      const a = blocks[blocks.length - 2], b = blocks.pop();
      a.w += b.w; a.sum += b.sum; a.value = a.sum / a.w; a.hi = b.hi;
    }
  }
  // 尾块收缩（2026-11-06）：未平滑的保序回归在最高分块上直接吐 1.0 ——
  // 实测 cvr:0 把 raw≥0.02 全映成 100% CVR（该块只有几个样本、恰好全是转化），
  // pCVR=1 乘进 CPA/ROAS 出价就是灾难。给每个 block 加一组“全局基率”伪样本，
  // 样本越少的 block 收缩越强，样本多时几乎无影响。
  const n = pairs.length || 1;
  const base = pairs.reduce((s, p) => s + (p.label ? 1 : 0), 0) / n;
  // 先验强度 200：相当于给每个 block 额外加 200 条“按基率标注”的伪曝光。
  // 取 200 而不是 20 的原因：实测 cvr:0 的顶部 block 只有 9 条样本全转化，
  // k=20 时输出 30% CVR（基率 3.5% 的 9 倍，乘进 CPA 出价就是灾）；k=200 时约 7.6%，
  // 样本量上来后伪样本份额自动稀释，不影响锋利度。
  const k = Number(opts.prior) > 0 ? Number(opts.prior) : 200;
  const alpha = Math.max(1e-6, base * k), beta = Math.max(1e-6, (1 - base) * k);
  const vals = blocks.map(b => (b.sum + alpha) / (b.w + alpha + beta));
  // 平滑后各 block 权重不同，可能局部违反单调：再做一次“累积取大”扫描
  for (let i = 1; i < vals.length; i++) if (vals[i] < vals[i - 1]) vals[i] = vals[i - 1];
  const clamp = (v) => Math.max(1e-6, Math.min(1 - 1e-6, v));
  return { type: 'isotonic', knots: blocks.map((b, i) => ({ hi: b.hi, v: +clamp(vals[i]).toFixed(8) })) };
}
function isotonic(model, s) {
  const ks = model.knots;
  if (!ks || !ks.length) return s;
  if (s <= ks[0].hi) return ks[0].v;
  for (let i = 0; i < ks.length; i++) if (s <= ks[i].hi) return ks[i].v;
  return ks[ks.length - 1].v;
}

// ───────── 评估：ECE（期望校准误差）与 reliability 表 ──────────
function ece(pairs, bins = 10) {
  if (!pairs.length) return 0;
  const b = Array.from({ length: bins }, () => ({ n: 0, s: 0, y: 0 }));
  for (const p of pairs) {
    let i = Math.floor(Math.max(0, Math.min(0.999, p.score)) * bins);
    b[i].n++; b[i].s += p.score; b[i].y += p.label;
  }
  let e = 0;
  const table = [];
  for (let i = 0; i < bins; i++) {
    if (!b[i].n) { table.push({ bin: i, n: 0 }); continue; }
    const avgP = b[i].s / b[i].n, avgY = b[i].y / b[i].n;
    e += (b[i].n / pairs.length) * Math.abs(avgP - avgY);
    table.push({ bin: i, n: b[i].n, avg_predicted: +avgP.toFixed(4), avg_actual: +avgY.toFixed(4) });
  }
  return { ece: +e.toFixed(4), table };
}
function logLoss(pairs) {
  if (!pairs.length) return 0;
  let s = 0;
  for (const p of pairs) {
    const pr = Math.max(1e-6, Math.min(1 - 1e-6, p.score));
    s += p.label ? -Math.log(pr) : -Math.log(1 - pr);
  }
  return +(s / pairs.length).toFixed(4);
}

// ───────── 数值保护 ──────────
// 概率不得触到 0/1：pCVR=1 会直接把 CPA/ROAS 出价顶满；logLoss 也会变成 inf。
const PROB_EPS = 1e-6;
function clampProb(p) {
  const n = Number(p);
  if (!Number.isFinite(n)) return PROB_EPS;
  return Math.max(PROB_EPS, Math.min(1 - PROB_EPS, n));
}
// AUC 只用于「真反转」熔断，不用于选型或 0.05 损失阈值：
// isotonic 把一致对变成平局时 AUC 会自然向 0.5 靠，那不是倒序，拒绝它会误杀唯一可用的保序曲线。
function aucReverse(before, after) {
  if (before == null || after == null) return false;
  return before > 0.55 && after < 0.45 && (before - after) > 0.15;
}

// ───────── 注册表：model_id -> calibrator ──────────
const models = new Map();

// 排序保持度（AUC）。任何合法的概率校准都是【单调不减】变换，因此排序不变、AUC 不变。
// 校准后 AUC 掉了 = 拟合把排序翻了过来，这条曲线绝对不能用。
// 实测（2026-11-06）：ctr:0 原始 AUC 0.7089，套上拟合出的 platt(A=-0.408) 后变成 0.2902
// ——0.29 ≈ 1-0.71，等于把整个 CTR 排序精确倒置。ECE 却从 0.9035 "改善"到 0.0008，
// 因为把所有分数压到基率附近能让 ECE 归零。所以 ECE 单独不能作为接受判据，必须同时看 AUC。
// 并列分数取【平均秩】——单调变换（尤其 isotonic）会把不同分数映到同值，
// 不平局处理的话 AUC 会因人为的插入顺序偏移而被误判为"排序变差"，
// 从而把唯一可用的保序校准器又拒掉。平均秩保证：只要变换单调不减，AUC 就精确不变。
function auc(pairs) {
  const n = pairs.length;
  const pos = pairs.filter(p => p.label === 1).length, neg = n - pos;
  if (!pos || !neg) return null;
  const s = pairs.slice().sort((a, b) => a.score - b.score);
  const ranks = new Array(n);
  let i = 0;
  while (i < n) {
    let j = i;
    while (j + 1 < n && s[j + 1].score === s[i].score) j++;
    const avg = (i + 1 + j + 1) / 2;
    for (let k = i; k <= j; k++) ranks[k] = avg;
    i = j + 1;
  }
  let sumPos = 0;
  for (let k = 0; k < n; k++) if (s[k].label === 1) sumPos += ranks[k];
  return (sumPos - pos * (pos + 1) / 2) / (pos * neg);
}
// 单调性自检：非单调曲线绝不可应用，否则会把线上排序倒置。
function monotone(m) {
  if (!m) return false;
  if (m.type === 'constant') return true;      // 常量是弱单调：只修正水位，不带来排序信号
  if (m.type === 'isotonic') {
    const v = (m.knots || []).map(k => k.v);
    if (v.length < 1) return false;
    for (let i = 1; i < v.length; i++) if (v[i] < v[i - 1] - 1e-12) return false;
    return true;
  }
  // platt / logit_platt：A≤0 表示"分数越高概率越低"，对概率校准而言只能是拟合事故。
  return Number(m.A) > 1e-3;
}
// "可用" = 单调【且】保留分辨力，且不是一条只修水位的常量线。
// 区分两种情况很关键：
//   · 非单调 → 连 apply() 都不能用（会把排序倒置）；
//   · 单调但已被压成水平线（模型本身无信号）→ 可以 apply（至少把概率水位调到基率，
//     避免未校准的 0.94 直接乘进出价），但 has() 必须返 false ——
//     让调用方优先回退到有信号的模型（如神经塔回退到 29 维 LR 塔）。
function usable(m) {
  if (!monotone(m)) return false;
  if (m.type === 'constant' || m.degenerate === true) return false;
  if (m.type === 'isotonic') {
    const v = (m.knots || []).map(k => k.v);
    return v.length >= 2 && (v[v.length - 1] - v[0]) > 1e-9;
  }
  return true;
}
function predictWith(m, s) {
  if (m.type === 'constant') return Number(m.value) || 0;
  if (m.type === 'isotonic') return isotonic(m, s);
  if (m.type === 'logit_platt') return logitPlatt(m, s);
  return platt(m, s);
}
// 是否存在【可用】校准器：调用方必须用它判空，而不是用 apply() 的返回值 ——
// apply 在缺失时原样返回入参，`apply(a,s) || apply(b,s)` 的回退分支永远走不到。
function has(modelId) { return usable(models.get(modelId)); }
function apply(modelId, score) {
  const m = models.get(modelId);
  if (!monotone(m)) return clampProb(score);   // 非单调：宁可不校准，也不倒置
  return clampProb(predictWith(m, score));     // 常量/Platt 饱和也不许吐 0 或 1
}
async function fit(modelId, pairs) {
  if (!pairs || pairs.length < 50) return { ok: false, reason: 'INSUFFICIENT_SAMPLES', n: (pairs || []).length };
  const before = ece(pairs).ece;
  const aucBefore = auc(pairs);
  // 退化保护（2026-11-06）：模型输出几乎全并列时（塔权重未训练 → sigmoid(0) 恒 0.5），
  // isotonic 只能在并列值上按插入顺序做 PAVA，拟出一条"阶梯假曲线"（实测 cvr:0 把
  // raw≤0.505 全压成 1.78%、>0.505 全抬成 100%）。并列分数上保序回归本无解，
  // 因此要求足够多的分数档位才允许 isotonic。
  const distinct = new Set(pairs.map(p => +Number(p.score).toFixed(6))).size;
  // 候选：Platt / Logit-Platt / Isotonic。只在 A>0 的前提下收 Platt 系 ——
  // A≤0 的解在数学上就是把模型反着用，属于拟合事故（饱和概率上 platt 的 MLE 会收敛到 A<0，
  // 见下方注释），不能因为"ECE 好看"就采纳。
  const cands = [];
  const p1 = fitPlatt(pairs); if (Number(p1.A) > 1e-3) cands.push(p1);
  const p2 = fitLogitPlatt(pairs); if (Number(p2.A) > 1e-3) cands.push(p2);
  if (pairs.length >= 200 && distinct >= 20) cands.push(fitIsotonic(pairs));
  // 接受判据（2026-11-08 收敛）：
  //   ① 单调不减：Platt 系 A>0、isotonic 构造上保序（见 monotone/usable）；
  //   ② 保留分辨力：至少两档，且不能出现近乎 0→1 的假阶梯；
  //      档位数不再卡 4/50 —— 弱信号 + 基率先验平滑本来就会把 isotonic 收成少量台阶，
  //      只要不是常量、不是 100% CVR，就仍是合法且比恒等更安全的单调映射。
  //   ③ AUC 只做「真反转」熔断：0.7089→0.52 是平局稀释，0.7089→0.2902 才是把排序倒过来。
  //      旧实现用 aucBefore-0.05 当拒绝线，会把唯一可用的 isotonic 误杀成恒等曲线。
  const scored = [];
  for (const c of cands) {
    const out = pairs.map(p => ({ score: clampProb(predictWith(c, p.score)), label: p.label }));
    const a = auc(out);
    if (aucReverse(aucBefore, a)) continue;
    const scores = out.map(o => o.score);
    let lo = Infinity, hi = -Infinity;
    for (const v of scores) { if (v < lo) lo = v; if (v > hi) hi = v; }
    const levels = new Set(scores).size;
    const spread = hi - lo;
    if (levels < 2 || spread > 0.95) continue;
    // 恒等/近水平 Platt 不能冒充校准：它既不修水位也不改排序，却会被 has() 判为可用，
    // 让「已校准」这个结论失真（旧版候选全拒时甚至直接装 A=1,B=0）。
    if ((c.type === 'platt' || c.type === 'logit_platt')
      && (spread < 1e-4 || (Math.abs(c.A - 1) < 1e-3 && Math.abs(c.B) < 1e-3))) continue;
    scored.push({ c, e: ece(out).ece, a, levels, spread });
  }
  // 选型顺序（2026-11-06）：能上 isotonic 就上 isotonic。
  // 理由：它是非参数单调映射 —— 不需要假设形状、不会在支持域外外推（两端直接截断）、
  // 排序完全保持。实测反例：在 cvr 这种分数集中在 [0, 0.02] 的分布上，Logit-Platt
  // 在样本内 ECE 更低，却把 0.9 外推成 0.70（真实基率 3.5%），AUC 也从 0.804 掍到 0.716。
  const isoSel = scored.find(s => s.c.type === 'isotonic');
  const best = isoSel || scored.reduce((b, s) => (!b || s.e < b.e ? s : b), null);
  const rejectedAll = !best;
  let chosen = best ? { ...best.c } : null;
  // 输入本身就没有分辨力（分数几乎全并列），或所有候选都被拒绝时，
  // 【不能】装一条 Platt/Logit-Platt/恒等曲线：它是在单一分数上拟合的仿射函数，
  // 一旦线上出现支持域外的分数（实测：在 0.5 上拟合的曲线被拿 0.9 去套）就会外推到
  // 完全错误的水平（0.9 → 0.32）。直接装一条常量 = 真实基率，既修正水位又不外推；
  // 标 degenerate → has() 返回 false，调用方回退到有信号的模型，而不是把恒等当校准用。
  if (distinct < 8 || !chosen) {
    const base = pairs.reduce((s, p) => s + (p.label ? 1 : 0), 0) / pairs.length;
    chosen = { type: 'constant', value: +base.toFixed(6), degenerate: true, rejected_all: rejectedAll };
  }
  const after = best ? best.e : before;
  const fitUsable = usable(chosen);
  models.set(modelId, chosen);
  if (pool) {
    await pool.query(`INSERT INTO ml_calibration (model_id,type,params,ece_before,ece_after,n) VALUES (?,?,?,?,?,?)
      ON DUPLICATE KEY UPDATE type=VALUES(type), params=VALUES(params), ece_before=VALUES(ece_before), ece_after=VALUES(ece_after), n=VALUES(n)`,
      [modelId, chosen.type, JSON.stringify(chosen), before, after, pairs.length]).catch(() => {});
  }
  return {
    ok: fitUsable, modelId, type: chosen.type, ece_before: before, ece_after: after,
    auc_before: aucBefore == null ? null : +aucBefore.toFixed(4),
    auc_after: best && best.a != null ? +best.a.toFixed(4) : null,
    levels: best ? best.levels : 0, spread: best ? best.spread : 0, distinct_in: distinct,
    rejected_all: rejectedAll, n: pairs.length, log_loss: logLoss(pairs),
  };
}
// 丢弃一条校准器（内存 + 库）：样本不足、或拟合退化的计划级校准器不应继续挂着。
// 调用方随后会自动回退到全局校准器（见 has() 语义）。
async function drop(modelId) {
  models.delete(modelId);
  if (pool) await pool.query('DELETE FROM ml_calibration WHERE model_id=?', [modelId]).catch(() => {});
}
async function load() {
  if (!pool) return;
  try {
    const [rows] = await pool.query('SELECT model_id,type,params,n FROM ml_calibration');
    const bad = [], badIds = [];
    rows.forEach(r => {
      const p = safeJson(r.params);
      if (!p) return;
      // 旧版负斜率 / 退化曲线不只是"忽略"，还应从 DB 清掉：
      // 否则每次启动都重新加载，且任何绕过 has() 的 apply() 仍可能拿到它。
      if (!usable(p)) {
        badIds.push(r.model_id);
        bad.push(r.model_id + '(' + p.type + ' A=' + p.A + ')');
        return;
      }
      models.set(r.model_id, p);
    });
    for (const id of badIds) await drop(id);
    if (rows.length) console.log(`[calibration] 已加载 ${rows.length - bad.length} 个可用校准器，清理 ${bad.length} 个不可用曲线`);
    if (bad.length) console.warn('[calibration] 已删除非单调/退化校准器: ' + bad.join(', '));
  } catch (e) {}
}
function snapshot() {
  const out = {};
  for (const [k, v] of models) {
    out[k] = {
      type: v.type, usable: usable(v),
      ...(v.type === 'isotonic' ? { knots: (v.knots || []).length } : { A: v.A, B: v.B }),
    };
  }
  return out;
}

module.exports = {
  attachPool, initTables, fitPlatt, platt, fitLogitPlatt, logitPlatt, fitIsotonic, isotonic,
  ece, logLoss, auc, aucReverse, usable, has, apply, fit, drop, load, snapshot, _models: models,
};
