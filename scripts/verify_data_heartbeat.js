#!/usr/bin/env node
/**
 * verify_data_heartbeat.js —— 数据链路心跳 / 完整性守门回归（纯本地 + mock pool，不打 8080/DB）
 *
 * 2026-11-11 走查暴露的四个根因，逐条做成会变红的断言，防止以后被改回去：
 *   ① alerts.metric 是 JSON 列，旧去重 LIKE '%"table":"x"%' 永远匹配 0 条 → 569 条告警刷屏
 *   ② 只有 fire 没有 resolved，告警里的全表行数快照被误读成实时指标「漂移」
 *   ③ 表 0 行 / 行数下降完全不告警（app_event 空表无人发现的根因）
 *   ④ DB 不可用时旧代码静默 continue = 库挂了反而不留痕
 * 另静态校验 SDK 采集不再谎报 ok:true、前端不再用 sendBeacon 假成功。
 */
'use strict';
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const HB = require(path.join(ROOT, 'data_heartbeat.js'));
let pass = 0, fail = 0;
function ok(name, cond, extra) {
  if (cond) { pass++; console.log('PASS ' + name); }
  else { fail++; console.log('FAIL ' + name + (extra ? ' :: ' + String(extra).slice(0, 240) : '')); }
}
function read(f) { return fs.readFileSync(path.join(ROOT, f), 'utf8'); }
function has(f, s) { return read(f).indexOf(s) >= 0; }

// ── A. 纯函数口径 ─────────────────────────────────────────────────────────
ok('A1 登记 9 张核心表且字段齐备',
  HB.TABLES.length === 9 && HB.TABLES.every(t => t.table && t.col && t.after_h > 0 && t.label));
ok('A2 口径常量为全表累计快照', HB.CALIBER === 'all_time_count_snapshot');

const now = Date.now();
ok('A3 parseLatestMs 支持 Date 对象', HB.parseLatestMs(new Date(now)) === now);
ok('A4 parseLatestMs 支持 13 位毫秒数字串', HB.parseLatestMs(String(now)) === now);
ok('A5 parseLatestMs 支持 10 位秒数字串', HB.parseLatestMs(String(Math.floor(now / 1000))) === Math.floor(now / 1000) * 1000);
ok('A6 parseLatestMs 支持 ISO 字符串', Number.isFinite(HB.parseLatestMs(new Date(now).toISOString())));
ok('A7 parseLatestMs 对空值返回 NaN', Number.isNaN(HB.parseLatestMs(null)) && Number.isNaN(HB.parseLatestMs('')));

const V = (o) => HB.verdictOf(Object.assign({ nowMs: now, afterH: 24, latestMs: now }, o));
ok('A8 行数归零优先判 emptied', V({ total: 0, prevTotal: 5000 }) === 'emptied');
ok('A9 行数下降判 dropped', V({ total: 4000, prevTotal: 5000 }) === 'dropped');
ok('A10 有历史但久未写入判 stale',
  V({ total: 1071, prevTotal: 1071, latestMs: now - 72 * 3600000 }) === 'stale');
ok('A11 新鲜表判 ok', V({ total: 1071, prevTotal: 1071 }) === 'ok');
ok('A12 无基线不误判完整性', V({ total: 1071, prevTotal: null }) === 'ok');
ok('A13 新表 0 行不告警（保持原有语义）', V({ total: 0, prevTotal: 0 }) === 'ok');
ok('A14 无有效时间按静默处理', V({ total: 10, prevTotal: null, latestMs: NaN }) === 'stale');

const T = HB.TABLES[3]; // app_event
const staleMsg = HB.buildMsg(T, { total: 1071, prevTotal: 1060, delta: 11, ageH: 65, verdict: 'stale' });
ok('A15 静默文案标明表名', staleMsg.indexOf('app_event') >= 0);
ok('A16 静默文案明确「快照 / 非实时值」防误读',
  staleMsg.indexOf('快照') >= 0 && staleMsg.indexOf('非实时值') >= 0);
ok('A17 静默文案带「较上次」增减', staleMsg.indexOf('较上次 +11') >= 0);
ok('A18 归零文案为数据完整性告警且含旧值',
  HB.buildMsg(T, { total: 0, prevTotal: 1071, delta: -1071, ageH: 0, verdict: 'emptied' }).indexOf('数据完整性告警') >= 0);
