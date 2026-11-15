// scripts/verify_data_provenance.js —— 样本来源护栏（纯本地只读，不连库、不联网）
// ─────────────────────────────────────────────────────────────────────────────
// 2026-11-12 事故：gen_reallog_rule.js 按人工公式直写 bid_win_log（billable=1/is_test=0），
// export_reallog.js 的筛选条件正好是这两个，provenance 又写死 'real-db-reallog'，
// 于是规则合成数据冒充真实回流进了训练与准入闸门（reallog_v6 的 CTR 0.4505 是
// sigmoid 截距的产物，AUC 0.7629 贴着生成器上限 0.7641）。
//
// 本套件盯住三层链路，任何一层被改回去都要变红：
//   ① 写 → 生成器必须落 label_source 标记，且补不出列时拒绝写入
//   ② 导 → 导出必须按行透传，绝不再写死 real-db-reallog
//   ③ 门 → eval_harness 按留出集来源判定；model_gate 复核评估产物的 data_provenance
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const dataProv = require('../ml/data_provenance');
const gate = require('../ml/model_gate');

let pass = 0, fail = 0;
function check(name, fn) {
  try { const d = fn(); pass++; console.log('PASS ' + name + (d ? '  | ' + d : '')); }
  catch (e) { fail++; console.log('FAIL ' + name + ' → ' + e.message); }
}
async function checkAsync(name, fn) {
  try { const d = await fn(); pass++; console.log('PASS ' + name + (d ? '  | ' + d : '')); }
  catch (e) { fail++; console.log('FAIL ' + name + ' → ' + e.message); }
}
const src = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

// ── ① 标记归一：只有空标记（历史行）才默认真实，认不出来的一律不可信 ──────────
check('rule-synth → rule-synthetic', () =>
  assert.strictEqual(dataProv.provenanceOf('rule-synth'), 'rule-synthetic'));
check('空标记 → real-db-reallog（历史行兼容）', () =>
  assert.strictEqual(dataProv.provenanceOf(''), 'real-db-reallog'));
check('认不出的标记 → unknown（不回落真实）', () =>
  assert.strictEqual(dataProv.provenanceOf('whatever'), 'unknown'));
check('isTrusted 只认真实回流', () => {
  assert.strictEqual(dataProv.isTrusted('real-db-reallog'), true);
  assert.strictEqual(dataProv.isTrusted('rule-synthetic'), false);
  assert.strictEqual(dataProv.isTrusted('unknown'), false);
  assert.strictEqual(dataProv.isTrusted('synthetic'), false);
});

// ── ② 生成器：必须打标记，且补不出列时 fail-closed ───────────────────────────
const gen = src('gen_reallog_rule.js');
check('生成器 INSERT 带 label_source 列', () =>
  assert.ok(/req_id,billable,is_test,label_source\) VALUES/.test(gen), '缺 label_source 列'));
check('生成器逐行写入 RULE_MARKER', () =>
  assert.ok(/dataProv\.RULE_MARKER/.test(gen), '行数据里没有来源标记'));
check('生成器补不出标记列时拒绝写入', () =>
  assert.ok(/拒绝写入无来源标记的合成回流[\s\S]{0,120}process\.exit\(3\)/.test(gen),
    '缺少 fail-closed 分支'));

// ── ③ 导出：按行透传，不再写死 ───────────────────────────────────────────────
const exp = src('export_reallog.js');
check('导出不再写死 real-db-reallog', () =>
  assert.ok(!/censored, 'real-db-reallog'/.test(exp), '仍然硬编码 provenance'));
