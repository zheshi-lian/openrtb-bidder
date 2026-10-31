# -*- coding: utf-8 -*-
r"""
生成 routes_creative_auto.js：
  ① 从 git HEAD 版 server.js 取回被删的 9 条 /api/creative-auto/* 路由（+ /api/creatives/upload）
  ② 从当前 server.js 取出 gen-ab（开头 10556-10559 + 实现 10637-10689）
  ③ 从 _tmp_insert.js 取出 analyze-ab / auto-pause，并做口径增强
输出：openrtb-bidder/routes_creative_auto.js（register(ctx) 形式，server.js 一行挂载）
"""
import io, os, re

ROOT = r'd:\训练数据\AI广告\openrtb-bidder'
HEAD = r'd:\训练数据\tmp_head_server.js'
CUR = os.path.join(ROOT, 'server.js')
TMP = os.path.join(ROOT, '_tmp_insert.js')
OUT = os.path.join(ROOT, 'routes_creative_auto.js')

head = io.open(HEAD, encoding='utf-8', errors='replace').read().split('\n')
cur = io.open(CUR, encoding='utf-8', errors='replace').read().split('\n')


def seg(lines, a, b):
    """1-based 闭区间"""
    return '\n'.join(lines[a - 1:b])


# ---------- ① HEAD 版创意自动化区块（6990-7089） ----------
assert 'creative-auto' in head[6989] or '创意自动化' in head[6989], head[6989]
restored = seg(head, 6990, 7089)
print('restored 区块行数:', restored.count('\n') + 1)
# server.js 已注册 /api/creative-auto 前缀鉴权，这里去掉重复的 app.use，避免双重中间件
restored = '\n'.join([l for l in restored.split('\n')
                      if "app.use('/api/creative-auto'" not in l])

# ---------- ② gen-ab（当前 server.js） ----------
assert 'gen-ab' in cur[10555], cur[10555]
assert cur[10689].strip() == '});', cur[10689]
gen_head = seg(cur, 10556, 10559)
gen_body = seg(cur, 10637, 10689)
# 外层 register 已 require('./llm')，去掉 gen-ab 内部重复声明（避免同名遮蔽造成误读）
gen_body = '\n'.join([l for l in gen_body.split('\n') if "require('./llm')" not in l])
print('gen-ab 开头/实现行数:', gen_head.count('\n') + 1, gen_body.count('\n') + 1)

