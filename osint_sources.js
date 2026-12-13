// osint_sources.js —— 真实数据源登记 + 抓取适配器 + 合规治理
//
// 这个文件回答三个问题：
//   ① OSINT 能不能用真实数据源？ —— 能。中国政府采购网（财政部主办、国家级采购信息发布媒体）
//      的公开公告页无需 key、robots.txt 返回 404（即未做任何排他声明），可低频只读抓取。
//   ② Shulex 那类"爬电商评论"的产品合规吗？ —— 它们的护城河不是爬，是"官方接口 + 第一方授权 +
//      只卖洞察不卖原文"。本平台按同样原理做授权式 VOC 净室（见 voc_cleanroom.js）。
//   ③ social_user_behavior 是不是完全禁止？ —— 不是一刀切。要拆三层：
//        用户行为层（谁搜了什么/去过哪）      → 永远禁止，代码层硬拒绝
//        公开内容层（公开可见的商户事实）      → 受限通道：低频 + robots + 不落个人信息 + 只出聚合
//        官方接口 / 第一方授权 / opt-in 面板   → 推荐通道
//
// 合规分层（tier）：
//   tier0_open      政府/官方主动公开或官方开放接口      —— 直接接，最优
//   tier1_licensed  需 API Key / 采购合同 / 平台授权      —— 配凭证即启用
//   tier2_restricted 公开内容层低频聆听                  —— 硬性频率闸门 + robots + PII 当场丢弃
//   tier3_forbidden 平台内用户行为 / 登录态 / 轨迹         —— 代码层拒绝，无法绕过
//
// 法律依据（写进代码，供对外出示）：
//   《网络数据安全管理条例》（国务院，2025-01-01 施行）
//   《反不正当竞争法》第二条（数据权益与"搭便车"）
//   《个人信息保护法》第 13/27 条（公开个人信息须在合理范围内处理）
//   《数据安全法》《网络安全法》，以及各平台 robots 协议与服务条款

const http = require('http');
const https = require('https');

const UA = 'AppLink-OSINT/1.0 (public-record research; contact: ops@applink)';
const sleep = (ms) => new Promise(r => setTimeout(r, ms));

// ── HTTP 取数（低频、只读、不登录、不绕过任何反爬）────────────────────
function httpGet(url, timeoutMs = 15000) {
  return new Promise((resolve) => {
    let lib = http, u = url;
    try { lib = url.startsWith('https') ? https : http; } catch (e) { }
    const t0 = Date.now();
    const req = lib.get(u, { headers: { 'User-Agent': UA, 'Accept': 'text/html,application/json' }, timeout: timeoutMs }, (r) => {
      // 遇到任何形式的访问控制挑战（验证码/登录墙/风控）→ 放弃，绝不绕过
      if ([401, 403, 429].includes(r.statusCode)) {
        r.resume();
        return resolve({ ok: false, status: r.statusCode, body: '', blocked: 'ACCESS_CONTROL', ms: Date.now() - t0 });
      }
      const chunks = []; let len = 0;
      r.on('data', (c) => { len += c.length; if (len < 3_000_000) chunks.push(c); });
      r.on('end', () => resolve({ ok: r.statusCode === 200, status: r.statusCode, body: Buffer.concat(chunks).toString('utf8'), ms: Date.now() - t0 }));
    });
    req.on('error', (e) => resolve({ ok: false, status: 0, body: '', error: e.message, ms: Date.now() - t0 }));
    req.on('timeout', () => { req.destroy(); resolve({ ok: false, status: 0, body: '', error: 'TIMEOUT', ms: Date.now() - t0 }); });
  });
}

