// ml/multi_objective.js —— 多目标预估：pCTR / pCVR / pLTV + 出价决策
//
// v1 只有一个 per-campaign 的 pCVR 逻辑回归（bid_model.js），缺失：
//   ① pCTR：出价要的是"曝光→点击→转化"整条链路，缺 pCTR 就只能靠经验 CTR 常数
//   ② pLTV：同样一次转化，付费 6 元和 600 元不该出一样的价；没有价值模型就无法做 ROAS 出价
//   ③ 校准：见 calibration.js —— 未校准的概率直接乘出价会系统性偏差
//
// 结构沿用 ESMM（与 ml-pipeline 的离线塔一致，便于离线训练后直接灌权重）：
//   pCTR  = σ(w_ctr · x)
//   pCVR  = σ(w_cvr · x)          在全量曝光上训（label=conv），与 pCTR 相乘得 pCTCVR
//   pLTV  = max(0, w_val · x)     仅在转化样本上训（回归），单位 CNY
//   期望价值/曝光 = pCTR × pCVR × pLTV
// 冷启动：campaign 样本不足时，与全局模型（cid=0）按 α=N0/(N0+n) 融合。

const fs = require('./feature_store');
const calibration = require('./calibration');
const ltvPrior = require('./ltv_prior');   // 价值先验冷启动（默认关闭，见文件头三道闸）
const releaseGate = require('../release_gate'); // 放行闸门：apply 未经基线签收一律降级 shadow

const LR = { ctr: 0.05, cvr: 0.05, val: 0.01 };
const L2 = 1e-4;
const N0 = 50;                    // 冷启动融合先验强度
const DEFAULT_PCTR = 0.01, DEFAULT_PCVR = 0.05, DEFAULT_PLTV_CNY = 30;

let pool = null;
const towers = new Map();         // `${cid}:${obj}` -> {w, n}

function attachPool(p) { pool = p; }
async function initTables() {
  if (!pool) return;
  await pool.query(`CREATE TABLE IF NOT EXISTS ml_tower_weights (
    campaign_id INT NOT NULL, objective VARCHAR(8) NOT NULL, feature_version VARCHAR(16) DEFAULT '',
    w_json TEXT, n INT DEFAULT 0, updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
    PRIMARY KEY (campaign_id, objective))`).catch(() => {});
}
function key(cid, obj) { return `${Number(cid) || 0}:${obj}`; }
// 偏置项播种（2026-11-04 数据飞轮）：新塔权重全 0 → sigmoid(0)=0.5，一旦开始学习，
// pCTR 会从行业先验 1% 瞬间跳到 ~50% 再慢慢走回来（在线首小时出价被放大数十倍）。
// 把 bias 特征（x[0] 恒 1）播种到先验的 log-odds / 先验值，第一次学习前 predict 恒等于
// 行业先验（与 DEFAULT_* 分支数值一致），学习后平滑偏离——零行为突变。
function wOf(cid, obj) {
  let m = towers.get(key(cid, obj));
  if (!m) {
    const w = new Array(fs.DIM).fill(0);
    if (obj === 'ctr') w[0] = Math.log(DEFAULT_PCTR / (1 - DEFAULT_PCTR));        // log-odds(1%) ≈ -4.595
    else if (obj === 'cvr') w[0] = Math.log(DEFAULT_PCVR / (1 - DEFAULT_PCVR));   // log-odds(5%) ≈ -2.944
    else if (obj === 'val') w[0] = DEFAULT_PLTV_CNY;                              // 价值塔线性输出，单位 CNY
    m = { w, n: 0, dirty: false };
    towers.set(key(cid, obj), m);
  }
  return m;
}
function sigmoid(z) { return 1 / (1 + Math.exp(-Math.max(-30, Math.min(30, z)))); }
function dot(w, x) { let z = 0; for (let i = 0; i < w.length && i < x.length; i++) z += w[i] * x[i]; return z; }

