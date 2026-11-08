'use strict';
// 在同一留出集上对比多个模型：回答"公开集预训练有没有用"
// 用法：node compare_models.js [样本文件] [留出集行数] [模型1,模型2,...]
'use strict';
const fs = require('fs'), path = require('path');
// 2026-11-08：去掉本机绝对路径 / 仓库外 require，默认走 bidder 内的同接口运行时。
const neural = process.env.NEURAL_CVR || path.join(__dirname, 'ml', 'neural_runtime.js');
const neuralCvr = require(neural);

const FILE = process.argv[2] || path.join(__dirname, 'data', 'reallog_real.csv');
const HOLD = Number(process.argv[3] || 1000);
const MODELS = (process.argv[4] || '').split(',').filter(Boolean);

function readCsv(file) {
  const L = fs.readFileSync(file, 'utf8').trim().split('\n');
  const h = L[0].split(',').map(s => s.trim());
  const ix = (k) => h.indexOf(k);
  const rows = [];
  for (let i = 1; i < L.length; i++) {
    const f = L[i].split(',');
    if (f.length < 9) continue;
    rows.push({ industry: f[ix('industry')], goal: f[ix('goal')], channel: f[ix('channel')], creative: f[ix('creative')],
      bid: Number(f[ix('bid')]) || 1, hour: Number(f[ix('hour')]) || 12, crowd: Number(f[ix('crowd')]) || 0,
      clicked: Number(f[ix('clicked')]) || 0, converted: Number(f[ix('converted')]) || 0 });
  }
  return rows;
}
function ece(labels, preds, bins = 10) {
  const b = Array.from({ length: bins }, () => ({ n: 0, p: 0, y: 0 }));
  for (let i = 0; i < labels.length; i++) { const k = Math.min(bins - 1, Math.floor(Math.max(0, Math.min(0.999, preds[i])) * bins)); b[k].n++; b[k].p += preds[i]; b[k].y += labels[i]; }
  let s = 0, tot = 0; for (const x of b) if (x.n) { s += x.n * Math.abs(x.p / x.n - x.y / x.n); tot += x.n; }
  return tot ? +(s / tot).toFixed(4) : 1;
}
function auc(labels, preds) {
  const n = labels.length; if (!n) return 0.5;
  const idx = preds.map((p, i) => i).sort((a, b) => preds[a] - preds[b]);
  const ranks = new Array(n); let i = 0;
  while (i < n) { let j = i; while (j + 1 < n && preds[idx[j + 1]] === preds[idx[i]]) j++; const r = (i + j) / 2 + 1; for (let k = i; k <= j; k++) ranks[idx[k]] = r; i = j + 1; }
  let pos = 0; for (const l of labels) if (l === 1) pos++;
  const neg = n - pos; if (!pos || !neg) return 0.5;
  let sum = 0; for (let k = 0; k < n; k++) if (labels[k] === 1) sum += ranks[k];
  return (sum - pos * (pos + 1) / 2) / (pos * neg);
}
function liftTop(labels, preds, pct = 0.2) {
  const n = labels.length; const K = Math.max(1, Math.round(n * pct));
  const top = preds.map((p, i) => i).sort((a, b) => preds[b] - preds[a]).slice(0, K).reduce((s, i) => s + labels[i], 0) / K;
  const base = labels.reduce((s, v) => s + v, 0) / n;
  return base ? +(top / base).toFixed(3) : 0;
}

const all = readCsv(FILE);
const hold = all.slice(-HOLD);
const base = hold.reduce((s, r) => s + r.clicked, 0) / hold.length;
console.log('留出集：' + FILE + ' 后 ' + HOLD + ' 行，基准 CTR = ' + base.toFixed(4) + '\n');
console.log('  模型'.padEnd(46) + 'AUC(CTR)  AUC(CVR)  ECE    Lift@20%');
for (const m of MODELS) {
  const P = [], L = [], PV = [], LV = [];
  for (const r of hold) {
    const p = neuralCvr.predict(m, r);
    P.push(p.ctr); L.push(r.clicked);
    if (r.clicked === 1) { PV.push(p.cvr); LV.push(r.converted); }
  }
  console.log('  ' + path.basename(m).padEnd(44) +
    String(auc(L, P).toFixed(4)).padEnd(10) + String(auc(LV, PV).toFixed(4)).padEnd(10) +
    String(ece(L, P)).padEnd(7) + liftTop(L, P, 0.2));
}
