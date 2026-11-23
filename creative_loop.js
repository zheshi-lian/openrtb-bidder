/**
 * creative_loop.js —— 需求③「素材 → CTR → 模型 → 新素材」自动迭代闭环
 * ---------------------------------------------------------------
 * 现状与差距：
 *   平台已有：gen-ab（LLM 批量出差变体）→ analyze-ab（看点选组）→ auto-pause（裁尾部）
 *             → regen-winners（以胜出组为种子再生成）。
 *   缺失的正是"自动迭代"本体：
 *     ① 人要到各个按钮去点；② 判定用组内 eCPM 点估计，没有置信区间，小样本波动会误判；
 *     ③ 再生成是"换文案"，没有系统性的视觉扰动（色调/对比度）维度；
 *     ④ 生成的变体效果不回写 —— 没有任何"哪类改动有效"的记忆，下一轮等于重新掷骰子。
 *
 * 本模块补齐四件事（与既有端点不冲突，标题前缀 [CL] 独立成体系）：
 *   ① run()：一次闭环 = 用 Wilson 置信下界在【单素材】粒度选真胜者（不是组均值点估计）
 *      → 统计上被支配（loser 的置信上界 < winner 的下界）的素材自动暂停（live 模式）
 *      → 对胜者做两类变异：色调（确定性 CSS filter 调色板，不改素材本身结构）
 *        与文案（LLM/启发式，复用 llm.generateAbVariants）→ 新素材入库为 pending 待审。
 *   ② learning：creative_learning 表记录每个派生变体的血缘（parent_id / palette / kind）
 *      与效果（delta = 变体 CTR − 种子 CTR）。pickTonePalette 下一轮据此挑调色板：
 *      没试过的优先探索（0 次），试过且平均 delta 为正的加权利用，连续两次负效果的剔除。
 *      —— 这段就是"模型随 CTR 演进"的落点：不是重训大模型，是行为策略的在线学习。
 *   ③ scheduler：每 15 分钟（CREATIVE_LOOP_INTERVAL_MS 可调）对每个启用配置的广告主
 *      跑一轮；CREATIVE_LOOP=0 关闭（测试环境必关，避免副作用）。
 *   ④ 配置/历史全量可查，dry_run 默认 —— 自动化也得能预演。
 *
 * 口径纪律（写进返回体，防误读）：
 *   - 判定只基于 creative_status='approved' 且曝光 ≥ min_impressions 且上线 ≥ min_age_minutes
 *     的素材；不满足一律 INSUFFICIENT，不出结论。
 *   - Wilson 下界 z 默认 1.96（95%）；这是"至少有多好"的保守估计，对 aw 的点击率友好。
 *   - 新素材一律 pending：自动生成 ≠ 自动上线，审核链路不绕过（与 regen-winners 同一纪律）。
 *   - 暂停只发生在 live 模式且素材"统计上被支配"（不是"不是第一就杀"）。
 */
const crypto = require('crypto');

const DEFAULT_CFG = {
  enabled: 0, mode: 'dry_run', min_impressions: 200, min_age_minutes: 60, relative_gate: 1, image_mutations: 0,
  max_mutations_per_run: 2, tone_mutations: 1, copy_mutations: 1, z_score: 1.96,
  interval_minutes: 15,
};

// ── 统计：Wilson score interval ─────────────────────────────────────
// lower = 至少有多好（选胜者用）；upper = 最好能有多好（判"被支配"用）
function wilsonBounds(successes, trials, z) {
  const n = Number(trials) || 0, s = Number(successes) || 0;
  const zz = Number(z) || DEFAULT_CFG.z_score;
  if (n <= 0) return { lower: 0, upper: 1, p: 0 };
  const p = Math.max(0, Math.min(1, s / n));
  const denom = 1 + (zz * zz) / n;
  const center = p + (zz * zz) / (2 * n);
  const margin = zz * Math.sqrt((p * (1 - p) + (zz * zz) / (4 * n)) / n);
  return { lower: Math.max(0, (center - margin) / denom), upper: Math.min(1, (center + margin) / denom), p };
}

// 平滑转化率（每千次曝光转化数）：Gamma-Poisson 后验均值，弱先验 = 1000 曝光 0.5 次转化。
// 转化样本足够时作为胜者排序主键（见 runCycle）；空/极小样本不会因 1 个转化冲上榜首。
function convScore(conversions, impressions) {
  const c = Number(conversions) || 0, i = Number(impressions) || 0;
  return +(((c + 0.5) / (i + 1000)) * 1000).toFixed(6);
}
function wilsonLower(successes, trials, z) { return wilsonBounds(successes, trials, z).lower; }

// ── 色调调色板：确定性的 CSS filter 扰动 ────────────────────────────
// 为什么用 CSS filter 而不是"重绘图片"：① 确定性（同一 palette 永远同一效果，A/B 才干净）；
// ② 零成本（不调生成模型、不产新图）；③ 可撤销（变体独立成行，paused 即停）。
// 覆盖三个视觉维度：色温（warm/dusk/cool）、饱和度/对比（vivid/soft/flat）、灰阶（mono）。
const TONE_PALETTES = [
  { key: 'warm', label: '暖色', filter: 'sepia(0.28) saturate(1.25) hue-rotate(-8deg)' },
  { key: 'cool', label: '冷色', filter: 'hue-rotate(12deg) saturate(1.08) brightness(1.02)' },
  { key: 'vivid', label: '高饱和', filter: 'saturate(1.45) contrast(1.08)' },
  { key: 'soft', label: '柔和', filter: 'saturate(0.82) brightness(1.06) contrast(0.96)' },
  { key: 'dusk', label: '暮色', filter: 'hue-rotate(-25deg) saturate(1.2) brightness(0.95)' },
  { key: 'mono', label: '黑白', filter: 'grayscale(1) contrast(1.12)' },
];
function paletteOf(key) { return TONE_PALETTES.find(p => p.key === key) || null; }
function escHtml(s) { return String(s == null ? '' : s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c])); }

