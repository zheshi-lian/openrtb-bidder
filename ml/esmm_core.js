'use strict';
// core/ml.js —— 零依赖神经网络核心（ESMM: CTR + CVR 多任务）
// 设计目标：① 任何 Node 环境可直接跑（无 torch/onnx 依赖）；
//          ② 模型序列化为 JSON，直接被 marketing-agent 现有 ctr_cvr.json 契约加载；
//          ③ 支持 "公开集预训练 → 真实日志微调" 的 warm-start。
//
// 数据约定（与 ctr_cvr.js 的 train(rows, fields, labelKey) 思路一致，但升维到稠密+稀疏+序列）：
//   x = { dense:number[], sparse:number[], seq?:number[] }
//   y = { click?:0|1, conv?:0|1 }      // 任务开关由 spec.tasks 决定
//
// ESMM 关键：pCTCVR = pCTR * pCVR，CVR 塔通过 pCTCVR 在全量曝光上训练，规避样本选择偏差。

// ---------- 基础工具 ----------
function zeros1(n) { return new Array(n).fill(0); }
function zeros2(r, c) { const m = new Array(r); for (let i = 0; i < r; i++) m[i] = new Array(c).fill(0); return m; }
function sigmoid(z) { return 1 / (1 + Math.exp(-z)); }
function relu(z) { return z > 0 ? z : 0; }
function hashId(s, buckets) {
  // 字符串/数字 -> [1, buckets] 的整数 id（0 保留给 padding/unknown）
  s = String(s == null ? '' : s);
  if (s === '' || s === '-' || s === '0') return 0;
  let h = 2166136261 >>> 0;
  for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619) >>> 0; }
  return (h % buckets) + 1;
}
function concatArr(arrays) {
  let n = 0; for (const a of arrays) n += a.length;
  const out = new Array(n); let k = 0;
  for (const a of arrays) for (let i = 0; i < a.length; i++) out[k++] = a[i];
  return out;
}

// ---------- 参数注册表（便于统一 zeroGrad / step / 序列化） ----------
class ParamBag {
  constructor() { this.list = []; this.byName = new Map(); }
  register(name, arr) { // arr: number[] | number[][]
    const p = { name, data: arr, grad: null };
    this.list.push(p); this.byName.set(name, p);
    return p;
  }
  zeroGrad() { for (const p of this.list) p.grad = null; }
  // 梯度累加（首次访问初始化为 0）
  addGrad(name, delta) {
    const p = this.byName.get(name);
    if (!p.grad) p.grad = Array.isArray(p.data[0]) ? zeros2(p.data.length, p.data[0].length) : zeros1(p.data.length);
    if (Array.isArray(p.data[0])) {
      for (let i = 0; i < p.data.length; i++) for (let j = 0; j < p.data[0].length; j++) p.grad[i][j] += delta[i][j];
    } else {
      for (let i = 0; i < p.data.length; i++) p.grad[i] += delta[i];
    }
  }
  // 嵌入按行累加：把 vec 加到第 rowIdx 行的梯度（embedding 是 [V][dim]）
  addGradRow(name, rowIdx, vec) {
    const p = this.byName.get(name);
    if (!p.grad) p.grad = zeros2(p.data.length, p.data[0].length);
    const g = p.grad[rowIdx];
    for (let k = 0; k < vec.length; k++) g[k] += vec[k];
  }
}

// ---------- 层：Linear ----------
// 输入 x 长度 in，输出 y 长度 out；y = W·x + b
function linearForward(W, b, x) {
  const out = new Array(W.length);
  for (let i = 0; i < W.length; i++) {
    let s = b[i]; const w = W[i];
    for (let j = 0; j < w.length; j++) s += w[j] * x[j];
    out[i] = s;
  }
  return out;
}
// gradOut: 对 y 的梯度；x: 前向输入；把对 W,b,x 的梯度累加到 bag
function linearBackward(bag, name, W, x, gradOut) {
  const gW = new Array(W.length);
  const gx = new Array(x.length).fill(0);
  for (let i = 0; i < W.length; i++) {
    const gi = gradOut[i]; const w = W[i]; const gw = new Array(w.length);
    let sx = 0;
    for (let j = 0; j < w.length; j++) { gw[j] = gi * x[j]; sx += gi * w[j]; }
    gW[i] = gw; gx[i] = sx; // 注意：gx 需对所有输出 i 累加，见下
  }
  // 修正 gx：对每个 j 累加所有 i 的贡献
  const gxFinal = new Array(x.length).fill(0);
  for (let i = 0; i < W.length; i++) { const gi = gradOut[i]; const w = W[i]; for (let j = 0; j < w.length; j++) gxFinal[j] += gi * w[j]; }
  bag.addGrad(name + '.W', gW);
  bag.addGrad(name + '.b', gradOut);
  return gxFinal;
}

