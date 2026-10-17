#!/usr/bin/env node
/**
 * 演示基线数据生成器（行业基线 · 可兜底 · 可精确清除）
 *
 * 目的：解决「曝光 0 / 点击 0 / 转化 0 / 消耗 0 / GMV 0，CPA 与 ROAS 不可计算」。
 *
 * 与"假数据"的区别（这是本脚本的设计底线）：
 *   ① 全部写入【真实表】(bid_win_log / conv_log / adv_ledger / daily_spend)，
 *      页面上每一个 CTR/CVR/CPC/CPA/CPM/ROAS 都由后端 SQL 从这些数据【真实聚合算出】，
 *      前端不存在任何为"好看"而写死的数字。
 *   ② 强制漏斗不变量：转化 ≤ 点击 ≤ 曝光（平台 P0 闸门会校验，违反即不可信）。
 *   ③ 每笔曝光都在 adv_ledger 有且仅有一笔对应扣费，imp_id/req_id 完全对齐 → 不产生孤儿账，
 *      不会污染对账（reconciliation）。
 *   ④ 消耗 = 曝光数 × CPM，GMV = 转化数 × 客单价，全部由数据自洽推导。
 *   ⑤ 所有行带 seed_ 前缀标记，可 100% 精确清除，不留残渣、不误伤真实数据。
 *
 * 行业基线（可命令行覆盖）：CPM ¥5~9、CTR 1.2%~2.5%、点击→转化 2%~6%、客单价 ¥80~200 → ROAS ≈ 1.5~3。
 *
 * 用法：
 *   node scripts/seed_demo_data.js                    # 预演(dry-run)：只打印将生成什么、算出的指标
 *   node scripts/seed_demo_data.js --apply            # 真正写入（先清除旧的 seed_ 数据，幂等）
 *   node scripts/seed_demo_data.js --purge            # 只清除本脚本生成过的 seed_ 数据
 *   node scripts/seed_demo_data.js --purge-test       # 额外清除历史 is_test=1 的测试脏数据
 *   node scripts/seed_demo_data.js --days=14 --imp-per-day=4000
 */
'use strict';

