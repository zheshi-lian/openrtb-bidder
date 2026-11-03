/* routes_privacy.js —— P2-10（2026-10-27 排期）：数据主体删除权（GDPR Art.17 / PIPL 47）
 * ----------------------------------------------------------------------------------
 * 按「原始设备指纹」删除该设备在平台各存储里的可识别痕迹。删除范围（按 raw fp 派生的两种哈希）：
 *   ① sdk_device / sdk_event —— event_dict.fpHash(raw)（SDK 采集侧唯一真源哈希）
 *   ② identity_node —— identity_graph.hashId('device_fp', raw)（身份图谱侧独立加盐哈希）
 *      连带 identity_app_seen 与 campaign_retarget_pool 中该 canonical_id 的行（best effort：
 *      canonical 可能还挂在别的强标识上，那些标识的删除需各自的原始值来触发——响应里如实说明）
 *   ③ reward_log / rw_token 的 device_fp 原值列置空（激励结算审计去标识化）
 * 纪律：
 *   · 删除是物理删除 + 审计日志只记哈希与行数，绝不落原始 fp；
 *   · 每表单次上限 5000 行（防御性，正常单设备远小于此）；
 *   · 鉴权：媒体 api_key（删自己上报的设备）或 admin（代理数据主体行使权利）；
 *   · SDK 版本通道：GET /api/sdk/version 返回各端最新版本与升级要求（aar/snippet 同源）。
 */
'use strict';
const crypto = require('crypto');
const sdkVersion = require('./sdk_version');