// ---------- 层：Embedding（支持标量 lookup 或 序列 mean-pool） ----------
// 前向：id(>=1) 返回行向量；id 数组做均值池化（忽略 0/padding）。返回 {vec, ids}
function embeddingForward(E, ids) {
  if (Array.isArray(ids)) {
    const dim = E[0].length; const vec = new Array(dim).fill(0); let cnt = 0; const used = [];
    for (const id of ids) { if (id > 0 && id < E.length) { const r = E[id]; for (let k = 0; k < dim; k++) vec[k] += r[k]; used.push(id); cnt++; } }
    if (cnt > 0) for (let k = 0; k < dim; k++) vec[k] /= cnt;
    return { vec, ids: used, cnt: Math.max(1, cnt) };
  } else {
    const id = ids | 0;
    if (id > 0 && id < E.length) return { vec: E[id].slice(), ids: [id], cnt: 1 };
    return { vec: new Array(E[0].length).fill(0), ids: [], cnt: 1 };
  }
}
function embeddingBackward(bag, name, E, fwd, gradVec) {
  const scale = 1 / fwd.cnt;
  for (const id of fwd.ids) {
    const g = new Array(gradVec.length);
    for (let k = 0; k < gradVec.length; k++) g[k] = gradVec[k] * scale;
    bag.addGradRow(name, id, g); // 累加到第 id 行
  }
}

// ---------- MLP（多层 Linear+ReLU，末层无激活） ----------
class MLP {
  constructor(bag, name, dims) { // dims = [in, h1, h2, ..., out]
    this.layers = [];
    for (let l = 0; l < dims.length - 1; l++) {
      const W = zeros2(dims[l + 1], dims[l]);
      const b = zeros1(dims[l + 1]);
      bag.register(name + '.L' + l + '.W', W);
      bag.register(name + '.L' + l + '.b', b);
      this.layers.push({ W, b, name: name + '.L' + l, last: l === dims.length - 2 });
    }
  }
  forward(x) {
    let h = x; this.cache = [];
    for (const L of this.layers) {
      const z = linearForward(L.W, L.b, h);
      if (L.last) { this.cache.push({ h, z }); h = z; }
      else { const a = z.map(relu); this.cache.push({ h, z }); h = a; }
    }
    return h;
  }
  backward(bag, gradH) {
    let g = gradH;
    for (let i = this.layers.length - 1; i >= 0; i--) {
      const L = this.layers[i]; const c = this.cache[i];
      if (!L.last) { const z = c.z; const gz = new Array(z.length); for (let k = 0; k < z.length; k++) gz[k] = g[k] * (z[k] > 0 ? 1 : 0); g = gz; }
      g = linearBackward(bag, L.name, L.W, c.h, g);
    }
    return g; // 对 MLP 输入的梯度
  }
}

// ---------- Adam 优化器 ----------
class Adam {
  constructor(bag, { lr = 0.01, beta1 = 0.9, beta2 = 0.999, eps = 1e-8 } = {}) {
    this.bag = bag; this.lr = lr; this.b1 = beta1; this.b2 = beta2; this.eps = eps; this.t = 0;
    this.m = new Map(); this.v = new Map();
    for (const p of bag.list) {
      this.m.set(p.name, Array.isArray(p.data[0]) ? zeros2(p.data.length, p.data[0].length) : zeros1(p.data.length));
      this.v.set(p.name, Array.isArray(p.data[0]) ? zeros2(p.data.length, p.data[0].length) : zeros1(p.data.length));
    }
  }
  step() {
    this.t++;
    const lr = this.lr * Math.sqrt(1 - Math.pow(this.b2, this.t)) / (1 - Math.pow(this.b1, this.t));
    const bc1 = 1 - Math.pow(this.b1, this.t), bc2 = 1 - Math.pow(this.b2, this.t);
    for (const p of this.bag.list) {
      if (!p.grad) continue;
      const m = this.m.get(p.name), v = this.v.get(p.name);
      if (Array.isArray(p.data[0])) {
        for (let i = 0; i < p.data.length; i++) for (let j = 0; j < p.data[0].length; j++) {
          const g = p.grad[i][j];
          m[i][j] = this.b1 * m[i][j] + (1 - this.b1) * g;
          v[i][j] = this.b2 * v[i][j] + (1 - this.b2) * g * g;
          const mh = m[i][j] / bc1, vh = v[i][j] / bc2;
          p.data[i][j] -= lr * mh / (Math.sqrt(vh) + this.eps);
        }
      } else {
        for (let i = 0; i < p.data.length; i++) {
          const g = p.grad[i];
          m[i] = this.b1 * m[i] + (1 - this.b1) * g;
          v[i] = this.b2 * v[i] + (1 - this.b2) * g * g;
          const mh = m[i] / bc1, vh = v[i] / bc2;
          p.data[i] -= lr * mh / (Math.sqrt(vh) + this.eps);
        }
      }
    }
  }
}