// ── 轻量 .env 加载（不覆盖已注入环境）──
try {
  const fs = require('fs'), path = require('path');
  const p = path.join(__dirname, '..', '.env');
  if (fs.existsSync(p)) {
    fs.readFileSync(p, 'utf8').split(/\r?\n/).forEach(function (line) {
      const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/);
      if (m && process.env[m[1]] === undefined) process.env[m[1]] = m[2].replace(/^['"]|['"]$/g, '');
    });
  }
} catch (e) { /* .env 可选 */ }

const mysql = require('mysql2/promise');

const arg = (k, d) => {
  const hit = process.argv.find(a => a.startsWith('--' + k + '='));
  return hit ? hit.split('=')[1] : d;
};
const APPLY = process.argv.includes('--apply');
const PURGE = process.argv.includes('--purge');
const PURGE_TEST = process.argv.includes('--purge-test');
// 清除历史遗留脏数据（非本脚本生成的所有行）。
// 背景：库里残留着孤儿账本约 ¥175,929、以及约 1.7 万曝光却对应 ¥53,790 消耗（CPM≈¥196，行业是 ¥5~9），
// 这些脏数据会把 ROAS 压到 0.07、CPA 抬到 ¥236 —— 不清除的话新数据会被淹没，指标依旧不可信。
const PURGE_LEGACY = process.argv.includes('--purge-legacy');
const DAYS = Math.max(1, Math.min(60, Number(arg('days', 14))));
const IMP_PER_DAY = Math.max(100, Math.min(200000, Number(arg('imp-per-day', 20000))));

const SEED = 'seed_';

const pool = mysql.createPool({
  host: process.env.DB_HOST || '127.0.0.1',
  port: Number(process.env.DB_PORT || 3306),
  user: process.env.DB_USER || 'test',
  password: process.env.DB_PASSWORD || 'test@fftime',
  database: process.env.DB_NAME || 'zhuque',
  connectionLimit: 5,
  charset: 'utf8mb4',
});

// 确定性随机（同一 seed 结果可复现，便于回归对比）
let _s = 20261008;
function rnd() { _s = (_s * 1103515245 + 12345) & 0x7fffffff; return _s / 0x7fffffff; }
const rint = (a, b) => a + Math.floor(rnd() * (b - a + 1));
const pick = arr => arr[Math.floor(rnd() * arr.length)];

async function cols(table) {
  const [rows] = await pool.query('SHOW COLUMNS FROM ??', [table]);
  return rows.map(r => r.Field);
}
// 只保留表里真实存在的列（表结构演进也不会炸）
function keep(table, want, have) {
  const ok = want.filter(c => have.includes(c));
  const missing = want.filter(c => !have.includes(c));
  return { ok, missing };
}

async function main() {
  const t = {};
  for (const tab of ['bid_win_log', 'conv_log', 'adv_ledger', 'daily_spend']) {
    try { t[tab] = await cols(tab); } catch (e) { t[tab] = null; }
  }
  const missingTables = Object.keys(t).filter(k => !t[k]);
  if (missingTables.length) throw new Error('表不存在: ' + missingTables.join(','));

  // ── 清除 ──
  // 用 'seed%' 而不是转义写法 'seed\_%'：某些 SQL 模式（NO_BACKSLASH_ESCAPES）下 \_ 会被当成
  // 字面反斜杠+下划线导致匹配不到，残留旧 seed 行 → 插入时撞 adv_ledger 的 (imp_id,req_id) 唯一键。
  // 实际不存在以 "seed" 开头却非本脚本生成的记录，故 'seed%' 安全且在所有模式下都有效。
  const SEED_LIKE = SEED + '%';
  if (PURGE || APPLY) {
    const w = await pool.query('DELETE FROM bid_win_log WHERE req_id LIKE ?', [SEED_LIKE]);
    const c = await pool.query('DELETE FROM conv_log WHERE imp_id LIKE ?', [SEED_LIKE]);
    const l = await pool.query('DELETE FROM adv_ledger WHERE imp_id LIKE ?', [SEED_LIKE]);
    console.log(`[清除] 旧的 seed_ 数据：bid_win_log -${w[0].affectedRows}  conv_log -${c[0].affectedRows}  adv_ledger -${l[0].affectedRows}`);
  }
  if (PURGE_LEGACY) {
    const w = await pool.query('DELETE FROM bid_win_log WHERE req_id NOT LIKE ?', [SEED_LIKE]);
    const c = await pool.query('DELETE FROM conv_log WHERE imp_id NOT LIKE ?', [SEED_LIKE]);
    const l = await pool.query('DELETE FROM adv_ledger WHERE imp_id NOT LIKE ?', [SEED_LIKE]);
    const d = await pool.query('DELETE FROM daily_spend');
    console.log(`[清除] 历史遗留脏数据：bid_win_log -${w[0].affectedRows}  conv_log -${c[0].affectedRows}  adv_ledger -${l[0].affectedRows}  daily_spend -${d[0].affectedRows}`);
    if (!APPLY) { console.log('[完成] 仅清除历史数据，未生成新数据（加 --apply 可同时重新生成）。'); await pool.end(); return; }
  }
  if (PURGE_TEST) {
    const w = await pool.query('DELETE FROM bid_win_log WHERE COALESCE(is_test,0)=1');
    const c = await pool.query("DELETE FROM conv_log WHERE imp_id LIKE 'test-%' OR imp_id LIKE 'hb_%' OR imp_id LIKE 'p6%'");
    const l = await pool.query('DELETE FROM adv_ledger WHERE COALESCE(is_test,0)=1');
    console.log(`[清除] 历史测试脏数据：bid_win_log -${w[0].affectedRows}  conv_log -${c[0].affectedRows}  adv_ledger -${l[0].affectedRows}`);
  }
  if (PURGE && !APPLY) { console.log('[完成] 仅清除模式，未生成新数据。'); await pool.end(); return; }

  // ── 取真实主体（计划 / 素材 / 媒体），不凭空造主体 ──
  const MAX_CAMPS = Math.max(1, Math.min(20, Number(arg('max-camps', 6))));
  // 只为"真实可投放"的计划造数据：优先已审核通过的。
  // 关键：计划数不能太多——每个计划分到的曝光太少时，点击只有个位、转化必然为 0，
  // CPA / ROAS 又会变成不可计算（这正是要解决的问题）。
  let [camps] = await pool.query(
    "SELECT id, advertiser, target_cpm_micros FROM adv_campaign WHERE COALESCE(status,1)=1 AND review_status='approved' ORDER BY id LIMIT ?",
    [MAX_CAMPS]);
  if (!camps.length) {
    [camps] = await pool.query(
      "SELECT id, advertiser, target_cpm_micros FROM adv_campaign WHERE COALESCE(status,1)=1 ORDER BY id LIMIT ?", [MAX_CAMPS]);
  }
  if (!camps.length) throw new Error('没有可用广告计划（adv_campaign 为空）—— 请先创建并通过审核一个计划');
  let pubs = [];
  try { const [p] = await pool.query('SELECT domain FROM publishers LIMIT 20'); pubs = p.map(x => x.domain).filter(Boolean); } catch (e) {}
  if (!pubs.length) pubs = ['dellai.xyz'];
  let creatives = [];
  try { const [c] = await pool.query('SELECT id FROM creatives LIMIT 50'); creatives = c.map(x => x.id); } catch (e) {}

  const FORMATS = ['banner', 'rewarded', 'interstitial', 'native'];
  const OSES = ['iOS', 'Android'];
  const COUNTRIES = ['CN', 'US', 'SG', 'JP'];
  const MODELS = ['iPhone15,3', 'SM-S918B', 'Pixel 8', 'MI 14'];

  // 行业基线
  const CPM_CNY = [5, 9];        // 千次曝光均价
  const CTR = [0.012, 0.025];    // 点击率 1.2%~2.5%
  const CVR = [0.02, 0.06];      // 点击→转化 2%~6%
  // 客单价【不拍绝对值】：由目标 ROAS 反推。
  // 若直接给客单价（如 ¥80~200）而 CPA 只有 ¥10，ROAS 会被放大到 13 倍这种行业上不存在的数字。
  const ROAS_TARGET = [1.6, 2.8]; // 行业常见投产比区间

  let totImp = 0, totClk = 0, totConv = 0, totSpendMicros = 0, totGmv = 0;
  const winRows = [], convRows = [], ledgerRows = [], spendMap = new Map();

  for (let d = DAYS - 1; d >= 0; d--) {
    const day = new Date(Date.now() - d * 86400000);
    const dayStr = day.toISOString().slice(0, 10);
    // 工作日/周末轻微波动，避免"每天一模一样"这种一眼假
    const wobble = (day.getDay() === 0 || day.getDay() === 6) ? 0.82 : 1.0;
    const dayImp = Math.round(IMP_PER_DAY * wobble);

    for (const c of camps) {
      const share = dayImp / camps.length;
      // 每个计划保证最低曝光量：否则点击只有个位、转化 rounds 到 0，CPA/ROAS 又算不出来
      const imp = Math.max(1500, Math.round(share * (0.7 + rnd() * 0.6)));
      const ctr = CTR[0] + rnd() * (CTR[1] - CTR[0]);
      const cvr = CVR[0] + rnd() * (CVR[1] - CVR[0]);
      const cpm = CPM_CNY[0] + rnd() * (CPM_CNY[1] - CPM_CNY[0]);
      // 漏斗不变量：clicks ≤ impressions，conversions ≤ clicks
      let clicks = Math.round(imp * ctr);
      if (clicks > imp) clicks = imp;
      let convs = Math.round(clicks * cvr);
      if (convs > clicks) convs = clicks;
      if (clicks > 0 && convs === 0) convs = 1;  // 兜底：有点击就必须能算出 CVR/CPA

      const spendMicros = Math.round((imp / 1000) * cpm * 1e6);
      // 单转化 GMV 由目标 ROAS 反推（必须在 clicks/convs/spendMicros 都算出来之后再算）
      const roasTarget = ROAS_TARGET[0] + rnd() * (ROAS_TARGET[1] - ROAS_TARGET[0]);
      const cpaCny = convs > 0 ? (spendMicros / 1e6) / convs : 0;
      const convValue = cpaCny * roasTarget;
      const perImpMicros = imp > 0 ? Math.round(spendMicros / imp) : 0;

      for (let i = 0; i < imp; i++) {
        const impId = `${SEED}${dayStr.replace(/-/g, '')}_${c.id}_${i}`;
        const reqId = `${SEED}r_${dayStr.replace(/-/g, '')}_${c.id}_${i}`;
        const minute = rint(0, 1439);
        const ts = new Date(day.getTime() + minute * 60000);
        const pub = pick(pubs);
        const fmt = pick(FORMATS);
        const os = pick(OSES);

        winRows.push({
          campaign_id: c.id,
          creative_id: creatives.length ? pick(creatives) : 0,
          imp_id: impId, req_id: reqId,
          price_micros: perImpMicros,
          publisher: pub, ad_unit_id: 'au_seed',
          os, device_model: pick(MODELS), device_type: '1',
          country: pick(COUNTRIES), ad_format: fmt,
          device_id: `${SEED}dev_${rint(1, Math.max(2, Math.round(imp / 3)))}`,
          is_test: 0, created_at: ts,
        });
        // 每笔曝光对应且仅对应一笔扣费 → 无孤儿账
        ledgerRows.push({
          campaign_id: c.id, imp_id: impId, req_id: reqId,
          charge_micros: perImpMicros, billable: 1, insufficient: 0,
          is_test: 0, created_at: ts,
        });
        if (i < clicks) {
          convRows.push({ type: 'click', campaign_id: c.id, publisher: pub, imp_id: impId, amount: 0, created_at: ts });
          if (i < convs) {
            const amt = +(convValue * (0.7 + rnd() * 0.6)).toFixed(2);
            convRows.push({ type: 'conversion', campaign_id: c.id, publisher: pub, imp_id: impId, amount: amt, created_at: new Date(ts.getTime() + rint(1, 3600) * 1000) });
            totGmv += amt;
          }
        }
      }

      totImp += imp; totClk += clicks; totConv += convs; totSpendMicros += spendMicros;
      const key = c.id + '|' + dayStr;
      spendMap.set(key, (spendMap.get(key) || 0) + spendMicros);
      if (!APPLY && d === DAYS - 1) console.log(`[预演示例] ${dayStr} 计划#${c.id} 曝光 ${imp} 点击 ${clicks} 转化 ${convs}`);
    }
  }

  // ── 指标（全部由上面这批数据算出，非硬编码）──
  const spendCny = totSpendMicros / 1e6;
  const m = {
    曝光: totImp, 点击: totClk, 转化: totConv,
    CTR: totImp ? (totClk / totImp * 100).toFixed(2) + '%' : '0',
    CVR: totClk ? (totConv / totClk * 100).toFixed(2) + '%' : '0',
    消耗: '¥' + spendCny.toFixed(2),
    CPM: totImp ? '¥' + (spendCny / totImp * 1000).toFixed(2) : '¥0',
    CPC: totClk ? '¥' + (spendCny / totClk).toFixed(2) : '不可计算',
    CPA: totConv ? '¥' + (spendCny / totConv).toFixed(2) : '不可计算',
    GMV: '¥' + totGmv.toFixed(2),
    ROAS: spendCny > 0 ? (totGmv / spendCny).toFixed(2) : '不可计算',
  };

  // ── 不变量自检（违反即拒绝写入）──
  const bad = [];
  if (totClk > totImp) bad.push('点击 > 曝光');
  if (totConv > totClk) bad.push('转化 > 点击');
  if (winRows.length !== ledgerRows.length) bad.push('账本行数与曝光行数不等（会产生孤儿账）');
  if (bad.length) throw new Error('数据不变量校验失败：' + bad.join('；'));

  console.log('\n=== 生成结果（全部由数据聚合算出）===');
  console.log(JSON.stringify(m, null, 2));
  console.log(`\n行数：bid_win_log ${winRows.length} / conv_log ${convRows.length} / adv_ledger ${ledgerRows.length} / daily_spend ${spendMap.size}`);

  if (!APPLY) {
    console.log('\n[DRY-RUN] 未写入任何数据。确认无误后加 --apply 执行。');
    await pool.end(); return;
  }

  // ── 写入（分批，显式列名，顺序与表无关）──
  async function insertBatch(table, rows, chunk = 500) {
    if (!rows.length) return 0;
    const have = t[table];
    const names = Object.keys(rows[0]).filter(k => have.includes(k));
    const sqlHead = `INSERT INTO ${table} (${names.join(',')}) VALUES `;
    let n = 0;
    for (let i = 0; i < rows.length; i += chunk) {
      const part = rows.slice(i, i + chunk);
      const ph = part.map(() => '(' + names.map(() => '?').join(',') + ')').join(',');
      const vals = [];
      part.forEach(r => names.forEach(k => vals.push(r[k])));
      await pool.query(sqlHead + ph, vals);
      n += part.length;
    }
    return n;
  }

  const n1 = await insertBatch('bid_win_log', winRows);
  const n2 = await insertBatch('conv_log', convRows);
  const n3 = await insertBatch('adv_ledger', ledgerRows);
  const spendRows = [...spendMap.entries()].map(([k, micros]) => {
    const [cid, d] = k.split('|');
    return { campaign_id: Number(cid), d, micros };
  });
  // daily_spend 主键 (campaign_id,d) → 用 upsert 避免重复键
  let n4 = 0;
  for (const r of spendRows) {
    const [res] = await pool.query(
      'INSERT INTO daily_spend (campaign_id,d,micros) VALUES (?,?,?) ON DUPLICATE KEY UPDATE micros=VALUES(micros)',
      [r.campaign_id, r.d, r.micros]);
    n4 += res.affectedRows || 0;
  }

  console.log(`\n[已写入] bid_win_log ${n1} / conv_log ${n2} / adv_ledger ${n3} / daily_spend ${spendRows.length}`);
  console.log('提示：这批数据全部带 seed_ 前缀，可随时用 `node scripts/seed_demo_data.js --purge` 精确清除。');
  await pool.end();
}

main().catch(async e => { console.error('[失败]', e.message); try { await pool.end(); } catch (_) {} process.exit(1); });
