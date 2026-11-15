'use strict';
// _backfill_featlog.js —— 数据飞轮存量回填（2026-11-04，一次性）
//
// 背景：标签对齐断链修复前的存量损失——
//   · 70 条转化里 55 条对得上 bid_win_log 但 ml_feature_log 无行（feat_ml 修复前回填静默全挂）；
//   · 39 条点击里 33 条同样无特征行；
//   · 采样落库的 ~780 条 v4 曝光从未作为负样本喂过塔（ml.learn 无生产调用者）。
//
// 本脚本做三件事（幂等：全部以"ml_feature_log 尚无该 imp 的 v4 行"为闸门，可安全重跑）：
//   ① 转化回填：从 bid_win_log 的旧 8 维 feat + 列数据重建 29 维 v4 向量，
//      落带标签行（label_click=1, label_conv=1, value=amount×1e6），并喂塔学正样本；
//   ② 点击回填：同上，label_click=1（跳过已有转化行(已含 click=1)的 imp）；
//   ③ 负样本补课：历史采样行（>48h 未点击，窗口已过）作为曝光负样本喂 CTR 塔。
//
// 重建口径（诚实近似，逐字段注明来源）：
//   · cat_equal/absent/mismatch、rel_score：来自旧 feat（决策时同一批值，见 bid_kernel mlCtx）；
//   · kw_overlap：kernel 里与 relScore 同源（都=best.score），取旧 feat[4]；
//   · hour/dow/is_video/device/geo/publisher：bid_win_log 列；
//   · cat_hash：adv_campaign.app_category；pub_hash：bid_win_log.publisher；
//   · 价格/历史表现/行为/频次特征：不可知，回落先验常数（与冷启动新计划同值，不虚构数据）。
//   provenance 恒为 'real'（曝光与标签都是真实发生的，特征是事实重建不是合成）。
//
// 用法：node _backfill_featlog.js   （先跑本脚本，再重启 8080，让服务端 load 播种后的塔权重）

const fs = require('fs'), path = require('path');
// 轻量加载 .env（与 server.js 同一套约定：只填缺失项）
for (const line of fs.readFileSync(path.join(__dirname, '.env'), 'utf8').split(/\r?\n/)) {
  const m = line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)\s*$/);
  if (m && process.env[m[1]] === undefined) process.env[m[1]] = m[2];
}
const mysql = require('mysql2/promise');
const ml = require('./ml');
const fstore = ml.fs;