// ───────── 预测 ─────────
// forward()：未校准的塔输出（含冷启动融合与行业先验兜底）。
// predict() 与 predictRaw() 必须共用它——否则两套口径会漂移，校准器拟合的分布与线上不一致。
function forward(cid, x) {
  const gc = wOf(0, 'ctr'), gv = wOf(0, 'cvr'), gl = wOf(0, 'val');
  const cc = wOf(cid, 'ctr'), cv = wOf(cid, 'cvr'), cl = wOf(cid, 'val');
  // 冷启动融合：样本越少越信任全局模型
  const aC = N0 / (N0 + cc.n), aV = N0 / (N0 + cv.n), aL = N0 / (N0 + cl.n);
  const zC = aC * dot(gc.w, x) + (1 - aC) * dot(cc.w, x);
  const zV = aV * dot(gv.w, x) + (1 - aV) * dot(cv.w, x);
  const zL = aL * dot(gl.w, x) + (1 - aL) * dot(cl.w, x);

  let pctr = sigmoid(zC), pcvr = sigmoid(zV);
  let pltv = Math.max(0, zL) * 1e6;                       // CNY → micros
  // 无训练信号时给行业先验，避免 0 出价
  if (!cc.n && !gc.n) pctr = DEFAULT_PCTR;
  if (!cv.n && !gv.n) pcvr = DEFAULT_PCVR;
  if (!cl.n && !gl.n) pltv = DEFAULT_PLTV_CNY * 1e6;
  return { pctr, pcvr, pltv, cold: (cc.n + cv.n) < N0, n: { ctr: cc.n, cvr: cv.n, val: cl.n } };
}
function predict(cid, x) {
  const f = forward(cid, x);
  // 校准：先取 campaign 级校准器，无则回退全局。
  // ⚠`apply()` 无校准器时原样返回入参（真值），不能用 `||` 判空——那样回退分支永远不会执行，
  //   全局校准器形同虚设（2026-11-06 实测：计划级缺失时线上直接用未校准概率）。
  // 全局回退也必须过 has()：否则库里残留的不可用/退化 ctr:0|cvr:0 会被 apply() 当常量直接用。
  const ctrId = calibration.has(`ctr:${cid}`) ? `ctr:${cid}` : (calibration.has('ctr:0') ? 'ctr:0' : null);
  const cvrId = calibration.has(`cvr:${cid}`) ? `cvr:${cid}` : (calibration.has('cvr:0') ? 'cvr:0' : null);
  const pctr = ctrId ? calibration.apply(ctrId, f.pctr) : f.pctr;
  const pcvr = cvrId ? calibration.apply(cvrId, f.pcvr) : f.pcvr;
  const pctcvr = pctr * pcvr;
  return {
    pctr: +pctr.toFixed(6), pcvr: +pcvr.toFixed(6), pctcvr: +pctcvr.toFixed(8),
    pltv_micros: Math.round(f.pltv),
    expected_value_micros: Math.round(pctcvr * f.pltv),
    cold: f.cold, n: f.n,
  };
}
// 未校准预估：校准器拟合、校准度评估的输入必须是它。
// 用 predict()（已校准）去拟合校准器 = 在已变换的输出上再拟合一阶，每轮 refit 都会叠一层；
// 一旦某轮退化成常数（如塔未训练时 sigmoid(0)=0.5 上的保序回归），排序信号就被永久抹平。
function predictRaw(cid, x) {
  const f = forward(cid, x);
  const pctcvr = f.pctr * f.pcvr;
  return {
    pctr: +f.pctr.toFixed(6), pcvr: +f.pcvr.toFixed(6), pctcvr: +pctcvr.toFixed(8),
    pltv_micros: Math.round(f.pltv),
    expected_value_micros: Math.round(pctcvr * f.pltv),
    cold: f.cold, n: f.n,
  };
}

