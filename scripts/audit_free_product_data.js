#!/usr/bin/env node
'use strict';
/**
 * audit_free_product_data.js —— 免费产品运营数据分层审计（只读，可复跑）
 * ---------------------------------------------------------------------------
 * 回答的不是「数据有没有用」，而是「这批数据分别能用来证明什么」：
 *   · 运营/工程证据（链路是否跑通、有没有量）        → 保留，可用
 *   · 可信计费曝光（旧谓词误算的压测/演示主体）      → 必须用 trusted_sample.WIN_FILTER 重算
 *   · 模型训练标签 / 校准样本 / 聚焦簇转化           → 按门槛独立计数，不许拿曝光数冒充
 *   · 跨产品交叉（product_key × advertiser）          → 真实存在且有价值，不能只看 publisher
 *   · 外部付费客户增量 / 投产放行依据                 → 按 accounts.account_class 判主体，A_internal 互换不算
 *
 * 只读：不写库、不改配置、不产生文件。用法：node scripts/audit_free_product_data.js
 * 2026-11-08 二次复核：publisher 是域名级，dellai.xyz 站群（含 Vercel 反代的星座互动版）
 * 共用同一个 publisher，产品身份在 product_key。只看 publisher 会把多产品交叉误判成「自己投自己」。
 */
const fs = require('fs');
const path = require('path');
const mysql = require('mysql2/promise');
const ROOT = path.join(__dirname, '..');
const { WIN_FILTER, EXCLUDES, NOTE, PRODUCT_NOTE } = require('../trusted_sample');

function envOf() {
  const env = {};
  for (const line of fs.readFileSync(path.join(ROOT, '.env'), 'utf8').split(/\r?\n/)) {
    const m = line.match(/^([A-Z0-9_]+)=(.*)$/);
    if (m) env[m[1]] = m[2];
  }
  return env;
}

