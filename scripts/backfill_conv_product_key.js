#!/usr/bin/env node
'use strict';
/**
 * backfill_conv_product_key.js —— 历史转化按 imp_id 精确回填 product_key
 * ---------------------------------------------------------------------------
 * 背景（2026-11-08）：product_key 随胜出行继承到 conv_log 的接线只作用于【新】转化，
 * 存量行的 product_key 仍为空 → 同一张表里「有产品归因 / 无产品归因」两种口径并存，
 * 按产品拆分转化与跨产品矩阵会漏掉历史数据。
 *
 * 纪律：
 *  · 只按 imp_id 命中胜出行的【非空】product_key 回填，绝不按 publisher / 域名猜产品；
 *  · 只填空值，已有值一律不动（幂等，重复执行 affectedRows=0）；
 *  · 只处理 type='conversion'（与写入侧 insertConversion 同口径，click 行不制造第二套口径）；
 *  · 默认只读预览，APPLY=1 才写库。
 *
 * 用法: node scripts/backfill_conv_product_key.js
 *       APPLY=1 node scripts/backfill_conv_product_key.js
 */
const fs = require('fs');
const path = require('path');
const envPath = path.join(__dirname, '..', '.env');
if (fs.existsSync(envPath)) fs.readFileSync(envPath, 'utf8').split('\n').forEach(l => {
  const m = l.match(/^\s*([\w.-]+)\s*=\s*(.*)\s*$/);
  if (m) process.env[m[1]] = m[2].replace(/^["']|["']$/g, '');
});
const mysql = require('mysql2/promise');
const convLog = require('../conv_log_schema');

const APPLY = process.env.APPLY === '1';
// 派生表先按 imp_id 聚合：bid_win_log 可能因重放存在同 imp 多行，MAX 保证取值确定，
// 且不会让 UPDATE JOIN 在多行匹配时任取一行（结果随执行计划漂移）。
const SOURCE = `SELECT imp_id, MAX(product_key) pk FROM bid_win_log
                 WHERE COALESCE(product_key,'') <> '' GROUP BY imp_id`;

(async () => {
  const pool = mysql.createPool({
    host: process.env.DB_HOST || '127.0.0.1', port: Number(process.env.DB_PORT || 3306),
    user: process.env.DB_USER || 'test', password: process.env.DB_PASSWORD || 'test@fftime',
    database: process.env.DB_NAME || 'zhuque', connectionLimit: 4,
  });
  try {
    const sch = await convLog.ensure(pool);
    console.log('conv_log 列检查：' + (sch.added.length ? '补列 ' + sch.added.join(', ') : '已齐'));

    const [[cnt]] = await pool.query(
      `SELECT COUNT(*) n FROM conv_log c JOIN (${SOURCE}) w ON w.imp_id = c.imp_id
        WHERE c.type='conversion' AND COALESCE(c.product_key,'') = ''`);
    const need = Number(cnt && cnt.n) || 0;
    console.log('可精确回填的转化行 = ' + need + '（imp_id 命中胜出行且胜出行 product_key 非空）');

    const [byKey] = await pool.query(
      `SELECT w.pk product_key, COUNT(*) n, MIN(c.created_at) first_at, MAX(c.created_at) last_at
         FROM conv_log c JOIN (${SOURCE}) w ON w.imp_id = c.imp_id
        WHERE c.type='conversion' AND COALESCE(c.product_key,'') = ''
        GROUP BY w.pk ORDER BY n DESC LIMIT 20`);
    for (const r of byKey || []) {
      console.log('  ' + String(r.product_key).padEnd(28) + ' ' + String(r.n).padStart(7) + ' 行  '
        + String(r.first_at).slice(0, 10) + ' ~ ' + String(r.last_at).slice(0, 10));
    }

    const [[orphan]] = await pool.query(
      `SELECT COUNT(*) n FROM conv_log c
         LEFT JOIN bid_win_log w ON w.imp_id = c.imp_id
        WHERE c.type='conversion' AND COALESCE(c.product_key,'') = '' AND w.imp_id IS NULL`);
    console.log('无胜出行可对齐（保持空，不猜产品）= ' + (Number(orphan && orphan.n) || 0) + ' 行');

    if (!APPLY) { console.log('\nDRY RUN（APPLY=1 才写入）'); return; }
    const [r] = await pool.query(
      `UPDATE conv_log c JOIN (${SOURCE}) w ON w.imp_id = c.imp_id
          SET c.product_key = w.pk
        WHERE c.type='conversion' AND COALESCE(c.product_key,'') = ''`);
    console.log('\n已回填 ' + (Number(r && r.affectedRows) || 0) + ' 行');

    const [[left]] = await pool.query(
      `SELECT COUNT(*) n FROM conv_log c JOIN (${SOURCE}) w ON w.imp_id = c.imp_id
        WHERE c.type='conversion' AND COALESCE(c.product_key,'') = ''`);
    console.log('复核：仍为空但可对齐 = ' + (Number(left && left.n) || 0) + ' 行（应为 0；再跑一次应幂等）');
  } catch (e) {
    console.error('FATAL ' + e.message);
    process.exitCode = 1;
  } finally {
    await pool.end();
  }
})();