// ───────── 价值塔冷启动先验（2026-11-08）─────────
// 价值塔只用「转化且有金额」的样本学习，冷启动时 forward() 恒回 ¥30 常数。
// ¥30 对全部品类/国家一视同仁，而实测同一份常数在 iOS/US 与 Android/IN 之间
// 差一到两个数量级 —— 这不是「还没学」，是「先验本身错了」。
//
// 这里接入 ml-pipeline 蒸馏的【标量先验】（不含任何权重）：
//   · shadow（默认，LTV_PRIOR=shadow）：只算、只标注，出价一个字节都不改；
//   · apply（仅 provenance=real-db-reallog 才允许）：价值塔零样本时用它替换常数。
// 样本闸：`n.val > 0` 直接返回 null —— 真实标签永远压过先验。
function applyLtvPrior(pred, ctx) {
  if (!pred) return null;
  // 放行闸门（需求 R2）：env 的 apply 只是意图；基线未签收 pltv 时降级为 shadow，
  // 后续 info.mode / 分支 / pltvShadow 自动按 shadow 走，出价一个字节都不改。
  const m0 = ltvPrior.mode();
  const m = (m0 === 'apply' && !releaseGate.allow('pltv')) ? 'shadow' : m0;
  if (m === 'off') return null;
  // 价值塔已有真实标签 → 先验必须让路
  if (Number(pred.n && pred.n.val) > 0) return null;
  const v = ltvPrior.coldStartValue(ctx || {});
  if (!v) return null;
  const pctcvr = Number(pred.pctcvr) || 0;
  const info = {
    source: 'game_distribution_prior', mode: m,
    provenance: v.provenance, dataset: v.dataset,
    segment: v.segment, basis: v.basis, bounded: v.bounded,
    unit: v.unit, unit_mismatch: v.unit_mismatch,
    cny: v.cny, usd: v.usd, fx: v.fx, k: v.k,
    shadow_micros: v.micros,
    shadow_expected_micros: Math.round(pctcvr * v.micros),
  };
  if (m === 'apply') {
    if (!v.appliable) {
      // 两道硬闸，任一不过都只能留痕：
      //   ① 来源闸：竞赛/公开集产物永远不许改出价；
      //   ② 单位闸：per-player 终身价值（usd_per_player）不得顶替 per-conversion 价值。
      //      本平台实测每次付费转化 ¥12.5 / 每次转化 ¥4.95，而游戏先验是 $20/player → ¥144，
      //      直接顶上去会让 ROAS 出价放大十几倍。
      info.applied = false;
      // 先报来源闸（更根本的信任层），来源可信后再报单位闸。
      if (!ltvPrior.APPLIABLE_PROVENANCE.has(String(v.provenance || ''))) {
        info.refused = 'PROVENANCE_NOT_APPLIABLE';
        info.reason = '只有 provenance=real-db-reallog（自有可信回传）的先验可 apply；本产物 ' + v.provenance + ' 仅 shadow';
      } else {
        info.refused = 'UNIT_NOT_VALUE_PER_CONVERSION';
        info.reason = '先验单位是 ' + v.unit + '（每玩家终身价值），而 pltv_micros 的语义是每次转化的期望金额；'
          + '量纲不同不得替换，仅 shadow 留痕';
      }
      pred.pltvShadow = info;
      return info;
    }
    info.applied = true;
    info.before_micros = Math.round(Number(pred.pltv_micros) || 0);
    pred.pltv_micros = v.micros;
    pred.expected_value_micros = Math.round(pctcvr * v.micros);
    info.after_micros = pred.pltv_micros;
    pred.pltvPrior = info;
    return info;
  }
  pred.pltvShadow = info;
  return info;
}

