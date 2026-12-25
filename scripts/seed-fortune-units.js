#!/usr/bin/env node
/**
 * 楔子 A 每日运势专用广告单元种子（幂等，可重复执行）
 *
 * 做什么：
 *   1. 确保 apps 里有 fortune 应用（publisher=dellai.xyz；track.js 的
 *      resolveApp 也会自动注册，这里提前建好是为了让广告单元有归属应用）
 *   2. 确保 ad_units 里有「每日运势-原生位」(native) 与「每日运势-激励位」
 *      (rewarded) 两个专用单元，product_key=fortune，visible=1（boot 只下发
 *      visible=1 的单元）、review_status=approved、status=1
 *   3. 新建单元的 floor_cny/size/geo/network/bid_strategy 复制同形态塔罗单元
 *      的现值（没有塔罗单元则 floor=0），保证切到专用单元后填充口径不变
 *
 * 已存在的同名单元只做对齐更新（app_id/product_key/status/visible/review），
 * 不改 floor 等运营参数。跑完后 /api/publisher/boot 的 fortune_native /
 * fortune_deep_unlock placement 自动切到专用单元（routes_astro_relay.js
 * PLACEMENTS 的 hint 已指向新单元名，seed 前靠 fallbackHint 复用塔罗单元）。
 *
 * 用法（在源站、项目根目录，DB 环境变量与 server.js 一致）：
 *   node scripts/seed-fortune-units.js            # 执行
 *   node scripts/seed-fortune-units.js --dry-run  # 只查现状、打印计划，不写库
 * 可选环境变量：FORTUNE_PUBLISHER（默认 dellai.xyz）
 */
'use strict';

const fs = require('fs');
const path = require('path');
// 轻量读 .env（与 scripts/submit_search.js 同口径；不打印任何值）
try {
  const envTxt = fs.readFileSync(path.resolve(__dirname, '..', '.env'), 'utf8');
  envTxt.split(/\r?\n/).forEach((line) => {
    const m = line.match(/^([A-Z0-9_]+)=(.*)$/);
    if (m && process.env[m[1]] === undefined) process.env[m[1]] = m[2].trim();
  });
} catch (e) { /* 无 .env 时用进程环境变量 */ }

const mysql = require('mysql2/promise');

const PUBLISHER = process.env.FORTUNE_PUBLISHER || 'dellai.xyz';
const DRY_RUN = process.argv.includes('--dry-run');

const UNITS = [
  { name: '每日运势-原生位', format: 'native', copyFromHint: '塔罗-原生位' },
  { name: '每日运势-激励位', format: 'rewarded', copyFromHint: '塔罗-激励位' },
];

function genAdUnitId() {
  return 'au_' + Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
}

async function main() {
  const conn = await mysql.createConnection({
    host: process.env.DB_HOST || '127.0.0.1',
    port: Number(process.env.DB_PORT) || 3306,
    user: process.env.DB_USER || 'test',          // 与 server.js 同口径
    password: process.env.DB_PASSWORD || '',      // 只从环境/.env 读，不写死
    database: process.env.DB_NAME || 'zhuque',
  });
  try {
    const [[pub]] = await conn.query('SELECT domain FROM publishers WHERE domain=?', [PUBLISHER]);
    if (!pub) throw new Error(`publishers 里没有 ${PUBLISHER}，先确认 FORTUNE_PUBLISHER 是否正确`);

    // 1) fortune 应用（与 routes_product_events.js resolveApp 同口径）
    let [[appRow]] = await conn.query(
      'SELECT id,name FROM apps WHERE publisher=? AND name=? LIMIT 1', [PUBLISHER, 'fortune']);
    if (!appRow) {
      if (DRY_RUN) {
        console.log('[dry-run] 将创建应用 fortune（platform=web, bundle=' + PUBLISHER + ':fortune）');
        appRow = { id: 0, name: 'fortune' };
      } else {
        const [r] = await conn.query(
          "INSERT INTO apps (publisher,platform,bundle,name,status) VALUES (?,'web',?,'fortune',1)",
          [PUBLISHER, PUBLISHER + ':fortune']);
        appRow = { id: r.insertId, name: 'fortune' };
        console.log('[app] 已创建 fortune 应用 id=' + appRow.id);
      }
    } else {
      console.log('[app] fortune 应用已存在 id=' + appRow.id);
    }

    // 2) 两个专用单元
    for (const u of UNITS) {
      const [[existing]] = await conn.query(
        'SELECT ad_unit_id,name,format,floor_cny,product_key,visible,review_status,status,app_id FROM ad_units WHERE publisher=? AND name=? LIMIT 1',
        [PUBLISHER, u.name]);
      if (existing) {
        console.log(`[unit] ${u.name} 已存在 ${existing.ad_unit_id} floor=${existing.floor_cny} pk=${existing.product_key || '(空)'}`);
        if (!DRY_RUN) {
          await conn.query(
            "UPDATE ad_units SET app_id=?, product_key='fortune', status=1, visible=1, review_status='approved' WHERE ad_unit_id=?",
            [appRow.id, existing.ad_unit_id]);
          console.log('       已对齐 app_id/product_key/status/visible/review（floor 未动）');
        }
        continue;
      }
      // 复制同形态塔罗单元的运营参数，保证填充口径不变
      const [[src]] = await conn.query(
        'SELECT floor_cny,size,geo,network,bid_strategy,freq_cap,freq_window_hours FROM ad_units WHERE publisher=? AND format=? AND name LIKE ? ORDER BY id DESC LIMIT 1',
        [PUBLISHER, u.format, '%' + u.copyFromHint + '%']);
      const floor = src ? Number(src.floor_cny) || 0 : 0;
      if (DRY_RUN) {
        console.log(`[dry-run] 将创建 ${u.name} (${u.format}) floor=${floor}` +
          (src ? `（复制自「${u.copyFromHint}」）` : '（无塔罗单元可复制，floor=0）'));
        continue;
      }
      const adUnitId = genAdUnitId();
      await conn.query(
        `INSERT INTO ad_units
           (ad_unit_id,publisher,app_id,name,format,floor_cny,status,freq_cap,freq_window_hours,
            refresh_interval,size,network,geo,bid_strategy,waterfall_priority,review_status,
            source,visible,created_by,video_mute,video_autoplay,product_key)
         VALUES (?,?,?,?,?,?,1,?,?,0,?,?,?,?,1,'approved','seed',1,'wedge-a-seed',1,0,'fortune')`,
        [adUnitId, PUBLISHER, appRow.id, u.name, u.format, floor,
         src ? Number(src.freq_cap) || 0 : 0,
         src ? Number(src.freq_window_hours) || 24 : 24,
         src ? String(src.size || '') : '',
         src ? String(src.network || 'bidding') : 'bidding',
         src ? String(src.geo || '') : '',
         src ? String(src.bid_strategy || 'bidding') : 'bidding']);
      console.log(`[unit] 已创建 ${u.name} ${adUnitId} floor=${floor}`);
    }
    console.log(DRY_RUN ? '[done] dry-run，未写库' : '[done] 完成。boot 缓存 30 秒后 fortune placement 自动切到专用单元');
  } finally {
    await conn.end();
  }
}

main().catch((err) => {
  console.error('[error]', err.message);
  process.exit(1);
});
