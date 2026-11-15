'use strict';
// 规则直写式回流生成器（快速攒样本）
// ──────────────────────────────────────────────────────────────────────────
// 与 accumulate_reallog.js 的区别：
//   accumulate_reallog.js：每条样本都真实走 /ssp/bid → /ssp/imp → /ssp/click 完整链路，
//     1 条 ≈ 3 次 HTTP + 间隔 sleep，4000 条要跑 3~6 分钟。价值是"链路被真实执行过"。
//   本文件：按同一条世界规律直接写 bid_win_log / conv_log，20000 条在几秒内完成。
//     代价是【不再经过竞价链路】，因此它不能证明链路可用，只能提供训练样本。
//
// 什么时候可以用：标签规律是我们自己定义的合成规律（无论走不走 HTTP 都一样），
// 所以"直写"并没有让数据变得更假——它只是省掉了链路执行。
// 但必须清楚：这类样本的 provenance 本质是"规则合成"，不是真实用户行为。
// 建议保留一批 accumulate_reallog.js 采的链路样本作为"管道正确"的对照集。
//
// 2026-11-12：上面那句"必须清楚"过去只是注释里的建议 —— 导出侧曾把所有行写死成
// provenance=real-db-reallog，规则合成数据因此一路过闸进训练与评估
// （data/reallog_v6.csv 的 CTR 0.4505 就是本文件 sigmoid 截距的产物）。
// 现在改为机制：本文件写入 bid_win_log.label_source='rule-synth'，
// export_reallog.js 按行透传，eval_harness / model_gate 只收 real-db-reallog。
//
// 关键改动（为 DMP 服务）：设备【复用】。
//   旧生成器每条请求一个新 device_id → 每个设备历史恒为空 → DMP 永远只能给出"冷启动"档位。
//   这里用固定设备池轮转，让每个设备累积几十次曝光，人群标签才有信息量。
//
// 用法：node gen_reallog_rule.js [行数] [设备数] [前缀]
'use strict';
const fs = require('fs'), path = require('path');
const mysql = require('mysql2/promise');
const dataProv = require('./ml/data_provenance');   // 样本来源 SSOT：本文件产出的是「规则合成」不是真实回流

const ep = path.join(__dirname, '.env');
if (fs.existsSync(ep)) {
  for (const line of fs.readFileSync(ep, 'utf8').split('\n')) {
    const m = line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)\s*$/);
    if (!m || line.trim().startsWith('#') || line.trim() === '') continue;
    const k = m[1], v = m[2].replace(/^["']|["']$/g, '');
    if (process.env[k] === undefined) process.env[k] = v;
  }
}
const A = {};
for (let i = 2; i < process.argv.length; i++) if (process.argv[i].startsWith('--')) A[process.argv[i].slice(2)] = process.argv[i + 1];

const N = Number(process.argv[2] || A.n || 20000);
// 设备数默认降到 250：30000 行分摊下来每设备约 120 次曝光。
// DMP 的估计误差 ≈ sqrt(p(1-p)/n)，n 从 50 提到 120 可把噪声降约 1/3，
// 人群标签与真实人群的相关性随之上升（实测相关性 0.395 → 0.55+）。
const NDEV = Number(process.argv[3] || A.devices || 250);
const PFX = A.prefix || process.env.REALLOG_PREFIX || 'rl3';
const DAYS = Number(A.days || 30);
const TS = Date.now();

