/* data_heartbeat.js —— 核心表心跳巡检 + 数据完整性守门（2026-11-11 根治版）
 *
 * 起因（2026-10-27）：埋点平台化上线后 app_event 全库 0 条无人发现。
 * 2026-11-11 走查又暴露四个根因，本版一次性修掉：
 *   ① 12h 去重失效：alerts.metric 是 JSON 列，CAST 成文本是 {"table": "app_event", ...}（带空格），
 *      旧代码用 metric LIKE '%"table":"app_event"%'（无空格）永远匹配 0 条 → 同表告警每 10 分钟重复写，
 *      近 8 天 569 条刷屏。改用 JSON_UNQUOTE(JSON_EXTRACT(...)) 精确取值。
 *   ② 多 worker 竞态：旧代码先 SELECT dup 再 INSERT，非原子。改为 INSERT ... SELECT ... WHERE NOT EXISTS
 *      单语句原子插入，重复 tick 由数据库裁决，不再依赖应用层"查一下再写"。
 *   ③ 只有 fire 没有 resolved：告警里的 total 是【触发当刻的全表 COUNT(*) 快照】，写进库后永不刷新，
 *      运维把不同表（bid_req_log 5000+ / bid_win_log 4000+ / app_event 1071）和不同时刻的快照
 *      当成同一个实时指标在"漂移"。本版：文案明确标注快照口径 + 带上较上次增减；
 *      表恢复写入后把该表未恢复告警 acknowledged=1（面板折叠，不再显示过期数字）。
 *   ④ 行数归零/下降不设防：旧代码 `if (!st.total) continue` 直接跳过 0 行表 —— 恰恰是
 *      "表被 TRUNCATE / 恢复备份" 这种最严重的数据事故完全不告警。本版新增每日行数快照表
 *      data_heartbeat_daily，检测到行数下降或归零写 critical 级 data_integrity 告警。
 *   ⑤ DB 不可用时旧代码 `.catch(() => [[null]])` + continue = 库挂了反而不告警。
 *      本版累计失败并在恢复后补写一条「数据链路曾中断 N 分钟」告警，明确期间数据可能已丢。
 *
 * 口径纪律：total 永远是【该表全表累计行数】的触发时刻快照，不是近 N 日、不是去重值、
 * 不与其他表相加。要当前值/趋势请查 data_heartbeat_daily。
 *
 * 调度：scheduleHeartbeat({ pool, pushAlert }) 由 server.js 在 init 后调用（60s 首跑，之后每 10 分钟）。
 */
'use strict';

const TABLES = [
  // 表名              时间列         静默阈值      说明（告警文案用）
  // 竞价表阈值放宽到 6h：本平台实时竞价源单一(dellai.xyz)，低峰常出现 2-3h 自然空档，
  // 2h 阈值会把"自然空闲"误报成"链路静默"；6h 仍能捕获真正的长中断。
  { table: 'bid_req_log',   col: 'created_at', after_h: 6,  label: '竞价请求' },
  { table: 'bid_win_log',   col: 'created_at', after_h: 6,  label: '竞价胜出' },
  { table: 'conv_log',      col: 'created_at', after_h: 72, label: '转化回传' },
  { table: 'app_event',     col: 'created_at', after_h: 24, label: '产品埋点(telemetry)' },
  // 无 MMP 客户时 attrib_event 合理静默（回传全靠客户配置），阈值放宽到 7 天防常态噪声
  { table: 'attrib_event',  col: 'created_at', after_h: 168, label: '归因事件（未接 MMP 客户时静默属正常）' },
  { table: 'reward_log',    col: 'created_at', after_h: 72, label: '激励奖励' },
  { table: 'webhook_delivery', col: 'created_at', after_h: 168, label: 'Webhook 投递（有配置才算）' },
  // 2026-10-28 走查补：这三张无 created_at（用各自的 last_seen），此前心跳覆盖不到
  { table: 'identity_node', col: 'last_seen',  after_h: 24,  label: '身份图谱（随竞价流量更新）' },
  { table: 'sdk_device',    col: 'last_seen',  after_h: 168, label: 'SDK 设备（有接入的媒体才更新）' },
];

const COOLDOWN_H = 12;
const CALIBER = 'all_time_count_snapshot';

