#!/usr/bin/env node
// scripts/verify_leak_control.js —— 泄漏负控制：把 clicked 置换后重训，留出集 AUC 必须回到 0.5
// ─────────────────────────────────────────────────────────────────────────────
// 为什么需要这一条（2026-11-17）：
//   provenance 链路只回答「这批样本是谁产生的」，不回答「特征里有没有答案」。两条可以同时成立：
//   样本确实是真实回流，而特征里混进了点击之后才能知道的信息（曝光回填的 camp_ctr、
//   事后归因的 pub_ctr、按结果分桶的 truecrowd……）。这类泄漏不会让 AUC 变难看，
//   反而让它变好看 —— 正是最不该被当成「模型变强」的那种好看。
//
//   现成的事故指纹就在 finetune.js 的注释里：早期用训练集自评测出 AUC 0.7426，
//   高过该分布的 Bayes 理论上限 0.7314 —— 「超过理论上限」本身就是泄漏的形状。
//   但那条经验是人读日志读出来的，不是断言。
//
// 做法（负控制 / negative control）：
//   把标签整列随机置换后重训。标签与特征之间已不存在任何真实关联，
//   任何「高于 0.5 的 AUC」只能来自两处：① 特征里含标签的副本（泄漏）② 训练/留出切分重叠。
//   所以这条断言同时覆盖泄漏和切分重叠，且不需要知道 Bayes 上限是多少。
//
// 三段跑（都是同一份特征、同一个切分）：
//   A 诚实标签   → 必须显著高于 0.5，否则控制是空的（模型根本没学到东西，置换后当然也是 0.5）
//   B 置换标签   → 必须回到 0.5 附近 ← 这就是要被 CORE 常驻盯住的那条
//   C 泄漏夹具   → 把 oracle 特征塞进去（pub_ctr = 标签值），置换标签后 AUC 必须仍然很高
//                  —— 证明这条控制确实抓得住泄漏，而不是「永远绿」的摆设
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

const ROOT = path.join(__dirname, '..');
const ML = path.join(ROOT, '..', 'ml-pipeline');
const FINETUNE = path.join(ML, 'finetune.js');
const DATA = path.join(ROOT, 'data', 'reallog_v6.csv');

// 规模与超参：8000 行 / 留出 2000，纯 CPU 单进程，三次训练合计 10s 量级。
const SLICE = 6000;
const HOLDOUT = 1500;
const EPOCHS = 6;
const ORACLE_EPOCHS = 3;
const BATCH = 128;
const LR = 0.02;
const SEED = 20261117;

// 阈值：诚实跑要过 0.60（有信号），置换跑要落在 0.5±0.08（无信号），oracle 跑要 ≥0.85（抓得住）。
// 0.08 的宽度是采样噪声的上界：留出 2000 行、正负各半时 AUC 的标准误约 0.02~0.03，3σ 接近 0.08。
const HONEST_MIN = 0.60;
const LEAK_MAX_DEV = 0.08;
const ORACLE_MIN = 0.85;

let pass = 0, fail = 0;
function check(name, fn) {
  try { const d = fn(); pass++; console.log('PASS ' + name + (d ? '  | ' + d : '')); }
  catch (e) { fail++; console.log('FAIL ' + name + ' → ' + e.message); }
}
const assert = require('assert');

