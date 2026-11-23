'use strict';
// data_coop.js —— P3-11：AI 应用数据合作社（合规优先，默认关闭）
// ──────────────────────────────────────────────────────────────────────────
// 想法：多方在不暴露原始数据的前提下联合计算（类似 data clean room）。
// 复用身份图谱做跨端关联，产出"某品类的跨 App 行为分布"给参与方。
//
// ⚠ 这是我评估过风险最高的一个功能，所以实现上刻意保守：
//   1. 默认关闭，必须显式设 DATA_COOP=1 才启用
//   2. 只出【聚合结果】，且聚合结果必须满足最小基数（k-anonymity），
//      低于阈值的分组直接不返回 —— 小分组是可被反推的主要途径
//   3. 参与者必须显式加入，且可随时退出（退出即停止参与，历史聚合不追溯）
//   4. 不落任何 device_id / 个人信息，只存聚合数
//
// 什么时候该开：至少 3 家参与方、每家 ≥1000 活跃设备、且已签署数据共享协议。
// 现在规模（5.7 万设备节点、18 个 App）远不满足 —— 所以默认关着。

const ENABLED = process.env.DATA_COOP === '1';
const MIN_BUCKET = Number(process.env.DATA_COOP_MIN_BUCKET || 50);   // k-anonymity 阈值

async function ensureTable(pool) {
  await pool.query(`CREATE TABLE IF NOT EXISTS data_coop_member (
    id BIGINT AUTO_INCREMENT PRIMARY KEY,
    publisher VARCHAR(128) NOT NULL UNIQUE,
    joined_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    status VARCHAR(16) DEFAULT 'active',   -- active / exited
    note VARCHAR(300) DEFAULT ''
  )`);
}
async function members(pool) {
  if (!pool) return [];
  try {
    await ensureTable(pool);
    const [rows] = await pool.query("SELECT publisher, joined_at, status FROM data_coop_member WHERE status='active' ORDER BY joined_at DESC");
    return rows;
  } catch (e) { return []; }
}
async function join(pool, publisher) {
  if (!pool || !publisher) return false;
  try {
    await ensureTable(pool);
    await pool.query(`INSERT INTO data_coop_member (publisher,status) VALUES (?,'active')
      ON DUPLICATE KEY UPDATE status='active', joined_at=CURRENT_TIMESTAMP`, [String(publisher).slice(0, 128)]);
    return true;
  } catch (e) { return false; }
}
async function exit(pool, publisher) {
  if (!pool || !publisher) return false;
  try {
    await ensureTable(pool);
    await pool.query("UPDATE data_coop_member SET status='exited' WHERE publisher=?", [String(publisher).slice(0, 128)]);
    return true;
  } catch (e) { return false; }
}

// 聚合：按品类给出跨参与方的行为分布。低于 MIN_BUCKET 的分组不返回。
async function aggregate(pool, { industry = '' } = {}) {
  if (!ENABLED) return { status: 'disabled', reason: '数据合作社默认关闭（DATA_COOP=1 才启用）。当前规模不满足安全聚合条件。' };
  if (!pool) return { status: 'error', reason: 'no pool' };
  try {
    const ms = await members(pool);
    const active = ms.map(m => String(m.publisher));
    if (active.length < 3) {
      return { status: 'insufficient', reason: '至少 3 家参与方才能安全聚合（当前 ' + active.length + ' 家）' };
    }
    const ph = active.map(() => '?').join(',');
    const [rows] = await pool.query(
      `SELECT s.store_industry industry, COUNT(DISTINCT w.publisher) pubs, COUNT(*) imps,
              COUNT(DISTINCT CASE WHEN w.device_id<>'' THEN w.device_id END) devices, AVG(s.ad_sdk_count) avg_ad_sdk
       FROM bid_win_log w LEFT JOIN app_sdk_intel s ON s.publisher=w.publisher
       WHERE w.publisher IN (${ph}) AND w.billable=1 AND (w.is_test=0 OR w.is_test IS NULL)
       GROUP BY s.store_industry HAVING devices >= ? ORDER BY imps DESC`,
      active.concat([MIN_BUCKET]));
    const out = rows.map(r => ({
      industry: r.industry || '未分类',
      publishers: Number(r.pubs) || 0,
      impressions: Number(r.imps) || 0,
      devices: Number(r.devices) || 0,
      avg_ad_sdk: +(Number(r.avg_ad_sdk) || 0).toFixed(2),
    }));
    return {
      status: 'ok', participants: active.length, min_bucket: MIN_BUCKET,
      note: '仅返回设备数 ≥ ' + MIN_BUCKET + ' 的分组；不返回任何设备级数据。',
      rows: industry ? out.filter(x => String(x.industry).indexOf(industry) >= 0) : out,
    };
  } catch (e) { return { status: 'error', reason: e.message }; }
}

function status() {
  return { enabled: ENABLED, min_bucket: MIN_BUCKET, requirement: '≥3 家参与方 + 每家 ≥1000 活跃设备 + 已签署数据共享协议' };
}

module.exports = { members, join, exit, aggregate, status, ENABLED, MIN_BUCKET };