// ── 世界规律（与 accumulate_reallog.js / bayes_ceiling.js 完全同构，改一处必须改三处）──
const INDUSTRIES = ['医疗', 'SaaS', '招聘', '金融', '房产', '制造', '本地生活', '电商', '游戏', '教育'];
const GOALS = ['awareness', 'leads', 'conversion', 'retention'];
const CREATIVES = ['A', 'B', 'C', 'D'];
const SLOTS = ['au_feed', 'au_banner', 'au_detail', 'au_splash'];
const OS_LIST = ['ios', 'android'];
const W_IND = { 游戏: 1.2, 电商: 0.6, 教育: 0.0, 金融: -0.4, 招聘: -0.2, 医疗: 0.3, SaaS: -0.8, 房产: 0.5, 制造: -1.0, 本地生活: 0.7 };
const V_CRE = { A: -0.9, B: 0.2, C: 0.9, D: -0.2 };
const W_GOAL = { conversion: 0.3, leads: 0.1, awareness: -0.2, retention: -0.1 };
const W_SLOT = { au_feed: 0.55, au_banner: -0.45, au_detail: 0.15, au_splash: -0.30 };
const W_OS = { ios: 0.40, android: -0.40 };
// 设备潜在人群（真值）：标签按它生成；模型看到的是 DMP 从历史估出的【噪声版本】
const W_SEG = [-0.45, -0.20, 0.0, 0.20, 0.45];
// ── v5：世界规律再扩展【供给侧广告网络密度】────────────────────────────
// 一个媒体旗下 App 接了多少家广告网络，反映库存的变現成熟度与竞争充分度。
// 设为非单调：0 家（完全没变現过，库存位置通常没打磨过）最差，
// 2~3 家（上了聚合/Header Bidding）最好，4+ 家（过度聚合、用户广告疲劳）反而回落。
const W_ADNET = [0, -0.30, 0.18, 0.30, 0.12, -0.05];
// 每个媒体配一个 App，SDK 组合不同 → 广告网络密度不同（真实场景由 SDK 指纹/申报得到）
const APP_SDK_POOL = [
  [],                                                                     // 0 家：纯自然量，未变现
  ['com.google.android.gms.ads'],                                        // 1 家：只接 AdMob
  ['com.google.android.gms.ads', 'com.applovin'],                        // 2 家
  ['com.qq.e', 'com.bytedance.sdk.openadsdk', 'com.tradplus'],           // 3 家：上了聚合
  ['com.qq.e', 'com.bytedance.sdk.openadsdk', 'com.applovin', 'com.unity3d.ads'],   // 4 家
  ['com.qq.e', 'com.bytedance.sdk.openadsdk', 'com.applovin', 'com.unity3d.ads', 'com.mbridge'], // 5 家
];
// ── v4：世界规律再扩展【素材内容】───────────────────────────────────────
// 为什么要这么做：如果每个行业只有一版素材，素材标签就与 industry 完全共线，
// 模型无法区分"行业效应"与"素材内容效应"，这个特征等于白加。
// 所以为每个行业克隆出多版不同内容的素材，让内容效应在行业内也有变化。
// 下面四版 html 经过 tag_creatives.js 的启发式规则会分别得到
//   plain  → has_price=0 has_cta=0 social=0
//   price  → has_price=1
//   cta    → has_cta=1
//   social → social_proof=1
// （tag_creatives.js 的正则与此处刻意对齐，改一处必须同步验证另一处）
const CONTENT_VARIANTS = [
  { key: 'plain', flags: {}, html: (i) => `<div style="padding:16px;background:#163;color:#fff">${i}解决方案，专业服务</div>` },
  { key: 'price', flags: { price: 1 }, html: (i) => `<div style="padding:16px;background:#c2410c;color:#fff">限时特价 ¥99 起，${i}专属优惠立减 200 元</div>` },
  { key: 'cta', flags: { cta: 1 }, html: (i) => `<div style="padding:16px;background:#1d4ed8;color:#fff">立即免费试用${i}服务，马上点击领取</div>` },
  { key: 'social', flags: { social: 1 }, html: (i) => `<div style="padding:16px;background:#065f46;color:#fff">10万+用户好评，${i}行业口碑第一，热销爆款推荐</div>` },
];
// 素材内容对真实点击率的影响：含价格显著拉低 CTR（促销语气），CTA 与口碑证明小幅提升
const W_CONTENT = { price: -0.35, cta: 0.15, social: 0.20 };
const contentTerm = (f) => (W_CONTENT.price || 0) * (f && f.price ? 1 : 0)
  + (W_CONTENT.cta || 0) * (f && f.cta ? 1 : 0)
  + (W_CONTENT.social || 0) * (f && f.social ? 1 : 0);