// ── robots.txt 治理：抓取前必检，缓存 24h ─────────────────────────────
const robotsCache = new Map(); // origin -> { at, groups, missing }
async function robotsCheck(url) {
  let origin;
  try { origin = new URL(url).origin; } catch (e) { return { allow: false, reason: 'BAD_URL' }; }
  const cached = robotsCache.get(origin);
  const now = Date.now();
  if (cached && now - cached.at < 24 * 3600 * 1000) return judge(cached, url);
  const r = await httpGet(origin + '/robots.txt', 8000);
  let rec;
  if (r.status === 404 || r.status === 410 || !r.ok) {
    // 无 robots 文件：按行业惯例视为未做排他声明，但仍受平台服务条款约束
    rec = { at: now, groups: [], missing: true };
  } else {
    rec = { at: now, groups: parseRobots(r.body), missing: false };
  }
  robotsCache.set(origin, rec);
  return judge(rec, url);

  function judge(rec, u) {
    let path = '/';
    try { path = new URL(u).pathname + (new URL(u).search || ''); } catch (e) { }
    const g = rec.groups.find(x => x.ua === '*') || { allow: [], disallow: [] };
    for (const d of g.disallow) if (d && path.startsWith(d)) return { allow: false, reason: 'ROBOTS_DISALLOW', rule: d };
    return { allow: true, reason: rec.missing ? 'NO_ROBOTS_FILE' : 'ROBOTS_ALLOW', checked_at: new Date(rec.at).toISOString() };
  }
}
function parseRobots(txt) {
  const out = []; let cur = null;
  txt.split(/\r?\n/).forEach(line => {
    const s = line.replace(/#.*$/, '').trim(); if (!s) return;
    const i = s.indexOf(':'); if (i < 0) return;
    const k = s.slice(0, i).trim().toLowerCase(), v = s.slice(i + 1).trim();
    if (k === 'user-agent') { cur = { ua: v.toLowerCase(), allow: [], disallow: [] }; out.push(cur); }
    else if (cur && (k === 'disallow' || k === 'allow')) cur[k].push(v);
  });
  return out;
}

// ── 频率闸门：这是"频率不要太高"的硬实现，不是口头承诺 ─────────────
const RATE = {
  min_interval_ms: 10000,   // 同一 host 两次请求间隔 ≥10s（≈0.1 QPS）
  per_host_daily: 60,       // 同一 host 每日上限
  per_source_daily: 200,    // 同一数据源每日上限
  global_daily: 400,        // 全局每日上限
  window: ['02:00', '05:00'], // 建议低峰窗口（非窗口期仍允许，但计入配额，便于白天演示）
};
const rateState = { lastByHost: new Map(), count: new Map(), day: today() };
function today() { return new Date().toISOString().slice(0, 10); }
function bump(key) { const k = rateState.day + '|' + key; rateState.count.set(k, (rateState.count.get(k) || 0) + 1); return rateState.count.get(k); }
function used(key) { return rateState.count.get(rateState.day + '|' + key) || 0; }
function rollDay() { const d = today(); if (d !== rateState.day) { rateState.day = d; rateState.count.clear(); rateState.lastByHost.clear(); } }

function rateCheck(host, sourceId, consume) {
  rollDay();
  const now = Date.now();
  const last = rateState.lastByHost.get(host) || 0;
  const waitMs = Math.max(0, RATE.min_interval_ms - (now - last));
  if (waitMs > 0) return { allow: false, reason: 'RATE_MIN_INTERVAL', wait_ms: waitMs, host };
  if (used('host|' + host) >= RATE.per_host_daily) return { allow: false, reason: 'RATE_HOST_DAILY', limit: RATE.per_host_daily, host };
  if (used('src|' + sourceId) >= RATE.per_source_daily) return { allow: false, reason: 'RATE_SOURCE_DAILY', limit: RATE.per_source_daily, source_id: sourceId };
  if (used('global') >= RATE.global_daily) return { allow: false, reason: 'RATE_GLOBAL_DAILY', limit: RATE.global_daily };
  if (consume) {
    rateState.lastByHost.set(host, now);
    bump('host|' + host); bump('src|' + sourceId); bump('global');
  }
  return { allow: true, remaining_global: RATE.global_daily - used('global') };
}
function rateGate(host, sourceId) { return rateCheck(host, sourceId, true); }
// 只判断不占配额：用于"抓取前的准入自检"，避免自检本身消耗频率
function ratePeek(host, sourceId) { return rateCheck(host, sourceId, false); }

// ── 受限通道准入自检：先回答"能不能抓"，再决定抓不抓 ─────────────────
// 这是"频率不要太高"的落地姿势：先自检（域名白名单 + robots + 配额），
// 只有三项全绿才真正发起一次抓取；任何一项不绿就不发请求。
async function listenCheck(url, sourceId = 'public_listen') {
  const out = { url: String(url || ''), source_id: sourceId, tier: 'tier2_restricted', steps: [], allowed: false };
  if (!/^https?:\/\//i.test(out.url)) return { ...out, stop: 'BAD_URL', note: '仅支持 http/https 的公开页面' };
  let host; try { host = new URL(out.url).host; } catch (e) { return { ...out, stop: 'BAD_URL' }; }
  const wlOk = WHITELIST.length === 0 ? false : WHITELIST.some(h => host === h || host.endsWith('.' + h));
  out.steps.push({ step: '域名白名单', pass: wlOk, detail: wlOk ? host : '未登记（用 OSINT_LISTEN_HOSTS 登记后才可启用）' });
  if (!wlOk) return { ...out, stop: 'HOST_NOT_WHITELISTED', note: '受限通道只对本平台登记的域名开放，避免误抓无关站点' };
  const rb = await robotsCheck(out.url);
  out.steps.push({ step: 'robots.txt', pass: rb.allow, detail: rb.reason + (rb.rule ? '（规则 ' + rb.rule + '）' : '') });
  if (!rb.allow) return { ...out, stop: rb.reason, note: '站点明确声明不允许抓取，本平台遵守并放弃' };
  const gate = ratePeek(host, sourceId);
  out.steps.push({ step: '频率闸门', pass: gate.allow, detail: gate.allow ? '可发起（剩余全局配额 ' + gate.remaining_global + '）' : (gate.reason + (gate.wait_ms ? '，需等待 ' + Math.ceil(gate.wait_ms / 1000) + 's' : '')) });
  if (!gate.allow) return { ...out, stop: gate.reason, note: '配额/间隔未满足，本次不发起请求（自检本身不消耗配额）' };
  out.allowed = true;
  out.note = '三项全绿：可发起一次低频只读抓取；抓取内容只保留商户级事实，命中个人信息当场丢弃';
  return out;
}

// ── PII 当场丢弃：命中即整条不落库（不是"脱敏后入库"）───────────────
const PII_PATTERNS = [
  /1[3-9]\d{9}/,                                  // 手机号
  /[1-9]\d{5}(19|20)\d{2}(0[1-9]|1[0-2])(0[1-9]|[12]\d|3[01])\d{3}[\dXx]/, // 身份证
  /[\w.+-]+@[\w-]+\.[\w.]+/,                      // 邮箱
  /(\d{3,4}-)?\d{7,8}/,                           // 固话
  /[^\s]{0,6}(先生|女士|老师|同志)/,                // 自然人称谓
];
function scrub(text) {
  const t = String(text || '');
  for (const p of PII_PATTERNS) if (p.test(t)) return { text: t, pii: true, drop: 'PII_DETECTED' };
  return { text: t, pii: false };
}

// ── 地域 / 行业 / 商机 词典（本地规则，不依赖任何外部画像）───────────
const CITIES = ['北京', '上海', '天津', '重庆', '广州', '深圳', '杭州', '南京', '宁波', '西安', '成都', '武汉', '苏州', '青岛', '济南', '郑州', '合肥', '福州', '厦门', '长沙', '南昌', '昆明', '贵阳', '南宁', '太原', '石家庄', '哈尔滨', '长春', '沈阳', '大连', '无锡', '温州', '佛山', '东莞', '泉州', '常州', '烟台', '唐山', '徐州', '潍坊', '洛阳', '襄阳', '宜昌', '株洲', '珠海', '中山', '惠州', '保定', '廊坊', '邯郸', '临沂', '济宁', '淄博', '德州', '聊城', '滨州', '菏泽', '泰安', '威海', '日照', '盐城', '扬州', '镇江', '南通', '淮安', '连云港', '嘉兴', '湖州', '绍兴', '金华', '台州', '舟山', '芜湖', '蚌埠', '阜阳', '安庆', '赣州', '九江', '上饶', '汕头', '湛江', '桂林', '柳州', '北海', '玉林', '自贡', '泸州', '绵阳', '南充', '宜宾', '遵义', '曲靖', '玉溪', '咸阳', '宝鸡', '渭南', '榆林', '兰州', '西宁', '银川', '乌鲁木齐', '喀什', '伊犁', '和田', '阿克苏', '拉萨', '呼和浩特', '包头', '鄂尔多斯', '赤峰', '大同', '长治', '晋中', '运城', '临汾', '秦皇岛', '承德', '沧州', '衡水', '邢台', '张家口', '开封', '洛阳', '新乡', '焦作', '南阳', '商丘', '信阳', '周口', '驻马店', '黄石', '十堰', '荆州', '鄂州', '荆门', '孝感', '黄冈', '咸宁', '随州', '湘潭', '衡阳', '岳阳', '常德', '郴州', '永州', '莆田', '漳州', '龙岩', '宁德'];
// 2026-12-07 补全地级行政区（地级市 / 自治州 / 地区 / 盟）——此前约 150 个，缺大庆、牡丹江、
// 普洱、忻州、吉安、抚州等，导致「标题里明明有城市」也落到省。这里只补词，不改匹配逻辑：
// guessCity 仍先城市后省份；名称一律不含「市/地区/盟」后缀，与既有条目同一口径。
CITIES.push(...`
石家庄 唐山 秦皇岛 邯郸 邢台 保定 张家口 承德 沧州 廊坊 衡水
太原 大同 阳泉 长治 晋城 朔州 晋中 运城 忻州 临汾 吕梁
呼和浩特 包头 乌海 赤峰 通辽 鄂尔多斯 呼伦贝尔 巴彦淖尔 乌兰察布 兴安 锡林郭勒 阿拉善
沈阳 大连 鞍山 抚顺 本溪 丹东 锦州 营口 阜新 辽阳 盘锦 铁岭 朝阳 葫芦岛
长春 四平 辽源 通化 白山 松原 白城 延边
哈尔滨 齐齐哈尔 鸡西 鹤岗 双鸭山 大庆 伊春 佳木斯 七台河 牡丹江 黑河 绥化 大兴安岭
南京 无锡 徐州 常州 苏州 南通 连云港 淮安 盐城 扬州 镇江 泰州 宿迁
杭州 宁波 温州 嘉兴 湖州 绍兴 金华 衢州 舟山 台州 丽水
合肥 芜湖 蚌埠 淮南 马鞍山 淮北 铜陵 安庆 黄山 滁州 阜阳 宿州 六安 亳州 池州 宣城
福州 厦门 莆田 三明 泉州 漳州 南平 龙岩 宁德
南昌 景德镇 萍乡 九江 新余 鹰潭 赣州 吉安 宜春 抚州 上饶
济南 青岛 淄博 枣庄 东营 烟台 潍坊 济宁 泰安 威海 日照 临沂 德州 聊城 滨州 菏泽
郑州 开封 洛阳 平顶山 安阳 鹤壁 新乡 焦作 濮阳 许昌 漯河 三门峡 南阳 商丘 信阳 周口 驻马店 济源
武汉 黄石 十堰 宜昌 襄阳 鄂州 荆门 孝感 荆州 黄冈 咸宁 随州 恩施 仙桃 潜江 天门 神农架
长沙 株洲 湘潭 衡阳 邵阳 岳阳 常德 张家界 益阳 郴州 永州 怀化 娄底 湘西
广州 韶关 深圳 珠海 汕头 佛山 江门 湛江 茂名 肇庆 惠州 梅州 汕尾 河源 阳江 清远 东莞 中山 潮州 揭阳 云浮
南宁 柳州 桂林 梧州 北海 防城港 钦州 贵港 玉林 百色 贺州 河池 来宾 崇左
海口 三亚 三沙 儋州
成都 自贡 攀枝花 泸州 德阳 绵阳 广元 遂宁 内江 乐山 南充 眉山 宜宾 广安 达州 雅安 巴中 资阳 阿坝 甘孜 凉山
贵阳 六盘水 遵义 安顺 毕节 铜仁 黔西南 黔东南 黔南
昆明 曲靖 玉溪 保山 昭通 丽江 普洱 临沧 楚雄 红河 文山 西双版纳 大理 德宏 怒江 迪庆
拉萨 日喀则 昌都 林芝 山南 那曲 阿里
西安 铜川 宝鸡 咸阳 渭南 延安 汉中 榆林 安康 商洛
兰州 嘉峪关 金昌 白银 天水 武威 张掖 平凉 酒泉 庆阳 定西 陇南 临夏 甘南
西宁 海东 海北 黄南 果洛 玉树 海西
银川 石嘴山 吴忠 固原 中卫
乌鲁木齐 克拉玛依 吐鲁番 哈密 昌吉 博尔塔拉 巴音郭楞 阿克苏 克孜勒苏 喀什 和田 伊犁 塔城 阿勒泰 石河子 阿拉尔 图木舒克 五家渠 北屯 铁门关 双河 可克达拉 昆玉 胡杨河 新星
`.split(/\s+/).filter(Boolean));
const PROVINCES = ['北京', '上海', '天津', '重庆', '广东', '浙江', '江苏', '山东', '河南', '安徽', '福建', '湖北', '湖南', '四川', '陕西', '河北', '山西', '辽宁', '吉林', '黑龙江', '江西', '广西', '云南', '贵州', '甘肃', '青海', '宁夏', '新疆', '西藏', '内蒙古', '海南'];
// 地域回填：先找城市；找不到城市时才回落到省/自治区。
// 注意 city 列因此可能是「省份级」值（公告只写到省，如「黑龙江中医药大学…」）——
// 上层展示时必须用 CITIES / PROVINCES 区分「城市」与「仅到省」，不能把省份当城市报。
// 2026-12-07 精度修正：城市词可能在别的地名/机构名里出现（如「吉林」既是省也是市、
// 「朝阳」既是一个市也是北京的区），所以分两轮：先只认「城市名 + 市/地区/盟/自治州」，
// 没有强命中时先回落省份（避开把省名当市），最后才用裸词弱命中。
function guessCity(title) {
  const t = String(title || '');
  let weak = '';
  for (const c of CITIES) {
    const i = t.indexOf(c);
    if (i < 0) continue;
    if (/^(市|地区|盟|自治州|州)/.test(t.slice(i + c.length))) return c;
    if (!weak) weak = c;
  }
  for (const p of PROVINCES) if (t.includes(p)) return p;
  return weak;
}
const BID_TYPE = { gkzb: '公开招标', zbgg: '中标公告', cjgg: '成交公告', gzgg: '更正公告', jzxcs: '竞争性磋商', qtgg: '其他公告', dyly: '单一来源', zbjg: '中标结果', jzxtp: '竞争性谈判', xjgg: '询价公告' };
// 第一级：强采购品类 —— 直接对应可售方案，紧迫度 high
const OPP_KEYWORDS = [
  { kws: ['监控', '摄像机', '视频监控', '安防', '门禁', '报警', '周界', '硬盘录像', 'NVR', '摄像头', '一卡通', '停车场', '车辆识别'], industry: 'security', opp: 'project_security', urgency: 'high', action: '安防监控类采购：摄像机 + NVR + 平台方案，可联合辖区渠道商投标' },
  { kws: ['消防', '感烟', '火灾', '灭火', '烟感', '消防维保', '疏散', '防火'], industry: 'fire', opp: 'project_fire', urgency: 'high', action: '消防类采购：感烟探测 + 消防维保，属整改窗口期，优先跟进' },
  { kws: ['数据中心', '机房', '服务器', '存储', '动环'], industry: 'it', opp: 'project_it', urgency: 'mid', action: 'IT 基础设施：可搭售机房动环监控与门禁' },
  { kws: ['智慧', '信息化', '数字化', '平台', '系统', '软件'], industry: 'it', opp: 'project_it', urgency: 'mid', action: '信息化平台类项目：可搭售视频能力中台与 AI 识别模块' },
];
// 第二级：行业归属 —— 用于区域简报的业态分布与行业包推荐，紧迫度 mid/low
const SECTOR_KEYWORDS = [
  { kws: ['公安', '派出所', '交警', '监管', '执法', '监狱', '司法', '海关', '边境'], industry: 'gov', opp: 'project_gov', urgency: 'mid', action: '政法类项目：办案区/监管区视频合规改造，资质要求高但预算稳定' },
  { kws: ['学校', '学院', '大学', '中学', '小学', '教育', '实训', '幼儿园', '图书馆'], industry: 'education', opp: 'project_education', urgency: 'mid', action: '教育行业：校园安防 + 明厨亮灶 + 宿舍出入管理组合包' },
  { kws: ['医院', '卫生院', '医疗', '疾控', '妇幼保健'], industry: 'medical', opp: 'project_medical', urgency: 'mid', action: '医疗：院区安防 + 药房/耗材区监管' },
  { kws: ['消防救援', '应急管理', '应急救援'], industry: 'fire', opp: 'project_fire', urgency: 'mid', action: '消防救援体系：可跟进营区安防与训练场监管' },
  { kws: ['物业', '保洁', '绿化', '食堂', '后勤', '宿舍'], industry: 'property', opp: 'project_property', urgency: 'low', action: '后勤服务采购：可搭售周界防范与停车管理' },
  { kws: ['档案', '博物馆', '文化', '旅游', '景区'], industry: 'culture', opp: 'project_culture', urgency: 'low', action: '文博文旅：环境监测 + 防盗报警 + 客流统计' },
  { kws: ['交通', '公路', '轨道', '停车', '收费站', '桥梁', '隧道'], industry: 'transport', opp: 'project_transport', urgency: 'low', action: '交通基础设施：可搭售卡口/隧道监控与事件检测' },
];
function classify(title) {
  const t = String(title || '');
  for (const g of OPP_KEYWORDS) for (const k of g.kws) if (t.includes(k)) return { industry: g.industry, opportunity: g.opp, urgency: g.urgency, suggested_action: g.action, matched: k, level: 'category' };
  // 行业归属只用于区域业态统计：不给商机、不给建议动作（避免把"学校买课桌椅"当成安防商机）
  for (const g of SECTOR_KEYWORDS) for (const k of g.kws) if (t.includes(k)) return { industry: g.industry, opportunity: '', urgency: '', suggested_action: '', matched: k, level: 'sector' };
  return { industry: 'other', opportunity: '', urgency: '', suggested_action: '', matched: '', level: 'none' };
}

// ── 数据源登记（对外出示：合法性 / 分层 / 频率 / 依据）─────────────────
const SOURCES = [
  {
    id: 'ccgp_dfgg', name: '中国政府采购网 · 地方公告', tier: 'tier0_open', status: 'live',
    publisher: '中华人民共和国财政部国库司', why_legal: '财政部唯一指定政府采购信息网络发布媒体；公告为政府主动公开信息，robots.txt 未设排他声明（404）',
    endpoint: 'http://www.ccgp.gov.cn/cggg/dfgg/index.htm', method: 'GET 静态页 + 本地关键词结构化',
    needs: '无（无需 key）', fields: '公告标题 / 类型 / 发布日期 / 原文链接 / 推断地域',
    note: '区域商机主源：消防设施、校园安防、监控系统采购公告与辖区渠道商高度对口',
  },
  {
    id: 'ccgp_zygg', name: '中国政府采购网 · 中央公告', tier: 'tier0_open', status: 'live',
    publisher: '中华人民共和国财政部国库司', why_legal: '同上，中央级采购公告主动公开',
    endpoint: 'http://www.ccgp.gov.cn/cggg/zygg/index.htm', method: 'GET 静态页 + 本地关键词结构化',
    needs: '无（无需 key）', fields: '公告标题 / 类型 / 发布日期 / 原文链接 / 推断地域',
    note: '中央部委与高校采购，金额较大，适合做标杆项目',
  },
  {
    id: 'local_open_data', name: '地方公共数据开放平台', tier: 'tier0_open', status: 'needs_key',
    publisher: '各省市大数据局（如 济南 / 济宁 / 绍兴 / 滨州 / 广西 公共数据开放网）',
    why_legal: '政府按《公共数据开放》政策无条件开放的数据集，含企业登记基本信息、企业变更、食品经营许可证、展览信息等',
    endpoint: 'http://jndata.sd.gov.cn/jinan/index 等', method: '平台开放目录 + API（需注册 appKey）',
    needs: '平台注册取得的 appKey（免费，需实名申请）', fields: '企业登记 / 变更 / 许可证 / 会展',
    note: '新注册企业与食品经营许可是"新开店"最强信号；比爬工商公示系统干净得多',
  },
  {
    id: 'amap_poi', name: '高德开放平台 POI（商户存在性）', tier: 'tier1_licensed', status: 'needs_key',
    publisher: '高德软件有限公司', why_legal: '官方开放平台 Web 服务 API，按服务协议与配额付费使用',
    endpoint: 'https://restapi.amap.com/v3/place/text', method: '官方 HTTPS API',
    needs: 'AMAP_KEY（环境变量配入即启用）', fields: 'POI 名称 / 类目 / 地址 / 行政区划',
    note: '只取"商户客观存在与营业状态"这一地图基础事实，绝不取"谁去过那里"（那是 tier3 用户行为，禁止）',
  },
  {
    id: 'enterprise_registry_vendor', name: '工商注册数据（合规数据商）', tier: 'tier1_licensed', status: 'needs_contract',
    publisher: '持牌数据服务商（企查查 / 天眼查 / 启信宝 企业版 API）',
    why_legal: '以采购合同取得数据使用授权，规避自行爬取国家企业信用信息公示系统的反爬与不正当竞争风险',
    endpoint: '数据商企业版 API', method: 'HTTPS API（合同授权）',
    needs: '采购合同 + API Key', fields: '企业注册 / 变更 / 经营范围 / 注册资本',
    note: 'gsxt 无官方开放 API 且反爬严格 —— 正确做法是买授权，不是硬爬',
  },
  {
    id: 'job_board_api', name: '公开招聘信息（授权接口）', tier: 'tier1_licensed', status: 'needs_contract',
    publisher: '招聘平台开放接口 / 企业官网职位页', why_legal: '走平台开放接口或仅取企业自发布的公开职位页',
    endpoint: '平台开放 API', method: 'HTTPS API（授权）', needs: '平台授权',
    fields: '岗位 / 城市 / 行业', note: '招聘安全员/店长 = 扩张或合规加压信号',
  },
  {
    id: 'public_listen', name: '公开内容层聆听（受限通道）', tier: 'tier2_restricted', status: 'gated',
    publisher: '商户公开主页 / 公开可见的商业信息',
    why_legal: '仅采集无需登录即可访问的商业实体事实，遵守 robots 与服务条款，低频定量，个人信息当场丢弃',
    endpoint: '由接入方登记白名单域名', method: '低频 GET（≥10s/请求，host 日限 60 次）',
    needs: '域名白名单 + 频率闸门 + robots 检查', fields: '商户名称 / 地址 / 类目 / 营业状态 / 公开评分档位',
    note: '只取商户侧事实，不取自然人身份、轨迹、私信、搜索记录；只输出 ≥K_MIN 的聚合',
  },
  {
    id: 'social_user_behavior', name: '社交/地图平台用户行为', tier: 'tier3_forbidden', status: 'forbidden',
    publisher: '—', why_legal: '登录态数据、用户搜索/浏览/位置轨迹、私信属平台内用户行为，违反平台服务条款，并触及《反不正当竞争法》第二条与《个人信息保护法》',
    endpoint: '—', method: '—', needs: '不可申请', fields: '—',
    note: '代码层硬拒绝（ingestSignal 直接返回 SOURCE_FORBIDDEN），无开关可绕过',
  },
];

// ── 抓取适配器 ────────────────────────────────────────────────────────
// 统一返回 { ok, source_id, tier, items[], meta{...} }
const ADAPTERS = {
  ccgp_dfgg: (o) => fetchCcgp('ccgp_dfgg', 'http://www.ccgp.gov.cn/cggg/dfgg/index.htm', o),
  ccgp_zygg: (o) => fetchCcgp('ccgp_zygg', 'http://www.ccgp.gov.cn/cggg/zygg/index.htm', o),

  local_open_data: async (o) => {
    const host = 'jndata.sd.gov.cn';
    const gate = rateGate(host, 'local_open_data');
    if (!gate.allow) return { ok: false, source_id: 'local_open_data', tier: 'tier0_open', reason: gate.reason, gate };
    const rb = await robotsCheck('http://' + host + '/jinan/index');
    if (!rb.allow) return { ok: false, source_id: 'local_open_data', tier: 'tier0_open', reason: rb.reason, robots: rb };
    const r = await httpGet('http://' + host + '/jinan/index');
    return {
      ok: r.ok, source_id: 'local_open_data', tier: 'tier0_open', items: [],
      meta: {
        reachable: r.ok, http_status: r.status, bytes: r.body.length, robots: rb,
        note: '平台已联通；数据目录由前端 JS 渲染，取数需注册 appKey 后调用官方 API（免费实名申请）。这一步刻意不做无 key 硬爬。',
        apply: 'http://jndata.sd.gov.cn/jinan/index',
      },
    };
  },

  amap_poi: async (o) => {
    const key = process.env.AMAP_KEY || '';
    if (!key) return { ok: false, source_id: 'amap_poi', tier: 'tier1_licensed', reason: 'NEEDS_CREDENTIAL', need: 'AMAP_KEY', apply: 'https://lbs.amap.com/dev/key/app' };
    const host = 'restapi.amap.com';
    const gate = rateGate(host, 'amap_poi');
    if (!gate.allow) return { ok: false, source_id: 'amap_poi', tier: 'tier1_licensed', reason: gate.reason, gate };
    const kw = String(o.keyword || '餐饮'), city = String(o.city || '杭州');
    const url = `https://${host}/v3/place/text?key=${encodeURIComponent(key)}&keywords=${encodeURIComponent(kw)}&city=${encodeURIComponent(city)}&offset=20&page=1&extensions=base`;
    const r = await httpGet(url);
    let arr = [];
    try { arr = (JSON.parse(r.body).pois) || []; } catch (e) { }
    const items = arr.map(p => {
      const s = scrub(p.name);
      return s.pii ? null : {
        source_id: 'amap_poi', signal_type: 'new_business',
        city: String(p.cityname || city), district: String(p.adname || ''),
        industry: guessIndustryByCat(String(p.type || '')), title: String(p.name || '').slice(0, 200),
        url: '', published_at: today(), confidence: 0.6, tags: String(p.type || '').slice(0, 120),
      };
    }).filter(Boolean);
    return { ok: r.ok, source_id: 'amap_poi', tier: 'tier1_licensed', items, meta: { http_status: r.status, count: items.length, note: '仅取商户客观存在性，不取任何用户行为' } };
  },

  public_listen: async (o) => {
    const url = String(o.url || '');
    if (!url) return { ok: false, source_id: 'public_listen', tier: 'tier2_restricted', reason: 'URL_REQUIRED' };
    if (!/^https?:\/\//.test(url)) return { ok: false, source_id: 'public_listen', tier: 'tier2_restricted', reason: 'BAD_URL' };
    let host; try { host = new URL(url).host; } catch (e) { return { ok: false, source_id: 'public_listen', tier: 'tier2_restricted', reason: 'BAD_URL' }; }
    if (!WHITELIST.length || !WHITELIST.some(h => host === h || host.endsWith('.' + h))) {
      return { ok: false, source_id: 'public_listen', tier: 'tier2_restricted', reason: 'HOST_NOT_WHITELISTED', host, whitelist: WHITELIST };
    }
    const gate = rateGate(host, 'public_listen');
    if (!gate.allow) return { ok: false, source_id: 'public_listen', tier: 'tier2_restricted', reason: gate.reason, gate };
    const rb = await robotsCheck(url);
    if (!rb.allow) return { ok: false, source_id: 'public_listen', tier: 'tier2_restricted', reason: rb.reason, robots: rb };
    const r = await httpGet(url);
    if (!r.ok) return { ok: false, source_id: 'public_listen', tier: 'tier2_restricted', reason: r.blocked || ('HTTP_' + r.status), gate, robots: rb };
    const s = scrub(r.body.slice(0, 20000));
    if (s.pii) return { ok: false, source_id: 'public_listen', tier: 'tier2_restricted', reason: 'PII_DETECTED_DROPPED', note: '命中个人信息，整页内容当场丢弃，未落库' };
    return {
      ok: true, source_id: 'public_listen', tier: 'tier2_restricted', items: [],
      meta: { http_status: r.status, bytes: r.body.length, robots: rb, gate,
        note: '受限通道只落"商户级聚合事实"，本页原文不入库；如需结构化字段请在白名单适配器中声明字段白名单' },
    };
  },

  social_user_behavior: async () => ({ ok: false, source_id: 'social_user_behavior', tier: 'tier3_forbidden', reason: 'SOURCE_FORBIDDEN' }),
};

// 受限通道域名白名单（空 = 未开放任何域名，需人工登记后才可启用）
const WHITELIST = (process.env.OSINT_LISTEN_HOSTS || '').split(',').map(s => s.trim()).filter(Boolean);

function guessIndustryByCat(type) {
  const t = String(type || '');
  if (/餐饮|美食|小吃|火锅|快餐/.test(t)) return 'fnb';
  if (/工厂|制造|机械|电子/.test(t)) return 'factory';
  if (/物流|仓储|快递|货运/.test(t)) return 'warehouse';
  if (/商店|超市|便利店|购物/.test(t)) return 'retail';
  if (/酒店|宾馆/.test(t)) return 'hotel';
  return 'other';
}

// 政府采购网适配器：真实抓取 + 本地结构化（支持分页，每页之间仍受频率闸门约束）
async function fetchCcgp(sourceId, indexUrl, opts = {}) {
  const host = 'www.ccgp.gov.cn';
  const base = indexUrl.replace(/index\.htm$/, '');
  const pages = Math.min(5, Math.max(1, Number(opts.pages || 1)));   // 默认 1 页（≈20 条，秒回）；深抓传 pages=3
  const limit = Number(opts.limit || 60);
  const kwFilter = opts.keyword ? String(opts.keyword) : '';
  const out = [], seen = new Set();
  let robots = null, bytes = 0, status = 0, partial = false;

  for (let p = 0; p < pages; p++) {
    const url = p === 0 ? indexUrl : base + 'index_' + p + '.htm';
    let gate = rateGate(host, sourceId);
    // 分页之间撞到最小间隔：等待（而不是绕过或并发）。深抓 3 页约需 22s，属刻意设计。
    if (!gate.allow && gate.reason === 'RATE_MIN_INTERVAL' && p > 0) {
      await sleep(Math.min((gate.wait_ms || 0) + 300, 12000));
      gate = rateGate(host, sourceId);
    }
    if (!gate.allow) {
      if (p === 0) return { ok: false, source_id: sourceId, tier: 'tier0_open', reason: gate.reason, gate };
      partial = true; break;                       // 触到频率上限就停，绝不硬闯
    }
    const rb = await robotsCheck(url);
    robots = robots || rb;
    if (!rb.allow) {
      if (p === 0) return { ok: false, source_id: sourceId, tier: 'tier0_open', reason: rb.reason, robots: rb };
      partial = true; break;
    }
    const r = await httpGet(url);
    if (!r.ok) {
      if (p === 0) return { ok: false, source_id: sourceId, tier: 'tier0_open', reason: r.blocked || ('HTTP_' + r.status), robots: rb, gate };
      partial = true; break;
    }
    bytes += r.body.length; status = r.status;

    const re = /href="(\.\/([a-z]+)\/(\d{6})\/(t(\d{8})_\d+)\.htm)"[^>]*>\s*([^<]{4,200}?)\s*<\/a>/g;
    let m;
    while ((m = re.exec(r.body)) !== null) {
      const abs = base + m[2] + '/' + m[3] + '/' + m[4] + '.htm';
      if (seen.has(abs)) continue; seen.add(abs);
      const title = m[6].trim();
      if (scrub(title).pii) continue;                     // 命中个人信息 → 丢弃，不落库
      const cls = classify(title);
      if (kwFilter && !(title.includes(kwFilter) || cls.matched === kwFilter)) continue;
      const d = m[5];
      out.push({
        source_id: sourceId,
        signal_type: 'procurement',
        city: guessCity(title),
        district: '',
        industry: cls.industry,
        title: title.slice(0, 200),
        url: abs,
        published_at: `${d.slice(0, 4)}-${d.slice(4, 6)}-${d.slice(6, 8)}`,
        confidence: cls.level === 'category' ? 0.9 : (cls.level === 'sector' ? 0.75 : 0.5),
        tags: [BID_TYPE[m[2]] || m[2], cls.matched].filter(Boolean).join(','),
        opportunity_hint: cls.opportunity, urgency_hint: cls.urgency, action_hint: cls.suggested_action,
        no_opp: cls.level === 'sector' || cls.level === 'none', level: cls.level,
      });
      if (out.length >= limit) break;
    }
    if (out.length >= limit) break;
  }
  return {
    ok: true, source_id: sourceId, tier: 'tier0_open', items: out,
    meta: { http_status: status, bytes, robots, pages, partial, parsed: out.length, keyword: kwFilter || '' },
  };
}

// 对外：列出源（含分层/频率/依据）
function panel() {
  return {
    tiers: {
      tier0_open: '政府/官方主动公开或开放接口 —— 直接接，最优',
      tier1_licensed: '需 API Key / 采购合同 / 平台授权 —— 配凭证即启用',
      tier2_restricted: '公开内容层低频聆听 —— 频率闸门 + robots + 个人信息当场丢弃',
      tier3_forbidden: '平台内用户行为 / 登录态 / 轨迹 —— 代码层硬拒绝',
    },
    rate_limits: RATE,
    whitelist: WHITELIST,
    laws: ['《网络数据安全管理条例》（国务院，2025-01-01 施行）', '《反不正当竞争法》第二条', '《个人信息保护法》第 13/27 条', '《数据安全法》《网络安全法》', '各平台 robots 协议与服务条款'],
    sources: SOURCES,
    usage: { today: rateState.day, used_global: used('global'), by_source: SOURCES.map(s => ({ id: s.id, tier: s.tier, status: s.status, used_today: used('src|' + s.id) })) },
  };
}
function usage() { rollDay(); return { day: rateState.day, global: used('global'), limit: RATE.global_daily, by_host: [...rateState.count.keys()].filter(k => k.includes('|host|')).map(k => ({ key: k.split('|').slice(2).join('|'), n: rateState.count.get(k) })) }; }

module.exports = {
  SOURCES, ADAPTERS, RATE, panel, usage, rateGate, ratePeek, listenCheck, robotsCheck, scrub, httpGet,
  guessCity, classify, BID_TYPE, OPP_KEYWORDS, WHITELIST, CITIES, PROVINCES,
  async run(sourceId, opts = {}) {
    const src = SOURCES.find(s => s.id === sourceId);
    if (!src) return { ok: false, reason: 'UNKNOWN_SOURCE', allowed: SOURCES.map(s => s.id) };
    if (src.tier === 'tier3_forbidden') return { ok: false, source_id: sourceId, tier: src.tier, reason: 'SOURCE_FORBIDDEN', note: '本平台不接入平台内用户行为数据，无开关可绕过' };
    const fn = ADAPTERS[sourceId];
    if (!fn) return { ok: false, source_id: sourceId, tier: src.tier, reason: 'NO_ADAPTER', needs: src.needs, status: src.status };
    try { return await fn(opts || {}); }
    catch (e) { return { ok: false, source_id: sourceId, tier: src.tier, reason: 'ADAPTER_ERROR', error: e.message }; }
  },
};