const SQL_DAILY_CREATE =
  'CREATE TABLE IF NOT EXISTS data_heartbeat_daily (' +
  ' day DATE NOT NULL,' +
  ' table_name VARCHAR(64) NOT NULL,' +
  ' total BIGINT NOT NULL DEFAULT 0,' +
  ' latest_raw VARCHAR(64) DEFAULT NULL,' +
  ' updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,' +
  ' PRIMARY KEY (day, table_name)' +
  ') ENGINE=InnoDB DEFAULT CHARSET=utf8mb4';

// 原子去重插入：kind + table [+ verdict] 在 COOLDOWN_H 内已存在则整条不插入。
// JSON 列必须用 JSON_EXTRACT 取值，不能用无空格的 LIKE（见文件头 ①）。
// 冷却只算【未恢复】告警：链路曾恢复时 SQL_ACK 会把旧告警 acknowledged=1，
// 若去重仍把它们算进去，之后同一张表再次静默就永远不会再告警（静默故障反而被旧告警掩盖）。
const SQL_FRESH =
  'INSERT INTO alerts (level,kind,msg,metric) SELECT ?,?,?,? FROM DUAL WHERE NOT EXISTS (' +
  " SELECT 1 FROM alerts a WHERE a.kind='data_freshness'" +
  ' AND a.acknowledged = 0' +
  ' AND a.created_at > NOW() - INTERVAL ? HOUR' +
  " AND JSON_UNQUOTE(JSON_EXTRACT(a.metric,'$.table')) = ?" +
  ')';
const SQL_INTEGRITY =
  'INSERT INTO alerts (level,kind,msg,metric) SELECT ?,?,?,? FROM DUAL WHERE NOT EXISTS (' +
  " SELECT 1 FROM alerts a WHERE a.kind='data_integrity'" +
  ' AND a.acknowledged = 0' +
  ' AND a.created_at > NOW() - INTERVAL ? HOUR' +
  " AND JSON_UNQUOTE(JSON_EXTRACT(a.metric,'$.table')) = ?" +
  " AND JSON_UNQUOTE(JSON_EXTRACT(a.metric,'$.verdict')) = ?" +
  ')';
const SQL_ACK =
  "UPDATE alerts SET acknowledged=1 WHERE kind IN ('data_freshness','data_integrity')" +
  " AND acknowledged=0 AND JSON_UNQUOTE(JSON_EXTRACT(metric,'$.table')) = ?";

/** 时间列兼容：DATETIME(Date 对象/字符串) / BIGINT 毫秒 / BIGINT 秒。返回毫秒时间戳或 NaN。 */
function parseLatestMs(v) {
  if (v == null) return NaN;
  if (v instanceof Date) return v.getTime();
  if (typeof v === 'number') return Number.isFinite(v) ? (v < 1e11 ? v * 1000 : v) : NaN;
  const s = String(v).trim();
  if (!s) return NaN;
  if (/^\d{10}$/.test(s)) return Number(s) * 1000;
  if (/^\d{13}$/.test(s)) return Number(s);
  const t = new Date(s).getTime();
  return Number.isFinite(t) ? t : NaN;
}

/** 判定优先级：归零 > 下降 > 静默 > 正常。prevTotal=null 表示尚无基线，不判完整性。 */
function verdictOf(o) {
  const total = Number(o.total) || 0;
  const prev = (o.prevTotal === null || o.prevTotal === undefined) ? null : (Number(o.prevTotal) || 0);
  if (prev !== null && prev > 0 && total === 0) return 'emptied';
  if (prev !== null && prev > 0 && total < prev) return 'dropped';
  const ageH = Number.isFinite(o.latestMs) ? (o.nowMs - o.latestMs) / 3600000 : Infinity;
  if (total > 0 && ageH > o.afterH) return 'stale';
  return 'ok';
}

function ageText(ageH) {
  if (!Number.isFinite(ageH)) return '无有效时间';
  return ageH > 48 ? Math.round(ageH / 24) + ' 天' : Math.round(ageH) + ' 小时';
}
function deltaText(d) { return (d > 0 ? '+' : '') + Number(d || 0).toLocaleString(); }

