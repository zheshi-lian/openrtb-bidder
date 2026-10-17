'use strict';
// 计算自有回流数据的 Bayes 最优 AUC（理论上限）
// ──────────────────────────────────────────────────────────────────────────
// accumulate_reallog.js 的点击是按一条明确规律采样的：
//   p = sigmoid(-0.35 + W[行业] + V[创意] + W[目标] + 0.55·(人群/4-0.5)·2)
// 把"真实概率 p"直接当打分算出的 AUC 就是任何模型都跨不过的上限（标签是伯努利采样，含本征噪声）。
// 拿它和实际模型 AUC 比，才能判断"0.66 到底是模型不行，还是本来就只到这儿"。
// 用法：node bayes_ceiling.js [样本文件] [留出集行数]
'use strict';
const fs = require('fs'), path = require('path');

const FILE = process.argv[2] || path.join(__dirname, 'data', 'reallog_real.csv');
const HOLD = Number(process.argv[3] || 1000);

const W_IND = { 游戏: 1.2, 电商: 0.6, 教育: 0.0, 金融: -0.4, 招聘: -0.2, 医疗: 0.3, SaaS: -0.8, 房产: 0.5, 制造: -1.0, 本地生活: 0.7 };
const V_CRE = { A: -0.9, B: 0.2, C: 0.9, D: -0.2 };
const W_GOAL = { conversion: 0.3, leads: 0.1, awareness: -0.2, retention: -0.1 };
// v2 世界规律新增两项（与 accumulate_reallog.js 完全同构，改一处必须改另一处）
const W_SLOT = { au_feed: 0.55, au_banner: -0.45, au_detail: 0.15, au_splash: -0.30 };
const W_OS = { ios: 0.40, android: -0.40 };
// 设备潜在人群对真值的影响。注意：上限用【truecrowd（真值）】算，
// 而模型看到的是 DMP 从历史估出的噪声版本 crowd —— 两者不等价，
// 所以模型实测 AUC 会低于这个上限，差值就是"人群估计不准"付出的代价。
const W_SEG = [-0.45, -0.20, 0.0, 0.20, 0.45];
// 供给侧广告网络密度（与 gen_reallog_rule.js 的 W_ADNET 同构）
const W_ADNET = [0, -0.30, 0.18, 0.30, 0.12, -0.05];
// 素材内容效应（与 gen_reallog_rule.js 的 W_CONTENT 同构，改一处必须改另一处）
const W_CONTENT = { price: -0.35, cta: 0.15, social: 0.20 };
const contentTerm = (f) => (W_CONTENT.price || 0) * ((f && f.price) ? 1 : 0)
  + (W_CONTENT.cta || 0) * ((f && f.cta) ? 1 : 0)
  + (W_CONTENT.social || 0) * ((f && f.social) ? 1 : 0);
// BAYES_V1=1 → 只用 v1 的那套变量算上限。同一批数据上跑两次，差值就是"新特征带来的信息量"：
//   上限_v1 = 只用 industry/goal/creative/crowd 能摸到的天花板（= 4 特征模型的天花板）
//   上限_v2 = 再加上 adunit/os 之后的天花板（= 6 特征模型的天花板）
const USE_V2 = process.env.BAYES_V1 !== '1';
const tSlot = (slot) => (USE_V2 ? (W_SLOT[slot] || 0) : 0);
const tOs = (os) => (USE_V2 ? (W_OS[os] || 0) : 0);
const sigmoid = (z) => 1 / (1 + Math.exp(-Math.max(-30, Math.min(30, z))));
const pTrue = (ind, goal, cre, crowd, slot, os, seg, ct, adnet) => sigmoid(-0.35 + (W_IND[ind] || 0) + (V_CRE[cre] || 0) + (W_GOAL[goal] || 0)
  + (W_SEG[seg] || 0) + tSlot(slot) + tOs(os) + contentTerm(ct) + (W_ADNET[Math.max(0, Math.min(5, Number(adnet) || 0))] || 0));
