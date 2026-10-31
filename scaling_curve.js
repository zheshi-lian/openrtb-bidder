'use strict';
// 数据量 → 模型效果 曲线：用同一批真实回流，按不同训练量微调，看 AUC 怎么长
// ──────────────────────────────────────────────────────────────────────────
// 目的：回答"要攒多少真实回流才够用"。固定同一个留出集，只变训练量，AUC 的变化就是学习曲线。
// 用法：node scaling_curve.js [样本文件] [留出集大小] [训练量逗号分隔]
'use strict';
const fs = require('fs'), path = require('path');
const { execFileSync } = require('child_process');

const FILE = process.argv[2] || path.join(__dirname, 'data', 'reallog_real.csv');
const HOLD = Number(process.argv[3] || 1000);
const SIZES = (process.argv[4] || '500,1000,2000,3000').split(',').map(Number);

const neural = require('d:/训练数据/AI广告/marketing-agent/agent-core/model/neural_cvr');

function readCsv(file) {
  const L = fs.readFileSync(file, 'utf8').trim().split('\n');
  const header = L[0].split(',').map(s => s.trim());
  const ix = (k) => header.indexOf(k);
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
const toCsv = (rows) => ['industry,goal,channel,creative,bid,hour,crowd,clicked,converted']
  .concat(rows.map(r => [r.industry, r.goal, r.channel, r.creative, r.bid, r.hour, r.crowd, r.clicked, r.converted].join(','))).join('\n') + '\n';

(async () => {
  const all = readCsv(FILE);
  if (all.length < HOLD + 500) { console.log('样本不足（' + all.length + ' 行），请先跑 accumulate_reallog.js 攒数据'); process.exit(1); }
  const holdout = all.slice(-HOLD);
  const poolRows = all.slice(0, all.length - HOLD);
  console.log('样本文件 ' + FILE + '：总 ' + all.length + ' 行，留出集 ' + HOLD + '，可用训练 ' + poolRows.length);

  const base = holdout.reduce((s, r) => s + r.clicked, 0) / holdout.length;
  console.log('留出集基准 CTR = ' + base.toFixed(4) + '\n');

  const dir = path.join(__dirname, 'data'); fs.mkdirSync(dir, { recursive: true });
  const out = [];
  // 0 = 不训练（当前生产模型）
  const BASE_MODEL = (() => {
    const local = path.join(__dirname, 'models', 'reallog_finetuned.esmm.json');
    try { require.resolve(local); return local; } catch (e) {}
    return path.join(__dirname, '..', 'ml-pipeline', 'models', 'reallog_finetuned.esmm.json');
  })();
  {
    const P = [], L = [];
    for (const r of holdout) { P.push(neural.predict(BASE_MODEL, r).ctr); L.push(r.clicked); }
    out.push({ n: 0, auc_ctr: +auc(L, P).toFixed(4), auc_cvr: null });
    console.log('  训练量 0（当前生产模型，未见过本平台数据） → AUC(CTR) = ' + out[0].auc_ctr);
  }

  for (const n of SIZES) {
    const train = poolRows.slice(0, n);
    if (train.length < n) { console.log('  训练量 ' + n + ' → 可用样本不足（' + train.length + '），跳过'); continue; }
    const tf = path.join(dir, `scale_train_${n}.csv`);
    fs.writeFileSync(tf, toCsv(train));
    const mf = path.join(__dirname, 'models', `scale_${n}.esmm.json`);
    try {
      execFileSync(process.execPath, [
        path.join(__dirname, '..', 'ml-pipeline', 'finetune.js'),
        '--pretrained', BASE_MODEL, '--data', 'reallog', '--file', tf,
        '--limit', String(n), '--epochs', '8', '--batch', '128', '--lr', '0.01', '--real', '--out', mf,
      ], { cwd: __dirname, encoding: 'utf8', stdio: 'ignore' });
      const P = [], L = [], PV = [], LV = [];
      for (const r of holdout) {
        const p = neural.predict(mf, r);
        P.push(p.ctr); L.push(r.clicked);
        if (r.clicked === 1) { PV.push(p.cvr); LV.push(r.converted); }
      }
      const rec = { n, auc_ctr: +auc(L, P).toFixed(4), auc_cvr: +auc(LV, PV).toFixed(4) };
      out.push(rec);
      console.log('  训练量 ' + String(n).padEnd(6) + ' → AUC(CTR) = ' + rec.auc_ctr + '   AUC(CVR) = ' + rec.auc_cvr);
    } catch (e) { console.log('  训练量 ' + n + ' 失败: ' + String(e && e.message).slice(0, 120)); }
  }

  console.log('\n────── 学习曲线（同一留出集）──────');
  out.forEach(r => console.log('  ' + String(r.n).padStart(6) + ' 行 → AUC(CTR) ' + r.auc_ctr + (r.auc_cvr != null ? '   AUC(CVR) ' + r.auc_cvr : '')));
  fs.writeFileSync(path.join(dir, 'scaling_curve.json'), JSON.stringify({ ts: Date.now(), file: FILE, holdout: HOLD, base_ctr: +base.toFixed(4), curve: out }, null, 2));
  console.log('\n已写入 data/scaling_curve.json');
})().catch(e => { console.error('FATAL', e); process.exit(2); });
