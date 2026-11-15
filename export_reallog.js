'use strict';
// 把平台真实回流（bid_win_log + conv_log + adv_campaign）导出成 reallog 训练样本
// ──────────────────────────────────────────────────────────────────────────
// 这是"增量微调"唯一可信的数据来源：provenance = real-db-reallog。
// 公开数据集（Criteo/Avazu/Taobao）只能当跨域先验（real-public），模拟数据 provenance=synthetic
// 会被神经引擎守卫拒载 —— 二者都不能替代本站真实回流（理由见 README 与下文 --help）。
//
// 字段映射（→ reallog schema: industry,goal,channel,creative,bid,hour,crowd,clicked,converted）
//   industry ← adv_campaign.app_category
//   goal     ← adv_campaign.goal_type
//   channel  ← bid_win_log.publisher（媒体即渠道；与训练集的中文渠道名同为"投放位置"语义）
//   creative ← ad_format 映射 A/B/C/D（banner=A, interstitial=B, rewarded=C, 其它=D）
//   bid      ← 该次成交的 CPM（元），按训练分布裁剪到 [0.5, 5.5]
//   hour     ← HOUR(created_at)
//   crowd    ← 设备 id 稳定哈希 % 5（0~4）
//             ⚠ 这是"派生"字段不是真实 DMP 人群包：真实流量目前没有人群维度，
//               此处仅为保持特征空间完整而做的一致性分桶，接入 DMP 后应替换为真实人群标签。
//   clicked  ← 该 imp_id 是否存在 conv_log(type='click')
//   converted← 该 imp_id 是否存在 conv_log(type='conversion')
//
// 2026-11-06 追加 pLTV 训练标签（此前只有 clicked/converted，没有任何金额列，
// 第三塔根本无 label 可训）：按 imp_id 把 conv_log 的转化金额聚合到曝光后的
// 7/30/180 天窗口，并显式标记右删失。金额单位 = 元（conv_log.amount，不是 micros）。
// 追加在 CSV 末尾，readRealLog 按【列名】取值，旧 ctr/cvr 训练完全不受影响。
//   ltv_d7/d30/d180     曝光后该窗口内确认的转化金额合计（元）
//   ltv_horizon_days    主标签窗口（--ltv-horizon，默认 180）
//   ltv_censored        1 = 该曝光距今不足 horizon 天，窗口未观察完整（右删失）
//   provenance          按行透传 bid_win_log.label_source（真实=real-db-reallog，规则合成=rule-synthetic）
//                       ⚠ 2026-11-12 前这里写死 'real-db-reallog'：gen_reallog_rule.js 写的行
//                       同样是 billable=1/is_test=0，于是规则合成数据被当成真实回流送进训练与闸门。
// ⚠ 右删失样本不能当作 LTV=0 训练；ltv_head.js 会按此列过滤主标签。
//
// 2026-11-08 追加 group_key（同样追加在 CSV 末尾）：设备标识的加盐哈希，
// 供 ltv_head.js --group-by group_key 做【整组时序留出】。同一设备的多条曝光共享
// freq / camp_ctr / truecrowd 等历史特征，按「末尾 N 行」切留出会泄漏。
// 这是把游戏竞赛集上验证过的评估方法迁移到自有域（方法可迁移，权重不可迁移）。
//
// 2026-11-12 追加 win_at / label_mature（解决「训练集没有绝对时间」这个最贵的缺口）：
//   win_at        曝光时刻的 epoch 秒（w.created_at）。此前只有 hour/dow 两个派生列，
//                 没有绝对时间就做不了按时间滚动切分，也识别不了「归因窗还没走完」的近期样本。
//   label_mature  转化归因窗是否走完（1/0）。转化是延迟到达的，近期样本天然全是负例，
//                 模型会系统性低估近期转化 —— 这是「越跑越差」的经典成因。
//                 与 ltv_censored（LTV 主窗口是否完整）是两个不同的成熟条件，不可互相代替。
//   --mature-only 只导出两者都成熟的行（默认关，保持旧行为）；训练/微调链路应显式带上。
// 新列一律追加在末尾：readRealLog / eval_harness / neural_runtime 都按【列名】取值。
// ⚠ 时间切分产物的 offset 与基线固定留出段不一致，不得交给 model_gate.admit 做候选准入。
//
// 用法：
//   node export_reallog.js --dry                 预演（打印行数与正负样本比，不写文件）
//   node export_reallog.js --out data/reallog_real.csv
//   node export_reallog.js --days 30 --min-rows 2000 --mature-only
'use strict';
const fs = require('fs'), path = require('path');
const crypto = require('crypto');
const mysql = require('mysql2/promise');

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
const DRY = 'dry' in A || process.argv.includes('--dry');
const OUT = A.out || path.join(__dirname, 'data', 'reallog_real.csv');
const DAYS = Number(A.days || 90);
const MIN_ROWS = Number(A['min-rows'] || 1000);
// 只导出指定批次的样本（imp_id 前缀）。v1 与 v2 的标签由两套不同的世界规律产生，
// 混在一起训练会让 Bayes 上限失去定义，A/B 对比也没有意义。不传则导出全部。
const PFX = A['imp-prefix'] || process.env.REALLOG_PREFIX || '';
const BID_MIN = 0.5, BID_MAX = 5.5;   // 训练分布支持区间（见 ml-pipeline/preprocess.js normDense）
// pLTV 标签窗口：三档同时导出，短窗口先跑通链路，长窗口等数据积累。
// ★ 默认必须与 --days 配套：默认只回看 90 天，若主窗口取 180 天，则所有曝光距今
//   都不足 180 天 → ltv_censored 全为 1 → CSV 一行都训不了（2026-11-07 --dry 实测）。
//   要 180 天标签必须同时 --days 200 以上；ltv_head.js 还会校验 CSV 窗口与 --horizon 一致。
const LTV_HORIZONS = [7, 30, 180];
const LTV_HORIZON = Number(A['ltv-horizon'] || 7);
if (!LTV_HORIZONS.includes(LTV_HORIZON)) { console.error('--ltv-horizon 只支持 7 / 30 / 180'); process.exit(2); }
const DAY_MS = 86400000;
// 转化归因窗口径：与 conv_log 的点击/转化归因窗一致（不是 LTV 主窗口，别混）。
const ATTRIB_WINDOW_DAYS = Number(A['attrib-window'] || 7);
// 只导出「归因窗 + LTV 窗口都成熟」的样本。默认关：老数据回放/对照实验仍要能拿到全量。
// 训练与每日重训 orchestrator 必须显式带 --mature-only，否则近期负例会污染标签。
const MATURE_ONLY = 'mature-only' in A;
// 整组时序留出的分组键：只输出加盐 SHA-256 前缀，绝不把 device_id 原文写进 CSV。
// device_id 为空时退化为 imp_id，让这些曝光各自独立成组，避免空值扎堆成一个巨型组。
function groupKeyOf(w) {
  const raw = String(w.device_id || '').trim() || String(w.imp_id || 'unknown');
  return crypto.createHash('sha256').update('applink:reallog:group:' + raw)
    .digest('hex').slice(0, 16);
}
const FMT2CRE = { banner: 'A', interstitial: 'B', rewarded: 'C', rewarded_video: 'C', native: 'D', splash: 'B', icon: 'D', push: 'D', playable: 'C' };
// 若 ad_format 本身已经是 A~D（影子流量/采集链路就是按 A~D 上报的），必须原样透传。
// 否则 'A'/'B'/'C' 会被当成未知格式一律落到 'D'，创意维度（规律里权重最大的项之一）在导出时被整个抹平，
// 模型能学到的上限被人为压低（实测只能到 0.66）。
function creativeOf(fmt) {
  // bid_win_log.ad_format 存的是小写（写入时做了 toLowerCase），必须先归一再判断
  const raw = String(fmt || '').trim();
  const up = raw.toUpperCase();
  if (/^[A-D]$/.test(up)) return up;
  return FMT2CRE[raw.toLowerCase()] || 'D';
}