/** 把种子素材包一层带 filter 的容器（确定性；HTML 素材直接包，图片素材生成 img 容器） */
function toneVariantContent(seed, palette) {
  const c = String((seed && seed.content) || '');
  if (!palette) return '';
  if (/<[a-z][\s\S]*>/i.test(c)) {
    return '<div style="filter:' + palette.filter + '">' + c + '</div>';
  }
  const media = String((seed && seed.media_url) || '');
  if (media) {
    return '<div style="filter:' + palette.filter + ';position:relative;display:inline-block;max-width:100%">' +
      '<img src="' + escHtml(media) + '" style="display:block;max-width:100%" alt=""/>' +
      (c ? '<div style="position:absolute;left:0;right:0;bottom:0;padding:6px 8px;background:rgba(0,0,0,.45);color:#fff;font-size:13px">' + escHtml(c) + '</div>' : '') +
      '</div>';
  }
  return ''; // 纯文本且无图：没有"色调"可改，交由文案变异处理
}
function toneApplicable(seed) {
  const c = String((seed && seed.content) || '');
  return /<[a-z][\s\S]*>/i.test(c) || !!String((seed && seed.media_url) || '');
}

// ── 表结构 ─────────────────────────────────────────────────────────
let tablesEnsured = false;
async function ensureTables(pool) {
  if (tablesEnsured) return;
  await pool.query(`CREATE TABLE IF NOT EXISTS creative_loop_cfg (
    advertiser VARCHAR(128) PRIMARY KEY,
    enabled TINYINT DEFAULT 0,
    mode VARCHAR(16) DEFAULT 'dry_run',
    min_impressions INT DEFAULT 200,
    relative_gate TINYINT DEFAULT 1,
    image_mutations TINYINT DEFAULT 0,
    min_age_minutes INT DEFAULT 60,
    max_mutations_per_run INT DEFAULT 2,
    tone_mutations TINYINT DEFAULT 1,
    copy_mutations TINYINT DEFAULT 1,
    z_score DECIMAL(4,2) DEFAULT 1.96,
    interval_minutes INT DEFAULT 15,
    updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
  )`).catch(e => { if (!/already exists/i.test(e.message)) throw e; });
  await pool.query(`CREATE TABLE IF NOT EXISTS creative_loop_run (
    id BIGINT AUTO_INCREMENT PRIMARY KEY,
    advertiser VARCHAR(128) DEFAULT '', campaign_id INT DEFAULT 0,
    trigger_type VARCHAR(16) DEFAULT 'manual',
    dry_run TINYINT DEFAULT 1, status VARCHAR(16) DEFAULT 'ok',
    winner_creative_id INT DEFAULT 0, winner_wilson DECIMAL(8,5) DEFAULT 0,
    losers_paused INT DEFAULT 0, mutated INT DEFAULT 0,
    new_creative_ids TEXT NULL, detail TEXT NULL,
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    INDEX idx_adv (advertiser, created_at),
    INDEX idx_cid (campaign_id, created_at)
  )`).catch(e => { if (!/already exists/i.test(e.message)) throw e; });
  await pool.query(`CREATE TABLE IF NOT EXISTS creative_learning (
    id BIGINT AUTO_INCREMENT PRIMARY KEY,
    advertiser VARCHAR(128) DEFAULT '', campaign_id INT DEFAULT 0,
    creative_id INT DEFAULT 0, parent_id INT DEFAULT 0,
    kind VARCHAR(16) DEFAULT '', palette VARCHAR(32) DEFAULT '',
    impressions INT DEFAULT 0, clicks INT DEFAULT 0, conversions INT DEFAULT 0,
    ctr DECIMAL(10,6) DEFAULT 0, parent_ctr DECIMAL(10,6) DEFAULT 0,
    delta DECIMAL(10,6) DEFAULT 0,
    verdict VARCHAR(16) DEFAULT 'pending',
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
    UNIQUE KEY uk_creative (creative_id),
    INDEX idx_campaign (campaign_id, palette),
    INDEX idx_parent (parent_id)
  )`).catch(e => { if (!/already exists/i.test(e.message)) throw e; });
  // P1-7（2026-10-27 排期）：relative_gate 老库补列（幂等）
  await pool.query('ALTER TABLE creative_loop_cfg ADD COLUMN relative_gate TINYINT DEFAULT 1').catch(e => { if (!/duplicate|exists/i.test(e.message)) throw e; });
  // P2-8（2026-10-27 排期）：image_mutations 老库补列 + 语料记忆表
  await pool.query('ALTER TABLE creative_loop_cfg ADD COLUMN image_mutations TINYINT DEFAULT 0').catch(e => { if (!/duplicate|exists/i.test(e.message)) throw e; });
  await pool.query(`CREATE TABLE IF NOT EXISTS creative_corpus (
    creative_id INT PRIMARY KEY,
    advertiser VARCHAR(128) DEFAULT '', campaign_id INT DEFAULT 0,
    title VARCHAR(200) DEFAULT '', ctr DECIMAL(8,5) DEFAULT 0, impressions INT DEFAULT 0, clicks INT DEFAULT 0,
    features TEXT NULL,
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    INDEX idx_adv_ctr (advertiser, ctr DESC)
  )`).catch(e => { if (!/already exists/i.test(e.message)) throw e; });
  tablesEnsured = true;
}