# ---------- ③ analyze-ab / auto-pause（增强版） ----------
ANALYZE = r'''
// ===== A/B 实验闭环：聚合分析 → 判定胜出组 → 一键暂停低效素材 =====
// 与素材库「③ 效果优选闭环」面板、前端 autoPauseTail（每小时巡检）配套。
// 口径纪律：样本不足不下结论——impressions < MIN_IMPR 的组只给 INSUFFICIENT，不当 WINNER/UNDERPERFORMING。
app.get('/api/creative-auto/analyze-ab', security.requireAuth('admin', 'advertiser'), async (req, res) => {
  const MIN_IMPR = Number(req.query.min_impr || 200);     // 判定所需最小曝光
  const cid = Number(req.query.campaign_id || 0);
  const sortBy = String(req.query.sort_by || 'ecpm');     // ecpm | ctr | cvr
  try {
    const where = ["c.title LIKE '[AB-G%'", "c.creative_status IN ('approved','pending','paused')"];
    const args = [];
    if (cid) { where.push('c.campaign_id = ?'); args.push(cid); }
    const [rows] = await pool.query(
      "SELECT c.id, c.campaign_id, c.title, c.format, c.creative_status, " +
      "COALESCE(c.impressions,0) impressions, COALESCE(c.clicks,0) clicks, " +
      "COALESCE(c.conversions,0) conversions, COALESCE(c.spend_micros,0) spend_micros, " +
      "CASE " +
      "WHEN c.title LIKE '[AB-G1]%' THEN 'AB-G1' WHEN c.title LIKE '[AB-G2]%' THEN 'AB-G2' " +
      "WHEN c.title LIKE '[AB-G3]%' THEN 'AB-G3' WHEN c.title LIKE '[AB-G4]%' THEN 'AB-G4' " +
      "WHEN c.title LIKE '[AB-G5]%' THEN 'AB-G5' ELSE 'OTHER' END AS ab_group " +
      "FROM creatives c WHERE " + where.join(' AND ') + " ORDER BY c.id", args);
    if (!rows.length) return res.json({ ok: true, analysis: [], bestGroup: null, message: 'No A/B experiment data found' });

    const g = {};
    for (const c of rows) {
      const k = c.ab_group || 'OTHER';
      g[k] = g[k] || { group: k, creatives: [], impressions: 0, clicks: 0, conversions: 0, spend_micros: 0 };
      g[k].creatives.push({ id: c.id, title: c.title, format: c.format, status: c.creative_status });
      g[k].impressions += Number(c.impressions) || 0;
      g[k].clicks += Number(c.clicks) || 0;
      g[k].conversions += Number(c.conversions) || 0;
      g[k].spend_micros += Number(c.spend_micros) || 0;
    }
    const analysis = Object.values(g).map(x => {
      const ctr = x.impressions > 0 ? x.clicks / x.impressions : 0;
      const cvr = x.clicks > 0 ? x.conversions / x.clicks : 0;
      // eCPM(元) = spend_micros / 1e6 / impressions * 1000
      const ecpm = x.impressions > 0 ? (x.spend_micros / 1e6) / x.impressions * 1000 : 0;
      return Object.assign({}, x, {
        ctr: +(ctr * 100).toFixed(3), cvr: +(cvr * 100).toFixed(3), ecpm: +ecpm.toFixed(3),
        spend_cny: +(x.spend_micros / 1e6).toFixed(4),
        sufficient: x.impressions >= MIN_IMPR,
      });
    });

    // 只在样本足够的组里判胜出，避免"2 次曝光的组被判 WINNER"
    const eligible = analysis.filter(x => x.sufficient);
    let best = null;
    if (eligible.length) {
      best = eligible.reduce((a, b) => (Number(b[sortBy]) > Number(a[sortBy]) ? b : a), eligible[0]);
    }
    for (const x of analysis) {
      if (!x.sufficient) x.status = 'INSUFFICIENT';
      else if (!best) x.status = 'SINGLE';
      else x.status = x.group === best.group ? 'WINNER' : 'UNDERPERFORMING';
    }
    res.json({
      ok: true, analysis, sort_by: sortBy, min_impr: MIN_IMPR,
      bestGroup: best ? { group: best.group, ctr: best.ctr, cvr: best.cvr, ecpm: best.ecpm } : null,
      suggestion: best
        ? ('胜出组 ' + best.group + '（' + sortBy + ' 最优）；其余组可暂停，建议暂停比例 0.5')
        : '样本不足（每组需 ≥ ' + MIN_IMPR + ' 次曝光），暂时不做判定',
      message: 'Found ' + analysis.length + ' A/B groups' + (best ? ', winner: ' + best.group : ''),
    });
  } catch (err) {
    console.error('[/api/creative-auto/analyze-ab]', err && err.message);
    res.status(500).json({ error: 'Internal server error', message: err && err.message });
  }
});
app.post('/api/creative-auto/analyze-ab', security.requireAuth('admin', 'advertiser'), async (req, res) => {
  // 前端若用 POST 调用，转发到同一套逻辑（保持 GET 为唯一实现，避免两份口径）
  req.query = Object.assign({}, req.query, req.body || {});
  try { return res.redirect(307, '/api/creative-auto/analyze-ab?' + new URLSearchParams(req.query).toString()); }
  catch (e) { res.status(500).json({ error: e.message }); }
});

// 自动暂停：只暂停「样本足够 + 非胜出组」的素材，且写审计日志，暂停原因可回溯
app.post('/api/creative-auto/auto-pause', security.requireAuth('admin', 'advertiser'), async (req, res) => {
  const b = req.body || {};
  const cid = Number(b.campaign_id);
  if (!cid) return res.status(400).json({ error: 'campaign_id required' });
  const pauseRatio = Math.min(1, Math.max(0, Number(b.ratio || 0.5)));
  const dryRun = b.dry_run === 1 || b.dry_run === true;
  try {
    const [rows] = await pool.query(
      "SELECT c.id, c.title, COALESCE(c.impressions,0) impressions, COALESCE(c.clicks,0) clicks, " +
      "COALESCE(c.conversions,0) conversions, COALESCE(c.spend_micros,0) spend_micros, c.creative_status " +
      "FROM creatives c WHERE c.campaign_id = ? AND c.title LIKE '[AB-G%' AND c.creative_status IN ('approved','pending')",
      [cid]);
    if (!rows.length) return res.json({ ok: true, pausedCount: 0, candidates: [], message: '该计划下没有 A/B 素材' });

    const MIN_IMPR = Number(b.min_impr || 200);
    const scored = rows.map(c => {
      const impr = Number(c.impressions) || 0;
      const ctr = impr > 0 ? (Number(c.clicks) || 0) / impr : 0;
      const ecpm = impr > 0 ? (Number(c.spend_micros) / 1e6) / impr * 1000 : 0;
      return Object.assign({}, c, { ctr: +(ctr * 100).toFixed(3), ecpm: +ecpm.toFixed(3), sufficient: impr >= MIN_IMPR });
    });
    const eligible = scored.filter(c => c.sufficient);
    if (eligible.length < 2) {
      return res.json({ ok: true, pausedCount: 0, candidates: scored, message: '样本不足（≥2 组且每组 ≥' + MIN_IMPR + ' 曝光），不做自动暂停' });
    }
    eligible.sort((a, b2) => b2.ecpm - a.ecpm);           // eCPM 高的留着
    const keep = Math.max(1, Math.ceil(eligible.length * (1 - pauseRatio)));
    const toPause = eligible.slice(keep);
    let paused = 0;
    if (!dryRun) {
      for (const c of toPause) {
        await pool.query("UPDATE creatives SET creative_status='paused' WHERE id=?", [c.id]);
        paused++;
      }
      try {
        await pool.query(
          "INSERT INTO creative_ab_audit (campaign_id, action, ratio, paused_ids, reason, created_at) VALUES (?,?,?,?,?,NOW())",
          [cid, 'AUTO_PAUSE', pauseRatio, JSON.stringify(toPause.map(c => c.id)), 'A/B 尾部素材自动暂停（eCPM 排序）']);
      } catch (e) { /* 审计表未建不影响主流程 */ }
    }
    res.json({
      ok: true, dry_run: dryRun, pausedCount: dryRun ? 0 : paused,
      candidates: scored, to_pause: toPause.map(c => ({ id: c.id, title: c.title, ecpm: c.ecpm, ctr: c.ctr })),
      message: dryRun ? ('[预演] 将暂停 ' + toPause.length + ' 条') : ('Auto-paused ' + paused + ' underperforming creatives'),
    });
  } catch (err) {
    console.error('[/api/creative-auto/auto-pause]', err && err.message);
    res.status(500).json({ error: 'Internal server error', message: err && err.message });
  }
});
'''

