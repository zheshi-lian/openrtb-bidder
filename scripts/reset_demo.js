#!/usr/bin/env node
/**
 * 演示环境重置：清空历史数据 → 建一套干净的演示计划与素材 → 供 seed_demo_data.js 生成基线指标。
 *
 * 保留：public/uploads 下的媒体文件（尤其激励视频 demo-trailer.mp4）——本脚本【不碰任何文件】，只操作数据库。
 * 被清空的流水/主体表：bid_win_log、conv_log、adv_ledger、daily_spend、creatives、adv_campaign。
 *
 * 用法：
 *   node scripts/reset_demo.js            # 预演（只打印将删除多少、将创建什么）
 *   node scripts/reset_demo.js --apply    # 真正执行
 */
'use strict';
try {
  const fs = require('fs'), path = require('path');
  const p = path.join(__dirname, '..', '.env');
  if (fs.existsSync(p)) {
    fs.readFileSync(p, 'utf8').split(/\r?\n/).forEach(function (line) {
      const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/);
      if (m && process.env[m[1]] === undefined) process.env[m[1]] = m[2].replace(/^['"]|['"]$/g, '');
    });
  }
} catch (e) {}
const mysql = require('mysql2/promise');
const APPLY = process.argv.includes('--apply');

const pool = mysql.createPool({
  host: process.env.DB_HOST || '127.0.0.1', port: Number(process.env.DB_PORT || 3306),
  user: process.env.DB_USER || 'test', password: process.env.DB_PASSWORD || 'test@fftime',
  database: process.env.DB_NAME || 'zhuque', connectionLimit: 5, charset: 'utf8mb4',
});

const FLUSH = ['bid_win_log', 'conv_log', 'adv_ledger', 'daily_spend', 'creatives', 'adv_campaign'];

async function has(t) {
  try { const [r] = await pool.query('SHOW COLUMNS FROM ??', [t]); return r.map(x => x.Field); }
  catch (e) { return null; }
}
const pick = (want, have) => want.filter(c => have.includes(c));

async function main() {
  // ── 1. 统计待删 ──
  console.log('=== 待清空 ===');
  for (const t of FLUSH) {
    const c = await has(t);
    if (!c) { console.log(`  ${t}: 表不存在，跳过`); continue; }
    const [[n]] = await pool.query('SELECT COUNT(*) n FROM ??', [t]);
    console.log(`  ${t}: ${n.n} 行`);
  }

  // ── 2. 选演示广告主（优先复用库里已有广告主账号，保证能登录看数）──
  let advs = [];
  try {
    const [rows] = await pool.query("SELECT username FROM accounts WHERE type='advertiser' AND COALESCE(status,1)=1 ORDER BY id LIMIT 3");
    advs = rows.map(r => r.username).filter(Boolean);
  } catch (e) {}
  if (!advs.length) advs = ['demo_advertiser'];
  console.log('\n=== 演示广告主 ===\n  ' + advs.join(' / '));

  const campCols = await has('adv_campaign') || [];
  const creaCols = await has('creatives') || [];

  // 演示计划：覆盖 CPM / CPA / ROAS 三种出价目标，全部已审核通过 + 有预算
  const plans = [
    { name: '演示·游戏买量-CPM', advertiser: advs[0], goal_type: 'CPM', target_cpm_micros: 6000000, budget_micros: 50000000000, app_category: 'game' },
    { name: '演示·电商转化-CPA', advertiser: advs[0], goal_type: 'CPA', target_cpa_micros: 15000000, budget_micros: 40000000000, app_category: 'ecommerce' },
    { name: '演示·工具类-ROAS', advertiser: advs[1] || advs[0], goal_type: 'ROAS', target_roas: 2.2, budget_micros: 30000000000, app_category: 'tools' },
    { name: '演示·品牌曝光-CPM', advertiser: advs[2] || advs[0], goal_type: 'CPM', target_cpm_micros: 8000000, budget_micros: 20000000000, app_category: 'game' },
  ];

  console.log('\n=== 将创建 ===\n  广告计划 ' + plans.length + ' 条（已审核通过 / 有预算）');
  console.log('  素材 4 条（横幅 / 原生 / 激励视频[复用 demo-trailer.mp4] / 开屏）');

  if (!APPLY) { console.log('\n[DRY-RUN] 未改动任何数据。确认后加 --apply。'); await pool.end(); return; }

  // ── 3. 清空 ──
  for (const t of FLUSH) {
    if (!(await has(t))) continue;
    const [r] = await pool.query('DELETE FROM ??', [t]);
    console.log(`[已清空] ${t} -${r.affectedRows}`);
  }

  // ── 4. 建计划 ──
  const campWant = ['name', 'advertiser', 'goal_type', 'target_cpm_micros', 'target_cpa_micros', 'target_roas',
    'budget_micros', 'app_category', 'status', 'review_status', 'is_test', 'country', 'landing_url', 'creative_html'];
  const cc = pick(campWant, campCols);
  const ids = [];
  for (const p0 of plans) {
    const row = Object.assign({ status: 1, review_status: 'approved', is_test: 0, country: 'CN',
      landing_url: 'https://dellai.xyz/', creative_html: '<div>demo</div>' }, p0);
    const names = cc.filter(k => row[k] !== undefined);
    const [r] = await pool.query(
      'INSERT INTO adv_campaign (' + names.join(',') + ') VALUES (' + names.map(() => '?').join(',') + ')',
      names.map(k => row[k]));
    ids.push(r.insertId);
  }
  console.log('[已创建] 广告计划 id=' + ids.join(','));

  // ── 5. 建素材（含复用保留的激励视频 mp4）──
  const creaWant = ['advertiser', 'campaign_id', 'format', 'type', 'title', 'content', 'media_url',
    'creative_status', 'width', 'height', 'landing_url'];
  const rc = pick(creaWant, creaCols);
  const creas = [
    { advertiser: plans[0].advertiser, campaign_id: ids[0], format: 'banner', type: 'html', title: '演示横幅 320x50', content: '<div style="padding:12px;background:#0b1020;color:#e8eefc">演示横幅素材</div>', width: 320, height: 50 },
    { advertiser: plans[0].advertiser, campaign_id: ids[0], format: 'native', type: 'html', title: '演示原生信息流', content: '<div style="padding:12px;color:#e8eefc">演示原生素材</div>', width: 360, height: 120 },
    // 激励视频：复用 uploads 里保留的 mp4（本脚本不删除任何文件）
    { advertiser: plans[0].advertiser, campaign_id: ids[0], format: 'rewarded', type: 'video', title: '激励视频（保留素材）', media_url: '/uploads/demo-trailer.mp4', width: 1080, height: 1920 },
    { advertiser: plans[1].advertiser, campaign_id: ids[1], format: 'interstitial', type: 'html', title: '演示开屏', content: '<div style="padding:20px;color:#e8eefc">演示开屏素材</div>', width: 1080, height: 1920 },
  ];
  for (const c0 of creas) {
    const row = Object.assign({ creative_status: 'approved', landing_url: 'https://dellai.xyz/' }, c0);
    const names = rc.filter(k => row[k] !== undefined);
    await pool.query(
      'INSERT INTO creatives (' + names.join(',') + ') VALUES (' + names.map(() => '?').join(',') + ')',
      names.map(k => row[k]));
  }
  console.log('[已创建] 素材 ' + creas.length + ' 条（含激励视频，复用 /uploads/demo-trailer.mp4）');
  console.log('\n下一步：node scripts/seed_demo_data.js --apply   ← 生成行业基线指标');
  await pool.end();
}
main().catch(async e => { console.error('[失败]', e.message); try { await pool.end(); } catch (_) {} process.exit(1); });