// ── 配置读写 ───────────────────────────────────────────────────────
async function getCfg(pool, advertiser) {
  await ensureTables(pool);
  const [[row]] = await pool.query('SELECT * FROM creative_loop_cfg WHERE advertiser=?', [advertiser]).catch(() => [[null]]);
  return Object.assign({}, DEFAULT_CFG, row ? {
    enabled: Number(row.enabled) || 0, mode: row.mode || 'dry_run',
    min_impressions: Number(row.min_impressions) || DEFAULT_CFG.min_impressions,
    relative_gate: row.relative_gate == null ? DEFAULT_CFG.relative_gate : Number(row.relative_gate) ? 1 : 0,
    image_mutations: Number(row.image_mutations) || 0,
    min_age_minutes: Number(row.min_age_minutes) || 0,
    max_mutations_per_run: Math.max(1, Math.min(6, Number(row.max_mutations_per_run) || 2)),
    tone_mutations: Number(row.tone_mutations) ? 1 : 0,
    copy_mutations: Number(row.copy_mutations) ? 1 : 0,
    z_score: Number(row.z_score) || DEFAULT_CFG.z_score,
    interval_minutes: Math.max(5, Math.min(1440, Number(row.interval_minutes) || 15)),
  } : {}, advertiser ? { advertiser } : {});
}
async function setCfg(pool, advertiser, patch) {
  const cur = await getCfg(pool, advertiser);
  const next = Object.assign({}, cur, patch || {});
  const vals = [
    next.enabled ? 1 : 0, String(next.mode || 'dry_run') === 'live' ? 'live' : 'dry_run',
    Math.max(20, Math.min(100000, Number(next.min_impressions) || 200)),
    Math.max(0, Math.min(10080, Number(next.min_age_minutes) || 0)),
    Math.max(1, Math.min(6, Number(next.max_mutations_per_run) || 2)),
    next.tone_mutations ? 1 : 0, next.copy_mutations ? 1 : 0,
    Math.max(1, Math.min(3, Number(next.z_score) || 1.96)),
    Math.max(5, Math.min(1440, Number(next.interval_minutes) || 15)),
    next.relative_gate == null ? DEFAULT_CFG.relative_gate : (Number(next.relative_gate) ? 1 : 0),
    Math.max(0, Math.min(3, Number(next.image_mutations) || 0)),
  ];
  await pool.query(
    `INSERT INTO creative_loop_cfg (advertiser,enabled,mode,min_impressions,min_age_minutes,max_mutations_per_run,tone_mutations,copy_mutations,z_score,interval_minutes,relative_gate,image_mutations)
     VALUES (?,?,?,?,?,?,?,?,?,?,?,?)
     ON DUPLICATE KEY UPDATE enabled=VALUES(enabled),mode=VALUES(mode),min_impressions=VALUES(min_impressions),min_age_minutes=VALUES(min_age_minutes),
       max_mutations_per_run=VALUES(max_mutations_per_run),tone_mutations=VALUES(tone_mutations),copy_mutations=VALUES(copy_mutations),
       z_score=VALUES(z_score),interval_minutes=VALUES(interval_minutes),relative_gate=VALUES(relative_gate),image_mutations=VALUES(image_mutations)`,
    [advertiser].concat(vals));
  return getCfg(pool, advertiser);
}

// ── 学习反馈：把"哪类改动有效"记下来，供下一轮选调色板 ────────────────
/**
 * 下一轮色调调色板的探索/利用策略：
 *   没试过 → 优先（探索）；试过 → score = 0.5 + clamp(avgDelta*1000) − 试验次数惩罚；
 *   连续负效果（runs≥2 且 avgDelta<0）→ 强制降权（≈ 模型学到的"该方向无效"）。
 * 返回 {key,label,reason} —— reason 会写进 run.detail，运营能看到"为什么选了它"。
 */
async function pickTonePalette(pool, campaignId) {
  let stats = {};
  try {
    const [rows] = await pool.query(
      "SELECT palette, COUNT(*) runs, AVG(delta) avg_delta, SUM(verdict='rejected') rejected, SUM(verdict='promoted') promoted, MAX(updated_at) last FROM creative_learning WHERE campaign_id=? AND kind='tone' AND palette<>'' GROUP BY palette",
      [campaignId]).catch(() => [[]]);
    for (const r of rows) stats[r.palette] = {
      runs: Number(r.runs) || 0, avgDelta: Number(r.avg_delta) || 0,
      rejected: Number(r.rejected) || 0, promoted: Number(r.promoted) || 0, last: r.last,
    };
  } catch (e) {}
  const scored = TONE_PALETTES.map(p => {
    const s = stats[p.key];
    let score, reason;
    if (!s || s.runs === 0) { score = 1.0; reason = '未试过（探索）'; }
    else {
      score = 0.5 + Math.max(-0.4, Math.min(0.4, s.avgDelta * 1000)) - Math.min(0.3, 0.1 * s.runs);
      if (s.promoted > s.rejected) score += 0.15;
      if (s.runs >= 2 && s.avgDelta < 0) score -= 0.6;
      reason = '试过 ' + s.runs + ' 次，平均 ΔCTR ' + (s.avgDelta * 100).toFixed(2) + '%' + (s.runs >= 2 && s.avgDelta < 0 ? '（连续负效果，降权）' : '');
    }
    return { key: p.key, label: p.label, score, reason, last: s ? s.last : null };
  });
  scored.sort((a, b) => (b.score - a.score) || String(a.last || '').localeCompare(String(b.last || '')));
  return scored[0] || { key: 'warm', label: '暖色', score: 1, reason: '默认' };
}