check('导出按 label_source 逐行取来源', () => {
  assert.ok(/dataProv\.provenanceOf\(/.test(exp), '未调用 provenanceOf');
  assert.ok(/markerSel/.test(exp), 'SELECT 未接入标记列');
});
check('导出对不可信行给出告警', () =>
  assert.ok(/不得用于「模型变强」的结论/.test(exp), '缺少不可信来源告警'));

// ── ④ 闸门：评估侧读数据来源，准入侧复核 ─────────────────────────────────────
const ev = src('eval_harness.js');
check('eval_harness 扫描留出集来源', () => {
  assert.ok(/dataProv\.scanCsv\(FILE\)/.test(ev), '未扫描 CSV');
  assert.ok(/留出集来源 = real-db-reallog/.test(ev), '缺少数据来源门槛');
  assert.ok(/data_provenance: dataProvLabel/.test(ev), '评估产物未落 data_provenance');
});
const gm = src('ml/model_gate.js');
check('model_gate 复核评估产物来源', () => {
  assert.ok(/checkDataProvenance\(ev\)/.test(gm), 'admit 未复核 data_provenance');
  assert.ok(/EVAL_DATA_PROVENANCE_NOT_TRUSTED/.test(gm), '缺少拒绝码');
});
check('checkDataProvenance：合成数据一律拒绝', () => {
  const bad = gate.checkDataProvenance({ data_provenance: 'rule-synthetic' });
  assert.strictEqual(bad.ok, false);
  assert.strictEqual(bad.code, 'EVAL_DATA_PROVENANCE_NOT_TRUSTED');
});
check('checkDataProvenance：真实回流放行', () => {
  const good = gate.checkDataProvenance({ data_provenance: 'real-db-reallog' });
  assert.strictEqual(good.ok, true);
  assert.strictEqual(good.code, 'OK');
});
check('checkDataProvenance：缺字段不默认放行', () =>
  assert.strictEqual(gate.checkDataProvenance({}).code, 'EVAL_NO_DATA_PROVENANCE'));

// ── ⑤ CSV 扫描：真实 / 合成 / 无列 三种判定 ──────────────────────────────────
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'prov-'));
const write = (name, body) => { const p = path.join(tmp, name); fs.writeFileSync(p, body); return p; };
const trustedCsv = write('trusted.csv',
  'clicked,provenance\n1,real-db-reallog\n0,real-db-reallog\n1,\n');      // 空值=历史行
const ruleCsv = write('rule.csv',
  'clicked,provenance\n1,rule-synthetic\n0,rule-synthetic\n1,real-db-reallog\n');
const weirdCsv = write('weird.csv', 'clicked,provenance\n1,foo-bar\n');
const legacyCsv = write('legacy.csv', 'industry,goal,clicked\nx,y,1\nx,z,0\n');

(async () => {
  const a = await dataProv.scanCsv(trustedCsv);
  const b = await dataProv.scanCsv(ruleCsv);
  const c = await dataProv.scanCsv(weirdCsv);
  const d = await dataProv.scanCsv(legacyCsv);

  await checkAsync('真实回流文件判定 trusted（含空标记历史行）', () => {
    assert.strictEqual(a.status, 'trusted');
    assert.strictEqual(a.total, 3);
    assert.strictEqual(a.untrusted, 0);
  });
  await checkAsync('规则合成文件判定 untrusted 且指名 rule-synthetic', () => {
    assert.strictEqual(b.status, 'untrusted');
    assert.strictEqual(b.untrusted, 2);
    assert.strictEqual(b.dominant, 'rule-synthetic');
  });
  await checkAsync('未知标记判定 untrusted（不猜成真实）', () => {
    assert.strictEqual(c.status, 'untrusted');
    assert.strictEqual(c.dominant, 'unknown');
  });
  await checkAsync('没有 provenance 列判定 unverified（需显式放行）', () => {
    assert.strictEqual(d.status, 'unverified');
    assert.strictEqual(d.hasColumn, false);
  });

  try { fs.rmSync(tmp, { recursive: true, force: true }); } catch (e) {}

  console.log('\n===== 样本来源护栏 ' + pass + ' PASS / ' + fail + ' FAIL =====');
  process.exit(fail ? 1 : 0);
})();
