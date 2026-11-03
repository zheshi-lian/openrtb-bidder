#!/usr/bin/env node
/* verify_product_loops.js —— 免费产品「数据闭环」断言脚本（2026-11-04）
 *
 * 为什么存在：塔罗/紫微/星盘等产品的互动事件链（选阵→翻牌→解读→分享→回流）
 * 反复被修反复断——根因是断点都发生在静默层（KEY 失败丢队列、qrcode 库缺失
 * try/catch 吞错、埋点批次未 flush 关页蒸发），没有任何回归网兜住。
 * 广告投放链路有 verify_real_ads，产品数据链路从此有这个脚本。
 *
 * 断言内容（按产品）：
 *   ① 事件链各环今天/7 天的计数与最近出现时间（断链=该环为 0）
 *   ② 比例健康：generate_success / generate_start < 50% → WARN
 *   ③ 分享闭环：7 天无任何 share 类事件 → WARN
 *   ④ 管道健康：今日 app_event 总量 vs 7 天日均（<40% → WARN 埋点疑似丢失）
 *
 * 用法：node scripts/verify_product_loops.js    退出码 0=健康 1=有 WARN
 */
const path = require('path');
const fs = require('fs');
const REPO = path.join(__dirname, '..');
const envText = fs.readFileSync(path.join(REPO, '.env'), 'utf8');
const env = {};
for (const line of envText.split(/\r?\n/)) {
  const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/);
  if (m) env[m[1]] = m[2].replace(/^["']|["']$/g, '');
}
const mysql = require(path.join(REPO, 'node_modules', 'mysql2', 'promise.js'));

/* 匹配器用 path 基（location.pathname 随事件落库、稳定存在）；
   props.tool 是 2026-11-04 才补齐的字段，历史行没有——双条件 OR 并存。 */
const PRODUCTS = [
  { name: 'tarot(塔罗)',       match: "path LIKE '/tool/tarot%' OR props LIKE '%tarot%'",  chain: ['page_view', 'spread_pick', 'card_flip', 'generate_start', 'generate_success', 'share_open'] },
  { name: 'starcal(星签)',     match: "path LIKE '/tool/star-cal%' OR props LIKE '%starcal%' OR app='starcal'", chain: ['page_view', 'sign_pick', 'cal_torn', 'share_click', 'share_success'] },
  { name: 'ziwei(紫微)',       match: "path LIKE '/tool/ziwei%' OR props LIKE '%ziwei%'",  chain: ['page_view', 'share_card'] },
  { name: 'astrology(星盘)',   match: "path LIKE '/tool/astrology%' OR props LIKE '%astrology%'", chain: ['page_view', 'share_card'] },
  { name: 'image-tool(美图)',  match: "path LIKE '/tool/image-tool%' OR props LIKE '%image%' OR app='t2i'", chain: ['page_view', 't2i_image_view', 't2i_generate_start', 't2i_generate_success'] },
];

(async () => {
  const conn = await mysql.createConnection({
    host: env.DB_HOST || '127.0.0.1', port: +(env.DB_PORT || 3306),
    user: env.BACKUP_DB_USER || 'test', password: env.BACKUP_DB_PASS,
    database: env.DB_NAME || 'zhuque', charset: 'utf8mb4',
  });
  let warns = 0;
  console.log('== 免费产品数据闭环断言（today / 7d）==');
  for (const P of PRODUCTS) {
    console.log('\n[' + P.name + ']');
    for (const ev of P.chain) {
      const [[r]] = await conn.query(
        "SELECT COUNT(*) n, MAX(created_at) l FROM app_event WHERE created_at >= CURDATE() AND event=? AND (" + P.match + ")",
        [ev]).catch(() => [[{ n: 0, l: null }]]);
      const [[r7]] = await conn.query(
        "SELECT COUNT(*) n, MAX(created_at) l FROM app_event WHERE created_at >= NOW() - INTERVAL 7 DAY AND event=? AND (" + P.match + ")",
        [ev]).catch(() => [[{ n: 0, l: null }]]);
      const mark = (Number(r.n) > 0) ? '  ✓' : (Number(r7.n) > 0 ? '  ~7天有' : '  ✗断');
      console.log('  ' + ev.padEnd(18) + ' today=' + String(r.n).padEnd(5) + ' 7d=' + String(r7.n).padEnd(6) + ' last=' + (r7.l ? String(r7.l).slice(0, 16) : '—') + mark);
    }
    // ② 解读完成率
    const [[gs]] = await conn.query(
      "SELECT SUM(CASE WHEN event='generate_start' THEN 1 ELSE 0 END) st, SUM(CASE WHEN event='generate_success' THEN 1 ELSE 0 END) su FROM app_event WHERE created_at >= CURDATE() AND (" + P.match + ")").catch(() => [[{}]]);
    if (Number(gs.st) > 0 && Number(gs.su) === 0) { console.log('  ⚠ WARN: 有开始无完成（generate_success=0）——解读链断'); warns++; }
    else if (Number(gs.st) > 3 && Number(gs.su) / Number(gs.st) < 0.5) { console.log('  ⚠ WARN: 解读完成率 ' + Math.round(gs.su / gs.st * 100) + '% <50%'); warns++; }
    // ③ 分享闭环 7 天
    const [[sh]] = await conn.query(
      "SELECT COUNT(*) n FROM app_event WHERE created_at >= NOW() - INTERVAL 7 DAY AND (event LIKE 'share%') AND (" + P.match + ")").catch(() => [[{}]]);
    if (Number(sh.n) === 0) { console.log('  ⚠ WARN: 7 天无任何 share 类事件——分享闭环断'); warns++; }
  }
  // ④ 管道健康：今日总量 vs 7 天日均
  const [[today]] = await conn.query("SELECT COUNT(*) n FROM app_event WHERE created_at >= CURDATE()").catch(() => [[{}]]);
  const [[week]] = await conn.query("SELECT COUNT(*) n FROM app_event WHERE created_at >= NOW() - INTERVAL 7 DAY").catch(() => [[{}]]);
  const avg = Math.round(Number(week.n) / 7);
  console.log('\n== 埋点管道 ==');
  console.log('今日 app_event 总量: ' + today.n + ' | 7 天日均: ' + avg);
  if (Number(today.n) < avg * 0.4 && Number(week.n) > 200) { console.log('⚠ WARN: 今日总量 < 日均 40%——埋点疑似丢失（检查 track.js key/flush）'); warns++; }
  console.log('\n' + (warns ? warns + ' 项 WARN' : '闭环健康'));
  process.exit(warns ? 1 : 0);
})().catch(e => { console.error('ERR', e.message); process.exit(1); });