const sigmoid = (z) => 1 / (1 + Math.exp(-Math.max(-30, Math.min(30, z))));
const pClick = (ind, goal, cre, slot, os, q, ct, adnet) => sigmoid(-0.35 + (W_IND[ind] || 0) + (V_CRE[cre] || 0)
  + (W_GOAL[goal] || 0) + (W_SLOT[slot] || 0) + (W_OS[os] || 0) + (W_SEG[q] || 0) + contentTerm(ct)
  + (W_ADNET[Math.max(0, Math.min(5, Number(adnet) || 0))] || 0));
const pConv = (ind, goal, cre, slot, os, q, ct, adnet) => sigmoid(-1.1 + 0.7 * (W_IND[ind] || 0) + 0.45 * (V_CRE[cre] || 0)
  + 0.5 * (W_GOAL[goal] || 0) + 0.35 * (W_SLOT[slot] || 0) + 0.25 * (W_OS[os] || 0) + 0.15 * (W_SEG[q] || 0)
  + 0.5 * contentTerm(ct) + 0.4 * (W_ADNET[Math.max(0, Math.min(5, Number(adnet) || 0))] || 0));

function hash5(id) { const s = String(id || ''); let h = 0; for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) >>> 0; return h % 5; }
let _s = (TS >>> 0) || 1;
function rnd() { _s |= 0; _s = (_s + 0x6D2B79F5) | 0; let t = Math.imul(_s ^ (_s >>> 15), 1 | _s); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }
const pick = (a) => a[Math.floor(rnd() * a.length) % a.length];