/** 同步学习表：把派生变体的最新统计与 verdict 回写（被谁暂停 → rejected） */
async function syncLearnings(pool, campaignId, minImpr) {
  const out = { synced: 0, promoted: 0, rejected: 0 };
  try {
    const [rows] = await pool.query(
      `SELECT l.id, l.creative_id, l.parent_id, l.palette, l.kind,
              c.impressions ci, c.clicks cc, c.conversions cv, c.creative_status cs,
              p.impressions pi, p.clicks pc
       FROM creative_learning l
       JOIN creatives c ON c.id=l.creative_id
       LEFT JOIN creatives p ON p.id=l.parent_id
       WHERE l.campaign_id=?`, [campaignId]).catch(() => [[]]);
    for (const r of rows) {
      const ci = Number(r.ci) || 0, cc = Number(r.cc) || 0, pi = Number(r.pi) || 0, pc = Number(r.pc) || 0;
      const ctr = ci > 0 ? cc / ci : 0, pctr = pi > 0 ? pc / pi : 0;
      const delta = ci > 0 && pi > 0 ? ctr - pctr : 0;
      let verdict = 'pending';
      if (String(r.cs) === 'paused') verdict = 'rejected';
      else if (ci >= minImpr && pi >= minImpr) {
        verdict = delta > 0.002 && wilsonLower(cc, ci) > wilsonLower(pc, pi) ? 'promoted'
          : (delta < -0.002 ? 'rejected' : 'neutral');
      }
      await pool.query(
        'UPDATE creative_learning SET impressions=?, clicks=?, conversions=?, ctr=?, parent_ctr=?, delta=?, verdict=? WHERE id=?',
        [ci, cc, Number(r.cv) || 0, ctr, pctr, delta, verdict, r.id]).catch(() => {});
      out.synced++;
      if (verdict === 'promoted') out.promoted++;
      if (verdict === 'rejected') out.rejected++;
    }
  } catch (e) {}
  return out;
}

// ── 核心：跑一轮闭环 ────────────────────────────────────────────────
/**
 * @param {object} deps {pool, creativeAb, llm}
 * @param {object} opts {advertiser, campaign_id, dry_run, trigger, force}
 */
