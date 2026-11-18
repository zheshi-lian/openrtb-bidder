#!/usr/bin/env node
// scripts/verify_win_log_insert_live.js —— 拿真 schema 验一遍胜出行 INSERT（不写任何真实数据）
// ─────────────────────────────────────────────────────────────────────────────
// 为什么要有这一层：verify_win_log_insert.js 用纯函数把「列数=值数、来源贴对行」数清楚了，
// 但它证明不了列名/列序/类型在真库里对得上（写了 23 个占位符、名字拼错一个，纯函数照样通过）。
// 这里用 CREATE TEMPORARY TABLE ... LIKE bid_win_log 造一张同构的临时表，
// 用同一段构造器真跑一次 INSERT，再把 label_source 逐行读回来核对，最后连接释放（临时表自动消失）。
// 全程不碰 bid_win_log 的任何真实行；DB 不可达时 SKIP 并 exit 0（它在 OPTIONAL 层）。
const assert = require('assert');
const mysql = require('mysql2/promise');
const W = require('../ml/win_log_insert');

let pass = 0, fail = 0;
function check(name, fn) {
  try { const d = fn(); pass++; console.log('PASS ' + name + (d ? '  | ' + d : '')); }
  catch (e) { fail++; console.log('FAIL ' + name + ' → ' + e.message); }
}

// 23 个业务列的真实形状（顺序与 WIN_COLS 一致）
function row(i, impId) {
  return [1000 + i, 2000 + i, impId, 'req-' + i, 16000 + i, 'dellai.xyz', '', '', null, 'au-1',
    'mobile', 'CN', 'banner', 'ios', 'iPhone', 'dev-' + i, 0, 1, 'prod-1', null, 'human', null, null];
}

(async () => {
  let conn;
  try {
    const pool = await mysql.createPool({
      host: process.env.DB_HOST || '127.0.0.1', port: Number(process.env.DB_PORT || 3306),
      user: process.env.DB_USER || 'test', password: process.env.DB_PASSWORD || 'test@fftime',
      database: process.env.DB_NAME || 'zhuque', waitForConnections: true, connectionLimit: 1,
      connectTimeout: 3000,
    });
    conn = await pool.getConnection();
    await conn.query('CREATE TEMPORARY TABLE tmp_win_like LIKE bid_win_log');
  } catch (e) {
    console.log('SKIP 真库 INSERT 验证（DB 不可达：' + (e && e.message) + '）');
    if (conn) try { conn.release(); } catch (e2) {}
    process.exit(0);
  }

  try {
    const rows = [row(1, 'lk-1'), row(2, 'lk-2'), row(3, 'lk-3')];
    const srcs = ['real-db-reallog', '', 'real-db-reallog'];   // 真实 / 演示 / 真实 混批
    const q = W.buildWinInsert(rows, srcs, true);
    const sql = q.sql.replace('INSERT INTO bid_win_log', 'INSERT INTO tmp_win_like');
    await conn.query(sql, q.params);

    const [got] = await conn.query('SELECT imp_id, label_source, price_micros FROM tmp_win_like ORDER BY id');
    check('真库接受这条 INSERT（23 列 + label_source，列名/列序/类型都对得上）', () => {
      assert.strictEqual(got.length, 3, '落库行数 ' + got.length);
      return got.length + ' 行';
    });
    check('来源逐行落对位置（真实/演示混批不串行）', () => {
      const map = {};
      for (const r of got) map[String(r.imp_id)] = String(r.label_source == null ? '' : r.label_source);
      assert.deepStrictEqual(map, { 'lk-1': 'real-db-reallog', 'lk-2': '', 'lk-3': 'real-db-reallog' });
      return JSON.stringify(map);
    });
    check('业务列没被来源键挤位（price_micros 仍落在原值上）', () => {
      const r1 = got.find(r => String(r.imp_id) === 'lk-1');
      assert.strictEqual(Number(r1.price_micros), 16001);
    });
  } finally {
    // 临时表随连接释放自动消失；这里不写、不删任何真实数据
    try { conn.release(); } catch (e) {}
  }

  console.log('\n===== 真库 INSERT 验证 ' + pass + ' PASS / ' + fail + ' FAIL =====');
  process.exit(fail ? 1 : 0);
})().catch((e) => {
  console.error('FAIL 真库 INSERT 验证异常：' + (e && e.message));
  process.exit(1);
});