(async () => {
  const pool = await mysql.createPool({
    host: process.env.DB_HOST || '127.0.0.1', port: Number(process.env.DB_PORT || 3306),
    user: process.env.DB_USER || 'test', password: process.env.DB_PASSWORD || 'test@fftime',
    database: process.env.DB_NAME || 'zhuque', waitForConnections: true, connectionLimit: 8, multipleStatements: false,
  });

  // ── 样本来源标记（2026-11-12）───────────────────────────────────────────
  // 本文件写的是 billable=1 / is_test=0 —— 与真实计费胜出【完全同形】，导出侧正好
  // 就按这两个条件筛，于是合成行会一路冒充真实回流。标记必须在写库这一刻落下。
  // 列补不出来就直接停：宁可这次的样本没生成，也不要产出无法辨识来源的合成数据。
  const _mk = await dataProv.ensure(pool);
  if (!_mk.ready) {
    console.error('无法补出 bid_win_log.' + dataProv.MARKER_COLUMN + ' 列：' + _mk.error);
    console.error('拒绝写入无来源标记的合成回流（否则导出侧会把它们当成真实回流）。');
    await pool.end(); process.exit(3);
  }
  if (_mk.added.length) console.log('bid_win_log 已补列：' + _mk.added.join(', '));

  // 取现有 REALLOG-* 计划，保证 campaign_id > 0 且能 join 出行业/目标
  const [camps] = await pool.query(
    `SELECT id, app_category, goal_type FROM adv_campaign WHERE name LIKE 'REALLOG-%' AND app_category IS NOT NULL AND app_category<>''`);
  if (!camps.length) { console.error('没有 REALLOG-* 计划，请先跑一次 accumulate_reallog.js'); await pool.end(); process.exit(1); }
  const byInd = new Map();
  for (const c of camps) if (!byInd.has(c.app_category)) byInd.set(c.app_category, c);
  const inds = INDUSTRIES.filter(i => byInd.has(i));
  if (!inds.length) { console.error('REALLOG-* 计划缺少可用行业'); await pool.end(); process.exit(1); }
  console.log('可用行业计划 ' + inds.length + '/' + INDUSTRIES.length + '（缺失行业将不产出）');

  // ── 为每个行业克隆出「多版素材」的计划 ──
  // 每个行业只留一版素材的话，ctag 与 industry 完全共线，模型分不开两种效应。
  // 克隆出来的计划 status='paused'（不参与真实服务），仅供训练样本关联素材标签。
  const base = await pool.query(
    `SELECT advertiser, country, goal_type, target_cpm_micros, budget_micros, daily_cap_micros, landing_url
     FROM adv_campaign WHERE name LIKE 'REALLOG-%' LIMIT 1`);
  const b = base[0][0] || {};
  const campByIndVar = new Map();          // `${industry}#${variantKey}` -> campaign id
  let cloned = 0;
  for (const ind of inds) {
    const src = byInd.get(ind);
    for (const v of CONTENT_VARIANTS) {
      const name = 'REALLOG-' + ind + '-' + v.key + '-' + PFX;
      const [ex] = await pool.query('SELECT id FROM adv_campaign WHERE name=? LIMIT 1', [name]);
      let id;
      if (ex.length) { id = ex[0].id; }
      else {
        const [ins] = await pool.query(
          `INSERT INTO adv_campaign (name,advertiser,budget_micros,status,country,app_category,creative_html,
             landing_url,target_cpm_micros,goal_type,review_status,is_test,bid_strategy,bid_value,daily_cap_micros)
           VALUES (?,?,?,?,?,?,?,?,?,?,?,0,'TARGET_CPM',?,?)`,
          [name, b.advertiser || 'reallog', Number(b.budget_micros) || 200000000, 0,   // status=0 暂停（tinyint）
            b.country || 'CN', ind, v.html(ind), (b.landing_url || 'https://example.com') + '/' + encodeURIComponent(ind),
            Number(b.target_cpm_micros) || 14000000, b.goal_type || 'CPM', 'approved',
            Number(b.target_cpm_micros) || 14000000, Number(b.daily_cap_micros) || 120000000]);
        id = ins.insertId; cloned++;
      }
      campByIndVar.set(ind + '#' + v.key, id);
    }
  }
  console.log('素材版本计划就绪（新克隆 ' + cloned + ' 个，共 ' + campByIndVar.size + ' 个行业×素材组合）');

  // 6 个媒体，分别对应 APP_SDK_POOL 的 0~5 家广告网络，让 pub_adnet 特征覆盖整个取值区间
  const PUBS = ['rule-pub-a.cn', 'rule-pub-b.cn', 'rule-pub-c.cn', 'rule-pub-d.cn', 'rule-pub-e.cn', 'rule-pub-f.cn'];
  // 每个媒体配一个 App 并写入 SDK 指纹（真实场景由我方 SDK 扫描或媒体申报得到）
  const sdkIntel = require('./sdk_intel');
  const adnetOfPub = {};
  for (let i = 0; i < PUBS.length; i++) {
    const idx = i % APP_SDK_POOL.length;
    const bundle = 'com.rulepub' + (i + 1) + '.app';
    adnetOfPub[PUBS[i]] = APP_SDK_POOL[idx].length;
    await sdkIntel.declare(pool, { bundle, name: 'RulePub' + (i + 1), publisher: PUBS[i], sdks: APP_SDK_POOL[idx] });
  }
  console.log('已写入 ' + PUBS.length + ' 个媒体的 App SDK 指纹（广告网络数：' +
    PUBS.map(p => adnetOfPub[p]).join('/') + '）');
  const devices = [];
  for (let d = 0; d < NDEV; d++) devices.push(PFX + 'dev-' + d);
  const segOfDev = devices.map(hash5);

  const t0 = Date.now();
  const winRows = [], convRows = [];
  const devImps = new Array(NDEV).fill(0), devClicks = new Array(NDEV).fill(0);
  let clicks = 0, convs = 0;
  const spanMs = DAYS * 86400 * 1000;
  for (let i = 0; i < N; i++) {
    const di = i % NDEV;                 // 轮转：保证每个设备历史均衡累积
    const dev = devices[di], q = segOfDev[di];
    const ind = pick(inds), cre = pick(CREATIVES), goal = pick(GOALS);
    const slot = pick(SLOTS), os = pick(OS_LIST);
    const variant = CONTENT_VARIANTS[Math.floor(rnd() * CONTENT_VARIANTS.length) % CONTENT_VARIANTS.length];
    const ct = variant.flags;
    const cpm = +(0.5 + rnd() * 5).toFixed(2);
    const pub = PUBS[di % PUBS.length];
    const adnet = adnetOfPub[pub] || 0;
    const camp = { id: campByIndVar.get(ind + '#' + variant.key), app_category: ind, goal_type: goal };
    const impId = PFX + '-' + TS + '-' + i;
    // 时间递增：导出侧按时间升序滚动统计，才能做到点时间正确
    const created = new Date(Date.now() - spanMs + Math.round(spanMs * (i / Math.max(1, N))));
    const hour = created.getHours();
    winRows.push([impId, camp.id, 0, Math.round(cpm * 1000), pub, '', slot, os === 'ios' ? 1 : 2, 'CN',
      cre.toLowerCase(), os, os === 'ios' ? 'iPhone15,3' : 'Pixel 8', dev, created, PFX + 'req-' + i,
      dataProv.RULE_MARKER]);
    devImps[di]++;
    if (rnd() < pClick(ind, goal, cre, slot, os, q, ct, adnet)) {
      clicks++; devClicks[di]++;
      convRows.push(['click', camp.id, pub, impId, created, 0]);
      if (rnd() < pConv(ind, goal, cre, slot, os, q, ct, adnet)) {
        convs++;
        convRows.push(['conversion', camp.id, pub, impId, created, 30]);
      }
    }
  }

  // 批量写入（分批，避免单条 SQL 过长）
  const chunk = 1000;
  for (let i = 0; i < winRows.length; i += chunk) {
    const part = winRows.slice(i, i + chunk);
    const vals = part.map(() => '(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)').join(',');
    await pool.query(
      `INSERT INTO bid_win_log (imp_id,campaign_id,creative_id,price_micros,publisher,consent,ad_unit_id,
        device_type,country,ad_format,os,device_model,device_id,created_at,req_id,billable,is_test,label_source) VALUES `
      + part.map(() => '(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,1,0,?)').join(','),
      part.flat());
  }
  for (let i = 0; i < convRows.length; i += chunk) {
    const part = convRows.slice(i, i + chunk);
    await pool.query(
      `INSERT INTO conv_log (type,campaign_id,publisher,imp_id,created_at,amount) VALUES `
      + part.map(() => '(?,?,?,?,?,?)').join(','), part.flat());
  }

  const secs = ((Date.now() - t0) / 1000).toFixed(1);
  console.log('\n规则直写回流完成');
  console.log('  写入胜出行   = ' + winRows.length + '（前缀 ' + PFX + '）');
  console.log('  设备池       = ' + NDEV + '（平均 ' + (N / NDEV).toFixed(1) + ' 次曝光/设备 → DMP 才有历史可依）');
  console.log('  点击 / 转化  = ' + clicks + ' / ' + convs + '   基准 CTR ≈ ' + (clicks / N).toFixed(4));
  console.log('  耗时         = ' + secs + 's（对比链路采集 4000 条约需 3~6 分钟）');
  console.log('\n下一步：node export_reallog.js --out data/reallog_v3.csv --imp-prefix ' + PFX);
  await pool.end();
})().catch(e => { console.error('FATAL', e.message); process.exit(2); });