GEN_AB = gen_head + '\n' + gen_body + '\n});\n'

TPL = r'''/**
 * 创意自动化路由（AI Creative Studio）
 * ---------------------------------------------------------------
 * 为什么外置：server.js 已 755KB，往里塞路由曾造成一次"路由处理器未闭合 →
 * 后续顶层代码（含 express.static 与 app.listen）被吞进 handler 体内"的
 * 事故（2026-10-18 走查发现）。这里把 /api/creative-auto/* 与 A/B 闭环
 * 全部收敛到一个文件，server.js 只保留一行挂载。
 *
 * 挂载方式（server.js）：
 *   require('./routes_creative_auto')({ app, pool, security, creativeAuto, creativeAb, path, fs, crypto });
 *
 * 权限口径：
 *   - 生成/解析/可玩/DCO/i18n/分析/暂停：admin + advertiser（广告主自助）
 *   - 生成模型配置（含 api_key）：仅 admin（平台级密钥，不给租户）
 */
module.exports = function register(ctx) {
  const { app, pool, security, creativeAuto, creativeAb, path, fs, crypto } = ctx || {};
  if (!app || !pool || !security) throw new Error('[routes_creative_auto] missing ctx: app/pool/security');
  const llm = require('./llm');

__RESTORED__

  // ===== gen-ab：LLM 批量生成 A/B 素材变体（未配置 Key / 熔断时回落启发式模板）=====
__GEN_AB__

__ANALYZE__

  return {
    routes: [
      '/api/creative-auto/generate', '/api/creative-auto/playable', '/api/creative-auto/video',
      '/api/creative-auto/dco', '/api/creative-auto/i18n', '/api/creative-auto/capabilities',
      '/api/creative-auto/gen-config', '/api/creative-auto/generate-image', '/api/creative-auto/generate-video',
      '/api/creative-auto/gen-ab', '/api/creative-auto/analyze-ab', '/api/creative-auto/auto-pause',
      '/api/creatives/upload',
    ],
  };
};
'''

out = (TPL.replace('__RESTORED__', restored)
          .replace('__GEN_AB__', GEN_AB)
          .replace('__ANALYZE__', ANALYZE))
io.open(OUT, 'w', encoding='utf-8', newline='\n').write(out)
print('written ->', OUT, len(out), 'bytes')