// ---------- ESMM 模型 ----------
// spec = { nDense, nSparse, hasSeq, sparseBuckets:[], seqBucket, embedDim, hidden:[], tasks:{ctr,cvr} }
function buildESMM(spec) {
  const bag = new ParamBag();
  const ed = spec.embedDim;
  const embSparse = [];
  for (let f = 0; f < spec.nSparse; f++) {
    const E = zeros2(spec.sparseBuckets[f] + 1, ed); // 多一行给 id=0(padding)
    bag.register('emb_s' + f, E); embSparse.push(E);
  }
  let embSeq = null;
  if (spec.hasSeq) { embSeq = zeros2(spec.seqBucket + 1, ed); bag.register('emb_seq', embSeq); }

  const inDim = spec.nDense + spec.nSparse * ed + (spec.hasSeq ? ed : 0);
  // 与 PyTorch 的 MLP(inDim, hidden, final_activation=False) 严格对应：
  // 仅内部层加 ReLU，最后一层（输出 hidden[-1] 喂给 head）不加激活。
  // 注意：不要在此追加 hidden[-1]（旧版会多出一个带 ReLU 的层，与 PyTorch 不一致）。
  const dims = [inDim, ...spec.hidden];
  const bottom = new MLP(bag, 'bottom', dims);
  const Wc = zeros2(1, spec.hidden[spec.hidden.length - 1]);
  const bc = zeros1(1);
  const Wv = zeros2(1, spec.hidden[spec.hidden.length - 1]);
  const bv = zeros1(1);
  bag.register('head_ctr.W', Wc); bag.register('head_ctr.b', bc);
  bag.register('head_cvr.W', Wv); bag.register('head_cvr.b', bv);

  // DIN 注意力（仅 hasSeq 时）：激活单元 MLP 输入 = concat(keys, query, keys-query, keys⊙query)
  let dinMLP = null;
  if (spec.hasSeq) {
    const attHidden = spec.attHidden || 32;
    dinMLP = new MLP(bag, 'din', [4 * ed, attHidden, 1]);
  }

  // 权重随机初始化（Glorot 均匀），避免零初始化导致深层激活恒 0、梯度消失
  for (const p of bag.list) {
    if (Array.isArray(p.data[0])) {
      const r = p.data.length, c = p.data[0].length, scale = Math.sqrt(6 / (r + c));
      for (let i = 0; i < r; i++) for (let j = 0; j < c; j++) p.data[i][j] = (Math.random() * 2 - 1) * scale;
    }
  }

  // DIN 前向：query(目标item嵌入) 对历史行为序列(emb_seq) 做加权求和
  function dinForward(q, qId, ids) {
    const keys = [], uList = [];
    for (const id of ids) {
      const kv = embeddingForward(embSeq, id).vec;
      const u = new Array(4 * ed);
      for (let m = 0; m < ed; m++) { u[m] = kv[m]; u[ed + m] = q[m]; u[2 * ed + m] = kv[m] - q[m]; u[3 * ed + m] = kv[m] * q[m]; }
      uList.push(u); keys.push(kv);
    }
    const aList = uList.map(u => dinMLP.forward(u)[0]);
    let maxA = -Infinity; for (const a of aList) if (a > maxA) maxA = a;
    let sum = 0; const wList = aList.map(a => { const e = Math.exp(a - maxA); sum += e; return e; });
    for (let i = 0; i < wList.length; i++) wList[i] /= sum;
    const rep = new Array(ed).fill(0);
    for (let i = 0; i < wList.length; i++) for (let m = 0; m < ed; m++) rep[m] += wList[i] * keys[i][m];
    return { rep, q, qId, ids, keys, uList, wList };
  }
  // DIN 反向：gradRep 为对 rep 的梯度(ed向量)
  function dinBackward(din, gradRep) {
    const { q, qId, ids, keys, uList, wList } = din;
    const gw = keys.map(k => { let s = 0; for (let m = 0; m < ed; m++) s += gradRep[m] * k[m]; return s; });
    let S = 0; for (let i = 0; i < gw.length; i++) S += gw[i] * wList[i];
    const qi = spec.seqQuery || 0;
    for (let i = 0; i < ids.length; i++) {
      const gRep = new Array(ed); for (let m = 0; m < ed; m++) gRep[m] = wList[i] * gradRep[m];
      bag.addGradRow('emb_seq', ids[i], gRep);            // rep 路径：grad 直传序列嵌入
      const ga = wList[i] * (gw[i] - S);                  // 注意力路径：softmax 雅可比
      dinMLP.forward(uList[i]);                            // 重建该 key 的 cache
      const gU = dinMLP.backward(bag, [ga]);              // grad 对 u_i(4ed)
      const gK = new Array(ed), gQ = new Array(ed);
      for (let m = 0; m < ed; m++) {
        gK[m] = gU[m] + gU[2 * ed + m] + gU[3 * ed + m] * q[m];
        gQ[m] = gU[ed + m] - gU[2 * ed + m] + gU[3 * ed + m] * keys[i][m];
      }
      bag.addGradRow('emb_seq', ids[i], gK);             // 注意力路径：grad 传序列嵌入
      bag.addGradRow('emb_s' + qi, qId, gQ);             // 注意力路径：grad 传目标 item 嵌入
    }
  }

  function forward(x) {
    const parts = [];
    for (let f = 0; f < spec.nSparse; f++) parts.push(embeddingForward(embSparse[f], x.sparse[f]).vec);
    let din = null;
    if (spec.hasSeq) {
      const qi = spec.seqQuery || 0;
      const q = embeddingForward(embSparse[qi], x.sparse[qi]).vec; // 目标 item 嵌入作 query
      din = dinForward(q, x.sparse[qi], x.seq || []);
      parts.push(din.rep);
    }
    parts.push(x.dense);
    const inputVec = concatArr(parts);
    const h = bottom.forward(inputVec);
    const ctrLogit = linearForward(Wc, bc, h)[0];
    const cvrLogit = linearForward(Wv, bv, h)[0];
    const pCTR = sigmoid(ctrLogit), pCVR = sigmoid(cvrLogit);
    return { pCTR, pCVR, pCTCVR: pCTR * pCVR, h, inputVec, ctrLogit, cvrLogit, din };
  }
  // 单样本反向：返回该样本对 ctr/cvr 的标量损失，并把梯度累加到 bag
  function backwardOne(sample, tasks, N) {
    const x = sample.x, lab = sample.y; // sample = { x, y:{click?,conv?} }
    const f = forward(x); // 复用（前向已在训练循环里算过，这里重算以保证缓存干净；demo 用，可接受）
    let loss = 0;
    let gCtrLogit = 0, gCvrLogit = 0; // 直接累积对 CTR/CVR logit 的梯度（正确 BCE 梯度，避免 p→0/1 时梯度消失）
    if (tasks.ctr && lab.click != null) {
      const lc = -(lab.click * Math.log(f.pCTR + 1e-12) + (1 - lab.click) * Math.log(1 - f.pCTR + 1e-12));
      loss += lc;
      gCtrLogit += (f.pCTR - lab.click) / N;                       // d(BCE)/d(zCTR) = pCTR - click
    }
    if (tasks.cvr && lab.conv != null) {
      // ESMM：用 pCTCVR = pCTR·pCVR 拟合 conv（在全量曝光上训练 CVR 塔，规避样本选择偏差）
      const lcv = -(lab.conv * Math.log(f.pCTCVR + 1e-12) + (1 - lab.conv) * Math.log(1 - f.pCTCVR + 1e-12));
      loss += lcv;
      // dL/d(zCTR) = pCVR·(pCTCVR - conv)/(1 - pCTCVR)；dL/d(zCVR) = pCTR·(pCTCVR - conv)/(1 - pCTCVR)
      const denom = Math.max(1 - f.pCTCVR, 1e-4) * N;
      const g = (f.pCTCVR - lab.conv) / denom;
      gCtrLogit += f.pCVR * g;
      gCvrLogit += f.pCTR * g;
    }
    const gH = new Array(f.h.length);
    for (let i = 0; i < f.h.length; i++) gH[i] = gCtrLogit * Wc[0][i] + gCvrLogit * Wv[0][i];
    // 头梯度（W 为 [1, hiddenLast]，整行 = g · h）
    bag.addGrad('head_ctr.W', [f.h.map(hj => gCtrLogit * hj)]); bag.addGrad('head_ctr.b', [gCtrLogit]);
    bag.addGrad('head_cvr.W', [f.h.map(hj => gCvrLogit * hj)]); bag.addGrad('head_cvr.b', [gCvrLogit]);
    // 传回 bottom
    const gInput = bottom.backward(bag, gH);
    // 切分 gInput -> dense(忽略) + 各 sparse/seq 嵌入
    let k = 0;
    for (let fdx = 0; fdx < spec.nSparse; fdx++) {
      const gv = new Array(ed); for (let t = 0; t < ed; t++) gv[t] = gInput[k + t];
      embeddingBackward(bag, 'emb_s' + fdx, embSparse[fdx], embeddingForward(embSparse[fdx], x.sparse[fdx]), gv);
      k += ed;
    }
    if (spec.hasSeq) {
      const gradRep = new Array(ed); for (let t = 0; t < ed; t++) gradRep[t] = gInput[k + t];
      k += ed;
      dinBackward(f.din, gradRep); // 序列梯度经 DIN 反传：序列嵌入 + 目标 item 嵌入 + din MLP
    }
    return loss;
  }
  function predict(x) { const f = forward(x); return { ctr: f.pCTR, cvr: f.pCVR, ctcvr: f.pCTCVR }; }

  return { bag, spec, forward, backwardOne, predict, dims };
}

