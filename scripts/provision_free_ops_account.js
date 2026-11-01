#!/usr/bin/env node
/**
 * provision_free_ops_account.js —— 补建「免费产品运营」广告主授权行（幂等，可复跑）
 * ---------------------------------------------------------------------------
 * 起因（2026-11-02 verify_real_loop 扣费=0 定界）：
 *   核心自营 REAL 计划 #178/179/180/182（写作助手/家庭作业本/文生视频/XHS钩子）的
 *   advertiser = '免费产品运营'，adv_balance 里有独立充值（¥150），但 accounts 表
 *   从未建过 scope='免费产品运营' 的授权行 → 三粒度判定 getAccountProducingMode
 *   查无此行 → account_not_authorized → 计费闸门拒扣：win 行真实落库、账本 charge=0。
 *   （侧证：该 scope 名下四条计划自创建起累计扣费 ¥0，而同系的 免费产品自营/增长 正常计费。）
 *
 * 修复：INSERT 授权壳账号（producing_mode=1, account_class='A_internal'）。
 *   pass_hash = 随机 64hex 的 scrypt 哈希 —— 格式合法但无人知晓口令，仅作授权/计费主体，
 *   不用于登录（登录走 adv-ops 命名也刻意不对外）。
 *
 * 用法：node scripts/provision_free_ops_account.js        （幂等：已存在即跳过）
 * 验证：node verify_real_loop.js  →  ④ 账本扣费>0 且 赢家余额 Δ=charge
 */
'use strict';
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
process.env.NODE_ENV = process.env.NODE_ENV || 'development';
const _ep = path.join(__dirname, '..', '.env');
if (fs.existsSync(_ep)) {
  for (const line of fs.readFileSync(_ep, 'utf8').split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)\s*$/);
    if (!m || line.trim().startsWith('#')) continue;
    if (process.env[m[1]] === undefined) process.env[m[1]] = m[2].replace(/^["']|["']$/g, '');
  }
}
const mysql = require('mysql2/promise');
const security = require('../security');

const SCOPE = '免费产品运营';
const USERNAME = 'adv-ops@dellai.xyz';

(async () => {
  const pool = await mysql.createPool({
    host: process.env.DB_HOST || '127.0.0.1', port: +(process.env.DB_PORT || 3306),
    user: process.env.DB_USER || 'test', password: process.env.DB_PASSWORD || 'test@fftime',
    database: process.env.DB_NAME || 'zhuque', connectionLimit: 3,
  });
  const [[dup]] = await pool.query("SELECT id,username,producing_mode,status FROM accounts WHERE type='advertiser' AND scope=?", [SCOPE]);
  if (dup) {
    console.log('[provision] 已存在授权行，跳过：', JSON.stringify(dup));
    const okAuth = Number(dup.producing_mode) === 1 && Number(dup.status) === 1;
    console.log('[provision] 授权判定 =', okAuth ? '✅' : '⚠️ 存在但未授权/停用（人工核查）');
    await pool.end();
    process.exit(okAuth ? 0 : 1);
  }
  const hash = security.hashPwd(crypto.randomBytes(32).toString('hex')); // 随机口令：无人知晓
  let code = null;
  for (let i = 0; i < 5; i++) {
    const c = 'ADV-' + crypto.randomBytes(4).toString('hex').toUpperCase().slice(0, 6);
    const [[x]] = await pool.query('SELECT id FROM accounts WHERE account_code=?', [c]);
    if (!x) { code = c; break; }
  }
  const [r] = await pool.query(
    "INSERT INTO accounts (type,username,pass_hash,scope,display,status,created_by,email_verified," +
    "producing_mode,account_class,account_code,reg_utm_source,reg_utm_medium,reg_utm_campaign," +
    "reg_utm_term,reg_utm_content,reg_landing,reg_ref,reg_ts) " +
    "VALUES ('advertiser',?,?,'免费产品运营','免费产品运营',1,'admin',1,1,'A_internal',?,'','','','','','','',0)",
    [USERNAME, hash, code]);
  const [[chk]] = await pool.query("SELECT id,username,scope,producing_mode,status,account_class FROM accounts WHERE id=?", [r.insertId]);
  console.log('[provision] 已插入授权壳账号:', JSON.stringify(chk), 'account_code=' + code);
  console.log('[provision] 后续：node verify_real_loop.js 应 ④ 账本扣费>0 且余额 Δ=charge（18/18）');
  await pool.end();
})().catch(e => { console.error('[provision] ERR', e.message); process.exit(1); });