if (!fs.existsSync(FINETUNE) || !fs.existsSync(DATA)) {
  console.log('SKIP 泄漏负控制（' + (fs.existsSync(FINETUNE) ? 'data/reallog_v6.csv 不在位'
    : 'ml-pipeline/finetune.js 不在位（单仓库模式）') + '）');
  process.exit(0);
}

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'leakctl_'));
try {
  const { header, rows } = readSlice(DATA, SLICE);
  const ci = { clicked: header.indexOf('clicked'), converted: header.indexOf('converted'), pub: header.indexOf('pub_ctr') };
  assert.ok(ci.clicked >= 0 && ci.converted >= 0, 'CSV 缺 clicked/converted 列');
  assert.strictEqual(rows.length, SLICE, '样本不足 ' + SLICE + ' 行');

  // ── 置换：只换标签（clicked + converted 成对换），特征一列不动 ──────────────
  const idx = permutation(rows.length, SEED);
  const shuffled = rows.map((r, i) => {
    const src = rows[idx[i]];
    const out = r.slice();
    out[ci.clicked] = src[ci.clicked];
    out[ci.converted] = src[ci.converted];
    return out;
  });

  const csvA = path.join(tmp, 'honest.csv');
  const csvB = path.join(tmp, 'shuffled.csv');
  const csvC = path.join(tmp, 'leaky.csv');
  writeCsv(csvA, header, rows);
  writeCsv(csvB, header, shuffled);
  // C：把 pub_ctr（历史点击率类特征）换成置换后的标签本身 —— 典型的历史特征泄漏形状
  const leaky = shuffled.map((r) => {
    if (ci.pub < 0) return r;
    const out = r.slice();
    out[ci.pub] = r[ci.clicked];
    return out;
  });
  writeCsv(csvC, header, leaky);

  const A = train(csvA, path.join(tmp, 'honest.esmm.json'), EPOCHS);
  const B = train(csvB, path.join(tmp, 'shuffled.esmm.json'), EPOCHS);
  const C = train(csvC, path.join(tmp, 'leaky.esmm.json'), ORACLE_EPOCHS);

  check('置换只动标签列（特征逐行不变、点击分布不变）', () => {
    const before = rows.filter(r => r[ci.clicked] === '1').length;
    const after = shuffled.filter(r => r[ci.clicked] === '1').length;
    assert.strictEqual(after, before, '置换改变了点击率（不是纯置换）');
    // 二值标签的置换必然留下大量「原位相同」：不变比例的理论值 = p²+(1-p)²（p=点击率）。
    // 所以不能要求「绝大多数行都变了」，要要求实际换位比例贴近该理论值 ±0.10。
    const changed = shuffled.filter((r, i) => r[ci.clicked] !== rows[i][ci.clicked]).length;
    const p = before / rows.length;
    const expect = 1 - (p * p + (1 - p) * (1 - p));
    const frac = changed / rows.length;
    assert.ok(Math.abs(frac - expect) < 0.10,
      '换位比例 ' + frac.toFixed(3) + ' 与随机置换的理论值 ' + expect.toFixed(3) + ' 差得太远（置换没生效或只动了一部分）');
    for (let i = 0; i < rows.length; i += 97) {
      for (let k = 0; k < header.length; k++) {
        if (k === ci.clicked || k === ci.converted) continue;
        assert.strictEqual(shuffled[i][k], rows[i][k], '第 ' + i + ' 行特征列 ' + header[k] + ' 被改动');
      }
    }
    return '点击 ' + before + ' / ' + rows.length + '，换位 ' + changed + ' 行（理论 ' + expect.toFixed(3) + '）';
  });

  check('对照组：诚实标签必须学得出信号（否则本控制是空转）', () => {
    assert.ok(A.status === 0, 'finetune 失败 exit=' + A.status + ' ' + A.err);
    assert.ok(A.auc != null, '没拿到留出集 AUC');
    assert.ok(A.auc >= HONEST_MIN,
      '诚实标签留出 AUC=' + fmt(A.auc) + ' < ' + HONEST_MIN + '：模型没学到东西，置换跑回到 0.5 也不能说明任何事');
    return '留出 n=' + A.n + ' AUC(ctr)=' + fmt(A.auc);
  });

  // 用户要的常驻断言：标签一置换，AUC 必须掉回 0.5 附近
  check('置换标签后留出 AUC 回到 0.5 附近（特征里没有未来信息）', () => {
    assert.ok(B.status === 0, 'finetune 失败 exit=' + B.status + ' ' + B.err);
    assert.ok(B.auc != null, '没拿到留出集 AUC');
    const dev = Math.abs(B.auc - 0.5);
    assert.ok(dev <= LEAK_MAX_DEV,
      '置换标签后 AUC=' + fmt(B.auc) + '（偏离 0.5 达 ' + fmt(dev) + ' > ' + LEAK_MAX_DEV
      + '）：标签已被打乱却仍能预测点击，说明特征里含标签的副本，或训练/留出切分重叠');
    return 'AUC=' + fmt(B.auc) + '（偏离 ' + fmt(dev) + '）';
  });

  check('切分与标签一致：置换跑与诚实跑用的是同一批行（同 n、同留出）', () => {
    assert.strictEqual(B.n, A.n, '两次留出行数不同，切分漂了');
    assert.strictEqual(B.n, HOLDOUT, '留出行数应为 ' + HOLDOUT);
    return 'n=' + B.n;
  });

  check('控制自身有牙：把标签灌进特征后必须报红（AUC ≥ ' + ORACLE_MIN + '）', () => {
    assert.ok(C.status === 0, 'finetune 失败 exit=' + C.status + ' ' + C.err);
    assert.ok(C.auc != null, '没拿到留出集 AUC');
    assert.ok(C.auc >= ORACLE_MIN,
      'oracle 特征（pub_ctr=标签）下 AUC 只有 ' + fmt(C.auc) + '：这条控制抓不住泄漏，别信它的绿灯');
    return 'AUC=' + fmt(C.auc);
  });

  console.log('\n===== 泄漏负控制 ' + pass + ' PASS / ' + fail + ' FAIL =====');
  if (fail) process.exitCode = 1;
} finally {
  try { fs.rmSync(tmp, { recursive: true, force: true }); } catch (e) { /* 清理失败不影响判定 */ }
}

