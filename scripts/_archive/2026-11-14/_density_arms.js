'use strict';
// _density_arms.js —— 单品类打密度·臂级验收表（2026-11-04）
//
// 验收口径（用户裁定）：星座品类 4 支真片 × 2 种互动玩法 × 2+ 版位跑成 8-16 个臂，
// 每臂 ≥300 曝光 / ≥50 转化，能出一张"哪个素材/玩法/出价赢"的表，且 CVR 置信区间不重叠。
//
// 臂的编码（零新增基建，全部从既有事实表推导）：
//   臂 = 计划(出价档) × 素材 × 玩法(creative.format: rewarded 视频 / rw_interactive 互动) × 版位(ad_units)
//   曝光/消耗 ← bid_win_log(billable=1)；点击/转化 ← conv_log 按 imp_id 归因；
//   玩法内素材分配 ← creativeAb Thompson + fair 权重（欠投素材自动升权 → 强制探索到配额）。
//
// 用法：
//   node _density_arms.js                          # 默认 30 天 / 星座两玩法 / 300曝光·50转化 配额线
//   node _density_arms.js --days 7 --min-imps 50 --min-conv 5   # 短窗复核
//   node _density_arms.js --all-formats            # 放开到全部形态

const fs = require('fs'), path = require('path');
for (const line of fs.readFileSync(path.join(__dirname, '.env'), 'utf8').split(/\r?\n/)) {
  const m = line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)\s*$/);
  if (m && process.env[m[1]] === undefined) process.env[m[1]] = m[2];
}
const mysql = require('mysql2/promise');

const args = process.argv.slice(2);
const argOf = (k, d) => { const i = args.indexOf(k); return i >= 0 && args[i + 1] ? args[i + 1] : d; };
const DAYS = Number(argOf('--days', 30));
const MIN_IMPS = Number(argOf('--min-imps', 300));
const MIN_CONV = Number(argOf('--min-conv', 50));
const ALL_FMT = args.includes('--all-formats');
const FORMATS = ALL_FMT ? null : ['rewarded', 'rw_interactive'];

function wilson(k, n, z = 1.96) {
  if (!n) return [0, 0];
  const p = k / n, d = 1 + z * z / n;
  const c = (p + z * z / (2 * n)) / d;
  const h = z * Math.sqrt(p * (1 - p) / n + z * z / (4 * n * n)) / d;
  return [Math.max(0, c - h), Math.min(1, c + h)];
}
const pct = (x) => (x * 100).toFixed(2) + '%';
const cny = (micros) => '¥' + (micros / 1e6).toFixed(2);

