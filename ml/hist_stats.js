'use strict';
// ml/hist_stats.js —— 历史表现特征（campaign / creative / publisher 三个粒度）
// ──────────────────────────────────────────────────────────────────────────
// 为什么单独做而不用 ml/feature_store.js：
//   feature_store.js 的注册表里确实有 campaign_ctr / creative_ctr / publisher_cvr，
//   但 server.js 在线构造 ctx 时 stats 传的是 {cImps:0,cClicks:0,cConv:0,ageDays:0}
//   —— 全零。smoothRate(0,0,prior,k) 恒等于先验常量，这三个特征在线等于没接。
//   另外它的 log() 采样率只有 20%(FEATURE_LOG_RATE)，拿来训练还会让样本分布偏离。
//   所以这里按"在线/离线同一份实现"的原则单独实现，并和 DMP 一样定期刷新 + 内存查表。
//
// 用法：hist_stats.ctrOf('campaign', id) / ('creative', id) / ('publisher', name)
//       hist_stats.freqOf(deviceId) 委托给 dmp 的设备画像（曝光计数）
//
// 点时间正确性：离线导出侧由 export_reallog.js 按时间升序逐行滚动统计（同 dmp）；
//   在线侧拿到的是"截至当前"的累计值，与训练样本"截至该行时刻"的累计值同语义。

const K = 20;                 // 先验强度：小样本时向大盘均值收缩
const FREQ_CAP = 200;         // 频次归一化上限

function logit(p) { const q = Math.max(1e-6, Math.min(1 - 1e-6, Number(p) || 0)); return Math.log(q / (1 - q)); }
// 平滑点击率：向 base 收缩，避免 1/2 曝光算出 50% CTR 这种噪声特征
function smoothRate(clicks, imps, base) { return (Number(clicks || 0) + base * K) / (Number(imps || 0) + K); }
// 归一到 [0,1]：以 logit 0 为中心、±4 个 logit 单位映射到 0/1
function normRate(x) { return (Math.max(-1, Math.min(1, logit(x) / 4)) + 1) / 2; }
function normFreq(n) { return Math.log1p(Math.max(0, Number(n) || 0)) / Math.log1p(FREQ_CAP); }

let _pool = null;
let _camp = new Map(), _cre = new Map(), _pub = new Map();
let _base = 0.02, _ts = 0, _timer = null;
const REFRESH_MS = Number(process.env.HIST_STATS_REFRESH_MS || 600000);

function attachPool(p) { _pool = p; }

