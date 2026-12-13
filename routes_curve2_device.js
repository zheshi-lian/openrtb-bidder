/**
 * routes_curve2_device.js —— 第二曲线实验模块 · 虚拟设备模拟器 + Agent 调用台账
 * ---------------------------------------------------------------
 * 目标：把「调 3 号摄像头看下东门」「有越界告警就抓图存档」变成真实可演示的链路——
 *   设备是模拟器（SVG 快照 + 状态机云台 + 可手动触发的告警），流水是真账
 *   （每次调用写入 curve2_device_call，与 smb_* 同域隔离，仅本实验模块使用）。
 *
 * 演示口径：设备为模拟器（快照带 SIMULATED 水印），调用流水为真实入库数据。
 * 后续替换点：模拟器 → 设备厂商直连 SDK 封装（抓图/云台/告警订阅三件同形），
 *   工具 schema、台账、前端指令台全部不动。
 *
 * 挂载（server.js）：require('./routes_curve2_device')({ app, pool, security });
 */
module.exports = function register(ctx) {
  const { app, pool, security } = ctx || {};
  if (!app || !pool || !security) throw new Error('[routes_curve2_device] missing ctx: app/pool/security');
  const ROLE_AUTH = security.requireAuth('admin', 'advertiser', 'publisher');
  // 权限矩阵（2026-11-18）：设备是模拟器（快照带 SIMULATED 水印），流水只写 curve2_device_call
  // 独立演示台账，不碰真实账本/资金；页面是访客可见的免费演示模块 → 读写均匿名可用。
  // 真实现金相关的调用（若将来接真实设备与收费）必须另立端点并 requireAuth。
  const PUBLIC = security.allowPublic;   // 显式公开标记（见 security.js），非漏挂鉴权
  const wrap = (fn) => async (req, res) => { try { res.json(await fn(req)); } catch (e) { res.status(500).json({ error: e.message }); } };
  const llm = require('./llm'); // 站内统一 LLM 接入层（多供应商熔断回落；未配 Key 时 ENABLED=false）
  // AI 视觉复核员（工作台②页签：现场实拍 → 实时判定 → 事件入库）。挂在实验模块名下，不占 server.js 的挂载行；
  // 未配置 VLM_MODEL 时端点只回"未配置"，前端卡片不显示。
  require('./routes_curve2_vlm').register({ app, pool, security });

  // ── 虚拟设备清单（别名给自然语言指令台用）───────────────────────────
  const DEVICES = [
    { id: 'cam-01', label: '1号摄像头 · 收银区', kind: 'counter', presets: ['全景', '收银特写'], aliases: ['收银', '收银区', '1号', '一号'] },
    { id: 'cam-02', label: '2号摄像头 · 后厨', kind: 'kitchen', presets: ['全景', '灶台'], aliases: ['后厨', '厨房', '2号', '二号'] },
    { id: 'cam-03', label: '3号摄像头 · 东门', kind: 'door', presets: ['全景', '东门通道', '门禁特写'], aliases: ['东门', '3号', '三号'] },
    { id: 'cam-04', label: '4号摄像头 · 西门', kind: 'door', presets: ['全景', '西门通道'], aliases: ['西门', '4号', '四号'] },
    { id: 'cam-05', label: '5号摄像头 · 仓库', kind: 'shelf', presets: ['全景', '货架区'], aliases: ['仓库', '5号', '五号'] }
  ];
  // 内部结算权重（¥）：B2B 订阅制下不向门店逐次收费，能力打包进场景包月费 / 年度数据服务合同。
  // 这些数值只用于台账里的「分账权重 / 额度占用」（设备主 70% / 运营方 30%），不是对外价签。
  // 数值保留是为了台账口径与历史数据连续；subscribe_day 仍是 0.0667（¥2/月 ÷ 30）的额度占用参考。
  const FEES = { snapshot: 0.05, ptz: 0.10, subscribe_day: 0.0667 };

  const findDevice = (idOrAlias) => DEVICES.find(d => d.id === idOrAlias) ||
    DEVICES.find(d => d.aliases.some(a => String(idOrAlias || '').includes(a)));

  // ── 惰性建表：调用台账（幂等，冷启动稳）─────────────────────────────
  let _tblReady = false;
  async function ensureTable() {
    if (_tblReady) return;
    await pool.query(`CREATE TABLE IF NOT EXISTS curve2_device_call (
      id BIGINT AUTO_INCREMENT PRIMARY KEY,
      device VARCHAR(64) DEFAULT '',
      device_label VARCHAR(64) DEFAULT '',
      capability VARCHAR(32) DEFAULT '',
      params VARCHAR(255) DEFAULT '',
      result VARCHAR(255) DEFAULT '',
      fee_cny DECIMAL(10,4) DEFAULT 0,
      audit VARCHAR(32) DEFAULT '正常',
      source VARCHAR(32) DEFAULT '值守指令台',
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`);
    // 门店列（2026-12-13）：摄像头天然属于某家店。此前台账只有"3号摄像头·东门"，不属于任何门店，
    // 工作台 ⑦ 与 ①②③ 的"同一家店"接不上。老表没有这一列，补上；已存在时 MySQL 报 1060，忽略。
    try { await pool.query("ALTER TABLE curve2_device_call ADD COLUMN store VARCHAR(64) DEFAULT '' AFTER device_label"); } catch (e) { /* 列已存在 */ }
    _tblReady = true;
  }
  // 请求里的门店名：由页面带入（工作台 ② 当前门店，默认跟随 ① 看板第 1 名）。没带就记空串 = 未知门店。
  const storeOf = (req) => String((req.body || {}).store || '').replace(/[\u0000-\u001f]/g, '').trim().slice(0, 64);
  async function logCall(row) {
    await ensureTable();
    await pool.query(
      'INSERT INTO curve2_device_call (device, device_label, store, capability, params, result, fee_cny, audit, source) VALUES (?,?,?,?,?,?,?,?,?)',
      [row.device, row.device_label, row.store || '', row.capability, row.params || '', row.result || '', row.fee_cny || 0, row.audit || '正常', row.source || '值守指令台']
    ).catch(() => {});
  }

  // ── SVG 快照（模拟器：带 SIMULATED 水印，场景随设备类型变化）──────────
  function snapshotSvg(dev, preset) {
    // 快照时间戳用本地时区（原 toISOString 是 UTC，观众会看到"昨天"的时间）
    const t = new Date(Date.now() - new Date().getTimezoneOffset() * 60000).toISOString().slice(0, 19).replace('T', ' ');
    const scenes = {
      door: '<rect x="200" y="90" width="80" height="150" fill="#2a3140"/><rect x="236" y="150" width="8" height="8" fill="#8b5cf6"/><rect x="60" y="150" width="360" height="90" fill="#161b22"/><rect x="120" y="120" width="40" height="60" fill="#1f2630"/><rect x="330" y="110" width="34" height="70" fill="#1f2630"/>',
      counter: '<rect x="40" y="160" width="400" height="80" fill="#232a35"/><rect x="90" y="120" width="120" height="40" fill="#2f3947"/><rect x="300" y="120" width="90" height="40" fill="#2f3947"/><rect x="150" y="100" width="60" height="20" fill="#3a4454"/>',
      kitchen: '<rect x="40" y="170" width="400" height="70" fill="#232a35"/><rect x="80" y="120" width="140" height="50" fill="#2f3947"/><rect x="280" y="110" width="100" height="60" fill="#2f3947"/><circle cx="330" cy="140" r="14" fill="#3a4454"/>',
      shelf: '<rect x="60" y="80" width="360" height="20" fill="#2f3947"/><rect x="60" y="130" width="360" height="20" fill="#2f3947"/><rect x="60" y="180" width="360" height="20" fill="#2f3947"/><rect x="90" y="56" width="26" height="24" fill="#3a4454"/><rect x="150" y="106" width="26" height="24" fill="#3a4454"/><rect x="250" y="156" width="26" height="24" fill="#3a4454"/>'
    };
    const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="480" height="270" viewBox="0 0 480 270">' +
      '<rect width="480" height="270" fill="#101418"/>' + (scenes[dev.kind] || scenes.door) +
      '<rect x="0" y="238" width="480" height="32" fill="rgba(0,0,0,.55)"/>' +
      '<text x="12" y="259" fill="#e6e9f0" font-family="monospace" font-size="14">' + dev.label + ' · ' + preset + '</text>' +
      '<text x="366" y="259" fill="#9aa0ad" font-family="monospace" font-size="12">' + t + '</text>' +
      '<text x="12" y="26" fill="#f59e0b" font-family="monospace" font-size="12">SIMULATED · 演示设备</text>' +
      '</svg>';
    return 'data:image/svg+xml;base64,' + Buffer.from(svg).toString('base64');
  }

  // ── 工具端点（三件能力 + 告警联动 + 未授权拒绝演示）──────────────────
  app.get('/api/curve2/devices', PUBLIC, wrap(async () => ({ ok: true, devices: DEVICES })));

  app.post('/api/curve2/snapshot', PUBLIC, wrap(async (req) => {
    const dev = findDevice((req.body || {}).device);
    if (!dev) return { ok: false, error: '设备不存在（可用：' + DEVICES.map(d => d.label).join(' / ') + '）' };
    const preset = dev.presets.includes((req.body || {}).preset) ? req.body.preset : dev.presets[0];
    const image = snapshotSvg(dev, preset);
    await logCall({ device: dev.id, device_label: dev.label, store: storeOf(req), capability: 'snapshot', params: 'preset=' + preset, result: '抓图成功 · ' + preset, fee_cny: FEES.snapshot });
    return { ok: true, device: dev.id, label: dev.label, preset, image, fee_cny: FEES.snapshot };
  }));

  app.post('/api/curve2/ptz', PUBLIC, wrap(async (req) => {
    const dev = findDevice((req.body || {}).device);
    if (!dev) return { ok: false, error: '设备不存在' };
    const preset = dev.presets.includes((req.body || {}).preset) ? req.body.preset : dev.presets[1] || dev.presets[0];
    await logCall({ device: dev.id, device_label: dev.label, store: storeOf(req), capability: 'ptz', params: 'preset=' + preset, result: '云台转到「' + preset + '」', fee_cny: FEES.ptz });
    return { ok: true, device: dev.id, label: dev.label, preset, fee_cny: FEES.ptz };
  }));

  app.post('/api/curve2/subscribe', PUBLIC, wrap(async (req) => {
    const dev = findDevice((req.body || {}).device);
    if (!dev) return { ok: false, error: '设备不存在' };
    await logCall({ device: dev.id, device_label: dev.label, store: storeOf(req), capability: 'subscribe', params: 'events=motion,departure', result: '告警订阅生效（计入场景包权益额度）', fee_cny: FEES.subscribe_day });
    return { ok: true, device: dev.id, label: dev.label, fee_cny: FEES.subscribe_day, note: '告警订阅包含在场景包月费（¥129–349/店/月）内；台账金额为内部结算权重，不向门店逐次收费' };
  }));

  // 告警联动：模拟「有越界告警就抓图存档」——告警入账 + 值守自动抓图入账，两笔流水
  app.post('/api/curve2/alarm', PUBLIC, wrap(async (req) => {
    const dev = findDevice((req.body || {}).device);
    if (!dev) return { ok: false, error: '设备不存在' };
    const preset = dev.presets[1] || dev.presets[0];
    await logCall({ device: dev.id, device_label: dev.label, store: storeOf(req), capability: 'alarm', params: 'type=departure(越界)', result: '越界告警触发 · 已推送值守', fee_cny: 0, source: '设备事件' });
    const image = snapshotSvg(dev, preset);
    await logCall({ device: dev.id, device_label: dev.label, store: storeOf(req), capability: 'snapshot', params: 'preset=' + preset + ';linkage=alarm', result: '告警联动自动抓图 · ' + preset, fee_cny: FEES.snapshot, source: '值守联动' });
    return { ok: true, device: dev.id, label: dev.label, alarm: '越界告警（departure）已触发并推送值守', snapshot: image, preset, fee_cny: FEES.snapshot };
  }));

  // 未授权试探演示：无授权调用一律拒绝并留痕（信任层核心行为）
  app.post('/api/curve2/deny-attempt', PUBLIC, wrap(async (req) => {
    const dev = findDevice((req.body || {}).device);
    if (!dev) return { ok: false, error: '设备不存在' };
    await logCall({ device: dev.id, device_label: dev.label, store: storeOf(req), capability: 'ptz', params: 'caller=未登记Agent', result: '拒绝 · 未授权（已留痕）', fee_cny: 0, audit: '已留痕', source: '未授权试探' });
    return { ok: true, denied: true, device: dev.id, label: dev.label, note: '调用被拒绝并写入台账——"谁在试探碰这台设备"本身就是设备主要看的审计信息' };
  }));

  // 调用台账（真实入库数据，最近 50 条）。带 store= 时只看这家店（工作台 ⑦ 默认如此，与 ①②③ 是同一家店），
  // 并额外返回全部门店的累计数，切到"全部门店"视图时不用再发一次全量请求。
  app.get('/api/curve2/calls', PUBLIC, wrap(async (req) => {
    await ensureTable();
    const limit = Math.min(50, Math.max(1, Number(req.query.limit) || 30));
    const store = String(req.query.store || '').trim().slice(0, 64);
    const where = store ? ' WHERE store=?' : '';
    const args = store ? [store] : [];
    const [rows] = await pool.query('SELECT id, device, device_label, store, capability, params, result, fee_cny, audit, source, created_at FROM curve2_device_call' + where + ' ORDER BY id DESC LIMIT ' + limit, args);
    const [sum] = await pool.query('SELECT COUNT(*) n, IFNULL(SUM(fee_cny),0) total FROM curve2_device_call' + where, args);
    const [all] = store ? await pool.query('SELECT COUNT(*) n FROM curve2_device_call') : [sum];
    return { ok: true, calls: rows, store, count: sum[0].n, fee_total: Number(sum[0].total), all_count: all[0].n };
  }));

  // 意图解析（替换点 #1 的 LLM 侧）：本地规则没接住的句子走这里；LLM 不可用/解析失败时
  // 返回 parsed=null，前端回落本地规则提示——演示永不因 LLM 卡死。
  const CV_PARSE_RULES = '可选设备与别名：cam-01(1号摄像头·收银区,别名:收银)、cam-02(2号摄像头·后厨,别名:后厨/厨房)、' +
    'cam-03(3号摄像头·东门,别名:东门)、cam-04(4号摄像头·西门,别名:西门)、cam-05(5号摄像头·仓库,别名:仓库)。' +
    '预置位：cam-01[全景,收银特写]、cam-02[全景,灶台]、cam-03[全景,东门通道,门禁特写]、cam-04[全景,西门通道]、cam-05[全景,货架区]。' +
    '能力判定：提到越界/告警且要求抓图/存档 → capability=alarm；要求转动/看向某预置位 → ptz 并给 preset；' +
    '要求订阅/推送告警 → subscribe；看/查/拍/确认情况 → snapshot。设备只能是上面五台之一。';
  app.post('/api/curve2/parse', PUBLIC, wrap(async (req) => {
    const text = String((req.body || {}).text || '').trim().slice(0, 120);
    if (!text) return { ok: false, error: 'text 必填' };
    if (!llm.ENABLED) return { ok: true, via: 'unavailable', parsed: null };
    try {
      const j = await llm.chat(
        '你是安防值守助手的意图解析器。只输出一个 JSON 对象，不要输出任何其它文字：' +
        '{"device":"cam-01..cam-05","capability":"snapshot|ptz|subscribe|alarm","preset":"预置位全名或空字符串","reply":"不超过20字的执行确认"}。' +
        CV_PARSE_RULES + ' 无法从句子确定设备或能力时，输出 {"unknown":true}。',
        text, true, { timeoutMs: 12000 });
      if (j && !j.unknown && /^cam-0[1-5]$/.test(String(j.device || '')) &&
          ['snapshot', 'ptz', 'subscribe', 'alarm'].includes(j.capability)) {
        return { ok: true, via: 'llm', parsed: { device: j.device, kind: j.capability, preset: j.preset || '', desc: String(j.reply || '').slice(0, 40) } };
      }
      return { ok: true, via: 'llm', parsed: null };
    } catch (e) {
      return { ok: true, via: 'llm-error', parsed: null };
    }
  }));
};