async function runCycle(deps, opts) {
  const { pool, creativeAb, llm } = deps;
  const o = opts || {};
  const advertiser = String(o.advertiser || '').trim();
  const campaignId = Number(o.campaign_id) || 0;
  await ensureTables(pool);
  const cfg = await getCfg(pool, advertiser);
  const dryRun = o.dry_run == null ? (cfg.mode !== 'live') : !!(o.dry_run === 1 || o.dry_run === true);
  const z = cfg.z_score;

  const [[camp]] = await pool.query('SELECT id,name,advertiser,creative_id FROM adv_campaign WHERE id=?', [campaignId]).catch(() => [[null]]);
  if (!camp) return { ok: false, error: 'campaign 不存在' };
  if (advertiser && camp.advertiser && camp.advertiser !== advertiser) return { ok: false, error: '越权：该计划不属于当前广告主' };
  if (!camp.advertiser) return { ok: false, error: '该计划未绑定广告主，无法进入闭环' };

  // 1) 候选素材：只看 approved（会被真实投放的）
  const [variants] = await pool.query(
    "SELECT id,title,content,media_url,type,format,creative_status,COALESCE(impressions,0) impressions,COALESCE(clicks,0) clicks,COALESCE(conversions,0) conversions, TIMESTAMPDIFF(MINUTE, created_at, NOW()) AS age_minutes FROM creatives WHERE campaign_id=? AND creative_status='approved'",
    [campaignId]).catch(() => [[]]);

  // 2) 统计判定：达标素材转化足够时按平滑转化率选胜者，否则按 Wilson 下界（CTR）；
  //    淘汰需同时"转化不占优 且 点击不占优"（详见下方 basis 段）
  // P1-7（2026-10-27 排期）：判胜门槛自适应。绝对门槛（200/500 曝光）对小广告主永远够不着
  // ——走查证实 6 次运行全部 insufficient。relative_gate=1 时改为相对口径：
  //   effMin = clamp(该广告主近 3 天日均曝光 ×5 ÷ 在跑素材数, 50, cfg.min_impressions)
  //   （日均×5 是"统计上够算 Wilson"的下限；摊到在跑素材数是因为曝光天然均摊到多素材；
  //     上限仍尊重广告主自己设的绝对门槛，最小 50 防 0/1 曝光的伪判胜）
  //   effAge = max(cfg.min_age_minutes, 72h)——小样本下不满 72h 的素材波动太大，不值得判。
  let effMin = cfg.min_impressions, effAge = cfg.min_age_minutes, gateBasis = 'absolute';
  if (cfg.relative_gate) {
    try {
      const [[dv]] = await pool.query(
        'SELECT COUNT(*) n FROM bid_win_log b JOIN adv_campaign a ON a.id=b.campaign_id WHERE a.advertiser=? AND b.billable=1 AND (b.is_test=0 OR b.is_test IS NULL) AND b.created_at > NOW() - INTERVAL 3 DAY', [camp.advertiser]).catch(() => [[{ n: 0 }]]);
      const [[dc]] = await pool.query(
        "SELECT COUNT(*) n FROM creatives WHERE campaign_id=? AND creative_status='approved'", [campaignId]).catch(() => [[{ n: 0 }]]);
      const daily = (Number(dv && dv.n) || 0) / 3;
      const spread = Math.max(1, Number(dc && dc.n) || 1);
      effMin = Math.max(50, Math.min(cfg.min_impressions, Math.ceil(daily * 5 / spread)));
      effAge = Math.max(cfg.min_age_minutes, 4320);
      gateBasis = 'relative(adv_daily=' + daily.toFixed(1) + ',spread=' + spread + ')';
    } catch (e) { /* 查询失败回落绝对门槛 */ }
  }
  const eligible = [];
  for (const v of variants || []) {
    const imps = Number(v.impressions) || 0, clicks = Number(v.clicks) || 0;
    const convs = Number(v.conversions) || 0;
    const b = wilsonBounds(clicks, imps, z);
    eligible.push({
      id: v.id, title: v.title, content: v.content, media_url: v.media_url, type: v.type, format: v.format,
      impressions: imps, clicks, conversions: convs,
      age_minutes: Number(v.age_minutes) || 0,
      ctr: imps > 0 ? clicks / imps : 0,
      // 平滑转化率（每千次曝光转化数，Gamma-Poisson 后验均值，弱先验 0.5 次/1000 曝光）：
      // 样本少时不会因为 1 个转化就冲到榜首，样本多时收敛到真实 conv/imp。
      conv_score: convScore(convs, imps),
      wilson_lower: +b.lower.toFixed(6), wilson_upper: +b.upper.toFixed(6),
      sufficient: imps >= effMin && Number(v.age_minutes) >= effAge,
    });
  }
  const enough = eligible.filter(v => v.sufficient);
  // 学习回写（任何运行都做：信息先于决策）
  const learning = await syncLearnings(pool, campaignId, effMin);

  const detail = {
    cfg: { min_impressions: effMin, min_age_minutes: effAge, z, mode: cfg.mode, relative_gate: !!cfg.relative_gate, gate_basis: gateBasis },
    variants_total: eligible.length, variants_sufficient: enough.length,
    learning,
  };
  const record = async (status, extra) => {
    const d = Object.assign({}, detail, extra || {});
    const [ins] = await pool.query(
      `INSERT INTO creative_loop_run (advertiser,campaign_id,trigger_type,dry_run,status,winner_creative_id,winner_wilson,losers_paused,mutated,new_creative_ids,detail)
       VALUES (?,?,?,?,?,?,?,?,?,?,?)`,
      [camp.advertiser, campaignId, String(o.trigger || 'manual').slice(0, 16), dryRun ? 1 : 0, status,
       d.winner ? d.winner.id : 0, d.winner ? d.winner.wilson_lower : 0,
       d.paused_ids ? d.paused_ids.length : 0, d.new_creative_ids ? d.new_creative_ids.length : 0,
       JSON.stringify(d.new_creative_ids || []), JSON.stringify(d).slice(0, 60000)]).catch(() => [{ insertId: 0 }]);
    return (ins && ins.insertId) || 0;
  };

  if (enough.length < 2) {
    // 低流量下的「可用方向」（2026-11-19）：此前 insufficient 只回一句"样本不够"，
    // 广告主拿到的是四个字，等于把"流量少"变成"系统没用"。纪律不变（不出胜者、不暂停、不建稿），
    // 但额外给一份 advisory 预览，让广告主知道「现在谁领先、还差多少曝光/多久能判」。
    //   · 排序口径固定 Wilson 下界：这一阶段转化样本必然不足，用 conv_score 会因 1 个转化翻盘；
    //   · need_impressions / need_minutes 是「距本计划当前门槛」的差额，随 relative_gate 自适应；
    //   · advisory=true 同时写进返回体与 run 记录，前端不会把预览当成结论。
    const preview = eligible.slice()
      .sort((a, b) => b.wilson_lower - a.wilson_lower)
      .map((v, i) => ({
        rank: i + 1, id: v.id, title: v.title,
        impressions: v.impressions, clicks: v.clicks, conversions: v.conversions,
        ctr: +v.ctr.toFixed(4), conv_score: v.conv_score,
        wilson_lower: v.wilson_lower, wilson_upper: v.wilson_upper,
        sufficient: v.sufficient,
        need_impressions: Math.max(0, effMin - v.impressions),
        need_minutes: Math.max(0, effAge - v.age_minutes),
      }));
    // 按本计划近 3 天曝光速度估算「还要多久才够判」——只做展示，不参与任何判定。
    let etaDays = null, dailyImps = null;
    try {
      const [[cv]] = await pool.query(
        'SELECT COUNT(*) n FROM bid_win_log WHERE campaign_id=? AND billable=1 AND (is_test=0 OR is_test IS NULL) AND created_at > NOW() - INTERVAL 3 DAY', [campaignId]).catch(() => [[{ n: 0 }]]);
      const n3 = Number(cv && cv.n) || 0;
      dailyImps = +(n3 / 3).toFixed(1);
      if (preview.length && dailyImps > 0) {
        const maxNeed = preview.reduce((s, v) => Math.max(s, v.need_impressions), 0);
        etaDays = +(maxNeed / dailyImps).toFixed(1);
      }
    } catch (e) { /* 估算失败不影响预览 */ }
    const advisory = {
      reason: enough.length === 0 ? 'no_variant_reaches_gate' : 'only_one_variant_reaches_gate',
      basis: 'wilson_lower',
      ranked: preview,
      gate: { min_impressions: effMin, min_age_minutes: effAge, gate_basis: gateBasis },
      daily_impressions_3d: dailyImps,
      eta_days: etaDays,
      // 明确边界：预览只是"当前谁看起来更好"，不是统计结论
      note: '样本未达判定门槛，仅供方向参考：不选胜者、不暂停、不生成新素材。' +
        (etaDays != null ? '按当前速度约 ' + etaDays + ' 天后可做正式判定。' : '本计划近 3 天无曝光，先跑量。'),
    };
    const runId = await record('insufficient', {
      advisory,
      note: enough.length === 0
        ? '没有同时满足「曝光 ≥ ' + effMin + ' 且上线 ≥ ' + effAge + ' 分钟」的已审素材（门槛口径：' + gateBasis + '）'
        : '仅 1 个素材达标：无对比基线，不做胜者判定（先补素材或多等样本）',
    });
    return { ok: true, status: 'insufficient', advisory, advisory_only: true, campaign_id: campaignId, dry_run: dryRun,
      run_id: runId, variants: enough, preview, needs: advisory.gate, eta_days: etaDays, note: advisory.note, detail };
  }

  // 需求③「识别高转化素材」（2026-11-16 修复）：此前胜者只按 CTR 的 Wilson 下界排序——
  // 点击多但不出单的素材会赢过点击少但转化高的素材，与"识别高转化"相反。
  // 现在：达标素材的转化总数 ≥ MIN_CONV_VERDICT 时按平滑转化率定胜负；样本不足退回 CTR，
  // 并在 detail.basis 里如实标注用的是哪套口径（不用 1 个转化定胜负）。
  const MIN_CONV_VERDICT = 5;
  const totalConv = enough.reduce((s, v) => s + (Number(v.conversions) || 0), 0);
  const basis = totalConv >= MIN_CONV_VERDICT ? 'conversions' : 'ctr';

  const winner = enough.slice().sort((a, b) => (basis === 'conversions' ? b.conv_score - a.conv_score : b.wilson_lower - a.wilson_lower))[0];
  // 淘汰口径随 basis 变：转化口径下必须「转化更差 且 点击也不占优」才判被支配，
  // 避免把高转化低 CTR 的素材误杀（只按 CTR 淘汰是旧版最危险的误伤）。
  const dominated = enough.filter(v => v.id !== winner.id && (
    basis === 'ctr'
      ? v.wilson_upper < winner.wilson_lower
      : (v.conv_score < winner.conv_score && v.wilson_upper < winner.wilson_lower)));
  detail.winner_basis = basis;
  detail.winner = { id: winner.id, title: winner.title, impressions: winner.impressions, clicks: winner.clicks, conversions: winner.conversions,
    ctr: +winner.ctr.toFixed(4), conv_score: winner.conv_score, wilson_lower: winner.wilson_lower, wilson_upper: winner.wilson_upper };
  detail.dominated = dominated.map(v => ({ id: v.id, title: v.title, wilson_upper: v.wilson_upper, ctr: +v.ctr.toFixed(4), conversions: v.conversions, conv_score: v.conv_score }));

  // 3) 自动暂停被支配素材（仅 live；dry_run 只报告）
  const pausedIds = [];
  if (dominated.length) {
    if (dryRun) { detail.would_pause = dominated.map(v => v.id); }
    else {
      for (const v of dominated) {
        await pool.query("UPDATE creatives SET creative_status='paused', review_note=CONCAT(COALESCE(review_note,''), ' | [CL] Wilson 支配性淘汰 at ', NOW()) WHERE id=? AND creative_status='approved'", [v.id]).catch(() => {});
        pausedIds.push(v.id);
      }
      await pool.query('UPDATE creative_learning SET verdict="rejected" WHERE creative_id IN (' + dominated.map(() => '?').join(',') + ')', dominated.map(v => v.id)).catch(() => {});
      detail.paused_ids = pausedIds;
    }
  }

  // 4) 变异：色调（确定性）+ 文案（LLM/启发式），总量 ≤ max_mutations_per_run
  const newCreativeIds = [];
  const mutations = [];
  const advertiserName = camp.advertiser;
  // 下一代编号：扫该计划已有 [CL 前缀的标题取最大序号 +1（JS 侧解析，避免 SQL 正则脆弱）
  let maxN = 0;
  try {
    const [clRows] = await pool.query("SELECT title FROM creatives WHERE campaign_id=? AND title LIKE '[CL%'", [campaignId]).catch(() => [[]]);
    for (const r of clRows || []) {
      const m = /^\[CL(\d+)/.exec(String(r.title || ''));
      if (m) maxN = Math.max(maxN, Number(m[1]) || 0);
    }
  } catch (e) {}
  const nextN = maxN + 1;

  const insertVariant = async (v) => {
    const [ins] = await pool.query(
      'INSERT INTO creatives (campaign_id,advertiser,format,type,title,content,media_url,landing_url,width,height,creative_status) VALUES (?,?,?,?,?,?,?,?,?,?,?)',
      [campaignId, advertiserName, v.format, v.type, v.title, v.content, v.media_url || '', v.landing_url || '', v.width || 0, v.height || 0, 'pending']);
    return (ins && ins.insertId) || 0;
  };

  if (cfg.tone_mutations && toneApplicable(winner)) {
    const pal = await pickTonePalette(pool, campaignId);
    const content = toneVariantContent(winner, paletteOf(pal.key));
    detail.tone_pick = { palette: pal.key, label: pal.label, reason: pal.reason };
    if (content) {
      mutations.push({
        kind: 'tone', palette: pal.key,
        title: '[CL' + nextN + '-T] ' + String(winner.title || '').replace(/^(\[CL[^\]]*\]\s*|\[AB-G\d+\]\s*)/, '').slice(0, 100) + ' · ' + pal.label,
        content, type: 'html', format: winner.format || 'banner',
        media_url: winner.media_url, landing_url: '', width: 320, height: 50,
      });
    }
  } else if (cfg.tone_mutations) {
    detail.tone_skip = '胜者素材既非 HTML 也无 media_url，色调变异不适用（仅文案变异）';
  }

  if (cfg.copy_mutations && mutations.length < cfg.max_mutations_per_run) {
    const seedDesc = [String(winner.title || '').replace(/^\[[^\]]*\]\s*/, ''), String(winner.content || '').replace(/<[^>]*>/g, ' ').slice(0, 120)]
      .filter(Boolean).join(' ').slice(0, 300);
    try {
      // P2-8：语料记忆回写消费端——把该广告主历史胜出文案（按 CTR 取 top3）显式喂给生成器，
      // "哪类改动有效"的记忆从 palette 扩展到文案本身；corpus 空则行为与原来完全一致。
      let corpusHint = '';
      try {
        const [ctop] = await pool.query(
          'SELECT title, ctr FROM creative_corpus WHERE advertiser=? AND creative_id<>? ORDER BY ctr DESC, impressions DESC LIMIT 3',
          [advertiserName, winner.id]).catch(() => [[]]);
        if (ctop && ctop.length) {
          corpusHint = '。参考该广告主历史胜出文案（按真实 CTR 排序）：' +
            ctop.map((t, i) => (i + 1) + ') ' + String(t.title || '').slice(0, 60) + '（CTR ' + (Number(t.ctr) * 100).toFixed(1) + '%）').join('；');
        }
      } catch (e) {}
      const ideas = await llm.generateAbVariants((seedDesc || ('campaign ' + campaignId)) + corpusHint, [winner.format || 'banner'], 1, { goal: 'creative_loop_next_gen' });
      const idea = (ideas && ideas[0]) || {};
      mutations.push({
        kind: 'copy', palette: '',
        title: '[CL' + nextN + '-C] ' + String(idea.title || ((seedDesc || '变体').slice(0, 24) + ' · 文案变体')).slice(0, 100),
        content: String((idea.subtitle || '') + ' | CTA: ' + (idea.cta || '')).slice(0, 2000) || seedDesc.slice(0, 200),
        type: (winner.format === 'video_outstream' || winner.format === 'rewarded') ? 'vast' : 'image',
        format: winner.format || 'banner', media_url: '', landing_url: idea.landing_url || '', width: 320, height: 50,
      });
    } catch (e) { detail.copy_error = e.message; }
  }

  // ── P2-8（2026-10-27 排期）：语料记忆回写——胜者进 creative_corpus，下轮文案变异带参考 ──
  // 与 creative_learning（palette 血缘）互补：corpus 存"什么文案赢过"，变异时显式喂给 LLM。
  if (winner && !dryRun) {
    try {
      await pool.query(
        'INSERT INTO creative_corpus (creative_id,advertiser,campaign_id,title,ctr,impressions,clicks) VALUES (?,?,?,?,?,?,?) ' +
        'ON DUPLICATE KEY UPDATE ctr=VALUES(ctr),impressions=VALUES(impressions),clicks=VALUES(clicks)',
        [winner.id, advertiserName, campaignId, String(winner.title || '').slice(0, 200), winner.ctr || 0, winner.impressions || 0, winner.clicks || 0]).catch(() => {});
    } catch (e) { detail.corpus_error = e.message; }
  }

  // ── P2-8：生成式改图 v2——真·重绘变异（第三类变异器，默认关）──────────
  // 开启条件：cfg.image_mutations>0 且 CREATIVE_IMAGE_GEN!=0 且胜者带图片素材。
  // 生成走平台已有的 creative/genClient（/images/generations，管理后台「生成模型配置」配 Key）。
  // 成本护栏：单轮 ≤ cfg.image_mutations 张 + 15min 节流；生成失败静默回落（本轮只有色调/文案变异）。
  if (winner && !dryRun && Number(cfg.image_mutations) > 0 && String(process.env.CREATIVE_IMAGE_GEN || '') !== '0'
      && winner.media_url && /\.(png|jpe?g|webp)(\?|$)/i.test(String(winner.media_url))) {
    try {
      const creativeAuto = require('./creative');   // 惰性加载（避免启动环）；池已在 server.js CAP_MODULES 挂好
      const gen = await Promise.race([
        creativeAuto.generateImage(
          '重绘一条广告图片。主题：' + String(winner.title || '').replace(/^\[[^\]]*\]\s*/, '').slice(0, 80) +
          '。描述：' + String(winner.content || '').replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').slice(0, 120) +
          '。要求：主体突出、构图简洁、留出文案区域，商业广告风格，不要出现文字乱码。', { size: '1024x1024' }),
        new Promise(resolve => setTimeout(() => resolve({ ok: false, reason: 'TIMEOUT' }), 90000)),
      ]);
      if (gen && gen.ok && gen.url) {
        mutations.push({
          kind: 'imagegen', palette: '',
          title: ('[CL' + nextN + '-G] ' + String(winner.title || '').replace(/^\[[^\]]*\]\s*/, '')).slice(0, 100),
          content: winner.content || '', type: 'image', format: winner.format || 'banner',
          media_url: gen.url, landing_url: '', width: 320, height: 50,
        });
        detail.imagegen = { ok: true, url: gen.url };
      } else {
        detail.imagegen = { ok: false, reason: (gen && gen.reason) || 'unknown' };
      }
    } catch (e) { detail.imagegen = { ok: false, reason: 'ERROR', error: e.message }; }
  }

  for (const m of mutations.slice(0, cfg.max_mutations_per_run)) {
    if (dryRun) { detail.would_create = (detail.would_create || []).concat([{ title: m.title, kind: m.kind, palette: m.palette }]); continue; }
    const id = await insertVariant(m);
    if (id) {
      newCreativeIds.push(id);
      await pool.query(
        'INSERT INTO creative_learning (advertiser,campaign_id,creative_id,parent_id,kind,palette) VALUES (?,?,?,?,?,?) ON DUPLICATE KEY UPDATE parent_id=VALUES(parent_id)',
        [advertiserName, campaignId, id, winner.id, m.kind, m.palette || '']).catch(() => {});
    }
  }
  (deps.creativeAb && deps.creativeAb.bust) && deps.creativeAb.bust(campaignId); // 变体名单缓存失效，下一拍即可参与轮换

  detail.new_creative_ids = newCreativeIds;
  const status = dryRun ? 'dry_run' : 'applied';
  const runId = await record(status, detail);
  return {
    ok: true, status, run_id: runId, campaign_id: campaignId, dry_run: dryRun,
    winner: detail.winner, dominated: detail.dominated, paused_ids: pausedIds,
    mutations: mutations.map(m => ({ kind: m.kind, palette: m.palette, title: m.title })),
    new_creative_ids: newCreativeIds, learning, tone_pick: detail.tone_pick || null,
    note: dryRun ? '预演：未暂停、未建稿；把 mode 切到 live 后同样规则自动执行' : '已执行：被支配素材已暂停，新素材 pending 待审（审核通过后自动进入 Thompson 轮换参与对比）',
  };
}

