/* monthly_refresh.js — 月度运势自动刷新 + 状态（2026-12-04）
 *
 * 问题：seo_monthly.js 只在手动跑时更新，12 个星座页会在次月 1 号留下
 *   「2026年12月…（本月）」这种过期内容，而没有任何机制重跑。
 *
 * 三层兜底：
 *   ① 本文件：进程起来 45s 后检查一次，之后每 6 小时；当月缓存不完整 → 子进程跑
 *      `node seo_monthly.js --if-stale`（不阻塞事件循环）。并发由 seo_monthly 的 .lock 兜住。
 *   ② start_stack.ps1 的 3.5 步：开机也拉一次 --if-stale，覆盖服务没起来的窗口。
 *   ③ public/month-guard.js：①②都失败时，页面隐藏「明确非当月」的块，并上报 month_stale_hidden。
 *
 * 可观测：data/seo_monthly/status.json（重启后可查）、console.error 一行「刷新失败」、
 *   GET /api/seo/monthly-status（本机直连或管理员）、CLI `node monthly_refresh.js`。
 *
 * 唯一真值：`fresh` = 当月 12 个星座正文齐。生成进程 exit 0 但缓存没补齐，仍算失败——
 *   否则「跑过但只成功 3 个」会被静默吞掉。
 *
 * 卡死保护：生成进程必须在该时限内退出（默认 20 分钟，`SEO_MONTHLY_RUN_TIMEOUT_MS`）。
 *   否则 _running 永远为 true、alert 永远为 false —— 最该报警的失败反而哑火。超时即杀进程、
 *   记账失败，并把「这一次」子进程日志的末行写进 last_error（只看本次追加，不拿上次旧错冒充）。
 */
'use strict';

const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');

const CHECK_MS = Number(process.env.SEO_MONTHLY_CHECK_MS || 6 * 3600 * 1000);
const START_DELAY_MS = Number(process.env.SEO_MONTHLY_START_DELAY_MS || 45000);
const LOG_NAME = 'monthly_refresh.log';
// 一轮串行 12 个约 90s；20 分钟足够覆盖限流重试，又短于 seo_monthly 的 30 分钟陈旧锁，
// 不会出现「这次算失败，下次仍被锁挡住」的空档。
const RUN_TIMEOUT_MS = Number(process.env.SEO_MONTHLY_RUN_TIMEOUT_MS || 20 * 60 * 1000);
const KILL_GRACE_MS = 5000;   // 发 kill 后等 exit 带上真实退出码的时间

let _timer = null;
let _running = false;
let _root = null;

function ymNow() {
  const d = new Date();
  return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0');
}
function cacheDir(root) { return path.join(root, 'data', 'seo_monthly'); }

// 与 seo_monthly.js 同一口径（12 个星座、正文 >200 字），直接 require 避免两处判断走偏。
function isFresh(root) {
  try { return require(path.join(root, 'seo_monthly.js')).isFreshCache(ymNow(), cacheDir(root)); }
  catch (e) { return false; }
}

// 只读「本次运行新追加」的日志尾巴：旧行可能是上一轮的错误，拿来当本次原因就是造假。
function logSize(file) {
  try { return fs.statSync(file).size; } catch (e) { return 0; }
}
function logTailSince(file, offset) {
  try {
    const size = fs.statSync(file).size;
    if (size <= offset) return '';
    const len = Math.min(size - offset, 4096);
    const buf = Buffer.alloc(len);
    const fd = fs.openSync(file, 'r');
    try { fs.readSync(fd, buf, 0, len, size - len); } finally { fs.closeSync(fd); }
    // 丢掉纯堆栈帧（"    at ..."），末行是它时说不清原因。
    const lines = buf.toString('utf8').split(/\r?\n/).map(s => s.trim())
      .filter(s => s && !/^at\s/.test(s));
    const last = lines[lines.length - 1] || '';
    return last.length > 200 ? last.slice(0, 200) + '…' : last;
  } catch (e) { return ''; }
}