// ---------- AUC（同分平均秩，复刻 ctr_cvr.js 的口径） ----------
function aucOf(labels, preds) {
  const pos = labels.reduce((a, b) => a + b, 0), neg = labels.length - pos;
  if (!pos || !neg) return 0.5;
  const idx = preds.map((p, i) => [p, i]).sort((a, b) => a[0] - b[0]);
  const ranks = new Array(preds.length); let i = 0;
  while (i < preds.length) {
    let j = i; while (j + 1 < preds.length && Math.abs(idx[j + 1][0] - idx[i][0]) < 1e-12) j++;
    const avg = (i + j) / 2 + 1; for (let k = i; k <= j; k++) ranks[idx[k][1]] = avg; i = j + 1;
  }
  let sumPos = 0; for (let k = 0; k < labels.length; k++) if (labels[k]) sumPos += ranks[k];
  return (sumPos - pos * (pos + 1) / 2) / (pos * neg);
}

// ---------- 模型 (反)序列化 ----------
function serializeModel(model) {
  const params = {};
  for (const p of model.bag.list) params[p.name] = p.data;
  return { version: 1, kind: 'esmm', spec: model.spec, params };
}
// 流式写盘：逐参数 JSON.stringify + 顺序写入，避免大模型（千万级嵌入）一次性构建巨型字符串导致 OOM
function writeModelFile(model, path) {
  const fs = require('fs');
  const fd = fs.openSync(path, 'w');
  const w = (s) => fs.writeSync(fd, s);
  w('{"version":1,"kind":"esmm","spec":');
  w(JSON.stringify(model.spec));
  w(',"params":{');
  let first = true;
  for (const p of model.bag.list) {
    if (!first) w(',');
    first = false;
    w(JSON.stringify(p.name)); w(':'); w(JSON.stringify(p.data));
  }
  w('}}');
  fs.closeSync(fd);
}
function loadESMM(artifact) {
  const model = buildESMM(artifact.spec);
  copyParamsInto(model, artifact.params); // 原地拷贝：forward 闭包捕获的是原始数组引用，必须改值而非替换引用
  return model;
}
// 原地拷贝参数（保持 bag 内数组引用不变，使 embedding/linear 闭包生效）
function copyParamsInto(model, params) {
  for (const p of model.bag.list) {
    const src = params[p.name]; if (!src) continue;
    if (Array.isArray(p.data[0])) { for (let i = 0; i < p.data.length; i++) for (let j = 0; j < p.data[0].length; j++) p.data[i][j] = src[i][j]; }
    else { for (let i = 0; i < p.data.length; i++) p.data[i] = src[i]; }
  }
}

module.exports = {
  ParamBag, Adam, buildESMM, loadESMM, copyParamsInto, serializeModel, writeModelFile, aucOf, hashId,
  linearForward, linearBackward, embeddingForward, embeddingBackward, MLP,
};
