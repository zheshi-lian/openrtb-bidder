'use strict';
// scripts/verify_win_log_insert.js —— 胜出行 INSERT 构造器的行为断言（纯本地，不连库）
// ─────────────────────────────────────────────────────────────────────────────
// 为什么要有这一条：这段代码两次出事都不是"想错"而是"数错"——
//   ① 23 列 vs 18 列的老生产者混批 → 整批参数错位，真实胜出行（含 nn_*_raw）连坐丢失；
//   ② 来源标记按整条语句一个常量 → 演示行与真实成交同批时，必然有一半行在撒谎。
// 这两类错误静态 grep 挡不住（"看起来都对"），也犯不上为它连一个真库，
// 只有真的把 SQL 和参数构造出来、逐个位置数一遍才行 —— 所以构造器抽成纯函数了。
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const W = require('../ml/win_log_insert');

const ROOT = path.join(__dirname, '..');
let pass = 0, fail = 0;
function check(name, fn) {
  try { const d = fn(); pass++; console.log('PASS ' + name + (d ? '  | ' + d : '')); }
  catch (e) { fail++; console.log('FAIL ' + name + ' → ' + e.message); }
}
const phCount = (sql) => (sql.match(/\?/g) || []).length;
const colsOf = (sql) => {
  const m = sql.match(/\(([^)]*)\)\s*VALUES/);
  return m ? m[1].split(',').map(s => s.trim()) : [];
};
const row = (i) => new Array(W.WIN_COLS_N).fill(0).map((_, k) => 'c' + k + '_' + i);
const items = [
  { row: row(0), source: 'real-db-reallog' },
  { row: row(1), source: '' },                    // 演示/自检：不标
  { row: row(2), source: 'real-db-reallog' },
];
const ROWS = items.map(x => x.row), SRCS = items.map(x => x.source);

check('不打标：23 列 / 23 个值、不带 label_source', () => {
  const q = W.buildWinInsert(ROWS, SRCS, false);
  assert.strictEqual(colsOf(q.sql).length, 23);
  assert.ok(!/label_source/.test(q.sql), '不该带来源列');
  assert.strictEqual(phCount(q.sql), 23 * 3, '占位符数应等于 23×行数');
  assert.strictEqual(q.params.length, 23 * 3);
  return '占位符=' + phCount(q.sql) + ' 参数=' + q.params.length;
});

check('打标：24 列 / 24 个值，占位符与参数严格相等', () => {
  const q = W.buildWinInsert(ROWS, SRCS, true);
  const cols = colsOf(q.sql);
  assert.strictEqual(cols.length, 24);
  assert.strictEqual(cols[23], 'label_source');
  assert.strictEqual(phCount(q.sql), 24 * 3);
  assert.strictEqual(q.params.length, 24 * 3);
  return 'cols=24 values=' + q.params.length;
});

check('来源落在各自那一行（真实/演示混批不会串行）', () => {
  const q = W.buildWinInsert(ROWS, SRCS, true);
  const labels = [0, 1, 2].map(i => q.params[i * 24 + 23]);
  assert.deepStrictEqual(labels, ['real-db-reallog', '', 'real-db-reallog']);
  for (let i = 0; i < 3; i++) assert.strictEqual(q.params[i * 24 + 2], 'c2_' + i, '业务列错位');
  return JSON.stringify(labels);
});

check('畸形行被丢弃后，来源仍贴在正确的行上（下标不错位）', () => {
  const short = { row: new Array(18).fill('x'), source: 'real-db-reallog' };   // 老生产者的 18 列行
  const p = W.packWin([items[0], short, items[1]]);
  assert.strictEqual(p.dropped, 1);
  assert.strictEqual(p.rows.length, 2);
  assert.deepStrictEqual(p.srcs, ['real-db-reallog', '']);
  const q = W.buildWinInsert(p.rows, p.srcs, true);
  assert.strictEqual(q.params[0 * 24 + 23], 'real-db-reallog');
  assert.strictEqual(q.params[1 * 24 + 23], '');
  return 'dropped=1 保留 2 行，来源未错位';
});

check('缺省来源落成空标记（fail-closed，不猜真实）', () => {
  const p = W.packWin([{ row: row(0) }]);
  assert.deepStrictEqual(p.srcs, ['']);
  assert.strictEqual(W.buildWinInsert(p.rows, p.srcs, true).params[23], '');
});

check('请求行：6 列 / 6 个值，不带来源列', () => {
  const q = W.buildReqInsert([new Array(6).fill(1), new Array(6).fill(2)]);
  assert.strictEqual(colsOf(q.sql).length, 6);
  assert.strictEqual(phCount(q.sql), 12);
  assert.strictEqual(q.params.length, 12);
});

check('server.js 真的走这个构造器（不是留一份死代码）', () => {
  const s = fs.readFileSync(path.join(ROOT, 'server.js'), 'utf8');
  assert.ok(/require\('\.\/ml\/win_log_insert'\)/.test(s), '未引用构造器');
  assert.ok(/winInsert\.packWin\(/.test(s) && /winInsert\.buildWinInsert\(/.test(s), '仍在自建 SQL');
  return '唯一构造入口';
});

console.log('\n===== 胜出行 INSERT 构造器 ' + pass + ' PASS / ' + fail + ' FAIL =====');
process.exit(fail ? 1 : 0);
