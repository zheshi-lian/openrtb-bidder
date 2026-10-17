'use strict';
// ml/dmp.js —— 自建 DMP：用平台自己的曝光/点击/转化回流给设备打人群标签
// ──────────────────────────────────────────────────────────────────────────
// 替换掉原来的"假人群"：export_reallog.js 里 crowdOf(device_id) = hash(device_id)%5。
// 它与用户行为毫无关系，更糟的是——回流的标签正是按同一个 hash%5 生成的，
// 等于把【真值本身】当成特征喂给模型（oracle feature）。实测 AUC 里有一部分是这么来的。
//
// 自建 DMP 的做法：按 device_id 聚合历史曝光/点击，用贝叶斯平滑算 CTR，
// 再按全量设备的四分位切成人群档位。特点：
//   · 点时间正确：某条样本用到的人群档，只由【它之前】的历史算出（导出侧逐行滚动）
//   · 冷启动保护：曝光数 < MIN_IMPS 不给标签（档位 0 = 未知），避免 1/2 曝光算出 50% CTR
//   · 在线/离线同一份实现：在线查 segmentOf()，离线导出调用同一个 segOf()
//
// 局限（诚实说明）：这是"站内行为人群"，不是第三方 DMP 的人口属性/兴趣标签。
// 真正的兴趣画像需要外部数据源或更长的行为序列，短期拿不到。

const MIN_IMPS = 12;   // 低于该曝光数不给人群标签。曝光太少时 CTR 估计几乎全是噪声，
                       // 给标签反而比"承认不知道"更糟（实测 MIN_IMPS=5 时人群特征几乎无用）
const K = 5;           // 先验强度（等价样本量）
// 对数几率（log-odds）空间收缩。为什么不在比率空间直接收缩：CTR 有界在 (0,1)，
// 低 CTR 设备的抽样噪声是右偏的，在比率空间做线性收缩会让低端被系统性抬高，
// 分档边界随之偏移。logit 空间噪声近似对称，收缩更稳。
function logit(p) { const q = Math.max(1e-6, Math.min(1 - 1e-6, Number(p) || 0)); return Math.log(q / (1 - q)); }
// Haldane 修正：clicks=0 或 =n 时 logit 会发散，加 0.5 平滑
function smoothLogit(clicks, imps, base) {
  const n = Number(imps) || 0;
  if (n <= 0) return logit(base);
  const p = (Number(clicks) || 0) + 0.5;
  return (n * logit(p / (n + 1)) + K * logit(base)) / (n + K);
}

// 稳定哈希（与旧 crowdOf 同构，仅用于给"真实潜在人群"编号以生成标签，不作为特征）
function hash5(id) { const s = String(id || ''); let h = 0; for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) >>> 0; return h % 5; }
function smooth(clicks, imps, base) { return smoothLogit(clicks, imps, base); }

// 四分位切点：由"有足够历史"的设备群体算出，在线离线共用同一组切点
function cutsFrom(list) {
  const a = list.slice().sort((x, y) => x - y);
  if (a.length < 4) return [];
  const q = (p) => a[Math.min(a.length - 1, Math.floor(p * a.length))];
  return [q(0.25), q(0.5), q(0.75)];
}

// 人群档位：0=冷启动/未知，1=低，2=中低，3=中高，4=高价值
function segOf(imps, clicks, base, cuts) {
  if (Number(imps || 0) < MIN_IMPS) return 0;
  if (!cuts || !cuts.length) return 0;
  const s = smoothLogit(clicks, imps, base);
  let g = 1;
  for (const c of cuts) if (s >= c) g++;
  return Math.min(4, g);
}

// ── 素材标签缓存（与人群画像同源刷新，在线查表零 I/O）──
let _ctags = new Map();
async function refreshCreativeTags() {
  if (!_pool) return null;
  try {
    const [rows] = await _pool.query('SELECT campaign_id, tag_key FROM creative_tags');
    const m = new Map();
    for (const r of rows) m.set(Number(r.campaign_id), String(r.tag_key || 'unknown'));
    _ctags = m;
    return m.size;
  } catch (e) { return null; }
}
// 在线查询：素材内容标签。取不到（未打标/新素材）回落 unknown
function creativeTagOf(cid) { return _ctags.get(Number(cid)) || 'unknown'; }

let _pool = null, _prof = new Map(), _base = 0.02, _cuts = [], _ts = 0, _timer = null;
const REFRESH_MS = Number(process.env.DMP_REFRESH_MS || 600000);   // 10 分钟

function attachPool(p) { _pool = p; }

async function refresh() {
  if (!_pool) return null;
  try {
    const [impRows] = await _pool.query(
      `SELECT device_id did, COUNT(*) imps FROM bid_win_log
       WHERE billable=1 AND is_test=0 AND device_id IS NOT NULL AND device_id<>''
       GROUP BY device_id`);
    const [clkRows] = await _pool.query(
      `SELECT w.device_id did, COUNT(DISTINCT c.imp_id) clicks
       FROM conv_log c JOIN bid_win_log w ON w.imp_id = c.imp_id
       WHERE c.type='click' AND w.device_id IS NOT NULL AND w.device_id<>''
       GROUP BY w.device_id`);
    const imps = new Map(), clicks = new Map();
    let ti = 0, tc = 0;
    for (const r of impRows) { imps.set(r.did, Number(r.imps) || 0); ti += Number(r.imps) || 0; }
    for (const r of clkRows) { clicks.set(r.did, Number(r.clicks) || 0); tc += Number(r.clicks) || 0; }
    _base = ti ? tc / ti : 0.02;
    const prof = new Map();
    const eligible = [];
    for (const [did, n] of imps) {
      const c = clicks.get(did) || 0;
      prof.set(did, { imps: n, clicks: c });
      if (n >= MIN_IMPS) eligible.push(smoothLogit(c, n, _base));
    }
    await refreshCreativeTags();
    _cuts = cutsFrom(eligible);
    _prof = prof;
    _ts = Date.now();
    return { devices: prof.size, labeled: eligible.length, base: +_base.toFixed(4), cuts: _cuts.map(x => +x.toFixed(4)) };
  } catch (e) { return { error: e.message }; }
}

function init(p) {
  attachPool(p);
  refresh().then(r => { if (r && !r.error) console.log('[dmp] 人群画像已加载: ' + JSON.stringify(r)); });
  if (_timer) clearInterval(_timer);
  _timer = setInterval(() => refresh(), REFRESH_MS);
  if (_timer.unref) _timer.unref();
}

// 在线查询：竞价热路径只读内存 Map，无 I/O
function segmentOf(deviceId) {
  const p = _prof.get(String(deviceId || ''));
  if (!p) return 0;
  return segOf(p.imps, p.clicks, _base, _cuts);
}
function profileOf(deviceId) { return _prof.get(String(deviceId || '')) || null; }
function stats() { return { devices: _prof.size, base: +_base.toFixed(4), cuts: _cuts.map(x => +x.toFixed(4)), updated_at: _ts }; }
// 离线导出用：给定"当前滚动计数"算档位（点时间正确）
function segOfRolling(imps, clicks, base, cuts) { return segOf(imps, clicks, base, cuts); }

module.exports = {
  MIN_IMPS, K, hash5, smooth, smoothLogit, cutsFrom, segOf, segOfRolling,
  attachPool, init, refresh, segmentOf, profileOf, stats,
  refreshCreativeTags, creativeTagOf,
};