// ── 调度器：每 interval 对启用配置的广告主跑一轮 ─────────────────────
const running = new Set(); // advertiser:campaign 并发护栏
let timer = null;
async function tick(deps) {
  const { pool } = deps;
  try {
    await ensureTables(pool);
    await harvestPromotedToGround(pool).catch(e => console.error('[creative_loop] ground harvest', e.message));
    const [cfgs] = await pool.query('SELECT * FROM creative_loop_cfg WHERE enabled=1').catch(() => [[]]);
    for (const cfg of cfgs || []) {
      const adv = String(cfg.advertiser || '');
      if (!adv) continue;
      const [camps] = await pool.query("SELECT id FROM adv_campaign WHERE advertiser=? AND status=1 ORDER BY id DESC LIMIT 20", [adv]).catch(() => [[]]);
      for (const c of camps || []) {
        const key = adv + ':' + c.id;
        if (running.has(key)) continue;
        running.add(key);
        try {
          await runCycle(deps, { advertiser: adv, campaign_id: c.id, trigger: 'scheduler', dry_run: String(cfg.mode || 'dry_run') !== 'live' });
        } catch (e) { console.error('[creative_loop] run error', key, e.message); }
        finally { running.delete(key); }
      }
    }
  } catch (e) { console.error('[creative_loop] tick error', e.message); }
}

