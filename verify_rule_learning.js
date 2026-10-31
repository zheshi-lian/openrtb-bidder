'use strict';
// 规则数据学习力验证：给模型一组"规律明确"的数据，看它能不能学到，离理论上限差多少
// ──────────────────────────────────────────────────────────────────────────
// 为什么需要它：
//   真实数据上的 AUC 0.859 只能说明"排序还行"，无法回答"模型是否真的具备预测能力"——
//   因为没人知道真实世界的理论上限在哪。这里构造一个【我们知道真值】的世界：
//     p_click = sigmoid( W[行业] + V[创意] + 时段项 + 人群项 )
//   Bayes 最优 AUC = 把"真实概率 p"直接当打分算出的 AUC（标签本身是伯努利采样，
//   任何人都不可能超过它）。模型 AUC 逼近这个值，才叫"学到了这条规律"。
//
// 用法：node verify_rule_learning.js [训练行数] [测试行数] [epochs]
'use strict';
const fs = require('fs'), path = require('path');
const { execFileSync } = require('child_process');

const N_TRAIN = Number(process.argv[2] || 20000);
const N_TEST = Number(process.argv[3] || 10000);
const EPOCHS = Number(process.argv[4] || 3);
const SEED = Number(process.argv[5] || 20261011);

const INDUSTRIES = ['医疗', 'SaaS', '招聘', '金融', '房产', '制造', '本地生活', '电商', '游戏', '教育'];
const GOALS = ['awareness', 'leads', 'conversion', 'retention'];
const CHANNELS = ['教育垂直媒体', '信息流广告', '搜索引擎SEM/关键词', '钉钉组织内精准触达'];
const CREATIVES = ['A', 'B', 'C', 'D'];
// ── 明确的"世界规律"（这就是我们要看模型能否学到的规则）──
const W_IND = { 游戏: 1.2, 电商: 0.6, 教育: 0.0, 金融: -0.4, 招聘: -0.2, 医疗: 0.3, SaaS: -0.8, 房产: 0.5, 制造: -1.0, 本地生活: 0.7 };
const V_CRE = { A: -0.9, B: 0.2, C: 0.9, D: -0.2 };
const W_GOAL = { conversion: 0.3, leads: 0.1, awareness: -0.2, retention: -0.1 };