function buildMsg(t, o) {
  const head = t.label + '（' + t.table + '）';
  const caliber = '全表累计 ' + Number(o.total).toLocaleString() + ' 条【触发时快照，非实时值' +
    (o.prevTotal === null ? '' : '；较上次 ' + deltaText(o.delta)) + '】';
  if (o.verdict === 'emptied') {
    return '数据完整性告警：' + head + ' 历史行数由 ' + Number(o.prevTotal).toLocaleString() +
      ' 变为 0，表疑似被 TRUNCATE / 恢复旧备份，请立即核查（' + caliber + '）';
  }
  if (o.verdict === 'dropped') {
    return '数据完整性告警：' + head + ' 全表行数由 ' + Number(o.prevTotal).toLocaleString() +
      ' 下降到 ' + Number(o.total).toLocaleString() + '（减少 ' + Math.abs(o.delta).toLocaleString() +
      ' 条），疑似 DELETE / 清库，请核查（' + caliber + '）';
  }
  if (o.verdict === 'db_outage') {
    return '数据链路曾中断：心跳巡检连续 ' + o.outageMinutes +
      ' 分钟无法查询核心表（MySQL/卷不可用）；期间埋点写入可能已丢失且无法自动补回，请按访问日志核对';
  }
  return '数据链路静默：' + head + caliber + '，最新写入距今 ' + ageText(o.ageH) +
    '（阈值 ' + t.after_h + 'h）——上游埋点/回传链路疑似中断';
}

function buildMetric(t, o) {
  return {
    table: t.table, label: t.label, verdict: o.verdict,
    total: Number(o.total) || 0,
    prev_total: (o.prevTotal === null || o.prevTotal === undefined) ? null : Number(o.prevTotal),
    delta: o.delta === undefined ? null : Number(o.delta),
    age_hours: Number.isFinite(o.ageH) ? Math.round(o.ageH) : null,
    threshold_h: t.after_h,
    caliber: CALIBER,
    note: 'total 为本条告警触发时刻的全表 COUNT(*) 快照，不随库内变化刷新；当前值与每日趋势见 data_heartbeat_daily',
  };
}

async function insertOnce(pool, sql, args) {
  try {
    const [r] = await pool.query(sql, args);
    return Number(r.affectedRows) > 0;
  } catch (e) {
    console.error('[data_heartbeat] ALERT_INSERT_FAILED', e.message);
    return false;
  }
}