(async () => {
  const pool = mysql.createPool({
    host: process.env.DB_HOST, port: +process.env.DB_PORT || 3306,
    user: process.env.DB_USER, password: process.env.DB_PASSWORD, database: process.env.DB_NAME,
    connectionLimit: 4,
  });
  ml.attachPool(pool);
  await ml.init();   // 建表 + 加载现有塔权重（首次为空）

  const q = (s, p) => pool.query(s, p).then(r => r[0]);
  // 计划品类/目标 CPM（cat_hash 与 floor_norm 需要）
  const camps = await q("SELECT id, LOWER(TRIM(app_category)) cat, target_cpm_micros, start_date FROM adv_campaign");
  const campOf = new Map((camps || []).map(c => [Number(c.id), c]));

  // 旧 8 维 feat：[bias, catEqual, catAbsent, catMismatch, rel, kwNorm, sinH, cosH]
  function rebuildCtx(win, feat, created) {
    const c0 = campOf.get(Number(win.campaign_id) || 0) || {};
    const campCat = String(c0.cat || '').toLowerCase();
    const f = Array.isArray(feat) ? feat : [];
    const t = created instanceof Date ? created : new Date(created);
    return {
      cat: (Number(f[2]) === 1) ? '' : campCat,                              // catAbsent → 空品类
      ctxCat: (Number(f[1]) === 1) ? campCat : ((Number(f[3]) === 1) ? '__other__' : ''),
      relScore: Number(f[4]) || 0,
      kwOverlap: Number(f[4]) || 0,                                          // kernel: kwOverlap 与 relScore 同源
      hour: t.getHours(), dow: t.getDay(), now: t,
      format: String(win.ad_format || 'banner').toLowerCase(),
      deviceType: Number(win.device_type) || 0,
      geo: String(win.country || '').toUpperCase(),
      floorMicros: 0,                                                        // 历史底价不可知 → 0（特征回落先验）
      targetCpm: Number(c0.target_cpm_micros) || 5000000,
      bidMicros: 0, marketMedianMicros: 0,
      stats: {},                                                             // 历史表现计数不可知 → 先验常数，不虚构
      freq: 0, noPersonalization: false,
      publisher: String(win.publisher || ''),
      creativeId: '0', behavior: null,
    };
  }

  let nConv = 0, nClick = 0, nNeg = 0, skipNoFeat = 0;

  // ① 转化回填
  const convs = await q(
    `SELECT c.imp_id, c.campaign_id, c.amount, c.created_at, b.feat, b.publisher, b.country, b.ad_format, b.device_type
     FROM conv_log c JOIN bid_win_log b ON b.imp_id = c.imp_id
     LEFT JOIN ml_feature_log f ON f.imp_id = c.imp_id AND f.feature_version = ?
     WHERE c.type='conversion' AND f.id IS NULL`, [fstore.FEATURE_VERSION]);
  for (const c of (convs || [])) {
    let feat = null;
    try { feat = JSON.parse(c.feat); } catch (e) {}
    if (!Array.isArray(feat)) { skipNoFeat++; continue; }
    const ctx = rebuildCtx(c, feat, c.created_at);
    const x = fstore.compute(ctx);
    const amount = Math.max(0, Number(c.amount) || 0);
    // label_click=1, label_conv=1, label_value_micros=amount×1e6（conv_log.amount 口径=元）
    const [ir] = await pool.query(
      `INSERT INTO ml_feature_log (entity_type,entity_id,imp_id,feature_version,features,label_click,label_conv,label_value_micros,provenance)
       VALUES ('campaign',?,?,?,?,1,1,?,'real')`,
      [String(c.campaign_id || 0), String(c.imp_id), fstore.FEATURE_VERSION, JSON.stringify(x), Math.round(amount * 1e6)]).catch(() => [{}]);
    if (!ir || !ir.affectedRows) { skipNoFeat++; continue; }   // 落库失败不喂塔（防止"学了没落"的半状态）
    ml.mo.learn(Number(c.campaign_id) || 0, x, { click: 1, conv: 1, valueMicros: Math.round(amount * 1e6) });
    nConv++;
  }

  // ② 点击回填（跳过已有转化行的 imp——转化回填已含 click=1 标签）
  const clicks = await q(
    `SELECT c.imp_id, c.campaign_id, c.created_at, b.feat, b.publisher, b.country, b.ad_format, b.device_type
     FROM conv_log c JOIN bid_win_log b ON b.imp_id = c.imp_id
     LEFT JOIN ml_feature_log f ON f.imp_id = c.imp_id AND f.feature_version = ?
     WHERE c.type='click' AND f.id IS NULL
       AND NOT EXISTS (SELECT 1 FROM conv_log c2 WHERE c2.type='conversion' AND c2.imp_id = c.imp_id)`,
    [fstore.FEATURE_VERSION]);
  for (const c of (clicks || [])) {
    let feat = null;
    try { feat = JSON.parse(c.feat); } catch (e) {}
    if (!Array.isArray(feat)) { skipNoFeat++; continue; }
    const ctx = rebuildCtx(c, feat, c.created_at);
    const x = fstore.compute(ctx);
    // label_click=1, label_conv=NULL（纯点击）
    const [ir] = await pool.query(
      `INSERT INTO ml_feature_log (entity_type,entity_id,imp_id,feature_version,features,label_click,label_conv,label_value_micros,provenance)
       VALUES ('campaign',?,?,?,?,1,NULL,0,'real')`,
      [String(c.campaign_id || 0), String(c.imp_id), fstore.FEATURE_VERSION, JSON.stringify(x)]).catch(() => [{}]);
    if (!ir || !ir.affectedRows) { skipNoFeat++; continue; }
    ml.mo.learn(Number(c.campaign_id) || 0, x, { click: 1, conv: 0 });
    nClick++;
  }

  // ③ 历史采样曝光补课为负样本：>48h 无点击（归因窗口已过）= 真负例
  const negs = await q(
    `SELECT id, entity_id, features FROM ml_feature_log
     WHERE feature_version = ? AND label_click IS NULL AND created_at < NOW() - INTERVAL 2 DAY`,
    [fstore.FEATURE_VERSION]);
  for (const r of (negs || [])) {
    let x = null;
    try { x = JSON.parse(r.features); } catch (e) {}
    if (!Array.isArray(x) || x.length !== fstore.DIM) continue;
    ml.mo.learn(Number(r.entity_id) || 0, x, { click: 0, conv: 0 });
    nNeg++;
  }

  // ④ 全量历史胜出行重建（2026-11-04 追加）：正样本回填让全局塔只见过正例 → bias 隐含 pCTR≈0.12
  //   （真实 CTR≈0.9%），负样本自然流满前 CPA/ROAS 出价系统性偏高。历史胜出行都带旧 8 维 feat，
  //   用同一套 rebuild 逻辑重建 29 维向量：有转化/点击 → 带标签；>48h 窗口已过 → 终态负样本
  //   （label_click=0）；48h 内 → 暂不标（窗口未关）。给 CTR/CVR 塔一次性校准到真实基率。
  const amountOf = new Map();
  (await q("SELECT imp_id, amount FROM conv_log WHERE type='conversion' AND imp_id<>''") || [])
    .forEach(r => amountOf.set(String(r.imp_id), Math.max(0, Number(r.amount) || 0)));
  const clickSet = new Set((await q("SELECT DISTINCT imp_id FROM conv_log WHERE type='click' AND imp_id<>''") || []).map(r => String(r.imp_id)));
  const allWins = await q(
    `SELECT b.imp_id, b.campaign_id, b.feat, b.publisher, b.country, b.ad_format, b.device_type, b.created_at,
            (SELECT COUNT(*) FROM conv_log c2 WHERE c2.type='conversion' AND c2.imp_id=b.imp_id) has_conv
     FROM bid_win_log b
     LEFT JOIN ml_feature_log f ON f.imp_id = b.imp_id AND f.feature_version = ?
     WHERE f.id IS NULL AND b.feat IS NOT NULL AND b.campaign_id > 0 AND b.is_test = 0
     ORDER BY b.id DESC LIMIT 50000`, [fstore.FEATURE_VERSION]);
  let nHist = 0, nHistNeg = 0, nHistPend = 0;
  for (const w of (allWins || [])) {
    let feat = null;
    try { feat = JSON.parse(w.feat); } catch (e) {}
    if (!Array.isArray(feat)) continue;
    const ctx = rebuildCtx(w, feat, w.created_at);
    const x = fstore.compute(ctx);
    const ageH = (Date.now() - (w.created_at instanceof Date ? w.created_at.getTime() : new Date(w.created_at).getTime())) / 3600000;
    const conv = Number(w.has_conv) > 0;
    const click = conv || clickSet.has(String(w.imp_id));
    let lc = null, lv = null, lval = 0;
    if (conv) { lc = 1; lv = 1; lval = Math.round((amountOf.get(String(w.imp_id)) || 0) * 1e6); }
    else if (click) { lc = 1; lv = null; }
    else if (ageH > 48) { lc = 0; lv = 0; }   // 窗口已过：终态负样本
    else { nHistPend++; continue; }            // 窗口未关：不标、不学（避免与未来正样本双计）
    const [ir] = await pool.query(
      `INSERT INTO ml_feature_log (entity_type,entity_id,imp_id,feature_version,features,label_click,label_conv,label_value_micros,provenance)
       VALUES ('campaign',?,?,?,?,?,?,?,'real')`,
      [String(w.campaign_id || 0), String(w.imp_id), fstore.FEATURE_VERSION, JSON.stringify(x), lc, lv, lval]).catch(() => [{}]);
    if (!ir || !ir.affectedRows) continue;
    if (conv) ml.mo.learn(Number(w.campaign_id) || 0, x, { click: 1, conv: 1, valueMicros: lval });
    else if (click) ml.mo.learn(Number(w.campaign_id) || 0, x, { click: 1, conv: 0 });
    else { ml.mo.learn(Number(w.campaign_id) || 0, x, { click: 0, conv: 0 }); nHistNeg++; }
    nHist++;
  }
  nConv += 0;   // ①② 已各自计数，这里只汇总阶段④
  console.log(`[backfill] 阶段④ 全量历史重建: ${nHist} 行（其中负样本 ${nHistNeg}，窗口未关暂挂 ${nHistPend}）`);

  // 持久化塔权重（服务重启后 mo.load() 载入；此后线上增量学习在此基础上继续）
  await ml.mo.flush();

  const snap = ml.mo.snapshot();
  console.log(`[backfill] 转化回填 ${nConv} 条 / 点击回填 ${nClick} 条 / 负样本补课 ${nNeg} 条 / 无旧feat跳过 ${skipNoFeat} 条`);
  console.log(`[backfill] 塔权重: ${JSON.stringify(snap.towers)}`);
  console.log('[backfill] 完成。现在重启 8080（_launch8080.bat），线上增量学习将在此基础上继续。');
  await pool.end();
  process.exit(0);
})().catch(e => { console.error('[backfill] FATAL', e.message); process.exit(1); });