// ───────── 训练（在线 SGD，各塔独立学习率）─────────
function learn(cid, x, sample) {
  const { click, conv, valueMicros } = sample || {};
  // CTR 塔：全量曝光，label = 是否点击
  const c = wOf(cid, 'ctr');
  const pc = sigmoid(dot(c.w, x));
  const ec = (click ? 1 : 0) - pc;
  for (let i = 0; i < c.w.length; i++) c.w[i] += LR.ctr * ec * (x[i] || 0) - L2 * c.w[i];
  c.n++; c.dirty = true;
  // 全局塔同步学习（新 campaign 立刻有可用先验）
  // ⚠2026-11-06 修复：此前全局塔直接复用【campaign 塔】的残差 ec —— 一条"该计划预估 4%
  //   但真的被点了"的样本会给出 ec≈+0.96 的巨大正梯度，而未点击样本只有 -0.04，
  //   于是全局塔被单方向推着走，系统性漂到"永远预测点击"（实测 mean pCTR 0.938，真实 3.5%）。
  //   全局塔必须用【自己的】预测误差学。
  // 另外 cid===0 时 c 与 gc 是同一个对象，上面已经更新过一次，再走一遍等于双倍学习率。
  if (Number(cid) !== 0) {
    const gc = wOf(0, 'ctr');
    const ego = (click ? 1 : 0) - sigmoid(dot(gc.w, x));
    for (let i = 0; i < gc.w.length; i++) gc.w[i] += LR.ctr * ego * (x[i] || 0) - L2 * gc.w[i];
    gc.n++; gc.dirty = true;
  }

  // CVR 塔：全量曝光，label = 是否转化（ESMM 语义，pCTCVR = pCTR×pCVR）
  const v = wOf(cid, 'cvr');
  const pv = sigmoid(dot(v.w, x));
  const ev = (conv ? 1 : 0) - pv;
  for (let i = 0; i < v.w.length; i++) v.w[i] += LR.cvr * ev * (x[i] || 0) - L2 * v.w[i];
  v.n++; v.dirty = true;
  // 同 CTR 塔：全局 CVR 塔用自己的残差，且 cid===0 时不重复更新同一个对象。
  if (Number(cid) !== 0) {
    const gv = wOf(0, 'cvr');
    const egv = (conv ? 1 : 0) - sigmoid(dot(gv.w, x));
    for (let i = 0; i < gv.w.length; i++) gv.w[i] += LR.cvr * egv * (x[i] || 0) - L2 * gv.w[i];
    gv.n++; gv.dirty = true;
  }

  // 价值塔：仅【有金额】的转化样本，回归到 CNY（除以 1e6 量纲，避免梯度爆炸）。
  // 0 金额转化（rewarded_complete 等互动转化，conv_log.amount=0）只进 CTR/CVR 塔教"转化概率"，
  // 不进价值塔——否则 46% 的转化都带着 y=0 学价值，pLTV 会被系统性拖向 0，ROAS 出价随之塌缩。
  if (conv && Number(valueMicros) > 0) {
    const l = wOf(cid, 'val');
    const y = Number(valueMicros || 0) / 1e6;
    const el = y - dot(l.w, x);
    for (let i = 0; i < l.w.length; i++) l.w[i] += LR.val * el * (x[i] || 0) - L2 * l.w[i];
    l.n++; l.dirty = true;
    if (Number(cid) !== 0) {
      const gl = wOf(0, 'val');
      const egl = y - dot(gl.w, x);
      for (let i = 0; i < gl.w.length; i++) gl.w[i] += LR.val * egl * (x[i] || 0) - L2 * gl.w[i];
      gl.n++; gl.dirty = true;
    }
  }
}

// ───────── 出价：目标驱动 + 预算/节奏调节 + 边界 ─────────
/**
 * @param {object} o {pred, goal:{type:'CPA'|'ROAS'|'CPM', targetCpaMicros|targetRoas|targetCpmMicros},
 *                    floorMicros, maxBidMicros, bidAdjust}
 */
