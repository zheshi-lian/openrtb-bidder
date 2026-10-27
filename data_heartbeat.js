/* data_heartbeat.js —— 核心表心跳巡检（2026-10-27，数据策略 P0-1）
 *
 * 为什么要有：埋点平台化上线后 app_event 全库 0 条无人发现（外部走查才暴露）。
 * 「表在库里、数据没在流」是这轮反复出现的缺陷形态——结构、代码、验收全对，
 * 唯独数据没有流动，而没有任何机制会为此告警。
 *
 * 规则：对每张登记的核心业务表查 MAX(时间列)；
 *   · 表有历史数据（>0 行）但最新写入距现在超过 stale_after → 记 warn 告警（去重：同表同问题 12h 内不重复记）；
 *   · 表 0 行不告警（新表/确实没流量的表不算故障，由"有历史数据后转静默"来覆盖）。
 * 告警落 alerts 表（console.html 告警面板自动可见），同时走 pushAlertWebhook 外推。
 *
 * 调度：scheduleHeartbeat({ pool, pushAlert }) 由 server.js 在 init 后调用（60s 首跑，之后每 10 分钟）。
 */
'use strict';

const TABLES = [
  // 表名              时间列         静默阈值      说明（告警文案用）
  { table: 'bid_req_log',   col: 'created_at', after_h: 2,  label: '竞价请求' },
  { table: 'bid_win_log',   col: 'created_at', after_h: 2,  label: '竞价胜出' },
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

const REPEAT_COOLDOWN_H = 12;   // 同一表告警去重窗口

function scheduleHeartbeat(deps) {
  const { pool, pushAlert } = deps || {};
  if (!pool) throw new Error('[data_heartbeat] pool required');

  async function tick() {
    for (const t of TABLES) {
      try {
        const [[st]] = await pool.query(
          'SELECT COUNT(*) total, MAX(' + t.col + ') latest FROM ' + t.table
        ).catch(() => [[null]]);
        if (!st || !st.total) continue;                       // 0 行：不算静默
        const ageH = st.latest ? (Date.now() - new Date(st.latest).getTime()) / 3600000 : Infinity;
        if (ageH <= t.after_h) continue;                      // 新鲜，跳过

        // 去重：同表 12h 内已告警过则跳过（alerts.kind='data_freshness'，metric 里存表名）
        const [[dup]] = await pool.query(
          "SELECT id FROM alerts WHERE kind='data_freshness' AND metric LIKE ? AND created_at > NOW() - INTERVAL ? HOUR LIMIT 1",
          ['%"table":"' + t.table + '"%', REPEAT_COOLDOWN_H]).catch(() => [[null]]);
        if (dup) continue;

        const msg = '数据链路静默：' + t.label + '（' + t.table + '）已有 ' + Number(st.total).toLocaleString() +
          ' 条历史，但最新写入距今 ' + (ageH > 48 ? Math.round(ageH / 24) + ' 天' : Math.round(ageH) + ' 小时') +
          '（阈值 ' + t.after_h + 'h）——上游埋点/回传链路疑似中断';
        const metric = JSON.stringify({ table: t.table, total: Number(st.total), age_hours: Math.round(ageH), threshold_h: t.after_h });
        await pool.query("INSERT INTO alerts (level,kind,msg,metric) VALUES ('warn','data_freshness',?,?)", [msg, metric]).catch(() => {});
        if (pushAlert) await pushAlert({ level: 'warn', kind: 'data_freshness', msg, metric }).catch(() => {});
        console.warn('[data_heartbeat]', msg);
      } catch (e) {
        console.error('[data_heartbeat]', t.table, e.message);
      }
    }
  }

  // 启动 60s 后首跑（避开 boot 高峰），之后每 10 分钟
  const first = setTimeout(function () { tick().catch(function () {}); }, 60000);
  if (first.unref) first.unref();
  const iv = setInterval(function () { tick().catch(function () {}); }, 10 * 60 * 1000);
  if (iv.unref) iv.unref();
  return { tick };
}

module.exports = { scheduleHeartbeat, TABLES };