function readStatus(root) {
  try { return JSON.parse(fs.readFileSync(path.join(cacheDir(root), 'status.json'), 'utf8')); } catch (e) { return null; }
}
function writeStatus(root, patch) {
  const next = Object.assign({}, readStatus(root) || {}, patch, { updated_at: new Date().toISOString() });
  try {
    fs.mkdirSync(cacheDir(root), { recursive: true });
    fs.writeFileSync(path.join(cacheDir(root), 'status.json'), JSON.stringify(next, null, 2), 'utf8');
  } catch (e) { console.warn('[seo_monthly] status 写入失败: ' + e.message); }
  return next;
}

// 失败记账只在一处：exit / error / spawn 异常都走它，避免三条路径各写一套计数。
function recordFailure(root, ym, detail) {
  const fails = (Number((readStatus(root) || {}).consecutive_failures) || 0) + 1;
  writeStatus(root, { ok: false, ym, last_error: detail, consecutive_failures: fails });
  // error 级别：这是「用户会看到内容消失」的问题，必须能被日志告警抓到。
  console.error('[seo_monthly] 刷新失败（连续 ' + fails + ' 次）：' + detail +
    '；' + ym + ' 月度块将在页面隐藏。排查：tail -50 ' + path.join(root, LOG_NAME));
  return fails;
}

function runOnce(reason) {
  if (_running) return { skipped: 'running' };
  const ym = ymNow();
  const now = new Date().toISOString();

  if (isFresh(_root)) {
    // 内容就绪是唯一真值：顺手清掉历史失败计数（例如已人工补跑过）。
    writeStatus(_root, {
      ok: true, ym, fresh: true, last_check_at: now, last_ok_month: ym,
      last_ok_at: (readStatus(_root) || {}).last_ok_at || now,
      consecutive_failures: 0, last_error: null
    });
    console.log('[seo_monthly] ' + ym + ' 当月缓存已完整，无需刷新（' + reason + '）');
    return { ran: false, fresh: true, ym };
  }

  _running = true;
  writeStatus(_root, { ok: false, ym, fresh: false, last_check_at: now, last_attempt_at: now });
  const logPath = path.join(_root, LOG_NAME);
  const logFrom = logSize(logPath);
  let out = 'ignore';
  try { out = fs.openSync(logPath, 'a'); } catch (e) {}
  console.error('[seo_monthly] 当月(' + ym + ')缓存缺失/不完整 → 后台生成（' + reason + '），日志 ' + LOG_NAME);

  let child;
  try {
    child = spawn(process.execPath, [path.join(_root, 'seo_monthly.js'), '--if-stale'],
      { cwd: _root, stdio: ['ignore', out, out], env: process.env });
  } catch (e) {
    _running = false;
    recordFailure(_root, ym, 'spawn:' + e.message);
    return { ran: false, fresh: false, error: e.message };
  }

  const t0 = Date.now();
  let settled = false;
  let timeoutTimer = null;
  let forceTimer = null;
  let timedOut = false;
  // 三条路径（exit / error / 超时强杀）都只记一次账，且必须把 _running 落回 false。
  const finish = (code, errMsg) => {
    if (settled) return;
    settled = true;
    if (timeoutTimer) clearTimeout(timeoutTimer);
    if (forceTimer) clearTimeout(forceTimer);
    _running = false;
    const ms = Date.now() - t0;
    const fresh = isFresh(_root);         // exit 0 不算成功，缓存补齐才算
    const secs = Math.round(ms / 1000) + 's';
    if (!timedOut && code === 0 && fresh) {
      writeStatus(_root, { ok: true, ym, fresh: true, code, ms, last_ok_month: ym, last_ok_at: new Date().toISOString(), consecutive_failures: 0, last_error: null });
      console.log('[seo_monthly] 生成成功 ' + secs + '，' + ym + ' 缓存已完整');
      return;
    }
    let why = timedOut
      ? ('timeout ' + Math.round(RUN_TIMEOUT_MS / 1000) + 's 未退出，已终止子进程' + (code === null || code === undefined ? '' : '（exit=' + code + '）'))
      : (errMsg || ('exit=' + code + ' fresh=' + fresh + ' ' + secs));
    const tail = logTailSince(logPath, logFrom);
    if (tail) why += ' | 日志末行: ' + tail;
    recordFailure(_root, ym, why);
  };
  child.on('exit', (code) => finish(code));
  child.on('error', (e) => finish(-1, 'child:' + e.message));
  timeoutTimer = setTimeout(() => {
    timedOut = true;
    // 卡住的子进程还占着 .lock：先杀；exit 会带回真实退出码，不回来就自己强记。
    try { child.kill(); } catch (e) {}
    forceTimer = setTimeout(() => finish(-1), KILL_GRACE_MS);
    if (forceTimer.unref) forceTimer.unref();
  }, RUN_TIMEOUT_MS);
  if (timeoutTimer.unref) timeoutTimer.unref();
  return { ran: true, ym, timeout_ms: RUN_TIMEOUT_MS };
}