function bidFor(o) {
  const p = o.pred || {};
  const goal = o.goal || { type: 'CPM' };
  let bid = 0, basis = '';
  if (goal.type === 'ROAS') {
    // ROAS 出价 = 期望收入 / 目标 ROAS；expected_value_micros 是 per-impression，需 ×1000 折算 CPM micros 才能当 bid.price
    const roas = Number(goal.targetRoas) || 1;
    bid = ((p.expected_value_micros || 0) / roas) * 1000; basis = 'evalue/roas';
  } else if (goal.type === 'CPA') {
    // pctcvr 是 per-impression 概率、targetCpaMicros 是 per-conversion，乘积为 per-impression 出价 → ×1000 升 CPM micros
    bid = (p.pctcvr || 0) * Number(goal.targetCpaMicros || 0) * 1000; basis = 'pctcvr*cpa';
  } else {
    bid = Number(goal.targetCpmMicros || 0); basis = 'target_cpm';
  }
  const adj = Number(o.bidAdjust) || 1;
  bid = bid * adj;
  // 冷启动保护：模型没信号时不要因 0 概率直接不参竞，用目标 CPM 兜底
  if (p.cold && bid <= 0 && goal.targetCpmMicros) bid = Number(goal.targetCpmMicros) * 0.8;
  const floor = Number(o.floorMicros || 0);
  const max = Number(o.maxBidMicros || 0);
  // 底价语义（与 bid/shading.js 对齐）：allowBelowFloor 是"估值低于底价时仍继续参竞"的开关。
  // 旧实现写成 `bid = floor * (o.allowBelowFloor ? 0 : 1)` —— 开关一开反而把出价置 0，
  // 等于主动退出竞价，和名字与 shading 侧语义正好相反（谁先打开这个开关谁踩）。
  // 现在：默认抬到底价；显式允许时才保留算出来的低价。
  if (floor > 0 && bid < floor && !o.allowBelowFloor) bid = floor;
  if (max > 0) bid = Math.min(bid, max);
  return { bidMicros: Math.round(Math.max(0, bid)), basis, adjustedBy: adj };
}

// ───────── 持久化 ─────────
async function load() {
  if (!pool) return;
  try {
    const [rows] = await pool.query('SELECT campaign_id,objective,feature_version,w_json,n FROM ml_tower_weights');
    let n = 0, migrated = 0;
    for (const r of rows) {
      let w = null;
      try { w = JSON.parse(r.w_json); } catch (e) {}
      if (!Array.isArray(w)) continue;
      // 2026-11-08 接线：v4(BASE_DIM=29) 与 v5(BASE_DIM+AI_DIM=35) 前缀完全相同，
      // 切档时不再丢弃历史在线学习成果 —— 新段补 0（冷启动中性），回退时截断尾部。
      // 只认这两个已知形状：更早的 8 维旧模型/异常长度一律不迁，避免把无关权重错位灌进新塔。
      const knownShape = w.length === fs.BASE_DIM || w.length === fs.BASE_DIM + fs.AI_DIM;
      if (!knownShape) continue;
      if (w.length !== fs.DIM) {
        const next = new Array(fs.DIM).fill(0);
        for (let i = 0; i < Math.min(w.length, fs.DIM); i++) {
          const v = Number(w[i]);
          next[i] = Number.isFinite(v) ? v : 0;
        }
        w = next;
        migrated++;
      }
      towers.set(key(r.campaign_id, r.objective), { w, n: Number(r.n) || 0, dirty: false });
      n++;
    }
    if (n) console.log(`[multi_objective] 已加载 ${n} 个塔权重 (dim=${fs.DIM}${migrated ? ', 维度迁移 ' + migrated : ''})`);
  } catch (e) {}
}
async function flush() {
  if (!pool) return;
  for (const [k, m] of towers) {
    if (!m.dirty) continue;
    const [cid, obj] = k.split(':');
    await pool.query(`INSERT INTO ml_tower_weights (campaign_id,objective,feature_version,w_json,n) VALUES (?,?,?,?,?)
      ON DUPLICATE KEY UPDATE w_json=VALUES(w_json), n=VALUES(n), feature_version=VALUES(feature_version)`,
      [Number(cid), obj, fs.FEATURE_VERSION, JSON.stringify(m.w), m.n]).catch(() => {});
    m.dirty = false;
  }
}
function snapshot() {
  const out = {};
  for (const [k, m] of towers) if (m.n) out[k] = { n: m.n };
  return { towers: out, dim: fs.DIM, feature_version: fs.FEATURE_VERSION };
}

module.exports = {
  attachPool, initTables, load, flush, predict, predictRaw, learn, bidFor, snapshot, applyLtvPrior,
  DEFAULT_PCTR, DEFAULT_PCVR, DEFAULT_PLTV_CNY, N0, _towers: towers,
};
