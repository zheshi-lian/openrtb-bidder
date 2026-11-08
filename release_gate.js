'use strict';
/**
 * release_gate.js —— 放行闸门 SSOT（2026-11-08，需求 R1/R2）
 * ---------------------------------------------------------------------------
 * 解决的真问题：NEURAL_ENGINE=1 且 refitCalibration 每 30 分钟自动拟合 neural:*
 * 校准器，样本一到 200 条神经分就会自动覆盖 LR 出价，而基线还写着 bidding=false。
 * 也就是「声明说没开、运行时悄悄开了」。
 *
 * 设计要点：
 *  · 唯一签收凭据 = model_baseline.js 的 capabilities[].state === 'active'。
 *    基线是代码，改它必须走「护栏 → 重启 → 快照复核 → 审计」，不可能悄悄上线。
 *  · config/release_gate.override.json 是【紧急收紧】文件，只允许把 gate 关掉，
 *    绝不允许用它放行（写 true 一律忽略）—— 否则就出现第二套放行真值。
 *  · 热路径零 I/O：allow() 纯内存；override 每 5s 由定时器刷新一次，5s 内可秒级回滚。
 *  · 闸门放在【消费点】而不是生产点：neural_bridge.predict() 照常产出 raw/校准分供留痕，
 *    bid_kernel 只在 allow() 为真时才采纳。改生产点会截断校准样本流（死锁复发），
 *    也会破坏 verify_neural_calibration.js 的既有契约。
 */
const fs = require('fs');
const path = require('path');
const { BASELINE } = require('./model_baseline');

const OVERRIDE_FILE = path.resolve(__dirname, 'config', 'release_gate.override.json');
const RELOAD_MS = 5000;

// gate 名 → 基线 capabilities 的 key。新增 gate 必须同时在这里登记并在护栏里加断言。
const CAP_OF = Object.freeze({
  neural_bidding: 'neural_v2_weight',
  ecpm_prime: 'ecpm_prime',
  cat_affinity: 'cat_affinity',
  pltv: 'pltv',
});
const LABEL = Object.freeze({
  neural_bidding: '神经 ESMM 分覆盖 LR 出价',
  ecpm_prime: 'eCPM′ 切正赛排序',
  cat_affinity: '品类亲和度参与排序',
  pltv: 'pLTV 先验替换冷启动常数',
});

let tightened = new Set();
let reloadedAt = 0;
let lastError = null;

/** 纯函数，供 CORE 护栏直接验证「写 true 不许放宽」而无需碰真实配置文件。 */
function parseOverride(raw) {
  const out = { tightened: [], ignored: [], errors: [] };
  for (const [k, v] of Object.entries(raw || {})) {
    if (!CAP_OF[k]) { out.errors.push('unknown_gate_key: ' + k); continue; }
    // ⚠ 只认 false：写 true 想「放行」一律忽略，放行只能改基线源码。
    if (v === false) out.tightened.push(k);
    else if (v === true) out.ignored.push(k + '=true（运行时文件不允许放宽）');
    else out.errors.push('override_value_must_be_false: ' + k);
  }
  return out;
}

function reload() {
  let raw;
  try { raw = JSON.parse(fs.readFileSync(OVERRIDE_FILE, 'utf8')); }
  catch (e) {
    // 文件不存在 = 没有任何紧急收紧，这是正常默认态，不是错误。
    // ⚠ 必须清空上一次的 lastError：删掉 override 文件后仍报旧错，运维会以为还在收紧。
    lastError = (e.code === 'ENOENT') ? null : 'override_read_failed: ' + e.message;
    tightened = new Set(); reloadedAt = Date.now(); return;
  }
  const parsed = parseOverride(raw);
  tightened = new Set(parsed.tightened);
  lastError = parsed.errors.length ? parsed.errors.join('; ')
    : (parsed.ignored.length ? 'ignored_widen_attempts: ' + parsed.ignored.join('; ') : null);
  reloadedAt = Date.now();
}
reload();
const _t = setInterval(reload, RELOAD_MS);
if (_t.unref) _t.unref();

function isSigned(name) {
  const key = CAP_OF[name];
  if (!key) return false;
  const cap = BASELINE.capabilities.find(c => c.key === key);
  return !!(cap && cap.state === 'active');
}

/** 热路径调用：纯内存，无文件/DB 访问。 */
function allow(name) {
  if (!CAP_OF[name]) return false;
  if (!isSigned(name)) return false;
  return !tightened.has(name);
}

function reason(name) {
  if (!CAP_OF[name]) return 'UNKNOWN_GATE';
  if (!isSigned(name)) return 'NOT_SIGNED_OFF_IN_BASELINE';
  if (tightened.has(name)) return 'EMERGENCY_TIGHTENED';
  return 'ALLOWED';
}

/** 运维快照/看板用；不在竞价热路径调用。 */
function state() {
  const gates = {};
  for (const name of Object.keys(CAP_OF)) {
    gates[name] = {
      label: LABEL[name], capability: CAP_OF[name],
      signed: isSigned(name), tightened: tightened.has(name),
      allowed: allow(name), reason: reason(name),
    };
  }
  return {
    baseline_id: BASELINE.id,
    production_ready: BASELINE.production_ready,
    gates,
    override_file: 'config/release_gate.override.json',
    override_exists: fs.existsSync(OVERRIDE_FILE),
    reloaded_at: reloadedAt,
    last_error: lastError,
    note: '基线签收是唯一放行凭据；override 只能收紧不能放宽，写 true 会被忽略。',
  };
}

module.exports = { allow, isSigned, reason, state, reload, parseOverride, CAP_OF, LABEL, OVERRIDE_FILE, RELOAD_MS };