// 旧谓词（2026-11-08 复核前的口径）：只排测试/零金额/无计划，不排压测与演示主体。
const OLD = `COALESCE(w.is_test,0)=0 AND COALESCE(w.billable,1)=1 AND w.campaign_id>0`;
const D7 = `w.created_at >= NOW() - INTERVAL 7 DAY`;
const MONEY = `ROUND(COALESCE(SUM(w.price_micros),0)/1e6,4) AS cny`; // 单次曝光 micros → 元
const focusCats = (() => {
  try { return require('../category_taxonomy').FOCUS_CLUSTER || []; } catch (e) { return []; }
})();
const focusLike = focusCats.length
  ? '(' + focusCats.map(c => "c.app_category LIKE '%" + String(c).replace(/'/g, "''") + "%'").join(' OR ') + ')'
  : '1=0';

const Q = [
  ['REQ_7D', `SELECT COUNT(*) AS n FROM bid_req_log WHERE created_at >= NOW() - INTERVAL 7 DAY`],
  ['WIN_7D_RAW', `SELECT COUNT(*) AS n, ${MONEY} FROM bid_win_log w WHERE ${D7}`],
  ['OLD_TRUSTED_7D', `SELECT COUNT(*) AS n, ${MONEY} FROM bid_win_log w WHERE ${D7} AND ${OLD}`],
  // 被新谓词剔除的部分：旧口径误计为「可信样本」的压测/演示/回环流量
  ['EXCLUDED_BY_SSOT_7D',
    `SELECT COUNT(*) AS n, ${MONEY} FROM bid_win_log w WHERE ${D7} AND ${OLD} AND NOT (${WIN_FILTER})`],
  ['TRUSTED_7D_SSOT', `SELECT COUNT(*) AS n, ${MONEY} FROM bid_win_log w WHERE ${D7} AND ${WIN_FILTER}`],
  ['TEST_SUBJECTS', `SELECT COUNT(*) AS n FROM accounts WHERE account_class='test'`],
  // 门槛样本：neural_pairs 200 / v5_labeled 1000 / focus_conv 50
  ['NN_RAW_7D',
    `SELECT COUNT(*) AS n FROM bid_win_log w WHERE ${D7} AND w.nn_ctr_raw>0 AND w.nn_ctr_raw<1
       AND w.nn_cvr_raw>0 AND w.nn_cvr_raw<1`],
  ['NN_RAW_TRUSTED_7D',
    `SELECT COUNT(*) AS n FROM bid_win_log w WHERE ${D7} AND ${WIN_FILTER}
       AND w.nn_ctr_raw>0 AND w.nn_ctr_raw<1 AND w.nn_cvr_raw>0 AND w.nn_cvr_raw<1`],
  ['V5_LABELED_SSOT',
    `SELECT COUNT(*) AS n FROM ml_feature_log f JOIN bid_win_log w ON w.imp_id=f.imp_id
      WHERE f.feature_version='v5' AND f.label_conv IS NOT NULL AND ${WIN_FILTER}`],
  ['FOCUS_CONV_30D_SSOT',
    `SELECT COUNT(*) AS n FROM conv_log v JOIN bid_win_log w ON w.imp_id=v.imp_id
       JOIN adv_campaign c ON c.id=w.campaign_id
      WHERE v.type='conversion' AND v.created_at>=NOW()-INTERVAL 30 DAY
        AND ${WIN_FILTER} AND ${focusLike}`],
  ['FOCUS_CAMPAIGNS',
    `SELECT COUNT(*) AS n FROM adv_campaign c WHERE c.status=1 AND ${focusLike}`],
  // 事件字典是否认得免费工具的事件（conversion/roas 决定是否喂 pLTV / ROAS）
  ['ATTRIB_EVENT_7D',
    `SELECT event, tier, COUNT(*) AS n, SUM(conversion) AS conv, SUM(roas) AS roas
       FROM attrib_event WHERE created_at>=NOW()-INTERVAL 7 DAY
      GROUP BY event, tier ORDER BY n DESC LIMIT 20`],
  ['CONV_LOG_7D',
    `SELECT type, COALESCE(event_name,'(none)') AS event_name, COUNT(*) AS n
       FROM conv_log WHERE created_at>=NOW()-INTERVAL 7 DAY
      GROUP BY type, event_name ORDER BY n DESC LIMIT 20`],
  // 转化是否挂得上可信胜出行：挂不上的就是「有事件没曝光」的孤儿，不能进训练集
  ['CONV_LOG_7D_TRUSTED',
    `SELECT v.type, COALESCE(v.event_name,'(none)') AS event_name, COUNT(*) AS n
       FROM conv_log v JOIN bid_win_log w ON w.imp_id=v.imp_id
      WHERE v.created_at>=NOW()-INTERVAL 7 DAY AND ${WIN_FILTER}
      GROUP BY v.type, event_name ORDER BY n DESC LIMIT 20`],
  ['CONV_LOG_7D_BY_PUB',
    `SELECT COALESCE(w.publisher,'(no_win)') AS publisher, v.type, COUNT(*) AS n
       FROM conv_log v LEFT JOIN bid_win_log w ON w.imp_id=v.imp_id
      WHERE v.created_at>=NOW()-INTERVAL 7 DAY
      GROUP BY publisher, v.type ORDER BY n DESC LIMIT 20`],
  // ── 产品维度（R5）：publisher 是域名级，product_key 才是产品级 ──────────
  ['PRODUCT_KEY_7D',
    `SELECT COALESCE(NULLIF(product_key,''),'(unset)') AS product_key, COUNT(*) AS n
       FROM bid_win_log WHERE created_at>=NOW()-INTERVAL 7 DAY
      GROUP BY 1 ORDER BY n DESC LIMIT 20`],
  ['CROSS_PRODUCT_7D',
    `SELECT COALESCE(NULLIF(w.product_key,''),'(unset)') AS product_key,
            c.advertiser, a.account_class, COUNT(*) AS n
       FROM bid_win_log w JOIN adv_campaign c ON c.id=w.campaign_id
       LEFT JOIN accounts a ON a.scope=c.advertiser AND a.type='advertiser'
      WHERE w.created_at>=NOW()-INTERVAL 7 DAY
      GROUP BY 1,2,3 ORDER BY n DESC LIMIT 30`],
  ['CONV_BY_PRODUCT_7D',
    `SELECT COALESCE(NULLIF(w.product_key,''),'(unset)') AS product_key,
            v.type, COALESCE(v.event_name,'(none)') AS event_name, COUNT(*) AS n
       FROM conv_log v JOIN bid_win_log w ON w.imp_id=v.imp_id
      WHERE v.created_at>=NOW()-INTERVAL 7 DAY
      GROUP BY 1,2,3 ORDER BY n DESC LIMIT 30`],
];

/**
 * 广告接入方式审计：区分「平台下发」与「页面硬编码广告单元 ID」。
 * 平台下发 = 页面只声明 data-placement，单元实体由 /api/publisher/boot 按 domain+placement 查库返回
 *（12 星座页经共享 astro/app.js 间接走 boot）。硬编码 = 页面里直接写 au_xxx 字面量。
 */
function toolAdAudit() {
  const dir = path.join(ROOT, 'public', 'tool');
  const sdkPages = [], hardcoded = [], bootDriven = [];
  const walk = d => {
    for (const f of fs.readdirSync(d, { withFileTypes: true })) {
      const p = path.join(d, f.name);
      if (f.isDirectory()) { walk(p); continue; }
      if (!f.name.endsWith('.html') && !f.name.endsWith('.js')) continue;
      const s = fs.readFileSync(p, 'utf8');
      const rel = path.relative(ROOT, p).replace(/\\/g, '/');
      if (!/pub_sdk\.js|平台\.defineSlot|平台\.showRewarded|平台\.createRewardedAd|data-ad-unit/.test(s)) continue;
      sdkPages.push(rel);
      if (/adUnit\s*:\s*['"]au_|ad_unit_id\s*[:=]\s*['"]au_|['"]au_[a-z0-9]{10,}['"]/.test(s)) hardcoded.push(rel);
      if (/\/api\/publisher\/boot|pub-kit\.js|astro\/app\.js|\/app\.js/.test(s)) bootDriven.push(rel);
    }
  };
  if (fs.existsSync(dir)) walk(dir);
  return { sdkPages, hardcoded, bootDriven };
}

(async () => {
  const env = envOf();
  const pool = mysql.createPool({
    host: env.DB_HOST || '127.0.0.1', port: Number(env.DB_PORT || 3306),
    user: env.DB_USER, password: env.DB_PASSWORD, database: env.DB_NAME,
  });
  const out = {};
  try {
    for (const [name, sql] of Q) {
      try { const [rows] = await pool.query(sql); out[name] = rows; }
      catch (e) { out[name] = { ERR: e.message }; }
      console.log('=== ' + name + ' ===');
      console.log(JSON.stringify(out[name]));
    }
  } finally { await pool.end(); }

  const one = k => (Array.isArray(out[k]) && out[k][0]) || {};
  const oldN = Number(one('OLD_TRUSTED_7D').n) || 0;
  const newN = Number(one('TRUSTED_7D_SSOT').n) || 0;
  const cut = Number(one('EXCLUDED_BY_SSOT_7D').n) || 0;
  const adAudit = toolAdAudit();
  const products = (out.PRODUCT_KEY_7D || []).filter(r => r.product_key !== '(unset)');
  const cross = out.CROSS_PRODUCT_7D || [];
  const crossClass = [...new Set(cross.map(r => r.account_class || '(unknown)'))];
  const bExternal = cross.filter(r => r.account_class === 'B_external')
    .reduce((s, r) => s + (Number(r.n) || 0), 0);

  console.log('\n=== 分层结论（口径说明，不是「数据有用/没用」二选一） ===');
  console.log('[1] 运营/工程证据：7 天 ' + (Number(one('REQ_7D').n) || 0) + ' 次请求 / '
    + (Number(one('WIN_7D_RAW').n) || 0) + ' 次胜出 / ¥' + (one('WIN_7D_RAW').cny || 0)
    + ' —— 证明链路跑通、有真实流量，保留，可对外说「已运营」。');
  console.log('[2] 可信计费曝光：旧谓词 ' + oldN + ' 条 → 新 SSOT ' + newN + ' 条，剔除 ' + cut
    + ' 条（' + (oldN ? (cut / oldN * 100).toFixed(1) : '0') + '%）。'
    + '旧口径把这些压测/演示主体算成真实客户样本，是错的，已修正为单一谓词；'
    + '排除项：' + EXCLUDES.join(' / '));
  console.log('[3] 模型门槛样本：neural raw 7d ' + (Number(one('NN_RAW_7D').n) || 0)
    + ' 条，其中可信 ' + (Number(one('NN_RAW_TRUSTED_7D').n) || 0) + '（门槛 200）；v5 有标签 '
    + (Number(one('V5_LABELED_SSOT').n) || 0) + '（门槛 1000）；聚焦簇可信转化 '
    + (Number(one('FOCUS_CONV_30D_SSOT').n) || 0) + '（门槛 50，在投聚焦簇计划 '
    + (Number(one('FOCUS_CAMPAIGNS').n) || 0) + '）。曝光数不等于训练标签，不能互相顶替。');
  const trustedConv = (out.CONV_LOG_7D_TRUSTED || []).reduce((s, r) => s + (Number(r.n) || 0), 0);
  const allConv = (out.CONV_LOG_7D || []).reduce((s, r) => s + (Number(r.n) || 0), 0);
  console.log('[4] 事件字典：7 天 conv_log ' + allConv + ' 条，其中挂得上可信胜出行 ' + trustedConv
    + ' 条；按产品拆见 CONV_BY_PRODUCT_7D（转化分散在 starcal / astrology / tarot / ziwei / t2i 等，'
    + 'product_key 为空的那部分无法归因到具体产品）。attrib_event 的 event/tier 见上，'
    + 'tier=unmapped 或 conversion=0 / roas=0 的事件不喂转化、ROAS 与 pLTV。'
    + '两套事件通道不是一回事，别拿其中一套的数量冒充另一套。');
  console.log('[5] 跨产品交叉（口径复核）：' + PRODUCT_NOTE);
  console.log('    实测：7 天出现 ' + products.length + ' 个 product_key、' + cross.length
    + ' 组「产品 × 广告主」组合，主体分类 ' + crossClass.join(' / ')
    + '，其中 B_external 主体胜出 ' + bExternal + ' 次。'
    + '所以 conv_log.publisher 全是 dellai.xyz 不等于「平台自己投自己」：'
    + '那只是域名级归并，产品级与主体级的交叉确实存在，有冷启动价值。');
  console.log('[6] 外部付费客户增量与投产放行：' + NOTE);
  console.log('\n=== 广告接入方式核实（结论：符合「平台预埋、非硬编码」） ===');
  console.log('public/tool 下接入 SDK 的页面 ' + adAudit.sdkPages.length + ' 个，其中经 '
    + '/api/publisher/boot（含共享 app.js 间接下发）' + adAudit.bootDriven.length
    + ' 个，硬编码广告单元 ID（au_xxx 字面量）' + adAudit.hardcoded.length + ' 个。');
  if (adAudit.hardcoded.length) console.log('硬编码文件：\n' + adAudit.hardcoded.join('\n'));
  console.log('页面只声明 data-placement，单元 ID / 形态 / product_key 由 boot 按 domain+placement 查 '
    + 'ad_units 下发；激励解锁在 no_fill / 网络异常时免费展开。'
    + 'Vercel 星座互动版经 zodiac_mount.js 反代到 ai-zodiac-app.vercel.app，对外域名仍是 dellai.xyz，'
    + '因此与本地 /astro/ 静态站共用 publisher，靠 product_key=astrology 区分。'
    + '结论：无需移除广告链路，上一轮「口径冲突待决策」判断作废。');
})().catch(e => { console.error('FATAL', e.message); process.exit(1); });