// ── 语料自动回流（2026-10-27 数据策略 P1-3）──
// 被验证有效的变体（verdict='promoted'）自动灌回语料库 creative_ground_input，
// 让素材库从"人工录入"变成"投放长出来的"——generate 时 attachGrounding 即可引用。
// 幂等：source_url 带 'creative-auto:promoted:<creative_id>' 指纹，NOT EXISTS 防重。
async function harvestPromotedToGround(pool) {
  const [rows] = await pool.query(
    `SELECT l.advertiser, l.creative_id, l.palette, c.title, c.content
       FROM creative_learning l JOIN creatives c ON c.id=l.creative_id
      WHERE l.verdict='promoted' AND c.content IS NOT NULL AND TRIM(c.content)<>''
        AND NOT EXISTS (SELECT 1 FROM creative_ground_input g WHERE g.source_url=CONCAT('creative-auto:promoted:', l.creative_id))
      ORDER BY l.id DESC LIMIT 50`).catch(() => [[]]);
  let n = 0;
  for (const r of rows || []) {
    await pool.query(
      'INSERT INTO creative_ground_input (advertiser,kind,title,content,source_url,meta_json) VALUES (?,?,?,?,?,?)',
      [r.advertiser, 'winning', '赢家变体·' + String(r.title || ('素材#' + r.creative_id)).slice(0, 60),
       String(r.content).slice(0, 2000), 'creative-auto:promoted:' + r.creative_id,
       JSON.stringify({ creative_id: r.creative_id, palette: r.palette || '', origin: 'creative-auto' })]).catch(() => {});
    n++;
  }
  if (n) console.log('[creative_loop] 语料回流：' + n + ' 条 promoted 变体已入 creative_ground_input');
  return n;
}
function startScheduler(deps) {
  if (String(process.env.CREATIVE_LOOP || '') === '0') return { started: false, reason: 'CREATIVE_LOOP=0' };
  if (timer) return { started: true, already: true };
  const intervalMs = Math.max(60000, Number(process.env.CREATIVE_LOOP_INTERVAL_MS || 15 * 60 * 1000));
  timer = setInterval(() => { tick(deps).catch(() => {}); }, intervalMs);
  if (timer.unref) timer.unref();
  const first = setTimeout(() => { tick(deps).catch(() => {}); }, 90 * 1000);
  if (first.unref) first.unref();
  return { started: true, interval_ms: intervalMs };
}
function schedulerState() { return { running: !!timer, env_disabled: String(process.env.CREATIVE_LOOP || '') === '0' }; }