// 转化（在已点击样本上的条件概率）
const pTrueCvr = (ind, goal, cre, slot, os, seg, ct, adnet) => sigmoid(-1.1 + 0.7 * (W_IND[ind] || 0) + 0.45 * (V_CRE[cre] || 0)
  + 0.5 * (W_GOAL[goal] || 0) + 0.35 * tSlot(slot) + 0.25 * tOs(os) + 0.15 * (W_SEG[seg] || 0) + 0.5 * contentTerm(ct)
  + 0.4 * (W_ADNET[Math.max(0, Math.min(5, Number(adnet) || 0))] || 0));

function readCsv(file) {
  const L = fs.readFileSync(file, 'utf8').trim().split('\n');
  const h = L[0].split(',').map(s => s.trim());
  const ix = (k) => h.indexOf(k);
  const rows = [];
  for (let i = 1; i < L.length; i++) {
    const f = L[i].split(',');
    if (f.length < 9) continue;
    const g = (k) => { const i = ix(k); return i >= 0 ? f[i] : ''; };
    rows.push({ industry: f[ix('industry')], goal: f[ix('goal')], creative: f[ix('creative')],
      crowd: Number(f[ix('crowd')]) || 0,
      adunit: g('adunit') || 'unknown', os: g('os') || 'unknown',
      truecrowd: Number(g('truecrowd') || 0) || 0,
      pub_adnet: Number(g('pub_adnet') || 0) || 0,
      // ctag 形如 len|has_price|has_num|has_cta|cta_kind|urgency|social_proof|has_img|...
      ct: (() => { const p = String(g('ctag') || '').split('|');
        return { price: Number(p[1]) || 0, cta: Number(p[3]) || 0, social: Number(p[6]) || 0 }; })(),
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

const all = readCsv(FILE);
const hold = all.slice(-HOLD);
const L = hold.map(r => r.clicked);
// BAYES_OBS=1 → 用【观测到的】DMP 人群档代替真值档。
//   默认（真值档）= 理论天花板的上限，人群估计完美时才摸得到
//   BAYES_OBS=1  = 用带噪的观测人群能摸到的天花板，模型实测应贴近这个值
const segOf = (r) => Number(process.env.BAYES_OBS === '1' ? r.crowd : r.truecrowd) || 0;
const P = hold.map(r => pTrue(r.industry, r.goal, r.creative, r.crowd, r.adunit, r.os, segOf(r), r.ct, r.pub_adnet));
const bayes = auc(L, P);
const base = L.reduce((s, v) => s + v, 0) / L.length;
const creSet = new Set(hold.map(r => r.creative));
console.log('留出集 ' + hold.length + ' 行，基准 CTR = ' + base.toFixed(4));
console.log('  创意取值覆盖: ' + [...creSet].sort().join(',') + '  （若只有 D 说明导出把创意维度压平了）');
console.log('  Bayes 最优 AUC(CTR) = ' + bayes.toFixed(4));
// CVR：只在已点击样本上评估（与 eval_harness 的 AUC(CVR|click) 同口径）
const clicked = hold.filter(r => r.clicked === 1);
const bayesCvr = auc(clicked.map(r => r.converted), clicked.map(r => pTrueCvr(r.industry, r.goal, r.creative, r.adunit, r.os, segOf(r), r.ct, r.pub_adnet)));
console.log('  已点击样本 ' + clicked.length + ' 条（转化 ' + clicked.filter(r => r.converted).length + '）');
console.log('  Bayes 最优 AUC(CVR|click) = ' + bayesCvr.toFixed(4));
console.log('\n模型实测 AUC 与该值对比即为"达成率"；接近它说明模型已把当前特征能解释的规律学完，');
console.log('再提升只能靠【新增有效特征】或【更多样本降低方差】，靠换数据集/加轮数都不行。');
  fs.writeFileSync(path.join(__dirname, 'data', 'bayes_ceiling.json'), JSON.stringify({ ts: Date.now(), file: FILE, holdout: HOLD,
    base_ctr: +base.toFixed(4), bayes_auc_ctr: +bayes.toFixed(4), bayes_auc_cvr: +bayesCvr.toFixed(4),
    n_clicked: clicked.length }, null, 2));
