'use strict';
// 影子流量（shadow traffic）—— 与 reallog 特征空间对齐的【绝对可比】在线模型基准
// ──────────────────────────────────────────────────────────────────────────
// v2 变更：生成式模型从"英文品类 + 广告形态"改为 reallog 的原生特征空间
//   industry(中文行业) / goal / channel / creative(A~D) / bid(0.5~5.5) / hour(0~23) / crowd(0~4)
// 为什么必须对齐：
//   不对齐时，合成真值与模型学到的关系不在同一个空间里，测出来的 AUC 只能看"相对涨跌"，
//   不能和离线留出集 AUC 横比（上一版就是 AUC 0.61 / ECE 0.49，看不出模型到底行不行）。
//   对齐后，【影子 AUC 应该逼近离线留出 AUC】——两者一致即证明"在线服务 = 离线训练，无 skew"；
//   一旦在线接线被改坏（比如又回退成常量、特征量级又错配），影子 AUC 会立刻掉下来。
//
// 用法：
//   node shadow_traffic.js                       # 默认 200 条
//   node shadow_traffic.js --n 1000 --gate-auc 0.60
//   node shadow_traffic.js --n 500 --no-http      # 只生成+算真值，不请求服务（离线自检生成器）
'use strict';
const fs = require('fs'), path = require('path');

// ───────── 指标（与 eval_harness 同口径）─────────
function auc(labels, preds) {
  const n = labels.length; if (!n) return 0.5;
  const idx = preds.map((p, i) => i).sort((a, b) => preds[a] - preds[b]);
  const ranks = new Array(n); let i = 0;
  while (i < n) { let j = i; while (j + 1 < n && preds[idx[j + 1]] === preds[idx[i]]) j++; const r = (i + j) / 2 + 1; for (let k = i; k <= j; k++) ranks[idx[k]] = r; i = j + 1; }
  let pos = 0; for (const l of labels) if (l === 1) pos++;
  const neg = n - pos; if (!pos || !neg) return 0.5;
  let sum = 0; for (let k = 0; k < n; k++) if (labels[k] === 1) sum += ranks[k];
  return +((sum - pos * (pos + 1) / 2) / (pos * neg)).toFixed(4);
}
function ece(labels, preds, bins = 10) {
  const b = Array.from({ length: bins }, () => ({ n: 0, p: 0, y: 0 }));
  for (let i = 0; i < labels.length; i++) { const k = Math.min(bins - 1, Math.floor(Math.max(0, Math.min(0.999, preds[i])) * bins)); b[k].n++; b[k].p += preds[i]; b[k].y += labels[i]; }
  let s = 0, tot = 0; for (const x of b) if (x.n) { s += x.n * Math.abs(x.p / x.n - x.y / x.n); tot += x.n; }
  return tot ? +(s / tot).toFixed(4) : 1;
}
function logLoss(labels, preds) {
  let s = 0; for (let i = 0; i < labels.length; i++) { const p = Math.min(1 - 1e-9, Math.max(1e-9, preds[i])); s += labels[i] ? -Math.log(p) : -Math.log(1 - p); }
  return +(s / (labels.length || 1)).toFixed(4);
}
function ndcgAtK(labels, preds, K) {
  const idx = preds.map((p, i) => i).sort((a, b) => preds[b] - preds[a]).slice(0, K);
  const dcg = idx.reduce((s, i, r) => s + labels[i] / Math.log2(r + 2), 0);
  const idcg = labels.slice().sort((a, b) => b - a).slice(0, K).reduce((s, v, r) => s + v / Math.log2(r + 2), 0);
  return idcg ? +(dcg / idcg).toFixed(4) : 0;
}
function liftTop(labels, preds, pct = 0.2) {
  const n = labels.length; if (!n) return 0;
  const K = Math.max(1, Math.round(n * pct));
  const top = preds.map((p, i) => i).sort((a, b) => preds[b] - preds[a]).slice(0, K).reduce((s, i) => s + labels[i], 0) / K;
  const base = labels.reduce((s, v) => s + v, 0) / n;
  return base ? +(top / base).toFixed(3) : 0;
}