/** 运行历史 / 学习记录 / 状态（前端面板用） */
async function listRuns(pool, opts) {
  const o = opts || {};
  const limit = Math.max(1, Math.min(200, Number(o.limit) || 30));
  const args = [];
  let where = '1=1';
  if (o.campaign_id) { where += ' AND campaign_id=?'; args.push(Number(o.campaign_id)); }
  if (o.advertiser) { where += ' AND advertiser=?'; args.push(String(o.advertiser)); }
  args.push(limit);
  const [rows] = await pool.query(`SELECT * FROM creative_loop_run WHERE ${where} ORDER BY id DESC LIMIT ?`, args).catch(() => [[]]);
  return (rows || []).map(r => { try { r.detail = JSON.parse(r.detail || 'null'); } catch (e) {} return r; });
}
async function listLearnings(pool, opts) {
  const o = opts || {};
  const limit = Math.max(1, Math.min(500, Number(o.limit) || 100));
  const args = [];
  let where = '1=1';
  if (o.campaign_id) { where += ' AND campaign_id=?'; args.push(Number(o.campaign_id)); }
  if (o.advertiser) { where += ' AND advertiser=?'; args.push(String(o.advertiser)); }
  args.push(limit);
  const [rows] = await pool.query(
    `SELECT l.*, c.title, c.creative_status FROM creative_learning l LEFT JOIN creatives c ON c.id=l.creative_id WHERE ${where} ORDER BY l.id DESC LIMIT ?`, args).catch(() => [[]]);
  return rows || [];
}
async function status(pool, advertiser) {
  const cfg = advertiser ? await getCfg(pool, advertiser) : null;
  const st = schedulerState();
  let counts = { runs: 0, mutations: 0, promoted: 0, rejected: 0 };
  try {
    const [[r1]] = await pool.query('SELECT COUNT(*) n FROM creative_loop_run WHERE advertiser=?', [advertiser]).catch(() => [[{}]]);
    const [[r2]] = await pool.query("SELECT COUNT(*) n FROM creative_learning WHERE advertiser=? AND kind='tone'", [advertiser]).catch(() => [[{}]]);
    const [[r3]] = await pool.query("SELECT COUNT(*) n FROM creative_learning WHERE advertiser=? AND verdict='promoted'", [advertiser]).catch(() => [[{}]]);
    const [[r4]] = await pool.query("SELECT COUNT(*) n FROM creative_learning WHERE advertiser=? AND verdict='rejected'", [advertiser]).catch(() => [[{}]]);
    counts = { runs: Number(r1.n) || 0, tone_variants: Number(r2.n) || 0, promoted: Number(r3.n) || 0, rejected: Number(r4.n) || 0 };
  } catch (e) {}
  return { ok: true, scheduler: st, cfg, counts, palettes: TONE_PALETTES.map(p => ({ key: p.key, label: p.label, filter: p.filter })) };
}

module.exports = {
  DEFAULT_CFG, TONE_PALETTES, ensureTables, getCfg, setCfg, runCycle, tick, startScheduler, schedulerState,
  listRuns, listLearnings, status, wilsonBounds, wilsonLower, convScore, pickTonePalette, toneVariantContent, toneApplicable,
};