let app, pool, security, eventDict, identity, publisherOrApiKey;
function mount(c) {
  app = c.app; pool = c.pool; security = c.security;
  eventDict = c.eventDict; identity = c.identity; publisherOrApiKey = c.publisherOrApiKey;
  if (!app || !pool || !security || !eventDict || !identity) throw new Error('[routes_privacy] missing ctx');

  ensureTables();

  // 媒体（api_key）或 admin 均可发起；admin 可代任意 fp，媒体只能删经自己 api_key 上报的设备
  app.post('/api/privacy/delete-device', publisherOrApiKey, async (req, res) => {
    try {
      const b = req.body || {};
      const rawFp = String(b.fp || b.device_fp || '').trim().slice(0, 128);
      if (!rawFp) return res.status(400).json({ error: 'fp required', hint: '传 SDK 采集时使用的原始设备指纹（未哈希）；服务端自行完成两侧加盐哈希后物理删除' });
      const isMedia = req.account && req.account.t === 'publisher';
      const mediaScope = isMedia ? String(req.account.s || '') : '';
      const sdkFp = eventDict.fpHash(rawFp);                       // 采集侧哈希（sdk_device/sdk_event.fp）
      const idHash = identity.hashId('device_fp', rawFp);          // 身份图谱侧哈希（identity_node.id_hash）
      if (String(sdkFp) === String(idHash)) return res.status(500).json({ error: 'hash collision guard' });

      const out = { ok: true, fp_hash_prefix: String(sdkFp).slice(0, 10) + '…', deleted: {}, scope_note: [] };
      const cap = 5000;
      // ① 采集侧（媒体限自己 publisher 上报的行；admin 不限）
      const sdkWhere = isMedia ? 'fp=? AND publisher=?' : 'fp=?';
      const sdkArgs = isMedia ? [sdkFp, mediaScope] : [sdkFp];
      const [d1] = await pool.query(`DELETE FROM sdk_device WHERE ${sdkWhere} LIMIT ${cap}`, sdkArgs).catch(() => ({ affectedRows: 0 }));
      const [d2] = await pool.query(`DELETE FROM sdk_event WHERE ${sdkWhere} LIMIT ${cap}`, sdkArgs).catch(() => ({ affectedRows: 0 }));
      out.deleted.sdk_device = d1.affectedRows || 0;
      out.deleted.sdk_event = d2.affectedRows || 0;
      if (isMedia && !out.deleted.sdk_device && !out.deleted.sdk_event) {
        out.scope_note.push('该指纹下没有经你（当前媒体 api_key）上报的记录；若设备曾通过其它媒体/SDK 上报，请由数据主体授权平台管理员执行（admin 不限 scope）');
      }
      // ② 身份图谱 + 再营销池（canonical best effort）
      const [nodes] = await pool.query('SELECT canonical_id FROM identity_node WHERE id_hash=?', [idHash]).catch(() => [[]]);
      const canonicals = (nodes || []).map(n => n.canonical_id).filter(Boolean);
      const [d3] = await pool.query('DELETE FROM identity_node WHERE id_hash=? LIMIT 1', [idHash]).catch(() => ({ affectedRows: 0 }));
      out.deleted.identity_node = d3.affectedRows || 0;
      if (canonicals.length) {
        const ph = canonicals.map(() => '?').join(',');
        const [d4] = await pool.query(`DELETE FROM identity_app_seen WHERE canonical_id IN (${ph}) LIMIT ${cap}`, canonicals).catch(() => ({ affectedRows: 0 }));
        const [d5] = await pool.query(`DELETE FROM campaign_retarget_pool WHERE canonical_id IN (${ph}) LIMIT ${cap}`, canonicals).catch(() => ({ affectedRows: 0 }));
        out.deleted.identity_app_seen = d4.affectedRows || 0;
        out.deleted.campaign_retarget_pool = d5.affectedRows || 0;
        if (out.deleted.campaign_retarget_pool < cap * 0.5) {
          out.scope_note.push('canonical_id 可能仍由其它强标识（如 install_id）在图中重建——删除那些标识需提供其原始值再调用本接口');
        }
      } else {
        out.deleted.identity_app_seen = 0;
        out.deleted.campaign_retarget_pool = 0;
      }
      // ③ 激励链路去标识化（原值置空，保留行用于结算对账——审计完整性优先于彻底抹除）
      const [d6] = await pool.query("UPDATE rw_token SET device_fp='' WHERE device_fp=? LIMIT " + cap, [rawFp]).catch(() => ({ affectedRows: 0 }));
      const [d7] = await pool.query("UPDATE reward_log SET device_fp='' WHERE device_fp=? LIMIT " + cap, [rawFp]).catch(() => ({ affectedRows: 0 }));
      out.deleted.rw_token_scrubbed = d6.affectedRows || 0;
      out.deleted.reward_log_scrubbed = d7.affectedRows || 0;

      // 审计：只记哈希与行数（原始 fp 不落任何表）
      await pool.query(
        'INSERT INTO privacy_delete_log (fp_hash_sdk, fp_hash_identity, requester_type, requester, deleted_json) VALUES (?,?,?,?,?)',
        [sdkFp, idHash, isMedia ? 'publisher' : (req.account && req.account.t) || 'unknown',
         (req.account && (req.account.s || req.account.u)) || '', JSON.stringify(out.deleted)]).catch(() => {});
      try { require('./metrics').incr('privacy_delete'); } catch (e) {}
      return res.json(out);
    } catch (e) { res.status(500).json({ error: e.message }); }
  });

  // 删除审计（仅 admin）：对账"某指纹是否已被行使删除权"
  app.get('/api/privacy/delete-log', security.requireAuth('admin'), async (req, res) => {
    try {
      const [rows] = await pool.query(
        'SELECT id,fp_hash_sdk,fp_hash_identity,requester_type,requester,deleted_json,created_at FROM privacy_delete_log ORDER BY id DESC LIMIT 100');
      res.json({ ok: true, rows: rows || [] });
    } catch (e) { res.status(500).json({ error: e.message }); }
  });

  // SDK 版本通道：Android aar / Web snippet / 服务端握手共用一个真源。
  // 客户端握手（/ssp/bid 的 sdk.version）已有升级提示；本端点给 SDK「启动时主动检查更新」用：
  // 返回 stable 版本、最低可用版本（低于则 upgrade_required=true）与下载地址。
  app.get('/api/sdk/version', (req, res) => {
    try {
    const cur = String((req.query && req.query.v) || (req.query && req.query.version) || '').trim();
    const v = sdkVersion.readSdkVersion();
    const lt = (a, b) => { // 简单语义版本比较（数字段逐段比）
      const pa = String(a || '').split('.'), pb = String(b || '').split('.');
      for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
        const x = parseInt(pa[i], 10) || 0, y = parseInt(pb[i], 10) || 0;
        if (x !== y) return x < y;
      }
      return false;
    };
    const minSupported = process.env.SDK_MIN_SUPPORTED || sdkVersion.VERSION; // 默认：低于当前稳定版即建议升级
    res.json({
      ok: true,
      latest: v.version, latest_source: v.source,
      platforms: sdkVersion.PLATFORM_VERSIONS, // R4：各端 SDK 版本（web/android/ios/flutter/unity/react_native）
      min_supported: minSupported, client: cur || null,
      upgrade_required: !!(cur && lt(cur, minSupported)),
      upgrade_recommended: !!(cur && lt(cur, v.version)),
      web_stable_url: sdkVersion.STABLE_URL,
      // 2026-11-03 走查修复：此前 url 写 /sdk/android/...（404）；AAR 实际由 /sdk-files 静态映射提供（server.js: app.use('/sdk-files', express.static(sdk/))）
      android_aar: { name: 'applink-adsdk-release.aar', url: '/sdk-files/android/applink-adsdk-release.aar', note: 'Android SDK 以 aar 发布；升级以 latest 为准，upgrade_required=true 时必须升级' },
    });
    } catch (e) { res.status(500).json({ error: e.message, stack: String(e.stack || '').split('\n').slice(0, 3).join(' | ') }); }
  });
}

function ensureTables() {
  pool.query(`CREATE TABLE IF NOT EXISTS privacy_delete_log (
    id BIGINT AUTO_INCREMENT PRIMARY KEY,
    fp_hash_sdk VARCHAR(80) DEFAULT '', fp_hash_identity VARCHAR(80) DEFAULT '',
    requester_type VARCHAR(24) DEFAULT '', requester VARCHAR(160) DEFAULT '',
    deleted_json TEXT NULL,
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    INDEX idx_sdk_hash (fp_hash_sdk), INDEX idx_identity_hash (fp_hash_identity))`).catch(() => {});
}

module.exports = { mount };