ok('A19 下降文案写明减少条数',
  HB.buildMsg(T, { total: 1000, prevTotal: 1071, delta: -71, ageH: 0, verdict: 'dropped' }).indexOf('减少 71 条') >= 0);
const metric = HB.buildMetric(T, { total: 1071, prevTotal: 1060, delta: 11, ageH: 65, verdict: 'stale' });
ok('A20 metric 带 caliber / total / prev_total / delta / verdict',
  metric.caliber === 'all_time_count_snapshot' && metric.total === 1071 && metric.prev_total === 1060 && metric.delta === 11 && metric.verdict === 'stale');
ok('A21 metric.note 说明不随库内刷新', String(metric.note).indexOf('不随库内变化刷新') >= 0);

// ── B. SQL 根因：JSON_EXTRACT 精确匹配 + 原子插入 + 每日快照 ───────────────
ok('B1 静默去重 SQL 用 JSON_EXTRACT 取值', HB.SQL_FRESH.indexOf('JSON_UNQUOTE(JSON_EXTRACT') >= 0);
ok('B2 完整性去重 SQL 用 JSON_EXTRACT 取值', HB.SQL_INTEGRITY.indexOf('JSON_UNQUOTE(JSON_EXTRACT') >= 0);
ok('B3 不再使用无空格 LIKE 匹配 JSON 列',
  !/metric\s+LIKE\s+['"]%\\?"table\\?":\\?"%/.test(HB.SQL_FRESH + HB.SQL_INTEGRITY));
ok('B4 去重为单语句原子 INSERT ... NOT EXISTS',
  HB.SQL_FRESH.indexOf('INSERT INTO alerts') >= 0 && HB.SQL_FRESH.indexOf('WHERE NOT EXISTS') >= 0 &&
  HB.SQL_INTEGRITY.indexOf('WHERE NOT EXISTS') >= 0);
ok('B5 去重窗口为 12 小时参数化占位', (HB.SQL_FRESH.match(/\?/g) || []).length === 6);
ok('B6 恢复态 SQL 归档该表告警', HB.SQL_ACK.indexOf('acknowledged=1') >= 0 && HB.SQL_ACK.indexOf('JSON_EXTRACT') >= 0);
ok('B7 每日快照表以 (day, table_name) 为主键（多 worker 幂等）',
  HB.SQL_DAILY_CREATE.indexOf('PRIMARY KEY (day, table_name)') >= 0);
ok('B8 心跳源码含 UPSERT 与归零/下降判定',
  has('data_heartbeat.js', 'ON DUPLICATE KEY UPDATE') && has('data_heartbeat.js', "'emptied'") && has('data_heartbeat.js', "'dropped'"));
ok('B9 心跳源码含 DB 故障恢复后补告警', has('data_heartbeat.js', 'db_outage'));
ok('B10 去重只计未恢复告警（ACK 后可重新告警）',
  HB.SQL_FRESH.indexOf('a.acknowledged = 0') >= 0 && HB.SQL_INTEGRITY.indexOf('a.acknowledged = 0') >= 0);

// ── C. mock pool 真跑 tick ───────────────────────────────────────────────
function mockPool(state) {
  const calls = [];
  return {
    calls,
    async query(sql, args) {
      const s = String(sql);
      calls.push({ sql: s, args: args || [] });
      if (/^CREATE TABLE/.test(s)) return [[], []];
      if (/^SELECT COUNT\(\*\) total/.test(s)) {
        if (state.failQuery) throw new Error('DB_DOWN');
        const t = (s.match(/FROM ([a-z_]+)/) || [])[1];
        const v = (state.counts || {})[t] || { total: 100, latest: new Date(Date.now()) };
        return [[{ total: v.total, latest: v.latest }], []];
      }
      if (/^SELECT total FROM data_heartbeat_daily/.test(s)) return [[], []];
      if (/^INSERT INTO data_heartbeat_daily/.test(s)) return [{ affectedRows: 1 }, []];
      if (/^INSERT INTO alerts/.test(s)) return [{ affectedRows: 1 }, []];
      if (/^UPDATE alerts/.test(s)) return [{ affectedRows: 1 }, []];
      return [[], []];
    },
  };
}
function alertsOf(pool, kind) {
  return pool.calls.filter(c => /^INSERT INTO alerts/.test(c.sql) && c.args[1] === kind);
}
async function runTick(pool, pushLog) {
  const hb = HB.scheduleHeartbeat({ pool, pushAlert: async (p) => pushLog.push(p) });
  await hb.tick();
}

(async () => {
  // C1 正常场景：app_event 静默 3 天，其余新鲜
  const s1 = { counts: { app_event: { total: 1071, latest: new Date(now - 72 * 3600000) } } };
  const p1 = mockPool(s1), log1 = [];
  await runTick(p1, log1);
  ok('C1 建每日快照表', p1.calls.some(c => /^CREATE TABLE/.test(c.sql)));
  ok('C2 9 张表各写一次每日快照 UPSERT',
    p1.calls.filter(c => /^INSERT INTO data_heartbeat_daily/.test(c.sql)).length === 9);
  const fresh1 = alertsOf(p1, 'data_freshness');
  ok('C3 只给静默的 app_event 发 1 条告警', fresh1.length === 1 && fresh1[0].args[5] === 'app_event');
  ok('C4 告警 msg 带快照口径且带表名', String(fresh1[0].args[2]).indexOf('app_event') >= 0 && String(fresh1[0].args[2]).indexOf('快照') >= 0);
  ok('C5 新鲜表执行恢复态归档', p1.calls.some(c => /^UPDATE alerts/.test(c.sql)));
  ok('C6 外推只在确实插入时发生', log1.length === 1 && log1[0].kind === 'data_freshness');

  // C2 行数下降 / 归零（同一实例保留 lastTotal 基线）
  const s2 = { counts: { app_event: { total: 1000, latest: new Date(now) } } };
  const p2 = mockPool(s2), log2 = [];
  const hb2 = HB.scheduleHeartbeat({ pool: p2, pushAlert: async (p) => log2.push(p) });
  await hb2.tick();                                   // 建基线 total=100
  s2.counts.app_event.total = 40;
  await hb2.tick();                                   // 下降
  const dropped = alertsOf(p2, 'data_integrity');
  ok('C7 行数下降写 critical data_integrity', dropped.length === 1 && dropped[0].args[0] === 'critical');
  ok('C8 下降告警文案写明旧值与新值', String(dropped[0].args[2]).indexOf('下降到') >= 0);
  s2.counts.app_event.total = 100;   // 先建立 >0 的行数基线
  const p2b = mockPool(s2);
  const hb2b = HB.scheduleHeartbeat({ pool: p2b });
  await hb2b.tick();
  s2.counts.app_event.total = 0;     // 再归零：应判 emptied，而非「新表 0 行」
  await hb2b.tick();
  ok('C9 行数归零写数据完整性告警', alertsOf(p2b, 'data_integrity').some(c => String(c.args[2]).indexOf('变为 0') >= 0));
  ok('C10 完整性事故不重复发静默告警', alertsOf(p2b, 'data_freshness').length === 0);

  // C3 原子去重的参数契约
  ok('C11 去重参数含 12h 冷却与精确表名',
    fresh1[0].args[4] === HB.COOLDOWN_H && fresh1[0].args[5] === 'app_event');
  ok('C12 完整性去重额外带 verdict 防同表两类互挡',
    dropped[0].args.length === 7 && typeof dropped[0].args[6] === 'string');

  // C4 DB 故障：不谎报新鲜、恢复后补一条中断告警
  const s3 = { failQuery: true };
  const p3 = mockPool(s3), log3 = [];
  const hb3 = HB.scheduleHeartbeat({ pool: p3, pushAlert: async (p) => log3.push(p) });
  const origErr = console.error; let errLines = 0;
  console.error = function () { errLines++; };
  await hb3.tick();
  ok('C13 DB 挂掉时不写任何 freshness 告警', alertsOf(p3, 'data_freshness').length === 0);
  ok('C14 DB 挂掉时有错误日志留痕', errLines > 0);
  s3.failQuery = false;
  await hb3.tick();
  console.error = origErr;
  const outage = alertsOf(p3, 'data_integrity').filter(c => String(c.args[2]).indexOf('曾中断') >= 0);
  ok('C15 恢复后补写「数据链路曾中断」告警', outage.length === 1);
  ok('C16 中断告警为 critical 且带分钟数', outage[0].args[0] === 'critical' && JSON.parse(outage[0].args[3]).outage_minutes >= 1);

  // C5 恢复态归档后再次静默必须还能告警；库级放行由 B10 的 SQL 契约保证
  const s4 = { counts: { app_event: { total: 1071, latest: new Date(now - 72 * 3600000) } } };
  const p4 = mockPool(s4);
  const hb4 = HB.scheduleHeartbeat({ pool: p4 });
  await hb4.tick();
  s4.counts.app_event.latest = new Date(now);                    // 恢复 → 走 SQL_ACK
  await hb4.tick();
  s4.counts.app_event.latest = new Date(now - 72 * 3600000);    // 再次静默 → 应重新 emit
  await hb4.tick();
  ok('C17 ACK 后再次静默仍重新发告警（配合 B10 库级去重放行）',
    alertsOf(p4, 'data_freshness').filter(c => c.args[5] === 'app_event').length === 2);

  // ── D. 静默丢数与面板口径的静态契约（防回退）────────────────────────────
  const sdk = read('routes_sdk_collect.js');
  ok('D1 SDK 采集写失败返回 STORAGE_UNAVAILABLE', sdk.indexOf('STORAGE_UNAVAILABLE') >= 0 && sdk.indexOf('retryable: true') >= 0);
  ok('D2 SDK 采集失败返回 503 而非 ok:true', /res\.status\(503\)/.test(sdk));
  ok('D3 sdk_event 插入不再 .catch(() => {}) 吞异常',
    !/INSERT INTO sdk_event[\s\S]{0,400}\.catch\(\(\) => \{\}\)/.test(sdk));
  ok('D4 只有写成功才累加 events 计数', sdk.indexOf('events += n.events.length;') >= 0 && sdk.indexOf('writeFailures.push') >= 0);
  const track = read('public/track.js');
  ok('D5 前端不再用 sendBeacon 假成功', !/navigator\s*\.\s*sendBeacon\s*\(/.test(track));
  ok('D6 前端显式校验 r.ok 与 d.ok', /if \(!r\.ok\)/.test(track) && /d && d\.ok/.test(track));
  ok('D7 前端失败时持久化整批待补发', track.indexOf('savePending();') >= 0 && track.indexOf('inflight') >= 0);
  ok('D8 关页只持久化、不发起无法确认的在途发送', /pagehide', function \(\) \{ savePending\(\); \}\)/.test(track));
  ok('D9 告警接口返回 acknowledged', has('routes_console_reports.js', 'acknowledged FROM alerts'));
  ok('D10 状态页只展示未恢复告警', has('routes_platform_ops.js', 'WHERE acknowledged=0'));
  ok('D11 控制台面板折叠已恢复告警', has('public/console.html', 'Number(a.acknowledged) === 1') && has('public/console.html', '已恢复，折叠'));
  ok('D12 checkAlerts 整体异常不再空吞', /\[checkAlerts\] ROUND_FAILED/.test(read('server.js')));

  // 重试必须幂等：本轮新增「失败整批重试」，若服务端不去重就会用「不丢数」换「重复数」
  const pe = read('routes_product_events.js');
  const PE = require(path.join(ROOT, 'routes_product_events.js')).eventKeyOf;
  ok('D13 埋点写入带唯一 event_key 且重复批次 no-op',
    /uk_pe_event_key/.test(pe) && /ON DUPLICATE KEY UPDATE/.test(pe) && /eventKeyOf\(/.test(pe));
  ok('D14 前端每个事件带稳定 eid', /eid: 'e_'/.test(track));
  const ev1 = { eid: 'e_abc123', event: 'page_view', ts: 1700000000000, path: '/x' };
  ok('D15 同一事件幂等键稳定', PE('dellai.xyz', 'site', 's1', ev1) === PE('dellai.xyz', 'site', 's1', ev1));
  ok('D16 不同 eid / 不同媒体幂等键不同',
    PE('dellai.xyz', 'site', 's1', ev1) !== PE('dellai.xyz', 'site', 's1', Object.assign({}, ev1, { eid: 'e_abc124' })) &&
    PE('dellai.xyz', 'site', 's1', ev1) !== PE('other.xyz', 'site', 's1', ev1));
  ok('D17 老客户端无 eid 用 ts 回落、两者皆无则不去重',
    typeof PE('dellai.xyz', 'site', 's1', { event: 'page_view', ts: 1700000000000, path: '/x' }) === 'string' &&
    PE('dellai.xyz', 'site', 's1', { event: 'page_view' }) === null);
  ok('D18 accepted 不把 no-op 重发虚报成新增行数',
    /accepted: rows\.length/.test(pe) && /db_affected/.test(pe));

  console.log('\n结果: ' + pass + ' PASS / ' + fail + ' FAIL');
  process.exit(fail ? 1 : 0);
})().catch(e => { console.error('FATAL', e.stack); process.exit(1); });