async function refresh() {
  if (!_pool) return null;
  try {
    // 三个粒度一条聚合 SQL；用一次 join 拿点击/转化，避免多次往返
    const [rows] = await _pool.query(
      `SELECT w.campaign_id cid, w.creative_id crid, w.publisher pub,
              COUNT(DISTINCT w.imp_id) imps,
              COUNT(DISTINCT IF(c.type='click', c.imp_id, NULL)) clicks,
              COUNT(DISTINCT IF(c.type='conversion', c.imp_id, NULL)) convs
       FROM bid_win_log w LEFT JOIN conv_log c ON c.imp_id = w.imp_id
       WHERE w.billable=1 AND w.is_test=0
         -- 2026-11-01 去污：只统计已分类的生产成交——unknown=历史行（分类上线前），
         -- internal=本机/内网走查（routes_ssp R8-0 剥离），bot=机器判定。它们的 CTR
         -- 分布不代表真人，会污染 ranking 的 base CTR 先验。
         AND w.traffic_class NOT IN ('unknown','internal','bot','demo')
       GROUP BY w.campaign_id, w.creative_id, w.publisher`);
    let ti = 0, tc = 0;
    const camp = new Map(), cre = new Map(), pub = new Map();
    const bump = (m, k, r) => { const o = m.get(k) || { imps: 0, clicks: 0, convs: 0 }; o.imps += r.imps; o.clicks += r.clicks; o.convs += r.convs; m.set(k, o); };
    for (const r of rows) {
      const s = { imps: Number(r.imps) || 0, clicks: Number(r.clicks) || 0, convs: Number(r.convs) || 0 };
      ti += s.imps; tc += s.clicks;
      bump(camp, Number(r.cid) || 0, s);
      bump(cre, Number(r.crid) || 0, s);
      bump(pub, String(r.pub || ''), s);
    }
    _base = ti ? tc / ti : 0.02;
    _camp = camp; _cre = cre; _pub = pub; _ts = Date.now();
    // 2026-11-01 去污护栏：已分类样本太少（<1000 曝光）时 base/分段 CTR 会被小样本抖动——
    // 此时回落到全量生产口径（含 unknown 历史）重算一遍并标 degraded，让消费方知道这是
    // 过渡基线；internal 污染在样本攒够前的残余影响，好过小样本抖动。
    if (ti < 1000) {
      const [rows2] = await _pool.query(
        `SELECT w.campaign_id cid, w.creative_id crid, w.publisher pub,
                COUNT(DISTINCT w.imp_id) imps,
                COUNT(DISTINCT IF(c.type='click', c.imp_id, NULL)) clicks,
                COUNT(DISTINCT IF(c.type='conversion', c.imp_id, NULL)) convs
         FROM bid_win_log w LEFT JOIN conv_log c ON c.imp_id = w.imp_id
         WHERE w.billable=1 AND w.is_test=0
         GROUP BY w.campaign_id, w.creative_id, w.publisher`);
      let ti2 = 0, tc2 = 0;
      const camp2 = new Map(), cre2 = new Map(), pub2 = new Map();
      for (const r of (rows2 || [])) {
        const s = { imps: Number(r.imps) || 0, clicks: Number(r.clicks) || 0, convs: Number(r.convs) || 0 };
        ti2 += s.imps; tc2 += s.clicks;
        bump(camp2, Number(r.cid) || 0, s); bump(cre2, Number(r.crid) || 0, s); bump(pub2, String(r.pub || ''), s);
      }
      if (ti2 > ti) {
        _base = ti2 ? tc2 / ti2 : 0.02;
        _camp = camp2; _cre = cre2; _pub = pub2;
        return { campaigns: camp2.size, creatives: cre2.size, publishers: pub2.size, base: +_base.toFixed(4), degraded: 'classified_samples_lt_1000' };
      }
    }
    return { campaigns: camp.size, creatives: cre.size, publishers: pub.size, base: +_base.toFixed(4) };
  } catch (e) { return { error: e.message }; }
}

// 在线查询：返回已归一的特征值（与 preprocess.normDense 的输出同量纲）
function ctrOf(kind, key) {
  const m = kind === 'campaign' ? _camp : kind === 'creative' ? _cre : _pub;
  const s = m.get(kind === 'publisher' ? String(key || '') : Number(key) || 0);
  if (!s || !s.imps) return 0.5;                      // 无历史 → 中性值（logit 0）
  return normRate(smoothRate(s.clicks, s.imps, _base));
}
function cvrOf(kind, key) {
  const m = kind === 'campaign' ? _camp : kind === 'creative' ? _cre : _pub;
  const s = m.get(kind === 'publisher' ? String(key || '') : Number(key) || 0);
  if (!s || !s.clicks) return 0.5;
  return normRate(smoothRate(s.convs, s.clicks, _base));
}
// 设备频次（本次之前的曝光数）委托 DMP 画像，避免重复维护一套设备表
function freqOf(deviceId) {
  try { const d = require('./dmp'); const p = d.profileOf(deviceId); return normFreq(p ? p.imps : 0); } catch (e) { return 0; }
}

function init(p) {
  attachPool(p);
  refresh().then(r => { if (r && !r.error) console.log('[hist_stats] 历史表现特征已加载: ' + JSON.stringify(r)); });
  if (_timer) clearInterval(_timer);
  _timer = setInterval(() => refresh(), REFRESH_MS);
  if (_timer.unref) _timer.unref();
}
function stats() { return { campaigns: _camp.size, creatives: _cre.size, publishers: _pub.size, base: +_base.toFixed(4), updated_at: _ts }; }

module.exports = {
  K, FREQ_CAP, logit, smoothRate, normRate, normFreq,
  attachPool, init, refresh, ctrOf, cvrOf, freqOf, stats,
};