// ── 工具 ──────────────────────────────────────────────────────────────────
function fmt(x) { return Number(x).toFixed(4); }

function readSlice(file, n) {
  const text = fs.readFileSync(file, 'utf8').split(/\r?\n/).filter(ln => ln.trim());
  const header = text[0].split(',');
  const rows = [];
  for (let i = 1; i <= n && i < text.length; i++) {
    const f = text[i].split(',');
    while (f.length < header.length) f.push('');       // 末列缺失当空值，别让行宽对不上
    rows.push(f);
  }
  return { header, rows };
}

function writeCsv(file, header, rows) {
  const buf = [header.join(',')].concat(rows.map(r => r.join(','))).join('\n') + '\n';
  fs.writeFileSync(file, buf);
}

// 固定种子 Fisher-Yates：置换必须可复现，否则这条断言失败时无从复现
function permutation(n, seed) {
  const idx = new Array(n);
  for (let i = 0; i < n; i++) idx[i] = i;
  let s = seed >>> 0;
  for (let i = n - 1; i > 0; i--) {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    const j = s % (i + 1);
    const t = idx[i]; idx[i] = idx[j]; idx[j] = t;
  }
  return idx;
}

// 真跑 finetune：只有「留出集」的 AUC 算数（训练集自评正是当初 0.7426 > 上限的由来）。
function train(csv, out, epochs) {
  const r = spawnSync(process.execPath, ['finetune.js',
    '--data', 'reallog', '--file', csv, '--holdout', String(HOLDOUT),
    '--epochs', String(epochs), '--batch', String(BATCH), '--lr', String(LR),
    '--out', out], { cwd: ML, encoding: 'utf8', timeout: 120000, windowsHide: true });
  const stdout = String(r.stdout || ''), stderr = String(r.stderr || '');
  const m = stdout.match(/\[holdout\] n=(\d+) AUC\(ctr\)=([\d.]+)/);
  return {
    status: r.status,
    n: m ? Number(m[1]) : null,
    auc: m ? Number(m[2]) : null,
    err: (stderr || stdout).split('\n').filter(Boolean).slice(-3).join(' / '),
  };
}