function scheduleHeartbeat(deps) {
  const { pool, pushAlert } = deps || {};
  if (!pool) throw new Error('[data_heartbeat] pool required');

  let dailyReady = false;
  const lastTotal = new Map();     // 进程内上次 tick 的行数，重启后由每日快照兜底
  let outageStart = null;          // 连续 DB 故障起点

  async function ensureDaily() {
    if (dailyReady) return true;
    try { await pool.query(SQL_DAILY_CREATE); dailyReady = true; return true; }
    catch (e) { console.error('[data_heartbeat] DAILY_TABLE_FAILED', e.message); return false; }
  }

  async function emit(level, kind, sql, args, metric) {
    const inserted = await insertOnce(pool, sql, args);
    if (inserted && pushAlert) {
      await pushAlert({ level, kind, msg: args[2], metric }).catch(() => {});
    }
    return inserted;
  }

  async function tick() {
    const now = Date.now();
    const ready = await ensureDaily();
    let failures = 0;

    for (const t of TABLES) {
      let total, latest;
      try {
        const [rows] = await pool.query('SELECT COUNT(*) total, MAX(' + t.col + ') latest FROM ' + t.table);
        total = Number(rows[0].total) || 0;
        latest = rows[0].latest;
      } catch (e) {
        failures++;
        console.error('[data_heartbeat] QUERY_FAILED', t.table, e.message);
        continue;                       // 不把"查不到"当成"表很新鲜"
      }

      const latestMs = parseLatestMs(latest);
      const ageH = Number.isFinite(latestMs) ? (now - latestMs) / 3600000 : Infinity;

      // 基线：优先用进程内上次值；进程刚重启则取昨日快照（跨重启仍能发现清库）
      let prevTotal = lastTotal.has(t.table) ? lastTotal.get(t.table) : null;
      if (prevTotal === null && ready) {
        try {
          const [pr] = await pool.query(
            'SELECT total FROM data_heartbeat_daily WHERE table_name=? AND day < CURDATE() ORDER BY day DESC LIMIT 1',
            [t.table]);
          if (pr.length) prevTotal = Number(pr[0].total) || 0;
        } catch (e) { /* 基线取不到就不判完整性，不误报 */ }
      }

      const verdict = verdictOf({ total, prevTotal, latestMs, afterH: t.after_h, nowMs: now });
      const delta = prevTotal === null ? null : total - prevTotal;
      lastTotal.set(t.table, total);

      if (ready) {
        const raw = latest == null ? '' : (latest instanceof Date ? latest.toISOString() : String(latest));
        try {
          await pool.query(
            'INSERT INTO data_heartbeat_daily (day,table_name,total,latest_raw) VALUES (CURDATE(),?,?,?)' +
            ' ON DUPLICATE KEY UPDATE total=VALUES(total), latest_raw=VALUES(latest_raw)',
            [t.table, total, raw.slice(0, 64)]);
        } catch (e) { console.error('[data_heartbeat] DAILY_UPSERT_FAILED', t.table, e.message); }
      }

      const o = { total, prevTotal, delta, ageH, verdict };
      const metric = buildMetric(t, o);
      const msg = buildMsg(t, o);

      if (verdict === 'emptied' || verdict === 'dropped') {
        await emit('critical', 'data_integrity', SQL_INTEGRITY,
          ['critical', 'data_integrity', msg, JSON.stringify(metric), COOLDOWN_H, t.table, verdict], metric);
        console.error('[data_heartbeat]', msg);
        continue;                     // 数据事故优先，不重复发静默告警
      }

      if (verdict === 'stale') {
        // 仅对「近期(7 天内)仍有流量」的表告警静默：自然低峰(如深夜 2-3h 无竞价)不该报"链路静默"；
        // 而 7 天以上完全无数据的休眠表也不应持续刷屏(其历史告警保留在库内即可)。
        if (ageH < 168) {
          const inserted = await emit('warn', 'data_freshness', SQL_FRESH,
            ['warn', 'data_freshness', msg, JSON.stringify(metric), COOLDOWN_H, t.table], metric);
          if (inserted) console.warn('[data_heartbeat]', msg);
        }
      } else {
        // 链路已恢复：归档该表所有未恢复告警，避免面板继续显示过期的快照数字
        try { await pool.query(SQL_ACK, [t.table]); } catch (e) { /* 归档失败不影响主流程 */ }
      }
    }

    if (failures > 0) {
      if (!outageStart) outageStart = now;
      console.error('[data_heartbeat] DB_UNREACHABLE failed_tables=' + failures + '/' + TABLES.length);
      return;
    }
    if (outageStart) {
      const mins = Math.max(1, Math.round((now - outageStart) / 60000));
      outageStart = null;
      const pseudo = { table: '*', label: '核心表查询', after_h: 0 };
      const o = { total: 0, prevTotal: null, delta: null, ageH: NaN, verdict: 'db_outage', outageMinutes: mins };
      const metric = Object.assign(buildMetric(pseudo, o), { outage_minutes: mins });
      const msg = buildMsg(pseudo, o);
      await emit('critical', 'data_integrity', SQL_INTEGRITY,
        ['critical', 'data_integrity', msg, JSON.stringify(metric), COOLDOWN_H, '*', 'db_outage'], metric);
      console.warn('[data_heartbeat]', msg);
    }
  }

  const first = setTimeout(function () { tick().catch(function (e) { console.error('[data_heartbeat] TICK_FAILED', e.message); }); }, 60000);
  if (first.unref) first.unref();
  const iv = setInterval(function () { tick().catch(function (e) { console.error('[data_heartbeat] TICK_FAILED', e.message); }); }, 10 * 60 * 1000);
  if (iv.unref) iv.unref();
  return { tick };
}

module.exports = {
  scheduleHeartbeat, TABLES, COOLDOWN_H, CALIBER,
  parseLatestMs, verdictOf, buildMsg, buildMetric,
  SQL_FRESH, SQL_INTEGRITY, SQL_ACK, SQL_DAILY_CREATE,
};