(async () => {
  const pool = mysql.createPool({
    host: process.env.DB_HOST, port: +process.env.DB_PORT || 3306,
    user: process.env.DB_USER, password: process.env.DB_PASSWORD, database: process.env.DB_NAME,
    connectionLimit: 3,
  });
  const fmtFilter = FORMATS ? 'AND c.format IN (' + FORMATS.map(() => '?').join(',') + ')' : '';
  const [rows] = await pool.query(
    `SELECT b.campaign_id cid, cam.name camp_name, cam.target_cpm_micros tgt,
            c.id crid, c.title, c.format cfmt,
            COALESCE(NULLIF(b.ad_unit_id,''),'(未上报)') unit, COALESCE(u.name,'') unit_name,
            COUNT(*) imps, SUM(b.price_micros) spend_micros,
            COALESCE(SUM(ck.n),0) clicks, COALESCE(SUM(cv.n),0) convs, COALESCE(SUM(cv.v),0) conv_value
     FROM bid_win_log b
     JOIN creatives c ON c.id = b.creative_id
     JOIN adv_campaign cam ON cam.id = b.campaign_id
     LEFT JOIN ad_units u ON u.ad_unit_id = b.ad_unit_id
     LEFT JOIN (SELECT imp_id, COUNT(*) n FROM conv_log WHERE type='click' AND imp_id<>'' GROUP BY imp_id) ck ON ck.imp_id = b.imp_id
     LEFT JOIN (SELECT imp_id, COUNT(*) n, SUM(amount) v FROM conv_log WHERE type='conversion' AND imp_id<>'' GROUP BY imp_id) cv ON cv.imp_id = b.imp_id
     WHERE b.created_at > NOW() - INTERVAL ? DAY AND b.billable = 1 AND b.is_test = 0 AND b.campaign_id > 0 AND b.creative_id > 0 ${fmtFilter}
     GROUP BY b.campaign_id, cam.name, cam.target_cpm_micros, c.id, c.title, c.format, unit, unit_name
     ORDER BY convs DESC, imps DESC`, FORMATS ? [DAYS, ...FORMATS] : [DAYS]);

  const arms = (rows || []).map(r => {
    const imps = Number(r.imps) || 0, clicks = Number(r.clicks) || 0, convs = Number(r.convs) || 0;
    const spend = Number(r.spend_micros) || 0, value = Number(r.conv_value) || 0;
    const [lo, hi] = wilson(convs, imps);
    return {
      cid: r.cid, camp: r.camp_name, tgtCpm: Number(r.tgt) || 0,
      crid: r.crid, title: String(r.title || '').slice(0, 22), cfmt: r.cfmt,
      unit: r.unit_name ? (String(r.unit) + '·' + r.unit_name) : String(r.unit),
      imps, clicks, convs, ctr: clicks / imps, cvr: convs / imps, lo, hi,
      ecpmCny: imps ? (spend / imps / 1000) : 0, spend, value,
      roas: spend > 0 ? (value * 1e6) / spend : 0,
      okImps: imps >= MIN_IMPS, okConv: convs >= MIN_CONV,
    };
  });

  const line = (a, isSummary) => '|' + [
    a.camp + ' @' + (a.tgtCpm / 1e6).toFixed(0) + '元',
    a.title, a.cfmt === 'rw_interactive' ? '互动' : (a.cfmt === 'rewarded' ? '视频' : a.cfmt),
    isSummary ? '—' : a.unit,
    a.imps, a.clicks, pct(a.ctr), a.convs, pct(a.cvr),
    pct(a.lo) + '~' + pct(a.hi),
    a.ecpmCny.toFixed(2), cny(a.value), a.roas.toFixed(2),
    (a.okImps ? '✓' : a.imps + '/' + MIN_IMPS) + '/' + (a.okConv ? '✓' : a.convs + '/' + MIN_CONV),
  ].join('|') + '|';

  const head = (isSummary) => '| 计划@出价 | 素材 | 玩法 | ' + (isSummary ? '' : '版位 | ') + '曝光 | 点击 | CTR | 转化 | CVR | CVR 95%CI | eCPM | 转化额 | ROAS | 配额(曝/转) |\n'
    + '|' + (isSummary ? '---|---|---|---|---|---|---|---|---|---|---|---|---|' : '---|---|---|---|---|---|---|---|---|---|---|---|---|---|');

  console.log('# 星座品类密度实验 · 臂级验收表（近 ' + DAYS + ' 天，配额线 曝光≥' + MIN_IMPS + ' / 转化≥' + MIN_CONV + '）\n');

  // 表A：臂级明细（素材×玩法×版位）
  console.log('## 表A 臂级明细（素材 × 玩法 × 版位，按转化降序）\n');
  console.log(head(false));
  arms.slice(0, 40).forEach(a => console.log(line(a, false)));

  // 表B：素材×玩法 汇总（跨版位）
  const byC = new Map();
  arms.forEach(a => {
    const k = a.crid + '|' + a.cfmt;
    if (!byC.has(k)) byC.set(k, Object.assign({}, a, { imps: 0, clicks: 0, convs: 0, spend: 0, value: 0 }));
    const s = byC.get(k);
    s.imps += a.imps; s.clicks += a.clicks; s.convs += a.convs; s.spend += a.spend; s.value += a.value;
  });
  console.log('\n## 表B 素材 × 玩法 汇总（跨版位，"哪个素材/玩法赢"的主表）\n');
  const sums = Array.from(byC.values()).map(s => {
    const [lo, hi] = wilson(s.convs, s.imps);
    return Object.assign(s, { cvr: s.convs / s.imps, lo, hi, ecpmCny: s.imps ? s.spend / s.imps / 1000 : 0, roas: s.spend > 0 ? (s.value * 1e6) / s.spend : 0, okImps: s.imps >= MIN_IMPS, okConv: s.convs >= MIN_CONV });
  }).sort((a, b) => b.cvr - a.cvr);
  console.log(head(true));
  sums.forEach(a => console.log(line(a, true)));

  // 表C：出价轴（计划级）
  const byCamp = new Map();
  arms.forEach(a => {
    if (!byCamp.has(a.cid)) byCamp.set(a.cid, Object.assign({}, a, { imps: 0, spend: 0, convs: 0 }));
    const s = byCamp.get(a.cid);
    s.imps += a.imps; s.spend += a.spend; s.convs += a.convs;
  });
  console.log('\n## 表C 出价轴（计划级：名义价 vs 实际 eCPM vs CVR）\n');
  console.log('| 计划 | 名义价 | 实际eCPM | 曝光 | 转化 | CVR | 消耗 |');
  console.log('|---|---|---|---|---|---|---|');
  Array.from(byCamp.values()).sort((a, b) => b.tgtCpm - a.tgtCpm).forEach(s => {
    console.log('| ' + s.camp + ' | ' + (s.tgtCpm / 1e6).toFixed(0) + '元 | ' + s.ecpmCny.toFixed(2) + '元 | ' + s.imps + ' | ' + s.convs + ' | ' + pct(s.convs / s.imps) + ' | ' + cny(s.spend) + ' |');
  });

  // 验收判定
  const qualified = sums.filter(a => a.okImps && a.okConv);
  console.log('\n## 验收判定\n');
  console.log('- 配额进度（素材×玩法 汇总口径）: 曝光达标 ' + sums.filter(a => a.okImps).length + '/' + sums.length + '，转化达标 ' + sums.filter(a => a.okConv).length + '/' + sums.length);
  if (!qualified.length) {
    // 速度按【近 7 天】窗口外推：库存多为最近才起量，用整个 --days 窗口会把起量前的空窗
    // 摊进分母严重低估（实测 30 天窗算出 2 次/天，近 7 天实际 ~76 次/天）。
    const [[v7]] = await pool.query(
      "SELECT COUNT(*) imp, (SELECT COUNT(*) FROM conv_log WHERE type='conversion' AND created_at > NOW() - INTERVAL 7 DAY) conv FROM bid_win_log WHERE created_at > NOW() - INTERVAL 7 DAY AND billable=1 AND creative_id>0 " +
      (FORMATS ? "AND ad_format IN (" + FORMATS.map(f => JSON.stringify(f)).join(',') + ")" : ""));
    const dailyImp = (Number(v7 && v7.imp) || 0) / 7, dailyConv = (Number(v7 && v7.conv) || 0) / 7;
    const perArmImp = dailyImp / Math.max(1, sums.length), perArmConv = dailyConv / Math.max(1, sums.length);
    if (dailyImp > 0) {
      const daysImp = Math.ceil((MIN_IMPS - Math.max(...sums.map(s => s.imps))) / Math.max(perArmImp, 0.01));
      const daysConv = Math.ceil((MIN_CONV - Math.max(...sums.map(s => s.convs))) / Math.max(perArmConv, 0.01));
      console.log('- 尚无双达标臂。近 7 天速度：全体臂 ' + dailyImp.toFixed(0) + ' 曝光/天、' + dailyConv.toFixed(1) + ' 转化/天（均摊到 ' + sums.length + ' 臂 ≈ ' + perArmImp.toFixed(1) + ' 曝光/臂/天）');
      console.log('- 外推（均摊口径）：头部臂达曝光线还需 ~' + Math.max(0, daysImp) + ' 天，达转化线还需 ~' + Math.max(0, daysConv) + ' 天——转化是长杆。');
      console.log('- 提速杠杆（不买量）：① rewarded 位出价档提到 ≥1.4× 现档（起量公式）② 互动素材量随修复后归因自然回位 ③ 自营页激励位加铺提升 organic 库存。');
    }
    console.log('- **判定：验收未达成**（数据仍在积累，表格即进度仪表，每 2-3 天复跑一次）');
  } else {
    const win = qualified[0];
    const runner = qualified.find(a => a !== win);
    const separated = !qualified.some(a => a !== win && a.hi >= win.lo);
    console.log('- 胜者（按 CVR 95%CI 下界）: ' + win.title + ' [' + win.cfmt + '] CVR=' + pct(win.cvr) + ' CI=' + pct(win.lo) + '~' + pct(win.hi));
    if (runner) console.log('- 次名: ' + runner.title + ' [' + runner.cfmt + '] CVR=' + pct(runner.cvr) + ' CI=' + pct(runner.lo) + '~' + pct(runner.hi));
    console.log('- **判定：' + (separated ? '胜负可判——胜者 CVR 区间与所有其余达标臂不重叠 ✅' : '区间仍有重叠，继续积累样本 ⏳') + '**');
  }
  await pool.end();
})().catch(e => { console.error('FATAL', e.message); process.exit(1); });
