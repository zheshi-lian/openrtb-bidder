/**
 * scripts/fix_real_loop_prereq.js —— 修复 verify_real_loop 的两个前置阻塞
 * ---------------------------------------------------------------
 * 阻塞一：mmp_configs 上有 UNIQUE KEY uk_router_token，而该列默认 ''。
 *   只要库里存在一条空令牌行，之后任何不带令牌的 INSERT 都会报
 *   `Duplicate entry '' for key 'mmp_configs.uk_router_token'` —— 也就是说
 *   【第二家客户保存 MMP 配置必然失败】。本脚本把空令牌行归一化为真实令牌；
 *   根因已在 server.js 的 /api/mmp/config 里修成"插入时自动生成令牌"。
 *
 * 阻塞二：自营广告主（AppLink 自营投放）余额为 0 → 三粒度闸门里"余额>0"不满足
 *   → 参拍不进去 / 扣不出钱，闭环回归必然红。
 *   这里走管理员代充接口（与历史做法一致），payment_ref 必填（线下凭证号），
 *   并明确写入 note 说明这是【记账】不是真钱（平台无支付网关）。
 *
 * 用法：
 *   node scripts/fix_real_loop_prereq.js            # 执行
 *   node scripts/fix_real_loop_prereq.js --dry      # 只看不改
 */
const path = require('path');
const ROOT = path.join(__dirname, '..');

// 必须先读 .env 再 require security：本项目多处口径依赖环境变量
try {
  const fs = require('fs');
  const envFile = path.join(ROOT, '.env');
  if (fs.existsSync(envFile)) {
    for (const line of fs.readFileSync(envFile, 'utf8').split(/\r?\n/)) {
      const m = /^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)\s*$/.exec(line);
      if (m && process.env[m[1]] === undefined) process.env[m[1]] = m[2].replace(/^["']|["']$/g, '');
    }
  }
} catch (e) { /* .env 缺失按默认值走 */ }

const mysql = require('mysql2/promise');
const crypto = require('crypto');
const security = require(path.join(ROOT, 'security.js'));

const A_ADV = 'AppLink 自营投放';
const FUND_CNY = Number(process.env.FUND_CNY || 3000);
const PAY_REF = 'DEMO-SELF-' + new Date().toISOString().slice(0, 10).replace(/-/g, '');
const BASE = process.env.BASE || 'http://127.0.0.1:8080';
const DRY = process.argv.includes('--dry');
const NO_FUND = process.argv.includes('--no-fund');  // 只修数据不动账（余额已够时用它，避免多余记账流水）

(async () => {
  const pool = mysql.createPool({
    host: process.env.DB_HOST || '127.0.0.1', port: Number(process.env.DB_PORT || 3306),
    user: process.env.DB_USER || 'test', password: process.env.DB_PASSWORD || 'test@fftime',
    database: process.env.DB_NAME || 'zhuque', connectionLimit: 4,
  });
  const token = security.issueToken({ username: 'admin', type: 'admin', scope: '*' });

  console.log('=== ① 空 router_token 归一化 ===');
  const [empties] = await pool.query("SELECT id,advertiser,provider FROM mmp_configs WHERE router_token=''");
  console.log('  空令牌行数：' + empties.length + (empties.length ? '（' + empties.map(r => r.advertiser + '/' + r.provider).join('、') + '）' : ''));
  if (!DRY && empties.length) {
    for (const r of empties) {
      const tk = 'rt_' + crypto.randomBytes(16).toString('hex');
      await pool.query('UPDATE mmp_configs SET router_token=? WHERE id=?', [tk, r.id]);
      console.log('  已补发令牌 id=' + r.id + ' → ' + tk.slice(0, 14) + '…');
    }
  } else if (DRY) {
    console.log('  --dry：不改动');
  }

  console.log('\n=== ② 自营主体余额 ===');
  const [[before]] = await pool.query('SELECT balance_micros FROM adv_balance WHERE advertiser=?', [A_ADV]);
  const beforeCny = Number((before && before.balance_micros) || 0) / 1e6;
  console.log('  充值前：¥' + beforeCny.toFixed(4));
  if (NO_FUND) {
    console.log('  --no-fund：跳过充值');
  } else if (!DRY) {
    const r = await fetch(BASE + '/api/advertiser/recharge', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + token },
      body: JSON.stringify({
        advertiser: A_ADV, amount_cny: FUND_CNY, payment_ref: PAY_REF,
        note: '自营演示主体记账充值（用于真实扣费闭环回归）。平台无支付网关，此金额为内部记账，非真实资金。',
      }),
    });
    const j = await r.json().catch(() => ({}));
    console.log('  充值接口：' + r.status + ' ' + JSON.stringify(j).slice(0, 200));
    const [[after]] = await pool.query('SELECT balance_micros FROM adv_balance WHERE advertiser=?', [A_ADV]);
    console.log('  充值后：¥' + (Number((after && after.balance_micros) || 0) / 1e6).toFixed(4));
  }

  console.log('\n=== ③ 三粒度前置复核 ===');
  const [[pm]] = await pool.query("SELECT v FROM system_config WHERE k='platform_mode'");
  const [[acc]] = await pool.query("SELECT producing_mode,account_class FROM accounts WHERE type='advertiser' AND scope=?", [A_ADV]);
  const [camps] = await pool.query('SELECT COUNT(*) n, SUM(is_test=0) real_n, SUM(status=1) live FROM adv_campaign WHERE advertiser=?', [A_ADV]);
  console.log('  platform_mode=' + (pm && pm.v), '| producing=' + (acc && acc.producing_mode), '| class=' + (acc && acc.account_class));
  console.log('  自营计划：' + (camps[0] || {}).n + ' 个（在投 ' + (camps[0] || {}).live + '，非测试 ' + (camps[0] || {}).real_n + '）');

  await pool.end();
})().catch(e => { console.error('失败：', e.message); process.exit(1); });