function makeRnd(seed) {
  let s = (seed >>> 0) || 1;
  return () => { s |= 0; s = (s + 0x6D2B79F5) | 0; let t = Math.imul(s ^ (s >>> 15), 1 | s); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}
const sigmoid = (z) => 1 / (1 + Math.exp(-Math.max(-30, Math.min(30, z))));
const pClick = (ind, goal, cre, bid, hour, crowd) => sigmoid(
  -0.3 + (W_IND[ind] || 0) + (V_CRE[cre] || 0) + (W_GOAL[goal] || 0)
  + 0.80 * Math.sin((hour / 24) * Math.PI * 2)
  + 0.50 * ((crowd / 4) - 0.5) * 2
  + 0.30 * ((bid / 10) - 0.3));
const pConv = (ind, goal, cre) => sigmoid(-1.2 + 0.7 * (W_IND[ind] || 0) + 0.4 * (V_CRE[cre] || 0) + 0.5 * (W_GOAL[goal] || 0));

function gen(n, seed) {
  const rnd = makeRnd(seed), pick = (a) => a[Math.floor(rnd() * a.length) % a.length];
  const rows = [];
  for (let i = 0; i < n; i++) {
    const ind = pick(INDUSTRIES), goal = pick(GOALS), ch = pick(CHANNELS), cre = pick(CREATIVES);
    const bid = +(0.5 + rnd() * 5).toFixed(2), hour = Math.floor(rnd() * 24), crowd = Math.floor(rnd() * 5);
    const pc = pClick(ind, goal, cre, bid, hour, crowd);
    const clicked = rnd() < pc ? 1 : 0;
    const pv = pConv(ind, goal, cre);
    const converted = clicked && rnd() < pv ? 1 : 0;
    rows.push({ industry: ind, goal, channel: ch, creative: cre, bid, hour, crowd, p_true: pc, clicked, converted });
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
  const train = gen(N_TRAIN, SEED), test = gen(N_TEST, SEED + 1);
  const dir = path.join(__dirname, 'data'); fs.mkdirSync(dir, { recursive: true });
  const trainFile = path.join(dir, 'rule_train.csv'), testFile = path.join(dir, 'rule_test.csv');
  fs.writeFileSync(trainFile, toCsv(train)); fs.writeFileSync(testFile, toCsv(test));
  console.log('规则数据已生成：训练 ' + N_TRAIN + ' / 测试 ' + N_TEST);
  console.log('  规则: p = sigmoid(-0.3 + W[行业] + V[创意] + W[目标] + 0.8·sin(时段) + 0.5·人群 + 0.3·出价)');

  // ① 理论上限（Bayes 最优）：把真实概率直接当打分
  const bayes = auc(test.map(r => r.clicked), test.map(r => r.p_true));
  const baseRate = test.reduce((s, r) => s + r.clicked, 0) / test.length;
  console.log('\n────── 理论上限 ──────');
  console.log('  基准 CTR           = ' + baseRate.toFixed(4));
  console.log('  Bayes 最优 AUC      = ' + bayes.toFixed(4) + '   （任何人不可能超过：标签是伯努利采样，含本征噪声）');

  // ② 训练前：当前生产模型在这套规则上的表现（应≈随机，因为规则是新的）
  // 本地副本（models/）不存在时回退 ml-pipeline —— finetune 的实际输出路径见 package.json
  // 的 finetune script（--out ../ml-pipeline/models/reallog_finetuned.esmm.json）。
  // 此前写死 models/ 下，文件不在那里 → ENOENT 直接崩，整套规则学习对比一项都跑不到。
  const MODEL = (() => {
    const local = path.join(__dirname, 'models', 'reallog_finetuned.esmm.json');
    try { require.resolve(local); return local; } catch (e) {}
    return path.join(__dirname, '..', 'ml-pipeline', 'models', 'reallog_finetuned.esmm.json');
  })();
  const neural = require('d:/训练数据/AI广告/marketing-agent/agent-core/model/neural_cvr');
  const scoreWith = (file, model) => {
    const P = [], L = [];
    for (const r of test) {
      const p = neural.predict(model, { industry: r.industry, goal: r.goal, channel: r.channel, creative: r.creative, bid: r.bid, hour: r.hour, crowd: r.crowd });
      P.push(p.ctr); L.push(r.clicked);
    }
    return auc(L, P);
  };
  const before = scoreWith(testFile, MODEL);
  console.log('\n────── 训练前（当前生产模型，未见过这条规则）──────');
  console.log('  AUC                = ' + before.toFixed(4) + '   （预期≈0.5：新规则对它来说是陌生分布）');

  // ③ 在这套规则数据上微调，看能否学到
  const OUT = path.join(__dirname, 'models', 'rule_learned.esmm.json');
  console.log('\n────── 微调中（' + EPOCHS + ' epochs）──────');
  try {
    const log = execFileSync(process.execPath, [
      path.join(__dirname, '..', 'ml-pipeline', 'finetune.js'),
      '--pretrained', MODEL, '--data', 'reallog', '--file', trainFile,
      '--limit', String(N_TRAIN), '--epochs', String(EPOCHS), '--batch', '256', '--lr', '0.01',
      '--real', '--out', OUT,
    ], { cwd: __dirname, encoding: 'utf8' });
    log.split('\n').filter(l => l.startsWith('[epoch')).forEach(l => console.log('  ' + l.trim()));
  } catch (e) { console.log('  微调失败: ' + String(e && e.message).slice(0, 200)); }
  const after = scoreWith(testFile, OUT);
  console.log('\n────── 训练后 ──────');
  console.log('  AUC                = ' + after.toFixed(4));
  console.log('  Bayes 上限          = ' + bayes.toFixed(4));
  console.log('  达成率              = ' + ((after - 0.5) / Math.max(1e-9, bayes - 0.5) * 100).toFixed(1) + '%  （AUC 相对随机的提升，占理论可提升部分的比例）');
  const verdict = after >= bayes - 0.03
    ? '✅ 具备预测能力：模型学到了这条规则，逼近理论上限。'
    : after >= 0.65
      ? '△ 学到了部分规律，但距理论上限仍有差距（可增加样本/轮数）。'
      : '❌ 未学到该规则，模型预测能力不足。';
  console.log('\n结论: ' + verdict);

  fs.writeFileSync(path.join(dir, 'rule_learning_result.json'), JSON.stringify({
    ts: Date.now(), n_train: N_TRAIN, n_test: N_TEST, epochs: EPOCHS,
    base_ctr: +baseRate.toFixed(4), bayes_auc: +bayes.toFixed(4), auc_before: +before.toFixed(4),
    auc_after: +after.toFixed(4), achieve_pct: +((after - 0.5) / Math.max(1e-9, bayes - 0.5) * 100).toFixed(1), verdict,
  }, null, 2));
})().catch(e => { console.error('FATAL', e); process.exit(2); });