function start(opts) {
  _root = (opts && opts.root) || process.cwd();
  if (_timer) return { started: false, reason: 'already' };
  const first = setTimeout(() => runOnce('startup'), START_DELAY_MS);
  if (first.unref) first.unref();
  _timer = setInterval(() => runOnce('interval'), CHECK_MS);
  if (_timer.unref) _timer.unref();
  console.log('[seo_monthly] 自动刷新已挂上：' + Math.round(START_DELAY_MS / 1000) + 's 后首次检查，之后每 ' +
    (CHECK_MS / 3600000) + ' 小时一次；状态 /api/seo/monthly-status');
  return { started: true };
}

// 路由与 CLI 共用：ok/alert 只看 fresh 与是否正在生成，其余字段纯诊断。
function status(root) {
  const r = root || _root || process.cwd();
  const ym = ymNow();
  const fresh = isFresh(r);
  const st = readStatus(r) || {};
  return {
    ok: fresh,
    alert: !fresh && !_running,        // 生成途中不喊救命，跑完仍不就绪才喊
    ym,
    fresh,
    running: _running,
    serving: fresh ? 'current' : 'stale-hidden',
    last_ok_month: st.last_ok_month || null,
    last_ok_at: st.last_ok_at || null,
    last_check_at: st.last_check_at || null,
    last_attempt_at: st.last_attempt_at || null,
    consecutive_failures: Number(st.consecutive_failures) || 0,
    last_error: st.last_error || null,
    // 公开接口只给文件名，不外泄本机绝对路径；CLI 另打印完整路径。
    log: LOG_NAME
  };
}

function statusText(root) {
  const s = status(root);
  return [
    'monthly status ' + s.ym + '  ok=' + s.ok + '  alert=' + s.alert + '  fresh=' + s.fresh,
    '  serving: ' + s.serving,
    '  last_ok_month: ' + (s.last_ok_month || '-') + '   last_ok_at: ' + (s.last_ok_at || '-'),
    '  last_check_at: ' + (s.last_check_at || '-') + '   last_attempt_at: ' + (s.last_attempt_at || '-'),
    '  consecutive_failures: ' + s.consecutive_failures + '   running: ' + s.running,
    '  last_error: ' + (s.last_error || '-'),
    '  log: ' + path.join(root, LOG_NAME)
  ].join('\n');
}

// 外部只用了这三样：server.js 挂调度、路由取状态、CLI 打印。runOnce 属内部定时逻辑，不对外。
module.exports = { start, status, statusText };

if (require.main === module) {
  // CLI 只查询，不起调度、不生成：一行确认「这个月到底刷上没」。
  console.log(statusText(__dirname));
  process.exit(0);
}