// ───────── reallog 特征空间（与 ml-pipeline/sample/reallog_sample.csv 一致）──────────
const INDUSTRIES = ['医疗', 'SaaS', '招聘', '金融', '房产', '制造', '本地生活', '电商', '游戏', '教育'];
const GOALS = ['awareness', 'leads', 'conversion', 'retention'];
const CHANNELS = ['教育垂直媒体', '信息流广告', '搜索引擎SEM/关键词', '钉钉组织内精准触达'];
const CREATIVES = ['A', 'B', 'C', 'D'];
// 生成式真值的权重（我们定义的"世界规律"；模型能学到多少，就体现在 AUC 上）
const W_IND = { 游戏: 0.55, 电商: 0.30, 教育: 0.05, 金融: -0.10, 招聘: -0.05, 医疗: 0.10, SaaS: -0.20, 房产: 0.15, 制造: -0.30, 本地生活: 0.20 };
const W_GOAL = { conversion: 0.25, leads: 0.10, awareness: -0.15, retention: -0.05 };
const W_CRE = { A: -0.35, B: 0.10, C: 0.35, D: -0.10 };
const BIAS_CTR = 0.47;   // 使基准 CTR ≈ reallog 的 0.64
const BIAS_CVR = -1.45;

// 可复现随机（mulberry32）
function makeRnd(seed) {
  let s = (seed >>> 0) || 1;
  return function rnd() { s |= 0; s = (s + 0x6D2B79F5) | 0; let t = Math.imul(s ^ (s >>> 15), 1 | s); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}
const sigmoid = (z) => 1 / (1 + Math.exp(-Math.max(-30, Math.min(30, z))));

// 与训练侧 normDense 同构：bid/10、hour/24、crowd(0~4)→/4
function truePctr(ind, goal, cre, bid, hour, crowd) {
  return sigmoid(BIAS_CTR + (W_IND[ind] || 0) + (W_GOAL[goal] || 0) + (W_CRE[cre] || 0)
    + 0.60 * Math.sin((hour / 24) * Math.PI * 2)
    + 0.35 * ((crowd / 4) - 0.5) * 2
    + 0.50 * ((bid / 10) - 0.30));
}
function truePcvr(ind, goal, cre) {
  return sigmoid(BIAS_CVR + 0.60 * (W_IND[ind] || 0) + 0.30 * (W_CRE[cre] || 0) + 0.40 * (W_GOAL[goal] || 0));
}

function generate(n, seed) {
  const rnd = makeRnd(seed);
  const pick = (a) => a[Math.floor(rnd() * a.length) % a.length];
  const rows = [];
  for (let i = 0; i < n; i++) {
    const ind = pick(INDUSTRIES), goal = pick(GOALS), ch = pick(CHANNELS), cre = pick(CREATIVES);
    const bid = +(0.5 + rnd() * 5.0).toFixed(2);      // 0.5~5.5，贴合训练分布
    const hour = Math.floor(rnd() * 24);
    const crowd = Math.floor(rnd() * 5);              // 0~4
    const pC = truePctr(ind, goal, cre, bid, hour, crowd);
    const clicked = rnd() < pC ? 1 : 0;
    const pV = truePcvr(ind, goal, cre);
    const conv = clicked && rnd() < pV ? 1 : 0;
    rows.push({ industry: ind, goal, channel: ch, creative: cre, bid, hour, crowd,
      p_true_ctr: +pC.toFixed(4), p_true_cvr: +pV.toFixed(4), clicked, conv });
  }
  return rows;
}

function evaluate(rows) {
  const scored = rows.filter(r => r.p_pred_ctr != null && isFinite(r.p_pred_ctr));
  const L = scored.map(r => r.clicked), P = scored.map(r => r.p_pred_ctr);
  const LV = scored.filter(r => r.clicked === 1).map(r => r.conv);
  const PV = scored.filter(r => r.clicked === 1).map(r => r.p_pred_cvr != null && isFinite(r.p_pred_cvr) ? r.p_pred_cvr : 0);
  const base = L.reduce((s, v) => s + v, 0) / (L.length || 1);
  return {
    n: rows.length, scored: scored.length,
    base_ctr: +base.toFixed(4),
    auc_ctr: auc(L, P),
    auc_cvr: auc(LV, PV),
    logloss_ctr: logLoss(L, P),
    logloss_baseline: logLoss(L, L.map(() => base)),
    ece_ctr: ece(L, P),
    ndcg_ctr: ndcgAtK(L, P, Math.max(1, L.reduce((s, v) => s + v, 0))),
    lift_top20pct: liftTop(L, P, 0.2),
  };
}

const UA = 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1';
const UA_ANDROID = 'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/121.0.0.0 Mobile Safari/537.36';

// 逐条请求 /openrtb2/bid，把平台返回的预估与合成真值配对
async function runHttp(opts = {}) {
  const n = Number(opts.n || 200), seed = Number(opts.seed || 20261010);
  const BASE = opts.base || process.env.BASE || 'http://127.0.0.1:8080';
  const gapMs = Number(opts.gapMs || 20);
  const rows = generate(n, seed);
  for (let i = 0; i < rows.length; i++) {
    const r = rows[i];
    const body = { id: 'shadow-' + seed + '-' + i, at: 2, tmax: 3000,
      site: { domain: 'shadow.bench.local', page: 'https://shadow.bench.local/' + encodeURIComponent(r.industry), keywords: r.industry },
      device: { ua: UA, ip: '198.51.100.' + (i % 250 + 1), geo: { country: 'CN' }, devicetype: 1, os: 'ios', model: 'iPhone15,3', osv: '17.0', w: 390, h: 844,
        ifa: 'shadow-' + seed + '-' + i, ext: { fp: 'sfp-' + seed + '-' + i } },
      // cat→industry、ad_type→creative：让在线 contextualEstimate 正好落在模型训练过的特征空间里
      imp: [{ id: 'simp-' + seed + '-' + i, bidfloor: +r.bid.toFixed(2), banner: { w: 320, h: 50 },
        ext: { cat: r.industry, ad_type: r.creative, publisher: 'shadow.bench.local' } }] };
    try {
      // X-Forwarded-For 逐样本给不同 IP：详见下方主回放路径的同款注释。
      // 不带这个头 → 全部请求算在回放机一个 IP 上 → 频控打满 → 全被拦 → AUC 恒 0.5。
      const resp = await fetch(BASE + '/openrtb2/bid', { method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Forwarded-For': '198.51.100.' + (i % 250 + 1) }, body: JSON.stringify(body) });
      const j = await resp.json();
      const b = j && j.seatbid && j.seatbid[0] && j.seatbid[0].bid && j.seatbid[0].bid[0];
      if (b && b.ext) { r.p_pred_ctr = Number(b.ext.pctr); r.p_pred_cvr = Number(b.ext.pcvr); r.source = b.ext.pctr_source; r.neural = b.ext.neural; }
    } catch (e) { r.err = String(e && e.message || e).slice(0, 80); }
    if (gapMs) await new Promise(res => setTimeout(res, gapMs));
  }
  return { rows, metrics: evaluate(rows) };
}

module.exports = { generate, evaluate, runHttp, runReplay, readReallog, auc, ece, logLoss, ndcgAtK, liftTop, INDUSTRIES, GOALS, CHANNELS, CREATIVES };

// ───────── 真实样本回放：把"带真实标签"的留出样本送进在线链路 ─────────
// 这是【绝对可比】的关键：合成真值的"世界规律"是我们编的，模型学的是真实 reallog 关系，
// 两者天然对不上（合成模式实测 AUC≈0.50）。只有用真实 click/conv 标签做 ground truth，
// 测出来的 AUC 才能与离线留出集、与行业横比。
// 用法：node shadow_traffic.js --replay <reallog.csv> --offset 20000 --limit 500
function readReallog(file, offset = 0, limit = 500) {
  const txt = fs.readFileSync(file, 'utf8').trim().split('\n');
  const header = txt[0].split(',').map(s => s.trim());
  const idx = (k) => header.indexOf(k);
  const iInd = idx('industry'), iGoal = idx('goal'), iCh = idx('channel'), iCre = idx('creative');
  const iBid = idx('bid'), iHour = idx('hour'), iCrowd = idx('crowd');
  const iClick = idx('clicked'), iConv = idx('converted') >= 0 ? idx('converted') : idx('conv');
  const iAdunit = idx('adunit'), iOs = idx('os');   // v2 新增；v1 样本没有这两列时 idx 返回 -1 → 走默认值
  const iCtag = idx('ctag');
  const iFreq = idx('freq'), iCampCtr = idx('camp_ctr'), iCreCtr = idx('cre_ctr'), iPubCtr = idx('pub_ctr'), iDow = idx('dow');
  const iAdnet = idx('pub_adnet');
  const out = [];
  for (let i = 1 + offset; i < txt.length && out.length < limit; i++) {
    const f = txt[i].split(',');
    if (f.length < 8) continue;
    out.push({ industry: f[iInd] || 'unknown', goal: f[iGoal] || 'CPM', channel: f[iCh] || 'display', creative: f[iCre] || 'A',
      bid: Number(f[iBid]) || 1, hour: Number(f[iHour]) || 12, crowd: Number(f[iCrowd]) || 0,
      adunit: (iAdunit >= 0 ? f[iAdunit] : '') || 'unknown',
      os: (iOs >= 0 ? f[iOs] : '') || 'unknown',
      ctag: (iCtag >= 0 ? f[iCtag] : '') || 'unknown',
      freq: iFreq >= 0 ? Number(f[iFreq]) : undefined,
      camp_ctr: iCampCtr >= 0 ? Number(f[iCampCtr]) : undefined,
      cre_ctr: iCreCtr >= 0 ? Number(f[iCreCtr]) : undefined,
      pub_ctr: iPubCtr >= 0 ? Number(f[iPubCtr]) : undefined,
      dow: iDow >= 0 ? Number(f[iDow]) : undefined,
      pub_adnet: iAdnet >= 0 ? Number(f[iAdnet]) : undefined,
      clicked: Number(f[iClick]) || 0, conv: Number(f[iConv]) || 0 });
  }
  return out;
}

async function runReplay(opts = {}) {
  // 默认用相对路径：计划任务/命令行里写中文绝对路径容易被 GBK 拆坏（ENOENT）
  const file = opts.file || process.env.SHADOW_FILE || path.join(__dirname, 'data', 'reallog_v6.csv');
  const offset = Number(opts.offset || 0), limit = Number(opts.limit || 500);
  const BASE = opts.base || process.env.BASE || 'http://127.0.0.1:8080';
  const gapMs = Number(opts.gapMs || 20);
  const rows = readReallog(file, offset, limit);
  for (let i = 0; i < rows.length; i++) {
    const r = rows[i];
    const body = { id: 'replay-' + offset + '-' + i, at: 2, tmax: 3000,
      site: { domain: 'shadow.bench.local', page: 'https://shadow.bench.local/' + encodeURIComponent(r.industry), keywords: r.industry },
      // os / adunit 同样逐样本透传：在线拿默认值去预测、却用样本真实标签评估 = 人为 skew
      device: { ua: r.os === 'android' ? UA_ANDROID : UA, ip: '198.51.100.' + (i % 250 + 1), geo: { country: 'CN' },
        devicetype: r.os === 'android' ? 2 : 1, os: r.os || 'ios', model: r.os === 'android' ? 'Pixel 8' : 'iPhone15,3', osv: '17.0', w: 390, h: 844,
        ifa: 'replay-' + offset + '-' + i, ext: { fp: 'rfp-' + offset + '-' + i } },
      imp: [{ id: 'rimp-' + offset + '-' + i, bidfloor: +Math.max(0.5, Math.min(5.5, r.bid)).toFixed(2), banner: { w: 320, h: 50 },
        // channel / goal / hour 逐样本透传：否则在线用默认值去预测、却拿样本真实标签评估，会人为制造 skew
        ext: { cat: r.industry, ad_type: r.creative, publisher: 'shadow.bench.local',
               ad_unit_id: r.adunit, ctag: r.ctag,
               freq: r.freq, camp_ctr: r.camp_ctr, cre_ctr: r.cre_ctr, pub_ctr: r.pub_ctr, dow: r.dow, pub_adnet: r.pub_adnet,
               channel: r.channel, goal: r.goal, hour: r.hour, crowd: r.crowd } }] };
    try {
      // X-Forwarded-For 必须逐样本给不同 IP：回放是在模拟"几千个不同用户"，
      // 而服务端反作弊按【来源 IP】计频（120/分钟、5000/24小时）。不带这个头时，
      // 全部请求都算在回放机那一个 IP 上 → 瞬间打满频控 → 全部被拦 →
      // 一条广告都不返回 → AUC 恒为 0.5，看起来像"模型坏了"，其实是压测把自己封了。
      const resp = await fetch(BASE + '/openrtb2/bid', { method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Forwarded-For': '198.51.100.' + (i % 250 + 1) }, body: JSON.stringify(body) });
      const j = await resp.json();
      const b = j && j.seatbid && j.seatbid[0] && j.seatbid[0].bid && j.seatbid[0].bid[0];
      if (b && b.ext) { r.p_pred_ctr = Number(b.ext.pctr); r.p_pred_cvr = Number(b.ext.pcvr); r.source = b.ext.pctr_source; r.neural = b.ext.neural; }
    } catch (e) { r.err = String(e && e.message || e).slice(0, 80); }
    if (gapMs) await new Promise(res => setTimeout(res, gapMs));
  }
  return { rows, metrics: evaluate(rows) };
}

// ───────── CLI ─────────
if (require.main === module) {
  const A = {};
  for (let i = 2; i < process.argv.length; i++) if (process.argv[i].startsWith('--')) A[process.argv[i].slice(2)] = process.argv[i + 1];
  const N = Number(A.n || process.env.SHADOW_N || 200);
  const SEED = Number(A.seed || 20261010);
  const OUT = A.out || path.join(__dirname, 'shadow_traffic_result.json');
  const GATE = Number(A['gate-auc'] || 0);

  (async () => {
    let rows, m;
    if (A.replay) {
      console.log('影子流量 v2 · 真实样本回放：' + A.replay + ' offset=' + (A.offset || 0) + ' limit=' + (A.limit || 500));
      const r = await runReplay({ file: A.replay, offset: Number(A.offset || 0), limit: Number(A.limit || 500), base: A.base });
      rows = r.rows; m = r.metrics;
    } else {
      console.log('影子流量 v2（reallog 特征空间 · 合成真值）：N=' + N + ' seed=' + SEED);
      const r = await runHttp({ n: N, seed: SEED, base: A.base });
      rows = r.rows; m = r.metrics;
    }
    const MODE = A.replay ? 'replay_real' : 'synthetic';
    console.log('\n────── 影子流量基准（在线预估 vs 合成真值）──────');
    Object.entries(m).forEach(([k, v]) => console.log('  ' + k.padEnd(18) + ' = ' + v));

    // 与离线留出集横比：影子 AUC 逼近离线 AUC ⇒ 在线服务与离线训练一致（无 training-serving skew）
    // 与服务端一致：基线取【部署模型】自己的评测文件，而非全局单一文件
    // 未设 NEURAL_MODEL 时回退到生产模型名（不能回退到某个历史模型名，否则基线取错文件）
  const refName = path.basename(process.env.NEURAL_MODEL || '').replace(/\.esmm\.json$/, '') || 'production';
    let offline = null;
    for (const f of [path.join(__dirname, 'models', refName + '.eval.json'), path.join(__dirname, 'eval_harness_result.json')]) {
      try { offline = JSON.parse(fs.readFileSync(f, 'utf8')); if (offline && offline.metrics) break; } catch (e) {}
    }
    if (offline && offline.metrics) {
      const gap = +(m.auc_ctr - offline.metrics.auc_ctr).toFixed(4);
      console.log('\n────── 与离线留出集横比 ──────');
      console.log('  离线 AUC(CTR)      = ' + offline.metrics.auc_ctr + '   （' + path.basename(offline.model || '') + '）');
      console.log('  影子 AUC(CTR)      = ' + m.auc_ctr);
      console.log('  差值               = ' + gap + (Math.abs(gap) <= 0.10 ? '  ✅ 在线≈离线，无 skew' : '  ⚠️ 在线与离线不一致，接线可能被改坏'));
    }
    const srcCount = {};
    rows.forEach(r => { const k = r.source || 'none'; srcCount[k] = (srcCount[k] || 0) + 1; });
    console.log('\n  预估来源分布: ' + JSON.stringify(srcCount));
    console.log('  模式: ' + MODE + (MODE === 'replay_real'
      ? '（真实标签 → 可与离线/行业横比）'
      : '（合成标签 → 只能看相对涨跌，不能与行业横比）'));
    console.log('  说明：影子流量不打 /notify、不计曝光，不污染任何账本。');

    const pass = !GATE || m.auc_ctr >= GATE;
    fs.writeFileSync(OUT, JSON.stringify({ ts: Date.now(), version: 2, mode: MODE, seed: SEED, n: N, metrics: m,
      offline_auc: offline && offline.metrics ? offline.metrics.auc_ctr : null, gate_auc: GATE || null, pass,
      source_dist: srcCount, sample: rows.slice(0, 5) }, null, 2));
    console.log('\n明细已写入 ' + OUT);
    console.log('结论: ' + (pass ? '✅ PASS' : '❌ FAIL（AUC ' + m.auc_ctr + ' < 门槛 ' + GATE + '）'));
    process.exit(pass ? 0 : 1);
  })().catch(e => { console.error('FATAL', e); process.exit(2); });
}