// 人群标签改由【自建 DMP】给出：按 device_id 的历史曝光/点击做贝叶斯平滑 + 四分位分档。
// 旧实现 crowdOf()=hash%5 与用户行为无关，而且回流的标签正是按同一个 hash%5 生成的
// ——等于把真值当成特征喂给模型（oracle feature），实出来的 AUC 有一部分是虚的。
// 注意导出必须按时间【升序】逐行滚动统计，否则会用到"未来"的点击 → 数据泄漏。
const dmp = require('./ml/dmp');
const convLog = require('./conv_log_schema');   // 收入回传可信来源/币种口径 SSOT
const dataProv = require('./ml/data_provenance');   // 样本来源 SSOT：谁产生的样本，决定能不能训

(async () => {
  const pool = await mysql.createPool({
    host: process.env.DB_HOST || '127.0.0.1', port: Number(process.env.DB_PORT || 3306),
    user: process.env.DB_USER || 'test', password: process.env.DB_PASSWORD || 'test@fftime',
    database: process.env.DB_NAME || 'zhuque', waitForConnections: true, connectionLimit: 4,
  });
  // 导出前幂等补列：老库没有 currency/fx_source/source 时 SELECT 会整批失败。
  const _schema = await convLog.ensure(pool).catch(e => {
    console.log('  ⚠ conv_log 补列失败：' + e.message + '（将按旧口径，金额一律不计入可信标签）');
    return { added: [], ready: false };
  });
  if (_schema.added.length) console.log('  conv_log 已补列：' + _schema.added.join(', '));
  // 样本来源标记（2026-11-12）：读不到标记列时【不】回落成 real-db-reallog ——
  // 那正是这次事故的做法。deny 的代价是训练暂停，放行的代价是拿假数据上线。
  const _dp = await dataProv.ensure(pool);
  if (_dp.added.length) console.log('  bid_win_log 已补列：' + _dp.added.join(', '));
  if (!_dp.ready) {
    console.log('  ⚠ 读不到 bid_win_log.' + dataProv.MARKER_COLUMN + '（' + _dp.error + '）');
    console.log('    本次导出的 provenance 一律标 unknown —— 评估/准入会拒绝这份数据。');
  }
  const markerSel = _dp.ready ? 'w.' + dataProv.MARKER_COLUMN : "'' AS " + dataProv.MARKER_COLUMN;

  // 只取"真实计费、非测试、有有效计划"的胜出行
  const [wins] = await pool.query(
    `SELECT w.imp_id, w.campaign_id, w.publisher, w.ad_format, w.device_id, w.price_micros, w.created_at,
            w.ad_unit_id, w.os, ${markerSel},
            a.moment AS ai_moment, a.interruption_cost AS ai_interrupt, a.intent_strength AS ai_intent,
            a.session_turn_count AS ai_turn, a.task_completion_depth AS ai_depth,
            a.content_generation_engagement AS ai_cge, a.session_duration_sec AS ai_dur,
            a.retry_count AS ai_retry, a.tool_invocation_count AS ai_tool,
            a.generated_units_bucket AS ai_units, a.edit_ratio AS ai_edit, a.modality AS ai_modality
     FROM bid_win_log w
     LEFT JOIN bid_win_ai_feature a ON a.imp_id = w.imp_id
     WHERE w.billable=1 AND w.is_test=0 AND w.campaign_id > 0
       ${PFX ? "AND w.imp_id LIKE ?" : ''}
       AND w.created_at >= NOW() - INTERVAL ? DAY
     ORDER BY w.created_at ASC LIMIT 500000`, PFX ? [PFX + '%', DAYS] : [DAYS]);   // 升序：点时间统计的前提
  if (!wins.length) {
    console.log('没有可用的真实回流（bid_win_log 中 billable=1 且 is_test=0 的行为 0）。');
    console.log('请先按正常链路投放积累数据：/ssp/bid 成交 → /ssp/imp 曝光 → /ssp/click 点击 → /api/track/conversion 转化。');
    await pool.end(); process.exit(1);
  }

  const impIds = wins.map(w => w.imp_id);
  // ⚠ 原来这里写死 slice(0, 20000)：样本量一超过 2 万，后面的 imp_id 根本没进 IN 列表，
  // 点击/转化标签被静默丢弃（3 万行时导出 CTR 0.3003，而实际是 0.4496）。
  // 标签丢失不是随机缺失，而是按时间截断 → 直接把 DMP 人群与所有指标一起带偏。
  // 改为分批查询，样本量不再有上限。
  async function idsByType(type) {
    const out = new Set();
    for (let i = 0; i < impIds.length; i += 5000) {
      const part = impIds.slice(i, i + 5000);
      if (!part.length) continue;
      const [rows] = await pool.query(
        `SELECT DISTINCT imp_id FROM conv_log WHERE type=? AND imp_id IN (${part.map(() => '?').join(',')})`,
        [type].concat(part));
      for (const r of rows) out.add(r.imp_id);
    }
    return out;
  }
  const clickSet = await idsByType('click');
  const convSet = await idsByType('conversion');

  // ── pLTV 标签：按曝光聚合「有金额」的转化回传 ────────────────────────────
  // 只取 amount>0 的转化事件：0 金额互动转化（rewarded_complete 等）是转化概率的正样本，
  // 但【不是】收入，混进 LTV 标签会把价值塔系统性拖向 0（与在线 learn() 同一条纪律）。
  // 2026-11-08：user_revenue_event 已由 growth_attrib.mirrorRevenue() 幂等补出 imp_id 列，
  // 旧口径「该表没有 imp_id、无法对齐曝光」已作废；该表现在按曝光并入（见下方补充循环）。
  // 只把【来源可信 + 币种可解释】的金额计入 LTV 标签。
  // 联调/自测回传（source=self_test 或历史空值）与未折算的外币一律排除，
  // 否则 provenance=real-db-reallog 会把测试金额冒充真实收入（2026-11-07 库里
  // 35 笔 appsflyer/purchase 全是脚本造的 12.50/6.60/9.90）。
  const revByImp = new Map();
  const labelSourceByImp = new Map();
  const revenueStats = { total: 0, trusted: 0, untrusted_source: 0, fx_unresolved: 0, from_revenue_event: 0 };
  for (let i = 0; i < impIds.length; i += 5000) {
    const part = impIds.slice(i, i + 5000);
    if (!part.length) continue;
    let rows = [];
    try {
      const [r] = await pool.query(
        `SELECT imp_id, amount, created_at, currency, fx_source, source FROM conv_log
         WHERE type='conversion' AND amount > 0 AND imp_id IN (${part.map(() => '?').join(',')})`, part);
      rows = r || [];
    } catch (e) { console.log('  ⚠ conv_log 金额/口径列不可用，pLTV 标签将全为 0：' + e.message); break; }
    for (const r of rows) {
      revenueStats.total++;
      const lab = convLog.labelOf(r);
      if (!lab.ok) {
        if (lab.reason === 'FX_UNRESOLVED') revenueStats.fx_unresolved++;
        else revenueStats.untrusted_source++;
        if (!labelSourceByImp.has(r.imp_id)) labelSourceByImp.set(r.imp_id, 'untrusted');
        continue;
      }
      revenueStats.trusted++;
      labelSourceByImp.set(r.imp_id, 'trusted');
      if (!revByImp.has(r.imp_id)) revByImp.set(r.imp_id, []);
      revByImp.get(r.imp_id).push({
        amount: lab.amount_cny,
        at: new Date(r.created_at).getTime(),
      });
    }
  }

  // ── 补充源：user_revenue_event 按 imp_id 并入 reallog 的 LTV 标签（2026-11-08）────
  // ⚠ 双计纪律：mirrorRevenue() 与 insertConversion() 落在同一次 counted 分支，
  //   是【同一笔收入】的两个落点（source 都是 attrib）。两边相加会让 pLTV 标签凭空翻倍。
  // 因此：conv_log 是入账权威，只有「conv_log 没有可信金额」的曝光才用收入事件补，
  // 补充行同样过 labelOf 的来源闸门，并单独计数写进导出日志（不静默改数）。
  // 老库无该表 / 无 imp_id 列时整段跳过，不打断导出。
  for (let i = 0; i < impIds.length; i += 5000) {
    const part = impIds.slice(i, i + 5000);
    if (!part.length) continue;
    let rows = [];
    try {
      const [r] = await pool.query(
        `SELECT imp_id, amount_cny, currency, source, occurred_at FROM user_revenue_event
         WHERE imp_id <> '' AND amount_cny > 0 AND imp_id IN (${part.map(() => '?').join(',')})`, part);
      rows = r || [];
    } catch (e) { break; }
    for (const r of rows) {
      if (revByImp.has(r.imp_id)) continue;                 // 已有可信 conv_log 金额，绝不叠加
      const lab = convLog.labelOf({ amount: r.amount_cny, currency: 'CNY', source: r.source || 'attrib' });
      if (!lab.ok || !lab.amount_cny) continue;
      const at = new Date(r.occurred_at).getTime();
      if (!Number.isFinite(at)) continue;
      revenueStats.from_revenue_event++;
      if (!revByImp.has(r.imp_id)) revByImp.set(r.imp_id, []);
      revByImp.get(r.imp_id).push({ amount: lab.amount_cny, at });
      labelSourceByImp.set(r.imp_id, 'revenue_event');
    }
  }

  // ── DMP 人群：先算全局基准与四分位切点，再按时间升序逐行滚动打标（点时间正确）──
  const devImp = new Map(), devClk = new Map();
  let ti = 0, tc = 0;
  for (const w of wins) {
    const d = String(w.device_id || '');
    devImp.set(d, (devImp.get(d) || 0) + 1); ti++;
    if (clickSet.has(w.imp_id)) { devClk.set(d, (devClk.get(d) || 0) + 1); tc++; }
  }
  const baseCtr = ti ? tc / ti : 0.02;
  const eligible = [];
  for (const [d, n] of devImp) if (n >= dmp.MIN_IMPS) eligible.push(dmp.smooth(devClk.get(d) || 0, n, baseCtr));
  const cuts = dmp.cutsFrom(eligible);
  const runImp = new Map(), runClk = new Map(), crowdOf = new Map();
  for (const w of wins) {
    const d = String(w.device_id || '');
    const ni = runImp.get(d) || 0, nc = runClk.get(d) || 0;
    crowdOf.set(w.imp_id, dmp.segOf(ni, nc, baseCtr, cuts));   // 只用「本次之前」的历史
    runImp.set(d, ni + 1);
    if (clickSet.has(w.imp_id)) runClk.set(d, nc + 1);
  }

  const cids = [...new Set(wins.map(w => w.campaign_id))];
  const [camps] = await pool.query(
    `SELECT id, app_category, goal_type FROM adv_campaign WHERE id IN (${cids.map(() => '?').join(',')})`, cids);
  const campMap = new Map(camps.map(c => [c.id, c]));
  // 素材内容标签：来自 tag_creatives.js 打的 creative_tags（第 7 个稀疏特征）
  let tagMap = new Map();
  try {
    const [tags] = await pool.query('SELECT campaign_id, tag_key FROM creative_tags');
    for (const t of tags) tagMap.set(Number(t.campaign_id), String(t.tag_key || 'unknown'));
  } catch (e) { console.log('  ⚠ creative_tags 不可用，ctag 将恒为 unknown（先跑 node tag_creatives.js）'); }
  console.log('  素材标签覆盖 = ' + tagMap.size + ' / ' + camps.length + ' 个计划');

  // adunit/os 为 v2 新增的稀疏特征；必须小写归一，与在线 buildRow 的输出完全一致
  // （sparse 走的是 hashId(字符串)，大小写不同 = 两个不同的桶，模型等于没见过这个取值）。
  // ── 历史表现特征（campaign / creative / publisher 三个粒度 + 设备频次）──
// 与 ml/hist_stats.js 同一套实现，点时间正确：只用"本次之前"的累计值。
const hs = require('./ml/hist_stats');
const runC = new Map(), runR = new Map(), runP = new Map(), dmpRun = new Map();
function bump(m, k, clk) { const o = m.get(k) || { imps: 0, clicks: 0 }; o.imps++; if (clk) o.clicks++; m.set(k, o); }
const histOf = new Map();
for (const w of wins) {
  const ck = Number(w.campaign_id) || 0, rk = Number(w.creative_id) || 0, pk = String(w.publisher || '');
  const c = runC.get(ck) || { imps: 0, clicks: 0 };
  const r = runR.get(rk) || { imps: 0, clicks: 0 };
  const p = runP.get(pk) || { imps: 0, clicks: 0 };
  const dev = String(w.device_id || '');
  const di = (dmpRun.get(dev) || 0);
  histOf.set(w.imp_id, {
    freq: hs.normFreq(di),
    camp_ctr: hs.normRate(hs.smoothRate(c.clicks, c.imps, baseCtr)),
    cre_ctr: hs.normRate(hs.smoothRate(r.clicks, r.imps, baseCtr)),
    pub_ctr: hs.normRate(hs.smoothRate(p.clicks, p.imps, baseCtr)),
    dow: (new Date(w.created_at).getDay()) / 7,
  });
  bump(runC, ck, clickSet.has(w.imp_id));
  bump(runR, rk, clickSet.has(w.imp_id));
  bump(runP, pk, clickSet.has(w.imp_id));
  dmpRun.set(dev, di + 1);
}
  // （模型若看到它等于直接拿到标签的生成变量，AUC 会虚高且线上根本取不到）。
  // truecrowd = 设备的潜在人群（真值），【仅供 bayes_ceiling.js 算理论上限】，禁止入模
  // pub_adnet = 该媒体旗下 App 的平均广告 SDK 数（供给侧竞争度，来自 app_sdk_intel）
  let adnetByPub = new Map();
  try {
    const [ai] = await pool.query(
      `SELECT publisher, COUNT(*) apps, AVG(ad_sdk_count) avg_ad FROM app_sdk_intel WHERE publisher<>'' GROUP BY publisher`);
    for (const r of ai) adnetByPub.set(String(r.publisher), Number(r.avg_ad) || 0);
    console.log('  广告网络密度覆盖 = ' + adnetByPub.size + ' 个媒体');
  } catch (e) { console.log('  ⚠ app_sdk_intel 不可用，pub_adnet 恒为 0'); }
  // v3 新增 12 个 AI 交互特征列（来自 bid_win_ai_feature，LEFT JOIN 缺失时给中性值）：
  //   ai_moment（稀疏：交互阶段） / ai_modality（稀疏：模态）
  //   ai_turn/ai_depth/ai_cge/ai_dur/ai_retry/ai_tool/ai_units/ai_edit/ai_interrupt/ai_intent（稠密）
  // 缺失不是错误：只有接入了 ai_signals 的媒体才会带这些特征；没带的曝光对模型来说就是"未知交互态"，
  // 用中性值 + 独立 moment='none' 桶表达，避免用 0 冒充"刚开场"造成语义污染。
  // 新列一律追加在末尾：readRealLog 按【列名】取值，旧 ctr/cvr 训练读到的槽位不变。
  const lines = ['industry,goal,channel,creative,bid,hour,crowd,adunit,os,ctag,freq,camp_ctr,cre_ctr,pub_ctr,dow,pub_adnet,truecrowd,' +
    'ai_moment,ai_modality,ai_turn,ai_depth,ai_cge,ai_dur,ai_retry,ai_tool,ai_units,ai_edit,ai_interrupt,ai_intent,clicked,converted,' +
    'ltv_d7,ltv_d30,ltv_d180,ltv_horizon_days,ltv_censored,provenance,label_source,group_key,' +
    'win_at,label_mature'];
  // 点击数改为循环内直接累加。旧实现靠 CSV 行的字符串后缀猜最后两列，追加 pLTV 列后
  // 后缀恒不匹配 → 点击率会被误报成 0（看起来像流量没了）。
  let clickCount = 0, paidRows = 0, ltvSum = 0, censoredRows = 0;
  let immatureRows = 0, matureRows = 0, clippedRows = 0;
  let minWinAt = Infinity, maxWinAt = 0;
  const provCount = {};   // 按行累计来源分布：导出日志必须能把「这份 CSV 是谁产生的」说清楚
  const nowMs = Date.now();
  // 输出按时间【升序】：这样"末尾 N 行"= 最新样本，留出集才是"用过去预测未来"。
  // 之前的倒序让留出集落在最早的样本上——那里的设备几乎没有历史，DMP 全是冷启动档位，
  // 等于拿一个退化的特征去评估，而且方向上是"用未来预测过去"。
  for (const w of wins) {
    const c = campMap.get(w.campaign_id) || {};
    const industry = String(c.app_category || 'unknown');
    const goal = String(c.goal_type || 'CPM').toLowerCase();
    const channel = String(w.publisher || 'unknown');
    const creative = creativeOf(w.ad_format);
    const cpmCny = (Number(w.price_micros) || 0) / 1e6 * 1000;   // price_micros 是单次曝光金额 → ×1000 得 CPM
    const bid = Math.max(BID_MIN, Math.min(BID_MAX, cpmCny));
    // 高价段被裁到边界后，5.5 元以上的计划在 bid 特征上完全不可区分（只留 _ood_bid 标记）。
    // 这里只做可观测统计，不改归一：改 normDense 必须与新权重同批上线，
    // 单独改在线会让 models/production.esmm.json 的全部 bid 槽位语义失效。
    if (cpmCny > BID_MAX || cpmCny < BID_MIN) clippedRows++;
    const hour = new Date(w.created_at).getHours();
    const clicked = clickSet.has(w.imp_id) ? 1 : 0;
    const prov = _dp.ready ? dataProv.provenanceOf(w[dataProv.MARKER_COLUMN]) : dataProv.UNKNOWN;
    const converted = convSet.has(w.imp_id) ? 1 : 0;
    // pLTV 标签：以【本次曝光时刻】为原点聚合 7/30/180 天的收入，绝不使用未来窗口之外的事件。
    const winAt = new Date(w.created_at).getTime();
    const events = revByImp.get(w.imp_id) || [];
    const ltvs = {};
    for (const hd of LTV_HORIZONS) {
      let sum = 0;
      for (const e of events) if (e.at >= winAt && e.at < winAt + hd * DAY_MS) sum += e.amount;
      ltvs[hd] = sum;
    }
    // 右删失：曝光距今不足主窗口 → 未来收入还没发生，不能当 0 训。
    const observedDays = (nowMs - winAt) / DAY_MS;
    const censored = observedDays < LTV_HORIZON ? 1 : 0;
    // 转化归因窗成熟标记：与 ltv_censored 是【两个不同的成熟条件】，不可互相代替。
    // 近期样本转化还没回来，天然全是负例；训练吃了会系统性低估近期转化。
    const labelMature = observedDays >= ATTRIB_WINDOW_DAYS ? 1 : 0;
    const immature = censored === 1 || labelMature === 0;
    if (immature) immatureRows++; else matureRows++;
    if (MATURE_ONLY && immature) continue;
    // 以下统计只覆盖真正导出的行（--mature-only 时不能把被跳过的行算进点击率/来源分布）。
    provCount[prov] = (provCount[prov] || 0) + 1;
    if (clicked) clickCount++;
    if (ltvs[LTV_HORIZON] > 0) { paidRows++; ltvSum += ltvs[LTV_HORIZON]; }
    if (censored) censoredRows++;
    const winAtSec = Math.floor(winAt / 1000);
    if (winAtSec < minWinAt) minWinAt = winAtSec;
    if (winAtSec > maxWinAt) maxWinAt = winAtSec;
    const adunit = String(w.ad_unit_id || 'unknown').trim().toLowerCase();
    const os = String(w.os || 'unknown').trim().toLowerCase();
    const h = histOf.get(w.imp_id) || { freq: 0, camp_ctr: 0.5, cre_ctr: 0.5, pub_ctr: 0.5, dow: 0 };
    const adnet = adnetByPub.get(String(w.publisher || ''));
    // AI 交互特征：缺失一律给中性值，moment 用 'none' 单列一桶（不冒充 cold_start）
    const aiMoment = String(w.ai_moment || 'none').trim().toLowerCase() || 'none';
    const aiMod = String(w.ai_modality || 'unknown').trim().toLowerCase() || 'unknown';
    const f4 = (v) => (Number(v) || 0).toFixed(4);
    lines.push([industry, goal, channel, creative, bid.toFixed(2), hour, crowdOf.get(w.imp_id) || 0,
      adunit, os, tagMap.get(w.campaign_id) || 'unknown',
      h.freq.toFixed(4), h.camp_ctr.toFixed(4), h.cre_ctr.toFixed(4), h.pub_ctr.toFixed(4), h.dow.toFixed(4),
      (adnet == null ? 0 : adnet).toFixed(2),
      dmp.hash5(w.device_id),
      aiMoment, aiMod,
      Math.round(Number(w.ai_turn) || 0), f4(w.ai_depth), f4(w.ai_cge), Math.round(Number(w.ai_dur) || 0),
      Math.round(Number(w.ai_retry) || 0), Math.round(Number(w.ai_tool) || 0), Math.round(Number(w.ai_units) || 0),
      f4(w.ai_edit), f4(w.ai_interrupt), f4(w.ai_intent),
      clicked, converted,
      ltvs[7].toFixed(2), ltvs[30].toFixed(2), ltvs[180].toFixed(2),
      LTV_HORIZON, censored, prov, labelSourceByImp.get(w.imp_id) || 'none',
      groupKeyOf(w), winAtSec, labelMature].join(','));
  }

  const total = lines.length - 1;
  console.log('真实回流导出' + (DRY ? '（预演）' : ''));
  if (DAYS < LTV_HORIZON) console.log('  ⚠ 导出窗口 ' + DAYS + ' 天 < 主标签窗口 ' + LTV_HORIZON
    + ' 天：样本会被大量判为右删失，请加大 --days 或减小 --ltv-horizon');
  console.log('  胜出行(真实计费) = ' + wins.length + '  近 ' + DAYS + ' 天');
  console.log('  点击样本         = ' + clickSet.size + '   转化样本 = ' + convSet.size);
  console.log('  导出样本         = ' + total + '   点击率 ≈ ' + (total ? (clickCount / total).toFixed(4) : 0));
  console.log('  时间跨度         = ' + (minWinAt === Infinity ? 'n/a'
    : new Date(minWinAt * 1000).toISOString().slice(0, 10) + ' ~ ' + new Date(maxWinAt * 1000).toISOString().slice(0, 10))
    + '（win_at 已导出，可按时间滚动切分）');
  console.log('  标签成熟度       = 成熟 ' + matureRows + ' / 未成熟 ' + immatureRows
    + (MATURE_ONLY ? '（--mature-only 已排除未成熟行）' : '（未过滤；训练/重训请带 --mature-only）'));
  console.log('  出价裁剪         = ' + clippedRows + ' 行落到 [' + BID_MIN + ',' + BID_MAX
    + '] 边界（高价段在 bid 特征上不可区分；改归一须与新权重同批上线）');
  console.log('  金额回传         = ' + revenueStats.total + ' 行 → 可信 ' + revenueStats.trusted
    + ' 行（排除：来源未标记/联调 ' + revenueStats.untrusted_source
    + '、币种未解 ' + revenueStats.fx_unresolved + '）');
  console.log('  收入事件补充     = ' + revenueStats.from_revenue_event
    + ' 行（user_revenue_event 按 imp_id 补；conv_log 已可信的曝光不叠加，防双计）');
  console.log('  pLTV 标签(' + LTV_HORIZON + '天)  = 有金额 ' + paidRows + ' 行 / ¥' + ltvSum.toFixed(2)
    + '   右删失 ' + censoredRows + ' 行（不进主标签训练）');
  if (!revenueStats.trusted) {
    console.log('  ⚠ 可信收入回传 0 行：pLTV 列将全为 0，不得据此宣称第三塔已训练。');
    console.log('    先接真实回传：POST /api/track/conversion（source=s2s）或 MMP postback（source=mmp），并带 currency/fx_source。');
  }
  const provParts = Object.keys(provCount).sort().map(k => k + '=' + provCount[k]);
  console.log('  样本来源         = ' + (provParts.join(', ') || 'none'));
  const untrustedRows = Object.keys(provCount).filter(k => !dataProv.isTrusted(k))
    .reduce((s, k) => s + provCount[k], 0);
  if (untrustedRows) {
    console.log('  ⚠ 其中 ' + untrustedRows + ' 行不是真实回流：这份文件不得用于「模型变强」的结论，');
    console.log('    也过不了 eval_harness / model_gate（只收 provenance=' + dataProv.REAL + '）。');
  }
  console.log('  输出             = ' + OUT);

  if (lines.length - 1 < MIN_ROWS) {
    console.log('\n⚠ 样本量不足 ' + MIN_ROWS + ' 行：真实回流太少，微调会过拟合。');
    console.log('  建议：先积累到 ≥' + MIN_ROWS + ' 行再微调；或用 --min-rows 调低（不推荐）。');
  }
  if (!DRY) {
    fs.mkdirSync(path.dirname(OUT), { recursive: true });
    fs.writeFileSync(OUT, lines.join('\n') + '\n');
    console.log('\n已写入 ' + OUT + '（provenance 列逐行标注来源，供 eval_harness / finetune 判定）');
  }
  await pool.end();
})().catch(e => { console.error('FATAL', e.message); process.exit(2); });
