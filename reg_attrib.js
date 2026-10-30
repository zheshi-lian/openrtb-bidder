/* 注册来源归因（2026-10-30）
 * ---------------------------------------------------------------------------
 * 缺口：平台能把【广告主】的 UTM 归因做得很细（attrib_click / 双通道对账），但 dellai.xyz
 * 自己的官网与免费工具页落地时既不产生也不落库 UTM —— 公域投放后答不了
 * 「哪条素材 / 哪个渠道带来了注册」，等于闭眼花钱。
 *
 * 这条链路与 attrib_click 是两件事，不要混：
 *   · attrib_click = 广告主投放【自己的落地页】，经 /click 落库（/click 明确拒绝目标指回本站）
 *   · reg_utm_*    = dellai.xyz 【自有站点】获客，由 track.js 解析 ?utm_* 的首次触点带上来
 *
 * 口径：记【首次触点】（first touch）——track.js 把第一次带 UTM 的落地存进 localStorage，
 * 后续会话沿用，所以一个注册只归一个渠道，不会重复计数。
 * 只存渠道参数与落地路径，不存任何用户输入内容。
 * ------------------------------------------------------------------------- */
const FIELDS = ['utm_source', 'utm_medium', 'utm_campaign', 'utm_term', 'utm_content'];

let ready = null;
function ensureColumns(pool) {
  if (!pool) return Promise.resolve(false);
  if (!ready) {
    const ddl = FIELDS.map(f => `ALTER TABLE accounts ADD COLUMN reg_${f} VARCHAR(64) NOT NULL DEFAULT ''`);
    ddl.push("ALTER TABLE accounts ADD COLUMN reg_landing VARCHAR(200) NOT NULL DEFAULT ''");
    ddl.push("ALTER TABLE accounts ADD COLUMN reg_ref VARCHAR(200) NOT NULL DEFAULT ''");
    ddl.push('ALTER TABLE accounts ADD COLUMN reg_ts BIGINT NOT NULL DEFAULT 0');
    ready = (async () => {
      for (const s of ddl) await pool.query(s).catch(() => {});   // 幂等：加过就忽略 duplicate column
      await pool.query('ALTER TABLE accounts ADD INDEX idx_reg_src (reg_utm_source)').catch(() => {});
      return true;
    })();
  }
  return ready;
}

// 入参白名单 + 长度截断：客户端给什么都只取这 5 个渠道字段与落地路径
function pick(b) {
  const ft = (b && b.first_touch) || null;
  const o = { landing: '', ref: '', ts: 0 };
  for (const f of FIELDS) o[f] = '';
  if (!ft || typeof ft !== 'object' || Array.isArray(ft)) return o;
  const u = (ft.utm && typeof ft.utm === 'object' && !Array.isArray(ft.utm)) ? ft.utm : {};
  for (const f of FIELDS) {
    const v = String(u[f] || '').trim();
    if (v) o[f] = v.slice(0, 64);
  }
  o.landing = String(ft.landing || '').slice(0, 200);
  o.ref = String(ft.ref || '').slice(0, 200);
  o.ts = Number(ft.ts) || 0;
  return o;
}

// 注册后回填（失败不影响注册结果：归因丢了是数据问题，注册失败是业务问题）
async function apply(pool, where, args, ft) {
  try {
    await ensureColumns(pool);
    await pool.query(
      'UPDATE accounts SET reg_utm_source=?, reg_utm_medium=?, reg_utm_campaign=?, reg_utm_term=?, ' +
      'reg_utm_content=?, reg_landing=?, reg_ref=?, reg_ts=? WHERE ' + where,
      [ft.utm_source, ft.utm_medium, ft.utm_campaign, ft.utm_term, ft.utm_content,
        ft.landing, ft.ref, ft.ts].concat(args));
  } catch (e) { /* 归因落库失败不阻断注册 */ }
}

module.exports = { FIELDS, ensureColumns, pick, apply };
